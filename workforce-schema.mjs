export function migrateWorkforce(db) {
  db.exec(`
    CREATE TABLE workforce_streams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      expected REAL NOT NULL CHECK(expected BETWEEN 0 AND 10000),
      productivity REAL NOT NULL CHECK(productivity BETWEEN 0.01 AND 10000),
      UNIQUE(workspace_id, name),
      UNIQUE(workspace_id, id)
    );
    CREATE TABLE workforce_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      stream_id INTEGER,
      name TEXT NOT NULL COLLATE NOCASE,
      productive INTEGER NOT NULL CHECK(productive IN (0, 1)),
      UNIQUE(workspace_id, name),
      UNIQUE(workspace_id, id),
      CHECK(productive = 0 OR stream_id IS NOT NULL),
      FOREIGN KEY(workspace_id, stream_id) REFERENCES workforce_streams(workspace_id, id)
    );
    CREATE TABLE workforce_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      pattern TEXT NOT NULL CHECK(json_valid(pattern)),
      UNIQUE(workspace_id, name)
    );
    CREATE TABLE workforce_shifts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL,
      activity_id INTEGER NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL CHECK(ends_at > starts_at),
      source TEXT NOT NULL CHECK(source IN ('manual', 'template', 'import')),
      FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, activity_id) REFERENCES workforce_activities(workspace_id, id),
      UNIQUE(workspace_id, user_id, starts_at)
    );
    CREATE INDEX workforce_shifts_schedule ON workforce_shifts(workspace_id, starts_at);
    CREATE TABLE workforce_forecast_overrides (
      workspace_id INTEGER NOT NULL,
      stream_id INTEGER NOT NULL,
      starts_at INTEGER NOT NULL CHECK(starts_at % 3600000 = 0),
      expected REAL NOT NULL CHECK(expected BETWEEN 0 AND 10000),
      PRIMARY KEY(workspace_id, stream_id, starts_at),
      FOREIGN KEY(workspace_id, stream_id) REFERENCES workforce_streams(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE workforce_status_events (
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      starts_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('active', 'away', 'call', 'wrap')),
      PRIMARY KEY(workspace_id, user_id, starts_at),
      FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
    CREATE TABLE workforce_status_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL CHECK(ends_at > starts_at),
      status TEXT NOT NULL CHECK(status IN ('active', 'away', 'call', 'wrap')),
      FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE,
      UNIQUE(workspace_id, user_id, starts_at)
    );
  `);
}
