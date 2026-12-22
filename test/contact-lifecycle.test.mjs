import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const storeForTest = () => openStore(':memory:', { username: 'admin', name: 'Agent' }, false);
const visitorToken = () => randomBytes(32).toString('base64url');
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const identityKey = async store => store.events.authenticateMessenger((await store.events.changeKey(1, false, true)).key);
const workspace = { id: 1, role: 'owner' };

test('CON-003 and CON-008 preserve an anonymous visitor’s lead chat when that browser signs in', async () => {
  const store = await storeForTest();
  const visitor = visitorToken();
  await store.events.recordBrowser(1, '', visitor, { name: 'landing', occurredAt: 1, metadata: '{}' }, () => {});
  const anonymous = await store.events.visitorContact(1, visitor);
  assert.equal((await store.contacts.profile(1, anonymous)).metadata.role, 'Visitor');
  const lead = await store.startChat(1, { name: 'Sky Rivers', email: 'sky@example.test', message: 'Question about shipping',
    metadata: { role: 'Lead' }, visitorToken: visitor });
  assert.equal(lead.conversation.contactId, anonymous);
  assert.equal((await store.contacts.profile(1, anonymous)).metadata.role, 'Lead');

  const key = await identityKey(store);
  const user = await store.events.issueMessenger(key, { user_id: 'sky-rivers', email: 'sky@example.test', name: 'Sky' });
  const signed = await store.startChat(1, { name: 'Sky', email: 'sky@example.test', message: 'A newer chat',
    messengerToken: user.messenger_token, newConversation: true });
  assert.notEqual(signed.conversation.id, lead.conversation.id);
  assert.equal((await store.identifyWidget(1, user.messenger_token, '', visitor)).merged, false, 'Visitor activity alone cannot claim a private guest chat');
  assert.equal((await store.identifyWidget(1, user.messenger_token, lead.token, visitor)).merged, true);
  assert.equal(await store.contacts.profile(1, anonymous), null);
  assert.equal((await store.contacts.profile(1, await user.contact_id)).metadata.role, 'User');
  assert.deepEqual((await store.widgetHistory(1, user.messenger_token)).threads.map(thread => thread.id).sort(),
    [lead.conversation.id, signed.conversation.id].sort());
  assert.equal((await (await store.widgetSession(1, user.messenger_token, lead.conversation.id)).thread).messages[0].body, 'Question about shipping');
  assert.equal(await store.widgetSession(1, lead.token), null, 'The old guest credential is revoked after promotion');
  assert.equal(await store.events.visitorContact(1, visitor), undefined);
  assert.deepEqual((await store.events.recent(1, await user.contact_id)).map(event => event.name), ['landing']);
});

test('CON-007 previews a duplicate without writing and rejects a stale merge before transferring history', async () => {
  const store = await storeForTest();
  const source = await store.startChat(1, { name: 'Jordan Lead', email: 'jordan@example.test', message: 'Original request',
    metadata: { role: 'Lead' } });
  const sourceId = source.conversation.contactId;
  const user = await store.events.issueMessenger(await identityKey(store), { user_id: 'jordan', email: 'jordan@example.test', name: 'Jordan User' });
  const targetId = await user.contact_id;
  const initial = await store.contactLifecycle.previewPair(1, targetId, sourceId);
  assert.deepEqual((initial.conversations).map(thread => thread.subject), ['Original request']);
  assert.deepEqual(initial.conflicts, [{ label: 'Name', from: 'Jordan Lead', to: 'Jordan User' }]);
  assert.equal((await store.conversation(1, source.conversation.id, 1)).contactId, sourceId);
  assert.equal((await store.contacts.profile(1, sourceId)).metadata.role, 'Lead');
  await store.contacts.addNote(1, sourceId, 1, 'Internal order code');
  await assert.rejects(() => store.contactLifecycle.merge(1, sourceId, targetId, initial.revision), { status: 409 });
  const preview = await store.contactLifecycle.previewPair(1, sourceId, targetId);
  assert.equal(preview.notes, 1);
  assert.deepEqual(await store.contactLifecycle.merge(1, sourceId, targetId, preview.revision), { contactId: targetId });
  assert.equal(await store.contacts.profile(1, sourceId), null);
  assert.equal((await (await store.contactProfile(1, targetId)).notes)[0].body, 'Internal order code');
  assert.equal((await store.conversation(1, source.conversation.id, 1)).contactId, targetId);
  assert.equal(await store.widgetSession(1, source.token), null);
});

test('CON-017 archives selected contacts across pages and separately archives the full matching result', async () => {
  const store = await storeForTest();
  for (let index = 0; index < 53; index++) await store.contacts.createContact(1, { name: 'Batch ' + String(index).padStart(2, '0') });
  const unaffected = await store.contacts.createContact(1, { name: 'Excluded' });
  const criteria = { query: 'Batch' };
  const first = await store.contactSearch.search(workspace, 1, criteria);
  const second = await store.contactSearch.search(workspace, 1, { ...criteria, page: 2 });
  assert.equal(first.contacts.length, 50);
  assert.equal(second.contacts.length, 3);
  const selection = () => [first.contacts[0].id, second.contacts[0].id];
  const review = await store.contactLifecycle.bulk(1, selection, true);
  assert.equal(review.total, 2);
  assert.equal((await store.contactLifecycle.bulk(1, selection, true, review.revision)).changed, 2);
  assert.equal((await store.contactSearch.search(workspace, 1, { archived: true })).total, 2);
  const allMatches = () => store.contactSearch.matchingIds(workspace, 1, criteria);
  const all = await store.contactLifecycle.bulk(1, allMatches, true);
  assert.equal(all.total, 51);
  assert.equal((await store.contactLifecycle.bulk(1, allMatches, true, all.revision)).changed, 51);
  assert.deepEqual((await store.contacts.list(1)).map(item => item.id), [unaffected]);
});

test('CON-026 restoring a returning authenticated user makes the existing history available again', async () => {
  const store = await storeForTest();
  const key = await identityKey(store);
  const login = () => store.events.issueMessenger(key, { user_id: 'alex', email: 'alex@example.test' });
  const { contact_id: id, messenger_token: token } = await login();
  const { conversation } = await store.startChat(1, { name: 'Alex', email: 'alex@example.test', message: 'Earlier request', messengerToken: token });
  const current = () => [id];
  const review = await store.contactLifecycle.bulk(1, current, true);
  await store.contactLifecycle.bulk(1, current, true, review.revision);
  assert.equal((await store.contacts.list(1)).length, 0);
  assert.equal(await store.widgetSession(1, token), null);
  const returning = await login();
  assert.equal(await returning.contact_id, id);
  assert.equal(returning.restored, true);
  assert.equal((await (await store.widgetSession(1, returning.messenger_token)).thread).id, conversation.id);
  assert.equal((await store.contacts.list(1))[0].id, id);
});

test('CON-027 and CON-028 erase a disposable profile and paginate exactly one merge and deletion from a prior cursor', async () => {
  const store = await storeForTest();
  const lead = await store.startChat(1, { name: 'Alex Lead', email: 'alex@example.test', message: 'Disposable conversation', metadata: { role: 'Lead' } });
  const disposable = await store.accounts.workspaceFor(1, 1);
  const user = await store.contacts.createContact(1, { name: 'Alex User', email: 'alex@example.test', externalId: 'alex', metadata: { role: 'User' } });
  const sourceId = lead.conversation.contactId;
  const retained = await store.contacts.createContact(1, { name: 'Keep Me', email: 'keep@example.test' });
  const keepExport = await store.contactExports.enqueue(1, 1, { name: 'Unrelated export', mode: 'all', query: 'Keep Me' });
  const affectedExport = await store.contactExports.enqueue(1, 1, { name: 'Contains disposable records', mode: 'all', query: 'Alex' });
  await store.contactExports.process(Date.now());
  await store.contactExports.process(Date.now());
  assert.match(await store.contactExports.download(1, 1, affectedExport.id), /alex@example.test/);
  const { cursor } = await store.contactLifecycle.changes(1);
  const merge = await store.contactLifecycle.previewPair(1, sourceId, user);
  await store.contactLifecycle.merge(1, sourceId, user, merge.revision);
  const preview = await store.contactLifecycle.erasePreview(1, user);
  assert.equal(preview.conversations, 1);
  assert.equal((await store.conversation(1, lead.conversation.id, 1)).contactId, user);
  await assert.rejects(() => store.contactLifecycle.erase(1, user, preview.revision, 'mistyped'), { status: 400 });
  assert.equal((await store.contactLifecycle.erase(1, user, preview.revision, String(user))).conversations, 1);
  assert.equal(await store.contactProfile(1, user), null);
  assert.equal(await store.contacts.profile(1, sourceId), null);
  assert.equal(await store.conversation(1, lead.conversation.id, 1), null);
  assert.equal(await store.widgetSession(1, lead.token), null);
  assert.equal((await store.contactSearch.search(disposable, 1, { query: 'Alex' })).total, 0);
  await assert.rejects(() => store.contactExports.download(1, 1, affectedExport.id), { status: 404 });
  assert.match(await store.contactExports.download(1, 1, keepExport.id), /keep@example.test/);
  assert.equal((await store.contactProfile(1, retained)).name, 'Keep Me');

  const pending = [];
  let start = cursor;
  for (;;) {
    const next = await store.contactLifecycle.changes(1, start, 1);
    pending.push(...(next.changes).filter(change => ['merged', 'deleted'].includes(change.kind)));
    start = next.cursor;
    if (!next.hasMore) break;
  }
  assert.deepEqual(pending.map(({ kind, contactId, survivorId }) => ({ kind, contactId, survivorId })), [
    { kind: 'merged', contactId: sourceId, survivorId: user }, { kind: 'deleted', contactId: user, survivorId: null },
  ]);
  assert.deepEqual((await store.contactLifecycle.changes(1, start)).changes, []);
  const other = await store.accounts.createWorkspace('Unrelated', 1);
  assert.deepEqual((await store.contactLifecycle.changes(other.id, cursor)).changes, []);
});

test('CON-010 a returning lead notifies only its owner and suppresses repeat signals', async () => {
  const store = await storeForTest();
  const invitation = await store.accounts.invite(1, 'teammate@example.com', 'Second agent');
  const teammate = (await store.accounts.acceptInvitation(invitation.token, null, null)).user.id;
  const guest = await store.startChat(1, { name: 'Returning Lead', email: 'lead@example.test', message: 'Original message', metadata: { role: 'Lead' } });
  await store.contacts.saveProfile(1, guest.conversation.contactId, {}, { ownerId: teammate }, {});
  const disabled = await store.leadRevisit(1, guest.token, visitorToken(), 1000);
  assert.equal(disabled, null);
  const owner = await store.inboxNotifications.save(1, teammate, { revisit: true });
  const another = await store.inboxNotifications.save(1, 1, { revisit: true });
  const page = visitorToken();
  assert.equal(await store.leadRevisit(1, guest.token, page, 1000), teammate);
  assert.equal(await store.leadRevisit(1, guest.token, page, 35000), null);
  assert.equal(await store.leadRevisit(1, guest.token, visitorToken(), 15000), null);
  assert.equal(await store.leadRevisit(2, guest.token, visitorToken(), 15000), null);
  assert.equal(await store.leadRevisit(1, visitorToken(), visitorToken(), 15000), null);
  assert.deepEqual((await store.inboxNotifications.pending(1, teammate, owner.cursor)).events.map(({ category, conversationId }) => ({ category, conversationId })),
    [{ category: 'revisit', conversationId: guest.conversation.id }]);
  assert.deepEqual((await store.inboxNotifications.pending(1, 1, another.cursor)).events, []);
});

test('INB-021 merges two eligible conversations with history and a correctly scoped legacy ID', async () => {
  const store = await storeForTest();
  const guest = await store.startChat(1, { name: 'Customer', email: 'merge@example.test', message: 'First thread', metadata: { role: 'Lead' } });
  const newer = await store.startChat(1, { name: 'Customer', email: 'merge@example.test', message: 'Second thread',
    guestToken: guest.token, newConversation: true });
  const outside = await store.startChat(1, { name: 'Other', email: 'other@example.test', message: 'Outside' });
  const from = newer.conversation.id;
  const into = guest.conversation.id;
  const merger = store.conversationMerge;
  await store.addReply(1, from, 1, 'note', 'Original private note');
  assert.deepEqual((await merger.candidates(1, into)).map(thread => thread.id), [from]);
  await assert.rejects(() => merger.preview(1, into, outside.conversation.id), { status: 422 });
  await assert.rejects(() => merger.preview(2, into, from), { status: 404 });
  const preview = await merger.preview(1, into, from);
  await store.addReply(1, from, 1, 'agent', 'Previous support reply');
  await assert.rejects(() => merger.merge(1, into, from, 1, preview.revision), { status: 409 });
  const updated = await merger.preview(1, into, from);
  assert.deepEqual(await merger.merge(1, into, from, 1, updated.revision), { id: into, merged: from });
  assert.equal(await merger.alias(1, from), into);
  const intoThread = await store.conversation(1, into, 1);
  assert.equal(intoThread.events.find(event => event.kind === 'merge').eventId, from);
  assert.deepEqual(intoThread.messages.map(message => message.body), ['First thread', 'Second thread', 'Original private note', 'Previous support reply']);
  assert.deepEqual((await (await store.widgetSession(1, guest.token, from)).thread).messages.map(message => message.body),
    ['First thread', 'Second thread', 'Previous support reply']);
  await assert.rejects(() => store.widgetSession(1, outside.token, from), { status: 404 });
  const future = await store.startChat(1, { name: 'Customer', email: 'merge@example.test', message: 'Third thread',
    guestToken: guest.token, newConversation: true });
  assert.ok(future.conversation.id > from);
  assert.equal((await (await store.widgetSession(1, guest.token, from)).thread).id, into);
});
