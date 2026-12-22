export function migrateWorkspaceSandbox(db) {
  db.exec(`ALTER TABLE workspaces ADD COLUMN environment TEXT NOT NULL DEFAULT 'live'
    CHECK(environment IN ('live','developer'));`);
}
