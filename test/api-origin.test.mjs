import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

const liveOrigin = 'https://plentychat.co';
const liveApiOrigin = 'https://api.plentychat.co';
const earlierOrigin = 'https://bettercom.co';

test('server.mjs exposes SUPPORT_API_ORIGIN to Desk, /api/session, and SCIM settings', async t => {
  const password = 'synthetic-api-origin-password';
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: '0',
      SUPPORT_DB: ':memory:',
      SUPPORT_ORIGIN: liveOrigin,
      SUPPORT_API_ORIGIN: liveApiOrigin,
      SUPPORT_ORIGIN_ALIASES: earlierOrigin,
      SUPPORT_PASSWORD: password,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  });
  const base = await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk.toString());
      if (match) resolve(match[0]);
    });
    child.once('exit', () => reject(new Error(stderr || 'Server exited before startup.')));
  });

  const deskHtml = await (await fetch(`${base}/desk`)).text();
  assert.match(deskHtml, /data-api-origin="https:\/\/api\.plentychat\.co"/);

  const sessionRes = await fetch(`${base}/api/session`);
  assert.equal(sessionRes.status, 200);
  const sessionBody = await sessionRes.json();
  assert.equal(sessionBody.apiOrigin, liveApiOrigin);

  const loginRes = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { Origin: liveOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.getSetCookie()[0].split(';')[0];
  const { workspaces } = await loginRes.json();
  const workspace = workspaces[0];

  const scimRes = await fetch(`${base}/api/workspaces/${workspace.id}/scim`, {
    headers: { Cookie: cookie },
  });
  assert.equal(scimRes.status, 200);
  assert.equal((await scimRes.json()).endpoint, `${liveApiOrigin}/scim/v2/${workspace.slug}`);

  const keyRes = await fetch(`${base}/api/workspaces/${workspace.id}/event-key`, {
    method: 'POST',
    headers: { Origin: liveOrigin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rotate: false }),
  });
  assert.equal(keyRes.status, 201);
  const { key } = await keyRes.json();


  const identityRes = await fetch(`${base}/events/identity`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: 'customer-123', name: 'Sam Lee', email: 'sam@example.com' }),
  });
  assert.equal(identityRes.status, 201);

  const eventRes = await fetch(`${base}/events`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      event_name: 'sample-ordered',
      created_at: Math.floor(Date.now() / 1000),
      user_id: 'customer-123',
      metadata: { order_id: '1234' },
    }),
  });
  assert.equal(eventRes.status, 202);

  // A Desk tab still open on the earlier address can save; any other site can't.
  for (const [origin, status] of [['https://plentychat.example', 403], ['http://plentychat.co', 403], [earlierOrigin, 201]]) {
    const res = await fetch(`${base}/api/workspaces/${workspace.id}/event-key`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rotate: true }),
    });
    assert.equal(res.status, status, origin);
  }
});

test('server.mjs leaves data-api-origin empty when SUPPORT_API_ORIGIN is unset', async t => {
  const child = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      SUPPORT_DB: ':memory:',
      SUPPORT_ORIGIN: '',
      SUPPORT_API_ORIGIN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  });
  const base = await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk.toString());
      if (match) resolve(match[0]);
    });
    child.once('exit', () => reject(new Error(stderr || 'Server exited before startup.')));
  });

  const deskHtml = await (await fetch(`${base}/desk`)).text();
  assert.match(deskHtml, /data-api-origin=""/);
  const sessionBody = await (await fetch(`${base}/api/session`)).json();
  assert.equal('apiOrigin' in sessionBody, false);
});

test('server.mjs refuses SUPPORT_ORIGIN_ALIASES that are not earlier HTTPS origins', async () => {
  for (const aliases of ['http://bettercom.co', 'https://plentychat.co', 'https://bettercom.co/desk']) {
    const child = spawn(process.execPath, ['server.mjs'], {
      env: { PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
        SUPPORT_ORIGIN: liveOrigin, SUPPORT_ORIGIN_ALIASES: aliases, SUPPORT_PASSWORD: 'synthetic-api-origin-password' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'exit');
    assert.notEqual(code, 0, aliases);
    assert.match(stderr, /SUPPORT_ORIGIN_ALIASES|HTTP\(S\) origin/, aliases);
  }
});
