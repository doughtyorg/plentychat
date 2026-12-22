import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLogDrain, logDrainUrl, requestPath } from '../log-drain.mjs';

const project = fileURLToPath(new URL('..', import.meta.url));
const drainModule = new URL('../log-drain.mjs', import.meta.url).href;

// A stand-in for LogScout's ingest URL that keeps every NDJSON line it receives.
async function receiver(t, status = () => 204) {
  const lines = [];
  const waiters = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const code = status(req);
      if (code < 300) {
        for (const line of body.split('\n').filter(Boolean)) lines.push({ ...JSON.parse(line), contentType: req.headers['content-type'] });
        for (const waiter of waiters.splice(0)) waiter();
      }
      res.writeHead(code).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  async function waitFor(match, timeout = 10_000) {
    const deadline = Date.now() + timeout;
    while (!lines.some(match)) {
      if (Date.now() > deadline) throw new Error('No matching line arrived. Got: ' + JSON.stringify(lines.map(line => line.message)));
      await new Promise(resolve => { waiters.push(resolve); setTimeout(resolve, 200); });
    }
    return lines.find(match);
  }
  return { url: `http://127.0.0.1:${server.address().port}/ingest/synthetic-drain-token`, lines, waitFor };
}

function run(t, args, env) {
  const child = spawn(process.execPath, args, { cwd: project, env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await once(child, 'exit');
    }
  });
  return { child, output: () => output };
}

test('the log drain sends queued lines as NDJSON in one batch', async () => {
  const requests = [];
  const drain = createLogDrain({ url: 'https://logs.example/ingest/token', flushMs: 60_000,
    fetch: async (url, options) => { requests.push({ url, options }); return new Response(null, { status: 204 }); } });
  drain.write('info', 'PlentyChat at http://0.0.0.0:3000');
  drain.write('error', 'Error: boom\n    at handler (server.mjs:1:1)');
  await drain.flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://logs.example/ingest/token');
  assert.equal(requests[0].options.headers['Content-Type'], 'application/x-ndjson');
  const lines = requests[0].options.body.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(lines.map(({ level, source, dyno, message }) => ({ level, source, dyno, message })), [
    { level: 'info', source: 'app', dyno: 'container', message: 'PlentyChat at http://0.0.0.0:3000' },
    { level: 'error', source: 'app', dyno: 'container', message: 'Error: boom\n    at handler (server.mjs:1:1)' },
  ]);
  assert.ok(lines.every(line => !Number.isNaN(Date.parse(line.timestamp))));
  assert.equal(drain.pending(), 0);
});

test('the log drain keeps lines through outages and rate limits, and drops what the drain refuses', async () => {
  const answers = [() => { throw new TypeError('fetch failed'); }, () => new Response(null, { status: 503 }),
    () => new Response(null, { status: 429, headers: { 'Retry-After': '1' } }), () => new Response(null, { status: 204 }),
    () => new Response(null, { status: 401 }), () => new Response(null, { status: 401 })];
  const bodies = [];
  const reports = [];
  const drain = createLogDrain({ url: 'https://logs.example/ingest/token', flushMs: 60_000, report: message => reports.push(message),
    fetch: async (url, options) => { bodies.push(options.body); return answers.shift()(); } });
  drain.write('error', 'kept through the outage');
  for (let attempt = 0; attempt < 3; attempt++) {
    await drain.flush(50);
    assert.equal(drain.pending(), 1);
  }
  await drain.flush();
  assert.equal(drain.pending(), 0);
  assert.equal(bodies.length, 4);
  assert.ok(bodies.every(body => JSON.parse(body).message === 'kept through the outage'));

  drain.write('info', 'refused once');
  await drain.flush();
  drain.write('info', 'refused twice');
  await drain.flush();
  assert.equal(drain.pending(), 0);
  assert.deepEqual(reports, ['The log drain answered HTTP 401, so 1 log lines were discarded. Check SUPPORT_LOG_DRAIN_URL.']);
});

test('the log drain caps its queue and says how many lines it dropped', async () => {
  const bodies = [];
  const drain = createLogDrain({ url: 'https://logs.example/ingest/token', flushMs: 60_000, maxLines: 3, batchLines: 10,
    fetch: async (url, options) => { bodies.push(options.body); return new Response(null, { status: 204 }); } });
  for (let line = 1; line <= 5; line++) drain.write('info', 'line ' + line);
  await drain.flush();
  assert.deepEqual(bodies.join('').trim().split('\n').map(line => JSON.parse(line).message),
    ["Log drain dropped 2 lines because it couldn't keep up.", 'line 3', 'line 4', 'line 5']);
});

test('the log drain accepts only https URLs, or http on this machine', () => {
  assert.equal(logDrainUrl('https://logscout.co/ingest/abc'), 'https://logscout.co/ingest/abc');
  assert.equal(logDrainUrl('http://127.0.0.1:9/ingest/abc'), 'http://127.0.0.1:9/ingest/abc');
  assert.equal(logDrainUrl('http://logscout.co/ingest/abc'), null);
  assert.equal(logDrainUrl('not a url'), null);
});

test('logged request paths leave out query strings and secret links', () => {
  assert.equal(requestPath('/api/workspaces/3/inbox?q=jane%40example.com'), '/api/workspaces/3/inbox');
  assert.equal(requestPath('/sms-preferences/' + 'a'.repeat(43)), '/sms-preferences/:token');
  assert.equal(requestPath('/events'), '/events');
});

test('server.mjs sends its startup line and 5xx responses to SUPPORT_LOG_DRAIN_URL', async t => {
  const drain = await receiver(t);
  const origin = 'https://bettercom.co';
  const password = 'synthetic-log-drain-password';
  const { child, output } = run(t, ['server.mjs'], { NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
    SUPPORT_ORIGIN: origin, SUPPORT_PASSWORD: password, SUPPORT_LOG_DRAIN_URL: drain.url });
  const started = await drain.waitFor(line => /Support Desk at http:\/\/127\.0\.0\.1:\d+/.test(line.message));
  assert.deepEqual({ level: started.level, source: started.source, dyno: started.dyno, contentType: started.contentType },
    { level: 'info', source: 'app', dyno: 'container', contentType: 'application/x-ndjson' });
  const base = /http:\/\/127\.0\.0\.1:\d+/.exec(started.message)[0];

  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }) });
  assert.equal(login.status, 200, output());
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const { workspaces } = await login.json();
  // With no SUPPORT_AI_SECRET_KEY this route answers 503.
  const failed = await fetch(`${base}/api/workspaces/${workspaces[0].id}/ai-agent/action-import-key?token=secret-value`, {
    method: 'POST', headers: { Origin: origin, Cookie: cookie } });
  assert.equal(failed.status, 503);
  const line = await drain.waitFor(entry => entry.message.startsWith('Server error:'));
  assert.equal(line.level, 'error');
  assert.match(line.message, /^Server error: POST \/api\/workspaces\/\d+\/ai-agent\/action-import-key 503 \d+ms$/);
  assert.equal((await fetch(`${base}/no-such-page`)).status, 404);
  child.kill('SIGTERM');
  const [code, signal] = await once(child, 'exit');
  assert.equal(signal ?? code, 'SIGTERM');
  assert.ok(!drain.lines.some(entry => entry.message.includes('/no-such-page')));
  assert.ok(!drain.lines.some(entry => entry.message.includes('secret-value')));
});

test('a crash is sent to the drain before the process exits', async t => {
  const drain = await receiver(t);
  const { child } = run(t, ['--input-type=module', '-e', `await import(${JSON.stringify(drainModule)});
    setTimeout(() => { throw new Error('synthetic crash'); }, 10);`], { SUPPORT_LOG_DRAIN_URL: drain.url });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
  const line = drain.lines.find(entry => entry.message.startsWith('Uncaught exception:'));
  assert.equal(line?.level, 'error');
  assert.match(line.message, /Error: synthetic crash\n\s+at /);
});

test('a failure while the server loads, as in the Cloudflare container, is sent to the drain', async t => {
  const drain = await receiver(t);
  const failing = 'data:text/javascript,' + encodeURIComponent("throw new Error('database migration failed');");
  const { child } = run(t, ['--input-type=module', '-e', `await import(${JSON.stringify(drainModule)});
    await import(${JSON.stringify(failing)});`], { SUPPORT_LOG_DRAIN_URL: drain.url });
  const [code] = await once(child, 'exit');
  assert.equal(code, 1);
  assert.ok(drain.lines.some(entry => entry.level === 'error' && entry.message.includes('database migration failed')),
    JSON.stringify(drain.lines));
});

test('lines still queued are sent when the process gets SIGTERM', async t => {
  const drain = await receiver(t);
  const { child, output } = run(t, ['--input-type=module', '-e', `await import(${JSON.stringify(drainModule)});
    console.warn('about to stop'); console.log('ready'); setInterval(() => {}, 1000);`], { SUPPORT_LOG_DRAIN_URL: drain.url });
  while (!output().includes('ready')) await new Promise(resolve => setTimeout(resolve, 20));
  child.kill('SIGTERM');
  const [, signal] = await once(child, 'exit');
  assert.equal(signal, 'SIGTERM');
  assert.deepEqual(drain.lines.map(({ level, message }) => ({ level, message })),
    [{ level: 'warn', message: 'about to stop' }, { level: 'info', message: 'ready' }]);
});

test('a server without SUPPORT_LOG_DRAIN_URL sends nothing and changes no process handlers', async t => {
  const { child, output } = run(t, ['--input-type=module', '-e', `const { logDrain } = await import(${JSON.stringify(drainModule)});
    console.log(JSON.stringify({ drain: logDrain, crash: process.listenerCount('uncaughtException'), term: process.listenerCount('SIGTERM') }));`], {});
  await once(child, 'exit');
  assert.deepEqual(JSON.parse(output()), { drain: null, crash: 0, term: 0 });
});
