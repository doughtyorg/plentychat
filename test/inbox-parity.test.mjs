import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { compareInboxRows, teamMention } from '../public/inbox-queue.js';
import { openStore } from '../store.mjs';

test('INB-027 identifies separate contacts by matching email and normalized phone within the workspace', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const original = await store.contacts.createContact(1, { name: 'Maya Clark', email: 'MAYA@example.test', phone: '+1 (415) 555-0123' });
  const alternate = await store.contacts.createContact(1, { name: 'Maya work', email: 'other@example.test', phone: '+14155550123' });
  const workspace = await store.accounts.createWorkspace('Other desk', 1);
  await store.contacts.createContact(workspace.id, { name: 'Other workspace', email: 'maya@example.test', phone: '+14155550123' });
  const { conversation, token } = await store.startChat(1, {
    name: 'Maya returning', email: 'maya@example.test', message: 'Question about shipping',
  });
  const transcript = () => store.conversation(1, conversation.id, 1);
  assert.notEqual((await transcript()).contactId, original);
  assert.deepEqual((await transcript()).possibleDuplicates, [{ id: original, name: 'Maya Clark', matched: ['email'] }]);
  await store.contacts.saveProfile(1, (await transcript()).contactId, { phone: '1 415-555-0123' }, {}, {});
  assert.deepEqual((await transcript()).possibleDuplicates, [
    { id: original, name: 'Maya Clark', matched: ['email', 'phone'] },
    { id: alternate, name: 'Maya work', matched: ['phone'] },
  ]);
  assert.equal((await (await store.widgetSession(1, token)).thread).possibleDuplicates, undefined);
  assert.equal((await store.contactProfile(1, original)).name, 'Maya Clark');
  assert.equal((await transcript()).messages.length, 1);
});

test('INB-045 follows another teammate’s conversation and stops notifying after unfollow', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const invite = await store.accounts.invite(1, 'assignee@example.com', 'Assignee');
  const user = (await store.accounts.acceptInvitation(invite.token, null, null)).user.id;
  const { token, conversation } = await store.startChat(1, {
    name: 'Guest', email: 'guest@example.test', message: 'Original message',
  });
  const id = conversation.id;
  await store.changeConversation(1, id, 1, { assignee: user });
  const followed = await store.setFollowing(1, id, 1, true);
  assert.equal(followed.assignee, user);
  assert.deepEqual([followed.following, followed.followNotifications], [1, 0]);
  await store.replyInWidget(1, token, 'Customer follow-up');
  await store.addReply(1, id, user, 'agent', 'Agent follow-up');
  await store.addReply(1, id, user, 'note', 'Private follow-up');
  assert.equal((await store.list(1, 1)).find(item => item.id === id).followNotifications, 3);
  assert.equal((await store.list(1, user)).find(item => item.id === id).followNotifications, 0);
  await store.changeConversation(1, id, 1, { unread: 0 });
  assert.equal((await store.conversation(1, id, 1)).followNotifications, 0);
  assert.deepEqual(await store.searchInbox(1, { q: '', assignee: '', priority: '', status: '', from: '', to: '', follower: '1' }), [id]);
  await store.setFollowing(1, id, 1, false);
  await store.replyInWidget(1, token, 'Another update');
  const unfollowed = await store.conversation(1, id, 1);
  assert.deepEqual([unfollowed.assignee, unfollowed.following, unfollowed.followNotifications], [user, 0, 0]);
});

test('Inbox badge counts open conversations in All with unread customer messages', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const invite = await store.accounts.invite(1, 'teammate@example.com', 'Teammate');
  const teammate = (await store.accounts.acceptInvitation(invite.token, null, null)).user.id;
  const start = name => store.startChat(1, { name, email: `${name}@example.test`, message: 'Customer message' });
  const open = await start('open');
  const waiting = (await start('waiting')).conversation.id;
  const closed = (await start('closed')).conversation.id;
  const read = (await start('read')).conversation.id;
  await store.replyInWidget(1, open.token, 'Second unread customer message');
  await store.changeConversation(1, waiting, 1, { status: 'waiting' });
  await store.changeConversation(1, closed, 1, { status: 'resolved' });
  await store.changeConversation(1, read, 1, { unread: 0 });
  assert.equal((await store.listPage(1, teammate)).counts.navUnread, 2);
  await store.setFollowing(1, read, 1, true);
  await store.addReply(1, read, teammate, 'note', '@admin Please take a look.');
  const alerted = await store.conversation(1, read, 1);
  assert.deepEqual([alerted.unread, alerted.mentionCount, alerted.followNotifications], [0, 1, 1]);

  const all = await store.listPage(1, 1, { limit: 1 });
  assert.equal(all.total, 2);
  assert.equal(all.counts.navUnread, 1);
  assert.equal((await store.listPage(1, 1, { queue: 'following', matches: [] })).counts.navUnread, 1);

  await store.markConversationRead(1, open.conversation.id, 1);
  assert.equal((await store.listPage(1, 1)).counts.navUnread, 0);
  await store.changeConversation(1, waiting, 1, { status: 'open' });
  assert.equal((await store.listPage(1, 1)).counts.navUnread, 1);
});

test('ADM-007 Messenger aliases are workspace-specific and cover quoted author names', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Account Name' }, false);
  const other = await store.accounts.createWorkspace('Other storefront', 1);
  const customer = { name: 'Guest', email: 'guest@example.test', message: 'Help with my account' };
  const { token, conversation } = await store.startChat(1, customer);
  const alternate = await store.startChat(other.id, customer);
  await store.messengerAgentProfiles.save(1, 1, 'Riley from Support');
  const replied = await store.addReply(1, conversation.id, 1, 'agent', 'I can help.');
  const response = replied.messages.at(-1);
  await store.addReply(1, conversation.id, 1, 'agent', 'Adding a detail.', undefined, [], response.id);
  await store.addReply(other.id, alternate.conversation.id, 1, 'agent', 'Reply from a separate workspace.');
  const messenger = await (await store.widgetSession(1, token)).thread;
  assert.equal(messenger.messages[1].authorName, 'Riley from Support');
  assert.equal(messenger.messages[2].quote.name, 'Riley from Support');
  assert.equal((await store.conversation(1, conversation.id, 1)).messages.at(-1).authorName, 'Account Name');
  assert.equal((await (await store.widgetSession(other.id, alternate.token)).thread).messages.at(-1).authorName, 'Account Name');
  await store.messengerAgentProfiles.save(1, 1, '');
  assert.equal((await (await store.widgetSession(1, token)).thread).messages[1].authorName, 'Account Name');
});

test('Inbox search, sorting and conversation priority use workspace data', { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-inbox-parity-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: join(dir, 'support.sqlite'),
      SUPPORT_USER: 'test', SUPPORT_PASSWORD: 'test-password', SUPPORT_ORIGIN: '', WIDGET_ALLOWED_ORIGINS: '',
      SUPPORT_IMAP_ACCOUNTS: '', SUPPORT_SMTP_HOST: '', SUPPORT_SES_REGION: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(output)?.[0];
      if (url) resolve(url);
    });
    child.stderr.on('data', chunk => { output += chunk; });
    exited.then(() => reject(new Error(output)));
    child.once('error', reject);
  });

  const owner = `Basic ${Buffer.from('test:test-password').toString('base64')}`;
  const inbox = '/api/workspaces/1/inbox';
  async function request(path, { method = 'GET', payload, status = 200, authorization = owner, cookie } = {}) {
    const headers = { Origin: base };
    if (authorization) headers.Authorization = authorization;
    if (cookie) headers.Cookie = cookie;
    if (payload) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: payload && JSON.stringify(payload) });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }

  const start = async (name, message, workspace) => {
    const { token } = await request('/api/widget/start' + (workspace ? '?workspace=' + workspace.slug : ''),
      { method: 'POST', payload: { name, email: `${name.toLowerCase().replaceAll(' ', '.')}@example.test`, message }, authorization: '', status: 201 });
    const { conversations } = await request(workspace ? `/api/workspaces/${workspace.id}/inbox` : inbox);
    return { token, id: conversations.find(row => row.name === name).id };
  };
  const visitorMessage = (token, message) => request('/api/widget/thread',
    { method: 'POST', payload: { message }, authorization: `Bearer ${token}`, status: 201 });
  const agentMessage = (id, message, kind = 'reply') => request(`${inbox}/${id}/messages`,
    { method: 'POST', payload: { message, kind }, status: 201 });
  const patch = (id, payload, status = 200) => request(`${inbox}/${id}`, { method: 'PATCH', payload, status });
  const search = values => request(inbox + '?' + new URLSearchParams(values));
  const rowsMatching = response => response.conversations.filter(row => response.matches.includes(row.id));

  await t.test('INB-007 finds an old phrase across status queues and narrows by assignee', async () => {
    const one = await start('Harper', 'Checking on my shipment');
    const two = await start('Morgan', 'I have an account question');
    const falseMatch = await start('Drew', 'I received the Roast yesterday and it is Blue.');
    await visitorMessage(one.token, 'The item was called Blue Roast.');
    await visitorMessage(two.token, 'The item was called BLUE ROAST.');
    await agentMessage(one.id, 'Thanks for the details.');
    await agentMessage(two.id, 'I will check the order.');
    const row = await patch(one.id, { assignee: 1, status: 'resolved' });
    assert.doesNotMatch(row.subject + row.preview, /blue roast/i);
    await agentMessage(one.id, 'Internal dispatch handoff', 'note');
    const separate = await request('/api/workspaces', { method: 'POST', payload: { name: 'Other desk' }, status: 201 });
    await start('Casey', 'The item was called Blue Roast.', separate);

    const query = { q: '"blue roast"' };
    const matched = await search(query);
    assert.deepEqual(new Set(matched.matches), new Set([one.id, two.id]));
    assert.ok(!matched.matches.includes(falseMatch.id));
    assert.deepEqual((await search({ ...query, assignee: '1', status: 'resolved' })).matches, [one.id]);
    assert.deepEqual((await search({ ...query, assignee: 'unassigned' })).matches, [two.id]);
    const day = row.startedAt.slice(0, 10);
    assert.deepEqual((await search({ ...query, assignee: '1', from: day, to: day })).matches, [one.id]);
    assert.deepEqual((await search({ q: 'dispatch handoff' })).matches, [one.id]);
    await request(inbox + '?from=2026-02-31', { status: 400 });
    await request(inbox + '?q=private', { authorization: '', status: 401 });
  });

  await t.test('INB-008 separates most recent activity from the longest wait for a reply', async () => {
    const first = await start('Riley', 'Wait fixture, first request');
    await delay(15);
    const second = await start('Taylor', 'Wait fixture, second request');
    await delay(15);
    await visitorMessage(first.token, 'One more detail');
    await delay(15);
    await agentMessage(second.id, 'Reading the second request now.', 'note');
    let rows = rowsMatching(await search({ q: '"wait fixture"' }));
    const sorted = (records, sort) => records.toSorted((a, b) => compareInboxRows(a, b, sort));
    assert.equal(sorted(rows, 'newest')[0].id, second.id);
    assert.equal(sorted(rows, 'wait-longest')[0].id, first.id);
    assert.equal(sorted(rows, 'wait-shortest')[0].id, second.id);
    assert.equal(rows.find(row => row.id === first.id).waitSince, rows.find(row => row.id === first.id).startedAt);

    await agentMessage(first.id, 'This is the public response.');
    rows = rowsMatching(await search({ q: '"wait fixture"' }));
    assert.equal(rows.find(row => row.id === first.id).waitSince, null);
    assert.equal(sorted(rows, 'wait-longest').at(-1).id, first.id);
    assert.equal(sorted(rows, 'wait-shortest').at(-1).id, first.id);
  });

  await t.test('INB-012 applies, filters and clears conversation urgency', async () => {
    const chat = await start('Avery', 'Which packing slip should I use?');
    assert.equal((await request(`${inbox}/${chat.id}`)).priority, 'none');
    assert.equal((await patch(chat.id, { priority: 'urgent' })).priority, 'urgent');
    const urgent = await search({ priority: 'urgent' });
    assert.deepEqual(urgent.matches, [chat.id]);
    assert.equal(rowsMatching(urgent)[0].priority, 'urgent');
    await patch(chat.id, { priority: 'immediate' }, 400);
    assert.equal((await patch(chat.id, { priority: 'none' })).priority, 'none');
    assert.deepEqual((await search({ priority: 'urgent' })).matches, []);
    const publicThread = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
    assert.equal(publicThread.priority, undefined);
  });

  await t.test('INB-004 changes two selected conversations and rolls back a mixed-workspace selection', async () => {
    const invite = await request('/api/workspaces/1/invitations', {
      method: 'POST', payload: { name: 'Maya Chen', email: 'maya@example.com' }, status: 201,
    });
    const teammate = await request('/api/invitations/accept',
      { method: 'POST', payload: { token: invite.token, password: 'test-teammate-password' }, authorization: '' });
    const one = await start('Ari', 'Bulk fixture one');
    const two = await start('Eli', 'Bulk fixture two');
    const three = await start('Lee', 'Bulk fixture three');
    await patch(three.id, { assignee: 1 });
    const bulk = (payload, status = 200) => request(inbox + '/bulk', { method: 'PATCH', payload, status });
    assert.deepEqual((await bulk({ ids: [one.id, two.id, two.id], assignee: teammate.user.id })).updated, [one.id, two.id]);
    const current = await search({ q: '"bulk fixture"' });
    const owners = new Map(rowsMatching(current).map(row => [row.id, row.assignee]));
    assert.equal(owners.get(one.id), teammate.user.id);
    assert.equal(owners.get(two.id), teammate.user.id);
    assert.equal(owners.get(three.id), 1);
    await bulk({ ids: [one.id, two.id], priority: 'high' });
    await bulk({ ids: [one.id, two.id], status: 'resolved' });
    assert.deepEqual(new Set((await search({ q: '"bulk fixture"', priority: 'high', status: 'resolved' })).matches), new Set([one.id, two.id]));

    const separate = await request('/api/workspaces', { method: 'POST', payload: { name: 'Other bulk desk' }, status: 201 });
    const foreign = await start('Jo', 'Another workspace', separate);
    await bulk({ ids: [three.id, foreign.id], assignee: teammate.user.id, status: 'resolved' }, 404);
    const unchanged = await request(`${inbox}/${three.id}`);
    assert.equal(unchanged.assignee, 1);
    assert.equal(unchanged.status, 'open');
    await bulk({ ids: [one.id], assignee: 999_999 }, 400);
  });

  await t.test('INB-010 wakes a timed snooze on deadline or customer reply, including bulk snooze', async () => {
    const timed = await start('Skyler', 'Scheduled wake-up fixture');
    const until = Date.now() + 1_800;
    const initial = await patch(timed.id, { snoozedUntil: until });
    assert.equal(initial.status, 'waiting');
    assert.equal(initial.snoozedUntil, until);
    assert.ok(!(await search({ status: 'open' })).matches.includes(timed.id));
    const cutoff = until + 3_000;
    let scheduled = initial;
    while (scheduled.status === 'waiting' && Date.now() < cutoff) {
      await delay(120);
      scheduled = await request(`${inbox}/${timed.id}`);
    }
    assert.equal(scheduled.status, 'open');
    assert.equal(scheduled.snoozedUntil, null);
    assert.equal(scheduled.events[0].status, 'open');
    assert.equal(scheduled.events[0].actorName, null);

    const early = await start('Sage', 'Early customer reply fixture');
    const later = Date.now() + 60_000;
    await request(inbox + '/bulk', { method: 'PATCH', payload: { ids: [timed.id, early.id], snoozedUntil: later } });
    assert.equal((await request(`${inbox}/${timed.id}`)).snoozedUntil, later);
    assert.equal((await request(`${inbox}/${early.id}`)).snoozedUntil, later);
    await visitorMessage(early.token, 'I can provide more details now.');
    const reopened = await request(`${inbox}/${early.id}`);
    assert.equal(reopened.status, 'open');
    assert.equal(reopened.snoozedUntil, null);
    assert.equal((await request(`${inbox}/${timed.id}`)).status, 'waiting');
    await patch(early.id, { snoozedUntil: Date.now() - 10 }, 400);
  });

  await t.test('INB-018 records actor and status changes and keeps assignment history private', async () => {
    const chat = await start('Blair', 'Conversation history fixture');
    await patch(chat.id, { assignee: 1 });
    const closed = await patch(chat.id, { status: 'resolved' });
    const assignment = closed.events.find(item => item.kind === 'assignment');
    assert.ok(assignment.actorName);
    assert.equal(assignment.assigneeName, assignment.actorName);
    assert.ok(assignment.occurredAt);
    assert.ok(closed.events.some(item => item.kind === 'status' && item.status === 'resolved' && item.actorName === assignment.actorName));
    const visitor = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
    assert.equal(visitor.events, undefined);
  });

  await t.test('INB-031 downloads only selected transcripts and makes internal notes opt-in', async () => {
    const first = await start('Robin', 'First downloadable transcript');
    const second = await start('Jules', 'Second downloadable transcript');
    const third = await start('Sam', 'Excluded downloadable transcript');
    await agentMessage(first.id, 'First helpful answer');
    await agentMessage(second.id, 'Team private handoff', 'note');
    const download = values => fetch(base + inbox + '/export', {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', Authorization: owner },
      body: JSON.stringify(values),
    });
    const response = await download({ ids: [first.id, second.id] });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /attachment; filename="plentychat-conversations\.txt"/);
    const text = await response.text();
    for (const value of ['First downloadable transcript', 'Second downloadable transcript', 'First helpful answer'])
      assert.ok(text.includes(value));
    for (const value of [`Conversation #${third.id}:`, 'Excluded downloadable transcript', 'Team private handoff'])
      assert.ok(!text.includes(value));
    assert.match(await (await download({ ids: [second.id], includeNotes: true })).text(), /Team private handoff/);
    const separate = await request('/api/workspaces', { method: 'POST', payload: { name: 'Other export desk' }, status: 201 });
    const foreign = await start('Lane', 'Foreign transcript', separate);
    const blocked = await download({ ids: [first.id, foreign.id] });
    assert.equal(blocked.status, 404);
    assert.doesNotMatch(await blocked.text(), /First downloadable transcript|Foreign transcript/);
  });

  await t.test('INB-017 quotes the selected customer message and rejects a private or foreign target', async () => {
    const chat = await start('Morgan Lee', 'Will my first order ship on Tuesday?');
    await visitorMessage(chat.token, 'Can the second order arrive next week?');
    const internal = await agentMessage(chat.id, 'Private partner margin details', 'note');
    const original = internal.messages[0].id;
    const note = internal.messages.at(-1).id;
    const another = await start('Nico', 'This message is in a different thread');
    const foreign = (await request(`${inbox}/${another.id}`)).messages[0].id;
    const reply = (replyToMessageId, expected = 201) => request(`${inbox}/${chat.id}/messages`, {
      method: 'POST', payload: { message: 'Yes, Tuesday is confirmed.', replyToMessageId }, status: expected,
    });
    await reply(note, 400);
    await reply(foreign, 400);
    const sent = await reply(original);
    assert.deepEqual(sent.messages.at(-1).quote, { id: original, name: 'Morgan Lee', text: 'Will my first order ship on Tuesday?' });
    const visitor = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
    assert.deepEqual(visitor.messages.at(-1).quote, sent.messages.at(-1).quote);
    assert.doesNotMatch(JSON.stringify(visitor), /Private partner margin details|different thread/);
  });

  await t.test('INB-011 applies separate Messenger reply windows from the last public message', async () => {
    const settings = '/api/workspaces/1/messenger/reply-window';
    const configure = payload => request(settings, { method: 'PATCH', payload });
    assert.deepEqual(await request(settings), { visitors: null, users: null });
    await configure({ visitors: 1, users: null });
    const expired = await start('Jade', 'Original older conversation');
    const db = new DatabaseSync(join(dir, 'support.sqlite'));
    try {
      db.prepare('UPDATE messages SET created_at = ? WHERE conversation_id = ?')
        .run(new Date(Date.now() - 2 * 86_400_000).toISOString(), expired.id);
    } finally { db.close(); }
    await agentMessage(expired.id, 'Recent internal note does not extend the window', 'note');
    const original = await patch(expired.id, { status: 'resolved' });
    const guestAuthorization = `Bearer ${expired.token}`;
    const locked = await request('/api/widget/thread', { authorization: guestAuthorization });
    assert.equal(locked.replyLocked, true);
    await request('/api/widget/thread', { method: 'POST', authorization: guestAuthorization,
      payload: { message: 'Trying to reopen old thread' }, status: 409 });
    const fresh = await request('/api/widget/start', { method: 'POST', authorization: guestAuthorization,
      payload: { name: 'Jade', email: 'jade@example.test', message: 'Question in a new conversation', new_conversation: true }, status: 201 });
    const { conversations } = await request(inbox);
    const recent = conversations.find(row => row.subject === 'Question in a new conversation');
    assert.ok(recent && recent.id !== expired.id && recent.contactId === original.contactId);
    assert.equal(fresh.token, expired.token);
    assert.equal(fresh.thread.messages.length, 1);
    assert.equal((await request(`${inbox}/${expired.id}`)).messages.length, 2);
    await request('/api/widget/thread', { method: 'POST', authorization: guestAuthorization,
      payload: { message: 'Stale tab must not write to the new conversation', anchor: locked.messages[0].id }, status: 409 });
    await patch(recent.id, { status: 'resolved' });
    assert.equal((await visitorMessage(expired.token, 'Can still reopen during the window.')).status, 'open');

    const messenger = await request('/api/workspaces/1/messenger-key', { method: 'POST', payload: {}, status: 201 });
    const identity = await request('/messenger/identity', { method: 'POST', authorization: `Bearer ${messenger.key}`, status: 201,
      payload: { user_id: 'signed-sky', name: 'Signed Sky', email: 'signed@example.test' } });
    const signedAuthorization = `Bearer ${identity.messenger_token}`;
    await request('/api/widget/start', { method: 'POST', authorization: signedAuthorization, status: 201,
      payload: { name: 'Signed Sky', email: 'signed@example.test', message: 'Signed customer inquiry' } });
    const signed = (await request(inbox)).conversations.find(row => row.name === 'Signed Sky');
    await patch(signed.id, { status: 'resolved' });
    assert.equal((await request('/api/widget/thread', { authorization: signedAuthorization })).replyLocked, false);
    await configure({ visitors: 1, users: 0 });
    assert.equal((await request('/api/widget/thread', { authorization: signedAuthorization })).replyLocked, true);
    assert.equal((await request('/api/widget/thread', { authorization: guestAuthorization })).replyLocked, false);
  });

  await t.test('INB-033 routes without an assignee and lets only one eligible teammate claim atomically', async () => {
    async function login(email, password) {
      const result = await fetch(base + '/api/login', {
        method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(result.status, 200);
      return { cookie: result.headers.get('set-cookie').split(';')[0], user: (await result.json()).user };
    }
    const maya = await login('maya@example.com', 'test-teammate-password');
    const invitation = await request('/api/workspaces/1/invitations',
      { method: 'POST', status: 201, payload: { email: 'drew@example.com', name: 'Drew Kim' } });
    await request('/api/invitations/accept', { method: 'POST', authorization: '',
      payload: { token: invitation.token, password: 'another-teammate-password' } });
    const nonmember = await login('drew@example.com', 'another-teammate-password');
    const teams = '/api/workspaces/1/inbox-teams';
    const billing = await request(teams, { method: 'POST', status: 201, payload: { name: 'Billing', members: [1, maya.user.id] } });
    await request(teams, { method: 'POST', status: 403, authorization: '', cookie: maya.cookie,
      payload: { name: 'Other team', members: [maya.user.id] } });
    assert.deepEqual((await request(teams, { authorization: '', cookie: maya.cookie })).teams, [billing]);
    assert.deepEqual((await request(teams + '/' + billing.id, { method: 'PATCH', payload: { name: 'Billing', members: billing.members } })).members, billing.members);

    const chat = await start('Rory', 'Billing queue message');
    const routed = await patch(chat.id, { teamId: billing.id });
    assert.equal(routed.assignee, null);
    assert.equal(routed.teamId, billing.id);
    assert.ok(routed.events.some(event => event.kind === 'team' && event.assigneeName === 'Billing'));
    const shared = await request(inbox, { authorization: '', cookie: maya.cookie });
    assert.ok(shared.conversations.some(row => row.id === chat.id && row.teamId === billing.id));
    await request(`${inbox}/${chat.id}/claim`, { method: 'POST', payload: {}, status: 403, authorization: '', cookie: nonmember.cookie });
    const claim = headers => fetch(`${base}${inbox}/${chat.id}/claim`, {
      method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', ...headers }, body: '{}',
    });
    const results = await Promise.all([claim({ Authorization: owner }), claim({ Cookie: maya.cookie })]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const winner = results[0].status === 200 ? 1 : maya.user.id;
    const won = await results.find(result => result.status === 200).json();
    assert.equal(won.assignee, winner);
    assert.equal(won.teamId, billing.id);
    assert.equal((await request(`${inbox}/${chat.id}`)).assignee, winner);
    const afterDirect = await patch(chat.id, { assignee: nonmember.user.id });
    assert.equal(afterDirect.assignee, nonmember.user.id);
    assert.equal(afterDirect.teamId, billing.id);

    const other = await request('/api/workspaces', { method: 'POST', status: 201, payload: { name: 'Other team workspace' } });
    const otherTeam = await request(`/api/workspaces/${other.id}/inbox-teams`, { method: 'POST', status: 201,
      payload: { name: 'Billing', members: [1] } });
    await patch(chat.id, { teamId: otherTeam.id }, 400);
    await request(`/api/workspaces/${other.id}/inbox/${chat.id}/claim`, { method: 'POST', payload: {}, status: 404 });
    const visitor = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
    assert.equal(visitor.teamId, undefined);
  });

  await t.test('INB-016 notifies team members once and keeps note emoji reactions internal', async () => {
    async function cookieFor(email, password) {
      const result = await fetch(base + '/api/login', {
        method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(result.status, 200);
      return result.headers.get('set-cookie').split(';')[0];
    }
    const maya = { authorization: '', cookie: await cookieFor('maya@example.com', 'test-teammate-password') };
    const drew = { authorization: '', cookie: await cookieFor('drew@example.com', 'another-teammate-password') };
    const team = (await request('/api/workspaces/1/inbox-teams')).teams.find(item => item.name === 'Billing');
    const chat = await start('Indigo', 'Another note fixture');
    const thread = await agentMessage(chat.id, `@${teamMention(team)} @maya Please check this invoice privately.`, 'note');
    const note = thread.messages.at(-1);
    assert.deepEqual(note.teamMentions, [{ token: teamMention(team), name: 'Billing' }]);
    assert.equal(thread.mentionCount, 0);
    assert.equal((await request(inbox + '/' + chat.id, maya)).mentionCount, 1);
    assert.equal((await request(inbox + '/' + chat.id, drew)).mentionCount, 0);

    const react = (message, active, status = 200) => request(`${inbox}/${chat.id}/notes/${message}/reactions`, {
      ...maya, method: 'PATCH', payload: { reaction: '👍', active }, status,
    });
    const reacted = await react(note.id, true);
    assert.deepEqual(reacted.messages.at(-1).reactions, [{ reaction: '👍', count: 1, selected: 1 }]);
    const seenByOwner = (await request(inbox + '/' + chat.id)).messages.at(-1);
    assert.deepEqual(seenByOwner.reactions, [{ reaction: '👍', count: 1, selected: 0 }]);
    assert.equal((await react(note.id, true)).messages.at(-1).reactions[0].count, 1);
    assert.deepEqual((await react(note.id, false)).messages.at(-1).reactions, []);
    await react(thread.messages[0].id, true, 404);
    const visitor = await request('/api/widget/thread', { authorization: `Bearer ${chat.token}` });
    assert.equal(visitor.messages.length, 1);
    assert.doesNotMatch(JSON.stringify(visitor), /invoice privately|Billing|reactions|teamMentions/);
  });
});
