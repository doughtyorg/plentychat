// Copying a SQLite database into Postgres (scripts/postgres-copy.mjs): every row arrives as it was, and a value
// Postgres can't hold stops the copy with nothing written.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { parsers, pglitePool } from '../postgres-db.mjs';
import * as schema from '../postgres-schema.mjs';
import { configureAiProviders } from '../ai-providers.mjs';
import { copyDatabase } from '../scripts/postgres-copy.mjs';
import { openStore } from '../store.mjs';

const owner = { username: 'owner@example.test', name: 'Owner' };

// A SQLite file with the demo data, plus values at the edges of each type.
async function fixture(t, change = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bettercom-copy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'support.sqlite');
  const store = await openStore(file, owner, true, {}, undefined, undefined, null, null, [], undefined, {},
    configureAiProviders({}, true), { processes: 0 });
  await store.seedDemo();
  store.stopReads();
  const db = new DatabaseSync(file);
  t.after(() => db.close());
  const contact = db.prepare('SELECT id FROM contacts ORDER BY id LIMIT 1').get().id;
  db.prepare('UPDATE contacts SET name = ?, profile_data = ? WHERE id = ?')
    .run('Zoë “Quotes” 🦓 \\ back\'slash', JSON.stringify({ nested: { list: [1, 2.5, 'three', null, true] }, big: 2 ** 53 - 1 }), contact);
  db.prepare('UPDATE kb_centers SET logo_content = ? WHERE id = (SELECT MIN(id) FROM kb_centers)').run(new Uint8Array([0, 1, 2, 254, 255]));
  change(db);
  return file;
}

const normalize = value => value instanceof Uint8Array ? 'bytes:' + Buffer.from(value).toString('hex') : value;
const sorted = rows => rows.map(row => JSON.stringify(Object.fromEntries(Object.entries(row).map(([key, value]) => [key, normalize(value)]))))
  .sort();

test('every row of every table arrives as it was, and new rows take the next ids', async t => {
  const file = await fixture(t);
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  const { counts, matched } = await copyDatabase(file, pglitePool(pglite));
  assert.equal(matched, true);
  assert.deepEqual(Object.keys(counts).sort(), Object.keys(schema.tables).sort());
  const source = new DatabaseSync(file, { readOnly: true });
  t.after(() => source.close());
  let rows = 0;
  for (const [table, info] of Object.entries(schema.tables)) {
    const columns = (info.rowid ? ['rowid', ...info.columns] : info.columns).map(column => `"${column}"`).join(', ');
    const expected = source.prepare(`SELECT ${columns} FROM "${table}"`).all();
    const { rows: actual } = await pglite.query(`SELECT ${columns} FROM "${table}"`, [], { parsers });
    assert.deepEqual(sorted(actual), sorted(expected), table);
    assert.deepEqual(counts[table], { sqlite: expected.length, postgres: expected.length });
    rows += expected.length;
  }
  for (const table of ['contacts', 'conversations', 'messages', 'users', 'kb_centers'])
    assert.ok(counts[table].postgres > 0, table + ' has demo rows to copy');
  assert.ok(rows > 50);
  // The sequences moved past the copied ids.
  const last = source.prepare('SELECT MAX(id) AS id FROM contacts').get().id;
  const { rows: [{ id }] } = await pglite.query("INSERT INTO contacts (workspace_id, name, email, created_at) VALUES (1, 'New', 'new@example.test', '2026-12-19') RETURNING id", [], { parsers });
  assert.equal(id, last + 1);
  const { rows: [{ version }] } = await pglite.query('SELECT version FROM bettercom_schema', [], { parsers });
  assert.equal(version, schema.version);
});

test('a value Postgres cannot hold stops the copy, which names it and writes nothing', async t => {
  const file = await fixture(t, db => {
    db.exec("UPDATE contacts SET color = 'red' WHERE id = (SELECT MIN(id) FROM contacts)");
    db.exec("UPDATE contacts SET name = 'nul' || char(0) || 'here' WHERE id = (SELECT MAX(id) FROM contacts)");
  });
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await assert.rejects(copyDatabase(file, pglitePool(pglite)), error =>
    /nothing was copied/.test(error.message) && /contacts\.color \(row \d+\): text in an INTEGER column/.test(error.message) &&
    /contacts\.name \(row \d+\): a NUL character in text/.test(error.message));
  const { rows: [{ tables }] } = await pglite.query(
    "SELECT COUNT(*)::integer AS tables FROM information_schema.tables WHERE table_schema = current_schema()");
  assert.equal(tables, 0);
});

test('the copy refuses a Postgres database with tables and a SQLite file at another schema', async t => {
  const file = await fixture(t);
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  await pglite.exec('CREATE TABLE something (id integer)');
  await assert.rejects(copyDatabase(file, pglitePool(pglite)), /already has 1 tables/);
  const old = await fixture(t, db => db.exec('PRAGMA user_version = 186'));
  await assert.rejects(copyDatabase(old, { pglite: await PGlite.create({ extensions: { pg_trgm } }) }), new RegExp(`is at schema 186; this release copies schema ${schema.version}\\.`));
});

test('an integer past 2^53 arrives exactly', async t => {
  const file = await fixture(t, db => {
    db.exec('UPDATE contacts SET color = 9007199254740993 WHERE id = (SELECT MIN(id) FROM contacts)');
  });
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  const { matched } = await copyDatabase(file, pglitePool(pglite));
  assert.equal(matched, true);
  const { rows: [{ color }] } = await pglite.query('SELECT color::text AS color FROM contacts ORDER BY id LIMIT 1');
  assert.equal(color, '9007199254740993');
});

test('rows with large values go in batches of bounded size', async t => {
  const file = await fixture(t, db => {
    // About 30 MB of profile text over ten contacts, which would otherwise go in one INSERT.
    const big = JSON.stringify({ notes: 'x'.repeat(3 * 1024 * 1024) });
    db.prepare('UPDATE contacts SET profile_data = ? WHERE id IN (SELECT id FROM contacts ORDER BY id LIMIT 10)').run(big);
  });
  const pglite = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pglite.close());
  const pool = pglitePool(pglite);
  const largest = { bytes: 0 };
  const connect = pool.connect.bind(pool);
  pool.connect = async () => {
    const client = await connect();
    const query = client.query.bind(client);
    client.query = (text, values) => {
      if (Array.isArray(values)) {
        const bytes = values.reduce((sum, value) => sum + (typeof value === 'string' || Buffer.isBuffer(value) ? value.length : 0), 0);
        largest.bytes = Math.max(largest.bytes, bytes);
      }
      return query(text, values);
    };
    return client;
  };
  const { matched } = await copyDatabase(file, pool);
  assert.equal(matched, true);
  assert.ok(largest.bytes > 3 * 1024 * 1024 && largest.bytes < 16 * 1024 * 1024, `largest batch ${largest.bytes} bytes`);
});
