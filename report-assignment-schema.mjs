export function migrateAssignmentReports(db) {
  db.exec(`
    CREATE TABLE conversation_ownership_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      team_id INTEGER,
      assignee_id INTEGER,
      occurred_at TEXT NOT NULL,
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX conversation_ownership_events_thread ON conversation_ownership_events(conversation_id, occurred_at, id);
    CREATE TABLE conversation_activity_attribution (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      team_id INTEGER
    );
    INSERT INTO conversation_ownership_events (workspace_id, conversation_id, team_id, assignee_id, occurred_at)
      SELECT workspace_id, id, team_id, assignee_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM conversations;
    CREATE TRIGGER conversation_activity_attribution_insert
      AFTER INSERT ON messages WHEN NEW.sender IN ('agent', 'note') AND NEW.author_id IS NOT NULL
    BEGIN
      INSERT INTO conversation_activity_attribution (message_id, team_id)
        SELECT NEW.id, team_id FROM conversations WHERE id = NEW.conversation_id;
    END;
  `);
}
