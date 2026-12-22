import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('Conversation details list the customer’s other conversations, latest activity first', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const visitor = { name: 'Riley Park', email: 'riley@example.test' };
  const first = await store.startChat(1, { ...visitor, message: 'Where is my first order?' });
  const again = message => store.startChat(1, { ...visitor, message, guestToken: first.token, newConversation: true });
  await delay(5);
  const second = await again('Can I change my address?');
  await delay(5);
  const third = await again('Billing question');
  const [a, b, c] = [first, second, third].map(started => started.conversation.id);
  const stranger = (await store.startChat(1, { name: 'Someone Else', email: 'else@example.test', message: 'Not Riley' })).conversation.id;
  const other = await store.accounts.createWorkspace('Other desk', 1);
  await store.startChat(other.id, { ...visitor, message: 'Same person, other workspace' });
  await delay(5);
  await store.changeConversation(1, b, 1, { status: 'resolved' });
  await delay(5);
  await store.addReply(1, a, 1, 'agent', 'It shipped yesterday.');

  const fromThird = (await store.conversation(1, c, 1)).previousConversations;
  assert.equal(fromThird.total, 2);
  assert.equal(fromThird.hasMore, false);
  assert.deepEqual(fromThird.items.map(item => item.id), [a, b]);
  assert.deepEqual(Object.keys(fromThird.items[0]).sort(), ['channel', 'id', 'preview', 'status', 'subject', 'updatedAt']);
  assert.deepEqual([fromThird.items[0].status, fromThird.items[0].channel, fromThird.items[0].preview], ['open', 'chat', 'It shipped yesterday.']);
  assert.equal(fromThird.items[1].status, 'resolved');
  assert.equal(fromThird.items[1].subject, (await store.conversation(1, b, 1)).subject);

  // Closing a conversation is not new activity, so b stays behind c; the reply moved a ahead of both.
  assert.deepEqual((await store.conversation(1, a, 1)).previousConversations.items.map(item => item.id), [c, b]);
  assert.deepEqual((await store.conversation(1, stranger, 1)).previousConversations, { total: 0, items: [], hasMore: false });

  assert.deepEqual((await store.previousConversations(1, c, { offset: 0, limit: 1 })).hasMore, true);
  const page = await store.previousConversations(1, c, { offset: 1, limit: 1 });
  assert.deepEqual([page.total, (page.items).map(item => item.id), page.hasMore], [2, [b], false]);
  assert.deepEqual(await store.previousConversations(1, c, { offset: 5, limit: 20 }), { total: 2, items: [], hasMore: false });
  assert.equal(await store.previousConversations(1, 999_999), null);
  assert.equal(await store.previousConversations(other.id, c), null);
});

test('Inbox pages through a customer’s previous conversations', { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-previous-conversations-'));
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
  async function request(path, { method = 'GET', payload, status = 200, authorization = owner } = {}) {
    const headers = { Origin: base };
    if (authorization) headers.Authorization = authorization;
    if (payload) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: payload && JSON.stringify(payload) });
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    return body;
  }

  const visitor = { name: 'Jordan Lee', email: 'jordan@example.test' };
  const { token } = await request('/api/widget/start', { method: 'POST', authorization: '', status: 201,
    payload: { ...visitor, message: 'Conversation 1' } });
  for (let n = 2; n <= 24; n += 1) {
    await request('/api/widget/start', { method: 'POST', authorization: `Bearer ${token}`, status: 201,
      payload: { ...visitor, message: `Conversation ${n}`, new_conversation: true } });
  }
  const { conversations } = await request(`${inbox}?limit=100`);
  const ids = conversations.filter(row => row.name === visitor.name).map(row => row.id).sort((x, y) => y - x);
  assert.equal(ids.length, 24);
  const [latest, ...older] = ids;

  const thread = await request(`${inbox}/${latest}`);
  assert.equal(thread.previousConversations.total, 23);
  assert.equal(thread.previousConversations.hasMore, true);
  assert.deepEqual(thread.previousConversations.items.map(item => item.id), older.slice(0, 5));

  const next = await request(`${inbox}/${latest}/previous-conversations?offset=5`);
  assert.deepEqual([next.total, next.hasMore], [23, false]);
  assert.deepEqual(next.items.map(item => item.id), older.slice(5));
  const firstPage = await request(`${inbox}/${latest}/previous-conversations`);
  assert.deepEqual([firstPage.items.length, firstPage.hasMore], [20, true]);

  await request(`${inbox}/${latest}/previous-conversations?offset=-1`, { status: 400 });
  await request(`${inbox}/${latest}/previous-conversations?offset=abc`, { status: 400 });
  await request(`${inbox}/999999/previous-conversations`, { status: 404 });
  await request(`${inbox}/${latest}/previous-conversations`, { method: 'POST', payload: {}, status: 405 });
  await request(`${inbox}/${latest}/previous-conversations`, { authorization: '', status: 401 });
});
