export function migrateChannelRelay(db) {
  db.exec(`
    CREATE TABLE channel_relay_settings (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      connection TEXT NOT NULL,
      policy TEXT NOT NULL CHECK(json_type(policy)='object'),
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(workspace_id,connection)
    );
    CREATE TABLE channel_relay_contacts (
      workspace_id INTEGER NOT NULL,
      connection TEXT NOT NULL,
      remote_contact TEXT NOT NULL,
      contact_id INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,connection,remote_contact),
      FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
    CREATE TABLE channel_relay_threads (
      workspace_id INTEGER NOT NULL,
      connection TEXT NOT NULL,
      remote_thread TEXT NOT NULL,
      remote_contact TEXT NOT NULL,
      conversation_id INTEGER NOT NULL UNIQUE,
      last_inbound_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,connection,remote_thread),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    CREATE TABLE channel_relay_events (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      connection TEXT NOT NULL,
      event_key TEXT NOT NULL,
      signature TEXT NOT NULL,
      remote_thread TEXT NOT NULL,
      remote_contact TEXT NOT NULL,
      kind TEXT NOT NULL,
      conversation_id INTEGER,
      original_message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
      PRIMARY KEY(workspace_id,connection,event_key),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    CREATE TABLE channel_relay_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      connection TEXT NOT NULL,
      conversation_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      request_key TEXT NOT NULL,
      signature TEXT NOT NULL,
      payload TEXT NOT NULL CHECK(json_type(payload)='object'),
      ack_at INTEGER,
      UNIQUE(conversation_id,request_key),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX channel_relay_pending ON channel_relay_replies(workspace_id,connection,ack_at,id);
  `);
}

export function migrateChannelRelayOutbound(db) {
  db.exec(`
    CREATE TABLE channel_relay_optins (
      workspace_id INTEGER NOT NULL,
      connection TEXT NOT NULL,
      remote_contact TEXT NOT NULL,
      opted_in INTEGER NOT NULL CHECK(opted_in IN (0,1)),
      changed_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,connection,remote_contact),
      FOREIGN KEY(workspace_id,connection,remote_contact)
        REFERENCES channel_relay_contacts(workspace_id,connection,remote_contact) ON DELETE CASCADE
    );
    CREATE TABLE channel_relay_launches (
      workspace_id INTEGER NOT NULL,
      connection TEXT NOT NULL,
      request_key TEXT NOT NULL,
      signature TEXT NOT NULL,
      conversation_id INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,connection,request_key),
      FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id) ON DELETE CASCADE
    );
    ALTER TABLE channel_relay_replies ADD COLUMN consent_contact TEXT;
    ALTER TABLE channel_relay_replies ADD COLUMN canceled_at INTEGER;
  `);
}

export function migrateChannelRelayGuards(db) {
  db.exec(`
    ALTER TABLE channel_relay_optins ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK(revision >= 0);
    ALTER TABLE channel_relay_replies ADD COLUMN dispatch_mode TEXT NOT NULL DEFAULT 'human'
      CHECK(dispatch_mode IN ('human', 'automatic', 'template'));
    UPDATE channel_relay_replies SET dispatch_mode = CASE
      WHEN json_type(payload, '$.template') = 'object' THEN 'template'
      WHEN request_key = 'automatic-' || printf('%016d', message_id)
        AND (SELECT author_id FROM messages WHERE id=message_id) IS NULL THEN 'automatic'
      ELSE 'human'
    END;
  `);
}

// Replies PlentyChat sends itself (meta-channels.mjs) can be refused for good (failed_at, with Meta's reason) or tried
// again later (retry_at).
export function migrateChannelRelayDelivery(db) {
  const columns = new Set(db.prepare('PRAGMA table_info(channel_relay_replies)').all().map(column => column.name));
  for (const [name, type] of [['failed_at', 'INTEGER'], ['failure', 'TEXT'], ['attempts', 'INTEGER NOT NULL DEFAULT 0'], ['retry_at', 'INTEGER']])
    if (!columns.has(name)) db.exec(`ALTER TABLE channel_relay_replies ADD COLUMN ${name} ${type}`);
}
