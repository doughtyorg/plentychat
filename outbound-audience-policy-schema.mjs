export function migrateOutboundAudiencePolicy(db) {
  db.exec(`CREATE TABLE workspace_outbound_audience_policies (
    workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    field TEXT NOT NULL CHECK(field IN ('country', 'region')),
    allowed_values TEXT NOT NULL CHECK(json_type(allowed_values) = 'array')
  );`);
}
