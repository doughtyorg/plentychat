export function migrateCrmCases(db) {
  db.exec(`
    CREATE TABLE crm_account_snapshots (
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      connector_id INTEGER NOT NULL,
      connector_revision INTEGER NOT NULL,
      email_hash TEXT NOT NULL,
      account_id TEXT NOT NULL,
      fields TEXT NOT NULL CHECK(json_type(fields)='array'),
      synced_at TEXT NOT NULL,
      PRIMARY KEY(workspace_id,contact_id),
      FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
    CREATE TABLE crm_linked_cases (
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      request_id TEXT NOT NULL,
      delivery_key TEXT NOT NULL UNIQUE,
      account_id TEXT NOT NULL,
      subject TEXT NOT NULL,
      receiver TEXT NOT NULL,
      case_id TEXT,
      created_at TEXT,
      PRIMARY KEY(workspace_id,request_id),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX crm_cases_by_contact ON crm_linked_cases(workspace_id,contact_id,conversation_id,created_at DESC);
  `);
}
