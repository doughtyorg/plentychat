export function migrateAiProcedures(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_procedures (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      trigger_description TEXT NOT NULL,
      trigger_keywords_json TEXT NOT NULL DEFAULT '[]',
      steps_text TEXT NOT NULL,
      target_team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      priority INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_procedures_ws
      ON ai_procedures(workspace_id, agent_id, enabled, priority DESC, id DESC);
  `);
}
