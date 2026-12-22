import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('INB-032 mobile ticket replies use the shared customer conversation and reject internal tickets', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const chat = await store.startChat(1, { name: 'Ava', email: 'ava@example.test', message: 'Refund request' });
  const conversationId = chat.conversation.id;
  await store.addReply(1, conversationId, 1, 'note', 'Private teammate note');
  const customer = await store.tickets.saveType(1, { name: 'Refund', category: 'customer' });
  const tracker = await store.tickets.saveType(1, { name: 'Incident', category: 'tracker' });
  const shared = (await store.tickets.create(1, 1, { typeId: customer.id, title: 'Existing refund ticket', conversationId })).ticket;
  const internal = (await store.tickets.create(1, 1, { typeId: tracker.id, title: 'Private incident' })).ticket;
  assert.deepEqual((await store.tickets.list(1, { category: 'customer', sharedOnly: true })).map(item => item.id), [shared.id]);
  assert.deepEqual((await store.ticketReply(1, shared.id, 1)).messages.map(item => item.body), ['Refund request']);
  await assert.rejects(() => store.ticketReply(1, internal.id, 1), { status: 404 });
  await assert.rejects(() => store.replyToTicket(1, internal.id, 1, 'Wrong audience', 'internal'), { status: 404 });

  const reply = await store.replyToTicket(1, shared.id, 1, 'Refund approved', 'first-reply');
  assert.equal(reply.conversationId, conversationId);
  assert.equal(reply.messages.at(-1).body, 'Refund approved');
  assert.equal((await store.conversation(1, conversationId, 1)).messages.at(-1).body, 'Refund approved');
  assert.equal((await (await store.widgetSession(1, chat.token, conversationId)).thread).messages.at(-1).body, 'Refund approved');
  assert.equal((await (await store.widgetTickets(1, chat.token)).tickets[0]).conversationId, conversationId);
  await store.replyToTicket(1, shared.id, 1, 'Refund approved', 'first-reply');
  await assert.rejects(() => store.replyToTicket(1, shared.id, 1, 'Different message', 'first-reply'), { status: 409 });
  assert.deepEqual((await store.ticketReply(1, shared.id, 1)).messages.map(item => item.body), ['Refund request', 'Refund approved']);
});

test('INB-032 the first reply to a self-service ticket creates one customer-visible thread and respects the undo queue', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const type = await store.tickets.saveType(1, { name: 'Questions', category: 'customer', selfServe: true,
    fields: [{ key: 'reference', label: 'Order reference', kind: 'text', customer: true }] });
  const { token, ticket } = await store.createWidgetTicket(1, '', null, { typeId: type.id, title: 'Self-service request', values: {} },
    () => ({ name: 'Finn', email: 'finn@example.test', metadata: { role: 'Lead' } }));
  assert.equal((await store.ticketReply(1, ticket.id, 1)).conversationId, null);
  await store.chatReplyQueue.setDelay(1, 3);
  const pending = await store.replyToTicket(1, ticket.id, 1, 'Checking the request', 'queued-reply');
  assert.equal(pending.replyState, 'pending');
  assert.deepEqual(pending.messages.map(item => item.body), ['Self-service request']);
  assert.equal((await store.replyToTicket(1, ticket.id, 1, 'Checking the request', 'queued-reply')).conversationId, pending.conversationId);
  assert.equal((await (await store.widgetTickets(1, token)).tickets[0]).conversationId, pending.conversationId);
  assert.deepEqual((await store.widgetHistory(1, token)).threads.map(item => item.id), [pending.conversationId]);
  assert.deepEqual([...await store.chatReplyQueue.flush(Date.now() + 5000)], [1]);
  assert.equal((await (await store.widgetSession(1, token, pending.conversationId)).thread).messages.at(-1).body, 'Checking the request');
});
