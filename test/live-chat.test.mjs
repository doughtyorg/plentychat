import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../store.mjs';
import { richArticleBody } from '../public/article-content.js';
import { resolveArticleEmbed } from '../public/article-embeds.js';
import { selfHosted } from '../edition.mjs';


async function startServer(database, widgetOrigins = '', env = {}) {
  const processEnv = {
    ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
    SUPPORT_USER: 'test', SUPPORT_PASSWORD: 'test-password', SUPPORT_ORIGIN: '', WIDGET_ALLOWED_ORIGINS: widgetOrigins,
    SUPPORT_SERVICE_NAME: '', SUPPORT_WORKSPACE_NAME: '', SUPPORT_CALLS: '', ...env,
  };
  const child = spawn(process.execPath, ['server.mjs'], { env: processEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', data => { output += data; });
    child.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data.toString());
      if (url) resolve(url[0]);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(output)));
  });
  return {
    base,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    },
  };
}

const auth = `Basic ${Buffer.from('test:test-password').toString('base64')}`;

async function call(base, path, { status = 200, method = 'GET', payload, cookie, authorization, origin = base } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (authorization) headers.Authorization = authorization;
  if (method !== 'GET') headers.Origin = origin;
  if (payload) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: payload && JSON.stringify(payload) });
  const content = await response.text();
  const body = content ? JSON.parse(content) : null;
  assert.equal(response.status, status, JSON.stringify(body));
  const setCookie = response.headers.get('set-cookie');
  return { body, cookie: setCookie?.split(';')[0], setCookie };
}

test('only a paid workspace can hide Powered by PlentyChat from its Messenger', { timeout: 15000, skip: selfHosted() && 'needs Pro without a license' }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-powered-by-'));
  const database = join(dir, 'support.sqlite');
  const server = await startServer(database);
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const { cookie } = await call(server.base, '/api/login', {
    method: 'POST', payload: { username: 'test', password: 'test-password' },
  });
  const request = (path, options) => call(server.base, path, { cookie, ...options });
  const branding = '/api/workspaces/1/messenger-branding';
  const widgetConfig = async () => (await call(server.base, '/api/widget/config')).body;

  assert.deepEqual((await request(branding)).body, { plan: 'free', canHide: false, hidePoweredBy: false });
  assert.equal((await widgetConfig()).poweredBy, true);
  const refused = await request(branding, { method: 'PATCH', payload: { hidePoweredBy: true }, status: 402 });
  assert.equal(refused.body.error, 'Upgrade to Pro to hide “Powered by PlentyChat”.');
  await call(server.base, branding, { method: 'PATCH', payload: { hidePoweredBy: true }, status: 401 });
  assert.equal((await widgetConfig()).poweredBy, true);

  const db = new DatabaseSync(database);
  t.after(() => db.close());
  db.prepare("INSERT INTO workspace_plans(workspace_id, plan, updated_at) VALUES (1, 'paid', 0)").run();
  assert.deepEqual((await request(branding, { method: 'PATCH', payload: { hidePoweredBy: true } })).body,
    { plan: 'paid', canHide: true, hidePoweredBy: true });
  assert.equal((await widgetConfig()).poweredBy, false);
  db.prepare("UPDATE workspace_plans SET plan = 'free' WHERE workspace_id = 1").run();
  assert.equal((await widgetConfig()).poweredBy, true, 'a workspace back on the free plan shows the link again');
});

test('event webhooks and data connectors stay hidden and unreachable until the server sets them up', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-integrations-off-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const off = { SUPPORT_WEBHOOK_HOSTS: '', SUPPORT_DATA_CONNECTOR_HOSTS: '', SUPPORT_DATA_CONNECTOR_CREDENTIALS: '' };
  let server = await startServer(join(dir, 'support.sqlite'), '', off);
  const signIn = async () => (await call(server.base, '/api/login', {
    method: 'POST', payload: { username: 'test', password: 'test-password' } })).cookie;
  let cookie = await signIn();
  let [workspace] = (await call(server.base, '/api/session', { cookie })).body.workspaces;
  assert.equal(workspace.eventWebhooks, undefined, 'Settings hides Event webhooks');
  assert.equal(workspace.dataConnectors, undefined, 'Settings and the AI Agent hide data connectors');
  for (const [path, method = 'GET', payload] of [
    ['/event-webhooks'], ['/event-webhooks', 'POST', { endpoint: 'https://hooks.example.com/bettercom', topic: 'contact.created' }],
    ['/event-webhooks/1', 'PATCH', { active: false }], ['/data-connectors'],
    ['/data-connectors', 'POST', { name: 'Orders' }], ['/data-connectors/1/test', 'POST', { value: 'x' }],
  ]) {
    const { body } = await call(server.base, '/api/workspaces/1' + path, { method, payload, cookie, status: 404 });
    assert.equal(body.error, 'Page not found.', `${method} ${path}`);
  }
  await server.stop();

  server = await startServer(join(dir, 'support.sqlite'), '', {
    SUPPORT_WEBHOOK_HOSTS: 'hooks.example.com', SUPPORT_DATA_CONNECTOR_HOSTS: 'lookup.example.com',
    SUPPORT_DATA_CONNECTOR_CREDENTIALS: JSON.stringify({ orders: {
      workspace: 'support-workspace', endpoint: 'https://lookup.example.com/orders', token: 'lookup-token-123' } }),
  });
  t.after(() => server.stop());
  cookie = await signIn();
  [workspace] = (await call(server.base, '/api/session', { cookie })).body.workspaces;
  assert.equal(workspace.eventWebhooks, true);
  assert.equal(workspace.dataConnectors, true);
  assert.equal((await call(server.base, '/api/workspaces/1/event-webhooks', { cookie })).body.configured, true);
  assert.deepEqual((await call(server.base, '/api/workspaces/1/data-connectors', { cookie })).body.connectors, []);
});

test('calls stay hidden and unreachable unless the server turns them on', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-calls-off-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const { cookie } = await call(server.base, '/api/login', {
    method: 'POST', payload: { username: 'test', password: 'test-password' },
  });
  const config = (await call(server.base, '/api/widget/config')).body;
  assert.equal(config.calls, undefined);
  assert.equal(config.callRequests, undefined);
  const { workspaces: [workspace] } = (await call(server.base, '/api/session', { cookie })).body;
  assert.equal(workspace.calls, undefined, 'the desk hides every call control');

  const { body: chat } = await call(server.base, '/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Caller', email: 'caller@example.test', message: 'Can someone call me?' } });
  const peer = randomUUID();
  await call(server.base, `/api/widget/call?id=${chat.thread.id}&peer=${peer}`, { method: 'POST', status: 404,
    authorization: 'Bearer ' + chat.token, payload: { action: 'request', mode: 'voice' } });
  await call(server.base, `/api/widget/call?id=${chat.thread.id}&peer=${peer}`, { status: 404, authorization: 'Bearer ' + chat.token });
  const workspacePath = '/api/workspaces/1';
  for (const [path, method = 'GET', payload] of [
    ['/reports/calls'], ['/reports/calls/requests', 'PATCH', { customerRequests: true }],
    ['/reports/calls/recording', 'PATCH', { enabled: true }], ['/reports/calls/browser-line'],
    ['/reports/calls/browser-line', 'PATCH', { enabled: true }], ['/reports/calls/tabs', 'POST', {}],
    ['/reports/calls/pin', 'POST', { id: peer, teammate: 1 }], [`/reports/calls/${peer}/supervision`],
    ['/inbox/browser-line'], [`/inbox/calls/${peer}/participation`], [`/inbox/${chat.thread.id}/call?peer=${peer}`],
    [`/inbox/${chat.thread.id}/call?peer=${peer}`, 'POST', { action: 'ready', mode: 'voice' }],
    [`/inbox/${chat.thread.id}/call-recordings`],
  ]) {
    const { body } = await call(server.base, workspacePath + path, { method, payload, cookie, status: 404 });
    assert.equal(body.error, 'Page not found.', path);
  }
  for (const path of ['/browser-line/support-workspace', '/api/browser-line/support-workspace']) {
    const response = await fetch(server.base + path);
    assert.equal(response.status, 404, path);
    await response.arrayBuffer();
  }
  const thread = await fetch(`${server.base}${workspacePath}/inbox/${chat.thread.id}`, { headers: { Cookie: cookie } });
  assert.equal(thread.status, 200, 'the rest of the inbox still works');
  await thread.arrayBuffer();
});

test('customers can request Messenger calls only after an owner turns call requests on', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-call-requests-'));
  const server = await startServer(join(dir, 'support.sqlite'), '', { SUPPORT_CALLS: '1' });
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const { cookie } = await call(server.base, '/api/login', {
    method: 'POST', payload: { username: 'test', password: 'test-password' },
  });
  const settings = '/api/workspaces/1/reports/calls/requests';
  const widgetConfig = async () => (await call(server.base, '/api/widget/config')).body;
  const { body: chat } = await call(server.base, '/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Caller', email: 'caller@example.test', message: 'Can someone call me?' } });
  const requestCall = status => call(server.base, `/api/widget/call?id=${chat.thread.id}&peer=${randomUUID()}`,
    { method: 'POST', status, authorization: 'Bearer ' + chat.token, payload: { action: 'request', mode: 'voice' } });

  assert.equal((await widgetConfig()).calls, true);
  assert.equal((await call(server.base, '/api/session', { cookie })).body.workspaces[0].calls, true);
  assert.equal((await widgetConfig()).callRequests, false, 'new workspaces hide the Messenger call button');
  assert.deepEqual((await call(server.base, '/api/workspaces/1/reports/calls', { cookie })).body.requests, { customerRequests: false });
  assert.equal((await requestCall(403)).body.error, 'Calls are not available in this Messenger.');

  await call(server.base, settings, { method: 'PATCH', payload: { customerRequests: true }, status: 401 });
  await call(server.base, settings, { method: 'PATCH', cookie, payload: { customerRequests: 'on' }, status: 400 });
  assert.deepEqual((await call(server.base, settings, { method: 'PATCH', cookie, payload: { customerRequests: true } })).body,
    { customerRequests: true });
  assert.equal((await widgetConfig()).callRequests, true);
  assert.equal((await requestCall(200)).body.waiting, true);

  await call(server.base, settings, { method: 'PATCH', cookie, payload: { customerRequests: false } });
  assert.equal((await widgetConfig()).callRequests, false);
});

test('the workspace header logo follows the saved default Messenger brand', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-workspace-logo-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const { cookie } = await call(server.base, '/api/login', {
    method: 'POST', payload: { username: 'test', password: 'test-password' },
  });
  const request = (path, options) => call(server.base, path, { cookie, ...options });
  const workspace = async () => (await request('/api/session')).body.workspaces.find(item => item.id === 1);
  const brands = '/api/workspaces/1/messenger-brands';
  const encoded = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l5cAAAAASUVORK5CYII=';
  const logo = { type: 'image/png', encoded };
  const save = async (payload, previous) => (await request(previous ? `${brands}/${previous.id}` : brands, {
    status: previous ? 200 : 201, method: previous ? 'PATCH' : 'POST',
    payload: { ...previous, ...payload },
  })).body;

  const storefront = await save({ name: 'Coffee storefront', origin: 'https://coffee.example.test', logo });
  assert.equal(storefront.workspaceLogoUrl, null);
  assert.equal((await workspace()).logoUrl, undefined);

  const brand = await save({ name: 'Workspace default', origin: '', logo });
  assert.ok(brand.workspaceLogoUrl);
  assert.equal((await workspace()).logoUrl, brand.workspaceLogoUrl);
  await call(server.base, brand.workspaceLogoUrl, { status: 401 });
  const image = await fetch(server.base + brand.workspaceLogoUrl, { headers: { Cookie: cookie } });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), encoded);

  const moved = await save({ origin: 'https://moved.example.test' }, brand);
  assert.equal(moved.workspaceLogoUrl, null);
  assert.equal((await workspace()).logoUrl, undefined);

  const promoted = await save({ origin: '' }, storefront);
  assert.ok(promoted.workspaceLogoUrl);
  assert.notEqual(promoted.workspaceLogoUrl, brand.workspaceLogoUrl);
  const replaced = await save({ logo }, promoted);
  assert.notEqual(replaced.workspaceLogoUrl, promoted.workspaceLogoUrl);
  assert.equal((await workspace()).logoUrl, replaced.workspaceLogoUrl);
  assert.equal((await save({ logo: null }, replaced)).workspaceLogoUrl, null);
  assert.equal((await workspace()).logoUrl, undefined);
  await request(replaced.workspaceLogoUrl, { status: 404 });
});

test('live chat reaches the inbox, isolates visitor sessions, and persists after restart', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-chat-'));
  const file = join(dir, 'support.sqlite');
  const shop = 'https://store.example.com';
  let server;
  const stream = new AbortController();
  t.after(async () => {
    stream.abort();
    await server?.stop();
    await rm(dir, { recursive: true, force: true });
  });
  server = await startServer(file, shop);

  async function request(path, { as, method = 'GET', payload, origin = server.base, status = 200 } = {}) {
    const headers = {};
    if (as === 'agent') headers.Authorization = auth;
    else if (as) headers.Authorization = `Bearer ${as}`;
    if (payload) Object.assign(headers, { 'Content-Type': 'application/json', Origin: origin });
    const response = await fetch(server.base + path, { method, headers, body: payload && JSON.stringify(payload) });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }

  await request('/api/inbox', { status: 401 });
  assert.deepEqual((await request('/api/inbox', { as: 'agent' })).conversations, []);
  // The self-hosted edition has no website of its own: / opens the desk.
  if (!selfHosted()) {
    const home = await fetch(server.base + '/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('Content-Security-Policy'), /frame-src 'self';/);
    const homepage = await home.text();
    assert.match(homepage, /<title>PlentyChat[^<]*<\/title>[\s\S]*href="\/desk"/);
    assert.match(homepage, /rel="icon" href="\/favicon\.ico\?v=plentychat"/);
    assert.match(homepage, /<script src="\/embed\.js" data-article-preview defer>/);
    for (const [path, type] of [['/home.css', 'text/css'], ['/home.js', 'text/javascript']]) {
      const asset = await fetch(server.base + path);
      assert.equal(asset.status, 200);
      assert.ok(asset.headers.get('Content-Type').startsWith(type));
    }
    const customerLogos = ['dripshipper', 'nichestar', 'logscout'];
    for (const customer of customerLogos) assert.ok(homepage.includes(`src="/customers/${customer}.webp"`));
    const imageAssets = [
      ['/plentychat-mark.png', 'image/png'],
      ['/favicon.ico', 'image/x-icon'],
      ...customerLogos.map(customer => [`/customers/${customer}.webp`, 'image/webp']),
    ];
    for (const [path, type] of imageAssets) {
      const asset = await fetch(server.base + path);
      assert.equal(asset.status, 200);
      assert.equal(asset.headers.get('Content-Type'), type);
      await asset.arrayBuffer();
    }
  }
  const desk = await fetch(server.base + '/desk');
  assert.equal(desk.status, 200);
  assert.match(desk.headers.get('Content-Security-Policy'), /frame-src https:\/\/www\.youtube-nocookie\.com/);
  assert.match(await desk.text(), /data-service-name="Support Desk"/);
  const widgetConfig = await request('/api/widget/config');
  assert.equal(widgetConfig.name, 'Support Workspace');
  assert.equal(widgetConfig.poweredBy, true, 'free-plan Messengers show Powered by PlentyChat');
  assert.equal((await request('/api/widget/config?workspace=support-workspace')).name, 'Support Workspace');
  await request('/api/widget/config?workspace=unknown', { status: 404 });
  const widget = await fetch(`${server.base}/widget`);
  assert.equal(widget.status, 200);
  assert.ok(widget.headers.get('Content-Security-Policy').endsWith("frame-ancestors 'self' " + shop));
  const widgetPage = await widget.text();
  assert.equal(widgetPage.match(/<p class="chat-powered-by"><a href="https:\/\/plentychat\.co\/\?utm_source=messenger&amp;utm_medium=powered_by" target="_blank" rel="noopener">/g)?.length, 3);
  assert.match(widgetPage, /<symbol id="plentychat-mark"/);
  const events = await fetch(`${server.base}/api/inbox/stream`, { headers: { Authorization: auth }, signal: stream.signal });
  assert.match(events.headers.get('Content-Type'), /text\/event-stream/);
  const reader = events.body.getReader();
  assert.match(Buffer.from((await reader.read()).value).toString(), /event: inbox/);

  const first = await request('/api/widget/start', { method: 'POST', payload: { name: 'Morgan', email: 'morgan@example.com', message: 'Where is my shipment?' }, status: 201 });
  assert.match(Buffer.from((await reader.read()).value).toString(), /event: inbox/);
  const second = await request('/api/widget/start', { method: 'POST', payload: { name: 'Avery', email: 'avery@example.com', message: 'Can I edit my labels?' }, status: 201 });
  assert.notEqual(first.token, second.token);
  const inbox = await request('/api/inbox', { as: 'agent' });
  const conversation = inbox.conversations.find(item => item.name === 'Morgan');
  const path = `/api/inbox/${conversation.id}`;
  assert.equal(conversation.unread, 1);
  assert.equal(conversation.assignee, null);
  assert.equal(inbox.conversations.length, 2);
  await request(path, { as: 'agent', method: 'PATCH', payload: { status: 'resolved' }, origin: 'https://untrusted.example', status: 403 });
  const assigned = await request(path, { as: 'agent', method: 'PATCH', payload: { status: 'waiting', assignee: 'owner', unread: 0 } });
  assert.equal(assigned.status, 'waiting');
  assert.equal(assigned.assignee, 1);
  assert.equal(assigned.unread, 0);
  await request(`${path}/messages`, { as: 'agent', method: 'POST', payload: { message: 'Can you send your order number?' }, status: 201 });

  const visitor = await request('/api/widget/thread', { as: first.token });
  assert.deepEqual(visitor.messages.map(message => message.sender), ['customer', 'agent']);
  assert.equal(visitor.reportRead, true);
  // The visitor reads the reply: teammates get a "seen" event and the conversation says which reply was seen.
  const reply = visitor.messages.at(-1).id;
  const seen = await fetch(`${server.base}/api/widget/seen?id=${conversation.id}`, { method: 'POST',
    headers: { Authorization: `Bearer ${first.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ through: reply }) });
  assert.equal(seen.status, 204);
  let streamed = '';
  while (!streamed.includes('"kind":"seen"')) streamed += Buffer.from((await reader.read()).value).toString();
  assert.match(streamed, new RegExp(`"kind":"seen","id":${conversation.id}`));
  assert.equal((await request(path, { as: 'agent' })).customerSeen.through, reply);
  await request(`/api/widget/seen?id=${conversation.id}`, { as: second.token, method: 'POST', payload: { through: reply }, status: 404 });
  assert.equal(visitor.messages.at(-1).body, 'Can you send your order number?');
  assert.equal(visitor.email, undefined);
  assert.equal((await request('/api/widget/thread', { as: second.token })).messages.length, 1);
  await request('/api/widget/thread', { as: 'bad-token', status: 401 });

  await request(path, { as: 'agent', method: 'PATCH', payload: { status: 'resolved' } });
  const followUp = await request('/api/widget/thread', { as: first.token, method: 'POST', payload: { message: 'Order DS-555' }, status: 201 });
  assert.equal(followUp.status, 'open');
  assert.equal((await request(path, { as: 'agent' })).unread, 1);

  stream.abort();
  await server.stop();
  server = await startServer(file);
  const unrestrictedWidget = await fetch(server.base + '/widget');
  assert.match(unrestrictedWidget.headers.get('Content-Security-Policy'), /frame-ancestors \*$/);
  await unrestrictedWidget.text();
  assert.equal((await request(path, { as: 'agent' })).assignee, 1);
  assert.equal((await request('/api/widget/thread', { as: first.token })).messages.at(-1).body, 'Order DS-555');
});

test('members can join multiple workspaces and receive private mentions in their own inbox', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-team-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });

  const request = (path, options) => call(server.base, path, options);

  const admin = await request('/api/login', { method: 'POST', payload: { username: 'test', password: 'test-password' } });
  assert.match(admin.setCookie, /HttpOnly; SameSite=Lax/);
  const asAdmin = { cookie: admin.cookie };
  const { body: separate } = await request('/api/workspaces', { ...asAdmin, method: 'POST', payload: { name: 'Merchant Success' }, status: 201 });
  const inbox = `/api/workspaces/${separate.id}/inbox`;
  const invites = `/api/workspaces/${separate.id}/invitations`;
  await request(inbox, { status: 401 });
  const { body: invite } = await request(invites, { ...asAdmin, method: 'POST', status: 201, payload: { name: 'Maya Chen', email: 'maya@example.com' } });
  const inviteCheck = await request('/api/invitations/check', { method: 'POST', payload: { token: invite.token } });
  assert.equal(inviteCheck.body.workspaceName, 'Merchant Success');
  const accept = { token: invite.token, password: 'maya-test-password' };
  const teammate = await request('/api/invitations/accept', { method: 'POST', payload: accept });
  await request('/api/invitations/accept', { method: 'POST', payload: accept, status: 404 });
  const asTeammate = { cookie: teammate.cookie };
  assert.deepEqual(teammate.body.workspaces.map(item => item.id), [separate.id]);
  await request('/api/workspaces/1/inbox', { ...asTeammate, status: 404 });
  await request(invites, { ...asTeammate, method: 'POST', payload: { name: 'Someone', email: 'someone@example.com' }, status: 403 });

  const { body: chat } = await request(`/api/widget/start?workspace=${separate.slug}`, {
    method: 'POST', payload: { name: 'Casey', email: 'casey@example.com', message: 'Can you check a sample order?' }, status: 201,
  });
  const { body: workspaceInbox } = await request(inbox, asAdmin);
  assert.equal(workspaceInbox.members.length, 2);
  const thread = workspaceInbox.conversations[0];
  const path = `${inbox}/${thread.id}`;
  await request(`/api/workspaces/1/inbox/${thread.id}`, { ...asAdmin, status: 404 });
  const asVisitor = { authorization: `Bearer ${chat.token}` };
  await request('/api/widget/thread', { ...asVisitor, status: 401 });
  const teammateId = teammate.body.user.id;
  await request(path, { ...asAdmin, method: 'PATCH', payload: { assignee: teammateId, unread: 0 } });
  const { body: teammateInbox } = await request(inbox, asTeammate);
  assert.equal(teammateInbox.conversations[0].assignee, teammateId);
  assert.equal(teammateInbox.conversations[0].unread, 1);

  const { body: internal } = await request(`${path}/messages`, { ...asAdmin, method: 'POST', status: 201,
    payload: { kind: 'note', message: '@Maya, please check this. @maya Thanks!' } });
  const note = internal.messages.at(-1);
  assert.equal(note.mentionHandles, 'maya');
  assert.equal(internal.mentionCount, 0);
  const { body: mentioned } = await request(path, asTeammate);
  assert.equal(mentioned.mentionCount, 1);
  assert.equal(mentioned.messages.at(-1).sender, 'note');
  const { body: customer } = await request(`/api/widget/thread?workspace=${separate.slug}`, asVisitor);
  assert.deepEqual(customer.messages.map(message => message.sender), ['customer']);
  const { body: beforeNote } = await request(path, { ...asTeammate, method: 'PATCH', payload: { unread: 0, seenThrough: note.id - 1 } });
  assert.equal(beforeNote.mentionCount, 1);
  const { body: afterNote } = await request(path, { ...asTeammate, method: 'PATCH', payload: { unread: 0, seenThrough: note.id } });
  assert.equal(afterNote.mentionCount, 0);
  assert.equal(afterNote.mentioned, 1);

  const { body: secondInvite } = await request('/api/workspaces/1/invitations', { ...asAdmin, method: 'POST', status: 201,
    payload: { name: 'Maya Chen', email: 'maya@example.com' } });
  await request('/api/invitations/accept', { method: 'POST', status: 401, payload: { token: secondInvite.token, password: 'wrong' } });
  const joinedAgain = await request('/api/invitations/accept', { ...asTeammate, method: 'POST', payload: { token: secondInvite.token } });
  assert.deepEqual(joinedAgain.body.workspaces.map(item => item.id), [1, separate.id]);
  await request(inbox, { ...asTeammate, status: 401 });
  await request('/api/logout', { cookie: joinedAgain.cookie, method: 'POST', payload: {} });
  await request(inbox, { cookie: joinedAgain.cookie, status: 401 });
});

test('the single-agent database migrates chats and read state into the initial workspace', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-migrate-'));
  const filename = join(dir, 'support.sqlite');
  const before = new DatabaseSync(filename);
  before.exec(`
    CREATE TABLE contacts (id INTEGER PRIMARY KEY, name TEXT, email TEXT, store TEXT, color INTEGER, created_at TEXT, token_hash TEXT);
    CREATE TABLE conversations (id INTEGER PRIMARY KEY, contact_id INTEGER REFERENCES contacts(id), subject TEXT, status TEXT, assignee TEXT, unread INTEGER, updated_at TEXT);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation_id INTEGER REFERENCES conversations(id), sender TEXT, body TEXT, created_at TEXT);
    INSERT INTO contacts VALUES (5, 'Legacy Customer', 'legacy@example.com', NULL, 1, '2026-01-01T00:00:00Z', NULL);
    INSERT INTO conversations VALUES (8, 5, 'Existing chat', 'waiting', 'owner', 0, '2026-01-01T01:00:00Z');
    INSERT INTO messages VALUES (12, 8, 'customer', 'Please help', '2026-01-01T00:00:00Z'), (13, 8, 'agent', 'I can help', '2026-01-01T01:00:00Z');
  `);
  before.close();
  const server = await startServer(filename);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const response = await fetch(`${server.base}/api/workspaces/1/inbox/8`, { headers: { Authorization: auth } });
  assert.equal(response.status, 200);
  const thread = await response.json();
  assert.equal(thread.subject, 'Existing chat');
  assert.equal(thread.assignee, 1);
  assert.equal(thread.status, 'waiting');
  assert.equal(thread.unread, 0);
  assert.equal(thread.profile.workspaceId, 1);
  assert.equal(thread.profile.email, 'legacy@example.com');
  assert.deepEqual(thread.messages.map(message => message.id), [12, 13]);
});

test('saved replies persist and respect workspace and teammate visibility', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-saved-replies-'));
  const file = join(dir, 'support.sqlite');
  let server;
  t.after(async () => {
    await server?.stop();
    await rm(dir, { recursive: true, force: true });
  });
  server = await startServer(file);
  const request = (path, options) => call(server.base, path, options);
  const asOwner = { authorization: auth };
  const list = '/api/workspaces/1/saved-replies';

  await request(list, { status: 401 });
  assert.deepEqual((await request(list, asOwner)).body.replies, []);
  const { body: invitation } = await request('/api/workspaces/1/invitations', { ...asOwner, method: 'POST', status: 201,
    payload: { name: 'Morgan Rivera', email: 'morgan@example.com' } });
  const { cookie } = await request('/api/invitations/accept', { method: 'POST',
    payload: { token: invitation.token, password: 'morgan-test-password' } });
  const teammate = { cookie };
  const { body: otherWorkspace } = await request('/api/workspaces', { ...asOwner, method: 'POST', status: 201,
    payload: { name: 'Separate workspace' } });

  const saved = { title: 'Order status', body: 'Hi {{first_name}}!\nWhat’s your order number?', visibility: 'shared' };
  const { body: shared } = await request(list, { ...asOwner, method: 'POST', status: 201, payload: saved });
  await request(list, { ...asOwner, method: 'POST', status: 409, payload: { ...saved, title: 'order STATUS' } });
  await request(list, { ...teammate, method: 'POST', status: 403, payload: saved });
  await request(`${list}/${shared.id}`, { ...teammate, method: 'PATCH', status: 403, payload: saved });

  const personal = { ...saved, visibility: 'personal' };
  const { body: personalReply } = await request(list, { ...teammate, method: 'POST', status: 201, payload: personal });
  assert.deepEqual((await request(list, asOwner)).body.replies.map(reply => reply.id), [shared.id]);
  assert.deepEqual((await request(list, teammate)).body.replies.map(reply => reply.id), [shared.id, personalReply.id]);
  await request(`${list}/${personalReply.id}`, { ...asOwner, method: 'DELETE', status: 404 });
  assert.deepEqual((await request(`/api/workspaces/${otherWorkspace.id}/saved-replies`, asOwner)).body.replies, []);
  await request(`/api/workspaces/${otherWorkspace.id}/saved-replies/${shared.id}`, { ...asOwner, method: 'DELETE', status: 404 });

  await request(`${list}/${personalReply.id}`, { ...teammate, method: 'PATCH',
    payload: { ...personal, title: 'My reusable reply' } });
  await server.stop();
  server = await startServer(file);
  const records = (await request(list, teammate)).body.replies;
  assert.deepEqual(records.map(reply => reply.title), ['My reusable reply', 'Order status']);
  assert.equal(records[1].body, saved.body);
  await request(`${list}/${personalReply.id}`, { ...teammate, method: 'DELETE' });
  assert.deepEqual((await request(list, teammate)).body.replies.map(reply => reply.id), [shared.id]);
});

test('teammates can send and save replies of up to 20,000 characters', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-long-replies-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const post = (path, payload, status = 201) => call(server.base, path, { authorization: auth, method: 'POST', status, payload });
  // Three bytes a character, more than the usual request size.
  const long = '答'.repeat(20_000);
  const { body: chat } = await call(server.base, '/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Morgan', email: 'morgan@example.com', message: 'How do I set up my store?' } });
  const messages = `/api/workspaces/1/inbox/${chat.thread.id}/messages`;
  assert.equal((await post(messages, { message: long })).body.messages.at(-1).body, long);
  assert.equal((await post(messages, { message: long, kind: 'note' })).body.messages.at(-1).body, long);
  assert.match((await post(messages, { message: long + '答' }, 400)).body.error, /up to 20,000 characters/);
  const seen = await call(server.base, `/api/widget/thread?id=${chat.thread.id}`, { authorization: 'Bearer ' + chat.token });
  assert.equal(seen.body.messages.at(-1).body, long);

  const saved = { title: 'Store setup', body: long, visibility: 'shared' };
  assert.equal((await post('/api/workspaces/1/saved-replies', saved)).body.body, long);
  await post('/api/workspaces/1/saved-replies', { ...saved, title: 'Too long', body: long + '答' }, 400);
});

test('only workspace owners can view, export, and restore teammates’ personal replies', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-personal-replies-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const owner = { authorization: auth };
  const workspace = '/api/workspaces/1';
  const library = `${workspace}/saved-replies`;
  const manage = `${library}/personal`;
  const { body: second } = await request('/api/workspaces', { ...owner, method: 'POST', status: 201,
    payload: { name: 'Second workspace' } });
  const secondPath = `/api/workspaces/${second.id}`;
  const secondManage = `${secondPath}/saved-replies/personal`;

  async function joinWorkspace(path, username, name, role = 'member') {
    const { body: invite } = await request(`${path}/invitations`, { ...owner, method: 'POST', status: 201,
      payload: { email: `${username}@example.test`, name, role } });
    const { cookie, body } = await request('/api/invitations/accept', { method: 'POST',
      payload: { token: invite.token, password: `${username}-test-password` } });
    return { id: body.user.id, cookie };
  }
  const morgan = await joinWorkspace(workspace, 'morgan', 'Morgan Rivera');
  const riley = await joinWorkspace(workspace, 'riley', 'Riley Singh');
  const casey = await joinWorkspace(secondPath, 'casey', 'Casey Brooks', 'owner');
  const title = 'Tracking & delivery';
  const body = 'Hi {{first_name}}!\nYour tracking number is {{ask:Tracking number}}.';
  const { body: personal } = await request(library, { ...morgan, method: 'POST', status: 201,
    payload: { title, body, visibility: 'personal', ownerId: riley.id } });
  assert.equal(personal.ownerId, morgan.id);
  const { body: shared } = await request(library, { ...owner, method: 'POST', status: 201,
    payload: { title, body: 'Shared response', visibility: 'shared' } });
  const { body: foreign } = await request(secondManage, { ...casey, method: 'POST', status: 201,
    payload: { ownerId: casey.id, title, body: 'Second workspace response' } });

  const { body: catalog } = await request(manage, owner);
  const expected = { ...personal, ownerName: 'Morgan Rivera', ownerUsername: 'morgan' };
  assert.deepEqual(catalog.replies, [expected]);
  assert.ok(catalog.teammates.some(teammate => teammate.id === morgan.id));
  assert.ok(!catalog.teammates.some(teammate => teammate.id === casey.id));
  assert.deepEqual((await request(secondManage, owner)).body.replies.map(reply => reply.id), [foreign.id]);

  await request(manage, { status: 401 });
  await request(manage, { ...morgan, status: 403 });
  await request(`${manage}/export`, { ...morgan, status: 403 });
  await request(manage, { ...morgan, method: 'POST', status: 403, payload: { ownerId: morgan.id, title, body } });
  await request(manage, { ...casey, status: 404 });
  await request(`${manage}/export`, { ...casey, status: 404 });
  for (const ownerId of [null, '1', casey.id]) {
    await request(manage, { ...owner, method: 'POST', status: 400, payload: { ownerId, title, body } });
  }
  await request(secondManage, { ...owner, method: 'POST', status: 400, payload: { ownerId: morgan.id, title, body } });
  await request(`${library}/${personal.id}`, { ...owner, method: 'PATCH', status: 404,
    payload: { title, body, visibility: 'shared' } });

  const response = await fetch(`${server.base}${manage}/export`, { headers: { Authorization: auth } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="plentychat-personal-replies.json"');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const exported = await response.json();
  assert.equal(exported.version, 1);
  assert.equal(exported.workspace.id, 1);
  assert.deepEqual(exported.replies, [expected]);

  const backup = exported.replies[0];
  await request(`${library}/${backup.id}`, { ...morgan, method: 'DELETE' });
  const payload = { ownerId: backup.ownerId, title: backup.title, body: backup.body };
  const { body: restored } = await request(manage, { ...owner, method: 'POST', status: 201, payload });
  assert.notEqual(restored.id, backup.id);
  assert.deepEqual(restored, { id: restored.id, ...payload });
  await request(manage, { ...owner, method: 'POST', status: 409, payload: { ...payload, title: title.toUpperCase(), body: 'Overwrite attempt' } });
  assert.deepEqual((await request(library, morgan)).body.replies, [shared, restored]);
  for (const viewer of [owner, riley]) assert.deepEqual((await request(library, viewer)).body.replies, [shared]);

  await request(`${workspace}/teammates/${morgan.id}`, { ...owner, method: 'DELETE' });
  const { body: afterRemoval } = await request(manage, owner);
  assert.deepEqual(afterRemoval.replies, [{ ...expected, id: restored.id }]);
  assert.ok(!afterRemoval.teammates.some(teammate => teammate.id === morgan.id));
  await request(manage, { ...owner, method: 'POST', status: 400, payload: { ...payload, title: 'Another reply' } });
});

test('contact profiles, typed attributes, and user notes persist inside their workspace', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-contact-profiles-'));
  const file = join(dir, 'support.sqlite');
  let server;
  t.after(async () => {
    await server?.stop();
    await rm(dir, { recursive: true, force: true });
  });
  server = await startServer(file);
  const request = (path, options) => call(server.base, path, options);
  const owner = { authorization: auth };
  const contactsPath = '/api/workspaces/1/contacts';
  const attributesPath = '/api/workspaces/1/contact-attributes';
  const addAttribute = async (path, payload) => (await request(path, { ...owner, method: 'POST', status: 201, payload })).body;
  const plan = await addAttribute(attributesPath, { label: 'Plan', type: 'select', options: ['Starter', 'Pro'] });
  const orderCount = await addAttribute(attributesPath, { label: 'Order count', type: 'number' });
  const isActive = await addAttribute(attributesPath, { label: 'Active', type: 'boolean' });
  const renewal = await addAttribute(attributesPath, { label: 'Renewal date', type: 'date' });
  const shopUrl = await addAttribute(attributesPath, { label: 'Shop URL', type: 'text' });
  await request(attributesPath, { ...owner, method: 'POST', status: 409, payload: { label: 'plan', type: 'text' } });

  const { body: workspace } = await request('/api/workspaces', { ...owner, method: 'POST', status: 201,
    payload: { name: 'Other workspace' } });
  const foreignAttribute = await addAttribute(`/api/workspaces/${workspace.id}/contact-attributes`, { label: 'Plan', type: 'text' });
  const { body: standalone } = await request(contactsPath, { ...owner, method: 'POST', status: 201, payload: {
    details: { name: 'Taylor Merchant', externalId: 'merchant-103' },
    metadata: { role: 'User', country: 'United States', firstSeenAt: '2026-01-25T20:43:00.000Z', tags: ['retail'], ownerId: 1 },
    attributes: { [plan.id]: 'Pro', [orderCount.id]: 0, [isActive.id]: false, [renewal.id]: '2028-02-29',
      [shopUrl.id]: 'example.test' },
  } });
  const contact = `${contactsPath}/${standalone.id}`;
  assert.equal(standalone.conversationId, null);
  assert.equal(standalone.observed.ownerName, (await request('/api/session', owner)).body.user.name);
  assert.equal(standalone.observed.firstSeenAt, '2026-01-25T20:43:00.000Z');
  assert.equal(standalone.metadata.role, 'User');
  assert.equal(standalone.attributes.find(attribute => attribute.id === orderCount.id).value, 0);
  assert.equal(standalone.attributes.find(attribute => attribute.id === isActive.id).value, false);
  assert.equal(standalone.attributes.find(attribute => attribute.id === renewal.id).value, '2028-02-29');
  await request(contactsPath, { ...owner, method: 'POST', status: 409,
    payload: { details: { name: 'Duplicate customer', externalId: 'merchant-103' } } });
  await request(contact, { status: 401 });
  await request(`/api/workspaces/${workspace.id}/contacts/${standalone.id}`, { ...owner, status: 404 });
  await request(contact, { ...owner, method: 'PATCH', status: 400,
    payload: { details: { name: 'Should not save' }, attributes: { [foreignAttribute.id]: 'No' } } });
  await request(contact, { ...owner, method: 'PATCH', status: 400,
    payload: { attributes: { [renewal.id]: '2027-02-29' } } });
  assert.equal((await request(contact, owner)).body.name, 'Taylor Merchant');

  const { body: invite } = await request('/api/workspaces/1/invitations', { ...owner, method: 'POST', status: 201,
    payload: { name: 'A teammate', email: 'teammate@example.com' } });
  const { cookie, body: teammateSession } = await request('/api/invitations/accept', { method: 'POST',
    payload: { token: invite.token, password: 'contact-test-password' } });
  await request(attributesPath, { cookie, method: 'POST', status: 403, payload: { label: 'Blocked', type: 'text' } });
  await request(contact, { cookie, method: 'PATCH',
    payload: { details: { phone: '+1 555 0100' }, metadata: { city: 'Chicago' }, attributes: { [plan.id]: 'Starter' } } });
  await request(`${contact}/notes`, { cookie, method: 'POST', status: 201, payload: { body: 'Follow up next week.' } });

  await request(`${attributesPath}/${plan.id}`, { ...owner, method: 'PATCH', payload: { archived: true } });
  assert.equal((await request(contact, owner)).body.attributes.some(attribute => attribute.id === plan.id), false);
  await request(contact, { ...owner, method: 'PATCH', status: 400, payload: { attributes: { [plan.id]: 'Pro' } } });
  const { body: renamed } = await request(`${attributesPath}/${plan.id}`, { ...owner, method: 'PATCH',
    payload: { label: 'Coffee plan', archived: false } });
  assert.equal(renamed.id, plan.id);
  await server.stop();
  server = await startServer(file);

  const { body: restored } = await request(contact, owner);
  assert.equal(restored.attributes.find(attribute => attribute.label === 'Coffee plan').value, 'Starter');
  assert.equal(restored.phone, '+1 555 0100');
  assert.deepEqual(restored.notes.map(note => [note.body, note.authorName]), [['Follow up next week.', 'A teammate']]);
  assert.equal(restored.metadata.city, 'Chicago');
  const { body: fromSavedKey } = await request(contactsPath + '/search', { ...owner, method: 'POST', payload: {
    filter: { match: 'all', rules: [{ field: 'attribute:' + plan.id, operator: 'is', value: 'Starter' }] },
  } });
  assert.deepEqual(fromSavedKey.contacts.map(contact => contact.id), [standalone.id]);
  await request(contact, { ...owner, method: 'PATCH', payload: { attributes: { [plan.id]: 'Pro' } } });
  assert.equal((await request(contact, owner)).body.attributes.find(attribute => attribute.id === plan.id).value, 'Pro');

  const { body: chat } = await request('/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Chat customer', email: 'visitor@example.com', message: 'Hello', timezone: 'America/Chicago' } });
  const { body: directory } = await request(contactsPath, owner);
  const chatContact = directory.contacts.find(entry => entry.name === 'Chat customer');
  const { body: chatProfile } = await request(`${contactsPath}/${chatContact.id}`, owner);
  assert.ok(chatProfile.observed.firstSeenAt);
  assert.ok(chatProfile.observed.lastRepliedAt);
  assert.equal(chatProfile.metadata.timezone, 'America/Chicago');
  assert.equal(chatProfile.observed.emailDomain, 'example.com');
  await request(`${contactsPath}/${chatContact.id}`, { ...owner, method: 'PATCH',
    payload: { details: { phone: '555 0144', store: 'Contact profile company' }, metadata: { ownerId: teammateSession.user.id } } });
  const inboxURL = '/api/workspaces/1/inbox/' + chatProfile.conversationId;
  await request(inboxURL, { ...owner, method: 'PATCH', payload: { assignee: 1 } });
  const { body: eventAccess } = await request('/api/workspaces/1/event-key', { ...owner, method: 'POST', payload: {}, status: 201 });
  await request('/events', { method: 'POST', status: 202, authorization: 'Bearer ' + eventAccess.key,
    payload: { id: chatContact.id, event_name: 'profile-context-check', created_at: Math.floor(Date.now() / 1000) } });
  const { body: viaDirectory } = await request(`${contactsPath}/${chatContact.id}`, owner);
  const { body: viaThread } = await request(inboxURL, owner);
  for (const profile of [viaDirectory, viaThread.profile]) {
    assert.equal(profile.phone, '555 0144');
    assert.equal(profile.store, 'Contact profile company');
    assert.equal(profile.events[0].name, 'profile-context-check');
    assert.equal(profile.metadata.ownerId, teammateSession.user.id);
  }
  assert.equal(viaThread.assignee, 1);
  const { body: withPrivateNote } = await request(`${contactsPath}/${chatContact.id}/notes`, { ...owner, method: 'POST', status: 201,
    payload: { body: 'Private customer note' } });
  const noteId = withPrivateNote.notes[0].id;
  const noteURL = `${contactsPath}/${chatContact.id}/notes/${noteId}`;
  await request(noteURL, { ...owner, method: 'POST', status: 405, payload: { body: 'Not a creation endpoint' } });
  await request(noteURL, { cookie, method: 'DELETE', status: 403 });
  await request(`${contactsPath}/${standalone.id}/notes/${noteId}`, { ...owner, method: 'DELETE', status: 404 });
  await request(`/api/workspaces/${workspace.id}/contacts/${chatContact.id}/notes/${noteId}`, { ...owner, method: 'DELETE', status: 404 });
  const { body: customer } = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
  assert.equal(customer.notes, undefined);
  assert.equal(customer.metadata, undefined);
  assert.equal(customer.attributes, undefined);
  assert.deepEqual(customer.messages.map(message => message.body), ['Hello']);
  const { body: afterRemoval } = await request(noteURL, { ...owner, method: 'DELETE' });
  assert.deepEqual(afterRemoval.notes, []);
  const { body: another } = await request(`${contact}/notes`, { cookie, method: 'POST', status: 201, payload: { body: 'My second note' } });
  await request(`${contact}/notes/${another.notes[0].id}`, { cookie, method: 'DELETE' });
  assert.deepEqual((await request(contact, owner)).body.notes.map(note => note.body), ['Follow up next week.']);
});

test('custom events identify contacts, deduplicate retries, and stay in their workspace', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-events-'));
  const file = join(dir, 'support.sqlite');
  const shop = 'https://store.example.com';
  let server = await startServer(file, shop);
  t.after(async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const request = (path, options) => call(server.base, path, options);
  const owner = { authorization: auth };
  const post = (path, payload, status, options) => request(path, { method: 'POST', payload, status, ...options });
  const ingest = (path, payload, status, token, origin) => post(path, payload, status, {
    ...(token && { authorization: `Bearer ${token}` }), origin,
  });
  const workspace = '/api/workspaces/1';
  const { body: second } = await post('/api/workspaces', { name: 'Second workspace' }, 201, owner);
  const initial = await request(`${workspace}/events`, owner);
  assert.deepEqual(initial.body, { events: [], catalog: [], next: null });
  await request(`${workspace}/events`, { status: 401 });
  const { body: generated } = await post(`${workspace}/event-key`, {}, 201, owner);
  const { key } = generated;
  const { body: other } = await post(`/api/workspaces/${second.id}/event-key`, {}, 201, owner);
  const { body: status } = await request(`${workspace}/event-key`, owner);
  assert.deepEqual(status.key, { lastFour: key.slice(-4), createdAt: generated.createdAt });
  await post(`${workspace}/event-key`, {}, 409, owner);

  const { body: identity } = await ingest('/events/identity', {
    user_id: 'shop-10', name: 'Sample Customer', email: 'sample@example.com',
  }, 201, key);
  const purchase = {
    event_name: 'Sample.Ordered', created_at: 1764633600, user_id: 'shop-10',
    metadata: { order_id: '1234', paid: true, total: { amount: 1299, currency: 'USD' },
      receipt: { url: 'https://store.example.com/receipt', value: 'View receipt' } },
  };
  await ingest('/events', purchase, 401, identity.token);
  await ingest('/events', purchase, 404, other.key);
  await ingest('/events', { ...purchase, created_at: purchase.created_at * 1000 }, 400, key);
  await ingest('/events', { ...purchase, metadata: { list: [1, 2] } }, 400, key);
  assert.equal((await ingest('/events', purchase, 202, key)).body, null);
  await ingest('/events', { ...purchase, event_name: 'SAMPLE$ORDERED', user_id: undefined, email: 'SAMPLE@EXAMPLE.COM' }, 202, key);
  await ingest('/events', { ...purchase, event_name: 'label-created', user_id: undefined, id: String(identity.contact_id) }, 202, key);
  await request(`${workspace}/events`, { authorization: `Bearer ${key}`, status: 401 });
  await request(`/api/workspaces/${second.id}/events?contact=${identity.contact_id}`, { ...owner, status: 404 });

  const browserPath = '/api/widget/events';
  const preflight = await fetch(server.base + browserPath, { method: 'OPTIONS', headers: {
    Origin: shop, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,authorization',
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), shop);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
  const visit = { event_name: 'quote-viewed', created_at: purchase.created_at + 1 };
  const forged = identity.token.slice(0, -1) + (identity.token.endsWith('a') ? 'b' : 'a');
  await ingest(browserPath, visit, 403, identity.token, 'https://other.example.com');
  await ingest(browserPath, visit, 401, forged, shop);
  await ingest(browserPath, visit, 401, key, shop);
  await ingest(`${browserPath}?workspace=${second.slug}`, visit, 401, identity.token, shop);
  await ingest(browserPath, { ...visit, user_id: 'ignore-this' }, 202, identity.token, shop);
  await request('/api/widget/thread', { authorization: `Bearer ${identity.token}`, status: 401 });

  const visitorToken = randomBytes(32).toString('base64url');
  await ingest(browserPath, { ...visit, visitor_token: visitorToken }, 202, null, shop);
  const { body: chat } = await post('/api/widget/start', {
    name: 'Chat visitor', email: 'visitor@example.com', message: 'Hello from the storefront', visitor_token: visitorToken,
  }, 201);
  await ingest(browserPath, { ...visit, event_name: 'shopify-connected' }, 202, chat.token, shop);
  const { body: inbox } = await request(`${workspace}/inbox`, owner);
  const { body: thread } = await request(`${workspace}/inbox/${inbox.conversations[0].id}`, owner);
  assert.deepEqual(thread.profile.events.map(event => event.name), ['shopify-connected', 'quote-viewed']);
  assert.equal(thread.profile.events[1].contactName, 'Chat visitor');
  const { body: visitorThread } = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
  assert.equal(visitorThread.events, undefined);

  const { body: profile } = await request(`${workspace}/contacts/${identity.contact_id}`, owner);
  assert.deepEqual(profile.events.map(event => event.name), ['quote-viewed', 'label-created', 'sample-ordered']);
  const { body: filtered } = await request(`${workspace}/events?name=Sample.Ordered&source=server`, owner);
  assert.equal(filtered.events.length, 1);
  assert.deepEqual(filtered.events[0].metadata, purchase.metadata);
  assert.equal(filtered.catalog.find(item => item.name === 'quote-viewed').count, 2);
  assert.deepEqual((await request(`/api/workspaces/${second.id}/events`, owner)).body.events, []);

  await server.stop();
  server = await startServer(file, shop);
  const { body: persisted } = await request(`${workspace}/events?contact=${identity.contact_id}&source=server`, owner);
  assert.equal(persisted.events.length, 2);
  await post(`${workspace}/event-key`, { rotate: true }, 201, owner);
  await ingest('/events', purchase, 401, key);
  await ingest(browserPath, visit, 401, identity.token, shop);
});

test('tagged widget visits attribute only the identified contact and retain the most recent visit', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-attribution-'));
  const shop = 'https://shop.example.test';
  const server = await startServer(join(dir, 'contacts.sqlite'), shop);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const staff = (path, method = 'GET', payload, status = 200) => call(server.base, ws + path, { authorization: auth, method, payload, status });
  const request = (path, payload, status, token, origin = shop) => call(server.base, path,
    { method: 'POST', status, payload, authorization: token && ('Bearer ' + token), origin });
  const newer = Date.now() - 30_000;
  const tagged = { capturedAt: newer, utm_campaign: 'Coffee launch', utm_source: 'newsletter', utm_medium: 'email', utm_content: 'CTA', utm_term: 'small batch' };
  const { body: chat } = await request('/api/widget/start', { message: 'Tagged first chat', name: 'Tagged lead',
    email: 'lead@example.test', campaign: { ...tagged, unauthorizedKey: 'ignore me' } }, 201);
  const { body: inbox } = await staff('/inbox');
  const { body: thread } = await staff('/inbox/' + inbox.conversations[0].id);
  const contact = '/contacts/' + thread.contactId;
  const lookup = () => staff(contact);
  const { metadata } = (await lookup()).body;
  assert.deepEqual([metadata.utmCampaign, metadata.utmSource, metadata.utmMedium, metadata.utmContent, metadata.utmTerm],
    ['Coffee launch', 'newsletter', 'email', 'CTA', 'small batch']);
  assert.equal(metadata.unauthorizedKey, undefined);
  const find = (value) => staff('/contacts/search', 'POST', {
    filter: { match: 'all', rules: [{ field: 'contact:utmCampaign', operator: 'is', value }] },
  });
  assert.deepEqual((await find('Coffee launch')).body.contacts.map(contact => contact.id), [thread.contactId]);
  await request('/api/widget/attribution', { ...tagged, capturedAt: newer - 20_000, utm_campaign: 'Older' }, 204, chat.token);
  assert.equal((await lookup()).body.metadata.utmCampaign, 'Coffee launch');
  await request('/api/widget/attribution', { capturedAt: newer + 5_000, utm_campaign: 'Forbidden origin' }, 403, chat.token, 'https://other.example.test');
  await request('/api/widget/attribution', { capturedAt: newer + 5_000, utm_campaign: 'No session' }, 401);
  const { body: second } = await call(server.base, '/api/workspaces',
    { authorization: auth, method: 'POST', status: 201, payload: { name: 'Other campaign workspace' } });
  await request('/api/widget/attribution?workspace=' + second.slug, { ...tagged, capturedAt: newer + 10_000 }, 401, chat.token);
  await request('/api/widget/attribution', { capturedAt: newer + 15_000, utm_campaign: 'Winter release' }, 204, chat.token);
  const { body: updated } = await lookup();
  assert.equal(updated.metadata.utmCampaign, 'Winter release');
  assert.equal(updated.metadata.utmMedium, undefined);
  assert.equal((await find('Coffee launch')).body.total, 0);
  const { body: key } = await staff('/messenger-key', 'POST', {}, 201);
  const { body: identity } = await request('/messenger/identity', { user_id: 'signed-customer', name: 'Signed customer' }, 201, key.key);
  await request('/api/widget/attribution', { ...tagged, utm_campaign: 'Signed campaign' }, 204, identity.messenger_token);
  assert.deepEqual((await find('Signed campaign')).body.contacts.map(contact => contact.id), [identity.contact_id]);
  assert.equal((await lookup()).body.metadata.utmCampaign, 'Winter release');
});

test('contact segments combine profile, custom attributes, events, and other live segments', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-segments-'));
  let server = await startServer(join(dir, 'contacts.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const req = (path, payload, method = payload ? 'POST' : 'GET', status = method === 'POST' ? 201 : 200) =>
    call(server.base, ws + path, { authorization: auth, payload, method, status });
  const { body: plan } = await req('/contact-attributes', { label: 'Plan', type: 'select', options: ['Pro', 'Trial'] });
  const { body: spend } = await req('/contact-attributes', { label: 'Spend', type: 'number' });
  const add = (name, metadata, attributes) => req('/contacts', { details: { name, email: name.split(' ')[0] + '@example.com' }, metadata, attributes });
  const recent = new Date(Date.now() - 60_000).toISOString();
  const { body: anne } = await add('Anne Diaz', { role: 'User', city: 'Miami', tags: ['Wholesale'], smsConsent: false, lastSeenAt: recent }, { [plan.id]: 'Pro', [spend.id]: 125.50 });
  const { body: sam } = await add('Sam Mills', { role: 'User', city: 'Austin', smsConsent: false, lastSeenAt: recent }, { [plan.id]: 'Trial', [spend.id]: 0 });
  const { body: joann } = await add('Joann Park', { role: 'Lead', city: 'Miami', tags: ['Wholesale shop'] }, { [plan.id]: 'Trial' });
  const { body: key } = await req('/event-key', {});
  const trackedAt = Math.floor(Date.now() / 1000);
  const event = created_at => call(server.base, '/events', { method: 'POST', status: 202, authorization: 'Bearer ' + key.key,
    payload: { id: anne.id, created_at, event_name: 'store-connected' } });
  await event(trackedAt);
  await event(trackedAt - 60);

  const rule = (field, operator, value) => ({ field, operator, value });
  const all = (...rules) => ({ match: 'all', rules });
  const any = (...rules) => ({ match: 'any', rules });
  const search = (filter, input = {}, status = 200) => req('/contacts/search', { filter, ...input }, 'POST', status);
  const { body: catalog } = await req('/contact-segments');
  const builtIn = async id => (await search(catalog.segments.find(item => item.id === id).filter)).body;
  const active = await builtIn('active');
  assert.deepEqual(active.contacts.map(row => row.id), [anne.id, sam.id]);
  assert.equal(active.total, 2);
  const leads = await builtIn('all-leads');
  assert.deepEqual(leads.contacts.map(row => row.id), [joann.id]);
  assert.equal(leads.total, 1);
  const users = await builtIn('all-users');
  assert.deepEqual(users.contacts.map(row => row.id), [anne.id, sam.id]);
  assert.equal(users.total, 2);
  const patrons = all(any(rule('contact:city', 'is', 'Miami'), rule('contact:city', 'is', 'Austin')),
    rule('attribute:' + plan.id, 'is', 'Pro'), rule('attribute:' + spend.id, 'more', 120),
    rule('event:store-connected', 'within', 7), rule('contact:tags', 'has', 'WHOLESALE'));
  assert.deepEqual((await search(patrons)).body.contacts.map(contact => contact.id), [anne.id]);
  assert.deepEqual((await search(all(rule('contact:name', 'contains_word', 'ANNE')))).body.contacts.map(contact => contact.id), [anne.id]);
  assert.equal((await search(all(rule('contact:name', 'is', 'anne diaz')))).body.total, 0);
  const { body: columns } = await search(patrons, { columns: ['attribute:' + plan.id, 'attribute:' + spend.id, 'contact:city'] });
  assert.deepEqual(columns.contacts[0].values, { ['attribute:' + plan.id]: 'Pro', ['attribute:' + spend.id]: 125.5, 'contact:city': 'Miami' });
  assert.equal(columns.workspaceTotal, 3);
  assert.equal((await search(all(rule('contact:smsConsent', 'false')))).body.total, 2);
  assert.equal((await search(all(rule('contact:smsConsent', 'unknown')))).body.total, 1);
  assert.equal((await search(all(rule('event:store-connected', 'count_is', 0)))).body.total, 2);
  assert.deepEqual((await search(all(rule('event:store-connected', 'count_is', 2), rule('event:store-connected', 'last_days_less', 7))))
    .body.contacts.map(contact => contact.id), [anne.id]);
  assert.equal((await search(all(rule('contact:customerSince', 'days_exact', 0)))).body.total, 3);
  for (const person of [anne, joann])
    await req('/contacts/' + person.id, { details: { store: 'North Coffee' } }, 'PATCH');
  const atNorth = rule('company:name', 'is', 'North Coffee');
  const hasTags = any(rule('contact:tags', 'has', 'Wholesale'), rule('contact:tags', 'has', 'Wholesale shop'));
  assert.deepEqual((await search(all(atNorth, hasTags, rule('contact:tags', 'contains', 'sale'))))
    .body.contacts.map(contact => contact.id), [anne.id, joann.id]);
  assert.equal((await search(all(atNorth, hasTags, rule('contact:tags', 'contains_word', 'sale')))).body.total, 0);

  const { body: paid } = await req('/contact-segments', { name: 'Paid merchants', filter: patrons });
  const { body: others } = await req('/contact-segments', { name: 'Other contacts', filter: all(rule('segment', 'not_in', paid.id)) });
  assert.deepEqual((await search(others.filter, { query: 'sam' })).body.contacts.map(contact => contact.id), [sam.id]);
  await req('/contact-segments/' + paid.id, { revision: paid.revision }, 'DELETE', 409);
  await req('/contact-segments/' + paid.id, { name: paid.name, filter: all(rule('segment', 'in', others.id)), revision: paid.revision }, 'PATCH', 422);
  await req('/contact-segments/' + paid.id, { name: 'Stale', filter: patrons, revision: 9 }, 'PATCH', 412);
  await req('/contacts/' + anne.id, { attributes: { [plan.id]: 'Trial' } }, 'PATCH');
  assert.equal((await search(all(rule('segment', 'in', paid.id)))).body.total, 0);
  assert.equal((await search(all(rule('segment', 'in', others.id)))).body.total, 3);
  await req('/contacts/' + anne.id, { attributes: { [plan.id]: 'Pro' } }, 'PATCH');
  assert.deepEqual((await search(all(rule('segment', 'in', paid.id)))).body.contacts.map(contact => contact.id), [anne.id]);

  const { body: second } = await call(server.base, '/api/workspaces', { authorization: auth, method: 'POST', status: 201, payload: { name: 'Separate' } });
  const { body: isolated } = await call(server.base, '/api/workspaces/' + second.id + '/contact-segments', { authorization: auth });
  assert.deepEqual(isolated.segments.map(segment => segment.id), ['new', 'active', 'all-users', 'all-leads']);
  await search(all(rule('contact:name', 'sql', 'x')), {}, 400);
  await req('/contact-attributes/' + plan.id, { archived: true }, 'PATCH');
  await search(patrons, {}, 422);
  await req('/contact-attributes/' + plan.id, { archived: false }, 'PATCH');
  await server.stop();
  server = await startServer(join(dir, 'contacts.sqlite'));
  const { body: restored } = await req('/contact-segments');
  assert.ok(restored.segments.find(segment => segment.id === paid.id));
});

test('CSV contact import maps a custom column, updates existing users, and reports isolated row errors', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-import-'));
  const server = await startServer(join(dir, 'contacts.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const request = (path, method = 'GET', payload, status = 200, authorization = auth) =>
    call(server.base, ws + path, { authorization, status, payload, method });
  const { body: plan } = await request('/contact-attributes', 'POST', { label: 'Order total', type: 'number' }, 201);
  const { body: known } = await request('/contacts', 'POST', {
    details: { name: 'Known customer', email: 'known@example.com', externalId: 'shop-42' },
    metadata: { role: 'User' }, attributes: { [plan.id]: 1 },
  }, 201);
  const csv = '\uFEFFCustomer,Address,Identifier,Total,Signup\r\n' +
    '"Known, updated",changed@example.com,shop-42,99.50,2024-02-29\r\n' +
    '"Customer ""New""",new@example.com,shop-53,0,03/04/2025\r\n\r\n' +
    'Invalid total,bad@example.com,shop-159,Oops,2024-02-29\r\n' +
    'Conflicting ID,changed@example.com,shop-809,20,\r\n';
  const preview = (await request('/contacts/import', 'POST', { mode: 'preview', csv })).body;
  assert.deepEqual(preview.headers, ['Customer', 'Address', 'Identifier', 'Total', 'Signup']);
  assert.equal(preview.sample[0][0], 'Known, updated');
  assert.deepEqual(preview.attributes.map(a => a.id), [plan.id]);
  assert.equal((await request('/contacts')).body.contacts.length, 1);
  const input = { mode: 'import', csv, role: 'User', mapping: ['name', 'email', 'externalId', 'attribute:' + plan.id, 'signedUpAt'] };
  const { body: result } = await request('/contacts/import', 'POST', input);
  assert.equal(result.created, 1);
  assert.equal(result.updated, 1);
  assert.deepEqual(result.errors.map(error => error.row), [5, 6]);
  assert.match(result.errors[1].message, /different User ID/);
  const { body: catalog } = await request('/contacts');
  assert.deepEqual(catalog.contacts.map(c => c.name), ['Customer "New"', 'Known, updated']);
  const created = catalog.contacts[0];
  const updated = (await request('/contacts/' + known.id)).body;
  assert.equal(updated.email, 'changed@example.com');
  assert.equal(updated.attributes[0].value, 99.50);
  const profile = (await request('/contacts/' + created.id)).body;
  assert.equal(profile.attributes[0].value, 0);
  assert.equal(profile.metadata.signedUpAt, '2025-04-03T00:00:00.000Z');
  const retry = (await request('/contacts/import', 'POST', input)).body;
  assert.equal(retry.created, 0);
  assert.equal(retry.updated, 2);
  assert.equal((await request('/contacts')).body.contacts.length, 2);
  await request('/contacts/import', 'POST', { mode: 'preview', csv: 'email\n"unclosed' }, 400);
});

test('contact export history preserves a filtered column-ordered snapshot across restart', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-contact-export-'));
  const file = join(dir, 'contacts.sqlite');
  let server = await startServer(file);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const owner = { authorization: auth };
  const read = (path, options = owner) => call(server.base, ws + path, options);
  const write = (path, payload, status = 201) => read(path, { ...owner, method: 'POST', status, payload });
  const { body: field } = await write('/contact-attributes', { label: 'Order total', type: 'number' });
  const { body: contact } = await write('/contacts', { details: { name: 'Export lead', email: 'lead@example.test' },
    metadata: { role: 'Lead' }, attributes: { [field.id]: 10.99 } });
  await write('/contacts', { details: { name: 'Other user' }, metadata: { role: 'User' } });
  const { body: job } = await write('/contacts/exports', {
    mode: 'displayed', filter: { match: 'all', rules: [{ field: 'contact:role', operator: 'is', value: 'Lead' }] },
    columns: ['attribute:' + field.id, 'contact:email'], name: 'All Leads',
  }, 202);
  assert.equal(job.state, 'queued');
  const jobs = async opts => (await read('/contacts/exports', opts)).body.jobs;
  const deadline = Date.now() + 8_000;
  let finished;
  do {
    finished = (await jobs()).find(entry => entry.id === job.id);
    if (finished.state === 'queued') await new Promise(resolve => setTimeout(resolve, 50));
  } while (finished.state === 'queued' && Date.now() < deadline);
  assert.equal(finished.state, 'done');
  assert.deepEqual(finished.columns, ['Name', 'Order total', 'Email']);
  assert.equal(finished.rowCount, 1);
  const download = ws + '/contacts/exports/' + job.id + '/download';
  const url = () => server.base + download;
  const response = await fetch(url(), { headers: { Authorization: auth } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/csv/);
  assert.equal(await response.text(), '"Name","Order total","Email"\r\n"Export lead","10.99","lead@example.test"');
  const { body: invite } = await write('/invitations', { name: 'Other teammate', email: 'export-other@example.com' });
  const { cookie } = await call(server.base, '/api/invitations/accept', {
    method: 'POST', payload: { token: invite.token, password: 'test-exports-123' },
  });
  assert.deepEqual(await jobs({ cookie }), []);
  await call(server.base, download, { cookie, status: 404 });
  const { body: second } = await call(server.base, '/api/workspaces',
    { ...owner, method: 'POST', status: 201, payload: { name: 'Other export workspace' } });
  await call(server.base, download.replace(ws, '/api/workspaces/' + second.id), { ...owner, status: 404 });
  await read('/contacts/' + contact.id, { ...owner, method: 'PATCH', payload: { details: { name: 'Changed later' } } });
  await server.stop();
  server = await startServer(file);
  assert.deepEqual(await jobs(), [finished]);
  assert.equal(await (await fetch(url(), { headers: { Authorization: auth } })).text(),
    '"Name","Order total","Email"\r\n"Export lead","10.99","lead@example.test"');
});

test('contact export worker retains all active columns and records invalid jobs', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const { contacts, contactExports } = store;
  const enabled = await contacts.addDefinition(1, { label: 'Enabled plan', type: 'text', options: [] });
  const archived = await contacts.addDefinition(1, { label: 'Archived plan', type: 'text', options: [] });
  await contacts.saveProfile(1, undefined, { name: 'Merchant' }, {}, { [enabled.id]: 'Trial', [archived.id]: 'Old' });
  await contacts.changeDefinition(1, archived.id, { archived: 1 });
  const job = await contactExports.enqueue(1, 1, { mode: 'all' });
  await contactExports.process(Date.now());
  const [done] = await contactExports.list(1, 1);
  assert.equal(done.state, 'done');
  assert.ok(done.columns.includes('Enabled plan'));
  assert.ok(!done.columns.includes('Archived plan'));
  assert.match(await contactExports.download(1, 1, job.id), /"Trial"/);
  const invalid = await contactExports.enqueue(1, 1, { mode: 'displayed', columns: ['attribute:' + archived.id] });
  await contactExports.process(Date.now());
  const [failed] = await contactExports.list(1, 1);
  assert.equal(failed.id, invalid.id);
  assert.equal(failed.state, 'failed');
  await assert.rejects(() => contactExports.download(1, 1, invalid.id), { status: 409 });
});

test('contact tag rename and archival retain memberships and saved filters within the workspace', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-contact-tags-'));
  let server = await startServer(join(dir, 'contacts.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const agent = (path, method = 'GET', payload, status = 200) => call(server.base, ws + path, { authorization: auth, method, payload, status });
  const tag = (await agent('/contact-tags', 'POST', { name: 'Wholesale' }, 201)).body;
  const add = (name, tags) => agent('/contacts', 'POST', { details: { name }, metadata: { tags } }, 201);
  const first = (await add('A merchant', ['Wholesale'])).body;
  const second = (await add('B merchant', ['wholesale'])).body;
  const untagged = (await add('Another merchant', [])).body;
  const filter = { match: 'all', rules: [{ field: 'contact:tags', operator: 'has', value: 'wholesale' }] };
  const segment = (await agent('/contact-segments', 'POST', { name: 'Wholesale audience', filter }, 201)).body;
  await agent('/contact-tags/' + tag.id, 'PATCH', { name: 'Trade customers' });
  const tagged = async filter => (await agent('/contacts/search', 'POST', { filter })).body.contacts;
  const members = () => tagged({ match: 'all', rules: [{ field: 'segment', operator: 'in', value: segment.id }] });
  assert.deepEqual((await members()).map(row => row.id), [first.id, second.id]);
  for (const person of [first, second]) {
    const { body: profile } = await agent('/contacts/' + person.id);
    assert.deepEqual(profile.metadata.tags, ['Trade customers']);
  }
  await agent('/contact-tags/' + tag.id, 'PATCH', { archived: true });
  await agent('/contacts/' + untagged.id, 'PATCH', { metadata: { tags: ['Trade customers'] } }, 409);
  await agent('/contacts/' + untagged.id, 'PATCH', { metadata: { tags: ['Wholesale'] } }, 409);
  await agent('/contacts/' + second.id, 'PATCH', { metadata: { tags: ['Trade customers'] }, details: { phone: '555' } });
  const workspace = (await call(server.base, '/api/workspaces',
    { authorization: auth, method: 'POST', status: 201, payload: { name: 'Outside tag scope' } })).body;
  await call(server.base, `/api/workspaces/${workspace.id}/contact-tags/${tag.id}`,
    { authorization: auth, status: 404, method: 'PATCH', payload: { archived: false } });
  assert.deepEqual((await members()).map(row => row.id), [first.id, second.id]);
  await server.stop();
  server = await startServer(join(dir, 'contacts.sqlite'));
  assert.deepEqual((await agent('/contact-tags')).body.tags, [{ id: tag.id, name: 'Trade customers', archived: 1 }]);
  assert.deepEqual((await tagged(filter)).map(row => row.id), [first.id, second.id]);
  await agent('/contact-tags/' + tag.id, 'PATCH', { archived: false });
  await agent('/contacts/' + untagged.id, 'PATCH', { metadata: { tags: ['Trade customers'] } });
  assert.equal((await members()).length, 3);
});

test('a saved company segment reevaluates company plan changes after restart', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-company-segment-'));
  const file = join(dir, 'companies.sqlite');
  let server = await startServer(file);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const agent = (path, method = 'GET', payload, status = 200) => call(server.base, ws + path, { authorization: auth, method, payload, status });
  const add = (name, plan) => agent('/companies', 'POST', { name, plan }, 201);
  const first = (await add('Alpha merchants', 'Trial')).body;
  const second = (await add('Beta merchants', 'Pro')).body;
  const filter = { match: 'all', rules: [{ field: 'company:plan', operator: 'is', value: 'Pro' }] };
  const segment = (await agent('/company-segments', 'POST', { name: 'Pro companies', filter }, 201)).body;
  const members = async () => (await agent('/companies/search', 'POST', { segmentId: segment.id })).body.companies.map(entry => entry.key);
  assert.deepEqual(await members(), [second.key]);
  await agent('/companies?key=' + encodeURIComponent(first.key), 'PATCH', { ...first, plan: 'Pro' });
  await agent('/companies?key=' + encodeURIComponent(second.key), 'PATCH', { ...second, plan: 'Trial' });
  assert.deepEqual(await members(), [first.key]);
  await agent('/company-segments/' + segment.id, 'PATCH', { revision: 20, name: 'Old updates', filter }, 412);
  const workspace = (await call(server.base, '/api/workspaces',
    { authorization: auth, method: 'POST', status: 201, payload: { name: 'Other company scope' } })).body;
  await call(server.base, `/api/workspaces/${workspace.id}/companies/search`,
    { authorization: auth, method: 'POST', status: 404, payload: { segmentId: segment.id } });
  await server.stop();
  server = await startServer(file);
  assert.deepEqual((await agent('/company-segments')).body.segments, [segment]);
  assert.deepEqual(await members(), [first.key]);
});

test('lead qualification stores a prospect company separately from a linked product company', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-lead-qualification-'));
  const file = join(dir, 'contacts.sqlite');
  let server = await startServer(file);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const staff = (path, method = 'GET', payload, status = 200) => call(server.base, ws + path, { authorization: auth, method, payload, status });
  const { body: chat } = await call(server.base, '/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Unregistered lead', email: 'before@example.test', message: 'I’m considering a plan.' } });
  const { body: inbox } = await staff('/inbox');
  const id = inbox.conversations[0].id;
  const initial = (await staff('/inbox/' + id)).body.profile;
  const contact = '/contacts/' + initial.id;
  assert.equal(initial.metadata.role, 'Lead');
  assert.equal(initial.externalId, null);
  assert.equal(initial.qualificationCompany, null);
  const { body: company } = await staff('/companies', 'POST', { name: 'Coffee Lab', externalId: 'merchant-account-84', plan: 'Pro' }, 201);
  await staff(contact, 'PATCH', { details: { store: company.name } });
  const { body: jobTitle } = await staff('/contact-attributes', 'POST', { label: 'Job title', type: 'text' }, 201);
  const enabled = ['companyName', 'companySize', 'attribute:' + jobTitle.id, 'email'];
  await staff('/qualification', 'PATCH', { fields: enabled });
  const qualification = contact + '/qualification';
  await staff(qualification, 'PATCH', { values: { email: 'failed@example.test', companySize: -1 } }, 400);
  assert.equal((await staff(contact)).body.email, 'before@example.test');
  const { body: saved } = await staff(qualification, 'PATCH', { values: {
    companyName: 'Coffee Lab', companySize: 15, ['attribute:' + jobTitle.id]: 'Buyer',
  } });
  assert.match(saved.company.id, /-qualification-company$/);
  assert.notEqual(saved.company.id, company.externalId);
  assert.deepEqual(saved.productCompanies, ['Coffee Lab']);
  assert.deepEqual(saved.fields.map(field => field.key), enabled);
  assert.equal(saved.fields.find(field => field.key === 'attribute:' + jobTitle.id).value, 'Buyer');
  assert.deepEqual((await staff('/inbox/' + id)).body.profile.qualificationCompany, saved.company);
  const customer = await call(server.base, '/api/widget/thread', { authorization: 'Bearer ' + chat.token });
  assert.equal(customer.body.qualificationCompany, undefined);
  const workspace = (await call(server.base, '/api/workspaces',
    { authorization: auth, method: 'POST', status: 201, payload: { name: 'Separate sales workspace' } })).body;
  await call(server.base, `/api/workspaces/${workspace.id}${qualification}`, { authorization: auth, status: 404 });
  await server.stop();
  server = await startServer(file);
  assert.deepEqual((await staff(qualification)).body, saved);
  await staff(contact, 'PATCH', { metadata: { role: 'User' } });
  await staff(qualification, 'PATCH', { values: { companyName: 'Changed after signup' } }, 409);
  assert.deepEqual((await staff(contact)).body.qualificationCompany, saved.company);
});

test('reports measure real replies, closes and ratings and keep saved layouts scoped', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-reports-'));
  const server = await startServer(join(dir, 'reports.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const ws = '/api/workspaces/1';
  const agent = (path, method = 'GET', payload, status = 200) => request(ws + path, { authorization: auth, method, payload, status });
  const { body: chat } = await request('/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Report customer', email: 'report@example.com', message: '=2+2 sample order' } });
  const visitor = (score, status) => request('/api/widget/rating', { method: 'POST', status,
    authorization: 'Bearer ' + chat.token, payload: { score } });
  await visitor(5, 404);
  const { body: inbox } = await agent('/inbox');
  const thread = '/inbox/' + inbox.conversations[0].id;
  await agent(thread, 'PATCH', { assignee: 1 });
  await agent(thread + '/messages', 'POST', { message: 'Internal note', kind: 'note' }, 201);
  await agent(thread + '/messages', 'POST', { message: 'Your order is confirmed.' }, 201);
  await agent(thread, 'PATCH', { status: 'resolved' });
  await visitor(5, 201);
  assert.equal((await visitor(1, 201)).body.rating, 5);
  const config = { charts: ['started', 'firstReply', 'closed', 'csat', 'notes', 'replies', 'sla'].map(metric => ({
    metric, breakdown: 'teammate', type: 'table',
  })), period: '7' };
  const { body: data } = await agent('/reports/data', 'POST', { ...config, drill: { chart: 3, key: '1' } });
  assert.equal(data.total, 1);
  assert.equal(data.charts[0].total.value, 1);
  assert.ok(data.charts[1].total.value >= 0);
  assert.deepEqual(data.charts.slice(2).map(chart => chart.total.value), [1, 100, 1, 1, 100]);
  assert.equal(data.drill.rows[0].id, inbox.conversations[0].id);
  assert.equal(data.drill.rows[0].rating, 5);
  const { body: compared } = await agent('/reports/data', 'POST', {
    ...config, compare: true, charts: [{ metric: 'started', breakdown: 'none', type: 'number', status: 'open' },
      { metric: 'started', breakdown: 'none', type: 'number', status: 'resolved' }],
  });
  assert.deepEqual(compared.charts.map(chart => [chart.total.value, chart.prior]), [[0, 0], [1, 0]]);
  const { body: exported } = await agent('/reports/export', 'POST', config);
  assert.match(exported.csv, /"'\=2\+2 sample order"/);
  const { body: saved } = await agent('/reports', 'POST', { name: 'My report', visibility: 'private', config }, 201);
  assert.equal((await agent('/reports')).body.reports[0].id, saved.id);
  await agent('/reports/' + saved.id, 'PATCH', { name: 'Stale', visibility: 'private', config, revision: 99 }, 412);
  const { body: second } = await request('/api/workspaces', { authorization: auth, method: 'POST', status: 201, payload: { name: 'Other metrics' } });
  const other = '/api/workspaces/' + second.id;
  assert.equal((await request(other + '/reports/data', { authorization: auth, method: 'POST', payload: config })).body.total, 0);
  await request(other + '/reports/' + saved.id, { authorization: auth, method: 'DELETE', payload: { revision: saved.revision }, status: 404 });
});

test('Messenger Help browses nested collections and searches listed public articles before chat', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-messenger-help-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const agent = (path, method = 'GET', payload, status = 200) => call(server.base, '/api/workspaces/1/knowledge' + path,
    { authorization: auth, method, payload, status });
  const visitor = (path, status = 200) => call(server.base, '/api/widget/' + path, { status });
  const { body: catalog } = await agent('');
  const center = catalog.centers[0];
  const { body: root } = await agent('/groups', 'POST', { centerId: center.id, name: 'Setup' }, 201);
  const { body: child } = await agent('/groups', 'POST', { centerId: center.id, parentId: root.id, name: 'Installation' }, 201);
  const { body: hidden } = await agent('/groups', 'POST', { centerId: center.id, name: 'Empty folder' }, 201);
  const publish = async (title, kind, placements) => {
    const content = { kind, locale: 'en', title, description: 'Getting started', body: '## Read the setup guide', placements };
    const { body: article } = await agent('/articles', 'POST', content, 201);
    if (kind === 'public') await agent('/articles/' + article.id, 'PATCH', { ...content, revision: article.revision, action: 'publish' });
    return article.id;
  };
  const listed = await publish('Installation guide', 'public', [{ centerId: center.id, collectionId: child.id }]);
  const unlisted = await publish('Installation unlisted', 'public', [{ centerId: center.id }]);
  const internal = await publish('Installation staff', 'internal', []);
  const { body: browse } = await visitor('help');
  assert.deepEqual(browse.collections.map(group => group.name), ['Setup']);
  assert.deepEqual(browse.articles, []);
  const { body: opened } = await visitor('help?collection=' + root.id);
  assert.deepEqual(opened.collections.map(group => group.name), ['Installation']);
  const { body: openedChild } = await visitor('help?collection=' + child.id);
  assert.deepEqual(openedChild.breadcrumbs.map(group => group.name), ['Setup', 'Installation']);
  assert.deepEqual(openedChild.articles.map(article => article.id), [listed]);
  await visitor('help?collection=' + hidden.id, 404);
  const { body: search } = await visitor('help?q=installation');
  assert.deepEqual(search.articles.map(article => article.id), [listed]);
  const query = '?center=' + center.slug + '&lang=en&source=help';
  const { body: article } = await visitor('articles/' + listed + query);
  assert.match(article.body, /Read the setup guide/);
  await visitor('articles/' + unlisted + query, 404);
  await visitor('articles/' + internal + query, 404);
  await visitor('articles/' + unlisted + '?center=' + center.slug + '&lang=en');
  const { body: outside } = await call(server.base, '/api/workspaces',
    { authorization: auth, method: 'POST', status: 201, payload: { name: 'Different Help workspace' } });
  assert.deepEqual((await visitor('help?q=installation&workspace=' + outside.slug)).body.articles, []);
  await visitor('articles/' + listed + query + '&workspace=' + outside.slug, 404);
  const { body: inbox } = await call(server.base, '/api/workspaces/1/inbox', { authorization: auth });
  assert.deepEqual(inbox.conversations, []);
});

test('a configured widget requires anonymous Help search before chat while verified customers bypass it', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-widget-search-first-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const config = '/api/workspaces/1/widget-help-policy';
  const credentials = { authorization: auth };
  const { body: initial } = await call(server.base, config, credentials);
  assert.deepEqual(initial, { requireVisitorSearch: false, hasHelp: true });
  await call(server.base, config, { ...credentials, method: 'PATCH', payload: { requireVisitorSearch: true } });
  const payload = { name: 'Guest visitor', email: 'guest-search@example.test', message: 'Question after searching help',
    visitor_token: randomBytes(32).toString('base64url') };
  const start = (status, attributes = {}, authorization, workspace = '') => call(server.base, '/api/widget/start' + workspace,
    { method: 'POST', payload: { ...payload, ...attributes }, status, authorization });
  await start(428);
  const search = async (params, token) => (await fetch(server.base + '/api/widget/help' + params,
    { headers: { 'X-Bettercom-Visitor': token } })).json();
  assert.equal((await search('?q=%20', payload.visitor_token)).searchRecorded, false);
  await start(428);
  const other = (await call(server.base, '/api/workspaces',
    { ...credentials, method: 'POST', status: 201, payload: { name: 'Other widget search policy' } })).body;
  await call(server.base, '/api/workspaces/' + other.id + '/widget-help-policy',
    { ...credentials, method: 'PATCH', payload: { requireVisitorSearch: true } });
  assert.equal((await search('?q=orders&workspace=' + other.slug, payload.visitor_token)).searchRecorded, true);
  await start(428);
  assert.equal((await search('?q=orders', payload.visitor_token)).searchRecorded, true);
  await start(428, { visitor_token: randomBytes(32).toString('base64url') });
  await start(201);
  await start(428);

  const { body: key } = await call(server.base, '/api/workspaces/1/messenger-key',
    { ...credentials, method: 'POST', status: 201, payload: {} });
  const { body: customer } = await call(server.base, '/messenger/identity',
    { method: 'POST', status: 201, authorization: 'Bearer ' + key.key, payload: { user_id: 'verified-search-customer' } });
  await start(401, {}, 'Bearer msgid.invalid');
  await start(201, { visitor_token: undefined, message: 'Verified customer starts without search' }, 'Bearer ' + customer.messenger_token);
  const { body: inbox } = await call(server.base, '/api/workspaces/1/inbox', credentials);
  assert.equal(inbox.conversations.length, 2);
});

test('knowledge drafts, translations, unlisted publications and feedback respect Help Center visibility', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-knowledge-'));
  let server = await startServer(join(dir, 'knowledge.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const ws = '/api/workspaces/1/knowledge';
  const agent = (path, method = 'GET', payload, status = 200) => request(ws + path, { authorization: auth, method, payload, status });
  const publicPage = async (path, status = 200) => {
    const response = await fetch(server.base + path);
    assert.equal(response.status, status);
    return response.text();
  };
  const { body: initial } = await agent('');
  const center = initial.centers[0];
  await agent('/centers/' + center.id, 'PATCH', { ...center, languages: ['en', 'fr'] });
  const { body: localeCenter } = await agent('/centers', 'POST', {
    name: 'Wholesale Help', heading: 'Wholesale help', theme: 'teal', languages: ['en'], slug: 'wholesale', enabled: true, chatLink: false,
  }, 201);
  const { body: group } = await agent('/groups', 'POST', {
    name: 'Store setup', centerId: center.id, translations: { fr: { name: 'Configuration de la boutique' } },
  }, 201);
  const { body: child } = await agent('/groups', 'POST', { name: 'Orders', centerId: center.id, parentId: group.id }, 201);
  await agent('/groups/' + group.id, 'PATCH', { name: group.name, parentId: child.id }, 400);
  const content = {
    kind: 'public', locale: 'en', title: 'Connect your store', description: 'A Shopify setup guide',
    body: '## Before you start\n\n**Save your settings.**\n\n<script>alert("bad")</script>\n\n[Unsafe](javascript:alert)',
    placements: [{ centerId: center.id, collectionId: child.id }, { centerId: localeCenter.id }],
  };
  const { body: draft } = await agent('/articles', 'POST', content, 201);
  const root = '/help/support-workspace/support';
  const publicURL = root + '/article/' + draft.id;
  await publicPage(publicURL, 404);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN0sAAAAASUVORK5CYII=';
  const { body: image } = await agent('/articles/' + draft.id + '/images', 'POST', { type: 'image/png', encoded: png }, 201);
  await agent('/articles/' + draft.id + '/images', 'POST', { type: 'image/svg+xml', encoded: png }, 400);
  await publicPage(image.url, 404);
  const staffImage = await fetch(server.base + image.url, { headers: { Authorization: auth } });
  assert.equal(staffImage.headers.get('content-type'), 'image/png');
  content.body += '\n\n![Diagram](' + image.url + ')';
  const { body: published } = await agent('/articles/' + draft.id, 'PATCH', { ...content, action: 'publish', revision: draft.revision });
  const page = await publicPage(publicURL);
  assert.match(page, /<strong>Save your settings.<\/strong>/);
  assert.match(page, /&lt;script&gt;/);
  assert.doesNotMatch(page, /href="javascript:/);
  assert.ok(page.includes(image.url));
  const publicImage = await fetch(server.base + image.url);
  assert.equal(publicImage.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await publicImage.arrayBuffer()).toString('base64'), png);
  const collection = id => root + '/collection/' + id + '?lang=en';
  assert.ok((await publicPage(root)).includes('href="' + collection(group.id) + '"'));
  assert.ok((await publicPage(collection(group.id))).includes('href="' + collection(child.id) + '"'));
  assert.ok((await publicPage(collection(child.id))).includes('href="' + publicURL + '?lang=en"'));
  assert.match(await publicPage(root + '?q=Shopify'), /Connect your store/);
  const wholesale = '/help/support-workspace/wholesale';
  assert.doesNotMatch(await publicPage(wholesale + '?q=Shopify'), /Connect your store/);
  assert.doesNotMatch(await publicPage(wholesale), /Connect your store/);
  const unlisted = await publicPage(wholesale + '/article/' + draft.id);
  assert.match(unlisted, /noindex/);
  assert.match(unlisted, /<h1>Connect your store<\/h1>/);
  const { body: wholesaleGroup } = await agent('/groups', 'POST', { name: 'Wholesale setup', centerId: localeCenter.id }, 201);
  for (const [title, placements] of [
    ['Workspace guide for both centers', [{ centerId: center.id, collectionId: child.id }, { centerId: localeCenter.id, collectionId: wholesaleGroup.id }]],
    ['Workspace guide for the first center', [{ centerId: center.id, collectionId: child.id }]],
  ]) await agent('/articles', 'POST', { kind: 'public', locale: 'en', action: 'publish', title, body: 'Center-specific instructions.', placements }, 201);
  const firstList = await publicPage(collection(child.id));
  const secondList = await publicPage(wholesale + '/collection/' + wholesaleGroup.id + '?lang=en');
  assert.match(firstList, /Workspace guide for both centers/);
  assert.match(firstList, /Workspace guide for the first center/);
  assert.match(secondList, /Workspace guide for both centers/);
  assert.doesNotMatch(secondList, /Workspace guide for the first center|Connect your store/);
  const versionB = { ...content, title: 'A newer draft', body: 'New publication text.' };
  const { body: edited } = await agent('/articles/' + draft.id, 'PATCH', { ...versionB, revision: published.revision });
  const currentPublic = await publicPage(publicURL);
  assert.match(currentPublic, /<h1>Connect your store<\/h1>/);
  assert.doesNotMatch(currentPublic, /A newer draft|New publication text/);
  const { body: publishedB } = await agent('/articles/' + draft.id, 'PATCH', { ...versionB, revision: edited.revision, action: 'publish' });
  assert.match(await publicPage(publicURL), /<h1>A newer draft<\/h1>/);
  assert.match(await publicPage(publicURL), /New publication text/);
  const { body: translated } = await agent('/articles/' + draft.id, 'PATCH', {
    ...content, action: 'publish', locale: 'fr', title: 'Connecter votre boutique', body: 'Première étape.', revision: publishedB.revision,
  });
  assert.match(await publicPage(root + '?lang=fr'), /Configuration de la boutique/);
  const englishArticle = await publicPage(publicURL + '?lang=en');
  const frenchLink = englishArticle.match(/href="([^"]+)" lang="fr"/)?.[1];
  assert.equal(frenchLink, publicURL + '?lang=fr');
  const frenchArticle = await publicPage(frenchLink);
  assert.match(frenchArticle, /Connecter votre boutique/);
  assert.ok(frenchArticle.includes('href="' + root + '/collection/' + child.id + '?lang=fr"'));
  assert.ok(frenchArticle.includes('href="' + publicURL + '?lang=en" lang="en"'));
  const { body: privateArticle } = await agent('/articles', 'POST', {
    kind: 'internal', locale: 'en', title: 'Internal billing procedure', body: 'Private procedure', action: 'publish',
  }, 201);
  assert.equal((await agent('/articles/' + privateArticle.id)).body.translations[0].publishedBody, 'Private procedure');
  await publicPage(root + '/article/' + privateArticle.id, 404);
  assert.ok(!(await agent('/share')).body.articles.some(article => article.id === privateArticle.id));

  const voter = randomBytes(32).toString('base64url');
  for (const positive of [false, true]) await request(publicURL + '/feedback', {
    method: 'POST', status: 201, payload: { positive, locale: 'en', voter },
  });
  await publicPage(root + '?q=Missing+article');
  const { body: stats } = await agent('/stats');
  assert.equal(stats.votes, 1);
  assert.equal(stats.helpful, 1);
  assert.ok(stats.views >= 3);
  assert.equal(stats.searches.find(item => item.term === 'missing article').misses, 1);
  const { body: second } = await request('/api/workspaces', { method: 'POST', status: 201,
    authorization: auth, payload: { name: 'Other workspace' } });
  await request('/api/workspaces/' + second.id + '/knowledge/articles/' + draft.id, { authorization: auth, status: 404 });
  await publicPage('/help/' + second.slug + '/support/article/' + draft.id, 404);
  const { body: restored } = await agent('/articles/' + draft.id, 'PATCH', {
    action: 'restore_revision', sourceRevision: published.revision, revision: translated.revision,
  });
  const restoredEnglish = restored.translations.find(item => item.locale === 'en');
  assert.equal(restoredEnglish.title, content.title);
  assert.equal(restoredEnglish.body, content.body);
  assert.equal(restoredEnglish.publishedTitle, versionB.title);
  const { body: republished } = await agent('/articles/' + draft.id, 'PATCH', {
    ...content, ...restoredEnglish, action: 'publish', revision: restored.revision,
  });
  assert.match(await publicPage(publicURL), /<h1>Connect your store<\/h1>/);
  assert.match(await publicPage(publicURL), /Save your settings/);
  await agent('/articles/' + draft.id, 'PATCH', { action: 'unpublish', locale: 'en', revision: republished.revision });
  await publicPage(publicURL, 404);
  await publicPage(image.url, 404);
  await server.stop();
  server = await startServer(join(dir, 'knowledge.sqlite'));
  assert.match(await publicPage(publicURL + '?lang=fr'), /Connecter votre boutique/);
});

test('Knowledge and Help Center parity acceptance checks', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-help-parity-'));
  const server = await startServer(join(dir, 'knowledge.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const root = '/help/support-workspace/support';
  const agent = (path, method = 'GET', payload, status = 200) =>
    request('/api/workspaces/1/knowledge' + path, { authorization: auth, method, payload, status });
  const page = async (path, headers) => {
    const response = await fetch(server.base + path, { headers });
    assert.equal(response.status, 200);
    return response.text();
  };
  const { body: { centers: [center] } } = await agent('');
  const { body: group } = await agent('/groups', 'POST', { centerId: center.id, name: 'Orders' }, 201);
  const publish = async (title, description, body, position, listed = true) => (await agent('/articles', 'POST', {
    kind: 'public', locale: 'en', action: 'publish', title, description, body, placements: [
      { centerId: center.id, collectionId: listed ? group.id : null, position },
    ],
  }, 201)).body;
  const bodyMatch = await publish('Order FAQ', '', 'A package might need a refund.', 0);
  const descriptionMatch = await publish('Billing policies', 'Refund policy', 'Review the policy.', 1);
  const titleMatch = await publish('Refund a payment', '', '## First steps\n\nCheck your order.\n\n## First steps\n\nRequest help.', 2);
  const excluded = await publish('Hidden refunds', '', 'An unlisted policy.', 0, false);
  const article = root + '/article/' + titleMatch.id;

  await t.test('KNW-004 heading links resolve on a separate article request', async () => {
    const html = await page(article);
    const sectionLink = html.match(/<h3 id="section-2">First steps<a class="help-section-link" href="(#[^"]+)"/)?.[1];
    assert.equal(sectionLink, '#section-2');
    assert.match(await page(new URL(sectionLink, server.base + article).href.slice(server.base.length)), /<h3 id="section-2">First steps/);
    assert.equal((html.match(/id="section-2"/g) || []).length, 1);
    assert.match(html, /<h3 id="section-1">First steps/);
  });

  await t.test('KNW-035 a shared word ranks title, description, then body without exposing unlisted articles', async () => {
    const html = await page(root + '?q=refund');
    const listings = Array.from(html.matchAll(/<li><a href="\/help\/support-workspace\/support\/article\/(\d+)/g), match => Number(match[1]));
    assert.deepEqual(listings, [titleMatch.id, descriptionMatch.id, bodyMatch.id]);
    assert.doesNotMatch(html, new RegExp('/article/' + excluded.id + '\\b'));
    const collection = await page(root + '/collection/' + group.id);
    assert.ok(collection.indexOf('Order FAQ') < collection.indexOf('Refund a payment'));
  });

  await t.test('KNW-043 the setting controls listed pages without breaking direct visits', async () => {
    assert.doesNotMatch(await page(article), /<meta name="robots"/);
    const { body: saved } = await agent('/centers/' + center.id, 'PATCH', { ...center, indexable: false });
    assert.equal(saved.indexable, false);
    for (const path of [root, root + '/collection/' + group.id, article])
      assert.match(await page(path), /<meta name="robots" content="noindex">/);
    const { indexable: _, ...legacySettings } = saved;
    const { body: legacyUpdate } = await agent('/centers/' + center.id, 'PATCH', { ...legacySettings, heading: 'Help for orders' });
    assert.equal(legacyUpdate.indexable, false);
    const { body: restored } = await agent('/centers/' + center.id, 'PATCH', { ...legacyUpdate, indexable: true });
    assert.equal(restored.indexable, true);
    assert.doesNotMatch(await page(article), /<meta name="robots"/);
    assert.match(await page(root + '/article/' + excluded.id), /<meta name="robots" content="noindex">/);
  });

  await t.test('KNW-034 browser language chooses a translation and the language selector overrides it', async () => {
    const latest = (await agent('')).body.centers[0];
    await agent('/centers/' + center.id, 'PATCH', { ...latest, languages: ['en', 'fr'] });
    await agent('/groups/' + group.id, 'PATCH', { ...group, translations: { fr: { name: 'Commandes' } } });
    await agent('/articles/' + titleMatch.id, 'PATCH', {
      action: 'publish', locale: 'fr', title: 'Rembourser un paiement', body: 'Vérifiez votre commande.',
      revision: titleMatch.revision, placements: [{ centerId: center.id, collectionId: group.id, position: 2 }],
    });
    const french = { 'Accept-Language': 'de;q=1, fr-CA;q=0.9, en;q=0.8' };
    const response = await fetch(server.base + root, { headers: french });
    assert.equal(response.headers.get('vary'), 'Accept-Language');
    const home = await response.text();
    assert.match(home, /<html lang="fr">/);
    assert.match(home, />Commandes</);
    const englishLink = home.match(/href="([^"]+)" lang="en"/)?.[1];
    const english = await page(englishLink, french);
    assert.match(english, /<html lang="en">/);
    assert.match(english, />Orders</);
    assert.match(await page(article, french), /Rembourser un paiement/);
    assert.match(await page(article, { 'Accept-Language': 'fr;q=0, en;q=0.7' }), /<html lang="en">/);
    assert.match(await page(root + '/article/' + bodyMatch.id, french), /<html lang="en">/);
  });

  await t.test('KNW-037 a neutral vote is distinct in article and library reports', async () => {
    assert.match(await page(article), /data-vote="neutral" aria-pressed="false">Somewhat/);
    const vote = (reaction, voter = randomBytes(32).toString('base64url'), status = 201) =>
      request(article + '/feedback', { method: 'POST', status, payload: { reaction, locale: 'en', voter } });
    const undecided = randomBytes(32).toString('base64url');
    await vote('negative', undecided);
    await vote('neutral', undecided);
    await vote('negative');
    await vote('positive');
    await vote('unknown', undecided, 400);
    for (const path of ['/stats', '/stats/' + titleMatch.id]) {
      const { body: { votes, helpful, neutral, negative } } = await agent(path);
      assert.deepEqual({ votes, helpful, neutral, negative }, { votes: 3, helpful: 1, neutral: 1, negative: 1 });
    }
  });

  await t.test('KNW-008 an article can move to a fourth-level staff folder', async () => {
    const nested = [];
    let parentId = null;
    for (let i = 1; i <= 10; i++) {
      const { body: folder } = await agent('/groups', 'POST', { name: 'Staff folder ' + i, parentId }, 201);
      nested.push(folder);
      parentId = folder.id;
    }
    await agent('/groups', 'POST', { name: 'Too deep', parentId }, 400);
    await agent('/groups/' + nested[0].id, 'PATCH', { ...nested[0], parentId }, 400);
    const { body: subgroup } = await agent('/groups', 'POST', { name: 'Child collection', centerId: center.id, parentId: group.id }, 201);
    const { body: leaf } = await agent('/groups', 'POST', { name: 'Leaf collection', centerId: center.id, parentId: subgroup.id }, 201);
    await agent('/groups', 'POST', { name: 'Fourth collection', centerId: center.id, parentId: leaf.id }, 400);
    const payload = { kind: 'internal', title: 'Staff note', body: 'Private reference', folderId: nested[0].id };
    const { body: internal } = await agent('/articles', 'POST', payload, 201);
    const { body: moved } = await agent('/articles/' + internal.id, 'PATCH', {
      ...payload, revision: internal.revision, folderId: nested[3].id,
    });
    const { body: entries } = await agent('');
    assert.equal(moved.folderId, nested[3].id);
    assert.ok(entries.articles.some(article => article.id === internal.id && article.folderId === nested[3].id));
  });

  await t.test('KNW-036 an enabled center recommends related published and listed articles', async () => {
    const { body: { centers: [latest] } } = await agent('');
    assert.doesNotMatch(await page(article), /id="related-articles-title"/);
    const { body: configured } = await agent('/centers/' + center.id, 'PATCH', { ...latest, relatedArticles: true });
    assert.equal(configured.relatedArticles, true);
    const { body: unrelated } = await agent('/articles', 'POST', {
      kind: 'public', locale: 'en', action: 'publish', title: 'Account sign in', body: 'Change a forgotten password.',
      placements: [{ centerId: center.id, collectionId: group.id }],
    }, 201);
    const html = await page(article);
    const region = html.match(/<section class="help-related"[^>]*>(.*?)<\/section>/s)?.[1];
    assert.ok(region);
    assert.doesNotMatch(region, new RegExp('/article/(?:' + excluded.id + '|' + unrelated.id + '|' + titleMatch.id + ')\\b'));
    const suggestedLink = root + '/article/' + descriptionMatch.id + '?lang=en';
    assert.ok(region.includes('href="' + suggestedLink + '"'));
    assert.match(await page(suggestedLink), /<h1>Billing policies<\/h1>/);
  });

  await t.test('KNW-032 stored branding appears on public pages and uses a local image', async () => {
    const current = (await agent('')).body.centers[0];
    const logo = { type: 'image/png', encoded: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN0sAAAAASUVORK5CYII=' };
    assert.equal((await fetch(server.base + root + '/logo')).status, 404);
    await agent('/centers/' + center.id, 'PATCH', { ...current, footerLinks: [{ label: 'Unsafe', href: 'javascript:alert(1)' }] }, 400);
    await agent('/centers/' + center.id, 'PATCH', { ...current, logo: { ...logo, type: 'image/svg+xml' } }, 400);
    const { body: styled } = await agent('/centers/' + center.id, 'PATCH', { ...current, font: 'serif', logo,
      footerLinks: [{ label: 'Storefront terms', href: 'https://example.test/terms' }] });
    assert.equal(styled.hasLogo, true);
    assert.equal(styled.font, 'serif');
    const html = await page(article);
    assert.match(html, /help-font-serif/);
    assert.match(html, /class="help-logo" src="\/help\/support-workspace\/support\/logo"/);
    assert.match(html, /href="https:\/\/example.test\/terms" rel="noreferrer">Storefront terms/);
    const uploaded = await fetch(server.base + root + '/logo');
    assert.equal(uploaded.headers.get('content-type'), logo.type);
    assert.equal(Buffer.from(await uploaded.arrayBuffer()).toString('base64'), logo.encoded);
    const { body: disabled } = await agent('/centers/' + center.id, 'PATCH', { ...styled, enabled: false });
    assert.equal((await fetch(server.base + root + '/logo')).status, 404);
    assert.equal((await fetch(server.base + root + '/logo', { headers: { Authorization: auth } })).status, 200);
    await agent('/centers/' + center.id, 'PATCH', { ...disabled, enabled: true, logo: null });
    assert.doesNotMatch(await page(root), /class="help-logo"/);
  });

  await t.test('custom Help Center colors persist and use a same-origin stylesheet', async () => {
    const current = (await agent('')).body.centers[0];
    const save = (payload, status = 200) => agent('/centers/' + center.id, 'PATCH', payload, status);
    for (const invalid of ['#632B0', '#632B02;', '#632B02\n', ['rust']])
      await save({ ...current, theme: invalid }, 400);

    const { body: brown } = await save({ ...current, theme: '#632b02' });
    assert.equal(brown.theme, '#632B02');
    const { theme: omitted, ...settings } = brown;
    const { body: edited } = await save({ ...settings, heading: 'Coffee help' });
    assert.equal(edited.theme, '#632B02');
    const rendered = await fetch(server.base + root);
    assert.match(rendered.headers.get('content-security-policy'), /style-src 'self';/);
    const html = await rendered.text();
    assert.match(html, /class="help-site theme-custom /);
    assert.match(html, /href="\/help\/colors\/632b02.css"/);
    const css = await fetch(server.base + '/help/colors/632b02.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
    assert.match(await css.text(), /--help-brand: #632B02; --help-on-brand: #fff/);
    const lightCss = await fetch(server.base + '/help/colors/ffffff.css');
    assert.match(await lightCss.text(), /--help-brand: #FFFFFF; --help-on-brand: #000/);

    await save({ ...edited, theme: 'rust' });
    const preset = await page(root);
    assert.match(preset, /class="help-site theme-rust /);
    assert.doesNotMatch(preset, /href="\/help\/colors\//);
  });
});

test('Knowledge library search and bulk move parity', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-library-'));
  const server = await startServer(join(dir, 'library.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const agent = (path, method = 'GET', payload, status = 200, cookie) => request('/api/workspaces/1/knowledge' + path, {
    authorization: cookie ? undefined : auth, cookie, method, status, payload,
  });
  const { body: initial } = await agent('');
  const { body: primary } = await agent('/centers/' + initial.centers[0].id, 'PATCH', { ...initial.centers[0], languages: ['en', 'fr'] });
  const { body: other } = await agent('/centers', 'POST', {
    name: 'Second center', slug: 'second', heading: 'Second center', enabled: true, chatLink: false, languages: ['en', 'fr'],
  }, 201);
  const { body: invite } = await request('/api/workspaces/1/invitations', { authorization: auth,
    method: 'POST', status: 201, payload: { name: 'Library Teammate', email: 'library-teammate@example.com' } });
  const teammate = await request('/api/invitations/accept', { method: 'POST', payload: { token: invite.token, password: 'library-password' } });
  const publish = async (title, body, center = primary, locale = 'fr', cookie) => (await agent('/articles', 'POST', {
    kind: 'public', title, body, locale, action: 'publish', placements: [{ centerId: center.id }],
  }, 201, cookie)).body;
  const correct = await publish('Article précis', 'La politique de **retour** est simple.');
  const wording = await publish('Mots séparés', 'La politique de livraison et le retour figurent ici.');
  const otherCenter = await publish('Second guide', 'Une politique de retour existe.', other);
  const wrongLanguage = await publish('Wrong language', 'politique de retour', primary, 'en');
  const wrongAuthor = await publish('Écrit par un collègue', 'Consulter la politique de retour.', primary, 'fr', teammate.cookie);

  await t.test('KNW-009 a quoted phrase intersects locale, author, and Help Center', async () => {
    const query = '/search?' + new URLSearchParams({ q: '"politique de retour"', language: 'fr', author: '1', center: primary.id });
    assert.deepEqual((await agent(query)).body.ids, [correct.id]);
    const phrase = (await agent('/search?' + new URLSearchParams({ q: '"politique de retour"' }))).body.ids;
    assert.deepEqual(new Set(phrase), new Set([correct.id, otherCenter.id, wrongLanguage.id, wrongAuthor.id]));
    assert.ok((await agent('/search?q=livraison+simple')).body.ids.includes(wording.id));
  });

  await t.test('KNW-010 moves selected articles in one transaction without changing unselected articles', async () => {
    const { body: folder } = await agent('/groups', 'POST', { name: 'Returns library' }, 201);
    const selected = [correct, wording, otherCenter].map(({ id, revision }) => ({ id, revision }));
    const stale = [selected[0], { ...selected[1], revision: 999 }];
    await agent('/articles/move-folder', 'POST', { folderId: folder.id, articles: stale }, 412);
    assert.equal((await agent('/articles/' + correct.id)).body.folderId, null);
    assert.deepEqual((await agent('/articles/move-folder', 'POST', { folderId: folder.id, articles: selected })).body, { moved: 3 });
    const entries = (await agent('')).body.articles;
    assert.deepEqual(entries.filter(article => article.folderId === folder.id).map(article => article.id).sort(),
      selected.map(article => article.id).sort());
    assert.equal(entries.find(article => article.id === wrongLanguage.id).folderId, null);
    assert.deepEqual((await agent('/articles/' + correct.id)).body.placements, correct.placements);
  });

  await t.test('KNW-045 moving an article before a sibling updates public collection order', async () => {
    const { body: source } = await agent('/groups', 'POST', { name: 'Old collection', centerId: primary.id }, 201);
    const { body: destination } = await agent('/groups', 'POST', { name: 'New collection', centerId: primary.id }, 201);
    const { body: offCenter } = await agent('/groups', 'POST', { name: 'Other collection', centerId: other.id }, 201);
    const place = async (title, collectionId, position) => (await agent('/articles', 'POST', {
      action: 'publish', kind: 'public', locale: 'en', title, body: 'Public details.',
      placements: [{ centerId: primary.id, collectionId, position }],
    }, 201)).body;
    const moving = await place('Moved article', source.id, 0);
    const first = await place('First sibling', destination.id, 0);
    const last = await place('Last sibling', destination.id, 4);
    const payload = { id: moving.id, revision: moving.revision, centerId: primary.id, collectionId: destination.id, beforeId: last.id };
    await agent('/collections/move-article', 'POST', { ...payload, collectionId: offCenter.id }, 400);
    await agent('/collections/move-article', 'POST', { ...payload, beforeId: correct.id }, 409);
    assert.deepEqual((await agent('/collections/move-article', 'POST', payload)).body, { moved: moving.id });
    const publicCollection = async id => (await fetch(server.base + '/help/support-workspace/support/collection/' + id + '?lang=en')).text();
    assert.doesNotMatch(await publicCollection(source.id), /Moved article/);
    const html = await publicCollection(destination.id);
    const displayed = Array.from(html.matchAll(/\/article\/(\d+)\?lang=en/g), match => Number(match[1]));
    assert.deepEqual(displayed, [first.id, moving.id, last.id]);
    assert.deepEqual((await agent('/articles/' + moving.id)).body.placements, [{ centerId: primary.id, collectionId: destination.id, position: 1 }]);
  });

  await t.test('KNW-041 legacy article links redirect to the mapped public destination', async () => {
    const root = '/help/support-workspace/support';
    const oldPath = root + '/en/articles/342-previous-policy';
    const route = '/centers/' + primary.id + '/redirects';
    const initial = { source: server.base + oldPath, articleId: wrongLanguage.id };
    await agent(route, 'POST', initial, 403, teammate.cookie);
    await agent(route, 'POST', { ...initial, source: 'https://example.test' + oldPath }, 400);
    await agent(route, 'POST', { ...initial, articleId: otherCenter.id }, 400);
    await agent(route, 'POST', { ...initial, source: root + '/article/' + wrongLanguage.id }, 400);
    const { body: saved } = await agent(route, 'POST', initial, 201);
    const [entry] = saved.redirects;
    assert.equal(entry.source, oldPath);
    assert.equal(entry.articleId, wrongLanguage.id);
    await agent(route, 'POST', initial, 409);
    const response = await fetch(server.base + oldPath, { redirect: 'manual' });
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), root + '/article/' + wrongLanguage.id + '?lang=en');
    assert.match(await (await fetch(server.base + oldPath)).text(), /<h1>Wrong language<\/h1>/);
    await agent(route + '/' + entry.id, 'PATCH', { ...initial, articleId: correct.id });
    assert.match(await (await fetch(server.base + oldPath)).text(), /<h1>Article précis<\/h1>/);
    await agent(route + '/' + entry.id, 'DELETE');
    assert.equal((await fetch(server.base + oldPath)).status, 404);
  });

  await t.test('KNW-011 a shared tag filters otherwise unrelated articles without changing contacts', async () => {
    const { body: contact } = await request('/api/workspaces/1/contacts', { authorization: auth, method: 'POST', status: 201, payload: {
      details: { name: 'Contact with review label' }, metadata: { tags: ['Needs review'] },
    } });
    const attach = async (id, tagName) => {
      const { body: record } = await agent('/articles/' + id);
      const locale = record.translations[0];
      return (await agent('/articles/' + id, 'PATCH', {
        ...locale, revision: record.revision, tags: [tagName],
      })).body.tags[0];
    };
    const first = await attach(correct.id, 'Needs review');
    const second = await attach(otherCenter.id, 'NEEDS REVIEW');
    assert.equal(first.id, second.id);
    assert.deepEqual(new Set((await agent('/search?tag=' + first.id)).body.ids), new Set([correct.id, otherCenter.id]));
    assert.deepEqual((await agent('/search?' + new URLSearchParams({ tag: first.id, center: primary.id, q: '"politique de retour"' }))).body.ids, [correct.id]);
    const publicPage = await fetch(server.base + '/help/support-workspace/support/article/' + correct.id + '?lang=fr');
    assert.doesNotMatch(await publicPage.text(), /Needs review/);
    assert.deepEqual((await request('/api/workspaces/1/contacts/' + contact.id, { authorization: auth })).body.metadata.tags, ['Needs review']);
    await request('/api/workspaces/1/contact-tags/' + first.id, { authorization: auth, method: 'PATCH', payload: { name: 'Review later' } });
    assert.equal((await agent('/articles/' + correct.id)).body.tags[0].name, 'Review later');
    assert.deepEqual(new Set((await agent('/search?tag=' + first.id)).body.ids), new Set([correct.id, otherCenter.id]));
  });

  await t.test('KNW-021 the published byline can differ from the original creator', async () => {
    const current = (await agent('')).body.centers.find(center => center.id === primary.id);
    const { body: enabled } = await agent('/centers/' + current.id, 'PATCH', { ...current, showAuthor: true });
    const { body: article } = await agent('/articles/' + wrongLanguage.id);
    const path = server.base + '/help/support-workspace/support/article/' + article.id + '?lang=en';
    const content = article.translations[0];
    const bylineId = teammate.body.user.id;
    assert.match(await (await fetch(path)).text(), new RegExp('Written by ' + article.author));
    await agent('/articles/' + article.id, 'PATCH', { ...content, revision: article.revision, bylineId: 9999 }, 400);
    const { body: draft } = await agent('/articles/' + article.id, 'PATCH', { ...content, revision: article.revision, bylineId });
    assert.equal(draft.bylineId, bylineId);
    assert.equal(draft.author, article.author);
    assert.doesNotMatch(await (await fetch(path)).text(), /Written by Library Teammate/);
    await agent('/articles/' + article.id, 'PATCH', { ...content, revision: draft.revision, action: 'publish' });
    assert.match(await (await fetch(path)).text(), /Written by Library Teammate/);
    await agent('/centers/' + enabled.id, 'PATCH', { ...enabled, showAuthor: false });
    assert.doesNotMatch(await (await fetch(path)).text(), /class="article-byline"/);
  });

  await t.test('KNW-020 publishers can publish while viewers can discover but cannot edit', async () => {
    const userId = teammate.body.user.id;
    const role = access => agent('/access', 'PATCH', { userId, access });
    const member = (path, method = 'GET', payload, status = 200) => agent(path, method, payload, status, teammate.cookie);
    await role('view');
    const permissions = (await member('')).body;
    assert.equal(permissions.access, 'view');
    assert.ok((await member('/search?q=permission')).body.ids.length === 0);
    await member('/access', 'GET', undefined, 403);
    const fixture = { kind: 'public', locale: 'en', title: 'Permission guide', body: 'Customer-facing support material.',
      placements: [{ centerId: primary.id }] };
    const { body: article } = await agent('/articles', 'POST', { ...fixture, action: 'publish' }, 201);
    assert.deepEqual((await member('/search?q=permission')).body.ids, [article.id]);
    assert.equal((await member('/articles/' + article.id)).body.translations[0].publishedTitle, fixture.title);
    await member('/articles/' + article.id, 'PATCH', { ...fixture, revision: article.revision, title: 'Unauthorized update' }, 403);
    await member('/articles', 'POST', { ...fixture, action: 'publish' }, 403);

    await role('edit');
    await member('/articles/' + article.id, 'PATCH', { ...fixture, revision: article.revision, placements: [] }, 403);
    const { body: draft } = await member('/articles/' + article.id, 'PATCH', { ...fixture, revision: article.revision, title: 'Editor draft' });
    assert.equal(draft.translations[0].title, 'Editor draft');
    assert.equal(draft.translations[0].publishedTitle, fixture.title);
    await member('/articles/' + article.id, 'PATCH', { ...fixture, revision: draft.revision, action: 'publish' }, 403);

    await role('publish');
    const { body: promoted } = await member('/articles/' + article.id, 'PATCH',
      { ...fixture, revision: draft.revision, action: 'publish', title: 'Publisher update' });
    assert.equal(promoted.translations[0].publishedTitle, 'Publisher update');
  });
});

test('KNW-018 scheduled publication survives a restart and publishes the queued snapshot on time', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-scheduled-article-'));
  const file = join(dir, 'knowledge.sqlite');
  let server = await startServer(file);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const agent = (path, method = 'GET', payload, status = 200) =>
    call(server.base, '/api/workspaces/1/knowledge' + path, { authorization: auth, method, status, payload });
  const { body: { centers: [center] } } = await agent('');
  const { body: group } = await agent('/groups', 'POST', { centerId: center.id, name: 'Planned guides' }, 201);
  const content = { kind: 'public', locale: 'en', title: 'Scheduled launch guide', body: 'The original queued snapshot.',
    placements: [{ centerId: center.id, collectionId: group.id }] };
  const { body: draft } = await agent('/articles', 'POST', content, 201);
  const path = '/help/support-workspace/support/article/' + draft.id;
  const dueAt = Date.now() + 3000;
  await agent('/articles/' + draft.id, 'PATCH', { ...content, revision: draft.revision, action: 'schedule', dueAt: Date.now() - 1000 }, 400);
  const { body: scheduled } = await agent('/articles/' + draft.id, 'PATCH', { ...content, revision: draft.revision, action: 'schedule', dueAt });
  assert.equal(scheduled.publications[0].dueAt, dueAt);
  assert.equal((await fetch(server.base + path)).status, 404);
  assert.doesNotMatch(await (await fetch(server.base + '/help/support-workspace/support?q=launch')).text(), /Scheduled launch guide/);
  const { body: edited } = await agent('/articles/' + draft.id, 'PATCH',
    { ...content, revision: scheduled.revision, title: 'Later unpublished draft', body: 'A separate newer draft.' });
  assert.equal(edited.publications[0].dueAt, dueAt);
  await server.stop();
  server = await startServer(file);
  assert.equal((await fetch(server.base + path)).status, 404);
  let response;
  for (let i = 0; i < 45; i++) {
    response = await fetch(server.base + path);
    if (response.ok) break;
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  assert.equal(response.status, 200);
  assert.ok(Date.now() >= dueAt);
  const published = await response.text();
  assert.match(published, /Scheduled launch guide/);
  assert.match(published, /The original queued snapshot/);
  assert.doesNotMatch(published, /Later unpublished draft/);
  const { body: current } = await agent('/articles/' + draft.id);
  assert.deepEqual(current.publications, []);
  assert.equal(current.translations[0].title, 'Later unpublished draft');
  const { body: rescheduled } = await agent('/articles/' + draft.id, 'PATCH',
    { ...content, revision: current.revision, action: 'schedule', dueAt: Date.now() + 60_000 });
  const { body: canceled } = await agent('/articles/' + draft.id, 'PATCH',
    { locale: 'en', revision: rescheduled.revision, action: 'cancel_schedule' });
  assert.deepEqual(canceled.publications, []);
});

test('article embeds normalize supported shares and keep playback settings', () => {
  for (const [source, player] of [
    ['https://youtu.be/M7lc1UVf-VE?t=1m20s', 'https://www.youtube-nocookie.com/embed/M7lc1UVf-VE?start=80'],
    ['https://vimeo.com/76979871/123abc456', 'https://player.vimeo.com/video/76979871?h=123abc456'],
    ['https://www.loom.com/share/e5b8c04bca094dd8a5507925ab887002?t=20s', 'https://www.loom.com/embed/e5b8c04bca094dd8a5507925ab887002?t=20s'],
    ['https://fast.wistia.com/embed/iframe/gmwg9g412y', 'https://fast.wistia.net/embed/iframe/gmwg9g412y'],
    ['https://app.supademo.com/demo/6Sh_sIRwqARe7uZnExFPo', 'https://app.supademo.com/embed/6Sh_sIRwqARe7uZnExFPo'],
  ]) {
    const embed = resolveArticleEmbed(source);
    assert.ok(embed, source);
    assert.equal(embed.player, player);
    assert.deepEqual(resolveArticleEmbed(embed.page), embed);
  }
  assert.equal(resolveArticleEmbed('https://example.com/watch?v=M7lc1UVf-VE'), null);
  assert.equal(resolveArticleEmbed('https://m.youtube.com/watch'), null);
});

test('visual article formatting publishes and stays searchable without exposing editor markup', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-visual-article-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const ws = '/api/workspaces/1/knowledge';
  const agent = (path, method = 'GET', payload, status = 200) =>
    request(ws + path, { authorization: auth, method, payload, status });
  const center = (await agent('')).body.centers[0];
  const content = { kind: 'public', locale: 'en', title: 'Shipping basics', placements: [{ centerId: center.id }] };
  const { body: draft } = await agent('/articles', 'POST', content, 201);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN0sAAAAASUVORK5CYII=';
  const { body: image } = await agent('/articles/' + draft.id + '/images', 'POST', { type: 'image/png', encoded: png }, 201);
  const body = richArticleBody('<h2 id="editor-heading">Shipping status</h2><p>Carrier <strong>scan history</strong></p>' +
    '<aside class="article-callout callout-tip" data-kind="tip"><p>Keep your receipt</p></aside>' +
    '<table><tbody><tr><th>State</th><td>Shipped</td></tr></tbody></table>' +
    '<img src="' + image.url + '" alt="Example receipt">' +
    '<figure data-article-embed data-url="https://youtu.be/M7lc1UVf-VE" data-label="Video demo"></figure>' +
    '<a data-article-button href="https://example.com/orders">Open orders</a>' +
    '<iframe src="https://example.com/unapproved"></iframe><script>editor-only text</script>');
  await agent('/articles/' + draft.id, 'PATCH', { ...content, body, revision: draft.revision, action: 'publish' });
  const response = await fetch(server.base + '/help/support-workspace/support/article/' + draft.id);
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.match(page, /<h2 id="section-1">Shipping status<a class="help-section-link" href="#section-1"/);
  assert.match(page, /<strong>scan history<\/strong>/);
  assert.match(page, /class="article-callout callout-tip"/);
  assert.match(page, /class="article-table"/);
  assert.ok(page.includes('<img src="' + image.url + '" alt="Example receipt"'));
  assert.match(page, /<iframe src="https:\/\/www\.youtube-nocookie\.com\/embed\/M7lc1UVf-VE" title="Video demo"/);
  assert.match(page, /class="article-action"[^>]*>Open orders<\/a>/);
  assert.doesNotMatch(page, /editor-heading|editor-only text|unapproved/);
  assert.match(response.headers.get('Content-Security-Policy'), /frame-src https:\/\/www\.youtube-nocookie\.com/);
  const inline = await request('/api/widget/articles/' + draft.id + '?center=support&lang=en');
  assert.match(inline.body.body, /sandbox="allow-scripts allow-same-origin"/);
  const widgetPage = await fetch(server.base + '/widget');
  assert.match(widgetPage.headers.get('Content-Security-Policy'), /frame-src https:\/\/www\.youtube-nocookie\.com/);
  assert.equal((await fetch(server.base + image.url)).status, 200);
  assert.deepEqual((await agent('/search?q=receipt')).body.ids, [draft.id]);
  assert.equal((await agent('/share?q=scan')).body.articles[0].id, draft.id);
});

test('chat article cards persist and only open published content in their workspace', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-article-card-'));
  const database = join(dir, 'support.sqlite');
  let server = await startServer(database);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const request = (path, options) => call(server.base, path, options);
  const ws = '/api/workspaces/1';
  const agent = (path, method = 'GET', payload, status = 200) =>
    request(ws + path, { authorization: auth, method, payload, status });
  const { body: catalog } = await agent('/knowledge');
  const content = {
    kind: 'public', locale: 'en', title: 'Track a coffee order', description: 'Find your carrier and tracking number.',
    body: 'Open **Orders** and select your order.', placements: [{ centerId: catalog.centers[0].id }],
  };
  const { body: draft } = await agent('/knowledge/articles', 'POST', content, 201);
  const card = { id: draft.id, center: 'support', locale: 'en' };
  const reader = '/api/widget/articles/' + draft.id + '?center=support&lang=en';
  const { body: started } = await request('/api/widget/start', { method: 'POST', status: 201,
    payload: { name: 'Article Test', email: 'article@example.com', message: 'Where is my order?' } });
  const { body: inbox } = await agent('/inbox');
  const messages = '/inbox/' + inbox.conversations[0].id + '/messages';

  await agent(messages, 'POST', { articles: [card] }, 404);
  await request(reader, { status: 404 });
  const { body: published } = await agent('/knowledge/articles/' + draft.id, 'PATCH',
    { ...content, revision: draft.revision, action: 'publish' });
  await agent(messages, 'POST', { kind: 'note', message: 'Private', articles: [card] }, 400);
  await agent(messages, 'POST', { articles: [card, { ...card, locale: 'fr' }] }, 404);
  const { body: withArticle } = await agent(messages, 'POST',
    { articles: [{ ...card, title: 'Client supplied', path: '/unrelated' }, card] }, 201);
  const sent = withArticle.messages.at(-1);
  assert.equal(withArticle.messages.length, 2);
  assert.equal(sent.body, '');
  assert.deepEqual(sent.articles, [{ ...card, title: content.title, description: content.description,
    path: '/help/support-workspace/support/article/' + draft.id + '?lang=en' }]);
  assert.equal((await agent('/inbox')).body.conversations[0].preview, content.title);
  assert.equal((await request(reader)).body.body, content.body);
  const { body: other } = await request('/api/workspaces', { authorization: auth, method: 'POST', status: 201,
    payload: { name: 'Other workspace' } });
  await request(reader + '&workspace=' + other.slug, { status: 404 });

  await server.stop();
  server = await startServer(database);
  const { body: customer } = await request('/api/widget/thread', { authorization: 'Bearer ' + started.token });
  assert.deepEqual(customer.messages.at(-1).articles, sent.articles);
  await agent('/knowledge/articles/' + draft.id, 'PATCH', { action: 'unpublish', locale: 'en', revision: published.revision });
  await request(reader, { status: 404 });
});

test('company profiles and exports use all linked contacts in the same workspace', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-companies-'));
  const server = await startServer(join(dir, 'companies.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const req = (path, method = 'GET', payload, status = 200) =>
    call(server.base, ws + path, { authorization: auth, method, payload, status });
  const { body: original } = await req('/contacts', 'POST', { details: { name: 'Merchant', store: 'Northside' },
    metadata: { companies: ['northside', 'Other company'] } }, 201);
  await req('/contacts', 'POST', { details: { name: 'Second merchant' }, metadata: { companies: ['NORTHSIDE'] } }, 201);
  await req('/contacts', 'POST', { details: { name: 'Individual' } }, 201);
  const { body: linked } = await req('/companies?key=northside');
  assert.equal(linked.people, 2);
  assert.equal(linked.contacts.length, 2);
  const { body: profile } = await req('/companies?key=northside', 'PATCH', {
    revision: null, name: 'Northside Roasters', plan: 'Wholesale', size: 12, website: 'https://example.com',
  });
  assert.equal(profile.people, 2);
  assert.equal((await req('/contacts/' + original.id)).body.store, profile.name);
  const filter = { match: 'all', rules: [{ field: 'company:plan', operator: 'is', value: 'Wholesale' },
    { field: 'company:size', operator: 'more', value: 10 }] };
  assert.equal((await req('/contacts/search', 'POST', { filter })).body.total, 2);
  assert.equal((await req('/contacts/search', 'POST', { filter: { match: 'all', rules: [{ field: 'company:plan', operator: 'unknown' }] } })).body.total, 1);
  const { body: exported } = await req('/contacts/export', 'POST', { filter });
  assert.match(exported.csv, /"Second merchant"/);
  assert.doesNotMatch(exported.csv, /"Individual"/);
  const { body: second } = await call(server.base, '/api/workspaces', { authorization: auth, method: 'POST', status: 201,
    payload: { name: 'Other merchants' } });
  const { body: other } = await call(server.base, '/api/workspaces/' + second.id + '/contacts/search', {
    authorization: auth, method: 'POST', payload: { filter },
  });
  assert.equal(other.total, 0);
});

test('sequence runs persist step order, freeze delays while paused, and stop on replies', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Test merchant' });
  const skipped = await store.contacts.createContact(1, { name: 'Paused merchant' });
  const at = Date.now() + 1000;
  const record = (id, seconds) => store.events.record(1, id, 'server', {
    name: 'store-connected', occurredAt: Math.floor(at / 1000) + seconds, metadata: '{}',
  });
  const create = async (name, kind, target) => (await store.sequences.save(workspace, 1, undefined, {
    name, trigger: { kind, target }, stopOnReply: true,
    steps: [{ kind: 'message', body: 'Welcome' }, { kind: 'delay', amount: 1, unit: 'minutes' }, { kind: 'message', body: 'Follow-up' }],
  })).sequence;
  const change = async (row, state, now) => (await store.sequences.setState(workspace, 1, row.id, { revision: row.revision, state }, now)).sequence;
  await record(contact, -1);
  const draft = await create('Store onboarding', 'event', 'Store.Connected');
  const live = await change(draft, 'live', at);
  await store.sequences.tick(at);
  assert.equal((await store.sequences.read(workspace, 1, live.id)).sequence.entered, 0);
  await record(contact, 0);
  await record(contact, 1);
  await store.sequences.tick(at + 2);
  assert.equal((await store.sequences.read(workspace, 1, live.id)).sequence.sent, 1);
  const paused = await change(live, 'paused', at + 30000);
  await record(skipped, 30);
  await store.sequences.tick(at + 120000);
  assert.equal((await store.sequences.read(workspace, 1, live.id)).sequence.sent, 1);
  await change(paused, 'live', at + 120000);
  await store.sequences.tick(at + 149999);
  assert.equal((await store.sequences.read(workspace, 1, live.id)).sequence.sent, 1);
  await store.sequences.tick(at + 150100);
  const after = (await store.sequences.read(workspace, 1, live.id)).sequence;
  assert.deepEqual([after.entered, after.sent, after.completed], [1, 2, 1]);
  const thread = (await store.list(1, 1))[0];
  assert.deepEqual((await store.conversation(1, thread.id, 1)).messages.map(entry => entry.body), ['Welcome', 'Follow-up']);

  const { id: segment } = await store.contactSearch.save(workspace, 1, undefined,
    { name: 'Test merchants', filter: { match: 'all', rules: [{ field: 'contact:name', operator: 'is', value: 'Test merchant' }] } });
  const second = await change(await create('Segment follow-up', 'segment', segment), 'live', at + 170000);
  await assert.rejects(() => store.contactSearch.deleteSegment(workspace, 1, segment, 1), { status: 409 });
  await store.sequences.tick(at + 170001);
  await store.addReply(1, thread.id, null, 'customer', 'Thanks');
  await store.sequences.tick(at + 240000);
  const history = await store.sequences.read(workspace, 1, second.id);
  assert.equal(history.sequence.sent, 1);
  assert.equal((history.activity)[0].state, 'stopped');
});

test('Messenger delivers sequences after restart without using event keys as chat credentials', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'dripshipper-sequences-'));
  const file = join(dir, 'support.sqlite');
  let server = await startServer(file);
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const ws = '/api/workspaces/1';
  const staff = { authorization: auth };
  const post = (path, payload, status, authorization = auth) => call(server.base, path, {
    method: 'POST', payload, status, authorization,
  });
  const { body: event } = await post(ws + '/event-key', {}, 201);
  const { body: messenger } = await post(ws + '/messenger-key', {}, 201);
  const identityInput = { user_id: 'customer-42', name: 'Demo merchant', email: 'demo-merchant@example.com' };
  await post('/messenger/identity', identityInput, 401, 'Bearer ' + event.key);
  const { body: identity } = await post('/messenger/identity', identityInput, 201, 'Bearer ' + messenger.key);
  const { body: eventIdentity } = await post('/events/identity', identityInput, 201, 'Bearer ' + event.key);
  const { body: saved } = await post(ws + '/sequences', {
    name: 'Product setup', trigger: { kind: 'event', target: 'product-synced' },
    steps: [{ kind: 'message', body: 'Your product is ready.' }],
  }, 201);
  await post(ws + '/sequences/' + saved.sequence.id + '/state', { revision: saved.sequence.revision, state: 'live' }, 200);
  await post('/events', { event_name: 'product-synced', created_at: Math.floor(Date.now() / 1000), user_id: 'customer-42' }, 202, 'Bearer ' + event.key);
  const visitorToken = randomBytes(32).toString('base64url');
  await post('/api/widget/events', { event_name: 'product-synced', created_at: Math.floor(Date.now() / 1000),
    visitor_token: visitorToken }, 202, '');
  await server.stop();
  server = await startServer(file);
  const access = { authorization: 'Bearer ' + identity.messenger_token };
  const deadline = Date.now() + 7000;
  let loaded;
  do {
    loaded = (await call(server.base, '/api/widget/thread', access)).body;
    if (!loaded) await new Promise(resolve => setTimeout(resolve, 100));
  } while (!loaded && Date.now() < deadline);
  assert.deepEqual(loaded?.messages.map(entry => entry.body), ['Your product is ready.']);
  const guest = { authorization: 'Bearer vmsg.' + visitorToken };
  const guestThread = await call(server.base, '/api/widget/thread', guest);
  assert.equal(guestThread.body.name, 'Anonymous visitor');
  assert.equal(guestThread.body.messages[0].body, 'Your product is ready.');
  const { body: began } = await post('/api/widget/start', {
    name: 'Guest merchant', email: 'guest@example.com', message: 'Thanks!', visitor_token: visitorToken,
  }, 201, '');
  assert.equal(began.thread.messages.length, 2);
  assert.equal((await call(server.base, '/api/widget/thread', guest)).body, null);
  await call(server.base, '/api/widget/thread', { authorization: 'Bearer ' + eventIdentity.token, status: 401 });
  await call(server.base, '/api/widget/thread', { authorization: 'Bearer ' + messenger.key, status: 401 });
  const { body: other } = await post('/api/workspaces', { name: 'Another brand' }, 201);
  await call(server.base, '/api/widget/thread?workspace=' + other.slug, { ...access, status: 401 });
  await call(server.base, '/api/workspaces/' + other.id + '/sequences/' + saved.sequence.id, { ...staff, status: 404 });
  const { body: detail } = await call(server.base, ws + '/sequences/' + saved.sequence.id, staff);
  assert.deepEqual([detail.sequence.entered, detail.sequence.sent, detail.sequence.completed], [2, 2, 2]);
});

test('one-off outbound freezes saved-segment membership and respects email preferences', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const add = (name, email, externalId, metadata) => store.contacts.createContact(1, { name, email, externalId, metadata });
  const first = await add('Target first', 'first@example.test', 'first');
  await add('Target duplicate', 'FIRST@example.test', 'duplicate');
  const later = await add('Target later', 'later@example.test', 'later');
  await add('Target blocked', 'blocked@example.test', null, { hasHardBounced: true });
  await add('Target anonymous', '');
  const { id: segment } = await store.contactSearch.save(workspace, 1, undefined,
    { name: 'Outbound test', filter: { match: 'all', rules: [{ field: 'contact:name', operator: 'starts', value: 'Target' }] } });
  const other = await store.accounts.createWorkspace('Other workspace', 1);
  const address = { segmentId: segment, channel: 'email' };
  assert.deepEqual(await store.outbound.preview(workspace, 1, address), {
    matched: 5, eligible: 2, sample: [{ name: 'Target first', email: 'first@example.test' }, { name: 'Target later', email: 'later@example.test' }],
    excluded: [
      { name: 'Target duplicate', email: 'FIRST@example.test', reason: 'Duplicate email address' },
      { name: 'Target blocked', email: 'blocked@example.test', reason: 'Previous hard bounce' },
      { name: 'Target anonymous', email: '', reason: 'Missing or invalid email' },
    ],
  });
  const draft = (await store.outbound.save(workspace, 1, undefined, {
    ...address, name: 'Shipping update', subject: 'Your order', body: 'Order shipments resume tomorrow.',
  })).message;
  await assert.rejects(() => store.outbound.read(other, 1, draft.id), { status: 404 });
  await assert.rejects(() => store.outbound.send(workspace, 1, draft.id, { revision: draft.revision, eligible: 1 }), { status: 409 });
  const now = Date.now() + 1000;
  const input = { revision: draft.revision, eligible: 2 };
  assert.equal((await store.outbound.send(workspace, 1, draft.id, input, now)).message.pending, 2);
  assert.equal((await store.outbound.send(workspace, 1, draft.id, input, now)).message.pending, 2);
  await add('Target after snapshot', 'new@example.test', 'new');
  await store.contacts.saveProfile(1, later, {}, { unsubscribedFromEmails: true }, {});
  const claim = await store.outbound.claimEmail(now);
  assert.equal(claim.contact, first);
  assert.equal(claim.subject, 'Your order');
  assert.equal(claim.body, 'Order shipments resume tomorrow.');
  assert.equal(await store.outbound.canUnsubscribe(claim.token), true);
  await store.outbound.finishEmail(claim, null, now);
  assert.equal((await store.outbound.claimEmail(now)).token, undefined);
  assert.equal(await store.outbound.claimEmail(now), null);
  const sent = await store.outbound.read(workspace, 1, draft.id);
  assert.deepEqual([sent.message.sent, sent.message.skipped, sent.message.matched], [1, 4, 5]);
  assert.equal(await store.outbound.unsubscribe(claim.token), 1);
  assert.deepEqual((await store.outbound.preview(workspace, 1, address)).sample, [{ name: 'Target after snapshot', email: 'new@example.test' }]);

  const message = (await store.outbound.save(workspace, 1, undefined, {
    ...address, channel: 'in-app', name: 'Store notice', body: 'A message in Messenger',
  })).message;
  assert.equal((await store.outbound.preview(workspace, 1, { ...address, channel: 'in-app' })).eligible, 4);
  await store.outbound.send(workspace, 1, message.id, { revision: message.revision, eligible: 4 }, now);
  await store.outbound.deliverInApp(now);
  await store.outbound.deliverInApp(now + 1000);
  const conversation = (await store.list(1, 1)).find(row => row.contactId === first);
  const history = (await store.conversation(1, conversation.id, 1)).messages;
  assert.deepEqual(history.map(row => [row.body, row.outboundName]), [['A message in Messenger', 'Store notice']]);
  assert.equal((await store.outbound.read(workspace, 1, message.id)).message.sent, 4);
});

test('email sequence steps wait for delivery or failure before the next delay or in-app message', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Merchant', email: 'merchant@example.test', externalId: 'merchant' });
  const draft = (await store.sequences.save(workspace, 1, undefined, {
    name: 'New store onboarding', trigger: { kind: 'event', target: 'store-connected' },
    steps: [{ kind: 'email', subject: 'Welcome', body: 'Email first' }, { kind: 'delay', amount: 1, unit: 'minutes' },
      { kind: 'message', body: 'Follow up in Messenger' }],
  })).sequence;
  const now = Date.now();
  const change = async (row, state, at) => (await store.sequences.setState(workspace, 1, row.id, { revision: row.revision, state }, at)).sequence;
  const live = await change(draft, 'live', now);
  await store.events.record(1, contact, 'server', { name: 'store-connected', occurredAt: Math.floor(now / 1000), metadata: '{}' });
  await store.sequences.tick(now);
  const paused = await change(live, 'paused', now + 10);
  assert.equal(await store.outbound.claimEmail(now + 100), null);
  await change(paused, 'live', now + 1000);
  const claimed = await store.outbound.claimEmail(now + 1000);
  assert.equal(claimed.subject, 'Welcome');
  await store.outbound.finishEmail(claimed, { responseCode: 450 }, now + 1000);
  assert.equal(await store.outbound.claimEmail(now + 1001), null);
  await store.sequences.tick(now + 30_000);
  assert.deepEqual(await store.list(1, 1), []);
  const retry = await store.outbound.claimEmail(now + 31_000);
  assert.equal(retry.id, claimed.id);
  await store.outbound.finishEmail(retry, null, now + 31_000);
  await store.sequences.tick(now + 31_000);
  await store.sequences.tick(now + 90_999);
  assert.equal((await store.list(1, 1)).length, 0);
  await store.sequences.tick(now + 91_000);
  const result = (await store.sequences.read(workspace, 1, draft.id)).sequence;
  assert.deepEqual([result.entered, result.sent, result.completed], [1, 2, 1]);
  assert.equal((await store.list(1, 1))[0].preview, 'Follow up in Messenger');
  assert.equal(await store.outbound.claimEmail(now + 120_000), null);
});

test('MSG-009 Messenger history scopes older conversation reads, replies and ratings to their owner', async t => {
  const server = await startServer(':memory:');
  t.after(() => server.stop());
  const request = (path, options) => call(server.base, path, options).then(result => result.body);
  const inbox = '/api/workspaces/1/inbox';
  const begin = (message, token, newConversation = false, name = 'Terry Robinson') => request('/api/widget/start', {
    method: 'POST', status: 201, authorization: token && 'Bearer ' + token,
    payload: { name, email: 'terry@example.test', message, new_conversation: newConversation },
  });
  const one = await begin('First order question');
  const two = await begin('Second checkout question', one.token, true);
  const other = await begin('Different owner with the same email', null, false, 'Other guest');
  assert.equal(two.token, one.token);
  const visitor = { authorization: 'Bearer ' + one.token };
  const read = (id, status = 200) => request('/api/widget/thread' + (id === undefined ? '' : '?id=' + id), { ...visitor, status });
  const post = (resource, id, payload, status = 201) => request('/api/widget/' + resource + '?id=' + id, {
    ...visitor, method: 'POST', status, payload,
  });

  assert.equal((await read()).id, two.thread.id);
  const history = await request('/api/widget/messages', visitor);
  assert.deepEqual(history.threads.map(({ id }) => id), [two.thread.id, one.thread.id]);
  assert.equal(history.next, null);
  const sinceSecond = await request('/api/widget/messages?before=' + two.thread.messages[0].id, visitor);
  assert.deepEqual(sinceSecond.threads.map(({ id }) => id), [one.thread.id]);
  assert.equal((await read(one.thread.id)).messages[0].body, 'First order question');
  assert.equal((await read(two.thread.id)).messages[0].body, 'Second checkout question');
  await read(other.thread.id, 404);
  await read('123.4', 400);
  await post('thread', other.thread.id, { message: 'Wrong owner' }, 404);
  await post('rating', other.thread.id, { score: 4 }, 404);
  await post('thread', one.thread.id, { message: 'Stale first message', anchor: two.thread.messages[0].id }, 409);
  const reply = await post('thread', one.thread.id, { message: 'Follow-up on the first order', anchor: one.thread.messages[0].id });
  assert.equal(reply.id, one.thread.id);
  assert.equal(reply.messages.at(-1).body, 'Follow-up on the first order');
  assert.equal((await read()).messages.length, 1);
  await request(inbox + '/' + one.thread.id + '/messages', {
    method: 'POST', authorization: auth, status: 201, payload: { kind: 'note', message: 'Hidden internal note' },
  });
  assert.doesNotMatch(JSON.stringify(await request('/api/widget/messages', visitor)), /Hidden internal note/);
  for (const id of [one.thread.id, two.thread.id]) await request(inbox + '/' + id, {
    method: 'PATCH', authorization: auth, payload: { status: 'resolved' },
  });
  await post('rating', one.thread.id, { score: 5 });
  assert.equal((await read(one.thread.id)).rating, 5);
  assert.equal((await read()).rating, null);

  const key = await request('/api/workspaces/1/messenger-key', { method: 'POST', authorization: auth, status: 201, payload: {} });
  const identity = await request('/messenger/identity', {
    method: 'POST', authorization: 'Bearer ' + key.key, status: 201, payload: { user_id: 'verified-messenger' },
  });
  const signedOne = await begin('Verified original', identity.messenger_token);
  const signedTwo = await begin('Verified newer', identity.messenger_token, true);
  const signed = { authorization: 'Bearer ' + identity.messenger_token };
  assert.deepEqual((await request('/api/widget/messages', signed)).threads.map(({ id }) => id), [signedTwo.thread.id, signedOne.thread.id]);
  await request('/api/widget/thread?id=' + one.thread.id, { ...signed, status: 404 });
  assert.equal((await request('/api/widget/messages', { authorization: '' })).threads.length, 0);
});
