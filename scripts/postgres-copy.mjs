// Copies a SQLite database file into an empty Postgres database: creates the schema (postgres-schema.mjs), copies
// every row in one transaction and prints each table's row count on both sides. It refuses a Postgres database that
// has tables already and a SQLite file at another schema version. A value Postgres can't hold (text in an INTEGER
// column, a NUL character in text) stops it before anything is committed, with the list of such values.
//
//   node scripts/postgres-copy.mjs <sqlite file> <postgres address>
//
// The address may be left out and given as SUPPORT_DB instead (the address the app opens). Copy a file the app isn't writing to (a
// backup, or the database of a stopped app): the copy reads it in one read transaction, so it sees one moment, but
// rows written after that moment aren't copied.
//
// Production keeps its SQLite database in Cloudflare's durable storage, which a release restores into a file when
// it starts (cloudflare-sqlite.mjs): copy that file from a stopped release, or a backup of it.
import { fileURLToPath } from 'node:url';
import { openPool } from '../postgres-db.mjs';
import { copyDatabase } from '../postgres-copy.mjs';

export { copyDatabase };

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [file, address = process.env.SUPPORT_DB] = process.argv.slice(2);
  if (!file || !address) {
    console.error('Usage: node scripts/postgres-copy.mjs <sqlite file> <postgres address>');
    process.exit(2);
  }
  const pool = await openPool(address, { max: 1 });
  try {
    const started = Date.now();
    const { counts, matched } = await copyDatabase(file, pool, {
      progress: (table, count) => console.log(`${table.padEnd(48)} ${String(count.sqlite).padStart(10)} ${String(count.postgres).padStart(10)}` +
        (count.sqlite === count.postgres ? '' : '  differs')),
    });
    const total = side => Object.values(counts).reduce((sum, count) => sum + count[side], 0);
    console.log(`${'Total'.padEnd(48)} ${String(total('sqlite')).padStart(10)} ${String(total('postgres')).padStart(10)}`);
    console.log(`${Object.keys(counts).length} tables copied in ${((Date.now() - started) / 1000).toFixed(1)} s` +
      ' (left out: SQLite\'s own tables and the full-text index ai_chunks_fts, which Postgres rebuilds as an index).');
    if (!matched) {
      // The counts come from the same read transaction as the rows, so a difference is a fault in the copy itself.
      console.error('Some tables differ between the two sides: check the copy before using this database.');
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
