import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { configureAiProviders } from '../ai-providers.mjs';
import { migrate } from '../schema.mjs';
import { openIntercomReplySync } from '../intercom-reply-sync.mjs';
import { openStore } from '../store.mjs';

const owner = { username: 'owner', name: 'Workspace Owner' };
const selected = {
  contacts: true, conversations: true, contactEvents: false, contactNotes: false,
  teams: false, tags: false, attributes: false, companies: false, segments: false,
  knowledgeBase: false, internalArticles: false, macros: false, sequences: false,
  outbound: false, tickets: false, branding: false, teammateAvatars: false,
};

// A fake Intercom whose conversations the test changes between checks.
async function fakeIntercom(t) {
  const now = Math.floor(Date.now() / 1000);
  const merchant = { id: 'c1', external_id: 'merchant-1', email: 'louie@example.test', name: 'Louie', updated_at: now - 9000 };
  const raheel = { type: 'admin', id: 'a1', name: 'Raheel', email: 'raheel@example.test' };
  const conversation = (id, parts, extra = {}) => ({
    id, state: 'closed', created_at: now - 8000, updated_at: Math.max(now - 7900, ...parts.map(part => part.created_at)),
    contacts: { contacts: [merchant] },
    source: { id: 'source-' + id, type: 'email', subject: 'Breakfast blend', body: 'How do I get the 48-pack?', author: { type: 'user', id: 'c1' } },
    conversation_parts: { conversation_parts: parts, total_count: parts.length },
    ...extra,
  });
  const state = {
    now,
    merchant,
    raheel,
    fetches: new Map(),
    conversations: new Map([
      ['100', conversation('100', [
        { id: 'p1', part_type: 'comment', body: 'Remove and reimport the breakfast blend.', created_at: now - 7900, author: raheel },
      ])],
      ['200', conversation('200', [])],
    ]),
    conversation,
  };
  const api = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (state.revoked || req.headers.authorization !== 'Bearer intercom-token') return send(401, { errors: [{ code: 'unauthorized' }] });
    if (url.pathname === '/me') return send(200, { app: { id_code: 'dripshipper', name: 'Dripshipper' } });
    if (url.pathname === '/admins') return send(200, { admins: [raheel] });
    if (url.pathname === '/tags') return state.tagsDenied ? send(403, { errors: [{ code: 'token_unauthorized' }] }) : send(200, { data: [] });
    if (url.pathname === '/data_attributes') return send(200, { data: [] });
    if (url.pathname === '/contacts') return send(200, { data: [merchant] });
    if (url.pathname === '/conversations') {
      return send(200, { conversations: [...state.conversations.keys()].map(id => ({ id })), total_count: state.conversations.size });
    }
    if (url.pathname === '/conversations/search') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const search = JSON.parse(Buffer.concat(chunks).toString());
      if (search.query.field === 'source.type') {
        const matches = [...state.conversations.values()].filter(row => row.source?.type === search.query.value);
        const start = Number(search.pagination?.starting_after ?? 0);
        const size = state.searchPageSize ?? search.pagination?.per_page ?? 150;
        const page = matches.slice(start, start + size).map(({ id, source }) => ({ id, source }));
        return send(200, { conversations: page, total_count: matches.length,
          pages: start + size < matches.length ? { next: { starting_after: String(start + size) } } : {} });
      }
      const [lower, upper] = search.query.value.map(rule => rule.value);
      const conversations = [...state.conversations.values()]
        .filter(row => row.updated_at >= lower && row.updated_at < upper)
        .map(({ id, updated_at }) => ({ id, updated_at }));
      return send(200, { conversations, total_count: conversations.length });
    }
    const match = /^\/conversations\/(\w+)$/.exec(url.pathname);
    if (match) {
      state.fetches.set(match[1], (state.fetches.get(match[1]) ?? 0) + 1);
      const found = state.conversations.get(match[1]);
      return found ? send(200, found) : send(404, { errors: [{ code: 'not_found' }] });
    }
    return send(404, { errors: [{ code: 'not_found' }] });
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => api.close(resolve)));
  state.base = 'http://127.0.0.1:' + api.address().port;
  return state;
}

async function openTestStore(t, intercom, { secret = true, delivery = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reply-sync-'));
  const file = join(dir, 'support.db');
  const aiConfig = configureAiProviders(secret ? { SUPPORT_AI_SECRET_KEY: randomBytes(32).toString('base64url') } : {}, false);
  const store = await openStore(file, owner, false, delivery, undefined, undefined, null, null, [], undefined,
    { apiBaseOverride: intercom.base }, aiConfig);
  const db = new DatabaseSync(file, { readOnly: true });
  t.after(async () => { db.close(); await store.close?.(); rmSync(dir, { recursive: true, force: true }); });
  return { store, db, workspace: await store.accounts.workspaceFor(1, 1) };
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function importOnce(store, workspace) {
  const job = await store.intercomImport.startApiImport(workspace, 1, { token: 'intercom-token', selected, options: {} });
  await store.intercomImport.waitForJob(job.id);
  const done = await store.intercomImport.read(1, job.id);
  assert.equal(done.state, 'completed', JSON.stringify(done));
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const threadFor = (store, intercomId, db) => db.prepare(`SELECT conversation_id AS id FROM historical_cases
  WHERE workspace_id = 1 AND source = 'intercom' AND external_id = ?`).get(intercomId).id;
const notificationsFor = (db, message) => db.prepare(`SELECT COUNT(*) AS n FROM inbox_notification_events
  WHERE kind = 'message' AND message_id = ?`).get(message).n;

test('Customer replies sent to Intercom arrive live, reopen the conversation and alert the team', async t => {
  const intercom = await fakeIntercom(t);
  const { store, db, workspace } = await openTestStore(t, intercom);
  await importOnce(store, workspace);
  const thread = threadFor(store, '100', db);
  assert.equal((await store.conversation(1, thread, 1)).status, 'resolved');

  // Louie answers Intercom's email; Fin then asks for a rating. Fin is a bot, so the reply still needs a teammate.
  const { now, raheel } = intercom;
  intercom.conversations.set('100', intercom.conversation('100', [
    { id: 'p1', part_type: 'comment', body: 'Remove and reimport the breakfast blend.', created_at: now - 7900, author: raheel },
    { id: 'p2', part_type: 'comment', body: 'Will removing it affect my live 12-pack listing?', created_at: now - 120, author: { type: 'user', id: 'c1' } },
    { id: 'p3', part_type: 'comment', body: 'Rate your conversation', created_at: now - 100, author: { type: 'bot', id: 'fin', name: 'Fin' } },
  ], { state: 'open' }));

  const enabled = await store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', region: 'us', since: now - 3 * 86_400 });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.source, 'Dripshipper');
  await store.intercomReplySync.idle();

  const status = await store.intercomReplySync.status(1);
  assert.equal(status.lastError, null);
  assert.equal(status.replies, 1);
  assert.equal(status.messages, 2);
  assert.deepEqual(status.failed, []);
  const sealed = db.prepare('SELECT token FROM intercom_reply_sync WHERE workspace_id = 1').get().token;
  assert.match(sealed, /^v1\./);
  assert.ok(!sealed.includes('intercom-token'));

  const conversation = await store.conversation(1, thread, 1);
  assert.equal(conversation.status, 'open');
  const reply = conversation.messages.find(message => message.body === 'Will removing it affect my live 12-pack listing?');
  const fin = conversation.messages.find(message => message.body.endsWith('Rate your conversation'));
  assert.equal(reply.sender, 'customer');
  assert.ok(!reply.historical, 'a live reply counts as unread and awaiting a reply');
  assert.ok(fin.historical);
  assert.equal(notificationsFor(db, reply.id), 1);
  assert.equal(notificationsFor(db, fin.id), 0);
  assert.ok(db.prepare(`SELECT 1 FROM conversation_status_history WHERE conversation_id = ? AND status = 'open'`).get(thread));

  // The next check reads the last hour again but skips the conversation it already brought in at this version.
  const fetched = intercom.fetches.get('100');
  await store.intercomReplySync.run(1);
  assert.equal(intercom.fetches.get('100'), fetched);
  assert.equal((await store.intercomReplySync.status(1)).messages, 2);

  // A reply a teammate already answered in Intercom arrives as history and leaves the conversation alone.
  await store.changeConversation(1, thread, 1, { status: 'resolved' });
  const answered = intercom.conversations.get('100').conversation_parts.conversation_parts.concat([
    { id: 'p4', part_type: 'comment', body: 'And the custom label?', created_at: now - 60, author: { type: 'user', id: 'c1' } },
    { id: 'p5', part_type: 'comment', body: 'The label stays.', created_at: now - 30, author: raheel },
  ]);
  intercom.conversations.set('100', intercom.conversation('100', answered, { state: 'closed' }));
  await store.intercomReplySync.run(1);
  const after = await store.conversation(1, thread, 1);
  assert.equal(after.status, 'resolved');
  const question = after.messages.find(message => message.body === 'And the custom label?');
  assert.ok(question.historical);
  assert.equal(notificationsFor(db, question.id), 0);
  assert.equal((await store.intercomReplySync.status(1)).replies, 1);
  assert.equal((await store.intercomReplySync.status(1)).messages, 4);

  const off = await store.intercomReplySync.disable(1, 1);
  assert.equal(off.enabled, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intercom_reply_sync').get().n, 0);
});

test('The reply sync retries conversations it could not verify and drops ones deleted in Intercom', async t => {
  const intercom = await fakeIntercom(t);
  const { store, db, workspace } = await openTestStore(t, intercom);
  await importOnce(store, workspace);
  const { now } = intercom;
  const stranger = { ...intercom.merchant, external_id: 'someone-else' };
  intercom.conversations.set('200', intercom.conversation('200', [
    { id: 'q1', part_type: 'comment', body: 'Still waiting on my order', created_at: now - 90, author: { type: 'user', id: 'c1' } },
  ], { state: 'open', contacts: { contacts: [stranger] } }));
  await store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: now - 86_400 });
  await store.intercomReplySync.idle();
  let status = await store.intercomReplySync.status(1);
  assert.equal(status.lastError, null);
  assert.deepEqual(status.failed.map(item => item.id), ['200']);
  assert.match(status.failed[0].reason, /#200\b/);
  const thread = threadFor(store, '200', db);
  assert.ok(!(await store.conversation(1, thread, 1)).messages.some(message => message.body === 'Still waiting on my order'));

  // Fixed upstream: the retry brings it in and clears it.
  intercom.conversations.set('200', intercom.conversation('200', [
    { id: 'q1', part_type: 'comment', body: 'Still waiting on my order', created_at: now - 90, author: { type: 'user', id: 'c1' } },
  ], { state: 'open' }));
  await store.intercomReplySync.run(1);
  status = await store.intercomReplySync.status(1);
  assert.deepEqual(status.failed, []);
  assert.equal((await store.conversation(1, thread, 1)).status, 'open');
  assert.equal(status.replies, 1);

  // A conversation started in Intercom after the move arrives as a new open conversation that alerts the team.
  intercom.conversations.set('300', intercom.conversation('300', [], {
    state: 'open', created_at: now - 50, updated_at: now - 50,
    source: { id: 'source-300', type: 'email', subject: 'New order question', body: 'Can I change my grind?', author: { type: 'user', id: 'c1' } },
  }));
  await store.intercomReplySync.run(1);
  const created = await store.conversation(1, threadFor(store, '300', db), 1);
  assert.equal(created.status, 'open');
  const opening = created.messages.find(message => message.body === 'Can I change my grind?');
  assert.ok(!opening.historical);
  assert.equal(notificationsFor(db, opening.id), 1);
  assert.equal((await store.intercomReplySync.status(1)).replies, 2);

  // A failed conversation deleted in Intercom leaves the retry list instead of stopping every check.
  intercom.conversations.set('200', { ...intercom.conversations.get('200'), contacts: { contacts: [stranger] }, updated_at: now - 10 });
  await store.intercomReplySync.run(1);
  assert.deepEqual((await store.intercomReplySync.status(1)).failed.map(item => item.id), ['200']);
  intercom.conversations.delete('200');
  await store.intercomReplySync.run(1);
  status = await store.intercomReplySync.status(1);
  assert.equal(status.lastError, null);
  assert.deepEqual(status.failed, []);
});

test('The reply sync refuses to start without encryption, a past start time or an imported Intercom workspace', async t => {
  const intercom = await fakeIntercom(t);
  const plain = await openTestStore(t, intercom, { secret: false });
  await assert.rejects(plain.store.intercomReplySync.enable(await plain.workspace, 1,
    { token: 'intercom-token', since: intercom.now - 3600 }), { status: 409, message: /SUPPORT_AI_SECRET_KEY/ });
  assert.equal((await plain.store.intercomReplySync.status(1)).available, false);

  const { store, workspace } = await openTestStore(t, intercom);
  await assert.rejects(store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: intercom.now - 3600 }),
    { status: 409, message: /Import your conversations/ });
  await importOnce(store, workspace);
  await assert.rejects(store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: intercom.now + 60 }), { status: 400 });
  await assert.rejects(store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: intercom.now - 40 * 86_400 }), { status: 400 });
  await assert.rejects(store.intercomReplySync.enable(workspace, 1, { token: 'wrong-token', since: intercom.now - 3600 }), { status: 401 });
  assert.equal((await store.intercomReplySync.status(1)).enabled, false);

  // A token that stops working is reported on the status instead of failing silently.
  await store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: intercom.now - 3600 });
  await store.intercomReplySync.idle();
  assert.equal((await store.intercomReplySync.status(1)).lastError, null);
  intercom.revoked = true;
  await store.intercomReplySync.run(1);
  const status = await store.intercomReplySync.status(1);
  assert.match(status.lastError, /rejected the access token/);
  assert.equal(status.enabled, true);
});

test('Schema 179 adds the Intercom reply sync tables to a database from before it', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    db.exec('DROP TABLE intercom_reply_sync; DROP TABLE intercom_reply_sync_retries; PRAGMA user_version = 178');
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intercom_reply_sync').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intercom_reply_sync_retries').get().n, 0);
  } finally {
    db.close();
  }
});

test('A reply sync check that fails before reaching Intercom reports it and does not stay running', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    let role = 'owner';
    let calls = 0;
    const sync = openIntercomReplySync(db, run => run(), {
      secretKey: randomBytes(32),
      accounts: { workspaceFor: id => ({ id, role }) },
      intercomImport: {
        replySyncSource: async () => ({ sourceKey: 'api:app', sourceLabel: 'App' }),
        syncReplies: async (_workspace, _actor, { from }) => {
          calls += 1;
          return { before: from + 60, nextStart: from, failed: [], succeeded: [], gone: [], replies: 0,
            conversationsWithReplies: 0, messages: 0, conversationsCreated: 0, attachments: 0 };
        },
      },
      arrived: () => {},
      log: {},
    });
    await sync.enable({ id: 1 }, 1, { token: 'intercom-token', since: Math.floor(Date.now() / 1000) - 600 });
    await sync.idle();
    assert.equal(calls, 1);

    role = 'agent';
    assert.equal(await sync.run(1), null);
    let status = await sync.status(1);
    assert.equal(status.running, false);
    assert.match(status.lastError, /no longer manage/);

    role = 'owner';
    await sync.run(1);
    status = await sync.status(1);
    assert.equal(calls, 2);
    assert.equal(status.lastError, null);
    assert.equal(status.running, false);
  } finally {
    db.close();
  }
});

test('A conversation that fails part-way through is rolled back whole and comes in live on its retry', async t => {
  const intercom = await fakeIntercom(t);
  const { store, db, workspace } = await openTestStore(t, intercom);
  await importOnce(store, workspace);
  const { now, raheel } = intercom;
  intercom.tagsDenied = true;
  intercom.conversations.set('100', intercom.conversation('100', [
    { id: 'p1', part_type: 'comment', body: 'Remove and reimport the breakfast blend.', created_at: now - 7900, author: raheel },
    { id: 'p2', part_type: 'comment', body: 'Did that, still stuck', created_at: now - 120, author: { type: 'user', id: 'c1' } },
  ], { state: 'open' }));
  const thread = threadFor(store, '100', db);
  const sourceKey = db.prepare(`SELECT source_key AS key FROM intercom_import_records WHERE entity_type = 'conversation' LIMIT 1`).get().key;
  const sync = onReply => store.intercomImport.syncReplies(workspace, 1, {
    token: 'intercom-token', sourceKey, from: now - 3600, retry: ['100'], onReply,
  });

  // The reply step throws after the new message was written: nothing of the conversation is kept.
  const first = await sync(() => { throw new Error('Routing is unavailable'); });
  assert.deepEqual(first.failed.map(item => item.id), ['100']);
  assert.match(first.failed[0].reason, /Routing is unavailable/);
  assert.equal(first.messages, 0);
  assert.equal(first.replies, 0);
  assert.ok(!(await store.conversation(1, thread, 1)).messages.some(message => message.body === 'Did that, still stuck'));

  // Its retry brings the reply in from the start, live. A token without the Tags scope doesn't stop it.
  const arrived = [];
  const second = await sync((...args) => arrived.push(args));
  assert.deepEqual(second.failed, []);
  assert.deepEqual(second.succeeded, ['100']);
  assert.equal(second.replies, 1);
  assert.equal(arrived.length, 1);
  const reply = (await store.conversation(1, thread, 1)).messages.find(message => message.body === 'Did that, still stuck');
  assert.equal(arrived[0][1], reply.id);
  assert.ok(!reply.historical);
  assert.equal(notificationsFor(db, reply.id), 1);
});

test('Turning the reply sync on again during a check starts a check with the new token', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    const tokens = [];
    const sync = openIntercomReplySync(db, run => run(), {
      secretKey: randomBytes(32),
      accounts: { workspaceFor: id => ({ id, role: 'owner' }) },
      intercomImport: {
        replySyncSource: async () => ({ sourceKey: 'api:app', sourceLabel: 'App' }),
        syncReplies: async (_workspace, _actor, { token, from, signal }) => {
          tokens.push(token);
          if (token === 'old-token') {
            await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))));
          }
          return { before: from + 60, nextStart: from, failed: [], succeeded: [], gone: [], replies: 0,
            conversationsWithReplies: 0, messages: 0, conversationsCreated: 0, attachments: 0 };
        },
      },
      arrived: () => {},
      log: {},
    });
    const since = Math.floor(Date.now() / 1000) - 600;
    await sync.enable({ id: 1 }, 1, { token: 'old-token', since });
    assert.equal((await sync.status(1)).running, true);
    await sync.enable({ id: 1 }, 1, { token: 'new-token', since });
    for (let i = 0; i < 20 && (tokens.length < 2 || (await sync.status(1)).running); i++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.deepEqual(tokens, ['old-token', 'new-token']);
    const status = await sync.status(1);
    assert.equal(status.running, false);
    assert.equal(status.lastError, null);
    assert.ok(status.lastSuccessAt);
  } finally {
    db.close();
  }
});

test('Imported conversations that started as an email in Intercom switch to email conversations', async t => {
  const intercom = await fakeIntercom(t);
  const { now } = intercom;
  // Conversation 300 started in the Messenger; 100, 200 and 400 started as an email.
  intercom.conversations.set('300', intercom.conversation('300', [], {
    source: { id: 'source-300', type: 'conversation', body: 'Hi from the Messenger', author: { type: 'user', id: 'c1' } },
  }));
  intercom.conversations.set('400', intercom.conversation('400', []));
  intercom.searchPageSize = 1;
  const { store, db, workspace } = await openTestStore(t, intercom, { delivery: { emailMode: 'demo', from: 'support@example.test' } });

  await assert.rejects(() => store.intercomReplySync.switchEmailConversations(workspace, 1), /Turn on bringing in replies first/);
  // Imported while the workspace had no address to reply from, so they all came in as chats.
  store.messengerFallback.setMailboxReader(() => null);
  await importOnce(store, workspace);
  store.messengerFallback.setMailboxReader(() => 'support@example.test');
  const [email, answered, chat, continued] = ['100', '200', '300', '400'].map(id => threadFor(store, id, db));
  const channel = id => db.prepare('SELECT channel FROM conversations WHERE id = ?').get(id).channel;
  assert.deepEqual([email, answered, chat, continued].map(channel), ['chat', 'chat', 'chat', 'chat']);
  // A teammate answered 200 here while it was a chat; the customer never opened the Messenger.
  await store.addReply(1, answered, 1, 'agent', 'Your 48-pack ships Tuesday.', 'chat-reply');
  // The customer went on with 400 in the PlentyChat Messenger, so it stays a chat.
  await store.addReply(1, continued, 1, 'customer', 'Following up here in the app.');

  await store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: now - 86_400 });
  await store.intercomReplySync.idle();

  await store.intercomReplySync.switchEmailConversations(workspace, 1, { dryRun: true });
  const preview = await store.intercomReplySync.switched(1);
  assert.equal(preview.error, undefined);
  assert.equal(preview.total, 3);
  assert.equal(preview.checked, 3);
  assert.equal(preview.switched, 2);
  assert.equal(preview.inMessenger, 1);
  assert.equal(preview.unseenReplies, 1);
  assert.deepEqual([email, answered, chat, continued].map(channel), ['chat', 'chat', 'chat', 'chat'], 'a dry run changes nothing');

  const started = await store.intercomReplySync.switchEmailConversations(workspace, 1);
  assert.equal(started.emailSwitch.running, true);
  const result = await store.intercomReplySync.switched(1);
  assert.equal(result.error, undefined);
  assert.equal(result.switched, 2);
  assert.equal(result.notImported, 0);
  assert.deepEqual(result.unseen, [{ id: answered, subject: 'Breakfast blend' }]);
  assert.deepEqual([email, answered, chat, continued].map(channel), ['email', 'email', 'chat', 'chat']);
  assert.deepEqual({ ...db.prepare('SELECT address, mailbox FROM email_threads WHERE conversation_id = ?').get(email) },
    { address: 'louie@example.test', mailbox: 'support@example.test' });
  assert.equal((await store.intercomReplySync.status(1)).emailSwitch.switched, 2);
  assert.ok(db.prepare(`SELECT 1 FROM workspace_teammate_audit WHERE action = 'Switched Intercom email conversations to email'`).get());

  // A teammate's reply now goes to the customer's inbox.
  await store.addReply(1, email, 1, 'agent', 'It ships Tuesday.', 'email-reply');
  const queued = db.prepare(`SELECT e.address, e.state FROM email_items e JOIN messages m ON m.id = e.message_id
    WHERE m.conversation_id = ? AND m.body = 'It ships Tuesday.'`).get(email);
  assert.deepEqual({ ...queued }, { address: 'louie@example.test', state: 'queued' });

  // Running it again finds them already on email.
  await store.intercomReplySync.switchEmailConversations(workspace, 1);
  const again = await store.intercomReplySync.switched(1);
  assert.equal(again.switched, 0);
  assert.equal(again.alreadyEmail, 2);
  assert.equal(again.incomplete, false);
});

test('Conversations that started as an email in Intercom come in as email conversations', async t => {
  const intercom = await fakeIntercom(t);
  const { now } = intercom;
  intercom.conversations.set('300', intercom.conversation('300', [], {
    source: { id: 'source-300', type: 'conversation', body: 'Hi from the Messenger', author: { type: 'user', id: 'c1' } },
  }));
  const { store, db, workspace } = await openTestStore(t, intercom, { delivery: { emailMode: 'demo', from: 'support@example.test' } });
  const channel = id => db.prepare('SELECT channel FROM conversations WHERE id = ?').get(id).channel;
  const thread = id => ({ ...db.prepare('SELECT address, mailbox FROM email_threads WHERE conversation_id = ?').get(id) });

  await importOnce(store, workspace);
  const [email, chat] = ['100', '300'].map(id => threadFor(store, id, db));
  assert.equal(channel(email), 'email');
  assert.deepEqual(thread(email), { address: 'louie@example.test', mailbox: 'support@example.test' });
  assert.equal(channel(chat), 'chat', 'a conversation started in the Messenger stays a chat');
  assert.equal(db.prepare('SELECT 1 FROM email_threads WHERE conversation_id = ?').get(chat), undefined);

  // One the reply sync brings in later starts as an email conversation too, and the team's reply goes to the inbox.
  await store.intercomReplySync.enable(workspace, 1, { token: 'intercom-token', since: now - 86_400 });
  await store.intercomReplySync.idle();
  intercom.conversations.set('500', intercom.conversation('500', [], {
    state: 'open', created_at: now - 50, updated_at: now - 50,
    source: { id: 'source-500', type: 'email', subject: 'Grind size', body: 'Can I change my grind?', author: { type: 'user', id: 'c1' } },
  }));
  await store.intercomReplySync.run(1);
  const live = threadFor(store, '500', db);
  assert.equal(channel(live), 'email');
  assert.deepEqual(thread(live), { address: 'louie@example.test', mailbox: 'support@example.test' });
  await store.addReply(1, live, 1, 'agent', 'Yes, any time before it ships.', 'email-reply');
  const queued = db.prepare(`SELECT e.address FROM email_items e JOIN messages m ON m.id = e.message_id
    WHERE m.conversation_id = ? AND m.body = 'Yes, any time before it ships.'`).get(live);
  assert.equal(queued?.address, 'louie@example.test');

  // Without an address to reply from, it comes in as a chat, which the switch can change later.
  store.messengerFallback.setMailboxReader(() => null);
  intercom.conversations.set('600', intercom.conversation('600', [], {
    state: 'open', created_at: now - 40, updated_at: now - 40,
    source: { id: 'source-600', type: 'email', subject: 'Refund', body: 'Where is my refund?', author: { type: 'user', id: 'c1' } },
  }));
  await store.intercomReplySync.run(1);
  assert.equal(channel(threadFor(store, '600', db)), 'chat');
});
