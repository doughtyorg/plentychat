export function migrateTeammateAccess(db) {
  db.exec(`
    ALTER TABLE memberships ADD COLUMN seat TEXT NOT NULL DEFAULT 'full' CHECK(seat IN ('full', 'limited'));
    ALTER TABLE memberships ADD COLUMN revoked_at INTEGER;
    ALTER TABLE memberships ADD COLUMN active_since INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE invitations ADD COLUMN seat TEXT NOT NULL DEFAULT 'full' CHECK(seat IN ('full', 'limited'));
    ALTER TABLE invitations ADD COLUMN role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner', 'member'));
    CREATE VIEW active_memberships AS SELECT workspace_id, user_id, role, seat, active_since
      FROM memberships WHERE revoked_at IS NULL;
  `);
}
