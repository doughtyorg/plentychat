export function migrateAiActions(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'http' CHECK(kind IN ('http', 'builtin')),
      builtin_key TEXT,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
      http_method TEXT NOT NULL DEFAULT 'GET' CHECK(http_method IN ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')),
      url_template TEXT NOT NULL DEFAULT '',
      headers_json TEXT NOT NULL DEFAULT '{}',
      auth_type TEXT NOT NULL DEFAULT 'none' CHECK(auth_type IN ('none', 'bearer', 'api_key_header', 'basic')),
      wrapped_auth_secret TEXT,
      auth_header_name TEXT NOT NULL DEFAULT '',
      auth_hint TEXT,
      query_params_json TEXT NOT NULL DEFAULT '{}',
      body_template_json TEXT NOT NULL DEFAULT '{}',
      input_schema_json TEXT NOT NULL DEFAULT '{"type":"object","properties":{}}',
      response_path TEXT NOT NULL DEFAULT '',
      timeout_ms INTEGER NOT NULL DEFAULT 10000,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(agent_id, name)
    );
    CREATE INDEX IF NOT EXISTS ai_actions_ws_agent_idx
      ON ai_actions(workspace_id, agent_id);

    CREATE TABLE IF NOT EXISTS ai_action_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      action_id INTEGER REFERENCES ai_actions(id) ON DELETE SET NULL,
      run_id INTEGER REFERENCES ai_runs(id) ON DELETE SET NULL,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      tool_name TEXT NOT NULL,
      arguments_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL CHECK(status IN ('ok', 'error', 'blocked')),
      http_status INTEGER,
      response_preview TEXT,
      error_message TEXT,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_action_logs_ws_agent_idx
      ON ai_action_logs(workspace_id, agent_id, created_at DESC);
  `);
  const columns = new Set(db.prepare('PRAGMA table_info(ai_actions)').all().map(c => c.name));
  for (const [name, type] of [
    ['identity_mode', "TEXT NOT NULL DEFAULT 'none' CHECK(identity_mode IN ('none','verified','signed'))"],
    ['wrapped_signing_secret', 'TEXT'],
    ['require_confirmation', 'INTEGER NOT NULL DEFAULT 0 CHECK(require_confirmation IN (0,1))'],
    ['confirmation_text', "TEXT NOT NULL DEFAULT ''"],
    ['procedure_id', 'INTEGER'],
    ['result_bindings', "TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(result_bindings))"],
    // Chatbase-style instructions for when the agent should call the action, sent with its tool definition.
    ['when_to_use', "TEXT NOT NULL DEFAULT ''"],
  ]) {
    if (!columns.has(name)) db.exec(`ALTER TABLE ai_actions ADD COLUMN ${name} ${type}`);
  }
}
