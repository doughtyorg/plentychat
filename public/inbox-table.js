const optionalColumns = {
  assignee: 'Assignee', status: 'Status', priority: 'Priority', teamId: 'Team', channel: 'Channel',
  updatedAt: 'Last activity', waitSince: 'Waiting since',
};
const defaultColumns = ['assignee', 'status', 'priority'];
const maxSelection = 250;
const statusChanges = { resolve: 'resolved', wait: 'waiting', reopen: 'open' };

export function initInboxTable({ grid, escape, statuses, priorities, dateTime, rerender, onBulk, onExport, viewerBadge }) {
  const list = grid.querySelector('#conversation-rows');
  const toggle = grid.querySelector('#inbox-layout-toggle');
  const tools = grid.querySelector('#inbox-table-tools');
  const menu = grid.querySelector('#inbox-column-menu');
  const options = grid.querySelector('#inbox-column-options');
  const bulk = grid.querySelector('#inbox-bulk-actions');
  const assigneeLabel = grid.querySelector('#inbox-bulk-assignee');
  const priorityLabel = grid.querySelector('#inbox-bulk-priority');
  const snoozeLabel = grid.querySelector('#inbox-bulk-snooze');
  const notesLabel = grid.querySelector('#inbox-bulk-include-notes');
  const submit = grid.querySelector('#inbox-bulk-submit');
  const checked = new Set();
  let preferenceKey, selectedMembers, currentRows = [];
  let settings = { enabled: false, columns: defaultColumns };
  let busy = false, generation = 0;

  options.innerHTML = Object.entries(optionalColumns).map(([key, label]) =>
    `<label><input type="checkbox" data-inbox-column="${key}">${label}</label>`).join('');

  function apply() {
    grid.dataset.inboxLayout = settings.enabled ? 'table' : 'list';
    const label = settings.enabled ? 'List view' : 'Table view';
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-pressed', settings.enabled);
    toggle.title = label;
    tools.hidden = !settings.enabled;
    for (const input of options.querySelectorAll('input')) input.checked = settings.columns.includes(input.dataset.inboxColumn);
  }

  function persist() {
    if (!preferenceKey) return;
    try { localStorage.setItem(preferenceKey, JSON.stringify(settings)); } catch { /* The view works for this session. */ }
  }

  function syncBulkForm() {
    const action = bulk.elements.action.value;
    bulk.hidden = !settings.enabled || !checked.size;
    grid.querySelector('#inbox-bulk-selection').textContent = `${checked.size} selected`;
    assigneeLabel.hidden = action !== 'assign';
    priorityLabel.hidden = action !== 'priority';
    snoozeLabel.hidden = action !== 'snooze';
    notesLabel.hidden = action !== 'export';
    bulk.elements.action.disabled = busy;
    bulk.elements.assignee.disabled = busy || assigneeLabel.hidden;
    bulk.elements.priority.disabled = busy || priorityLabel.hidden;
    bulk.elements.snooze.disabled = busy || snoozeLabel.hidden;
    bulk.elements.includeNotes.disabled = busy || notesLabel.hidden;
    submit.textContent = action === 'export' ? 'Download' : 'Apply';
    for (const button of bulk.querySelectorAll('button')) button.disabled = busy;
  }

  function selectWorkspace(workspace, user) {
    generation++;
    preferenceKey = workspace && user ? `bettercom-inbox-table:${workspace.id}:${user.id}` : null;
    settings = { enabled: false, columns: defaultColumns };
    if (preferenceKey) {
      try {
        const saved = JSON.parse(localStorage.getItem(preferenceKey));
        if (saved && Array.isArray(saved.columns)) settings = { enabled: saved.enabled === true,
          columns: Object.keys(optionalColumns).filter(key => saved.columns.includes(key)) };
      } catch { /* Use the default view if the browser cannot load a preference. */ }
    }
    busy = false;
    selectedMembers = undefined;
    currentRows = [];
    checked.clear();
    menu.open = false;
    bulk.reset();
    apply();
    syncBulkForm();
  }

  function toggleLayout() {
    settings.enabled = !settings.enabled;
    checked.clear();
    menu.open = false;
    apply();
    persist();
    rerender();
  }

  function render(rows, current, members, teams = []) {
    const visible = new Set(rows.map(row => row.id));
    for (const id of checked) if (!visible.has(id)) checked.delete(id);
    currentRows = rows;
    if (!settings.enabled) return null;
    const names = new Map(members.map(member => [member.id, member.name]));
    const teamNames = new Map(teams.map(team => [team.id, team.name]));
    const signature = JSON.stringify(members.map(member => [member.id, member.name]));
    if (selectedMembers !== signature) {
      selectedMembers = signature;
      const select = bulk.elements.assignee;
      const choice = select.value;
      select.innerHTML = '<option value="">Choose assignee</option><option value="unassigned">Unassigned</option>' +
        members.map(member => `<option value="${member.id}">${escape(member.name)}</option>`).join('');
      select.value = names.has(Number(choice)) || choice === 'unassigned' ? choice : '';
    }
    syncBulkForm();
    if (!rows.length) return '';
    const columns = settings.columns;
    const all = rows.length <= maxSelection && checked.size === rows.length;
    const cellValues = {
      assignee: row => escape(names.get(row.assignee) || 'Unassigned'),
      teamId: row => escape(teamNames.get(row.teamId) || '—'),
      status: row => statuses[row.status],
      priority: row => priorities[row.priority],
      channel: row => row.channel === 'email' ? 'Email' : 'Live chat',
      updatedAt: row => dateTime(row.updatedAt),
      waitSince: row => row.waitSince ? dateTime(row.waitSince) : '—',
    };
    const content = rows.map(row => {
      const currentRow = row.id === current;
      const selected = checked.has(row.id);
      return `<tr data-current="${currentRow}">
        <td><input type="checkbox" data-check-conversation="${row.id}" aria-label="Select ${escape(row.name)}" ${selected ? 'checked' : ''}
          ${busy || (!selected && checked.size >= maxSelection) ? 'disabled' : ''}></td>
        <td class="inbox-subject"><button type="button" data-conversation="${row.id}" ${currentRow ? 'aria-current="true"' : ''}>
          <strong>${escape(row.name)}</strong><span title="${escape(row.subject)}">${escape(row.subject)}</span></button>${row.followNotifications ? '<span class="row-unread" role="img" aria-label="New activity on followed conversation"></span>' : ''}${viewerBadge(row.id)}</td>
        ${columns.map(key => `<td>${cellValues[key](row)}</td>`).join('')}
      </tr>`;
    }).join('');
    const selectAll = rows.length <= maxSelection
      ? `<input type="checkbox" id="inbox-check-all" aria-label="Select all visible conversations" ${all ? 'checked' : ''} ${busy ? 'disabled' : ''}>` : '';
    return `<table class="inbox-table" aria-label="Conversations">
      <thead><tr><th scope="col">${selectAll}</th><th scope="col">Conversation</th>
      ${columns.map(key => `<th scope="col">${optionalColumns[key]}</th>`).join('')}</tr></thead>
      <tbody>${content}</tbody></table>`;
  }

  toggle.addEventListener('click', toggleLayout);
  options.addEventListener('change', () => {
    settings.columns = [...options.querySelectorAll('input:checked')].map(input => input.dataset.inboxColumn);
    persist();
    rerender();
  });
  list.addEventListener('change', event => {
    const input = event.target;
    if (input.id === 'inbox-check-all') {
      checked.clear();
      if (input.checked) for (const row of currentRows) checked.add(row.id);
    } else if (input.dataset.checkConversation) {
      const id = Number(input.dataset.checkConversation);
      if (input.checked) checked.add(id);
      else checked.delete(id);
    } else return;
    rerender();
  });
  bulk.elements.action.addEventListener('change', syncBulkForm);
  grid.querySelector('#inbox-clear-selection').addEventListener('click', () => {
    checked.clear();
    rerender();
    list.querySelector('input[data-check-conversation]')?.focus();
  });
  bulk.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !checked.size) return;
    const { action, assignee, priority, snooze, includeNotes } = Object.fromEntries(new FormData(bulk));
    const changes = action === 'assign' ? { assignee: assignee === 'unassigned' ? null : Number(assignee) }
      : action === 'priority' ? { priority }
        : action === 'snooze' ? { status: 'waiting', snoozedUntil: Date.parse(snooze) } : { status: statusChanges[action] };
    const requestedGeneration = generation;
    busy = true;
    rerender();
    const success = action === 'export'
      ? await onExport([...checked], Boolean(includeNotes)) : await onBulk([...checked], changes);
    if (requestedGeneration !== generation) return;
    busy = false;
    if (success) {
      checked.clear();
      bulk.reset();
    }
    rerender();
    if (success) list.querySelector('button[data-conversation]')?.focus();
  });

  return {
    selectWorkspace, toggleLayout, render,
    resetSelection() { checked.clear(); },
    syncSelectAll() {
      const field = list.querySelector('#inbox-check-all');
      if (field) field.indeterminate = checked.size > 0 && checked.size < currentRows.length;
    },
  };
}
