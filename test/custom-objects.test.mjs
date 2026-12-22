import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.mjs';

async function fixture() {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  const lead = await store.startChat(1, { name: 'Dana', email: 'dana@example.test', message: 'Where is my shipment?' });
  const other = await store.startChat(1, { name: 'Robin', email: 'robin@example.test', message: 'I need a different order.' });
  const type = await store.customObjects.createType(1, { name: 'Shipment', fields: [
    { label: 'Tracking number', kind: 'text', required: true },
    { label: 'Expected date', kind: 'date' },
    { label: 'Shipped', kind: 'checkbox' },
    { label: 'Units', kind: 'number' },
  ] });
  return { store, lead: lead.conversation, leadToken: lead.token, other: other.conversation, type };
}

test('API-006 links typed records to individual Inbox contacts and scopes edits by workspace and contact', async () => {
  const { store, lead, leadToken, other, type } = await fixture();
  const draft = { typeId: type.id, title: 'Shipment 62', fieldValues: {
    tracking_number: 'BC-62', expected_date: '2026-12-10', shipped: false, units: 0,
  } };
  const shipment = await store.customObjects.save(1, lead.contactId, null, draft);
  await store.customObjects.save(1, other.contactId, null, { ...draft, title: 'Private record for Robin' });
  assert.deepEqual((await store.conversation(1, lead.id, 1)).relatedObjects.records.map(row => row.title), ['Shipment 62']);
  assert.deepEqual((await store.conversation(1, other.id, 1)).relatedObjects.records.map(row => row.title), ['Private record for Robin']);
  assert.equal((await (await store.widgetSession(1, leadToken)).thread).relatedObjects, undefined);
  const workspace = await store.accounts.createWorkspace('Unrelated workspace', 1);
  assert.deepEqual(await store.customObjects.types(workspace.id), []);
  await assert.rejects(() => store.customObjects.forContact(workspace.id, lead.contactId), { status: 404 });
  await assert.rejects(() => store.customObjects.save(1, other.contactId, shipment.id, draft), { status: 404 });
  await assert.rejects(() => store.customObjects.save(1, lead.contactId, shipment.id, { ...draft, revision: 0 }), { status: 412 });
  await assert.rejects(() => store.customObjects.save(1, lead.contactId, null, { ...draft, fieldValues: { tracking_number: 'X', expected_date: '2026-02-31' } }), { status: 400 });
  assert.deepEqual((await store.customObjects.forContact(1, lead.contactId)).records[0].fieldValues, draft.fieldValues);
  const edit = await store.customObjects.save(1, lead.contactId, shipment.id, { ...draft, revision: shipment.revision, title: 'Shipment 62 updated' });
  assert.equal(edit.revision, 2);
});

test('API-006 follows the surviving contact and removes linked records on contact erasure', async () => {
  const { store, lead, type } = await fixture();
  const target = await store.contacts.createContact(1, { name: 'Dana', email: 'dana@example.test', externalId: 'dana', metadata: { role: 'User' } });
  await store.contacts.saveProfile(1, lead.contactId, {}, { role: 'Lead' }, {});
  const shipment = await store.customObjects.save(1, lead.contactId, null, { typeId: type.id, title: 'Shipment 62', fieldValues: { tracking_number: 'BC-62' } });
  const preview = await store.contactLifecycle.preview(1, lead.contactId, target);
  assert.equal(preview.records, 1);
  await store.contactLifecycle.merge(1, lead.contactId, target, preview.revision);
  assert.equal((await store.conversation(1, lead.id, 1)).relatedObjects.records[0].id, shipment.id);
  await assert.rejects(() => store.customObjects.forContact(1, lead.contactId), { status: 404 });
  const erase = await store.contactLifecycle.erasePreview(1, target);
  assert.equal(erase.records, 1);
  await store.contactLifecycle.erase(1, target, erase.revision, String(target));
  await assert.rejects(() => store.customObjects.forContact(1, target), { status: 404 });
});
