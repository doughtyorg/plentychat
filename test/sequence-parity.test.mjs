import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { mapInOrder } from '../in-order.mjs';

test('SER-015 validates three weights and reports conversion for the assigned branch only', async () => {
  const store = await openStore(':memory:', {username:'admin',name:'Owner'}, false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const now = Math.floor(Date.now()/1000)*1000;
  const choices = [20,30,50].map((percent,arm)=>({percent,destination:1+arm*2}));
  const config = {name:'Onboarding experiment',trigger:{kind:'event',target:'onboard'},goal:{event:'converted',days:1},
    steps:[{kind:'experiment',paths:choices},...['Path A','Path B','Path C'].flatMap(body=>[{kind:'message',body},{kind:'end'}])]};
  const invalid = structuredClone(config);
  invalid.steps[0].paths[0].percent = 30;
  await assert.rejects(()=>store.sequences.save(workspace,1,undefined,invalid),{status:400});
  const draft = (await store.sequences.save(workspace,1,undefined,config)).sequence;
  await store.sequences.setState(workspace,1,draft.id,{state:'live',revision:draft.revision},now);
  for (let index=0;index<60;index++) {
    const contact=await store.contacts.createContact(1,{name:'Trial '+index});
    await store.events.record(1,contact,'server',{name:'onboard',occurredAt:now/1000,metadata:'{}'});
  }
  await store.sequences.tick(now);
  const before = (await store.sequences.report(1,draft.id)).experiments[0].paths;
  assert.equal(before.reduce((total,path)=>total+path.assigned,0),60);
  assert.ok(before.every(path=>path.assigned>0 && path.converted===0));
  const variant = (await store.list(1,1)).find(row=>row.preview==='Path B');
  await store.events.record(1,variant.contactId,'server',{name:'converted',occurredAt:now/1000+1,metadata:'{}'});
  assert.deepEqual((await store.sequences.report(1,draft.id)).experiments[0].paths.map(path=>path.converted),[0,1,0]);
});

test('SER-012 copies a campaign’s content and message audience while preserving its original schedule', async () => {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const workspace=await store.accounts.workspaceFor(1,1);
  const now=Date.parse('2026-12-02T14:00:00Z');
  const people=(await mapInOrder(['Acme','Other'], name=>store.contacts.createContact(1,{name,store:name,externalId:name,metadata:{role:'User'}})));
  const audience=await store.contactSearch.save(workspace,1,undefined,{name:'Acme only',filter:{match:'all',rules:[
    {field:'company:name',operator:'is',value:'Acme'},
  ]}});
  const campaign=(await store.outbound.save(workspace,1,undefined,{name:'Scheduled notice',channel:'in-app',segmentId:audience.id,
    body:'Your original notice, {{first_name|there}}.',runtime:{startAt:now+3600_000}})).message;
  await store.outbound.send(workspace,1,campaign.id,{revision:campaign.revision,eligible:1},now);
  const source=(await store.outbound.read(workspace,1,campaign.id)).message;
  const copy=(await store.sequences.save(workspace,1,undefined,{name:'Onboarding',trigger:{kind:'segment',target:'all-users'},
    steps:[{kind:'message',body:source.body,audienceSegment:source.segmentId}],stopOnReply:false})).sequence;
  assert.equal(copy.steps[0].audienceSegment,audience.id);
  assert.equal(copy.steps[0].body,source.body);
  await store.sequences.setState(workspace,1,copy.id,{state:'live',revision:copy.revision},now);
  await store.sequences.tick(now);
  assert.deepEqual((await store.list(1,1)).map(row=>row.contactId),people.slice(0,1));
  assert.match((await store.conversation(1,(await store.list(1,1))[0].id,1)).messages[0].body,/Acme/);
  await store.outbound.deliverInApp(now+3600_000);
  assert.equal((await store.outbound.read(workspace,1,campaign.id)).message.sent,1);
  assert.equal((await store.conversation(1,(await store.list(1,1))[0].id,1)).messages.length,2);
});

test('SER-009 calendar waits release different arrivals at the same instant', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const earlier = await store.contacts.createContact(1, { name: 'Earlier arrival' });
  const later = await store.contacts.createContact(1, { name: 'Later arrival' });
  const day = 86_400_000;
  const start = Date.UTC(2027, 0, 1);
  const release = start + 4 * day;
  const config = {
    name: 'Product release', trigger: { kind: 'event', target: 'signed-up' },
    steps: [{ kind: 'wait-until', at: release }, { kind: 'message', body: 'The release is live.' }],
  };
  await assert.rejects(() => store.sequences.save(workspace, 1, undefined, {
    ...config, steps: [{ kind: 'wait-until', at: 'tomorrow' }],
  }), { status: 400 });
  const draft = (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  const change = async (row, state, now) => (await store.sequences.setState(workspace, 1, row.id, {
    revision: row.revision, state,
  }, now)).sequence;
  const read = () => store.sequences.read(workspace, 1, draft.id);
  const arrive = async (contact, time) => {
    await store.events.record(1, contact, 'server', {
      name: 'signed-up', occurredAt: time / 1000, metadata: '{}',
    });
    await store.sequences.tick(time);
  };
  const live = await change(draft, 'live', start);
  await arrive(earlier, start + day);
  await arrive(later, start + 2 * day);
  assert.deepEqual(((await read()).activity).map(row => row.dueAt), [release, release]);
  const paused = await change(live, 'paused', start + 3 * day);
  await change(paused, 'live', release - 1);
  await store.sequences.tick(release - 1);
  assert.equal((await read()).sequence.sent, 0);
  await store.sequences.tick(release);
  await store.sequences.tick(release + 1);
  assert.equal((await read()).sequence.sent, 2);
  assert.deepEqual(((await read()).activity).map(row => row.finishedAt), [release, release]);
});

test('SER-004 evaluates the event audience at arrival, even before the delivery worker runs', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Shop owner', metadata: { region: 'East' } });
  const segment = await store.contactSearch.save(workspace, 1, undefined, { name: 'West region',
    filter: { match: 'all', rules: [{ field: 'contact:region', operator: 'is', value: 'West' }] } });
  const config = {
    name: 'Purchase follow-up', trigger: { kind: 'event', target: 'purchase', segment: segment.id },
    steps: [{ kind: 'message', body: 'Thanks for your purchase.' }],
  };
  const draft = (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision });
  const seconds = Math.floor(Date.now() / 1000);
  const purchase = occurredAt => store.events.record(1, contact, 'server', {
    name: 'purchase', occurredAt, metadata: '{}',
  });
  assert.equal(await purchase(seconds), true);
  await store.contacts.saveProfile(1, contact, {}, { region: 'West' }, {});
  assert.equal(await purchase(seconds), false);
  await store.sequences.tick();
  const read = async () => (await store.sequences.read(workspace, 1, draft.id)).sequence;
  assert.equal((await read()).entered, 0);
  assert.equal(await purchase(seconds + 1), true);
  await store.contacts.saveProfile(1, contact, {}, { region: 'East' }, {});
  await store.sequences.tick();
  assert.equal((await read()).entered, 1);
  assert.equal((await read()).sent, 1);
  await assert.rejects(() => store.contactSearch.deleteSegment(workspace, 1, segment.id, segment.revision), { status: 409 });
});

test('SER-026 limits a live test to testers and admits new eligible events after broadening', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const tester = await store.contacts.createContact(1, { name: 'Test contact', email: 'test@example.test' });
  const customer = await store.contacts.createContact(1, { name: 'Ordinary contact', email: 'customer@example.test' });
  const testers = await store.contactSearch.save(workspace, 1, undefined, { name: 'Testers',
    filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'test@example.test' }] } });
  const config = {
    name: 'Onboarding', trigger: { kind: 'event', target: 'installed', segment: testers.id },
    steps: [{ kind: 'message', body: 'Welcome!' }],
  };
  const draft = (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  const state = async (row, next) => (await store.sequences.setState(workspace, 1, row.id, { state: next, revision: row.revision })).sequence;
  const live = await state(draft, 'live');
  const seconds = Math.floor(Date.now() / 1000);
  const install = (contact, occurredAt) => store.events.record(1, contact, 'server', {
    name: 'installed', occurredAt, metadata: '{}',
  });
  await install(tester, seconds);
  await install(customer, seconds);
  await store.sequences.tick();
  const activity = async () => ((await store.sequences.read(workspace, 1, draft.id)).activity).map(row => [row.name, row.state, row.sent]);
  assert.deepEqual(await activity(), [['Test contact', 'completed', 1]]);
  const paused = await state(live, 'paused');
  const relaxed = (await store.sequences.save(workspace, 1, draft.id, {
    ...config, trigger: { kind: 'event', target: 'installed' }, revision: paused.revision,
  })).sequence;
  await state(relaxed, 'live');
  await install(tester, seconds + 1);
  await install(customer, seconds + 1);
  await store.sequences.tick();
  assert.deepEqual(await activity(), [['Ordinary contact', 'completed', 1], ['Test contact', 'completed', 1]]);
});

test('SER-023 records the second editor, timestamp and added step', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Workspace owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const invite = await store.accounts.invite(1, 'teammate@example.com', 'Sequence author');
  const { user } = await store.accounts.acceptInvitation(invite.token, null, null);
  const authorWorkspace = await store.accounts.workspaceFor(1, user.id);
  const config = {
    name: 'Release reminders', trigger: { kind: 'event', target: 'signup' },
    steps: [{ kind: 'message', body: 'Welcome!' }],
  };
  const { sequence: draft } = await store.sequences.save(authorWorkspace, user.id, undefined, config);
  const before = Date.now();
  const revised = await store.sequences.save(workspace, 1, draft.id, {
    ...config, revision: draft.revision, steps: [...config.steps, { kind: 'delay', amount: 1, unit: 'hours' }],
  });
  assert.deepEqual(revised.history.map(r => [r.revision, r.editor, r.changes]), [
    [2, 'Workspace owner', ['Added Step 2 (delay)']],
    [1, 'Sequence author', ['Created sequence']],
  ]);
  assert.ok(revised.history[0].changedAt >= before && revised.history[0].changedAt <= Date.now());
  const other = await store.accounts.createWorkspace('Other space', 1);
  await assert.rejects(() => store.sequences.read(other, 1, draft.id), { status: 404 });
});

test('SER-024 and SER-025 show per-message progression and contacts behind an exit', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const first = await store.contacts.createContact(1, { name: 'Completed contact' });
  const second = await store.contacts.createContact(1, { name: 'Waiting contact' });
  const third = await store.contacts.createContact(1, { name: 'Exited contact' });
  const minute = 60_000;
  const at = Date.UTC(2027, 0, 1);
  const config = { name: 'Onboarding', trigger: { kind: 'event', target: 'installed' }, stopOnReply: true,
    steps: [{ kind: 'message', body: 'Welcome' }, { kind: 'delay', amount: 1, unit: 'minutes' },
      { kind: 'message', body: 'Get started' }] };
  const draft = (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, at);
  const enroll = async (contact, now) => {
    await store.events.record(1, contact, 'server', { name: 'installed', occurredAt: now / 1000, metadata: '{}' });
    await store.sequences.tick(now);
  };
  await enroll(first, at);
  await enroll(second, at + 30_000);
  await enroll(third, at + 30_000);
  assert.equal(await store.sequences.stopOnReply(1, third, at + 32_000), true);
  await store.sequences.tick(at + minute);
  const report = await store.sequences.report(1, draft.id);
  assert.deepEqual(report.blocks.map(block => [block.description, block.pending, block.completed, block.sent]), [
    ['Welcome', 0, 3, 3], ['Get started', 1, 1, 1],
  ]);
  assert.deepEqual([report.finished, report.exited], [1, 1]);
  const people = async params => (await store.sequences.report(1, draft.id, new URLSearchParams(params))).people.records.map(row => row.name);
  assert.deepEqual(await people({ step: '2', cohort: 'pending' }), ['Waiting contact']);
  assert.deepEqual(await people({ step: '2', cohort: 'completed' }), ['Completed contact']);
  assert.deepEqual(await people({ cohort: 'exited' }), ['Exited contact']);
  await assert.rejects(() => store.sequences.report(1, draft.id, new URLSearchParams({ step: '1', cohort: 'pending' })), { status: 400 });
  await assert.rejects(async () => store.sequences.report((await store.accounts.createWorkspace('Other workspace', 1)).id, draft.id), { status: 404 });
});

test('SER-017 excludes a contact at entry and stops queued mail when a waiting contact matches', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const excluded = await store.contacts.createContact(1, { name: 'Excluded', email: 'excluded@example.test',
    metadata: { unsubscribedFromEmails: true } });
  const waiting = await store.contacts.createContact(1, { name: 'Waiting', email: 'waiting@example.test' });
  const mailReady = await store.contacts.createContact(1, { name: 'Queued', email: 'queued@example.test' });
  const exit = await store.contactSearch.save(workspace, 1, undefined, { name: 'Do not follow up',
    filter: { match: 'any', rules: [
      { field: 'contact:unsubscribedFromEmails', operator: 'true' },
      { field: 'contact:tags', operator: 'has', value: 'No follow-up' },
    ] } });
  const config = { name: 'Onboarding', trigger: { kind: 'event', target: 'installed' }, exitSegment: exit.id,
    steps: [{ kind: 'message', body: 'Welcome' }, { kind: 'delay', amount: 1, unit: 'minutes' },
      { kind: 'email', subject: 'Get started', body: 'Follow-up' }] };
  const draft = (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  const at = Date.now();
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, at);
  for (const contact of [excluded, waiting, mailReady]) {
    await store.events.record(1, contact, 'server', { name: 'installed', occurredAt: Math.floor(at / 1000), metadata: '{}' });
  }
  await store.contacts.saveProfile(1, excluded, {}, { unsubscribedFromEmails: false }, {});
  const initial = Date.now();
  await store.sequences.tick(initial);
  assert.deepEqual(((await store.sequences.read(workspace, 1, draft.id)).activity).map(r => r.name), ['Queued', 'Waiting']);
  await store.contacts.saveProfile(1, waiting, {}, { tags: ['No follow-up'] }, {});
  await store.sequences.tick(initial + 60_000);
  await store.contacts.saveProfile(1, mailReady, {}, { tags: ['No follow-up'] }, {});
  const withheld = await store.outbound.claimEmail(initial + 60_001);
  assert.equal(withheld.contact, mailReady);
  assert.equal(withheld.token, undefined);
  assert.equal(await store.outbound.claimEmail(initial + 60_002), null);
  const activity = (await store.sequences.read(workspace, 1, draft.id)).activity;
  assert.deepEqual(activity.map(r => [r.state, r.exitReason, r.sent]), [['stopped', 'segment', 1], ['stopped', 'segment', 1]]);
});

test('SER-013 sequence tag actions update a saved audience and follow a renamed tag', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const merchant = await store.contacts.createContact(1, { name: 'Merchant' });
  const tag = await store.contacts.tags.add(1, 'Onboarding');
  const audience = await store.contactSearch.save(workspace, 1, undefined, { name: 'Participants',
    filter: { match: 'all', rules: [{ field: 'contact:tags', operator: 'has', value: 'Onboarding' }] } });
  const members = async () => (await store.contactSearch.segmentAudience(1, audience.id, Date.now())).map(person => person.id);
  const draft = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Trial', trigger: { kind: 'event', target: 'trial-started' },
    steps: [{ kind: 'tag', action: 'add', tagId: tag.id }, { kind: 'message', body: 'Welcome' },
      { kind: 'delay', amount: 1, unit: 'minutes' }, { kind: 'tag', action: 'remove', tagId: tag.id }],
  })).sequence;
  await store.contacts.tags.change(1, tag.id, { name: 'Started onboarding' });
  const at = Date.now();
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, at);
  await store.events.record(1, merchant, 'server', { name: 'trial-started', occurredAt: Math.floor(at / 1000), metadata: '{}' });
  assert.deepEqual(await members(), []);
  await store.sequences.tick(at);
  assert.deepEqual(await members(), [merchant]);
  assert.deepEqual((await store.contacts.profile(1, merchant)).metadata.tags, ['Started onboarding']);
  await store.sequences.tick(at + 60_000);
  assert.deepEqual(await members(), []);
});

test('SER-018 counts in-window conversions independently of follow-up delivery', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const first = await store.contacts.createContact(1, { name: 'On-time upgrade' });
  const second = await store.contacts.createContact(1, { name: 'Late upgrade' });
  const at = Date.UTC(2027, 0, 1);
  const day = 86_400_000;
  const draft = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Upgrade guide', trigger: { kind: 'event', target: 'guide-requested' }, goal: { event: 'upgraded', days: 3 },
    steps: [{ kind: 'message', body: 'Welcome' }, { kind: 'delay', amount: 3, unit: 'days' },
      { kind: 'message', body: 'Visit your dashboard' }],
  })).sequence;
  const record = (contact, name, time) => store.events.record(1, contact, 'server', { name, occurredAt: time / 1000, metadata: '{}' });
  await record(second, 'upgraded', at - day);
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, at);
  await record(first, 'guide-requested', at);
  await record(second, 'guide-requested', at);
  await store.sequences.tick(at);
  await record(first, 'upgraded', at + day);
  await record(first, 'upgraded', at + 2 * day);
  const report = (cohort) => store.sequences.report(1, draft.id, new URLSearchParams(cohort ? { cohort } : {}));
  assert.deepEqual((await report()).goal, { converted: 1, eligible: 2 });
  assert.equal((await report()).exited, 0);
  await store.sequences.tick(at + 3 * day);
  await record(second, 'upgraded', at + 4 * day);
  assert.deepEqual((await report()).goal, { converted: 1, eligible: 2 });
  assert.equal((await report()).blocks[1].sent, 2);
  assert.deepEqual((await report('converted')).people.records.map(row => row.name), ['On-time upgrade']);
});

test('SER-019 gates a follow-up on actual completion and rejects cyclic prerequisites', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const good = await store.contacts.createContact(1, { name: 'Finished lead', metadata: { role: 'Lead' } });
  const other = await store.contacts.createContact(1, { name: 'Unenrolled lead', metadata: { role: 'Lead' } });
  const at = Date.UTC(2027, 0, 1);
  const welcome = { name: 'Onboarding', trigger: { kind: 'event', target: 'joined' },
    steps: [{ kind: 'message', body: 'Welcome' }, { kind: 'delay', amount: 1, unit: 'minutes' }] };
  const first = (await store.sequences.save(workspace, 1, undefined, welcome)).sequence;
  const next = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Follow-up', trigger: { kind: 'segment', target: 'all-leads' }, afterSequence: first.id,
    steps: [{ kind: 'message', body: 'Next steps' }],
  })).sequence;
  await assert.rejects(() => store.sequences.save(workspace, 1, first.id, { ...welcome, afterSequence: next.id, revision: first.revision }), { status: 422 });
  for (const item of [first, next]) await store.sequences.setState(workspace, 1, item.id, { state: 'live', revision: item.revision }, at);
  await store.events.record(1, good, 'server', { name: 'joined', occurredAt: at / 1000, metadata: '{}' });
  const followUp = () => store.sequences.read(workspace, 1, next.id);
  await store.sequences.tick(at);
  assert.equal((await followUp()).sequence.entered, 0);
  await store.sequences.tick(at + 60_000);
  await store.sequences.tick(at + 60_001);
  assert.deepEqual(((await followUp()).activity).map(row => row.name), ['Finished lead']);
  assert.equal((await store.contacts.profile(1, other)).name, 'Unenrolled lead');
});

test('SER-001 and SER-020 reject disconnected paths and publish a valid two-path sequence', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const matched = await store.contacts.createContact(1, { name: 'Matching customer', metadata: { region: 'West' } });
  const fallback = await store.contacts.createContact(1, { name: 'Other customer', metadata: { region: 'East' } });
  const segment = await store.contactSearch.save(workspace, 1, undefined, { name: 'West',
    filter: { match: 'all', rules: [{ field: 'contact:region', operator: 'is', value: 'West' }] } });
  const branch = { kind: 'branch', segment: segment.id, match: 1, otherwise: null };
  const config = { name: 'Connected onboarding', trigger: { kind: 'event', target: 'arrived' },
    steps: [branch, { kind: 'message', body: 'Welcome West' }, { kind: 'end' },
      { kind: 'message', body: 'Welcome East' }] };
  const draft = (await store.sequences.save(workspace, 1, undefined, config)).sequence;
  const activate = draft => store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision });
  await assert.rejects(() => activate(draft), /Step 1 requires an audience and two connected paths/);
  const fixed = (await store.sequences.save(workspace, 1, draft.id, { ...config, revision: draft.revision,
    steps: [{ ...branch, otherwise: 3 }, ...config.steps.slice(1)] })).sequence;
  assert.equal((await activate(fixed)).sequence.state, 'live');
  for (const contact of [matched, fallback]) await store.events.record(1, contact, 'server', {
    name: 'arrived', occurredAt: Math.floor(Date.now() / 1000), metadata: '{}',
  });
  await store.sequences.tick();
  const cohort = async step => (await store.sequences.report(1, draft.id, new URLSearchParams({ step, cohort: 'completed' }))).people.records;
  assert.deepEqual((await cohort('1')).map(row => row.name), ['Matching customer']);
  assert.deepEqual((await cohort('3')).map(row => row.name), ['Other customer']);
  await assert.rejects(() => store.contactSearch.deleteSegment(workspace, 1, segment.id, segment.revision), { status: 409 });
});

test('SER-003 and SER-008 enroll matching contacts once and respect a one-day wait', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  await store.contacts.createContact(1, { name: 'Existing lead', email: 'existing@example.test', metadata: { role: 'Lead' } });
  const later = await store.contacts.createContact(1, { name: 'New lead', email: 'later@example.test', metadata: { role: 'User' } });
  const at = Date.UTC(2027, 0, 1);
  const day = 86_400_000;
  const draft = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Lead starter', trigger: { kind: 'segment', target: 'all-leads' },
    steps: [{ kind: 'email', subject: 'Welcome', body: 'Hi' }, { kind: 'delay', amount: 1, unit: 'days' },
      { kind: 'message', body: 'Follow up' }],
  })).sequence;
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, at);
  const read = async () => (await store.sequences.read(workspace, 1, draft.id)).sequence;
  const deliverWelcome = async now => {
    await store.sequences.tick(now);
    const job = await store.outbound.claimEmail(now);
    assert.equal(job.subject, 'Welcome');
    await store.outbound.finishEmail(job, null, now);
    await store.sequences.tick(now);
  };
  await deliverWelcome(at);
  assert.deepEqual([(await read()).entered, (await read()).sent], [1, 1]);
  await store.contacts.saveProfile(1, later, {}, { role: 'Lead' }, {});
  await deliverWelcome(at + 1000);
  assert.deepEqual([(await read()).entered, (await read()).sent], [2, 2]);
  await store.contacts.saveProfile(1, later, {}, { role: 'User' }, {});
  await store.sequences.tick(at + 2000);
  await store.contacts.saveProfile(1, later, {}, { role: 'Lead' }, {});
  await store.sequences.tick(at + day - 1);
  assert.deepEqual([(await read()).entered, (await read()).sent], [2, 2]);
  await store.sequences.tick(at + day);
  assert.deepEqual([(await read()).entered, (await read()).sent], [2, 3]);
  await store.sequences.tick(at + day + 1000);
  assert.deepEqual([(await read()).entered, (await read()).sent], [2, 4]);
});

test('SER-022 changes a live wait using the participant’s original arrival time', async () => {
  const store = await openStore(':memory:', { username: 'test', name: 'Test Agent' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Waiting participant' });
  const at = Date.UTC(2027, 0, 1);
  const minute = 60_000;
  const draft = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Follow-up', trigger: { kind: 'event', target: 'joined' },
    steps: [{ kind: 'message', body: 'Hello' }, { kind: 'delay', amount: 10, unit: 'minutes' },
      { kind: 'message', body: 'Reminder' }],
  })).sequence;
  const live = (await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, at)).sequence;
  await store.events.record(1, contact, 'server', { name: 'joined', occurredAt: at / 1000, metadata: '{}' });
  await store.sequences.tick(at);
  const revision = { index: 1, revision: live.revision, amount: 5, unit: 'minutes' };
  const change = await store.sequences.changeLiveWait(workspace, 1, live.id, revision, at + 4 * minute);
  assert.deepEqual([change.sequence.state, change.activity[0].dueAt], ['live', at + 5 * minute]);
  await assert.rejects(() => store.sequences.changeLiveWait(workspace, 1, live.id, revision), { status: 412 });
  await store.sequences.tick(at + 5 * minute - 1);
  assert.equal((await store.sequences.read(workspace, 1, live.id)).sequence.sent, 1);
  await store.sequences.tick(at + 5 * minute);
  assert.equal((await store.sequences.read(workspace, 1, live.id)).sequence.sent, 2);
});
