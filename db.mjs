// The app's database interface. Every query returns a promise, so the same code can run on SQLite (node:sqlite,
// synchronous underneath) and on Postgres, where each query is a network round trip.
//
//   const find = db.prepare('SELECT name FROM users WHERE id = ?');   // cheap: prepare once, when a module opens
//   const row = await find.get(id);        // get: the first row or undefined; all: every row; run: { changes }
//   await db.transaction(async () => {     // a write transaction; a transaction inside one becomes a savepoint
//     await insert.run(...);
//   });
//
// Transactions. A transaction holds one connection for its whole life, and only its own work runs on it: which
// transaction a query belongs to follows the async call chain (AsyncLocalStorage), so code inside a transaction
// needs no handle passed down, and another request's query never lands inside someone else's open transaction.
// SQLite has one connection, so a transaction holds it and other queries wait until it commits; on Postgres a
// transaction takes its own pooled connection and other queries carry on beside it. Transactions take the write
// lock when they begin (SQLite's BEGIN IMMEDIATE), so they run one at a time, as they always have here.
//
// Inside a transaction, queries run one at a time in the order they were called, and a nested transaction (a
// savepoint, as SAVEPOINT nested_write gave before) has the connection to itself until it ends: its parent's other
// queries wait for it. Await every query: a transaction commits once its body has returned and the queries it had
// started have finished, and a query called after that runs on its own, outside the transaction.
//
// Don't wait for anything but the database inside a transaction (no HTTP calls, timers or file reads): on SQLite
// every other request waits for it to end.
//
// A failed query ends the transaction on Postgres: every later query in it fails, and so does its commit. (SQLite
// fails only that statement.) Code that catches a query's error and carries on runs the work that may fail through
// db.attempt, which inside a transaction puts it in a savepoint on Postgres, undoing just that work when it fails:
//   try { await db.attempt(async () => importOne(item)); } catch (error) { skipped.push(error.message); }
// On Postgres, and on SQLite under tests, a transaction that carries on after a failed query throws, saying so.
//
// Under `node --test` (or SUPPORT_DB_STRICT=1) a query's promise throws when it is read without `await`, and any
// promise throws when it is sent as JSON or used as text.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

export const strictDefault = (env = process.env) => env.SUPPORT_DB_STRICT === '1' ||
  (env.SUPPORT_DB_STRICT !== '0' && env.NODE_TEST_CONTEXT !== undefined);

// A first-in, first-out lock. `tryAcquire` takes it only if it's free, without waiting.
class Lock {
  held = false;
  #queue = [];
  tryAcquire() {
    if (this.held) return false;
    this.held = true;
    return true;
  }
  acquire() {
    if (this.tryAcquire()) return null;
    return new Promise(resolve => this.#queue.push(resolve));
  }
  release() {
    const next = this.#queue.shift();
    if (next) next();
    else this.held = false;
  }
  get waiting() {
    return this.#queue.length;
  }
}

// One open transaction or savepoint. `lock` is held while one of its queries runs, and for the whole life of a
// nested transaction inside it.
class Frame {
  constructor(connection, parent) {
    this.connection = connection;
    this.parent = parent;
    this.lock = new Lock();
    this.open = true;
    this.readOnly = false;
    // The first query of this frame that failed, if one did.
    this.failed = null;
  }
}

// An error the database returned for a statement it ran (node:sqlite's, or Postgres's SQLSTATE), as opposed to one
// raised before the statement reached it, which ends no transaction.
const fromDatabase = error => error?.code === 'ERR_SQLITE_ERROR' || /^[0-9A-Z]{5}$/.test(error?.code ?? '');

function carriedOn(error) {
  return new Error('A query failed inside this transaction and the transaction carried on: ' + error.message +
    '. Postgres ends a transaction at its first failed query: run the work whose error is caught through ' +
    'db.attempt(), a savepoint.', { cause: error });
}

const promiseKeys = new Set(['then', 'catch', 'finally', Symbol.toStringTag]);
/**
 * In strict mode a query's promise throws when it's used as if it were the result (a property read, a string, JSON).
 * @template T
 * @param {Promise<T>} promise
 * @returns {Promise<T>}
 */
function guardPromise(promise) {
  return new Proxy(promise, {
    get(target, key) {
      if (!promiseKeys.has(key)) {
        throw new TypeError(`A database result was used without await (it read ${String(key)} from the promise).`);
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

// Strict mode also catches a promise from any async function (not only a query) used as a value: sent as JSON,
// added to a string or compared as a number. Calls through untyped parameters hide these from check:async.
function guardAllPromises() {
  if (Object.hasOwn(Promise.prototype, 'toJSON')) return;
  const misuse = what => function () { throw new TypeError(`A promise was ${what}: a missing await.`); };
  Reflect.defineProperty(Promise.prototype, 'toJSON', { value: misuse('serialized as JSON'), configurable: true });
  Reflect.defineProperty(Promise.prototype, Symbol.toPrimitive, { value: misuse('used as text or a number'), configurable: true });
}

// `driver` adapts one database engine; see sqliteDriver below.
export function openDatabase(driver, { strict = strictDefault(), log = console, slowTransactionMs = 2_000 } = {}) {
  if (strict) guardAllPromises();
  const context = new AsyncLocalStorage();
  const rootLock = new Lock();
  const root = driver.single ? new Frame(driver.connection, null) : null;
  if (root) root.lock = rootLock;
  // The transaction this async call chain belongs to. Work started inside a transaction can outlive it (a timer, a
  // background job it scheduled): it then belongs to the nearest transaction still open around it, or to none.
  function currentFrame() {
    let frame = context.getStore();
    while (frame && !frame.open) frame = frame.parent;
    return frame ?? null;
  }

  const settled = promise => strict ? guardPromise(promise) : promise;
  // Whether a transaction that carries on after a failed query throws (see the top of this file).
  const checksFailures = strict || driver.dialect === 'postgres';

  // Runs `work(connection)` on `frame`'s connection once nothing else of that frame is running.
  function onFrame(frame, work) {
    // The root frame is a single connection outside any transaction, where a failed query ends nothing.
    if (frame !== root) work = tracking(frame, work);
    if (driver.sync && frame.lock.tryAcquire()) {
      // SQLite: the query runs now, as it did before, and the promise only carries its result.
      try {
        return settled(Promise.resolve(work(frame.connection)));
      } catch (error) {
        return settled(Promise.reject(error));
      } finally {
        frame.lock.release();
      }
    }
    return settled((async () => {
      await frame.lock.acquire();
      try {
        return await work(frame.connection);
      } finally {
        frame.lock.release();
      }
    })());
  }

  // `work` that remembers the frame's first failed query and, after one, refuses to run (see the top of this file).
  // It stays synchronous when `work` is (SQLite).
  function tracking(frame, work) {
    const failed = error => {
      if (fromDatabase(error)) frame.failed ??= error;
      throw error;
    };
    return connection => {
      if (frame.failed && checksFailures) throw carriedOn(frame.failed);
      let value;
      try {
        value = work(connection);
      } catch (error) {
        failed(error);
      }
      return value instanceof Promise ? value.catch(failed) : value;
    };
  }

  // A statement's work carries its prepared statement as work.handle, which tells a pooled driver whether the query
  // writes (none: it may).
  function execute(work) {
    const frame = currentFrame();
    if (frame) return onFrame(frame, work);
    if (root) return onFrame(root, work);
    return settled(Promise.resolve(driver.pooled(work)));
  }

  // How many statements have run (tests check how many queries a page needs).
  let statementsRun = 0;
  const statementWork = (handle, mode, params) => {
    statementsRun += 1;
    return Object.assign(connection => driver.query(connection, handle, mode, params), { handle });
  };

  class Statement {
    #handle;
    constructor(sql) {
      this.source = sql;
      this.#handle = driver.prepare(sql);
    }
    /** The first row, or undefined. @returns {Promise<any>} */
    get(...params) {
      return execute(statementWork(this.#handle, 'get', params));
    }
    /** Every row. @returns {Promise<any[]>} */
    all(...params) {
      return execute(statementWork(this.#handle, 'all', params));
    }
    /** @returns {Promise<{ changes: number | bigint, lastInsertRowid: number | bigint }>} */
    run(...params) {
      return execute(statementWork(this.#handle, 'run', params));
    }
  }

  // One-off queries share a small cache of prepared statements.
  const cache = new Map();
  function cached(sql) {
    let statement = cache.get(sql);
    if (!statement) {
      statement = new Statement(sql);
      if (cache.size >= 200) cache.delete(cache.keys().next().value);
      cache.set(sql, statement);
    }
    return statement;
  }

  // Ends a frame: a query called from now on doesn't belong to it, and the ones still running or queued go first.
  function finish(frame) {
    frame.open = false;
    return frame.lock.acquire();
  }

  async function savepoint(parent, write) {
    await parent.lock.acquire();
    const frame = new Frame(parent.connection, parent);
    try {
      await driver.exec(frame.connection, 'SAVEPOINT nested_write');
      let finished = false;
      try {
        const value = await context.run(frame, write);
        finished = true;
        await finish(frame);
        if (frame.failed && checksFailures) throw carriedOn(frame.failed);
        await driver.exec(frame.connection, 'RELEASE nested_write');
        return value;
      } catch (error) {
        if (!finished) await finish(frame);
        await driver.exec(frame.connection, 'ROLLBACK TO nested_write');
        await driver.exec(frame.connection, 'RELEASE nested_write');
        throw error;
      }
    } finally {
      frame.open = false;
      parent.lock.release();
    }
  }

  // A failed rollback mustn't hide the error that caused it; the driver decides whether the connection can be reused.
  async function rollbackQuietly(connection) {
    try {
      await driver.rollback(connection);
    } catch (error) {
      log.error('A database rollback failed: ' + error.message);
    }
  }
  // How many write transactions this database has begun (tests check that a read-only path begins none).
  let writeTransactions = 0;

  // A read transaction: every query in `read` sees the same commit. Inside a transaction it runs in that one.
  async function snapshot(read) {
    const parent = currentFrame();
    if (parent) return read();
    let connection;
    if (root) {
      await rootLock.acquire();
      connection = root.connection;
    } else {
      connection = await driver.connect();
    }
    const frame = new Frame(connection, null);
    frame.readOnly = true;
    try {
      await driver.beginRead(connection);
      let value;
      try {
        value = await context.run(frame, read);
      } finally {
        await finish(frame);
        try {
          await driver.commit(connection);
        } catch (error) {
          await rollbackQuietly(connection);
          throw error;
        }
      }
      return value;
    } finally {
      frame.open = false;
      if (root) rootLock.release();
      else driver.release(connection);
    }
  }

  async function transaction(write) {
    const parent = currentFrame();
    if (parent) return savepoint(parent, write);
    writeTransactions += 1;
    let connection;
    // A pooled driver can begin the write transaction as it lends the connection, so writers waiting for their turn
    // don't hold connections that reads need.
    const begun = !root && Boolean(driver.connectWrite);
    if (root) {
      await rootLock.acquire();
      connection = root.connection;
    } else {
      connection = begun ? await driver.connectWrite() : await driver.connect();
    }
    const started = performance.now();
    const frame = new Frame(connection, null);
    try {
      if (!begun) await driver.begin(connection);
      let value;
      try {
        value = await context.run(frame, write);
      } catch (error) {
        await finish(frame);
        await rollbackQuietly(connection);
        throw error;
      }
      await finish(frame);
      if (frame.failed && checksFailures) {
        // Postgres would answer COMMIT with a rollback and no error.
        await rollbackQuietly(connection);
        throw carriedOn(frame.failed);
      }
      try {
        await driver.commit(connection);
      } catch (error) {
        // A failed COMMIT can leave the transaction open (SQLite keeps it open when the commit is busy).
        await rollbackQuietly(connection);
        throw error;
      }
      return value;
    } finally {
      frame.open = false;
      const waited = root ? rootLock.waiting : 0;
      if (root) rootLock.release();
      else driver.release(connection);
      const took = performance.now() - started;
      if (took > slowTransactionMs) {
        log.warn(`A database transaction stayed open ${Math.round(took)} ms` + (waited ? `; ${waited} queries waited for it.` : '.'));
      }
    }
  }

  // See the top of this file. Production SQLite keeps what `work` wrote before it failed, as it always has; under
  // tests SQLite uses the savepoint too, so they see what Postgres does. `undone` runs when the savepoint undid it.
  async function attempt(work, undone = null) {
    if (!currentFrame() || !checksFailures) return work();
    try {
      return await transaction(work);
    } catch (error) {
      undone?.();
      throw error;
    }
  }

  // See `together` below.
  async function together(reads) {
    const entries = Object.entries(reads);
    const values = [];
    if (driver.single || currentFrame()) {
      for (const [, read] of entries) values.push(await read());
    } else {
      // Every read ends (or fails) before this does, so none is still running once it has answered.
      const outcomes = await Promise.allSettled(entries.map(async ([, read]) => read()));
      const failed = outcomes.find(outcome => outcome.status === 'rejected');
      if (failed) throw failed.reason;
      for (const outcome of outcomes) values.push(/** @type {PromiseFulfilledResult<any>} */ (outcome).value);
    }
    return Object.fromEntries(entries.map(([key], at) => [key, values[at]]));
  }

  const database = {
    dialect: driver.dialect,
    /** @param {string} sql */
    prepare: sql => new Statement(sql),
    /** @param {string} sql */
    get: (sql, ...params) => cached(sql).get(...params),
    /** @param {string} sql */
    all: (sql, ...params) => cached(sql).all(...params),
    /** @param {string} sql */
    run: (sql, ...params) => cached(sql).run(...params),
    /** @param {string} sql @returns {Promise<void>} */
    exec: sql => execute(connection => driver.exec(connection, sql)),
    /**
     * Runs `write` in a write transaction (a savepoint inside one) and resolves to what it returns.
     * @template T
     * @param {() => Promise<T> | T} write
     * @returns {Promise<T>}
     */
    transaction,
    /**
     * Runs `read` with a consistent view (one commit for all its queries) and resolves to what it returns.
     * @template T
     * @param {() => Promise<T> | T} read
     * @returns {Promise<T>}
     */
    snapshot,
    /**
     * Runs `work` so that a failed query in it can be caught and the transaction around it carry on. `undone` runs
     * when `work` failed and its writes were undone (in a savepoint), to undo what it changed outside the database.
     * @template T
     * @param {() => Promise<T> | T} work
     * @param {(() => void) | null} [undone]
     * @returns {Promise<T>}
     */
    attempt,
    /**
     * Runs independent reads, given as named functions, and resolves to their results under the same names. On
     * Postgres outside a transaction they run at the same time, each query on a connection of the pool, so a page of
     * many small lookups waits for a few round trips instead of one per query. On SQLite, and inside a transaction
     * (one connection), they run one after another in the order given, as awaiting each in turn does. Only for work
     * that writes nothing and doesn't depend on another entry's result.
     * @template {Record<string, () => any>} T
     * @param {T} reads
     * @returns {Promise<{ [K in keyof T]: Awaited<ReturnType<T[K]>> }>}
     */
    together,
    /**
     * Adds a JavaScript function SQL can call (SQLite only; on Postgres these are SQL functions in the schema).
     * @param {string} name @param {{ deterministic?: boolean }} options @param {(...args: any[]) => any} fn
     */
    function: (name, options, fn) => driver.addFunction?.(name, options, fn),
    // True inside a transaction (or savepoint) of this database.
    get inTransaction() {
      return Boolean(currentFrame());
    },
    get writeTransactions() {
      return writeTransactions;
    },
    get statementsRun() {
      return statementsRun;
    },
    // True inside a write transaction, which on Postgres holds the database's write lock (not inside a snapshot).
    get inWriteTransaction() {
      const frame = currentFrame();
      return Boolean(frame) && !frame.readOnly;
    },
    close: () => driver.close(),
  };

  return database;
}

// node:sqlite underneath: one connection, and every query finishes before it returns.
export function sqliteDriver(connection) {
  return {
    dialect: 'sqlite',
    single: true,
    sync: true,
    connection,
    prepare: sql => connection.prepare(sql),
    addFunction: (name, options, fn) => connection.function(name, options, fn),
    query: (_connection, statement, mode, params) => statement[mode](...params),
    exec: (_connection, sql) => {
      connection.exec(sql);
    },
    begin: () => connection.exec('BEGIN IMMEDIATE'),
    beginRead: () => connection.exec('BEGIN'),
    commit: () => connection.exec('COMMIT'),
    rollback: () => {
      if (connection.isTransaction) connection.exec('ROLLBACK');
    },
    close: () => connection.close(),
  };
}

export const openSqliteDatabase = (connection, options) => openDatabase(sqliteDriver(connection), options);

/** @typedef {ReturnType<typeof openDatabase>} Database */
