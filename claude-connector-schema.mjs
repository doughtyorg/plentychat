export function migrateClaudeConnector(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS claude_oauth_clients (
      client_id TEXT PRIMARY KEY,
      client_name TEXT NOT NULL,
      redirect_uris TEXT NOT NULL CHECK(json_valid(redirect_uris)),
      auth_method TEXT NOT NULL CHECK(auth_method IN ('none', 'client_secret_post', 'client_secret_basic')),
      secret_hash TEXT,
      is_dynamic INTEGER NOT NULL DEFAULT 1 CHECK(is_dynamic IN (0, 1)),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS claude_oauth_clients_created ON claude_oauth_clients(created_at DESC);

    CREATE TABLE IF NOT EXISTS claude_oauth_grants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id TEXT NOT NULL,
      client_name TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
      all_owned INTEGER NOT NULL DEFAULT 0 CHECK(all_owned IN (0, 1)),
      saml_revision INTEGER,
      scope TEXT NOT NULL,
      resource TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS claude_oauth_grants_user ON claude_oauth_grants(user_id, revoked_at, id DESC);
    CREATE INDEX IF NOT EXISTS claude_oauth_grants_workspace ON claude_oauth_grants(workspace_id, revoked_at, id DESC);

    CREATE TABLE IF NOT EXISTS claude_oauth_codes (
      digest TEXT PRIMARY KEY,
      grant_id INTEGER NOT NULL REFERENCES claude_oauth_grants(id) ON DELETE CASCADE,
      client_id TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      challenge TEXT NOT NULL,
      resource TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS claude_oauth_codes_expiry ON claude_oauth_codes(expires_at);

    CREATE TABLE IF NOT EXISTS claude_oauth_tokens (
      digest TEXT PRIMARY KEY,
      grant_id INTEGER NOT NULL REFERENCES claude_oauth_grants(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('access', 'refresh')),
      expires_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS claude_oauth_tokens_grant ON claude_oauth_tokens(grant_id, kind, revoked_at);
    CREATE INDEX IF NOT EXISTS claude_oauth_tokens_expiry ON claude_oauth_tokens(expires_at);

    CREATE TABLE IF NOT EXISTS claude_connector_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      all_owned INTEGER NOT NULL DEFAULT 0 CHECK(all_owned IN (0, 1)),
      saml_revision INTEGER,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      last_four TEXT NOT NULL,
      scope TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS claude_connector_tokens_workspace ON claude_connector_tokens(workspace_id, revoked_at, id DESC);
    CREATE INDEX IF NOT EXISTS claude_connector_tokens_user ON claude_connector_tokens(user_id, revoked_at, id DESC);
  `);
}
