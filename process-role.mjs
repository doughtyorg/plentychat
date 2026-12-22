// Which work a Bettercom process does, from SUPPORT_ROLE: `web` answers requests, `jobs` runs the background work
// (sending, syncing, retries, recovery after a restart) and answers only the health check, and `all` (the default)
// does both, as the single SQLite process always has. Separate roles need Postgres: a SQLite database belongs to
// one process.
import { isPostgresAddress } from './postgres-store.mjs';

const roles = new Set(['all', 'web', 'jobs']);

/**
 * @param {string | undefined} value SUPPORT_ROLE
 * @param {string} database SUPPORT_DB (a file or a postgres:// address)
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ name: 'all' | 'web' | 'jobs', web: boolean, jobs: boolean }}
 */
export function processRole(value, database, env = process.env) {
  const name = String(value ?? '').trim().toLowerCase() || 'all';
  if (!roles.has(name)) throw new Error(`SUPPORT_ROLE must be web, jobs or all (the default), not "${value}".`);
  // In tests, ':memory:' with SUPPORT_TEST_DATABASE=pglite is a Postgres database of the process's own.
  const postgres = isPostgresAddress(database) || (database === ':memory:' && env.SUPPORT_TEST_DATABASE === 'pglite');
  if (name !== 'all' && !postgres) {
    throw new Error(`SUPPORT_ROLE=${name} needs a Postgres database in SUPPORT_DB: a SQLite database belongs to one process, which does both.`);
  }
  return { name: /** @type {any} */ (name), web: name !== 'jobs', jobs: name !== 'web' };
}
