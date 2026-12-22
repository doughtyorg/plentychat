// Postgres under db.mjs. The app's queries are written for SQLite; postgres-sql.mjs translates each one once, when
// it is prepared, for the schema in postgres-schema.mjs (generated from the SQLite schema by
// scripts/postgres-schema.mjs). Results come back as SQLite gives them: integers and sums as numbers, truth values
// as 1 and 0, JSON values as json_extract returns them, errors in SQLite's words.
//
// One driver, over pg's connection pool: in production a pool of connections to SUPPORT_DATABASE_URL; under tests
// (SUPPORT_TEST_DATABASE=pglite) pglitePool, the same interface over PGlite, Postgres compiled to WebAssembly and run
// in this process, which lends its one connection to one caller at a time.
//
// Writes run one at a time, as on SQLite: a write transaction, or a write outside one, holds this process's write
// lock and, on the pool, Postgres's advisory lock for the database, so writers in other processes (the jobs process
// beside the web one) wait for it too. Reads run beside writes, on their own pooled connections.
import { lockHeld, timedLockWait, timePool } from './query-timing.mjs';
import { createHash } from 'node:crypto';
import { translate } from './postgres-sql.mjs';
import * as schema from './postgres-schema.mjs';
import { functions } from './postgres-functions.mjs';
import * as upgrades from './postgres-migrations.mjs';
import { openDatabase } from './db.mjs';

const catalog = { tables: schema.tables };
// Postgres's advisory lock that write transactions take, across every process using the database.
export const writeLockKey = 0x6265_7474;

const oid = { bool: 16, int8: 20, json: 114, numeric: 1700, jsonb: 3802 };

// json_extract's result types: text for a string, a number, 1 or 0 for true or false, NULL, and JSON text for an
// object or array (compact, as SQLite writes it).
export function sqliteJsonValue(text) {
  if (text === null) return null;
  const first = text.trimStart()[0];
  if (first === '{' || first === '[') return compactJson(text);
  const value = JSON.parse(text);
  if (value === true) return 1;
  if (value === false) return 0;
  return value;
}

// JSON text without the whitespace Postgres puts between items, keeping key order and number spelling.
function compactJson(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c !== ' ' && c !== '\n' && c !== '\t' && c !== '\r') out += c;
  }
  return out;
}

export const parsers = {
  [oid.int8]: value => Number(value),
  [oid.numeric]: value => Number(value),
  [oid.bool]: value => (value === 't' || value === 'true' ? 1 : 0),
  [oid.json]: sqliteJsonValue,
  [oid.jsonb]: sqliteJsonValue,
};

// A parameter as SQLite would take it.
function parameter(value) {
  if (value === undefined || value === null) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Uint8Array && !Buffer.isBuffer(value)) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  return value;
}

// node:sqlite takes named parameters as one object (with or without their $ : @ prefix), positional ones in order.
function parameters(handle, params) {
  let values;
  if (handle.names) {
    const named = params[0] ?? {};
    values = handle.names.map(name => {
      for (const key of [name, '$' + name, ':' + name, '@' + name]) if (Object.hasOwn(named, key)) return named[key];
      return null;
    });
  } else {
    values = params.slice(0, handle.count);
    while (values.length < handle.count) values.push(null);
  }
  values = values.map(parameter);
  for (const at of handle.jsonParams) {
    const value = values[at - 1];
    values[at - 1] = JSON.stringify(Buffer.isBuffer(value) ? null : value ?? null);
  }
  return values;
}

// Postgres's constraint errors, in the words SQLite uses (the app matches /UNIQUE constraint failed/).
export function sqliteError(error, handle = null) {
  if (!error || typeof error !== 'object' || !error.code) return error;
  // The statement as the app wrote it, for logs: a Postgres error about translated SQL is hard to place otherwise.
  if (handle?.source && !error.sql) Object.defineProperty(error, 'sql', { value: handle.source, configurable: true });
  const columns = () => {
    const match = /^Key \((.*)\)=\(/.exec(error.detail ?? '');
    return match ? match[1].split(', ').map(column => `${error.table}.${column.replace(/^(?:sqlite_)?lower\((.*?)(::text)?\)$/, '$1')}`).join(', ') : error.table ?? '';
  };
  let message = null;
  if (error.code === '23505') message = `UNIQUE constraint failed: ${columns()}`;
  else if (error.code === '23503') message = 'FOREIGN KEY constraint failed';
  else if (error.code === '23514') message = `CHECK constraint failed: ${error.constraint ?? ''}`;
  else if (error.code === '23502') message = `NOT NULL constraint failed: ${error.table}.${error.column}`;
  if (!message) return error;
  const converted = new Error(message, { cause: error });
  converted.code = 'ERR_SQLITE_ERROR';
  converted.postgresCode = error.code;
  return converted;
}

// A statement is prepared once per pooled connection, under a name made from its text.
const statementName = text => 's' + createHash('sha256').update(text).digest('base64url').slice(0, 24);

function prepare(sql) {
  const translation = translate(sql, catalog);
  const table = translation.insertInto ? schema.tables[translation.insertInto] : null;
  // run() gives lastInsertRowid, which Postgres returns only when asked.
  const key = table?.primaryKey ?? (table?.rowid ? 'rowid' : null);
  const runText = key && !translation.returning ? translation.text.replace(/;\s*$/, '') + ` RETURNING ${key} AS sqlite_rowid` : null;
  return { ...translation, source: sql, runText, name: statementName(translation.text), runName: runText && statementName(runText) };
}

function result(handle, mode, rows, rowCount) {
  if (mode === 'get') return rows[0];
  if (mode === 'all') return rows;
  const last = handle.runText && rows.length ? rows[rows.length - 1].sqlite_rowid : 0;
  return { changes: rowCount ?? 0, lastInsertRowid: last ?? 0 };
}

const isWrite = handle => !handle || handle.write;
// Functions that change something even inside a SELECT.
const sideEffect = /\b(nextval|setval|pg_(try_)?advisory\w*|pg_notify|pg_terminate_backend|pg_cancel_backend)\b/i;

// exec() takes the few SQLite statements the app runs outside migrations.
const execText = sql => /^\s*PRAGMA\s+defer_foreign_keys\s*=\s*(ON|1|TRUE)\s*;?\s*$/i.test(sql) ? 'SET CONSTRAINTS ALL DEFERRED' : sql;

// pg's pool. Each statement is prepared once per connection, by name. A write waits for its turn (this process's
// write lock) before it borrows a connection, so queued writes leave the pool's connections to reads.
export function poolDriver(pool) {
  const writeLock = new Lock();
  // Connections in a write transaction, with when they got the write lock (lockHeld counts how long each held it).
  const writers = new WeakMap();
  // Connections whose ROLLBACK failed: pg destroys them instead of lending them again.
  const broken = new WeakSet();
  const query = async (client, handle, mode, params) => {
    const values = parameters(handle, params);
    const text = mode === 'run' && handle.runText ? handle.runText : handle.text;
    try {
      const response = await client.query({ name: text === handle.text ? handle.name : handle.runName, text, values });
      return result(handle, mode, response.rows, response.rowCount);
    } catch (error) {
      throw sqliteError(error, handle);
    }
  };
  // A connection in a write transaction that holds the write lock here and Postgres's advisory lock.
  const connectWrite = async () => {
    await timedLockWait(writeLock.acquire());
    let client = null;
    try {
      client = await pool.connect();
      await client.query(`BEGIN; SELECT pg_advisory_xact_lock(${writeLockKey})`);
      writers.set(client, performance.now());
      return client;
    } catch (error) {
      client?.release(true);
      writeLock.release();
      throw error;
    }
  };
  const end = async (client, sql) => {
    try {
      await client.query(sql);
    } catch (error) {
      if (sql === 'ROLLBACK') broken.add(client);
      throw error;
    } finally {
      if (writers.has(client)) {
        const since = writers.get(client);
        writers.delete(client);
        writeLock.release();
        lockHeld(performance.now() - since);
      }
    }
  };
  const release = client => client.release(broken.has(client) || undefined);
  return {
    dialect: 'postgres',
    single: false,
    sync: false,
    prepare,
    query,
    async pooled(work) {
      if (!isWrite(work.handle)) {
        // A read whose connection was cut (a database restart or failover ends every connection) runs once more on
        // a new one: it changed nothing, so running it again is safe. A SELECT with a side effect (a sequence, a
        // lock, a notification) may have run before the cut, so it is not run again.
        const repeatable = !sideEffect.test(work.handle?.text ?? '');
        for (let attempt = 0; ; attempt++) {
          const client = await pool.connect();
          let lost = false;
          try {
            return await work(client);
          } catch (error) {
            lost = connectionLost(error);
            if (!lost || !repeatable || attempt > 0) throw error;
          } finally {
            client.release(lost || undefined);
          }
        }
      }
      const client = await connectWrite();
      try {
        const value = await work(client);
        await end(client, 'COMMIT');
        return value;
      } catch (error) {
        await end(client, 'ROLLBACK').catch(() => {});
        throw error;
      } finally {
        release(client);
      }
    },
    connect: () => pool.connect(),
    connectWrite,
    release,
    exec: async (client, sql) => {
      await client.query(execText(sql));
    },
    begin: () => {
      throw new Error('A pooled write transaction begins as connectWrite lends its connection.');
    },
    beginRead: client => client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'),
    commit: client => end(client, 'COMMIT'),
    rollback: client => end(client, 'ROLLBACK'),
    close: () => pool.end(),
  };
}

// pg's pool interface over one PGlite database, for tests: connect() lends the connection to one caller at a time
// (a pool of one), query() takes pg's arguments and returns what pg returns.
export function pglitePool(pglite) {
  const lock = new Lock();
  return {
    async connect() {
      await lock.acquire();
      let released = false;
      return {
        async query(config, values) {
          const text = typeof config === 'string' ? config : config.text;
          const params = typeof config === 'string' ? values : config.values;
          // Several statements, as pg sends them without parameters.
          if (!params?.length && text.includes(';')) {
            const last = (await pglite.exec(text)).at(-1);
            return { rows: last?.rows ?? [], rowCount: last?.affectedRows ?? 0 };
          }
          const response = await pglite.query(text, params ?? [], { parsers });
          return { rows: response.rows, rowCount: response.affectedRows ?? response.rows.length };
        },
        release() {
          if (released) return;
          released = true;
          lock.release();
        },
      };
    },
    end: () => pglite.close(),
  };
}

// A first-in, first-out lock.
class Lock {
  held = false;
  #queue = [];
  acquire() {
    if (!this.held) {
      this.held = true;
      return null;
    }
    return new Promise(resolve => this.#queue.push(resolve));
  }
  release() {
    const next = this.#queue.shift();
    if (next) next();
    else this.held = false;
  }
}

const versionTable = 'CREATE TABLE bettercom_schema (version bigint NOT NULL)';

// The schema version a database has, or null for an empty one.
async function schemaVersion(connection) {
  const found = await connection.query("SELECT to_regclass('bettercom_schema') IS NOT NULL AS found");
  if (!found[0]?.found) return null;
  const rows = await connection.query('SELECT version FROM bettercom_schema');
  return rows.length ? Number(rows[0].version) : null;
}

// One connection of the pool for setting a database up.
async function setupConnection(pool, work) {
  const client = await pool.connect();
  try {
    return await work({ query: async (text, params) => (await client.query(text, params)).rows, exec: sql => client.query(sql) });
  } finally {
    client.release();
  }
}

// The statements that bring a database at `version` to this release's schema (postgres-migrations.mjs). A newer
// database is used as it is, as migrate() does on SQLite, so an earlier release can still start after a rollback.
function upgradesFrom(version, { firstVersion, migrations }) {
  if (version >= schema.version) return [];
  if (version < firstVersion) throw new Error(`The Postgres database has schema ${version}, older than Postgres support (${firstVersion}).`);
  const steps = [];
  for (let next = version + 1; next <= schema.version; next++) {
    if (!migrations[next]) throw new Error(`This release can't bring a Postgres database from schema ${next - 1} to ${next}.`);
    steps.push(...migrations[next]);
  }
  return steps;
}

/**
 * Creates the schema in an empty database, in one transaction, copying `source`'s rows (a node:sqlite database at
 * this release's schema) between the tables and their keys, indexes and triggers; or brings a database an older
 * release made up to date (postgres-migrations.mjs). Returns the copy's row counts, or null when the database had
 * the schema already.
 * @param {any} pool pg's pool (or pglitePool)
 * @param {() => import('node:sqlite').DatabaseSync} source
 * @param {{ log?: any, progress?: ((table: string, counts: { sqlite: number, postgres: number }) => void) | null,
 *   migrations?: { firstVersion: number, migrations: Record<number, string[]>, repairs?: string[] } }} [options] `log` takes
 *   console-style messages, `progress` each table's copy counts
 */
export async function createPostgresSchema(pool, source, { log = null, progress = null, migrations = upgrades } = {}) {
  return setupConnection(pool, async connection => {
    await connection.exec('BEGIN');
    try {
      await connection.query(`SELECT pg_advisory_xact_lock(${writeLockKey})`);
      const version = await schemaVersion(connection);
      if (version !== null) {
        const steps = upgradesFrom(version, migrations);
        for (const sql of steps) await connection.exec(sql);
        if (version >= migrations.firstVersion) for (const sql of migrations.repairs ?? []) await connection.exec(sql);
        if (version < schema.version) {
          await connection.exec(`UPDATE bettercom_schema SET version = ${Number(schema.version)}`);
          log?.info?.(`Upgraded the Postgres database from schema ${version} to ${schema.version}.`);
        } else if (version > schema.version) {
          log?.warn?.(`The Postgres database has schema ${version}, newer than this release's ${schema.version}.`);
        }
        await connection.exec('COMMIT');
        return null;
      }
      for (const sql of [...functions, ...schema.functions, ...schema.sequences, ...schema.create]) await connection.exec(sql);
      const { copyRows } = await import('./postgres-copy.mjs');
      const database = source();
      let counts;
      try {
        ({ counts } = await copyRows(database, connection, { log: progress }));
      } finally {
        database.close();
      }
      for (const sql of [...schema.keys, ...schema.indexes, ...schema.foreignKeys, ...schema.views, ...schema.triggers]) await connection.exec(sql);
      await connection.exec(versionTable);
      await connection.exec(`INSERT INTO bettercom_schema (version) VALUES (${Number(schema.version)})`);
      await connection.exec('COMMIT');
      return counts;
    } catch (error) {
      await connection.exec('ROLLBACK').catch(() => {});
      throw error;
    }
  });
}

/**
 * Opens a Postgres database for the app. An empty one gets the schema and `source`'s rows, an older one this
 * release's migrations (see createPostgresSchema). One newer than this release is refused.
 * @param {{ pool: any, source: () => import('node:sqlite').DatabaseSync, log?: any, strict?: boolean }} options
 */
export async function openPostgresDatabase({ pool, source, log = console, strict } = {}) {
  await createPostgresSchema(pool, source, { log });
  return openDatabase(poolDriver(pool), { strict, log });
}

// The settings every connection starts with: dates and times in UTC, as SQLite has them.
export const sessionSettings = "SET TimeZone = 'UTC'";

// pg's pool for a postgres:// address, with SQLite's result types. It needs a direct (session) connection: each
// connection keeps named prepared statements, which a transaction-mode PgBouncer port can't keep.
// pg reads sslrootcert as the name of a file of certificates. PlanetScale's addresses end in sslrootcert=system,
// which means the public certificate authorities: what Node checks a server against when it's left out.
export function connectionAddress(url) {
  if (!/[?&]sslrootcert=system(&|$)/.test(url)) return url;
  const address = new URL(url);
  address.searchParams.delete('sslrootcert');
  return address.toString();
}

// Connections each process may hold, besides one for LISTEN. They fit a small managed database even while a deploy runs
// two web processes side by side; AGENTS.md has the arithmetic. SUPPORT_DATABASE_POOL changes it.
export function defaultPoolSize(env = process.env) {
  if (env.SUPPORT_DATABASE_POOL) return Number(env.SUPPORT_DATABASE_POOL);
  return String(env.SUPPORT_ROLE ?? '').trim().toLowerCase() === 'jobs' ? 3 : 6;
}

// Errors that mean the database can't be reached right now rather than that the statement was wrong: no connection
// slot left (53300), the server restarting, failing over or shutting down (57P01–57P03), PlanetScale's proxy with no
// server to hand the connection to (08006: "no primary available for branch …" while the primary switches over, which
// its client error reference says to retry with backoff), or the network path gone.
const unreachable = new Set(['53300', '08006', '57P01', '57P02', '57P03', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
  'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
export function connectionLost(error) {
  if (!error || typeof error !== 'object') return false;
  if (unreachable.has(error.code)) return true;
  // "timeout expired" is pg's own connect timeout (the 5 s set in openPool): the address didn't answer.
  return /^Connection terminated|not queryable|^timeout expired$/.test(String(error.message ?? ''));
}

// A connection the database refused (no slot left, or the server restarting or failing over, which PlanetScale says
// takes a few seconds) is asked
// for again with growing waits until about 12 s have passed since the first try: a deploy's overlap or a burst frees
// a slot soon, and a new primary comes up. Nothing has run on it, so trying again is safe. A wait for one of the
// pool's own connections ("timeout exceeded") is not retried: the database answered.
export function retryConnect(pool, { delays = [100, 200, 400, 800, 1600, 2000, 2000, 2000, 2000], deadlineMs = 12_000,
  log = console } = {}) {
  const connect = pool.connect;
  let warnedAt = -Infinity;
  pool.connect = async function (...args) {
    if (args.length) return connect.apply(this, args);
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        return await connect.apply(this, args);
      } catch (error) {
        if (!connectionLost(error) || attempt >= delays.length || Date.now() - started + delays[attempt] > deadlineMs) throw error;
        if (attempt === 0 && Date.now() - warnedAt >= 10_000) {
          warnedAt = Date.now();
          log.warn(error?.code === '53300'
            ? 'The database had no connection slot left; trying again for about 12 s.'
            : `The database couldn't be reached (${error?.code ?? error?.message}); trying again for about 12 s (15 s if it stays silent).`);
        }
        await new Promise(resolve => setTimeout(resolve, delays[attempt]));
      }
    }
  };
  return pool;
}

export const poolWaitMs = 10_000;

export async function openPool(url, { max = defaultPoolSize(), log = console } = {}) {
  const { default: pg } = await import('pg');
  // A new connection that hasn't answered in 5 s (a failover can leave the old address silent) fails, and retryConnect
  // asks again. The pool's own limit (connectionTimeoutMillis below) is longer: it ends a wait for one of the pool's
  // busy connections, so a stuck pool turns into an error instead of requests that hang without end.
  class Client extends pg.Client {
    constructor(config) {
      super({ ...config, connectionTimeoutMillis: 5_000 });
    }
  }
  const pool = new pg.Pool({
    Client,
    connectionString: connectionAddress(url),
    max,
    // Opening a connection to PlanetScale (TLS) takes about 80 ms, so connections stay open between requests instead
    // of closing after pg's default 10 s; the budget above counts every connection a pool may hold anyway.
    idleTimeoutMillis: 5 * 60_000,
    // A connection that went quiet (a network path dropped it) is noticed instead of hanging a request.
    keepAlive: true,
    keepAliveInitialDelayMillis: 30_000,
    // A connection keeps its prepared statements; replacing it now and then bounds them. PlanetScale asks for a
    // connection lifetime of 24 hours or less.
    maxUses: 10_000,
    maxLifetimeSeconds: 60 * 60,
    // How long a request waits for one of the pool's connections before it fails ("timeout exceeded when trying to
    // connect", not retried). Requests take a connection for tens of milliseconds, so 10 s means the pool is stuck.
    connectionTimeoutMillis: poolWaitMs,
    // Dates and times in UTC, as SQLite has them, from the connection's start (sessionSettings for PGlite).
    options: '-c TimeZone=UTC',
    types: { getTypeParser: (id, format) => (format === 'text' || format === undefined) && parsers[id] ? parsers[id] : pg.types.getTypeParser(id, format) },
  });
  pool.on('error', error => log.error('An idle database connection failed: ' + error.message));
  // A connection that fails while lent out (a database restart or failover ends every connection) reports it to the
  // query running on it, and pg also emits 'error' on the connection: with no listener that would end the process.
  // The pool drops the connection when it comes back.
  let lentFailureAt = -Infinity;
  const lent = new WeakSet();
  pool.on('acquire', client => lent.add(client));
  pool.on('release', (error, client) => lent.delete(client));
  pool.on('connect', client => client.on('error', error => {
    // An idle connection's failure is logged by the pool's 'error' listener above.
    if (!lent.has(client) || Date.now() - lentFailureAt < 10_000) return;
    lentFailureAt = Date.now();
    log.warn('A database connection failed while in use: ' + error.message);
  }));
  retryConnect(pool, { log });
  timePool(pool);
  return pool;
}

// Messages between Bettercom processes over Postgres's LISTEN/NOTIFY (see process-events.mjs). notify() sends one
// from a pooled connection; listen() keeps a connection of its own outside the pool, connects again after a
// failure (waiting longer after each, up to 30 s), and calls onReconnect then, since messages sent meanwhile are lost.
/**
 * @param {string} url a postgres:// address
 * @param {any} pool pg's pool for the same database
 * @param {{ log?: any, Client?: any }} [options] Client: pg's, unless a test gives its own
 */
export function pgChannel(url, pool, { log = console, Client = null } = {}) {
  const listeners = new Set();
  return {
    // Through pool.connect(), so a notification sent while the database restarts waits for it (retryConnect).
    async notify(channel, text) {
      const client = await pool.connect();
      try {
        await client.query('SELECT pg_notify($1, $2)', [channel, text]);
      } finally {
        client.release();
      }
    },
    async listen(channel, onMessage, onReconnect = () => {}) {
      const PgClient = Client ?? (await import('pg')).default.Client;
      let client = null;
      let stopped = false;
      let failures = 0;
      let lostAt = 0;
      let retry = null;
      const failed = error => {
        if (stopped || !client) return;
        // A database restart or failover cuts this connection and refuses a new one for a few seconds: that is a
        // warning, and an error only once it has gone on for more than about 15 s (five tries) or is something else.
        if (!failures) lostAt = Date.now();
        const line = `The connection that hears other Bettercom processes failed (${error?.message ?? 'it closed'}); connecting again.`;
        if ((error === null || connectionLost(error)) && failures < 5 && log.warn) log.warn(line);
        else log.error(line);
        const lost = client;
        client = null;
        lost.end().catch(() => {});
        failures++;
        retry = setTimeout(() => void connect(), Math.min(30_000, 250 * 2 ** failures));
        retry.unref?.();
      };
      async function connect() {
        if (stopped) return;
        const next = new PgClient({ connectionString: connectionAddress(url), options: '-c TimeZone=UTC', keepAlive: true,
          keepAliveInitialDelayMillis: 30_000 });
        client = next;
        next.on('notification', message => { if (message.channel === channel) onMessage(message.payload ?? ''); });
        next.on('error', error => { if (client === next) failed(error); });
        next.on('end', () => { if (client === next) failed(null); });
        try {
          await next.connect();
          await next.query(`LISTEN ${channel}`);
        } catch (error) {
          if (client === next) failed(error);
          return;
        }
        if (failures) {
          failures = 0;
          log.info?.(`The connection that hears other Bettercom processes is back after ${((Date.now() - lostAt) / 1000).toFixed(1)} s.`);
          onReconnect();
        }
      }
      if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error('A channel name is letters, digits and underscores.');
      await connect();
      const stop = async () => {
        stopped = true;
        clearTimeout(retry);
        listeners.delete(stop);
        await client?.end().catch(() => {});
      };
      listeners.add(stop);
      return stop;
    },
    close: async () => { await Promise.all([...listeners].map(stop => stop())); },
  };
}

// The same over one PGlite database, for tests. LISTEN runs while no transaction holds the connection.
export function pgliteChannel(pglite, pool) {
  const stops = new Set();
  return {
    async notify(channel, text) {
      const client = await pool.connect();
      try {
        await client.query('SELECT pg_notify($1, $2)', [channel, text]);
      } finally {
        client.release();
      }
    },
    async listen(channel, onMessage) {
      const client = await pool.connect();
      let unlisten;
      try {
        unlisten = await pglite.listen(channel, onMessage);
      } finally {
        client.release();
      }
      const stop = async () => {
        stops.delete(stop);
        await unlisten().catch(() => {});
      };
      stops.add(stop);
      return stop;
    },
    close: async () => { await Promise.all([...stops].map(stop => stop())); },
  };
}
