import { randomBytes, randomUUID } from 'node:crypto';

export function migrateWorkflowChoices(db) {
  db.exec(`
    CREATE TABLE workflow_choices (
      id TEXT PRIMARY KEY,
      workflow_run_id INTEGER NOT NULL UNIQUE REFERENCES workflow_runs(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      graph TEXT NOT NULL,
      due_at INTEGER NOT NULL
    );
    CREATE INDEX workflow_choices_due ON workflow_choices(due_at);
  `);
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openWorkflowChoices(db) {
  const select = `SELECT id, workflow_run_id AS runId, conversation_id AS conversationId, workspace_id AS workspaceId,
    node_id AS nodeId, graph, due_at AS dueAt FROM workflow_choices`;
  const lookup = db.prepare(select + ' WHERE workspace_id=? AND conversation_id=?');
  const byId = db.prepare(select + ' WHERE id=?');
  const byRun = db.prepare(select + ' WHERE workflow_run_id=?');
  const lookupDue = db.prepare(select + ' WHERE due_at<=? ORDER BY due_at,id LIMIT 100');
  const insert = db.prepare(`INSERT INTO workflow_choices(id,workflow_run_id,conversation_id,workspace_id,node_id,graph,due_at)
    VALUES (?,?,?,?,?,?,?)`);
  const erase = db.prepare('DELETE FROM workflow_choices WHERE id=?');
  const findConversation = db.prepare('SELECT status, channel FROM conversations WHERE workspace_id=? AND id=?');
  function decode(row) {
    if (!row) return null;
    const graph = JSON.parse(row.graph);
    return { ...row, graph, node: graph.nodes.find(node => node.id === row.nodeId) };
  }
  async function open(workspace, conversation, runId, graph, nodeId, now) {
    const { type, timeoutMinutes } = graph.nodes.find(node => node.id === nodeId);
    const id = type === 'callback' ? randomBytes(32).toString('base64url') : randomUUID();
    await insert.run(id, runId, conversation, workspace, nodeId, JSON.stringify(graph),
      Date.parse(now) + timeoutMinutes * 60_000);
    return id;
  }
  async function visible(workspace, conversation, now = Date.now()) {
    const row = decode(await lookup.get(workspace, conversation));
    if (!row || row.node.type !== 'choice' || row.dueAt <= now) return null;
    return { id: row.id, dueAt: row.dueAt, options: row.node.options.map(option => option.label) };
  }
  async function current(workspace, conversation, id, at) {
    const row = decode(await lookup.get(workspace, conversation));
    return row && row.node.type === 'choice' && row.id === id && row.dueAt > at ? row : null;
  }

  async function verification(workspace, conversation, id, at) {
    const row=decode(await lookup.get(workspace,conversation));
    return row && row.node.type==='verify-email' && (id===null || row.id===id) && row.dueAt>at ? row : null;
  }

  async function callback(id, now) {
    const row = decode(await byId.get(id));
    return row && row.node.type === 'callback' && row.dueAt > now ? row : null;
  }

  async function callbackForRun(id, now = Date.now()) {
    const row = decode(await byRun.get(id));
    return row && row.node.type === 'callback' && row.dueAt > now ? { token: row.id, expiresAt: row.dueAt } : null;
  }

  return { open, visible, current, verification, pending: async (workspace, conversation) => Boolean((await lookup.get(workspace, conversation))),
    callback, callbackForRun,
    hasCustomerPrompt: async (workspace, conversation) => ['choice','verify-email'].includes(decode(await lookup.get(workspace, conversation))?.node.type),
    due: async now => (await lookupDue.all(now)).map(decode), dismiss: id => erase.run(id),
    thread: (workspace, conversation) => findConversation.get(workspace, conversation) };
}
