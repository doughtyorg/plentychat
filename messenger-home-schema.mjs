export function migrateMessengerHome(db) {
  db.exec(`
    CREATE TABLE workspace_messenger_home (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      config TEXT NOT NULL CHECK(json_valid(config)),
      revision INTEGER NOT NULL DEFAULT 1
    );
  `);
}
