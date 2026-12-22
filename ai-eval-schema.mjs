export function migrateAiEval(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_eval_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'ready', 'failed')),
      total_cases INTEGER NOT NULL DEFAULT 0,
      avg_score REAL NOT NULL DEFAULT 0,
      pass_rate REAL NOT NULL DEFAULT 0,
      error_message TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_eval_runs_ws
      ON ai_eval_runs(workspace_id, agent_id, id DESC);

    CREATE TABLE IF NOT EXISTS ai_eval_cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      run_id INTEGER NOT NULL REFERENCES ai_eval_runs(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      question TEXT NOT NULL,
      expected_answer TEXT NOT NULL DEFAULT '',
      ai_reply TEXT NOT NULL DEFAULT '',
      citations_json TEXT NOT NULL DEFAULT '[]',
      tool_calls_json TEXT NOT NULL DEFAULT '[]',
      grounded_score REAL NOT NULL DEFAULT 0,
      completeness_score REAL NOT NULL DEFAULT 0,
      passed INTEGER NOT NULL DEFAULT 0 CHECK (passed IN (0, 1)),
      judge_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_eval_cases_run
      ON ai_eval_cases(run_id, id ASC);
  `);
}
