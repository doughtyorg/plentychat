export function migrateMessengerAgentProfiles(db) {
  db.exec(`
    CREATE TABLE messenger_agent_profiles (
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      alias TEXT NOT NULL,
      PRIMARY KEY(workspace_id, user_id),
      FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
  `);
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openMessengerAgentProfiles(db) {
  const lookup = db.prepare('SELECT alias FROM messenger_agent_profiles WHERE workspace_id = ? AND user_id = ?');
  const update = db.prepare(`INSERT INTO messenger_agent_profiles(workspace_id, user_id, alias) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET alias = excluded.alias`);
  const clear = db.prepare('DELETE FROM messenger_agent_profiles WHERE workspace_id = ? AND user_id = ?');
  const read = async (workspace, user) => (await lookup.get(workspace, user)) ?? { alias: '' };

  async function save(workspace, user, raw) {
    const alias = typeof raw === 'string' && raw.normalize('NFKC').trim();
    if (typeof alias !== 'string' || alias.length > 80 || /[\u0000-\u001F\u007F]/u.test(alias))
      throw Object.assign(new Error('Enter a display name of up to 80 characters.'), { status: 400 });
    if (alias) await update.run(workspace, user, alias);
    else await clear.run(workspace, user);
    return read(workspace, user);
  }

  return { read, save };
}
