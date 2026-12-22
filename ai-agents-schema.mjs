function providerKeysTable(name) {
  return `CREATE TABLE IF NOT EXISTS ${name} (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      provider TEXT NOT NULL CHECK (provider IN ('openai', 'anthropic', 'gemini', 'openrouter')),
      wrapped_key TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, provider)
    );`;
}

// Workspaces can save an OpenRouter key next to their OpenAI, Anthropic and Gemini keys.
export function migrateAiProviderKeys(db) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_provider_keys'").get();
  if (!table?.sql || table.sql.includes("'openrouter'")) return;
  db.exec(`
    ${providerKeysTable('ai_provider_keys_v2')}
    INSERT INTO ai_provider_keys_v2 (workspace_id, provider, wrapped_key, key_hint, updated_at)
      SELECT workspace_id, provider, wrapped_key, key_hint, updated_at FROM ai_provider_keys;
    DROP TABLE ai_provider_keys;
    ALTER TABLE ai_provider_keys_v2 RENAME TO ai_provider_keys;
  `);
}

// An agent can answer with an OpenRouter model. The table is rebuilt from its own stored definition,
// so every column added over time keeps its type, default and checks; only the provider check
// gains 'openrouter'. Migrations run with foreign keys off, so dropping the old table deletes
// nothing, and the tables that reference ai_agents find the new one under the same name.
export function migrateAiAgentProviders(db) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_agents'").get();
  const providerCheck = /CHECK\s*\(\s*provider\s+IN\s*\(([^)]*)\)\s*\)/i;
  const match = table?.sql && providerCheck.exec(table.sql);
  if (!match || match[1].includes("'openrouter'")) return;
  const create = table.sql
    .replace(/^CREATE TABLE\s+(?:"ai_agents"|ai_agents)(?=\s*\()/i, 'CREATE TABLE ai_agents_v2')
    .replace(providerCheck, `CHECK (provider IN (${match[1]}, 'openrouter'))`);
  if (!create.startsWith('CREATE TABLE ai_agents_v2')) throw new Error('Could not read the ai_agents table definition.');
  const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ai_agents' AND sql IS NOT NULL")
    .all().map(row => row.sql);
  db.exec(`
    ${create};
    INSERT INTO ai_agents_v2 SELECT * FROM ai_agents;
    DROP TABLE ai_agents;
    ALTER TABLE ai_agents_v2 RENAME TO ai_agents;
  `);
  for (const sql of indexes) db.exec(sql);
}

// Schema 171: the contact fields the agent sees in its customer context, in order. Empty: the first 10 with a value.
export function migrateAiAgentContextFields(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(ai_agents)').all().map(col => col.name));
  if (!columns.has('customer_context_fields')) {
    db.exec("ALTER TABLE ai_agents ADD COLUMN customer_context_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(customer_context_fields))");
  }
}

// Schema 178: how the customer felt (-5 to 5) when the AI answered, scored before each reply.
export function migrateAiRunTemperament(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(ai_runs)').all().map(col => col.name));
  if (!columns.has('temperament')) {
    db.exec('ALTER TABLE ai_runs ADD COLUMN temperament INTEGER CHECK (temperament IS NULL OR temperament BETWEEN -5 AND 5)');
  }
}

export function migrateAiAgents(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_agents (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      slug TEXT NOT NULL DEFAULT 'default',
      name TEXT NOT NULL DEFAULT 'AI Assistant',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'paused')),
      provider TEXT NOT NULL DEFAULT 'openai' CHECK (provider IN ('openai', 'anthropic', 'gemini', 'openrouter', 'mock')),
      model TEXT NOT NULL DEFAULT 'gpt-6-luna',
      embedding_provider TEXT NOT NULL DEFAULT 'openai' CHECK (embedding_provider IN ('openai', 'gemini', 'mock', 'none')),
      embedding_model TEXT NOT NULL DEFAULT 'text-embedding-3-small',
      system_prompt TEXT NOT NULL DEFAULT '',
      general_instructions TEXT NOT NULL DEFAULT '',
      guardrails TEXT NOT NULL DEFAULT '',
      temperature REAL NOT NULL DEFAULT 0.2,
      max_tokens INTEGER NOT NULL DEFAULT 800,
      grounding_mode TEXT NOT NULL DEFAULT 'strict' CHECK (grounding_mode IN ('strict', 'balanced')),
      welcome_message TEXT NOT NULL DEFAULT 'Hi! Ask me a question and I’ll do my best to help.',
      starter_questions_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(starter_questions_json)),
      fallback_message TEXT NOT NULL DEFAULT 'I’m not sure about that yet. Would you like to talk to a teammate?',
      handoff_enabled INTEGER NOT NULL DEFAULT 1 CHECK (handoff_enabled IN (0, 1)),
      handoff_mode TEXT NOT NULL DEFAULT 'ask' CHECK (handoff_mode IN ('ask', 'auto')),
      handoff_team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL,
      lead_capture_mode TEXT NOT NULL DEFAULT 'on_handoff' CHECK (lead_capture_mode IN ('none', 'on_handoff', 'before_chat')),
      rate_limit_max INTEGER NOT NULL DEFAULT 20,
      rate_limit_window_seconds INTEGER NOT NULL DEFAULT 60,
      include_help_center INTEGER NOT NULL DEFAULT 1 CHECK (include_help_center IN (0, 1)),
      include_saved_replies INTEGER NOT NULL DEFAULT 1 CHECK (include_saved_replies IN (0, 1)),
      include_internal_articles INTEGER NOT NULL DEFAULT 0 CHECK (include_internal_articles IN (0, 1)),
      enable_customer_context INTEGER NOT NULL DEFAULT 1 CHECK (enable_customer_context IN (0, 1)),
      enable_data_connectors INTEGER NOT NULL DEFAULT 1 CHECK (enable_data_connectors IN (0, 1)),
      help_center_id INTEGER REFERENCES kb_centers(id) ON DELETE SET NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      customer_context_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(customer_context_fields)),
      UNIQUE(workspace_id, slug)
    );
    CREATE INDEX IF NOT EXISTS ai_agents_workspace ON ai_agents(workspace_id, id);

    ${providerKeysTable('ai_provider_keys')}

    CREATE TABLE IF NOT EXISTS ai_runs (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
      source TEXT NOT NULL CHECK (source IN ('playground', 'widget', 'workflow')),
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      latency_ms INTEGER NOT NULL DEFAULT 0,
      retrieved_chunks_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(retrieved_chunks_json)),
      tool_calls_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tool_calls_json)),
      citations_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(citations_json)),
      confidence REAL,
      feedback TEXT CHECK (feedback IS NULL OR feedback IN ('up', 'down')),
      escalated INTEGER NOT NULL DEFAULT 0 CHECK (escalated IN (0, 1)),
      escalation_reason TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_runs_workspace_agent_created ON ai_runs(workspace_id, agent_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS ai_runs_conversation_msg ON ai_runs(workspace_id, conversation_id, message_id);
  `);

  const agentCols = new Set(db.prepare('PRAGMA table_info(ai_agents)').all().map(col => col.name));
  if (!agentCols.has('general_instructions')) {
    db.exec("ALTER TABLE ai_agents ADD COLUMN general_instructions TEXT NOT NULL DEFAULT ''");
  }
  if (!agentCols.has('guardrails')) {
    db.exec("ALTER TABLE ai_agents ADD COLUMN guardrails TEXT NOT NULL DEFAULT ''");
  }
  if (!agentCols.has('include_saved_replies')) {
    db.exec('ALTER TABLE ai_agents ADD COLUMN include_saved_replies INTEGER NOT NULL DEFAULT 1 CHECK (include_saved_replies IN (0, 1));');
  }
  if (!agentCols.has('include_internal_articles')) {
    db.exec('ALTER TABLE ai_agents ADD COLUMN include_internal_articles INTEGER NOT NULL DEFAULT 0 CHECK (include_internal_articles IN (0, 1));');
  }
  if (!agentCols.has('enable_customer_context')) {
    db.exec('ALTER TABLE ai_agents ADD COLUMN enable_customer_context INTEGER NOT NULL DEFAULT 1 CHECK (enable_customer_context IN (0, 1));');
  }
  if (!agentCols.has('enable_data_connectors')) {
    db.exec('ALTER TABLE ai_agents ADD COLUMN enable_data_connectors INTEGER NOT NULL DEFAULT 1 CHECK (enable_data_connectors IN (0, 1));');
  }
  // ask: offer a teammate and let the customer choose. auto: hand off without asking when a person is needed.
  if (!agentCols.has('handoff_mode')) {
    db.exec("ALTER TABLE ai_agents ADD COLUMN handoff_mode TEXT NOT NULL DEFAULT 'ask' CHECK (handoff_mode IN ('ask', 'auto'));");
  }

  const convCols = new Set(db.prepare('PRAGMA table_info(conversations)').all().map(col => col.name));
  if (!convCols.has('ai_agent_id')) {
    db.exec('ALTER TABLE conversations ADD COLUMN ai_agent_id INTEGER REFERENCES ai_agents(id) ON DELETE SET NULL;');
  }
  if (!convCols.has('ai_state')) {
    db.exec("ALTER TABLE conversations ADD COLUMN ai_state TEXT CHECK (ai_state IS NULL OR ai_state IN ('active', 'resolved_by_ai', 'handed_off', 'paused'));");
  }
  if (!convCols.has('ai_handoff_reason')) {
    db.exec('ALTER TABLE conversations ADD COLUMN ai_handoff_reason TEXT;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS conversations_workspace_ai_state ON conversations(workspace_id, ai_state, updated_at DESC);');
}
