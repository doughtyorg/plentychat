import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail, demoEmailAddress } from '../email.mjs';
import { parseInbound } from '../email-inbox.mjs';
import { openStore } from '../store.mjs';

const mailbox = demoEmailAddress;
const vendor = 'supplier@example.test';
const delivery = configureEmail({}, true, 'http://localhost');
const storeForTest = () => openStore(':memory:', { username: 'admin', name: 'Owner' }, false, delivery);
const email = ({ from, id, subject = 'Delivery question', references, body }) => Buffer.from([
  'From: ' + from, 'To: ' + mailbox, 'Subject: ' + subject, 'Message-ID: <' + id + '@example.test>',
  ...(references ? ['References: ' + references, 'In-Reply-To: ' + references] : []), '', body,
].join('\r\n'));
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const receive = async (store, options) => store.emailInbox.ingest(1, mailbox, await parseInbound(email(options), mailbox));

test('AGT-006 forwards the exact reviewed email into a separate vendor conversation', async () => {
  const store = await storeForTest();
  const customer = 'Riley <riley@example.test>';
  const parent = await receive(store, { from: customer, id: 'source', body: 'Please confirm the shipment.' });
  await receive(store, { from: customer, id: 'next', references: '<source@example.test>', body: 'Private unrelated customer email.' });
  await store.addReply(1, parent, 1, 'note', 'Private teammate note.');
  const [selected, , note] = (await store.conversation(1, parent, 1)).messages;
  await assert.rejects(() => store.emailSideThreads.preview(1, parent, note.id), { status: 404 });
  await assert.rejects(() => store.emailSideThreads.preview(2, parent, selected.id), { status: 404 });
  const preview = await store.emailSideThreads.preview(1, parent, selected.id);
  const payload = { address: vendor, subject: 'Fwd: Delivery question', body: 'Can you verify the package?',
    messageId: selected.id, revision: preview.revision, requestId: 'vendor-request' };
  await assert.rejects(() => store.emailSideThreads.start(1, parent, 1, { ...payload, revision: 'stale' }, mailbox), { status: 409 });
  const id = await store.emailSideThreads.start(1, parent, 1, payload, mailbox);
  assert.notEqual(id, parent);
  assert.equal(await store.emailSideThreads.start(1, parent, 1, payload, mailbox), id);
  const thread = await store.conversation(1, id, 1);
  assert.equal(thread.parentThread.id, parent);
  assert.equal(thread.emailRecipient, vendor);
  assert.equal((await store.conversation(1, parent, 1)).sideThreads[0].id, id);
  const job = await store.emailInbox.claimReply(Date.now());
  const result = await simpleParser((await delivery.deliver(job)).message);
  assert.equal(result.subject, payload.subject);
  assert.equal(result.to.value[0].address, vendor);
  assert.deepEqual(job.references, []);
  assert.match(result.text, /Can you verify the package\?/);
  assert.match(result.text, /Please confirm the shipment\./);
  assert.doesNotMatch(result.text, /Private teammate note|Private unrelated customer email/);
});

test('AGT-005 vendor replies stay private on the linked side email and are erased with the original request', async () => {
  const store = await storeForTest();
  const { token, conversation } = await store.startChat(1, { name: 'Jamie', email: 'jamie@example.test', message: 'Is my order ready?' });
  const parent = conversation.id;
  const id = await store.emailSideThreads.start(1, parent, 1, { address: vendor, subject: 'Supplier stock check', body: 'Is the replacement ready?',
    requestId: 'supplier-stock' }, mailbox);
  const outbound = await store.emailInbox.claimReply(Date.now());
  await store.emailInbox.finishReply(outbound, null, Date.now(), null);
  assert.equal(await receive(store, { from: 'Supplier <' + vendor + '>', id: 'supplier', references: outbound.wireId, body: 'It is in stock.' }), id);
  const requested = await store.conversation(1, parent, 1);
  assert.deepEqual(requested.sideThreads.map(row => row.id), [id]);
  assert.equal((await store.conversation(1, id, 1)).messages.at(-1).body, 'It is in stock.');
  const customer = await (await store.widgetSession(1, token, parent)).thread;
  assert.equal(customer.sideThreads, undefined);
  assert.deepEqual(customer.messages.map(row => row.body), ['Is my order ready?']);
  await assert.rejects(() => store.widgetSession(1, token, id), { status: 404 });
  assert.deepEqual(await store.deleteConversation(1, parent, 1, String(parent), false), { deleted: true, metricsRetained: false });
  assert.equal(await store.conversation(1, id, 1), null);
});
