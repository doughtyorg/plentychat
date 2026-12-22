export function migrateAiDistill(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_distill_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      state TEXT NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'ready', 'failed')),
      conversations_scanned INTEGER NOT NULL DEFAULT 0,
      episodes_extracted INTEGER NOT NULL DEFAULT 0,
      candidates_created INTEGER NOT NULL DEFAULT 0,
      conflicts_found INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_distill_jobs_ws
      ON ai_distill_jobs(workspace_id, agent_id, id DESC);

    CREATE TABLE IF NOT EXISTS ai_distill_candidates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL REFERENCES ai_distill_jobs(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('qa', 'playbook', 'voice', 'gap')),
      topic TEXT NOT NULL DEFAULT '',
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      evidence_count INTEGER NOT NULL DEFAULT 1,
      source_conversation_ids_json TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0.75,
      conflict_status TEXT NOT NULL DEFAULT 'none' CHECK (conflict_status IN ('none', 'potential_conflict', 'resolved')),
      conflict_detail TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      promoted_doc_id INTEGER REFERENCES ai_source_documents(id) ON DELETE SET NULL,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ai_distill_candidates_ws_status
      ON ai_distill_candidates(workspace_id, agent_id, status, id DESC);

    CREATE TABLE IF NOT EXISTS ai_voice_profiles (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      tone_summary TEXT NOT NULL DEFAULT '',
      dos_json TEXT NOT NULL DEFAULT '[]',
      donts_json TEXT NOT NULL DEFAULT '[]',
      escalation_guide TEXT NOT NULL DEFAULT '',
      sample_phrases_json TEXT NOT NULL DEFAULT '[]',
      source_job_id INTEGER REFERENCES ai_distill_jobs(id) ON DELETE SET NULL,
      updated_at TEXT NOT NULL
    );
  `);
}
