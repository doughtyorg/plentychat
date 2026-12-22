import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('INB-014 records distinct issue types on two conversations for one contact and filters each independently', async () => {
  const desk = await openStore(':memory:', { username: 'owner', name: 'Owner', passwordHash: 'test-hash' }, false, {});
  const workspace = 1, agent = 1;
  const fields = desk.conversationFields;
  const dropdown = await fields.saveDefinition(workspace, null, { label: 'Issue type', type: 'select', options: ['Billing', 'Delivery'] });
  const visitor = { name: 'Jordan', email: 'jordan@example.test' };
  const original = await desk.startChat(workspace, { ...visitor, message: 'My invoice looks wrong' });
  const another = await desk.startChat(workspace, { ...visitor, message: 'My parcel is delayed', newConversation: true, guestToken: original.token });
  assert.equal(original.conversation.contactId, another.conversation.contactId);
  assert.notEqual(original.conversation.id, another.conversation.id);

  const set = (thread, field, value) => fields.saveValue(workspace, thread.conversation.id, field.id, value);
  await set(original, dropdown, 'Billing');
  await set(another, dropdown, 'Delivery');
  const read = async thread => (await desk.conversation(workspace, thread.conversation.id, agent)).conversationFields;
  assert.equal((await read(original))[0].value, 'Billing');
  assert.equal((await read(another))[0].value, 'Delivery');
  async function search(field, value) {
    return desk.searchInbox(workspace, { q: 'Jordan', assignee: '', priority: '', status: 'open', from: '', to: '',
      fieldId: String(field.id), fieldValue: JSON.stringify(value) });
  }
  assert.deepEqual(await search(dropdown, 'Billing'), [original.conversation.id]);
  assert.deepEqual(await search(dropdown, 'Delivery'), [another.conversation.id]);

  const boolean = await fields.saveDefinition(workspace, null, { label: 'Escalated', type: 'boolean' });
  await set(original, boolean, false);
  await set(another, boolean, true);
  assert.deepEqual(await search(boolean, false), [original.conversation.id]);
  assert.deepEqual(await search(boolean, true), [another.conversation.id]);
  await assert.rejects(() => set(original, boolean, 'false'), /valid value/);
  await set(original, boolean, null);
  assert.deepEqual(await search(boolean, false), []);

  await fields.saveDefinition(workspace, dropdown.id, { archived: true });
  assert.equal((await read(original)).find(field => field.id === dropdown.id).value, 'Billing');
  assert.deepEqual(await search(dropdown, 'Delivery'), [another.conversation.id]);
  await assert.rejects(() => set(original, dropdown, 'Delivery'), /Archived/);
  assert.equal((await (await desk.widgetSession(workspace, original.token)).thread).conversationFields, undefined);
  const other = await desk.accounts.createWorkspace('Other Support', agent);
  await assert.rejects(() => fields.saveValue(other.id, original.conversation.id, dropdown.id, 'Billing'), /Conversation not found/);
  await assert.rejects(() => fields.filter(other.id, String(dropdown.id), JSON.stringify('Billing')), /from this workspace/);
});
