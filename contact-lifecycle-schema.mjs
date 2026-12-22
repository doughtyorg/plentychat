export function migrateContactLifecycle(db) {
  db.exec(`
    ALTER TABLE contacts ADD COLUMN archived_at TEXT;
    ALTER TABLE contacts ADD COLUMN merged_into INTEGER;
    CREATE INDEX contacts_active_by_workspace ON contacts(workspace_id, id) WHERE archived_at IS NULL;

    CREATE TABLE contact_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('created', 'updated', 'role_changed', 'archived', 'restored', 'merged', 'deleted')),
      occurred_at TEXT NOT NULL,
      survivor_id INTEGER
    );
    CREATE INDEX contact_changes_cursor ON contact_changes(workspace_id, id);

    CREATE TRIGGER contact_changes_insert AFTER INSERT ON contacts
    BEGIN
      INSERT INTO contact_changes(workspace_id, contact_id, kind, occurred_at)
      VALUES (NEW.workspace_id, NEW.id, 'created', NEW.created_at);
    END;

    CREATE TRIGGER contact_changes_update AFTER UPDATE ON contacts
    WHEN NEW.merged_into IS NULL AND (
      NEW.name IS NOT OLD.name OR NEW.email IS NOT OLD.email OR NEW.phone IS NOT OLD.phone OR
      NEW.store IS NOT OLD.store OR NEW.external_id IS NOT OLD.external_id OR NEW.profile_data IS NOT OLD.profile_data OR
      NEW.archived_at IS NOT OLD.archived_at OR NEW.updated_at IS NOT OLD.updated_at)
    BEGIN
      INSERT INTO contact_changes(workspace_id, contact_id, kind, occurred_at)
      VALUES (NEW.workspace_id, NEW.id,
        CASE
          WHEN NEW.archived_at IS NOT NULL AND OLD.archived_at IS NULL THEN 'archived'
          WHEN NEW.archived_at IS NULL AND OLD.archived_at IS NOT NULL THEN 'restored'
          WHEN json_extract(NEW.profile_data, '$.role') IS NOT json_extract(OLD.profile_data, '$.role') THEN 'role_changed'
          ELSE 'updated'
        END, NEW.updated_at);
    END;

    CREATE TRIGGER contact_changes_delete AFTER DELETE ON contacts
    WHEN OLD.merged_into IS NULL
    BEGIN
      INSERT INTO contact_changes(workspace_id, contact_id, kind, occurred_at)
      VALUES (OLD.workspace_id, OLD.id, 'deleted', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;
  `);
}
