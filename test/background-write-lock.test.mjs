import assert from 'node:assert/strict';
import { test } from 'node:test';
import { configureEmail } from '../email.mjs';
import { openStore } from '../store.mjs';

// The jobs process runs these every second or so (server.mjs). On Postgres a write transaction holds the database's
// write lock, which every process's writes wait for, so a round with nothing to do reads and begins none.
test('a background round with nothing due begins no write transaction', async () => {
  const delivery = configureEmail({}, true, 'http://localhost');
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' }, false, delivery);
  const round = async now => {
    const at = new Date(now).toISOString();
    await store.outbound.deliverInApp(now);
    assert.equal(await store.workflows.verification.claim(now), null);
    assert.equal(await store.emailParticipants.claim(now), null);
    assert.equal(await store.emailInbox.claimReply(now), null);
    assert.equal(await store.outbound.claimEmail(now), null);
    await store.chatReplyQueue.flush(now);
    await store.tickets.drainAssignmentQueue(at);
    await store.wakeSnoozes(now);
    await store.routing.drain(at);
    await store.workflows.expireChoices(now);
    await store.workflows.sweepSla(now);
    await store.knowledge.publishDue(now);
    await store.contactExports.process(now);
    await store.sequences.tick(now, true);
  };
  const now = Date.now();
  await round(now);
  const before = store.writeTransactions();
  await round(now + 1_000);
  await round(now + 6_000);
  assert.equal(store.writeTransactions() - before, 0);
});

test('an event campaign round begins a write transaction only for an event that is due', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Pat', externalId: 'returning', metadata: { role: 'User' } });
  const campaign = (await store.outbound.save(workspace, 1, undefined, { name: 'Purchase follow-up', body: 'Thanks!',
    channel: 'in-app', segmentId: 'all-users', runtime: { mode: 'event', recurrence: { event: 'purchase', spacingHours: 24 } } })).message;
  const start = Math.floor(Date.now() / 1000) * 1000;
  await store.outbound.send(workspace, 1, campaign.id, { revision: campaign.revision, eligible: 1 }, start);
  const transactions = async run => {
    const before = store.writeTransactions();
    await run();
    return store.writeTransactions() - before;
  };
  assert.equal(await transactions(() => store.outbound.deliverInApp(start + 1_000)), 0);
  // An event dated later than now waits, without a transaction each second.
  await store.events.record(1, contact, 'server', { name: 'purchase', occurredAt: (start + 60_000) / 1000, metadata: '{}' });
  assert.equal(await transactions(() => store.outbound.deliverInApp(start + 2_000)), 0);
  assert.equal(await transactions(() => store.outbound.deliverInApp(start + 60_000)), 1);
  assert.equal((await store.outbound.read(workspace, 1, campaign.id)).message.sent, 1);
  assert.equal(await transactions(() => store.outbound.deliverInApp(start + 61_000)), 0);
});
