import { randomBytes } from 'node:crypto';
import { emailPattern } from './outbound.mjs';

export function migrateEmailForwarding(db) {
  db.exec(`CREATE TABLE workspace_email_forwarding (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    address TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    test_code TEXT NOT NULL,
    verified_at INTEGER,
    gmail_code TEXT,
    gmail_code_at INTEGER
  )`);
}

// The latest message sent straight to an unconfirmed forwarding address, usually the provider's
// confirmation email, so the owner can read its code or link on the Email setup page.
export function migrateForwardingNotices(db) {
  db.exec(`ALTER TABLE workspace_email_forwarding ADD COLUMN provider_message TEXT;
    ALTER TABLE workspace_email_forwarding ADD COLUMN provider_message_at INTEGER;`);
}

export const forwardingTestSubject = code => 'PlentyChat forwarding test ' + code;
// A test email whose subject was copied before PlentyChat was renamed from Bettercom still verifies.
export const isForwardingTest = (subject, code) => subject === forwardingTestSubject(code) || subject === 'Bettercom forwarding test ' + code;

export function configureEmailForwarding(address, secret) {
  if (!address && !secret) return null;
  if (!/^[a-z0-9._-]{1,27}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(address ?? '') || address.length > 210 ||
      !/^[A-Za-z0-9_-]{32,256}$/.test(secret ?? ''))
    throw new Error('Set a valid SUPPORT_EMAIL_FORWARDING_ADDRESS and SUPPORT_EMAIL_FORWARDING_SECRET.');
  const [local, domain] = address.toLowerCase().split('@');
  const prefix = local + '+';
  const suffix = '@' + domain;
  return {
    secret,
    local,
    domain,
    destination: token => prefix + token + suffix,
    token(recipient) {
      if (typeof recipient !== 'string' || !recipient.startsWith(prefix) || !recipient.endsWith(suffix)) return null;
      const token = recipient.slice(prefix.length, -suffix.length);
      return /^[a-f0-9]{36}$/.test(token) ? token : null;
    },
  };
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openEmailForwarding(db, transaction, audit) {
  const columns = `workspace_id AS workspace, address, token, test_code AS testCode,
    verified_at AS verifiedAt, gmail_code AS gmailCode, gmail_code_at AS gmailCodeAt,
    provider_message AS providerMessage, provider_message_at AS providerMessageAt`;
  const byWorkspace = db.prepare('SELECT ' + columns + ' FROM workspace_email_forwarding WHERE workspace_id = ?');
  const byToken = db.prepare('SELECT ' + columns + ' FROM workspace_email_forwarding WHERE token = ?');
  const insert = db.prepare('INSERT INTO workspace_email_forwarding(workspace_id, address, token, test_code) VALUES (?, ?, ?, ?)');
  const verify = db.prepare(`UPDATE workspace_email_forwarding SET verified_at = ?, gmail_code = NULL, gmail_code_at = NULL,
    provider_message = NULL, provider_message_at = NULL WHERE token = ? AND address = ? AND verified_at IS NULL`);
  const saveCode = db.prepare(`UPDATE workspace_email_forwarding SET gmail_code = ?, gmail_code_at = ?
    WHERE token = ? AND verified_at IS NULL`);
  const saveMessage = db.prepare(`UPDATE workspace_email_forwarding SET provider_message = ?, provider_message_at = ?
    WHERE token = ? AND verified_at IS NULL`);
  const changeAddress = db.prepare(`UPDATE workspace_email_forwarding SET address = ?
    WHERE workspace_id = ? AND token = ? AND verified_at IS NULL`);
  const remove = db.prepare('DELETE FROM workspace_email_forwarding WHERE workspace_id = ? AND token = ?');
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

  return {
    get: workspace => byWorkspace.get(workspace),
    find: token => byToken.get(token),
    async create(workspace, actor, input, domain) {
      const address = typeof input === 'string' ? input.trim().toLowerCase() : '';
      if (address.length > 254 || !emailPattern.test(address) || address.endsWith('@' + domain))
        fail(400, 'Enter the support address customers already email.');
      return transaction(async () => {
        const previous = await byWorkspace.get(workspace);
        if (previous?.address === address) return previous;
        if (previous?.verifiedAt != null) fail(409, 'Disconnect the current address before connecting a different one.');
        if (previous) {
          // Still waiting for a test email: fix the address but keep the forwarding address and test subject,
          // so forwarding the owner already turned on keeps working.
          await changeAddress.run(address, workspace, previous.token);
          await audit(workspace, actor, 'Changed email forwarding address', address, 'Previously ' + previous.address);
          return byWorkspace.get(workspace);
        }
        await insert.run(workspace, address, randomBytes(18).toString('hex'), randomBytes(8).toString('hex'));
        await audit(workspace, actor, 'Started email forwarding setup', address, '');
        return byWorkspace.get(workspace);
      });
    },
    verify: (token, address, now) => verify.run(now, token, address),
    saveGmailCode: (token, code, now) => saveCode.run(code, now, token),
    saveProviderMessage: (token, message, now) => saveMessage.run(JSON.stringify(message), now, token),
    async disconnect(workspace, actor, token) {
      return transaction(async () => {
        const previous = await byWorkspace.get(workspace);
        if (!previous) return;
        if (previous.token !== token) fail(409, 'This forwarding address changed. Check its current status.');
        await remove.run(workspace, token);
        await audit(workspace, actor, 'Disconnected email forwarding', previous.address, '');
      });
    },
  };
}
