import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const anonymous = () => ({ visitorToken: randomBytes(32).toString('base64url'), signedIn: false, page: '/' });

test('OUT-037 scopes an installed Scheduling card to a targeted post and reserves only available capacity', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const { messengerApps, engagement, accounts } = store;
  const other = (await accounts.createWorkspace('Independent workspace', 1)).id;
  const now = Date.now();
  const desktop = async (user, email) => ({
    ...anonymous(), signedIn: true, contactId: (await store.startChat(1, { name: user, email, message: 'Hello' })).conversation.contactId,
  });
  const first = await desktop('First participant', 'first@example.test');
  const second = await desktop('Another participant', 'second@example.test');
  const post = { title: 'Book a call', audience: 'identified', app: 'scheduling', items: [{ body: 'Choose the best time.' }] };
  await assert.rejects(() => engagement.save(1, 'post', undefined, post, now), { status: 400 });
  await messengerApps.install(1, 1, { app: 'scheduling', installed: true }, now);
  assert.deepEqual((await engagement.options(1)).apps, [{ key: 'scheduling', title: 'Scheduling' }]);
  assert.deepEqual((await engagement.options(other)).apps, []);
  await assert.rejects(() => messengerApps.slot(other, undefined, { startAt: now + 60_000, minutes: 30, capacity: 1 }), { status: 404 });
  const added = await messengerApps.slot(1, undefined, { startAt: now + 60_000, minutes: 30, capacity: 1 }, now);
  const slotId = (added.slots)[0].id;
  const draft = await engagement.save(1, 'post', undefined, post, now);
  const published = await engagement.publish(1, draft.id, draft.revision, true, now);
  const act = (viewer, action, selected = slotId) => engagement.act(1, viewer, {
    id: published.id, version: published.version, stepId: 'post', action, slotId: selected,
  }, now);
  assert.deepEqual(await engagement.widget(1, anonymous(), undefined, now), []);
  await assert.rejects(() => act(anonymous(), 'book'), { status: 404 });
  await assert.rejects(() => act(first, 'book'), { status: 400 });
  assert.equal((await act(first, 'open')).app.slots[0].id, slotId);
  assert.equal((await act(second, 'open')).app.slots[0].id, slotId);
  const booking = (await act(first, 'book')).app.booking;
  assert.equal(booking.slotId, slotId);
  assert.deepEqual((await act(first, 'book')).app.booking, booking);
  await assert.rejects(() => act(second, 'book'), { status: 409 });
  assert.deepEqual((await (await engagement.widget(1, second, undefined, now))[0]).app.slots, []);
  const status = await messengerApps.settings(1);
  assert.equal((status.slots)[0].reserved, 1);
  assert.deepEqual((status.reservations).map(({ customer, post }) => [customer, post]), [['First participant', 'Book a call']]);
  await messengerApps.install(1, 1, { app: 'scheduling', installed: false }, now);
  assert.equal((await (await engagement.widget(1, first, undefined, now))[0]).app, undefined);
  await assert.rejects(() => act(second, 'book'), { status: 404 });
});

test('API-003 and AGT-007 show only the current contact and cancel only as a permitted teammate', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const { messengerApps, engagement, accounts } = store;
  const now = Date.now();
  const teammate = (await accounts.acceptInvitation((await accounts.invite(1, 'teammate@example.com', 'Handling agent')).token, null, 'synthetic-hash')).user.id;
  const limited = (await accounts.acceptInvitation((await accounts.invite(1, 'limited@example.com', 'Limited seat', { seat: 'limited' })).token, null, 'synthetic-hash')).user.id;
  const first = (await store.startChat(1, { name: 'First customer', email: 'first@example.test', message: 'First request' })).conversation;
  const second = (await store.startChat(1, { name: 'Second customer', email: 'second@example.test', message: 'Second request' })).conversation;
  assert.equal((await store.conversation(1, first.id, 1)).scheduling, undefined);
  await messengerApps.install(1, 1, { app: 'scheduling', installed: true }, now);
  await messengerApps.slot(1, undefined, { startAt: now + 3_600_000, minutes: 30, capacity: 1 }, now);
  const { slots } = await messengerApps.slot(1, undefined, { startAt: now + 7_200_000, minutes: 30, capacity: 1 }, now);
  const draft = await engagement.save(1, 'post', undefined, {
    title: 'Review your setup', app: 'scheduling', items: [{ body: 'Choose an appointment.' }],
  }, now);
  const live = await engagement.publish(1, draft.id, draft.revision, true, now);
  async function book(record, slotId) {
    const viewer = { ...anonymous(), contactId: record.contactId };
    const input = { id: live.id, version: live.version, stepId: 'post' };
    await engagement.act(1, viewer, { ...input, action: 'open' }, now);
    return (await engagement.act(1, viewer, { ...input, action: 'book', slotId }, now)).app.booking;
  }
  const firstBooking = await book(first, slots[0].id);
  const secondBooking = await book(second, slots[1].id);
  assert.deepEqual((await store.conversation(1, first.id, 1)).scheduling.bookings.map(row => row.id), [firstBooking.id]);
  assert.deepEqual((await store.conversation(1, second.id, 1)).scheduling.bookings.map(row => row.id), [secondBooking.id]);
  assert.equal((await store.conversation(1, first.id, teammate)).scheduling.canCancel, false);
  assert.equal((await store.conversation(1, first.id, limited)).scheduling, undefined);
  await assert.rejects(() => store.cancelInboxBooking(1, first.id, 1, secondBooking.id), { status: 404 });
  await assert.rejects(() => store.cancelInboxBooking(1, first.id, teammate, firstBooking.id), { status: 403 });
  await assert.rejects(() => store.cancelInboxBooking(1, first.id, limited, firstBooking.id), { status: 403 });
  await store.changeConversation(1, first.id, 1, { assignee: teammate });
  assert.equal((await store.conversation(1, first.id, teammate)).scheduling.canCancel, true);
  const result = await store.cancelInboxBooking(1, first.id, teammate, firstBooking.id);
  assert.deepEqual(result.scheduling.bookings, []);
  assert.deepEqual((await store.conversation(1, second.id, 1)).scheduling.bookings.map(row => row.id), [secondBooking.id]);
  assert.deepEqual(((await messengerApps.settings(1)).slots).map(row => row.reserved), [0, 1]);
  assert.equal((await store.workspaceSecurity.findAudit(1, 'Canceled scheduling appointment', Number.MAX_SAFE_INTEGER)).rows[0].actor, 'Handling agent');
});
