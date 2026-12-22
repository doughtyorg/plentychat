import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { tokenHash } from './accounts.mjs';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const recoveryPattern = /^[A-Za-z0-9_-]{22}$/;
const duration = 30_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function totpKey(encoded) {
  if (!encoded) return null;
  const key = Buffer.from(encoded, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encoded)
    throw new Error('SUPPORT_TOTP_KEY must contain a base64url-encoded 32-byte key.');
  return key;
}

function base32(secret) {
  let result = '';
  let value = 0;
  let bits = 0;
  for (const byte of secret) {
    value = value << 8 | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}

export function totpCode(secret, counter) {
  const data = Buffer.alloc(8);
  data.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secret).update(data).digest();
  const offset = hmac.at(-1) & 15;
  return String((hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

function matchedCounter(secret, value, now, lowerBound) {
  if (!/^\d{6}$/.test(value)) return null;
  const step = Math.floor(now / duration);
  for (const counter of [step, step - 1, step + 1])
    if (counter >= 0 && counter > lowerBound && timingSafeEqual(Buffer.from(value), Buffer.from(totpCode(secret, counter)))) return counter;
  return null;
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openAccountTotp(db, transaction, accounts, key) {
  const find = db.prepare(`SELECT wrapped_secret AS wrapped,pending_until AS pendingUntil,enabled_at AS enabledAt,last_counter AS counter
    FROM account_totp WHERE user_id=?`);
  const setPending = db.prepare(`INSERT INTO account_totp(user_id,wrapped_secret,pending_until) VALUES(?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET wrapped_secret=excluded.wrapped_secret,pending_until=excluded.pending_until WHERE enabled_at IS NULL`);
  const enable = db.prepare('UPDATE account_totp SET enabled_at=?,pending_until=NULL,last_counter=? WHERE user_id=?');
  const use = db.prepare('UPDATE account_totp SET last_counter=? WHERE user_id=?');
  const remove = db.prepare('DELETE FROM account_totp WHERE user_id=?');
  const addRecovery = db.prepare('INSERT INTO account_totp_recovery(user_id,digest) VALUES(?,?)');
  const useRecovery = db.prepare('DELETE FROM account_totp_recovery WHERE user_id=? AND digest=?');
  const countRecovery = db.prepare('SELECT COUNT(*) AS total FROM account_totp_recovery WHERE user_id=?');

  function aad(user) { return Buffer.from('bettercom-totp-v1:' + user); }

  function wrap(secret, user) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad(user));
    const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
  }

  function unwrap(encoded, user) {
    if (!key) fail(503, 'Authenticator verification is unavailable. Use a recovery code.');
    try {
      const data = Buffer.from(encoded, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
      decipher.setAAD(aad(user));
      decipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
    } catch { fail(503, 'Authenticator verification is unavailable. Use a recovery code.'); }
  }

  async function status(user) {
    const row = await find.get(user);
    return { available: Boolean(key), enabled: row?.enabledAt != null, recoveryRemaining: (await countRecovery.get(user)).total };
  }

  async function check(user, input, now) {
    const row = await find.get(user);
    if (row?.enabledAt == null) return true;
    if (typeof input !== 'string') return false;
    const value = input.trim();
    if (recoveryPattern.test(value)) return (await useRecovery.run(user, tokenHash(value))).changes === 1;
    if (!/^\d{6}$/.test(value)) return false;
    const counter = matchedCounter(unwrap(row.wrapped, user), value, now, row.counter);
    if (counter === null) return false;
    await use.run(counter, user);
    return true;
  }

  return {
    status, enabled: async user => (await find.get(user))?.enabledAt != null,
    verify: (user, value, now = Date.now()) => transaction(async () => check(user, value, now)),
    async start(user, now = Date.now()) {
      if (!key) fail(409, 'The deployment does not have an authenticator encryption key.');
      return transaction(async () => {
        if ((await find.get(user))?.enabledAt != null) fail(409, 'Two-factor sign-in is already enabled.');
        const bytes = randomBytes(20);
        await setPending.run(user, wrap(bytes, user), now + 600_000);
        return { secret: base32(bytes) };
      });
    },
    async activate(user, value, now = Date.now()) {
      return transaction(async () => {
        const row = await find.get(user);
        if (row?.enabledAt != null || row?.pendingUntil == null || row.pendingUntil <= now) fail(409, 'Begin a new authenticator setup.');
        const counter = typeof value === 'string' ? matchedCounter(unwrap(row.wrapped, user), value.trim(), now, -1) : null;
        if (counter === null) fail(400, 'Enter the current six-digit code from your authenticator.');
        await enable.run(now, counter, user);
        const recoveryCodes = Array.from({ length: 10 }, () => randomBytes(16).toString('base64url'));
        for (const code of recoveryCodes) await addRecovery.run(user, tokenHash(code));
        await accounts.revokeUserSessions(user);
        return { ...await status(user), recoveryCodes };
      });
    },
    async disable(user, value, now = Date.now()) {
      return transaction(async () => {
        if ((await find.get(user))?.enabledAt == null) fail(409, 'Two-factor sign-in is already disabled.');
        if (!(await check(user, value, now))) fail(400, 'Enter a valid authenticator or unused recovery code.');
        await remove.run(user);
        await accounts.revokeUserSessions(user);
        return status(user);
      });
    },
  };
}
