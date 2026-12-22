import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

// Every Messenger page load asks for its config. On Postgres a write transaction holds the database's write lock, which
// every process's writes wait for, so the config's reads begin none once the workspace's agent exists.
test('the Messenger config begins no write transaction once the AI agent exists', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const workspace = await store.accounts.workspaceById(1);
  const first = await store.aiAgents.getAgent(workspace.id);
  const before = store.writeTransactions();
  assert.equal((await store.aiAgents.getAgent(workspace.id)).id, first.id);
  await store.messengerBrands.select(workspace, 'https://shop.example.test');
  await store.officeHours.expectation(workspace.id, 0);
  await store.aiAgents.liveConfig(workspace.id);
  await store.widgetHelpPolicy.enforced(workspace.id);
  await store.userAvatars.widgetTeamAvatars(workspace);
  await store.messengerBranding.showPoweredBy(workspace.id);
  assert.equal(store.writeTransactions() - before, 0);
});
