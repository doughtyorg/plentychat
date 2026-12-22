export function migrateConversationRedaction(db) {
  db.exec(`CREATE TABLE conversation_redaction_policies (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    policy TEXT NOT NULL CHECK (json_valid(policy))
  );`);
}
