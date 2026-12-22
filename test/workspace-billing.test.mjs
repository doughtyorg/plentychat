import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('billing records and message thresholds are isolated by workspace and usage month', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const other = await store.accounts.createWorkspace('Other workspace', 1);
  const { workspaceBilling: billing } = store;
  const record = await billing.record(1, 1, {
    number: 'BC-410', issuedOn: '2026-10-01', startsOn: '2026-09-01',
    endsOn: '2026-09-30', totalMinor: 12900, currency: 'USD',
  });
  assert.deepEqual(await billing.findInvoice(1, record.id), record);
  await assert.rejects(() => billing.findInvoice(other.id, record.id), { status: 404 });
  await assert.rejects(() => billing.record(1, 1, { ...record, number: 'bc-410' }), { status: 409 });
  assert.equal((await billing.setAlert(1, 1, 'chat', 1)).alert, null);
  await store.startChat(other.id, { name: 'Other customer', email: 'other@example.test', message: 'Other workspace message' });
  assert.deepEqual(await billing.evaluateAlerts(), []);
  await store.startChat(1, { name: 'Workspace customer', email: 'one@example.test', message: 'Workspace message' });
  assert.equal((await billing.evaluateAlerts())[0].count, 1);
  assert.deepEqual(await billing.evaluateAlerts(), []);
  assert.equal((await (await billing.view(1)).usage.find(row => row.channel === 'chat')).count, 1);
  const today = new Date();
  const nextMonth = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1);
  assert.equal((await (await billing.view(1, nextMonth)).usage[0]).count, 0);
  assert.deepEqual((await billing.view(1, nextMonth)).alerts, []);
});

test('the native app reads only the latest published workspace carousel', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const other = await store.accounts.createWorkspace('Separate workspace', 1);
  const { mobileOnboarding: onboarding } = store;
  const pages = [{ title: 'Welcome', body: 'Start an order.' }, { title: 'Finish', body: 'Configure notifications.' }];
  assert.equal(await onboarding.live(1), null);
  const first = await onboarding.save(1, 1, { revision: 0, pages, permission: 'notifications' });
  assert.equal(await onboarding.live(1), null);
  const ready = await onboarding.publish(1, 1, { revision: first.revision, live: true });
  assert.deepEqual((await onboarding.live(1)).pages, pages);
  const changed = await onboarding.save(1, 1, { revision: ready.revision, pages: [...pages, { title: 'Draft', body: 'Unknown' }], permission: 'none' });
  assert.deepEqual((await onboarding.live(1)).pages, pages);
  assert.equal(await onboarding.live(other.id), null);
  await assert.rejects(() => onboarding.publish(1, 1, { revision: ready.revision, live: false }), { status: 412 });
  await onboarding.publish(1, 1, { revision: changed.revision, live: false });
  assert.equal(await onboarding.live(1), null);
});
