import { initSequenceCanvas, insertSequenceBlock, sequenceBlockMime } from './sequence-canvas.js';

const $ = selector => document.querySelector(selector);
const titles = { draft: 'Draft', live: 'Live', paused: 'Paused' };
const runStates = { running: 'Waiting', completed: 'Completed', stopped: 'Replied' };
const exitLabels = { segment: 'Matched exit audience', tag_unavailable: 'Tag no longer available',
  tag_limit: 'Contact tag limit reached', branch_unavailable: 'Branch audience unavailable', eligibility_expired: 'Disengaged · delivery wait expired',
  webhook_failed: 'Webhook failed' };
const stepTitles = { message: 'Send an in-app message', email: 'Send an email', sms: 'Send an SMS', delay: 'Wait', 'wait-until': 'Wait until a date',
  tag: 'Change contact tag', branch: 'Branch by audience', 'email-open': 'Branch by email open', experiment: 'Three-way experiment', webhook: 'Send webhook', end: 'End path' };
const stepIcons = { message: 'chat', email: 'am-mail', sms: 'am-sms', delay: 'clock', 'wait-until': 'am-calendar',
  tag: 'am-tag', branch: 'sequence', 'email-open': 'sequence', experiment: 'am-flask', webhook: 'code', end: 'am-flag',
  campaign: 'copy' };
const stepGroups = [
  ['Message', [['message', 'In-app message'], ['email', 'Email'], ['sms', 'SMS'], ['campaign', 'Copy campaign message']]],
  ['Timing', [['delay', 'Delay'], ['wait-until', 'Wait until a date']]],
  ['Logic', [['branch', 'Audience branch'], ['email-open', 'Email-open branch'], ['experiment', 'Three-way experiment'], ['end', 'End path']]],
  ['Actions', [['tag', 'Contact tag'], ['webhook', 'Webhook']]],
];
const stepTone = kind => isMessage({ kind }) || kind === 'campaign' ? 'message' :
  ['delay', 'wait-until'].includes(kind) ? 'timing' : kind === 'end' ? 'exit' : ['tag', 'webhook'].includes(kind) ? 'action' : 'logic';
const armNames = ['A','B','C'];
const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const priorityFields = [['webSessions', 'Company web sessions'], ['size', 'Company size'], ['monthlySpend', 'Company monthly spend']];
const webhookFields = [['name', 'Contact name'], ['contact_id', 'Contact ID'], ['email', 'Contact email'], ['user_id', 'User ID'],
  ['company_name', 'Company name'], ['company_id', 'Company ID']];
const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const number = new Intl.NumberFormat();
const localTimeZone = when.resolvedOptions().timeZone;
const isMessage = step => ['email', 'message', 'sms'].includes(step.kind);
const isBranch = step => step.kind === 'branch' || step.kind === 'email-open';
const messageLength = (body, limit) => `${number.format(body.length)} / ${number.format(limit)} characters`;
function localDateTime(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
const newMessage = () => ({ kind: 'message', body: '' });
const blank = () => ({ name: '', state: 'draft', trigger: { kind: 'event', target: '' }, steps: [],
  primaryName: 'Primary entry', entryPaths: [], repeat: null, companyPriority: null, stopOnReply: false, exitSegment: '', afterSequence: null, goal: null, canEdit: true });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const editableConfig = ({ name, trigger, steps, primaryName, entryPaths, repeat, companyPriority, stopOnReply, exitSegment, afterSequence, goal, revision }) =>
  ({ name, trigger, steps, primaryName, entryPaths, repeat, companyPriority, stopOnReply, exitSegment, afterSequence, goal, revision });

export function initSequences({ api, escape, icon, notice }) {
  const view = $('#sequences-view');
  const editor = $('#sequence-editor');
  const list = $('#sequence-list');
  const search = $('#sequence-search');
  const statusFilter = $('#sequence-status-filter');
  const editorName = $('#sequence-heading');
  const flowSteps = $('#sequence-flow-steps');
  const form = $('#sequence-form');
  const keyDialog = $('#messenger-setup');
  const keyButton = $('#change-messenger-key');
  const startButton = $('#toggle-sequence');
  const saveButton = $('#save-sequence');
  const reportButton = $('#open-sequence-report');
  const reportDialog = $('#sequence-report');
  const reportSummary = $('#sequence-report-summary');
  const reportPeople = $('#sequence-report-people');
  const reportStatus = $('#sequence-report-status');
  const waitDialog = $('#sequence-live-wait');
  const waitForm = $('#sequence-live-wait-form');
  const copyDialog=$('#sequence-copy-dialog');
  const copyForm=$('#sequence-copy-form');
  const stepTypes = $('#sequence-step-types');
  const addStep = $('#sequence-add-step');
  const inspectorTitle = $('#sequence-inspector-title');
  const builder = $('#sequence-builder');
  const expandMessage = $('#sequence-expand-message');
  const closeInspector = $('#sequence-back-to-flow');
  let copyCandidates=[];
  let workspace;
  let catalog;
  let selected;
  let draft;
  let activity = [];
  let webhookResults = [];
  let listSerial = 0;
  let readSerial = 0;
  let keySerial = 0;
  let keyActive;
  let replacing = false;
  let busy = false;
  let changingState = false;
  let savedList;
  let flowMarkup;
  let panel = null;
  let insertion = {};
  let messageMode = 'write';
  let messageDevice = 'desktop';
  let timer;
  let reportSerial = 0;
  let reportSelection;
  let liveWaitEdit;

  const path = suffix => '/api/workspaces/' + workspace.id + '/sequences' + suffix;
  const keyPath = () => '/api/workspaces/' + workspace.id + '/messenger-key';
  const canEdit = () => Boolean(selected?.canEdit && selected.state !== 'live' && !busy);
  const hasChanges = () => selected && !same(editableConfig(selected), draft);
  const dirty = () => !selected?.id || hasChanges();
  const canvas = initSequenceCanvas({
    draft: () => draft, editable: canEdit, describe: describeCanvasBlock, open: openCanvasBlock, pick: showPalette, drop: addBlock,
    connect: connectCanvasBlock,
    update(positions) {
      if (panel !== null && positions?.has(Number(panel))) panel = String(positions.get(Number(panel)));
      renderSteps();
      renderEntryOptions();
      controls();
      selectPanel(panel);
    },
  });

  const symbol = (name, tone) => `<span class="sequence-symbol" data-tone="${tone}">${icon(name)}</span>`;
  stepTypes.innerHTML = stepGroups.map(([group, entries]) =>
    `<section><h3>${group}</h3><div class="sequence-step-type-grid">${entries.map(([kind, label]) =>
      `<button class="button sequence-step-type" type="button" ${kind === 'campaign' ? 'id="sequence-copy-message" aria-haspopup="dialog"' :
        `data-sequence-add="${kind}" draggable="true"`} ${kind === 'webhook' ? 'hidden' : ''}>${symbol(stepIcons[kind] || 'copy', stepTone(kind))}${label}</button>`).join('')}</div></section>`).join('');

  function errorAt(selector, text = '') {
    const el = $(selector);
    el.textContent = text;
    el.hidden = !text;
  }

  function options(entries, value) {
    return entries.map(([id, label]) => `<option value="${escape(id)}" ${id === value ? 'selected' : ''}>${escape(label)}</option>`).join('');
  }

  function segmentOptions(current, emptyLabel) {
    const choices = catalog.segments.map(item => [item.id, item.name]);
    if (current && !choices.some(([id]) => id === current)) choices.push([current, 'Unavailable segment']);
    return options([['', emptyLabel], ...choices], current);
  }

  function renderRuleChoices() {
    const exit = form.elements.exitSegment;
    if (document.activeElement !== exit) exit.innerHTML = segmentOptions(draft.exitSegment, 'No exit audience');
    const previous = form.elements.afterSequence;
    if (document.activeElement !== previous)
      previous.innerHTML = options([['', 'No prerequisite'], ...catalog.sequences.filter(item => item.id !== selected.id)
        .map(item => [String(item.id), item.name])], draft.afterSequence ? String(draft.afterSequence) : '');
    $('#sequence-goal-events').innerHTML = options(catalog.events.map(name => [name, name]), '');
    $('#sequence-event-names').innerHTML = $('#sequence-goal-events').innerHTML;
  }

  function renderList() {
    const query = search.value.trim().toLocaleLowerCase();
    const state = statusFilter.value;
    const rows = catalog.sequences.filter(row => (!state || row.state === state) && row.name.toLocaleLowerCase().includes(query));
    const entryRule = ({ kind, target }) => {
      const name = kind === 'event' ? target?.trim() : catalog.segments.find(item => item.id === target)?.name;
      return name ? `<span class="sequence-list-entry">${icon(kind === 'event' ? 'am-bolt' : 'people')}<span>${kind === 'event' ? 'Event' : 'Segment'} · ${escape(name)}</span></span>` :
        '<span class="sequence-list-entry" data-missing><span>No entry rule</span></span>';
    };
    const markup = rows.map(row => `<button class="sequence-list-link" type="button" data-sequence-id="${row.id}"
      title="${escape(row.name)}">
      <span class="sequence-list-name">${symbol('sequence', 'list')}<span><strong>${escape(row.name)}</strong>
        <small>${row.steps?.length ?? 0} ${row.steps?.length === 1 ? 'step' : 'steps'}</small></span></span>
      <span class="sequence-list-status badge badge-dot" data-state="${row.state}">${titles[row.state]}</span>
      ${entryRule(row.trigger || {})}
      <span class="sequence-list-number" aria-label="${number.format(row.running ?? 0)} in progress">${number.format(row.running ?? 0)}</span>
      <span class="sequence-list-number" aria-label="${number.format(row.completed ?? 0)} completed">${number.format(row.completed ?? 0)}</span>
      <span class="sequence-list-date">${row.updatedAt ? day.format(row.updatedAt) : ''}</span></button>`).join('');
    if (markup !== savedList) {
      const focused = list.contains(document.activeElement) ? document.activeElement.dataset.sequenceId : null;
      list.innerHTML = markup;
      if (focused) list.querySelector(`[data-sequence-id="${Number(focused)}"]`)?.focus({ preventScroll: true });
      savedList = markup;
    }
    $('#sequence-list-count').textContent = `${rows.length} ${rows.length === 1 ? 'sequence' : 'sequences'}`;
    $('#sequence-list-head').hidden = rows.length === 0;
    $('#sequence-empty').hidden = catalog.sequences.length > 0;
    const empty = $('#sequence-list-empty');
    empty.hidden = rows.length > 0 || catalog.sequences.length === 0;
    empty.textContent = 'No matching sequences.';
  }

  function stepPreview(step) {
    if (isMessage(step)) {
      const preview = (step.subject?.trim() || step.body?.trim() || 'Write a message').replace(/\s+/g, ' ');
      return preview.length > 120 ? preview.slice(0, 119) + '…' : preview;
    }
    if (step.kind === 'delay') return `${step.amount} ${step.amount === 1 ? step.unit.slice(0, -1) : step.unit}`;
    if (step.kind === 'wait-until') return step.at ? when.format(step.at) : 'Choose a date and time';
    if (step.kind === 'tag') {
      const name = catalog.tags?.find(tag => Number(tag.id) === step.tagId)?.name;
      return name ? `${step.action === 'remove' ? 'Remove' : 'Add'} ${name}` : 'Choose a contact tag';
    }
    if (isBranch(step) || step.kind === 'experiment') {
      const paths = isBranch(step) ? [step.match, step.otherwise] : step.paths.map(path => path.destination);
      return `${paths.filter(Number.isInteger).length} of ${paths.length} paths connected`;
    }
    if (step.kind === 'webhook') return step.endpoint ? step.title : 'Choose a destination';
    return 'Finish this path';
  }

  function renderFlow() {
    const { trigger, steps, entryPaths, exitSegment, stopOnReply, goal } = draft;
    const entryTarget = trigger.kind === 'event' ? trigger.target.trim() :
      catalog.segments.find(item => item.id === trigger.target)?.name;
    $('#sequence-trigger-preview').textContent = entryTarget || (trigger.kind === 'event' ? 'Choose an event' : 'Choose a saved segment');
    const paths = entryPaths.length + 1;
    $('#sequence-flow-count').textContent = `${paths} entry ${paths === 1 ? 'path' : 'paths'} · ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
    $('#sequence-exit-preview').textContent = [
      exitSegment && 'Exit audience', stopOnReply && 'Stop on reply', goal && 'Conversion goal',
    ].filter(Boolean).join(' · ') || 'Set exit rules or a goal';
    const triggerState = $('#sequence-trigger-state');
    triggerState.hidden = Boolean(entryTarget) || selected.state === 'live';
    triggerState.textContent = 'Required';
    const markup = steps.map((step, index) => `<li>
      <button type="button" class="sequence-node" data-sequence-node="${index}" aria-pressed="${panel === String(index)}">
        ${symbol(stepIcons[step.kind], stepTone(step.kind))}
        <span class="sequence-node-copy"><strong>${stepTitles[step.kind]}</strong><small>${escape(stepPreview(step))}</small></span>
        <span class="sequence-step-order" aria-label="Step ${index + 1}">${index + 1}</span>
        <span class="icon i-right sequence-node-arrow" aria-hidden="true"></span>
      </button>
    </li>`).join('');
    if (flowMarkup !== markup) {
      const focused = flowSteps.contains(document.activeElement) ? document.activeElement.dataset.sequenceNode : undefined;
      flowSteps.innerHTML = markup;
      if (focused !== undefined) flowSteps.querySelector(`[data-sequence-node="${focused}"]`)?.focus({ preventScroll: true });
      flowMarkup = markup;
    }
  }

  function describeCanvasBlock(block, key) {
    if (typeof key === 'string') {
      const { kind, target } = block.trigger;
      const detail = kind === 'event' ? target.trim() : catalog.segments.find(item => item.id === target)?.name;
      return { title: block.name === 'Primary entry' ? 'Entry rules' : block.name,
        detail: detail || 'Configure entry rules', missing: !target, tone: 'entry', icon: symbol('am-bolt', 'entry') };
    }
    const { kind } = block;
    const shortTitles = { message: 'In-app message', email: 'Email', sms: 'SMS', tag: 'Contact tag', branch: 'Audience branch',
      'email-open': 'Email-open branch', experiment: 'Experiment', webhook: 'Webhook' };
    const detail = kind === 'branch' ? catalog.segments.find(item => item.id === block.segment)?.name || 'Choose an audience' :
      kind === 'email-open' ? `Wait up to ${block.amount} ${block.unit}` : stepPreview(block);
    return { title: shortTitles[kind] || stepTitles[kind], detail, tone: stepTone(kind), icon: symbol(stepIcons[kind], stepTone(kind)),
      missing: isMessage(block) && !block.body.trim() };
  }

  function showView(name) {
    $('#sequence-builder').hidden = name !== 'builder';
    $('#sequence-activity').hidden = name !== 'activity';
    for (const button of view.querySelectorAll('[data-sequence-view]'))
      button.setAttribute('aria-pressed', String(button.dataset.sequenceView === name));
  }

  function selectPanel(name, focus = false) {
    const changed = panel !== name;
    panel = name;
    $('#sequence-palette').hidden = name !== null;
    $('#sequence-inspector').hidden = name === null;
    const kind = name === null ? null : draft.steps[Number(name)]?.kind;
    const message = kind && isMessage({ kind });
    builder.dataset.inspector = name === null ? 'palette' : message ? 'message' : 'rules';
    expandMessage.hidden = !message;
    $('#sequence-message-done').hidden = !message;
    closeInspector.querySelector('.icon').hidden = Boolean(message);
    closeInspector.classList.toggle('icon-button', !message);
    closeInspector.setAttribute('aria-label', message ? 'Done editing message' : 'Close block editor');
    closeInspector.title = closeInspector.getAttribute('aria-label');
    if (changed || !message) setMessageExpanded(false);
    if (changed && message) {
      messageMode = selected.canEdit && selected.state !== 'live' ? 'write' : 'preview';
      messageDevice = kind === 'sms' ? 'mobile' : 'desktop';
    }
    $('#sequence-settings-button').setAttribute('aria-pressed', String(name === 'exit'));
    for (const node of view.querySelectorAll('[data-sequence-node]'))
      node.setAttribute('aria-pressed', String(node.dataset.sequenceNode === name));
    for (const fields of form.querySelectorAll('[data-sequence-panel]'))
      fields.hidden = fields.dataset.sequencePanel !== name;
    if (name === null) {
      canvas.render(panel);
      if (focus) $('#sequence-palette-title').focus();
      return;
    }
    if (changed) form.scrollTop = 0;
    $('#sequence-inspector-symbol').innerHTML = symbol(name === 'entry' ? 'am-bolt' : name === 'exit' ? 'am-flag' : stepIcons[kind],
      kind ? stepTone(kind) : name);
    inspectorTitle.textContent = name === 'entry' ? 'Entry rules' : name === 'exit' ? 'Sequence settings' : stepTitles[kind];
    $('#sequence-inspector-description').textContent = name === 'entry' ? 'Choose how contacts enter this sequence.' :
      name === 'exit' ? 'Choose who exits and what counts as a conversion.' : `Step ${Number(name) + 1} of ${draft.steps.length}`;
    syncMessageWorkspace(panel);
    canvas.render(panel);
    if (focus) inspectorTitle.focus();
  }

  function revealField(field) {
    showView('builder');
    if (field === editorName) return;
    selectPanel(field.closest('[data-sequence-panel]').dataset.sequencePanel);
    if (['subject', 'body'].includes(field.dataset.stepInput)) {
      messageMode = 'write';
      syncMessageWorkspace(panel);
    }
    for (let parent = field.parentElement; parent !== form; parent = parent.parentElement)
      if (parent.tagName === 'DETAILS') parent.open = true;
  }

  function setMessageExpanded(expanded) {
    builder.dataset.messageExpanded = String(expanded);
    expandMessage.setAttribute('aria-pressed', String(expanded));
    expandMessage.lastElementChild.textContent = expanded ? 'Show canvas' : 'Expand';
  }

  function syncMessageWorkspace(index) {
    if (index === null) return;
    const composer = $(`#sequence-message-workspace-${index}`);
    if (!composer) return;
    const readOnly = !selected.canEdit || selected.state === 'live';
    const mode = readOnly ? 'preview' : messageMode;
    composer.dataset.mode = mode;
    composer.dataset.device = composer.dataset.channel === 'sms' ? 'mobile' : messageDevice;
    for (const section of composer.querySelectorAll('[data-compose-pane]'))
      section.hidden = section.dataset.composePane !== mode;
    for (const button of composer.querySelectorAll('[data-message-mode]'))
      button.setAttribute('aria-pressed', String(button.dataset.messageMode === mode));
    for (const button of composer.querySelectorAll('[data-message-device]'))
      button.setAttribute('aria-pressed', String(button.dataset.messageDevice === composer.dataset.device));
  }

  function openCanvasBlock(name, location = {}) {
    if (name.startsWith('entry:')) {
      selectPanel('entry', true);
      $('#sequence-entry-settings').open = true;
      form.querySelector(`[data-entry-key="${CSS.escape(name.slice(6))}"] [data-entry-field="name"]`)?.focus();
      canvas.reveal(name);
      return;
    }
    selectPanel(name, true);
    if (location.route) {
      const arm = location.arm === undefined ? '' : `[data-arm="${location.arm}"]`;
      form.querySelector(`[data-step="${name}"][data-step-input="${location.route}"]${arm}`)?.focus();
    }
    canvas.reveal(name, { fitShortJourney: builder.dataset.inspector === 'message' });
  }

  function showPalette(location = {}, label) {
    const returnToCanvas = panel !== null && Object.keys(location).length === 0;
    insertion = location;
    const description = label ? `Choose a block for “${label}”.` :
      Number.isInteger(location.after) ? `Choose a block after step ${location.after + 1}.` :
        canEdit() ? 'Select a block or drag it to a connector.' : 'Select a block on the canvas to inspect it.';
    $('#sequence-palette-context').textContent = description;
    selectPanel(null, true);
    if (returnToCanvas) canvas.fit({ minimum: 0.8 });
  }

  function renderTarget() {
    const node = $('#sequence-trigger-target');
    const { kind, target, segment = '' } = draft.trigger;
    if (kind === 'event') {
      node.innerHTML = `<label>Event name<input name="triggerTarget" maxlength="120" list="sequence-event-names"
        value="${escape(target)}" placeholder="Choose or enter an event"></label>
        <label>Entry audience<select name="triggerSegment" aria-describedby="sequence-trigger-note">
          ${segmentOptions(segment, 'Anyone who triggers the event')}</select></label>`;
      $('#sequence-trigger-note').textContent = 'Entry rules are evaluated when the event is recorded.';
    } else {
      node.innerHTML = `<label>Saved segment<select name="triggerTarget">${segmentOptions(target, 'Choose a saved segment')}</select></label>`;
      $('#sequence-trigger-note').textContent = 'This path checks current and future matches to the saved segment.';
    }
    for (const input of node.querySelectorAll('input, select')) input.disabled = !canEdit();
  }

  function renderEntryOptions() {
    const { primaryName, entryPaths, repeat } = draft;
    const triggerChoices = [['event', 'A custom event is recorded'], ['segment', 'A contact matches a saved segment']];
    const modeChoices = [['', 'Once per entry path'], ['spacing', 'Repeat after a minimum interval']];
    if (draft.trigger.kind === 'segment') modeChoices.push(['weekly', 'On a weekly schedule']);
    const starts = draft.steps.map(({ kind }, index) => [String(index), `Step ${index + 1} · ${stepTitles[kind]}`]);
    const showPrimary = entryPaths.length || primaryName !== 'Primary entry';
    $('#sequence-entry-configuration').innerHTML = `
      ${showPrimary ? `<label>Primary path name<input name="primaryName" value="${escape(primaryName)}" maxlength="70" required></label>` : ''}
      ${entryPaths.map((path, index) => `<fieldset class="sequence-entry-path" data-entry-key="${escape(path.key)}">
        <legend>Entry path ${index + 2}</legend>
        <label>Path name<input data-entry-field="name" value="${escape(path.name)}" maxlength="70" required></label>
        <label>When<select data-entry-field="kind">${options(triggerChoices, path.trigger.kind)}</select></label>
        ${path.trigger.kind === 'event' ? `<label>Event name<input data-entry-field="target" maxlength="120" list="sequence-event-names" value="${escape(path.trigger.target)}"></label>
          <label>Entry audience<select data-entry-field="segment">${segmentOptions(path.trigger.segment || '', 'Anyone who triggers the event')}</select></label>` :
          `<label>Saved segment<select data-entry-field="target">${segmentOptions(path.trigger.target, 'Choose a saved segment')}</select></label>`}
        <label>Start at<select data-entry-field="start">${options([['', 'Choose the first step'], ...starts], path.start === null ? '' : String(path.start))}</select></label>
        <button class="button" type="button" data-remove-entry-path>Remove entry path</button>
      </fieldset>`).join('')}
      <button class="button" type="button" data-add-entry-path>Add entry path</button>
      <label>Repeat entry<select name="repeatMode">${options(modeChoices, repeat?.mode || '')}</select></label>
      ${entryPaths.length ? '<p class="sequence-trigger-note">Contacts can enter each matching path once. Repeat entry is available for a single entry path.</p>' : ''}
      ${repeat?.mode === 'spacing' ? `<div class="sequence-duration">
        <label>Minimum interval<input type="number" name="repeatAmount" min="1" max="365" value="${repeat.amount}" required></label>
        <label>Interval unit<select name="repeatUnit">${options([['hours', 'Hours'], ['days', 'Days']], repeat.unit)}</select></label></div>` : ''}
      ${repeat?.mode === 'weekly' ? `<div class="sequence-duration">
        <label>Day of week<select name="repeatDay">${options(weekdays.map((day, index) => [String(index), day]), String(repeat.day))}</select></label>
        <label>Time (UTC)<input type="time" name="repeatTime" value="${escape(repeat.time)}" required></label></div>
        <p class="sequence-trigger-note">Eligible segment members can enter once per weekly window. Each window stays open for 24 hours from its scheduled start.</p>` : ''}
      ${repeat ? '<p class="sequence-trigger-note">An earlier journey can keep running when a contact starts another.</p>' : ''}`;
  }

  function deliveryWaitFields(step, index) {
    const choices = [['', 'Send when reached'], ['online', 'Wait for Messenger activity']];
    if (step.audienceSegment) choices.push(['audience', 'Wait for audience match']);
    return `<label>Delivery eligibility<select data-step-input="waitMode" data-step="${index}">${options(choices, step.waitFor?.mode || '')}</select></label>
      ${step.waitFor ? `<div class="sequence-duration">
        <label>Wait up to<input type="number" min="1" max="365" step="1" required value="${step.waitFor.amount}" data-step-input="waitAmount" data-step="${index}"></label>
        <label>Wait unit<select data-step-input="waitUnit" data-step="${index}">${options([['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days']], step.waitFor.unit)}</select></label></div>` : ''}`;
  }

  function renderCompanyPriority() {
    const priority = draft.companyPriority;
    const choices = (catalog.companySegments ?? []).map(({ id, name }) => [String(id), name]);
    if (priority?.segmentId && !choices.some(([id]) => Number(id) === priority.segmentId))
      choices.push([String(priority.segmentId), 'Unavailable company segment']);
    $('#sequence-company-configuration').innerHTML = `<label class="sequence-stop"><input type="checkbox" name="useCompanyPriority" ${priority ? 'checked' : ''}>
      Use the highest-priority matching company</label>${priority ? `
      <label>Eligible companies<select name="companySegment">${options([['', 'All linked companies'], ...choices], String(priority.segmentId ?? ''))}</select></label>
      ${priority.rules.map(({ field, direction }, index) => `<fieldset class="sequence-entry-path">
        <legend>${index === 0 ? 'First priority' : 'Tie-breaker ' + index}</legend>
        <div class="sequence-duration">
          <label>Company field<select data-company-rule="${index}" data-company-field="field">${options(priorityFields.filter(([key]) => key === field || !priority.rules.some(rule => rule.field === key)), field)}</select></label>
          <label>Order<select data-company-rule="${index}" data-company-field="direction">${options([['desc', 'Highest first'], ['asc', 'Lowest first']], direction)}</select></label>
        </div>
        ${index ? `<button class="button" type="button" data-remove-company-rule="${index}">Remove rule</button>` : ''}
      </fieldset>`).join('')}
      <button class="button" type="button" data-add-company-rule>Add priority rule</button>
      <p class="sequence-trigger-note">Both the contact and a linked company must meet their entry criteria. Each entry uses one company, with the oldest company breaking ties. Use <code>{{company.name}}</code>, <code>{{company.plan}}</code>, or <code>{{company.webSessions}}</code> in a message.</p>` : ''}`;
  }

  function webhookFieldsFor(step, i) {
    return `<label>Webhook title<input data-step-input="title" data-step="${i}" value="${escape(step.title)}" maxlength="80" required></label>
      <label>Approved destination<input type="url" data-step-input="endpoint" data-step="${i}" value="${escape(step.endpoint)}" maxlength="500" required></label>
      <fieldset class="sequence-entry-path"><legend>JSON payload fields</legend>
        ${step.fields.map(({ key, field }, index) => `<div class="sequence-duration">
          <label>JSON key<input data-webhook-field="key" data-step="${i}" data-mapping="${index}" value="${escape(key)}" maxlength="60" required></label>
          <label>Contact detail<select data-webhook-field="field" data-step="${i}" data-mapping="${index}">${options(webhookFields, field)}</select></label>
          <button type="button" class="button" data-webhook-action="remove" data-mapping="${index}" data-step="${i}">Remove field</button>
        </div>`).join('')}
        <button type="button" class="button" data-webhook-action="add" data-step="${i}">Add payload field</button>
      </fieldset>`;
  }

  function messageFieldsFor(step, i, smsTopics) {
    const { kind, body, subject, trackOpen, topicId, audienceSegment } = step;
    const email = kind === 'email';
    const sms = kind === 'sms';
    const limit = sms ? 1600 : 4000;
    const channel = email ? 'Email' : sms ? 'Text message' : 'Messenger';
    const bodyLabel = email ? 'Email body' : sms ? 'SMS message' : 'Messenger message';
    const sender = workspace.name || 'Support team';
    const from = email ? catalog.email?.from : null;
    return `<section class="sequence-message-workspace" id="sequence-message-workspace-${i}" data-channel="${kind}" data-mode="write" data-device="${sms ? 'mobile' : 'desktop'}" aria-label="${channel} composer">
      <div class="sequence-composer-toolbar">
        <div class="sequence-composer-switch" role="group" aria-label="Message mode">
          <button class="button" type="button" data-message-mode="write" data-step="${i}" aria-pressed="true">Write</button>
          <button class="button" type="button" data-message-mode="preview" data-step="${i}" aria-pressed="false">Preview</button>
        </div>
        ${sms ? '' : `<div class="sequence-composer-switch" role="group" aria-label="Preview size">
          <button class="button" type="button" data-message-device="desktop" data-step="${i}" aria-pressed="true">Desktop</button>
          <button class="button" type="button" data-message-device="mobile" data-step="${i}" aria-pressed="false">Mobile</button>
        </div>`}
      </div>
      <div class="sequence-composer-grid">
        <div class="sequence-message-stage">
          <div class="sequence-message-surface">
            <header class="sequence-compose-sender">
              ${email || sms ? symbol(stepIcons[kind], 'message') : `<span class="sequence-compose-avatar" aria-hidden="true">${escape(sender.slice(0, 1).toUpperCase())}</span>`}
              <div>
                <strong>${escape(sms ? channel : sender)}</strong>
                ${from ? `<small>${escape(from)}</small>` : kind === 'message' ? '<small>Messenger</small>' : ''}
              </div>
            </header>
            ${email ? `<label class="sequence-compose-subject" data-compose-pane="write">Subject<input data-step-input="subject" data-step="${i}" maxlength="160"
              aria-label="Subject for step ${i + 1}" value="${escape(subject)}" placeholder="Add a subject"></label>
              <div class="sequence-compose-subject" data-compose-pane="preview" hidden><span>Subject</span><strong id="sequence-preview-subject-${i}">${escape(subject || 'No subject yet')}</strong></div>` : ''}
            <div class="sequence-compose-message">
              <div class="sequence-write-message" data-compose-pane="write">
                <label class="sequence-compose-body-label" for="sequence-message-${i}">${bodyLabel}</label>
                <textarea id="sequence-message-${i}" data-step-input="body" data-step="${i}" aria-label="${bodyLabel}, message for step ${i + 1}"
                  aria-describedby="sequence-message-length-${i}" rows="${email ? 8 : 5}" maxlength="${limit}" placeholder="${email ? 'Write your email…' : 'Write your message…'}">${escape(body)}</textarea>
              </div>
              <p class="sequence-read-message" id="sequence-preview-body-${i}" data-compose-pane="preview" hidden>${escape(body || 'Your message will appear here.')}</p>
            </div>
            ${email ? '<footer class="sequence-compose-recipient-footer">Unsubscribe</footer>' : kind === 'message' ?
              '<footer class="sequence-compose-recipient-footer" aria-hidden="true">Write a reply…</footer>' : ''}
          </div>
          <small class="sequence-message-length" id="sequence-message-length-${i}">${messageLength(body, limit)}</small>
        </div>
        <section class="sequence-message-options sequence-fields" aria-labelledby="sequence-delivery-${i}">
          <h4 id="sequence-delivery-${i}">Delivery</h4>
          <label>Send to<select data-step-input="audienceSegment" data-step="${i}">${segmentOptions(audienceSegment || '', 'Everyone on this path')}</select></label>
          ${email ? `<label class="sequence-stop"><input type="checkbox" data-step-input="trackOpen" data-step="${i}" ${trackOpen ? 'checked' : ''}> Track email opens</label>` : ''}
          ${sms ? `<label>SMS consent topic<select data-step-input="topicId" data-step="${i}">
            ${options([['', 'Choose a topic'], ...smsTopics], topicId ? String(topicId) : '')}</select></label>` : ''}
          ${kind === 'message' ? deliveryWaitFields(step, i) : ''}
          ${email && catalog.email?.mode !== 'smtp' ? `<p class="sequence-trigger-note">${catalog.email?.mode === 'demo' ?
            'Demo mode records email sends locally.' : 'Connect a workspace email sender through SMTP to send.'}</p>` : ''}
          ${sms ? `<p class="sequence-trigger-note">${catalog.sms?.available ? 'SMS messages require active consent for the selected topic.' :
            'Connect a workspace SMS relay before going live.'}</p>` : ''}
        </section>
      </div>
    </section>`;
  }

  function renderSteps() {
    $('#sequence-steps').innerHTML = draft.steps.map((step, i) => {
      const sms = step.kind === 'sms';
      const calendarWait = step.kind === 'wait-until';
      const tag = step.kind === 'tag';
      const branch = isBranch(step);
      const emailOpen = step.kind === 'email-open';
      const experiment = step.kind === 'experiment';
      const targetSteps = branch || experiment ? draft.steps.slice(i + 1).map((item, index) => {
        const target = i + index + 1;
        return [String(target), 'Step ' + (target + 1) + ' · ' + stepTitles[item.kind]];
      }) : [];
      const choosePath = target => options([['', 'Connect to a later step'], ...targetSteps], target === null ? '' : String(target));
      const trackedEmails = emailOpen ? draft.steps.slice(0, i).flatMap((candidate, index) => candidate.kind === 'email' && candidate.trackOpen
        ? [[String(index), `Step ${index + 1} · ${candidate.subject || 'Email'}`]] : []) : [];
      const tagChoices = (tag ? catalog.tags || [] : []).filter(item => !item.archived || step.action === 'remove')
        .map(item => [String(item.id), item.name + (item.archived ? ' (archived)' : '')]);
      if (tag && step.tagId && !tagChoices.some(([id]) => id === String(step.tagId)))
        tagChoices.push([String(step.tagId), 'Unavailable tag']);
      const smsTopics = (catalog.sms?.topics || []).map(({ id, name }) => [String(id), name]);
      if (sms && step.topicId && !smsTopics.some(([id]) => id === String(step.topicId)))
        smsTopics.push([String(step.topicId), 'Unavailable topic']);
      return `<div class="sequence-fields" data-sequence-panel="${i}" ${panel === String(i) ? '' : 'hidden'}>
          ${isMessage(step) ? messageFieldsFor(step, i, smsTopics) :
            calendarWait ? `<label>Date and time (${escape(localTimeZone)})<input type="datetime-local" required
              data-step-input="at" data-step="${i}" min="1970-01-01T00:01" max="9999-12-31T23:59" value="${localDateTime(step.at)}"></label>` :
            tag ? `<div class="sequence-duration">
              <label>Action<select data-step-input="action" data-step="${i}">${options([['add', 'Add tag'], ['remove', 'Remove tag']], step.action)}</select></label>
              <label>Contact tag<select data-step-input="tagId" data-step="${i}" required>
                ${options([['', 'Choose a tag'], ...tagChoices], step.tagId ? String(step.tagId) : '')}</select></label>
            </div>` :
            branch ? `<div class="sequence-branch">
              ${emailOpen ? `<label>Tracked email<select aria-label="Earlier tracked email" data-step-input="source" data-step="${i}">${options([['', 'Choose an earlier tracked email'], ...trackedEmails], step.source === null ? '' : String(step.source))}</select></label>
                <div class="sequence-duration">
                  <label>Wait up to<input type="number" min="1" max="365" step="1" required value="${step.amount}" data-step-input="amount" data-step="${i}"></label>
                  <label>Wait unit<select data-step-input="unit" data-step="${i}">${options([['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days']], step.unit)}</select></label>
                </div>` : `<label>Branch audience<select data-step-input="segment" data-step="${i}">${segmentOptions(step.segment, 'Choose a saved segment')}</select></label>`}
              <section class="sequence-fields sequence-form-section" aria-labelledby="sequence-routes-${i}">
                <h4 id="sequence-routes-${i}">Routes</h4>
                <label class="sequence-route" data-route="match"><span>${emailOpen ? 'Opened' : 'Matches audience'}</span>
                  <select aria-label="${emailOpen ? 'Opened follow-up' : 'Matches branch destination'}" data-step-input="match" data-step="${i}">${choosePath(step.match)}</select></label>
                <label class="sequence-route" data-route="fallback"><span>${emailOpen ? 'No open before deadline' : 'Does not match audience'}</span>
                  <select aria-label="${emailOpen ? 'No-open follow-up' : 'Fallback branch destination'}" data-step-input="otherwise" data-step="${i}">${choosePath(step.otherwise)}</select></label>
              </section>
            </div>` :
            experiment ? step.paths.map(({percent,destination},arm)=>`<fieldset class="sequence-entry-path sequence-experiment-path">
              <legend>Path ${armNames[arm]}</legend>
              <label>Traffic (%)<input type="number" min="1" max="98" step="1" value="${percent}" aria-label="Path ${armNames[arm]} (%)"
                data-step-input="percent" data-arm="${arm}" data-step="${i}"></label>
              <label>Destination<select aria-label="Path ${armNames[arm]} destination" data-step-input="destination" data-arm="${arm}" data-step="${i}">${choosePath(destination)}</select></label>
            </fieldset>`).join('') :
            step.kind === 'webhook' ? webhookFieldsFor(step, i) :
            step.kind === 'end' ? '<p class="sequence-trigger-note">Contacts on this path finish the sequence here.</p>' :
            `<div class="sequence-duration">
              <label>Duration<input type="number" min="1" max="365" step="1" data-step-input="amount" data-step="${i}" value="${step.amount}"></label>
              <label>Unit<select data-step-input="unit" data-step="${i}">${options([['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days']], step.unit)}</select></label>
            </div>`}
          <div class="sequence-step-tools" role="group" aria-label="Step actions">
            ${step.kind === 'delay' && selected.state === 'live' && selected.canEdit ? `<button type="button" class="button" data-edit-live-wait="${i}" aria-label="Edit live wait for step ${i + 1}">Edit wait</button>` : ''}
            <button type="button" class="button" data-step="${i}" data-move="-1" aria-label="Move step ${i + 1} up" ${i === 0 ? 'disabled' : ''}><span aria-hidden="true">↑</span>Move up</button>
            <button type="button" class="button" data-step="${i}" data-move="1" aria-label="Move step ${i + 1} down" ${i === draft.steps.length - 1 ? 'disabled' : ''}><span aria-hidden="true">↓</span>Move down</button>
            <button type="button" class="button" data-step="${i}" data-remove-step aria-label="Remove step ${i + 1}">Remove</button>
          </div>
      </div>`;
    }).join('');
  }

  function renderActivity(row = selected) {
    const counts = [['Entered', row?.entered ?? 0], ['Waiting', row?.running ?? 0],
      ['Finished', row?.completed ?? 0], ['Messages sent', row?.sent ?? 0],
      ['Skipped', row?.skipped ?? 0], ['Failed', row?.failed ?? 0]];
    $('#sequence-totals').innerHTML = counts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value}</dd></div>`).join('');
    const error = [row?.triggerError, row?.exitError].filter(Boolean).map(text => `<p class="form-error">${escape(text)}</p>`).join('');
    $('#sequence-runs').innerHTML = error + (activity.length ? `<ul class="sequence-runs">${activity.map(entry =>
      `<li><div><strong>${escape(entry.name)}</strong><span>${row.entryPaths?.length || entry.entryName !== 'Primary entry' ? escape(entry.entryName) + ' · ' : ''}${entry.company ? escape(entry.company) + ' · ' : ''}${exitLabels[entry.exitReason] || (entry.deliveryWaitSince !== null && entry.state === 'running' ? entry.nextKind === 'email-open' ? 'Waiting for an email open' : 'Waiting for delivery' : runStates[entry.state])} · ${entry.sent} sent${entry.skipped ? ' · ' + entry.skipped + ' skipped' : ''}${entry.failed ? ' · ' + entry.failed + ' failed' : ''}</span>${row.repeat ? `<span>Entered ${when.format(entry.startedAt)}</span>` : ''}</div>
      <time>${entry.state === 'running' ? row.state === 'paused' ? 'Paused' : entry.emailPending ? 'Email queued' :
        entry.smsPending ? 'Waiting for SMS delivery' : 'Next ' + when.format(entry.dueAt) : when.format(entry.finishedAt)}</time></li>`).join('')}</ul>` :
      '<p class="sequence-note sequence-activity-empty">No contacts have entered yet.</p>');
    $('#sequence-webhook-results').hidden = !row?.steps.some(step => step.kind === 'webhook') && !webhookResults.length;
    const states = { queued: 'Queued', sending: 'Sending', sent: 'Sent', failed: 'Failed', canceled: 'Canceled' };
    $('#sequence-webhook-deliveries').innerHTML = webhookResults.length ? `<ul class="sequence-runs">${webhookResults.map(result =>
      `<li><div><strong>${escape(result.name)}</strong><span>Step ${result.stepIndex + 1} · ${states[result.state]} · ${result.attempts} ${result.attempts === 1 ? 'attempt' : 'attempts'}${result.status ? ' · HTTP ' + result.status : ''}</span></div></li>`).join('')}</ul>` :
      '<p class="sequence-note sequence-activity-empty">No webhook deliveries yet.</p>';
  }

  function renderHistory(entries) {
    $('#sequence-revisions').innerHTML = entries.length ? `<ul class="sequence-runs">${entries.map(entry =>
      `<li><div><strong>${escape(entry.editor)}</strong><span>${entry.changes.map(escape).join('. ')}</span></div>
        <time datetime="${new Date(entry.changedAt).toISOString()}">${when.format(entry.changedAt)}</time></li>`).join('')}</ul>` :
      '<p class="sequence-note sequence-activity-empty">No changes recorded.</p>';
  }

  function controls() {
    if (!selected) return;
    const editable = canEdit();
    const state = selected.state;
    const changed = dirty();
    const badge = $('#sequence-state');
    badge.textContent = titles[state];
    badge.dataset.state = state;
    editorName.disabled = !editable;
    saveButton.hidden = !selected.canEdit || state === 'live';
    saveButton.textContent = state === 'draft' ? 'Save draft' : 'Save changes';
    saveButton.disabled = !editable || !changed;
    startButton.hidden = !selected.canEdit;
    startButton.disabled = busy;
    startButton.textContent = changingState ? (state === 'live' ? 'Pausing…' : 'Activating…') :
      state === 'live' ? 'Pause' : state === 'paused' ? 'Resume' : 'Go live';
    reportButton.hidden = !selected.id;
    const saveStatus = $('#sequence-save-status');
    saveStatus.textContent = !selected.canEdit ? 'View only' : busy ? 'Saving…' :
      state === 'live' ? '' : changed ? 'Unsaved changes' : 'All changes saved';
    saveStatus.dataset.unsaved = String(changed && editable);
    const atLimit = draft.steps.length >= 20;
    $('#sequence-flow-add').hidden = !selected.canEdit || state === 'live';
    $('#sequence-step-limit').hidden = !atLimit;
    addStep.disabled = !editable || atLimit;
    for (const button of stepTypes.querySelectorAll('button')) {
      button.disabled = !editable || atLimit || (button.dataset.sequenceAdd === 'webhook' && !catalog.webhookConfigured);
      if (button.dataset.sequenceAdd) button.draggable = !button.disabled;
    }
    if (!editable) $('#sequence-palette-context').textContent = 'Select a block on the canvas to inspect it.';
    for (const input of form.querySelectorAll('input, select, textarea')) input.disabled = !editable;
    form.elements.repeatMode.disabled = !editable || draft.entryPaths.length > 0;
    $('#sequence-goal-period').hidden = !draft.goal;
    form.elements.goalDays.disabled = !editable || !draft.goal;
    for (const button of form.querySelectorAll('button')) {
      const { move, step } = button.dataset;
      if (button.dataset.messageMode || button.dataset.messageDevice) {
        button.disabled = button.dataset.messageMode === 'write' && (!selected.canEdit || state === 'live');
        continue;
      }
      button.disabled = button.hasAttribute('data-edit-live-wait') ? busy : !editable ||
        (button.dataset.webhookAction === 'add' && draft.steps[Number(step)].fields.length >= 12) ||
        (button.hasAttribute('data-add-entry-path') && (draft.entryPaths.length >= 8 || Boolean(draft.repeat))) ||
        (button.hasAttribute('data-add-company-rule') && draft.companyPriority.rules.length >= priorityFields.length) ||
        (move === '-1' && Number(step) === 0) || (move === '1' && Number(step) === draft.steps.length - 1);
    }
    syncMessageWorkspace(panel);
    renderFlow();
    canvas.render(panel);
  }

  function toggleEditor(open) {
    $('#sequence-library').hidden = open;
    editor.parentElement.hidden = !open;
    editor.hidden = !open;
    $('#sequence-resume-draft').hidden = open || !hasChanges();
  }

  function show(sequence, runs = [], history = [], deliveries = [], keepPanel = Boolean(sequence.id && selected?.id === sequence.id)) {
    if (!keepPanel) {
      canvas.reset(false, true);
      $('#sequence-canvas-label').textContent = 'Outline';
      panel = null;
      insertion = {};
      showView('builder');
    }
    selected = sequence;
    draft = structuredClone(editableConfig(sequence));
    if (panel !== null && Number(panel) >= draft.steps.length) panel = null;
    activity = runs;
    webhookResults = deliveries;
    toggleEditor(true);
    if (!keepPanel) {
      editor.parentElement.scrollTop = 0;
      $('#sequence-flow-scroll').scrollTop = 0;
    }
    editorName.value = draft.name;
    form.elements.triggerKind.value = draft.trigger.kind;
    form.elements.stopOnReply.checked = draft.stopOnReply;
    form.elements.goalEvent.value = draft.goal?.event || '';
    form.elements.goalDays.value = draft.goal?.days ?? 7;
    renderRuleChoices();
    renderTarget();
    renderEntryOptions();
    $('#sequence-entry-settings').open = Boolean(draft.entryPaths.length || draft.repeat);
    $('#sequence-prerequisite-settings').open = Boolean(draft.afterSequence);
    renderCompanyPriority();
    $('#sequence-company-settings').open = Boolean(draft.companyPriority);
    renderSteps();
    renderActivity();
    renderHistory(history);
    renderList();
    controls();
    selectPanel(panel);
    if (!keepPanel) {
      $('#sequence-palette-context').textContent = canEdit() ? 'Select a block or drag it to a connector.' : 'Select a block on the canvas to inspect it.';
      canvas.fit({ minimum: 0.8 });
    }
    errorAt('#sequence-error');
  }

  async function fetchCatalog() {
    if (view.hidden || !workspace) return;
    const request = ++listSerial;
    try {
      const data = await api(path(''));
      if (request !== listSerial || view.hidden) return;
      catalog = data;
      renderList();
      if (editor.hidden) return;
      controls();
      if (selected && !$('#sequence-trigger-target').contains(document.activeElement)) renderTarget();
      else if (draft?.trigger.kind === 'event') {
        const audience = form.elements.triggerSegment;
        if (audience && document.activeElement !== audience)
          audience.innerHTML = segmentOptions(draft.trigger.segment || '', 'Anyone who triggers the event');
      }
      const latest = catalog.sequences.find(row => row.id === selected?.id);
      if (selected) renderRuleChoices();
      if (!latest) return;
      const selectedId = selected.id;
      const { sequence, activity: records, history, webhookResults: deliveries } = await api(path('/' + selectedId));
      if (request !== listSerial || selected?.id !== selectedId || view.hidden || editor.hidden) return;
      if (sequence.revision !== selected.revision && !dirty() && !busy && !form.contains(document.activeElement) && document.activeElement !== editorName)
        show(sequence, records, history, deliveries);
      else {
        activity = records;
        webhookResults = deliveries;
        renderActivity(sequence);
        renderHistory(history);
      }
    } catch (error) {
      if (request === listSerial && workspace && !view.hidden) {
        if (!editor.hidden) errorAt('#sequence-error', error.message);
        else notice(error.message);
      }
    }
  }

  function reload() {
    if (!workspace || view.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(fetchCatalog, 120);
  }

  function remember(response) {
    const position = catalog.sequences.findIndex(row => row.id === response.sequence.id);
    if (position < 0) catalog.sequences.unshift(response.sequence);
    else catalog.sequences[position] = response.sequence;
    show(response.sequence, response.activity, response.history, response.webhookResults, true);
  }

  function reportButtonMarkup(count, label, cohort, step = '') {
    return `<button class="button" data-cohort="${cohort}" data-report-step="${step}" aria-label="${label}">${count}</button>`;
  }

  async function loadReport(selection = null, page = 1) {
    const serial = ++reportSerial;
    reportSelection = selection;
    const search = selection ? '?' + new URLSearchParams({ ...selection, page }) : '';
    reportStatus.textContent = 'Loading…';
    try {
      const report = await api(path('/' + selected.id + '/report' + search));
      if (!reportDialog.open || serial !== reportSerial) return;
      reportStatus.textContent = '';
      if (!selection) {
        reportSummary.innerHTML = `<div class="sequence-report-outcomes">
          <span>Finished ${reportButtonMarkup(report.finished, 'View finished contacts', 'finished')}</span>
          <span>Exited ${reportButtonMarkup(report.exited, 'View exited contacts', 'exited')}</span>
          ${report.goal ? `<span>Reached goal ${reportButtonMarkup(report.goal.converted, 'View goal conversions', 'converted')} of ${report.goal.eligible}</span>` : ''}
        </div>
        <div class="contacts-results"><table class="people-table"><thead><tr><th scope="col">Message step</th><th scope="col">Waiting</th><th scope="col">Completed</th><th scope="col">Sent</th></tr></thead>
          <tbody>${report.blocks.map(({ index, type, description, pending, completed, sent }) => `<tr>
            <th scope="row">Step ${index + 1} · ${escape(type)}<small>${escape(description)}</small></th>
            <td>${reportButtonMarkup(pending, 'View waiting contacts for step ' + (index + 1), 'pending', index)}</td>
            <td>${reportButtonMarkup(completed, 'View completed contacts for step ' + (index + 1), 'completed', index)}</td>
            <td>${sent}</td></tr>`).join('')}</tbody>
        </table></div>${report.experiments.map(({index,paths})=>`<div class="contacts-results"><table class="people-table">
          <caption>Step ${index+1} experiment</caption><thead><tr><th>Path</th><th>Allocation</th><th>Assigned</th><th>Converted</th></tr></thead>
          <tbody>${paths.map(({percent,assigned,converted},arm)=>`<tr><th scope="row">${armNames[arm]}</th><td>${percent}%</td>
          <td>${assigned}</td><td>${converted}</td></tr>`).join('')}</tbody></table></div>`).join('')}`;
        return;
      }
      const { label, records, total, pageSize } = report.people;
      reportPeople.innerHTML = `<h3 tabindex="-1">${escape(label)}</h3>
        <p>${total} ${total === 1 ? 'entry' : 'entries'}</p>
        ${records.length ? `<ul class="sequence-runs">${records.map(({ name, contactId, startedAt, entryName, exitReason }) => `<li>
          <button class="contact-link" type="button" data-edit-contact="${contactId}">${escape(name)}</button>
          <span>${entryName !== 'Primary entry' ? escape(entryName) + ' · ' : ''}${exitLabels[exitReason] ? escape(exitLabels[exitReason]) + ' · ' : ''}Entered ${when.format(startedAt)}</span></li>`).join('')}</ul>` : ''}
        ${total > pageSize ? `<div class="people-pagination">
          <button class="button" type="button" data-report-page="${page - 1}" ${page <= 1 ? 'disabled' : ''}>Previous</button>
          <button class="button" type="button" data-report-page="${page + 1}" ${page * pageSize >= total ? 'disabled' : ''}>Next</button></div>` : ''}`;
      reportPeople.querySelector('h3').focus();
    } catch (error) {
      if (serial === reportSerial && reportDialog.open) reportStatus.textContent = error.message;
    }
  }

  reportButton.addEventListener('click', () => {
    if (!selected?.id || reportDialog.open) return;
    reportSummary.replaceChildren();
    reportPeople.replaceChildren();
    $('#sequence-report-title').textContent = selected.name + ' performance';
    reportDialog.showModal();
    loadReport();
  });
  reportDialog.addEventListener('click', event => {
    const cohort = event.target.closest('[data-cohort]');
    const page = event.target.closest('[data-report-page]');
    if (cohort) loadReport({ cohort: cohort.dataset.cohort, step: cohort.dataset.reportStep });
    if (page && reportSelection) loadReport(reportSelection, Number(page.dataset.reportPage));
  });
  reportDialog.addEventListener('close', () => { reportSerial++; });

  waitForm.addEventListener('submit', async event => {
    event.preventDefault();
    const edit = liveWaitEdit;
    const submit = waitForm.querySelector('button[type="submit"]');
    if (!edit || submit.disabled) return;
    submit.disabled = true;
    errorAt('#sequence-live-wait-error');
    try {
      const { amount, unit } = waitForm.elements;
      const result = await api(path('/' + edit.id + '/wait'), 'PATCH', {
        index: edit.index, revision: edit.revision, amount: Number(amount.value), unit: unit.value,
      });
      if (liveWaitEdit !== edit) return;
      waitDialog.close();
      remember(result);
      form.querySelector('[data-edit-live-wait="' + edit.index + '"]')?.focus();
      notice('Live wait updated');
    } catch (error) {
      if (liveWaitEdit === edit) errorAt('#sequence-live-wait-error', error.message);
    } finally { submit.disabled = false; }
  });
  waitDialog.addEventListener('close', () => { liveWaitEdit = null; });

  async function write(activate) {
    if (!workspace || busy || !selected?.canEdit) return;
    const scope = workspace;
    const previous = selected;
    const nextState = selected.state === 'live' ? 'paused' : 'live';
    if (canEdit()) {
      const invalid = Array.from(form.elements).find(field => field.willValidate && !field.validity.valid);
      if (invalid) {
        revealField(invalid);
        form.reportValidity();
        return;
      }
      const messages = draft.steps.filter(isMessage);
      if (activate) {
        const incompletePath = draft.entryPaths.find(path => !path.trigger.target.trim() || path.start === null);
        const incompleteMessage = messages.find(step => !step.body.trim() || (step.kind === 'email' && !step.subject.trim()));
        const unavailableEmail = catalog.email?.mode === 'unavailable' && messages.find(step => step.kind === 'email');
        const incompleteSms = messages.find(step => step.kind === 'sms' && (!catalog.sms?.available || !step.topicId));
        const stepField = (step, name) => form.querySelector(`[data-step="${draft.steps.indexOf(step)}"][data-step-input="${name}"]`);
        let field;
        let error;
        if (!draft.trigger.target.trim()) {
          field = form.elements.triggerTarget;
          error = 'Choose an entry trigger before going live.';
        } else if (incompletePath) {
          field = form.querySelector(`[data-entry-key="${incompletePath.key}"] [data-entry-field="${incompletePath.trigger.target.trim() ? 'start' : 'target'}"]`);
          error = 'Choose a trigger and a starting step for each entry path.';
        } else if (!draft.steps.some(step => isMessage(step) || step.kind === 'webhook')) {
          showView('builder');
          showPalette();
          error = 'Add a message or webhook before going live.';
        } else if (incompleteMessage) {
          field = stepField(incompleteMessage, incompleteMessage.body.trim() ? 'subject' : 'body');
          error = 'Complete each message before going live.';
        } else if (unavailableEmail) {
          field = stepField(unavailableEmail, 'subject');
          error = 'Connect an email sender before starting this sequence.';
        } else if (incompleteSms) {
          field = stepField(incompleteSms, 'topicId');
          error = catalog.sms?.available ? 'Choose a consent topic for every SMS step.' :
            'Connect a workspace SMS relay before going live.';
        }
        if (error) {
          errorAt('#sequence-error', error);
          if (field) {
            revealField(field);
            field.focus();
          }
          return;
        }
      }
    }
    busy = true;
    changingState = activate;
    controls();
    errorAt('#sequence-error');
    try {
      if (selected.state !== 'live' && (!activate || dirty())) {
        const data = await api(path(selected.id ? '/' + selected.id : ''), selected.id ? 'PATCH' : 'POST', draft);
        if (scope !== workspace || selected !== previous) return;
        remember(data);
      }
      if (activate) {
        const record = selected;
        const data = await api(path('/' + record.id + '/state'), 'POST', { state: nextState, revision: record.revision });
        if (scope !== workspace || selected !== record) return;
        remember(data);
      }
      notice(activate ? nextState === 'live' ? 'Sequence is live' : 'Sequence paused' : 'Sequence saved');
      reload();
    } catch (error) { if (scope === workspace) errorAt('#sequence-error', error.message); }
    finally { busy = changingState = false; if (workspace) controls(); }
  }

  function addStepToDraft(step, location) {
    const index = insertSequenceBlock(draft, step, location);
    if (index === null) {
      notice('Make room for an end block and the new path within the 20-step limit.');
      return;
    }
    insertion = {};
    canvas.reset();
    renderSteps();
    renderEntryOptions();
    controls();
    selectPanel(String(index), true);
    canvas.reveal(String(index), { fitShortJourney: isMessage(step) });
    if (isMessage(step)) form.querySelector(`[data-step="${index}"][data-step-input="${step.kind === 'email' ? 'subject' : 'body'}"]`)?.focus();
  }

  function connectCanvasBlock({ from, route, arm, entry }, target) {
    if (!canEdit()) return;
    if (entry) {
      draft.entryPaths.find(path => path.key === entry).start = target;
    } else {
      if (target <= from) {
        notice('Choose a step later in the sequence.');
        return;
      }
      const step = draft.steps[from];
      const siblingTargets = route === 'destination' ? step.paths.filter((_, index) => index !== arm).map(path => path.destination) :
        [step[route === 'match' ? 'otherwise' : 'match']];
      if (siblingTargets.includes(target)) {
        notice('Choose a different destination for each outcome of this block.');
        return;
      }
      if (route === 'destination') step.paths[arm].destination = target;
      else step[route] = target;
    }
    renderSteps();
    renderEntryOptions();
    controls();
  }

  function addBlock(kind, location = insertion) {
    if (!canEdit() || !Object.hasOwn(stepTitles, kind) || (kind === 'webhook' && !catalog.webhookConfigured)) return;
    let step = { kind };
    switch (kind) {
      case 'message': step = newMessage(); break;
      case 'email': step = { kind, subject: '', body: '' }; break;
      case 'sms': step = { kind, body: '', topicId: null }; break;
      case 'delay': step = { kind, amount: 1, unit: 'days' }; break;
      case 'wait-until': step = { kind, at: null }; break;
      case 'tag': step = { kind, action: 'add', tagId: null }; break;
      case 'branch': step = { kind, segment: '', match: null, otherwise: null }; break;
      case 'email-open': step = { kind, source: null, amount: 1, unit: 'days', match: null, otherwise: null }; break;
      case 'experiment': step = { kind, paths: [34, 33, 33].map(percent => ({ percent, destination: null })) }; break;
      case 'webhook': step = { kind, title: 'Send webhook', endpoint: '', fields: [{ key: 'name', field: 'name' }] }; break;
    }
    addStepToDraft(step, location);
  }

  $('#sequence-copy-message').addEventListener('click',async()=>{
    if (!workspace || !canEdit() || draft.steps.length>=20) return;
    const scope=workspace, sequence=draft;
    const select=copyForm.elements.campaign;
    const button=copyForm.querySelector('[type=submit]');
    const status=$('#sequence-copy-status');
    copyCandidates=[];
    select.replaceChildren(new Option('Choose a campaign',''));
    button.disabled=true;
    status.textContent='Loading saved campaigns…';
    copyDialog.showModal();
    try {
      const data=await api('/api/workspaces/'+scope.id+'/outbound');
      if (workspace!==scope || draft!==sequence || !copyDialog.open) return;
      copyCandidates=data.messages.filter(message=>message.segmentId&&message.body);
      select.append(...copyCandidates.map(row=>new Option(row.name,row.id)));
      button.disabled=!copyCandidates.length;
      status.textContent=copyCandidates.length?'':'No campaign with a saved audience is available to copy.';
    } catch(error) {
      if (workspace===scope && copyDialog.open) status.textContent=error.message;
    }
  });
  copyForm.addEventListener('submit',event=>{
    event.preventDefault();
    const source=copyCandidates.find(row=>String(row.id)===copyForm.elements.campaign.value);
    if (!source || !canEdit() || draft.steps.length>=20) return;
    copyDialog.close();
    addStepToDraft({kind:source.channel==='email'?'email':'message',
      ...(source.channel==='email' && {subject:source.subject}),body:source.body,audienceSegment:source.segmentId}, insertion);
    notice('Campaign copied. The original still has its own schedule.');
  });
  addStep.addEventListener('click', () => showPalette());
  closeInspector.addEventListener('click', () => showPalette());
  expandMessage.addEventListener('click', () => {
    const expanded = builder.dataset.messageExpanded === 'true';
    setMessageExpanded(!expanded);
    if (expanded) canvas.reveal(panel, { fitShortJourney: true });
  });
  $('#sequence-settings-button').addEventListener('click', () => {
    showView('builder');
    if (panel === 'exit') showPalette();
    else selectPanel('exit', true);
  });
  $('#sequence-back-to-library').addEventListener('click', () => {
    if (busy) return;
    readSerial++;
    toggleEditor(false);
    $('#sequence-menu-title').focus();
  });
  $('#sequence-resume-draft').addEventListener('click', () => {
    toggleEditor(true);
    showView('builder');
    editorName.focus();
  });
  editorName.addEventListener('input', () => {
    if (!canEdit()) return;
    draft.name = editorName.value;
    controls();
  });
  $('#toggle-sequence-canvas').addEventListener('click', () => {
    $('#sequence-canvas-label').textContent = $('#sequence-canvas').hidden ? 'Canvas' : 'Outline';
    canvas.render(panel);
  });
  stepTypes.addEventListener('dragstart', event => {
    const block = event.target.closest('[data-sequence-add]');
    if (!canEdit() || !block || block.disabled) return;
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(sequenceBlockMime, block.dataset.sequenceAdd);
  });
  view.addEventListener('click', event => {
    if (!workspace || busy) return;
    const viewButton = event.target.closest('[data-sequence-view]');
    if (viewButton) showView(viewButton.dataset.sequenceView);
    const node = event.target.closest('[data-sequence-node]');
    if (node) selectPanel(node.dataset.sequenceNode, true);
    if (event.target.closest('[data-new-sequence]')) {
      if (hasChanges() && !window.confirm('Discard your unsaved sequence changes?')) return;
      readSerial++;
      show(blank());
      editorName.focus({ preventScroll: true });
    }
    const add = event.target.closest('[data-sequence-add]');
    if (add) addBlock(add.dataset.sequenceAdd);
  });
  async function openSequence(id) {
    if (busy) return;
    if (selected?.id === id && dirty()) {
      readSerial++;
      toggleEditor(true);
      return;
    }
    if (selected?.id !== id && hasChanges() && !window.confirm('Discard your unsaved sequence changes?')) return;
    const request = ++readSerial;
    const scope = workspace;
    try {
      const data = await api(path('/' + id));
      if (request !== readSerial || scope !== workspace || view.hidden) return;
      show(data.sequence, data.activity, data.history, data.webhookResults);
    } catch (error) { if (request === readSerial && scope === workspace) notice(error.message); }
  }
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-sequence-id]');
    if (button) openSequence(Number(button.dataset.sequenceId));
  });
  search.addEventListener('input', renderList);
  statusFilter.addEventListener('change', renderList);

  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('input', ({ target }) => {
    if (!canEdit()) return;
    if (target.dataset.webhookField) {
      const { step, mapping, webhookField } = target.dataset;
      draft.steps[Number(step)].fields[Number(mapping)][webhookField] = target.value;
    }
    if (target.name === 'useCompanyPriority') {
      draft.companyPriority = target.checked ? { segmentId: null, rules: [{ field: 'webSessions', direction: 'desc' }] } : null;
      renderCompanyPriority();
      form.elements.useCompanyPriority.focus();
    }
    if (target.name === 'companySegment') draft.companyPriority.segmentId = Number(target.value) || null;
    if (target.dataset.companyField) {
      const { companyRule, companyField } = target.dataset;
      draft.companyPriority.rules[Number(companyRule)][companyField] = target.value;
      if (companyField === 'field') {
        renderCompanyPriority();
        form.querySelector(`[data-company-rule="${companyRule}"][data-company-field="field"]`).focus();
      }
    }
    if (target.name === 'primaryName') draft.primaryName = target.value;
    if (target.name === 'repeatMode') {
      draft.repeat = target.value === 'spacing' ? { mode: 'spacing', amount: 7, unit: 'days' } :
        target.value === 'weekly' ? { mode: 'weekly', day: 1, time: '09:00' } : null;
      renderEntryOptions();
      form.elements.repeatMode.focus();
    }
    if (target.name === 'repeatAmount') draft.repeat.amount = Number(target.value);
    if (target.name === 'repeatUnit') draft.repeat.unit = target.value;
    if (target.name === 'repeatDay') draft.repeat.day = Number(target.value);
    if (target.name === 'repeatTime') draft.repeat.time = target.value;
    if (target.name === 'stopOnReply') draft.stopOnReply = target.checked;
    if (target.name === 'exitSegment') draft.exitSegment = target.value;
    if (target.name === 'afterSequence') draft.afterSequence = Number(target.value) || null;
    if (target.name === 'goalEvent') {
      const event = target.value.trim();
      draft.goal = event ? { event, days: Number(form.elements.goalDays.value) } : null;
    }
    if (target.name === 'goalDays' && draft.goal) draft.goal.days = Number(target.value);
    if (target.name === 'triggerTarget') draft.trigger.target = target.value;
    if (target.name === 'triggerSegment') {
      if (target.value) draft.trigger.segment = target.value;
      else delete draft.trigger.segment;
    }
    if (target.name === 'triggerKind') {
      draft.trigger = { kind: target.value, target: '' };
      if (target.value === 'event' && draft.repeat?.mode === 'weekly') draft.repeat = null;
      renderTarget();
      renderEntryOptions();
      form.elements.triggerTarget.focus();
    }
    if (target.dataset.entryField) {
      const { entryKey } = target.closest('[data-entry-key]').dataset;
      const path = draft.entryPaths.find(entry => entry.key === entryKey);
      const field = target.dataset.entryField;
      if (field === 'name') path.name = target.value;
      else if (field === 'start') path.start = target.value === '' ? null : Number(target.value);
      else if (field === 'kind') {
        path.trigger = { kind: target.value, target: '' };
        renderEntryOptions();
        form.querySelector(`[data-entry-key="${entryKey}"] [data-entry-field="target"]`)?.focus();
      } else if (field === 'segment' && !target.value) delete path.trigger.segment;
      else path.trigger[field] = target.value;
    }
    const { stepInput, step, arm } = target.dataset;
    if (stepInput === 'trackOpen') {
      const email = draft.steps[Number(step)];
      if (target.checked) email.trackOpen = true;
      else {
        delete email.trackOpen;
        for (const branch of draft.steps) if (branch.kind === 'email-open' && branch.source === Number(step)) branch.source = null;
      }
      renderSteps();
      form.querySelector(`[data-step="${step}"][data-step-input="trackOpen"]`).focus();
    } else if (stepInput === 'waitMode') {
      const message = draft.steps[Number(step)];
      if (target.value) message.waitFor = { mode: target.value, amount: 1, unit: 'minutes' };
      else delete message.waitFor;
      renderSteps();
      form.querySelector(`[data-step="${step}"][data-step-input="waitMode"]`).focus();
    } else if (stepInput === 'waitAmount') draft.steps[Number(step)].waitFor.amount = Number(target.value);
    else if (stepInput === 'waitUnit') draft.steps[Number(step)].waitFor.unit = target.value;
    else if (stepInput === 'at') {
      const at = new Date(target.value).getTime();
      target.setCustomValidity(target.value && localDateTime(at) !== target.value ? 'Choose a valid time in your time zone.' : '');
      draft.steps[Number(step)].at = Number.isFinite(at) ? at : null;
    } else if (arm !== undefined) {
      draft.steps[Number(step)].paths[Number(arm)][stepInput] = target.value ? Number(target.value) : null;
    } else if (stepInput) {
      let value = target.value;
      if (['match', 'otherwise', 'source'].includes(stepInput)) value = value === '' ? null : Number(value);
      if (['amount', 'tagId'].includes(stepInput)) value = Number(value);
      if (stepInput === 'topicId') value = Number(value) || null;
      draft.steps[Number(step)][stepInput] = value;
      if (stepInput === 'audienceSegment' && draft.steps[Number(step)].kind === 'message') {
        const message = draft.steps[Number(step)];
        if (!value && message.waitFor?.mode === 'audience') delete message.waitFor;
        renderSteps();
        form.querySelector(`[data-step="${step}"][data-step-input="audienceSegment"]`).focus();
      }
      if (stepInput === 'action') {
        renderSteps();
        form.querySelector('[data-step-input="action"][data-step="' + step + '"]')?.focus();
      }
    }
    if (stepInput === 'body') {
      $(`#sequence-message-length-${step}`).textContent = messageLength(target.value, target.maxLength);
      $(`#sequence-preview-body-${step}`).textContent = target.value || 'Your message will appear here.';
    }
    if (stepInput === 'subject') $(`#sequence-preview-subject-${step}`).textContent = target.value || 'No subject yet';
    controls();
  });
  $('#sequence-entry-configuration').addEventListener('click', event => {
    if (!canEdit()) return;
    if (event.target.closest('[data-add-entry-path]') && !draft.repeat && draft.entryPaths.length < 8) {
      const key = crypto.randomUUID();
      draft.entryPaths.push({ key, name: `Entry path ${draft.entryPaths.length + 2}`, start: null, trigger: { kind: 'event', target: '' } });
      renderEntryOptions();
      form.querySelector(`[data-entry-key="${key}"] [data-entry-field="name"]`).focus();
    } else if (event.target.closest('[data-remove-entry-path]')) {
      const { entryKey } = event.target.closest('[data-entry-key]').dataset;
      draft.entryPaths = draft.entryPaths.filter(path => path.key !== entryKey);
      renderEntryOptions();
      form.querySelector('[data-add-entry-path]')?.focus();
    }
    controls();
  });
  $('#sequence-company-configuration').addEventListener('click', event => {
    if (!canEdit() || !draft.companyPriority) return;
    if (event.target.closest('[data-add-company-rule]')) {
      const next = priorityFields.find(([key]) => !draft.companyPriority.rules.some(rule => rule.field === key));
      if (!next) return;
      draft.companyPriority.rules.push({ field: next[0], direction: 'desc' });
      renderCompanyPriority();
      form.querySelector(`[data-company-rule="${draft.companyPriority.rules.length - 1}"][data-company-field="field"]`).focus();
    } else {
      const removed = event.target.closest('[data-remove-company-rule]');
      if (!removed) return;
      draft.companyPriority.rules.splice(Number(removed.dataset.removeCompanyRule), 1);
      renderCompanyPriority();
      form.querySelector('[data-add-company-rule]').focus();
    }
    controls();
  });
  $('#sequence-steps').addEventListener('click', event => {
    const composerControl = event.target.closest('[data-message-mode], [data-message-device]');
    if (composerControl) {
      const { messageMode: mode, messageDevice: device, step } = composerControl.dataset;
      if (mode) messageMode = mode;
      if (device) messageDevice = device;
      syncMessageWorkspace(step);
      return;
    }
    const mapping = event.target.closest('[data-webhook-action]');
    if (mapping && canEdit()) {
      const { step, webhookAction } = mapping.dataset;
      const fields = draft.steps[Number(step)].fields;
      if (webhookAction === 'add' && fields.length < 12) fields.push({ key: '', field: 'contact_id' });
      if (webhookAction === 'remove') fields.splice(Number(mapping.dataset.mapping), 1);
      renderSteps();
      controls();
      if (webhookAction === 'add') form.querySelector(`[data-step="${step}"][data-mapping="${fields.length - 1}"][data-webhook-field="key"]`)?.focus();
      else form.querySelector(`[data-step="${step}"][data-webhook-action="add"]`)?.focus();
      return;
    }
    const edit = event.target.closest('[data-edit-live-wait]');
    if (edit && !busy && selected?.state === 'live' && selected.canEdit) {
      const index = Number(edit.dataset.editLiveWait);
      const { amount, unit } = draft.steps[index];
      liveWaitEdit = { id: selected.id, revision: selected.revision, index };
      waitForm.elements.amount.value = amount;
      waitForm.elements.unit.value = unit;
      errorAt('#sequence-live-wait-error');
      waitDialog.showModal();
      return;
    }
    const button = event.target.closest('button[data-move], button[data-remove-step]');
    if (!button || !canEdit()) return;
    const index = Number(button.dataset.step);
    const previous = draft.steps.slice();
    const [step] = draft.steps.splice(index, 1);
    const moved = button.dataset.move === undefined ? null : index + Number(button.dataset.move);
    if (moved !== null) draft.steps.splice(moved, 0, step);
    for (const [position, block] of draft.steps.entries()) {
      const instructions = isBranch(block) ? [['match',block],['otherwise',block]] :
        block.kind === 'experiment' ? block.paths.map(path=>['destination',path]) : [];
      for (const [key,target] of instructions) {
        if (target[key] === null) continue;
        const destination = draft.steps.indexOf(previous[target[key]]);
        target[key] = destination > position ? destination : null;
      }
      if (block.kind === 'email-open' && block.source !== null) {
        const source = draft.steps.indexOf(previous[block.source]);
        block.source = source >= 0 && source < position ? source : null;
      }
    }
    for (const path of draft.entryPaths) {
      const destination = draft.steps.indexOf(previous[path.start]);
      path.start = destination < 0 ? null : destination;
    }
    canvas.reset();
    panel = moved === null ? (draft.steps[index] ? String(index) : draft.steps.length ? String(draft.steps.length - 1) : 'entry') : String(moved);
    renderSteps();
    renderEntryOptions();
    controls();
    selectPanel(panel);
    if (moved !== null) {
      const stepFocus = $('#sequence-steps').children[moved];
      (stepFocus.querySelector('button:not(:disabled)') || stepFocus.querySelector('input, textarea'))?.focus();
    } else inspectorTitle.focus();
  });
  saveButton.addEventListener('click', () => write(false));
  startButton.addEventListener('click', () => write(true));

  function showKey(key) {
    keyActive = key;
    replacing = false;
    $('#messenger-key-status').textContent = key ? 'Active key ending in ' + key.lastFour : 'No Messenger identity key yet.';
    keyButton.textContent = key ? 'Replace key…' : 'Generate key';
    keyButton.hidden = false;
  }

  async function setup() {
    if (workspace?.role !== 'owner' || keyDialog.open) return;
    const serial = ++keySerial;
    const apiOrigin = document.documentElement.dataset.apiOrigin || location.origin;
    $('#messenger-identity-example').textContent = [
      `POST ${apiOrigin}/messenger/identity`,
      'Authorization: Bearer <Messenger identity key>',
      'Content-Type: application/json',
      '',
      '{',
      '  "user_id": "customer-123",',
      '  "name": "Sample customer",',
      '  "email": "sample@example.com"',
      '}',
    ].join('\n');
    keyButton.hidden = true;
    $('#messenger-key-reveal').hidden = true;
    $('#messenger-key-value').value = '';
    $('#messenger-key-status').textContent = 'Loading key…';
    errorAt('#messenger-key-error');
    keyDialog.showModal();
    try {
      const data = await api(keyPath());
      if (serial === keySerial && keyDialog.open) showKey(data.key);
    } catch (error) { if (serial === keySerial) errorAt('#messenger-key-error', error.message); }
  }

  for (const button of view.querySelectorAll('[data-messenger-setup]')) button.addEventListener('click', setup);
  keyButton.addEventListener('click', async () => {
    if (keyActive && !replacing) {
      replacing = true;
      $('#messenger-key-status').textContent = 'Replacing the key expires existing Messenger tokens.';
      keyButton.textContent = 'Confirm replacement';
      return;
    }
    const serial = keySerial;
    keyButton.disabled = true;
    errorAt('#messenger-key-error');
    try {
      const result = await api(keyPath(), 'POST', { rotate: replacing });
      if (serial !== keySerial || !keyDialog.open) return;
      showKey(result);
      $('#messenger-key-value').value = result.key;
      $('#messenger-key-reveal').hidden = false;
      $('#messenger-key-value').select();
    } catch (error) { if (serial === keySerial) errorAt('#messenger-key-error', error.message); }
    finally { keyButton.disabled = false; }
  });
  keyDialog.addEventListener('close', () => {
    keySerial++;
    keyActive = null;
    $('#messenger-key-value').value = '';
  });
  $('#copy-messenger-key').addEventListener('click', async () => {
    const input = $('#messenger-key-value');
    try { await navigator.clipboard.writeText(input.value); notice('Messenger key copied'); }
    catch { input.select(); }
  });

  return {
    reload, openSequence,
    selectWorkspace(value) {
      canvas.reset(true);
      workspace = value;
      selected = draft = null;
      activity = [];
      webhookResults = [];
      catalog = { sequences: [], events: [], segments: [], companySegments: [], tags: [], email: null, webhookConfigured: false };
      clearTimeout(timer);
      listSerial++;
      readSerial++;
      keySerial++;
      toggleEditor(false);
      if (keyDialog.open) keyDialog.close();
      if (reportDialog.open) reportDialog.close();
      if (waitDialog.open) waitDialog.close();
      if (copyDialog.open) copyDialog.close();
      $('#sequence-canvas-label').textContent = 'Outline';
      search.value = '';
      statusFilter.value = '';
      errorAt('#sequence-error');
      for (const button of view.querySelectorAll('[data-messenger-setup]')) button.hidden = workspace?.role !== 'owner';
      view.querySelector('[data-sequence-add="webhook"]').hidden = workspace?.role !== 'owner';
      renderList();
    },
  };
}
