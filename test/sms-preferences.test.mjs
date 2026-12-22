import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('SMS opt-ins remain scoped to the topic, contact, unique current phone and workspace', async () => {
  const store = await openStore(':memory:', { username: 'owner' });
  const other = await store.accounts.createWorkspace('Different workspace', 1);
  const customer = (workspace, name, phone) => store.contacts.createContact(workspace, { name, email: name + '@example.test', phone });
  const first = await customer(1, 'Original', '+1 (202) 555-0101');
  await customer(other.id, 'Unrelated', '0012025550101');
  const prefs = store.smsPreferences;
  const topic = await prefs.add(1, 1, { name: 'Shipping' });
  const second = await prefs.add(1, 1, { name: 'Product' });
  const sampleTime = 1_800_000_000_000;
  const link = (await prefs.issue(1, 1, first, sampleTime)).path.split('/').at(-1);
  assert.equal((await prefs.read(link, sampleTime)).suffix, '0101');
  assert.deepEqual(await prefs.eligibility(1, topic.id), { count: 0, contacts: [] });
  await prefs.update(link, [topic.id], sampleTime);
  assert.equal((await prefs.eligibility(1, topic.id)).contacts[0].id, first);
  assert.equal((await prefs.eligibility(1, second.id)).count, 0);
  await assert.rejects(() => prefs.eligibility(other.id, topic.id), { status: 404 });
  await assert.rejects(() => prefs.read(link, sampleTime + 1_800_000), { status: 404 });
  await customer(1, 'Duplicate', '0012025550101');
  assert.equal((await prefs.eligibility(1, topic.id)).count, 0);
  await assert.rejects(() => prefs.update(link, [second.id], sampleTime), { status: 404 });
});
