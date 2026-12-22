export function migrateWorkspaceOwners(db) {
  db.exec(`
    CREATE TABLE workspace_notice_owners (
      workspace_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      notice_email TEXT,
      nominated_at TEXT NOT NULL,
      PRIMARY KEY (workspace_id, user_id),
      FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
    INSERT INTO workspace_notice_owners (workspace_id, user_id, nominated_at)
      SELECT workspace_id, user_id, STRFTIME('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM memberships WHERE role = 'owner';
    CREATE TRIGGER workspace_notice_owner_on_create AFTER INSERT ON memberships WHEN NEW.role = 'owner'
    BEGIN
      INSERT INTO workspace_notice_owners (workspace_id, user_id, nominated_at)
        VALUES (NEW.workspace_id, NEW.user_id, STRFTIME('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;
  `);
}
