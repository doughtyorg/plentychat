export function migrateSequenceOnline(db) {
  db.exec(`
    ALTER TABLE sequence_runs ADD COLUMN eligibility_since INTEGER;
    CREATE TABLE sequence_messenger_presence (
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      seen_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, contact_id),
      FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE
    );
  `);
}
