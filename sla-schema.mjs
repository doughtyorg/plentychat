export function migrateSla(db) {
  db.exec(`
    CREATE TABLE sla_policies (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      policy TEXT NOT NULL CHECK(json_valid(policy)),
      UNIQUE(workspace_id, name)
    );
    CREATE TABLE conversation_sla (
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER PRIMARY KEY,
      policy_id INTEGER NOT NULL REFERENCES sla_policies(id),
      snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
      schedule TEXT CHECK(schedule IS NULL OR json_valid(schedule)),
      applied_at TEXT NOT NULL,
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE sla_states (
      id INTEGER PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversation_sla(conversation_id) ON DELETE CASCADE,
      state TEXT NOT NULL CHECK(state IN ('open', 'waiting', 'snoozed', 'resolved')),
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX sla_states_history ON sla_states(conversation_id, id);
  `);
}
