import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../store.mjs';
import { migrate } from '../schema.mjs';
import { selfHosted } from '../edition.mjs';

test('free workspaces always show Powered by PlentyChat; paid ones can hide it', { skip: selfHosted() && 'needs Pro without a license' }, async () => {
  const { messengerBranding, accounts, workspaceSecurity } = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const other = await accounts.createWorkspace('Separate support', 1);

  assert.deepEqual(await messengerBranding.settings(1), { plan: 'free', canHide: false, hidePoweredBy: false });
  assert.equal(await messengerBranding.showPoweredBy(1), true);
  await assert.rejects(() => messengerBranding.save(1, 1, { hidePoweredBy: true }), { status: 402, message: /Upgrade to Pro/ });
  await assert.rejects(() => messengerBranding.save(1, 1, { hidePoweredBy: 'yes' }), { status: 400 });
  assert.deepEqual(await messengerBranding.save(1, 1, { hidePoweredBy: false }), { plan: 'free', canHide: false, hidePoweredBy: false });
  await assert.rejects(() => messengerBranding.setPlan(1, 'enterprise'), { status: 400 });

  await messengerBranding.setPlan(1, 'paid');
  assert.deepEqual(await messengerBranding.save(1, 1, { hidePoweredBy: true }), { plan: 'paid', canHide: true, hidePoweredBy: true });
  assert.equal(await messengerBranding.showPoweredBy(1), false);
  assert.equal(await messengerBranding.showPoweredBy(other.id), true, 'one workspace’s plan does not change another’s Messenger');
  const auditActions = async () => (await workspaceSecurity.findAudit(1, 'Powered by PlentyChat', Number.MAX_SAFE_INTEGER)).rows.map(row => row.action);
  assert.deepEqual(await auditActions(), ['Hid Powered by PlentyChat'], 'saving the value it already had logged nothing');
  await messengerBranding.save(1, 1, { hidePoweredBy: true });
  assert.deepEqual(await auditActions(), ['Hid Powered by PlentyChat']);

  // Moving back to the free plan brings the link back without losing the saved choice.
  await messengerBranding.setPlan(1, 'free');
  assert.equal(await messengerBranding.showPoweredBy(1), true);
  assert.deepEqual(await messengerBranding.settings(1), { plan: 'free', canHide: false, hidePoweredBy: true });
  await messengerBranding.setPlan(1, 'paid');
  assert.equal(await messengerBranding.showPoweredBy(1), false);
  await messengerBranding.save(1, 1, { hidePoweredBy: false });
  assert.equal(await messengerBranding.showPoweredBy(1), true);
  assert.deepEqual(await auditActions(), ['Showed Powered by PlentyChat', 'Hid Powered by PlentyChat']);
});

test('Schema 180 adds the plan and Messenger branding tables to a database from before it', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    db.exec('DROP TABLE workspace_plans; DROP TABLE workspace_messenger_branding; PRAGMA user_version = 179');
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workspace_plans').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM workspace_messenger_branding').get().n, 0);
  } finally {
    db.close();
  }
});
