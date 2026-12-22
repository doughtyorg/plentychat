import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openMailboxes } from '../mailboxes.mjs';
import { openStore } from '../store.mjs';

test('ADM-008 isolates developer preview, contacts, app installations and delivery settings', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-workspace-sandbox-'));
  const database = join(directory, 'support.sqlite');
  const owner = { username: 'owner', name: 'Test owner' };
  const password = 'local-workspace-sandbox-test';
  const store = await openStore(database, owner, false, {});
  const live = await store.accounts.createWorkspace('Live fixture', 1);
  const customer = { name: 'Synthetic customer', email: 'live-fixture@example.test' };
  const liveThread = (await store.startChat(live.id, { ...customer, message: 'Live conversation' })).conversation.id;
  const unrelated = await store.accounts.invite(live.id, 'unrelated@example.com', 'Unrelated person');
  const { user: nonmember } = await store.accounts.acceptInvitation(unrelated.token, null, null);

  const server = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
      SUPPORT_USER: owner.username, SUPPORT_AGENT_NAME: owner.name, SUPPORT_PASSWORD: password },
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
    server.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    server.once('error', reject);
    server.once('exit', () => reject(new Error(errors)));
  });

  const request = (path, { body, cookie, method = 'GET', origin = base } = {}) => fetch(base + path, {
    method, headers: { Origin: origin, ...(cookie && { Cookie: cookie }), ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const login = await request('/api/login', { method: 'POST', body: { username: owner.username, password } });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const unauthorizedCookie = 'dripshipper_desk=' + (await store.accounts.newSession(nonmember.id));
  const create = await request('/api/workspaces', { method: 'POST', cookie, body: { name: 'Release sandbox', environment: 'developer' } });
  assert.equal(create.status, 201);
  const workspace = await create.json();
  assert.equal(workspace.environment, 'developer');
  assert.equal((await store.accounts.workspaceById(workspace.id)).environment, 'developer');
  const api = `/api/workspaces/${workspace.id}`;
  const query = `?workspace=${workspace.slug}`;
  const read = async (path, session = cookie) => (await request(path, { cookie: session })).json();
  const post = (path, body) => request(path, { method: 'POST', cookie, body });

  assert.equal((await request('/chat' + query, { cookie })).status, 200);
  assert.equal((await request('/chat' + query)).status, 404);
  assert.equal((await request('/chat' + query, { cookie: unauthorizedCookie })).status, 404);
  assert.equal((await request('/widget' + query, { cookie })).status, 404);
  assert.equal((await request('/api/widget/config' + query, { cookie, origin: 'https://shop.example.test' })).status, 404);
  assert.equal((await request('/api/widget/config' + query, { cookie })).headers.get('x-robots-tag'), 'noindex');
  assert.equal((await request(`/widget?workspace=${live.slug}`)).status, 200);
  assert.deepEqual((await read(api + '/inbox')).conversations, []);
  assert.equal((await request(api + '/inbox/' + liveThread, { cookie })).status, 404);

  const installed = await post(api + '/messenger-apps', { app: 'scheduling', installed: true });
  assert.equal(installed.status, 200);
  assert.equal((await installed.json()).apps[0].installed, true);
  assert.equal((await read(`/api/workspaces/${live.id}/messenger-apps`)).apps[0].installed, false);
  const start = await post('/api/widget/start' + query, { ...customer, message: 'Developer conversation' });
  assert.equal(start.status, 201);
  const { thread } = await start.json();
  assert.equal((await post(`${api}/inbox/${thread.id}/messages`, { message: 'Private test reply' })).status, 201);
  const devThread = await read(`${api}/inbox/${thread.id}`);
  assert.deepEqual(devThread.messages.map(message => message.body), ['Developer conversation', 'Private test reply']);
  assert.deepEqual((await read(`/api/workspaces/${live.id}/inbox/${liveThread}`)).messages.map(message => message.body), ['Live conversation']);

  assert.equal((await read(api + '/email')).sender.mode, 'unavailable');
  assert.equal((await read(`/api/workspaces/${live.id}/email`)).sender.mode, 'demo');
  assert.equal((await read(api + '/sequences')).webhookConfigured, false);
  assert.equal((await read(`/api/workspaces/${live.id}/sequences`)).webhookConfigured, true);
  const denied = [
    ['/inbox', { channel: 'email', address: customer.email, subject: 'Fixture', message: 'Fixture email', requestId: 'denied' }],
    ['/outbound/test-email', { address: customer.email, subject: 'Fixture', body: 'Fixture email' }],
    ['/email/demo', {}],
    ['/event-webhooks', { endpoint: 'http://127.0.0.1:1/test', topic: 'contact.created' }],
    ['/sequences', { name: 'Prohibited webhook', trigger: { kind: 'event', target: 'fixture' },
      steps: [{ kind: 'webhook', title: 'Fixture', endpoint: 'http://127.0.0.1:1/test', fields: [{ key: 'name', field: 'name' }] }] }],
  ];
  for (const [path, body] of denied) {
    const result = await post(api + path, body);
    assert.equal(result.status, 409, `${path} ${await result.text()}`);
  }
  await assert.rejects(() => openMailboxes(JSON.stringify([{ workspace: workspace.slug, host: '127.0.0.1',
    address: customer.email, username: 'fixture', password: 'fixture' }]), false, store.accounts, store.emailInbox, () => {}),
  /Developer workspaces cannot connect to IMAP accounts/);
});
