import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('TKT-012 gates portal reads and replies by trusted company membership and preserves own-only visibility', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const type = await store.tickets.saveType(1, { name: 'Returns', category: 'customer', selfServe: true,
    fields: [{ key: 'reference', label: 'Order reference', kind: 'text', customer: true }] });
  await store.companies.save(1, { name: 'Meadow Office' });
  await store.companies.save(1, { name: 'River Office' });
  const key = await store.events.authenticateMessenger((await store.events.changeKey(1, false, true)).key);
  async function identity(id) {
    const info = await store.events.issueMessenger(key, { user_id: id, name: id, email: id + '@example.test' });
    return { id: await info.contact_id, token: info.messenger_token };
  }
  const meadowCustomer = await identity('meadow-customer');
  const meadowColleague = await identity('meadow-colleague');
  const meadowOwnOnly = await identity('meadow-private');
  const riverCustomer = await identity('river-customer');
  const untrusted = await identity('untrusted');
  const [meadow, river] = (await store.companyPortal.options(1, await meadowCustomer.id)).companies;
  for (const { id } of [meadowCustomer, meadowColleague]) await store.companyPortal.grant(1, id, 1, { companyId: meadow.id, visibility: 'company' });
  await store.companyPortal.grant(1, await meadowOwnOnly.id, 1, { companyId: meadow.id, visibility: 'own' });
  await store.companyPortal.grant(1, await riverCustomer.id, 1, { companyId: river.id, visibility: 'company' });
  await store.contacts.saveProfile(1, await untrusted.id, { store: 'Meadow Office' }, {}, {});

  async function submit(contact, title, share = true) {
    return store.createPortalRequest(1, contact.id, { typeId: type.id, title, message: title + ' details', values: { reference: 'order-2' } }, share);
  }
  const meadowId = await submit(meadowCustomer, 'Meadow return');
  const riverId = await submit(riverCustomer, 'River return');
  const privateId = await submit(meadowCustomer, 'Private Meadow return', false);
  const ownId = await submit(meadowOwnOnly, 'My own return', false);
  assert.deepEqual((await store.companyPortal.list(1, await meadowColleague.id, 'tickets', '')).map(row => row.id), [meadowId]);
  assert.deepEqual((await store.companyPortal.list(1, await riverCustomer.id, 'tickets', '')).map(row => row.id), [riverId]);
  assert.deepEqual((await store.companyPortal.list(1, await meadowOwnOnly.id, 'tickets', '')).map(row => row.id), [ownId]);
  await assert.rejects(async () => store.openPortalRequest(1, await riverCustomer.id, 'tickets', meadowId), { status: 404 });
  await assert.rejects(async () => store.openPortalRequest(1, await meadowColleague.id, 'tickets', riverId), { status: 404 });
  await assert.rejects(async () => store.openPortalRequest(1, await meadowColleague.id, 'tickets', privateId), { status: 404 });
  await assert.rejects(async () => store.openPortalRequest(1, await untrusted.id, 'tickets', meadowId), { status: 403 });
  await assert.rejects(() => submit(meadowOwnOnly, 'Unauthorized company submission'), { status: 403 });

  const request = await store.openPortalRequest(1, await meadowColleague.id, 'tickets', meadowId);
  const threadId = (await request.record).conversationId;
  assert.equal((request.messages)[0].body, 'Meadow return details');
  await assert.rejects(async () => store.openPortalRequest(1, await riverCustomer.id, 'conversations', threadId), { status: 404 });
  await assert.rejects(async () => store.replyInPortal(1, await riverCustomer.id, 'tickets', meadowId, 'Unauthorized'), { status: 404 });
  await assert.rejects(() => store.widgetSession(1, meadowCustomer.token, threadId), { status: 404 });
  await store.replyInPortal(1, await meadowColleague.id, 'tickets', meadowId, 'Colleague replied');
  await store.addReply(1, threadId, 1, 'note', 'Internal discussion');
  assert.equal((await store.conversation(1, threadId, 1)).messages.find(row => row.body === 'Colleague replied').portalAuthor, 'meadow-colleague');
  assert.deepEqual(((await store.openPortalRequest(1, await meadowCustomer.id, 'tickets', meadowId)).messages).map(row => row.body),
    ['Meadow return details', 'Colleague replied']);

  await store.companyPortal.grant(1, await meadowCustomer.id, 1, { companyId: river.id, visibility: 'company' });
  await assert.rejects(async () => store.openPortalRequest(1, await meadowCustomer.id, 'tickets', meadowId), { status: 404 });
  assert.equal((await (await store.openPortalRequest(1, await meadowCustomer.id, 'tickets', privateId)).record).id, privateId);
  await store.contacts.saveProfile(1, await meadowColleague.id, { externalId: 'new-principal' }, {}, {});
  assert.equal(await store.companyPortal.access(1, await meadowColleague.id), undefined);
});
