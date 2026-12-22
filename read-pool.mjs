// Runs slow read-only queries outside the server's thread, so one heavy search or report can't stop every other
// request (Messenger, the inbox, sign-ins) while it runs. node:sqlite is synchronous: a query on the server's own
// connection blocks its event loop until it finishes.
//
// Each read process (read-process.mjs) has its own read-only connection; SQLite's write-ahead log lets it read
// while the server keeps writing. They are processes rather than worker threads because a query can only be
// stopped by ending its process: node:sqlite has no interrupt, and worker.terminate() waits for the statement.
import { fork } from 'node:child_process';
import { setPriority } from 'node:os';
import { fileURLToPath } from 'node:url';
import { StatementSync } from 'node:sqlite';

const processPath = fileURLToPath(new URL('./read-process.mjs', import.meta.url));
const failure = (status, message) => Object.assign(new Error(message), { status });
// Read processes end with the server, however it stops (they also stop on their own once it's gone).
const livePools = new Set();
process.on('exit', () => {
  for (const kill of livePools) kill();
});

// SUPPORT_READ_PROCESSES (default 1; 0 runs every query on the server's thread) and SUPPORT_READ_TIME_LIMIT_MS
// (default 30 s, from when a query starts running until it answers; the wait in the queue has its own limit).
export function readPoolOptions(env = process.env) {
  const number = (name, fallback, min, max) => {
    if (env[name] === undefined || env[name] === '') return fallback;
    const parsed = Number(env[name]);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) throw new Error(`Set ${name} to a whole number from ${min} to ${max}.`);
    return parsed;
  };
  return {
    processes: number('SUPPORT_READ_PROCESSES', 1, 0, 8),
    timeLimitMs: number('SUPPORT_READ_TIME_LIMIT_MS', 30_000, 1_000, 600_000),
  };
}

// The same interface on the server's own connection (`db` from db.mjs), for in-memory databases and when the pool
// is off. Its queries wait their turn like any other, so they never see another request's unfinished transaction.
/**
 * @param {import('./db.mjs').Database} db
 */
export function mainThreadReads(db) {
  return {
    pooled: false,
    get: (sql, args = []) => db.get(sqlSource(sql), ...args),
    // On Postgres a read given `limitMs` is cancelled by Postgres at that limit, answering 503 as a read process does.
    all: (sql, args = [], { limitMs } = {}) => db.dialect === 'postgres' && limitMs != null
      ? limitedRead(db, sqlSource(sql), args, limitMs) : db.all(sqlSource(sql), ...args),
    // One read transaction, so every step sees the same commit.
    batch: steps => db.snapshot(async () => Promise.all(steps.map(([mode, sql, args = []]) =>
      mode === 'get' ? db.get(sqlSource(sql), ...args) : db.all(sqlSource(sql), ...args)))),
    stats: () => ({ processes: 0 }),
    close() {},
  };
}

// One read in its own read transaction with Postgres's statement_timeout, reset afterwards in case the read ran
// inside a caller's transaction. Postgres cancels the statement (57014) at the limit.
async function limitedRead(db, sql, args, limitMs) {
  return db.snapshot(async () => {
    await db.exec(`SET LOCAL statement_timeout = ${Math.max(1, Math.ceil(limitMs))}`);
    let rows;
    try {
      rows = await db.all(sql, ...args);
    } catch (error) {
      if (error?.code !== '57014') throw error;
      const seconds = Math.max(1, Math.round(limitMs / 1000));
      console.warn(`A read query was stopped after ${(limitMs / 1000).toFixed(0)}s: ${sql.replace(/\s+/g, ' ').slice(0, 300)}`);
      throw failure(503, `This took longer than ${seconds} second${seconds === 1 ? '' : 's'}, so Bettercom ` +
        'stopped it. Narrow it down and try again.');
    }
    await db.exec('SET LOCAL statement_timeout TO DEFAULT');
    return rows;
  });
}

// A query is its SQL, a node:sqlite statement, or a statement from db.mjs.
const sqlSource = sql => sql instanceof StatementSync ? sql.sourceSQL : typeof sql === 'string' ? sql : sql.source;

// `gate` comes from cloudflare-sqlite.mjs: a running read holds the write-ahead log, so the gate postpones the
// checkpoint until it lets go, holds new reads back when the checkpoint has waited too long, and stops a running
// read once the log it holds back grows too large.
//
// A read waits in the queue for at most `queueWaitMs`, then runs for at most `timeLimitMs`. Background reads (a
// screen refreshing itself) queue behind reads someone asked for, and a read identical to one still queued shares
// its answer instead of running again.
/**
 * @param {{ gate: ReturnType<typeof import('./cloudflare-sqlite.mjs').restoreCloudflareSqlite>['readerGate'] }} options0
 */
export function createReadPool({ filename, processes = 1, timeLimitMs = 30_000, queueWaitMs = 20_000, queueLimit = 40,
  gate = null, priority = 10, restartDelayMs = 250, log = console, script = processPath } = {}) {
  const queue = [];
  const workers = Array.from({ length: processes }, (_, index) => ({
    index, child: null, ready: false, job: null, release: null, stopping: false, failures: 0, retryAt: 0,
  }));
  let closed = false;
  let nextId = 1;
  let completed = 0;
  let stopped = 0;
  let restartTimer = null;
  const stopSettled = gate?.onSettled(() => pump()) ?? (() => {});
  const stopCrowded = gate?.onCrowded?.(() => {
    for (const worker of workers) {
      if (!worker.job) continue;
      log.warn('A read query was stopped so the database could save a large batch of changes: ' + describe(worker.job));
      cancel(worker.job, failure(503, 'Bettercom stopped this search to save a large batch of changes. Try again in a moment.'));
    }
  }) ?? (() => {});
  const killAll = () => {
    for (const worker of workers) worker.child?.kill('SIGKILL');
  };
  livePools.add(killAll);

  function describe(job) {
    return job.source.replace(/\s+/g, ' ').slice(0, 160);
  }

  function spawnWorker(worker) {
    const child = fork(script, [filename], {
      serialization: 'advanced', execArgv: ['--max-old-space-size=256', '--disable-warning=ExperimentalWarning'],
      // It needs no secrets; TZ keeps any date arithmetic the same as the server's.
      env: process.env.TZ ? { TZ: process.env.TZ } : {}, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    worker.child = child;
    worker.ready = false;
    worker.stopping = false;
    // The server's own requests come first when the CPU is short (Linux applies it to the whole process).
    try { setPriority(child.pid, priority); } catch {}
    child.unref();
    child.channel?.unref();
    child.on('message', message => {
      if (worker.child !== child) return;
      if (message?.ready) {
        worker.ready = true;
        return pump();
      }
      // A process being stopped answers nothing more: its job was settled already, and it takes no new one.
      const job = worker.job;
      if (!job || message?.id !== job.id) return;
      worker.job = null;
      worker.failures = 0;
      letGo(worker);
      completed++;
      if (message.error) settle(job, Object.assign(new Error(message.error.message), message.error));
      else settle(job, null, message.result);
      pump();
    });
    const gone = () => {
      if (worker.child !== child) return;
      const expected = worker.stopping;
      worker.child = null;
      worker.ready = false;
      worker.stopping = false;
      const job = worker.job;
      worker.job = null;
      // The process is gone, and with it its hold on the write-ahead log.
      letGo(worker);
      // One that keeps crashing is restarted less and less often, up to every 30 s.
      if (!expected) {
        worker.failures++;
        worker.retryAt = Date.now() + Math.min(30_000, restartDelayMs * 2 ** (worker.failures - 1));
      }
      if (job) settle(job, failure(503, 'The search stopped unexpectedly. Try again.'));
      pump();
    };
    child.once('exit', gone);
    child.once('error', error => {
      log.error('A read process failed:', error.message);
      gone();
    });
  }

  function letGo(worker) {
    worker.child?.channel?.unref();
    const release = worker.release;
    worker.release = null;
    release?.();
  }

  // Stops a running read's process. It keeps its hold on the log until it has exited, and gets no new job.
  function stopWorker(worker) {
    stopped++;
    worker.job = null;
    worker.stopping = true;
    worker.child?.kill('SIGKILL');
  }

  function pump() {
    if (closed) return;
    for (const worker of workers) {
      if (!queue.length) return;
      if (worker.job || worker.stopping) continue;
      // A checkpoint that has waited long gets its turn before new reads, unless nothing is reading at all.
      if (gate?.waiting() && workers.some(other => other.job)) return;
      if (!worker.child) {
        const wait = worker.retryAt - Date.now();
        if (wait > 0) {
          restartTimer ??= setTimeout(() => {
            restartTimer = null;
            pump();
          }, wait);
          continue;
        }
        spawnWorker(worker);
        continue;
      }
      if (!worker.ready) continue;
      const job = queue.shift();
      clearTimeout(job.timer);
      worker.job = job;
      job.worker = worker;
      worker.release = gate?.hold() ?? null;
      worker.child.channel?.ref();
      // The time limit counts from here: waiting behind other reads doesn't use it up.
      job.timer = setTimeout(() => {
        log.warn(`A read query was stopped after ${(job.limitMs / 1000).toFixed(0)}s: ${describe(job)}`);
        const seconds = Math.max(1, Math.round(job.limitMs / 1000));
        cancel(job, failure(503, `This took longer than ${seconds} second${seconds === 1 ? '' : 's'}, so Bettercom ` +
          'stopped it. Narrow it down and try again.'));
      }, job.limitMs);
      worker.child.send({ id: job.id, mode: job.mode, sql: job.sql, args: job.args, steps: job.steps });
    }
  }

  function settle(job, error, result) {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    for (const caller of job.callers) {
      caller.signal?.removeEventListener('abort', caller.onAbort);
      if (error) caller.reject(error);
      else caller.resolve(result);
    }
    job.callers.clear();
  }

  // Ends a job early: a queued one leaves the queue; a running one stops its process.
  function cancel(job, error) {
    if (job.done) return;
    settle(job, error);
    if (job.worker) {
      if (job.worker.job === job) stopWorker(job.worker);
    } else {
      queue.splice(queue.indexOf(job), 1);
    }
  }

  // Puts a job after every read someone asked for, or (a background one) at the end.
  function enqueue(job) {
    const at = job.background ? -1 : queue.findIndex(other => other.background);
    if (at === -1) queue.push(job);
    else queue.splice(at, 0, job);
  }

  function run(request, { signal, limitMs = timeLimitMs, background = false } = {}) {
    if (closed) return Promise.reject(failure(503, 'Bettercom is restarting. Try again in a moment.'));
    if (signal?.aborted) return Promise.reject(signal.reason);
    let key = null;
    try { key = JSON.stringify([request.mode, request.sql, request.args, request.steps, limitMs]); } catch {}
    return new Promise((resolve, reject) => {
      const caller = { resolve, reject, signal };
      let job = key && queue.find(other => other.key === key);
      if (job) {
        // Someone asked for what a queued background read will answer: it moves up with them.
        if (job.background && !background) {
          queue.splice(queue.indexOf(job), 1);
          job.background = false;
          enqueue(job);
        }
      } else {
        if (queue.length >= queueLimit) {
          // A full queue turns away a background read before one someone asked for.
          const last = queue.at(-1);
          if (background || !last.background) {
            reject(failure(503, 'Bettercom is busy with other searches. Try again in a moment.'));
            return;
          }
          cancel(last, failure(503, 'Bettercom is busy with other searches. Try again in a moment.'));
        }
        job = { id: nextId++, ...request, key, limitMs, background, callers: new Set(), worker: null, done: false };
        job.timer = setTimeout(() => {
          log.warn(`A read query waited ${(queueWaitMs / 1000).toFixed(0)}s in the queue, so it was dropped: ${describe(job)}`);
          cancel(job, failure(503, 'Bettercom is busy with other searches. Try again in a moment.'));
        }, queueWaitMs);
        enqueue(job);
      }
      job.callers.add(caller);
      if (signal) {
        // One that nobody waits for any more is dropped from the queue, or stopped if it's running.
        caller.onAbort = () => {
          if (!job.callers.delete(caller)) return;
          reject(signal.reason);
          if (!job.callers.size) cancel(job, signal.reason);
        };
        signal.addEventListener('abort', caller.onAbort, { once: true });
      }
      pump();
    });
  }

  const source = sqlSource;
  return {
    pooled: true,
    get: (sql, args = [], options) => run({ mode: 'get', sql: source(sql), args, source: source(sql) }, options),
    all: (sql, args = [], options) => run({ mode: 'all', sql: source(sql), args, source: source(sql) }, options),
    // Several reads in one read transaction, so they all see the same commit: [[mode, sql, args], ...].
    batch: (steps, options) => run({
      mode: 'batch', steps: steps.map(([mode, sql, args = []]) => ({ mode, sql: source(sql), args })),
      source: steps.map(([, sql]) => source(sql)).join('; '),
    }, options),
    stats: () => ({ processes, running: workers.filter(worker => worker.job).length, queued: queue.length, completed, stopped }),
    close() {
      if (closed) return;
      closed = true;
      stopSettled();
      stopCrowded();
      clearTimeout(restartTimer);
      livePools.delete(killAll);
      for (const job of queue.splice(0)) settle(job, failure(503, 'Bettercom is restarting. Try again in a moment.'));
      for (const worker of workers) {
        if (worker.job) settle(worker.job, failure(503, 'Bettercom is restarting. Try again in a moment.'));
        worker.child?.kill('SIGKILL');
      }
    },
  };
}
