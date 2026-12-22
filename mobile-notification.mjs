export function migrateMobileNotifications(db) {
  db.exec(`CREATE TABLE workspace_mobile_notifications (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    destination TEXT NOT NULL CHECK(destination IN ('help','onboarding'))
  );`);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMobileNotifications(db, transaction, audit) {
  const read = db.prepare('SELECT title,body,destination FROM workspace_mobile_notifications WHERE workspace_id=?');
  const put = db.prepare(`INSERT INTO workspace_mobile_notifications VALUES (?,?,?,?)
    ON CONFLICT(workspace_id) DO UPDATE SET title=excluded.title,body=excluded.body,destination=excluded.destination`);

  return {
    read: async workspace => (await read.get(workspace)) || null,
    async save(workspace, actor, input) {
      const title = typeof input?.title === 'string' ? input.title.trim() : '';
      const body = typeof input?.body === 'string' ? input.body.trim() : '';
      const { destination } = input ?? {};
      if (!title || title.length > 80 || !body || body.length > 180 || !['help','onboarding'].includes(destination))
        fail(400, 'Enter a title, message and supported app destination.');
      return transaction(async () => {
        await put.run(workspace, title, body, destination);
        await audit(workspace, actor, 'Saved native push test', 'Campaign preview', destination);
        return read.get(workspace);
      });
    },
    async payload(workspace) {
      const record = await read.get(workspace.id);
      if (!record) fail(404, 'Save a native notification first.');
      return {
        aps: { alert: { title: record.title, body: record.body }, sound: 'default' },
        bettercomCampaign: { workspace: workspace.slug, destination: record.destination },
      };
    },
  };
}
