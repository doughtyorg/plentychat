export function migrateSequenceWebhooks(db) {
  db.exec(`CREATE TABLE sequence_webhook_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    run_id INTEGER NOT NULL REFERENCES sequence_runs(id) ON DELETE CASCADE,
    step_index INTEGER NOT NULL,
    delivery_key TEXT NOT NULL UNIQUE,
    endpoint TEXT NOT NULL,
    payload TEXT CHECK(payload IS NULL OR json_type(payload) = 'object'),
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued', 'sending', 'sent', 'failed', 'canceled')),
    attempts INTEGER NOT NULL DEFAULT 0,
    due_at INTEGER NOT NULL,
    claimed_at INTEGER,
    finished_at INTEGER,
    status INTEGER,
    UNIQUE(run_id, step_index)
  );
  CREATE INDEX sequence_webhook_due ON sequence_webhook_jobs(due_at, id) WHERE state = 'queued';`);
}
