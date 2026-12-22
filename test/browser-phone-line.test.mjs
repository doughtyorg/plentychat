import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createMessengerCalls } from '../messenger-calls.mjs';
import { openStore } from '../store.mjs';

test('browser line menu stores a scoped conversation and only offers it to eligible teammates in order', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'First Agent' });
  const next = await store.accounts.createProvisionedUser('second-agent', 'Second Agent', null);
  await store.accounts.setProvisionedMembership(1, next, 'member', 'full', 0);
  const team = await store.inboxTeams.save(1, null, { name: 'Billing', members: [1, next] });
  const data = { name: 'Billing line', greeting: 'Choose Billing.', enabled: true,
    options: [{ key: 1, team: team.id, title: 'Billing', kind: 'team' },
      { key: 2, team: team.id, title: 'Callback', kind: 'callback' }] };
  await assert.rejects(() => store.browserPhoneLine.menu(1), { status: 404 });
  await assert.rejects(() => store.browserPhoneLine.save(1, { ...data, options: [data.options[0], data.options[0]] }), { status: 400 });
  await store.browserPhoneLine.save(1, data);
  await assert.rejects(() => store.startBrowserPhoneLine(1, 7, {}), { status: 400 });
  const context = { name: 'Caller', email: 'caller@example.test', message: 'Invoice request' };
  const transfer = await store.startBrowserPhoneLine(1, 1, context);
  const scope = await store.messengerCallScope(1, transfer.thread, transfer.token);
  const visible = (await (await store.widgetSession(1, transfer.token, transfer.thread)).thread).messages;
  assert.deepEqual(visible.map(message => message.body), [context.message]);
  assert.equal(scope.team, team.id);
  const callback = await store.startBrowserPhoneLine(1, 2, context);
  assert.equal((await store.browserPhoneLine.context(1, callback.thread)).callbackState, 'pending');
  assert.equal((await store.browserPhoneLine.callbacks(1, next))[0].thread, callback.thread);

  let time = Date.now();
  const manager = createMessengerCalls(() => time, store.messengerCallOperations, undefined,
    (workspace, teamId) => store.routing.browserLineTeammates(workspace, teamId, time));
  const proof = randomUUID();
  const receiver = randomUUID();
  const address = { workspace: 1, thread: transfer.thread, ...scope };
  const room = await manager(address, 'POST', proof, { action: 'request', mode: 'voice' });
  assert.equal((await manager.lineQueue(1, 1))[0].thread, transfer.thread);
  assert.deepEqual(await manager.lineQueue(1, next), []);
  await assert.rejects(() => manager({ ...address, teammate: next }, 'POST', receiver,
    { action: 'decline_line', id: room.id }), { status: 404 });
  await manager({ ...address, teammate: 1 }, 'POST', receiver, { action: 'decline_line', id: room.id });
  assert.deepEqual(await manager.lineQueue(1, 1), []);
  assert.equal((await manager.lineQueue(1, next))[0].thread, transfer.thread);
  assert.deepEqual(await manager.lineQueue(2, next), []);
  time += 45_001;
  assert.deepEqual(await manager.lineQueue(1, next), []);
  assert.equal((await manager(address, 'GET', proof)).waiting, true);
});
