import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

// Opens a store and returns the SQL it prepared, so the Messenger conversation lookups can be checked directly.
async function preparedStatements(file) {
  const seen = [];
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql, ...rest) {
    if (typeof sql === 'string') seen.push(sql);
    return prepare.call(this, sql, ...rest);
  };
  try {
    await (await openStore(file, { username: 'owner', workspaceName: 'Lookup plan' }, false)).close?.();
  } finally {
    DatabaseSync.prototype.prepare = prepare;
  }
  return seen;
}

test('Messenger conversation lookups find Intercom imports from the conversation, not by reading every import', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bettercom-lookup-plan-'));
  try {
    const file = join(dir, 'support.sqlite');
    const lookups = [...new Set(await preparedStatements(file))]
      .filter(sql => sql.includes("h.source = 'intercom'") && /ORDER BY CASE/.test(sql) && /c\.contact_id = \?|p\.token_hash = \?/.test(sql));
    assert.equal(lookups.length, 2, 'the visitor and signed-in lookups');

    const db = new DatabaseSync(file, { enableForeignKeyConstraints: false });
    for (const sql of lookups) {
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map(row => row.detail);
      // Searching import records by workspace and type alone reads every imported conversation, once per check.
      assert.ok(!plan.some(step => /intercom_import_records\w* \(workspace_id=\? AND entity_type=\?\)/.test(step)), plan.join('\n'));
      assert.ok(plan.some(step => /INDEX historical_cases_conversation_source \(workspace_id=\? AND conversation_id=\? AND source=\?\)/.test(step)),
        plan.join('\n'));
    }

    // The order is unchanged: the open native chat first, then an open imported conversation.
    const workspace = db.prepare('SELECT id FROM workspaces LIMIT 1').get().id;
    const contact = Number(db.prepare("INSERT INTO contacts (workspace_id, name, email, created_at) VALUES (?, 'Ada', '', '2026-01-01')")
      .run(workspace).lastInsertRowid);
    const conversation = db.prepare(`INSERT INTO conversations (id, workspace_id, contact_id, subject, status, updated_at, channel)
      VALUES (?, ?, ?, 'Hello', ?, ?, 'chat')`);
    const imported = (id, status, updatedAt) => {
      conversation.run(id, workspace, contact, status, updatedAt);
      db.prepare("INSERT INTO historical_cases (workspace_id, source, external_id, conversation_id) VALUES (?, 'intercom', ?, ?)")
        .run(workspace, 'ic-' + id, id);
      db.prepare(`INSERT INTO intercom_import_records (workspace_id, source_key, entity_type, external_id, local_id, updated_at)
        VALUES (?, 'source', 'conversation', ?, ?, '2026-01-01')`).run(workspace, 'ic-' + id, String(id));
    };
    imported(9001, 'open', '2025-03-01');
    imported(9002, 'resolved', '2025-04-01');
    conversation.run(9003, workspace, contact, 'resolved', '2025-05-01');
    conversation.run(9004, workspace, contact, 'open', '2026-12-17');
    const byContact = db.prepare(lookups.find(sql => sql.includes('c.contact_id = ?')));
    assert.equal(byContact.get(workspace, contact).id, 9004);
    db.prepare("UPDATE conversations SET status = 'resolved' WHERE id = 9004").run();
    assert.equal(byContact.get(workspace, contact).id, 9001);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
