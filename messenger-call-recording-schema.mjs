export function migrateMessengerCallRecordings(db) {
  db.exec(`
    CREATE TABLE messenger_call_recording_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)),
      greeting TEXT NOT NULL
    );
    CREATE TABLE messenger_call_recordings (
      call_id TEXT PRIMARY KEY REFERENCES messenger_call_sessions(id) ON DELETE CASCADE,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      agent_consent_at INTEGER NOT NULL,
      customer_consent_at INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      ended_at INTEGER NOT NULL,
      audio BLOB NOT NULL,
      transcript TEXT NOT NULL DEFAULT '',
      CHECK(started_at >= agent_consent_at AND started_at >= customer_consent_at AND ended_at >= started_at)
    );
  `);
}
