export function migrateTicketRouting(db) {
  db.exec(`
    ALTER TABLE inbox_routing_settings ADD COLUMN ticket_mode TEXT NOT NULL DEFAULT 'excluded'
      CHECK (ticket_mode IN ('excluded', 'shared', 'separate'));
    ALTER TABLE inbox_agent_routing ADD COLUMN ticket_capacity INTEGER CHECK (ticket_capacity >= 0);
    CREATE TABLE inbox_ticket_routing_queue (
      ticket_id INTEGER PRIMARY KEY REFERENCES tickets(id) ON DELETE CASCADE,
      enqueued_at TEXT NOT NULL
    );
    CREATE INDEX inbox_ticket_routing_order_idx ON inbox_ticket_routing_queue(enqueued_at, ticket_id);
    CREATE INDEX ticket_workload_assignee_idx ON tickets(workspace_id, assignee_id, team_id);
    CREATE VIEW unfinished_tickets AS
      SELECT t.id, t.workspace_id, t.team_id, t.assignee_id FROM tickets t
      JOIN ticket_types a ON a.workspace_id = t.workspace_id AND a.id = t.type_id
      JOIN json_each(a.states) state ON json_extract(state.value, '$.key') = t.state
      WHERE json_extract(state.value, '$.group') <> 'closed';
  `);
}
