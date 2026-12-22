import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail } from '../email.mjs';
import { openStore } from '../store.mjs';

test('INB-020 delivers one explicitly selected public chat reply to an authorized email participant', async () => {
  const delivery = configureEmail({}, true, 'http://localhost');
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, delivery);
  const primary = await store.startChat(1, { name: 'Primary', email: 'primary@example.test', message: 'Preserve this chat question' });
  const other = await store.startChat(1, { name: 'Other chat', email: 'other@example.test', message: 'Separate request' });
  const { id } = primary.conversation;
  const [recipient] = await store.emailParticipants.add(1, id, 1, ' APPROVED@example.test ');
  await store.emailParticipants.add(1, id, 1, 'not-selected@example.test');
  assert.equal((await store.emailParticipants.add(1, id, 1, 'approved@example.test')).length, 2);
  await assert.rejects(() => store.emailParticipants.requireAddress(1, other.conversation.id, recipient.id), { status: 404 });
  await assert.rejects(() => store.emailParticipants.requireAddress(2, id, recipient.id), { status: 404 });
  await assert.rejects(() => store.addReply(1, id, 1, 'note', 'Private direction', 'bad-note', [], undefined, recipient.id), { status: 400 });
  await store.addReply(1, id, 1, 'note', 'Internal note only');
  const text = 'Here is an update for both participants.';
  const updated = await store.addReply(1, id, 1, 'agent', text, 'both', [], undefined, recipient.id);
  assert.equal(updated.messages.at(-1).participantDelivery.state, 'queued');
  assert.equal((await store.chatReplyQueue.enqueue(1, id, 1, 'both', { body: text, articleRefs: [], participantId: recipient.id })).state, 'sent');

  const original = await (await store.widgetSession(1, primary.token, id)).thread;
  assert.equal(original.emailParticipants, undefined);
  assert.deepEqual(original.messages.map(message => message.body), ['Preserve this chat question', text]);
  assert.equal(original.messages.at(-1).participantDelivery, undefined);
  const queued = await store.emailParticipants.claim(Date.now());
  const mail = await simpleParser((await delivery.deliver(queued)).message);
  assert.equal(mail.to.value[0].address, 'approved@example.test');
  assert.equal(mail.text.trim(), text);
  assert.doesNotMatch(mail.text, /Internal note|Preserve this chat question|not-selected/);
  await store.emailParticipants.finish(queued, null, Date.now());
  assert.equal(await store.emailParticipants.claim(Date.now()), null);

  await store.addReply(1, id, 1, 'agent', 'Pending copy to be canceled', 'pending', [], undefined, recipient.id);
  await store.emailParticipants.remove(1, id, 1, recipient.id);
  assert.equal(await store.emailParticipants.claim(Date.now()), null);
  assert.equal((await store.conversation(1, id, 1)).messages.at(-1).participantDelivery.state, 'canceled');
});
