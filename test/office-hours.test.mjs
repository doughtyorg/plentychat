import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addWorkingTime, workingTimeBetween } from '../office-hours.mjs';
import { openStore } from '../store.mjs';

const hours = (timezone, weekday, window, expectedMinutes) => ({
  timezone, days: Array.from({ length: 7 }, (_, index) => index === weekday ? window : null), expectedMinutes,
});

test('ADM-006 routes an off-hours customer to the team’s own reply schedule', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-06T16:30:00Z') });
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const team = await store.inboxTeams.save(1, null, { name: 'Billing', members: [1] });
  await store.routing.save(1, 1, { defaults: { chatTeamId: team.id, emailTeamId: null, chatWrapSeconds: 0, emailWrapSeconds: 0 } });
  await store.officeHours.save(1, 0, hours('America/Los_Angeles', 1, ['09:00', '17:00'], 60));
  await store.officeHours.save(1, team.id, hours('America/New_York', 1, ['14:00', '17:00'], 15));
  const { conversation, token } = await store.startChat(1, {
    name: 'Billing visitor', email: 'billing@example.test', message: 'How can I update my credit card?',
  });
  assert.equal((await store.conversation(1, conversation.id, 1)).teamId, team.id);
  assert.deepEqual(conversation.replyExpectation, { expectedMinutes: 15, nextOpening: '2026-07-06T18:00:00.000Z' });
  assert.ok(!('teamId' in conversation));
  t.mock.timers.setTime(Date.parse('2026-07-06T18:00:00Z'));
  assert.deepEqual((await (await store.widgetSession(1, token)).thread).replyExpectation, { expectedMinutes: 15 });
  await store.officeHours.save(1, team.id, null);
  assert.deepEqual((await (await store.widgetSession(1, token)).thread).replyExpectation, { expectedMinutes: 60 });
  await assert.rejects(() => store.officeHours.read(1, team.id + 1), { status: 404 });
});

test('working time spans business closure and daylight saving changes', () => {
  const schedule = hours('America/Los_Angeles', 6, ['09:00', '17:00'], 30);
  schedule.days[1] = ['09:00', '17:00'];
  const start = Date.parse('2026-03-08T00:50:00Z');
  const finish = addWorkingTime(schedule, start, 30 * 60_000);
  assert.equal(new Date(finish).toISOString(), '2026-03-09T16:20:00.000Z');
  assert.equal(workingTimeBetween(schedule, start, finish), 30 * 60_000);
});

test('Messenger gets the effective out-of-office message only while the schedule is closed', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const team = await store.inboxTeams.save(1, null, { name: 'Billing', members: [1] });
  const schedule = hours('UTC', 1, ['09:00', '17:00'], 60);
  const monday = hour => Date.parse(`2026-07-06T${hour}:00:00Z`);
  assert.equal((await store.officeHours.read(1, team.id)).hasWorkspaceSchedule, false);
  await store.officeHours.save(1, 0, { ...schedule, outOfOfficeMessage: '  Back Monday morning.  ' });
  assert.equal((await store.officeHours.read(1, team.id)).hasWorkspaceSchedule, true);
  assert.equal((await store.officeHours.expectation(1, team.id, monday('08'))).outOfOfficeMessage, 'Back Monday morning.');
  assert.equal((await store.officeHours.expectation(1, team.id, monday('09'))).outOfOfficeMessage, undefined);
  assert.equal((await store.officeHours.expectation(1, team.id, monday('17'))).outOfOfficeMessage, 'Back Monday morning.');

  const billing = hours('UTC', 1, ['10:00', '15:00'], 15);
  await store.officeHours.save(1, team.id, { ...billing, outOfOfficeMessage: 'Billing opens at ten.' });
  await store.officeHours.save(1, team.id, { ...billing, expectedMinutes: 30 });
  assert.equal((await store.officeHours.expectation(1, team.id, monday('09'))).outOfOfficeMessage, 'Billing opens at ten.');
  assert.equal((await store.officeHours.expectation(1, team.id, monday('10'))).outOfOfficeMessage, undefined);
  await store.officeHours.save(1, team.id, { ...billing, outOfOfficeMessage: '' });
  assert.equal((await store.officeHours.expectation(1, team.id, monday('08'))).outOfOfficeMessage, undefined);
  await store.officeHours.save(1, team.id, null);
  assert.equal((await store.officeHours.expectation(1, team.id, monday('08'))).outOfOfficeMessage, 'Back Monday morning.');
  await assert.rejects(() => store.officeHours.save(1, 0, { ...schedule, outOfOfficeMessage: 'x'.repeat(601) }), { status: 400 });
});
