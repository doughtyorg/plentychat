export function migrateMessengerLanguage(db) {
  db.exec(`
    CREATE TABLE workspace_messenger_languages (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      config TEXT NOT NULL CHECK (json_valid(config)),
      revision INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE contact_messenger_language (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL,
      locale TEXT NOT NULL CHECK (locale IN ('en','es','fr')),
      PRIMARY KEY (workspace_id,contact_id),
      FOREIGN KEY (workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
  `);
}
