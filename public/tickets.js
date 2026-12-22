import { mobileTicketLayout, mountMobileTicketReply } from './mobile-ticket-replies.js';
import { mountTicketEngineering } from './ticket-engineering.js';

const categories = { customer: 'Customer', back_office: 'Back office', tracker: 'Tracker' };
const groups = { open: 'Open', waiting: 'Waiting', closed: 'Closed' };
const kinds = { text: 'Text', number: 'Number', select: 'Choice', checkbox: 'Checkbox' };
const sources = { '': 'No prefill', subject: 'Conversation subject', contact_name: 'Contact name', contact_email: 'Contact email' };
const defaults = [
  { key: 'submitted', label: 'Submitted', group: 'open' },
  { key: 'in_progress', label: 'In progress', group: 'open' },
  { key: 'waiting_customer', label: 'Waiting on customer', group: 'waiting', onReply: 'in_progress' },
  { key: 'resolved', label: 'Resolved', group: 'closed' },
];
const keyFrom = name => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 40);
const categoryIcons = { customer: 'i-people', back_office: 'i-book', tracker: 'i-code' };
const categoryTones = { customer: 'blue', back_office: '', tracker: 'yellow' };
const initials = name => String(name || '').trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] || '').join('').toUpperCase();
const plural = (count, word) => count + ' ' + word + (count === 1 ? '' : 's');
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const dayFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const yearFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeFormat = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const fullFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function shortDate(value) {
  const date = new Date(value);
  const now = new Date();
  if (sameDay(date, now)) return timeFormat.format(date);
  return date.getFullYear() === now.getFullYear() ? dayFormat.format(date) : yearFormat.format(date);
}

function duration(ms) {
  if (ms < 1000) return '<1 s';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return seconds + ' s';
  if (seconds < 3600) return Math.floor(seconds / 60) + ' min';
  const hours = Math.floor(seconds / 3600);
  return hours + ' h ' + Math.floor((seconds % 3600) / 60) + ' min';
}

export function initTickets({ api, escape, notice, openConversation, openInbox, currentConversation }) {
  const $ = selector => document.querySelector(selector);
  const view = $('#tickets-view');
  const filters = $('#ticket-filters');
  const clearFilters = filters.querySelector('[data-clear-ticket-filters]');
  const queue = $('#ticket-queue');
  const queueError = $('#ticket-queue-error');
  const dialog = $('#ticket-dialog');
  const body = $('#ticket-dialog-body');
  let workspace;
  let types = [];
  let config = { teams: [], teammates: [] };
  let queueRequest = 0;
  let dialogRequest = 0;

  function endpoint(path) { return '/api/workspaces/' + workspace.id + path; }

  function options(entries, value) {
    return entries.map(([key, label]) =>
      '<option value="' + escape(String(key)) + '"' + (String(key) === String(value) ? ' selected' : '') + '>' + escape(label) + '</option>').join('');
  }

  function showError(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }

  function openDialog(title) {
    $('#ticket-heading').textContent = title;
    body.replaceChildren();
    if (!dialog.open) dialog.showModal();
    return ++dialogRequest;
  }

  function ticketButton(ticket) {
    return '<button type="button" class="ticket-link" data-ticket="' + ticket.id + '"><span class="ticket-link-id">#' + ticket.id +
      '</span><span class="ticket-link-title">' + escape(ticket.title) + '</span></button>';
  }

  function stateBadge(label, group) {
    return '<span class="ticket-state" data-group="' + escape(group || '') + '"><span class="ticket-status-dot" aria-hidden="true"></span>' + escape(label) + '</span>';
  }

  function typeBadge(type) {
    return '<span class="ticket-type-name"><span class="ticket-type-icon" data-category="' + escape(type.category) + '" aria-hidden="true"><span class="icon ' +
      (categoryIcons[type.category] || 'i-book') + '"></span></span>' + escape(type.name ?? type.typeName) + '</span>';
  }

  function holder(ticket) {
    const person = config.teammates.find(item => item.id === ticket.assigneeId);
    const team = config.teams.find(item => item.id === ticket.teamId);
    if (!person && !team) return '<span class="ticket-unassigned">Unassigned</span>';
    const name = person?.name || team.name;
    const label = initials(name);
    const badge = person?.avatarUrl
      ? '<span class="avatar tone-' + ((person.id % 5) + 1) + ' has-avatar-img" data-initials="' + escape(label) + '" aria-hidden="true"><img class="avatar-img" src="' + escape(person.avatarUrl) + '" alt=""></span>'
      : '<span class="avatar tone-' + ((person?.id ?? team.id) % 5 + 1) + '" aria-hidden="true">' + escape(label) + '</span>';
    return '<span class="ticket-assignee">' + badge + '<span>' + escape(name) + (person && team ? '<small>' + escape(team.name) + '</small>' : '') + '</span></span>';
  }

  function updatedTime(value) {
    return '<time datetime="' + escape(value) + '" title="' + escape(fullFormat.format(new Date(value))) + '">' + escape(shortDate(value)) + '</time>';
  }

  async function loadTypes() {
    const scope = workspace;
    const [data, assignments] = await Promise.all([api(endpoint('/ticket-types')), api(endpoint('/tickets/config'))]);
    if (scope !== workspace) return false;
    types = data.types;
    config = assignments;
    const select = filters.elements.type;
    const visible = mobileTicketLayout.matches ? types.filter(type => type.category === 'customer') : types;
    select.innerHTML = options([['', 'All types'], ...visible.map(type => [type.id, type.name])], select.value);
    $('#ticket-types').innerHTML = types.length ? `<ul class="ticket-type-list">${types.map(type => `
      <li><button class="ticket-type-row" type="button" data-ticket-type="${type.id}">
        <span class="ticket-type-icon" data-category="${escape(type.category)}" aria-hidden="true"><span class="icon ${categoryIcons[type.category] || 'i-book'}"></span></span>
        <span class="ticket-type-copy"><strong>${escape(type.name)}</strong><small>${plural(type.fields.length, 'attribute')} · ${plural(type.states.length, 'state')}${type.selfServe ? ' · Messenger form' : ''}</small></span>
        <span class="ticket-type-category badge${categoryTones[type.category] ? ' ' + categoryTones[type.category] : ''}">${categories[type.category]}</span><span class="icon i-right" aria-hidden="true"></span>
      </button></li>`).join('')}</ul>` : '<p class="ticket-types-empty">No ticket types yet. Create one to choose the attributes and states teammates use.</p>';
    return true;
  }

  function queueMessage(heading, description = '', icon = 'i-book', action = '') {
    return `<div class="ticket-empty desk-empty">
      <div class="ticket-empty-icon desk-empty-icon" aria-hidden="true"><span class="icon ${icon}"></span></div>
      <h3>${heading}</h3>${description ? `<p>${description}</p>` : ''}${action}
    </div>`;
  }

  function emptyQueue(filtered) {
    if (filtered) return queueMessage('No matching tickets', 'Try a different search or clear your filters.', 'i-search',
      '<button type="button" class="button" data-clear-ticket-filters>Clear filters</button>');
    if (mobileTicketLayout.matches) return queueMessage('No customer tickets yet', 'Shared customer tickets will appear here.');
    if (types.some(type => type.category !== 'customer')) return queueMessage('No tickets yet',
      'Create a ticket here or start one from a conversation in the Inbox.', 'i-book',
      '<button type="button" class="button primary" data-create-queue-ticket>New ticket</button>');
    if (types.length) return queueMessage('No tickets yet', 'Open a conversation in the Inbox to create a customer ticket.', 'i-book',
      '<button type="button" class="button" data-open-ticket-inbox>Go to Inbox</button>');
    if (workspace.role === 'owner') return queueMessage('No tickets yet', 'Create a ticket type to set up the fields and statuses for your first tickets.', 'i-book',
      '<button type="button" class="button primary" data-create-queue-type>New ticket type</button>');
    return queueMessage('No tickets yet', 'A workspace owner needs to set up a ticket type before you can create tickets.');
  }

  function queueTable(tickets) {
    return `<div class="ticket-table-scroll"><table class="ticket-table desk-table" aria-label="Ticket queue">
      <thead><tr><th scope="col" class="ticket-id-col">ID</th><th scope="col">Title</th><th scope="col">Type</th><th scope="col">State</th><th scope="col">Assignee</th><th scope="col">Visibility</th><th scope="col" class="ticket-updated-col">Updated</th></tr></thead>
      <tbody>${tickets.map(ticket => `<tr class="ticket-row" data-ticket="${ticket.id}">
        <td class="ticket-id-cell">#${ticket.id}</td>
        <td class="ticket-title-cell"><button type="button" class="ticket-queue-link" data-ticket="${ticket.id}"><strong>${escape(ticket.title)}</strong></button></td>
        <td>${typeBadge({ name: ticket.typeName, category: ticket.category })}</td>
        <td>${stateBadge(ticket.stateLabel, ticket.stateGroup)}</td>
        <td>${holder(ticket)}</td>
        <td class="ticket-visibility-cell" data-visibility="${ticket.visibility === 'shared' ? 'shared' : 'internal'}">${ticket.visibility === 'shared' ? 'Shared with customer' : 'Internal'}</td>
        <td class="ticket-updated-cell">${updatedTime(ticket.updatedAt)}</td>
      </tr>`).join('')}</tbody></table></div>
      <p class="ticket-queue-count">${plural(tickets.length, 'ticket')}</p>`;
  }

  async function reload() {
    if (!workspace) return;
    const request = ++queueRequest;
    const path = endpoint('/tickets');
    if (!queue.hasChildNodes()) queue.innerHTML = queueMessage('Loading tickets…', '', 'i-clock');
    queue.setAttribute('aria-busy', 'true');
    try {
      if (!await loadTypes() || request !== queueRequest) return;
      const params = new URLSearchParams();
      for (const [key, value] of new FormData(filters)) if (value.trim()) params.set(key, value.trim());
      const filtered = params.size > 0;
      const mobile = mobileTicketLayout.matches;
      if (mobile) { params.set('category', 'customer'); params.set('shared', 'true'); }
      const data = await api(path + '?' + params);
      if (request !== queueRequest) return;
      showError(queueError, '');
      clearFilters.hidden = !filtered || !data.tickets.length;
      queue.innerHTML = data.tickets.length ? (mobile ? submissionList(data.tickets) : queueTable(data.tickets)) : emptyQueue(filtered);
      if (!mobile && !$('#ticket-report').hidden) loadReport();
    } catch (error) {
      if (request !== queueRequest) return;
      showError(queueError, error.message);
      clearFilters.hidden = true;
      queue.innerHTML = queueMessage('Couldn’t load tickets', '', 'i-reopen',
        '<button type="button" class="button" data-retry-ticket-queue>Try again</button>');
    } finally {
      if (request === queueRequest) queue.removeAttribute('aria-busy');
    }
  }

  function submissionList(tickets) {
    return `<ul class="mobile-ticket-list">${tickets.map(ticket => `<li>${ticketButton(ticket)}
      <span>${escape(ticket.typeName)} · ${escape(ticket.stateLabel)}</span></li>`).join('')}</ul>`;
  }

  async function loadReport() {
    const scope = workspace;
    const days = $('#ticket-report-days').value;
    const element = $('#ticket-report-results');
    try {
      const result = await api(endpoint('/tickets/report?days=' + days));
      if (scope !== workspace || $('#ticket-report-days').value !== days) return;
      const range = $('#ticket-report-days').selectedOptions[0]?.textContent || 'Selected window';
      element.innerHTML = '<dl class="ticket-report-counts"><div><dt>Created</dt><dd>' + result.created + '</dd><dd class="ticket-report-window">' + escape(range) + '</dd></div>' +
        '<div><dt>Resolved</dt><dd>' + result.resolved + '</dd><dd class="ticket-report-window">' + escape(range) + '</dd></div>' +
        '<div><dt>Workspace total</dt><dd>' + result.total + '</dd><dd class="ticket-report-window">All time</dd></div></dl>' +
        '<h4>Recent tickets</h4>' + (result.tickets.length ? '<div class="ticket-report-recent"><table class="ticket-table desk-table" aria-label="Recent tickets">' +
          '<thead><tr><th scope="col" class="ticket-id-col">ID</th><th scope="col">Title</th><th scope="col">Type</th><th scope="col">State</th><th scope="col" class="ticket-updated-col">Updated</th></tr></thead><tbody>' +
          result.tickets.map(ticket => '<tr class="ticket-row" data-lifecycle="' + ticket.id + '"><td class="ticket-id-cell">#' + ticket.id +
            '</td><td class="ticket-title-cell"><button type="button" class="ticket-queue-link" data-lifecycle="' + ticket.id + '" aria-label="View lifecycle for ticket #' +
            ticket.id + '"><strong>' + escape(ticket.title) + '</strong></button></td><td>' + typeBadge({ name: ticket.typeName, category: ticket.category }) +
            '</td><td>' + stateBadge(ticket.stateLabel, ticket.stateGroup) + '</td><td class="ticket-updated-cell">' + updatedTime(ticket.updatedAt) + '</td></tr>').join('') +
          '</tbody></table></div>' : '<p class="ticket-report-empty">No tickets yet.</p>');
    } catch (error) {
      if (scope === workspace) element.textContent = error.message;
    }
  }

  function showReport() {
    if (mobileTicketLayout.matches) return;
    $('#ticket-report').hidden = false;
    $('#show-ticket-report').setAttribute('aria-expanded', 'true');
    $('#ticket-report-heading').focus();
    loadReport();
  }

  function hideReport() {
    $('#ticket-report').hidden = true;
    $('#show-ticket-report').setAttribute('aria-expanded', 'false');
  }

  async function openLifecycle(id) {
    const request = openDialog('Ticket #' + id + ' lifecycle');
    try {
      const { intervals } = await api(endpoint('/tickets/' + id + '/lifecycle'));
      if (request !== dialogRequest) return;
      body.innerHTML = '<p class="ticket-handoff-intro">Each step shows who held the ticket, its state, and how long it stayed there.</p>' +
        '<ol class="ticket-handoff" aria-label="Handoff diagram">' + intervals.map(interval => {
          const owner = [interval.team, interval.assignee].filter(Boolean).join(' · ') || 'Unassigned';
          return '<li' + (interval.endedAt ? '' : ' data-current') + '><span class="ticket-handoff-marker" aria-hidden="true"></span>' +
            '<div class="ticket-handoff-head"><strong>' + escape(owner) + '</strong>' + stateBadge(interval.stateLabel, interval.stateGroup) + '</div>' +
            '<div class="ticket-handoff-meta"><time datetime="' + escape(interval.startedAt) + '">' + escape(new Date(interval.startedAt).toLocaleString()) +
            '</time><span class="ticket-elapsed" data-ms="' + interval.elapsedMs + '">' + escape(duration(interval.elapsedMs)) +
            (interval.endedAt ? '' : ' · Current') + '</span></div></li>';
        }).join('') + '</ol><footer class="desk-editor-footer"><button type="button" class="button primary" data-ticket="' + id + '">Open ticket details</button></footer>';
    } catch (error) {
      if (request === dialogRequest) body.textContent = error.message;
    }
  }

  function renderLinkedReports(element, reports, tracker, request) {
    if (!reports.length) {
      element.innerHTML = '<p class="ticket-section-empty">No linked customer tickets.</p>';
      return;
    }
    element.innerHTML = '<form class="desk-form ticket-bulk-form"><fieldset><legend>Select linked customer tickets</legend>' +
      reports.map(report => '<div class="ticket-bulk-row"><label class="ticket-check"><input type="checkbox" name="reports" value="' + report.id +
        '" aria-label="Select ticket #' + report.id + '"></label>' + ticketButton(report) + ' ' + stateBadge(report.stateLabel, report.stateGroup) + '</div>').join('') +
      '</fieldset><label>Move selected tickets to<select name="group">' + options([['', 'Keep current state'], ...Object.entries(groups)], tracker.stateGroup) +
      '</select></label><label>Messenger update<textarea name="message" rows="3" maxlength="4000" placeholder="Optional message sent to each customer in Messenger"></textarea></label>' +
      '<p class="form-error" role="alert" hidden></p><div class="ticket-section-actions"><button class="button" type="submit">Update selected tickets</button></div></form>';
    const form = element.querySelector('form');
    const submit = form.querySelector('[type=submit]');
    let requestId;
    form.addEventListener('input', () => { requestId = undefined; });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const ids = new FormData(form).getAll('reports').map(Number);
      const error = form.querySelector('.form-error');
      if (!ids.length) {
        showError(error, 'Select at least one linked ticket.');
        return;
      }
      const message = form.elements.message.value.trim();
      const group = form.elements.group.value || null;
      if (!group && !message) {
        showError(error, 'Choose a state group or enter a Messenger update.');
        return;
      }
      requestId ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
      submit.disabled = true;
      try {
        const result = await api(endpoint('/tickets/' + tracker.id + '/tracker-updates'), 'POST', { ids, requestId, message, group });
        if (request !== dialogRequest) return;
        notice(result.updated + ' tickets updated · ' + result.delivered + ' Messenger updates sent');
        reload();
        openDetail(tracker.id);
      } catch (failure) {
        if (request === dialogRequest) showError(error, failure.message);
      } finally {
        submit.disabled = false;
      }
    });
  }

  function editorType(saved) {
    const request = openDialog(saved ? 'Edit ticket type' : 'New ticket type');
    let draft = saved ? structuredClone(saved) : { name: '', category: 'customer', fields: [], states: structuredClone(defaults) };
    body.innerHTML = '<form class="desk-form ticket-type-editor"><fieldset class="desk-editor-section"><legend>Ticket type details</legend>' +
      '<div class="desk-editor-grid"><label>Type name<input name="name" maxlength="80" required placeholder="e.g. Bug report"></label>' +
      '<label>Category<select name="category">' + options(Object.entries(categories), draft.category) + '</select></label></div>' +
      '<p class="desk-field-hint ticket-category-hint">Customer tickets can be shared with the customer. Back-office tickets stay internal. Trackers group related customer tickets.</p>' +
      '<label class="ticket-check" data-self-serve><input type="checkbox" name="selfServe"> Let customers submit this type from Messenger</label></fieldset>' +
      '<div data-ticket-fields></div><div data-ticket-states></div><p class="form-error" role="alert" hidden></p>' +
      '<footer class="desk-editor-footer"><button class="button primary" type="submit">Save ticket type</button></footer></form>';
    const form = body.querySelector('form');
    form.elements.name.value = draft.name;
    form.elements.selfServe.checked = Boolean(draft.selfServe);
    const attr = body.querySelector('[data-ticket-fields]');
    const states = body.querySelector('[data-ticket-states]');
    const locked = workspace.role !== 'owner';
    form.querySelector('[type=submit]').hidden = locked;
    form.elements.name.disabled = locked;
    form.elements.category.disabled = locked;
    form.elements.selfServe.disabled = locked;

    function group(index, kind, label, content, meta = '') {
      return '<fieldset class="ticket-config-row" data-' + kind + '-index="' + index + '"' + (locked ? ' disabled' : '') +
        '><legend><span>' + label + ' ' + (index + 1) + '</span>' + meta + '</legend>' + content +
        '<button class="button small ghost ticket-remove-row" type="button" data-remove="' + kind + '">Remove ' + label.toLowerCase() + '</button></fieldset>';
    }

    function heading(title, description) {
      return '<div class="ticket-editor-heading"><h3>' + title + '</h3><p>' + description + '</p></div>';
    }

    function render() {
      form.querySelector('[data-self-serve]').hidden = draft.category !== 'customer';
      attr.innerHTML = heading('Attributes', 'Fields teammates fill in on each ticket. Customer-facing attributes also appear in Messenger.') +
        (draft.fields.length ? '' : '<p class="ticket-section-empty">No attributes yet.</p>') + draft.fields.map((field, index) => {
        const parents = draft.fields.slice(0, index).filter(item => item.kind === 'select' && item.key);
        const parent = parents.find(item => item.key === field.condition?.field);
        return group(index, 'field', 'Attribute',
          '<label>Attribute label<input name="fieldLabel" maxlength="80" required value="' + escape(field.label) + '"></label>' +
          '<label>Attribute key<input name="fieldKey" pattern="[a-z][a-z0-9_]{0,39}" maxlength="40" value="' + escape(field.key) + '" placeholder="Generated from the label"></label>' +
          '<label>Field type<select name="fieldKind">' + options(Object.entries(kinds), field.kind) + '</select></label>' +
          (field.kind === 'select' ? '<label>Options separated by commas<input name="fieldOptions" required value="' + escape((field.options || []).join(', ')) + '"></label>' : '') +
          (field.kind === 'text' ? '<label>Prefill<select name="fieldPrefill">' + options(Object.entries(sources), field.prefill || '') + '</select></label>' : '') +
          '<div class="ticket-config-checks"><label class="ticket-check"><input type="checkbox" name="fieldRequired"' + (field.required ? ' checked' : '') + '> Required</label>' +
          (draft.category === 'customer' ? '<label class="ticket-check"><input type="checkbox" name="fieldCustomer"' + (field.customer ? ' checked' : '') + '> Show to customer</label>' : '') + '</div>' +
          (parents.length ? '<label>Show when<select name="conditionField">' + options([['', 'Always show'], ...parents.map(item => [item.key, item.label])], parent?.key || '') + '</select></label>' : '') +
          (parent ? '<label>Choice equals<select name="conditionValue">' + options([['', 'Choose an option'], ...parent.options.map(option => [option, option])], field.condition?.value || '') + '</select></label>' : ''),
          '<span class="badge ticket-kind-badge">' + escape(kinds[field.kind] || 'Text') + '</span>' + (field.condition?.field ? '<span class="badge blue">Conditional</span>' : ''));
      }).join('') + (locked ? '' : '<button class="button small ticket-add-row" type="button" data-add="field"><span class="ticket-plus" aria-hidden="true"></span>Add attribute</button>');
      states.innerHTML = heading('States', 'Every state belongs to Open, Waiting, or Closed, which drives filters and reporting.') + draft.states.map((state, index) => group(index, 'state', 'State',
        '<label>State label<input name="stateLabel" maxlength="80" required value="' + escape(state.label) + '"></label>' +
        '<label>State key<input name="stateKey" pattern="[a-z][a-z0-9_]{0,39}" maxlength="40" value="' + escape(state.key) + '" placeholder="Generated from the label"></label>' +
        '<label>Group<select name="stateGroup">' + options(Object.entries(groups), state.group) + '</select></label>' +
        (state.group === 'waiting' && draft.category === 'customer' ?
          '<label>On customer reply<select name="onReply">' + options([['', 'Keep this state'], ...draft.states.filter(item => item.group === 'open' && item.key).map(item => [item.key, item.label])], state.onReply || '') + '</select></label>' : ''),
        '<span class="ticket-status-dot" data-group="' + escape(state.group) + '" aria-hidden="true"></span>')).join('') +
        (locked ? '' : '<button class="button small ticket-add-row" type="button" data-add="state"><span class="ticket-plus" aria-hidden="true"></span>Add state</button>');
    }

    function readDraft() {
      const read = (row, name) => row.querySelector('[name="' + name + '"]')?.value;
      const fields = [...attr.querySelectorAll('[data-field-index]')].map(row => {
        const label = read(row, 'fieldLabel');
        const kind = read(row, 'fieldKind');
        const conditionField = read(row, 'conditionField');
        const conditionValue = read(row, 'conditionValue');
        return { key: read(row, 'fieldKey') || keyFrom(label), label, kind,
          required: row.querySelector('[name=fieldRequired]').checked,
          customer: row.querySelector('[name=fieldCustomer]')?.checked || false,
          ...(kind === 'select' && { options: (read(row, 'fieldOptions') || '').split(',').map(option => option.trim()).filter(Boolean) }),
          ...(kind === 'text' && read(row, 'fieldPrefill') && { prefill: read(row, 'fieldPrefill') }),
          ...(conditionField && { condition: { field: conditionField, value: conditionValue || '' } }),
        };
      });
      const stateRows = [...states.querySelectorAll('[data-state-index]')].map(row => {
        const label = read(row, 'stateLabel');
        const group = read(row, 'stateGroup');
        const onReply = read(row, 'onReply');
        return { key: read(row, 'stateKey') || keyFrom(label), label, group,
          ...(group === 'waiting' && onReply && { onReply }) };
      });
      draft = { ...draft, name: form.elements.name.value, category: form.elements.category.value, fields, states: stateRows,
        selfServe: form.elements.category.value === 'customer' && form.elements.selfServe.checked };
    }

    form.addEventListener('change', event => {
      if (!['category', 'fieldKind', 'fieldOptions', 'fieldKey', 'conditionField', 'stateGroup', 'stateKey'].includes(event.target.name)) return;
      const name = event.target.name;
      render();
      // Rebuilding dependent controls leaves the changed selector usable by keyboard.
      const row = event.target.closest('fieldset');
      const updatedRow = row?.dataset.fieldIndex !== undefined ? attr.querySelector('[data-field-index="' + row.dataset.fieldIndex + '"]')
        : states.querySelector('[data-state-index="' + row?.dataset.stateIndex + '"]');
      updatedRow?.querySelector('[name="' + name + '"]')?.focus();
    }, false);
    form.addEventListener('change', readDraft, true);
    form.addEventListener('click', event => {
      const button = event.target.closest('[data-add], [data-remove]');
      if (!button) return;
      readDraft();
      if (button.dataset.add === 'field') draft.fields.push({ key: '', label: '', kind: 'text' });
      if (button.dataset.add === 'state') draft.states.push({ key: '', label: '', group: 'open' });
      if (button.dataset.remove === 'field') draft.fields.splice(Number(button.closest('fieldset').dataset.fieldIndex), 1);
      if (button.dataset.remove === 'state') draft.states.splice(Number(button.closest('fieldset').dataset.stateIndex), 1);
      render();
      if (button.dataset.add) (button.dataset.add === 'field' ? attr : states).querySelector('fieldset:last-of-type input').focus();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      readDraft();
      try {
        await api(endpoint(saved ? '/ticket-types/' + saved.id : '/ticket-types'), saved ? 'PATCH' : 'POST', draft);
        if (request !== dialogRequest) return;
        dialog.close();
        notice('Ticket type saved');
        reload();
      } catch (error) {
        if (request === dialogRequest) showError(form.querySelector('.form-error'), error.message);
      }
    });
    render();
  }

  async function createTicket(conversation = null) {
    const request = openDialog(conversation ? 'Create ticket from conversation' : 'New ticket');
    try {
      if (!await loadTypes() || request !== dialogRequest) return;
      const available = conversation ? types : types.filter(type => type.category !== 'customer');
      if (!available.length) {
        body.innerHTML = queueMessage('No ticket types available', conversation ? 'Create a ticket type before creating tickets.' :
          'Create a back-office or tracker type, or open a conversation to create a customer ticket.');
        return;
      }
      renderTicketForm({ request, available, conversation, type: available[0] });
    } catch (error) {
      if (request === dialogRequest) body.textContent = error.message;
    }
  }

  async function openDetail(id) {
    const request = openDialog('Ticket #' + id);
    try {
      if (mobileTicketLayout.matches) {
        await mountMobileTicketReply({ api, path: endpoint('/tickets/' + id + '/reply'), root: body, escape,
          isCurrent: () => request === dialogRequest, openConversation: id => { dialog.close(); openConversation(id); } });
        return;
      }
      const [detail] = await Promise.all([api(endpoint('/tickets/' + id)), loadTypes()]);
      if (request !== dialogRequest) return;
      renderTicketForm({ request, available: types.filter(type => type.category === detail.type.category), detail, type: detail.type });
    } catch (error) {
      if (request === dialogRequest) body.textContent = error.message;
    }
  }

  function openEngineeringComposer(source) {
    const available = types.filter(item => item.category === 'tracker');
    const request = openDialog('Create engineering issue');
    if (available.length) renderTicketForm({ request, available, type: available[0], engineeringSource: source });
  }

  function renderTicketForm({ request, available, conversation, detail, type, engineeringSource }) {
    const existing = detail?.ticket;
    let values = existing ? { ...existing.values } : {};
    let displayed = [];
    let renderingAttributes = false;
    let prefillRequest = 0;
    const renderPart = html => body.insertAdjacentHTML('beforeend', html);
    if (engineeringSource) renderPart('<div class="ticket-context"><span class="ticket-context-label">Operational ticket</span>' + ticketButton(engineeringSource) + '</div>');
    if (conversation) renderPart('<div class="ticket-context"><span class="icon i-chat" aria-hidden="true"></span><span>Conversation #' + conversation.id +
      ' · ' + escape(conversation.name) + '</span></div>');
    const title = '<label class="ticket-title-field"><span class="visually-hidden">Ticket title</span><input name="title" class="desk-title-field" maxlength="160" required placeholder="Ticket title"></label>';
    const summary = existing ? '<header class="ticket-drawer-summary"><div class="ticket-drawer-meta">' + typeBadge(detail.type) +
      '<span class="ticket-drawer-id">#' + existing.id + '</span></div>' + title +
      '<div class="ticket-drawer-badges"><span data-ticket-state-pill>' + stateBadge(existing.stateLabel, existing.stateGroup) + '</span><span class="badge">' +
      (existing.visibility === 'shared' ? 'Shared with customer' : 'Internal ticket') + '</span></div>' +
      (detail.contact ? '<p class="ticket-drawer-requester">Requested by <strong>' + escape(detail.contact.name) + '</strong>' +
        (detail.contact.email ? ' · ' + escape(detail.contact.email) : '') + '</p>' : '') +
      '<div class="ticket-drawer-actions">' + (detail.source ? '<button type="button" class="button small" data-ticket-source="' + detail.source.id +
        '"><span class="icon i-chat" aria-hidden="true"></span>Open original conversation</button>' : '') +
      '<button type="button" class="button small" data-lifecycle="' + existing.id + '"><span class="icon i-clock" aria-hidden="true"></span>View lifecycle</button></div></header>' : title;
    renderPart('<form class="desk-form ticket-edit" id="ticket-edit-form">' + summary +
      '<fieldset class="desk-editor-section ticket-attribute-list"><legend>Ticket details</legend>' +
      '<label>Ticket type<select name="type">' + options((available.length ? available : [type]).map(item => [item.id, item.name + ' · ' + categories[item.category]]), type.id) + '</select></label>' +
      (existing ? '<label>State<select name="state"></select></label>' : '') +
      '<label>Team<select name="team">' + options([['', 'Unassigned'], ...config.teams.map(item => [item.id, item.name])], existing?.teamId ?? '') +
      '</select></label><label>Assignee<select name="assignee">' + options([['', 'Unassigned'], ...config.teammates.map(item => [item.id, item.name])], existing?.assigneeId ?? '') +
      '</select></label></fieldset>' +
      (!existing && conversation ? '<label class="ticket-check" data-share-ticket><input name="share" type="checkbox" checked> Share this ticket with the customer</label>' : '') +
      '<fieldset class="desk-editor-section ticket-attribute-list ticket-attributes-section"><legend>Attributes</legend>' +
      '<div data-ticket-attributes></div><div data-ticket-tracker></div></fieldset><p class="form-error" role="alert" hidden></p></form>');
    const form = $('#ticket-edit-form');
    const inputArea = form.querySelector('[data-ticket-attributes]');
    const trackerArea = form.querySelector('[data-ticket-tracker]');
    const footer = document.createElement('footer');
    footer.className = 'desk-editor-footer ticket-drawer-footer';
    footer.innerHTML = '<button class="button primary" type="submit" form="ticket-edit-form">' +
      (existing ? 'Save ticket' : engineeringSource ? 'Create and link issue' : 'Create ticket') + '</button>';
    const save = footer.firstElementChild;
    const errorLine = form.querySelector('.form-error');
    form.elements.title.value = existing?.title || engineeringSource?.title || conversation?.subject?.slice(0, 160) || '';

    function readValues() {
      for (const field of displayed) {
        const input = form.elements.namedItem('attribute-' + field.key);
        if (field.kind === 'checkbox') values[field.key] = input.checked;
        else if (field.kind === 'number') values[field.key] = input.value === '' ? null : input.valueAsNumber;
        else values[field.key] = input.value;
      }
    }

    function renderAttributes() {
      displayed = [];
      const visible = new Set();
      renderingAttributes = true;
      inputArea.innerHTML = type.fields.map(field => {
        if (field.condition && (!visible.has(field.condition.field) || values[field.condition.field] !== field.condition.value)) {
          delete values[field.key];
          return '';
        }
        visible.add(field.key);
        displayed.push(field);
        const id = 'attribute-' + field.key;
        const current = Object.hasOwn(values, field.key) ? values[field.key] ?? '' : '';
        const required = field.required ? ' required' : '';
        let control;
        if (field.kind === 'select') control = '<select name="' + id + '" aria-label="' +
          escape(field.label + (field.customer ? '' : ' (internal)')) + '"' + required + '>' +
          options([['', 'Choose an option'], ...field.options.map(option => [option, option])], current) + '</select>';
        else if (field.kind === 'checkbox') control = '<input type="checkbox" name="' + id + '"' + (current === true ? ' checked' : '') + '>';
        else control = '<input name="' + id + '" type="' + (field.kind === 'number' ? 'number" step="any' : 'text" maxlength="4000') + '" value="' + escape(String(current)) + '"' + required +
          ' placeholder="' + (field.required ? 'Required' : 'Empty') + '">';
        const label = '<span class="ticket-attribute-label">' + escape(field.label) + (field.customer ? '' : ' <small>(internal)</small>') + '</span>';
        return field.kind === 'checkbox' ? '<label class="ticket-check">' + label + control + '</label>' : '<label>' + label + control + '</label>';
      }).join('');
      renderingAttributes = false;
    }

    async function showTracker() {
      trackerArea.replaceChildren();
      if (type.category !== 'customer' || !types.some(item => item.category === 'tracker')) return;
      const selectedType = type.id;
      try {
        const rows = await Promise.all(types.filter(item => item.category === 'tracker').map(item => api(endpoint('/tickets?type=' + item.id))));
        if (request !== dialogRequest || selectedType !== type.id) return;
        const trackers = rows.flatMap(row => row.tickets);
        trackerArea.innerHTML = '<label>Tracker ticket<select name="tracker">' +
          options([['', 'No tracker'], ...trackers.map(item => [item.id, '#' + item.id + ' ' + item.title])], existing?.trackerId || '') + '</select></label>';
      } catch (error) {
        if (request === dialogRequest) showError(errorLine, error.message);
      }
    }

    async function showType() {
      const pending = ++prefillRequest;
      const share = form.querySelector('[data-share-ticket]');
      if (share) share.hidden = type.category !== 'customer';
      if (existing) {
        const state = type.states.find(item => item.key === existing.state) || type.states.find(item => item.group === existing.stateGroup) || type.states[0];
        form.elements.state.innerHTML = options(type.states.map(item => [item.key, item.label]), state.key);
      } else if (conversation) {
        save.disabled = true;
        try {
          const data = await api(endpoint('/tickets/prefill?type=' + type.id + '&conversation=' + conversation.id));
          if (request !== dialogRequest || pending !== prefillRequest) return;
          values = { ...data.values, ...values };
        } catch (error) {
          if (request === dialogRequest && pending === prefillRequest) showError(errorLine, error.message);
        } finally {
          if (request === dialogRequest && pending === prefillRequest) save.disabled = false;
        }
      }
      if (request !== dialogRequest || pending !== prefillRequest) return;
      renderAttributes();
      showTracker();
    }

    form.elements.type.addEventListener('change', () => {
      readValues();
      const previous = type;
      type = available.find(item => item.id === Number(form.elements.type.value));
      values = Object.fromEntries(type.fields.filter(field => {
        const earlier = previous.fields.find(item => item.key === field.key);
        return earlier?.kind === field.kind && (!field.customer || earlier.customer) &&
          (field.kind !== 'select' || field.options.includes(values[field.key])) && Object.hasOwn(values, field.key);
      })
        .map(field => [field.key, values[field.key]]));
      showType();
    });
    inputArea.addEventListener('change', event => {
      if (renderingAttributes) return;
      if (type.fields.some(field => 'attribute-' + field.condition?.field === event.target.name)) {
        readValues();
        const name = event.target.name;
        renderAttributes();
        form.elements.namedItem(name).focus();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      readValues();
      const trackerId = form.elements.tracker ? Number(form.elements.tracker.value) || null : undefined;
      const input = { typeId: type.id, title: form.elements.title.value, values, trackerId,
        teamId: Number(form.elements.team.value) || null, assigneeId: Number(form.elements.assignee.value) || null };
      if (existing) Object.assign(input, { revision: existing.revision, state: form.elements.state.value });
      else Object.assign(input, { conversationId: conversation?.id, shared: form.elements.share?.checked });
      save.disabled = true;
      try {
        const result = engineeringSource ? await api(endpoint('/tickets/' + engineeringSource.id + '/engineering'), 'POST',
          { action: 'create', revision: engineeringSource.revision, issue: input }) :
          await api(endpoint(existing ? '/tickets/' + existing.id : '/tickets'), existing ? 'PATCH' : 'POST', input);
        if (request !== dialogRequest) return;
        notice(existing ? 'Ticket saved' : engineeringSource ? 'Engineering issue created' : 'Ticket created');
        reload();
        openDetail(result.ticket.id);
      } catch (error) {
        if (request === dialogRequest) showError(errorLine, error.message);
      } finally {
        save.disabled = false;
      }
    });
    if (existing) {
      renderPart('<section class="ticket-history ticket-section" data-ticket-engineering></section>');
      mountTicketEngineering(body.querySelector('[data-ticket-engineering]'), {
        detail, canCreate: types.some(item => item.category === 'tracker'), api, endpoint, escape, options, ticketButton, notice, showError,
        openComposer: () => openEngineeringComposer(existing), isCurrent: () => request === dialogRequest,
        refresh: () => { reload(); openDetail(existing.id); },
      });
      if (existing.category === 'tracker') {
        renderPart('<section class="ticket-section" data-linked-reports><header class="ticket-section-heading"><h3>Linked customer tickets</h3><span class="badge">' +
          existing.linkedReports + ' linked reports</span></header><div></div></section>');
        api(endpoint('/tickets?tracker=' + existing.id)).then(data => {
          if (request === dialogRequest) renderLinkedReports(body.querySelector('[data-linked-reports] div'), data.tickets, existing, request);
        }).catch(error => { if (request === dialogRequest) showError(errorLine, error.message); });
      }
      renderPart('<section class="ticket-history ticket-section ticket-activity"><header class="ticket-section-heading"><h3>Activity</h3></header><ol>' +
        detail.history.map(item => '<li data-kind="' + escape(item.kind || '') + '"><span class="ticket-activity-marker" aria-hidden="true"></span><div class="ticket-activity-copy"><strong>' +
          escape(item.actor || (item.kind === 'customer_reply' ? 'Customer reply' : 'System')) +
          '</strong> <span>' + escape(item.detail) + '</span> <time datetime="' + escape(item.happenedAt) + '">' +
          escape(fullFormat.format(new Date(item.happenedAt))) + '</time></div></li>').join('') + '</ol></section>' +
        '<form class="desk-form ticket-note-form" id="ticket-note"><label>Internal note<textarea name="body" rows="3" maxlength="4000" required placeholder="Add a note for your team. Customers never see internal notes."></textarea></label>' +
        '<p class="form-error" role="alert" hidden></p><div class="ticket-section-actions"><button class="button small" type="submit">Add internal note</button></div></form>');
      const note = $('#ticket-note');
      note.addEventListener('submit', async event => {
        event.preventDefault();
        const button = note.querySelector('button');
        button.disabled = true;
        try {
          await api(endpoint('/tickets/' + existing.id + '/notes'), 'POST', { body: note.elements.body.value });
          if (request === dialogRequest) openDetail(existing.id);
        } catch (error) {
          if (request === dialogRequest) showError(note.querySelector('.form-error'), error.message);
        } finally {
          button.disabled = false;
        }
      });
      form.elements.state.addEventListener('change', () => {
        const state = type.states.find(item => item.key === form.elements.state.value);
        if (state) form.querySelector('[data-ticket-state-pill]').innerHTML = stateBadge(state.label, state.group);
      });
    }
    body.append(footer);
    showType();
  }

  async function openConversationTickets() {
    const conversation = currentConversation();
    if (!conversation) return;
    const request = openDialog('Conversation tickets');
    try {
      if (mobileTicketLayout.matches) {
        const { tickets } = await api(endpoint('/tickets?category=customer&shared=true&conversation=' + conversation.id));
        if (request === dialogRequest) body.innerHTML = tickets.length ? submissionList(tickets) : '<p>No customer tickets linked to this conversation.</p>';
        return;
      }
      if (!await loadTypes() || request !== dialogRequest) return;
      const [data, formsData] = await Promise.all([api(endpoint('/tickets?conversation=' + conversation.id)),
        api(endpoint('/tickets/forms?conversation=' + conversation.id))]);
      if (request !== dialogRequest) return;
      body.innerHTML = '<section class="ticket-section"><header class="ticket-section-heading"><h3>Linked tickets</h3></header><div class="ticket-linked">' +
        (data.tickets.length ? data.tickets.map(ticket => '<div class="ticket-linked-row">' + ticketButton(ticket) + stateBadge(ticket.stateLabel, ticket.stateGroup) + '</div>').join('') :
          '<p class="ticket-section-empty">No tickets linked to this conversation.</p>') +
        '</div><div class="ticket-section-actions"><button type="button" class="button primary" data-create-from-conversation>Create from conversation</button>' +
        (conversation.channel === 'chat' ? '<button type="button" class="button" data-send-form>Send a ticket form</button>' : '') + '</div></section>' +
        (formsData.forms.length ? '<section class="ticket-section"><header class="ticket-section-heading"><h3>Sent forms</h3></header><ul class="ticket-form-list">' + formsData.forms.map(form =>
          '<li><span>' + escape(form.name) + '</span>' + (form.ticketId ?
            '<button type="button" class="button small" data-ticket="' + form.ticketId + '">View submission #' + form.ticketId + '</button>' : '<span class="badge yellow">Awaiting submission</span>') + '</li>').join('') + '</ul></section>' : '');
      body.querySelector('[data-create-from-conversation]').addEventListener('click', () => createTicket(conversation));
      body.querySelector('[data-send-form]')?.addEventListener('click', () => sendForm(conversation));
    } catch (error) {
      if (request === dialogRequest) body.textContent = error.message;
    }
  }

  function sendForm(conversation) {
    const request = openDialog('Send a ticket form');
    const available = types.filter(type => type.category === 'customer' && type.fields.some(field => field.customer));
    if (!available.length) {
      body.textContent = 'Create a customer ticket type with customer attributes first.';
      return;
    }
    body.innerHTML = '<form class="desk-form"><p class="ticket-handoff-intro">The customer fills in this ticket type’s customer attributes in Messenger.</p><label>Customer ticket type<select name="type">' +
      options(available.map(type => [type.id, type.name]), available[0].id) + '</select></label>' +
      '<p class="form-error" role="alert" hidden></p><footer class="desk-editor-footer"><button type="submit" class="button primary">Send form</button></footer></form>';
    const form = body.querySelector('form');
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const save = form.querySelector('[type=submit]');
      save.disabled = true;
      try {
        await api(endpoint('/tickets/forms'), 'POST', { conversationId: conversation.id, typeId: Number(form.elements.type.value) });
        if (request !== dialogRequest) return;
        notice('Ticket form sent');
        openConversationTickets();
      } catch (error) {
        if (request === dialogRequest) showError(form.querySelector('.form-error'), error.message);
      } finally {
        save.disabled = false;
      }
    });
  }

  filters.addEventListener('submit', event => { event.preventDefault(); reload(); });
  let searchTimer;
  filters.elements.q.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reload, 300);
  });
  filters.addEventListener('change', event => {
    if (event.target.name === 'group' || event.target.name === 'type') reload();
  });
  mobileTicketLayout.addEventListener('change', () => {
    if (dialog.open) dialog.close();
    if (!view.hidden) reload();
  });
  $('#new-ticket').addEventListener('click', () => createTicket());
  $('#new-ticket-type').addEventListener('click', () => editorType());
  $('#show-ticket-report').addEventListener('click', () => {
    if ($('#ticket-report').hidden) showReport();
    else hideReport();
  });
  $('#ticket-report-days').addEventListener('change', loadReport);
  $('#open-conversation-tickets').addEventListener('click', openConversationTickets);
  view.addEventListener('click', event => {
    if (event.target.closest('[data-clear-ticket-filters]')) {
      filters.reset();
      filters.elements.q.focus();
      reload();
      return;
    }
    if (event.target.closest('[data-create-queue-ticket]')) createTicket();
    if (event.target.closest('[data-create-queue-type]')) editorType();
    if (event.target.closest('[data-open-ticket-inbox]')) openInbox();
    if (event.target.closest('[data-retry-ticket-queue]')) reload();
    const type = event.target.closest('[data-ticket-type]');
    const ticket = event.target.closest('[data-ticket]');
    const lifecycle = event.target.closest('[data-lifecycle]');
    if (type) editorType(types.find(item => item.id === Number(type.dataset.ticketType)));
    if (ticket) openDetail(Number(ticket.dataset.ticket));
    if (lifecycle) openLifecycle(Number(lifecycle.dataset.lifecycle));
  });
  body.addEventListener('click', event => {
    const ticket = event.target.closest('[data-ticket]');
    const source = event.target.closest('[data-ticket-source]');
    const lifecycle = event.target.closest('[data-lifecycle]');
    if (ticket) openDetail(Number(ticket.dataset.ticket));
    if (lifecycle) openLifecycle(Number(lifecycle.dataset.lifecycle));
    if (source) {
      dialog.close();
      openConversation(Number(source.dataset.ticketSource));
    }
  });
  dialog.addEventListener('close', () => { dialogRequest++; body.replaceChildren(); });
  return { reload, showReport, selectWorkspace(next) {
    workspace = next;
    queueRequest++;
    dialogRequest++;
    if (dialog.open) dialog.close();
    types = [];
    config = { teams: [], teammates: [] };
    filters.reset();
    clearFilters.hidden = true;
    queue.replaceChildren();
    queue.removeAttribute('aria-busy');
    showError(queueError, '');
    $('#ticket-types').replaceChildren();
    $('#ticket-report-results').replaceChildren();
    hideReport();
    $('#new-ticket-type').hidden = next?.role !== 'owner';
  } };
}
