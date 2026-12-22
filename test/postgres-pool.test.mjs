import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { openDatabase } from '../db.mjs';
import { connectionLost, defaultPoolSize, openPool, poolDriver, retryConnect } from '../postgres-db.mjs';

test('web and jobs share the database’s 20 connections so a side-by-side deploy still fits', () => {
  assert.equal(defaultPoolSize({ SUPPORT_ROLE: 'web' }), 6);
  assert.equal(defaultPoolSize({}), 6);
  assert.equal(defaultPoolSize({ SUPPORT_ROLE: 'jobs' }), 3);
  assert.equal(defaultPoolSize({ SUPPORT_ROLE: 'jobs', SUPPORT_DATABASE_POOL: '8' }), 8);
  // web-1 twice (two releases) and jobs, each with its LISTEN connection.
  assert.ok(2 * (defaultPoolSize({ SUPPORT_ROLE: 'web' }) + 1) + defaultPoolSize({ SUPPORT_ROLE: 'jobs' }) + 1 <= 20);
});

test('a connection refused for want of a slot is asked for again; other failures are not', async () => {
  const full = Object.assign(new Error('remaining connection slots are reserved'), { code: '53300' });
  let calls = 0;
  const warnings = [];
  const pool = retryConnect({ connect: async () => { if (++calls < 3) throw full; return 'client'; } },
    { delays: [1, 1, 1], log: { warn: line => warnings.push(line) } });
  assert.equal(await pool.connect(), 'client');
  assert.equal(calls, 3);
  assert.equal(warnings.length, 1);
  // A second wait soon after doesn't warn again.
  calls = 0;
  assert.equal(await pool.connect(), 'client');
  assert.equal(warnings.length, 1);

  calls = 0;
  const always = retryConnect({ connect: async () => { calls++; throw full; } }, { delays: [1, 1], log: { warn() {} } });
  await assert.rejects(always.connect(), { code: '53300' });
  assert.equal(calls, 3);

  calls = 0;
  const other = retryConnect({ connect: async () => { calls++; throw Object.assign(new Error('password'), { code: '28P01' }); } },
    { delays: [1, 1], log: { warn() {} } });
  await assert.rejects(other.connect(), { code: '28P01' });
  assert.equal(calls, 1);
});

test('while the database restarts or fails over, a new connection is asked for again; a busy pool is not', async () => {
  for (const error of [
    Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }),
    Object.assign(new Error('the database system is starting up'), { code: '57P03' }),
    Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }),
    // PlanetScale's proxy while the primary switches over (seen in production on 2026-12-19).
    Object.assign(new Error('no primary available for branch a1b2c3d4e5f6'), { code: '08006', severity: 'FATAL' }),
    new Error('Connection terminated unexpectedly'),
    new Error('Connection terminated due to connection timeout'),
    new Error('timeout expired'),
  ]) {
    let calls = 0;
    const warnings = [];
    const pool = retryConnect({ connect: async () => { if (++calls < 3) throw error; return 'client'; } },
      { delays: [1, 1, 1], log: { warn: line => warnings.push(line) } });
    assert.equal(await pool.connect(), 'client', error.message);
    assert.equal(calls, 3);
    assert.match(warnings[0], /couldn't be reached/);
  }
  // Attempts that each take long stop at the deadline, not after every delay.
  let slow = 0;
  const late = retryConnect({ connect: async () => { slow++; await new Promise(resolve => setTimeout(resolve, 30)); throw new Error('Connection terminated due to connection timeout'); } },
    { delays: [1, 1, 1, 1, 1, 1, 1, 1], deadlineMs: 70, log: { warn() {} } });
  await assert.rejects(late.connect(), /connection timeout/);
  assert.ok(slow >= 2 && slow <= 4, `${slow} attempts`);

  let calls = 0;
  const busy = retryConnect({ connect: async () => { calls++; throw new Error('timeout exceeded when trying to connect'); } },
    { delays: [1, 1], log: { warn() {} } });
  await assert.rejects(busy.connect(), /timeout exceeded/);
  assert.equal(calls, 1);
  assert.equal(connectionLost(Object.assign(new Error('duplicate key'), { code: '23505' })), false);
});

test('a connection that fails while lent out does not end the process', async () => {
  const warnings = [];
  const pool = await openPool('postgres://bettercom@127.0.0.1:9/bettercom', { max: 1, log: { error() {}, warn: line => warnings.push(line) } });
  try {
    const client = new EventEmitter();
    pool.emit('connect', client);
    // An idle connection's failure is the pool's to log.
    assert.doesNotThrow(() => client.emit('error', new Error('Connection terminated unexpectedly')));
    assert.deepEqual(warnings, []);
    // pg emits this on a connection the server ended (a restart or failover) while a request had it.
    pool.emit('acquire', client);
    assert.doesNotThrow(() => client.emit('error', new Error('Connection terminated unexpectedly')));
    assert.match(warnings[0], /failed while in use/);
    assert.equal(pool.options.connectionTimeoutMillis, 10_000, 'a stuck pool fails after 10 s');
    assert.equal(new pool.Client({})._connectionTimeoutMillis, 5_000, 'a silent address fails a new connection');
  } finally {
    await pool.end();
  }
});

test('a read whose connection is cut runs once more on a new one; a write is not run again', async () => {
  const cut = () => Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
  let failures = 1;
  const sent = [];
  const released = [];
  const pool = {
    async connect() {
      return {
        async query(config) {
          const text = typeof config === 'string' ? config : config.text;
          sent.push(text);
          if (/^(SELECT 7|INSERT)/.test(text) && failures-- > 0) throw cut();
          return { rows: [{ n: 7 }], rowCount: 1 };
        },
        release(error) { released.push(error ?? null); },
      };
    },
    end: async () => {},
  };
  const db = openDatabase(poolDriver(pool), { strict: true, log: { error() {}, warn() {} } });
  assert.deepEqual(await db.get('SELECT 7 AS n'), { n: 7 });
  assert.equal(sent.filter(text => text.startsWith('SELECT 7')).length, 2);
  // The cut connection goes back marked broken, so the pool destroys it.
  assert.deepEqual(released, [true, null]);

  failures = 1;
  sent.length = 0;
  await assert.rejects(db.run("INSERT INTO items (name) VALUES ('a')"), { code: '57P01' });
  assert.equal(sent.filter(text => text.startsWith('INSERT')).length, 1);

  failures = 2;
  sent.length = 0;
  await assert.rejects(db.get('SELECT 7 AS n'), { code: '57P01' });
  assert.equal(sent.filter(text => text.startsWith('SELECT 7')).length, 2);

  // A SELECT with a side effect is not run again.
  failures = 1;
  sent.length = 0;
  await assert.rejects(db.get("SELECT 7 AS n, pg_advisory_unlock_all()"), { code: '57P01' });
  assert.equal(sent.filter(text => text.startsWith('SELECT 7')).length, 1);
});
