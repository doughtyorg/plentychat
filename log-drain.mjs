// Sends the server's log lines to an HTTPS log drain, such as a LogScout app's ingest URL, so errors can still be
// searched after the process that printed them is gone (a Cloudflare container keeps no output once it restarts).
// Set SUPPORT_LOG_DRAIN_URL to turn it on. Lines go out as NDJSON: {timestamp, level, source, dyno, message}.
import { performance } from 'node:perf_hooks';
import { format } from 'node:util';
import { onShutdown } from './shutdown.mjs';

const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const maxMessageLength = 16 * 1024;
const maxBatchBytes = 1024 * 1024;
const maxQueueBytes = 8 * 1024 * 1024;

export function createLogDrain({ url, source = 'app', dyno = 'container', fetch = globalThis.fetch, flushMs = 1000,
  batchLines = 500, maxLines = 10_000, timeoutMs = 10_000, report = () => {} }) {
  const queue = [];
  let queuedBytes = 0;
  let dropped = 0;
  let timer = null;
  let sending = null;
  let failures = 0;
  let resumeAt = 0;
  let rejected = false;

  function write(level, message) {
    const text = String(message);
    const entry = { timestamp: new Date().toISOString(), level, source, dyno,
      message: text.length > maxMessageLength ? text.slice(0, maxMessageLength) + '… (truncated)' : text };
    // While the drain is unreachable, keep the newest lines and only as many as memory allows.
    while (queue.length && (queue.length >= maxLines || queuedBytes + entry.message.length > maxQueueBytes)) {
      queuedBytes -= queue.shift().message.length;
      dropped++;
    }
    queue.push(entry);
    queuedBytes += entry.message.length;
    schedule();
  }

  function schedule(delay = flushMs) {
    if (timer || !queue.length) return;
    timer = setTimeout(() => {
      timer = null;
      send().finally(() => schedule(queue.length >= batchLines ? 0 : flushMs));
    }, Math.max(delay, resumeAt - Date.now(), 0));
    timer.unref?.();
  }

  function send() {
    sending ??= sendBatch().finally(() => { sending = null; });
    return sending;
  }

  async function sendBatch() {
    if (!queue.length || Date.now() < resumeAt) return;
    if (dropped) {
      const message = `Log drain dropped ${dropped} lines because it couldn't keep up.`;
      queue.unshift({ timestamp: new Date().toISOString(), level: 'warn', source, dyno, message });
      queuedBytes += message.length;
      dropped = 0;
    }
    let count = 0;
    let bytes = 0;
    const lines = [];
    while (count < queue.length && count < batchLines) {
      const line = JSON.stringify(queue[count]) + '\n';
      if (count && bytes + line.length > maxBatchBytes) break;
      lines.push(line);
      bytes += line.length;
      count++;
    }
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-ndjson' },
        body: lines.join(''), signal: AbortSignal.timeout(timeoutMs) });
      await response.body?.cancel();
    } catch {
      return retryLater();
    }
    if (response.status === 429 || response.status >= 500) return retryLater(Number(response.headers.get('retry-after')));
    for (const entry of queue.splice(0, count)) queuedBytes -= entry.message.length;
    failures = 0;
    if (response.ok) rejected = false;
    else if (!rejected) {
      // A wrong or revoked URL won't start working on a retry; say so once instead of on every batch.
      rejected = true;
      report(`The log drain answered HTTP ${response.status}, so ${count} log lines were discarded. Check SUPPORT_LOG_DRAIN_URL.`);
    }
  }

  function retryLater(seconds) {
    failures++;
    const backoff = Math.min(60_000, 1000 * 2 ** Math.min(failures, 6));
    resumeAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 300_000) : backoff);
  }

  // Sends what's queued, giving up at the deadline. Used before the process exits.
  async function flush(deadlineMs = 3000) {
    const deadline = Date.now() + deadlineMs;
    resumeAt = 0;
    while (queue.length && Date.now() < deadline) {
      const before = queue.length;
      let timeout;
      await Promise.race([send(), new Promise(resolve => { timeout = setTimeout(resolve, deadline - Date.now()); })]);
      clearTimeout(timeout);
      if (queue.length >= before) break;
    }
  }

  return { write, flush, pending: () => queue.length };
}

export function logDrainUrl(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHosts.has(url.hostname))) return url.href;
  return null;
}

// Copies every console line to the drain, sends what's left before a crash or SIGTERM ends the process, and logs
// requests that fail with a 5xx or run long, and moments when the event loop is blocked.
export function startLogDrain(env = process.env, { slowRequestMs = 2000, blockedLoopMs = 2000 } = {}) {
  if (!env.SUPPORT_LOG_DRAIN_URL) return null;
  const original = { log: console.log, info: console.info, debug: console.debug, warn: console.warn, error: console.error };
  const url = logDrainUrl(env.SUPPORT_LOG_DRAIN_URL);
  if (!url) {
    original.error('SUPPORT_LOG_DRAIN_URL must be an https:// URL. Logs are not being sent to it.');
    return null;
  }
  const drain = createLogDrain({ url, report: message => original.error(message) });
  for (const [method, level] of [['log', 'info'], ['info', 'info'], ['debug', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    console[method] = (...args) => {
      original[method].apply(console, args);
      drain.write(level, format(...args));
    };
  }

  let exiting = false;
  process.on('uncaughtException', (error, origin) => {
    console.error(origin === 'unhandledRejection' ? 'Unhandled promise rejection:' : 'Uncaught exception:', error);
    if (exiting) return;
    exiting = true;
    drain.flush(3000).finally(() => process.exit(1));
  });
  // The last step of stopping (shutdown.mjs): send what's left, after the server has logged its own stop.
  onShutdown('sending the last log lines', () => drain.flush(2000), { order: 100, timeoutMs: 3_000 });

  const tick = 500;
  let expected = Date.now() + tick;
  setInterval(() => {
    const now = Date.now();
    if (now - expected >= blockedLoopMs) console.warn(`The event loop was blocked for ${((now - expected) / 1000).toFixed(1)}s.`);
    expected = now + tick;
  }, tick).unref();

  return {
    ...drain,
    observe(server) {
      // Runs before the app's own handler, so it sees when the response starts. A slow request is one the server
      // took long to start answering; a long download or a live event stream isn't.
      server.prependListener('request', (req, res) => {
        const started = performance.now();
        let answered = null;
        const { writeHead } = res;
        res.writeHead = function (...args) {
          answered ??= performance.now();
          return writeHead.apply(this, args);
        };
        res.once('close', () => {
          const ms = Math.round((answered ?? performance.now()) - started);
          const line = `${req.method} ${requestPath(req.url)} ${answered ? res.statusCode : 'no response'} ${ms}ms`;
          if (answered && res.statusCode >= 500) console.error('Server error:', line);
          else if (ms >= slowRequestMs) console.warn('Slow request:', line);
        });
      });
    },
  };
}

// Leaves out the query string and anything that looks like a secret link, such as an unsubscribe or reset token.
export function requestPath(url = '/') {
  const path = String(url).split('?')[0].split('/').map(part => /^[\w~.%-]{24,}$/.test(part) ? ':token' : part).join('/');
  return path.length > 200 ? path.slice(0, 200) + '…' : path;
}

// container-supervisor.mjs loads this file for its own drain. It sets BETTERCOM_SUPERVISOR first, so the drain
// doesn't take over its console and exit on an uncaught exception: the supervisor has to keep serving.
export const logDrain = process.env.BETTERCOM_SUPERVISOR ? null : startLogDrain();
