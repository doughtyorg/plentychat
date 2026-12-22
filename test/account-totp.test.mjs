import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { totpCode } from '../account-totp.mjs';
import { openStore } from '../store.mjs';

function decodeBase32(text) {
  const bits = [...text].map(letter => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(byte => Number.parseInt(byte, 2)));
}

test('SEC-001 local authenticator uses the expected TOTP code and protects against replay', async () => {
  assert.equal(totpCode(Buffer.from('12345678901234567890'), 1), '287082');
  const store = await openStore(':memory:', { username: 'owner' }, false, {}, undefined, undefined, null, randomBytes(32));
  const now = 1_800_000_004_000;
  const counter = Math.floor(now / 30_000);
  const pending = await store.accountTotp.start(1, now);
  const seed = decodeBase32(pending.secret);
  const initial = totpCode(seed, counter);
  await assert.rejects(() => store.accountTotp.activate(1, initial, now + 600_000), { status: 409 });
  const active = await store.accountTotp.activate(1, initial, now);
  assert.equal(active.recoveryCodes.length, 10);
  assert.equal(await store.accountTotp.verify(1, initial, now), false);
  const next = totpCode(seed, counter + 1);
  assert.equal(await store.accountTotp.verify(1, next, now + 30_000), true);
  assert.equal(await store.accountTotp.verify(1, next, now + 30_000), false);
  assert.equal(await store.accountTotp.verify(1, active.recoveryCodes[0], now), true);
  assert.equal(await store.accountTotp.verify(1, active.recoveryCodes[0], now), false);
  assert.equal((await store.accountTotp.status(1)).recoveryRemaining, 9);
});

test('SEC-001 local authenticator requires a second factor for password and invite login, and rotates old sessions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-account-totp-'));
  const database = join(directory, 'account.sqlite');
  // The owner has a sign-in address so another workspace can invite them; from then on they sign in with it.
  const identity = { username: 'owner', email: 'owner@example.com', password: 'temporary-local-auth-test' };
  const store = await openStore(database, { username: identity.username }, false, {});
  assert.equal(await store.accounts.setEmail(1, identity.email), true);
  const teammate = await store.accounts.invite(1, 'team-fixture@example.com', 'Second owner');
  const { user: otherOwner } = await store.accounts.acceptInvitation(teammate.token, null, null);
  const second = await store.accounts.createWorkspace('Second workspace for invite', otherOwner.id);
  const invitation = await store.accounts.invite(second.id, identity.email, 'Fixture owner');
  const key = randomBytes(32).toString('base64url');
  const server = spawn(process.execPath, ['server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
    SUPPORT_USER: identity.username, SUPPORT_PASSWORD: identity.password, SUPPORT_TOTP_KEY: key,
  } });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', chunk => { errors += chunk; });
    server.stdout.on('data', chunk => { const url = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk); if (url) resolve(url[0]); });
    server.once('exit', () => reject(new Error(errors)));
  });
  async function request(path, status = 200, { data, cookie, authorization } = {}) {
    const response = await fetch(base + path, { method: data ? 'POST' : 'GET', headers: { Origin: base,
      ...(cookie && { Cookie: cookie }), ...(authorization && { Authorization: authorization }), ...(data && { 'Content-Type': 'application/json' }) },
      body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(body)}`);
    return { body, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const original = (await request('/api/login', 200, { data: identity })).cookie;
  const prior = (await request('/api/login', 200, { data: identity })).cookie;
  const settings = '/api/account/two-factor';
  const started = await request(settings + '/start', 200, { cookie: original, data: { password: identity.password } });
  assert.match(started.body.secret, /^[A-Z2-7]{32}$/);
  const seed = decodeBase32(started.body.secret);
  const code = totpCode(seed, Math.floor(Date.now() / 30_000));
  const enabled = await request(settings + '/enable', 200, { cookie: original, data: { password: identity.password, verificationCode: code } });
  const recovery = enabled.body.recoveryCodes;
  assert.equal((await request('/api/session', 200, { cookie: prior })).body.user, null);
  await request('/api/workspaces/1/inbox', 401, { authorization: 'Basic ' + Buffer.from(`${identity.username}:${identity.password}`).toString('base64') });
  const passwordOnly = await request('/api/login', 401, { data: identity });
  assert.equal(passwordOnly.body.code, 'two_factor_required');
  assert.equal(passwordOnly.cookie, undefined);
  await request('/api/login', 401, { data: { ...identity, verificationCode: code } });
  const login = await request('/api/login', 200, { data: { ...identity, verificationCode: recovery[0] } });
  assert.ok(login.cookie);
  await request('/api/login', 401, { data: { ...identity, verificationCode: recovery[0] } });
  const invite = { token: invitation.token, password: identity.password };
  await request('/api/invitations/accept', 401, { data: invite });
  await request('/api/invitations/accept', 200, { data: { ...invite, verificationCode: recovery[1] } });
  assert.equal((await request(settings, 200, { cookie: login.cookie })).body.recoveryRemaining, 8);
  const db = new DatabaseSync(database);
  const encrypted = db.prepare('SELECT wrapped_secret FROM account_totp WHERE user_id=1').get().wrapped_secret;
  const digests = db.prepare('SELECT digest FROM account_totp_recovery WHERE user_id=1').all();
  db.close();
  assert.ok(!encrypted.includes(started.body.secret));
  assert.ok(recovery.every(value => !JSON.stringify(digests).includes(value)));
  await assert.rejects(() => store.accountTotp.verify(1, '000000'), { status: 503 });
  assert.equal(await store.accountTotp.verify(1, recovery[3]), true);
  const disabled = await request(settings + '/disable', 200, { cookie: login.cookie, data: { password: identity.password, verificationCode: recovery[2] } });
  assert.equal(disabled.body.enabled, false);
  assert.equal((await request('/api/session', 200, { cookie: login.cookie })).body.user, null);
  await request('/api/login', 200, { data: identity });
});
