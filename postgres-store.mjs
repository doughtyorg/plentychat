// Opening the app's store on Postgres (see openStore in store.mjs): a postgres:// address in production, PGlite in
// tests. A new database starts with the rows a new SQLite database has, so the two begin alike.
import { DatabaseSync } from 'node:sqlite';
import { migrate } from './schema.mjs';
import { openPool, openPostgresDatabase, pgChannel, pgliteChannel, pglitePool, sessionSettings } from './postgres-db.mjs';

export const isPostgresAddress = value => typeof value === 'string' && /^postgres(ql)?:\/\//i.test(value);

// The rows a new database starts with: a freshly migrated SQLite database's.
const seed = (owner, demo) => () => {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  migrate(database, owner, demo);
  return database;
};

// Tests open many stores: each one copies a database made once per process (and per owner and demo setting)
// instead of building the schema again.
const templates = new Map();
async function pgliteStore(owner, demo, log) {
  const { PGlite } = await import('@electric-sql/pglite');
  const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
  const key = JSON.stringify([owner.username, owner.name ?? null, owner.workspaceName ?? null, Boolean(demo)]);
  if (!templates.has(key)) {
    templates.set(key, (async () => {
      const pglite = await PGlite.create({ extensions: { pg_trgm } });
      await pglite.exec(sessionSettings);
      const database = await openPostgresDatabase({ pool: pglitePool(pglite), source: seed(owner, demo), log, strict: false });
      const dump = await pglite.dumpDataDir('none');
      await database.close();
      return dump;
    })());
  }
  const pglite = await PGlite.create({ loadDataDir: await templates.get(key), extensions: { pg_trgm } });
  await pglite.exec(sessionSettings);
  const pool = pglitePool(pglite);
  const database = await openPostgresDatabase({ pool, source: seed(owner, demo), log });
  return Object.assign(database, { channel: pgliteChannel(pglite, pool) });
}

/**
 * @param {string} address a postgres:// address, or ':memory:' for a new PGlite database
 * @param {{ username: string, name?: string, workspaceName?: string }} owner
 * @returns {Promise<any>} the database (db.mjs), with `channel` for messages between processes
 */
export async function openPostgresStore(address, owner, demo, { log = console } = {}) {
  if (!isPostgresAddress(address)) return pgliteStore(owner, demo, log);
  const pool = await openPool(address, { log });
  try {
    const database = await openPostgresDatabase({ pool, source: seed(owner, demo), log });
    // Messages to the app's other processes (process-events.mjs).
    return Object.assign(database, { channel: pgChannel(address, pool, { log }) });
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }
}

export { sessionSettings };
