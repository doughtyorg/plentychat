import { slaTargetLabels } from './report-fields.js';

const triggerLabels = { first: 'First customer message', any: 'Any customer message', reusable: 'Reusable workflow',
  page: 'Website page visit', element: 'Website control clicked',
  sla_soon: 'SLA target due soon', sla_breached: 'SLA target breached',
  call_connected: 'Messenger call connects', call_ended: 'Messenger call participants leave' };
const hoursLabels = { inside: 'During workspace office hours', outside: 'Outside workspace office hours' };
const channelLabels = { chat: 'Messenger', email: 'Email' };
const nodeLabels = { actions: 'Actions', branch: 'First-match branch', rules: 'Apply all matching rules', call: 'Link reusable workflow',
  choice: 'Ask with reply buttons', callback: 'Wait for callback', 'verify-email': 'Verify email address' };
const actionLabels = { note: 'Add private note', reply: 'Send Messenger reply', team: 'Assign team', tag: 'Add conversation tag',
  state: 'Set conversation status', sla: 'Apply SLA policy', 'ticket-state': 'Set linked customer ticket state', 'ticket-form': 'Send customer ticket form',
  rating: 'Ask for a conversation rating' };
const statusLabels = { open: 'Open', waiting: 'Waiting', resolved: 'Closed' };
const pairs = obj => Object.entries(obj);
const ending = 'End workflow';
const websiteEvents = new Set(['page', 'element']);
const callEvents = new Set(['call_connected', 'call_ended']);
const callDirections = [['incoming', 'Incoming'], ['outgoing', 'Outgoing']];
const callOutcomes = [['answered', 'Answered'], ['missed', 'Missed'], ['abandoned', 'Abandoned'],
  ['declined', 'Declined'], ['canceled', 'Canceled'], ['interrupted', 'Interrupted']];
const cohortLabels = { original: 'Original', variant: 'Variant', holdout: 'Holdout' };
const nodeIcons = { trigger: ['am-bolt', 'entry'], actions: ['check', 'action'], branch: ['sequence', 'logic'], rules: ['am-rules', 'logic'],
  call: ['workflow', 'action'], choice: ['chat', 'message'], callback: ['reopen', 'timing'], 'verify-email': ['am-mail', 'message'] };
const typeWell = type => {
  const [name, tone] = nodeIcons[type] ?? ['check', 'exit'];
  return `<span class="auto-well workflow-well" data-tone="${tone}"><span class="icon i-${name}" aria-hidden="true"></span></span>`;
};

function workflowLayout(graph) {
  const links = new Map(graph.nodes.map(node => [node.id,
    node.type === 'branch' ? [...node.rules.map(rule => rule.next), node.otherwise]
      : node.type === 'choice' ? [...node.options.map(option => option.next), node.timeoutNext] : [node.next, node.timeoutNext, node.missingNext]]));
  links.set('', [graph.entry, graph.trigger.experiment?.entry]);
  const levels = new Map([['', 0]]);
  const edges = [];
  const queue = [''];
  for (const from of queue) {
    for (const to of new Set(links.get(from))) {
      if (!to || !links.has(to)) continue;
      edges.push([from, to]);
      if (levels.has(to)) continue;
      levels.set(to, levels.get(from) + 1);
      queue.push(to);
    }
  }
  const layers = [];
  for (const [id, level] of levels) (layers[level] ??= []).push(id);
  return { layers, edges, unconnected: graph.nodes.filter(node => !levels.has(node.id)) };
}

export function initWorkflows({ api, escape, notice }) {
  const root = document.querySelector('#workflows-view');
  const sidebar = root.querySelector('#workflow-list');
  const content = root.querySelector('#workflow-content');
  const preview = root.querySelector('#workflow-preview');
  const previewResult = preview.querySelector('#workflow-preview-result');
  const form = preview.querySelector('form');
  const newButton = root.querySelector('[data-workflow="new"]');
  let workspace;
  let selected;
  let flow;
  let dirty = false;
  let catalog;
  let loadEpoch = 0;
  let busy = false;

  const isOwner = () => workspace?.role === 'owner';
  const path = (id = '', suffix = '') => `/api/workspaces/${workspace.id}/workflows${id ? '/' + id : ''}${suffix}`;
  const step = () => flow?.graph.nodes.find(node => node.id === selected);
  const locked = () => isOwner() ? '' : 'disabled';
  const option = (value, label, chosen) => `<option value="${escape(value)}"${String(value) === String(chosen ?? '') ? ' selected' : ''}>${escape(label)}</option>`;
  const options = (items, chosen, prompt) => (prompt ? option('', prompt, chosen) : '') + items.map(([value, label]) => option(value, label, chosen)).join('');
  const stepOptions = (chosen, prompt = ending, except = null) =>
    options(flow.graph.nodes.filter(node => node.id !== except).map(node => [node.id, node.label || 'Untitled step']), chosen, prompt);
  const button = (command, label, attributes = '') => `<button class="button" type="button" data-workflow="${command}" ${attributes}>${label}</button>`;
  const status = record => record.active ? 'Live' : record.liveRevision ? 'Paused' : 'Draft';

  function activateForm() {
    preview.querySelector('button[type="submit"]').disabled = !flow.graph.trigger.channels.length;
  }

  function renderList() {
    newButton.hidden = !isOwner();
    const rows = catalog?.workflows ?? [];
    if (catalog && !rows.length) {
      sidebar.innerHTML = `<div class="workflow-list-empty">
        <p>${isOwner() ? 'No workflows yet. Automate routing, replies, and follow-ups for new conversations.' : 'No workflows yet. Workspace owners can create them.'}</p>
        ${isOwner() ? '<button class="workflow-list-new" type="button" data-workflow="new"><span class="icon i-am-plus" aria-hidden="true"></span>New workflow</button>' : ''}
      </div>`;
      return;
    }
    sidebar.innerHTML = rows.map((record, index, rows) => `
      <div class="workflow-row">
        <button class="workflow-option" type="button" data-workflow="open" data-id="${record.id}" aria-pressed="${flow?.id === record.id}">
          <span class="workflow-dot" data-state="${status(record).toLowerCase()}" aria-hidden="true"></span>
          <strong>${escape(record.title)}</strong><span class="visually-hidden">${status(record)}</span>
        </button>
        ${isOwner() && rows.length > 1 ? `<div class="workflow-priority">
          ${button('up', '↑', `data-id="${record.id}" aria-label="Raise priority for ${escape(record.title)}" ${index === 0 ? 'disabled' : ''}`)}
          ${button('down', '↓', `data-id="${record.id}" aria-label="Lower priority for ${escape(record.title)}" ${index === rows.length - 1 ? 'disabled' : ''}`)}
        </div>` : ''}
      </div>`).join('');
  }

  function renderStart() {
    content.dataset.mode = 'start';
    const owner = isOwner();
    const hasWorkflows = Boolean(catalog?.workflows?.length);
    content.innerHTML = `<div class="workflow-start">
      <header class="desk-page-header workflow-start-header">
        <div><h2 class="desk-page-title">${owner ? 'Create a workflow' : 'Workflows'}</h2>
          <p class="desk-page-description">${owner ? 'Automate how conversations are routed, answered, and followed up. Start from a template or build your own.' :
            hasWorkflows ? 'Select a workflow to see how it routes and answers conversations.' : 'Workspace owners can create workflows that route and answer conversations.'}</p></div>
      </header>
      ${owner ? `<h3 class="workflow-gallery-heading">Templates</h3>
      <div class="workflow-templates">
        <button class="workflow-template" type="button" data-workflow="create" data-template="triage">
          <span class="workflow-template-illustration is-triage" aria-hidden="true"><i></i><i></i><i></i></span>
          <strong>Message triage</strong><span>Route billing messages and other requests down two paths.</span>
        </button>
        <button class="workflow-template" type="button" data-workflow="create" data-template="scratch">
          <span class="workflow-template-illustration is-blank" aria-hidden="true"><i></i><i></i></span>
          <strong>Start from scratch</strong><span>Connect a trigger and build your own paths.</span>
        </button>
        <button class="workflow-template" type="button" data-workflow="create" data-template="billingMacro">
          <span class="workflow-template-illustration is-chain" aria-hidden="true"><i></i><i></i><i></i></span>
          <strong>Billing acknowledgment macro</strong><span>Send an acknowledgment, add a tag, and assign a team from the Inbox.</span>
        </button>
      </div>
      <h3 class="workflow-gallery-heading">Messenger presets</h3>
      <div class="workflow-templates">
        <button class="workflow-template" type="button" data-workflow="create" data-template="lead">
          <span class="workflow-template-illustration is-choice" aria-hidden="true"><i></i><i></i><i></i></span>
          <strong>Lead intake</strong><span>Ask a new lead what they’re interested in.</span>
        </button>
        <button class="workflow-template" type="button" data-workflow="create" data-template="user">
          <span class="workflow-template-illustration is-choice is-input" aria-hidden="true"><i></i><i></i><i></i></span>
          <strong>User follow-up</strong><span>Ask existing users for a reference number at the start of a conversation.</span>
        </button>
      </div>` : `<div class="desk-empty workflow-viewer-empty">
        <span class="desk-empty-icon"><span class="icon i-workflow" aria-hidden="true"></span></span>
        <h3>${hasWorkflows ? 'Select a workflow' : 'No workflows yet'}</h3>
        <p>${hasWorkflows ? 'Choose a workflow from the list to view its steps.' : 'When an owner creates a workflow, it appears here.'}</p>
      </div>`}
    </div>`;
  }

  function renderCanvas() {
    const target = content.querySelector('.workflow-map');
    const { layers, edges, unconnected } = workflowLayout(flow.graph);
    const makeCard = id => {
      const node = flow.graph.nodes.find(item => item.id === id);
      const label = node?.label || (node ? 'Untitled step' : triggerLabels[flow.graph.trigger.event]);
      const type = node ? nodeLabels[node.type] : 'Trigger';
      return `<button class="workflow-card" type="button" data-workflow="inspect" data-step="${escape(id)}"
        aria-pressed="${selected === id}" data-type="${node?.type ?? 'trigger'}">
        ${typeWell(node?.type ?? 'trigger')}
        <span class="workflow-card-copy"><small>${type}</small><strong>${escape(label)}</strong></span>
        ${node?.type === 'branch' ? `<span class="workflow-card-meta">${node.rules.length + 1} paths</span>` : ''}
        ${node?.type === 'choice' ? `<span class="workflow-card-meta">${node.options.length} replies · 1 timeout path</span>` : ''}
      </button>`;
    };
    target.innerHTML = `<div class="workflow-map-body">
      <div class="workflow-wires" aria-hidden="true"></div>
      ${layers.map(layer => `<div class="workflow-layer">${layer.map(makeCard).join('')}</div>`).join('')}
      ${unconnected.length ? `<div class="workflow-disconnected"><p>Unconnected steps</p><div class="workflow-layer">${unconnected.map(({ id }) => makeCard(id)).join('')}</div></div>` : ''}
    </div>`;
    const canvas = target.querySelector('.workflow-map-body');
    const wires = target.querySelector('.workflow-wires');
    const cards = new Map([...target.querySelectorAll('.workflow-card')].map(card => [card.dataset.step, card]));
    const draw = () => {
      const frame = canvas.getBoundingClientRect();
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('width', frame.width);
      svg.setAttribute('height', frame.height);
      for (const [from, to] of edges) {
        const a = cards.get(from).getBoundingClientRect();
        const b = cards.get(to).getBoundingClientRect();
        const x1 = (a.left + a.right) / 2 - frame.left;
        const y1 = a.bottom - frame.top;
        const x2 = (b.left + b.right) / 2 - frame.left;
        const y2 = b.top - frame.top;
        const bend = Math.max(24, Math.abs(y2 - y1) / 2);
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2 - 3}` +
          ` M ${x2 - 4} ${y2 - 8} L ${x2} ${y2 - 3} L ${x2 + 4} ${y2 - 8}`);
        svg.append(path);
      }
      wires.replaceChildren(svg);
    };
    observer.disconnect();
    observer.observe(canvas);
    drawWires = draw;
    draw();
  }

  let drawWires = () => {};
  const observer = new ResizeObserver(() => drawWires());

  function actionValue(item) {
    const { kind, value } = item;
    if (kind === 'note' || kind === 'reply') return `<textarea rows="2" maxlength="2000" data-field="value" aria-label="${actionLabels[kind]}" placeholder="Write the message" ${locked()}>${escape(value)}</textarea>`;
    if (kind === 'rating') return `<label>Delay in minutes<input type="number" data-field="rating-delay" min="0" max="10080" value="${escape(value.delayMinutes)}" ${locked()}></label>
      <label>Response window in minutes<input type="number" data-field="rating-window" min="1" max="43200" value="${escape(value.windowMinutes)}" ${locked()}></label>`;
    const menu = kind === 'team' ? catalog.teams.map(team => [team.id, team.name])
      : kind === 'tag' ? catalog.tags.filter(tag => !tag.archived).map(tag => [tag.id, tag.name])
      : kind === 'sla' ? catalog.slaPolicies.map(policy => [policy.id, policy.name])
      : kind === 'ticket-state' ? catalog.ticketStates.map(state => [state.id, state.name])
      : kind === 'ticket-form' ? catalog.ticketForms.map(type=>[type.id,type.name])
      : pairs(statusLabels);
    return `<select data-field="value" aria-label="${actionLabels[kind]}" ${locked()}>${options(menu, value, 'Choose…')}</select>`;
  }

  function editorActions(actions, ruleIndex = '') {
    const types = pairs(actionLabels).filter(([kind]) => !['reply', 'rating'].includes(kind) || !flow.graph.trigger.channels.includes('email') ||
      actions.some(item => item.kind === kind));
    return `<div class="workflow-effects" data-rule-actions="${ruleIndex}">${actions.map((item, index) => `
      <div class="workflow-effect" data-effect="${index}">
        <div class="workflow-inline">
          <select data-field="kind" aria-label="Action type ${index + 1}" ${locked()}>${options(types, item.kind)}</select>
          ${isOwner() ? button('remove-action', '×', 'aria-label="Remove action"') : ''}
        </div>
        ${actionValue(item)}
      </div>`).join('')}
      ${isOwner() ? button('add-action', 'Add action', actions.length >= 10 ? 'disabled' : '') : ''}
    </div>`;
  }

  function ruleCondition(rule) {
    const selected = rule.condition === 'capacity' ? 'capacity' : 'message';
    return `<label>Condition<select data-field="rule-condition" aria-label="Condition type" ${locked()}>
      ${options([['message', 'Message contains'], ['capacity', 'Team capacity']], selected)}
    </select></label>
    ${selected === 'message' ? `<label>Message contains<input data-field="contains" value="${escape(rule.contains)}" maxlength="200" ${locked()}></label>`
      : `<label>Team<select data-field="rule-team" aria-label="Capacity team" ${locked()}>${options(catalog.teams.map(({ id, name }) => [id, name]), rule.teamId, 'Choose a team')}</select></label>
        <label>Capacity<select data-field="rule-capacity" aria-label="Team capacity" ${locked()}>${options([['available', 'Has an available slot'], ['full', 'Has no available slots']], rule.available ? 'available' : 'full')}</select></label>`}`;
  }

  function choiceFields(node) {
    return `<label>Prompt<textarea rows="2" data-field="choice-prompt" maxlength="2000" ${locked()}>${escape(node.prompt)}</textarea></label>
      <div class="workflow-rule-list">${node.options.map((item, index) => `
        <div class="workflow-rule" data-choice-index="${index}">
          ${isOwner() ? `<div class="workflow-rule-buttons">${button('remove-choice', '×', 'aria-label="Remove reply button"')}</div>` : ''}
          <label>Reply button label<input data-field="choice-label" value="${escape(item.label)}" maxlength="80" ${locked()}></label>
          <label>Go to<select data-field="choice-next" ${locked()}>${stepOptions(item.next, 'Choose a step', node.id)}</select></label>
        </div>`).join('')}
        ${isOwner() ? button('add-choice', 'Add reply button', node.options.length >= 5 ? 'disabled' : '') : ''}
      </div>
      <label>Response window in minutes<input type="number" min="1" max="10080" data-field="choice-timeout" value="${node.timeoutMinutes ?? ''}" ${locked()}></label>
      <label>After the response window<select data-field="choice-expire" ${locked()}>${stepOptions(node.timeoutNext, 'Choose a timeout path', node.id)}</select></label>`;
  }

  function websiteFields(trigger) {
    if (!websiteEvents.has(trigger.event)) return '';
    const { experiment } = trigger;
    return `<label>Website URL<input data-field="url" type="url" maxlength="1000" value="${escape(trigger.url)}" placeholder="https://shop.example/help" ${locked()}></label>
      <label>URL match<select data-field="match" ${locked()}>${options([['exact', 'Exact path'], ['prefix', 'Path and subpaths']], trigger.match ?? 'exact')}</select></label>
      ${trigger.event === 'element' ? `<label>Website control label<input data-field="element" maxlength="60" value="${escape(trigger.element)}" placeholder="pricing-help" ${locked()}></label>
        <p class="workflow-field-help">Add <code>data-bettercom-workflow="${escape(trigger.element || 'pricing-help')}"</code> to the control on the website.</p>` :
        `<label>Seconds on page<input data-field="dwellSeconds" type="number" min="0" max="300" step="1" value="${trigger.dwellSeconds ?? 0}" ${locked()}></label>
        <fieldset class="workflow-experiment"><legend>Experiment</legend>
          <label>Traffic split<select data-field="experiment" ${locked()}>${options([['off', 'Off'], ['variant', 'Original and variant'], ['holdout', 'Original and holdout']], experiment ? (experiment.holdout ? 'holdout' : 'variant') : 'off')}</select></label>
          ${experiment ? `<label>Test cohort percentage<input data-field="experiment-percent" type="number" min="1" max="99" value="${experiment.percent ?? ''}" ${locked()}></label>
            ${experiment.holdout ? '' : `<label>Variant starts at<select data-field="experiment-entry" ${locked()}>${stepOptions(experiment.entry, 'Choose a step', flow.graph.entry)}</select></label>`}` : ''}
        </fieldset>`}`;
  }

  function editor() {
    const node = step();
    if (!node) return `<h3 class="workflow-inspector-title">${typeWell('trigger')}<span>Trigger</span></h3>
      <label>Event<select data-field="event" ${locked()}>${options(pairs(triggerLabels).filter(([event]) =>
        !callEvents.has(event) || workspace?.calls || event === flow.graph.trigger.event), flow.graph.trigger.event)}</select></label>
      <fieldset class="workflow-channels" ${locked()}><legend>Channels</legend>
        ${pairs(channelLabels).map(([value, label]) => `<label><input type="checkbox" data-field="channel" value="${value}"
          ${flow.graph.trigger.channels.includes(value) ? 'checked' : ''}
          ${websiteEvents.has(flow.graph.trigger.event) || callEvents.has(flow.graph.trigger.event) ? 'disabled' : ''}> ${label}</label>`).join('')}
      </fieldset>
      ${callEvents.has(flow.graph.trigger.event) ? `
        <label>Call direction<select data-field="callDirection" ${locked()}>${options(callDirections, flow.graph.trigger.callDirection, 'Any direction')}</select></label>
        ${flow.graph.trigger.event === 'call_ended' ? `<label>Call outcome<select data-field="callOutcome" ${locked()}>
          ${options(callOutcomes, flow.graph.trigger.callOutcome, 'Any outcome')}</select></label>` : ''}` : ''}
      ${flow.graph.trigger.event === 'reusable' ? `
        <label class="workflow-toggle"><input type="checkbox" data-field="inbox" ${flow.graph.trigger.inbox ? 'checked' : ''} ${locked()}> Allow teammates to run from the Inbox</label>` : `
        <label>Audience<select data-field="segment" aria-label="Audience" ${locked()}>${options(catalog.segments.map(({ id, name }) => [id, name]), flow.graph.trigger.segment, 'All contacts')}</select></label>
        <label>Schedule<select data-field="hours" aria-label="Schedule" ${locked()}>${options(pairs(hoursLabels), flow.graph.trigger.hours, 'Any time')}</select></label>`}
      ${flow.graph.trigger.event.startsWith('sla_') ? `
        <label>SLA target<select data-field="slaTarget" ${locked()}>${options(pairs(slaTargetLabels), flow.graph.trigger.slaTarget ?? 'first')}</select></label>
        <label>SLA policy<select data-field="slaPolicy" ${locked()}>${options(catalog.slaPolicies.map(policy => [policy.id, policy.name]), flow.graph.trigger.slaPolicy, 'Any policy')}</select></label>
        ${flow.graph.trigger.event === 'sla_soon' ? `<label>Working minutes before the deadline<input data-field="leadMinutes" type="number" min="1" max="10080" value="${flow.graph.trigger.leadMinutes ?? 5}" ${locked()}></label>` : ''}` : ''}
      ${websiteFields(flow.graph.trigger)}
      <label>Start at<select data-field="entry" ${locked()}>${stepOptions(flow.graph.entry, 'Choose a step')}</select></label>`;
    const fields = `<h3 class="workflow-inspector-title">${typeWell(node.type)}<span>${nodeLabels[node.type]}</span></h3>
      <label>Step name<input data-field="label" value="${escape(node.label)}" maxlength="80" ${locked()}></label>`;
    if (node.type === 'choice') return fields + choiceFields(node) + (isOwner() ? button('remove-step', 'Remove step') : '');
    if (node.type === 'verify-email') return fields + `
      <p class="workflow-field-help">Email a six-digit code to the signed-in customer’s stored address.</p>
      <label>Code expires after (minutes)<input type="number" min="1" max="30" data-field="choice-timeout" value="${node.timeoutMinutes ?? ''}" ${locked()}></label>
      <label>When verified<select data-field="next" ${locked()}>${stepOptions(node.next, 'Choose a step', node.id)}</select></label>
      <label>When failed or expired<select data-field="choice-expire" ${locked()}>${stepOptions(node.timeoutNext, 'Choose a step', node.id)}</select></label>
      <label>When address is missing<select data-field="missingNext" ${locked()}>${stepOptions(node.missingNext, 'Choose a step', node.id)}</select></label>
      ${isOwner() ? button('remove-step', 'Remove step') : ''}`;
    if (node.type === 'callback') return fields + `
      <label>Callback expires after (minutes)<input type="number" min="1" max="10080" data-field="choice-timeout" value="${node.timeoutMinutes ?? ''}" ${locked()}></label>
      <label>On callback<select data-field="next" ${locked()}>${stepOptions(node.next, 'Choose a step', node.id)}</select></label>
      <label>On expiry<select data-field="choice-expire" ${locked()}>${stepOptions(node.timeoutNext, ending, node.id)}</select></label>
      ${isOwner() ? button('remove-step', 'Remove step') : ''}`;
    const next = node.type === 'branch'
      ? `<label>Otherwise<select data-field="otherwise" aria-label="Otherwise" ${locked()}>${stepOptions(node.otherwise, 'Choose a step', node.id)}</select></label>`
      : `<label>Continue to<select data-field="next" ${locked()}>${stepOptions(node.next, ending, node.id)}</select></label>`;
    let detail;
    if (node.type === 'actions') detail = editorActions(node.actions);
    if (node.type === 'call') {
      const items = catalog.reusable.filter(item => item.id !== flow.id).map(item => [item.id, item.title]);
      detail = `<label>Live reusable workflow<select data-field="workflowId" ${locked()}>${options(items, node.workflowId, 'Choose a workflow')}</select></label>`;
    }
    if (node.type === 'branch' || node.type === 'rules') detail = `
      <div class="workflow-rule-list">
        ${node.rules.map((rule, index) => `<div class="workflow-rule" data-rule="${index}">
          ${isOwner() ? `<div class="workflow-rule-buttons">
            ${node.type === 'branch' ? button('raise-rule', '↑', `aria-label="Raise rule priority" ${index === 0 ? 'disabled' : ''}`) : ''}
            ${button('remove-rule', '×', 'aria-label="Remove rule"')}
          </div>` : ''}
          ${ruleCondition(rule)}
          ${node.type === 'branch'
            ? `<label>Go to<select data-field="rule-next" ${locked()}>${stepOptions(rule.next, 'Choose a step', node.id)}</select></label>`
            : editorActions(rule.actions, index)}
        </div>`).join('')}
        ${isOwner() ? button('add-rule', 'Add rule', node.rules.length >= 10 ? 'disabled' : '') : ''}
      </div>`;
    return fields + detail + next + (isOwner() ? button('remove-step', 'Remove step') : '');
  }

  function renderAnalysis() {
    if (!flow.liveRevision) return '';
    const counts = new Map(flow.counts.map(row => [row.nodeId, row.visits]));
    const max = Math.max(1, ...counts.values());
    const cohorts = new Map(flow.cohorts.map(row => [row.cohort, row]));
    const experiment = flow.liveExperiment;
    const groups = experiment ? ['original', experiment.holdout ? 'holdout' : 'variant'] : [...cohorts.keys()];
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    return `<details class="workflow-analysis">
      <summary>Path analysis · Live revision ${flow.liveRevision}</summary>
      ${button('refresh-runs', 'Refresh results')}
      <dl>${flow.publishedNodes.map(({ id, label }) => `<div><dt>${escape(label)}</dt><dd><meter min="0" max="${max}" value="${counts.get(id) ?? 0}"></meter> <span>${counts.get(id) ?? 0} visits</span></dd></div>`).join('')}</dl>
      ${groups.length ? `<h3>Website cohorts</h3><table class="workflow-cohorts">
        <thead><tr><th scope="col">Cohort</th>${experiment ? '<th scope="col">Allocation</th>' : ''}<th scope="col">Visitors</th><th scope="col">Started</th></tr></thead>
        <tbody>${groups.map(cohort => `<tr><th scope="row">${cohortLabels[cohort]}</th>
          ${experiment ? `<td>${cohort === 'original' ? 100 - experiment.percent : experiment.percent}%</td>` : ''}
          <td>${cohorts.get(cohort)?.visitors ?? 0}</td><td>${cohorts.get(cohort)?.started ?? 0}</td>
        </tr>`).join('')}</tbody></table>` : ''}
      ${flow.runs.length ? `<h3>Recent runs</h3><ol>${flow.runs.map(run => `<li>
        <strong>Conversation ${run.conversationId}</strong> · ${escape(run.state)} · ${date.format(new Date(run.createdAt))}
        <span>${run.detail ? escape(run.detail) : run.trace.map(entry => escape(entry.label)).join(' → ')}</span>
        ${run.callback ? `<details class="workflow-callback">
          <summary>Callback setup</summary>
          <p>POST to <code>${escape(document.documentElement.dataset.apiOrigin || location.origin)}/api/workflow-callback</code>.</p>
          <p>Set the Authorization header to <code>Bearer ${escape(run.callback.token)}</code>.</p>
          <p>Send <code>{}</code> or provide a <code>message</code> string for the next step to evaluate. Expires ${date.format(new Date(run.callback.expiresAt))}.</p>
        </details>` : ''}
      </li>`).join('')}</ol>` : '<p>No inbound runs yet.</p>'}
    </details>`;
  }

  function renderInspector() {
    content.querySelector('.workflow-inspector').innerHTML = editor();
  }

  function render() {
    renderList();
    if (!flow) return renderStart();
    const supportedSteps = pairs(nodeLabels).filter(([type]) => {
      if (type === 'callback') return flow.graph.trigger.event !== 'reusable';
      if (type === 'verify-email') return ['first','any'].includes(flow.graph.trigger.event) && !flow.graph.trigger.channels.includes('email');
      if (type === 'choice') return flow.graph.trigger.event !== 'reusable' &&
        !flow.graph.trigger.event.startsWith('sla_') && !flow.graph.trigger.channels.includes('email');
      return true;
    });
    content.dataset.mode = 'builder';
    content.innerHTML = `<header class="workflow-header">
      <div class="workflow-title">
        <label class="workflow-title-field"><span class="visually-hidden">Workflow name</span><input id="workflow-title" data-field="title" maxlength="90" value="${escape(flow.title)}" placeholder="Name this workflow" ${locked()}></label>
        <span class="workflow-status badge badge-dot" data-state="${status(flow).toLowerCase()}">${status(flow)}</span>
        ${isOwner() ? `<span id="workflow-dirty" role="status">${dirty ? 'Unsaved changes' : ''}</span>` : ''}
      </div>
      <div class="workflow-header-actions">
        ${isOwner() ? `${button('save', 'Save draft')}${button('preview', 'Preview')}${flow.active ? button('pause', 'Pause') : ''}
          <button class="button primary" type="button" data-workflow="publish">${flow.active ? 'Publish changes' : 'Go live'}</button>` : ''}
      </div>
    </header>
    <div class="workflow-board">
      <div class="workflow-board-menu">
        <h3>Workflow canvas <span>${flow.graph.nodes.length} ${flow.graph.nodes.length === 1 ? 'step' : 'steps'}</span></h3>
        ${isOwner() ? `<label class="desk-control-compact">Add step <select data-field="add-step" ${flow.graph.nodes.length >= 35 ? 'disabled' : ''}>
          ${options(supportedSteps, null, 'Choose a step type')}
        </select></label>` : ''}
      </div>
      <div class="workflow-map" role="group" aria-label="Workflow canvas"></div>
      <div class="workflow-inspector"></div>
    </div>${renderAnalysis()}`;
    renderCanvas();
    renderInspector();
  }

  function reportDirty() {
    dirty = true;
    content.querySelector('#workflow-dirty').textContent = 'Unsaved changes';
  }

  function edit(event) {
    const field = event.target.dataset.field;
    if (!field || !isOwner() || busy || !flow) return;
    const { value } = event.target;
    const node = step();
    const rule = Number(event.target.closest('[data-rule]')?.dataset.rule);
    const actionIndex = Number(event.target.closest('[data-effect]')?.dataset.effect);
    if (field === 'title') flow.title = value;
    if (field === 'label') {
      node.label = value;
      const label = [...content.querySelectorAll('.workflow-card')].find(card => card.dataset.step === node.id).querySelector('strong');
      label.textContent = value || 'Untitled step';
    }
    if (field === 'event') {
      flow.graph.trigger.event = value;
      if (value !== 'reusable') delete flow.graph.trigger.inbox;
      if (value !== 'page') {
        delete flow.graph.trigger.experiment;
        delete flow.graph.trigger.dwellSeconds;
      }
      if (websiteEvents.has(value) || callEvents.has(value)) flow.graph.trigger.channels = ['chat'];
      if (value !== 'call_ended') delete flow.graph.trigger.callOutcome;
      if (!callEvents.has(value)) delete flow.graph.trigger.callDirection;
      if (value === 'reusable') {
        delete flow.graph.trigger.segment;
        delete flow.graph.trigger.hours;
      }
    }
    if (['url', 'match', 'element'].includes(field)) flow.graph.trigger[field] = value;
    if (field === 'dwellSeconds') flow.graph.trigger.dwellSeconds = Number(value);
    if (field === 'element') content.querySelector('.workflow-field-help code').textContent = `data-bettercom-workflow="${value || 'pricing-help'}"`;
    if (field === 'experiment') flow.graph.trigger.experiment = value === 'off' ? null : {
      percent: flow.graph.trigger.experiment?.percent ?? 50, holdout: value === 'holdout',
      entry: value === 'holdout' ? null : flow.graph.trigger.experiment?.entry ?? null,
    };
    if (field === 'experiment-entry') flow.graph.trigger.experiment.entry = value || null;
    if (field === 'experiment-percent') flow.graph.trigger.experiment.percent = value ? Number(value) : null;
    if (field === 'inbox') flow.graph.trigger.inbox = event.target.checked;
    if (field === 'slaTarget') flow.graph.trigger.slaTarget = value;
    if (['callDirection', 'callOutcome'].includes(field)) flow.graph.trigger[field] = value;
    if (field === 'slaPolicy') flow.graph.trigger.slaPolicy = value ? Number(value) : null;
    if (field === 'leadMinutes') flow.graph.trigger.leadMinutes = value ? Number(value) : null;
    if (field === 'channel') flow.graph.trigger.channels = [...content.querySelectorAll('[data-field="channel"]:checked')].map(input => input.value);
    if (field === 'segment' || field === 'hours') flow.graph.trigger[field] = value || null;
    if (field === 'entry') flow.graph.entry = value || null;
    if (['next','otherwise','missingNext'].includes(field)) node[field] = value || null;
    if (field === 'workflowId') node.workflowId = value ? Number(value) : null;
    const index = Number(event.target.closest('[data-choice-index]')?.dataset.choiceIndex);
    if (field === 'choice-prompt') node.prompt = value;
    if (field === 'choice-label') node.options[index].label = value;
    if (field === 'choice-next') node.options[index].next = value || null;
    if (field === 'choice-timeout') node.timeoutMinutes = value ? Number(value) : null;
    if (field === 'choice-expire') node.timeoutNext = value || null;
    if (field === 'contains') node.rules[rule].contains = value;
    if (field === 'rule-team') node.rules[rule].teamId = value ? Number(value) : null;
    if (field === 'rule-capacity') node.rules[rule].available = value === 'available';
    if (field === 'rule-condition') {
      const { next, actions } = node.rules[rule];
      const condition = value === 'capacity' ? { condition: 'capacity', teamId: null, available: false } : { contains: '' };
      node.rules[rule] = { ...(node.type === 'branch' ? { next } : { actions }), ...condition };
      renderInspector();
    }
    if (field === 'rule-next') node.rules[rule].next = value || null;
    if (['kind', 'value', 'rating-delay', 'rating-window'].includes(field)) {
      const item = (node.type === 'rules' ? node.rules[rule].actions : node.actions)[actionIndex];
      if (field === 'kind') Object.assign(item, { kind: value, value: value === 'rating' ? { delayMinutes: 0, windowMinutes: 1440 } : '' });
      if (field === 'value') item.value = ['team', 'tag', 'sla', 'ticket-form'].includes(item.kind) && value ? Number(value) : value;
      if (field === 'rating-delay') item.value.delayMinutes = value === '' ? null : Number(value);
      if (field === 'rating-window') item.value.windowMinutes = value === '' ? null : Number(value);
    }
    if (field === 'add-step') {
      if (!value) return;
      selected = 'step-' + crypto.randomUUID().slice(0, 8);
      const entry = { id: selected, type: value, label: nodeLabels[value] };
      if (value === 'actions') Object.assign(entry, { actions: [], next: null });
      if (value === 'branch') Object.assign(entry, { rules: [{ contains: '', next: null }], otherwise: null });
      if (value === 'rules') Object.assign(entry, { rules: [{ contains: '', actions: [] }], next: null });
      if (value === 'call') Object.assign(entry, { workflowId: null, next: null });
      if (value === 'choice') Object.assign(entry, { prompt: '', options: [{ label: '', next: null }, { label: '', next: null }],
        timeoutMinutes: 10, timeoutNext: null });
      if (value === 'callback') Object.assign(entry, { timeoutMinutes: 60, next: null, timeoutNext: null });
      if (value === 'verify-email') Object.assign(entry, {timeoutMinutes:10,next:null,timeoutNext:null,missingNext:null});
      if (!flow.graph.entry) flow.graph.entry = selected;
      flow.graph.nodes.push(entry);
      reportDirty();
      return render();
    }
    reportDirty();
    if (['event', 'channel', 'experiment'].includes(field)) render();
    if (['entry', 'next', 'otherwise', 'rule-next', 'choice-next', 'choice-expire', 'experiment-entry', 'missingNext'].includes(field)) renderCanvas();
    if (field === 'kind') renderInspector();
  }

  function removeStep() {
    const id = selected;
    const graph = flow.graph;
    graph.nodes = graph.nodes.filter(node => node.id !== id);
    if (graph.entry === id) graph.entry = null;
    if (graph.trigger.experiment?.entry === id) graph.trigger.experiment.entry = null;
    for (const node of graph.nodes) {
      if (node.next === id) node.next = null;
      if (node.otherwise === id) node.otherwise = null;
      if (node.timeoutNext === id) node.timeoutNext = null;
      if (node.missingNext === id) node.missingNext = null;
      if (node.type === 'branch') for (const rule of node.rules) if (rule.next === id) rule.next = null;
      if (node.type === 'choice') {
        for (const item of node.options) if (item.next === id) item.next = null;
      }
    }
    selected = '';
  }

  function editStructure(command, source) {
    const node = step();
    const rule = Number(source.closest('[data-rule]')?.dataset.rule);
    const index = Number(source.closest('[data-effect]')?.dataset.effect);
    const choiceIndex = Number(source.closest('[data-choice-index]')?.dataset.choiceIndex);
    if (command === 'remove-step') removeStep();
    if (command === 'add-rule') node.rules.push(node.type === 'branch' ? { contains: '', next: null } : { contains: '', actions: [] });
    if (command === 'remove-rule') node.rules.splice(rule, 1);
    if (command === 'raise-rule') [node.rules[rule - 1], node.rules[rule]] = [node.rules[rule], node.rules[rule - 1]];
    if (command === 'add-choice') node.options.push({ label: '', next: null });
    if (command === 'remove-choice') node.options.splice(choiceIndex, 1);
    if (command === 'add-action' || command === 'remove-action') {
      const list = node.type === 'rules' ? node.rules[rule].actions : node.actions;
      if (command === 'add-action') list.push({ kind: 'note', value: '' });
      else list.splice(index, 1);
    }
    reportDirty();
    render();
  }

  async function reload() {
    if (!workspace) return;
    const epoch = loadEpoch;
    const result = await api(path());
    if (loadEpoch !== epoch) return;
    catalog = result;
    if (flow && !dirty && !busy) {
      const id = flow.id;
      const definition = await api(path(id));
      if (loadEpoch !== epoch || busy || dirty || flow?.id !== id) return;
      flow = definition;
    }
    if (loadEpoch !== epoch) return;
    render();
  }

  async function run(command, source) {
    if (!workspace || busy) return;
    const { id, template, step: stepId } = source.dataset;
    if (command === 'close-preview') return preview.close();
    if (command === 'inspect') {
      selected = stepId;
      content.querySelectorAll('.workflow-card').forEach(card => card.setAttribute('aria-pressed', String(card.dataset.step === selected)));
      return renderInspector();
    }
    if (command === 'refresh-runs') {
      source.disabled = true;
      const current = flow;
      try {
        const updated = await api(path(flow.id));
        if (flow !== current) return;
        Object.assign(flow, { runs: updated.runs, counts: updated.counts, cohorts: updated.cohorts,
          liveRevision: updated.liveRevision, liveExperiment: updated.liveExperiment, publishedNodes: updated.publishedNodes });
        const analysis = content.querySelector('.workflow-analysis');
        analysis.outerHTML = renderAnalysis();
        content.querySelector('.workflow-analysis').open = true;
      } catch (error) {
        if (flow === current) notice(error.message);
      } finally { source.disabled = false; }
      return;
    }
    if (!isOwner() && command !== 'open') return;
    if (command === 'preview') {
      const { trigger } = flow.graph;
      const site = websiteEvents.has(trigger.event);
      form.elements.channel.innerHTML = options(flow.graph.trigger.channels.map(channel => [channel, channelLabels[channel]]), '');
      form.querySelector('[data-preview-message]').hidden = site;
      form.querySelector('[data-preview-message-type]').hidden = site;
      form.elements.message.required = !site;
      form.querySelector('[data-preview-cohort]').hidden = !trigger.experiment;
      form.elements.cohort.innerHTML = options([['original', 'Original'], ['test', trigger.experiment?.holdout ? 'Holdout' : 'Variant']], 'original');
      form.querySelector('[data-preview-audience]').hidden = !flow.graph.trigger.segment;
      form.querySelector('[data-preview-time]').hidden = !flow.graph.trigger.hours;
      form.elements.at.value = new Date().toISOString().slice(0, 16);
      previewResult.textContent = flow.graph.trigger.channels.length ? '' : 'Select at least one channel before previewing.';
      activateForm();
      return preview.showModal();
    }
    if (['remove-step', 'add-rule', 'remove-rule', 'raise-rule', 'add-action', 'remove-action', 'add-choice', 'remove-choice'].includes(command))
      return editStructure(command, source);
    if (['new', 'open'].includes(command) && dirty && !window.confirm('Discard unsaved workflow changes?')) return;
    const epoch = loadEpoch;
    busy = true;
    source.disabled = true;
    try {
      if (command === 'up' || command === 'down') {
        const rows = await api(path(id, '/priority'), 'POST', { direction: command });
        if (loadEpoch !== epoch) return;
        catalog.workflows = rows;
        renderList();
        return;
      }
      if (command === 'new') {
        flow = null;
        dirty = false;
        render();
        content.querySelector('.workflow-template')?.focus();
        return;
      }
      let result = flow;
      if (command === 'open') result = await api(path(id));
      if (command === 'create') result = await api(path(), 'POST', { template });
      if (command === 'save' || command === 'publish' && dirty)
        result = await api(path(flow.id), 'PATCH', { title: flow.title, graph: flow.graph, revision: flow.revision });
      if (loadEpoch !== epoch) return;
      flow = result;
      if (command !== 'pause') dirty = false;
      if (['open', 'create'].includes(command)) selected = '';
      if (command === 'publish' || command === 'pause') {
        const updated = await api(path(flow.id, '/live'), 'POST', { active: command === 'publish', revision: flow.revision });
        if (loadEpoch !== epoch) return;
        if (dirty) {
          updated.graph = flow.graph;
          updated.title = flow.title;
        }
        flow = updated;
      }
      const nextCatalog = await api(path());
      if (loadEpoch !== epoch) return;
      catalog = nextCatalog;
      render();
      if (command === 'save') notice('Workflow draft saved.');
      if (command === 'publish') notice('Workflow is live.');
      if (command === 'pause') notice('Workflow paused.');
    } catch (error) {
      if (loadEpoch !== epoch) return;
      render();
      notice(error.message);
    } finally {
      if (loadEpoch === epoch) busy = false;
      source.disabled = false;
    }
  }

  function describeAction({ kind, value }) {
    if (kind === 'team') value = catalog.teams.find(team => team.id === value)?.name ?? value;
    if (kind === 'tag') value = catalog.tags.find(tag => tag.id === value)?.name ?? value;
    if (kind === 'sla') value = catalog.slaPolicies.find(policy => policy.id === value)?.name ?? value;
    if (kind === 'ticket-state') value = catalog.ticketStates.find(state => state.id === value)?.name ?? value;
    if (kind === 'ticket-form') value = catalog.ticketForms.find(type=>type.id===value)?.name ?? value;
    if (kind === 'rating') value = `${value.delayMinutes} min delay · ${value.windowMinutes} min response window`;
    if (kind === 'state') value = statusLabels[value];
    return `<li><strong>${actionLabels[kind]}</strong> ${escape(value)}</li>`;
  }

  root.addEventListener('click', event => {
    const source = event.target.closest('[data-workflow]');
    if (source) run(source.dataset.workflow, source);
  });
  content.addEventListener('input', event => {
    if (event.target.matches('textarea, input:not([type="checkbox"])')) edit(event);
  });
  content.addEventListener('change', event => {
    if (event.target.matches('select, input[type="checkbox"]')) edit(event);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = new FormData(form);
    const epoch = loadEpoch;
    const submit = event.submitter;
    submit.disabled = true;
    previewResult.textContent = 'Running preview…';
    try {
      const result = await api(path(flow.id, '/preview'), 'POST', { graph: flow.graph, message: data.get('message'),
        channel: data.get('channel'), first: data.get('first') === 'first', audienceMatch: data.get('audience') === 'yes', cohort: data.get('cohort'),
        ...(data.get('at') && { at: data.get('at') + 'Z' }) });
      if (loadEpoch !== epoch) return;
      previewResult.innerHTML = result.eligible ? result.holdout ? '<p>Visitors in this holdout enter without a Messenger prompt.</p>'
        : `<ol class="workflow-preview-trace">${result.trace.map(step => `
        <li><strong>${escape(step.label)}</strong>${step.actions.length ? `<ul>${step.actions.map(describeAction).join('')}</ul>` : ''}
          ${step.choice ? `<p>Waits for ${step.choice.map(escape).join(' or ')}.</p>` : ''}
          ${step.callback ? '<p>Waits for a callback before continuing.</p>' : ''}
          ${step.verifyEmail ? '<p>Waits for the customer to enter a code from their email.</p>' : ''}
        </li>`).join('')}</ol>`
        : '<p>This message does not match the trigger.</p>';
    } catch (error) {
      if (loadEpoch === epoch) previewResult.textContent = error.message;
    } finally {
      if (loadEpoch === epoch) activateForm();
    }
  });

  return {
    async reload() {
      try { await reload(); } catch (error) { notice(error.message); }
    },
    selectWorkspace(next) {
      loadEpoch++;
      busy = false;
      workspace = next;
      flow = null;
      dirty = false;
      catalog = null;
      preview.close();
      form.reset();
      observer.disconnect();
      content.replaceChildren();
      sidebar.replaceChildren();
    },
  };
}
