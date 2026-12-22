const wrapTable = `
  CREATE TABLE inbox_channel_wrapup (
    id INTEGER PRIMARY KEY,
    workspace_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    team_id INTEGER REFERENCES inbox_teams(id) ON DELETE CASCADE,
    channel TEXT NOT NULL CHECK (channel IN ('chat', 'email')),
    until_at TEXT NOT NULL,
    FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
  );
  CREATE INDEX inbox_channel_wrapup_active_idx ON inbox_channel_wrapup(workspace_id, user_id, until_at);
  CREATE INDEX inbox_channel_wrapup_expiry_idx ON inbox_channel_wrapup(until_at);
`;

export function migrateRouting(db) {
  db.exec(`
    CREATE TABLE inbox_routing_policies (
      workspace_id INTEGER NOT NULL,
      team_id INTEGER NOT NULL,
      algorithm TEXT NOT NULL DEFAULT 'manual' CHECK (algorithm IN ('manual', 'round_robin', 'balanced')),
      reassign_away INTEGER NOT NULL DEFAULT 0 CHECK (reassign_away IN (0, 1)),
      show_queue_position INTEGER NOT NULL DEFAULT 0 CHECK (show_queue_position IN (0, 1)),
      required_skill TEXT NOT NULL DEFAULT '',
      cursor_user_id INTEGER,
      PRIMARY KEY (workspace_id, team_id),
      FOREIGN KEY (workspace_id, team_id) REFERENCES inbox_teams(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE inbox_routing_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      chat_team_id INTEGER,
      email_team_id INTEGER,
      chat_wrap_seconds INTEGER NOT NULL DEFAULT 0 CHECK (chat_wrap_seconds >= 0),
      email_wrap_seconds INTEGER NOT NULL DEFAULT 0 CHECK (email_wrap_seconds >= 0),
      idle_after_minutes INTEGER NOT NULL DEFAULT 0 CHECK (idle_after_minutes >= 0),
      idle_started_at INTEGER
    );
    CREATE TABLE inbox_agent_routing (
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      availability TEXT NOT NULL DEFAULT 'active' CHECK (availability IN ('active', 'away')),
      away_reason TEXT NOT NULL DEFAULT '',
      last_activity_at INTEGER,
      capacity INTEGER CHECK (capacity >= 0),
      skills TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (workspace_id, user_id),
      FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
    CREATE TABLE inbox_agent_team_limits (
      workspace_id INTEGER NOT NULL,
      team_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      capacity INTEGER NOT NULL CHECK (capacity >= 0),
      PRIMARY KEY (workspace_id, team_id, user_id),
      FOREIGN KEY (team_id, user_id) REFERENCES inbox_team_members(team_id, user_id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id, team_id) REFERENCES inbox_teams(workspace_id, id) ON DELETE CASCADE
    );
    ${wrapTable}
    CREATE TABLE inbox_routing_decisions (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      assignee_name TEXT,
      reason TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX inbox_routing_decisions_conversation_idx
      ON inbox_routing_decisions(workspace_id, conversation_id, occurred_at);
    CREATE TABLE inbox_routing_queue (
      conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      enqueued_at TEXT NOT NULL
    );
    CREATE INDEX inbox_routing_queue_order_idx ON inbox_routing_queue(enqueued_at, conversation_id);
    CREATE INDEX inbox_routing_load_idx
      ON conversations(workspace_id, assignee_id, status, team_id);
  `);
}

export function migrateRoutingAdditions(db) {
  const columns = table => new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map(row => row.name));
  const defaults = columns('inbox_routing_settings');
  const agents = columns('inbox_agent_routing');
  if (!columns('inbox_routing_policies').has('show_queue_position'))
    db.exec('ALTER TABLE inbox_routing_policies ADD COLUMN show_queue_position INTEGER NOT NULL DEFAULT 0 CHECK (show_queue_position IN (0, 1))');
  if (!defaults.has('idle_after_minutes'))
    db.exec('ALTER TABLE inbox_routing_settings ADD COLUMN idle_after_minutes INTEGER NOT NULL DEFAULT 0 CHECK (idle_after_minutes >= 0)');
  if (!defaults.has('idle_started_at')) db.exec('ALTER TABLE inbox_routing_settings ADD COLUMN idle_started_at INTEGER');
  if (!agents.has('away_reason')) db.exec("ALTER TABLE inbox_agent_routing ADD COLUMN away_reason TEXT NOT NULL DEFAULT ''");
  if (!agents.has('last_activity_at')) db.exec('ALTER TABLE inbox_agent_routing ADD COLUMN last_activity_at INTEGER');
  if (!columns('inbox_channel_wrapup').has('id')) db.exec(`
    ALTER TABLE inbox_channel_wrapup RENAME TO inbox_channel_wrapup_legacy;
    ${wrapTable}
    INSERT INTO inbox_channel_wrapup (workspace_id, user_id, channel, until_at)
      SELECT workspace_id, user_id, channel, until_at FROM inbox_channel_wrapup_legacy;
    DROP TABLE inbox_channel_wrapup_legacy;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_routing_queue (
      conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      enqueued_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS inbox_routing_queue_order_idx ON inbox_routing_queue(enqueued_at, conversation_id);
    CREATE TABLE inbox_dashboard_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      response_aggregation TEXT NOT NULL CHECK (response_aggregation IN ('min', 'max', 'average', 'median')),
      idle_seconds INTEGER NOT NULL CHECK (idle_seconds > 0),
      include_automated_time INTEGER NOT NULL CHECK (include_automated_time IN (0, 1))
    );
  `);
}
