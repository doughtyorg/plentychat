import { someInOrder, filterInOrder } from './in-order.mjs';
const day = 86_400_000;
const cadences = new Map([['daily', day], ['weekly', 7 * day]]);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function timestamp(value) {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?:Z)?$/.test(value)
    ? Date.parse(value.endsWith('Z') ? value : value + 'Z') : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 16) !== value.slice(0, 16))
    fail(400, 'Choose a valid UTC date and time.');
  return time;
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./reports.mjs').openReports>} reports
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openReportSnapshots(db, transaction, accounts, reports) {
  const snapshotColumns = 'p.id, p.title, p.generated_at AS generatedAt, p.schedules_id AS scheduleId, u.name AS author';
  const scopedSnapshot = `FROM report_snapshots p JOIN users u ON u.id = p.author_id WHERE p.workspace_id = ? AND
    EXISTS(SELECT 1 FROM report_snapshot_access r WHERE r.workspace_id = p.workspace_id AND r.snapshot_id = p.id AND r.user_id = ?)`;
  const list = db.prepare(`SELECT ${snapshotColumns} ${scopedSnapshot} ORDER BY p.generated_at DESC, p.id DESC LIMIT 250`);
  const lookup = db.prepare(`SELECT ${snapshotColumns}, p.view ${scopedSnapshot} AND p.id = ?`);
  const addSnapshot = db.prepare(`INSERT INTO report_snapshots(workspace_id, author_id, title, generated_at, schedules_id, view)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING id`);
  const grant = db.prepare('INSERT INTO report_snapshot_access(workspace_id, snapshot_id, user_id) VALUES (?, ?, ?)');
  const schedules = db.prepare(`SELECT j.id, j.cadence, j.next_at AS nextAt, j.failure, j.recipients, r.id AS reportId, r.name AS title
    FROM report_snapshot_schedules j JOIN workspace_reports r ON r.id = j.report_id
    WHERE j.workspace_id = ? AND j.author_id = ? ORDER BY j.next_at, j.id`);
  const insertSchedule = db.prepare(`INSERT INTO report_snapshot_schedules(workspace_id, report_id, author_id, recipients, cadence, next_at)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING id`);
  const removeSchedule = db.prepare('DELETE FROM report_snapshot_schedules WHERE workspace_id = ? AND author_id = ? AND id = ?');
  const due = db.prepare(`SELECT id, workspace_id AS workspaceId, report_id AS reportId, author_id AS authorId, recipients, cadence, next_at AS nextAt
    FROM report_snapshot_schedules WHERE next_at <= ? ORDER BY next_at, id LIMIT 8`);
  const updateSchedule = db.prepare('UPDATE report_snapshot_schedules SET next_at = ?, failure = ? WHERE id = ?');

  async function recipients(workspace, ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100)
      fail(400, 'Choose between 1 and 100 teammates.');
    const choices = [...new Set(ids)];
    if ((await someInOrder(choices, async id => !Number.isSafeInteger(id) || id < 1 || !(await accounts.member(workspace.id, id)))))
      fail(400, 'Choose teammates in this workspace.');
    return choices;
  }

  async function insert(workspace, user, title, config, ids, now, scheduleId = null) { return transaction(async () => {
    const view = await reports.snapshot(workspace, config);
    const { id } = await addSnapshot.get(workspace.id, user, title, now, scheduleId, JSON.stringify(view));
    for (const recipient of new Set([user, ...ids])) await grant.run(workspace.id, id, recipient);
    return { id };
  }); }

  async function share(workspace, user, input, now = Date.now()) {
    const title = typeof input.title === 'string' && input.title.trim();
    if (!title || title.length > 100) fail(400, 'Enter a snapshot name of up to 100 characters.');
    const choices = await recipients(workspace, input.recipients);
    return transaction(async () => insert(workspace, user, title, input.config, choices, now));
  }

  async function schedule(workspace, user, input, now = Date.now()) {
    const report = await reports.visibleSettings(workspace, user, input.reportId);
    if (!report) fail(404, 'Choose a saved report you can open.');
    if (!cadences.has(input.cadence)) fail(400, 'Choose Daily or Weekly.');
    const at = timestamp(input.firstAt);
    if (at <= now) fail(400, 'Choose a future delivery time.');
    const choices = await recipients(workspace, input.recipients);
    return insertSchedule.get(workspace.id, report.id, user, JSON.stringify(choices), input.cadence, at);
  }

  async function deliverDue(now = Date.now()) {
    if (!(await due.get(now))) return [];
    return transaction(async () => {
      const generated = [];
      for (const job of (await due.all(now))) {
        const workspace = await accounts.workspaceFor(job.workspaceId, job.authorId);
        const report = workspace && (await reports.visibleSettings(workspace, job.authorId, job.reportId));
        const recipients = (await filterInOrder(JSON.parse(job.recipients), id => accounts.member(job.workspaceId, id)));
        const step = cadences.get(job.cadence);
        const nextAt = job.nextAt + (Math.floor((now - job.nextAt) / step) + 1) * step;
        let failure = null;
        if (!report) failure = 'The schedule owner can no longer open the saved report.';
        else if (!recipients.length) failure = 'None of the selected teammates are still in this workspace.';
        else {
          try { generated.push((await insert(workspace, job.authorId, report.name, report.config, recipients, now, job.id)).id); }
          catch (error) {
            if (!error.status) throw error;
            failure = error.message;
          }
        }
        await updateSchedule.run(nextAt, failure, job.id);
      }
      return generated;
    });
  }

  return {
    share, schedule, deliverDue,
    list: (workspace, user) => list.all(workspace.id, user),
    async lookup(workspace, user, id) {
      const snapshot = await lookup.get(workspace.id, user, id);
      if (!snapshot) fail(404, 'Report snapshot not found.');
      return { ...snapshot, view: JSON.parse(snapshot.view) };
    },
    schedules: async (workspace, user) => (await schedules.all(workspace.id, user)).map(row => ({ ...row, recipients: JSON.parse(row.recipients) })),
    async removeSchedule(workspace, user, id) {
      if (!(await removeSchedule.run(workspace.id, user, id)).changes) fail(404, 'Report schedule not found.');
      return { removed: id };
    },
  };
}
