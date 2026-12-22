const day = 86_400_000;
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const pages = [['forecast', 'Forecast'], ['schedule', 'Team schedule'], ['performance', 'Team performance'],
  ['settings', 'Settings'], ['mine', 'My schedule']];
const statusLabels = { active: 'Active', away: 'Away', call: 'On a call', wrap: 'Call wrap-up' };
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', weekday: 'short', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const weekdayShort = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' });
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const hoursText = minutes => number.format(Math.round(minutes / 6) / 10) + 'h';
const initials = name => String(name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';
const pageDescriptions = {
  forecast: 'Hourly demand for a workstream compared with scheduled productive coverage.',
  schedule: 'Shifts for every teammate across the selected week.',
  performance: 'Adherence, conformance, and shrinkage for one teammate on the selected day.',
  settings: 'Workstreams, activities, and weekly templates used for forecasting and scheduling.',
  mine: 'Your scheduled activities for the selected week.',
};
const dateOf = value => new Date(value).toISOString().slice(0, 10);
const clockOf = value => new Date(value).toISOString().slice(11, 16);
const inputTime = value => new Date(value).toISOString().slice(0, 16);
const utcMonday = value => {
  const date = new Date(value + 'T00:00:00Z');
  return dateOf(date.getTime() - ((date.getUTCDay() + 6) % 7) * day);
};

export function initWorkforce({ api, escape, notice, members = () => [] }) {
  const root = document.querySelector('#workforce-view');
  const navigation = root.querySelector('#workforce-nav');
  const controls = root.querySelector('#workforce-controls');
  const content = root.querySelector('#workforce-content');
  const dialog = root.querySelector('#workforce-dialog');
  const form = root.querySelector('#workforce-form');
  const fields = root.querySelector('#workforce-fields');
  const error = root.querySelector('#workforce-error');
  let workspace, user, page, selectedDate, streamId, memberId, catalog, shifts, version = 0;
  let saveEditor, toolsPage;

  const endpoint = () => `/api/workspaces/${workspace.id}/workforce`;
  const owner = () => workspace?.role === 'owner';
  const action = (id, label, value = '', extra = '', kind = '') =>
    `<button type="button" class="button${kind ? ' ' + kind : ''}" data-workforce-action="${id}" data-id="${escape(value)}" ${extra}>${escape(label)}</button>`;
  const options = (rows, selected) => rows.map(row =>
    `<option value="${row.id}" ${row.id === selected ? 'selected' : ''}>${escape(row.name)}</option>`).join('');
  const card = (title, description, body, actions = '', extra = '') => `<section class="desk-card workforce-card ${extra}">
    <header class="desk-card-header"><div><h3>${title}</h3>${description ? `<p>${description}</p>` : ''}</div>${actions ? `<div class="workforce-card-actions">${actions}</div>` : ''}</header>${body}</section>`;
  const table = (headers, rows) => `<div class="workforce-table"><table><thead><tr>${headers.map(text =>
    `<th scope="col">${text}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div>`;
  const cell = value => `<td>${escape(value)}</td>`;
  const range = (start, end) => `${clockOf(start)}–${clockOf(end)}`;
  const empty = (title, text, actions = '') => `<div class="desk-empty workforce-empty-state"><span class="desk-empty-icon" aria-hidden="true"><span class="icon i-workforce"></span></span>
    <h3>${title}</h3><p class="workforce-empty">${text}</p>${actions ? `<div class="workforce-empty-actions">${actions}</div>` : ''}</div>`;
  const metric = (label, value, detail = '', attribute = '') => `<div><span>${label}</span><strong ${attribute}>${value}</strong>${detail ? `<small>${detail}</small>` : ''}</div>`;
  const badge = (text, tone = '') => `<span class="badge${tone ? ' ' + tone : ''}">${escape(text)}</span>`;
  const select = (name, rows, selected = null, label) =>
    `<label>${label}<select name="${name}" required>${options(rows, selected)}</select></label>`;
  const textInput = (name, value, label) =>
    `<label>${label}<input name="${name}" value="${escape(value ?? '')}" maxlength="80" required></label>`;
  const numericInput = (name, value, label, min = 0, max = 10000, step = 'any') =>
    `<label>${label}<input name="${name}" type="number" min="${min}" max="${max}" step="${step}" value="${value}" required></label>`;
  const weekly = () => ['schedule', 'mine'].includes(page);
  let pageTools = '';

  function activityTone(row) {
    if (!row.productive) return 'neutral';
    const productive = (catalog?.activities ?? []).filter(item => item.productive).map(item => item.id);
    const index = productive.indexOf(row.activityId);
    return ['blue', 'green', 'yellow'][(index < 0 ? row.activityId : index) % 3];
  }

  function filterControls() {
    const pageTabs = owner() ? pages : pages.filter(([key]) => key === 'mine');
    const tabMarkup = pageTabs.map(([key, label]) =>
      `<button type="button" data-workforce-action="page" data-id="${key}" aria-pressed="${key === page}">${label}</button>`).join('');
    const headerActions = owner() ? action('create-stream', 'New workstream', '', '', 'primary') : '';
    const actionSlot = root.querySelector('#workforce-actions');
    if (actionSlot && actionSlot.innerHTML !== headerActions) actionSlot.innerHTML = headerActions;
    const dateLabel = weekly() ? 'Week starting' : 'UTC date';
    const start = Date.parse(selectedDate + 'T00:00:00Z');
    const span = weekly() ? `${shortDate.format(start)} – ${shortDate.format(start + 6 * day)}, ${new Date(start + 6 * day).getUTCFullYear()}`
      : longDate.format(start);
    const unit = weekly() ? 'week' : 'day';
    const filter = page === 'forecast' && catalog?.streams.length
      ? `<label class="workforce-filter"><span>Workstream</span><select data-filter="stream">${options(catalog.streams, streamId)}</select></label>`
      : page === 'performance' && catalog?.members.length
        ? `<label class="workforce-filter"><span>Teammate</span><select data-filter="member">${options(catalog.members, memberId)}</select></label>` : '';
    const controlMarkup = page === 'settings' ? '<div class="workforce-toolbar"><span class="badge workforce-utc">All times in UTC</span></div>'
      : `<div class="workforce-toolbar">
      <div class="workforce-date" role="group" aria-label="${weekly() ? 'Week' : 'Day'}">
        <button type="button" class="button icon-button" data-workforce-action="previous" data-id="" aria-label="Previous ${unit}" title="Previous ${unit}"><span class="icon i-left" aria-hidden="true"></span></button>
        <label class="workforce-date-field"><span class="visually-hidden">${dateLabel}</span><input type="date" data-filter="date" value="${selectedDate}" required></label>
        <button type="button" class="button icon-button" data-workforce-action="next" data-id="" aria-label="Next ${unit}" title="Next ${unit}"><span class="icon i-right" aria-hidden="true"></span></button>
        ${action('today', 'Today', '', '', 'small')}
      </div>
      <span class="workforce-range">${escape(span)}</span><span class="badge workforce-utc">UTC</span>${filter}
      <div class="workforce-tools">${pageTools}</div>
    </div>`;
    if (navigation.innerHTML !== tabMarkup) navigation.innerHTML = tabMarkup;
    const focused = controls.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
    controls.innerHTML = controlMarkup;
    if (focused) controls.querySelector(`[data-filter="${focused}"]`)?.focus({ preventScroll: true });
  }

  function coverageChart(intervals) {
    const peak = Math.max(...intervals.map(row => Math.max(row.needed, row.scheduled)), 1);
    const step = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find(value => value >= peak / 4) ?? Math.ceil(peak / 4);
    const top = step * (Math.floor(peak / step) + 1);
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, index) => index * step);
    const grid = ticks.map(tick => `<span class="workforce-gridline" data-at="${tick / top * 100}"><span>${number.format(tick)}</span></span>`).join('');
    const columns = intervals.map((row, index) => `<div class="workforce-hour" role="listitem" aria-label="${clockOf(row.startsAt)} UTC: ${number.format(row.needed)} needed, ${number.format(row.scheduled)} scheduled">
      <span class="workforce-bar-needed" data-value="${row.needed / top * 100}" aria-hidden="true"></span><span class="workforce-bar-scheduled" data-value="${row.scheduled / top * 100}" aria-hidden="true"></span>
      <span class="workforce-hour-tip" aria-hidden="true"><strong>${clockOf(row.startsAt)} UTC</strong>${number.format(row.needed)} needed · ${number.format(row.scheduled)} scheduled</span>
      ${index % 3 === 0 ? `<span class="workforce-hour-label" aria-hidden="true">${clockOf(row.startsAt)}</span>` : ''}</div>`).join('');
    return `<div class="workforce-legend" aria-hidden="true"><span data-series="needed">Teammates needed</span><span data-series="scheduled">Scheduled</span></div>
      <div class="workforce-plot"><div class="workforce-plot-area"><div class="workforce-gridlines" aria-hidden="true">${grid}</div>
      <div class="workforce-hours" role="list" aria-label="Hourly coverage">${columns}</div></div></div>`;
  }

  function forecast(data) {
    if (!data) {
      pageTools = '';
      return `<div class="desk-card workforce-empty-card">${empty('Forecast staffing needs', 'Create a workstream to forecast demand and compare scheduled coverage.',
        action('create-stream', 'New workstream', '', '', 'primary'))}</div>`;
    }
    const { stream, intervals } = data;
    pageTools = action('edit-stream', 'Edit assumptions', stream.id) + action('forecast-import', 'Import forecast CSV');
    const uncovered = intervals.filter(row => row.difference < 0).length;
    const expected = intervals.reduce((total, row) => total + row.expected, 0);
    const peakNeeded = Math.max(...intervals.map(row => row.needed), 0);
    const rows = intervals.map(row => {
      const { startsAt, expected, needed, scheduled, difference, override } = row;
      const description = difference < 0 ? `Short ${number.format(-difference)}`
        : difference > 0 ? `Surplus ${number.format(difference)}` : 'Covered';
      const state = difference < 0 ? 'short' : difference > 0 ? 'surplus' : 'covered';
      const overrideControl = override ? action('clear-forecast', 'Reset override', startsAt, '', 'small') : '';
      return `<tr><th scope="row">${clockOf(startsAt)}</th>${cell(number.format(expected))}${cell(number.format(needed))}
        ${cell(number.format(scheduled))}<td><div class="workforce-coverage" data-coverage="${state}">
          ${badge(description, state === 'short' ? 'red' : state === 'covered' ? 'green' : 'blue')}${override ? badge('Override') : ''}
        </div></td><td>${overrideControl}</td></tr>`;
    }).join('');
    return `<div class="workforce-metrics">
        ${metric('Expected conversations', number.format(expected), escape(stream.name))}
        ${metric('Conversations per teammate / hour', number.format(stream.productivity), 'Productivity assumption')}
        ${metric('Peak teammates needed', number.format(peakNeeded), 'Highest hourly requirement')}
        ${metric('Hours below staffing requirement', uncovered, uncovered ? 'Hours that need more coverage' : 'Every hour is covered', 'data-shortfall')}
      </div>` +
      card('Hourly coverage', 'Teammates needed for the expected volume compared with productive teammates scheduled.', coverageChart(intervals)) +
      card('Hourly forecast', '', table(['Hour (UTC)', 'Expected conversations', 'Needed', 'Scheduled', 'Coverage', 'Override'], rows), '', 'workforce-table-card');
  }

  function scheduleGrid(rows, editable) {
    const start = Date.parse(selectedDate + 'T00:00:00Z');
    const days = Array.from({ length: 7 }, (_, index) => start + index * day);
    const today = Date.parse(dateOf(Date.now()) + 'T00:00:00Z');
    const people = new Map();
    for (const row of rows) {
      if (!people.has(row.userId)) people.set(row.userId, { id: row.userId, name: row.teammate, shifts: [] });
      people.get(row.userId).shifts.push(row);
    }
    const head = days.map(time => `<div class="workforce-grid-day" role="columnheader" ${time === today ? 'data-today' : ''}>
      <span>${weekdayShort.format(time)}</span><strong>${shortDate.format(time)}</strong></div>`).join('');
    const body = [...people.values()].map(person => {
      const minutes = person.shifts.filter(row => row.productive).reduce((total, row) =>
        total + (Math.min(row.endsAt, start + 7 * day) - Math.max(row.startsAt, start)) / 60000, 0);
      const cells = days.map(time => {
        const chips = person.shifts.filter(row => Math.max(row.startsAt, start) >= time && Math.max(row.startsAt, start) < time + day).map(row => {
          const label = `${range(row.startsAt, row.endsAt)}`;
          const inner = `<span class="workforce-shift-time">${label}</span><span class="workforce-shift-name">${escape(row.activity)}</span>`;
          return editable
            ? `<button type="button" class="workforce-shift" data-tone="${activityTone(row)}" data-workforce-action="edit-shift" data-id="${row.id}" aria-label="Edit ${escape(row.activity)} shift, ${label} UTC, ${escape(row.teammate)}">${inner}</button>`
            : `<div class="workforce-shift" data-tone="${activityTone(row)}">${inner}</div>`;
        }).join('');
        return `<div class="workforce-grid-cell" role="cell" ${time === today ? 'data-today' : ''}>${chips}</div>`;
      }).join('');
      const avatarUrl = members().find(member => member.id === person.id)?.avatarUrl;
      const badge = avatarUrl
        ? `<span class="avatar workforce-avatar tone-${(person.id % 5) + 1} has-avatar-img" data-initials="${escape(initials(person.name))}" aria-hidden="true"><img class="avatar-img" src="${escape(avatarUrl)}" alt=""></span>`
        : `<span class="avatar workforce-avatar tone-${(person.id % 5) + 1}" aria-hidden="true">${escape(initials(person.name))}</span>`;
      return `<div class="workforce-grid-row" role="row"><div class="workforce-grid-person" role="rowheader">
        ${badge}
        <span><strong>${escape(person.name)}</strong><small>${hoursText(minutes)} productive</small></span></div>${cells}</div>`;
    }).join('');
    return `<div class="workforce-grid" role="table" aria-label="Weekly schedule"><div class="workforce-grid-row workforce-grid-head" role="row">
      <div class="workforce-grid-person" role="columnheader">Teammate</div>${head}</div>${body}</div>`;
  }

  function schedule(rows, editable) {
    shifts = rows;
    pageTools = editable ? action('apply-template', 'Apply template') + action('schedule-import', 'Import CSV') +
      action('schedule-export', 'Export CSV') + action('create-shift', 'Add shift', '', '', 'primary') : '';
    if (!rows.length) return `<div class="desk-card workforce-empty-card">${empty(editable ? 'No shifts this week' : 'Nothing scheduled this week',
      editable ? 'Add shifts one at a time, apply a weekly template, or import a schedule CSV.' : 'No shifts for the selected week.',
      editable ? action('create-shift', 'Add shift', '', '', 'primary') + action('apply-template', 'Apply template') : '')}</div>`;
    const columns = ['Date (UTC)', 'Time (UTC)', ...(editable ? ['Teammate'] : []), 'Activity', 'Workstream', ...(editable ? ['Source', ''] : [])];
    const shiftRows = rows.map(row => {
      const end = dateOf(row.startsAt) === dateOf(row.endsAt)
        ? range(row.startsAt, row.endsAt) : `${clockOf(row.startsAt)}–${dateFormat.format(row.endsAt)} ${clockOf(row.endsAt)}`;
      return `<tr>${cell(dateFormat.format(row.startsAt))}${cell(end)}
        ${editable ? cell(row.teammate) : ''}<td><span class="workforce-activity" data-tone="${activityTone(row)}">${escape(row.activity)}</span></td>${cell(row.workstream ?? '—')}
        ${editable ? `<td>${badge(row.source)}</td><td class="workforce-row-actions">${action('edit-shift', 'Edit shift', row.id, '', 'small')} ${action('delete-shift', 'Remove', row.id, '', 'small danger-button')}</td>` : ''}</tr>`;
    }).join('');
    return card(editable ? 'Week overview' : 'My week', pageDescriptions[editable ? 'schedule' : 'mine'], scheduleGrid(rows, editable), '', 'workforce-grid-card') +
      card(editable ? 'All shifts' : 'Shift list', '', table(columns, shiftRows), '', 'workforce-table-card');
  }

  function performance(data) {
    pageTools = data ? action('record-status', 'Record availability') : '';
    if (!data) return `<div class="desk-card workforce-empty-card">${empty('No teammates to review', 'Invite teammates to your workspace to track their schedule adherence.')}</div>`;
    const rate = (key, label, detail) => metric(label, data[key] === null ? '—' : number.format(data[key]) + '%', detail, `data-rate="${key}"`);
    const intervals = data.intervals.map(row => {
      const match = row.productive && row.past;
      const result = !row.past ? 'Upcoming' : match ? ['active', 'call', 'wrap'].includes(row.status) ? 'In adherence' : 'Missed productive time' : 'Outside productive schedule';
      const tone = { 'In adherence': 'green', 'Missed productive time': 'red', Upcoming: 'blue' }[result] ?? '';
      const time = row.endsAt % day === 0 ? `${clockOf(row.startsAt)}–24:00` : range(row.startsAt, row.endsAt);
      return `<tr>${cell(time)}<td>${row.activity ? `<span class="workforce-activity" data-tone="${activityTone({ productive: row.productive, activityId: catalog?.activities.find(item => item.name === row.activity)?.id ?? 0 })}">${escape(row.activity)}</span>` : '<span class="workforce-quiet">Unscheduled</span>'}</td>
        ${cell(row.past ? statusLabels[row.status] ?? 'No recorded status' : '—')}<td>${badge(result, tone)}</td></tr>`;
    }).join('');
    const manual = data.manual.length ? card('Manual status entries', 'Manual entries replace recorded availability for the same time.',
      table(['Time (UTC)', 'Status', ''], data.manual.map(row => `<tr>${cell(range(row.startsAt, row.endsAt))}
      ${cell(statusLabels[row.status])}<td class="workforce-row-actions">${action('delete-status', 'Remove', row.id, '', 'small danger-button')}</td></tr>`).join('')), '', 'workforce-table-card workforce-manual') : '';
    return `<div class="workforce-metrics workforce-metrics-three">${rate('adherence', 'Adherence', 'Productive time spent available')}${rate('conformance', 'Conformance', 'Recorded work compared with scheduled work')}${rate('shrinkage', 'Shrinkage', 'Scheduled time that is nonproductive')}</div>
      <p class="workforce-performance-detail">${number.format(data.adherentMinutes)} of ${number.format(data.eligibleMinutes)} elapsed productive minutes in adherence
        · ${number.format(data.actualMinutes)} recorded work minutes · ${number.format(data.nonproductiveMinutes)} scheduled nonproductive minutes</p>
      ${intervals ? card('Adherence timeline', 'Scheduled activity compared with recorded availability for each interval.',
        table(['Time (UTC)', 'Scheduled', 'Recorded status', 'Adherence'], intervals), '', 'workforce-table-card')
        : `<div class="desk-card workforce-empty-card">${empty('No activity for this day', 'No schedule or recorded availability for this day.', action('record-status', 'Record availability'))}</div>`}${manual}`;
  }

  function settings() {
    pageTools = '';
    function panel(title, description, create, empty, rows, label, edit, detail) {
      return `<section class="desk-card workforce-settings-panel">
        <header class="desk-card-header"><div><h3>${title}</h3><p>${description}</p></div>${action(create, label, '', '', 'small')}</header>
        ${rows.length ? `<ul>${rows.map(row => `<li><div><strong>${escape(row.name)}</strong><span>${escape(detail(row))}</span></div>
          ${action(edit, 'Edit', row.id, `aria-label="Edit ${escape(row.name)}"`, 'small ghost')}</li>`).join('')}</ul>`
          : `<p class="workforce-empty workforce-panel-empty">${empty}</p>`}</section>`;
    }
    return `<div class="workforce-settings">${panel('Workstreams', 'Demand sources with expected volume and teammate productivity.', 'create-stream', 'No workstreams yet.', catalog.streams,
      'New workstream', 'edit-stream', row => `${number.format(row.expected)} expected / hour · ${number.format(row.productivity)} per teammate`)}
      ${panel('Activities', 'What teammates do during a shift, and whether it counts toward coverage.', 'create-activity', 'No activities yet.', catalog.activities,
      'New activity', 'edit-activity', row => [row.productive ? 'Productive' : 'Nonproductive',
        catalog.streams.find(stream => stream.id === row.stream_id)?.name].filter(Boolean).join(' · '))}
      ${panel('Weekly templates', 'Repeating weekly patterns you can apply to teammates.', 'create-template', 'No weekly templates yet.', catalog.templates,
      'New template', 'edit-template', row => `${row.pattern.length} weekly activities`)}</div>`;
  }

  async function reload(refreshCatalog = true) {
    if (!workspace || root.hidden) return;
    const request = ++version;
    const base = endpoint();
    try {
      content.setAttribute('aria-busy', 'true');
      if (owner() && (!catalog || refreshCatalog)) {
        const updated = await api(base);
        if (request !== version) return;
        catalog = updated;
        if (!catalog.streams.some(row => row.id === streamId)) streamId = catalog.streams[0]?.id;
        if (!catalog.members.some(row => row.id === memberId)) memberId = user.id;
      }
      if (toolsPage !== page) pageTools = '';
      toolsPage = page;
      filterControls();
      const date = '?date=' + encodeURIComponent(selectedDate);
      let view;
      if (page === 'settings') view = settings();
      if (page === 'forecast') {
        const data = streamId ? await api(base + '/forecast/' + streamId + date) : null;
        if (request !== version) return;
        view = forecast(data);
      }
      if (page === 'schedule' || page === 'mine') {
        const data = await api(base + (page === 'mine' ? '/my-schedule' : '/schedule') + date);
        if (request !== version) return;
        view = schedule(data.rows, page === 'schedule');
      }
      if (page === 'performance') {
        const data = memberId ? await api(base + '/performance/' + memberId + date) : null;
        if (request !== version) return;
        view = performance(data);
      }
      if (request === version) {
        content.innerHTML = view;
        // Inline style attributes are blocked by the CSP, so chart geometry is applied through the CSSOM.
        for (const node of content.querySelectorAll('[data-value]')) node.style.setProperty('--value', Math.min(100, Number(node.dataset.value)) + '%');
        for (const node of content.querySelectorAll('[data-at]')) node.style.setProperty('--at', node.dataset.at + '%');
        const tools = controls.querySelector('.workforce-tools');
        if (tools && tools.innerHTML !== pageTools) tools.innerHTML = pageTools;
      }
    } catch (err) {
      if (request === version) content.innerHTML = `<p role="alert" class="workforce-empty">${escape(err.message)}</p>`;
    } finally {
      if (request === version) content.removeAttribute('aria-busy');
    }
  }

  function editor(title, markup, save, submitLabel = 'Save') {
    saveEditor = save;
    root.querySelector('#workforce-dialog-title').textContent = title;
    fields.innerHTML = markup;
    form.querySelector('button[type="submit"]').textContent = submitLabel;
    error.hidden = true;
    form.querySelector('fieldset').disabled = false;
    dialog.showModal();
  }

  async function saveRow(resource, id, input) {
    return api(endpoint() + '/' + resource + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', input);
  }

  function streamEditor(row) {
    editor(row ? 'Edit workstream' : 'New workstream',
      textInput('name', row?.name, 'Name') + numericInput('expected', row?.expected ?? 0, 'Expected conversations per hour') +
      numericInput('productivity', row?.productivity ?? 5, 'Conversations per teammate per hour', 0.01), async values => {
        const saved = await saveRow('streams', row?.id, { name: values.get('name'), expected: Number(values.get('expected')),
          productivity: Number(values.get('productivity')) });
        if (!row) streamId = saved.id;
        return 'Workstream saved';
      });
  }

  function activityEditor(row) {
    editor(row ? 'Edit activity' : 'New activity', textInput('name', row?.name, 'Name') +
      `<label>Workstream<select name="stream"><option value="">None</option>${options(catalog.streams, row?.stream_id)}</select></label>
       <label class="workforce-check"><input type="checkbox" name="productive" ${row?.productive ? 'checked' : ''}> Counts toward productive coverage</label>`,
      async values => {
        await saveRow('activities', row?.id, { name: values.get('name'), productive: values.has('productive'),
          streamId: Number(values.get('stream')) || null });
        return 'Activity saved';
      });
  }

  function timeInput(name, value, label) {
    return `<label>${label}<input name="${name}" type="datetime-local" value="${value}" required></label>`;
  }

  function shiftEditor(row) {
    if (!catalog.activities.length) return notice('Create an activity in Workforce Settings first.');
    editor(row ? 'Edit shift' : 'Add shift', select('user', catalog.members, row?.userId, 'Teammate') +
      select('activity', catalog.activities, row?.activityId, 'Activity') +
      timeInput('start', row ? inputTime(row.startsAt) : selectedDate + 'T09:00', 'Start (UTC)') +
      timeInput('end', row ? inputTime(row.endsAt) : selectedDate + 'T10:00', 'End (UTC)'), async values => {
        await saveRow('shifts', row?.id, { userId: Number(values.get('user')), activityId: Number(values.get('activity')),
          startsAt: values.get('start'), endsAt: values.get('end') });
        return 'Shift saved';
      });
  }

  function templateSlot(slot = {}) {
    return `<div class="workforce-template-slot">
      <label><span class="workforce-slot-label">Day</span><select name="weekday">${weekdays.map((name, index) => `<option value="${index}" ${slot.weekday === index ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
      <label><span class="workforce-slot-label">From</span><input name="slot-start" type="time" value="${slot.start ?? '09:00'}" required></label>
      <label><span class="workforce-slot-label">Until</span><input name="slot-end" type="time" value="${slot.end === '24:00' ? '00:00' : slot.end ?? '10:00'}" required></label>
      ${select('slot-activity', catalog.activities, slot.activityId, '<span class="workforce-slot-label">Activity</span>')}
      <button type="button" class="button icon-button" data-workforce-action="remove-slot" data-id="" aria-label="Remove this activity" title="Remove"><span class="icon i-close" aria-hidden="true"></span></button>
    </div>`;
  }

  function templateEditor(row) {
    if (!catalog.activities.length) return notice('Create an activity first.');
    editor(row ? 'Edit weekly template' : 'New weekly template',
      textInput('name', row?.name, 'Name') + `<div id="workforce-template-slots">${(row?.pattern ?? [{}]).map(templateSlot).join('')}</div>` +
      action('add-slot', 'Add activity'), async values => {
        const pattern = values.getAll('weekday').map((weekday, index) => ({
          weekday: Number(weekday), start: values.getAll('slot-start')[index],
          end: values.getAll('slot-end')[index] === '00:00' ? '24:00' : values.getAll('slot-end')[index],
          activityId: Number(values.getAll('slot-activity')[index]),
        }));
        await saveRow('templates', row?.id, { name: values.get('name'), pattern });
        return 'Template saved';
      });
  }

  function templateApply() {
    if (!catalog.templates.length) return notice('Create a weekly template in Workforce Settings first.');
    editor('Apply weekly template', select('template', catalog.templates, null, 'Template') +
      `<label>First Monday (UTC)<input name="week" type="date" value="${utcMonday(selectedDate)}" required></label>` +
      numericInput('weeks', 1, 'Weeks', 1, 12, 1) + `<fieldset class="workforce-people"><legend>Teammates</legend>
        ${catalog.members.map(row => `<label class="workforce-check"><input type="checkbox" name="user" value="${row.id}"> ${escape(row.name)}</label>`).join('')}</fieldset>`,
      async values => {
        const week = values.get('week');
        const { added } = await saveRow('template-apply', null, { templateId: Number(values.get('template')),
          userIds: values.getAll('user').map(Number), weekOf: week, weeks: Number(values.get('weeks')) });
        selectedDate = week;
        return `${added} shifts added`;
      }, 'Apply template');
  }

  function importEditor(isForecast) {
    const resource = isForecast ? 'forecast-import' : 'schedule-import';
    editor(isForecast ? 'Import forecast CSV' : 'Import schedule CSV',
      `<label>CSV file<input type="file" name="file" accept=".csv,text/csv" required></label>
      <p>Columns required</p><code>${isForecast ? 'workstream,hour_utc,expected' : 'teammate,activity,start_utc,end_utc'}</code>
      <p>${isForecast ? 'Use one row for each hour to override. Other hours keep their expected volume.'
      : 'Use the teammate’s username. Import adds shifts and rejects overlaps.'}</p>
      ${action('csv-example', 'Download example', isForecast ? 'forecast' : 'schedule')}`, async values => {
        const file = values.get('file');
        if (file.size > 512000) throw new Error('Choose a CSV file of up to 512 KB.');
        const response = await saveRow(resource, null, { csv: await file.text() });
        return isForecast ? `${response.imported} hourly overrides imported` : `${response.added} shifts added`;
      }, 'Import');
  }

  function statusEditor() {
    editor('Record availability', select('user', catalog.members, memberId, 'Teammate') +
      select('status', Object.entries(statusLabels).map(([id, name]) => ({ id, name })), 'active', 'Status') +
      timeInput('start', selectedDate + 'T09:00', 'Start (UTC)') + timeInput('end', selectedDate + 'T10:00', 'End (UTC)') +
      '<p>Manual entries replace recorded availability for the same time.</p>', async values => {
        await saveRow('status', null, { userId: Number(values.get('user')), startsAt: values.get('start'), endsAt: values.get('end'),
          status: values.get('status') });
        return 'Availability saved';
      });
  }

  function download(name, text) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
  }

  async function remove(resource, id, query = '') {
    await api(endpoint() + `/${resource}/${id}${query}`, 'DELETE');
    await reload(false);
  }

  const actions = {
    page(id) { page = id; reload(false); },
    today() { selectedDate = dateOf(Date.now()); reload(false); },
    'close-dialog': () => dialog.close(),
    previous() { selectedDate = dateOf(Date.parse(selectedDate) - (['schedule', 'mine'].includes(page) ? 7 : 1) * day); reload(false); },
    next() { selectedDate = dateOf(Date.parse(selectedDate) + (['schedule', 'mine'].includes(page) ? 7 : 1) * day); reload(false); },
    'create-stream': () => streamEditor(),
    'edit-stream': id => streamEditor(catalog.streams.find(row => row.id === Number(id))),
    'create-activity': () => activityEditor(),
    'edit-activity': id => activityEditor(catalog.activities.find(row => row.id === Number(id))),
    'create-template': () => templateEditor(),
    'edit-template': id => templateEditor(catalog.templates.find(row => row.id === Number(id))),
    'create-shift': () => shiftEditor(),
    'edit-shift': id => shiftEditor(shifts.find(row => row.id === Number(id))),
    'delete-shift': id => editor('Remove shift', '<p>Remove this scheduled activity from the team calendar?</p>', async () => {
      await remove('shifts', id);
      return 'Shift removed';
    }, 'Remove shift'),
    'record-status': statusEditor,
    'delete-status': id => remove('status', id),
    'clear-forecast': id => remove('forecast', streamId, '?hour=' + encodeURIComponent(new Date(Number(id)).toISOString())),
    'apply-template': templateApply,
    'add-slot': () => fields.querySelector('#workforce-template-slots').insertAdjacentHTML('beforeend', templateSlot()),
    'remove-slot': (_, button) => button.closest('.workforce-template-slot').remove(),
    'forecast-import': () => importEditor(true),
    'schedule-import': () => importEditor(false),
    async 'schedule-export'() { download('workforce-schedule.csv', await api(endpoint() + '/schedule-export?date=' + selectedDate, 'GET', undefined, 'text')); },
    'csv-example': kind => download(`workforce-${kind}-example.csv`, kind === 'forecast'
      ? `workstream,hour_utc,expected\nBilling,${selectedDate}T10:00:00Z,16\n`
      : `teammate,activity,start_utc,end_utc\nteam-member,Inbox support,${selectedDate}T09:00:00Z,${selectedDate}T10:00:00Z\n`),
  };

  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-workforce-action]');
    if (!button) return;
    try { await actions[button.dataset.workforceAction](button.dataset.id, button); }
    catch (err) { notice(err.message); }
  });
  controls.addEventListener('change', event => {
    const { filter } = event.target.dataset;
    if (filter === 'date' && event.target.value) selectedDate = event.target.value;
    else if (filter === 'stream') streamId = Number(event.target.value);
    else if (filter === 'member') memberId = Number(event.target.value);
    else return;
    reload(false);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const active = workspace;
    const values = new FormData(form);
    const fieldset = form.querySelector('fieldset');
    fieldset.disabled = true;
    error.hidden = true;
    try {
      const result = await saveEditor(values);
      if (workspace !== active) return;
      dialog.close();
      notice(result);
      await reload();
    } catch (err) {
      if (workspace !== active) return;
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      fieldset.disabled = false;
    }
  });
  return {
    reload,
    selectWorkspace(nextWorkspace, nextUser) {
      version++;
      workspace = nextWorkspace;
      user = nextUser;
      catalog = streamId = memberId = shifts = toolsPage = undefined;
      pageTools = '';
      page = owner() ? 'forecast' : 'mine';
      selectedDate = dateOf(Date.now());
      if (dialog.open) dialog.close();
      content.replaceChildren();
    },
  };
}
