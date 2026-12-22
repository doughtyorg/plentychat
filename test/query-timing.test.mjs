// query-timing.mjs counts a request's database round trips, logs slow requests and, with SUPPORT_QUERY_TIMING=1,
// adds a Server-Timing header.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
process.env.SUPPORT_QUERY_TIMING = '1';
const { timed, timedLockWait, timeRequest, timePool, requestKind, timeBackground, lockHeld, lockReport } = await import('../query-timing.mjs');
const { connectionAddress } = await import('../postgres-db.mjs');

async function serve(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('a request’s round trips are counted and timed; other work is not', async t => {
  const roundTrip = () => timed(() => new Promise(resolve => setTimeout(resolve, 60)));
  const address = await serve(t, (req, res) => timeRequest(req, res, async () => {
    await roundTrip();
    await Promise.all([roundTrip(), roundTrip()]);
    res.end('ok');
  }));
  const response = await fetch(address + '/');
  const [, count, ms] = /^db;desc="(\d+) queries";dur=([\d.]+)$/.exec(response.headers.get('server-timing'));
  assert.equal(count, '3');
  // Two waits of 60 ms (120 ms), not three (180 ms): the two round trips at the same time count once.
  assert.ok(Number(ms) >= 115 && Number(ms) < 170, ms);
  // Outside a timed request nothing is counted.
  assert.equal(await timed(() => Promise.resolve(7)), 7);
});

test('a slow request is logged with its counts and pool waits, without ids or its query string; an event stream is not', async t => {
  const lines = [];
  const log = { warn: line => lines.push(line) };
  // A stand-in pool whose connect() waits 50 ms and whose clients answer at once.
  const listeners = [];
  const pool = { on: (name, listener) => listeners.push(listener),
    connect: () => new Promise(resolve => setTimeout(() => {
      const client = { query: async () => ({ rows: [] }) };
      for (const listener of listeners) listener(client);
      resolve(client);
    }, 50)) };
  timePool(pool);
  const closed = [];
  const address = await serve(t, (req, res) => {
    res.once('close', () => closed.push(req.url));
    return timeRequest(req, res, async () => {
      if (req.url.startsWith('/stream')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        await new Promise(resolve => setTimeout(resolve, 1050));
        return res.end();
      }
      // A write waits 30 ms for the process's write lock.
      if (req.url.startsWith('/slow')) await timedLockWait(new Promise(resolve => setTimeout(resolve, 30)));
      const client = await pool.connect();
      await client.query('SELECT 1');
      await client.query('SELECT 2');
      await new Promise(resolve => setTimeout(resolve, req.url.startsWith('/slow') ? 1050 : 0));
      res.end('ok');
    }, log);
  });
  await (await fetch(address + '/quick')).text();
  await (await fetch(address + '/slow/api/workspaces/3/inbox/71368?search=someone%40example.test')).text();
  await (await fetch(address + '/stream/inbox')).text();
  while (closed.length < 3) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(lines.length, 1, lines.join('\n'));
  assert.match(lines[0], /^Slow request: GET \/slow\/api\/workspaces\/:id\/inbox\/:id answered 200 in [\d,]+ ms, headers after [\d,]+ ms; 2 queries with \d+ ms waiting for the database, \d+ ms waiting for 1 pool connection, \d+ ms waiting for the write lock once\.$/);
  assert.doesNotMatch(lines[0], /example|search|71368/);
});

test('a request’s kind leaves out ids, tokens and the query string', () => {
  assert.equal(requestKind('GET', '/api/workspaces/3/inbox/71368?x=1'), 'GET /api/workspaces/:id/inbox/:id');
  assert.equal(requestKind('POST', '/help/dripshipper/articles/105-shipping'), 'POST /help/dripshipper/articles/105-shipping');
  assert.equal(requestKind('GET', '/invite/AbCdEfGhIjKlMnOpQrStUvWx'), 'GET /invite/:token');
  assert.equal(requestKind('GET', '/api/unsubscribe/vmsg.AbCdEfGhIjKlMnOp'), 'GET /api/unsubscribe/:token');
  assert.equal(requestKind('GET', '/contacts/a%40b.c/x@y'), 'GET /contacts/:token/:token');
});

test('PlanetScale’s sslrootcert=system is dropped; any other address is left as it is', () => {
  assert.equal(connectionAddress('postgresql://u:p@h.example:5432/db?sslmode=verify-full&sslrootcert=system&sslnegotiation=direct'),
    'postgresql://u:p@h.example:5432/db?sslmode=verify-full&sslnegotiation=direct');
  assert.equal(connectionAddress('postgres://u:p@h/db?sslrootcert=/etc/ca.pem'), 'postgres://u:p@h/db?sslrootcert=/etc/ca.pem');
  assert.equal(connectionAddress('postgres://localhost/db'), 'postgres://localhost/db');
});

test('the write-lock report adds up each request kind’s and background job’s holds, longest first, and starts over', async t => {
  lockReport();
  await timeBackground('email queue', async () => { lockHeld(2); lockHeld(3); });
  await timeBackground('campaigns', async () => { lockHeld(150.4); });
  lockHeld(1);
  const address = await serve(t, (req, res) => timeRequest(req, res, async () => {
    lockHeld(40);
    res.end('ok');
  }));
  await (await fetch(address + '/api/widget/messages?token=secret')).text();
  const report = lockReport();
  assert.match(report, /^Write lock, last 1 min: held 5 times for 196 ms in all, longest 150 ms, 1 over 100 ms\. By path: /);
  assert.match(report, /By path: campaigns 1× 150 ms \(longest 150 ms, 1 over 100 ms\); GET \/api\/widget\/messages 1× 40 ms \(longest 40 ms\); email queue 2× 5 ms \(longest 3 ms\); other 1× 1 ms \(longest 1 ms\)\.$/);
  assert.doesNotMatch(report, /secret/);
  assert.equal(lockReport(), null);
});
