import { closeSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { endianness } from 'node:os';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { sqliteWalTail } from './cloudflare-sqlite-format.mjs';

const helper = new URL('./cloudflare-sqlite-transfer.mjs', import.meta.url);
const readOnlySql = /^\s*(?:SELECT|EXPLAIN)\b/i;

// `commits`: 'sync' (each commit blocks the server until the durable copy has it) or 'async' (the server keeps
// working while commits travel, several at a time; responses and outgoing requests wait for durability instead,
// see durableBarrier below).
export function restoreCloudflareSqlite(filename, endpoint, { commits = 'sync' } = {}) {
  if (!endpoint) return null;
  if (!['sync', 'async', 'async-relaxed'].includes(commits))
    throw new Error("Set SUPPORT_DURABLE_COMMITS to 'sync', 'async' or 'async-relaxed'.");
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw new Error('Cloudflare SQLite storage requires Node.js 24 or later.');
  const url = new URL(endpoint);
  if (filename === ':memory:' || url.protocol !== 'http:' || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash || !['bettercom-state.internal', '127.0.0.1'].includes(url.hostname))
    throw new Error('Cloudflare SQLite requires an ephemeral disk path and the private state endpoint.');

  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  let workerDead = false;
  const worker = new Worker(helper, {
    execArgv: [],
    workerData: { origin: url.origin, filename, signal, port: port2 },
    transferList: [port2],
  });
  worker.unref();
  port1.unref();
  function shutdownWorker() {
    workerDead = true;
    port1.close();
    worker.terminate().catch(() => {});
  }
  worker.on('error', () => {
    workerDead = true;
    Atomics.store(signal, 0, 2);
    Atomics.notify(signal, 0);
  });
  worker.on('exit', () => {
    workerDead = true;
    Atomics.store(signal, 0, 2);
    Atomics.notify(signal, 0);
  });
  if (Atomics.load(signal, 0) === 0) Atomics.wait(signal, 0, 0, 10_000);
  if (Atomics.load(signal, 0) !== 3) {
    shutdownWorker();
    throw new Error('The private SQLite state worker failed to start.');
  }

  // One transfer runs at a time. `startTransfer` hands it to the worker; `finishTransfer` blocks this thread until
  // the worker answers, and `whenTransferred` waits for that answer without blocking it.
  let transferStarted = 0;
  function startTransfer(operation, input, revision) {
    if (workerDead) throw new Error('The private SQLite state worker stopped.');
    Atomics.store(signal, 0, 0);
    transferStarted = Date.now();
    if (input) {
      const payload = input.byteOffset === 0 && input.byteLength === input.buffer.byteLength
        ? new Uint8Array(input.buffer)
        : Uint8Array.prototype.slice.call(input);
      port1.postMessage({ operation, revision: String(revision ?? ''), bytes: payload }, [payload.buffer]);
    } else {
      port1.postMessage({ operation, revision: String(revision ?? ''), bytes: null });
    }
  }
  function finishTransfer(timeout = 30_000) {
    const wait = Atomics.wait(signal, 0, 0, Math.max(1, timeout - (Date.now() - transferStarted)));
    const state = Atomics.load(signal, 0);
    const reply = receiveMessageOnPort(port1)?.message;
    if (state === 2) workerDead = true;
    if (wait === 'timed-out' || state !== 1)
      throw new Error(reply?.error || 'The private SQLite state transfer failed.');
    if (!reply?.ok) throw new Error(reply?.error || 'The private SQLite state transfer failed.');
    return reply.result;
  }
  async function whenTransferred() {
    const { async, value } = Atomics.waitAsync(signal, 0, 0, 30_000);
    if (!async) return Promise.resolve(value);
    // Waiting this way doesn't keep the process alive by itself; the worker does while the transfer runs.
    worker.ref();
    return value.finally(() => worker.unref());
  }
  function transfer(operation, input, revision) {
    startTransfer(operation, input, revision);
    return finishTransfer(operation === 'open' ? 300_000 : 30_000);
  }

  let revision;
  try {
    const started = Date.now();
    const restored = transfer('open');
    revision = restored.revision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('The restored SQLite revision is invalid.');
    // The server can't answer until this returns, so the time is how long a restart keeps it from serving.
    const took = ((Date.now() - started) / 1000).toFixed(1);
    console.log(restored.reused ? `Reusing the local database at revision ${revision} (checked in ${took}s).`
      : `Restored the database at revision ${revision} in ${took}s.`);
  } catch (error) {
    shutdownWorker();
    throw error;
  }

  // Read processes (read-pool.mjs) open the database too. While one is reading, a TRUNCATE checkpoint can't
  // finish, so it waits: each commit still sends its new frames to the durable copy, and the local log is
  // checkpointed once the last reader lets go.
  let readers = 0;
  let readersGone = () => {};
  let checkpointWanted = () => false;
  const settledListeners = new Set();
  const crowdedListeners = new Set();
  const readerGate = {
    hold() {
      readers++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--readers === 0) readersGone();
      };
    },
    // True when a checkpoint has waited long enough that new reads should wait for it instead.
    waiting: () => checkpointWanted(),
    onSettled(listener) {
      settledListeners.add(listener);
      return () => settledListeners.delete(listener);
    },
    // Hears when the log a running read holds back has grown past `walCap`: the read should stop, so the log
    // can't grow without bound (a read's own time limit counts from when it starts, not from this).
    onCrowded(listener) {
      crowdedListeners.add(listener);
      return () => crowdedListeners.delete(listener);
    },
  };
  const walCap = 64 * 1024 * 1024;

  return {
    revision,
    readerGate,
    connect(database) {
      const checkpoint = database.prepare('PRAGMA wal_checkpoint(TRUNCATE)');
      const busyTimeout = database.prepare('PRAGMA busy_timeout').get().timeout;
      const pageSize = database.prepare('PRAGMA page_size').get().page_size;
      const localWal = filename + '-wal';
      const marker = filename + '.durable';
      // Records that the local file holds exactly durable revision `revision`, so a restarted server in this
      // container can reuse it (see reusableLocalCopy). The record goes before a checkpoint writes to the file and
      // comes back once the file matches the durable copy again.
      function forgetLocalCopy() {
        rmSync(marker, { force: true });
      }
      function rememberLocalCopy() {
        // Only an optimization: if the record can't be written, the next start downloads the database.
        try {
          const file = statSync(filename, { bigint: true });
          if (file.size % BigInt(pageSize)) return;
          writeFileSync(marker + '.tmp', JSON.stringify({ revision, size: pageSize,
            count: Number(file.size / BigInt(pageSize)), modified: String(file.mtimeNs), inode: String(file.ino) }),
          { mode: 0o600 });
          renameSync(marker + '.tmp', marker);
        } catch {
          forgetLocalCopy();
        }
      }
      // How far the local log has been sent to the durable copy, while a checkpoint waits for readers.
      let shipped = null;
      let waitingSince = 0;
      // Checkpoints the local log into the file and empties it. A reader still using the log makes the
      // checkpoint busy; that only postpones it, since every committed frame is already durable.
      function clearWal(wait = 0) {
        forgetLocalCopy();
        database.exec('PRAGMA busy_timeout = ' + wait);
        let busy;
        try {
          busy = checkpoint.get().busy;
        } finally {
          database.exec('PRAGMA busy_timeout = ' + busyTimeout);
        }
        if (busy) {
          waitingSince ||= Date.now();
          return false;
        }
        shipped = null;
        waitingSince = 0;
        lastMark = walMark();
        rememberLocalCopy();
        for (const listener of settledListeners) listener();
        return true;
      }
      // The committed frames the durable copy doesn't have yet, or null. Only the log's header and what follows
      // the last frame sent are read, so a log a reader holds back doesn't make every commit slower.
      function unshipped() {
        if ((statSync(localWal, { throwIfNoEntry: false })?.size ?? 0) <= 32) return null;
        const descriptor = openSync(localWal, 'r');
        try {
          return sqliteWalTail((position, length) => {
            const bytes = Buffer.allocUnsafeSlow(length);
            return bytes.subarray(0, readSync(descriptor, bytes, 0, length, position));
          }, shipped);
        } finally {
          closeSync(descriptor);
        }
      }
      // Every 10 minutes with commits, one log line on how long they took to become durable, and how long the server
      // was blocked waiting for them (sync commits block for the whole transfer; async ones only when a backlog grows).
      const timings = {
        waits: [], blockedMs: 0, bytes: 0,
        add(ms, bytes, blocked) {
          this.waits.push(ms);
          this.bytes += bytes;
          if (blocked) this.blockedMs += ms;
        },
        report() {
          if (!this.waits.length) return;
          const sorted = this.waits.sort((a, b) => a - b);
          const at = share => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]);
          console.log(`Durable commits (${commits}) in the last 10 minutes: ${sorted.length} transfers, ` +
            `${Math.round(this.bytes / 1024)} KB, p50 ${at(0.5)} ms, p95 ${at(0.95)} ms, max ${at(1)} ms; ` +
            `the server waited ${(this.blockedMs / 1000).toFixed(1)} s for them.`);
          this.waits = [];
          this.blockedMs = 0;
          this.bytes = 0;
        },
      };
      setInterval(() => timings.report(), 600_000).unref();
      function recordShipped(segment, saved) {
        if (saved.revision !== revision + 1) throw new Error('The SQLite revision acknowledgement does not match.');
        revision = saved.revision;
        shipped = segment.next;
      }
      // Once everything is durable, empties the local log, or leaves that to the last reader.
      function afterShipped() {
        if (!shipped && !waitingSince) return;
        if (readers) {
          waitingSince ||= Date.now();
          forgetLocalCopy();
          if ((statSync(localWal, { throwIfNoEntry: false })?.size ?? 0) > walCap)
            for (const listener of crowdedListeners) listener();
        } else {
          clearWal();
        }
      }
      function flush() {
        if (database.isTransaction) return;
        if (inFlight) settleInFlight(true);
        const segment = unshipped();
        if (segment) {
          const started = performance.now();
          recordShipped(segment, transfer('commit', segment.bytes, revision));
          timings.add(performance.now() - started, segment.bytes.length, true);
        }
        if (asyncCommits) markDurable(localSeq);
        afterShipped();
      }

      // Async commits. Each local commit bumps `localSeq`; a transfer carries every commit made before it started
      // (so commits made while one travels go together in the next), and moves `durableSeq` up when it's stored.
      const asyncCommits = commits !== 'sync';
      let onCommit = null;
      let inFlight = null;
      let localSeq = 0;
      let durableSeq = 0;
      // Where the log's last commit ends: its salts and its last committed frame, from the wal-index header SQLite
      // keeps in the -shm file (https://www.sqlite.org/walformat.html). Every commit moves it, or restarts the log
      // with new salts, including one that leaves the log's size alone by overwriting the stale frames of a log
      // restarted in place. null when it can't be read; then every write counts as a commit, which only costs a check.
      const shmHeader = Buffer.alloc(96);
      const nativeLittleEndian = endianness() === 'LE';
      function walMark() {
        let descriptor;
        try {
          descriptor = openSync(filename + '-shm', 'r');
          if (readSync(descriptor, shmHeader, 0, 96, 0) < 96) return null;
        } catch {
          return null;
        } finally {
          if (descriptor !== undefined) closeSync(descriptor);
        }
        // Two copies of the header, written second then first: they match once a commit has finished writing it.
        if (!shmHeader.subarray(0, 48).equals(shmHeader.subarray(48, 96))) return null;
        const word = offset => nativeLittleEndian ? shmHeader.readUInt32LE(offset) : shmHeader.readUInt32BE(offset);
        if (word(0) !== 3007000 || shmHeader[12] !== 1) return null;
        return word(16) + ':' + shmHeader.toString('hex', 32, 40);
      }
      let lastMark = walMark();
      let pumping = false;
      const waiters = [];
      function markDurable(seq) {
        durableSeq = Math.max(durableSeq, seq);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i].seq > durableSeq) continue;
          waiters[i].resolve();
          waiters.splice(i, 1);
        }
      }
      function noteCommit() {
        if (database.isTransaction) return;
        const mark = walMark();
        if (mark !== null && mark === lastMark) return;
        lastMark = mark;
        const size = statSync(localWal, { throwIfNoEntry: false })?.size ?? 0;
        if (size <= 32) return;
        localSeq++;
        onCommit?.(localSeq);
        // A long backlog stops growing the log here: ship it now, the way sync commits do.
        if (size > 16 * 1024 * 1024) {
          ensureDurable();
          lastMark = walMark();
          return;
        }
        if (!pumping) {
          pumping = true;
          // Commits made in this same turn of the event loop go in the same transfer.
          setImmediate(pump);
        }
      }
      function fail() {
        writeSync(2, 'Bettercom stopped after its durable SQLite checkpoint failed.\n');
        process.exit(74);
      }
      function pump() {
        pumping = false;
        if (inFlight || workerDead) return;
        let segment;
        try {
          segment = unshipped();
        } catch {
          fail();
        }
        if (!segment) {
          markDurable(localSeq);
          afterShipped();
          lastMark = walMark();
          return;
        }
        const current = inFlight = { segment, seq: localSeq, started: performance.now() };
        try {
          startTransfer('commit', segment.bytes, revision);
        } catch {
          fail();
        }
        whenTransferred().then(() => {
          // A blocking flush may have taken this answer already.
          if (inFlight !== current) return;
          settleInFlight();
          if (localSeq > durableSeq) pump();
          else {
            afterShipped();
            lastMark = walMark();
          }
        });
      }
      // Takes the answer to the transfer in flight (blocking for it if it hasn't come yet).
      function settleInFlight(blocked = false) {
        const { segment, seq, started } = inFlight;
        const waitStarted = performance.now();
        try {
          recordShipped(segment, finishTransfer());
        } catch {
          fail();
        }
        timings.add(performance.now() - started, segment.bytes.length, false);
        if (blocked) timings.blockedMs += performance.now() - waitStarted;
        inFlight = null;
        markDurable(seq);
      }
      // Resolves once commit `seq` (by default every commit made so far) is durable; null when it already is.
      function durableBarrier(seq = localSeq) {
        if (durableSeq >= seq) return null;
        return new Promise(resolve => waiters.push({ seq, resolve }));
      }
      readersGone = () => {
        if (waitingSince && !inFlight && durableSeq >= localSeq) settle();
      };
      // A checkpoint that has waited 30 s, or a local log past 16 MiB, holds new reads back until it runs.
      checkpointWanted = () => Boolean(waitingSince) && (Date.now() - waitingSince > 30_000 ||
        (statSync(localWal, { throwIfNoEntry: false })?.size ?? 0) > 16 * 1024 * 1024);
      function settle(wait = 0) {
        try {
          return clearWal(wait);
        } catch {
          writeSync(2, 'Bettercom stopped after its durable SQLite checkpoint failed.\n');
          process.exit(74);
        }
      }
      function ensureDurable() {
        try {
          flush();
        } catch {
          // A local commit may have succeeded. Stop before reporting it to the
          // caller or running subsequent work. The next process restores the durable state.
          writeSync(2, 'Bettercom stopped after its durable SQLite checkpoint failed.\n');
          process.exit(74);
        }
      }
      try {
        if (revision === 0) {
          clearWal();
          const saved = transfer('base', readFileSync(filename), 0);
          if (saved.revision !== 1) throw new Error('The SQLite database did not initialize durably.');
          revision = saved.revision;
          rememberLocalCopy();
        } else {
          flush();
          if ((statSync(localWal, { throwIfNoEntry: false })?.size ?? 0) <= 32) rememberLocalCopy();
        }
      } catch (error) {
        shutdownWorker();
        throw error;
      }
      const committed = asyncCommits ? noteCommit : ensureDurable;
      function afterCommit(receiver, operation) {
        return (...args) => {
          try {
            return operation.apply(receiver, args);
          } finally {
            committed();
          }
        };
      }
      return new Proxy(database, {
        get(target, property) {
          const method = Reflect.get(target, property, target);
          if (property === 'exec') return afterCommit(target, method);
          if (property === 'prepare') return source => {
            const prepared = target.prepare(source);
            if (typeof source === 'string' && readOnlySql.test(source)) return prepared;
            return new Proxy(prepared, {
              get(statement, name) {
                const operation = Reflect.get(statement, name, statement);
                if (name === 'run' || name === 'get' || name === 'all') return afterCommit(statement, operation);
                return typeof operation === 'function' ? operation.bind(statement) : operation;
              },
            });
          };
          // A stopping server ships what's still travelling, then runs the checkpoint readers held back, waiting up to
          // `wait` ms for them.
          if (property === 'settleCheckpoint') return (wait = 0) => {
            if (asyncCommits) ensureDurable();
            return !waitingSince || settle(wait);
          };
          // Async commits: a promise for when everything committed so far is durable, or null if it already is.
          if (property === 'durableBarrier') return asyncCommits ? durableBarrier : () => null;
          // Async commits: `listener(seq)` hears of each local commit, so a request can tell which commits were its own.
          if (property === 'onCommit') return listener => { onCommit = listener; };
          if (property === 'committedSeq') return localSeq;
          if (property === 'close') return (...args) => {
            try { return method.apply(target, args); }
            finally { shutdownWorker(); }
          };
          return typeof method === 'function' ? method.bind(target) : method;
        },
      });
    },
  };
}
