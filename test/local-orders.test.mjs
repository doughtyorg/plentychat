import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const sample = { number: 'TEST-781', shop: 'Demo storefront', currency: 'USD', payment: 'paid', fulfillment: 'fulfilled',
  shippingCents: 600, taxCents: 100, items: [{ name: 'Insulated mug', quantity: 2, priceCents: 1500 }] };

test('API-008 applies owner settings, scopes order actions, and records one zero-cost replacement through retries', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const invite = await store.accounts.invite(1, 'test-member@example.com', 'Test member');
  const member = (await store.accounts.acceptInvitation(invite.token, null, null)).user.id;
  const first = await store.startChat(1, { name: 'Order contact', email: 'orders@example.test', message: 'Broken mug' });
  const other = await store.startChat(1, { name: 'Separate contact', email: 'separate@example.test', message: 'Other request' });
  const thread = first.conversation.id;
  const write = (action, input, order = null, user = 1, id = thread) => store.writeInboxOrder(1, id, user, undefined, action, order, input);
  assert.equal((await store.conversation(1, thread, member)).localOrders, undefined);
  await assert.rejects(() => write('create', sample, null, member), { status: 403 });
  const { result: original } = await write('create', sample);
  const request = { reason: 'damaged', requestId: 'local-replace-0123456789', items: [{ id: 1, quantity: 2 }] };
  await assert.rejects(() => write('replace', request, original.id), { status: 403 });
  await write('configure', { enabled: true });
  await assert.rejects(() => write('replace', request, original.id, member), { status: 403 });
  await assert.rejects(() => write('replace', request, original.id, 1, other.conversation.id), { status: 404 });
  await assert.rejects(() => write('replace', { ...request, items: [{ id: 2, quantity: 1 }] }, original.id), { status: 400 });
  const view = async (user = 1, id = thread) => (await store.conversation(1, id, user)).localOrders;
  assert.deepEqual((await view(member)).orders.map(row => [row.number, row.totalCents, row.canReplace]), [[sample.number, 3700, false]]);
  assert.deepEqual((await view(1, other.conversation.id)).orders, []);
  const { result: created } = await write('replace', request, original.id);
  const { result: retried } = await write('replace', request, original.id);
  assert.equal(retried.id, created.id);
  assert.equal(retried.repeated, true);
  await assert.rejects(() => write('replace', { ...request, reason: 'incorrect' }, original.id), { status: 409 });
  await assert.rejects(() => write('replace', { ...request, requestId: 'distinct-retry-0123456789' }, original.id), { status: 409 });
  const [order] = (await view()).orders;
  assert.equal(order.totalCents, 3700);
  assert.equal(order.items[0].quantity, 2);
  assert.equal(order.canReplace, false);
  assert.deepEqual(order.replacements.map(row => [row.number, row.totalCents, row.payment, row.fulfillment]),
    [[created.number, 0, 'paid', 'unfulfilled']]);
  const audit = (await store.workspaceSecurity.findAudit(1, 'Created local order replacement', Number.MAX_SAFE_INTEGER)).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor, 'Owner');
  assert.match(audit[0].detail, new RegExp(created.number));
  assert.equal((await (await store.widgetSession(1, first.token)).thread).localOrders, undefined);
});

test('API-008 follows contact merge and cascades local original and replacement orders on erasure', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const start = (await store.startChat(1, { name: 'Order lead', email: 'merge@example.test', message: 'Mug arrived' })).conversation;
  await store.contacts.saveProfile(1, start.contactId, {}, { role: 'Lead' }, {});
  const survivor = await store.contacts.createContact(1, { name: 'Known contact', email: 'merge@example.test', externalId: 'known', metadata: { role: 'User' } });
  const write = (action, input, id) => store.writeInboxOrder(1, start.id, 1, undefined, action, id, input);
  const { result: original } = await write('create', sample);
  await write('configure', { enabled: true });
  await write('replace', { reason: 'damaged', requestId: 'merge-replace-0123456789', items: [{ id: 1, quantity: 1 }] }, original.id);
  const merge = await store.contactLifecycle.preview(1, start.contactId, survivor);
  assert.equal(merge.records, 2);
  await store.contactLifecycle.merge(1, start.contactId, survivor, merge.revision);
  const thread = await store.conversation(1, start.id, 1);
  assert.equal(thread.contactId, survivor);
  assert.equal(thread.localOrders.orders[0].replacements.length, 1);
  const erase = await store.contactLifecycle.erasePreview(1, survivor);
  assert.equal(erase.records, 2);
  await store.contactLifecycle.erase(1, survivor, erase.revision, String(survivor));
  assert.equal(await store.conversation(1, start.id, 1), null);
});
