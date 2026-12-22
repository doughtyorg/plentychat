// Emails of one thread can land in different conversations: a conversation belongs to one address, so when a supplier
// answers a customer and copies support, the supplier's email starts a conversation of its own. This keeps which
// conversations continue the same email thread, going by the message ids each email refers to. They are linked, never
// merged: a reply goes to one address, and joining them could send a supplier's reply to a customer.

// An id that more than 20 conversations share, as a broken or hostile sender can send, says nothing about a thread.
// CROSS JOIN keeps SQLite from reading every email again for each id.
export function migrateRelatedEmails(db) {
  if (!db.prepare('PRAGMA table_info(email_items)').all().some(column => column.name === 'recipients_json'))
    db.exec('ALTER TABLE email_items ADD COLUMN recipients_json TEXT CHECK(recipients_json IS NULL OR json_valid(recipients_json))');
  db.exec(`
    CREATE INDEX IF NOT EXISTS email_items_by_wire ON email_items(workspace_id, wire_id) WHERE wire_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS email_items_by_provider ON email_items(workspace_id, provider_id) WHERE provider_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS related_email_conversations (
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      related_id INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, conversation_id, related_id),
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, related_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
      CHECK(conversation_id <> related_id)
    );
    CREATE INDEX IF NOT EXISTS related_email_by_related ON related_email_conversations(workspace_id, related_id);
    INSERT OR IGNORE INTO related_email_conversations(workspace_id, conversation_id, related_id)
      WITH sent AS (SELECT e.workspace_id, e.wire_id AS ref, m.conversation_id FROM email_items e JOIN messages m ON m.id = e.message_id
          WHERE e.wire_id IS NOT NULL
        UNION SELECT e.workspace_id, e.provider_id, m.conversation_id FROM email_items e JOIN messages m ON m.id = e.message_id
          WHERE e.provider_id IS NOT NULL),
      threads AS MATERIALIZED (SELECT workspace_id, ref FROM sent GROUP BY workspace_id, ref HAVING COUNT(*) <= 20)
      SELECT r.workspace_id, r.conversation_id, s.conversation_id
      FROM (SELECT e.workspace_id, m.conversation_id, ref.value AS ref
        FROM email_items e JOIN messages m ON m.id = e.message_id, json_each(e.references_json) ref WHERE e.ingest_key IS NOT NULL) r
      CROSS JOIN threads t ON t.workspace_id = r.workspace_id AND t.ref = r.ref
      CROSS JOIN sent s ON s.workspace_id = t.workspace_id AND s.ref = t.ref
      WHERE s.conversation_id <> r.conversation_id;
  `);
}

// The newest references come first. A long thread's newest ones find its conversations.
const checkedReferences = 50;

/** @param {import('./db.mjs').Database} db */
export function openRelatedEmails(db) {
  const link = db.prepare(`INSERT INTO related_email_conversations(workspace_id, conversation_id, related_id)
    SELECT ?, ?, found.id FROM (
      SELECT m.conversation_id AS id FROM json_each(?) ref JOIN email_items e ON e.workspace_id = ? AND e.wire_id = ref.value
        JOIN messages m ON m.id = e.message_id
      UNION SELECT m.conversation_id FROM json_each(?) ref JOIN email_items e ON e.workspace_id = ? AND e.provider_id = ref.value
        JOIN messages m ON m.id = e.message_id) found
    WHERE found.id <> ? ORDER BY found.id DESC LIMIT 20 ON CONFLICT DO NOTHING`);
  // Side emails already have their own links in the Desk.
  const list = db.prepare(`SELECT c.id, c.subject, c.status, p.name, t.address FROM (
      SELECT related_id AS id FROM related_email_conversations WHERE workspace_id = ? AND conversation_id = ?
      UNION SELECT conversation_id FROM related_email_conversations WHERE workspace_id = ? AND related_id = ?) found
    JOIN conversations c ON c.id = found.id AND c.workspace_id = ? JOIN contacts p ON p.id = c.contact_id
    LEFT JOIN email_threads t ON t.conversation_id = c.id
    WHERE NOT EXISTS (SELECT 1 FROM email_side_conversations s WHERE s.workspace_id = c.workspace_id
      AND ((s.parent_id = c.id AND s.side_id = ?) OR (s.side_id = c.id AND s.parent_id = ?)))
    ORDER BY c.updated_at DESC, c.id DESC LIMIT 5`);

  return {
    /** Runs in the transaction that files the email. */
    async link(workspace, conversation, references) {
      if (!references.length) return;
      const refs = JSON.stringify(references.slice(0, checkedReferences));
      await link.run(workspace, conversation, refs, workspace, refs, workspace, conversation);
    },
    list: (workspace, conversation) => list.all(workspace, conversation, workspace, conversation, workspace, conversation, conversation),
  };
}
