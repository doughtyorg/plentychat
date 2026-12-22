export function migrateAccountTotp(db) {
  db.exec(`CREATE TABLE account_totp (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    wrapped_secret TEXT NOT NULL,
    pending_until INTEGER,
    enabled_at INTEGER,
    last_counter INTEGER NOT NULL DEFAULT -1
  );
  CREATE TABLE account_totp_recovery (
    user_id INTEGER NOT NULL REFERENCES account_totp(user_id) ON DELETE CASCADE,
    digest TEXT NOT NULL,
    PRIMARY KEY(user_id,digest)
  );`);
}
