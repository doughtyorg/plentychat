const labels = { team: 'Ring a team', callback: 'Request a browser callback', chat: 'Continue in Messenger' };
const states = { ringing: 'Incoming call', pending: 'Callback requested', missed: 'Callback needs another attempt' };
const $ = selector => document.querySelector(selector);

export function initBrowserPhoneDesk({ api, scope, openConversation }) {
  const inbox = $('#browser-line-inbox');
  const entries = $('#browser-line-inbox-entries');
  const inboxStatus = $('#browser-line-inbox-status');
  const details = $('#browser-line-settings');
  const config = $('#browser-line-config');
  const fields = $('#browser-line-config-fields');
  const options = $('#browser-line-config-options');
  const add = $('#browser-line-add-option');
  const link = $('#browser-line-public-link');
  const status = $('#browser-line-config-status');
  let fetching = false;
  let refreshQueued = false;
  let statusKnown = false;
  let lineEnabled = false;
  let hasEntries = false;
  let pollTimer = null;
  let retryTimer = null;
  let queueVersion;
  let loadedKey;
  let teams = [];

  const key = current => current && `${current.workspace}:${current.user}:${current.seat}`;
  const base = current => '/api/workspaces/' + current.workspace;
  const preferences = current => base(current) + '/reports/calls/browser-line';

  function row(choice) {
    const item = document.createElement('div');
    item.className = 'browser-line-option';
    item.innerHTML = `
      <label>Key<input name="key" type="number" min="1" max="9" required></label>
      <label>Menu label<input name="title" maxlength="80" required></label>
      <label>Action<select name="kind"></select></label>
      <label>Team<select name="team" required></select></label>
      <button class="button" type="button" data-remove-browser-line-option>Remove</button>`;
    const field = name => item.querySelector('[name="' + name + '"]');
    field('key').value = choice.key;
    field('title').value = choice.title || '';
    field('kind').append(...Object.entries(labels).map(([id, title]) => new Option(title, id, false, id === choice.kind)));
    field('team').append(new Option('Choose a team', ''), ...teams.map(team => new Option(team.name, team.id, false, team.id === choice.team)));
    if (!choice.team) field('team').value = '';
    return item;
  }

  function displaySettings(data) {
    config.elements.enabled.checked = data.enabled;
    config.elements.name.value = data.name;
    config.elements.greeting.value = data.greeting;
    options.replaceChildren(...data.options.map(row));
    add.disabled = data.options.length >= 9;
    link.hidden = $('#browser-line-share').hidden = !data.enabled;
  }

  async function loadSettings() {
    const current = scope();
    const active = key(current);
    if (!active || loadedKey === active) return;
    status.textContent = 'Loading line settings…';
    fields.disabled = true;
    try {
      const data = await api(preferences(current));
      if (key(scope()) !== active) return;
      teams = data.teams;
      loadedKey = active;
      link.href = data.publicPath;
      $('#browser-line-url').textContent = new URL(data.publicPath, location.origin).href;
      displaySettings(data);
      fields.disabled = false;
      status.textContent = '';
    } catch (error) { if (key(scope()) === active) status.textContent = error.message; }
  }

  details.addEventListener('toggle', () => { if (details.open) void loadSettings(); });
  $('#call-operations').addEventListener('close', () => {
    details.open = false;
    loadedKey = undefined;
    fields.disabled = true;
  });
  add.addEventListener('click', () => {
    const used = new Set([...options.querySelectorAll('[name=key]')].map(input => Number(input.value)));
    const next = Array.from({ length: 9 }, (_, index) => index + 1).find(digit => !used.has(digit));
    if (!next || options.childElementCount >= 9) return;
    const item = row({ key: next, kind: 'team' });
    options.append(item);
    add.disabled = options.childElementCount >= 9;
    item.querySelector('[name=title]').focus();
  });
  options.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-browser-line-option]');
    if (!remove) return;
    remove.closest('.browser-line-option').remove();
    add.disabled = false;
    add.focus({ preventScroll: true });
  });
  config.addEventListener('submit', async event => {
    event.preventDefault();
    const current = scope();
    if (!current || key(current) !== loadedKey) return;
    const save = config.querySelector('button[type=submit]');
    if (save.disabled) return;
    save.disabled = true;
    const choices = [...options.children].map(item => {
      const field = name => item.querySelector('[name="' + name + '"]').value;
      return { key: Number(field('key')), title: field('title'), kind: field('kind'), team: Number(field('team')) };
    });
    try {
      const result = await api(preferences(current), 'PATCH', { enabled: config.elements.enabled.checked, name: config.elements.name.value,
        greeting: config.elements.greeting.value, options: choices });
      if (key(scope()) !== key(current)) return;
      displaySettings(result);
      lineEnabled = Boolean(result.enabled);
      syncPoll();
      void refresh();
      status.textContent = 'Browser support line saved.';
    } catch (error) { if (key(scope()) === key(current)) status.textContent = error.message; }
    finally { save.disabled = false; }
  });

  function showQueue(items) {
    const snapshot = JSON.stringify(items);
    if (queueVersion === snapshot) return;
    const focused = entries.contains(document.activeElement) && document.activeElement.dataset.lineThread;
    queueVersion = snapshot;
    inbox.hidden = items.length === 0;
    inboxStatus.textContent = items.some(entry => entry.state === 'ringing') ? 'Incoming browser call.' : '';
    const buttons = items.map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'queue-link';
      button.dataset.lineThread = item.thread;
      button.textContent = item.line + ' · ' + item.choice + ' · ' + states[item.state];
      return button;
    });
    entries.replaceChildren(...buttons);
    if (focused) buttons.find(button => button.dataset.lineThread === focused)?.focus({ preventScroll: true });
  }

  function syncPoll() {
    const shouldPoll = Boolean(scope()?.seat === 'full') && (lineEnabled || hasEntries);
    if (shouldPoll && !pollTimer) {
      pollTimer = setInterval(() => {
        if (!document.hidden) void refresh();
      }, 3000);
    } else if (!shouldPoll && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function refresh() {
    const current = scope();
    const active = key(current);
    if (!active || current.seat !== 'full') {
      statusKnown = false;
      lineEnabled = false;
      hasEntries = false;
      clearTimeout(retryTimer);
      retryTimer = null;
      syncPoll();
      showQueue([]);
      return;
    }
    if (fetching) {
      refreshQueued = true;
      return;
    }
    fetching = true;
    try {
      const data = await api(base(current) + '/inbox/browser-line');
      if (key(scope()) === active) {
        statusKnown = true;
        clearTimeout(retryTimer);
        retryTimer = null;
        hasEntries = data.entries.length > 0;
        lineEnabled = data.enabled ?? true;
        showQueue(data.entries);
        syncPoll();
      }
    } catch {
      if (key(scope()) === active) {
        showQueue([]);
        if (!statusKnown && !retryTimer) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!document.hidden) void refresh();
          }, 5000);
        }
      }
    } finally {
      fetching = false;
      if (refreshQueued) {
        refreshQueued = false;
        void refresh();
      }
    }
  }
  entries.addEventListener('click', event => {
    const button = event.target.closest('[data-line-thread]');
    if (button) openConversation(Number(button.dataset.lineThread));
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (!statusKnown || lineEnabled || hasEntries)) void refresh();
  });
  return {
    refresh,
    clear() {
      statusKnown = false;
      lineEnabled = false;
      hasEntries = false;
      refreshQueued = false;
      clearTimeout(retryTimer);
      retryTimer = null;
      syncPoll();
      showQueue([]);
      loadedKey = undefined;
    },
  };
}
