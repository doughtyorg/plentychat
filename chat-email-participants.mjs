import { newMessageId } from './mail-identifiers.mjs';
import { emailPattern } from './outbound.mjs';

export function migrateChatEmailParticipants(db) {
  db.exec(`
    CREATE TABLE chat_email_participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      address TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      UNIQUE(workspace_id, conversation_id, id),
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE UNIQUE INDEX chat_email_active_participants ON chat_email_participants(workspace_id, conversation_id, address) WHERE active = 1;
    CREATE TABLE chat_email_participant_delivery (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      participant_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      wire_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('queued', 'sending', 'sent', 'failed', 'canceled')),
      due_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY(workspace_id, conversation_id, participant_id)
        REFERENCES chat_email_participants(workspace_id, conversation_id, id) ON DELETE CASCADE
    );
    CREATE INDEX chat_email_participant_due ON chat_email_participant_delivery(due_at, id) WHERE state = 'queued';
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>['isDeveloper']} isDeveloper
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openChatEmailParticipants(db, transaction, audit, delivery, isDeveloper) {
  const conversation = db.prepare(`SELECT p.email FROM conversations c
    JOIN contacts p ON p.id = c.contact_id AND p.workspace_id = c.workspace_id
    WHERE c.workspace_id = ? AND c.id = ? AND c.channel = 'chat' AND c.relay_channel IS NULL AND p.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM company_portal_requests r WHERE r.workspace_id = c.workspace_id AND r.conversation_id = c.id)`);
  const list = db.prepare(`SELECT id, address FROM chat_email_participants WHERE workspace_id = ? AND conversation_id = ? AND active = 1 ORDER BY id`);
  const add = db.prepare('INSERT INTO chat_email_participants(workspace_id, conversation_id, address) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const remove = db.prepare(`UPDATE chat_email_participants SET active = 0 WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND active = 1`);
  const eligible = db.prepare('SELECT address FROM chat_email_participants WHERE workspace_id = ? AND conversation_id = ? AND id = ? AND active = 1');
  const enqueue = db.prepare(`INSERT INTO chat_email_participant_delivery(workspace_id, conversation_id, participant_id, message_id, wire_id, state, due_at)
    VALUES (?, ?, ?, ?, ?, 'queued', ?)`);
  const abandon = db.prepare(`UPDATE chat_email_participant_delivery SET state = 'canceled'
    WHERE workspace_id = ? AND conversation_id = ? AND participant_id = ? AND state = 'queued'`);
  const queued = db.prepare(`SELECT d.id, d.workspace_id AS workspace, d.conversation_id AS conversationId, d.participant_id AS participant, d.wire_id AS wireId,
    d.attempts, p.address, m.body, c.subject, w.name AS workspaceName FROM chat_email_participant_delivery d
    JOIN chat_email_participants p ON p.id = d.participant_id AND p.workspace_id = d.workspace_id AND p.conversation_id = d.conversation_id
    JOIN conversations c ON c.id = d.conversation_id AND c.workspace_id = d.workspace_id JOIN workspaces w ON w.id = d.workspace_id
    JOIN messages m ON m.id = d.message_id AND m.conversation_id = c.id
    WHERE d.state = 'queued' AND p.active = 1 AND d.due_at <= ? ORDER BY d.due_at, d.id LIMIT 1`);
  const sending = db.prepare("UPDATE chat_email_participant_delivery SET state = 'sending', attempts = attempts + 1 WHERE id = ?");
  const finish = db.prepare('UPDATE chat_email_participant_delivery SET state = ?, due_at = ? WHERE id = ? AND state = \'sending\'');
  const recover = db.prepare("UPDATE chat_email_participant_delivery SET state = 'failed' WHERE state = 'sending'");
  const status = db.prepare(`SELECT d.state, d.message_id AS messageId, p.address FROM chat_email_participant_delivery d
    JOIN chat_email_participants p ON p.id = d.participant_id WHERE d.workspace_id = ? AND d.conversation_id = ?`);

  async function requireChat(workspace, id) {
    if ((await isDeveloper(workspace))) fail(409, 'Email delivery is disabled in developer workspaces.');
    const row = await conversation.get(workspace, id);
    if (!row) fail(404, 'Choose an active Messenger conversation.');
    return row;
  }

  async function requireAddress(workspace, id, participant) {
    const record = await requireChat(workspace, id);
    if (!delivery.from || !delivery.emailMode || delivery.emailMode === 'unavailable') fail(409, 'Connect a sender before emailing participants.');
    const row = await eligible.get(workspace, id, participant);
    if (!row) fail(404, 'This email participant is unavailable.');
    if (record.email?.toLowerCase() === row.address) fail(409, 'The original customer already participates in Messenger.');
    return row.address;
  }

  return {
    available: async (workspace, id) => !(await isDeveloper(workspace)) && Boolean((await conversation.get(workspace, id))),
    list: (workspace, id) => list.all(workspace, id),
    status: async (workspace, id) => new Map((await status.all(workspace, id)).map(({ messageId, ...row }) => [messageId, row])),
    async add(workspace, id, actor, input) {
      const address = typeof input === 'string' ? input.trim().toLowerCase() : '';
      if (address.length > 254 || !emailPattern.test(address)) fail(400, 'Enter one valid participant email address.');
      return transaction(async () => {
        const record = await requireChat(workspace, id);
        if (record.email?.toLowerCase() === address) fail(400, 'The original customer already participates in Messenger.');
        const current = await list.all(workspace, id);
        if (current.length >= 10 && !current.some(row => row.address === address))
          fail(400, 'Remove a participant before adding another.');
        const added = await add.run(workspace, id, address);
        if (added.changes) await audit(workspace, actor, 'Added chat email participant', 'Conversation #' + id, 'Participant #' + added.lastInsertRowid);
        return list.all(workspace, id);
      });
    },
    async remove(workspace, id, actor, participant) {
      return transaction(async () => {
        await requireChat(workspace, id);
        if (!(await remove.run(workspace, id, participant)).changes) fail(404, 'This email participant is unavailable.');
        await abandon.run(workspace, id, participant);
        await audit(workspace, actor, 'Removed chat email participant', 'Conversation #' + id, 'Participant #' + participant);
        return list.all(workspace, id);
      });
    },
    requireAddress,
    async enqueue(workspace, conversationId, participant, message, now) {
      await enqueue.run(workspace, conversationId, participant, message, newMessageId(delivery.from), now);
    },
    async claim(now) {
      // The email queue asks every second: it reads first, and takes the database's write lock only for a copy to send.
      if (!(await queued.get(now))) return null;
      return transaction(async () => {
        const job = await queued.get(now);
        if (!job) return null;
        await sending.run(job.id);
        return { ...job, from: delivery.from, replyTo: delivery.replyTo || delivery.from, references: [], attempts: job.attempts + 1 };
      });
    },
    async finish(job, error, now) {
      const code = Number(error?.responseCode);
      if (!error) await finish.run('sent', now, job.id);
      else if (!(await eligible.get(job.workspace, job.conversationId, job.participant))) await finish.run('canceled', now, job.id);
      else if (error.mailLimit) await finish.run('failed', now, job.id);
      else if (code >= 400 && code < 500 && job.attempts < 3) await finish.run('queued', now + job.attempts * 30_000, job.id);
      else await finish.run('failed', now, job.id);
    },
    recover: () => recover.run(),
  };
}
