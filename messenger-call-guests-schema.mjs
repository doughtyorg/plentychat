export function migrateMessengerCallGuests(db) {
  db.exec(`
    CREATE TABLE messenger_call_guest_participants (
      call_id TEXT PRIMARY KEY REFERENCES messenger_call_sessions(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      joined_at INTEGER NOT NULL,
      left_at INTEGER,
      CHECK(left_at IS NULL OR left_at >= joined_at)
    );
  `);
}
