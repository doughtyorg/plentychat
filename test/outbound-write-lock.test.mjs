import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

// On Postgres a write transaction holds the database's write lock, which every web process's writes wait for. The
// background delivery reads ongoing campaigns' audiences before its transaction and checks them again inside it.
test('ongoing campaign audiences are read outside the delivery transaction, and a paused campaign gets nobody', async () => {
  const store = await openStore(':memory:', { username: 'owner' }, false, { emailMode: 'demo', from: 'desk@example.test' });
  const owner = await store.accounts.workspaceFor(1, 1);
  const person = name => store.contacts.createContact(1, { name, email: `${name}@example.test`, externalId: name,
    metadata: { role: 'User' } });
  await person('first');
  const now = Date.now();
  const save = async caption => (await store.outbound.save(owner, 1, undefined, {
    name: caption, body: caption, subject: caption, channel: 'in-app', segmentId: 'all-users', runtime: { mode: 'ongoing' },
  })).message;
  const ongoing = await save('Ongoing offer');
  await store.outbound.send(owner, 1, ongoing.id, { revision: ongoing.revision, eligible: 1 }, now);
  const late = await person('late');

  const audience = store.contactSearch.segmentAudience;
  const inside = [];
  let pauseDuringRead = null;
  store.contactSearch.segmentAudience = async (...args) => {
    inside.push(store.inWriteTransaction());
    const rows = await audience(...args);
    if (pauseDuringRead) await pauseDuringRead();
    return rows;
  };
  await store.outbound.deliverInApp(now + 4000);
  assert.ok(inside.length > 0);
  assert.deepEqual(inside.filter(Boolean), []);
  assert.ok((await store.list(1, 1)).some(row => row.subject === ongoing.name && row.contactId === late));

  // A campaign paused after its audience was read, before the transaction, queues nobody.
  const paused = await save('Paused offer');
  await store.outbound.send(owner, 1, paused.id, { revision: paused.revision, eligible: 2 }, now + 5000);
  const later = await person('later');
  pauseDuringRead = async () => {
    pauseDuringRead = null;
    await store.outboundLibrary.change(owner, 1, { ids: [paused.id], action: 'pause' }, now + 6000);
  };
  await store.outbound.deliverInApp(now + 8000);
  assert.ok(!(await store.list(1, 1)).some(row => row.subject === paused.name && row.contactId === later));
  store.contactSearch.segmentAudience = audience;
});
