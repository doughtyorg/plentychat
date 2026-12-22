export function migrateChatAttachments(db) {
  db.exec(`
    CREATE TABLE chat_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp','image/gif')),
      caption TEXT NOT NULL DEFAULT '',
      content BLOB NOT NULL,
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(conversation_id, message_id) REFERENCES messages(conversation_id, id) ON DELETE CASCADE
    );
    CREATE INDEX chat_attachments_thread ON chat_attachments(workspace_id, conversation_id, message_id, id);
  `);
}

const imageCheck = "CHECK(mime IN ('image/png','image/jpeg','image/webp','image/gif'))";
const fileCheck = "CHECK(mime IN ('image/png','image/jpeg','image/webp','image/gif','application/pdf'))";

// Messenger files can be PDFs too (schema 189). SQLite can't change a column's CHECK in place, so the table is copied
// into a new one with the wider check, keeping its rows, ids, indexes and triggers. Foreign keys are off while
// migrations run, so dropping the old table deletes nothing that refers to it. A table that already takes PDFs is left.
export function migrateChatDocuments(db) {
  const { sql } = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'chat_attachments'").get();
  if (sql.includes(fileCheck)) return;
  if (!sql.includes(imageCheck)) throw new Error('chat_attachments has an unexpected file type check.');
  const dependents = db.prepare(`SELECT type, name, sql FROM sqlite_schema
    WHERE tbl_name = 'chat_attachments' AND type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name`).all();
  const sequence = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'chat_attachments'").get()?.seq ?? 0;
  // Dropped first, so dropping the table fires no trigger: a moved file's key must not be queued for deletion.
  for (const { type, name } of dependents) db.exec(`DROP ${type === 'index' ? 'INDEX' : 'TRIGGER'} ${name}`);
  db.exec(sql.replace(/^CREATE TABLE "?chat_attachments"?(?=[\s(])/, 'CREATE TABLE chat_attachments_new')
    .replace(imageCheck, fileCheck));
  db.exec(`INSERT INTO chat_attachments_new SELECT * FROM chat_attachments;
    DROP TABLE chat_attachments;
    ALTER TABLE chat_attachments_new RENAME TO chat_attachments;`);
  for (const { sql: dependent } of dependents) db.exec(dependent);
  db.prepare(`INSERT INTO sqlite_sequence(name, seq) SELECT 'chat_attachments', ?
    WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'chat_attachments')`).run(sequence);
  db.prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'chat_attachments'").run(sequence);
}
