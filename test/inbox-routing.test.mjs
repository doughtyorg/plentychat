import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

async function setup() {
  const store = await openStore(':memory:', { username: 'owner', name: 'First Agent', passwordHash: 'test-hash' }, false, {});
  const workspace = 1;
  const owner = 1;
  const teammate = async (username, name) => {
    const { token } = await store.accounts.invite(workspace, `${username}@example.com`, name);
    return (await store.accounts.acceptInvitation(token, null, 'test-hash')).user.id;
  };
  const second = await teammate('second', 'Second Agent');
  const third = await teammate('third', 'Third Agent');
  const save = changes => store.routing.save(workspace, owner, changes);
  async function team({ members = [owner, second, third], name = 'Billing', algorithm = 'balanced', reassignAway = false,
    requiredSkill = '', chatWrapSeconds = 0, emailWrapSeconds = 0 } = {}) {
    const { id } = await store.inboxTeams.save(workspace, null, { name, members });
    await save({ policy: { teamId: id, algorithm, reassignAway, requiredSkill } });
    await save({ defaults: { chatTeamId: id, emailTeamId: id, chatWrapSeconds, emailWrapSeconds } });
    return id;
  }
  async function agent(userId, { capacity = null, availability = 'active', skills = [] } = {}) {
    return save({ agent: { userId, capacity, availability, skills } });
  }
  let next = 0;
  async function chat(text = 'Can you help with billing?') {
    const message = await store.startChat(workspace, { name: 'Visitor ' + ++next, email: `visitor${next}@example.test`, message: text });
    return { id: message.conversation.id, token: message.token };
  }
  const view = id => store.conversation(workspace, id, owner);
  const change = (id, changes) => store.changeConversation(workspace, id, owner, changes);
  return { store, workspace, owner, second, third, save, team, agent, chat, view, change };
}

test('INB-034 round robin skips Away teammates, rotates and ignores balanced limits', async () => {
  const { store, workspace, owner, second, third, team, agent, chat, view } = await setup();
  const teamId = await team({ algorithm: 'round_robin' });
  await agent(owner, { capacity: 0 });
  await store.routing.setAvailability(workspace, second, 'away');
  const threads = await Promise.all(Array.from({ length: 4 }, async () => view((await chat()).id)));
  assert.deepEqual(threads.map(thread => thread.assignee), [owner, third, owner, third]);
  assert.ok(threads.every(thread => thread.teamId === teamId && thread.events.some(event => /Round robin/.test(event.reason))));
});

test('INB-035 balanced routing picks the least-loaded available teammate and records why', async () => {
  const { owner, second, team, chat, change, view } = await setup();
  for (let count = 0; count < 2; count++) await change((await chat()).id, { assignee: owner });
  await team({ members: [owner, second] });
  const thread = await view((await chat()).id);
  assert.equal(thread.assignee, second);
  assert.equal(thread.events[0].assigneeName, 'Second Agent');
  assert.equal(thread.events[0].kind, 'routing');
  assert.match(thread.events[0].reason, /lowest workload \(0 slots in use before assignment\)/);
});

test('INB-036 balanced routing checks global and per-inbox limits separately', async () => {
  const { owner, second, third, workspace, team, save, agent, chat, view, store } = await setup();
  await agent(owner, { capacity: 8 });
  await agent(third, { capacity: 1 });
  const existing = (await store.inboxTeams.save(workspace, null, { name: 'General', members: [third] })).id;
  const occupied = await chat();
  await store.changeConversation(workspace, occupied.id, owner, { assignee: third, teamId: existing });
  const teamId = await team({ members: [owner, second, third] });
  await save({ limit: { teamId, userId: owner, capacity: 1 } });
  assert.equal((await view((await chat()).id)).assignee, owner);
  await store.inboxTeams.save(workspace, teamId, { name: 'Billing enquiries', members: [owner, second, third] });
  assert.equal((await view((await chat()).id)).assignee, second);
  const next = await view((await chat()).id);
  assert.equal(next.assignee, second);
  const config = await store.routing.configuration(workspace, owner, true);
  assert.equal(config.limits.find(limit => limit.userId === owner).capacity, 1);
  assert.equal(config.agents.find(agent => agent.id === owner).capacity, 8);
  assert.equal(config.workload.find(load => load.userId === owner && load.teamId === teamId).count, 1);
  assert.equal(config.workload.find(load => load.userId === third && load.teamId === existing).count, 1);
});

test('INB-037 a French chat queue routes only to available teammates with the required skill', async () => {
  const { second, third, team, agent, chat, view } = await setup();
  await team({ name: 'Assistance française', requiredSkill: 'French' });
  await agent(second, { skills: ['french'], availability: 'away' });
  await agent(third, { skills: ['French', 'Billing'] });
  const thread = await view((await chat('Bonjour, j’ai besoin d’aide avec ma facture.')).id);
  assert.equal(thread.assignee, third);
  assert.match(thread.events[0].reason, /required skill French/);
});

test('INB-038 customer replies reroute Away assignments and keep active assignees', async () => {
  const { store, workspace, owner, second, team, chat, view } = await setup();
  await team({ algorithm: 'round_robin', reassignAway: true, members: [owner, second] });
  const thread = await chat();
  assert.equal((await view(thread.id)).assignee, owner);
  await store.routing.setAvailability(workspace, owner, 'away');
  const customer = await store.replyInWidget(workspace, thread.token, 'Following up');
  assert.equal(customer.assignee, second);
  assert.equal(customer.events, undefined);
  assert.equal((await view(thread.id)).assignee, second);
  assert.match((await view(thread.id)).events.find(event => event.assigneeName === 'Second Agent').reason, /assignee was Away/);
  await store.routing.setAvailability(workspace, owner, 'active');
  await store.replyInWidget(workspace, thread.token, 'Another detail');
  assert.equal((await view(thread.id)).assignee, second);

  await store.routing.setAvailability(workspace, owner, 'away');
  await store.routing.setAvailability(workspace, second, 'away');
  await store.replyInWidget(workspace, thread.token, 'Still here');
  assert.equal((await view(thread.id)).assignee, null);
  await store.routing.setAvailability(workspace, owner, 'active');
  assert.deepEqual(await store.routing.drain(new Date().toISOString()), [workspace]);
  assert.equal((await view(thread.id)).assignee, owner);
});

test('INB-039 a closed chat holds one slot through wrap-up, then dispatches queued work', async () => {
  const { store, workspace, owner, team, agent, chat, change, view } = await setup();
  const teamId = await team({ chatWrapSeconds: 3, members: [owner] });
  await agent(owner, { capacity: 1 });
  const active = await chat();
  assert.equal((await view(active.id)).assignee, owner);
  const closed = await change(active.id, { status: 'resolved' });
  const closedAt = Date.parse(closed.events.find(event => event.kind === 'status').occurredAt);
  const waiting = await chat();
  assert.equal((await view(waiting.id)).assignee, null);
  assert.equal((await view(waiting.id)).teamId, teamId);
  assert.deepEqual(await store.routing.drain(new Date(closedAt + 2900).toISOString()), []);
  assert.deepEqual(await store.routing.drain(new Date(closedAt + 3100).toISOString()), [workspace]);
  assert.equal((await view(waiting.id)).assignee, owner);
});

test('wrap-up after a reassignment reserves one slot while other slots remain available', async () => {
  const { store, workspace, owner, second, team, agent, chat, change, view } = await setup();
  await team({ chatWrapSeconds: 3, members: [owner] });
  await agent(owner, { capacity: 2 });
  const transferred = await chat();
  const reassigned = await change(transferred.id, { assignee: second });
  const transferTime = Date.parse(reassigned.events.find(event => event.kind === 'assignment').occurredAt);
  const spare = await chat();
  const queued = await chat();
  assert.equal((await view(spare.id)).assignee, owner);
  assert.equal((await view(queued.id)).assignee, null);
  assert.deepEqual(await store.routing.drain(new Date(transferTime + 3100).toISOString()), [workspace]);
  assert.equal((await view(queued.id)).assignee, owner);
});

test('email ingress uses the selected workspace inbox and routes a return from an Away assignee', async () => {
  const { store, workspace, owner, second, team, view } = await setup();
  const teamId = await team({ members: [owner, second], algorithm: 'round_robin', reassignAway: true });
  const base = { address: 'new@example.test', name: 'Mail Visitor', subject: 'Question', body: 'Help', attachments: [] };
  const id = await store.emailInbox.ingest(workspace, 'support@example.test',
    { ...base, ingestKey: 'one', wireId: '<one@example.test>', references: [] });
  assert.equal((await view(id)).assignee, owner);
  assert.equal((await view(id)).teamId, teamId);
  await store.routing.setAvailability(workspace, owner, 'away');
  const reply = await store.emailInbox.ingest(workspace, 'support@example.test',
    { ...base, ingestKey: 'two', wireId: '<two@example.test>', references: ['<one@example.test>'] });
  assert.equal(reply, id);
  assert.equal((await view(id)).assignee, second);
  assert.equal(await store.emailInbox.ingest(workspace, 'support@example.test',
    { ...base, ingestKey: 'two', wireId: '<two@example.test>', references: ['<one@example.test>'] }), null);

  const elsewhere = await store.accounts.createWorkspace('Elsewhere', owner);
  const external = (await store.startChat(elsewhere.id, { name: 'Separate customer', message: 'Hello' })).conversation.id;
  assert.equal((await store.conversation(elsewhere.id, external, owner)).assignee, null);
  assert.equal((await store.conversation(elsewhere.id, external, owner)).teamId, null);
  await assert.rejects(() => store.routing.save(elsewhere.id, owner, {
    defaults: { chatTeamId: teamId, emailTeamId: null, chatWrapSeconds: 0, emailWrapSeconds: 0 },
  }), /in this workspace/);
});

test('INB-040 managers can see a full teammate and their inbox waiting count', async () => {
  const { store, workspace, owner, team, agent, chat, change } = await setup();
  const teamId = await team({ members: [owner] });
  await agent(owner, { capacity: 1 });
  const first = await chat();
  await chat();
  const current = await store.routing.dashboard(workspace, owner);
  const summary = current.teams.find(row => row.id === teamId);
  assert.equal(summary.active, 1);
  assert.equal(summary.open, 2);
  assert.equal(summary.unassigned, 1);
  assert.equal(summary.awaitingReply, 2);
  assert.equal(summary.atCapacity, 1);
  assert.equal(summary.members[0].atCapacity, true);
  assert.equal(current.teammates.find(row => row.id === owner).assigned, 1);
  await change(first.id, { status: 'resolved' });
  await store.routing.drain(new Date().toISOString());
  assert.equal((await store.routing.dashboard(workspace, owner)).teams[0].unassigned, 0);
});

test('MSG-020 the second waiting Messenger customer advances when the first is assigned', async () => {
  const { store, workspace, owner, save, team, agent, chat, change } = await setup();
  const teamId = await team({ members: [owner] });
  await agent(owner, { capacity: 1 });
  await save({ policy: { teamId, algorithm: 'balanced', reassignAway: false, requiredSkill: '', showQueuePosition: true } });
  const occupied = await chat();
  const first = await chat();
  const second = await chat();
  const messenger = async chat => (await store.widgetSession(workspace, chat.token)).thread;
  assert.equal((await messenger(first)).queuePosition, 1);
  assert.equal((await messenger(second)).queuePosition, 2);
  assert.equal((await messenger(second)).teamId, undefined);
  await change(occupied.id, { status: 'resolved' });
  await store.routing.drain(new Date().toISOString());
  assert.equal((await messenger(first)).queuePosition, undefined);
  assert.equal((await messenger(second)).queuePosition, 1);
  await save({ policy: { teamId, algorithm: 'manual', reassignAway: false, requiredSkill: '', showQueuePosition: true } });
  assert.equal((await messenger(second)).queuePosition, undefined);
});

test('INB-038 an optional manual Away reason persists and inactivity is opt-in and reversible', async () => {
  const { store, workspace, owner, save, team } = await setup();
  const teamId = await team({ members: [owner] });
  const nearFuture = Date.now() + 90_000;
  const later = new Date(nearFuture).toISOString();
  assert.equal(await store.routing.canAssignTeam(workspace, teamId, later), true);
  await save({ defaults: { chatTeamId: teamId, emailTeamId: null, chatWrapSeconds: 0, emailWrapSeconds: 0, idleAfterMinutes: 1 } });
  assert.equal(await store.routing.canAssignTeam(workspace, teamId, later), false);
  await store.routing.activity(workspace, owner, nearFuture);
  assert.equal(await store.routing.canAssignTeam(workspace, teamId, later), true);
  await store.routing.setAvailability(workspace, owner, 'away', 'Break');
  assert.equal((await store.routing.configuration(workspace, owner, false)).reason, 'Break');
  await store.routing.activity(workspace, owner, nearFuture);
  assert.equal(await store.routing.canAssignTeam(workspace, teamId, later), false);
  await store.routing.setAvailability(workspace, owner, 'active');
  assert.equal((await store.routing.configuration(workspace, owner, false)).reason, '');
});

test('MSG-020 Messenger substitutes the office-hours expectation when its team is closed', async () => {
  const { store, workspace, owner, save, team, agent, chat } = await setup();
  const teamId = await team({ members: [owner] });
  await agent(owner, { capacity: 0 });
  await save({ policy: { teamId, algorithm: 'balanced', reassignAway: false, requiredSkill: '', showQueuePosition: true } });
  const guest = await chat();
  assert.equal((await (await store.widgetSession(workspace, guest.token)).thread).queuePosition, 1);
  const weekdays = Array(7).fill(null);
  weekdays[(new Date().getUTCDay() + 2) % 7] = ['09:00', '10:00'];
  await store.officeHours.save(workspace, teamId, { timezone: 'UTC', expectedMinutes: 25, days: weekdays });
  const message = await (await store.widgetSession(workspace, guest.token)).thread;
  assert.equal(message.queuePosition, undefined);
  assert.equal(message.replyExpectation.expectedMinutes, 25);
  assert.ok(message.replyExpectation.nextOpening);
});

test('INB-044 changing the live response aggregation and idle threshold updates both dashboard views', async t => {
  const { store, workspace, owner, team, chat } = await setup();
  await team({ members: [owner] });
  const start = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const quick = await chat();
  const slower = await chat();
  t.mock.timers.setTime(start + 60_000);
  await store.addReply(workspace, quick.id, owner, 'agent', 'Resolved your first question.');
  t.mock.timers.setTime(start + 9 * 60_000);
  await store.addReply(workspace, slower.id, owner, 'agent', 'Resolved your second question.');
  t.mock.timers.setTime(start + 20 * 60_000);

  const dashboard = () => store.routing.dashboard(workspace, owner);
  const before = await dashboard();
  assert.equal(before.settings.responseAggregation, 'median');
  assert.equal(before.settings.idleSeconds, 1800);
  for (const row of [before.teams[0], before.teammates[0]]) {
    assert.equal(row.firstResponseSeconds, 300);
    assert.equal(row.idle, 0);
  }
  await store.routing.saveDashboardSettings(workspace, { responseAggregation: 'max', idleSeconds: 600, includeAutomatedTime: true });
  const after = await dashboard();
  assert.equal(after.settings.includeAutomatedTime, true);
  for (const row of [after.teams[0], after.teammates[0]]) {
    assert.equal(row.firstResponseSeconds, 540);
    assert.equal(row.idle, 2);
  }
});

test('INB-043 a filled ticket limit still leaves conversation capacity and queues the next ticket', async () => {
  const { store, workspace, owner, team, save, chat, view } = await setup();
  const teamId = await team({ members: [owner] });
  const { id: typeId } = await store.tickets.saveType(workspace, { name: 'Investigation', category: 'back_office' });
  const create = async (title, assigneeId) => (await store.tickets.create(workspace, owner, { typeId, teamId, title, assigneeId })).ticket;
  const setting = ticketMode => save({ defaults: { chatTeamId: teamId, emailTeamId: null, chatWrapSeconds: 0, emailWrapSeconds: 0, ticketMode } });
  const manual = await create('Automatic ticket routing excluded by default');
  assert.equal(manual.assigneeId, null);
  await setting('separate');
  await save({ agent: { userId: owner, availability: 'active', capacity: 1, ticketCapacity: 1, skills: [] } });

  const first = await create('Ticket using the only slot');
  assert.equal(first.assigneeId, owner);
  assert.match((await store.tickets.detail(workspace, first.id)).history.find(item => item.kind === 'handoff').detail, /Automatically assigned/);
  const second = await create('Ticket waiting for a slot');
  assert.equal(second.assigneeId, null);
  const nextConversation = await chat();
  assert.equal((await view(nextConversation.id)).assignee, owner);
  assert.equal((await store.routing.dashboard(workspace, owner)).teammates[0].ticketAssigned, 1);

  await store.tickets.edit(workspace, owner, first.id, { revision: first.revision, state: 'resolved' });
  assert.deepEqual(await store.tickets.drainAssignmentQueue(new Date().toISOString()), [workspace]);
  assert.equal((await store.tickets.detail(workspace, second.id)).ticket.assigneeId, owner);
  assert.equal((await store.tickets.detail(workspace, manual.id)).ticket.assigneeId, null);

  await setting('shared');
  assert.equal((await create('Ticket held by shared workload')).assigneeId, null);
  assert.equal((await view((await chat()).id)).assignee, null);
  assert.equal((await create('Explicitly assigned ticket', owner)).assigneeId, owner);
});
