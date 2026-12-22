import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const start = '2026-11-16T16:40:00Z';
const monday = '2026-11-16';
const tuesday = '2026-11-17';
const chart = (metric, breakdown = 'none') => ({ metric, breakdown, type: breakdown === 'none' ? 'number' : 'table' });

async function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
  const { accounts, inboxTeams, officeHours, reports, ...store } = await openStore(':memory:', { username: 'billing', name: 'Alice Billing' }, false, {});
  const { token } = await accounts.invite(1, 'shipping@example.com', 'Bob Shipping');
  const bob = (await accounts.acceptInvitation(token, null, 'test-hash')).user.id;
  const billing = await inboxTeams.save(1, null, { name: 'Billing', members: [1] });
  const shipping = await inboxTeams.save(1, null, { name: 'Shipping', members: [bob] });
  const schedule = days => ({ timezone: 'UTC', expectedMinutes: 30, days });
  await officeHours.save(1, 0, schedule([null, ['09:00', '17:00'], ['09:00', '17:00'], null, null, null, null]));
  await officeHours.save(1, shipping.id, schedule([null, null, ['10:00', '18:00'], null, null, null, null]));
  const { conversation, token: visitor } = await store.startChat(1, { name: 'Customer', email: 'customer@example.test', message: 'Where is my order?' });
  const at = (date, clock) => t.mock.timers.setTime(Date.parse(`${date}T${clock}:00Z`));
  const patch = (by, changes) => store.changeConversation(1, conversation.id, by, changes);
  const message = (by, type, text) => store.addReply(1, conversation.id, by, type, text);
  at(monday, '16:45');
  await patch(1, { assignee: 1, teamId: billing.id });
  at(monday, '16:50');
  await message(1, 'note', 'Verified the invoice in Billing.');
  at(monday, '17:10');
  await patch(1, { assignee: bob, teamId: shipping.id });
  at(tuesday, '10:15');
  await message(bob, 'agent', 'Your package is ready.');
  at(tuesday, '10:30');
  await store.replyInWidget(1, visitor, 'When will it be collected?');
  at(tuesday, '10:35');
  await message(bob, 'agent', 'It will be collected today.');
  at(tuesday, '11:00');
  await patch(bob, { status: 'resolved' });
  at(tuesday, '11:05');
  const analyze = (charts, extra = {}) => reports.analyze({ id: 1, role: 'owner' },
    { period: 'custom', from: monday, to: tuesday, charts, ...extra });
  return { analyze, billing, shipping, bob, conversation };
}

test('RPT-003 reconciles office-hour response, close and handling after two assignments', async t => {
  const { analyze } = await fixture(t);
  const chartIds = ['firstReply', 'officeFirstReply', 'officeFollowup', 'officeClose', 'assignedWorking', 'trackedReassignments', 'firstContact'];
  const report = await analyze(chartIds.map(metric => chart(metric)));
  const amounts = report.charts.map(item => item.total.value);
  assert.deepEqual(amounts, [17 * 3600 + 35 * 60, 95 * 60, 5 * 60, 140 * 60, 75 * 60, 1, 0]);
  assert.match(report.charts[1].definition, /workspace office hours/);
  assert.match(report.charts[4].definition, /inbox holding it at the time/);
  const drill = await analyze([chart('assignedWorking', 'teammate')], { drill: { chart: 0, key: '1' } });
  assert.equal(drill.drill.rows[0].ownership[1].handling, 15 * 60);
  assert.equal(drill.drill.rows[0].ownership[2].handling, 60 * 60);
});

test('RPT-004 attributes work time, replies and notes to the team and teammate that handled them', async t => {
  const { analyze, billing, shipping, bob, conversation } = await fixture(t);
  const charts = ['assignedWorking', 'teamToReply', 'teamToClose', 'trackedReplies', 'trackedNotes'].map(metric => chart(metric, 'team'));
  const report = await analyze(charts);
  const values = report.charts.map(result => result.series.map(({ label, value }) => [label, value]));
  assert.deepEqual(values, [
    [['Billing', 900], ['Shipping', 3600]],
    [['Shipping', 600]],
    [['Shipping', 3600]],
    [['Shipping', 2]],
    [['Billing', 1]],
  ]);
  assert.equal((await analyze(charts, { team: String(billing.id) })).charts[0].total.value, 900);
  assert.equal((await analyze(charts, { team: String(shipping.id), teammate: String(bob) })).charts[3].total.value, 2);
  assert.equal((await analyze(charts, { team: String(billing.id), teammate: String(bob) })).charts[0].total.value, 0);
  const drill = await analyze(charts, { drill: { chart: 0, key: String(billing.id) } });
  const [row] = drill.drill.rows;
  assert.equal(row.id, conversation.id);
  assert.deepEqual(row.ownership.map(item => [item.team, item.assignee, item.handling]), [
    ['No team', 'Unassigned', 0], ['Billing', 'Alice Billing', 900], ['Shipping', 'Bob Shipping', 3600],
  ]);
  assert.deepEqual(row.ownership.flatMap(item => item.activity), [
    { name: 'Alice Billing', replies: 0, notes: 1 }, { name: 'Bob Shipping', replies: 2, notes: 0 },
  ]);
});
