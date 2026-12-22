export function migrateConversationMerge(db) {
  db.exec(`
    CREATE TABLE conversation_merges (
      workspace_id INTEGER NOT NULL,
      previous_id INTEGER NOT NULL,
      survivor_id INTEGER NOT NULL,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      occurred_at TEXT NOT NULL,
      PRIMARY KEY(workspace_id, previous_id),
      FOREIGN KEY(workspace_id, survivor_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX conversation_merge_survivor ON conversation_merges(workspace_id, survivor_id);
  `);
}

export function migrateStableRecordIds(db) {
  db.exec(`
    CREATE TABLE stable_record_ids (kind TEXT PRIMARY KEY, latest INTEGER NOT NULL);
    INSERT INTO stable_record_ids VALUES ('contact', max(
      (SELECT COALESCE(MAX(id), 0) FROM contacts),
      (SELECT COALESCE(MAX(contact_id), 0) FROM contact_changes)));
    INSERT INTO stable_record_ids VALUES ('conversation', max(
      (SELECT COALESCE(MAX(id), 0) FROM conversations),
      (SELECT COALESCE(MAX(previous_id), 0) FROM conversation_merges)));
    CREATE TRIGGER advance_contact_id AFTER INSERT ON contacts BEGIN
      UPDATE stable_record_ids SET latest = max(latest, NEW.id) WHERE kind = 'contact';
    END;
    CREATE TRIGGER advance_conversation_id AFTER INSERT ON conversations BEGIN
      UPDATE stable_record_ids SET latest = max(latest, NEW.id) WHERE kind = 'conversation';
    END;
  `);
}
