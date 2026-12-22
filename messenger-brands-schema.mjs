export function migrateMessengerBrands(db) {
  db.exec(`
    CREATE TABLE messenger_brands (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      origin TEXT NOT NULL,
      config TEXT NOT NULL CHECK(json_valid(config)),
      logo_type TEXT,
      logo BLOB,
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, origin)
    );
  `);
}
