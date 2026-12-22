// The contact list's typed search (contact_contains): a contact matches when its name, email, company, phone or user
// ID contains the text, ignoring case as JavaScript's toLowerCase does. Runs on SQLite and on Postgres (npm run
// test:postgres), where it's a plain SQL expression rather than a PL/pgSQL call for every contact.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('a typed contact search finds contacts by any of their five fields, ignoring case', async t => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  t.after(() => store.close?.());
  const workspace = await store.accounts.workspaceFor(1, 1);
  const add = details => store.contacts.createContact(1, details);
  const zoe = await add({ name: 'Zoë Quinn', email: 'ZQ@Example.test' });
  const gmbh = await add({ name: 'Ada Lovelace', store: 'Ünïcode GmbH' });
  const phone = await add({ name: 'Grace Hopper', phone: '+1 (555) 010-4242' });
  const user = await add({ name: 'Alan Turing', externalId: 'USER-42' });
  const istanbul = await add({ name: 'İstanbul Office', email: '' });
  const archived = await add({ name: 'Zoë Archived' });
  await store.contactLifecycle.bulk(1, () => [archived], true,
    (await store.contactLifecycle.bulk(1, () => [archived], true)).revision);
  const found = async (query, payload = {}) => (await store.contactSearch.searchPage(workspace, 1,
    { query, columns: ['contact:email', 'contact:lastSeenAt'], ...payload }, store.reads)).contacts.map(contact => contact.id).sort();

  assert.deepEqual(await found('ZOË'), [zoe]);
  assert.deepEqual(await found('  example.TEST '), [zoe]);
  assert.deepEqual(await found('ünïCODE'), [gmbh]);
  assert.deepEqual(await found('010-42'), [phone]);
  assert.deepEqual(await found('user-4'), [user]);
  assert.deepEqual(await found('42'), [phone, user].sort());
  // JavaScript lowercases İ to i and a combining dot, and so does Postgres's pg_unicode_fast.
  assert.deepEqual(await found('i̇stanbul'), [istanbul]);
  assert.deepEqual(await found('nobody'), []);
  assert.deepEqual(await found('zoë', { archived: true }), [archived]);
  const { total, workspaceTotal } = await store.contactSearch.searchPage(workspace, 1, { query: 'AN' }, store.reads);
  assert.deepEqual({ total, workspaceTotal }, { total: 2, workspaceTotal: 5 });
});
