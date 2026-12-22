// Teammates sign in with an email address. Their username stays as the handle teammates @mention.
// Invitations made before this name a username; new ones name an email address.
// A teammate's own change of address waits for a link sent to it, and a forgotten password is reset by email.
// Re-running is harmless, so tests that roll user_version back can migrate the same database again.
export function migrateAccountEmail(db) {
  const has = (table, column) => db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column);
  if (!has('users', 'email')) db.exec(`
    ALTER TABLE users ADD COLUMN email TEXT COLLATE NOCASE;
    CREATE UNIQUE INDEX users_email ON users(email) WHERE email IS NOT NULL;
  `);
  if (!has('invitations', 'email')) db.exec(`
    CREATE TABLE invitations_by_email (
      token_hash TEXT PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      email TEXT COLLATE NOCASE,
      username TEXT COLLATE NOCASE,
      name TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      seat TEXT NOT NULL DEFAULT 'full' CHECK(seat IN ('full', 'limited')),
      role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner', 'member')),
      CHECK ((email IS NULL) <> (username IS NULL)),
      UNIQUE (workspace_id, email),
      UNIQUE (workspace_id, username)
    );
    INSERT INTO invitations_by_email (token_hash, workspace_id, username, name, expires_at, seat, role)
      SELECT token_hash, workspace_id, username, name, expires_at, seat, role FROM invitations;
    DROP TABLE invitations;
    ALTER TABLE invitations_by_email RENAME TO invitations;
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_email_changes (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS password_resets_by_user ON password_resets(user_id);
  `);
}

// Whether the account's owner has shown that they receive mail at its address: 1 once they open a link sent there or sign in
// with Google for it, 0 while someone else's word is all there is (an invitation link can be opened by whoever has it, and an
// identity provider can name any address). NULL for accounts from before this was recorded.
export function migrateVerifiedEmail(db) {
  const columns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
  if (!columns.includes('email_verified')) db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER');
}

// Signing up with an email address: the address waits here until its owner opens the link sent to it, then chooses a
// name and password. An address can have several links waiting, so asking again doesn't cancel the first email.
export function migrateAccountSignups(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_signups (
      token_hash TEXT PRIMARY KEY,
      email TEXT NOT NULL COLLATE NOCASE,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS account_signups_by_email ON account_signups(email);
  `);
}
