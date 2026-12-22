export function migrateTicketEngineering(db) {
  db.exec(`
    CREATE TABLE ticket_engineering_links (
      workspace_id INTEGER NOT NULL,
      operational_id INTEGER NOT NULL,
      issue_id INTEGER NOT NULL,
      state_map TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(state_map) AND json_type(state_map) = 'object'),
      PRIMARY KEY (workspace_id, operational_id),
      CHECK (operational_id <> issue_id),
      FOREIGN KEY (workspace_id, operational_id) REFERENCES tickets(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id, issue_id) REFERENCES tickets(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX ticket_engineering_by_issue ON ticket_engineering_links(workspace_id, issue_id, operational_id);
  `);
}
