import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { processRole } from '../process-role.mjs';

test('SUPPORT_ROLE picks web, jobs or both, and separate roles need Postgres', () => {
  const address = 'postgres://bettercom@db.example.test/bettercom';
  assert.deepEqual(processRole(undefined, 'data/support.sqlite', {}), { name: 'all', web: true, jobs: true });
  assert.deepEqual(processRole(' ALL ', 'data/support.sqlite', {}), { name: 'all', web: true, jobs: true });
  assert.deepEqual(processRole('web', address, {}), { name: 'web', web: true, jobs: false });
  assert.deepEqual(processRole('jobs', address, {}), { name: 'jobs', web: false, jobs: true });
  assert.deepEqual(processRole('jobs', ':memory:', { SUPPORT_TEST_DATABASE: 'pglite' }), { name: 'jobs', web: false, jobs: true });
  assert.throws(() => processRole('worker', address, {}), /SUPPORT_ROLE must be web, jobs or all/);
  assert.throws(() => processRole('web', 'data/support.sqlite', {}), /needs a Postgres database in SUPPORT_DB/);
  assert.throws(() => processRole('jobs', ':memory:', {}), /needs a Postgres database/);
});

// Starts server.mjs and returns its address, its output so far, and how it exited.
async function start(t, env) {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_ORIGIN: 'https://bettercom.co', SUPPORT_PASSWORD: 'synthetic-role-password', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exited;
  });
  const base = await new Promise((resolve, reject) => {
    child.stdout.on('data', () => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(output);
      if (match) resolve(match[0]);
    });
    exited.then(() => reject(new Error(output || 'The server exited before it started.')));
  });
  return { child, base, exit: () => exited, output: () => output };
}

test('/healthz answers for the role and release, and SIGTERM stops the server cleanly', async t => {
  const server = await start(t, { BETTERCOM_RELEASE: 'abcdef0123456789' });
  const health = await fetch(server.base + '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), { status: 'ok', role: 'all', release: 'abcdef012345' });
  assert.equal((await fetch(server.base + '/api/session')).status, 200);
  // On SQLite the server stops at once, as before (the Cloudflare supervisor holds requests until it exits).
  const stopping = Date.now();
  server.child.kill('SIGTERM');
  const [code, signal] = await server.exit();
  assert.equal(signal ?? code, 'SIGTERM');
  assert.ok(Date.now() - stopping < 3_000, `stopped in ${Date.now() - stopping} ms`);
  assert.doesNotMatch(server.output(), /Shutdown: /);
});

test('a jobs process answers only /healthz, and a web process takes requests', async t => {
  const env = { SUPPORT_TEST_DATABASE: 'pglite' };
  const [jobs, web] = await Promise.all([start(t, { ...env, SUPPORT_ROLE: 'jobs' }), start(t, { ...env, SUPPORT_ROLE: 'web' })]);
  const jobsHealth = await fetch(jobs.base + '/healthz');
  assert.equal(jobsHealth.status, 200);
  assert.equal((await jobsHealth.json()).role, 'jobs');
  const refused = await fetch(jobs.base + '/api/session');
  assert.equal(refused.status, 404);
  assert.match(await refused.text(), /runs background work \(SUPPORT_ROLE=jobs\)/);
  assert.equal((await (await fetch(web.base + '/healthz')).json()).role, 'web');
  assert.equal((await fetch(web.base + '/api/session')).status, 200);
  for (const server of [jobs, web]) server.child.kill('SIGTERM');
  for (const server of [jobs, web]) assert.equal((await server.exit())[1], 'SIGTERM');
});

test('a separate role on SQLite refuses to start', async t => {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_ORIGIN: 'https://bettercom.co', SUPPORT_PASSWORD: 'synthetic-role-password', SUPPORT_ROLE: 'jobs' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stderr.on('data', chunk => { output += chunk; });
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
  assert.match(output, /SUPPORT_ROLE=jobs needs a Postgres database in SUPPORT_DB/);
});
