export function migrateIntercomImport(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intercom_import_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      actor_id INTEGER NOT NULL REFERENCES users(id),
      mode TEXT NOT NULL CHECK(mode IN ('api', 'bundle')),
      source_label TEXT NOT NULL,
      region TEXT,
      state TEXT NOT NULL CHECK(state IN ('running', 'completed', 'failed', 'canceled')),
      phase TEXT NOT NULL DEFAULT 'starting',
      selected TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(selected)),
      summary TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(summary)),
      warnings TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(warnings)),
      error TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS intercom_import_jobs_by_workspace ON intercom_import_jobs(workspace_id, id DESC);
    CREATE TABLE IF NOT EXISTS intercom_import_records (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      external_id TEXT NOT NULL,
      local_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY(workspace_id, source_key, entity_type, external_id)
    );
    CREATE INDEX IF NOT EXISTS intercom_import_records_local ON intercom_import_records(workspace_id, entity_type, local_id);
  `);
}

export function migrateIntercomImportUpgrades(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intercom_import_cursors (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      resource TEXT NOT NULL,
      cursor TEXT,
      processed INTEGER NOT NULL DEFAULT 0,
      completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1)),
      updated_at TEXT NOT NULL,
      PRIMARY KEY(workspace_id, source_key, resource)
    );
    CREATE TABLE IF NOT EXISTS kb_collection_redirects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      center_id INTEGER NOT NULL,
      source_path TEXT NOT NULL,
      collection_id INTEGER NOT NULL,
      UNIQUE(center_id, source_path),
      FOREIGN KEY(workspace_id, center_id) REFERENCES kb_centers(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, collection_id) REFERENCES kb_groups(workspace_id, id) ON DELETE CASCADE
    );
  `);
}

export function migrateIntercomAttachmentQueue(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intercom_import_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      attachment_key TEXT NOT NULL,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      url TEXT NOT NULL,
      UNIQUE(workspace_id, source_key, attachment_key)
    );
    CREATE INDEX IF NOT EXISTS intercom_import_attachments_queue
      ON intercom_import_attachments (workspace_id, source_key, id);
  `);
}

export function migrateIntercomAttachmentScopes(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intercom_import_attachment_scopes (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      cutoff TEXT,
      PRIMARY KEY (workspace_id, source_key)
    );
  `);
}

// Events copied from Intercom are history: `imported` keeps them from starting event-triggered sequences and
// campaigns. Intercom lists only the last 90 days of events but counts all of them; contact_event_unlisted holds
// the occurrences it counted without listing, so "occurred N times" filters match Intercom's totals.
export function migrateIntercomEventImports(db) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('contact_events') WHERE name = 'imported'").get())
    db.exec('ALTER TABLE contact_events ADD COLUMN imported INTEGER NOT NULL DEFAULT 0');
  db.exec(`
    CREATE TABLE IF NOT EXISTS contact_event_unlisted (
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      event_name TEXT NOT NULL,
      occurrences INTEGER NOT NULL CHECK (occurrences > 0),
      PRIMARY KEY (workspace_id, contact_id, event_name),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id)
    );
  `);
}
