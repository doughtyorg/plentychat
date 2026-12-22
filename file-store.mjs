import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileKeyPattern } from './file-keys.mjs';

// Files kept in the database (chat images, email attachments, recovered Intercom files, Help Center images and logos,
// profile pictures, Messenger logos, outbound email images, the signature logo on each sent reply and call recordings) are kept in a file
// store when SUPPORT_FILE_STORE is set: on Cloudflare, the R2 bucket behind the Worker's file bridge; elsewhere, a
// directory. Each file is first saved in the database, as before, and moved out moments later, so saving one never
// waits on the store and still works while it is down. A moved row keeps an empty value in the file's column and the
// file's key and size beside it.
const entry = ({ column = 'content', key = 'content_key', size = 'content_size', ...rest }) =>
  Object.freeze({ column, key, size, ...rest });
const replyHeld = message => `EXISTS (SELECT 1 FROM email_items e WHERE e.message_id = ${message} AND e.state IN ('queued', 'sending'))`;
export const storedFileTables = Object.freeze([
  entry({ table: 'chat_attachments', prefix: 'chat-images', index: 'id' }),
  // Files from before the attachment safety check are checked when someone opens them, which needs their bytes here.
  entry({ table: 'email_attachments', prefix: 'email-files', index: 'id', ready: "safety_state <> 'unchecked'",
    // A reply's files stay here until it is sent, so a short file store outage can't use up its delivery attempts.
    hold: replyHeld('email_attachments.message_id') }),
  entry({ table: 'intercom_recovered_file_chunks', prefix: 'intercom-files', index: 'file_id, part' }),
  entry({ table: 'kb_images', prefix: 'help-images', index: 'article_id' }),
  // Profile pictures and Help Center logos keep a checksum once moved, so an Intercom import can tell an unchanged one
  // without reading the file store.
  entry({ table: 'user_avatars', prefix: 'avatars', index: 'user_id', hash: 'content_sha256' }),
  entry({ table: 'workspace_user_avatars', prefix: 'workspace-avatars', index: 'workspace_id, user_id', hash: 'content_sha256' }),
  entry({ table: 'outbound_email_assets', prefix: 'email-images', index: 'id' }),
  entry({ table: 'kb_centers', prefix: 'help-logos', index: 'id', column: 'logo_content', key: 'logo_key', size: 'logo_size',
    hash: 'logo_sha256' }),
  entry({ table: 'messenger_brands', prefix: 'messenger-logos', index: 'id', column: 'logo', key: 'logo_key', size: 'logo_size' }),
  // Each reply keeps a copy of its signature logo; like its files, the copy stays here until the reply is sent.
  entry({ table: 'email_items', prefix: 'signature-logos', index: 'message_id', column: 'signature_logo',
    key: 'signature_logo_key', size: 'signature_logo_size', hold: replyHeld('email_items.message_id') }),
  // Messenger call recordings (schema 188).
  entry({ table: 'messenger_call_recordings', prefix: 'call-recordings', index: 'call_id', column: 'audio', key: 'audio_key',
    size: 'audio_size' }),
]);

const pendingClause = ({ column, key, ready }) => `${key} IS NULL AND length(${column}) > 0` + (ready ? ' AND ' + ready : '');

// Safe to run again on a database that already has it (upgrade tests replay migrations).
export function migrateStoredFiles(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS stored_file_deletions (
    key TEXT PRIMARY KEY,
    queued_at INTEGER NOT NULL
  ) WITHOUT ROWID;`);
  const queue = old => `INSERT OR IGNORE INTO stored_file_deletions(key, queued_at) VALUES (${old}, unixepoch() * 1000)`;
  for (const entry of storedFileTables) {
    const { table, index, column, key, size, hash } = entry;
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(info => info.name));
    if (!columns.has(key)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${key} TEXT`);
    if (!columns.has(size)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${size} INTEGER`);
    if (hash && !columns.has(hash)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${hash} TEXT`);
    db.exec(`
      CREATE INDEX IF NOT EXISTS ${table}_unstored ON ${table}(${index}) WHERE ${pendingClause(entry)};
      CREATE TRIGGER IF NOT EXISTS ${table}_file_deleted AFTER DELETE ON ${table} WHEN OLD.${key} IS NOT NULL
      BEGIN ${queue('OLD.' + key)}; END;
      CREATE TRIGGER IF NOT EXISTS ${table}_file_replaced AFTER UPDATE OF ${key} ON ${table}
        WHEN OLD.${key} IS NOT NULL AND NEW.${key} IS NOT OLD.${key}
      BEGIN ${queue('OLD.' + key)}; END;
      -- Saving new bytes (or none) over a moved file forgets its key, which queues the old file for deletion, so no
      -- writer has to know which of its files were moved.
      CREATE TRIGGER IF NOT EXISTS ${table}_file_rewritten AFTER UPDATE OF ${column} ON ${table}
        WHEN OLD.${key} IS NOT NULL AND NEW.${key} IS OLD.${key} AND NEW.${column} IS NOT OLD.${column}
      BEGIN UPDATE ${table} SET ${key} = NULL, ${size} = NULL${hash ? `, ${hash} = NULL` : ''} WHERE rowid = NEW.rowid; END;
    `);
  }
}

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function checkedKey(key) {
  if (typeof key !== 'string' || !fileKeyPattern.test(key)) throw new Error('The stored file name is invalid.');
  return key;
}

// The Cloudflare Worker's file bridge (hosting/cloudflare/worker.mjs), which keeps files in R2.
/**
 * @param {(...args: any[]) => Promise<any>} fetchFile
 */
function httpStore(base, fetchFile) {
  const root = base.href.endsWith('/') ? base.href : base.href + '/';
  async function call(method, key, init = {}) {
    const response = await fetchFile(new URL(checkedKey(key), root), {
      method, ...init, signal: AbortSignal.timeout(method === 'PUT' ? 120_000 : 60_000),
    });
    if (response.ok || response.status === 404) return response;
    await response.body?.cancel();
    throw new Error(`The file store answered ${response.status}.`);
  }
  return {
    async put(key, bytes) {
      const response = await call('PUT', key, { body: bytes,
        headers: { 'Content-Type': 'application/octet-stream', 'X-Bettercom-Sha256': sha256(bytes) } });
      await response.body?.cancel();
      if (response.status === 404) throw new Error('The file store refused a file.');
    },
    async get(key) {
      const response = await call('GET', key);
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      return Buffer.from(await response.arrayBuffer());
    },
    async delete(key) {
      const response = await call('DELETE', key);
      await response.body?.cancel();
    },
  };
}

// A directory, for running PlentyChat outside Cloudflare and for tests.
function diskStore(directory) {
  const path = key => join(directory, checkedKey(key));
  return {
    async put(key, bytes) {
      const target = path(key);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const staged = target + '.' + randomUUID() + '.partial';
      try {
        await writeFile(staged, bytes, { mode: 0o600 });
        await rename(staged, target);
      } finally {
        await rm(staged, { force: true });
      }
    },
    async get(key) {
      try {
        return await readFile(path(key));
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    },
    async delete(key) {
      await rm(path(key), { force: true });
    },
  };
}

// SUPPORT_FILE_STORE: an http(s) address of a file bridge, or a directory (an absolute path or a file: URL).
// Unset keeps every file in the database. Requests use the global fetch at the time they are made: with async durable
// commits the server wraps it to wait until earlier commits are durable, so a file is never deleted from the store
// before the change that deleted its row is (server.mjs).
export function configureFileStore(location, { fetch: fetchFile = (...args) => globalThis.fetch(...args) } = {}) {
  const value = typeof location === 'string' ? location.trim() : '';
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return httpStore(new URL(value), fetchFile);
  if (value.startsWith('file:')) return diskStore(fileURLToPath(value));
  if (isAbsolute(value)) return diskStore(value);
  throw new Error('Set SUPPORT_FILE_STORE to an http(s) address or an absolute directory.');
}

/**
 * @param {(...args: any[]) => Promise<any>} run
 */
async function eachLimited(items, limit, run) {
  const failures = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await run(item);
      } catch (error) {
        failures.push(error);
      }
    }
  }));
  return failures;
}

const rowsPerBatch = 16;
const bytesPerBatch = 32 * 1024 * 1024;
const transfersAtOnce = 4;
const keptFileBytes = 1024 * 1024;
const keptTotalBytes = 16 * 1024 * 1024;
const files = ({ count, bytes }) => `${count} file${count === 1 ? '' : 's'} (${(bytes / 1024 / 1024).toFixed(1)} MB)`;

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openStoredFiles(db, transaction, store, { now = Date.now, log = console } = {}) {
  const tables = storedFileTables.map(entry => {
    const pending = pendingClause(entry) + (entry.hold ? ` AND NOT ${entry.hold}` : '');
    const { table, column, key, size, hash } = entry;
    return {
      prefix: entry.prefix,
      hash: Boolean(hash),
      cursor: 0,
      candidates: db.prepare(`SELECT rowid AS id, length(${column}) AS size FROM ${table}
        WHERE ${pending} AND rowid > ? ORDER BY rowid LIMIT ?`),
      content: db.prepare(`SELECT ${column} AS content FROM ${table} WHERE rowid = ? AND ${pending}`),
      // Moves only the bytes that were uploaded: a row deleted or changed meanwhile keeps what it has.
      moved: db.prepare(`UPDATE ${table} SET ${column} = x'', ${key} = $key, ${size} = $size${hash ? `, ${hash} = $hash` : ''}
        WHERE rowid = $id AND ${pending} AND ${column} = $content`),
      remaining: db.prepare(`SELECT COUNT(*) AS count, COALESCE(SUM(length(${column})), 0) AS bytes FROM ${table} WHERE ${pending}`),
    };
  });
  // In key order (the primary key), so taking a batch never sorts a long queue.
  const queued = db.prepare('SELECT key FROM stored_file_deletions ORDER BY key LIMIT ?');
  const queue = db.prepare('INSERT OR IGNORE INTO stored_file_deletions(key, queued_at) VALUES (?, ?)');
  const dequeue = db.prepare('DELETE FROM stored_file_deletions WHERE key = ?');

  // Uploads one batch of a table's files, then records them in one transaction.
  async function moveBatch(entry) {
    const rows = await entry.candidates.all(entry.cursor, rowsPerBatch);
    if (!rows.length) {
      entry.cursor = 0;
      return { moved: 0, bytes: 0, errors: [] };
    }
    const batch = [];
    let bytes = 0;
    for (const row of rows) {
      if (batch.length && bytes + row.size > bytesPerBatch) break;
      batch.push(row);
      bytes += row.size;
    }
    entry.cursor = batch.at(-1).id;
    const uploaded = [];
    const errors = await eachLimited(batch, transfersAtOnce, async ({ id }) => {
      const row = await entry.content.get(id);
      if (!row) return;
      const content = Buffer.from(row.content);
      const key = entry.prefix + '/' + randomUUID();
      await store.put(key, content);
      uploaded.push({ id, key, content });
    });
    let moved = 0;
    let movedBytes = 0;
    if (uploaded.length) await transaction(async () => {
      for (const file of uploaded) {
        const values = { key: file.key, size: file.content.length, id: file.id, content: file.content,
          ...(entry.hash && { hash: sha256(file.content) }) };
        if ((await entry.moved.run(values)).changes) {
          moved++;
          movedBytes += file.content.length;
        } else await queue.run(file.key, now());
      }
    });
    return { moved, bytes: movedBytes, errors };
  }

  async function deleteBatch() {
    const keys = (await queued.all(rowsPerBatch * 2)).map(row => row.key);
    const deleted = [];
    const errors = await eachLimited(keys, transfersAtOnce, async key => {
      await store.delete(key);
      deleted.push(key);
    });
    if (deleted.length) await transaction(async () => {
      for (const key of deleted) await dequeue.run(key);
    });
    return { deleted: deleted.length, errors };
  }

  // One batch from each table, then one batch of deletions. Returns how much was done and the first failure.
  async function pass() {
    let moved = 0;
    let bytes = 0;
    const errors = [];
    for (const entry of tables) {
      const result = await moveBatch(entry);
      moved += result.moved;
      bytes += result.bytes;
      errors.push(...result.errors);
    }
    const removal = await deleteBatch();
    errors.push(...removal.errors);
    return { moved, bytes, deleted: removal.deleted, error: errors[0] ?? null };
  }

  async function remaining() {
    const total = { count: 0, bytes: 0 };
    for (const entry of tables) {
      const { count, bytes } = await entry.remaining.get();
      total.count += count;
      total.bytes += bytes;
    }
    return total;
  }

  // Store failures are logged at most once per 10 minutes, by the mover and by reads, so an outage can't flood the logs.
  const lastFailure = { move: -Infinity, read: -Infinity };
  function logFailure(kind, message, error) {
    if (now() - lastFailure[kind] < 10 * 60_000) return;
    lastFailure[kind] = now();
    log.error(message, error?.message ?? error);
  }

  // Small files read often, least recently used first.
  const kept = new Map();
  let keptBytes = 0;

  let timer = null;
  let running = null;
  function start({ pauseMs = 100, idleMs = 5_000, retryMs = 60_000, reportMs = 60_000 } = {}) {
    if (!store || running) return;
    const run = running = {};
    // The backlog is counted once; progress after that comes from what each pass moved, so reports never rescan it.
    let backlog = null;
    let lastReport = now();
    let movedSinceReport = 0;
    let bytesSinceReport = 0;
    let movedTotal = 0;
    let bytesTotal = 0;
    async function tick() {
      if (running !== run) return;
      let delay = idleMs;
      try {
        if (!backlog) {
          backlog = await remaining();
          if (backlog.count) log.log(`Moving ${files(backlog)} from the database to the file store.`);
          else backlog.done = true;
        }
        const fromStart = tables.every(entry => entry.cursor === 0);
        const result = await pass();
        if (running !== run) return;
        movedSinceReport += result.moved;
        bytesSinceReport += result.bytes;
        movedTotal += result.moved;
        bytesTotal += result.bytes;
        if (result.moved || result.deleted) delay = pauseMs;
        // One file that keeps failing doesn't slow the others: the long wait is only for a pass that got nothing done.
        else if (result.error) delay = retryMs;
        if (result.error) logFailure('move', 'The file store is unavailable; files stay in the database until it answers:', result.error);
        const swept = fromStart && !result.moved && !result.error && tables.every(entry => entry.cursor === 0);
        if (!backlog.done && (swept || (movedSinceReport && now() - lastReport >= reportMs))) {
          const left = { count: Math.max(0, backlog.count - movedTotal), bytes: Math.max(0, backlog.bytes - bytesTotal) };
          log.log(swept ? 'Every file is now in the file store.'
            : `Moved ${files({ count: movedSinceReport, bytes: bytesSinceReport })} to the file store; about ${files(left)} to go.`);
          backlog.done = swept;
          lastReport = now();
          movedSinceReport = 0;
          bytesSinceReport = 0;
        }
      } catch (error) {
        delay = retryMs;
        log.error('Moving files to the file store failed:', error?.message ?? error);
      }
      if (running !== run) return;
      timer = setTimeout(tick, delay);
      timer.unref?.();
    }
    timer = setTimeout(tick, pauseMs);
    timer.unref?.();
  }

  return {
    enabled: Boolean(store),
    start,
    // Stops the mover: a pass already under way finishes the batch it is uploading, and nothing more is scheduled.
    stop() {
      running = null;
      clearTimeout(timer);
      timer = null;
    },
    // Moves and deletes everything waiting, for tests and one-off runs.
    async drain() {
      if (!store) return { moved: 0, deleted: 0 };
      const total = { moved: 0, deleted: 0 };
      // Done once a pass that starts at the beginning of every table finds nothing to do.
      for (;;) {
        const fromStart = tables.every(entry => entry.cursor === 0);
        const result = await pass();
        if (result.error) throw result.error;
        total.moved += result.moved;
        total.deleted += result.deleted;
        if (fromStart && !result.moved && !result.deleted && tables.every(entry => entry.cursor === 0)) return total;
      }
    },
    remaining,
    // Returns the file with its bytes, reading them from the file store if they were moved there. keep: also keep
    // small files in memory (profile pictures, logos, email images), which are read over and over. A key always
    // names the same bytes, so a kept file is never out of date.
    async load(file, { keep = false } = {}) {
      if (!file?.contentKey) return file;
      if (!store) throw Object.assign(new Error('This file is kept in a file store that is not set up.'), { status: 503 });
      const { contentKey, contentSize, ...rest } = file;
      let content = kept.get(contentKey);
      if (content) {
        kept.delete(contentKey);
        kept.set(contentKey, content);
        return { ...rest, content };
      }
      try {
        content = await store.get(contentKey);
      } catch (error) {
        logFailure('read', 'Reading a file from the file store failed:', error);
        // storeUnavailable: the store didn't answer, as opposed to answering without the file.
        throw Object.assign(new Error('This file could not be read. Try again shortly.'), { status: 503, storeUnavailable: true });
      }
      if (!content || (Number.isSafeInteger(contentSize) && content.length !== contentSize))
        throw Object.assign(new Error('This file could not be read. Try again shortly.'), { status: 503 });
      // Two reads of the same file can both miss; only the first one keeps it, so the byte count stays right.
      if (keep && content.length <= keptFileBytes && !kept.has(contentKey)) {
        kept.set(contentKey, content);
        keptBytes += content.length;
        for (const [key, bytes] of kept) {
          if (keptBytes <= keptTotalBytes) break;
          kept.delete(key);
          keptBytes -= bytes.length;
        }
      }
      return { ...rest, content };
    },
  };
}
