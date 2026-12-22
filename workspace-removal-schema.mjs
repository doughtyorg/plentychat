export function migrateWorkspaceRemoval(db) {
  db.exec(`CREATE TABLE removed_workspaces (
    id INTEGER PRIMARY KEY,
    slug_hash TEXT NOT NULL UNIQUE
  );`);
}
