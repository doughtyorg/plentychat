// Every request's database round trips are counted (cheap: one AsyncLocalStorage lookup per query). A request that
// takes longer than slowRequestMs is logged with its counts, so a slow page in production says whether the time went
// to the database, to waiting for a pool connection or for the process's write lock (postgres-db.mjs), or elsewhere.
// SUPPORT_QUERY_TIMING=1 (set on the rehearsal container) also adds a Server-Timing header to each answer: the round
// trips before its headers went out and their total time. Whatever that setting, on Postgres this also adds up how long
// each request kind and each background job held the database's write lock (lockHeld, lockReport); server.mjs logs the
// sums every 10 minutes.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

export const queryTimingOn = process.env.SUPPORT_QUERY_TIMING === '1';
export const slowRequestMs = 1000;
const current = new AsyncLocalStorage();

// A request's path with ids and the query string left out, so a log line names the kind of request, not whose.
export function requestKind(method, url = '') {
  const path = url.split('?')[0].split('/').map(part => /^\d+$/.test(part) ? ':id'
    : part.length >= 20 || /@|%40/i.test(part) ? ':token' : part).join('/');
  return method + ' ' + path.slice(0, 120);
}

/**
 * Answers a request with `handle`, counting its database round trips. Logs the request when it takes longer than
 * slowRequestMs; with SUPPORT_QUERY_TIMING=1 the counts also go into a Server-Timing header.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {() => any} handle
 * @param {{ warn(message: string): void }} [log]
 */
export function timeRequest(req, res, handle, log = console) {
  const started = performance.now();
  const tally = { count: 0, ms: 0, poolWaits: 0, poolMs: 0, lockWaits: 0, lockMs: 0, label: requestKind(req.method, req.url) };
  let headersAt = null;
  let streaming = false;
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (!this.headersSent) {
      headersAt ??= performance.now();
      // A stream of server-sent events stays open for as long as the page does: not a slow answer.
      const given = args.findLast(arg => arg && typeof arg === 'object');
      const type = String(this.getHeader('content-type') ?? (given && Object.entries(given)
        .find(([name]) => name.toLowerCase() === 'content-type')?.[1]) ?? '');
      streaming = type.startsWith('text/event-stream');
      if (queryTimingOn) this.setHeader('Server-Timing', `db;desc="${tally.count} queries";dur=${tally.ms.toFixed(1)}`);
    }
    return writeHead.apply(this, args);
  };
  res.once('close', () => {
    const took = performance.now() - started;
    if (took < slowRequestMs || streaming) return;
    const ms = value => Math.round(value).toLocaleString('en-US') + ' ms';
    log.warn(`Slow request: ${requestKind(req.method, req.url)} answered ${res.writableEnded ? res.statusCode : 'nothing (closed)'} ` +
      `in ${ms(took)}` + (headersAt === null ? '' : `, headers after ${ms(headersAt - started)}`) +
      `; ${tally.count} queries with ${ms(tally.ms)} waiting for the database` +
      (tally.poolWaits ? `, ${ms(tally.poolMs)} waiting for ${tally.poolWaits} pool connection${tally.poolWaits === 1 ? '' : 's'}` : '') +
      (tally.lockWaits ? `, ${ms(tally.lockMs)} waiting for the write lock ${tally.lockWaits === 1 ? 'once' : tally.lockWaits + ' times'}` : '') +
      (tally.heldMs >= 1 ? `, holding the database's write lock for ${ms(tally.heldMs)}` : '') + '.');
  });
  return current.run(tally, handle);
}

/**
 * Runs one round of background work (server.mjs's backgroundWork) under `name`, so the time it holds the database's
 * write lock is counted under that name (lockReport). Timers and callbacks it starts count under it too.
 * @template T
 * @param {string} name
 * @param {() => T} run
 * @returns {T}
 */
export function timeBackground(name, run) {
  return current.run({ count: 0, ms: 0, poolWaits: 0, poolMs: 0, lockWaits: 0, lockMs: 0, label: name }, run);
}

// How long writes held the database's write lock (postgres-db.mjs calls lockHeld when a write transaction, or a write
// outside one, ends), by the request kind or background job they belong to. On Postgres the lock is one for every
// process, so each hold here made every other write in every process wait. lockReport() sums them up and starts over.
export const longLockHoldMs = 100;
const holds = new Map();
let heldSince = Date.now();

/** @param {number} ms */
export function lockHeld(ms) {
  const tally = current.getStore();
  if (tally) tally.heldMs = (tally.heldMs ?? 0) + ms;
  let label = tally?.label ?? 'other';
  // Request kinds are bounded (ids and tokens are left out), but a flood of unusual paths mustn't grow this without end.
  if (!holds.has(label) && holds.size >= 300) label = 'other';
  let entry = holds.get(label);
  if (!entry) holds.set(label, entry = { count: 0, ms: 0, longest: 0, long: 0 });
  entry.count++;
  entry.ms += ms;
  entry.longest = Math.max(entry.longest, ms);
  if (ms > longLockHoldMs) entry.long++;
}

/**
 * One line on the write lock since the last report (or start), the paths that held it longest first, or null when
 * nothing held it. Starts the count over.
 * @param {number} [top]
 */
export function lockReport(top = 12) {
  const minutes = Math.max(1, Math.round((Date.now() - heldSince) / 60_000));
  heldSince = Date.now();
  if (!holds.size) return null;
  const entries = [...holds].sort((a, b) => b[1].ms - a[1].ms);
  holds.clear();
  const ms = value => Math.round(value).toLocaleString('en-US') + ' ms';
  const total = entries.reduce((sum, [, entry]) => ({ count: sum.count + entry.count, ms: sum.ms + entry.ms,
    long: sum.long + entry.long, longest: Math.max(sum.longest, entry.longest) }), { count: 0, ms: 0, long: 0, longest: 0 });
  const paths = entries.slice(0, top).map(([label, entry]) => `${label} ${entry.count.toLocaleString('en-US')}× ` +
    `${ms(entry.ms)} (longest ${ms(entry.longest)}${entry.long ? `, ${entry.long} over ${longLockHoldMs} ms` : ''})`);
  return `Write lock, last ${minutes} min: held ${total.count.toLocaleString('en-US')} times for ${ms(total.ms)} in all, ` +
    `longest ${ms(total.longest)}, ${total.long} over ${longLockHoldMs} ms. By path: ${paths.join('; ')}` +
    (entries.length > top ? `; ${entries.length - top} more.` : '.');
}

// Counts the time a request waits for the process's write lock (every write transaction on Postgres takes it, so a
// long transaction anywhere in the process holds up the others).
/**
 * @template T
 * @param {Promise<T>} waiting
 * @returns {Promise<T>}
 */
export async function timedLockWait(waiting) {
  const tally = current.getStore();
  if (!tally) return waiting;
  const started = performance.now();
  try {
    return await waiting;
  } finally {
    const waited = performance.now() - started;
    if (waited >= 1) {
      tally.lockWaits++;
      tally.lockMs += waited;
    }
  }
}

// Counts one round trip of the request this call belongs to. The time is how long the request had at least one query
// in flight, so queries run at the same time (db.together) count once.
export function timed(work) {
  const tally = current.getStore();
  if (!tally) return work();
  const started = performance.now();
  const value = work();
  tally.count++;
  if (typeof value?.then !== 'function') return value;
  if (!tally.active) tally.since = started;
  tally.active = (tally.active ?? 0) + 1;
  return value.finally(() => {
    if (--tally.active === 0) tally.ms += performance.now() - tally.since;
  });
}

// Counts every query of a pg pool's connections, and the time a request waits for a connection.
export function timePool(pool) {
  const connect = pool.connect;
  pool.connect = function (...args) {
    const tally = current.getStore();
    if (!tally || args.length) return connect.apply(this, args);
    const started = performance.now();
    return connect.apply(this, args).finally(() => {
      const waited = performance.now() - started;
      if (waited >= 1) {
        tally.poolWaits++;
        tally.poolMs += waited;
      }
    });
  };
  pool.on('connect', client => {
    const query = client.query;
    client.query = function (...args) {
      return timed(() => query.apply(this, args));
    };
  });
}
