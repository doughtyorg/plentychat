import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { configureDemoOAuth } from '../demo-oauth.mjs';
import { openStore } from '../store.mjs';

const app = { id: 'test-app', name: 'Synthetic app', redirectUri: 'http://127.0.0.1:30999/callback' };
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const consent = () => ({ response_type: 'code', client_id: app.id, redirect_uri: app.redirectUri, scope: 'contacts:read',
  state: randomBytes(32).toString('base64url'), code_challenge: challenge, code_challenge_method: 'S256' });
const exchange = (code, extra = {}) => new URLSearchParams({ grant_type: 'authorization_code', client_id: app.id,
  redirect_uri: app.redirectUri, code, code_verifier: verifier, ...extra });

test('API-002 installs a public demo app in two developer workspaces and limits both credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-demo-oauth-'));
  const database = join(directory, 'support.sqlite');
  const credentials = { username: 'owner', password: 'temporary-demo-oauth-test' };
  const store = await openStore(database, { username: credentials.username }, false, {});
  const first = await store.accounts.createWorkspace('Developer A', 1, 'developer');
  const second = await store.accounts.createWorkspace('Developer B', 1, 'developer');
  const contactA = await store.contacts.createContact(first.id, { name: 'Alpha visitor', email: 'alpha@example.test' });
  const contactB = await store.contacts.createContact(second.id, { name: 'Beta visitor', email: 'beta@example.test' });
  const invite = await store.accounts.invite(first.id, 'member@example.com', 'Fixture member');
  const { user: member } = await store.accounts.acceptInvitation(invite.token, null, null);
  const memberCookie = 'dripshipper_desk=' + (await store.accounts.newSession(member.id));

  const server = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
      SUPPORT_USER: credentials.username, SUPPORT_PASSWORD: credentials.password, SUPPORT_DEMO_OAUTH_APP: JSON.stringify(app) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
    server.stdout.on('data', chunk => {
      const port = /http:\/\/127\.0\.0\.1:(\d+)/.exec(chunk)?.[1];
      if (port) resolve('http://localhost:' + port);
    });
    server.once('error', reject);
    server.once('exit', () => reject(new Error(errors)));
  });
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const authorize = (params, workspace, session = cookie, decision = 'allow') => fetch(base + '/oauth/authorize', {
    method: 'POST', redirect: 'manual', headers: { Origin: base, Cookie: session },
    body: new URLSearchParams({ ...params, workspace, decision }),
  });
  const token = (code, extra, headers) => fetch(base + '/oauth/token', { method: 'POST', body: exchange(code, extra), headers });
  const contacts = (access, workspace, method = 'GET', headers = {}) => fetch(base + `/oauth/workspaces/${workspace}/contacts`, {
    method, headers: { Authorization: 'Bearer ' + access, ...headers },
  });
  const query = new URLSearchParams(consent());
  assert.equal((await fetch(base + '/oauth/authorize?' + query)).status, 401);
  assert.equal((await fetch(base.replace('localhost', '127.0.0.1') + '/oauth/authorize?' + query)).status, 404);
  assert.equal((await fetch(base + '/oauth/authorize?' + query, { headers: { Cookie: cookie, 'X-Forwarded-For': '192.0.2.5' } })).status, 404);
  const view = await fetch(base + '/oauth/authorize?' + query, { headers: { Cookie: cookie } });
  assert.equal(view.status, 200);
  assert.match(await view.text(), /Developer A/);
  const wrongCallback = await authorize({ ...consent(), redirect_uri: app.redirectUri + 'different' }, first.id);
  assert.equal(wrongCallback.status, 400);
  assert.equal(wrongCallback.headers.get('location'), null);
  assert.equal((await authorize(consent(), first.id, memberCookie)).status, 403);
  assert.equal((await authorize(consent(), 1)).status, 403);
  const cancelled = new URL((await authorize(consent(), first.id, cookie, 'deny')).headers.get('location'));
  assert.equal(cancelled.searchParams.get('error'), 'access_denied');

  async function install(workspace) {
    const request = consent();
    const reply = await authorize(request, workspace);
    assert.equal(reply.status, 303);
    const callback = new URL(reply.headers.get('location'));
    assert.equal(callback.origin + callback.pathname, app.redirectUri);
    assert.equal(callback.searchParams.get('state'), request.state);
    const code = callback.searchParams.get('code');
    assert.equal((await token(code, { code_verifier: 'a'.repeat(43) })).status, 400);
    assert.equal((await token(code, {}, { Origin: 'https://storefront.example.test' })).status, 403);
    const issued = await token(code);
    assert.equal(issued.status, 200);
    assert.equal(issued.headers.get('cache-control'), 'private, no-store');
    const grant = await issued.json();
    assert.equal(grant.scope, 'contacts:read');
    return { code, access: grant.access_token };
  }

  const alpha = await install(first.id);
  const beta = await install(second.id);
  assert.notEqual(alpha.access, beta.access);
  assert.deepEqual((await (await contacts(alpha.access, first.id)).json()).contacts, [{ id: contactA, name: 'Alpha visitor' }]);
  assert.deepEqual((await (await contacts(beta.access, second.id)).json()).contacts, [{ id: contactB, name: 'Beta visitor' }]);
  for (const [access, foreign] of [[alpha.access, second.id], [beta.access, first.id], [alpha.access, 1]])
    assert.equal((await contacts(access, foreign)).status, 404);
  assert.equal((await contacts(alpha.access, first.id, 'POST')).status, 403);
  assert.equal((await contacts(alpha.access, first.id, 'GET', { Origin: 'https://storefront.example.test' })).status, 403);

  const db = new DatabaseSync(database);
  t.after(() => db.close());
  const digests = db.prepare('SELECT digest,code_digest FROM demo_oauth_tokens').all();
  assert.equal(digests.length, 2);
  for (const raw of [alpha.code, beta.code, alpha.access, beta.access]) assert.ok(!JSON.stringify(digests).includes(raw));
  assert.equal((await token(alpha.code)).status, 400);
  assert.equal((await contacts(alpha.access, first.id)).status, 401);
  assert.equal((await contacts(beta.access, second.id)).status, 200);

  const revoke = await fetch(base + `/api/workspaces/${second.id}/demo-oauth`, { method: 'DELETE', headers: { Origin: base, Cookie: cookie } });
  assert.equal(revoke.status, 200);
  assert.equal((await contacts(beta.access, second.id)).status, 401);
});

test('API-002 rejects expired codes and tokens and is disabled outside the local demo', async () => {
  const config = JSON.stringify(app);
  assert.equal(configureDemoOAuth(config, false), null);
  assert.throws(() => configureDemoOAuth(JSON.stringify({ ...app, redirectUri: 'http://localhost:30999/callback' }), true), /fixed HTTP callback/);
  const store = await openStore(':memory:', { username: 'owner' }, false, {}, undefined, undefined, configureDemoOAuth(config, true));
  const workspace = await store.accounts.createWorkspace('Developer Fixture', 1, 'developer');
  const now = Date.now();
  const late = await store.demoOAuth.issue(workspace.id, 1, consent(), now);
  assert.equal((await store.demoOAuth.exchange(exchange(late), now + 120_000)).error, 'invalid_grant');
  const code = await store.demoOAuth.issue(workspace.id, 1, consent(), now);
  const token = (await store.demoOAuth.exchange(exchange(code), now)).access_token;
  assert.ok(await store.demoOAuth.token(token, now + 3_599_999));
  assert.equal(await store.demoOAuth.token(token, now + 3_600_000), undefined);
});
