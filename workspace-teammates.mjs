function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateTeammateInboxScopes(db) {
  db.exec(`CREATE TABLE teammate_inbox_scopes (
    workspace_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL,
    PRIMARY KEY (workspace_id, user_id),
    FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
  );
  CREATE INDEX teammate_inbox_scopes_team ON teammate_inbox_scopes(team_id);`);
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {(...args: any[]) => Promise<any>} unassign
 */
export function openWorkspaceTeammates(db, transaction, accounts, audit, unassign) {
  const owners = db.prepare("SELECT COUNT(*) AS count FROM active_memberships WHERE workspace_id = ? AND role = 'owner'");
  const remove = db.prepare('UPDATE memberships SET revoked_at = ?, active_since = ? WHERE workspace_id = ? AND user_id = ?');
  const expire = db.prepare('UPDATE memberships SET active_since = MAX(active_since, ?) WHERE workspace_id = ? AND user_id = ?');
  const removeInboxTeams = db.prepare('DELETE FROM inbox_team_members WHERE workspace_id = ? AND user_id = ?');
  const removeNoticeOwner = db.prepare('DELETE FROM workspace_notice_owners WHERE workspace_id = ? AND user_id = ?');
  const listMentions = db.prepare(`SELECT c.id, c.subject, c.status, c.updated_at AS updatedAt, p.name AS customer
    FROM conversations c JOIN contacts p ON p.id = c.contact_id AND p.workspace_id = c.workspace_id
    WHERE c.workspace_id = $workspace AND EXISTS (SELECT 1 FROM messages m JOIN mentions n ON n.message_id = m.id
      WHERE m.conversation_id = c.id AND n.user_id = $user)
    ORDER BY c.updated_at DESC, c.id DESC LIMIT 100`);
  const mentionedThread = db.prepare(`SELECT 1 FROM messages m JOIN mentions n ON n.message_id = m.id
    JOIN conversations c ON c.id = m.conversation_id WHERE c.workspace_id = ? AND c.id = ? AND n.user_id = ? LIMIT 1`);
  const findScope = db.prepare(`SELECT s.team_id AS teamId,t.name AS team FROM teammate_inbox_scopes s
    LEFT JOIN inbox_teams t ON t.workspace_id=s.workspace_id AND t.id=s.team_id
    WHERE s.workspace_id=? AND s.user_id=?`);
  const findTeam = db.prepare('SELECT name FROM inbox_teams WHERE workspace_id=? AND id=?');
  const saveScope = db.prepare(`INSERT INTO teammate_inbox_scopes(workspace_id,user_id,team_id) VALUES (?,?,?)
    ON CONFLICT(workspace_id,user_id) DO UPDATE SET team_id=excluded.team_id`);
  const clearScope = db.prepare('DELETE FROM teammate_inbox_scopes WHERE workspace_id=? AND user_id=?');
  const teamThread = db.prepare('SELECT 1 FROM conversations WHERE workspace_id=? AND id=? AND team_id=?');
  const listTeam = db.prepare(`SELECT c.id,c.subject,c.status,c.updated_at AS updatedAt,p.name AS customer
    FROM conversations c JOIN contacts p ON p.id=c.contact_id AND p.workspace_id=c.workspace_id
    WHERE c.workspace_id=$workspace AND c.team_id=$team
        AND ($query='' OR instr(inbox_lower(c.subject),inbox_lower($query))>0 OR instr(inbox_lower(p.name),inbox_lower($query))>0
          OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND instr(inbox_lower(m.body),inbox_lower($query))>0))
    ORDER BY c.updated_at DESC,c.id DESC LIMIT 100`);

  async function inboxScope(workspace, actor, subject) {
    if ((await accounts.member(workspace, actor))?.role !== 'owner') fail(403,'Only workspace owners can manage teammate access.');
    if ((await accounts.member(workspace, subject))?.seat !== 'limited') fail(404,'Limited Inbox teammate not found.');
    return (await findScope.get(workspace,subject)) || null;
  }

  async function setInboxScope(workspace, actor, subject, teamId) {
    return transaction(async () => {
      await inboxScope(workspace,actor,subject);
      if (teamId === null) await clearScope.run(workspace,subject);
      else {
        if (!Number.isSafeInteger(teamId) || teamId<1 || !(await findTeam.get(workspace,teamId))) fail(400,'Choose an Inbox team from this workspace.');
        await saveScope.run(workspace,subject,teamId);
      }
      const scope = (await findScope.get(workspace,subject)) || null;
      await audit(workspace,actor,'Changed teammate Inbox access',(await accounts.user(subject)).name,scope?.team || 'Conversation mentions');
      return scope;
    });
  }

  async function manage(workspace, actor, subject, offboard) {
    return transaction(async () => {
      if ((await accounts.member(workspace, actor))?.role !== 'owner') fail(403, 'Only workspace owners can manage teammate access.');
      const teammate = await accounts.member(workspace, subject);
      if (!teammate) fail(404, 'Teammate not found in this workspace.');
      if (offboard && teammate.role === 'owner' && (await owners.get(workspace)).count <= 1)
        fail(409, 'Keep at least one owner in the workspace.');
      if (actor === subject) fail(409, 'Ask another owner to manage your workspace access.');
      const now = Date.now();
      if (offboard) {
        await remove.run(now, now, workspace, subject);
        await clearAssignments(workspace, actor, subject, now);
      } else await expire.run(now + 1, workspace, subject);
      await audit(workspace, actor, offboard ? 'Removed teammate access' : 'Revoked teammate sessions', (await accounts.user(subject)).name,
        offboard ? 'Workspace access removed and active Inbox assignments cleared' : 'A new sign-in is required for this workspace');
      return { teammates: await accounts.members(workspace) };
    });
  }

  async function clearAssignments(workspace, actor, subject, now) { return transaction(async () => {
    await removeInboxTeams.run(workspace, subject);
    await removeNoticeOwner.run(workspace, subject);
    await clearScope.run(workspace, subject);
    await unassign(workspace, actor, subject, new Date(now).toISOString());
  }); }

  // SCIM applies identity, group and workspace changes in one transaction.
  async function syncProvisionedSeat(workspace, actor, subject, next, now) { return transaction(async () => {
    if ((await accounts.member(workspace, actor))?.role !== 'owner') fail(403, 'An active workspace owner must authorize provisioning.');
    const current = await accounts.member(workspace, subject);
    if (current?.role === next?.role && current?.seat === next?.seat) return false;
    if (current?.role === 'owner' && next?.role !== 'owner' && (await owners.get(workspace)).count <= 1)
      fail(409, 'Keep at least one owner in the workspace.');
    if (next) await accounts.setProvisionedMembership(workspace, subject, next.role, next.seat, now + 1);
    else await remove.run(now, now, workspace, subject);
    if (current && (!next || current.seat === 'full' && next.seat === 'limited')) await clearAssignments(workspace, actor, subject, now);
    else if (current?.role === 'owner' && next?.role !== 'owner') await removeNoticeOwner.run(workspace, subject);
    await audit(workspace, actor, 'SCIM changed teammate access', (await accounts.user(subject)).name,
      next ? `${next.role === 'owner' ? 'Owner' : 'Member'} · ${next.seat === 'full' ? 'Full seat' : 'Limited seat'}` : 'Workspace access removed');
    return true;
  }); }

  return {
    manage, syncProvisionedSeat, inboxScope, setInboxScope,
    async inbox(workspace,user,query) {
      return transaction(async () => {
        const scope=await findScope.get(workspace,user);
        return { scope:scope || null,conversations:scope ? (await listTeam.all({workspace,team:scope.teamId,query})) : (await listMentions.all({workspace,user})) };
      });
    },
    async canCollaborate(workspace,user,thread,teamOnly=false) {
      const scope=await findScope.get(workspace,user);
      return Boolean(scope ? (await teamThread.get(workspace,thread,scope.teamId)) : !teamOnly && (await mentionedThread.get(workspace,thread,user)));
    },
  };
}
