import { createHash } from 'node:crypto';

export function migrateEmailSideConversations(db) {
  db.exec(`
    CREATE TABLE email_side_conversations (
      workspace_id INTEGER NOT NULL,
      parent_id INTEGER NOT NULL,
      side_id INTEGER NOT NULL PRIMARY KEY,
      source_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      kind TEXT NOT NULL CHECK(kind IN ('forward', 'side')),
      FOREIGN KEY(workspace_id, parent_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, side_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
      CHECK(parent_id <> side_id)
    );
    CREATE INDEX email_side_by_parent ON email_side_conversations(workspace_id, parent_id, side_id);
  `);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./email-inbox.mjs').openEmailInbox>['startQueued']} startEmail
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openEmailSideConversations(db, transaction, startEmail) {
  const parent = db.prepare(`SELECT c.id, e.mailbox, COALESCE(e.address, p.email) AS address
    FROM conversations c LEFT JOIN email_threads e ON e.workspace_id = c.workspace_id AND e.conversation_id = c.id
    JOIN contacts p ON p.id = c.contact_id AND p.workspace_id = c.workspace_id
    WHERE c.workspace_id = ? AND c.id = ?`);
  const source = db.prepare(`SELECT m.id, m.body, m.created_at AS createdAt, c.subject, m.sender,
    CASE WHEN m.sender = 'agent' THEN COALESCE(e.delivery_from, t.mailbox) ELSE t.address END AS address
    FROM messages m JOIN email_items e ON e.message_id = m.id JOIN conversations c ON c.id = m.conversation_id AND c.workspace_id = e.workspace_id
    JOIN email_threads t ON t.workspace_id = c.workspace_id AND t.conversation_id = c.id
    WHERE c.workspace_id = ? AND c.id = ? AND m.id = ? AND c.channel = 'email' AND m.sender IN ('customer', 'agent')
      AND (e.state IS NULL OR e.state = 'sent')`);
  const children = db.prepare(`SELECT c.id, c.subject, c.status, c.updated_at AS updatedAt, e.address, r.kind
    FROM email_side_conversations r JOIN conversations c ON c.workspace_id = r.workspace_id AND c.id = r.side_id
    JOIN email_threads e ON e.workspace_id = c.workspace_id AND e.conversation_id = c.id
    WHERE r.workspace_id = ? AND r.parent_id = ? ORDER BY c.updated_at DESC, c.id DESC`);
  const child = db.prepare(`SELECT c.id, c.subject, r.kind FROM email_side_conversations r
    JOIN conversations c ON c.workspace_id = r.workspace_id AND c.id = r.parent_id WHERE r.workspace_id = ? AND r.side_id = ?`);
  const attach = db.prepare(`INSERT INTO email_side_conversations(workspace_id, parent_id, side_id, source_message_id, kind)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(side_id) DO NOTHING`);

  async function preview(workspace, conversation, id) {
    const record = await source.get(workspace, conversation, id);
    if (!record) fail(404, 'Choose a sent or received email in this conversation.');
    const revision = createHash('sha256').update(JSON.stringify([workspace, conversation, record])).digest('base64url');
    return { ...record, revision };
  }

  return {
    preview,
    async details(workspace, conversation) {
      return { sideThreads: await children.all(workspace, conversation), parentThread: (await child.get(workspace, conversation)) ?? null };
    },
    async start(workspace, conversation, actor, { address, subject, body, requestId, messageId, revision }, mailbox) {
      return transaction(async () => {
        const context = await parent.get(workspace, conversation);
        if (!context) fail(404, 'Conversation not found.');
        if ((await child.get(workspace, conversation))) fail(409, 'Start a side conversation from the original request.');
        const replyAddress = context.mailbox || mailbox;
        if ([context.address, replyAddress].some(value => value?.toLowerCase() === address))
          fail(400, 'Choose a collaborator outside the customer thread.');
        const selected = messageId === undefined ? null : (await preview(workspace, conversation, messageId));
        if (selected && selected.revision !== revision) fail(409, 'The selected email changed. Review it again before forwarding.');
        const quote = selected && ['---------- Forwarded email ----------', `From: ${selected.address}`, `Subject: ${selected.subject}`,
          `Date: ${selected.createdAt}`, '', selected.body].join('\n');
        const nonce = selected ? `forward:${conversation}:${selected.id}:${requestId}` : `side:${conversation}:${requestId}`;
        const id = await startEmail(workspace, actor, { address, subject, body: [body, quote].filter(Boolean).join('\n\n'),
          requestId: nonce }, replyAddress);
        await attach.run(workspace, conversation, id, messageId ?? null, selected ? 'forward' : 'side');
        return id;
      });
    },
  };
}
