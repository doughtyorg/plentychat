function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openInboxTeams(db, transaction, accounts, audit) {
  const projection = `SELECT t.id, t.name, (SELECT json_group_array(user_id ORDER BY user_id)
    FROM inbox_team_members WHERE team_id = t.id) AS members FROM inbox_teams t WHERE t.workspace_id = ?`;
  const query = db.prepare(projection + ' ORDER BY t.name COLLATE NOCASE, t.id');
  const find = db.prepare(projection + ' AND t.id = ?');
  const insert = db.prepare('INSERT INTO inbox_teams(workspace_id, name, name_key) VALUES (?, ?, ?)');
  const update = db.prepare('UPDATE inbox_teams SET name = ?, name_key = ? WHERE workspace_id = ? AND id = ?');
  const conflict = db.prepare('SELECT id FROM inbox_teams WHERE workspace_id = ? AND name_key = ?');
  const removeMember = db.prepare('DELETE FROM inbox_team_members WHERE workspace_id = ? AND team_id = ? AND user_id = ?');
  const addMember = db.prepare('INSERT INTO inbox_team_members(workspace_id, team_id, user_id) VALUES (?, ?, ?)');
  const exists = db.prepare('SELECT name FROM inbox_teams WHERE workspace_id = ? AND id = ?');
  const member = db.prepare('SELECT 1 FROM inbox_team_members WHERE workspace_id = ? AND team_id = ? AND user_id = ?');
  const decode = row => row && { ...row, members: JSON.parse(row.members) };

  async function save(workspace, id, input, actor = null) {
    const name = typeof input.name === 'string' && input.name.trim();
    if (!name || name.length > 70) fail(400, 'Enter a team inbox name of up to 70 characters.');
    const key = name.normalize('NFKC').toLowerCase();
    if (!Array.isArray(input.members) || input.members.some(user => !Number.isSafeInteger(user) || user < 1))
      fail(400, 'Select teammates in this workspace.');
    const members = new Set(input.members);
    return transaction(async () => {
      if (id !== null && !(await exists.get(workspace, id))) fail(404, 'Team inbox not found.');
      const duplicate = await conflict.get(workspace, key);
      if (duplicate && duplicate.id !== id) fail(409, 'A team inbox already uses this name.');
      for (const user of members) if (!(await accounts.assignable(workspace, user))) fail(400, 'Select teammates with full seats in this workspace.');
      if (id === null) id = (await insert.run(workspace, name, key)).lastInsertRowid;
      else await update.run(name, key, workspace, id);
      const current = new Set(decode(await find.get(workspace, id)).members);
      for (const user of current) {
        if (members.has(user)) continue;
        await removeMember.run(workspace, id, user);
        if (actor !== null) await audit(workspace, actor, 'Removed teammate from team inbox', (await accounts.user(user)).name, name);
      }
      for (const user of members) {
        if (current.has(user)) continue;
        await addMember.run(workspace, id, user);
        if (actor !== null) await audit(workspace, actor, 'Added teammate to team inbox', (await accounts.user(user)).name, name);
      }
      return decode(await find.get(workspace, id));
    });
  }

  return {
    list: async workspace => (await query.all(workspace)).map(decode),
    find: async (workspace, id) => decode(await find.get(workspace, id)),
    name: async (workspace, id) => (await exists.get(workspace, id))?.name,
    member: async (workspace, id, user) => Boolean((await member.get(workspace, id, user))),
    save,
  };
}
