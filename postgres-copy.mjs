// Copies a SQLite database's rows into an empty Postgres database whose schema is being created (see
// openPostgresDatabase in postgres-db.mjs): tables first, then keys, indexes, foreign keys and triggers, as pg_dump
// orders a restore, so triggers don't fire on copied rows and the copy needn't follow foreign-key order.
//
// A new database copies the rows a freshly migrated SQLite database starts with. scripts/postgres-copy.mjs copies a
// whole SQLite file the same way and prints each table's row counts on both sides.
//
// Postgres holds less than SQLite does: a whole number in an INTEGER column, a number in a REAL one, bytes in a
// BLOB one, and no NUL character in text. A row that breaks that stops the copy, which lists every such value, so
// nothing is dropped or changed on the way.
import { DatabaseSync } from 'node:sqlite';
import * as schema from './postgres-schema.mjs';

// Tables the copy leaves out: SQLite's own, and the full-text index (Postgres indexes ai_chunks itself).
export const skippedTables = name => name.startsWith('sqlite_') || name.startsWith('ai_chunks_fts');

const batchParameters = 30_000;
// A batch also ends at this many bytes of values, so rows with large blobs or text don't pile up in memory.
const batchBytes = 16 * 1024 * 1024;
const sizeOf = value => value === null ? 0 : typeof value === 'string' ? value.length * 2 : value instanceof Uint8Array ? value.byteLength : 8;

// The value Postgres will store for `value` in a column of `type`, or an error message.
function convert(value, type) {
  if (value === null || value === undefined) return { value: null };
  if (type === 'bigint') {
    if (typeof value === 'bigint') return { value: value.toString() };
    if (typeof value === 'number' && Number.isInteger(value)) return { value };
    return { error: `${typeof value === 'number' ? 'a fraction' : typeof value === 'string' ? 'text' : 'bytes'} in an INTEGER column` };
  }
  if (type === 'double precision') {
    if (typeof value === 'number' || typeof value === 'bigint') return { value: Number(value) };
    return { error: `${typeof value === 'string' ? 'text' : 'bytes'} in a REAL column` };
  }
  if (type === 'bytea') {
    if (value instanceof Uint8Array) return { value: Buffer.from(value.buffer, value.byteOffset, value.byteLength) };
    return { error: `${typeof value === 'string' ? 'text' : 'a number'} in a BLOB column` };
  }
  if (typeof value === 'number' || typeof value === 'bigint') return { value: String(value) };
  if (value instanceof Uint8Array) return { error: 'bytes in a TEXT column' };
  if (value.includes('\u0000')) return { error: 'a NUL character in text' };
  return { value };
}

/**
 * @param {import('node:sqlite').DatabaseSync} source
 * @param {{ query: (text: string, params?: any[]) => Promise<any[]> }} target
 * @returns {Promise<{ counts: Record<string, { sqlite: number, postgres: number }> }>}
 */
export async function copyRows(source, target, { log = null } = {}) {
  const counts = {};
  const problems = [];
  const sourceTables = new Set(source.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name));
  for (const [table, info] of Object.entries(schema.tables)) {
    if (!sourceTables.has(table)) throw new Error(`The SQLite database has no table ${table}: is it at schema ${schema.version}?`);
    const columns = info.rowid ? ['rowid', ...info.columns] : info.columns;
    const types = { ...info.types, rowid: 'bigint' };
    const select = source.prepare(`SELECT ${columns.map(column => `"${column}"`).join(', ')} FROM "${table}"`);
    // Integers past 2^53 would make node:sqlite throw as numbers; as bigints they copy exactly.
    select.setReadBigInts(true);
    const perBatch = Math.max(1, Math.floor(batchParameters / columns.length));
    let batch = [];
    let bytes = 0;
    let copied = 0;
    const insert = async () => {
      if (!batch.length) return;
      const placeholders = batch.map((_, row) => '(' + columns.map((__, at) => '$' + (row * columns.length + at + 1)).join(', ') + ')');
      await target.query(`INSERT INTO ${table} (${columns.map(column => `"${column}"`).join(', ')}) VALUES ${placeholders.join(', ')}`,
        batch.flat());
      copied += batch.length;
      batch = [];
      bytes = 0;
    };
    for (const row of select.iterate()) {
      const values = [];
      for (const column of columns) {
        const converted = convert(row[column], types[column]);
        if (converted.error) {
          if (problems.length < 100) problems.push(`${table}.${column}${info.rowid || info.primaryKey ? ` (row ${row.rowid ?? row[info.primaryKey]})` : ''}: ${converted.error}`);
          else if (problems.length === 100) problems.push('…');
        }
        values.push(converted.value ?? null);
        bytes += sizeOf(converted.value ?? null);
      }
      if (problems.length) continue;
      batch.push(values);
      if (batch.length >= perBatch || bytes >= batchBytes) await insert();
    }
    if (!problems.length) await insert();
    counts[table] = { sqlite: Number(source.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n), postgres: copied };
    log?.(table, counts[table]);
  }
  if (problems.length) throw new Error('These values have no place in Postgres; nothing was copied:\n' + problems.join('\n'));
  // Copied ids don't move the sequences on, so the next new row takes the id after the highest one.
  for (const [table, info] of Object.entries(schema.tables)) {
    if (info.sequence) await target.query(`SELECT setval('${info.sequence}', GREATEST(COALESCE((SELECT MAX(${info.primaryKey}) FROM ${table}), 0), 1), (SELECT COUNT(*) > 0 FROM ${table}))`);
    if (info.rowid) await target.query(`SELECT setval('${table}_rowid_seq', GREATEST(COALESCE((SELECT MAX(rowid) FROM ${table}), 0), 1), (SELECT COUNT(*) > 0 FROM ${table}))`);
  }
  return { counts };
}

// Copies a whole SQLite file the same way (scripts/postgres-copy.mjs, and the copy container, container-copy.mjs).
/**
 * @param {string} file the SQLite database
 * @param {any} pool an empty Postgres database: pg's pool (pglitePool in tests)
 * @returns {Promise<{ counts: Record<string, { sqlite: number, postgres: number }>, matched: boolean }>}
 */
export async function copyDatabase(file, pool, { progress = null } = {}) {
  const check = new DatabaseSync(file, { readOnly: true });
  let version;
  try {
    version = check.prepare('PRAGMA user_version').get().user_version;
  } finally {
    check.close();
  }
  if (version !== schema.version)
    throw new Error(`${file} is at schema ${version}; this release copies schema ${schema.version}. Open it with this release first.`);
  const client = await pool.connect();
  let tables;
  try {
    ({ rows: [{ tables }] } = await client.query(
      'SELECT COUNT(*)::integer AS tables FROM information_schema.tables WHERE table_schema = current_schema()'));
  } finally {
    client.release();
  }
  if (tables) throw new Error(`The Postgres database already has ${tables} tables; copy into an empty one.`);
  const source = () => {
    const database = new DatabaseSync(file, { readOnly: true });
    database.exec('BEGIN');
    return database;
  };
  const { createPostgresSchema } = await import('./postgres-db.mjs');
  const counts = await createPostgresSchema(pool, source, { progress });
  if (!counts) throw new Error('Another process created the schema while this copy was starting; nothing was copied.');
  return { counts, matched: Object.values(counts).every(count => count.sqlite === count.postgres) };
}
