import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export function migrateReportArchive(db) {
  db.exec(`
    CREATE TABLE workspace_report_archive_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      bucket TEXT NOT NULL,
      dataset TEXT NOT NULL CHECK(dataset IN ('conversations','teammate-activity')),
      include_notes INTEGER NOT NULL CHECK(include_notes IN (0,1))
    );
    CREATE TABLE workspace_report_archive_runs (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      bucket TEXT NOT NULL,
      dataset TEXT NOT NULL,
      from_day TEXT NOT NULL,
      to_day TEXT NOT NULL,
      rows INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,filename)
    );
    CREATE INDEX workspace_report_archive_recent ON workspace_report_archive_runs(workspace_id,created_at DESC);
  `);
}

export function configureReportArchive(source) {
  if (!source) return [];
  let settings;
  try { settings = JSON.parse(source); }
  catch { throw new Error('SUPPORT_REPORT_BUCKETS must be a JSON array.'); }
  if (!Array.isArray(settings) || settings.length > 100)
    throw new Error('Configure no more than 100 report buckets.');
  const keys = new Set();
  const roots = new Set();
  return settings.map(bucket => {
    const { id, workspace, directory } = bucket ?? {};
    const key = workspace + ':' + id;
    if (![id, workspace].every(value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,69}$/.test(value)) ||
        typeof directory !== 'string' || !isAbsolute(directory) || keys.has(key))
      throw new Error('Each report bucket needs a unique ID, workspace slug and absolute directory.');
    const root = realpathSync(directory);
    if (!statSync(root).isDirectory() || roots.has(root))
      throw new Error('Each report bucket needs its own directory.');
    keys.add(key);
    roots.add(root);
    return { id, workspace, root };
  });
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, 'Choose valid export dates.');
  const at = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(at.valueOf()) || at.toISOString().slice(0, 10) !== value) fail(400, 'Choose valid export dates.');
  return at.valueOf();
}

const dayMilliseconds = 86_400_000;
const maxRows = 10_000;
const maxBytes = 24 * 1024 * 1024;
const datasets = new Set(['conversations', 'teammate-activity']);

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openReportArchive(db, transaction, buckets, audit) {
  const settings = db.prepare(`SELECT bucket,dataset,include_notes AS includeNotes
    FROM workspace_report_archive_settings WHERE workspace_id=?`);
  const save = db.prepare(`INSERT INTO workspace_report_archive_settings VALUES (?,?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET bucket=excluded.bucket,dataset=excluded.dataset,include_notes=excluded.include_notes`);
  const recent = db.prepare(`SELECT filename,bucket,dataset,from_day AS fromDay,to_day AS toDay,rows,created_at AS createdAt
    FROM workspace_report_archive_runs WHERE workspace_id=? ORDER BY created_at DESC LIMIT 30`);
  const log = db.prepare('INSERT INTO workspace_report_archive_runs VALUES (?,?,?,?,?,?,?,?)');
  const conversationRows = db.prepare(`SELECT c.id AS conversationId,c.subject,c.channel,c.status,m.id AS messageId,
      m.sender,m.body,m.created_at AS at
    FROM conversations c JOIN messages m ON c.id=m.conversation_id
    WHERE c.workspace_id=? AND m.created_at>=? AND m.created_at<? AND (? OR m.sender<>'note')
    ORDER BY m.created_at, m.id LIMIT ${maxRows + 1}`);
  const activityRows = db.prepare(`SELECT m.author_id AS teammateId,u.name AS teammate,m.conversation_id AS conversationId,
      CASE m.sender WHEN 'agent' THEN 'reply' ELSE 'note' END AS action,m.created_at AS at
    FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN users u ON u.id=m.author_id
    WHERE c.workspace_id=? AND m.created_at>=? AND m.created_at<? AND m.sender IN ('agent','note')
    ORDER BY m.created_at,m.id LIMIT ${maxRows + 1}`);
  const available = workspace => buckets.filter(bucket => bucket.workspace === workspace.slug);

  async function view(workspace) {
    const value = await settings.get(workspace.id);
    return {
      buckets: available(workspace).map(bucket => bucket.id),
      settings: value ? { ...value, includeNotes: Boolean(value.includeNotes) } : null,
      runs: await recent.all(workspace.id),
    };
  }

  async function configure(workspace, actor, input) {
    const { bucket, dataset, includeNotes } = input ?? {};
    if (!available(workspace).some(item => item.id === bucket) || !datasets.has(dataset) || typeof includeNotes !== 'boolean')
      fail(400, 'Choose an approved bucket and export data type.');
    return transaction(async () => {
      await save.run(workspace.id, bucket, dataset, Number(dataset === 'conversations' && includeNotes));
      await audit(workspace.id, actor, 'Configured data export', bucket, dataset);
      return view(workspace);
    });
  }

  async function run(workspace, actor, input, now = Date.now()) {
    const { fromDay, toDay } = input ?? {};
    const from = day(fromDay);
    const to = day(toDay) + dayMilliseconds;
    if (to <= from || to - from > 31 * dayMilliseconds) fail(400, 'Choose an export range of 1 to 31 days.');
    const choice = await settings.get(workspace.id);
    const bucket = choice && available(workspace).find(item => item.id === choice.bucket);
    if (!bucket) fail(409, 'Configure an approved export bucket first.');
    const dates = [new Date(from).toISOString(), new Date(to).toISOString()];
    const rows = choice.dataset === 'conversations' ? (await conversationRows.all(workspace.id, ...dates, choice.includeNotes))
      : (await activityRows.all(workspace.id, ...dates));
    if (rows.length > maxRows) fail(413, 'Choose a shorter range with fewer export records.');
    const output = rows.length ? rows.map(row => JSON.stringify(row)).join('\n') + '\n' : '';
    if (Buffer.byteLength(output) > maxBytes) fail(413, 'Choose a shorter range for this export.');
    const stamp = new Date(now).toISOString().slice(0, 10);
    const filename = [stamp, choice.dataset, fromDay, toDay, randomUUID()].join('-') + '.ndjson';
    const target = join(bucket.root, filename);
    const temp = target + '.partial';
    let moved = false;
    try {
      await writeFile(temp, output, { flag: 'wx', mode: 0o600 });
      await rename(temp, target);
      moved = true;
      await transaction(async () => {
        await log.run(workspace.id, filename, choice.bucket, choice.dataset, fromDay, toDay, rows.length, now);
        await audit(workspace.id, actor, 'Exported workspace data', choice.bucket, choice.dataset);
      });
    } catch {
      await rm(moved ? target : temp, { force: true }).catch(() => {});
      fail(502, 'The archive destination could not store the export.');
    }
    return view(workspace);
  }

  return { view, configure, run };
}
