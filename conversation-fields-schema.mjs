export function migrateConversationFields(db) {
  db.exec(`
    CREATE TABLE conversation_fields (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      label_key TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('text', 'number', 'date', 'boolean', 'select')),
      options TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(options)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      UNIQUE (workspace_id, id),
      UNIQUE (workspace_id, label_key)
    );
    CREATE TABLE conversation_field_values (
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      field_id INTEGER NOT NULL,
      value TEXT NOT NULL CHECK (json_valid(value)),
      PRIMARY KEY (conversation_id, field_id),
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id, field_id) REFERENCES conversation_fields(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX conversation_fields_by_value
      ON conversation_field_values(workspace_id, field_id, value, conversation_id);
  `);
}
