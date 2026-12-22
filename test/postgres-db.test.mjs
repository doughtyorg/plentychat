// The Postgres driver (postgres-db.mjs) on PGlite: a failed query ends a Postgres transaction, so db.mjs refuses to
// carry on after one, and db.attempt keeps the work around it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { openDatabase } from '../db.mjs';
import { pglitePool, poolDriver, sessionSettings } from '../postgres-db.mjs';

async function open(t, options = {}) {
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  await pglite.exec(sessionSettings + '; CREATE TABLE items (id bigserial PRIMARY KEY, name text NOT NULL UNIQUE, n bigint NOT NULL DEFAULT 0)');
  const db = openDatabase(poolDriver(pglitePool(pglite)), { strict: true, ...options });
  t.after(() => db.close());
  return db;
}
const names = async db => (await db.all('SELECT name FROM items ORDER BY id')).map(row => row.name);

test('a transaction that carries on after a failed query throws, outside strict mode too', async t => {
  const db = await open(t, { strict: false });
  assert.equal(db.dialect, 'postgres');
  await assert.rejects(db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a')");
    await db.run("INSERT INTO items (name) VALUES ('a')").catch(() => {});
    await db.run("INSERT INTO items (name) VALUES ('b')");
  }), /carried on: UNIQUE constraint failed: items\.name/);
  // Postgres would answer this commit with a silent rollback.
  await assert.rejects(db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a')");
    await db.run("INSERT INTO items (name) VALUES ('a')").catch(() => {});
  }), /carried on/);
  assert.deepEqual(await names(db), []);
  await db.run("INSERT INTO items (name) VALUES ('a')");
  await db.run("INSERT INTO items (name) VALUES ('a')").catch(() => {});
  await db.run("INSERT INTO items (name) VALUES ('b')");
  assert.deepEqual(await names(db), ['a', 'b']);
});

test('attempt runs work that may fail in a savepoint, and the transaction around it commits', async t => {
  const db = await open(t);
  const failed = await db.transaction(async () => {
    const errors = [];
    for (const [index, name] of ['a', 'b', 'a', 'c'].entries()) {
      try {
        await db.attempt(async () => {
          await db.run('INSERT INTO items (name, n) VALUES (?, 1)', `${name}-log-${index}`);
          await db.run('INSERT INTO items (name) VALUES (?)', name);
        });
      } catch (error) {
        errors.push(error.message);
      }
    }
    return errors;
  });
  assert.deepEqual(failed, ['UNIQUE constraint failed: items.name']);
  assert.deepEqual(await names(db), ['a-log-0', 'a', 'b-log-1', 'b', 'c-log-3', 'c']);
});

test('pglitePool lends its one connection to one caller at a time', async t => {
  const db = await open(t);
  const order = [];
  await Promise.all([
    db.transaction(async () => {
      await db.run("INSERT INTO items (name) VALUES ('first')");
      order.push('first wrote');
      await new Promise(resolve => setTimeout(resolve, 20));
      order.push('first ends');
    }),
    (async () => {
      await new Promise(resolve => setTimeout(resolve, 5));
      const rows = await db.all('SELECT name FROM items');
      order.push(`read ${rows.length}`);
    })(),
  ]);
  assert.deepEqual(order, ['first wrote', 'first ends', 'read 1']);
});

test('a database an older release made is brought up to date, and a newer one is used as it is', async t => {
  const { createPostgresSchema } = await import('../postgres-db.mjs');
  const { version } = await import('../postgres-schema.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await pglite.exec(sessionSettings);
  const pool = pglitePool(pglite);
  const source = () => {
    const database = new DatabaseSync(':memory:');
    migrate(database, { username: 'owner' }, false);
    return database;
  };
  assert.ok(await createPostgresSchema(pool, source));
  const versionNow = async () => Number((await pglite.query('SELECT version FROM bettercom_schema')).rows[0].version);
  // As if this release's last migration were new: the database is at the version before it.
  await pglite.exec(`UPDATE bettercom_schema SET version = ${version - 1}`);
  const messages = [];
  const log = { info: message => messages.push(message), warn: message => messages.push(message) };
  await assert.rejects(createPostgresSchema(pool, source, { log, migrations: { firstVersion: version - 1, migrations: {} } }),
    new RegExp(`can't bring a Postgres database from schema ${version - 1} to ${version}`));
  assert.equal(await versionNow(), version - 1);
  assert.equal(await createPostgresSchema(pool, source, {
    log, migrations: { firstVersion: version - 1, migrations: { [version]: ['CREATE TABLE upgrade_marker (id bigint)'] } },
  }), null);
  assert.equal(await versionNow(), version);
  assert.equal((await pglite.query("SELECT to_regclass('upgrade_marker') IS NOT NULL AS found")).rows[0].found, true);
  // A newer database (after rolling back to an earlier release) starts as it is.
  await pglite.exec(`UPDATE bettercom_schema SET version = ${version + 1}`);
  assert.equal(await createPostgresSchema(pool, source, { log }), null);
  assert.equal(await versionNow(), version + 1);
  assert.deepEqual(messages, [
    `Upgraded the Postgres database from schema ${version - 1} to ${version}.`,
    `The Postgres database has schema ${version + 1}, newer than this release's ${version}.`,
  ]);
});

test('queued writes wait for their turn before they borrow a connection', async t => {
  const connections = [];
  let lent = 0;
  const pool = {
    async connect() {
      lent++;
      const client = { queries: [], query: async sql => { client.queries.push(typeof sql === 'string' ? sql : sql.text); return { rows: [], rowCount: 1 }; }, release() { lent--; } };
      connections.push(client);
      return client;
    },
    end: async () => {},
  };
  const db = openDatabase(poolDriver(pool), { strict: true });
  let release;
  const first = db.transaction(async () => {
    await db.run("INSERT INTO items (name) VALUES ('a')");
    await new Promise(resolve => { release = resolve; });
  });
  // Until the first transaction has written and holds the write lock.
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const second = db.transaction(() => db.run("INSERT INTO items (name) VALUES ('b')"));
  const third = db.run("INSERT INTO items (name) VALUES ('c')");
  for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve));
  // Only the running transaction holds a connection; a read borrows its own beside it.
  assert.equal(lent, 1);
  await db.all('SELECT name FROM items');
  release();
  await first;
  await second;
  await third;
  assert.equal(lent, 0);
  assert.deepEqual(connections.map(client => client.queries[0]), [
    `BEGIN; SELECT pg_advisory_xact_lock(${0x62657474})`, 'SELECT name FROM items',
    `BEGIN; SELECT pg_advisory_xact_lock(${0x62657474})`, `BEGIN; SELECT pg_advisory_xact_lock(${0x62657474})`,
  ]);
});
