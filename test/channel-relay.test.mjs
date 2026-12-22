import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { openStore } from '../store.mjs';
import { configureChannelRelays } from '../channel-relay.mjs';

const day = 86_400_000;
const event = (body, input = {}) => ({ id: 'm1', thread: 'external-thread', contact: 'external-person', name: 'Reader', body, ...input });
const request = 'relay-request-01AB';

async function setup(kinds) {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const workspace = await store.accounts.workspaceById(1);
  const token = () => randomBytes(32).toString('base64url');
  const config = kinds.map(kind => ({ id: kind, kind, workspace: workspace.slug, token: token() }));
  const service = configureChannelRelays(JSON.stringify(config));
  const relay = store.channelRelay;
  relay.install(service.bindings);
  const binding = kind => service.authenticate(kind, config.find(item => item.id === kind).token);
  const configure = (id, input = {}) => relay.configure(workspace, 1, id, { active: true, ...input });
  const receive = (kind, data) => relay.receive(1, binding(kind), data);
  const conversation = id => store.conversation(1, id, 1);
  const reply = (id, body, quote) => store.addReply(1, id, 1, 'agent', body, request, [], quote);
  return { store, workspace, relay, binding, configure, receive, conversation, reply, service };
}

test('CHN-021, CHN-022 and CHN-025 route matched threads and mirror one named reply', async () => {
  const { store, relay, binding, configure, receive, conversation, reply, service } = await setup(['slack', 'teams', 'discord']);
  const original = await store.workflows.insert(1, { template: 'scratch' });
  original.graph.trigger = { event: 'reusable', channels: ['chat'], inbox: true };
  original.graph.nodes[0].actions = [{ kind: 'note', value: 'Eligible relay intake' }];
  const edited = await store.workflows.update(1, original.id, { title: 'Support relay intake', graph: original.graph, revision: original.revision });
  await store.workflows.setLive(1, edited.id, { active: true, revision: edited.revision });
  for (const kind of ['slack', 'teams', 'discord']) {
    await configure(kind, { trigger: 'mention', mention: 'support-agent', workflowId: edited.id });
    const dropped = await receive(kind, event('Ordinary activity', { id: 'ignored', thread: 'other' }));
    assert.equal(dropped.ignored, true);
    const input = event('I have a question', { mentions: ['support-agent'] });
    const { threadId } = await receive(kind, input);
    assert.equal((await receive(kind, input)).repeated, true);
    assert.equal((await conversation(threadId)).channel, kind);
    assert.equal((await conversation(threadId)).messages.filter(row => row.sender === 'customer').length, 1);
    assert.equal((await conversation(threadId)).messages.some(row => row.body === 'Eligible relay intake'), true);
    const quote = (await conversation(threadId)).messages[0].id;
    await reply(threadId, 'I can help', quote);
    await reply(threadId, 'I can help', quote);
    const deliveries = await relay.list(1, binding(kind));
    assert.deepEqual(deliveries.map(({ id, ...value }) => value), [{ thread: 'external-thread', body: 'I can help', author: 'Owner', replyToEvent: 'm1' }]);
    assert.equal(service.authenticate(kind, 'invalid'), null);
    if (kind === 'slack') await assert.rejects(() => relay.acknowledge(1, binding('teams'), deliveries[0].id), { status: 404 });
    await relay.acknowledge(1, binding(kind), deliveries[0].id);
    assert.deepEqual(await relay.list(1, binding(kind)), []);
    assert.equal((await conversation(threadId)).messages.at(-1).relayDelivery, 'Delivered');
  }
});

test('CHN-023, CHN-024, CHN-026, CHN-030 and CHN-031 preserve contact scope, edits, and story reply rules', async () => {
  const { relay, binding, configure, receive, conversation, reply } = await setup(['facebook', 'instagram', 'telegram']);
  await configure('facebook');
  const fb = (await receive('facebook', event('Private Facebook request'))).threadId;
  await reply(fb, 'Private reply');
  assert.equal((await relay.list(1, binding('facebook')))[0].thread, 'external-thread');

  await configure('telegram');
  const telegram = (await receive('telegram', event('Original customer message'))).threadId;
  await receive('telegram', event('Edited customer message', { id: 'edit-1', kind: 'edit', original: 'm1' }));
  assert.deepEqual((await conversation(telegram)).messages.map(row => [row.sender, row.body]),
    [['customer', 'Original customer message'], ['note', 'Relay message edited\n\nEdited customer message']]);
  await assert.rejects(() => receive('telegram', event('Different sender', { id: 'm2', contact: 'other-person' })), { status: 409 });
  await reply(telegram, 'Reply to Telegram thread');
  assert.equal((await relay.list(1, binding('telegram')))[0].thread, 'external-thread');

  await configure('instagram', { storyReplies: true });
  assert.equal((await receive('instagram', event('Mention', { id: 'mention', thread: 'mentions', kind: 'story_mention' }))).ignored, true);
  assert.equal((await receive('instagram', event('Comment', { id: 'comment', thread: 'comments', kind: 'comment' }))).ignored, true);
  const instagram = (await receive('instagram', event('Story reply', { kind: 'story_reply', occurredAt: Date.now() - 8 * day }))).threadId;
  assert.equal((await conversation(instagram)).channelRelay.freeform, false);
  await assert.rejects(() => reply(instagram, 'Blocked stale reply'), { status: 409 });
  await receive('instagram', event('New Instagram direct message', { id: 'reopened' }));
  await reply(instagram, 'Reply after Instagram window reopened');
  assert.equal((await relay.list(1, binding('instagram')))[0].thread, 'external-thread');
});

test('CHN-011 enforces a 24-hour window and sends only the configured local template afterward', async () => {
  const { store, relay, configure, binding, receive, conversation, reply } = await setup(['whatsapp']);
  await configure('whatsapp', { templates: [{ name: 'order-update', language: 'es', body: 'Tenemos novedades sobre su pedido.' }] });
  const fresh = (await receive('whatsapp', event('Fresh WhatsApp intake', { id: 'fresh', thread: 'fresh' }))).threadId;
  await assert.rejects(() => reply(fresh, 'x'.repeat(4001)), { status: 400, message: /WhatsApp relay messages can be up to 4,000 characters/ });
  await reply(fresh, 'Fresh free-form response');
  const stale = (await receive('whatsapp', event('Older WhatsApp intake', { id: 'old', thread: 'old', occurredAt: Date.now() - 2 * day }))).threadId;
  assert.equal((await conversation(stale)).channelRelay.freeform, false);
  await assert.rejects(() => reply(stale, 'Disallowed message'), { status: 409 });
  await assert.rejects(() => store.sendRelayTemplate(1, stale, 1, { requestId: request, templateId: 'forged:en' }), { status: 409 });
  await store.sendRelayTemplate(1, stale, 1, { requestId: request, templateId: 'order-update:es' });
  assert.deepEqual((await relay.list(1, binding('whatsapp'))).map(({ thread, template }) => [thread, template]),
    [['fresh', undefined], ['old', { name: 'order-update', language: 'es' }]]);
});

test('CHN-031 an Instagram-style relay blocks workflow messages after one day while allowing human replies for seven', async () => {
  const { store, relay, configure, binding, receive, conversation, reply } = await setup(['instagram']);
  const flow = await store.workflows.insert(1, { template: 'scratch' });
  flow.graph.trigger = { event: 'reusable', channels: ['chat'], inbox: true };
  flow.graph.nodes[0].actions = [{ kind: 'reply', value: 'Automated relay response' }];
  const saved = await store.workflows.update(1, flow.id, { title: 'Automated intake', graph: flow.graph, revision: flow.revision });
  await store.workflows.setLive(1, saved.id, { active: true, revision: saved.revision });
  await configure('instagram', { workflowId: saved.id });
  const older = (await receive('instagram', event('Two days old', { occurredAt: Date.now() - 2 * day }))).threadId;
  assert.equal((await conversation(older)).messages.some(row => row.body.includes('automated reply window is closed')), true);
  assert.equal((await relay.list(1, binding('instagram'))).length, 0);
  await reply(older, 'Human response');
  const now = Date.now();
  const fresh = (await receive('instagram', event('New topic', { id: 'second', thread: 'fresh', occurredAt: now }))).threadId;
  await reply(fresh, 'Human response to new topic');
  const poll = async time => (await relay.list(1, binding('instagram'), time)).map(row => row.body);
  assert.deepEqual(await poll(now + day - 1), ['Human response', 'Automated relay response', 'Human response to new topic']);
  assert.deepEqual(await poll(now + day), ['Human response', 'Human response to new topic']);
  assert.deepEqual(await poll(now + 7 * day), []);
});

test('OUT-035 launches one localized standalone template for an opted-in contact and routes responses to the selected team', async () => {
  const { store, workspace, relay, configure, binding, receive, conversation } = await setup(['whatsapp']);
  await configure('whatsapp', { templates: [{ name: 'order-update', language: 'es', body: 'Tenemos novedades.' }] });
  const team = await store.inboxTeams.save(1, null, { name: 'Logistics', members: [1] });
  const source = (await receive('whatsapp', event('My order'))).threadId;
  const input = { contact: 'external-person', requestId: request, teamId: team.id, templateId: 'order-update:es' };
  const launch = data => relay.launch(workspace, 1, binding('whatsapp').id, data);
  assert.deepEqual((await relay.outboundOptions(workspace, 'whatsapp')).contacts, []);
  await assert.rejects(() => launch(input), { status: 409 });
  const grant = { contact: input.contact, optedIn: true, revision: 1 };
  await assert.rejects(() => relay.markConsent(1, binding('whatsapp'), { contact: input.contact, optedIn: true }), { status: 400 });
  await relay.markConsent(1, binding('whatsapp'), grant);
  assert.deepEqual(await relay.markConsent(1, binding('whatsapp'), grant), { optedIn: true, revision: 1, repeated: true });
  const { conversationId } = await launch(input);
  assert.notEqual(conversationId, source);
  assert.equal((await launch(input)).conversationId, conversationId);
  assert.equal((await conversation(conversationId)).teamId, team.id);
  const [job] = await relay.list(1, binding('whatsapp'));
  assert.equal(job.initiated, true);
  assert.equal(job.contact, input.contact);
  assert.deepEqual(job.template, { name: 'order-update', language: 'es' });
  await relay.acknowledge(1, binding('whatsapp'), job.id);
  const replied = (await receive('whatsapp', event('Thank you', { id: 'outbound-reply', thread: job.thread }))).threadId;
  assert.equal(replied, conversationId);
  assert.equal((await conversation(replied)).teamId, team.id);
  const pending = await launch({ ...input, requestId: 'second-relay-request' });
  await relay.markConsent(1, binding('whatsapp'), { ...grant, optedIn: false, revision: 2 });
  assert.deepEqual(await relay.markConsent(1, binding('whatsapp'), grant), { optedIn: false, revision: 2, stale: true });
  await assert.rejects(() => relay.markConsent(1, binding('whatsapp'), { ...grant, revision: 2 }), { status: 409 });
  await assert.rejects(() => launch({ ...input, requestId: 'third-relay-request' }), { status: 409 });
  assert.deepEqual(await relay.list(1, binding('whatsapp')), []);
  assert.equal((await conversation(pending.conversationId)).messages[0].relayDelivery, 'Canceled after opt-out');
  await relay.markConsent(1, binding('whatsapp'), { ...grant, revision: 3 });
  assert.ok((await launch({ ...input, requestId: 'third-relay-request' })).conversationId);
});

test('queued WhatsApp deliveries honor the window, active contact and current template at dispatch', async () => {
  const { store, workspace, relay, configure, binding, receive, conversation, reply } = await setup(['whatsapp']);
  const approved = { name: 'order-update', language: 'es', body: 'Tenemos novedades.' };
  await configure('whatsapp', { templates: [approved] });
  const now = Date.now();
  for (let index = 0; index < 50; index += 1) {
    const thread = 'earlier-' + index;
    const id = (await receive('whatsapp', event('Initial message', { id: thread, thread, occurredAt: now }))).threadId;
    await reply(id, 'Pending free-form reply');
  }
  const eligible = (await receive('whatsapp', event('Customer follow-up', { id: 'new', thread: 'new', occurredAt: now }))).threadId;
  await store.sendRelayTemplate(1, eligible, 1, { requestId: request, templateId: 'order-update:es' });
  assert.equal((await relay.list(1, binding('whatsapp'), now + day - 1)).length, 50);
  assert.deepEqual((await relay.list(1, binding('whatsapp'), now + day)).map(row => row.thread), ['new']);
  const select = async () => [(await conversation(eligible)).contactId];
  const archive = await store.contactLifecycle.bulk(1, select, true);
  await store.contactLifecycle.bulk(1, select, true, archive.revision);
  assert.deepEqual(await relay.list(1, binding('whatsapp'), now + day), []);
  const restore = await store.contactLifecycle.bulk(1, select, false);
  await store.contactLifecycle.bulk(1, select, false, restore.revision);
  assert.deepEqual((await relay.list(1, binding('whatsapp'), now + day)).map(row => row.thread), ['new']);
  const [{ revision }] = await relay.catalog(workspace);
  await configure('whatsapp', { revision, templates: [] });
  assert.deepEqual(await relay.list(1, binding('whatsapp'), now + day), []);
});

test('an owner settings save cannot overwrite a newer binding disable', async () => {
  const { workspace, relay, configure, binding, receive } = await setup(['whatsapp']);
  assert.equal((await (await relay.catalog(workspace))[0]).revision, 0);
  const [older] = await configure('whatsapp');
  const [newer] = await configure('whatsapp', { active: false, revision: older.revision });
  await assert.rejects(() => configure('whatsapp', { revision: older.revision,
    templates: [{ name: 'update', language: 'en', body: 'A template.' }] }), { status: 409 });
  assert.equal(newer.revision, older.revision + 1);
  assert.deepEqual(await relay.catalog(workspace), [newer]);
  await assert.rejects(() => receive('whatsapp', event('New text')), { status: 409 });
  await assert.rejects(() => relay.list(1, binding('whatsapp')), { status: 409 });
});
