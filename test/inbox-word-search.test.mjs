// Inbox word search finds the same conversations on SQLite and on Postgres (npm run test:postgres), where it reads
// messages.search_text through a trigram index instead of normalizing every message (store.mjs, searchInbox).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const words = q => ({ q, assignee: '', priority: '', status: '', from: '', to: '' });
const sorted = ids => [...ids].sort((a, b) => a - b);

test('a word search matches message text as inbox_lower compares it, with LIKE characters taken literally', async t => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  t.after(() => store.close?.());
  const chat = async (name, message) => (await store.startChat(1, { name, email: `${name.split(' ')[0].toLowerCase()}@example.test`,
    message, visitorToken: randomUUID().replace(/-/g, '') + '0123456789a', newConversation: true })).conversation.id;
  const wide = await chat('River Bell', 'ＲＥＦＵＮＤ for my order, please');
  const percent = await chat('Sky Park', 'Is the 100%_off code still valid?');
  const plain = await chat('Lee Moss', 'One hundred off, under 100 percent');
  const slash = await chat('Ada Fox', 'The path was C:\\orders\\new');
  const search = async q => sorted(await store.searchInbox(1, words(q)));

  // NFKC and case: full-width letters in a message match the plain word.
  assert.deepEqual(await search('refund'), [wide]);
  assert.deepEqual(await search('Refund ORDER'), [wide]);
  // % and _ are text, not patterns.
  assert.deepEqual(await search('0%_o'), [percent]);
  assert.deepEqual(await search('%'), [percent]);
  assert.deepEqual(await search('_'), [percent]);
  assert.deepEqual(await search('100 off'), sorted([percent, plain]));
  assert.deepEqual(await search('c:\\orders'), [slash]);
  // Every word must match somewhere: a contact's name, email, the conversation's id, or a message.
  assert.deepEqual(await search('bell refund'), [wide]);
  assert.deepEqual(await search('bell percent'), []);
  assert.deepEqual(await search('sky@example'), [percent]);
  assert.deepEqual(await search(String(plain)), [plain]);
  assert.deepEqual(await search('nothing-like-this'), []);
  // A contact's store (company), through its own index on Postgres; NFKC there too.
  const { contactId } = (await store.listPage(1, 1, { matches: [plain] })).conversations[0];
  await store.contacts.saveProfile(1, contactId, { store: 'Ｎｏｒｔｈ Coffee' }, {}, {});
  assert.deepEqual(await search('north'), [plain]);
  assert.deepEqual(await search('north 100'), [plain]);
  // The page and its counts for a search's matches.
  const page = await store.listPage(1, 1, { matches: [percent, plain] });
  assert.deepEqual(sorted(page.conversations.map(row => row.id)), sorted([percent, plain]));
  assert.equal(page.counts.tabs.open, 2);
});

test('on Postgres a read with a time limit runs under statement_timeout, and a cancelled one answers 503', async () => {
  const { mainThreadReads } = await import('../read-pool.mjs');
  const seen = [];
  let cancel = false;
  const db = {
    dialect: 'postgres',
    snapshot: read => read(),
    exec: async sql => { seen.push(sql); },
    all: async sql => {
      seen.push(sql);
      if (cancel) throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
      return [{ id: 1 }];
    },
  };
  const reads = mainThreadReads(db);
  assert.deepEqual(await reads.all('SELECT 1', [], { limitMs: 29_500.2 }), [{ id: 1 }]);
  assert.deepEqual(seen, ['SET LOCAL statement_timeout = 29501', 'SELECT 1', 'SET LOCAL statement_timeout TO DEFAULT']);
  // A limit already used up still applies (1 ms).
  seen.length = 0;
  await reads.all('SELECT 1', [], { limitMs: 0 });
  assert.equal(seen[0], 'SET LOCAL statement_timeout = 1');
  cancel = true;
  const warnings = [];
  const warn = console.warn;
  console.warn = message => warnings.push(message);
  try {
    await assert.rejects(reads.all('SELECT 1', [], { limitMs: 30_000 }), { status: 503, message: /took longer than 30 seconds/ });
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(warnings, ['A read query was stopped after 30s: SELECT 1']);
  // Without a limit, or on SQLite, it's the plain read.
  seen.length = 0;
  cancel = false;
  await reads.all('SELECT 2');
  assert.deepEqual(seen, ['SELECT 2']);
});
