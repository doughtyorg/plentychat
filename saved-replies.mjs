/**
 * @param {import('./db.mjs').Database} db
 */
export function openSavedReplies(db) {
  const columns = 'id, title, body, owner_id AS ownerId';
  const list = db.prepare(`SELECT ${columns} FROM saved_replies WHERE workspace_id = ?
    AND (owner_id IS NULL OR owner_id = ?) ORDER BY title, id`);
  const read = db.prepare(`SELECT ${columns} FROM saved_replies WHERE workspace_id = ? AND id = ?
    AND (owner_id IS NULL OR owner_id = ?)`);
  const listPersonal = db.prepare(`SELECT r.id, r.title, r.body, r.owner_id AS ownerId,
    u.name AS ownerName, u.username AS ownerUsername
    FROM saved_replies r JOIN users u ON u.id = r.owner_id
    WHERE r.workspace_id = ? ORDER BY r.title, r.id`);
  const create = db.prepare(`INSERT INTO saved_replies (workspace_id, owner_id, title, body)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING ${columns}`);
  const update = db.prepare(`UPDATE OR IGNORE saved_replies SET owner_id = ?, title = ?, body = ?
    WHERE workspace_id = ? AND id = ? RETURNING ${columns}`);
  const remove = db.prepare('DELETE FROM saved_replies WHERE workspace_id = ? AND id = ?');

  return {
    list: (workspace, user) => list.all(workspace, user),
    read: (workspace, id, user) => read.get(workspace, id, user),
    listPersonal: workspace => listPersonal.all(workspace),
    create: (workspace, owner, title, body) => create.get(workspace, owner, title, body),
    update: (workspace, id, owner, title, body) => update.get(owner, title, body, workspace, id),
    remove: (workspace, id) => remove.run(workspace, id),
  };
}
