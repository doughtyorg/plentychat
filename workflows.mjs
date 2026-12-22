import { readTriggerRules } from './workflow-trigger.mjs';
import { openWorkflowChoices } from './workflow-choices.mjs';
import { openWorkflowVerification } from './workflow-verification.mjs';
import { graphRequestsRating, readRatingTiming } from './workflow-ratings.mjs';
import { matchesWebsite, openWorkflowWebsite, readWebsiteTrigger, validateWebsiteTrigger, websiteCohort, websiteTrigger } from './workflow-website.mjs';
import { mapInOrder, forEachInOrder } from './in-order.mjs';

const channels = new Set(['chat', 'email']);
const slaEvents = new Set(['sla_soon', 'sla_breached']);
const callEvents = new Set(['call_connected', 'call_ended']);
const events = new Set(['first', 'any', 'reusable', 'page', 'element', ...slaEvents, ...callEvents]);
const actionTypes = new Set(['tag', 'team', 'state', 'note', 'reply', 'sla', 'ticket-state', 'ticket-form', 'rating']);
const nodeTypes = new Set(['actions', 'branch', 'rules', 'call', 'choice', 'callback', 'verify-email']);
const states = new Set(['open', 'waiting', 'resolved']);
const nodeId = /^[A-Za-z0-9_-]{1,40}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const shortText = (input, limit) => typeof input === 'string' && input.trim().length > 0 && input.length <= limit;
const validId = value => Number.isSafeInteger(value) && value > 0;
const validNodeId = value => typeof value === 'string' && nodeId.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const action = (kind, value) => ({ kind, value });

function readSlaTrigger(raw) {
  if (!slaEvents.has(raw.event)) return {};
  const { slaTarget = 'first', slaPolicy = null, leadMinutes = 5 } = raw;
  if (!['first', 'next', 'close'].includes(slaTarget)) fail(400, 'Choose an SLA target.');
  if (slaPolicy !== null && !validId(slaPolicy)) fail(400, 'Choose an SLA policy.');
  if (raw.event === 'sla_soon' && (!Number.isSafeInteger(leadMinutes) || leadMinutes < 1 || leadMinutes > 10080))
    fail(400, 'Enter a warning time from 1 to 10,080 minutes.');
  return { slaTarget, slaPolicy, ...(raw.event === 'sla_soon' && { leadMinutes }) };
}

function readCallTrigger(raw) {
  if (!callEvents.has(raw.event)) return {};
  const { callDirection = '', callOutcome = '' } = raw;
  if (!['', 'incoming', 'outgoing'].includes(callDirection) ||
      !['', 'answered', 'missed', 'abandoned', 'declined', 'canceled', 'interrupted'].includes(callOutcome) ||
      (raw.event === 'call_connected' && callOutcome)) fail(400, 'Choose an available call direction and outcome.');
  return { callDirection, callOutcome };
}

const templates = {
  triage: {
    trigger: { event: 'first', channels: ['chat'] }, entry: 'branch',
    nodes: [
      { id: 'branch', label: 'Identify billing messages', type: 'branch',
        rules: [{ contains: 'billing', next: 'billing' }], otherwise: 'general' },
      { id: 'billing', label: 'Billing reply', type: 'actions', actions: [action('reply', 'Thanks for your billing question. How can we help?')], next: null },
      { id: 'general', label: 'General reply', type: 'actions', actions: [action('reply', 'Thanks for reaching out. How can we help?')], next: null },
    ],
  },
  scratch: {
    trigger: { event: 'first', channels: ['chat'] }, entry: 'start',
    nodes: [{ id: 'start', label: 'First step', type: 'actions', actions: [], next: null }],
  },
  billingMacro: {
    trigger:{event:'reusable',channels:['chat'],inbox:true},entry:'start',
    nodes:[{id:'start',label:'Acknowledge and route to Billing',type:'actions',actions:[
      action('reply','Thanks for reaching out about billing. We’ll review your request.'),
      action('tag',''),action('team',''),
    ],next:null}],
  },
  lead: {
    trigger: { event: 'first', channels: ['chat'], segment: 'all-leads' }, entry: 'topic',
    nodes: [
      { id: 'topic', label: 'Ask what the lead needs', type: 'choice', prompt: 'What would you like to know?',
        options: [{ label: 'Products and pricing', next: 'products' }, { label: 'Something else', next: 'general' }],
        timeoutMinutes: 15, timeoutNext: 'general' },
      { id: 'products', label: 'Capture product interest', type: 'actions', actions: [
        action('note', 'Lead asked about products and pricing.'),
        action('reply', 'Tell us what you’re looking for and we’ll help you find the right option.'),
      ], next: null },
      { id: 'general', label: 'Leave for the inbox', type: 'actions', actions: [action('note', 'New lead conversation outside the product path.')], next: null },
    ],
  },
  user: {
    trigger: { event: 'first', channels: ['chat'], segment: 'all-users' }, entry: 'follow-up',
    nodes: [
      { id: 'follow-up', label: 'Collect the request reference', type: 'actions', actions: [
        action('reply', 'Thanks for getting in touch. If this is about an existing request, please share its reference number.'),
      ], next: null },
    ],
  },
};
const templateTitles = { triage: 'Message triage', scratch: 'Untitled workflow', lead: 'Lead intake', user: 'User follow-up',
  billingMacro:'Billing acknowledgment macro' };

function boundedList(value, limit, message) {
  if (!Array.isArray(value) || value.length > limit) fail(400, message);
  return value;
}

function readCondition(rule) {
  if (rule.condition === 'capacity') {
    if (rule.teamId != null && !validId(rule.teamId)) fail(400, 'Choose a team for the capacity rule.');
    if (typeof rule.available !== 'boolean') fail(400, 'Choose an available slot or no available slots.');
    return { condition: 'capacity', teamId: rule.teamId ?? null, available: rule.available };
  }
  if (typeof rule.contains !== 'string' || rule.contains.length > 200) fail(400, 'Enter a keyword of up to 200 characters.');
  return { contains: rule.contains.trim() };
}

function readTimeout(value) {
  if (value != null && (!Number.isSafeInteger(value) || value < 1 || value > 10080))
    fail(400, 'Choose a response window from 1 to 10,080 minutes.');
  return value ?? null;
}

// Drafts can contain unfinished paths. Normalize their shape independently of publish validation.
function readGraph(raw) {
  if (!object(raw) || !object(raw.trigger)) fail(400, 'Choose a workflow trigger.');
  const { event } = raw.trigger;
  const selected = boundedList(raw.trigger.channels, 2, 'Select supported channels.');
  if (!events.has(event) || selected.some(channel => !channels.has(channel))) fail(400, 'Choose a supported workflow trigger and channels.');

  const link = value => value == null || value === '' ? null : validNodeId(value) ? value : fail(400, 'Choose a valid step destination.');
  const readActions = actions => boundedList(actions, 10, 'A step allows up to ten actions.').map(item => {
    if (!object(item) || !actionTypes.has(item.kind)) fail(400, 'Choose a supported inbox action.');
    if (item.kind === 'rating') return action(item.kind, readRatingTiming(item.value));
    const value = item.value ?? '';
    if (typeof value !== 'string' && !validId(value) || typeof value === 'string' && value.length > 2_000) fail(400, 'Enter a valid action value.');
    return { kind: item.kind, value };
  });
  const ids = new Set();
  const nodes = boundedList(raw.nodes, 35, 'A workflow allows up to 35 steps.').map(node => {
    if (!object(node) || !nodeTypes.has(node.type) || !validNodeId(node.id) || ids.has(node.id)) fail(400, 'Use unique workflow steps with a supported type.');
    ids.add(node.id);
    const label = typeof node.label === 'string' ? node.label.trim() : '';
    if (label.length > 80) fail(400, 'Step names allow up to 80 characters.');
    const base = { id: node.id, type: node.type, label };
    if (node.type === 'actions') return { ...base, actions: readActions(node.actions), next: link(node.next) };
    if (node.type === 'callback') return { ...base, next: link(node.next), timeoutNext: link(node.timeoutNext),
      timeoutMinutes: readTimeout(node.timeoutMinutes) };
    if (node.type === 'verify-email') {
      const timeoutMinutes = readTimeout(node.timeoutMinutes);
      if (timeoutMinutes > 30) fail(400, 'Email verification codes expire within thirty minutes.');
      return { ...base, timeoutMinutes, next: link(node.next), timeoutNext: link(node.timeoutNext), missingNext: link(node.missingNext) };
    }
    if (node.type === 'choice') {
      const { prompt, timeoutMinutes } = node;
      if (typeof prompt !== 'string' || prompt.length > 2_000) fail(400, 'Enter a reply-button prompt of up to 2,000 characters.');
      const options = boundedList(node.options, 5, 'A choice allows up to five reply buttons.').map(option => {
        if (!object(option) || typeof option.label !== 'string' || option.label.length > 80)
          fail(400, 'Reply button labels allow up to 80 characters.');
        return { label: option.label.trim(), next: link(option.next) };
      });
      return { ...base, prompt: prompt.trim(), options, timeoutMinutes: readTimeout(timeoutMinutes), timeoutNext: link(node.timeoutNext) };
    }
    if (node.type === 'call') {
      if (node.workflowId != null && !validId(node.workflowId)) fail(400, 'Choose a reusable workflow.');
      return { ...base, workflowId: node.workflowId ?? null, next: link(node.next) };
    }
    const rules = boundedList(node.rules, 10, 'A step allows up to ten rules.').map(rule => {
      if (!object(rule)) fail(400, 'Configure each workflow rule.');
      return { ...readCondition(rule), ...(node.type === 'branch' ? { next: link(rule.next) } : { actions: readActions(rule.actions) }) };
    });
    return node.type === 'branch' ? { ...base, rules, otherwise: link(node.otherwise) } : { ...base, rules, next: link(node.next) };
  });
  return { trigger: { event, channels: [...new Set(selected)], ...readTriggerRules(raw.trigger),
      ...readSlaTrigger(raw.trigger), ...readCallTrigger(raw.trigger), ...readWebsiteTrigger(raw.trigger) },
    entry: link(raw.entry), nodes };
}

/**
 * @param {(...args: any[]) => Promise<any>} options
 * @param {(...args: any[]) => Promise<any>} load
 */
async function validateGraph(graph, id, options, load, visiting = new Set([id]), selected = graph.trigger.channels) {
  const error = message => fail(400, message);
  if (!selected.length) error('Select at least one channel.');
  if (callEvents.has(graph.trigger.event) && selected.includes('email')) error('Call triggers require the Messenger channel.');
  validateWebsiteTrigger(graph.trigger);
  if (graph.trigger.slaPolicy !== null && graph.trigger.slaPolicy !== undefined &&
      !options.slaPolicies.some(policy => policy.id === graph.trigger.slaPolicy)) error('Choose an available SLA policy.');
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (!nodes.has(graph.entry)) error('Connect the trigger to its first step.');
  const seen = new Set();
  const stack = new Set();
  const validateActions = (label, actions) => {
    if (actions.length === 0) error(`Add an action to “${label}”.`);
    for (const { kind, value } of actions) {
      if (graph.trigger.event === 'call_connected' && !['note', 'tag'].includes(kind))
        error('During a call, use private notes or tags to avoid interrupting the participants.');
      if (kind === 'team' && !options.teams.some(team => team.id === value)) error(`Choose an available team in “${label}”.`);
      if (kind === 'tag' && !options.tags.some(tag => tag.id === value && !tag.archived)) error(`Choose an active tag in “${label}”.`);
      if (kind === 'sla' && !options.slaPolicies.some(policy => policy.id === value)) error(`Choose an SLA policy in “${label}”.`);
      if (kind === 'ticket-state' && !options.ticketStates.some(state => state.id === value)) error(`Choose a customer ticket state in “${label}”.`);
      if (kind === 'ticket-form') {
        if (graph.trigger.event !== 'reusable' || !graph.trigger.inbox || visiting.size !== 1 || selected.includes('email'))
          error('Ticket forms need a Messenger-only reusable workflow launched from the Inbox.');
        if (!options.ticketForms.some(type => type.id === value)) error(`Choose a customer ticket form in “${label}”.`);
      }
      if (kind === 'state' && !states.has(value)) error(`Choose a conversation status in “${label}”.`);
      if ((kind === 'note' || kind === 'reply') && !shortText(value, 2_000)) error(`Enter a message in “${label}”.`);
      if (kind === 'reply' && selected.includes('email')) error('Chat replies require a Messenger-only trigger. Use a private note for email.');
      if (kind === 'rating' && selected.includes('email')) error('Conversation ratings require a Messenger-only trigger.');
    }
  };

  async function visit(key) {
    const node = nodes.get(key);
    if (!node) error('Connect every path to a step.');
    if (stack.has(key)) error('Remove the loop between steps.');
    if (seen.has(key)) return;
    if (!node.label) error('Name every step.');
    seen.add(key);
    stack.add(key);

    if (node.type === 'actions') validateActions(node.label, node.actions);
    if (graph.trigger.event === 'call_connected' && !['actions', 'branch', 'rules'].includes(node.type))
      error('Use background rules and actions for a connected call.');
    if (node.type === 'callback') {
      if (graph.trigger.event === 'reusable') error('Callback waits need a workflow with its own conversation trigger.');
      if (!node.timeoutMinutes) error(`Choose a callback expiration in “${node.label}”.`);
      if (!node.next) error(`Connect the callback continuation in “${node.label}”.`);
      if (node.timeoutNext) await visit(node.timeoutNext);
    }
    if (node.type === 'verify-email') {
      if (selected.includes('email') || !['first','any'].includes(graph.trigger.event))
        error('Email verification needs a Messenger conversation trigger.');
      if (!node.timeoutMinutes) error(`Choose a code expiry in “${node.label}”.`);
      if (!node.next || !node.timeoutNext || !node.missingNext) error(`Connect verified, failed, and missing-address paths in “${node.label}”.`);
      await visit(node.timeoutNext);
      await visit(node.missingNext);
    }
    if (node.type === 'choice') {
      if (selected.includes('email') || !['first', 'any'].includes(graph.trigger.event))
        error('Reply buttons require a Messenger conversation trigger.');
      if (!node.prompt || node.options.length < 2 || node.options.some(option => !option.label))
        error(`Add a prompt and at least two labeled reply buttons in “${node.label}”.`);
      if (new Set(node.options.map(option => option.label.toLowerCase())).size !== node.options.length)
        error(`Use a different label for each reply button in “${node.label}”.`);
      if (!node.timeoutMinutes) error(`Choose a response window in “${node.label}”.`);
      for (const option of node.options) await visit(option.next);
      await visit(node.timeoutNext);
    }
    if (node.type === 'branch' || node.type === 'rules') {
      if (!node.rules.length) error(`Add at least one rule to “${node.label}”.`);
      for (const rule of node.rules) {
        if (rule.condition === 'capacity' && !options.teams.some(team => team.id === rule.teamId)) error(`Choose a team for every capacity rule in “${node.label}”.`);
        if (rule.condition !== 'capacity' && !rule.contains) error(`Enter a keyword for every message rule in “${node.label}”.`);
        if (node.type === 'branch') await visit(rule.next);
        else validateActions(node.label, rule.actions);
      }
      if (node.type === 'branch') await visit(node.otherwise);
    }
    if (node.type === 'call') {
      if (visiting.has(node.workflowId)) error('Remove the loop between reusable workflows.');
      if (visiting.size >= 8) error('A workflow path can link up to seven reusable workflows.');
      const called = await load(node.workflowId);
      if (!called || called.graph.trigger.event !== 'reusable') error(`Choose a live reusable workflow in “${node.label}”.`);
      if (selected.some(channel => !called.graph.trigger.channels.includes(channel))) error(`The reusable workflow in “${node.label}” needs every trigger channel of its parent.`);
      await validateGraph(called.graph, node.workflowId, options, load, new Set([...visiting, node.workflowId]), selected);
    }
    if (node.next !== undefined && node.next !== null) await visit(node.next);
    stack.delete(key);
  }

  await visit(graph.entry);
  if (graph.trigger.experiment && !graph.trigger.experiment.holdout) {
    if (!graph.trigger.experiment.entry || graph.trigger.experiment.entry === graph.entry)
      error('Connect the alternate variant to a different starting step.');
    await visit(graph.trigger.experiment.entry);
  }
  if (seen.size !== nodes.size) error('Connect any steps outside the workflow, or remove them.');
}

/**
 * @param {(...args: any[]) => Promise<any>} load
 * @param {(...args: any[]) => Promise<any>} canAssignTeam
 */
async function traceFlow(graph, workflowId, body, channel, load, canAssignTeam, start = graph.entry) {
  const trace = [];
  const message = body.normalize('NFKC').toLowerCase();
  const matches = async rule => rule.condition === 'capacity' ? (await canAssignTeam(rule.teamId)) === rule.available
    : message.includes(rule.contains.normalize('NFKC').toLowerCase());

  async function walk(source, id, ancestors, startAt = source.entry) {
    const nodes = new Map(source.nodes.map(node => [node.id, node]));
    const visited = new Set();
    let key = startAt;
    while (key !== null) {
      if (trace.length >= 250 || visited.has(key)) fail(400, 'This workflow exceeded its execution limit.');
      visited.add(key);
      const node = nodes.get(key);
      const entry = { workflowId: id, nodeId: node.id, label: node.label, actions: [] };
      trace.push(entry);
      if (node.type === 'callback') {
        entry.callback = true;
        return;
      }
      if (node.type === 'verify-email') {
        entry.verifyEmail = true;
        return;
      }
      if (node.type === 'choice') {
        entry.actions = [action('reply', node.prompt)];
        entry.choice = node.options.map(option => option.label);
        return;
      }
      if (node.type === 'branch') {
        let rule = -1;
        for (const [index, candidate] of node.rules.entries()) if (await matches(candidate)) { rule = index; break; }
        entry.matched = rule === -1 ? [] : [rule];
        key = rule === -1 ? node.otherwise : node.rules[rule].next;
        continue;
      }
      if (node.type === 'actions') entry.actions = node.actions;
      if (node.type === 'rules') {
        entry.matched = [];
        (await forEachInOrder(node.rules, async (rule, index) => {
          if (!(await matches(rule))) return;
          entry.matched.push(index);
          entry.actions.push(...rule.actions);
        }));
      }
      if (node.type === 'call') {
        const target = await load(node.workflowId);
        if (!target || target.graph.trigger.event !== 'reusable' || !target.graph.trigger.channels.includes(channel))
          fail(409, 'A linked reusable workflow is unavailable for this channel.');
        if (ancestors.has(node.workflowId) || ancestors.size >= 8) fail(409, 'This workflow exceeded its reuse limit.');
        await walk(target.graph, node.workflowId, new Set([...ancestors, node.workflowId]));
      }
      key = node.next;
    }
  }

  await walk(graph, workflowId, new Set([workflowId]), start);
  if (channel !== 'chat' && trace.some(step => step.actions.some(item => item.kind === 'reply')))
    fail(409, 'Chat replies require Messenger.');
  return trace;
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, conversationTags: ReturnType<typeof import('./conversation-tags.mjs').openConversationTags>, workflowTriggers: ReturnType<typeof import('./workflow-trigger.mjs').openWorkflowTriggers>, workflowRatings: ReturnType<typeof import('./workflow-ratings.mjs').openWorkflowRatings>, routing: ReturnType<typeof import('./inbox-routing.mjs').openInboxRouting>, sla: ReturnType<typeof import('./sla.mjs').openSla>, tickets: ReturnType<typeof import('./tickets.mjs').openTickets>, applyAction: (...args: any[]) => Promise<any> }} options2
 */
export function openWorkflows(db, transaction, { inboxTeams, conversationTags, workflowTriggers, workflowRatings, routing, sla, tickets, applyAction, delivery }) {
  const choices = openWorkflowChoices(db);
  const verification = openWorkflowVerification(db, transaction, delivery ?? {});
  const website = openWorkflowWebsite(db);
  const summary = `id, title, position, revision, live_revision AS liveRevision, active, updated_at AS updatedAt`;
  const rows = db.prepare(`SELECT ${summary} FROM workflow_definitions WHERE workspace_id = ? ORDER BY position, id`);
  const get = db.prepare(`SELECT ${summary}, graph, live_graph AS liveGraph FROM workflow_definitions WHERE workspace_id = ? AND id = ?`);
  const live = db.prepare(`SELECT id, title, live_revision AS revision, live_graph AS graph FROM workflow_definitions
    WHERE workspace_id = ? AND active = 1 ORDER BY position, id`);
  const create = db.prepare(`INSERT INTO workflow_definitions(workspace_id,title,graph,position,created_at,updated_at)
    VALUES (?,?,?,COALESCE((SELECT max(position)+1 FROM workflow_definitions WHERE workspace_id=?),1),?,?)`);
  const save = db.prepare('UPDATE workflow_definitions SET title=?,graph=?,revision=revision+1,updated_at=? WHERE workspace_id=? AND id=?');
  const publish = db.prepare(`UPDATE workflow_definitions SET active=1,live_graph=graph,live_revision=revision,updated_at=? WHERE workspace_id=? AND id=?`);
  const pause = db.prepare('UPDATE workflow_definitions SET active=0,updated_at=? WHERE workspace_id=? AND id=?');
  const move = db.prepare('UPDATE workflow_definitions SET position=? WHERE workspace_id=? AND id=?');
  const addRun = db.prepare(`INSERT INTO workflow_runs(workflow_id,conversation_id,message_id,revision,state,trace,detail,created_at)
    VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(workflow_id,message_id) DO NOTHING`);
  const ran = db.prepare('SELECT id, state FROM workflow_runs WHERE workflow_id=? AND message_id=?');
  const previousMessage = db.prepare("SELECT 1 FROM messages WHERE conversation_id=? AND sender='customer' AND id<? LIMIT 1");
  const recentCustomer = db.prepare("SELECT body FROM messages WHERE conversation_id=? AND sender='customer' ORDER BY created_at DESC, id DESC LIMIT 1");
  const slaCustomer = db.prepare(`SELECT m.body FROM messages m
    WHERE m.conversation_id = ? AND m.sender = 'customer'
      AND NOT EXISTS (SELECT 1 FROM historical_messages h JOIN historical_cases history ON history.id = h.case_id
        JOIN intercom_import_records source ON source.workspace_id = history.workspace_id AND source.entity_type = 'message'
          AND source.local_id = CAST(m.id AS TEXT) WHERE h.message_id = m.id)
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1`);
  const timerWorkspaces = db.prepare(`SELECT DISTINCT workspace_id AS workspace FROM workflow_definitions WHERE active = 1
    AND json_extract(live_graph, '$.trigger.event') IN ('sla_soon', 'sla_breached')`);
  const activeTimers = db.prepare(`SELECT c.id, c.workspace_id AS workspaceId, c.channel, c.subject
    FROM conversations c JOIN conversation_sla s ON s.conversation_id = c.id AND s.workspace_id = c.workspace_id
    WHERE c.workspace_id = ? AND c.status <> 'resolved'`);
  const recentRuns = db.prepare(`SELECT r.id, r.conversation_id AS conversationId, r.revision,
    CASE WHEN c.id IS NULL THEN r.state ELSE 'waiting' END AS state, r.trace, r.detail, r.created_at AS createdAt
    FROM workflow_runs r LEFT JOIN workflow_choices c ON c.workflow_run_id=r.id WHERE r.workflow_id=? ORDER BY r.id DESC LIMIT 20`);
  const getRun = db.prepare('SELECT workflow_id AS workflowId, trace FROM workflow_runs WHERE id=?');
  const resumeRun = db.prepare('UPDATE workflow_runs SET state=?, trace=?, detail=? WHERE id=?');
  const counts = db.prepare(`SELECT json_extract(step.value, '$.nodeId') AS nodeId, count(*) AS visits
    FROM workflow_runs, json_each(workflow_runs.trace) AS step WHERE workflow_id=? AND revision=? AND state='completed'
    AND json_extract(step.value, '$.workflowId')=? GROUP BY nodeId`);
  const options = async workspace => ({ teams: await inboxTeams.list(workspace), tags: await conversationTags.catalog(workspace),
    ticketForms: (await tickets.types(workspace)).filter(type=>type.category==='customer' && type.fields.some(field=>field.customer))
      .map(({id,name})=>({id,name})),
    slaPolicies: await sla.catalog(workspace), ticketStates: (await tickets.types(workspace)).filter(type => type.category === 'customer')
      .flatMap(type => type.states.map(state => ({ id: `${type.id}:${state.key}`, name: `${type.name} · ${state.label}` }))) });
  const load = workspace => async id => {
    const row = id && (await get.get(workspace, id));
    return row?.active ? { graph: JSON.parse(row.liveGraph), revision: row.liveRevision } : null;
  };
  const timestamp = () => new Date().toISOString();
  const available = async workspace => (await live.all(workspace)).map(row => ({ ...row, graph: JSON.parse(row.graph) }));
  const reusable = async workspace => (await available(workspace)).filter(row => row.graph.trigger.event === 'reusable');
  const inboxChoices = async (workspace, channel) => (await reusable(workspace))
    .filter(({ graph }) => graph.trigger.inbox && graph.trigger.channels.includes(channel));

  async function detail(workspace, id, includeCallbacks = false) {
    const row = await get.get(workspace, id);
    if (!row) fail(404, 'Workflow not found.');
    const { graph, liveGraph, ...info } = row;
    const published = liveGraph ? JSON.parse(liveGraph) : null;
    const runs = (await mapInOrder((await recentRuns.all(id)), async run => {
      const callback = includeCallbacks && run.state === 'waiting' && (await choices.callbackForRun(run.id));
      return { ...run, trace: JSON.parse(run.trace), ...(callback && { callback }) };
    }));
    return { ...info, graph: JSON.parse(graph), runs,
      counts: await counts.all(id, row.liveRevision, id), cohorts: await website.counts(id, row.liveRevision),
      liveExperiment: published?.trigger.experiment ?? null,
      publishedNodes: published?.nodes.map(({ id, label }) => ({ id, label })) ?? [] };
  }

  async function insert(workspace, input) {
    const template = input?.template ?? 'scratch';
    if (!Object.hasOwn(templates, template)) fail(400, 'Choose a workflow template.');
    const title = templateTitles[template];
    const now = timestamp();
    const id = (await create.run(workspace, title, JSON.stringify(templates[template]), workspace, now, now)).lastInsertRowid;
    return detail(workspace, id);
  }

  async function update(workspace, id, input) {
    if (!shortText(input?.title, 90)) fail(400, 'Enter a workflow name of up to 90 characters.');
    const graph = readGraph(input.graph);
    return transaction(async () => {
      const current = await detail(workspace, id);
      if (input.revision !== current.revision) fail(409, 'This workflow changed. Reopen it before saving.');
      await save.run(input.title.trim(), JSON.stringify(graph), timestamp(), workspace, id);
      return detail(workspace, id);
    });
  }

  async function preview(workspace, id, input) {
    const current = await detail(workspace, id);
    const graph = input?.graph ? readGraph(input.graph) : current.graph;
    const linked = load(workspace);
    await workflowTriggers.validate(workspace, graph.trigger);
    await validateGraph(graph, id, await options(workspace), linked);
    const site = websiteTrigger(graph.trigger.event);
    if (!site && !shortText(input?.message, 8_000)) fail(400, 'Enter a preview message of up to 8,000 characters.');
    if (!graph.trigger.channels.includes(input.channel)) fail(400, 'Choose a channel enabled in this workflow.');
    if (typeof input.first !== 'boolean') fail(400, 'Choose first or follow-up message.');
    const eligible = (graph.trigger.event !== 'first' || input.first) && (await workflowTriggers.preview(workspace, graph.trigger, input));
    const at = typeof input.at === 'string' && Number.isFinite(Date.parse(input.at)) ? new Date(input.at).toISOString() : timestamp();
    const experiment = site && graph.trigger.experiment;
    const holdout = Boolean(experiment?.holdout && input.cohort === 'test');
    const start = experiment && input.cohort === 'test' ? experiment.entry : graph.entry;
    return { eligible, holdout, trace: eligible && !holdout ? (await traceFlow(graph, id, site ? '' : input.message, input.channel,
      linked, team => routing.canAssignTeam(workspace, team, at), start)) : [] };
  }

  async function setLive(workspace, id, input) {
    if (typeof input?.active !== 'boolean') fail(400, 'Choose whether to publish or pause this workflow.');
    return transaction(async () => {
      const current = await detail(workspace, id);
      if (current.revision !== input.revision) fail(409, 'This workflow changed. Reopen it before publishing.');
      if (input.active) {
        await workflowTriggers.validate(workspace, current.graph.trigger);
        await validateGraph(current.graph, id, await options(workspace), load(workspace));
        await publish.run(timestamp(), workspace, id);
      } else await pause.run(timestamp(), workspace, id);
      return detail(workspace, id);
    });
  }

  async function reorder(workspace, id, direction) {
    if (!['up', 'down'].includes(direction)) fail(400, 'Choose a priority direction.');
    return transaction(async () => {
      const ordered = await rows.all(workspace);
      const index = ordered.findIndex(row => row.id === id);
      if (index === -1) fail(404, 'Workflow not found.');
      const neighbor = ordered[index + (direction === 'up' ? -1 : 1)];
      if (neighbor) {
        await move.run(neighbor.position, workspace, id);
        await move.run(ordered[index].position, workspace, neighbor.id);
      }
      return rows.all(workspace);
    });
  }

  async function openWait(workspace, conversation, run, graph, step, now) {
    const id = await choices.open(workspace, conversation, run, graph, step.nodeId, now);
    if (!step.verifyEmail) return;
    const event=await verification.open(workspace,conversation,id,Date.parse(now));
    if (event==='opened') return;
    const wait=await choices.verification(workspace,conversation,id,Date.parse(now));
    await continueWait(wait, {entry:event==='missing' ? wait.node.missingNext : wait.node.timeoutNext, body:'',
      summary:event==='missing' ? 'Missing eligible customer email address.' : 'Email code is unavailable.'},now);
  }

  // Called by the conversation writer within its transaction. Isolate a stale live action
  // from the inbound message and record the reason the automation could not finish.
  async function runAutomated(workspace, conversation, messageId, body, channel, now, flow, linked, replyTaken, detail = null) { return transaction(async () => {
    let trace = [];
    await db.exec('SAVEPOINT workflow_run');
    try {
      trace = await traceFlow(flow.graph, flow.id, body, channel, linked, team => routing.canAssignTeam(workspace, team, now));
      const actions = trace.flatMap(step => step.actions);
      const last = trace.at(-1);
      const hasReply = Boolean(last?.verifyEmail) || actions.some(item => item.kind === 'reply');
      const wait = last?.choice || last?.callback || last?.verifyEmail;
      const conflict = wait && (await choices.pending(workspace, conversation)) ? 'Another workflow is already waiting on this conversation.'
        : hasReply && replyTaken ? 'A higher-priority workflow sent a reply.' : null;
      if (conflict) {
        await addRun.run(flow.id, conversation, messageId, flow.revision, 'skipped', JSON.stringify(trace), conflict, now);
      } else {
        if (channel === 'chat' && (await graphRequestsRating(flow.graph, linked))) await workflowRatings.manage(workspace, conversation);
        for (const item of actions) await applyAction(workspace, conversation, item, now);
        const run = await addRun.run(flow.id, conversation, messageId, flow.revision, 'completed', JSON.stringify(trace), detail, now);
        if (wait) await openWait(workspace, conversation, run.lastInsertRowid, flow.graph, last, now);
        if (hasReply) replyTaken = true;
      }
      await db.exec('RELEASE workflow_run');
    } catch (error) {
      await db.exec('ROLLBACK TO workflow_run; RELEASE workflow_run');
      if (!error.status) throw error;
      await addRun.run(flow.id, conversation, messageId, flow.revision, 'failed', JSON.stringify(trace), error.message, now);
    }
    return replyTaken;
  }); }

  async function onMessage(workspace, conversation, messageId, body, channel, now) { return transaction(async () => {
    const candidates = (await available(workspace)).filter(({ graph }) => ['first', 'any'].includes(graph.trigger.event) && graph.trigger.channels.includes(channel));
    if (!candidates.length) return;
    const first = !(await previousMessage.get(conversation, messageId));
    const linked = load(workspace);
    let replyTaken = await choices.hasCustomerPrompt(workspace, conversation);
    for (const flow of candidates) {
      if ((flow.graph.trigger.event === 'first' && !first) || (await ran.get(flow.id, messageId))
        || !(await workflowTriggers.eligible(workspace, conversation, flow.graph.trigger, now))) continue;
      replyTaken = await runAutomated(workspace, conversation, messageId, body, channel, now, flow, linked, replyTaken);
    }
  }); }

  async function onCall(workspace, conversation, event, direction, outcome, now, addNote) {
    const options = [];
    for (const flow of (await available(workspace))) {
      const { trigger } = flow.graph;
      if (trigger.event === event && (!trigger.callDirection || trigger.callDirection === direction) &&
        (!trigger.callOutcome || trigger.callOutcome === outcome) && await workflowTriggers.eligible(workspace, conversation, trigger, now)) options.push(flow);
    }
    if (!options.length) return;
    const body = direction + ' ' + outcome;
    const detail = event === 'call_connected' ? 'Messenger call connected.' : 'Messenger call ended (' + body + ').';
    const messageId = await addNote(detail);
    const linked = load(workspace);
    let replyTaken = await choices.hasCustomerPrompt(workspace, conversation);
    for (const flow of options)
      replyTaken = await runAutomated(workspace, conversation, messageId, body, 'chat', now, flow, linked, replyTaken, detail);
  }

  async function sweepSla(now) {
    const workspaces = await timerWorkspaces.all();
    if (!workspaces.length) return [];
    return transaction(async () => {
      const changed = new Set();
      const when = new Date(now).toISOString();
      for (const { workspace } of workspaces) {
        const linked = load(workspace);
        const flows = (await available(workspace)).filter(({ graph }) => slaEvents.has(graph.trigger.event));
        for (const thread of (await activeTimers.all(workspace))) {
          let replyTaken = await choices.hasCustomerPrompt(workspace, thread.id);
          let ranOnThread = false;
          let service = await sla.status(thread, now);
          for (const flow of flows) {
            const { trigger } = flow.graph;
            if (!trigger.channels.includes(thread.channel)) continue;
            if (!service || (trigger.slaPolicy && service.policyId !== trigger.slaPolicy)) continue;
            const target = service.targets.find(item => item.kind === trigger.slaTarget);
            if (!target?.customerMessageId || (await ran.get(flow.id, target.customerMessageId))) continue;
            const breached = trigger.event === 'sla_breached';
            const eligible = breached ? target.state === 'breached'
              : target.state === 'running' && target.remaining <= trigger.leadMinutes * 60_000;
            if (!eligible || !(await workflowTriggers.eligible(workspace, thread.id, trigger, when))) continue;
            const body = (await slaCustomer.get(thread.id))?.body ?? thread.subject;
            replyTaken = await runAutomated(workspace, thread.id, target.customerMessageId, body, thread.channel, when, flow, linked, replyTaken,
              breached ? 'SLA target breached.' : 'SLA target due soon.');
            service = await sla.status(thread, now);
            ranOnThread = true;
          }
          if (ranOnThread) {
            await routing.routeThread(workspace, thread.id, when, 'workflow');
            changed.add(workspace);
          }
        }
      }
      return [...changed];
    });
  }

  async function continueWait(wait, { entry, body, summary }, now) { return transaction(async () => {
    const { workspaceId: workspace, conversationId: conversation, graph, runId } = wait;
    const run = await getRun.get(runId);
    const earlier = JSON.parse(run.trace);
    await choices.dismiss(wait.id);
    const thread = await choices.thread(workspace, conversation);
    if (thread.status === 'resolved') {
      await resumeRun.run('completed', run.trace, 'Conversation closed before the workflow resumed.', runId);
      return;
    }
    let next = [];
    await db.exec('SAVEPOINT workflow_choice');
    try {
      next = await traceFlow(graph, run.workflowId, body, thread.channel, load(workspace),
        team => routing.canAssignTeam(workspace, team, now), entry);
      for (const step of next) for (const item of step.actions) await applyAction(workspace, conversation, item, now);
      await resumeRun.run('completed', JSON.stringify([...earlier, ...next]), summary, runId);
      const last = next.at(-1);
      if (last?.choice || last?.callback || last?.verifyEmail) await openWait(workspace, conversation, runId, graph, last, now);
      await db.exec('RELEASE workflow_choice');
    } catch (error) {
      await db.exec('ROLLBACK TO workflow_choice; RELEASE workflow_choice');
      if (!error.status) throw error;
      await resumeRun.run('failed', JSON.stringify([...earlier, ...next]), error.message, runId);
    }
  }); }

  async function selectReply(workspace, conversation, choiceId, index, now, append) {
    const wait = await choices.current(workspace, conversation, choiceId, Date.parse(now));
    const option = wait?.node.options[index];
    if (!option || (await choices.thread(workspace, conversation)).status === 'resolved')
      fail(409, 'This set of reply buttons is no longer available. Refresh the conversation.');
    await append(option.label);
    await continueWait(wait, { entry: option.next, body: option.label, summary: 'Customer chose “' + option.label + '”.' }, now);
    await routing.routeThread(workspace, conversation, now, 'inbound');
  }

  async function expireChoices(now) {
    if (!(await choices.due(now)).length) return [];
    return transaction(async () => {
      const changed = new Set();
      const when = new Date(now).toISOString();
      for (const wait of (await choices.due(now))) {
        await continueWait(wait, { entry: wait.node.timeoutNext, body: '',
          summary: wait.node.type === 'callback' ? 'Callback expired.' : wait.node.type === 'verify-email' ? 'Verification code expired.' : 'Response window expired.' }, when);
        await routing.routeThread(wait.workspaceId, wait.conversationId, when, 'workflow');
        changed.add(wait.workspaceId);
      }
      return [...changed];
    });
  }

  async function acceptCallback(token, body, now = Date.now()) {
    return transaction(async () => {
      const wait = await choices.callback(token, now);
      if (!wait || (await choices.thread(wait.workspaceId, wait.conversationId)).status === 'resolved')
        fail(404, 'This workflow callback is unavailable.');
      const when = new Date(now).toISOString();
      await continueWait(wait, { entry: wait.node.next, body, summary: 'Callback received.' }, when);
      await routing.routeThread(wait.workspaceId, wait.conversationId, when, 'workflow');
      return wait.workspaceId;
    });
  }

  async function verifyCode(workspace, conversation, id, code, now) {
    const wait=await choices.verification(workspace,conversation,id,now);
    if (!wait || (await choices.thread(workspace,conversation))?.status==='resolved')
      fail(404, 'This email verification is unavailable.');
    const result=await verification.check(workspace,conversation,id,code,now);
    if (result==='pending') fail(409, 'The verification email is still being sent. Try again shortly.');
    if (result==='missing') fail(404, 'This email verification is unavailable.');
    if (result==='retry') return result;
    const when=new Date(now).toISOString();
    const success=result==='verified';
    await continueWait(wait,{entry:success ? wait.node.next : wait.node.timeoutNext,body:'',
      summary:success ? 'Customer verified their email address.' : 'Email verification failed.'},when);
    await routing.routeThread(workspace,conversation,when,'workflow');
    return result;
  }

  async function runFromInbox(workspace, record, workflowId, now, writeNote, actor) { return transaction(async () => {
    const flow = (await inboxChoices(workspace, record.channel)).find(({ id }) => id === workflowId);
    if (!flow) fail(404, 'This workflow is unavailable for this conversation.');
    const linked = load(workspace);
    const trace = await traceFlow(flow.graph, flow.id, (await recentCustomer.get(record.id))?.body ?? record.subject, record.channel,
      linked, team => routing.canAssignTeam(workspace, team, now));
    const actions = trace.flatMap(step => step.actions);
    if ((await choices.hasCustomerPrompt(workspace, record.id)) && actions.some(item => item.kind === 'reply'))
      fail(409, 'Wait for the customer to use the pending reply buttons before starting this workflow.');
    const note = await writeNote('Started workflow “' + flow.title + '”');
    if (record.channel === 'chat' && (await graphRequestsRating(flow.graph, linked))) await workflowRatings.manage(workspace, record.id);
    for (const item of actions) await applyAction(workspace, record.id, item, now, actor);
    await addRun.run(flow.id, record.id, note, flow.revision, 'completed', JSON.stringify(trace), 'Started in the Inbox.', now);
    await routing.routeThread(workspace, record.id, now, 'workflow');
  }); }

  async function onWebsite(workspace, signal, identifyVisitor, createConversation, writeNote, now) { return transaction(async () => {
    const applicable = (await available(workspace)).filter(({ graph }) => matchesWebsite(graph.trigger, signal));
    if (!applicable.length) return { open: false, changed: false, assigned: false };
    const visitor = await identifyVisitor();
    if (!visitor) return { open: false, changed: false, assigned: false };
    for (const flow of applicable) {
      const { graph, id, revision } = flow;
      if (!(await workflowTriggers.eligibleContact(workspace, visitor.contactId, graph.trigger, now))) continue;
      if ((await website.seen(id, revision, visitor.key))) return { open: false, changed: false, assigned: true };
      if (graph.trigger.dwellSeconds) {
        if (!signal.routeId) return { open: false, changed: false, assigned: false };
        const retryAfter = await website.waitTime(id, revision, visitor.key, signal, graph.trigger.dwellSeconds, now);
        if (retryAfter) return { open: false, changed: false, assigned: false, retryAfter };
      }
      const cohort = websiteCohort(id, visitor.key, graph.trigger.experiment);
      if (cohort === 'holdout') {
        await website.record(id, revision, visitor.key, cohort, null, now);
        return { open: false, changed: false, assigned: true };
      }
      const conversation = await createConversation(visitor, flow.title);
      if ((await choices.pending(workspace, conversation))) return { open: false, changed: false, assigned: false };
      const anchor = await writeNote(conversation, 'Started website workflow “' + flow.title + '”');
      const source = cohort === 'variant' ? { ...flow, graph: { ...graph, entry: graph.trigger.experiment.entry } } : flow;
      const opened = await runAutomated(workspace, conversation, anchor, '', 'chat', now, source, load(workspace), false,
        graph.trigger.experiment ? 'Website visitor · ' + cohort : 'Started from the website.');
      const run = await ran.get(id, anchor);
      await website.record(id, revision, visitor.key, cohort, run.state === 'completed' ? run.id : null, now);
      await routing.routeThread(workspace, conversation, now, 'workflow');
      return { open: opened, changed: true, assigned: true };
    }
    return { open: false, changed: false, assigned: false };
  }); }

  return { list: async workspace => ({ workflows: await rows.all(workspace), reusable: (await reusable(workspace)).map(({ id, title }) => ({ id, title })),
      segments: await workflowTriggers.segments(workspace), ...await options(workspace) }),
    detail, insert, update, preview, setLive, reorder, onMessage, sweepSla,
    replyChoices: choices.visible, selectReply, expireChoices, acceptCallback, runFromInbox, onWebsite, onCall, verification, verifyCode,
    async emailPrompt(workspace, conversation, now = Date.now()) {
      const wait=await choices.verification(workspace,conversation,null,now);
      return wait ? verification.visible(workspace,conversation,wait.id,now) : null;
    },
    inboxChoices: async (workspace, channel) => (await inboxChoices(workspace, channel)).map(({ id, title }) => ({ id, title })) };
}
