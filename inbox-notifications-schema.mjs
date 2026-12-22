export function migrateInboxNotifications(db) {
  db.exec(`
    CREATE TABLE inbox_notification_preferences (
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      preferences TEXT NOT NULL CHECK (json_valid(preferences)),
      PRIMARY KEY (workspace_id, user_id),
      FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
    CREATE TABLE inbox_notification_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('message', 'assigned', 'team')),
      message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
      assignee_id INTEGER,
      team_id INTEGER,
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX inbox_notification_event_cursor ON inbox_notification_events(workspace_id, id);

    CREATE TRIGGER inbox_notification_message AFTER INSERT ON messages
    WHEN NEW.sender = 'customer' OR NEW.author_id IS NOT NULL
    BEGIN
      INSERT INTO inbox_notification_events (workspace_id, conversation_id, kind, message_id)
        SELECT workspace_id, id, 'message', NEW.id FROM conversations
          WHERE id = NEW.conversation_id AND NOT (channel = 'email' AND NEW.sender = 'agent');
    END;
    CREATE TRIGGER inbox_notification_assigned AFTER UPDATE OF assignee_id ON conversations
    WHEN NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS NOT OLD.assignee_id
    BEGIN
      INSERT INTO inbox_notification_events (workspace_id, conversation_id, kind, assignee_id)
        VALUES (NEW.workspace_id, NEW.id, 'assigned', NEW.assignee_id);
    END;
    CREATE TRIGGER inbox_notification_team AFTER UPDATE OF team_id ON conversations
    WHEN NEW.team_id IS NOT NULL AND NEW.team_id IS NOT OLD.team_id
    BEGIN
      INSERT INTO inbox_notification_events (workspace_id, conversation_id, kind, team_id)
        VALUES (NEW.workspace_id, NEW.id, 'team', NEW.team_id);
    END;
    CREATE TRIGGER inbox_notification_email_sent AFTER UPDATE OF state ON email_items
    WHEN NEW.state = 'sent' AND OLD.state IS NOT 'sent'
    BEGIN
      INSERT INTO inbox_notification_events (workspace_id, conversation_id, kind, message_id)
        SELECT c.workspace_id, c.id, 'message', m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.id = NEW.message_id AND m.author_id IS NOT NULL;
    END;
  `);
}
