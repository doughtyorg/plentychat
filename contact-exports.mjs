const retention = 30 * 24 * 60 * 60 * 1_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contactSearch
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openContactExports(db, transaction, accounts, contactSearch) {
  const details = 'id, name, state, created_at AS createdAt, columns, row_count AS rowCount, error';
  const pending = db.prepare(`SELECT id, workspace_id AS workspaceId, author_id AS authorId, request
    FROM contact_export_jobs WHERE state = 'queued' AND created_at > ? ORDER BY id LIMIT 1`);
  const insert = db.prepare(`INSERT INTO contact_export_jobs(workspace_id, author_id, name, created_at, request, state)
    VALUES (?, ?, ?, ?, ?, 'queued') RETURNING ${details}`);
  const list = db.prepare(`SELECT ${details} FROM contact_export_jobs
    WHERE workspace_id = ? AND author_id = ? AND created_at > ? ORDER BY created_at DESC, id DESC`);
  const download = db.prepare(`SELECT csv, state FROM contact_export_jobs WHERE workspace_id = ? AND author_id = ? AND id = ? AND created_at > ?`);
  const complete = db.prepare(`UPDATE contact_export_jobs SET request = NULL, state = 'done', csv = ?, columns = ?, row_count = ? WHERE id = ?`);
  const trackMembers = db.prepare(`INSERT INTO contact_export_members(job_id, contact_id) SELECT ?, CAST(value AS INTEGER) FROM json_each(?)`);
  const failed = db.prepare(`UPDATE contact_export_jobs SET request = NULL, state = 'failed', error = ? WHERE id = ?`);
  const prune = db.prepare('DELETE FROM contact_export_jobs WHERE created_at <= ?');
  let pruneAt = 0;

  return {
    async enqueue(workspaceId, authorId, input) {
      if (!['displayed', 'all'].includes(input.mode)) fail(400, 'Choose which columns to export.');
      const name = typeof input.name === 'string' ? input.name.trim().slice(0, 100) : '';
      const { mode, filter, columns, query, sort, archived } = input;
      const request = JSON.stringify({ mode, filter, columns, query, sort, archived });
      return insert.get(workspaceId, authorId, name || 'Contacts', Date.now(), request);
    },
    async list(workspaceId, authorId) {
      return (await list.all(workspaceId, authorId, Date.now() - retention)).map(row => ({
        ...row, columns: row.columns ? JSON.parse(row.columns) : null,
      }));
    },
    async download(workspaceId, authorId, id) {
      const found = await download.get(workspaceId, authorId, id, Date.now() - retention);
      if (!found) fail(404, 'Export not found.');
      if (found.state !== 'done') fail(409, 'This export is not available to download.');
      return found.csv;
    },
    async process(now) {
      if (now >= pruneAt) {
        await prune.run(now - retention);
        pruneAt = now + 60 * 60 * 1_000;
      }
      if (!(await pending.get(now - retention))) return;
      await transaction(async () => {
        const job = await pending.get(now - retention);
        if (!job) return;
        const workspace = await accounts.workspaceFor(job.workspaceId, job.authorId);
        if (!workspace) return failed.run('The requesting teammate no longer has access.', job.id);
        try {
          await db.attempt(async () => {
            const input = JSON.parse(job.request);
            const result = await contactSearch.search(workspace, job.authorId, input, input.mode);
            await trackMembers.run(job.id, JSON.stringify(result.contactIds));
            await complete.run(result.csv, JSON.stringify(result.columns), result.total, job.id);
          });
        } catch (error) {
          if (!error.status) console.error('Contact export:', error);
          await failed.run(error.status >= 400 && error.status < 500 ? error.message : 'Could not generate this export.', job.id);
        }
      });
    },
  };
}
