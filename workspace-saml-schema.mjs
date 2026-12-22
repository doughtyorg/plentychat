export function migrateWorkspaceSaml(db) {
  db.exec(`CREATE TABLE workspace_saml (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    idp_issuer TEXT NOT NULL, entry_point TEXT NOT NULL, certificate TEXT NOT NULL,
    enforced INTEGER NOT NULL DEFAULT 0 CHECK(enforced IN (0,1)), revision INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE workspace_saml_subjects (
    workspace_id INTEGER NOT NULL REFERENCES workspace_saml(workspace_id) ON DELETE CASCADE,
    subject TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY(workspace_id,subject), UNIQUE(workspace_id,user_id)
  );
  CREATE TABLE workspace_saml_requests (
    digest TEXT PRIMARY KEY, workspace_id INTEGER NOT NULL REFERENCES workspace_saml(workspace_id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, request_id TEXT NOT NULL UNIQUE, expected_user INTEGER REFERENCES users(id), source_session TEXT,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE workspace_saml_cache (
    workspace_id INTEGER NOT NULL REFERENCES workspace_saml(workspace_id) ON DELETE CASCADE,
    key TEXT NOT NULL, value TEXT NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,key)
  );
  CREATE TABLE workspace_saml_grants (
    workspace_id INTEGER NOT NULL REFERENCES workspace_saml(workspace_id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    revision INTEGER NOT NULL, expires_at INTEGER NOT NULL, PRIMARY KEY(workspace_id,session_hash)
  );
  CREATE INDEX workspace_saml_grants_session ON workspace_saml_grants(session_hash);
  CREATE TABLE workspace_saml_sessions (
    session_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE
  );`);
}
