// The contact filter's event names (contactSearch.catalog): each name once, in order, only the workspace's own.
// They're read by jumping from name to name in the index, on SQLite and on Postgres (npm run test:postgres).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('the contact filter lists each event name once, sorted, for its own workspace only', async t => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  t.after(() => store.close?.());
  const workspace = await store.accounts.workspaceFor(1, 1);
  assert.deepEqual((await store.contactSearch.catalog(workspace, 1)).events, []);
  const contact = async name => (await store.startChat(1, { name, email: `${name.toLowerCase()}@example.test`, message: 'Hello',
    visitorToken: randomUUID().replace(/-/g, '') + '0123456789a', newConversation: true })).conversation.contactId;
  const [a, b] = [await contact('Ash'), await contact('Birch')];
  let second = 1;
  const record = (who, name) => store.events.record(1, who, 'server', { name, occurredAt: 1_797_000_000 + second++, metadata: '{}' });
  for (const [who, name] of [[a, 'signed-up'], [b, 'Activated'], [a, 'order-placed'], [b, 'order-placed'], [a, 'signed-up'],
    [b, 'zeta'], [a, 'Activated']]) await record(who, name);
  assert.deepEqual((await store.contactSearch.catalog(workspace, 1)).events, ['Activated', 'order-placed', 'signed-up', 'zeta']);
});
