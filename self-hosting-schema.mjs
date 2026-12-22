// Tables for Pro on self-hosted servers. A self-hosted server uses pro_licenses and pro_engine; plentychat.co uses
// self_hosted_licenses.
export function migrateSelfHosting(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pro_licenses (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      license TEXT NOT NULL UNIQUE,
      secret TEXT NOT NULL,
      token TEXT,
      elsewhere TEXT,
      turn TEXT,
      checkout_at INTEGER NOT NULL DEFAULT 0,
      known_pro INTEGER NOT NULL DEFAULT 0 CHECK (known_pro IN (0, 1)),
      past_due INTEGER NOT NULL DEFAULT 0 CHECK (past_due IN (0, 1)),
      can_manage INTEGER NOT NULL DEFAULT 0 CHECK (can_manage IN (0, 1)),
      renews_at INTEGER,
      ends_at INTEGER,
      checked_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS pro_engine (
      version TEXT PRIMARY KEY,
      signature TEXT NOT NULL,
      code TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS self_hosted_licenses (
      license TEXT PRIMARY KEY,
      secret_hash TEXT NOT NULL,
      workspace INTEGER NOT NULL,
      origin TEXT NOT NULL,
      turn TEXT,
      previous_turn TEXT,
      renewed_at INTEGER,
      covered_until INTEGER NOT NULL DEFAULT 0,
      moves TEXT NOT NULL DEFAULT '[]',
      stripe_customer_id TEXT UNIQUE,
      created_at INTEGER NOT NULL
    );
  `);
}
