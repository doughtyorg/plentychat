export function migrateWorkspaceScim(db) {
  db.exec(`CREATE TABLE workspace_scim_credentials (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    digest TEXT NOT NULL UNIQUE,
    last_four TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE workspace_scim_users (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id),
    external_id TEXT,
    active INTEGER NOT NULL CHECK(active IN (0,1)),
    deleted_at INTEGER,
    PRIMARY KEY(workspace_id,id),
    UNIQUE(workspace_id,user_id),
    UNIQUE(workspace_id,external_id)
  );
  CREATE TABLE workspace_scim_groups (
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    external_id TEXT,
    name TEXT NOT NULL COLLATE NOCASE,
    role TEXT CHECK(role IN ('owner','member')),
    seat TEXT CHECK(seat IN ('full','limited')),
    PRIMARY KEY(workspace_id,id),
    UNIQUE(workspace_id,external_id),
    UNIQUE(workspace_id,name),
    CHECK((role IS NULL AND seat IS NULL) OR (role='owner' AND seat='full') OR (role='member' AND seat IS NOT NULL))
  );
  CREATE TABLE workspace_scim_group_members (
    workspace_id INTEGER NOT NULL,
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY(workspace_id,group_id,user_id),
    FOREIGN KEY(workspace_id,group_id) REFERENCES workspace_scim_groups(workspace_id,id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id,user_id) REFERENCES workspace_scim_users(workspace_id,id) ON DELETE CASCADE
  );
  CREATE INDEX workspace_scim_member_groups ON workspace_scim_group_members(workspace_id,user_id);
  CREATE INDEX workspace_scim_user_account ON workspace_scim_users(user_id);`);
}
