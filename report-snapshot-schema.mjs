export function migrateReportSnapshots(db) {
  db.exec(`
    CREATE TABLE report_snapshot_schedules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      report_id INTEGER NOT NULL REFERENCES workspace_reports(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id),
      recipients TEXT NOT NULL CHECK(json_valid(recipients)),
      cadence TEXT NOT NULL CHECK(cadence IN ('daily', 'weekly')),
      next_at INTEGER NOT NULL,
      failure TEXT,
      FOREIGN KEY(workspace_id, author_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
    CREATE INDEX report_snapshot_due ON report_snapshot_schedules(next_at, id);
    CREATE TABLE report_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      generated_at INTEGER NOT NULL,
      schedules_id INTEGER REFERENCES report_snapshot_schedules(id) ON DELETE SET NULL,
      view TEXT NOT NULL CHECK(json_valid(view)),
      UNIQUE(workspace_id, id)
    );
    CREATE TABLE report_snapshot_access (
      workspace_id INTEGER NOT NULL,
      snapshot_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      PRIMARY KEY(snapshot_id, user_id),
      FOREIGN KEY(workspace_id, snapshot_id) REFERENCES report_snapshots(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
    CREATE INDEX report_snapshot_visible ON report_snapshot_access(workspace_id, user_id, snapshot_id);
  `);
}
