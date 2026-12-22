export function migrateWorkflows(db) {
  db.exec(`
    CREATE TABLE workflow_definitions (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      graph TEXT NOT NULL,
      live_graph TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      live_revision INTEGER,
      active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
      position INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX workflow_workspace_order ON workflow_definitions (workspace_id, position, id);

    CREATE TABLE workflow_runs (
      id INTEGER PRIMARY KEY,
      workflow_id INTEGER NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('completed', 'failed', 'skipped')),
      trace TEXT NOT NULL,
      detail TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (workflow_id, message_id)
    );
    CREATE INDEX workflow_recent_runs ON workflow_runs (workflow_id, id DESC);
  `);
}
