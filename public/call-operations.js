import { showSettingsEditor } from './workspace-settings.js';
const phases = { waiting: 'Waiting', invited: 'Invited', connecting: 'Connecting', live: 'Connected', wrapping: 'Participant remains' };
const outcomeColumns = [
  ['answered', 'Answered'], ['missed', 'Missed'], ['abandoned', 'Abandoned'],
  ['declined', 'Declined'], ['canceled', 'Canceled'], ['interrupted', 'Interrupted'],
];
const defaultCards = ['live', 'daily', 'weekly'];
const $ = selector => document.querySelector(selector);

export function initCallOperations({ api, escape, workspace, openConversation, openSupervision }) {
  const dialog = $('#call-operations');
  const filter = $('#call-dashboard-team');
  const tabs = $('#call-dashboard-tab');
  const cards = $('#call-dashboard-cards');
  const form = $('#call-dashboard-form');
  const settings = $('#call-recording-settings');
  const settingsStatus = settings.querySelector('[data-call-settings-status]');
  const requests = $('#call-request-form');
  const requestsSwitch = requests.elements.customerRequests;
  const requestsStatus = requests.querySelector('[data-call-requests-status]');
  const error = $('#call-dashboard-error');
  let report;
  let workspaceId;
  let stamp = 0;
  let timer;
  let loading = false;
  let markup;
  let settingsLoaded = false;
  let requestsSave = 0;
  let requestsQueue = Promise.resolve();
  const path = resource => '/api/workspaces/' + workspaceId + '/reports/calls' + resource;

  function showError(message = '') {
    if (error.textContent !== message) error.textContent = message;
    error.hidden = !message;
  }

  function options(items, initial, label, selection) {
    return '<option value="">' + initial + '</option>' + items.map(item =>
      `<option value="${item.id}" ${Number(selection) === item.id ? 'selected' : ''}>${escape(item[label])}</option>`).join('');
  }

  function queue(data) {
    if (!data.queue.length) return '<section class="call-dashboard-section" aria-label="Live queue"><h3>Live queue</h3><p class="call-dashboard-empty">No calls in this queue.</p></section>';
    return `<section class="call-dashboard-section" aria-label="Live queue"><h3>Live queue <span class="badge">${data.queue.length}</span></h3><ul class="call-dashboard-queue">${data.queue.map(row => {
      const team = data.teams.find(item => item.id === row.teamId);
      const assignable = team ? data.teammates.filter(item => team.members.includes(item.id)) : data.teammates;
      return `<li data-call-id="${escape(row.id)}">
        <div><button class="button" type="button" data-open-call-thread="${row.conversationId}">${escape(row.customer)}</button>
          <span><span class="badge" data-tone="${row.phase === 'live' ? 'green' : row.phase === 'waiting' ? 'yellow' : 'blue'}">${escape(phases[row.phase])}</span> ${escape(row.team ?? 'Unassigned team')}</span></div>
        ${row.teammate ? `<p>${row.phase === 'waiting' ? 'Pinned to' : 'Teammate'} ${escape(row.teammate)}</p>` : ''}
        ${openSupervision && row.phase === 'live' ? `<button class="button" type="button" data-supervise-call="${escape(row.id)}">Monitor call</button>` : ''}
        ${row.phase === 'waiting' && assignable.length ? `<form data-pin-call>
          <label>Teammate<select name="teammate" required>${options(assignable, 'Choose a teammate', 'name', row.teammateId)}</select></label>
          <button class="button" type="submit">Pin call</button>
        </form>` : ''}
      </li>`;
    }).join('')}</ul></section>`;
  }

  function outcomes(period, data) {
    const title = period === 'weekly' ? 'Weekly outcomes' : 'Daily outcomes';
    const entries = [data.totals, ...data.agents];
    return `<section class="call-dashboard-section" aria-label="${title}"><h3>${title}</h3><div class="call-dashboard-table desk-table-wrap">
      <table class="desk-table" aria-label="${title} by teammate">
        <thead><tr><th scope="col">Teammate</th>${outcomeColumns.map(([, label]) => '<th scope="col">' + label + '</th>').join('')}</tr></thead>
        <tbody>${entries.map(row => `<tr><th scope="row">${escape(row.name ?? 'Total')}</th>
          ${outcomeColumns.map(([key]) => '<td>' + row[key] + '</td>').join('')}</tr>`).join('')}</tbody>
      </table></div></section>`;
  }

  function selectedTab() {
    return report?.tabs.find(tab => tab.id === Number(tabs.value));
  }

  function render() {
    const visible = selectedTab()?.cards ?? defaultCards;
    const html = visible.map(key => key === 'live' ? queue(report) : outcomes(key, report[key])).join('');
    if (markup === html) return;
    const active = document.activeElement;
    const focused = active?.closest('[data-call-id]');
    const selectedTeammate = focused?.querySelector('select')?.value;
    const selector = active?.closest('[data-pin-call]') && active.matches('button')
      ? '[data-pin-call] button' : active?.tagName.toLowerCase();
    cards.innerHTML = html;
    markup = html;
    if (focused && selector) {
      const current = [...cards.querySelectorAll('[data-call-id]')].find(row => row.dataset.callId === focused.dataset.callId);
      const select = current?.querySelector('select');
      if (select && selectedTeammate) select.value = selectedTeammate;
      (current?.querySelector(selector) || filter).focus({ preventScroll: true });
    }
  }

  async function load() {
    if (!dialog.open || loading) return;
    if (workspace()?.id !== workspaceId) { dialog.close(); return; }
    const version = stamp;
    const team = filter.value;
    loading = true;
    try {
      const result = await api(path(team ? '?team=' + encodeURIComponent(team) : ''));
      if (!dialog.open || version !== stamp || workspace()?.id !== workspaceId) return;
      report = result;
      const currentTab = tabs.value;
      showError();
      if (!settingsLoaded) {
        settings.elements.enabled.checked = result.recording.enabled;
        settings.elements.greeting.value = result.recording.greeting;
        requestsSwitch.checked = result.requests.customerRequests;
        requestsSwitch.disabled = false;
        settingsLoaded = true;
      }
      filter.innerHTML = options(report.teams, 'All teams', 'name', team);
      tabs.innerHTML = options(report.tabs, 'Call overview', 'name', currentTab);
      render();
    } catch (exception) {
      if (version === stamp) showError(exception.message);
    } finally {
      loading = false;
      if (version !== stamp && dialog.open) void load();
    }
  }

  function reload() {
    stamp++;
    showError();
    void load();
  }

  $('#open-call-operations').addEventListener('click', () => {
    workspaceId = workspace()?.id;
    if (!workspaceId || dialog.open) return;
    report = undefined;
    markup = undefined;
    filter.value = tabs.value = '';
    cards.replaceChildren();
    form.reset();
    settings.reset();
    requests.reset();
    requestsSave++;
    requestsSwitch.disabled = true;
    settingsLoaded = false;
    settingsStatus.textContent = requestsStatus.textContent = '';
    showSettingsEditor(dialog);
    // A call request save still in flight from the last visit lands before the switch reads the saved value.
    void requestsQueue.then(reload);
    timer = setInterval(load, 2400);
  });
  dialog.addEventListener('close', () => { stamp++; clearInterval(timer); });
  filter.addEventListener('change', reload);
  tabs.addEventListener('change', () => {
    filter.value = selectedTab()?.teamId ?? '';
    reload();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const data = new FormData(form);
    try {
      const saved = await api(path('/tabs'), 'POST', { name: data.get('name'), cards: data.getAll('cards'), teamId: Number(filter.value) || null });
      const option = [...tabs.options].find(item => Number(item.value) === saved.id);
      if (option) option.selected = true;
      else tabs.add(new Option(saved.name, saved.id, false, true));
      form.reset();
      form.closest('details').open = false;
      reload();
    } catch (exception) { showError(exception.message); }
  });
  settings.addEventListener('submit', async event => {
    event.preventDefault();
    const button = settings.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const saved = await api(path('/recording'), 'PATCH', { enabled: settings.elements.enabled.checked,
        greeting: settings.elements.greeting.value });
      settings.elements.greeting.value = saved.greeting;
      settingsStatus.textContent = 'Recording settings saved.';
    } catch (exception) { settingsStatus.textContent = exception.message; }
    finally { button.disabled = false; }
  });
  // The switch saves as soon as it changes, one save at a time, so the last change is what the server keeps.
  // It stays enabled while saving so keyboard focus isn't lost.
  requests.addEventListener('submit', event => event.preventDefault());
  requestsSwitch.addEventListener('change', () => {
    const save = ++requestsSave;
    const target = workspaceId;
    const current = () => save === requestsSave && target === workspaceId;
    requestsStatus.textContent = 'Saving…';
    requestsQueue = requestsQueue.then(async () => {
      // A newer change is queued behind this one and will send the switch's latest value.
      if (!current()) return;
      const customerRequests = requestsSwitch.checked;
      try {
        const saved = await api(path('/requests'), 'PATCH', { customerRequests });
        if (!current()) return;
        requestsSwitch.checked = saved.customerRequests;
        requestsStatus.textContent = saved.customerRequests ? 'Customers can request calls in Messenger.'
          : 'Customers no longer see a call button in Messenger.';
      } catch (exception) {
        if (!current()) return;
        requestsSwitch.checked = !customerRequests;
        requestsStatus.textContent = exception.message;
      }
    });
  });
  cards.addEventListener('submit', async event => {
    const pin = event.target.closest('[data-pin-call]');
    if (!pin) return;
    event.preventDefault();
    const id = pin.closest('[data-call-id]').dataset.callId;
    try {
      await api(path('/pin'), 'POST', { id, teammate: Number(pin.elements.teammate.value) });
      reload();
    } catch (exception) { showError(exception.message); }
  });
  cards.addEventListener('click', event => {
    const monitor = event.target.closest('[data-supervise-call]');
    if (monitor) { openSupervision(workspaceId, monitor.dataset.superviseCall); return; }
    const open = event.target.closest('[data-open-call-thread]');
    if (!open) return;
    dialog.close();
    openConversation(Number(open.dataset.openCallThread));
  });
}
