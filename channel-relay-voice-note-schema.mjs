export function migrateChannelRelayVoiceNotes(db) {
  db.exec(`
    CREATE TABLE channel_relay_voice_notes (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL,
      connection TEXT NOT NULL,
      conversation_id INTEGER NOT NULL,
      audio BLOB NOT NULL,
      transcript TEXT NOT NULL DEFAULT '',
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX channel_relay_voice_notes_thread ON channel_relay_voice_notes(workspace_id, conversation_id, message_id);
  `);
}
