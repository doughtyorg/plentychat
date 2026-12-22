import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

async function startServer(t) {
  const password = 'synthetic-events-batching-password';
  const origin = 'https://bettercom.co';
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: '0',
      SUPPORT_DB: ':memory:',
      SUPPORT_ORIGIN: origin,
      SUPPORT_API_ORIGIN: 'https://api.bettercom.co',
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

  const loginRes = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  assert.equal(loginRes.status, 200);
  const cookie = loginRes.headers.getSetCookie()[0].split(';')[0];
  const { workspaces } = await loginRes.json();
  const workspace = workspaces[0];

  const keyRes = await fetch(`${base}/api/workspaces/${workspace.id}/event-key`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rotate: false }),
  });
  assert.equal(keyRes.status, 201);
  const { key } = await keyRes.json();
  return { base, origin, cookie, workspace, key };
}

test('POST /events supports optional atomic contact upsert while preserving 404 without contact', async t => {
  const { base, cookie, workspace, key } = await startServer(t);
  const now = Math.floor(Date.now() / 1000);
  const postEvent = body => fetch(`${base}/events`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  // Without contact, unknown user_id still returns 404 (Intercom parity).
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, user_id: 'unknown-1' })).status, 404);

  // Validation errors on contact payload.
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, email: 'a@example.com', contact: { name: 'A' } })).status, 400);
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, id: 1, user_id: 'u-1', contact: { name: 'A' } })).status, 400);
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, user_id: 'u-1', contact: 'not-an-object' })).status, 400);
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, user_id: 'u-1', contact: { email: 'not-an-email' } })).status, 400);
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, user_id: 'u-1', contact: { name: '   ' } })).status, 400);
  assert.equal((await postEvent({ event_name: 'activated', created_at: now, user_id: 'u-1', contact: { name: 'Bad\nName' } })).status, 400);

  // Atomic contact upsert + event recording in one request.
  const upsertRes = await postEvent({
    event_name: 'Activated',
    created_at: now,
    user_id: 'merchant-101',
    metadata: { plan: 'pro' },
    contact: { name: 'Sam Lee', email: 'sam@example.com' },
  });
  assert.equal(upsertRes.status, 202);
  assert.equal(await upsertRes.text(), '');

  // Retry with the exact same event_name + created_at is idempotent and does not duplicate contact or event.
  assert.equal((await postEvent({
    event_name: 'Activated',
    created_at: now,
    user_id: 'merchant-101',
    contact: { name: 'Ignored Rename', email: 'other@example.com' },
  })).status, 202);

  // Follow-up event without contact now finds the created contact directly.
  assert.equal((await postEvent({
    event_name: 'Order Created',
    created_at: now + 1,
    user_id: 'merchant-101',
  })).status, 202);

  // Empty contact object falls back name to user_id.
  assert.equal((await postEvent({
    event_name: 'Activated',
    created_at: now,
    user_id: 'merchant-102',
    contact: {},
  })).status, 202);

  const listRes = await fetch(`${base}/api/workspaces/${workspace.id}/events?source=server`, {
    headers: { Cookie: cookie },
  });
  assert.equal(listRes.status, 200);
  const { events } = await listRes.json();
  assert.equal(events.length, 3);
  const merchant101Events = events.filter(item => item.contactName === 'Sam Lee');
  assert.equal(merchant101Events.length, 2);
  assert.equal(events.filter(item => item.contactName === 'merchant-102').length, 1);
});

test('concurrent POST /events bursts coalesce cleanly and isolate per-item 404/409 errors', async t => {
  const { base, origin, cookie, workspace, key } = await startServer(t);
  const now = Math.floor(Date.now() / 1000);
  const postEvent = body => fetch(`${base}/events`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  // Create two contacts sharing the same email to trigger a 409 inside a mixed concurrent burst.
  for (const userId of ['dup-a', 'dup-b']) {
    const res = await fetch(`${base}/events/identity`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, name: userId, email: 'shared@example.com' }),
    });
    assert.equal(res.status, 201);
  }

  // Fire 20 concurrent requests: 12 new upsert contacts, 4 duplicate upserts for the same new contact,
  // 2 missing contacts (404), and 2 ambiguous email lookups (409).
  const jobs = [];
  for (let i = 1; i <= 12; i++) {
    jobs.push(postEvent({
      event_name: 'Activated',
      created_at: now + i,
      user_id: `burst-${i}`,
      contact: { name: `Merchant ${i}`, email: `m${i}@example.com` },
    }).then(r => ({ kind: 'upsert', status: r.status })));
  }
  for (let i = 0; i < 4; i++) {
    jobs.push(postEvent({
      event_name: 'Activated',
      created_at: now + 100,
      user_id: 'burst-same',
      contact: { name: 'Burst Same', email: 'same@example.com' },
    }).then(r => ({ kind: 'same', status: r.status })));
  }
  jobs.push(postEvent({ event_name: 'Activated', created_at: now, user_id: 'missing-a' }).then(r => ({ kind: 'missing', status: r.status })));
  jobs.push(postEvent({ event_name: 'Activated', created_at: now, user_id: 'missing-b' }).then(r => ({ kind: 'missing', status: r.status })));
  jobs.push(postEvent({ event_name: 'Activated', created_at: now, email: 'shared@example.com' }).then(r => ({ kind: 'ambiguous', status: r.status })));
  jobs.push(postEvent({ event_name: 'Activated', created_at: now, email: 'shared@example.com' }).then(r => ({ kind: 'ambiguous', status: r.status })));

  const results = await Promise.all(jobs);
  assert.deepEqual(results.filter(r => r.kind === 'upsert').map(r => r.status), Array(12).fill(202));
  assert.deepEqual(results.filter(r => r.kind === 'same').map(r => r.status), Array(4).fill(202));
  assert.deepEqual(results.filter(r => r.kind === 'missing').map(r => r.status), [404, 404]);
  assert.deepEqual(results.filter(r => r.kind === 'ambiguous').map(r => r.status), [409, 409]);

  // Verify 13 unique events persisted (12 distinct + 1 deduplicated from the 4 identical concurrent writes).
  const listRes = await fetch(`${base}/api/workspaces/${workspace.id}/events?source=server`, {
    headers: { Cookie: cookie },
  });
  assert.equal(listRes.status, 200);
  const { events } = await listRes.json();
  assert.equal(events.length, 13);

  // Rotate key and confirm old key is rejected immediately.
  const rotateRes = await fetch(`${base}/api/workspaces/${workspace.id}/event-key`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ rotate: true }),
  });
  assert.equal(rotateRes.status, 201);
  assert.equal((await postEvent({ event_name: 'Activated', created_at: now + 999, user_id: 'burst-1' })).status, 401);
});
