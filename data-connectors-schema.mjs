export function migrateDataConnectors(db) {
  db.exec(`CREATE TABLE workspace_data_connectors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    credential TEXT NOT NULL,
    input_key TEXT NOT NULL,
    field_mapping TEXT NOT NULL CHECK(json_valid(field_mapping)),
    authorized_at INTEGER,
    authorized_by INTEGER REFERENCES users(id),
    revision INTEGER NOT NULL DEFAULT 1,
    UNIQUE(workspace_id,name COLLATE NOCASE)
  );`);
}
