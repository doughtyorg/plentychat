import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { mapInOrder } from '../in-order.mjs';

const words = (q, extra = {}) => ({ q, assignee: '', priority: '', status: '', from: '', to: '', ...extra });
const sorted = ids => [...ids].sort((a, b) => a - b);

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function chat(store, name, message) {
  return (await store.startChat(1, { name, email: `${name.split(' ')[0].toLowerCase()}@example.test`, message,
    visitorToken: randomUUID().replace(/-/g, '') + '0123456789a', newConversation: true })).conversation.id;
}

async function fileStore(t) {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-inbox-search-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'support.sqlite');
  const store = await openStore(filename, { username: 'owner', name: 'Owner' }, false);
  t.after(() => store.stopReads());
  return { store, filename };
}

test('a word search runs in a read process, and refreshes nobody asked for reuse its matches for 30 s', async t => {
  const { store } = await fileStore(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  assert.equal(store.reads.pooled, true);
  const first = await chat(store, 'River Bell', 'Refund for my order');
  await chat(store, 'Sky Park', 'Where is my package?');

  assert.deepEqual(await store.searchInbox(1, words('REFUND')), [first]);
  assert.equal(store.reads.stats().completed, 1);

  // A live update's refresh gets the same matches without reading every message again.
  const second = await chat(store, 'Lee Moss', 'A refund please');
  assert.deepEqual(await store.searchInbox(1, words('refund'), { background: true }), [first]);
  assert.equal(store.reads.stats().completed, 1);
  // A search someone made always runs, and refreshes reuse that newer answer.
  assert.deepEqual(sorted(await store.searchInbox(1, words('refund'))), sorted([first, second]));
  assert.equal(store.reads.stats().completed, 2);
  const third = await chat(store, 'Ada Fox', 'Refund status?');
  now += 29_999;
  assert.deepEqual(sorted(await store.searchInbox(1, words('refund'), { background: true })), sorted([first, second]));
  // After 30 s, a refresh reads again.
  now += 1;
  assert.deepEqual(sorted(await store.searchInbox(1, words('refund'), { background: true })), sorted([first, second, third]));
  assert.equal(store.reads.stats().completed, 3);

  // The other filters are part of the search: a different one isn't answered with these matches.
  await store.changeConversation(1, second, 1, { status: 'resolved' });
  assert.deepEqual(sorted(await store.searchInbox(1, words('refund', { status: 'open' }), { background: true })), sorted([first, third]));
  assert.equal(store.reads.stats().completed, 4);

  // Filters without words are quick, so they stay on the server's own connection and are never reused.
  assert.deepEqual(await store.searchInbox(1, words('', { status: 'resolved' }), { background: true }), [second]);
  await store.changeConversation(1, first, 1, { status: 'resolved' });
  assert.deepEqual(sorted(await store.searchInbox(1, words('', { status: 'resolved' }), { background: true })), sorted([first, second]));
  assert.equal(store.reads.stats().completed, 4);
});

test('a word search reads a few conversations at a time, all within one time limit', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-inbox-search-batches-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = await openStore(join(directory, 'support.sqlite'), { username: 'owner', name: 'Owner' }, false,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    { processes: 1, timeLimitMs: 5_000, searchBatch: 2 });
  t.after(() => store.stopReads());
  const ids = (await mapInOrder(['Refund one', 'Package', 'Refund two', 'Refund three', 'Hello'], async (message, index) =>
    await chat(store, `Person${index} Test`, message)));
  const original = store.reads.all.bind(store.reads);
  const reads = t.mock.method(store.reads, 'all');
  assert.deepEqual(sorted(await store.searchInbox(1, words('refund'))), sorted([await ids[0], await ids[2], await ids[3]]));
  assert.equal(reads.mock.callCount(), 3);
  assert.deepEqual(reads.mock.calls.map(call => [call.arguments[1][0].low, call.arguments[1][0].high]),
    [[await ids[0], ids[0] + 1], [ids[0] + 2, ids[0] + 3], [ids[0] + 4, ids[0] + 4]]);
  // Another workspace's conversations aren't read.
  assert.deepEqual(await store.searchInbox(2, words('refund')), []);
  assert.equal(reads.mock.callCount(), 3);

  // The time limit covers every batch: once it has passed, the next batch isn't started.
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  reads.mock.mockImplementationOnce(async (...args) => {
    now += 5_000;
    return original(...args);
  }, 3);
  const warn = t.mock.method(console, 'warn', () => {});
  await assert.rejects(store.searchInbox(1, words('package')), { status: 503, message: /took longer than 5 seconds/ });
  assert.equal(reads.mock.callCount(), 4);
  assert.match(warn.mock.calls[0].arguments[0], /inbox search in workspace 1 was stopped after 5s/);
});

test('a search the read process stopped is refused to refreshes nobody asked for, for 30 s', async t => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  const id = await chat(store, 'River Bell', 'Refund for my order');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let fail = true;
  const original = store.reads.all;
  const calls = t.mock.method(store.reads, 'all', (...args) => fail
    ? Promise.reject(Object.assign(new Error('This took longer than 30 seconds, so PlentyChat stopped it.'), { status: 503 }))
    : original(...args));

  await assert.rejects(store.searchInbox(1, words('refund')), { status: 503, message: /took longer/ });
  assert.equal(calls.mock.callCount(), 1);
  await assert.rejects(store.searchInbox(1, words('refund'), { background: true }), { status: 503 });
  assert.equal(calls.mock.callCount(), 1);
  // Someone searching again tries again.
  fail = false;
  assert.deepEqual(await store.searchInbox(1, words('refund')), [id]);
  assert.equal(calls.mock.callCount(), 2);

  fail = true;
  await assert.rejects(store.searchInbox(1, words('order')), { status: 503 });
  now += 30_000;
  fail = false;
  assert.deepEqual(await store.searchInbox(1, words('order'), { background: true }), [id]);
  assert.equal(calls.mock.callCount(), 4);

  // A search nobody waits for any more (a closed request) isn't remembered.
  const closed = Object.assign(new Error('The request was closed.'), { status: 499 });
  calls.mock.mockImplementationOnce(() => Promise.reject(closed));
  await assert.rejects(store.searchInbox(1, words('river')), closed);
  assert.deepEqual(await store.searchInbox(1, words('river'), { background: true }), [id]);
  assert.equal(calls.mock.callCount(), 6);
});

test('a refresh or later page waits for the same search still running instead of starting another', async t => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  const id = await chat(store, 'River Bell', 'Refund for my order');
  const original = store.reads.all.bind(store.reads);
  let release;
  const calls = t.mock.method(store.reads, 'all', async (...args) => {
    await new Promise(resolve => { release = resolve; });
    return original(...args);
  });
  const typed = store.searchInbox(1, words('refund'));
  await new Promise(resolve => setImmediate(resolve));
  const refreshed = store.searchInbox(1, words('refund'), { background: true });
  const paged = store.searchInbox(1, words('refund'), { reuse: true });
  release();
  assert.deepEqual(await Promise.all([typed, refreshed, paged]), [[id], [id], [id]]);
  assert.equal(calls.mock.callCount(), 1);

  // If the running one's request is closed, a refresh waiting on it runs the search itself.
  const closed = Object.assign(new Error('The request was closed.'), { status: 499 });
  calls.mock.mockImplementation(original);
  calls.mock.mockImplementationOnce(() => new Promise((resolve, reject) => { release = () => reject(closed); }));
  const abandoned = store.searchInbox(1, words('order'));
  await new Promise(resolve => setImmediate(resolve));
  const waiting = store.searchInbox(1, words('order'), { background: true });
  release();
  await assert.rejects(abandoned, closed);
  assert.deepEqual(await waiting, [id]);
  assert.equal(calls.mock.callCount(), 3);

  // A search that runs past the reuse window is still shared, and its time-out is remembered.
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const stopped = Object.assign(new Error('This took longer than 30 seconds, so PlentyChat stopped it.'), { status: 503 });
  calls.mock.mockImplementationOnce(() => new Promise((resolve, reject) => { release = () => reject(stopped); }));
  const slow = store.searchInbox(1, words('bell'));
  await new Promise(resolve => setImmediate(resolve));
  now += 31_000;
  const late = store.searchInbox(1, words('bell'), { background: true });
  release();
  await assert.rejects(slow, stopped);
  await assert.rejects(late, stopped);
  await assert.rejects(store.searchInbox(1, words('bell'), { background: true }), stopped);
  assert.equal(calls.mock.callCount(), 4);
});

test('the inbox searches words through a read process and marks refreshes nobody asked for', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-inbox-search-http-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'support.sqlite');
  const seeded = await openStore(filename, { username: 'owner', name: 'Owner' }, false);
  const refund = await chat(seeded, 'River Bell', 'Refund for my order');
  await chat(seeded, 'Sky Park', 'Where is my package?');
  seeded.stopReads();

  const password = 'test-password-long-enough-1234';
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: filename, SUPPORT_USER: 'owner', SUPPORT_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = once(child, 'exit');
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await done;
    }
  });
  const base = await new Promise((resolve, reject) => {
    child.stdout.on('data', data => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (match) resolve(match[0]);
    });
    done.then(() => reject(new Error(stderr || 'Server exited early.')));
  });
  const login = await fetch(`${base}/api/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ username: 'owner', password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  const inbox = async query => {
    const response = await fetch(`${base}/api/workspaces/1/inbox?paged=1&queue=all&tab=open&sort=newest&limit=50&${query}`,
      { headers: { Cookie: cookie } });
    assert.equal(response.status, 200);
    return response.json();
  };

  const searched = await inbox('q=refund');
  assert.deepEqual(searched.matches, [refund]);
  assert.deepEqual(searched.conversations.map(row => row.id), [refund]);
  const refreshed = await inbox('q=refund&background=1');
  assert.deepEqual(refreshed.matches, [refund]);
  // Without a search there are no matches to reuse, background or not.
  const plain = await inbox('background=1');
  assert.equal(plain.matches, undefined);
  assert.equal(plain.conversations.length, 2);
});
