export function migrateWorkspaceSecurity(db) {
  db.exec(`
    CREATE TABLE workspace_access_policies (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      session_minutes INTEGER NOT NULL CHECK(session_minutes BETWEEN 1 AND 20160),
      desk_networks TEXT NOT NULL CHECK(json_valid(desk_networks)),
      api_networks TEXT NOT NULL CHECK(json_valid(api_networks))
    );
    CREATE TABLE workspace_teammate_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      actor_id INTEGER NOT NULL,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      subject TEXT NOT NULL,
      detail TEXT NOT NULL,
      occurred_at INTEGER NOT NULL
    );
    CREATE INDEX workspace_teammate_audit_latest ON workspace_teammate_audit(workspace_id, id DESC);
  `);
}
