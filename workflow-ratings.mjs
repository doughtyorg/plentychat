import { someInOrder } from './in-order.mjs';
export function migrateWorkflowRatings(db) {
  db.exec(`
    CREATE TABLE workflow_ratings (
      conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      opens_at INTEGER,
      expires_at INTEGER,
      CHECK ((opens_at IS NULL AND expires_at IS NULL) OR
        (opens_at IS NOT NULL AND expires_at IS NOT NULL AND opens_at < expires_at))
    );
  `);
}

export function readRatingTiming(value) {
  if (!value || typeof value !== 'object' ||
    !Number.isSafeInteger(value.delayMinutes) || value.delayMinutes < 0 || value.delayMinutes > 10080 ||
    !Number.isSafeInteger(value.windowMinutes) || value.windowMinutes < 1 || value.windowMinutes > 43200)
    throw Object.assign(new Error('Set a delay from 0 to 10,080 minutes and a response window from 1 to 43,200 minutes.'), { status: 400 });
  return { delayMinutes: value.delayMinutes, windowMinutes: value.windowMinutes };
}

/**
 * @param {(...args: any[]) => Promise<any>} load
 */
export async function graphRequestsRating(graph, load, visited = new Set()) {
  return (await someInOrder(graph.nodes, async node => {
    if (node.type === 'actions') return node.actions.some(item => item.kind === 'rating');
    if (node.type === 'rules') return node.rules.some(rule => rule.actions.some(item => item.kind === 'rating'));
    if (node.type !== 'call' || visited.has(node.workflowId)) return false;
    visited.add(node.workflowId);
    const linked = await load(node.workflowId);
    return linked && (await graphRequestsRating(linked.graph, load, visited));
  }));
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openWorkflowRatings(db) {
  const manage = db.prepare(`INSERT INTO workflow_ratings(conversation_id, workspace_id) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO NOTHING`);
  const request = db.prepare(`INSERT INTO workflow_ratings(conversation_id, workspace_id, opens_at, expires_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET opens_at = excluded.opens_at, expires_at = excluded.expires_at
    WHERE workflow_ratings.expires_at IS NULL OR workflow_ratings.expires_at <= ?`);
  const find = db.prepare('SELECT opens_at AS opensAt, expires_at AS expiresAt FROM workflow_ratings WHERE workspace_id=? AND conversation_id=?');
  return {
    manage: (workspace, conversation) => manage.run(conversation, workspace),
    async request(workspace, conversation, now, { delayMinutes, windowMinutes }) {
      const at = Date.parse(now);
      const opens = at + delayMinutes * 60_000;
      await request.run(conversation, workspace, opens, opens + windowMinutes * 60_000, at);
    },
    async available(workspace, conversation, now = Date.now()) {
      const row = await find.get(workspace, conversation);
      if (!row) return undefined;
      return row.opensAt !== null && row.opensAt <= now && now < row.expiresAt;
    },
  };
}
