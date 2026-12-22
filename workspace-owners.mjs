function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function address(input) {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input !== 'string' || input.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.trim()))
    fail(400, 'Enter a valid service notice email address.');
  return input.trim();
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkspaceOwners(db, transaction, accounts) {
  const list = db.prepare(`SELECT s.user_id AS id, u.name, u.username, s.notice_email AS email, s.nominated_at AS nominatedAt
    FROM workspace_notice_owners s JOIN users u ON u.id = s.user_id
    WHERE s.workspace_id = ? ORDER BY s.nominated_at, s.user_id`);
  const has = db.prepare('SELECT 1 FROM workspace_notice_owners WHERE workspace_id = ? AND user_id = ?');
  const insert = db.prepare(`INSERT INTO workspace_notice_owners (workspace_id, user_id, notice_email, nominated_at)
    VALUES (?, ?, ?, ?)`);
  const update = db.prepare('UPDATE workspace_notice_owners SET notice_email = ? WHERE workspace_id = ? AND user_id = ?');
  const remove = db.prepare('DELETE FROM workspace_notice_owners WHERE workspace_id = ? AND user_id = ?');
  const count = db.prepare('SELECT COUNT(*) AS total FROM workspace_notice_owners WHERE workspace_id = ?');

  async function read(workspace) {
    const owners = await list.all(workspace);
    const nominated = new Set(owners.map(owner => owner.id));
    const eligible = (await accounts.members(workspace)).filter(member => !nominated.has(member.id))
      .map(({ id, name, username }) => ({ id, name, username }));
    return { owners, eligible };
  }

  async function nominate(workspace, input) {
    const { userId, email } = input ?? {};
    if (!Number.isSafeInteger(userId) || userId < 1) fail(400, 'Choose a teammate in this workspace.');
    const destination = address(email);
    return transaction(async () => {
      if (!(await accounts.member(workspace, userId))) fail(400, 'Choose a teammate in this workspace.');
      if ((await has.get(workspace, userId))) fail(409, 'This teammate is already a workspace owner for service notices.');
      await insert.run(workspace, userId, destination, new Date().toISOString());
      return read(workspace);
    });
  }

  async function edit(workspace, userId, input) {
    if (!Object.hasOwn(input ?? {}, 'email')) fail(400, 'Supply the notice email to update.');
    const email = address(input.email);
    return transaction(async () => {
      if (!(await has.get(workspace, userId))) fail(404, 'Workspace owner not found.');
      await update.run(email, workspace, userId);
      return read(workspace);
    });
  }

  async function revoke(workspace, userId) {
    return transaction(async () => {
      if (!(await has.get(workspace, userId))) fail(404, 'Workspace owner not found.');
      if ((await count.get(workspace)).total <= 1) fail(409, 'Nominate another workspace owner before removing this one.');
      await remove.run(workspace, userId);
      return read(workspace);
    });
  }

  return { read, nominate, edit, revoke };
}
