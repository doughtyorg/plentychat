import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { configureChannelRelays } from '../channel-relay.mjs';
import { openStore } from '../store.mjs';
import { configureWhatsappHandoffs } from '../whatsapp-handoff.mjs';

test('WhatsApp handoff links a verified relay reply to its original Messenger conversation without sharing history', async () => {
  const store = await openStore(':memory:', { username: 'owner' });
  const workspace = await store.accounts.workspaceById(1);
  const credential = randomBytes(32).toString('base64url');
  const connection = 'first-whatsapp';
  const relays = configureChannelRelays(JSON.stringify([{ id: connection, workspace: workspace.slug, kind: 'whatsapp', token: credential }]));
  const relay = relays.authenticate(connection, credential);
  store.channelRelay.install(relays.bindings);
  await store.channelRelay.configure(workspace, 1, connection, { active: true });
  store.whatsappHandoff.install(configureWhatsappHandoffs(JSON.stringify([{ connection, number: '+1 (202) 555-0100' }])));
  const initial = await store.startChat(1, { name: 'Handoff guest', email: 'handoff@example.test', message: 'My private Messenger question' });
  const outsider = await store.startChat(1, { name: 'Other guest', email: 'other@example.test', message: 'Unrelated conversation' });
  const source = initial.conversation.id;
  const team = await store.inboxTeams.save(1, null, { name: 'Handoff team', members: [1] });
  await store.changeConversation(1, source, 1, { teamId: team.id, assignee: 1 });
  await assert.rejects(() => store.issueWhatsappHandoff(1, outsider.token, source), { status: 404 });
  assert.equal((await (await store.widgetSession(1, initial.token, source)).thread).whatsappHandoff, 'available');

  async function mint() {
    const { url } = await store.issueWhatsappHandoff(1, initial.token, source);
    const link = new URL(url);
    assert.equal(link.origin + link.pathname, 'https://wa.me/12025550100');
    assert.doesNotMatch(url, /question|handoff%40example\.test/);
    return link.searchParams.get('text');
  }
  async function receive(id, body, remote = 'fixture-account', thread = 'fixture-thread') {
    return (await store.channelRelay.receive(1, relay, { id, thread, contact: remote, body })).threadId;
  }
  const superseded = await mint();
  const code = await mint();
  await assert.rejects(() => receive('stale-code', superseded), { status: 404 });
  await assert.rejects(() => receive('edited-code', 'Please use this ' + code), { status: 400 });
  await assert.rejects(() => receive('pasted-code', 'I got code ' + code.split(' ').at(-1)), { status: 400 });
  const mismatch = await receive('unrelated-remote', 'A different WhatsApp participant', 'known-remote', 'known-thread');
  assert.ok(mismatch);
  await assert.rejects(() => receive('bad-contact', code, 'known-remote', 'known-thread'), { status: 409 });
  // A link sent before the rename from Bettercom prepared "Bettercom handoff: …", which still continues the chat.
  assert.match(code, /^PlentyChat handoff: /);
  const earlier = code.replace('PlentyChat handoff:', 'Bettercom handoff:');
  const target = await receive('continuation', earlier);
  assert.notEqual(source, target);
  assert.equal(await receive('continuation', earlier), target);
  await assert.rejects(() => receive('replayed-code', code), { status: 404 });
  await assert.rejects(() => store.issueWhatsappHandoff(1, initial.token, source), { status: 409 });
  await assert.rejects(() => store.widgetSession(1, initial.token, target), { status: 404 });
  assert.equal(await receive('new-message', 'I’m back on WhatsApp.'), target);
  const current = await store.conversation(1, target, 1);
  const original = await store.conversation(1, source, 1);
  assert.deepEqual([current.handoffSource, current.contactId, current.teamId, current.assignee],
    [source, original.contactId, team.id, 1]);
  assert.deepEqual(current.messages.map(message => message.body), ['Customer continued from Messenger.', 'I’m back on WhatsApp.']);
  assert.deepEqual((await (await store.widgetSession(1, initial.token, source)).thread).messages.map(message => message.body), ['My private Messenger question']);
  await store.addReply(1, target, 1, 'agent', 'I can keep helping here.', randomUUID());
  const [message] = await store.channelRelay.list(1, relay);
  assert.equal(message.thread, 'fixture-thread');
  assert.equal(message.body, 'I can keep helping here.');
  assert.doesNotMatch(JSON.stringify(message), /private Messenger|PlentyChat handoff:/);
});
