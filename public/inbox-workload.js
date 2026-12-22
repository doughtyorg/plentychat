import { showSettingsEditor } from './workspace-settings.js';
const algorithmLabels = { manual: 'Manual', round_robin: 'Round robin', balanced: 'Balanced' };
const aggregationLabels = { median: 'median', average: 'average', min: 'minimum', max: 'maximum' };
const used = (assigned, reserved, limit) => `${assigned + reserved}${limit === null ? ' / Unlimited' : ' / ' + limit}`;
const duration = seconds => {
  if (seconds === null) return '—';
  const rounded = Math.round(seconds);
  return rounded < 60 ? `${rounded}s` : `${Math.floor(rounded / 60)}m ${rounded % 60}s`;
};

export function initInboxWorkload({ api, escape, openQueue }) {
  const trigger = document.querySelector('#open-inbox-workload');
  const dialog = document.querySelector('#inbox-workload-dialog');
  const content = document.querySelector('#inbox-workload-content');
  const status = document.querySelector('#inbox-workload-status');
  const view = document.querySelector('#inbox-workload-view');
  const team = document.querySelector('#workload-team');
  const teamFilter = team.closest('label');
  const settingsPanel = document.querySelector('#workload-settings');
  const settingsForm = document.querySelector('#workload-settings-form');
  let workspace, snapshot, activeLoad, lastMarkup, settingsLoaded;

  const queueLink = (filter, name) => `<button class="contact-link" type="button" data-workload-queue="${filter}">${escape(name)}</button>`;
  const table = (headers, rows) => `<div class="workload-table"><table>
    <thead><tr>${headers.map(header => `<th scope="col">${header}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => `<tr>${row.map((cell, index) =>
      index ? `<td>${cell}</td>` : `<th scope="row">${cell}</th>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
  const capStatus = value => value ? ' <strong class="workload-at-capacity">At capacity</strong>' : '';
  const sum = (rows, key) => rows.reduce((total, row) => total + (Number(row[key]) || 0), 0);
  const metrics = items => `<dl class="workload-metrics">${items.map(([label, value, tone]) =>
    `<div class="workload-metric"${tone ? ` data-tone="${tone}"` : ''}><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
  const stateText = agent => agent.availability === 'away' ? `<span class="badge yellow badge-dot">Away</span>${agent.reason ? ' <span class="workload-reason">' + escape(agent.reason) + '</span>' : ''}` : '<span class="badge green badge-dot">Active</span>';

  function render() {
    if (!snapshot) return;
    const byTeam = view.value === 'teams';
    teamFilter.hidden = !byTeam;
    const selectedTeam = team.value;
    const options = '<option value="">All team inboxes</option>' + snapshot.teams.map(row =>
      `<option value="${row.id}">${escape(row.name)}</option>`).join('');
    if (options !== team.dataset.options) {
      team.innerHTML = team.dataset.options = options;
      if (snapshot.teams.some(row => String(row.id) === selectedTeam)) team.value = selectedTeam;
    }
    const shownTeams = snapshot.teams.filter(row => !team.value || String(row.id) === team.value);
    const responseHeading = 'First response (' + aggregationLabels[snapshot.settings.responseAggregation] + ')';
    const separate = snapshot.ticketMode === 'separate';
    const ticketColumn = agent => separate ? [
      used(agent.ticketAssigned, 0, agent.ticketCapacity) + capStatus(agent.ticketCapacity !== null && agent.ticketAssigned >= agent.ticketCapacity),
    ] : [];
    let markup;
    if (byTeam) {
      const unassigned = sum(shownTeams, 'unassigned');
      markup = metrics([['Open', sum(shownTeams, 'open')], ['Unassigned', unassigned, unassigned ? 'warn' : ''],
        ['Awaiting reply', sum(shownTeams, 'awaitingReply')], ['Idle', sum(shownTeams, 'idle')]]);
      markup += shownTeams.length ? table(
        ['Inbox', 'Assignment', 'Active', 'At capacity', 'Open', 'Unassigned', 'Awaiting reply', 'Idle', 'Snoozed', responseHeading],
        shownTeams.map(row => [
          queueLink('team:' + row.id, row.name), algorithmLabels[row.algorithm], row.active,
          row.algorithm === 'balanced' ? row.atCapacity : '—', row.open, row.unassigned, row.awaitingReply, row.idle,
          row.snoozed, duration(row.firstResponseSeconds),
        ]),
      ) : '<p class="settings-inline-empty">No team inboxes yet. Create a team inbox to see its workload here.</p>';
      if (team.value && shownTeams[0]?.members.length) {
        markup += table(['Teammate', 'Availability', 'Inbox slots used', 'Workspace slots used', ...(separate ? ['Workspace ticket slots'] : [])],
          shownTeams[0].members.map(agent => [
          queueLink(agent.id, agent.name), stateText(agent),
          used(agent.inboxAssigned, agent.inboxReserved, agent.inboxLimit) + capStatus(agent.inboxAtCapacity),
          used(agent.assigned, agent.reserved, agent.capacity) + capStatus(agent.atCapacity),
          ...ticketColumn(agent),
        ]));
      }
    } else {
      const away = snapshot.teammates.filter(agent => agent.availability === 'away').length;
      const full = snapshot.teammates.filter(agent => agent.atCapacity).length;
      markup = metrics([['Active teammates', snapshot.teammates.length - away], ['Away', away],
        ['Assigned', sum(snapshot.teammates, 'assigned')], ['At capacity', full, full ? 'warn' : '']]);
      markup += table(['Teammate', 'Availability', 'Assigned', 'Idle', 'Wrap-up', 'Workspace slots used',
        ...(separate ? ['Workspace ticket slots'] : []), responseHeading], snapshot.teammates.map(agent => [
        queueLink(agent.id, agent.name), stateText(agent), agent.assigned, agent.idle, agent.reserved,
        used(agent.assigned, agent.reserved, agent.capacity) + capStatus(agent.atCapacity),
        ...ticketColumn(agent),
        duration(agent.firstResponseSeconds),
      ]));
    }
    if (markup !== lastMarkup) content.innerHTML = lastMarkup = markup;
  }

  async function refresh() {
    if (!dialog.open || activeLoad || !workspace) return;
    const request = Symbol();
    activeLoad = request;
    try {
      const result = await api(`/api/workspaces/${workspace.id}/inbox-routing/dashboard`);
      if (activeLoad !== request || !dialog.open) return;
      snapshot = result;
      if (!settingsLoaded || !settingsPanel.open) {
        const { responseAggregation, idleSeconds, includeAutomatedTime } = snapshot.settings;
        settingsForm.elements.responseAggregation.value = responseAggregation;
        settingsForm.elements.idleSeconds.value = idleSeconds;
        settingsForm.elements.includeAutomatedTime.checked = includeAutomatedTime;
        settingsLoaded = true;
      }
      settingsPanel.hidden = false;
      status.textContent = '';
      render();
    } catch (error) {
      if (activeLoad === request && dialog.open) status.textContent = error.message;
    } finally {
      if (activeLoad === request) activeLoad = null;
    }
  }

  dialog.addEventListener('close', () => {
    activeLoad = null;
  });
  trigger.addEventListener('click', () => {
    snapshot = null;
    lastMarkup = '';
    settingsLoaded = false;
    settingsPanel.open = false;
    settingsPanel.hidden = true;
    content.textContent = '';
    status.textContent = 'Loading workload…';
    showSettingsEditor(dialog);
    refresh();
  });
  view.addEventListener('change', render);
  team.addEventListener('change', render);
  settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const form = new FormData(settingsForm);
    const scope = workspace.id;
    const submit = settingsForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      await api(`/api/workspaces/${scope}/inbox-routing/dashboard/settings`, 'PATCH', {
        responseAggregation: form.get('responseAggregation'), idleSeconds: Number(form.get('idleSeconds')),
        includeAutomatedTime: form.has('includeAutomatedTime'),
      });
      if (workspace?.id === scope && dialog.open) {
        settingsPanel.open = false;
        activeLoad = null;
        await refresh();
      }
    } catch (error) {
      if (workspace?.id === scope && dialog.open) status.textContent = error.message;
    } finally { submit.disabled = false; }
  });
  content.addEventListener('click', event => {
    const button = event.target.closest('[data-workload-queue]');
    if (!button) return;
    dialog.close();
    openQueue(button.dataset.workloadQueue);
  });
  setInterval(() => { if (!document.hidden) refresh(); }, 2_000);

  return {
    render(next) {
      if (workspace?.id !== next?.id && dialog.open) dialog.close();
      workspace = next;
      trigger.hidden = workspace?.role !== 'owner';
    },
  };
}
