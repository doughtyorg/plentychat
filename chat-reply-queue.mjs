import { createHash, randomUUID } from 'node:crypto';

export function migrateChatReplyQueue(db) {
  db.exec(`
    ALTER TABLE workspaces ADD COLUMN chat_undo_seconds INTEGER NOT NULL DEFAULT 0 CHECK (chat_undo_seconds BETWEEN 0 AND 60);
    CREATE TABLE chat_reply_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      digest TEXT NOT NULL,
      payload TEXT CHECK (payload IS NULL OR json_valid(payload)),
      due INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sent', 'canceled', 'failed')),
      error TEXT,
      UNIQUE(workspace_id, conversation_id, author_id, request_id)
    );
    CREATE INDEX chat_reply_due ON chat_reply_queue(due, id) WHERE state = 'pending';
    CREATE INDEX chat_reply_author ON chat_reply_queue(workspace_id, conversation_id, author_id, id) WHERE state IN ('pending', 'failed');
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {(...args: any[]) => Promise<any>} deliver
 * @param {(...args: any[]) => Promise<any>} prepare
 */
export function openChatReplyQueue(db, transaction, prepare, deliver) {
  const setting = db.prepare('SELECT chat_undo_seconds AS seconds FROM workspaces WHERE id = ?');
  const saveSetting = db.prepare('UPDATE workspaces SET chat_undo_seconds = ? WHERE id = ?');
  const insert = db.prepare(`INSERT INTO chat_reply_queue(workspace_id, conversation_id, author_id, request_id, digest, payload, due, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending') RETURNING id, state`);
  const recordSent = db.prepare(`INSERT INTO chat_reply_queue(workspace_id, conversation_id, author_id, request_id, digest, due, state)
    VALUES (?, ?, ?, ?, ?, ?, 'sent')`);
  const byRequest = db.prepare(`SELECT id, digest, state FROM chat_reply_queue
    WHERE workspace_id = ? AND conversation_id = ? AND author_id = ? AND request_id = ?`);
  const forAuthor = db.prepare(`SELECT id, payload, due, state, error FROM chat_reply_queue
    WHERE workspace_id = ? AND conversation_id = ? AND author_id = ? AND state IN ('pending', 'failed') ORDER BY id`);
  const byId = db.prepare(`SELECT workspace_id AS workspace, conversation_id AS conversation, author_id AS author,
    payload, state, due FROM chat_reply_queue WHERE id = ?`);
  const dueRows = db.prepare("SELECT id FROM chat_reply_queue WHERE state = 'pending' AND due <= ? ORDER BY due, id LIMIT 100");
  const finish = db.prepare('UPDATE chat_reply_queue SET state = ?, payload = ?, error = ? WHERE id = ?');

  async function setDelay(workspace, seconds) {
    if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 60) fail(400, 'Choose an undo window from 0 to 60 seconds.');
    await saveSetting.run(seconds, workspace);
    return { seconds };
  }

  const requestDigest = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');

  async function schedule(workspace, conversation, author, requestId, input) {
    const digest = requestDigest(input);
    const previous = requestId && (await byRequest.get(workspace, conversation, author, requestId));
    if (previous) {
      if (previous.digest !== digest) fail(409, 'This reply identifier already belongs to different content.');
      return { id: previous.id, state: previous.state };
    }
    const seconds = (await setting.get(workspace)).seconds;
    if (!seconds) return null;
    const payload = await prepare(workspace, conversation, author, input);
    if (!payload) return null;
    return insert.get(workspace, conversation, author, requestId ?? randomUUID(), digest, JSON.stringify(payload), Date.now() + seconds * 1000);
  }

  async function undo(workspace, conversation, author, id) {
    return transaction(async () => {
      const row = await byId.get(id);
      if (!row || row.workspace !== workspace || row.conversation !== conversation || row.author !== author)
        fail(404, 'Queued reply not found.');
      if (row.state === 'canceled') return { empty: true };
      if (row.state === 'sent' || (row.state === 'pending' && row.due <= Date.now())) fail(409, 'The undo window has ended.');
      const { body, articles, replyToMessageId, attachments } = JSON.parse(row.payload);
      await finish.run('canceled', null, null, id);
      return { body, articles, replyToMessageId, ...(attachments?.length && { attachments }) };
    });
  }

  async function available(workspace, conversation, author) {
    return (await forAuthor.all(workspace, conversation, author)).map(({ id, payload, due, state, error }) => {
      const { body, attachments } = JSON.parse(payload);
      return { id, due, state, body, ...(attachments?.length && { files: attachments.length }), ...(error && { error }) };
    });
  }

  async function flush(now) {
    const workspaces = new Set();
    for (const { id } of (await dueRows.all(now))) {
      const changed = await transaction(async () => {
        const row = await byId.get(id);
        if (!row || row.state !== 'pending' || row.due > now) return null;
        try {
          if (!(await deliver(row.workspace, row.conversation, row.author, JSON.parse(row.payload)))) fail(404, 'This conversation is unavailable.');
        } catch (error) {
          if (!Number.isInteger(error.status) || error.status < 400 || error.status >= 500) throw error;
          await finish.run('failed', row.payload, error.message, id);
          return row.workspace;
        }
        await finish.run('sent', null, null, id);
        return row.workspace;
      });
      if (changed) workspaces.add(changed);
    }
    return workspaces;
  }

  return { delay: workspace => setting.get(workspace), setDelay,
    enqueue: (...args) => transaction(async () => schedule(...args)), schedule, undo, available, flush,
    recordSent: (workspace, conversation, author, requestId, input) =>
      recordSent.run(workspace, conversation, author, requestId, requestDigest(input), Date.now()) };
}
