export function migrateSequenceCompany(db) {
  db.exec(`ALTER TABLE sequence_runs ADD COLUMN company_snapshot TEXT CHECK(company_snapshot IS NULL OR json_type(company_snapshot) = 'object');`);
}
