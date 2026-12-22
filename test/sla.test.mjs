import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const fields = { name: 'Standard', first: 60, next: 120, close: 240, officeHours: false, pauseWaiting: true, pauseSnoozed: true };
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const chat = (store, message = 'I need help') =>
  store.startChat(1, { name: 'Guest', email: 'guest@example.test', message });

test('INB-041 assigns a VIP policy through Workflows and switches from first to follow-up after a public agent reply', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-06T16:50:00Z') });
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const standard = await store.sla.writePolicy(1, null, fields);
  const vip = await store.sla.writePolicy(1, null, { ...fields, name: 'VIP', first: 10, next: 20 });
  let flow = await store.workflows.insert(1, { template: 'scratch' });
  flow.graph.nodes[0] = { id: 'start', label: 'Pick priority', type: 'rules',
    rules: [{ contains: 'VIP', actions: [{ kind: 'sla', value: vip.id }] }], next: null };
  flow = await store.workflows.update(1, flow.id, { title: 'VIP intake', graph: flow.graph, revision: flow.revision });
  await store.workflows.setLive(1, flow.id, { active: true, revision: flow.revision });
  const { token, conversation } = await chat(store, 'VIP needs help');
  const target = async kind => (await store.conversation(1, conversation.id, 1)).sla.targets.find(item => item.kind === kind);
  assert.equal(vip.first < standard.first, true);
  assert.equal((await target('first')).deadline, Date.parse('2026-07-06T17:00:00Z'));
  t.mock.timers.tick(4 * 60_000);
  await store.addReply(1, conversation.id, 1, 'note', 'Working on this internally');
  assert.equal((await target('first')).state, 'running');
  await store.addReply(1, conversation.id, 1, 'agent', 'How can I help?');
  assert.equal(await target('first'), undefined);
  t.mock.timers.tick(2 * 60_000);
  await store.replyInWidget(1, token, 'I need help with my invoice.');
  assert.equal((await target('next')).deadline, Date.parse('2026-07-06T17:16:00Z'));
  assert.ok(!('sla' in (await store.widgetSession(1, token)).thread));
  const team = await store.inboxTeams.save(1, null, { name: 'VIP support', members: [1] });
  await store.changeConversation(1, conversation.id, 1, { teamId: team.id });
  assert.equal((await target('next')).deadline, Date.parse('2026-07-06T17:16:00Z'));
  t.mock.timers.tick(21 * 60_000);
  assert.equal((await target('next')).state, 'breached');
  await store.changeConversation(1, conversation.id, 1, { status: 'resolved' });
  assert.equal((await target('close')).state, 'met');
});

test('INB-042 excludes business closure, waiting for customer, and snooze periods from an SLA', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-06T23:50:00Z') });
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  await store.officeHours.save(1, 0, { timezone: 'America/Los_Angeles', expectedMinutes: 60,
    days: [null, ['09:00', '17:00'], ['09:00', '17:00'], null, null, null, null] });
  const { id } = await store.sla.writePolicy(1, null, { ...fields, name: 'Business only', first: 30, officeHours: true, close: null });
  const { conversation, token } = await chat(store);
  const thread = conversation.id;
  await store.setConversationSla(1, thread, 1, id);
  const target = async () => (await store.conversation(1, thread, 1)).sla.targets[0];
  assert.equal((await target()).deadline, Date.parse('2026-07-07T16:20:00Z'));
  t.mock.timers.setTime(Date.parse('2026-07-07T00:05:00Z'));
  await store.changeConversation(1, thread, 1, { status: 'waiting' });
  assert.deepEqual([(await target()).state, (await target()).remaining], ['paused', 20 * 60_000]);
  t.mock.timers.setTime(Date.parse('2026-07-07T16:25:00Z'));
  await store.replyInWidget(1, token, 'Here are the details.');
  assert.equal((await target()).deadline, Date.parse('2026-07-07T16:45:00Z'));
  t.mock.timers.setTime(Date.parse('2026-07-07T16:30:00Z'));
  const wake = Date.parse('2026-07-07T17:00:00Z');
  await store.changeConversation(1, thread, 1, { status: 'waiting', snoozedUntil: wake });
  assert.equal((await target()).remaining, 15 * 60_000);
  t.mock.timers.setTime(wake);
  await store.wakeSnoozes(wake);
  assert.equal((await target()).deadline, Date.parse('2026-07-07T17:15:00Z'));
});

test('RPT-006 compares two policies and drills into the specific missed reply and closure', async t => {
  const start = Date.parse('2026-07-06T16:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const a = await store.sla.writePolicy(1, null, { ...fields, name: 'Fast reply', first: 5, close: 60 });
  const b = await store.sla.writePolicy(1, null, { ...fields, name: 'Fast resolution', first: 15, close: 20 });
  const replyThread = (await chat(store, 'Missed reply deadline')).conversation.id;
  const closureThread = (await chat(store, 'Missed closure deadline')).conversation.id;
  await store.setConversationSla(1, replyThread, 1, a.id);
  await store.setConversationSla(1, closureThread, 1, b.id);
  t.mock.timers.tick(10 * 60_000);
  const replied = await store.addReply(1, replyThread, 1, 'agent', 'Late reply');
  await store.addReply(1, closureThread, 1, 'agent', 'On time reply');
  t.mock.timers.tick(20 * 60_000);
  for (const id of [replyThread, closureThread]) await store.changeConversation(1, id, 1, { status: 'resolved' });
  const payload = { charts: [{ metric: 'slaBreaches', breakdown: 'slaPolicy', type: 'table' },
    { metric: 'slaMet', breakdown: 'slaPolicy', type: 'table' }] };
  const analyze = drill => store.reports.analyze(workspace, { ...payload, ...(drill && { drill }) });
  const report = await analyze();
  assert.equal(report.charts[0].total.value, 2);
  assert.deepEqual(report.charts[0].series.map(({ label, value }) => [label, value]), [['Fast reply', 1], ['Fast resolution', 1]]);
  assert.deepEqual(report.charts[1].series.map(({ value }) => value), [50, 50]);
  const reply = (await analyze({ chart: 0, key: String(a.id) })).drill.rows[0];
  const closure = (await analyze({ chart: 0, key: String(b.id) })).drill.rows[0];
  assert.deepEqual(reply.sla.targets.map(({ kind, targetMinutes, messageId, deadline, finishedAt }) =>
    [kind, targetMinutes, messageId, deadline, finishedAt]), [['first', 5, replied.messages.at(-1).id, start + 5 * 60_000, start + 10 * 60_000]]);
  assert.deepEqual(closure.sla.targets.map(({ kind, targetMinutes, deadline, finishedAt }) =>
    [kind, targetMinutes, deadline, finishedAt]), [['close', 20, start + 20 * 60_000, start + 30 * 60_000]]);
});

test('WFL-013 runs each warning and breach workflow once against an active SLA', async t => {
  const start = Date.parse('2026-07-06T16:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const warningTag = await store.contacts.tags.add(1, 'Escalate');
  const { id: policy } = await store.sla.writePolicy(1, null, { ...fields, first: 10 });
  async function flow(trigger, action) {
    const draft = await store.workflows.insert(1, { template: 'scratch' });
    draft.graph.trigger = { channels: ['chat'], slaTarget: 'first', slaPolicy: policy, ...trigger };
    draft.graph.nodes[0].actions = [action];
    const saved = await store.workflows.update(1, draft.id, { title: trigger.event, graph: draft.graph, revision: draft.revision });
    return store.workflows.setLive(1, saved.id, { active: true, revision: saved.revision });
  }
  const warning = await flow({ event: 'sla_soon', leadMinutes: 3 }, { kind: 'note', value: 'First reply due soon' });
  const breach = await flow({ event: 'sla_breached' }, { kind: 'tag', value: warningTag.id });
  const { conversation } = await chat(store);
  await store.setConversationSla(1, conversation.id, 1, policy);
  const run = async minutes => {
    t.mock.timers.setTime(start + minutes * 60_000);
    return store.workflows.sweepSla(Date.now());
  };
  assert.deepEqual(await run(6), []);
  assert.deepEqual(await run(7), [1]);
  assert.deepEqual(await run(8), []);
  assert.deepEqual(await run(10), [1]);
  assert.deepEqual(await run(11), []);
  const thread = await store.conversation(1, conversation.id, 1);
  assert.deepEqual(thread.messages.filter(message => message.sender === 'note').map(message => message.body), ['First reply due soon']);
  assert.equal(thread.conversationTags[0].id, warningTag.id);
  assert.equal((await store.workflows.detail(1, warning.id)).runs[0].detail, 'SLA target due soon.');
  assert.equal((await store.workflows.detail(1, breach.id)).runs[0].detail, 'SLA target breached.');
});
