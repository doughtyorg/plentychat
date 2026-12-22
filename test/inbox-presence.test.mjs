import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openInboxPresence, presenceTtl } from '../inbox-presence.mjs';
import { openStore } from '../store.mjs';

function peer(workspace, user, name, tab) {
  const messages = [];
  return {
    scope: { workspace, user, name, tab, token: 'session-' + user, revision: 0, conversation: null },
    messages,
    writer: { write(message) { messages.push(JSON.parse(message.split('\n')[1].slice('data: '.length))); } },
  };
}

test('INB-005 viewer changes are ordered, workspace-scoped and deduplicated across tabs', async () => {
  const first = peer(1, 7, 'Sam', 'tab-one');
  const duplicate = peer(1, 7, 'Sam', 'tab-two');
  const second = peer(1, 9, 'Pat', 'tab-three');
  const other = peer(2, 11, 'Jo', 'tab-four');
  const members = [first, duplicate, second, other];
  const listeners = new Map(members.map(member => [member.writer, member.scope]));
  const presence = openInboxPresence(listeners);
  assert.equal(await presence.update(2, 7, 'session-7', 'tab-one', 1, 40, 100), false);
  assert.equal(await presence.update(1, 7, 'another-session', 'tab-one', 1, 40, 100), false);
  assert.equal(await presence.update(1, 7, 'session-7', 'tab-one', 1, 40, 100), true);
  assert.deepEqual(second.messages.at(-1), { id: 40, viewers: [{ id: 7, name: 'Sam' }] });
  assert.deepEqual(other.messages, []);
  await presence.update(1, 7, 'session-7', 'tab-two', 1, 40, 101);
  await presence.update(1, 9, 'session-9', 'tab-three', 2, 40, 102);
  assert.deepEqual(first.messages.at(-1), { id: 40, viewers: [{ id: 7, name: 'Sam' }, { id: 9, name: 'Pat' }] });
  await presence.update(1, 9, 'session-9', 'tab-three', 1, 55, 103);
  assert.equal(second.scope.conversation, 40);
  await presence.update(1, 9, 'session-9', 'tab-three', 3, null, 104);
  assert.deepEqual(first.messages.at(-1), { id: 40, viewers: [{ id: 7, name: 'Sam' }] });
  await presence.leave(first.writer, 105);
  assert.deepEqual(second.messages.at(-1), { id: 40, viewers: [{ id: 7, name: 'Sam' }] });
  await presence.sweep(101 + presenceTtl);
  assert.deepEqual(second.messages.at(-1), { id: 40, viewers: [] });
  assert.equal(duplicate.scope.conversation, null);
});

test('MSG-023 typing is scoped to its workspace and thread, ignores stale activity, and expires', async () => {
  const first = peer(1, 7, 'Sam', 'tab-one');
  const duplicate = peer(1, 7, 'Sam', 'tab-two');
  const listeners = new Map([first, duplicate].map(member => [member.writer, member.scope]));
  const presence = openInboxPresence(listeners);
  const type = (tab, revision, active, now) => presence.typing(1, 7, 'session-7', tab, revision, 40, active, now);
  assert.equal(presence.typing(1, 7, 'other-session', 'tab-one', 1, 40, true, 100), false);
  assert.equal(type('tab-one', 2, true, 100), true);
  assert.equal(presence.isTyping(1, 40, 101), true);
  assert.equal(presence.isTyping(1, 41, 101), false);
  assert.equal(presence.isTyping(2, 40, 101), false);
  assert.equal(presence.isTyping(1, 40, 5_600), false);
  type('tab-one', 4, false, 106);
  type('tab-one', 3, true, 107);
  assert.equal(presence.isTyping(1, 40, 108), false);
  type('tab-two', 1, true, 109);
  assert.equal(presence.isTyping(1, 40, 110), true);
  await presence.leave(duplicate.writer, 111);
  assert.equal(presence.isTyping(1, 40, 112), false);
});

test('MSG-023 only a public teammate reply qualifies that teammate to send typing activity', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, {});
  const { conversation } = await store.startChat(1, { name: 'Customer', email: 'customer@example.test', message: 'Hello' });
  assert.equal(await store.inboxCanType(1, conversation.id, 1), false);
  await store.addReply(1, conversation.id, 1, 'note', 'Internal note');
  assert.equal(await store.inboxCanType(1, conversation.id, 1), false);
  await store.addReply(1, conversation.id, 1, 'agent', 'Public first reply');
  assert.equal(await store.inboxCanType(1, conversation.id, 1), true);
  assert.equal(await store.inboxCanType(1, conversation.id, 2), false);
  assert.equal(await store.inboxCanType(2, conversation.id, 1), false);
  await store.changeConversation(1, conversation.id, 1, { status: 'resolved' });
  assert.equal(await store.inboxCanType(1, conversation.id, 1), false);
});
