function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateInboxViews(db) {
  db.exec(`
    CREATE TABLE inbox_views (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      folder TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL CHECK(visibility IN ('private', 'workspace')),
      filters TEXT NOT NULL CHECK(json_valid(filters)),
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX inbox_visible_views ON inbox_views(workspace_id, visibility, author_id);
  `);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openInboxViews(db, transaction) {
  const columns = 'id, name, folder, visibility, filters, author_id AS authorId, revision';
  const list = db.prepare(`SELECT ${columns} FROM inbox_views WHERE workspace_id = ? AND (visibility = 'workspace' OR author_id = ?)
    ORDER BY folder COLLATE NOCASE, name COLLATE NOCASE, id`);
  const find = db.prepare(`SELECT ${columns} FROM inbox_views WHERE workspace_id = ? AND id = ?`);
  const insert = db.prepare('INSERT INTO inbox_views(workspace_id, author_id, name, folder, visibility, filters) VALUES (?, ?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE inbox_views SET name = ?, folder = ?, visibility = ?, filters = ?, revision = revision + 1
    WHERE workspace_id = ? AND id = ?`);
  const erase = db.prepare('DELETE FROM inbox_views WHERE workspace_id = ? AND id = ?');
  const allowed = (row, workspace, user) => row.authorId === user || (row.visibility === 'workspace' && workspace.role === 'owner');
  const output = (row, workspace, user) => ({ ...row, filters: JSON.parse(row.filters), canEdit: allowed(row, workspace, user) });

  async function editable(workspace, user, id, revision) {
    const row = await find.get(workspace.id, id);
    if (!row || (row.visibility === 'private' && row.authorId !== user)) fail(404, 'Saved view not found.');
    if (!allowed(row, workspace, user)) fail(403, 'Only the creator or a workspace owner can edit this view.');
    if (row.revision !== revision) fail(409, 'This saved view changed. Reopen it and try again.');
    return row;
  }

  async function save(workspace, user, id, input) {
    const name = typeof input.name === 'string' && input.name.trim();
    const folder = typeof input.folder === 'string' ? input.folder.trim() : '';
    const { visibility, filters, revision } = input;
    if (!name || name.length > 80 || folder.length > 80) fail(400, 'Use a name and optional folder of up to 80 characters.');
    if (!['private', 'workspace'].includes(visibility)) fail(400, 'Choose who can see this view.');
    return transaction(async () => {
      if (id !== null) {
        const previous = await editable(workspace, user, id, revision);
        if (previous.authorId !== user && visibility === 'private') fail(403, 'Only the creator can make this view private.');
        await update.run(name, folder, visibility, JSON.stringify(filters), workspace.id, id);
      } else id = (await insert.run(workspace.id, user, name, folder, visibility, JSON.stringify(filters))).lastInsertRowid;
      return output(await find.get(workspace.id, id), workspace, user);
    });
  }

  async function remove(workspace, user, id, revision) {
    return transaction(async () => {
      await editable(workspace, user, id, revision);
      await erase.run(workspace.id, id);
      return { removed: id };
    });
  }

  return { list: async (workspace, user) => (await list.all(workspace.id, user)).map(row => output(row, workspace, user)), save, remove };
}
