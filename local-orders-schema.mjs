export function migrateLocalOrders(db) {
  db.exec(`
    CREATE TABLE local_order_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      replacements_enabled INTEGER NOT NULL CHECK (replacements_enabled IN (0,1))
    );
    CREATE TABLE local_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL,
      number TEXT NOT NULL COLLATE NOCASE,
      shop TEXT NOT NULL,
      currency TEXT NOT NULL,
      payment TEXT NOT NULL,
      fulfillment TEXT NOT NULL,
      items TEXT NOT NULL CHECK (json_type(items)='array'),
      shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK (shipping_cents>=0),
      tax_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_cents>=0),
      created_at TEXT NOT NULL,
      replacement_of INTEGER,
      reason TEXT,
      request_id TEXT,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      UNIQUE(workspace_id,id),
      UNIQUE(workspace_id,number),
      UNIQUE(workspace_id,request_id),
      CHECK ((replacement_of IS NULL AND reason IS NULL AND request_id IS NULL)
        OR (replacement_of IS NOT NULL AND reason IS NOT NULL AND request_id IS NOT NULL)),
      FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id,replacement_of) REFERENCES local_orders(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX local_orders_contact ON local_orders(workspace_id,contact_id,id DESC);
    CREATE INDEX local_orders_replaced ON local_orders(workspace_id,replacement_of);
  `);
}
