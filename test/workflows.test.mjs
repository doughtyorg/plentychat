import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { tokenHash } from '../accounts.mjs';
import { websiteCohort } from '../workflow-website.mjs';
import { mapInOrder } from '../in-order.mjs';

const mailbox = 'support@example.test';
const makeStore = () => openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo', from: mailbox });
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const start = (store, message, email = 'customer@example.test') => store.startChat(1, { name: 'Customer', email, message, newConversation: true });
const replies = thread => thread.messages.filter(({ sender }) => sender === 'agent').map(({ body }) => body);
const effect = (kind, value) => ({ kind, value });

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>['workflows']} workflows */
async function saveFlow(workflows, flow, graph, title = flow.title) {
  return workflows.update(1, flow.id, { title, graph, revision: flow.revision });
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>['workflows']} workflows */
async function activate(workflows, flow) {
  return workflows.setLive(1, flow.id, { active: true, revision: flow.revision });
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>['workflows']} workflows */
async function actionFlow(workflows, event, channels, actions) {
  const flow = await workflows.insert(1, { template: 'scratch' });
  flow.graph.trigger = { event, channels };
  flow.graph.nodes[0].actions = actions;
  return activate(workflows, await saveFlow(workflows, flow, flow.graph));
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function email(store, wireId, body, parent, { at, address = 'email-customer@example.test' } = {}) {
  return store.emailInbox.ingest(1, mailbox, { address, name: 'Email customer', body, subject: 'Ticket',
    wireId, references: parent ? [parent] : [], ingestKey: wireId, attachments: [] }, at);
}

test('WFL-011 verifies a stored address, limits guesses, and branches on a missing address', async () => {
  const store=await makeStore();
  const {workflows,events}=store;
  const flow=await workflows.insert(1,{template:'scratch'});
  const initial={id:'verify',type:'verify-email',label:'Confirm customer email',timeoutMinutes:10,next:'ok',timeoutNext:'failed',missingNext:'missing'};
  const branches=[['ok','Email verified.'],['failed','Email could not be verified.'],['missing','We need an email address on your profile.']];
  const graph={trigger:{event:'first',channels:['chat']},entry:initial.id,nodes:[initial,...branches.map(([id,message])=>({
    id,type:'actions',label:message,actions:[effect('reply',message)],next:null,
  }))]};
  await activate(workflows,await saveFlow(workflows,flow,graph));
  const key=await events.authenticateMessenger((await events.changeKey(1,false,true)).key);
  async function conversation(id, email) {
    const account=await events.issueMessenger(key,{user_id:id,name:id,email});
    return { account, ...await store.startChat(1,{name:id,email:'browser-input@example.test',message:'Start support',messengerToken:account.messenger_token}) };
  }
  const valid=await conversation('Verify','verify@example.test');
  const invalid=await conversation('Incorrect','incorrect@example.test');
  const missing=await conversation('No stored address',undefined);
  assert.deepEqual(replies(missing.conversation),[branches[2][1]]);
  assert.equal(missing.conversation.emailVerification,undefined);
  const queue=[];
  for (let index=0;index<2;index++) {
    const row=await workflows.verification.claim(Date.now());
    assert.ok(row);
    assert.match(row.body,/\b[0-9]{6}\b/);
    queue.push(row);
    await workflows.verification.finish(row.id,false);
  }
  assert.deepEqual(new Set(queue.map(job=>job.address)),new Set(['verify@example.test','incorrect@example.test']));
  const answer=(caseData, code)=>store.verifyWidgetEmail(1,caseData.account.messenger_token,caseData.conversation.id,
    caseData.conversation.emailVerification.id,code);
  const correct=(await queue.find(job=>job.address==='verify@example.test')).body.match(/\b\d{6}\b/)[0];
  assert.equal(valid.conversation.emailVerification.address,'v•••@example.test');
  assert.equal(await (await answer(valid,correct)).result,'verified');
  assert.deepEqual(replies(await (await store.widgetSession(1,valid.account.messenger_token)).thread),[branches[0][1]]);
  assert.equal((await store.contacts.profile(1,valid.account.contact_id)).metadata.emailVerified,true);
  await assert.rejects(()=>answer(valid,correct),{status:404});
  const secret=(await queue.find(job=>job.address==='incorrect@example.test')).body.match(/\b\d{6}\b/)[0];
  const wrong=secret==='000000' ? '111111' : '000000';
  assert.equal((await answer(invalid,wrong)).thread.emailVerification.remaining,2);
  assert.equal((await answer(invalid,wrong)).thread.emailVerification.remaining,1);
  const failure=await answer(invalid,wrong);
  assert.equal(await failure.result,'failed');
  assert.deepEqual(replies(failure.thread),[branches[1][1]]);
  assert.equal(failure.thread.emailVerification,undefined);
  assert.equal((await store.contacts.profile(1,invalid.account.contact_id)).metadata.emailVerified,undefined);
  assert.equal((await store.conversation(1,valid.conversation.id,1)).messages.some(message=>message.body.includes(correct)),false);
});

test('WFL-001, WFL-018 draft round trip, invalid preview/publish and both paths before activation', async () => {
  const store = await makeStore();
  const { workflows } = store;
  let flow = await workflows.insert(1, { template: 'triage' });
  flow.graph.nodes[1].actions[0].value = 'A billing specialist can help with that.';
  flow.graph.nodes[0].otherwise = null;
  flow = await saveFlow(workflows, flow, flow.graph);
  assert.deepEqual((await workflows.detail(1, flow.id)).graph, flow.graph);
  const preview = message => workflows.preview(1, flow.id, { message, channel: 'chat', first: true });
  await assert.rejects(() => preview('Help with BILLING'), /Connect every path/);
  await assert.rejects(() => activate(workflows, flow), /Connect every path/);
  assert.equal(replies((await start(store, 'Help with billing')).conversation).length, 0);
  flow.graph.nodes[0].otherwise = 'general';
  flow = await saveFlow(workflows, flow, flow.graph);
  assert.deepEqual(((await preview('Help with BILLING')).trace).map(step => step.nodeId), ['branch', 'billing']);
  assert.deepEqual(((await preview('My account is broken')).trace).map(step => step.nodeId), ['branch', 'general']);
  assert.equal((await workflows.detail(1, flow.id)).runs.length, 0);
  flow = await activate(workflows, flow);
  assert.equal(flow.liveRevision, flow.revision);
  assert.deepEqual(replies((await start(store, 'Help with billing')).conversation), ['A billing specialist can help with that.']);

  flow.graph.nodes[1].actions[0].value = 'Still in draft';
  await saveFlow(workflows, flow, flow.graph);
  assert.deepEqual(replies((await start(store, 'Billing issue here')).conversation), ['A billing specialist can help with that.']);
});

test('WFL-002 the lead intake and user follow-up presets can be enabled independently', async () => {
  const store = await makeStore();
  const { workflows, events } = store;
  const leadPreset = await activate(workflows, await workflows.insert(1, { template: 'lead' }));
  const userPreset = await workflows.insert(1, { template: 'user' });
  const { key } = await events.changeKey(1, false, true);
  const { messenger_token: messengerToken } = await events.issueMessenger(await events.authenticateMessenger(key), {
    user_id: 'existing-customer', email: 'user@example.test', name: 'Existing user',
  });
  const lead = message => store.startChat(1, { name: 'Guest lead', email: 'lead@example.test', message, metadata: { role: 'Lead' } });
  const user = message => store.startChat(1, { name: 'Existing user', email: 'user@example.test', message, messengerToken, newConversation: true });
  const initialLead = await lead('Can you help?');
  assert.deepEqual(initialLead.conversation.replyChoices.options, ['Products and pricing', 'Something else']);
  assert.deepEqual(replies((await user('Can you help?')).conversation), []);
  assert.equal((await workflows.detail(1, leadPreset.id)).runs.length, 1);
  assert.equal((await workflows.detail(1, userPreset.id)).runs.length, 0);
  await activate(workflows, userPreset);
  assert.match(replies((await user('Another request')).conversation)[0], /share its reference number/);
});

test('WFL-003 website workflows honor URL, origin, chosen action and visitor isolation', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const draft = await workflows.insert(1, { template: 'scratch' });
  draft.graph.trigger = { event: 'element', channels: ['chat'], url: 'https://shop.example.test/pricing', match: 'exact', element: 'pricing-help' };
  draft.graph.nodes[0].actions = [effect('reply', 'Someone can help you choose a plan.')];
  await activate(workflows, await saveFlow(workflows, draft, draft.graph));
  const visitor = Buffer.alloc(32, 3).toString('base64url');
  const matching = { event: 'element', origin: 'https://shop.example.test', path: '/pricing', element: 'pricing-help' };
  const send = signal => store.startWebsiteWorkflow(1, '', visitor, signal, () => {});
  assert.equal(await (await send({ ...matching, origin: 'https://other.example.test' })).open, false);
  assert.equal(await (await send({ ...matching, path: '/settings' })).open, false);
  assert.equal(await (await send({ ...matching, element: 'shipping-help' })).open, false);
  assert.equal(await (await send({ ...matching, event: 'page' })).open, false);
  assert.equal(await (await store.widgetSession(1, 'vmsg.' + visitor)).thread, null);
  assert.equal(await (await send(matching)).open, true);
  assert.equal(await (await send(matching)).open, false);
  const thread = await (await store.widgetSession(1, 'vmsg.' + visitor)).thread;
  assert.deepEqual(replies(thread), ['Someone can help you choose a plan.']);
  assert.equal((await workflows.detail(1, draft.id)).runs.length, 1);
  assert.equal(await (await store.widgetSession(1, 'vmsg.' + Buffer.alloc(32, 7).toString('base64url'))).thread, null);
});

test('WFL-021 page workflow assigns stable original, variant and holdout cohorts with separate results', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const draft = await workflows.insert(1, { template: 'scratch' });
  draft.graph.trigger = { event: 'page', channels: ['chat'], url: 'https://shop.example.test/pricing', match: 'prefix',
    experiment: { percent: 50, holdout: false, entry: 'alternative' } };
  draft.graph.nodes[0].actions = [effect('reply', 'Original prompt')];
  draft.graph.nodes.push({ id: 'alternative', type: 'actions', label: 'Variant prompt', actions: [effect('reply', 'Variant prompt')], next: null });
  let flow = await activate(workflows, await saveFlow(workflows, draft, draft.graph));
  const signal = { event: 'page', origin: 'https://shop.example.test', path: '/pricing/plans' };
  const visitors = {};
  for (let i = 0; i < 100 && Object.keys(visitors).length < 2; i++) {
    const token = Buffer.alloc(32, i).toString('base64url');
    const cohort = websiteCohort(flow.id, 'visitor:' + tokenHash(token), flow.graph.trigger.experiment);
    visitors[cohort] ??= token;
  }
  assert.deepEqual(Object.keys(visitors).sort(), ['original', 'variant']);
  const send = token => store.startWebsiteWorkflow(1, '', token, signal, () => {});
  for (const [cohort, token] of Object.entries(visitors)) {
    assert.equal(await (await send(token)).open, true);
    assert.equal(await (await send(token)).open, false);
    assert.deepEqual(replies(await (await store.widgetSession(1, 'vmsg.' + token)).thread), [cohort === 'original' ? 'Original prompt' : 'Variant prompt']);
  }
  assert.deepEqual((await (await workflows.detail(1, flow.id)).cohorts).map(row => ({ ...row })), [
    { cohort: 'original', visitors: 1, started: 1 }, { cohort: 'variant', visitors: 1, started: 1 },
  ]);
  flow.graph.trigger.experiment = { percent: 50, holdout: true, entry: null };
  flow.graph.nodes.pop();
  flow = await activate(workflows, await saveFlow(workflows, flow, flow.graph));
  assert.equal(await (await send(visitors.variant)).open, false);
  assert.equal(await (await send(visitors.original)).open, true);
  assert.deepEqual((await (await workflows.detail(1, flow.id)).cohorts).map(row => ({ ...row })), [
    { cohort: 'holdout', visitors: 1, started: 0 }, { cohort: 'original', visitors: 1, started: 1 },
  ]);
  const preview = await workflows.preview(1, flow.id, { channel: 'chat', first: true, cohort: 'test' });
  assert.equal(preview.holdout, true);
  assert.deepEqual(preview.trace, []);
});

test('OUT-008 starts a pricing prompt only after the configured time on the same visit', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const draft = await workflows.insert(1, { template: 'scratch' });
  draft.graph.trigger = { event: 'page', channels: ['chat'], url: 'https://shop.example.test/pricing', match: 'exact', dwellSeconds: 7 };
  draft.graph.nodes[0].actions = [effect('reply', 'Need help with pricing?')];
  await activate(workflows, await saveFlow(workflows, draft, draft.graph));
  const visitor = Buffer.alloc(32, 5).toString('base64url');
  const path = { event: 'page', origin: 'https://shop.example.test', path: '/pricing' };
  const start = Date.parse('2026-12-02T16:00:00Z');
  const send = (routeId, seconds, overrides) => store.startWebsiteWorkflow(1, '', visitor,
    { ...path, routeId, ...overrides }, () => {}, new Date(start + seconds * 1000).toISOString());
  assert.equal((await send('a'.repeat(32), 0, { path: '/settings' })).retryAfter, undefined);
  assert.equal((await send('a'.repeat(32), 0)).retryAfter, 7000);
  assert.equal((await send('a'.repeat(32), 3)).retryAfter, 4000);
  assert.equal((await send('b'.repeat(32), 5)).retryAfter, 7000);
  assert.equal(await (await send('b'.repeat(32), 11)).open, false);
  assert.equal(await (await store.widgetSession(1, 'vmsg.' + visitor)).thread, null);
  assert.equal(await (await send('b'.repeat(32), 12)).open, true);
  assert.equal(await (await send('b'.repeat(32), 13)).open, false);
  assert.deepEqual(replies(await (await store.widgetSession(1, 'vmsg.' + visitor)).thread), ['Need help with pricing?']);
});

test('WFL-004 first versus any inbound message and channel restrictions', async () => {
  const store = await makeStore();
  const first = await actionFlow(store.workflows, 'first', ['chat'], [effect('note', 'First chat')]);
  const anyChat = await actionFlow(store.workflows, 'any', ['chat'], [effect('note', 'Any chat')]);
  const anyEmail = await actionFlow(store.workflows, 'any', ['email'], [effect('note', 'Any email')]);
  const { token, conversation } = await start(store, 'Question one');
  const followUp = await store.replyInWidget(1, token, 'Question two');
  assert.deepEqual(followUp.messages.map(({ body }) => body), ['Question one', 'Question two']);
  assert.deepEqual((await store.conversation(1, conversation.id, 1)).messages.map(({ body }) => body),
    ['Question one', 'First chat', 'Any chat', 'Question two', 'Any chat']);
  const thread = await email(store, '<email1@example.test>', 'Email one');
  assert.equal(await email(store, '<email2@example.test>', 'Email two', '<email1@example.test>'), thread);
  assert.equal(await email(store, '<email2@example.test>', 'Email two', '<email1@example.test>'), null);
  assert.deepEqual((await store.conversation(1, thread, 1)).messages.map(({ body }) => body), ['Email one', 'Any email', 'Email two', 'Any email']);
  assert.deepEqual((await mapInOrder([first, anyChat, anyEmail], async ({ id }) => (await store.workflows.detail(1, id)).runs.length)), [1, 2, 2]);
});

test('WFL-005 a saved audience and office hours jointly control workflow eligibility', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const wk = await store.accounts.workspaceFor(1, 1);
  const audience = await store.contactSearch.save(wk, 1, null, { name: 'Customer domain', filter: { match: 'all', rules: [
    { field: 'contact:email', operator: 'contains', value: '@example.test' },
  ] } });
  await store.officeHours.save(1, 0, { timezone: 'America/Los_Angeles', expectedMinutes: 30,
    days: [null, ['09:00', '12:00'], null, null, null, null, null] });
  const flow = await workflows.insert(1, { template: 'scratch' });
  flow.graph.trigger = { event: 'first', channels: ['email'], segment: audience.id, hours: 'inside' };
  flow.graph.nodes[0].actions = [effect('note', 'Office-hours flow')];
  await activate(workflows, await saveFlow(workflows, flow, flow.graph));
  const send = async (number, at, address) => await email(store, `<office-${number}@example.test>`, 'Same message', null, { at: new Date(at), address });
  const during = await send(1, '2026-12-07T17:01:00Z');
  const before = await send(2, '2026-12-07T16:59:00Z');
  const other = await send(3, '2026-12-07T17:01:00Z', 'other@different.test');
  const bodies = async id => (await store.conversation(1, id, 1)).messages.map(message => message.body);
  assert.deepEqual(await bodies(during), ['Same message', 'Office-hours flow']);
  assert.deepEqual(await bodies(before), ['Same message']);
  assert.deepEqual(await bodies(other), ['Same message']);
  const preview = at => workflows.preview(1, flow.id, {
    message: 'Same message', first: true, channel: 'email', audienceMatch: true, at,
  });
  assert.equal((await preview('2026-12-07T17:01:00Z')).eligible, true);
  assert.equal((await preview('2026-12-07T16:59:00Z')).eligible, false);
});

test('WFL-006, WFL-007 first-match path selects one match and all-match applies both inbox actions', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const team = await store.inboxTeams.save(1, null, { name: 'Billing', members: [1] });
  const tag = await store.contacts.tags.add(1, 'Billing query');
  const flow = await workflows.insert(1, { template: 'triage' });
  flow.graph.nodes[0].rules.push({ contains: 'urgent', next: 'general' });
  await activate(workflows, await saveFlow(workflows, flow, flow.graph));

  const rules = await workflows.insert(1, { template: 'scratch' });
  rules.graph.nodes = [{ id: 'start', type: 'rules', label: 'Assignment rules', rules: [
    { contains: 'billing', actions: [effect('team', team.id)] },
    { contains: 'urgent', actions: [effect('tag', tag.id), effect('state', 'waiting')] },
  ], next: null }];
  await activate(workflows, await saveFlow(workflows, rules, rules.graph));

  const { conversation } = await start(store, 'An URGENT billing question');
  assert.equal(conversation.status, 'waiting');
  assert.deepEqual(replies(conversation), ['Thanks for your billing question. How can we help?']);
  const thread = await store.conversation(1, conversation.id, 1);
  assert.equal(thread.teamId, team.id);
  assert.deepEqual(thread.conversationTags.map(item => item.id), [tag.id]);
  assert.deepEqual((await workflows.detail(1, rules.id)).runs[0].trace[0].matched, [0, 1]);

  await store.contacts.tags.change(1, tag.id, { archived: true });
  const next = (await start(store, 'Urgent billing again')).conversation;
  assert.equal((await store.conversation(1, next.id, 1)).teamId, null);
  assert.equal(next.status, 'open');
  assert.equal((await workflows.detail(1, rules.id)).runs[0].state, 'failed');
});

test('WFL-009 two parent flows pick up a reusable flow’s newly published content', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const child = await actionFlow(workflows, 'reusable', ['chat'], [effect('note', 'First version')]);
  const parents = (await mapInOrder(['billing', 'urgent'], async contains => {
    const flow = await workflows.insert(1, { template: 'scratch' });
    const call = { id: 'child', label: 'Shared handoff', type: 'call', workflowId: child.id, next: null };
    flow.graph.nodes = [{ id: 'start', type: 'branch', label: 'Keyword', rules: [{ contains, next: 'child' }], otherwise: 'fallback' },
      call, { id: 'fallback', type: 'rules', label: 'Skip nonmatching', rules: [{ contains, actions: [effect('note', 'Unexpected rule match')] }], next: null }];
    return activate(workflows, await saveFlow(workflows, flow, flow.graph));
  }));
  const bodies = async body => {
    const thread = (await start(store, body)).conversation;
    return (await store.conversation(1, thread.id, 1)).messages.map(message => message.body);
  };
  assert.deepEqual(await bodies('billing and urgent'), ['billing and urgent', 'First version', 'First version']);
  child.graph.nodes[0].actions[0].value = 'Updated version';
  child.graph.trigger.inbox = true;
  await activate(workflows, await saveFlow(workflows, child, child.graph));
  assert.deepEqual(await bodies('billing and urgent'), ['billing and urgent', 'Updated version', 'Updated version']);
  for (const parent of parents) assert.ok((await workflows.detail(1, parent.id)).runs[0].trace.some(step => step.workflowId === child.id));
  const chat = await start(store, 'General help');
  assert.deepEqual((await store.conversation(1, chat.conversation.id, 1)).workflowOptions.map(option => option.id), [child.id]);
  const run = await store.runInboxWorkflow(1, chat.conversation.id, 1, child.id);
  assert.deepEqual(run.messages.slice(-2).map(message => [message.sender, message.body]), [
    ['note', 'Started workflow “Untitled workflow”'], ['note', 'Updated version'],
  ]);
  assert.equal((await workflows.detail(1, child.id)).runs[0].detail, 'Started in the Inbox.');
  const other = await store.accounts.createWorkspace('Private work', 1);
  assert.equal(await store.runInboxWorkflow(other.id, chat.conversation.id, 1, child.id), null);
  await assert.rejects(async () => store.runInboxWorkflow(1, chat.conversation.id, 1, (await parents[0]).id), /unavailable/);
});

test('WFL-008 reply buttons resume the selected path and an abandoned step takes its timeout path once', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const flow = await workflows.insert(1, { template: 'scratch' });
  flow.graph.nodes = [
    { id: 'start', type: 'choice', label: 'Ask about the issue', prompt: 'Which area needs help?',
      options: [{ label: 'Billing', next: 'billing' }, { label: 'Shipping', next: 'shipping' }],
      timeoutMinutes: 1, timeoutNext: 'idle' },
    { id: 'billing', type: 'actions', label: 'Billing path', actions: [effect('reply', 'Billing selected.')], next: null },
    { id: 'shipping', type: 'actions', label: 'Shipping path', actions: [effect('reply', 'Shipping selected.')], next: null },
    { id: 'idle', type: 'actions', label: 'Timeout path', actions: [effect('note', 'Closed after reply window.'), effect('state', 'resolved')], next: null },
  ];
  await activate(workflows, await saveFlow(workflows, flow, flow.graph));
  const abandoned = await start(store, 'I need help', 'abandoned@example.test');
  const answered = await start(store, 'I need help', 'answered@example.test');
  assert.deepEqual(replies(answered.conversation), ['Which area needs help?']);
  const choice = answered.conversation.replyChoices;
  assert.deepEqual(choice.options, ['Billing', 'Shipping']);
  assert.equal((await workflows.detail(1, flow.id)).runs[0].state, 'waiting');
  await assert.rejects(() => store.replyInWidget(1, abandoned.token, null, undefined, { id: choice.id, index: 0 }), /no longer available/);
  const picked = await store.replyInWidget(1, answered.token, null, answered.conversation.messages[0].id, { id: choice.id, index: 1 });
  assert.deepEqual(picked.messages.map(message => message.body), ['I need help', 'Which area needs help?', 'Shipping', 'Shipping selected.']);
  assert.equal(picked.replyChoices, undefined);
  await assert.rejects(() => store.replyInWidget(1, answered.token, null, undefined, { id: choice.id, index: 1 }), /no longer available/);
  assert.deepEqual(await workflows.expireChoices(abandoned.conversation.replyChoices.dueAt - 1), []);
  assert.deepEqual(await workflows.expireChoices(abandoned.conversation.replyChoices.dueAt), [1]);
  assert.deepEqual(await workflows.expireChoices(abandoned.conversation.replyChoices.dueAt + 1), []);
  const idle = await store.conversation(1, abandoned.conversation.id, 1);
  assert.equal(idle.status, 'resolved');
  assert.equal(idle.messages.at(-1).body, 'Closed after reply window.');
  assert.equal((await (await store.widgetSession(1, abandoned.token)).thread).replyChoices, undefined);
  assert.equal((await (await store.widgetSession(1, answered.token)).thread).status, 'open');
  const runs = (await workflows.detail(1, flow.id)).runs;
  assert.deepEqual(runs.map(run => run.trace.at(-1).nodeId), ['shipping', 'idle']);
});

test('WFL-010 a per-run callback resumes only its own conversation and expires or rejects replays', async t => {
  const clock = Date.parse('2026-12-07T17:01:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: clock });
  const store = await makeStore();
  const { workflows } = store;
  const draft = await workflows.insert(1, { template: 'scratch' });
  draft.graph.nodes = [
    { id: 'start', type: 'callback', label: 'Wait for job', next: 'returned', timeoutMinutes: 2, timeoutNext: 'expired' },
    { id: 'returned', type: 'branch', label: 'Classify callback', rules: [{ contains: 'completed', next: 'done' }], otherwise: 'expired' },
    { id: 'done', type: 'actions', label: 'Completed job', actions: [effect('reply', 'Your request is complete.')], next: null },
    { id: 'expired', type: 'actions', label: 'Expired job', actions: [effect('note', 'Job did not finish in the response window.')], next: null },
  ];
  const live = await activate(workflows, await saveFlow(workflows, draft, draft.graph));
  const one = await start(store, 'Please check my request', 'first-wait@example.test');
  const two = await start(store, 'Please check my request', 'second-wait@example.test');
  assert.equal(one.conversation.replyChoices, undefined);
  assert.deepEqual(replies(one.conversation), []);
  assert.deepEqual(replies(two.conversation), []);
  assert.ok((await workflows.detail(1, live.id)).runs.every(run => !run.callback && run.state === 'waiting'));
  const callback = async id => (await workflows.detail(1, live.id, true)).runs.find(run => run.conversationId === id).callback;
  const firstToken = (await callback(one.conversation.id)).token;
  const secondToken = (await callback(two.conversation.id)).token;
  assert.notEqual(firstToken, secondToken);
  assert.equal(await workflows.acceptCallback(firstToken, 'completed'), 1);
  assert.deepEqual(replies(await (await store.widgetSession(1, one.token)).thread), ['Your request is complete.']);
  assert.deepEqual(replies(await (await store.widgetSession(1, two.token)).thread), []);
  assert.equal((await callback(two.conversation.id)).token, secondToken);
  await assert.rejects(() => workflows.acceptCallback(firstToken, 'completed'), /unavailable/);
  t.mock.timers.setTime(clock + 120_000);
  await assert.rejects(() => workflows.acceptCallback(secondToken, 'completed'), /unavailable/);
  assert.deepEqual(await workflows.expireChoices(Date.now()), [1]);
  assert.match((await store.conversation(1, two.conversation.id, 1)).messages.at(-1).body, /did not finish/);
  assert.ok((await workflows.detail(1, live.id, true)).runs.every(run => !run.callback && run.state === 'completed'));
});

test('WFL-012 a capacity condition uses the routing limit and sends the next conversation to overflow', async () => {
  const store = await makeStore();
  const { workflows, inboxTeams, routing } = store;
  const billing = await inboxTeams.save(1, null, { name: 'Billing', members: [1] });
  const overflow = await inboxTeams.save(1, null, { name: 'Overflow', members: [1] });
  await routing.save(1, 1, { policy: { teamId: billing.id, algorithm: 'balanced', reassignAway: false, requiredSkill: '' } });
  await routing.save(1, 1, { limit: { teamId: billing.id, userId: 1, capacity: 1 } });
  const flow = await workflows.insert(1, { template: 'triage' });
  flow.graph.nodes[0].rules = [{ condition: 'capacity', teamId: billing.id, available: true, next: 'billing' }];
  flow.graph.nodes[1].actions = [effect('team', billing.id)];
  flow.graph.nodes[2].actions = [effect('team', overflow.id)];
  const live = await activate(workflows, await saveFlow(workflows, flow, flow.graph));
  const startView = async message => await store.conversation(1, (await start(store, message)).conversation.id, 1);
  const first = await startView('Same billing question');
  assert.equal(first.teamId, billing.id);
  assert.equal(first.assignee, 1);
  assert.equal((await startView('Same billing question')).teamId, overflow.id);
  assert.equal((await workflows.detail(1, live.id)).runs[0].trace.at(-1).nodeId, 'general');
  await store.changeConversation(1, first.id, 1, { status: 'resolved' });
  assert.equal((await startView('Same billing question')).teamId, billing.id);
});

test('WFL-014 a reply-triggered workflow changes the linked customer ticket and records its state history', async () => {
  const store = await makeStore();
  const { workflows, tickets } = store;
  const type = await tickets.saveType(1, { name: 'Escalations', category: 'customer' });
  const otherType = await tickets.saveType(1, { name: 'Shipping', category: 'customer' });
  const { token, conversation } = await start(store, 'I need help with my order.');
  const linked = (await tickets.create(1, 1, { typeId: type.id, conversationId: conversation.id })).ticket;
  const other = (await tickets.create(1, 1, { typeId: otherType.id, conversationId: conversation.id })).ticket;
  await actionFlow(workflows, 'any', ['chat'], [effect('ticket-state', `${type.id}:in_progress`)]);
  const thread = await store.replyInWidget(1, token, 'This is my reply');
  assert.equal(thread.tickets.find(entry => entry.id === linked.id).state, 'In progress');
  assert.equal((await tickets.detail(1, linked.id)).ticket.state, 'in_progress');
  assert.equal((await tickets.detail(1, linked.id)).history[0].detail, 'Submitted → In progress');
  assert.equal((await tickets.detail(1, other.id)).ticket.state, 'submitted');
});

test('AGT-004 a manually launched reusable workflow attaches its refund form to the selected chat', async () => {
  const store = await makeStore();
  const { workflows, tickets } = store;
  const type = await tickets.saveType(1,{name:'Refund request',category:'customer',
    fields:[{key:'order_number',label:'Order number',kind:'text',customer:true,required:true}]});
  const flow = await workflows.insert(1,{template:'scratch'});
  flow.graph.trigger = {event:'reusable',channels:['chat'],inbox:true};
  flow.graph.nodes[0].actions = [effect('ticket-form',type.id)];
  const published = await activate(workflows,await saveFlow(workflows,flow,flow.graph,'Refund intake'));
  const { token, conversation } = await start(store,'Can you help with a refund?');
  assert.equal((await (await store.widgetSession(1,token)).thread).ticketForms,undefined);
  await store.runInboxWorkflow(1,conversation.id,1,published.id);
  const form = (await (await store.widgetSession(1,token)).thread).ticketForms[0];
  assert.equal(form.name,'Refund request');
  assert.equal(form.fields[0].label,'Order number');
  assert.equal((await workflows.detail(1,published.id)).runs[0].detail,'Started in the Inbox.');
});

test('AGT-002 a Billing macro replies, adds a billing tag and assigns the same conversation', async () => {
  const store=await makeStore();
  const team=await store.inboxTeams.save(1,null,{name:'Billing',members:[1]});
  const tag=await store.contacts.tags.add(1,'Billing');
  const draft=await store.workflows.insert(1,{template:'billingMacro'});
  draft.graph.nodes[0].actions[1].value=tag.id;
  draft.graph.nodes[0].actions[2].value=team.id;
  const macro=await activate(store.workflows,await saveFlow(store.workflows,draft,draft.graph));
  const {token,conversation}=await start(store,'Can you review my invoice?');
  const result=await store.runInboxWorkflow(1,conversation.id,1,macro.id);
  assert.equal(result.teamId,team.id);
  assert.equal(result.conversationTags[0].id,tag.id);
  assert.deepEqual(replies(await (await store.widgetSession(1,token)).thread),['Thanks for reaching out about billing. We’ll review your request.']);
});

test('WFL-016 only the surveyed workflow path can rate during its configured response window', async t => {
  const clock = Date.parse('2026-12-07T17:01:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: clock });
  const store = await makeStore();
  const { workflows } = store;
  const flow = await workflows.insert(1, { template: 'triage' });
  flow.graph.nodes[1].actions = [effect('state', 'resolved'), effect('rating', { delayMinutes: 2, windowMinutes: 3 })];
  flow.graph.nodes[2].actions = [effect('state', 'resolved')];
  const live = await activate(workflows, await saveFlow(workflows, flow, flow.graph));
  const surveyed = await start(store, 'Billing issue', 'surveyed@example.test');
  const unsurveyed = await start(store, 'Something else', 'unsurveyed@example.test');
  const expiring = await start(store, 'Another billing issue', 'expiring@example.test');
  assert.equal(surveyed.conversation.status, 'resolved');
  assert.equal(surveyed.conversation.ratingAvailable, false);
  assert.equal(unsurveyed.conversation.status, 'resolved');
  assert.equal(await store.rate(surveyed.token, 1, 5, ''), null);
  t.mock.timers.setTime(clock + 120_000);
  assert.equal((await (await store.widgetSession(1, surveyed.token)).thread).ratingAvailable, true);
  assert.equal((await (await store.widgetSession(1, unsurveyed.token)).thread).ratingAvailable, false);
  assert.equal(await store.rate(surveyed.token, 1, 5, 'Helpful'), 5);
  assert.equal(await store.rate(unsurveyed.token, 1, 5, ''), null);
  t.mock.timers.setTime(clock + 300_000);
  assert.equal((await (await store.widgetSession(1, expiring.token)).thread).ratingAvailable, false);
  assert.equal(await store.rate(expiring.token, 1, 5, ''), null);
  await workflows.setLive(1, live.id, { revision: live.revision, active: false });
  const ordinary = await start(store, 'Ordinary chat', 'ordinary@example.test');
  await store.changeConversation(1, ordinary.conversation.id, 1, { status: 'resolved' });
  assert.equal(await store.rate(ordinary.token, 1, 4, 'Good'), 4);
});

test('WFL-019, WFL-020 priority changes the visible reply, keeping background actions and comparing path counts', async () => {
  const store = await makeStore();
  const { workflows } = store;
  const triage = await activate(workflows, await workflows.insert(1, { template: 'triage' }));
  const competing = await actionFlow(workflows, 'first', ['chat'], [effect('reply', 'Competing reply')]);
  await actionFlow(workflows, 'first', ['chat'], [effect('note', 'Background action')]);
  assert.deepEqual(replies((await start(store, 'Billing A')).conversation), ['Thanks for your billing question. How can we help?']);
  await start(store, 'Help with BILLING B');
  await start(store, 'General question');
  assert.deepEqual({ ...Object.fromEntries((await (await workflows.detail(1, triage.id)).counts).map(({ nodeId, visits }) => [nodeId, visits])) },
    { billing: 2, branch: 3, general: 1 });
  await workflows.reorder(1, competing.id, 'up');
  const { conversation } = await start(store, 'Billing C');
  assert.deepEqual(replies(conversation), ['Competing reply']);
  assert.equal((await store.conversation(1, conversation.id, 1)).messages.at(-1).body, 'Background action');
  assert.equal((await workflows.detail(1, triage.id)).runs[0].state, 'skipped');
});

test('workspace isolation, stale publication, graph cycles and email validation', async () => {
  const { workflows, accounts } = await makeStore();
  const flow = await workflows.insert(1, { template: 'triage' });
  const other = await accounts.createWorkspace('Another workspace', 1);
  await assert.rejects(() => workflows.detail(other.id, flow.id), /Workflow not found/);
  flow.graph.trigger.channels.push('email');
  const mixed = await saveFlow(workflows, flow, flow.graph);
  await assert.rejects(() => activate(workflows, flow), /changed/);
  await assert.rejects(() => activate(workflows, mixed), /Messenger-only/);
  mixed.graph.trigger.channels.pop();
  mixed.graph.nodes[1].next = 'branch';
  await assert.rejects(async () => activate(workflows, await saveFlow(workflows, mixed, mixed.graph)), /Remove the loop/);
});
