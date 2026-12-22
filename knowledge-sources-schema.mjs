export function migrateKnowledgeSources(db) {
  db.exec(`
    CREATE TABLE kb_file_sources (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      folder_id INTEGER NOT NULL UNIQUE REFERENCES kb_groups(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      UNIQUE(workspace_id, name)
    );
    CREATE TABLE kb_file_source_articles (
      source_id INTEGER NOT NULL REFERENCES kb_file_sources(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      article_id INTEGER NOT NULL UNIQUE REFERENCES kb_articles(id) ON DELETE CASCADE,
      PRIMARY KEY(source_id, source_key)
    );
  `);
}

export function migrateHelpConsent(db) {
  db.exec(`
    ALTER TABLE kb_centers ADD COLUMN analytics_consent INTEGER NOT NULL DEFAULT 0 CHECK(analytics_consent IN (0,1));
    ALTER TABLE kb_centers ADD COLUMN analytics_message TEXT NOT NULL DEFAULT '';
    CREATE TABLE kb_center_analytics (
      center_id INTEGER NOT NULL REFERENCES kb_centers(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      views INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(center_id, day)
    );
  `);
}

export function migrateKnowledgeSnapshotPulls(db) {
  db.exec(`
    ALTER TABLE kb_file_sources ADD COLUMN source_type TEXT NOT NULL DEFAULT 'wiki' CHECK(source_type IN ('wiki','zendesk'));
    ALTER TABLE kb_file_sources ADD COLUMN snapshot_key TEXT;
  `);
}
