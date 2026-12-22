import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { samlTestIdentityProvider } from '../test-support/saml-idp.mjs';
import { openStore } from '../store.mjs';
import { scimSchema } from '../workspace-scim.mjs';

test('SEC-001 enforces workspace SAML for a provisioned teammate using a signed local identity provider', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-saml-'));
  const idp = samlTestIdentityProvider(directory);
  const database = join(directory, 'support.sqlite');
  const admin = { username: 'owner', password: 'synthetic-saml-administrator' };
  const user = { username: 'saml-provisioned', email: 'saml-provisioned@example.test', password: 'synthetic-saml-teammate' };
  const subject = 'directory-saml-person';
  const store = await openStore(database, { username: admin.username }, false, {});
  const workspace = await store.accounts.createWorkspace('SAML test organization', 1, 'developer');
  const other = await store.accounts.createWorkspace('Separate test organization', 1);
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: admin.username, SUPPORT_PASSWORD: admin.password },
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
    server.stderr.on('data', data => { errors += data; });
    server.stdout.on('data', data => { const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data); if (match) resolve(match[0]); });
    server.once('exit', () => reject(new Error(errors)));
  });
  const api = `/api/workspaces/${workspace.id}`;
  const path = '/saml/' + workspace.slug;
  const readCookie = reply => reply.headers.getSetCookie()[0]?.split(';')[0];
  const get = (path, cookie) => fetch(base + path, { redirect: 'manual', headers: { ...(cookie && { Cookie: cookie }) } });
  const post = (path, body, cookie) => fetch(base + path, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json',
    ...(cookie && { Cookie: cookie }) }, body: JSON.stringify(body) });
  async function expect(reply, code) {
    const response = await reply;
    if (response.status !== code) assert.fail(`Expected ${code}, received ${response.status} ${await response.text()}`);
    return response;
  }
  const owner = readCookie(await expect(post('/api/login', admin), 200));
  const config = { idpIssuer: idp.issuer, entryPoint: base + '/test-fixture/idp', certificate: idp.certificate };
  await expect(post(api + '/saml', config, owner), 200);
  await expect(post(api + '/saml/bind', { user: 1, subject: 'directory-owner' }, owner), 200);
  await expect(post(api + '/saml/enforce', { enabled: true }, owner), 409);
  const metadata = await expect(get(path + '/metadata'), 200);
  assert.match(await metadata.text(), /AssertionConsumerService/);

  const scimKey = await (await expect(post(api + '/scim', { enabled: true }, owner), 200)).json();
  const scim = (route, method, body) => fetch(scimKey.endpoint + route, { method, headers: { Authorization: 'Bearer ' + scimKey.secret,
    'Content-Type': 'application/scim+json' }, body: JSON.stringify(body) });
  const provisioned = await (await expect(scim('/Users', 'POST', { schemas: [scimSchema.user], userName: user.username, password: user.password,
    emails: [{ value: user.email, primary: true }], externalId: subject, displayName: 'Provisioned teammate' }), 201)).json();
  const group = await (await expect(scim('/Groups', 'POST', { schemas: [scimSchema.group], displayName: 'Organization staff',
    members: [{ value: provisioned.id }] }), 201)).json();
  const mapping = await fetch(base + api + `/scim/groups/${group.id}`, { method: 'PATCH', headers: { Cookie: owner, Origin: base,
    'Content-Type': 'application/json' }, body: JSON.stringify({ mapping: 'full' }) });
  await expect(mapping, 200);
  const userId = (await store.accounts.findUser(user.username)).id;
  const invitation = await store.accounts.invite(other.id, user.email, 'Provisioned teammate');
  assert.ok(await store.accounts.acceptInvitation(invitation.token, userId, null));

  async function start(cookie) {
    const response = await expect(get(path + '/login', cookie), 303);
    const query = idp.request(response.headers.get('location'));
    return { query, stateCookie: readCookie(response) };
  }

  async function complete(flow, assertion, cookie = '', includeCookie = true) {
    const cookies = [cookie, ...(includeCookie ? [flow.stateCookie] : [])].filter(Boolean).join('; ');
    return fetch(base + path + '/consume', { redirect: 'manual', method: 'POST', headers: { Cookie: cookies },
      body: new URLSearchParams({ RelayState: flow.query.state, SAMLResponse: assertion }) });
  }

  const setup = await start(owner);
  const ownerSaml = readCookie(await expect(complete(setup, idp.response(setup.query, 'directory-owner'), owner), 303));
  await expect(post(api + '/saml/enforce', { enabled: true }, ownerSaml), 200);
  const passwordSession = readCookie(await expect(post('/api/login', { email: user.email, password: user.password }), 200));
  await expect(get(api + '/inbox', passwordSession), 403);
  await expect(get(api + '/inbox/stream', passwordSession), 403);
  await expect(get(`/api/workspaces/${other.id}/inbox`, passwordSession), 200);

  for (const override of [{ recipient: base + '/wrong' }, { destination: base + '/wrong' }, { audience: 'urn:wrong' },
    { issuer: 'urn:wrong' }, { requestId: '_different' }, { expires: Date.now() - 1_000 }]) {
    const pending = await start();
    await expect(complete(pending, idp.response(pending.query, subject, override)), 401);
  }
  const unbound = await start();
  await expect(complete(unbound, idp.response(unbound.query, 'unbound')), 403);
  const valid = await start(passwordSession);
  const signed = idp.response(valid.query, subject);
  await expect(complete(valid, signed, passwordSession, false), 401);
  const signedIn = await expect(complete(valid, signed, passwordSession), 303);
  assert.equal(signedIn.headers.get('location'), `/desk?workspace=${workspace.id}`);
  const memberCookie = readCookie(signedIn);
  await expect(complete(valid, signed, passwordSession), 401);
  const inbox = await (await expect(get(api + '/inbox', memberCookie), 200)).json();
  assert.equal(inbox.user.username, user.username);
  await expect(get(`/api/workspaces/${other.id}/inbox`, memberCookie), 200);
  await expect(get(api + '/inbox', passwordSession), 401);
  const independent = await start();
  const limited = readCookie(await expect(complete(independent, idp.response(independent.query, subject)), 303));
  await expect(get(api + '/inbox', limited), 200);
  await expect(get(`/api/workspaces/${other.id}/inbox`, limited), 403);
  await expect(get('/api/account/two-factor', limited), 403);
  await expect(post('/api/workspaces', { name: 'Unavailable to SAML-only session' }, limited), 403);
});
