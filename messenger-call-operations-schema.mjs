export function migrateMessengerCallOperations(db) {
  db.exec(`
    CREATE TABLE messenger_call_sessions (
      id TEXT PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL,
      teammate_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      mode TEXT NOT NULL CHECK(mode IN ('voice', 'video')),
      direction TEXT NOT NULL CHECK(direction IN ('incoming', 'outgoing')),
      phase TEXT NOT NULL CHECK(phase IN ('waiting', 'invited', 'connecting', 'live', 'wrapping', 'ended')),
      started_at INTEGER NOT NULL,
      answered_at INTEGER,
      ended_at INTEGER,
      outcome TEXT CHECK(outcome IN ('answered', 'missed', 'abandoned', 'declined', 'canceled', 'interrupted'))
    );
    CREATE INDEX messenger_call_operations_live ON messenger_call_sessions(workspace_id, team_id, phase, started_at);
    CREATE INDEX messenger_call_operations_history ON messenger_call_sessions(workspace_id, ended_at, teammate_id);
    CREATE TABLE messenger_call_participants (
      call_id TEXT NOT NULL REFERENCES messenger_call_sessions(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('agent', 'customer')),
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      joined_at INTEGER NOT NULL,
      connected_at INTEGER,
      left_at INTEGER,
      PRIMARY KEY(call_id, role)
    );
    CREATE TABLE messenger_call_dashboards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL,
      cards TEXT NOT NULL CHECK(json_valid(cards)),
      UNIQUE(workspace_id, user_id, name_key),
      FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
  `);
}
