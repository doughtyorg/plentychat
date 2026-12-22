export function migrateSequenceEntry(db) {
  const previousId = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'sequence_runs'").get()?.seq ?? 0;
  db.exec(`
    ALTER TABLE sequences ADD COLUMN entry_options TEXT NOT NULL DEFAULT '{}' CHECK(json_type(entry_options) = 'object');
    ALTER TABLE sequences ADD COLUMN entry_started_at INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE sequence_runs_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      sequence_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      steps TEXT NOT NULL CHECK(json_valid(steps)),
      stop_on_reply INTEGER NOT NULL CHECK(stop_on_reply IN (0, 1)),
      next_step INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      state TEXT NOT NULL DEFAULT 'running' CHECK(state IN ('running', 'completed', 'stopped')),
      exit_reason TEXT,
      goal_event TEXT,
      goal_days INTEGER,
      goal_event_cursor INTEGER,
      entry_key TEXT NOT NULL DEFAULT 'main',
      entry_label TEXT NOT NULL DEFAULT 'Primary entry',
      entry_slot INTEGER NOT NULL DEFAULT 0,
      UNIQUE(sequence_id, contact_id, entry_key, entry_slot),
      FOREIGN KEY (workspace_id, sequence_id) REFERENCES sequences(workspace_id, id),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id)
    );
    INSERT INTO sequence_runs_new (id, workspace_id, sequence_id, contact_id, steps, stop_on_reply, next_step, due_at,
      started_at, finished_at, state, exit_reason, goal_event, goal_days, goal_event_cursor)
    SELECT id, workspace_id, sequence_id, contact_id, steps, stop_on_reply, next_step, due_at,
      started_at, finished_at, state, exit_reason, goal_event, goal_days, goal_event_cursor FROM sequence_runs;
    DROP TABLE sequence_runs;
    ALTER TABLE sequence_runs_new RENAME TO sequence_runs;
    CREATE INDEX active_sequence_runs ON sequence_runs(state, due_at, id);
    CREATE INDEX sequence_runs_by_contact ON sequence_runs(workspace_id, contact_id, state);
    CREATE UNIQUE INDEX delivery_run_parent ON sequence_runs(workspace_id, id, contact_id);
  `);
  const row = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'sequence_runs'").get();
  if (!row) db.prepare("INSERT INTO sqlite_sequence(name, seq) VALUES ('sequence_runs', ?)").run(previousId);
  else if (row.seq < previousId) db.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'sequence_runs'").run(previousId);
}
