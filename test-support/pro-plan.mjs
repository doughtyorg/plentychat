import { DatabaseSync } from 'node:sqlite';

// Puts a test database's workspace on Pro, as a complimentary grant does, so its AI agent may go live and use the
// server's AI keys. The server reads the plan on every request, so this works while it runs.
export function grantPro(database, workspace = 1) {
  const db = new DatabaseSync(database);
  try {
    db.prepare(`INSERT INTO workspace_subscriptions(workspace_id, complimentary, updated_at) VALUES (?, 1, 0)
      ON CONFLICT(workspace_id) DO UPDATE SET complimentary = 1`).run(workspace);
    db.prepare(`INSERT INTO workspace_plans(workspace_id, plan, updated_at) VALUES (?, 'paid', 0)
      ON CONFLICT(workspace_id) DO UPDATE SET plan = 'paid'`).run(workspace);
  } finally {
    db.close();
  }
}
