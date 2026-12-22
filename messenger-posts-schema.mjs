export function migrateMessengerPosts(db) {
  db.exec(`
    ALTER TABLE engagement_documents ADD COLUMN presentation TEXT NOT NULL DEFAULT 'standard'
      CHECK (presentation = 'standard' OR (presentation = 'post' AND kind = 'news'));
  `);
}
