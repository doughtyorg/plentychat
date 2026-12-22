export function migrateBrowserPhoneLines(db) {
  db.exec(`
    CREATE TABLE browser_phone_line_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      name TEXT NOT NULL,
      greeting TEXT NOT NULL,
      options TEXT NOT NULL CHECK(json_valid(options))
    );
    CREATE TABLE browser_phone_line_intakes (
      conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL,
      line TEXT NOT NULL,
      choice TEXT NOT NULL,
      option_key INTEGER NOT NULL CHECK(option_key BETWEEN 1 AND 9),
      kind TEXT NOT NULL CHECK(kind IN ('team', 'callback', 'chat')),
      created_at INTEGER NOT NULL,
      callback_state TEXT CHECK(callback_state IN ('pending', 'attempting', 'answered', 'missed'))
    );
    CREATE INDEX browser_phone_line_work ON browser_phone_line_intakes(workspace_id, team_id, callback_state, created_at);
  `);
}
