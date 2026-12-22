import { openConversationErasure } from './contact-erasure.mjs';

export function migrateConversationRetention(db) {
  db.exec(`
    CREATE TABLE retained_conversation_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL,
      facts TEXT NOT NULL CHECK (json_valid(facts))
    );
    CREATE INDEX retained_conversation_metrics_period ON retained_conversation_metrics(workspace_id, started_at);
  `);
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openConversationRetention(db) {
  const save = db.prepare('INSERT INTO retained_conversation_metrics(workspace_id, started_at, facts) VALUES (?, ?, ?)');
  const list = db.prepare(`SELECT id, started_at AS startedAt, facts FROM retained_conversation_metrics
    WHERE workspace_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at DESC, id DESC LIMIT 25001`);

  return {
    async capture(workspace, row) {
      if (!row) return false;
      const { startedAt, channel, status, team, assignee, replies, followups, notes, reopens, firstResponse,
        closure, rating, assignmentMetrics, sla } = row;
      const policy = sla && {
        policyId: sla.policyId, name: sla.name,
        performance: sla.performance.map(({ kind, state, targetMinutes, finishedAt, deadline, author }) =>
          ({ kind, state, targetMinutes, finishedAt, deadline, author })),
      };
      await save.run(workspace, startedAt, JSON.stringify({ channel, status, team, assignee, replies, followups, notes, reopens,
        firstResponse, closure, rating, assignmentMetrics, sla: policy }));
      return true;
    },
    async cohort(workspace, start, finish, asOf) {
      const before = point => point && Date.parse(point.date) < asOf;
      return (await list.all(workspace, start, finish)).map(({ id, startedAt, facts }) => {
        const row = JSON.parse(facts);
        for (const key of ['replies', 'followups', 'notes', 'reopens']) row[key] = row[key].filter(before);
        for (const key of ['firstResponse', 'closure', 'rating']) if (!before(row[key])) delete row[key];
        for (const [key, points] of Object.entries(row.assignmentMetrics ?? {})) row.assignmentMetrics[key] = points.filter(before);
        if (row.sla) row.sla.performance = row.sla.performance.filter(target => (target.finishedAt ?? target.deadline) < asOf);
        return { ...row, id: -id, startedAt, tags: [], conversationTags: [], deleted: true };
      });
    },
  };
}

/**
 * @param {ReturnType<typeof import('./reports.mjs').openReports>} reports
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openConversationDeletion(db, transaction, reports, audit) {
  const exists = db.prepare('SELECT 1 FROM conversations WHERE workspace_id = ? AND id = ?');
  const erase = openConversationErasure(db);
  const removeLinkedTickets = db.prepare(`DELETE FROM tickets WHERE workspace_id = ? AND conversation_id = ? AND NOT EXISTS (
    SELECT 1 FROM tickets linked WHERE linked.workspace_id = tickets.workspace_id AND linked.tracker_id = tickets.id
      AND linked.conversation_id IS NOT tickets.conversation_id)`);

  return (workspace, id, actor, confirmation, retainMetrics) => transaction(async () => {
    if (!(await exists.get(workspace, id))) return null;
    if (confirmation !== String(id)) throw Object.assign(new Error('Confirm the conversation ID to delete it.'), { status: 400 });
    const metricsRetained = retainMetrics && (await reports.captureDeletion(workspace, id));
    await removeLinkedTickets.run(workspace, id);
    await erase(workspace, [id]);
    await audit(workspace, actor, 'Permanently deleted conversation', 'Conversation',
      metricsRetained ? 'Retained reporting metrics' : 'Removed reporting metrics');
    return { deleted: true, metricsRetained };
  });
}
