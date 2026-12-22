import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { migrateSequenceEntry } from '../sequence-entry-schema.mjs';
import { appendSequenceBlocks, copySequenceBlocks, insertSequenceBlock, moveSequenceBlocks } from '../public/sequence-canvas.js';
import { highestCompany } from '../sequence-company.mjs';
import { supportMailOptions } from '../email.mjs';

async function fixture() {
  const store = await openStore(':memory:', { username: 'owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Synthetic customer', externalId: 'synthetic', metadata: { role: 'User' } });
  const save = async config => (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  const start = (sequence, now) => store.sequences.setState(workspace, 1, sequence.id, { state: 'live', revision: sequence.revision }, now);
  const read = sequence => store.sequences.read(workspace, 1, sequence.id);
  return { store, workspace, contact, save, start, read };
}

test('SER-005 one contact makes progress on the onboarding and expansion entry paths independently', async t => {
  const now = Date.parse('2026-12-02T09:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, contact, save, start, read } = await fixture();
  const message = body => ({ kind: 'message', body });
  const configuration = { name: 'Customer journeys', primaryName: 'Onboarding', trigger: { kind: 'event', target: 'signed_up' },
    entryPaths: [{ key: 'expansion', name: 'Expansion', start: 3, trigger: { kind: 'event', target: 'eligible_to_expand' } }],
    steps: [{ kind: 'delay', unit: 'hours', amount: 1 }, message('Onboarding message'), { kind: 'end' }, message('Expansion message')],
  };
  await assert.rejects(() => save({ ...configuration, repeat: { mode: 'spacing', amount: 7, unit: 'days' } }), { status: 400 });
  const series = await save(configuration);
  await start(series, now);
  const event = (name, offset) => store.events.record(1, contact, 'server', { name, occurredAt: now / 1000 + offset, metadata: '{}' });
  await event('signed_up', 0);
  await event('eligible_to_expand', 1);
  await event('eligible_to_expand', 2);
  await store.sequences.tick(now);
  const first = await read(series);
  assert.deepEqual((first.activity).map(run => [run.entryName, run.state, run.sent]), [['Expansion', 'completed', 1], ['Onboarding', 'running', 0]]);
  assert.equal(first.sequence.entered, 2);
  assert.equal(first.sequence.running, 1);
  await store.sequences.tick(now + 3_600_000);
  const second = await read(series);
  assert.deepEqual((second.activity).map(run => [run.entryName, run.state, run.sent]), [['Expansion', 'completed', 1], ['Onboarding', 'completed', 1]]);
  const thread = (await store.list(1, 1)).find(row => row.contactId === contact);
  assert.deepEqual((await store.conversation(1, thread.id, 1)).messages.map(row => row.body), ['Expansion message', 'Onboarding message']);
  const cohort = await store.sequences.report(1, series.id, new URLSearchParams({ cohort: 'finished' }));
  assert.deepEqual(cohort.people.records.map(row => row.entryName), ['Onboarding', 'Expansion']);
});

test('SER-006 a fixed Monday schedule enrolls the same contact again while the earlier journey is still waiting', async () => {
  const { store, save, start, read } = await fixture();
  const monday = Date.parse('2026-11-30T09:00Z');
  const week = 7 * 86_400_000;
  const sequence = await save({ name: 'Weekly journey', trigger: { kind: 'segment', target: 'all-users' },
    repeat: { mode: 'weekly', day: 1, time: '09:00' },
    steps: [{ kind: 'delay', amount: 14, unit: 'days' }, { kind: 'message', body: 'After two weeks' }] });
  await start(sequence, monday - 3_600_000);
  await store.sequences.tick(monday - 1);
  assert.equal((await read(sequence)).sequence.entered, 0);
  await store.sequences.tick(monday);
  await store.sequences.tick(monday + 30_000);
  await store.sequences.tick(monday + week - 1);
  assert.equal((await read(sequence)).sequence.entered, 1);
  await store.sequences.tick(monday + week);
  const both = await read(sequence);
  assert.equal(both.sequence.running, 2);
  assert.deepEqual((both.activity).map(run => [run.startedAt, run.dueAt, run.state]), [
    [monday + week, monday + 3 * week, 'running'], [monday, monday + 2 * week, 'running'],
  ]);
});

test('SER-006 repeat event spacing rejects a new event until the configured interval has elapsed', async t => {
  const now = Date.parse('2026-11-30T09:00Z');
  const week = 7 * 86_400_000;
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, contact, save, start, read } = await fixture();
  const sequence = await save({ name: 'Recurring event', trigger: { kind: 'event', target: 'renewal' },
    repeat: { mode: 'spacing', amount: 7, unit: 'days' },
    steps: [{ kind: 'delay', amount: 14, unit: 'days' }, { kind: 'message', body: 'Check renewal' }] });
  await start(sequence, now);
  const record = async at => {
    t.mock.timers.setTime(at);
    await store.events.record(1, contact, 'server', { name: 'renewal', occurredAt: Math.floor(at / 1000), metadata: '{}' });
    await store.sequences.tick(at);
  };
  await record(now);
  await record(now + week - 1000);
  assert.equal((await read(sequence)).sequence.entered, 1);
  await record(now + week);
  assert.equal((await read(sequence)).sequence.running, 2);
});

test('sequence entry upgrade preserves historical runs, attached delivery rows and the ID watermark', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE sequences (workspace_id INTEGER, id INTEGER, UNIQUE(workspace_id, id));
      CREATE TABLE contacts (workspace_id INTEGER, id INTEGER, UNIQUE(workspace_id, id));
      CREATE TABLE sequence_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER, sequence_id INTEGER,
        contact_id INTEGER, steps TEXT, stop_on_reply INTEGER, next_step INTEGER, due_at INTEGER, started_at INTEGER,
        finished_at INTEGER, state TEXT, exit_reason TEXT, goal_event TEXT, goal_days INTEGER, goal_event_cursor INTEGER,
        UNIQUE(sequence_id, contact_id));
      CREATE UNIQUE INDEX delivery_run_parent ON sequence_runs(workspace_id, id, contact_id);
      CREATE TABLE outbound_deliveries (workspace_id INTEGER, run_id INTEGER, contact_id INTEGER,
        FOREIGN KEY(workspace_id, run_id, contact_id) REFERENCES sequence_runs(workspace_id, id, contact_id));
      INSERT INTO sequences VALUES (1, 3);
      INSERT INTO contacts VALUES (1, 4);
      INSERT INTO sequence_runs VALUES (5, 1, 3, 4, '[]', 0, 1, 100, 50, 100, 'completed', NULL, 'activation', 5, 2);
      UPDATE sqlite_sequence SET seq = 45 WHERE name = 'sequence_runs';
      INSERT INTO outbound_deliveries VALUES (1, 5, 4);
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
    `);
    migrateSequenceEntry(db);
    db.exec('COMMIT; PRAGMA foreign_keys = ON;');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const run = db.prepare('SELECT id, state, entry_key AS key, goal_event_cursor AS cursor FROM sequence_runs').get();
    assert.deepEqual({ ...run }, { id: 5, state: 'completed', key: 'main', cursor: 2 });
    const extra = db.prepare(`INSERT INTO sequence_runs (workspace_id, sequence_id, contact_id, steps, stop_on_reply,
      due_at, started_at, entry_slot) VALUES (1, 3, 4, '[]', 0, 500, 500, 500)`).run();
    assert.equal(extra.lastInsertRowid, 46);
  } finally { db.close(); }
});

test('SER-010 offline timeout disengages one entry path while a second path delivers', async t => {
  const now = Date.parse('2026-12-02T13:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, workspace, contact, save, start, read } = await fixture();
  const sequence = await save({ name: 'Independent delivery waits', primaryName: 'Offline welcome',
    trigger: { kind: 'event', target: 'signup_pending' },
    entryPaths: [{ key: 'expansion', name: 'Expansion', start: 2, trigger: { kind: 'event', target: 'upgrade_pending' } }],
    steps: [{ kind: 'message', body: 'Only if online', waitFor: { mode: 'online', amount: 1, unit: 'minutes' } },
      { kind: 'end' }, { kind: 'message', body: 'Expansion still delivered' }] });
  await start(sequence, now);
  for (const name of ['signup_pending', 'upgrade_pending'])
    await store.events.record(1, contact, 'server', { name, occurredAt: now / 1000, metadata: '{}' });
  await store.sequences.tick(now);
  assert.deepEqual(((await read(sequence)).activity).map(run => [run.entryName, run.state, run.sent]), [
    ['Expansion', 'completed', 1], ['Offline welcome', 'running', 0],
  ]);
  await store.sequences.tick(now + 59_999);
  assert.equal(((await read(sequence)).activity)[1].deliveryWaitSince, now);
  await store.sequences.tick(now + 60_000);
  const result = await read(sequence);
  assert.deepEqual((result.activity).map(run => [run.entryName, run.state, run.exitReason, run.sent]), [
    ['Expansion', 'completed', null, 1], ['Offline welcome', 'stopped', 'eligibility_expired', 0],
  ]);
  const thread = (await store.list(1, 1)).find(row => row.contactId === contact);
  assert.deepEqual((await store.conversation(1, thread.id, 1)).messages.map(row => row.body), ['Expansion still delivered']);
  const exited = await store.sequences.report(workspace.id, sequence.id, new URLSearchParams({ cohort: 'exited' }));
  assert.equal(exited.people.records[0].exitReason, 'eligibility_expired');
});

test('SER-010 a valid Messenger poll before the deadline delivers the waiting message', async t => {
  const now = Date.parse('2026-12-02T13:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, save, start, read } = await fixture();
  const guest = await store.startChat(1, { name: 'Returning customer', email: 'online@example.test', message: 'Start chat' });
  const sequence = await save({ name: 'Deliver on return', trigger: { kind: 'event', target: 'reminder_due' },
    steps: [{ kind: 'message', body: 'Welcome back', waitFor: { mode: 'online', amount: 1, unit: 'minutes' } }] });
  await start(sequence, now);
  await store.events.record(1, guest.conversation.contactId, 'server', { name: 'reminder_due', occurredAt: now / 1000, metadata: '{}' });
  await store.sequences.tick(now);
  assert.equal(((await read(sequence)).activity)[0].deliveryWaitSince, now);
  t.mock.timers.tick(20_000);
  assert.equal(await store.widgetSession(1, 'mismatched-token', undefined, true), null);
  await store.widgetSession(1, guest.token, undefined, true);
  await store.sequences.tick(now + 20_000);
  assert.equal(((await read(sequence)).activity)[0].state, 'completed');
  assert.equal((await (await store.widgetSession(1, guest.token)).thread).messages.at(-1).body, 'Welcome back');
});

test('SER-002 copies connected blocks and remaps internal branches without changing the original', () => {
  const steps = [{ kind: 'branch', segment: 'all-users', match: 1, otherwise: 3 },
    { kind: 'message', body: 'Yes', waitFor: { mode: 'online', amount: 5, unit: 'minutes' } },
    { kind: 'end' }, { kind: 'message', body: 'No' }];
  const clipboard = copySequenceBlocks(steps, new Set([0, 1, 2]));
  assert.equal(clipboard[0].otherwise, null);
  clipboard[1].waitFor.amount = 7;
  const pasted = appendSequenceBlocks(steps, clipboard);
  assert.equal(steps[1].waitFor.amount, 5);
  assert.deepEqual(pasted[0], steps[0]);
  assert.deepEqual(pasted[4], { kind: 'branch', segment: 'all-users', match: 5, otherwise: null });
  assert.equal(pasted[5].waitFor.amount, 7);
  assert.equal(copySequenceBlocks(steps, new Set([1, 3])), null);
  assert.equal(appendSequenceBlocks(Array(19).fill({ kind: 'end' }), clipboard), null);
  const moved = moveSequenceBlocks(steps, new Set([1, 2]), 1);
  assert.deepEqual(moved.steps.map(step => step.body || step.kind), ['branch', 'No', 'Yes', 'end']);
  assert.deepEqual([moved.steps[0].match, moved.steps[0].otherwise], [2, 1]);
  assert.equal(moveSequenceBlocks(steps, new Set([1]), -1), null);
});

test('inserting at a canvas connector shifts entry starts and keeps explicit routes attached', () => {
  const draft = {
    steps: [{ kind: 'email', subject: 'Hello' },
      { kind: 'email-open', source: 0, match: 2, otherwise: 3 },
      { kind: 'end' }, { kind: 'end' }],
    entryPaths: [{ key: 'other', start: 3 }],
  };
  const position = insertSequenceBlock(draft, { kind: 'delay', amount: 1, unit: 'days' }, { after: -1 });
  assert.equal(position, 0);
  assert.deepEqual(draft.steps.map(step => step.kind), ['delay', 'email', 'email-open', 'end', 'end']);
  assert.deepEqual(draft.steps[2], { kind: 'email-open', source: 1, match: 3, otherwise: 4 });
  assert.equal(draft.entryPaths[0].start, 4);
});

test('adding to a separate branch keeps the previous path from continuing into it', () => {
  const draft = {
    steps: [{ kind: 'branch', match: 1, otherwise: null }, { kind: 'message', body: 'Matched' }],
    entryPaths: [],
  };
  const position = insertSequenceBlock(draft, { kind: 'message', body: 'Fallback' }, { from: 0, route: 'otherwise' });
  assert.equal(position, 3);
  assert.deepEqual(draft.steps, [
    { kind: 'branch', match: 1, otherwise: 3 },
    { kind: 'message', body: 'Matched' },
    { kind: 'end' },
    { kind: 'message', body: 'Fallback' },
  ]);
});

test('SER-016 sends once using the highest-priority qualifying company linked to the contact', async t => {
  const now = Date.parse('2026-12-02T13:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const { store, workspace, contact, save, start, read } = await fixture();
  const small = await store.companies.save(1, { name: 'Small Co', webSessions: 5, plan: 'Qualifying' });
  const large = await store.companies.save(1, { name: 'Large Co', webSessions: 42, plan: 'Qualifying' });
  const excluded = await store.companies.save(1, { name: 'Excluded Co', webSessions: 999, plan: 'Ineligible' });
  await store.contacts.saveProfile(1, contact, { store: small.name }, { companies: [large.name, excluded.name] }, {});
  const segment = await store.companySegments.save(workspace, 1, undefined, {
    name: 'Qualifying companies', filter: { match: 'all', rules: [{ field: 'company:plan', operator: 'is', value: 'Qualifying' }] },
  });
  const sequence = await save({ name: 'Company usage notice', trigger: { kind: 'event', target: 'notice_due' },
    companyPriority: { segmentId: segment.id, rules: [{ field: 'webSessions', direction: 'desc' }] },
    steps: [{ kind: 'message', body: '{{company.name}} recorded {{company.webSessions}} sessions on {{company.plan}}.' }] });
  await start(sequence, now);
  for (const offset of [0, 1]) await store.events.record(1, contact, 'server', { name: 'notice_due', occurredAt: now / 1000 + offset, metadata: '{}' });
  await store.companies.save(1, { name: small.name, revision: small.revision, webSessions: 500, plan: 'Qualifying' }, small.key);
  await store.sequences.tick(now);
  const result = await read(sequence);
  assert.equal(result.sequence.entered, 1);
  assert.equal(result.sequence.sent, 1);
  assert.equal((result.activity)[0].company, large.name);
  const thread = (await store.list(1, 1)).find(row => row.contactId === contact);
  assert.deepEqual((await store.conversation(1, thread.id, 1)).messages.map(row => row.body), ['Large Co recorded 42 sessions on Qualifying.']);
  const ties = [{ key: 'y', createdAt: '2026-12-02', webSessions: 42 }, { key: 'z', createdAt: '2026-11-30', webSessions: 42 }];
  assert.equal(highestCompany(ties, [{ field: 'webSessions', direction: 'desc' }]).key, 'z');
});

test('SER-016 company variables render in the subject and body of the synthetic email job', async () => {
  const store = await openStore(':memory:', { username: 'owner' }, false, { emailMode: 'demo', from: 'desk@example.test' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const first = await store.companies.save(1, { name: 'Smaller team', size: 5 });
  const second = await store.companies.save(1, { name: 'Larger team', size: 7 });
  await store.contacts.createContact(1, { name: 'Mock recipient', email: 'mock@example.test', store: first.name,
    metadata: { role: 'User', companies: [second.name] } });
  const draft = (await store.sequences.save(workspace, 1, undefined, { name: 'Company email', trigger: { kind: 'segment', target: 'all-users' },
    companyPriority: { rules: [{ field: 'size', direction: 'desc' }] },
    steps: [{ kind: 'email', subject: 'For {{company.name}}', body: 'Your team has {{company.size}} members.' }] })).sequence;
  const now = Date.now();
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, now);
  await store.sequences.tick(now);
  const queued = await store.outbound.claimEmail(now);
  assert.equal(queued.subject, 'For Larger team');
  assert.equal(queued.body, 'Your team has 7 members.');
  await store.outbound.finishEmail(queued, null, now);
  await store.sequences.tick(now);
  assert.equal((await store.sequences.read(workspace, 1, draft.id)).sequence.sent, 1);
  assert.equal(await store.outbound.claimEmail(now), null);
});

test('SER-007 uses an open on the chosen email in this run and waits before taking the fallback', async () => {
  const from = 'desk@example.test';
  const store = await openStore(':memory:', { username: 'owner' }, false, { emailMode: 'demo', from });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const opened = await store.contacts.createContact(1, { name: 'Opened guest', email: 'opened@example.test', externalId: 'opened' });
  const unopened = await store.contacts.createContact(1, { name: 'Unopened guest', email: 'unopened@example.test', externalId: 'unopened' });
  const name = 'Onboarding message';
  const tracked = { kind: 'email', subject: name, body: 'Welcome to PlentyChat', trackOpen: true };
  const branch = { kind: 'email-open', source: 0, amount: 1, unit: 'minutes', match: 2, otherwise: 4 };
  const steps = [tracked, branch, { kind: 'message', body: 'Thanks for opening' }, { kind: 'end' },
    { kind: 'message', body: 'Follow-up for an unopened message' }];
  const create = async (title, trigger, plan) => (await store.sequences.save(workspace, 1, undefined, {
    name: title, trigger: { kind: 'event', target: trigger }, steps: plan,
  })).sequence;
  const now = Date.now();
  const publish = draft => store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, now);
  const untracked = { ...tracked, trackOpen: false };
  await assert.rejects(async () => publish(await create('Requires tracking', 'wrong', [untracked, ...steps.slice(1)])), { status: 422 });
  const sequence = await create('Choose follow-up', 'onboard', steps);
  await publish(sequence);
  const record = (id, event) => store.events.record(1, id, 'server', { name: event, occurredAt: Math.floor(now / 1000), metadata: '{}' });
  await record(opened, 'onboard');
  await record(unopened, 'onboard');
  await store.sequences.tick(now);
  const jobs = [await store.outbound.claimEmail(now), await store.outbound.claimEmail(now)];
  for (const job of jobs) await store.outbound.finishEmail(job, null, now);
  assert.ok(jobs.every(job => job.trackingToken));
  const opens = await jobs.find(job => job.contact === opened);
  const waits = await jobs.find(job => job.contact === unopened);
  assert.match(supportMailOptions(opens, { from, origin: 'http://localhost' }).html, new RegExp(`${opens.trackingToken}/open\\.png`));
  await store.sequences.tick(now);
  assert.equal((await store.list(1, 1)).length, 0);
  assert.ok(await store.outboundEngagement.track(opens.trackingToken, 'open', now + 10_000));
  await store.sequences.tick(now + 10_000);
  const transcript = async id => {
    const thread = (await store.list(1, 1)).find(row => row.contactId === id);
    return thread ? (await store.conversation(1, thread.id, 1)).messages.map(message => message.body) : [];
  };
  assert.deepEqual(await transcript(opened), ['Thanks for opening']);
  await store.sequences.tick(now + 59_999);
  assert.deepEqual(await transcript(unopened), []);
  await store.sequences.tick(now + 60_000);
  assert.deepEqual(await transcript(unopened), ['Follow-up for an unopened message']);
  await store.outboundEngagement.track(waits.trackingToken, 'open', now + 60_001);
  await store.sequences.tick(now + 60_002);
  assert.deepEqual(await transcript(unopened), ['Follow-up for an unopened message']);
  assert.equal((await store.sequences.read(workspace, 1, sequence.id)).sequence.completed, 2);
  const plain = await create('Untracked email', 'plain_notice', [untracked]);
  await publish(plain);
  await record(opened, 'plain_notice');
  await store.sequences.tick(now + 61_000);
  assert.equal((await store.outbound.claimEmail(now + 61_000)).trackingToken, null);
});
