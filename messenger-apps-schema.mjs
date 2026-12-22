export function migrateMessengerApps(db) {
  db.exec(`
    CREATE TABLE workspace_messenger_apps (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      app TEXT NOT NULL CHECK(app='scheduling'),
      installed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      installed_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,app)
    );
    CREATE TABLE workspace_appointment_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      start_at INTEGER NOT NULL,
      end_at INTEGER NOT NULL CHECK(end_at>start_at),
      capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 50),
      open INTEGER NOT NULL DEFAULT 1 CHECK(open IN (0,1)),
      UNIQUE(workspace_id,id),
      UNIQUE(workspace_id,start_at,end_at)
    );
    CREATE TABLE workspace_appointment_bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      slot_id INTEGER NOT NULL,
      document_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      participant TEXT NOT NULL,
      contact_id INTEGER,
      booked_at INTEGER NOT NULL,
      UNIQUE(workspace_id,document_id,version,participant),
      FOREIGN KEY(workspace_id,slot_id) REFERENCES workspace_appointment_slots(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id,document_id) REFERENCES engagement_documents(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY(document_id,version) REFERENCES engagement_publications(document_id,version) ON DELETE CASCADE,
      FOREIGN KEY(contact_id) REFERENCES contacts(id) ON DELETE SET NULL
    );
    CREATE INDEX appointment_booking_slot ON workspace_appointment_bookings(workspace_id,slot_id);
  `);
}
