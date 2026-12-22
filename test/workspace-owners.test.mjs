import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('ADM-005 nominates a teammate to service notices and preserves workspace membership roles', async () => {
  const { accounts, workspaceOwners } = await openStore(':memory:', { username: 'stacy', name: 'Stacy', passwordHash: 'test-hash' }, false, {});
  const owner = 1;
  const workspace = 1;
  const { token } = await accounts.invite(workspace, 'andi@example.com', 'Andi');
  const { user: teammate } = await accounts.acceptInvitation(token, null, 'test-hash');

  assert.deepEqual(((await workspaceOwners.read(workspace)).owners).map(row => row.name), ['Stacy']);
  await assert.rejects(() => workspaceOwners.revoke(workspace, owner), /Nominate another/);
  const listed = await workspaceOwners.nominate(workspace, { userId: teammate.id, email: 'andi@example.test' });
  assert.deepEqual(listed.owners.map(row => row.name), ['Stacy', 'Andi']);
  assert.equal(listed.owners[1].email, 'andi@example.test');
  assert.ok(Number.isFinite(Date.parse(listed.owners[1].nominatedAt)));
  assert.equal((await accounts.workspaceFor(workspace, teammate.id)).role, 'member');
  await assert.rejects(() => workspaceOwners.nominate(workspace, { userId: teammate.id }), /already a workspace owner/);
  assert.equal((await workspaceOwners.edit(workspace, teammate.id, { email: 'notice@example.test' })).owners[1].email, 'notice@example.test');

  const other = await accounts.createWorkspace('Other Support', owner);
  assert.deepEqual(((await workspaceOwners.read(other.id)).owners).map(row => row.name), ['Stacy']);
  await assert.rejects(() => workspaceOwners.nominate(other.id, { userId: teammate.id }), /in this workspace/);
  await assert.rejects(() => workspaceOwners.edit(other.id, teammate.id, { email: 'notice@example.test' }), /not found/);
  assert.deepEqual((await workspaceOwners.revoke(workspace, owner)).owners.map(row => row.name), ['Andi']);
  assert.equal((await accounts.workspaceFor(workspace, owner)).role, 'owner');
  await assert.rejects(() => workspaceOwners.revoke(workspace, teammate.id), /Nominate another/);
});
