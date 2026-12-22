import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('INB-046 desktop preferences deliver assigned activity and suppress team activity independently', async () => {
  const desk = await openStore(':memory:', { username: 'owner', name: 'Owner', passwordHash: 'test-hash' }, false, {});
  const workspace = 1, owner = 1;
  const { token } = await desk.accounts.invite(workspace, 'agent@example.com', 'Agent');
  const agent = (await desk.accounts.acceptInvitation(token, null, 'test-hash')).user.id;
  const notifications = desk.inboxNotifications;
  const teamId = (await desk.inboxTeams.save(workspace, null, { name: 'Billing', members: [owner, agent] })).id;
  const start = name => desk.startChat(workspace, { name, email: name.toLowerCase() + '@example.test', message: 'I have a question.' });
  const assigned = await start('Robin');
  const teamOnly = await start('Morgan');
  await desk.changeConversation(workspace, teamOnly.conversation.id, agent, { teamId });

  let { cursor } = await notifications.save(workspace, owner, { assigned: true, team: false });
  await desk.changeConversation(workspace, assigned.conversation.id, agent, { assignee: owner, teamId });
  await desk.replyInWidget(workspace, assigned.token, 'One more detail.');
  await desk.replyInWidget(workspace, teamOnly.token, 'More information for the team.');

  const first = await notifications.pending(workspace, owner, cursor);
  assert.deepEqual(first.events.map(({ conversationId, category }) => [conversationId, category]), [[assigned.conversation.id, 'assigned']]);
  assert.deepEqual((await notifications.pending(workspace, owner, first.cursor)).events, []);
  assert.deepEqual((await notifications.pending(workspace, agent, cursor)).events, []);

  cursor = (await notifications.save(workspace, owner, { team: true })).cursor;
  await desk.replyInWidget(workspace, teamOnly.token, 'Following up again.');
  assert.deepEqual((await notifications.pending(workspace, owner, cursor)).events.map(event => event.category), ['team']);

  cursor = (await notifications.save(workspace, owner, { assigned: false, team: false, following: true, mentions: true })).cursor;
  await desk.setFollowing(workspace, assigned.conversation.id, owner, true);
  await desk.replyInWidget(workspace, assigned.token, 'A followed customer reply.');
  await desk.addReply(workspace, teamOnly.conversation.id, agent, 'note', 'Could @owner review this?');
  const second = await notifications.pending(workspace, owner, cursor);
  assert.deepEqual(second.events.map(({ conversationId, category }) => [conversationId, category]), [
    [assigned.conversation.id, 'following'],
    [teamOnly.conversation.id, 'mentions'],
  ]);
  await desk.changeConversation(workspace, teamOnly.conversation.id, owner, { unread: 0 });
  assert.deepEqual((await notifications.pending(workspace, owner, cursor)).events.map(event => event.category), ['following']);

  const other = await desk.accounts.createWorkspace('Other Support', owner);
  assert.equal((await notifications.snapshot(other.id, owner)).preferences.following, false);
  await assert.rejects(() => notifications.save(workspace, owner, { team: 'false' }), /valid desktop notification/);
});
