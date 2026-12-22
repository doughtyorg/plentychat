import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const chart = (metric, extra = {}) => ({ metric, breakdown: 'none', type: 'number', ...extra });

test('INB-030 removes conversations with optional redacted reporting facts and auditable retention', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const other = await store.accounts.createWorkspace('Other community', 1);
  const first = await store.startChat(1, { name: 'Synthetic Customer', email: 'private@example.test', message: 'Private support request' });
  const { id, contactId } = first.conversation;
  const second = await store.startChat(1, { name: 'Second Customer', email: 'different@example.test', message: 'Remove totals too' });
  await store.addReply(1, id, 1, 'agent', 'Private response');
  await store.addReply(1, id, 1, 'note', 'Private note');
  await store.changeConversation(1, id, 1, { assignee: 1, status: 'resolved' });
  await store.rate(first.token, 1, 5, 'Private feedback');
  const tag = await store.contacts.tags.add(1, 'Synthetic sensitive tag');
  await store.setConversationTag(1, id, tag.id, true);
  const settings = { charts: ['started', 'closed', 'replies', 'notes', 'csat', 'firstReply', 'trackedNotes'].map(metric => chart(metric)),
    drill: { chart: 0, key: null } };
  const totals = report => report.charts.map(row => row.total.value);
  const before = await store.reports.analyze(workspace, settings);
  assert.deepEqual(totals(before).slice(0, 5), [2, 1, 1, 1, 100]);
  await assert.rejects(() => store.deleteConversation(1, id, 1, 'different', true), { status: 400 });
  assert.equal(await store.deleteConversation(other.id, id, 1, String(id), true), null);
  assert.deepEqual(await store.deleteConversation(1, id, 1, String(id), true), { deleted: true, metricsRetained: true });
  assert.equal(await store.conversation(1, id, 1), null);
  await assert.rejects(() => store.widgetSession(1, first.token, id), { status: 404 });
  assert.ok(await store.contacts.profile(1, contactId));
  const after = await store.reports.analyze(workspace, settings);
  assert.deepEqual(totals(after), totals(before));
  const retained = after.drill.rows.find(row => row.deleted);
  assert.equal(retained.subject, 'Deleted conversation');
  assert.equal(retained.id, null);
  assert.equal(retained.contact, null);
  assert.equal(retained.rating, 5);
  const csv = (await store.reports.analyze(workspace, settings, 'csv')).csv;
  assert.match(csv, /Deleted conversation/);
  assert.doesNotMatch(csv, /Synthetic Customer|Private support request|Private feedback|private@example.test/);
  assert.equal((await store.reports.analyze(workspace, { ...settings, conversationTag: String(tag.id) })).total, 0);
  assert.deepEqual(totals(await store.reports.analyze(other, settings)).slice(0, 4), [0, 0, 0, 0]);
  assert.deepEqual(await store.deleteConversation(1, second.conversation.id, 1, String(second.conversation.id), false),
    { deleted: true, metricsRetained: false });
  assert.deepEqual(totals(await store.reports.analyze(workspace, settings)).slice(0, 5), [1, 1, 1, 1, 100]);
});

test('INB-013 and RPT-007 find and count only the tagged conversation for the same customer', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const { token, conversation: first } = await store.startChat(1,
    { name: 'River Bell', email: 'river@example.test', message: 'Payment question' });
  const original = await store.conversation(1, first.id, 1);
  const tag = await store.contacts.tags.add(1, 'Billing');
  const messageId = original.messages[0].id;
  await store.setConversationTag(1, first.id, tag.id, true, messageId);
  assert.ok(!('tags' in (await (await store.widgetSession(1, token)).thread).messages[0]));
  const { conversation: second } = await store.startChat(1,
    { name: 'River Bell', email: 'river@example.test', message: 'Delivery question', guestToken: token, newConversation: true });
  const other = await store.conversation(1, second.id, 1);
  assert.equal(original.contactId, other.contactId);
  await assert.rejects(() => store.setConversationTag(1, second.id, tag.id, true, messageId), { status: 404 });
  await store.setConversationTag(1, first.id, tag.id, true);
  const search = { q: 'question', assignee: '', priority: '', status: '', from: '', to: '', tag: String(tag.id) };
  assert.deepEqual(await store.searchInbox(1, search), [first.id]);
  assert.equal((await store.conversation(1, first.id, 1)).messages[0].tags[0].name, 'Billing');
  assert.deepEqual((await store.contactProfile(1, original.contactId)).tags ?? [], []);

  const key = 'conversation-tag:' + tag.id;
  const config = { charts: [chart('started', { breakdown: 'conversationTag', type: 'table' })], drill: { chart: 0, key } };
  const report = await store.reports.analyze(workspace, config);
  assert.deepEqual(new Map(report.charts[0].series.map(row => [row.key, row.value])), new Map([[key, 1], ['untagged', 1]]));
  assert.deepEqual(report.drill.rows.map(row => row.id), [first.id]);
  assert.equal((await store.reports.analyze(workspace, { ...config, conversationTag: String(tag.id) })).charts[0].total.value, 1);
  const foreign = await store.accounts.createWorkspace('Other tags', 1);
  await assert.rejects(() => store.reports.analyze(foreign, { ...config, conversationTag: String(tag.id) }), { status: 400 });
  await store.contacts.tags.change(1, tag.id, { name: 'Invoices', archived: true });
  await store.setConversationTag(1, first.id, tag.id, false);
  assert.deepEqual(await store.searchInbox(1, search), [first.id]);
  assert.equal((await store.reports.analyze(workspace, config)).charts[0].series.find(row => row.key === key).label, 'Invoices');
  await store.setConversationTag(1, first.id, tag.id, false, messageId);
  assert.deepEqual(await store.searchInbox(1, search), []);
});

test('RPT-002, RPT-005, RPT-012 and RPT-013 reconcile daily and chart-specific cohorts', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const invite = await store.accounts.invite(1, 'teammate@example.com', 'Another teammate');
  const member = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  async function chat(name, assignee, rating) {
    const record = await store.startChat(1, { name, email: name.toLowerCase() + '@example.test', message: 'Incoming ' + name });
    const id = record.conversation.id;
    await store.changeConversation(1, id, 1, { assignee, ...(rating && { status: 'resolved' }) });
    if (rating) assert.equal(await store.rate(record.token, 1, rating, ''), rating);
    return id;
  }
  const negative = await chat('Negative', 1, 2);
  const positive = await chat('Positive', 1, 5);
  const open = await chat('Unrated', member.id, null);
  const analyze = input => store.reports.analyze(workspace, input);
  const today = new Date().toISOString().slice(0, 10);
  const daily = { charts: [chart('started', { breakdown: 'day', type: 'bars' })],
    period: 'custom', from: today, to: today };
  assert.deepEqual((await analyze(daily)).charts[0].series.map(row => [row.key, row.value]), [[today, 3]]);
  const detailed = (await analyze({ ...daily, drill: { chart: 0, key: today } })).drill;
  assert.equal(detailed.total, 3);
  assert.equal((await store.conversation(1, detailed.rows[0].id, 1)).id, detailed.rows[0].id);

  const survey = { charts: [chart('csat')], teammate: '1', channel: 'chat', drill: { chart: 0, key: null } };
  const data = await analyze(survey);
  assert.deepEqual([data.charts[0].total.value, data.charts[0].total.support], [50, 2]);
  assert.deepEqual(new Map(data.drill.rows.map(row => [row.id, row.rating])), new Map([[negative, 2], [positive, 5]]));
  assert.equal((await analyze({ ...survey, channel: 'email' })).drill.total, 0);

  const config = { period: '7', charts: [chart('started', { status: 'open' }), chart('started', { status: 'resolved' })] };
  const saved = await store.reports.save(workspace, 1, null, { name: 'Status cohorts', visibility: 'workspace', config });
  const cohort = async index => (await analyze({ ...saved.config, drill: { chart: index, key: null } })).drill.rows.map(row => row.id);
  assert.deepEqual(await cohort(0), [open]);
  assert.deepEqual(new Set(await cohort(1)), new Set([negative, positive]));
});

test('RPT-014 shares a channel and team preset across reports without altering dates', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const invite = await store.accounts.invite(1, 'teammate@example.com', 'Another teammate');
  const member = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  const billing = await store.inboxTeams.save(1, null, { name: 'Billing', members: [1, member.id] });
  const support = await store.inboxTeams.save(1, null, { name: 'Support', members: [1] });
  for (const [name, team] of [['Billing visitor', billing], ['Support visitor', support]]) {
    const { conversation } = await store.startChat(1, { name, email: team.name + '@example.test', message: name });
    await store.changeConversation(1, conversation.id, 1, { teamId: team.id });
  }
  const preset = await store.reports.saveFilter(workspace, 1, { name: 'Billing chat',
    filters: { team: String(billing.id), channel: 'chat', period: '90', from: '1990-01-01' } });
  const read = await store.reports.listFilters(await store.accounts.workspaceFor(1, member.id), member.id);
  assert.deepEqual(read, [{ ...preset, canDelete: false }]);
  await assert.rejects(async () => store.reports.deleteFilter(await store.accounts.workspaceFor(1, member.id), member.id, preset.id), { status: 403 });
  const today = new Date().toISOString().slice(0, 10);
  const secondReport = { charts: [chart('started', { breakdown: 'day', type: 'bars' })],
    period: 'custom', from: today, to: today, ...read[0].filters, drill: { chart: 0, key: today } };
  const applied = await store.reports.analyze(workspace, secondReport);
  assert.deepEqual([applied.from, applied.to], [today, today]);
  assert.deepEqual(applied.drill.rows.map(row => row.contact), ['Billing visitor']);
  assert.deepEqual(await store.reports.listFilters(await store.accounts.createWorkspace('Other workspace', 1), 1), []);
});

test('RPT-015 calculates and reuses a rate metric and RPT-016 allows read-only exploration', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const invite = await store.accounts.invite(1, 'teammate@example.com', 'Another teammate');
  const member = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  const memberWorkspace = await store.accounts.workspaceFor(1, member.id);
  for (const [name, closed] of [['Resolved', true], ['Still open', false]]) {
    const { conversation } = await store.startChat(1, { name, email: name.replace(' ', '') + '@example.test', message: name });
    if (closed) await store.changeConversation(1, conversation.id, 1, { status: 'resolved' });
  }
  const metric = await store.reports.saveMetric(workspace, { name: 'My closure rate', numerator: 'closed', denominator: 'started' });
  const built = await store.reports.save(workspace, 1, null, { name: 'Team snapshot', visibility: 'workspace',
    config: { charts: [chart(metric.key), chart(metric.key, { breakdown: 'day', type: 'bars' })] } });
  const shared = await store.reports.catalog(memberWorkspace, member.id);
  assert.equal(shared.customMetrics[metric.key].label, 'My closure rate');
  assert.equal(shared.reports.find(row => row.id === built.id).canEdit, false);
  const viewed = await store.reports.analyze(memberWorkspace, { ...built.config, channel: 'chat', drill: { chart: 0, key: null } });
  assert.equal(viewed.charts[0].total.value, 50);
  assert.deepEqual(viewed.charts[1].series.map(item => item.value), [50]);
  assert.equal(viewed.drill.total, 2);
  await assert.rejects(() => store.reports.save(memberWorkspace, member.id, built.id, { ...built, name: 'Unauthorized title' }), { status: 403 });
  assert.equal((await store.reports.analyze(workspace, { ...built.config, channel: 'email' })).charts[0].total.value, null);
  const other = await store.accounts.createWorkspace('Other metrics', 1);
  await assert.rejects(() => store.reports.analyze(other, built.config), { status: 400 });
});
