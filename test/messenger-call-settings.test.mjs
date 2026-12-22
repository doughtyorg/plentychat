import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../store.mjs';
import { migrate } from '../schema.mjs';

test('customers can request Messenger calls only after an owner turns it on', async () => {
  const { messengerCallSettings: calls, accounts, workspaceSecurity } = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const other = await accounts.createWorkspace('Separate support', 1);

  assert.deepEqual(await calls.settings(1), { customerRequests: false });
  assert.equal(await calls.allowsRequest(1), false);
  await assert.rejects(() => calls.save(1, 1, { customerRequests: 'yes' }), { status: 400 });
  await assert.rejects(() => calls.save(1, 1, {}), { status: 400 });
  await assert.rejects(() => calls.save(1, 1, null), { status: 400 });

  const auditActions = async () => (await workspaceSecurity.findAudit(1, 'customer call requests', Number.MAX_SAFE_INTEGER)).rows.map(row => row.action);
  assert.deepEqual(await calls.save(1, 1, { customerRequests: false }), { customerRequests: false });
  assert.deepEqual(await auditActions(), [], 'saving the value it already had logged nothing');

  assert.deepEqual(await calls.save(1, 1, { customerRequests: true }), { customerRequests: true });
  assert.equal(await calls.allowsRequest(1), true);
  assert.equal(await calls.allowsRequest(other.id), false, 'one workspace’s setting does not change another’s Messenger');
  await calls.save(1, 1, { customerRequests: true });
  assert.deepEqual(await auditActions(), ['Turned on customer call requests']);

  await calls.save(1, 1, { customerRequests: false });
  assert.equal(await calls.customerRequests(1), false);
  assert.deepEqual(await auditActions(), ['Turned off customer call requests', 'Turned on customer call requests']);
});

test('a browser support line that rings a team can still ask for its call while requests are off', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const team = await store.inboxTeams.save(1, null, { name: 'Billing', members: [1] });
  await store.browserPhoneLine.save(1, { name: 'Billing line', greeting: 'Choose an option.', enabled: true,
    options: [{ key: 1, team: team.id, title: 'Ring billing', kind: 'team' },
      { key: 2, team: team.id, title: 'Call me back', kind: 'callback' },
      { key: 3, team: team.id, title: 'Chat instead', kind: 'chat' }] });
  const context = { name: 'Caller', email: 'caller@example.test', message: 'Invoice question' };
  const line = async key => {
    const transfer = await store.startBrowserPhoneLine(1, key, context);
    return (await store.messengerCallScope(1, transfer.thread, transfer.token)).line;
  };
  const ring = await line(1);
  const callback = await line(2);
  const chat = await line(3);
  assert.equal(ring.kind, 'team');
  assert.equal(await store.messengerCallSettings.allowsRequest(1, ring), true);
  assert.equal(await store.messengerCallSettings.allowsRequest(1, callback), false);
  assert.equal(await store.messengerCallSettings.allowsRequest(1, chat), false);
  await store.messengerCallSettings.save(1, 1, { customerRequests: true });
  assert.equal(await store.messengerCallSettings.allowsRequest(1, callback), true);
});

test('Schema 182 adds the Messenger call settings table to a database from before it', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    db.exec('DROP TABLE messenger_call_settings; PRAGMA user_version = 181');
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM messenger_call_settings').get().n, 0);
  } finally {
    db.close();
  }
});
