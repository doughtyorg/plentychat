import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('OUT-016 Messenger campaigns display each recipient owner and route each reply to its campaign team', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Workspace Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const invite = await store.accounts.invite(1, 'staff@example.com', 'Billing Teammate');
  const staff = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  await store.messengerAgentProfiles.save(1, 1, 'Order Specialist');
  await store.messengerAgentProfiles.save(1, staff.id, 'Billing Specialist');
  const teams = [(await store.inboxTeams.save(1, null, { name: 'Orders team', members: [1] })).id,
    (await store.inboxTeams.save(1, null, { name: 'Billing team', members: [staff.id] })).id];
  const key = await store.events.authenticateMessenger((await store.events.changeKey(1, false, true)).key);
  async function customer(user, ownerId) {
    const email = `${user}@example.test`;
    const account = await store.events.issueMessenger(key, { user_id: user, name: user, email });
    await store.contacts.saveProfile(1, await account.contact_id, {}, { ownerId }, {});
    return account;
  }
  const orders = await customer('order-customer', 1);
  const billing = await customer('billing-customer', staff.id);
  const now = Date.now();
  const send = async (account, body, destination) => {
    const draft = (await store.outbound.save(workspace, 1, undefined, { name: body, channel: 'in-app', body,
      recipientIds: [account.contact_id], runtime: { senderMode: 'owner', replyTeamId: destination } })).message;
    assert.equal(draft.sender, 'Contact owner');
    await store.outbound.send(workspace, 1, draft.id, { revision: draft.revision, eligible: 1 }, now);
  };
  await send(orders, 'Your order has an update', teams[0]);
  await send(billing, 'Your invoice has an update', teams[1]);
  assert.deepEqual([...(await store.outbound.deliverInApp(now)).inbox], [1]);

  for (const [i, [account, alias, text]] of [
    [orders, 'Order Specialist', 'Your order has an update'], [billing, 'Billing Specialist', 'Your invoice has an update'],
  ].entries()) {
    const { thread } = await store.widgetSession(1, account.messenger_token);
    const delivered = thread.messages.at(-1);
    assert.equal(delivered.body, text);
    assert.equal(delivered.authorName, alias);
    assert.equal((await store.conversation(1, thread.id, 1)).teamId, null);
    await store.replyInWidget(1, account.messenger_token, 'Thanks for the update.', thread.messages[0].id, undefined, thread.id);
    assert.equal((await store.conversation(1, thread.id, 1)).teamId, teams[i]);
  }

  const foreign = await store.accounts.createWorkspace('Separate workspace', 1);
  const foreignTeam = await store.inboxTeams.save(foreign.id, null, { name: 'Foreign', members: [1] });
  await assert.rejects(async () => store.outbound.save(workspace, 1, undefined, { name: 'Invalid team', channel: 'in-app', body: 'Hello',
    recipientIds: [await orders.contact_id], runtime: { replyTeamId: foreignTeam.id } }), { status: 400 });
});
