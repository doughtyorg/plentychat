export function migrateKnowledgeTools(db) {
  db.exec(`
    CREATE TABLE kb_dynamic_content (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      label TEXT NOT NULL,
      value TEXT NOT NULL,
      overrides TEXT NOT NULL CHECK(json_valid(overrides)),
      revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY(workspace_id,key)
    );
    CREATE TABLE kb_messenger_search_sessions (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      visitor_key TEXT NOT NULL,
      center_id INTEGER NOT NULL,
      term TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,visitor_key)
    );
    CREATE TABLE kb_search_conversations (
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      center_id INTEGER NOT NULL,
      term TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY(conversation_id,center_id,term),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX kb_search_conversations_lookup ON kb_search_conversations(workspace_id,term,linked_at);
  `);
}

export function migrateKnowledgeAudiences(db) {
  db.exec(`
    CREATE TABLE kb_article_audiences (
      article_id INTEGER PRIMARY KEY REFERENCES kb_articles(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      audience TEXT NOT NULL
    );
  `);
}
