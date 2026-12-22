export function migrateTickets(db) {
  db.exec(`
    CREATE TABLE ticket_types (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('customer', 'back_office', 'tracker')),
      fields TEXT NOT NULL CHECK (json_valid(fields)),
      states TEXT NOT NULL CHECK (json_valid(states)),
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, id),
      UNIQUE(workspace_id, name_key)
    );
    CREATE TABLE tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      type_id INTEGER NOT NULL,
      conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL,
      contact_id INTEGER,
      tracker_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      values_json TEXT NOT NULL CHECK (json_valid(values_json)),
      visibility TEXT NOT NULL CHECK (visibility IN ('shared', 'internal')),
      author_id INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, id),
      FOREIGN KEY(workspace_id, type_id) REFERENCES ticket_types(workspace_id, id),
      FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id)
    );
    CREATE INDEX tickets_by_workspace_type ON tickets(workspace_id, type_id, updated_at DESC, id);
    CREATE INDEX tickets_by_conversation ON tickets(workspace_id, conversation_id, visibility, id);
    CREATE INDEX tickets_by_contact ON tickets(workspace_id, contact_id, visibility, id);
    CREATE INDEX tickets_by_tracker ON tickets(workspace_id, tracker_id, id);
    CREATE TABLE ticket_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      ticket_id INTEGER NOT NULL,
      actor_id INTEGER REFERENCES users(id),
      kind TEXT NOT NULL,
      detail TEXT NOT NULL,
      happened_at TEXT NOT NULL,
      FOREIGN KEY(workspace_id, ticket_id) REFERENCES tickets(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX ticket_history_by_ticket ON ticket_history(workspace_id, ticket_id, id);
  `);
}

export function migrateTicketExtensions(db) {
  db.exec(`
    ALTER TABLE tickets ADD COLUMN team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL;
    ALTER TABLE tickets ADD COLUMN assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    CREATE TABLE ticket_lifecycle (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      ticket_id INTEGER NOT NULL,
      state TEXT NOT NULL,
      state_label TEXT NOT NULL,
      state_group TEXT NOT NULL,
      team_id INTEGER,
      team_name TEXT,
      assignee_id INTEGER,
      assignee_name TEXT,
      happened_at TEXT NOT NULL,
      FOREIGN KEY(workspace_id, ticket_id) REFERENCES tickets(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX ticket_lifecycle_by_ticket ON ticket_lifecycle(workspace_id, ticket_id, id);
    INSERT INTO ticket_lifecycle(workspace_id, ticket_id, state, state_label, state_group, happened_at)
      SELECT t.workspace_id, t.id, t.state, json_extract(s.value, '$.label'), json_extract(s.value, '$.group'), t.updated_at
      FROM tickets t JOIN ticket_types a ON t.type_id = a.id AND t.workspace_id = a.workspace_id
      JOIN json_each(a.states) s ON json_extract(s.value, '$.key') = t.state;

    CREATE TABLE ticket_forms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      type_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL REFERENCES users(id),
      sent_at TEXT NOT NULL,
      ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
      FOREIGN KEY(workspace_id, type_id) REFERENCES ticket_types(workspace_id, id)
    );
    CREATE INDEX ticket_forms_by_conversation ON ticket_forms(workspace_id, conversation_id, id);
  `);
}

export function migrateTicketMessengerSpace(db) {
  db.exec(`ALTER TABLE ticket_types ADD COLUMN self_serve INTEGER NOT NULL DEFAULT 0 CHECK (self_serve IN (0, 1))`);
}
