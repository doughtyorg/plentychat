export function migrateSurveyEmail(db) {
  db.exec(`
    CREATE TABLE survey_email_invitations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      survey_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      message BLOB,
      FOREIGN KEY (workspace_id,survey_id) REFERENCES engagement_documents(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY (survey_id,version) REFERENCES engagement_publications(document_id,version) ON DELETE CASCADE,
      FOREIGN KEY (workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX survey_email_by_workspace ON survey_email_invitations(workspace_id,survey_id,created_at DESC);
    CREATE INDEX survey_email_expiry ON survey_email_invitations(expires_at);
  `);
}
