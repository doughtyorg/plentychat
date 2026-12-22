import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { scimSchema } from '../workspace-scim.mjs';

test('SEC-002 provisions a synthetic teammate, maps groups to roles and seats, and fails closed during offboarding', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-scim-'));
  const database = join(directory, 'support.sqlite');
  const owner = { username: 'owner', name: 'Fixture administrator' };
  const password = 'test-scim-local-owner';
  const teammate = { username: 'scim-teammate', email: 'scim-teammate@example.test', password: 'test-scim-teammate' };
  const credentials = { email: teammate.email, password: teammate.password };
  const store = await openStore(database, owner, false, {});
  const other = await store.accounts.createWorkspace('Independent workspace', 1);
  const main = await store.accounts.workspaceById(1);
  const server = spawn(process.execPath, ['server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: owner.username,
    SUPPORT_AGENT_NAME: owner.name, SUPPORT_PASSWORD: password,
  } });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', chunk => { errors += chunk; });
    server.stdout.on('data', chunk => { const url = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk); if (url) resolve(url[0]); });
    server.once('exit', () => reject(new Error(errors)));
  });
  const login = async (account, status = 200) => {
    const response = await fetch(base + '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify(account) });
    assert.equal(response.status, status);
    return { workspaces: (await response.json()).workspaces, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  const { cookie: ownerCookie } = await login({ username: owner.username, password });
  const api = `/api/workspaces/${main.id}`;
  const admin = async (path, method = 'GET', data, status = 200, cookie = ownerCookie) => {
    const response = await fetch(base + path, { method, headers: { Origin: base, Cookie: cookie, ...(data && { 'Content-Type': 'application/json' }) },
      body: data && JSON.stringify(data) });
    const result = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
    return result;
  };
  const { secret, endpoint } = await admin(api + '/scim', 'POST', { enabled: true });
  assert.match(secret, /^scim_/);
  assert.equal((await admin(api + '/scim')).secret, undefined);
  const scim = async (path, method = 'GET', data, status = 200, target = endpoint) => {
    const response = await fetch(target + path, { method, headers: { Authorization: 'Bearer ' + secret,
      ...(data && { 'Content-Type': 'application/scim+json' }) }, body: data && JSON.stringify(data) });
    const result = status === 204 ? null : await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(result)}`);
    if (result) assert.match(response.headers.get('content-type'), /^application\/scim\+json/);
    return result;
  };
  const group = name => scim('/Groups', 'POST', { schemas: [scimSchema.group], displayName: name }, 201);
  const operation = (path, Operations, status = 200) => scim(path, 'PATCH', { schemas: [scimSchema.patch], Operations }, status);
  const map = (resource, mapping) => admin(api + `/scim/groups/${resource.id}`, 'PATCH', { mapping });
  assert.equal((await scim('/ServiceProviderConfig')).patch.supported, true);
  await scim('/Users', 'GET', null, 401, base + `/scim/v2/${other.slug}`);
  await scim('/Users', 'POST', { schemas: [scimSchema.user], userName: owner.username }, 409);
  const created = await scim('/Users', 'POST', { schemas: [scimSchema.user], userName: teammate.username,
    password: teammate.password, displayName: 'Synthetic SCIM teammate', externalId: 'managed-001',
    emails: [{ value: 'work-alias@example.test' }, { value: teammate.email, primary: true }] }, 201);
  assert.equal(created.password, undefined);
  assert.deepEqual(created.emails, [{ value: teammate.email, primary: true }]);
  assert.equal(created.active, true);
  await login(credentials, 401);
  assert.equal((await scim('/Users?filter=' + encodeURIComponent('externalId eq "managed-001"'))).totalResults, 1);
  const user = (await store.accounts.findUser(teammate.username)).id;
  const elevated = await group('Test directory leads');
  const limited = await group('Test directory collaborators');
  await map(elevated, 'owner');
  await map(limited, 'limited');
  const member = { value: created.id };
  await operation('/Groups/' + elevated.id, [{ op: 'add', path: 'members', value: [member] }]);
  const original = await login(credentials);
  assert.equal(original.workspaces[0].role, 'owner');
  assert.equal(original.workspaces[0].seat, 'full');
  await admin(api + '/scim', 'POST', { enabled: true }, 403, original.cookie);
  const conversation = (await store.startChat(main.id, { name: 'Synthetic visitor', email: 'guest@example.test', message: 'Help' })).conversation.id;
  await store.changeConversation(main.id, conversation, 1, { assignee: user });
  await operation('/Groups/' + limited.id, [{ op: 'add', path: 'members', value: [member] }]);
  assert.equal(await store.accounts.member(main.id, user), undefined);
  await login(credentials, 401);
  assert.equal((await store.conversation(main.id, conversation, 1)).assignee, null);
  await operation('/Groups/' + elevated.id, [{ op: 'remove', path: `members[value eq "${created.id}"]` }]);
  const changed = await login(credentials);
  assert.equal(changed.workspaces[0].role, 'member');
  assert.equal(changed.workspaces[0].seat, 'limited');
  await admin(api + '/inbox', 'GET', undefined, 403, changed.cookie);
  await admin(api + '/limited-inbox', 'GET', undefined, 200, changed.cookie);
  await admin(api + '/limited-inbox', 'GET', undefined, 404, original.cookie);

  const invite = await store.accounts.invite(other.id, teammate.email, 'Synthetic SCIM teammate');
  assert.ok(await store.accounts.acceptInvitation(invite.token, user, null));
  await operation('/Users/' + created.id, [{ op: 'replace', value: { active: false } }]);
  assert.equal(await store.accounts.member(main.id, user), undefined);
  assert.equal((await login(credentials)).workspaces[0].id, other.id);
  assert.match(JSON.stringify(await admin(api + '/workspace-security/audit?q=SCIM')), /SCIM changed teammate access/);
  await scim('/Users/' + created.id, 'DELETE', undefined, 204);
  await scim('/Users/' + created.id, 'GET', undefined, 404);
  await admin(api + '/scim', 'POST', { enabled: false });
  await scim('/Users', 'GET', undefined, 401);
});
