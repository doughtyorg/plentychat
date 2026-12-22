export function migrateLeadRevisits(db) {
  const triggers = db.prepare(`SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND name IN (
    'inbox_notification_message', 'inbox_notification_assigned', 'inbox_notification_team', 'inbox_notification_email_sent')`).all();
  const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'inbox_notification_events'").get()?.seq ?? 0;
  for (const { name } of triggers) db.exec('DROP TRIGGER ' + name);
  db.exec(`
    DROP INDEX inbox_notification_event_cursor;
    ALTER TABLE inbox_notification_events RENAME TO inbox_notifications_before_revisits;
    CREATE TABLE inbox_notification_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('message', 'assigned', 'team', 'revisit')),
      message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
      assignee_id INTEGER,
      team_id INTEGER,
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    INSERT INTO inbox_notification_events SELECT * FROM inbox_notifications_before_revisits;
    DROP TABLE inbox_notifications_before_revisits;
    CREATE INDEX inbox_notification_event_cursor ON inbox_notification_events(workspace_id, id);
    CREATE TABLE lead_revisit_state(
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      visit_id TEXT NOT NULL,
      received_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, contact_id),
      FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE
    );
  `);
  db.prepare(`INSERT INTO sqlite_sequence(name, seq) SELECT 'inbox_notification_events', ?
    WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'inbox_notification_events')`).run(sequence);
  db.prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'inbox_notification_events'").run(sequence);
  for (const { sql } of triggers) db.exec(sql);
}
