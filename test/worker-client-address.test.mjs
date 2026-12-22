import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

// Behind the Cloudflare Worker, every request reaches the app from the container's own proxy on 127.0.0.1. The Worker
// passes on the visitor's address in x-bettercom-client-ip, after removing that header from what it forwards (see
// test/cloudflare-worker-nodes.test.mjs), so rate limits and network rules apply to each visitor, not to everyone at
// once. Only a process the Worker starts (SUPPORT_BEHIND_WORKER=1) believes it.

async function startServer(t, env) {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_USER: 'owner',
      SUPPORT_PASSWORD: 'client-address-test-password', SUPPORT_ORIGIN: '', SUPPORT_SERVICE_NAME: '', SUPPORT_WORKSPACE_NAME: '',
      SUPPORT_BEHIND_WORKER: '', SUPPORT_CLOUDFLARE_STATE: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  });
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
  // Confirming an email change allows 30 tries per address in 10 minutes; a made-up link answers 404 until then.
  return async address => {
    const response = await fetch(base + '/api/account/email/confirm', { method: 'POST', body: JSON.stringify({ token: 'expired' }),
      headers: { 'Content-Type': 'application/json', Origin: base, ...(address !== undefined && { 'x-bettercom-client-ip': address }) } });
    await response.arrayBuffer();
    return response.status;
  };
}

const tries = async (confirm, address, count) => {
  const statuses = [];
  for (let n = 0; n < count; n++) statuses.push(await confirm(address));
  return statuses;
};

test('behind the Worker, each visitor\'s address has its own rate limit', { timeout: 60_000 }, async t => {
  const confirm = await startServer(t, { SUPPORT_BEHIND_WORKER: '1' });
  assert.deepEqual(new Set(await tries(confirm, '203.0.113.9', 30)), new Set([404]));
  assert.equal(await confirm('203.0.113.9'), 429);
  // Another visitor, an IPv6 one and a request the Worker sent without an address (the container's own) are unaffected.
  assert.equal(await confirm('203.0.113.10'), 404);
  assert.equal(await confirm('2001:db8::7'), 404);
  assert.equal(await confirm(undefined), 404);
  // An IPv6 visitor can send from any address in its /64, so the network is what counts.
  for (let n = 1; n < 30; n++) assert.equal(await confirm('2001:db8::' + n.toString(16) + ':8'), 404);
  assert.equal(await confirm('2001:db8:0:0:ffff::1'), 429);
  assert.equal(await confirm('2001:db8:0:1::7'), 404);
  // A value that isn't one address counts as the container's own address, never as a new one.
  assert.deepEqual(new Set(await tries(confirm, '203.0.113.9, 198.51.100.1', 29)), new Set([404]));
  assert.equal(await confirm('not an address'), 429);
  assert.equal(await confirm('203.0.113.11'), 404);
});

test('without the Worker in front, the address header is anyone\'s and changes nothing', { timeout: 60_000 }, async t => {
  const confirm = await startServer(t, {});
  assert.deepEqual(new Set(await tries(confirm, '203.0.113.9', 30)), new Set([404]));
  // Every request comes from 127.0.0.1, whatever it claims.
  assert.equal(await confirm('203.0.113.10'), 429);
  assert.equal(await confirm(undefined), 429);
});
