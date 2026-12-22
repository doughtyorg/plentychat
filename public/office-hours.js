export function initOfficeHours({ api }) {
  const $ = selector => document.querySelector(selector);
  const page = $('#office-hours-view');
  const form = $('#office-hours-form');
  const fields = $('#office-hours-fields');
  const messageFields = $('#office-hours-message');
  const days = $('#office-hours-days');
  const error = $('#office-hours-error');
  const save = form.querySelector('[type="submit"]');
  const discard = $('#office-hours-discard');
  const retry = $('#office-hours-retry');
  const copyWeekdays = $('#office-hours-copy-weekdays');
  const status = $('#office-hours-status');
  const { enabled, scope, timezone, expectedMinutes, outOfOfficeMessage } = form.elements;
  const dayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const dayOrder = [1, 2, 3, 4, 5, 6, 0];
  let workspace, teams = [];
  let selected = '0';
  let optionsKey = '';
  let sequence = 0;
  let loaded = null;
  let saved = '';
  let busy = '';
  let feedback = '';

  days.innerHTML = dayOrder.map(index => `<div class="office-hours-day" data-day="${index}">
    <label class="hours-toggle"><input name="day${index}" type="checkbox" class="settings-switch">${dayLabels[index]}</label>
    <input type="time" name="open${index}" class="desk-control-compact" aria-label="${dayLabels[index]} opening time" required>
    <span class="office-hours-to" aria-hidden="true">to</span>
    <input type="time" name="close${index}" class="desk-control-compact" aria-label="${dayLabels[index]} closing time" required>
    <span class="office-hours-closed" hidden>Closed</span>
  </div>`).join('');
  const rows = dayLabels.map((_, index) => ({
    enabled: form.elements['day' + index], open: form.elements['open' + index], close: form.elements['close' + index],
    closed: days.querySelector(`[data-day="${index}"] .office-hours-closed`),
  }));
  $('#office-hours-timezones').replaceChildren(...['UTC', ...Intl.supportedValuesOf('timeZone')].map(zone => new Option(zone)));

  const path = () => `/api/workspaces/${workspace.id}/office-hours/${selected}`;

  function scheduleValue() {
    if (!enabled.checked) return null;
    return { timezone: timezone.value.trim(), expectedMinutes: Number(expectedMinutes.value),
      days: rows.map(day => day.enabled.checked ? [day.open.value, day.close.value] : null),
      outOfOfficeMessage: outOfOfficeMessage.value.trim() };
  }

  const changed = () => Boolean(loaded && saved !== JSON.stringify(scheduleValue()));

  function renderError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function syncScopes() {
    const options = [['0', 'Workspace default'], ...teams.map(team => [String(team.id), team.name])];
    if (!options.some(([id]) => id === selected)) options.push([selected, `Team inbox ${selected}`]);
    const key = JSON.stringify(options);
    if (key !== optionsKey) {
      scope.replaceChildren(...options.map(([id, name]) => new Option(name, id)));
      optionsKey = key;
    }
    scope.value = selected;
  }

  function render() {
    const team = selected !== '0';
    const editing = Boolean(loaded && enabled.checked);
    const inheriting = Boolean(loaded?.hasWorkspaceSchedule && !editing);
    const dirty = changed();
    $('#office-hours-enabled').textContent = team ? 'Use a team schedule' : 'Use a weekly schedule';
    $('#office-hours-scope-note').textContent = team ? 'Uses the workspace schedule when turned off.' : 'Applies to team inboxes without their own schedule.';
    $('#office-hours-grid').hidden = !loaded;
    enabled.disabled = !loaded || Boolean(busy);
    scope.disabled = busy === 'Saving…';
    fields.hidden = messageFields.hidden = !editing;
    fields.disabled = messageFields.disabled = !editing || Boolean(busy);
    copyWeekdays.hidden = !editing;
    copyWeekdays.disabled = !rows[1].enabled.checked || Boolean(busy);

    for (const row of rows) {
      const open = row.enabled.checked;
      row.open.hidden = row.close.hidden = !open;
      row.open.disabled = row.close.disabled = !open;
      row.closed.hidden = open;
    }

    const summary = $('#office-hours-summary');
    summary.hidden = editing;
    summary.textContent = inheriting ? `Using workspace hours in ${loaded.defaults.timezone}.` : 'Available 24/7. No weekly schedule is set.';
    const previewMessage = $('#office-hours-preview-message');
    const message = editing ? outOfOfficeMessage.value.trim() : inheriting ? loaded.defaults.outOfOfficeMessage : '';
    previewMessage.textContent = message || '';
    previewMessage.hidden = !message;
    $('#office-hours-preview').hidden = !editing && !inheriting;
    $('#office-hours-message-unavailable').hidden = editing || inheriting;
    $('#office-hours-message-count').textContent = `${outOfOfficeMessage.value.length} / ${outOfOfficeMessage.maxLength}`;
    const statusText = busy || (dirty ? 'Unsaved changes' : feedback);
    if (status.textContent !== statusText) status.textContent = statusText;
    retry.hidden = Boolean(loaded || busy || error.hidden);
    save.disabled = !dirty || Boolean(busy);
    discard.hidden = !dirty;
    discard.disabled = Boolean(busy);
  }

  function apply(data) {
    loaded = data;
    const schedule = data.own || data.defaults;
    enabled.checked = Boolean(data.own);
    timezone.value = schedule.timezone;
    expectedMinutes.value = schedule.expectedMinutes;
    outOfOfficeMessage.value = schedule.outOfOfficeMessage || '';
    for (const [index, range] of schedule.days.entries()) {
      const row = rows[index];
      row.enabled.checked = Boolean(range);
      row.open.value = range?.[0] ?? '09:00';
      row.close.value = range?.[1] ?? '17:00';
    }
    saved = JSON.stringify(scheduleValue());
  }

  async function load() {
    const request = ++sequence;
    loaded = null;
    feedback = '';
    busy = 'Loading office hours…';
    renderError();
    render();
    try {
      const data = await api(path());
      if (request === sequence) apply(data);
    } catch (err) {
      if (request === sequence) renderError(err.message);
    } finally {
      if (request === sequence) { busy = ''; render(); }
    }
  }

  scope.addEventListener('change', () => {
    if (changed() && !window.confirm('Discard unsaved changes to this schedule?')) {
      scope.value = selected;
      return;
    }
    selected = scope.value;
    const url = new URL(location.href);
    if (selected === '0') url.searchParams.delete('team');
    else url.searchParams.set('team', selected);
    history.replaceState(history.state, '', url);
    load();
  });
  form.addEventListener('input', event => { if (event.target !== scope) render(); });
  copyWeekdays.addEventListener('click', () => {
    for (const row of rows.slice(2, 6)) {
      row.enabled.checked = true;
      row.open.value = rows[1].open.value;
      row.close.value = rows[1].close.value;
    }
    render();
  });
  discard.addEventListener('click', () => { renderError(); apply(loaded); render(); });
  retry.addEventListener('click', load);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const request = ++sequence;
    const schedule = scheduleValue();
    feedback = '';
    busy = 'Saving…';
    renderError();
    render();
    try {
      const data = await api(path(), 'PATCH', { schedule });
      if (request !== sequence) return;
      apply(data);
      feedback = 'Office hours saved.';
    } catch (err) {
      if (request === sequence) renderError(err.message);
    } finally {
      if (request === sequence) { busy = ''; render(); }
    }
  });

  function close() {
    sequence++;
    loaded = null;
    busy = feedback = '';
  }

  return {
    open() {
      const team = new URLSearchParams(location.search).get('team');
      selected = /^[1-9]\d*$/.test(team) && Number.isSafeInteger(Number(team)) ? team : '0';
      syncScopes();
      page.scrollTop = 0;
      $('#office-hours-title').focus({ preventScroll: true });
      load();
    },
    close,
    render(active, inboxes) {
      if (active?.id !== workspace?.id) close();
      workspace = active;
      teams = inboxes;
      $('#edit-office-hours').hidden = active?.role !== 'owner';
      if (!page.hidden) syncScopes();
    },
  };
}
