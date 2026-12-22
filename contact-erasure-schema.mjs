export function migrateContactErasure(db) {
  db.exec(`
    CREATE TABLE contact_export_members (
      job_id INTEGER NOT NULL REFERENCES contact_export_jobs(id) ON DELETE CASCADE,
      contact_id INTEGER NOT NULL,
      PRIMARY KEY(job_id, contact_id)
    );
    CREATE INDEX contact_export_members_by_contact ON contact_export_members(contact_id, job_id);
  `);
}
