export function migrateEngagement(db) {
  db.exec(`
    CREATE TABLE engagement_documents (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('survey', 'checklist', 'news')),
      slug TEXT NOT NULL UNIQUE,
      draft TEXT NOT NULL CHECK(json_valid(draft)),
      edit_revision INTEGER NOT NULL DEFAULT 1,
      published_version INTEGER,
      active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0, 1)),
      updated_at INTEGER NOT NULL,
      UNIQUE(workspace_id, id)
    );
    CREATE INDEX engagement_catalog ON engagement_documents(workspace_id, kind, active);
    CREATE TABLE engagement_publications (
      document_id INTEGER NOT NULL REFERENCES engagement_documents(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      config TEXT NOT NULL CHECK(json_valid(config)),
      published_at INTEGER NOT NULL,
      PRIMARY KEY(document_id, version)
    );
    CREATE TABLE engagement_activity (
      document_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      participant TEXT NOT NULL,
      contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      progress TEXT NOT NULL CHECK(json_valid(progress)),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(document_id, version, participant),
      FOREIGN KEY(document_id, version) REFERENCES engagement_publications(document_id, version) ON DELETE CASCADE
    );
    CREATE INDEX engagement_activity_contact ON engagement_activity(contact_id);
  `);
}
