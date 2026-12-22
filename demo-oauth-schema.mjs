export function migrateDemoOAuth(db) {
  db.exec(`CREATE TABLE demo_oauth_codes (
    digest TEXT PRIMARY KEY,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    actor INTEGER NOT NULL REFERENCES users(id),
    client TEXT NOT NULL,
    redirect TEXT NOT NULL,
    scope TEXT NOT NULL CHECK(scope='contacts:read'),
    challenge TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX demo_oauth_codes_workspace ON demo_oauth_codes(workspace_id);
  CREATE TABLE demo_oauth_tokens (
    digest TEXT PRIMARY KEY,
    code_digest TEXT NOT NULL UNIQUE REFERENCES demo_oauth_codes(digest) ON DELETE CASCADE,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX demo_oauth_tokens_workspace ON demo_oauth_tokens(workspace_id);`);
}
