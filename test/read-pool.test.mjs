import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { sqliteWal, sqliteWalSegment, sqliteWalTail } from '../cloudflare-sqlite-format.mjs';
import { openSqliteDatabase } from '../db.mjs';
import { createReadPool, mainThreadReads, readPoolOptions } from '../read-pool.mjs';
import { registerSqlFunctions, sqlFunctions } from '../read-sql-functions.mjs';

// Runs forever; it reads `items` first, so it holds a read transaction until its process is stopped.
const endless = `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c)
  SELECT count(*) AS n FROM c WHERE x < 0 AND (SELECT count(*) FROM items) >= 0`;

async function waitFor(condition, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-read-pool-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'reads.sqlite');
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA journal_mode = WAL;
    CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, data TEXT NOT NULL, bytes BLOB);
    INSERT INTO items (name, data, bytes) VALUES ('Café Ünïcode', '{"plan":"pro"}', x'00ff'), ('Second', '{"plan":"free"}', NULL);`);
  registerSqlFunctions(db);
  t.after(() => db.close());
  return { db, filename };
}

test('read processes answer like the server\'s own connection, with the app\'s SQL functions', async t => {
  const { db, filename } = await fixture(t);
  const pool = createReadPool({ filename });
  t.after(() => pool.close());
  const local = mainThreadReads(openSqliteDatabase(db));
  const sql = `SELECT id, name, inbox_lower(name) AS lower, company_key(name) AS company, bytes,
    contact_matches(json_quote(name), 'contains', 'café', 0) AS matched FROM items WHERE id >= ? ORDER BY id`;
  const pooled = await pool.all(sql, [1]);
  assert.deepEqual(JSON.parse(JSON.stringify(pooled)), JSON.parse(JSON.stringify(await local.all(sql, [1]))));
  assert.equal(pooled[0].lower, 'café ünïcode');
  assert.equal(pooled[0].matched, 1);
  assert.deepEqual([...pooled[0].bytes], [0, 255]);
  // A prepared statement is sent as its SQL.
  assert.deepEqual({ ...await pool.get(db.prepare('SELECT count(*) AS n FROM items WHERE id > ?'), [1]) }, { n: 1 });
  // It sees the server's latest commit.
  db.exec("INSERT INTO items (name, data) VALUES ('Third', '{}')");
  assert.equal((await pool.get('SELECT count(*) AS n FROM items')).n, 3);
  await assert.rejects(pool.all('SELECT nope FROM items'), /no such column/);
  await assert.rejects(pool.all("INSERT INTO items (name, data) VALUES ('x', '{}') RETURNING id"), /readonly|read-only|query_only/i);
  assert.equal(db.prepare('SELECT count(*) AS n FROM items').get().n, 3);
  assert.equal(pool.stats().completed, 5);
});

test('a read that runs too long is stopped while the server keeps answering, and the next read still runs', async t => {
  const { filename } = await fixture(t);
  const warnings = [];
  const pool = createReadPool({ filename, timeLimitMs: 800, log: { warn: line => warnings.push(line), error() {} } });
  t.after(() => pool.close());
  assert.equal((await pool.get('SELECT count(*) AS n FROM items')).n, 2);
  let ticks = 0;
  const ticker = setInterval(() => ticks++, 20);
  const started = Date.now();
  await assert.rejects(pool.get(endless), error => error.status === 503 && /longer than 1 second, so Bettercom stopped it/.test(error.message));
  clearInterval(ticker);
  assert.ok(Date.now() - started < 3_000);
  // The server's thread kept running timers the whole time.
  assert.ok(ticks >= (Date.now() - started) / 20 / 2, `only ${ticks} timer ticks`);
  assert.match(warnings[0], /A read query was stopped after 1s: WITH RECURSIVE/);
  assert.equal((await pool.get('SELECT count(*) AS n FROM items')).n, 2);
  assert.equal(pool.stats().stopped, 1);
});

test('a read nobody waits for any more is stopped or never started', async t => {
  const { filename } = await fixture(t);
  // Nothing runs until the read process has started, so all three wait in the queue at first.
  const pool = createReadPool({ filename, queueLimit: 3 });
  t.after(() => pool.close());
  const running = new AbortController();
  const queued = new AbortController();
  const first = pool.get(endless, [], { signal: running.signal });
  const second = pool.get('SELECT 1 AS one', [], { signal: queued.signal });
  const third = pool.get('SELECT 2 AS two');
  await assert.rejects(pool.get('SELECT 3'), error => error.status === 503 && /busy/.test(error.message));
  queued.abort(new Error('second closed'));
  await assert.rejects(second, /second closed/);
  await waitFor(() => pool.stats().running);
  running.abort(new Error('first closed'));
  await assert.rejects(first, /first closed/);
  assert.deepEqual({ ...await third }, { two: 2 });
  assert.equal(pool.stats().stopped, 1);
  pool.close();
  await assert.rejects(pool.get('SELECT 1'), error => error.status === 503);
});

test('read pool settings come from the environment', () => {
  assert.deepEqual(readPoolOptions({}), { processes: 1, timeLimitMs: 30_000 });
  assert.deepEqual(readPoolOptions({ SUPPORT_READ_PROCESSES: '0', SUPPORT_READ_TIME_LIMIT_MS: '15000' }), { processes: 0, timeLimitMs: 15_000 });
  assert.throws(() => readPoolOptions({ SUPPORT_READ_PROCESSES: 'two' }), /Set SUPPORT_READ_PROCESSES to a whole number/);
  assert.throws(() => readPoolOptions({ SUPPORT_READ_TIME_LIMIT_MS: '10' }), /whole number/);
});

test('every SQL function the server registers is available to read processes', async () => {
  const root = new URL('..', import.meta.url);
  const names = new Set();
  for (const file of await readdir(root)) {
    if (!file.endsWith('.mjs')) continue;
    for (const match of (await readFile(new URL(file, root), 'utf8')).matchAll(/\.function\('([a-z_]+)'/g)) names.add(match[1]);
  }
  assert.ok(names.size >= 10);
  assert.deepEqual([...names].filter(name => !(name in sqlFunctions)), []);
});

test('a write-ahead log segment carries only the commits after a frame, and replays to the same pages', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-wal-segment-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'segment.sqlite');
  const db = new DatabaseSync(filename);
  t.after(() => db.close());
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (x TEXT); PRAGMA wal_checkpoint(TRUNCATE);');
  db.prepare('INSERT INTO t VALUES (?)').run('first'.repeat(2000));
  const afterFirst = sqliteWal(readFileSync(filename + '-wal')).committedThrough;
  db.prepare('INSERT INTO t VALUES (?)').run('second'.repeat(2000));
  db.prepare('UPDATE t SET x = ? WHERE rowid = 1').run('third');
  const whole = readFileSync(filename + '-wal');
  const all = sqliteWal(whole);
  const segment = sqliteWalSegment(whole, afterFirst);
  assert.equal(segment.committedThrough, all.committedThrough);
  assert.equal(segment.bytes.length, 32 + all.committedThrough - afterFirst);
  const parsed = sqliteWal(segment.bytes);
  assert.equal(parsed.committedThrough, segment.bytes.length);
  assert.equal(parsed.count, all.count);
  // Every page the later commits wrote is in the segment, as its latest version.
  for (const [page, bytes] of parsed.pages) assert.ok(Buffer.from(bytes).equals(all.pages.get(page)), 'page ' + page);
  assert.equal(sqliteWalSegment(whole, all.committedThrough), null);
  assert.ok(Buffer.from(sqliteWalSegment(whole, 32).bytes).equals(whole.subarray(0, all.committedThrough)));
  assert.throws(() => sqliteWalSegment(whole, 33), /start at a frame/);
});

test('a log is followed from where its last commit ended, reading only its header and the new frames', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-wal-tail-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'tail.sqlite');
  const db = new DatabaseSync(filename);
  t.after(() => db.close());
  db.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (x TEXT); PRAGMA wal_checkpoint(TRUNCATE);');
  const reads = [];
  const read = (position, length) => {
    reads.push([position, length]);
    return readFileSync(filename + '-wal').subarray(position, position + length);
  };
  assert.equal(sqliteWalTail(read), null);
  db.prepare('INSERT INTO t VALUES (?)').run('first'.repeat(2000));
  const first = sqliteWalTail(read);
  assert.ok(Buffer.from(first.bytes).equals(Buffer.from(sqliteWalSegment(readFileSync(filename + '-wal'), 32).bytes)));
  for (let i = 0; i < 40; i++) db.prepare('INSERT INTO t VALUES (?)').run('second'.repeat(2000));
  db.prepare('UPDATE t SET x = ? WHERE rowid = 1').run('third');
  reads.length = 0;
  const second = sqliteWalTail(read, first.next);
  const whole = readFileSync(filename + '-wal');
  // The same commits sqliteWalSegment finds after the first one, read without the frames before them.
  assert.ok(Buffer.from(second.bytes).equals(Buffer.from(sqliteWalSegment(whole, first.committedThrough).bytes)));
  assert.equal(second.committedThrough, sqliteWal(whole).committedThrough);
  assert.deepEqual(reads[0], [0, 32]);
  assert.ok(reads.slice(1).every(([position]) => position >= first.committedThrough), JSON.stringify(reads));
  // Nothing new: the header and one frame's worth.
  reads.length = 0;
  assert.equal(sqliteWalTail(read, second.next), null);
  assert.equal(reads.length, 2);
  // Checkpointed with no reader, the log restarts in place with new salts: the next commit is read from the first
  // frame, and the stale frames after it are left alone.
  db.exec('PRAGMA wal_checkpoint(PASSIVE)');
  const size = readFileSync(filename + '-wal').length;
  db.prepare('UPDATE t SET x = ? WHERE rowid = 2').run('fourth');
  assert.equal(readFileSync(filename + '-wal').length, size);
  const restarted = sqliteWalTail(read, second.next);
  assert.notEqual(restarted.salt1, second.salt1);
  assert.ok(Buffer.from(restarted.bytes).equals(Buffer.from(sqliteWalSegment(readFileSync(filename + '-wal'), 32).bytes)));
  assert.ok(restarted.committedThrough < size);
});

test('the time limit counts from when a read starts; waiting in the queue has its own limit', async t => {
  const { filename } = await fixture(t);
  const warnings = [];
  const log = { warn: line => warnings.push(line), error() {} };
  const pool = createReadPool({ filename, timeLimitMs: 1000, queueWaitMs: 10_000, log });
  t.after(() => pool.close());
  const first = pool.get(endless);
  const second = pool.get('SELECT 2 AS two');
  await assert.rejects(first, error => error.status === 503 && /longer than 1 second/.test(error.message));
  // It waited about a second behind the first, but its own second only started when it ran.
  assert.deepEqual({ ...await second }, { two: 2 });

  const waits = createReadPool({ filename, timeLimitMs: 10_000, queueWaitMs: 300, log });
  t.after(() => waits.close());
  const running = new AbortController();
  const held = waits.get(endless, [], { signal: running.signal }).catch(error => error);
  await waitFor(() => waits.stats().running);
  const started = Date.now();
  await assert.rejects(waits.get('SELECT 1'), error => error.status === 503 && /busy/.test(error.message));
  assert.ok(Date.now() - started < 2_000);
  assert.match(warnings.at(-1), /waited 0s in the queue|waited 1s in the queue/);
  running.abort(new Error('done'));
  await held;
});

test('background reads wait behind reads someone asked for, and identical queued reads share one answer', async t => {
  const { filename } = await fixture(t);
  const pool = createReadPool({ filename, queueLimit: 2 });
  t.after(() => pool.close());
  const running = new AbortController();
  const held = pool.get(endless, [], { signal: running.signal }).catch(error => error);
  await waitFor(() => pool.stats().running);
  const order = [];
  const ask = (name, sql, options) => pool.get(sql, [], options).then(row => { order.push(name); return { ...row }; });
  const refreshA = ask('refresh A', 'SELECT 1 AS n', { background: true });
  const refreshB = ask('refresh B', 'SELECT 1 AS n', { background: true });
  const other = ask('other refresh', 'SELECT 3 AS n', { background: true });
  assert.equal(pool.stats().queued, 2);
  const typed = ask('typed', 'SELECT 2 AS n');
  // The queue was full: the newest background read made room for the one someone asked for.
  await assert.rejects(other, error => error.status === 503 && /busy/.test(error.message));
  // A caller who leaves doesn't cancel the read for the one still waiting.
  const leaving = new AbortController();
  const left = pool.get('SELECT 1 AS n', [], { background: true, signal: leaving.signal });
  leaving.abort(new Error('left'));
  await assert.rejects(left, /left/);
  running.abort(new Error('done'));
  await held;
  assert.deepEqual(await Promise.all([refreshA, refreshB, typed]), [{ n: 1 }, { n: 1 }, { n: 2 }]);
  assert.deepEqual(order, ['typed', 'refresh A', 'refresh B']);
  assert.equal(pool.stats().completed, 2);
});

test('several reads in a batch see one snapshot, on a read process and on the server\'s thread', async t => {
  const { db, filename } = await fixture(t);
  const pool = createReadPool({ filename });
  t.after(() => pool.close());
  const slow = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000) SELECT count(*) AS n FROM c';
  const count = 'SELECT count(*) AS n FROM items';
  await pool.get('SELECT 1');
  const batch = pool.batch([['get', count], ['get', slow], ['all', 'SELECT id FROM items ORDER BY id']]);
  await new Promise(resolve => setTimeout(resolve, 100));
  db.exec("INSERT INTO items (name, data) VALUES ('Written meanwhile', '{}')");
  const [{ n }, , rows] = await batch;
  assert.equal(n, 2);
  assert.equal(rows.length, 2);
  assert.equal((await pool.get(count)).n, 3);
  const [{ n: local }, localRows] = await mainThreadReads(openSqliteDatabase(db)).batch([['get', count], ['all', 'SELECT id FROM items', []]]);
  assert.equal(local, 3);
  assert.equal(localRows.length, 3);
});

test('an answer that arrives after its read was stopped doesn\'t send the next read to the stopping process', async t => {
  const { filename } = await fixture(t);
  const pool = createReadPool({ filename, timeLimitMs: 50 });
  t.after(() => pool.close());
  await pool.get('SELECT 1');
  const first = pool.get('SELECT 1 AS one');
  const second = pool.get('SELECT 2 AS two');
  // The read process answers while this thread is busy, and the first read's limit passes meanwhile: the limit
  // stops it first, then its answer arrives.
  const until = Date.now() + 300;
  while (Date.now() < until);
  await assert.rejects(first, error => error.status === 503);
  assert.deepEqual({ ...await second }, { two: 2 });
});

test('a read process that keeps failing is restarted less and less often, and a crowded log stops a running read', async t => {
  const { filename } = await fixture(t);
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-read-crash-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, 'crash.mjs');
  const starts = join(directory, 'starts');
  writeFileSync(script, `import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(starts)}, 'x');
    process.exit(1);`);
  const crashing = createReadPool({ filename, script, queueWaitMs: 1_500, log: { warn() {}, error() {} } });
  t.after(() => crashing.close());
  await assert.rejects(crashing.get('SELECT 1'), error => error.status === 503);
  // 250 ms, 500 ms, 1 s apart: a handful of starts in 1.5 s, not hundreds.
  const count = readFileSync(starts, 'utf8').length;
  assert.ok(count >= 2 && count <= 5, `${count} starts`);

  let crowded;
  const holds = [];
  const gate = {
    hold() { holds.push('hold'); return () => holds.push('release'); },
    waiting: () => false,
    onSettled: () => () => {},
    onCrowded(listener) { crowded = listener; return () => {}; },
  };
  const warnings = [];
  const pool = createReadPool({ filename, gate, log: { warn: line => warnings.push(line), error() {} } });
  t.after(() => pool.close());
  const read = pool.get(endless);
  await waitFor(() => pool.stats().running);
  crowded();
  await assert.rejects(read, error => error.status === 503 && /save a large batch of changes/.test(error.message));
  // Its hold on the log ends once its process has exited.
  await waitFor(() => holds.length === 2);
  assert.deepEqual(holds, ['hold', 'release']);
  assert.match(warnings[0], /stopped so the database could save/);
  assert.equal((await pool.get('SELECT count(*) AS n FROM items')).n, 2);
});
