import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { hashPassword, tokenHash } from '../accounts.mjs';
import { openStore } from '../store.mjs';

async function scratch(t, label) {
  const directory = await mkdtemp(join(tmpdir(), `bettercom-${label}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'support.sqlite');
}

test('an installation on schema 144 keeps its accounts and pending invitations when sign-in moves to email', async t => {
  const database = await scratch(t, 'account-email-upgrade');
  const store = await openStore(database, { username: 'owner' }, false, {});
  const member = (await store.accounts.acceptInvitation((await store.accounts.invite(1, 'member@example.test', 'Member')).token, null,
    await hashPassword('member-password'))).user;
  const db = new DatabaseSync(database);
  t.after(() => db.close());
  const latest = db.prepare('PRAGMA user_version').get().user_version;
  // Put the database back the way release 144 left it: no email column and username invitations.
  db.exec(`PRAGMA foreign_keys = OFF;
    DROP INDEX users_email; ALTER TABLE users DROP COLUMN email;
    DROP TABLE invitations;
    CREATE TABLE invitations (token_hash TEXT PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      username TEXT NOT NULL COLLATE NOCASE, name TEXT NOT NULL, expires_at INTEGER NOT NULL,
      seat TEXT NOT NULL DEFAULT 'full' CHECK(seat IN ('full', 'limited')), role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner', 'member')),
      UNIQUE (workspace_id, username));
    PRAGMA user_version = 144;`);
  const legacyToken = 'L'.repeat(43);
  db.prepare('INSERT INTO invitations (token_hash, workspace_id, username, name, expires_at, seat) VALUES (?, 1, ?, ?, ?, ?)')
    .run(tokenHash(legacyToken), 'legacy-teammate', 'Legacy Teammate', Date.now() + 60_000, 'limited');

  const upgraded = await openStore(database, { username: 'owner', email: 'owner@example.test' }, false, {});
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
  assert.equal((await upgraded.accounts.user(member.id)).email, null);
  assert.equal((await upgraded.accounts.user(1)).email, 'owner@example.test');
  // The username still signs in an account with no address yet; an account with one signs in only by email.
  assert.equal((await upgraded.accounts.signInUser('member')).id, member.id);
  assert.equal(await upgraded.accounts.signInUser('owner'), undefined);
  assert.equal((await upgraded.accounts.signInUser('OWNER@example.test')).id, 1);

  const legacy = await upgraded.accounts.invitation(legacyToken);
  assert.deepEqual({ email: legacy.email, username: legacy.username, seat: legacy.seat }, { email: null, username: 'legacy-teammate', seat: 'limited' });
  assert.equal(await upgraded.accounts.acceptInvitation(legacyToken, null, null), null);
  assert.equal(await upgraded.accounts.acceptInvitation(legacyToken, null, null, 'owner@example.test'), null);
  const joined = await upgraded.accounts.acceptInvitation(legacyToken, null, null, 'legacy@example.test');
  assert.deepEqual({ username: joined.user.username, email: joined.user.email }, { username: 'legacy-teammate', email: 'legacy@example.test' });
  assert.equal((await upgraded.accounts.member(1, joined.user.id)).seat, 'limited');

  // SUPPORT_USER_EMAIL only fills in a missing address, so a change made in Account settings sticks.
  await upgraded.accounts.setEmail(1, 'renamed@example.test');
  assert.equal((await (await openStore(database, { username: 'owner', email: 'owner@example.test' }, false, {})).accounts.user(1)).email, 'renamed@example.test');
  await assert.rejects(() => upgraded.accounts.invite(1, 'not-an-email', 'Someone'), /email address/);

  // Links sent to an address stop working once they expire or the account's address or password changes.
  const reset = await upgraded.accounts.requestPasswordReset(joined.user.id);
  assert.equal((await upgraded.accounts.passwordReset(reset)).email, 'legacy@example.test');
  await upgraded.accounts.setEmail(joined.user.id, 'moved@example.test');
  assert.equal(await upgraded.accounts.passwordReset(reset), null);
  const change = await upgraded.accounts.requestEmailChange(joined.user.id, 'later@example.test');
  assert.equal(await upgraded.accounts.pendingEmail(joined.user.id), 'later@example.test');
  db.prepare('UPDATE account_email_changes SET expires_at = ?').run(Date.now() - 1);
  assert.equal(await upgraded.accounts.pendingEmail(joined.user.id), null);
  assert.equal(await upgraded.accounts.confirmEmailChange(change), null);
  const second = await upgraded.accounts.requestPasswordReset(joined.user.id);
  await upgraded.accounts.setPassword(joined.user.id, await hashPassword('another-password'));
  assert.equal(await upgraded.accounts.passwordReset(second), null);
});

test('SUPPORT_WORKSPACE_OWNER_EMAILS makes existing accounts owners of the first workspace once', async t => {
  const database = await scratch(t, 'workspace-owner-emails');
  const store = await openStore(database, { username: 'owner' }, false, {});
  const operator = (await store.accounts.createGoogleUser({ subject: 'operator-subject', email: 'operator@example.test', name: 'Operator' })).user;
  const signedInAt = Date.now() - 1000;
  assert.equal(await store.accounts.member(1, operator.id), undefined);

  const configured = { username: 'owner', workspaceOwnerEmails: ['operator@example.test', 'later@example.test'] };
  const reopened = await openStore(database, configured, false, {});
  assert.deepEqual({ ...await reopened.accounts.member(1, operator.id) }, { role: 'owner', seat: 'full' });
  // A session from before the start already sees the workspace: nothing was removed to protect.
  assert.ok((await reopened.accounts.workspaces(operator.id, signedInAt)).some(workspace => workspace.id === 1));

  // Removing the account in Team sticks across restarts with the setting still there.
  await reopened.workspaceTeammates.manage(1, 1, operator.id, true);
  assert.equal(await (await openStore(database, configured, false, {})).accounts.member(1, operator.id), undefined);

  // An address without an account is skipped until that account exists.
  const later = (await reopened.accounts.createGoogleUser({ subject: 'later-subject', email: 'later@example.test', name: 'Later' })).user;
  assert.deepEqual({ ...await (await openStore(database, configured, false, {})).accounts.member(1, later.id) }, { role: 'owner', seat: 'full' });
});

test('invited teammates get a mention handle made from their email address', async t => {
  const store = await openStore(await scratch(t, 'account-handles'), { username: 'owner' }, false, {});
  const join = async email => (await store.accounts.acceptInvitation((await store.accounts.invite(1, email, 'Teammate')).token, null,
    await hashPassword('teammate-password'))).user;
  assert.equal((await join('Maya.Chen+desk@example.test')).username, 'maya-chen-desk');
  assert.equal((await join('maya.chen@example.test')).username, 'maya-chen');
  assert.equal((await join('maya-chen@other.test')).username, 'maya-chen-2');
  assert.equal((await join('x@example.test')).username, 'teammate');
  assert.equal((await join('owner@example.test')).username, 'owner-2');
});

// Starts the app as its own process, returning its address, a JSON caller and its console output.
async function startServer(t, database, env) {
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: 'owner',
      SUPPORT_AGENT_NAME: 'Owner', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
  });
  let output = '';
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', data => { errors += data; });
    server.stdout.on('data', data => {
      output += data;
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    server.once('exit', () => reject(new Error(errors)));
  });
  const origin = env.SUPPORT_ORIGIN || base;
  async function call(path, { status = 200, body, cookie, user, from = origin, authorization } = {}) {
    const headers = { ...(from && { Origin: from }), ...(cookie && { Cookie: cookie }), ...(user && { 'X-Desk-User': String(user) }),
      ...(authorization && { Authorization: authorization }), ...(body && { 'Content-Type': 'application/json' }) };
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(data)}`);
    return { data, cookie: response.headers.getSetCookie().find(value => value.startsWith('dripshipper_desk='))?.split(';')[0] };
  }
  return { base, call, output: () => output };
}

// Stands in for the Cloudflare email relay and keeps every message sent through it.
async function mailRelay(t) {
  const messages = [];
  const relay = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = await simpleParser(body);
    messages.push({ to: req.headers['x-bettercom-mail-to'], from: parsed.from.text, subject: parsed.subject, text: parsed.text });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messageId: `relay-${messages.length}@mail.example.test` }));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => relay.close());
  return { url: `http://127.0.0.1:${relay.address().port}/send`, messages };
}

const link = (message, fragment) => new RegExp(`https://desk\\.example\\.test/desk#${fragment}=([\\w-]{43})`).exec(message.text)?.[1];

async function settle(check) {
  for (let attempt = 0; attempt < 50 && !check(); attempt++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(check());
}

test('Account settings confirm a new email by link and change the password safely', async t => {
  const database = await scratch(t, 'account-settings');
  const ownerPassword = 'owner-server-password';
  const store = await openStore(database, { username: 'owner', name: 'Owner' }, false, {});
  const teammatePassword = 'teammate-password';
  await store.accounts.acceptInvitation((await store.accounts.invite(1, 'teammate@example.test', 'Teammate')).token, null,
    await hashPassword(teammatePassword));
  const relay = await mailRelay(t);
  const { call } = await startServer(t, database, { SUPPORT_PASSWORD: ownerPassword, SUPPORT_SERVICE_NAME: 'PlentyChat',
    SUPPORT_ORIGIN: 'https://desk.example.test', SUPPORT_EMAIL_FROM: 'support@mail.example.test', SUPPORT_EMAIL_RELAY: relay.url });
  const login = (email, password, status = 200) => call('/api/login', { body: { email, password }, status });
  const session = async cookie => (await call('/api/session', { cookie })).data.user;
  const basic = (name, password) => 'Basic ' + Buffer.from(`${name}:${password}`).toString('base64');
  const sentTo = address => relay.messages.filter(message => message.to === address);

  await call('/api/account/profile', { status: 401 });
  assert.equal((await call('/api/session')).data.accountMail, true);
  // The owner has no address yet, so the username from SUPPORT_USER still signs in.
  const { cookie: owner } = await login('owner', ownerPassword);
  const { cookie: ownerElsewhere } = await login('owner', ownerPassword);
  const { cookie: teammate } = await login('teammate@example.test', teammatePassword);
  assert.deepEqual((await call('/api/account/profile', { cookie: owner, user: 1 })).data, { name: 'Owner', username: 'owner', email: null,
    pendingEmail: null, confirmsEmail: true, password: 'server', google: false, googleAvailable: false, twoFactor: false });
  await call('/api/account/profile', { cookie: owner, user: 2, status: 409 });

  await call('/api/account/email', { cookie: owner, user: 1, from: null, body: { email: 'owner@example.test', password: ownerPassword }, status: 403 });
  await call('/api/account/email', { cookie: owner, user: 1, body: { email: 'owner@example.test', password: 'wrong' }, status: 401 });
  await call('/api/account/email', { cookie: owner, user: 1, body: { email: 'not an address', password: ownerPassword }, status: 400 });
  await call('/api/account/email', { cookie: owner, user: 1, body: { email: 'TEAMMATE@example.test', password: ownerPassword }, status: 409 });
  assert.equal(relay.messages.length, 0);

  // A new address waits for its owner to open the link sent to it.
  const { data: pending } = await call('/api/account/email', { cookie: owner, user: 1, body: { email: ' Owner@Example.TEST ', password: ownerPassword } });
  assert.deepEqual({ email: pending.email, pendingEmail: pending.pendingEmail }, { email: null, pendingEmail: 'owner@example.test' });
  const [confirmation] = sentTo('owner@example.test');
  assert.equal(confirmation.subject, 'Confirm your new PlentyChat sign-in email');
  assert.equal(confirmation.from, '"PlentyChat" <support@mail.example.test>');
  const confirmToken = link(confirmation, 'confirm-email');
  assert.ok(confirmToken);
  assert.equal((await session(owner)).email, null);
  await login('owner', ownerPassword);
  await call('/api/account/email/confirm', { from: null, body: { token: confirmToken }, status: 403 });
  await call('/api/account/email/confirm', { body: { token: 'x'.repeat(43) }, status: 404 });
  // It works only for the account that asked, signed in: an address's owner who opens someone else's link changes nothing.
  await call('/api/account/email/confirm', { body: { token: confirmToken }, status: 409 });
  await call('/api/account/email/confirm', { cookie: teammate, user: 2, body: { token: confirmToken }, status: 409 });
  assert.deepEqual((await call('/api/account/email/confirm', { cookie: owner, user: 1, body: { token: confirmToken } })).data, { email: 'owner@example.test' });
  await call('/api/account/email/confirm', { body: { token: confirmToken }, status: 404 });
  assert.equal((await session(owner)).email, 'owner@example.test');
  await login('owner', ownerPassword, 401);
  await login('OWNER@example.test', ownerPassword);
  // Older clients send the address as `username`.
  await call('/api/login', { body: { username: 'owner@example.test', password: ownerPassword } });
  await login('teammate', teammatePassword, 401);

  // A change can be called off, and the address goes to whoever confirms it first.
  await call('/api/account/email', { cookie: owner, user: 1, body: { email: 'other@example.test', password: ownerPassword } });
  const cancelled = link(sentTo('other@example.test')[0], 'confirm-email');
  assert.equal((await call('/api/account/email/cancel', { cookie: owner, user: 1, body: {} })).data.pendingEmail, null);
  await call('/api/account/email/confirm', { body: { token: cancelled }, status: 404 });
  await call('/api/account/email', { cookie: owner, user: 1, body: { email: 'shared@example.test', password: ownerPassword } });
  await call('/api/account/email', { cookie: teammate, user: 2, body: { email: 'shared@example.test', password: teammatePassword } });
  const [ownerClaim, teammateClaim] = sentTo('shared@example.test').map(message => link(message, 'confirm-email'));
  await call('/api/account/email/confirm', { cookie: teammate, user: 2, body: { token: teammateClaim } });
  await call('/api/account/email/confirm', { cookie: owner, user: 1, body: { token: ownerClaim }, status: 409 });
  assert.equal((await session(owner)).email, 'owner@example.test');
  // The old address hears about the change.
  await settle(() => sentTo('teammate@example.test').length === 1);
  const [notice] = sentTo('teammate@example.test');
  assert.equal(notice.subject, 'Your PlentyChat sign-in email changed');
  assert.match(notice.text, /now signs in with shared@example\.test/);
  assert.match(notice.text, /https:\/\/desk\.example\.test\/desk#forgot-password/);
  await login('shared@example.test', teammatePassword);

  await call('/api/account/password', { cookie: owner, user: 1, body: { password: ownerPassword, newPassword: 'short' }, status: 400 });
  await call('/api/account/password', { cookie: owner, user: 1, body: { password: 'wrong', newPassword: 'owner-chosen-password' }, status: 401 });
  assert.equal((await call('/api/session', { authorization: basic('owner', ownerPassword) })).data.user.id, 1);
  assert.equal((await call('/api/session', { authorization: basic('owner@example.test', ownerPassword) })).data.user.id, 1);
  assert.equal((await call('/api/session', { authorization: basic('teammate', ownerPassword) })).data.user, null);
  const changed = await call('/api/account/password', { cookie: owner, user: 1, body: { password: ownerPassword, newPassword: 'owner-chosen-password' } });
  assert.equal(changed.data.password, 'set');
  assert.ok(changed.cookie && changed.cookie !== owner);
  // The new password signs out the owner's other sessions but keeps this one, and SUPPORT_PASSWORD stops working.
  assert.equal(await session(owner), null);
  assert.equal(await session(ownerElsewhere), null);
  assert.equal((await session(changed.cookie)).id, 1);
  assert.equal((await session(teammate)).email, 'shared@example.test');
  await login('owner@example.test', ownerPassword, 401);
  await login('owner@example.test', 'owner-chosen-password');
  // Basic authentication follows the owner's own password.
  assert.equal((await call('/api/session', { authorization: basic('owner', ownerPassword) })).data.user, null);
  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal((await call('/api/session', { authorization: basic('owner@example.test', 'owner-chosen-password') })).data.user.id, 1);
  assert.equal((await call('/api/session', { authorization: basic('owner', 'owner-chosen-password') })).data.user.id, 1);
  assert.equal((await call('/api/session', { authorization: basic('owner@example.test', 'owner-chosen-passwordx') })).data.user, null);

  const { data: teammateAccount } = await call('/api/account/profile', { cookie: teammate, user: 2 });
  assert.deepEqual({ email: teammateAccount.email, username: teammateAccount.username, password: teammateAccount.password },
    { email: 'shared@example.test', username: 'teammate', password: 'set' });
});

test('a forgotten password is reset by an emailed link that works once', async t => {
  const database = await scratch(t, 'password-reset');
  const store = await openStore(database, { username: 'owner', name: 'Owner' }, false, {});
  await store.accounts.acceptInvitation((await store.accounts.invite(1, 'teammate@example.test', 'Teammate')).token, null,
    await hashPassword('teammate-password'));
  const relay = await mailRelay(t);
  const { call } = await startServer(t, database, { SUPPORT_PASSWORD: 'owner-server-password', SUPPORT_SERVICE_NAME: 'PlentyChat',
    SUPPORT_ORIGIN: 'https://desk.example.test', SUPPORT_EMAIL_FROM: 'support@mail.example.test', SUPPORT_EMAIL_RELAY: relay.url });
  const login = (email, password, status = 200) => call('/api/login', { body: { email, password }, status });
  const { cookie: signedIn } = await login('teammate@example.test', 'teammate-password');

  // The answer is the same whether or not an account uses the address.
  assert.deepEqual((await call('/api/password-reset', { body: { email: 'nobody@example.test' } })).data, { email: 'nobody@example.test' });
  await call('/api/password-reset', { body: { email: 'not an address' }, status: 400 });
  await call('/api/password-reset', { from: null, body: { email: 'teammate@example.test' }, status: 403 });
  assert.deepEqual((await call('/api/password-reset', { body: { email: ' Teammate@Example.test ' } })).data, { email: 'teammate@example.test' });
  await settle(() => relay.messages.length === 1);
  const [message] = relay.messages;
  assert.deepEqual({ to: message.to, subject: message.subject }, { to: 'teammate@example.test', subject: 'Reset your PlentyChat password' });
  const token = link(message, 'reset-password');
  assert.ok(token);

  await call('/api/password-reset/check', { body: { token: 'x'.repeat(43) }, status: 404 });
  assert.deepEqual((await call('/api/password-reset/check', { body: { token } })).data, { email: 'teammate@example.test' });
  await call('/api/password-reset/complete', { body: { token, password: 'short' }, status: 400 });
  const completed = await call('/api/password-reset/complete', { body: { token, password: 'teammate-new-password' } });
  // A reset doesn't sign in, so two-factor sign-in still applies, and it signs the account out everywhere.
  assert.deepEqual(completed.data, { email: 'teammate@example.test' });
  assert.equal(completed.cookie, undefined);
  assert.equal((await call('/api/session', { cookie: signedIn })).data.user, null);
  await call('/api/password-reset/complete', { body: { token, password: 'teammate-other-password' }, status: 404 });
  await login('teammate@example.test', 'teammate-password', 401);
  await login('teammate@example.test', 'teammate-new-password');
  await call('/api/password-reset/check', { body: { token }, status: 404 });
});

test('owners invite teammates by email, and Developer workspaces share the link only', async t => {
  const database = await scratch(t, 'invitation-email');
  const relay = await mailRelay(t);
  const { call } = await startServer(t, database, { SUPPORT_PASSWORD: 'owner-server-password', SUPPORT_SERVICE_NAME: 'PlentyChat',
    SUPPORT_USER_EMAIL: 'owner@example.test', SUPPORT_WORKSPACE_NAME: 'Acme Support',
    SUPPORT_ORIGIN: 'https://desk.example.test', SUPPORT_EMAIL_FROM: 'support@mail.example.test', SUPPORT_EMAIL_RELAY: relay.url });
  const { cookie } = await call('/api/login', { body: { email: 'owner@example.test', password: 'owner-server-password' } });
  const { data: invite } = await call('/api/workspaces/1/invitations', { cookie, user: 1, status: 201,
    body: { email: 'Maya@Example.test', name: 'Maya Chen', role: 'member', seat: 'full' } });
  assert.equal(invite.emailed, true);
  const [message] = relay.messages;
  assert.deepEqual({ to: message.to, subject: message.subject }, { to: 'maya@example.test', subject: 'Owner invited you to Acme Support on PlentyChat' });
  assert.equal(link(message, 'invite'), invite.token);
  assert.match(message.text, /^Hi Maya Chen,/);

  const { data: developer } = await call('/api/workspaces', { cookie, user: 1, status: 201, body: { name: 'Sandbox', environment: 'developer' } });
  const { data: sandboxInvite } = await call(`/api/workspaces/${developer.id}/invitations`, { cookie, user: 1, status: 201,
    body: { email: 'maya@example.test', name: 'Maya Chen' } });
  assert.equal(sandboxInvite.emailed, false);
  assert.equal(relay.messages.length, 1);
});

test('without email delivery, a public server changes addresses at once and a local one prints account email', async t => {
  const publicDatabase = await scratch(t, 'account-no-mail');
  const unmailed = await startServer(t, publicDatabase, { SUPPORT_PASSWORD: 'owner-server-password', SUPPORT_ORIGIN: 'https://desk.example.test' });
  assert.equal((await unmailed.call('/api/session')).data.accountMail, false);
  const { cookie } = await unmailed.call('/api/login', { body: { email: 'owner', password: 'owner-server-password' } });
  const { data: changed } = await unmailed.call('/api/account/email', { cookie, user: 1,
    body: { email: 'owner@example.test', password: 'owner-server-password' } });
  assert.deepEqual({ email: changed.email, pendingEmail: changed.pendingEmail, confirmsEmail: changed.confirmsEmail },
    { email: 'owner@example.test', pendingEmail: null, confirmsEmail: false });
  await unmailed.call('/api/password-reset', { body: { email: 'owner@example.test' }, status: 409 });
  // Without Google sign-in, sign-up stays closed: accounts come from invitations.
  assert.equal((await unmailed.call('/api/session')).data.emailSignup, undefined);
  await unmailed.call('/api/signup', { body: { email: 'new@example.test' }, status: 404 });
  const { data: invite } = await unmailed.call('/api/workspaces/1/invitations', { cookie, user: 1, status: 201,
    body: { email: 'maya@example.test', name: 'Maya Chen' } });
  assert.equal(invite.emailed, false);

  const local = await startServer(t, await scratch(t, 'account-local-mail'), { SUPPORT_PASSWORD: 'owner-server-password',
    SUPPORT_USER_EMAIL: 'owner@example.test' });
  assert.equal((await local.call('/api/session')).data.accountMail, true);
  assert.equal((await local.call('/api/session')).data.emailSignup, undefined);
  await local.call('/api/signup', { body: { email: 'new@example.test' }, status: 404 });
  await local.call('/api/password-reset', { body: { email: 'owner@example.test' } });
  await settle(() => local.output().includes('#reset-password='));
  assert.match(local.output(), /\[account email\] To: owner@example\.test\nSubject: Reset your Support Desk password/);
  const token = new RegExp(`${local.base}/desk#reset-password=([\\w-]{43})`).exec(local.output())[1];
  await local.call('/api/password-reset/complete', { body: { token, password: 'owner-chosen-password' } });
  await local.call('/api/login', { body: { email: 'owner@example.test', password: 'owner-server-password' }, status: 401 });
  await local.call('/api/login', { body: { email: 'owner@example.test', password: 'owner-chosen-password' } });
});
