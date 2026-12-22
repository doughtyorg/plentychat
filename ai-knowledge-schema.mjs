export function migrateAiKnowledge(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_sources (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('help_center', 'saved_replies', 'internal_articles', 'conversations', 'website', 'sitemap', 'file', 'text', 'qa')),
      title TEXT NOT NULL,
      url TEXT,
      config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
      status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('pending', 'indexing', 'ready', 'error')),
      char_count INTEGER NOT NULL DEFAULT 0,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT,
      last_trained_at TEXT,
      error_message TEXT,
      enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
      revision INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_sources_workspace_agent ON ai_sources(workspace_id, agent_id, id DESC);

    CREATE TABLE IF NOT EXISTS ai_source_documents (
      id INTEGER PRIMARY KEY,
      source_id INTEGER NOT NULL REFERENCES ai_sources(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      external_key TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      article_id INTEGER REFERENCES kb_articles(id) ON DELETE CASCADE,
      center_slug TEXT,
      locale TEXT,
      question TEXT,
      answer TEXT,
      content_text TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      char_count INTEGER NOT NULL DEFAULT 0,
      visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal')),
      updated_at TEXT NOT NULL,
      UNIQUE(source_id, external_key)
    );
    CREATE INDEX IF NOT EXISTS ai_source_docs_source ON ai_source_documents(source_id, id);

    CREATE TABLE IF NOT EXISTS ai_chunks (
      id INTEGER PRIMARY KEY,
      document_id INTEGER NOT NULL REFERENCES ai_source_documents(id) ON DELETE CASCADE,
      source_id INTEGER NOT NULL REFERENCES ai_sources(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
      chunk_index INTEGER NOT NULL,
      heading TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      token_count INTEGER NOT NULL DEFAULT 0,
      embedding_model TEXT,
      embedding BLOB,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_chunks_agent ON ai_chunks(workspace_id, agent_id, source_id, id);
    CREATE INDEX IF NOT EXISTS ai_chunks_document ON ai_chunks(document_id, chunk_index);

    CREATE TABLE IF NOT EXISTS ai_crawl_jobs (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      source_id INTEGER NOT NULL REFERENCES ai_sources(id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'done', 'failed', 'canceled')),
      discovered_urls_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(discovered_urls_json)),
      processed_count INTEGER NOT NULL DEFAULT 0,
      page_limit INTEGER NOT NULL DEFAULT 25,
      next_run_at TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_crawl_jobs_source ON ai_crawl_jobs(source_id, id DESC);
  `);

  const sourcesTable = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_sources'").get();
  if (sourcesTable?.sql && !sourcesTable.sql.includes("'saved_replies'")) {
    db.exec(`
      CREATE TABLE ai_sources_v2 (
        id INTEGER PRIMARY KEY,
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        agent_id INTEGER NOT NULL REFERENCES ai_agents(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('help_center', 'saved_replies', 'internal_articles', 'conversations', 'website', 'sitemap', 'file', 'text', 'qa')),
        title TEXT NOT NULL,
        url TEXT,
        config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(config_json)),
        status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('pending', 'indexing', 'ready', 'error')),
        char_count INTEGER NOT NULL DEFAULT 0,
        chunk_count INTEGER NOT NULL DEFAULT 0,
        content_hash TEXT,
        last_trained_at TEXT,
        error_message TEXT,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO ai_sources_v2 (
        id, workspace_id, agent_id, kind, title, url, config_json, status, char_count,
        chunk_count, content_hash, last_trained_at, error_message, enabled, revision, created_at, updated_at
      )
      SELECT
        id, workspace_id, agent_id, kind, title, url, config_json, status, char_count,
        chunk_count, content_hash, last_trained_at, error_message, enabled, revision, created_at, updated_at
      FROM ai_sources;
      DROP TABLE ai_sources;
      ALTER TABLE ai_sources_v2 RENAME TO ai_sources;
      CREATE INDEX IF NOT EXISTS ai_sources_workspace_agent ON ai_sources(workspace_id, agent_id, id DESC);
    `);
  }

  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS ai_chunks_fts USING fts5(
        heading,
        content,
        workspace_id UNINDEXED,
        agent_id UNINDEXED
      );

      CREATE TRIGGER IF NOT EXISTS ai_chunks_fts_insert AFTER INSERT ON ai_chunks BEGIN
        INSERT INTO ai_chunks_fts(rowid, heading, content, workspace_id, agent_id)
        VALUES (new.id, new.heading, new.content, new.workspace_id, new.agent_id);
      END;

      CREATE TRIGGER IF NOT EXISTS ai_chunks_fts_update AFTER UPDATE OF heading, content ON ai_chunks BEGIN
        UPDATE ai_chunks_fts SET heading = new.heading, content = new.content WHERE rowid = new.id;
      END;

      CREATE TRIGGER IF NOT EXISTS ai_chunks_fts_delete AFTER DELETE ON ai_chunks BEGIN
        DELETE FROM ai_chunks_fts WHERE rowid = old.id;
      END;

      INSERT INTO ai_chunks_fts(rowid, heading, content, workspace_id, agent_id)
      SELECT c.id, c.heading, c.content, c.workspace_id, c.agent_id
      FROM ai_chunks c
      WHERE c.id NOT IN (SELECT rowid FROM ai_chunks_fts);
    `);
  } catch {
    // Some embedded SQLite builds omit FTS5; retrieval falls back to JS BM25 seamlessly.
  }
}
