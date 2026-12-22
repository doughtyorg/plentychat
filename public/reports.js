import { metrics, dimensions, chartTypes, reportTemplates, slaTargetLabels } from './report-fields.js';
import { initReportExport } from './report-export.js';
import { initReportSnapshots } from './report-snapshots.js';

const $ = selector => document.querySelector(selector);
const presets = reportTemplates.map(record => ({ ...record, config: { charts: record.charts, period: '30', target: 60 } }));
const isoDate = date => date.toISOString().slice(0, 10);
const statusNames = { open: 'Open', waiting: 'Waiting', resolved: 'Closed' };
const slaStamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const count = new Intl.NumberFormat();
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const utcDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const prettyDate = value => utcDate.format(new Date(value));
const presetFields = ['teammate', 'status', 'team', 'channel', 'tag', 'conversationTag'];
const reportMeta = {
  overview: { icon: 'report', description: 'A snapshot of conversation volume, responsiveness, resolution, and satisfaction.' },
  conversations: { icon: 'chat', group: 'support', description: 'How many conversations started and were answered, by day, status, and tag.' },
  responsiveness: { icon: 'clock', group: 'support', description: 'How quickly your team replies to customers, including within office hours.' },
  resolution: { icon: 'check', group: 'support', description: 'How many conversations your team closes, how quickly, and how often they reopen.' },
  'team-inbox': { icon: 'people', group: 'support', description: 'Assigned time, reply and close times, and activity for each team inbox.' },
  teammates: { icon: 'user', group: 'support', description: 'Replies, closes, response times, and assigned time for each teammate.' },
  satisfaction: { icon: 'rp-smile', group: 'support', description: 'Conversation ratings over time and by teammate.' },
  targets: { icon: 'rp-target', group: 'support', description: 'How often the first response arrived within your target time.' },
  'service-levels': { icon: 'rp-shield', group: 'support', description: 'SLA breaches and targets met by policy and target type.' },
};
const lowerIsBetter = new Set(['firstReply', 'replyTime', 'resolveTime', 'reopens', 'slaBreaches', 'officeFirstReply', 'officeFollowup',
  'officeClose', 'assignedToReply', 'assignedToClose', 'teamToReply', 'teamToClose', 'trackedReassignments']);
const higherIsBetter = new Set(['answered', 'responseRate', 'closed', 'closeRate', 'csat', 'averageRating', 'sla', 'slaMet', 'firstContact']);
const timeBreakdowns = new Set(['day', 'week', 'month']);
const dayMs = 86_400_000;
const axisDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const axisMonth = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
const timeLabel = (breakdown, key) => {
  if (breakdown === 'month') return /^\d{4}-\d{2}$/.test(key) ? axisMonth.format(new Date(key + '-01T00:00:00Z')) : key;
  return /^\d{4}-\d{2}-\d{2}$/.test(key) ? (breakdown === 'week' ? 'Week of ' : '') + axisDay.format(new Date(key + 'T00:00:00Z')) : key;
};

// Fill the gaps of a time series so columns sit on a continuous axis. Added points are display-only.
function continuousSeries(breakdown, series, from, to, unit) {
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return series;
  const keys = [];
  if (breakdown === 'day') {
    if ((end - start) / dayMs > 120) return series;
    for (let time = start; time <= end; time += dayMs) keys.push(isoDate(new Date(time)));
  } else if (breakdown === 'week') {
    const monday = start - ((new Date(start).getUTCDay() + 6) % 7) * dayMs;
    for (let time = monday; time <= end; time += 7 * dayMs) keys.push(isoDate(new Date(time)));
  } else {
    const cursor = new Date(start);
    cursor.setUTCDate(1);
    while (cursor.getTime() <= end) {
      keys.push(cursor.toISOString().slice(0, 7));
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    }
  }
  const known = new Map(series.map(point => [point.key, point]));
  if (series.some(point => !keys.includes(point.key))) return series;
  const empty = unit === 'count' || unit === 'sumDuration' ? 0 : null;
  return keys.map(key => known.get(key) ?? { key, label: key, value: empty, support: 0, filled: true });
}

function niceScale(maximum, unit) {
  if (!(maximum > 0)) return unit === 'percent' ? { top: 100, step: 25 } : unit === 'rating' ? { top: 5, step: 1 }
    : unit === 'duration' || unit === 'sumDuration' ? { top: 240, step: 60 } : { top: 4, step: 1 };
  if (unit === 'percent' && maximum > 50) return { top: 100, step: 25 };
  if (unit === 'rating') return { top: 5, step: 1 };
  const rough = Math.max(maximum, unit === 'count' ? 4 : 0.0001) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const durationSteps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 432000, 864000];
  const step = (unit === 'duration' || unit === 'sumDuration' ? durationSteps.find(value => value >= rough)
    : [1, 2, 2.5, 5, 10].map(factor => factor * power).find(value => value >= rough && (unit !== 'count' || Number.isInteger(value))))
    ?? Math.ceil(rough);
  return { top: step * Math.max(1, Math.ceil(maximum / step)), step };
}

function valueText(value, unit) {
  if (value === null) return '—';
  if (unit === 'count') return count.format(value);
  if (unit === 'percent') return decimal.format(value) + '%';
  if (unit === 'rating') return decimal.format(value) + ' / 5';
  if (value < 60) return decimal.format(value) + 's';
  if (value < 3600) return decimal.format(value / 60) + 'm';
  if (value < 86400) return decimal.format(value / 3600) + 'h';
  return decimal.format(value / 86400) + 'd';
}

// A single conversation's rating shows as Intercom's face; averages stay "4.2 / 5".
const ratingFaces = { 1: ['😠', 'Terrible'], 2: ['🙁', 'Bad'], 3: ['😐', 'OK'], 4: ['😃', 'Great'], 5: ['🤩', 'Amazing'] };
const ratingCell = value => ratingFaces[value]
  ? `<span class="report-rating-face" title="${value} / 5">${ratingFaces[value].join(' ')}</span>` : valueText(value ?? null, 'rating');

export function initReports({ api, escape, icon, notice, openConversation }) {
  const view = $('#reports-view');
  const filters = $('#report-filters');
  const editor = $('#report-editor');
  const form = $('#report-editor-form');
  const drill = $('#report-drill');
  const presetDialog = $('#report-saved-filters');
  const presetForm = $('#report-save-filter');
  const presetList = $('#report-filter-list');
  const metricDialog = $('#report-metric-dialog');
  const metricForm = $('#report-metric-form');
  const charts = $('#report-charts');
  let workspace;
  let catalog;
  let active;
  let draft;
  let editTarget;
  let drillTarget;
  let catalogSequence = 0;
  let sequence = 0;
  let drillSequence = 0;
  let deleting = false;
  let saving = false;
  let loadingTimer;
  let chartMarkup;
  let sidebarMarkup;
  let presetSerial = 0;
  let savedFilters = [];

  const path = resource => '/api/workspaces/' + workspace.id + '/reports' + resource;
  const datasetExport = initReportExport({ api, path: () => path('/dataset'), reportSettings: () => active ? settings() : {} });
  const snapshots = initReportSnapshots({ api, path, escape, valueText, catalog: () => catalog,
    report: () => ({ id: active.id, title: active.name, config: settings() }) });
  const options = (items, current) => items.map(([value, label]) =>
    `<option value="${escape(value)}" ${String(value) === String(current) ? 'selected' : ''}>${escape(label)}</option>`).join('');
  const metricsOptions = Object.entries(metrics).map(([key, metric]) => [key, metric.label + (key === 'responseRate' ? ' (%)' : '')]);
  const metricInfo = key => metrics[key] ?? catalog.customMetrics[key];
  const defaults = () => ({ charts: [{ metric: 'started', breakdown: 'day', type: 'bars' }], period: '30', target: 60 });

  function errorAt(selector, message = '') {
    const node = $(selector);
    node.textContent = message;
    node.hidden = !message;
  }

  function settings() {
    const { period, from, to, teammate, status, channel, team, tag, conversationTag, target } = Object.fromEntries(new FormData(filters));
    return { charts: active.config.charts, period, from, to, teammate, status, channel, team, tag, conversationTag,
      target: Number(target), compare: filters.elements.compare.checked };
  }

  function customDateControls() {
    const custom = filters.elements.period.value === 'custom';
    for (const label of filters.querySelectorAll('[data-custom-report-date]')) label.hidden = !custom;
  }

  function renderSidebar() {
    const links = records => records.map(record => `<button class="segment-link" type="button" aria-pressed="${String(record.id) === String(active.id)}"
      data-open-report="${escape(record.id)}" title="${escape(record.name)}">${icon(reportMeta[record.id]?.icon ?? 'report')}<span>${escape(record.name)}</span></button>`).join('');
    const markup = '<div>' + links(presets.filter(record => !reportMeta[record.id]?.group)) + '</div>' + (catalog.reports.length ?
      '<h3>Saved reports</h3><div>' + links(catalog.reports) + '</div>' : '') +
      '<h3>Support</h3><div>' + links(presets.filter(record => reportMeta[record.id]?.group === 'support')) + '</div>';
    if (markup !== sidebarMarkup) {
      const focus = $('#report-list').contains(document.activeElement) ? document.activeElement.dataset.openReport : undefined;
      $('#report-list').innerHTML = markup;
      sidebarMarkup = markup;
      if (focus) [...$('#report-list').querySelectorAll('button')].find(button => button.dataset.openReport === focus)?.focus({ preventScroll: true });
    }
  }

  function renderFilterOptions() {
    const member = filters.elements.teammate;
    const team = filters.elements.team;
    const tag = filters.elements.tag;
    const conversationTag = filters.elements.conversationTag;
    const memberList = [['', 'All assignees'], ['unassigned', 'Unassigned'], ...catalog.members.map(({ id, name }) => [id, name])];
    const tagList = [['', 'All tags'], ...catalog.tags.map(name => [name, name])];
    const tagValue = tag.value;
    for (const candidate of [tagValue, active.config.tag]) {
      if (candidate && !tagList.some(([key]) => key === candidate)) tagList.push([candidate, candidate]);
    }
    member.innerHTML = options(memberList, member.value);
    team.innerHTML = options([['', 'All teams'], ...catalog.teams.map(({ id, name }) => [id, name])], team.value);
    tag.innerHTML = options(tagList, tagValue);
    conversationTag.innerHTML = options([['', 'All tags'], ...catalog.conversationTags.map(({ id, name, archived }) =>
      [id, name + (archived ? ' (archived)' : '')])], conversationTag.value);
  }

  function select(record) {
    active = record;
    const today = new Date();
    for (const [key, value] of Object.entries({ period: '30', from: isoDate(new Date(today - 29 * 86400000)),
      to: isoDate(today), teammate: '', status: '', channel: '', team: '', tag: '', conversationTag: '', target: 60, ...record.config })) {
      if (key === 'compare') continue;
      if (key !== 'charts' && filters.elements[key]) filters.elements[key].value = value || (key === 'from' ? isoDate(new Date(today - 29 * 86400000)) : key === 'to' ? isoDate(today) : '');
    }
    filters.elements.compare.checked = Boolean(record.config.compare);
    renderFilterOptions();
    filters.elements.teammate.value = record.config.teammate || '';
    filters.elements.team.value = record.config.team || '';
    filters.elements.tag.value = record.config.tag || '';
    filters.elements.conversationTag.value = record.config.conversationTag || '';
    $('#report-title').textContent = record.name;
    $('#report-description').textContent = reportMeta[record.id]?.description ??
      (record.visibility === 'workspace' ? 'Saved report · Shared with your workspace' : 'Saved report · Only visible to you');
    $('#edit-report').textContent = record.canEdit ? 'Edit report' : 'Customize';
    $('#sla-target-control').hidden = !record.config.charts.some(chart => chart.metric === 'sla');
    customDateControls();
    renderSidebar();
    refreshData();
  }

  function pointButton(chart, point, text, extra = '') {
    const key = point.key === null ? '' : ' data-point-key="' + escape(point.key) + '"';
    return `<button class="chart-drill-button" type="button" data-drill-chart="${chart}"${key} ${point.support ? '' : 'disabled'}>${text}${extra}</button>`;
  }

  function comparison(metric, unit, value, prior) {
    if (prior === undefined) return '';
    const previous = '<span class="report-previous">Previous period: ' + valueText(prior, unit) + '</span>';
    if (value === null || prior === null || (unit !== 'percent' && prior === 0 && value !== 0)) return '<p class="report-comparison">' + previous + '</p>';
    const change = unit === 'percent' ? value - prior : prior === 0 ? 0 : (value - prior) / Math.abs(prior) * 100;
    const rounded = Math.abs(change) < 0.05 ? 0 : change;
    const good = rounded === 0 ? null : higherIsBetter.has(metric) ? rounded > 0 : lowerIsBetter.has(metric) ? rounded < 0 : null;
    const tone = good === null ? '' : good ? ' green' : ' red';
    const amount = decimal.format(Math.abs(rounded)) + (unit === 'percent' ? ' pts' : '%');
    const pill = rounded === 0 ? '<span class="badge report-delta">No change</span>'
      : `<span class="badge report-delta${tone}"><span class="report-delta-arrow" aria-hidden="true">${rounded > 0 ? '↑' : '↓'}</span><span class="visually-hidden">${rounded > 0 ? 'Up' : 'Down'} </span>${amount}</span>`;
    return '<p class="report-comparison">' + pill + previous + '</p>';
  }

  function emptyChart() {
    return `<div class="report-chart-empty"><span class="report-chart-empty-icon" aria-hidden="true">${icon('report')}</span>
      <strong>No matching activity in this range.</strong><span>Try a longer date range or fewer filters.</span></div>`;
  }

  function columnChart(chart, index, series, unit, label, from, to) {
    const points = continuousSeries(chart.breakdown, series, from, to, unit);
    const { top, step } = niceScale(Math.max(...points.map(point => point.value ?? 0), 0), unit);
    const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, tick) => tick * step);
    const every = Math.ceil(points.length / 7);
    const grid = ticks.map(tick => `<span class="report-gridline" data-at="${tick / top * 100}"><span>${valueText(tick, unit)}</span></span>`).join('');
    const columns = points.map((point, position) => {
      const name = timeLabel(chart.breakdown, point.key ?? point.label);
      const height = point.value === null ? 0 : Math.min(100, point.value / top * 100);
      const caption = position % every === 0 ? `<span class="report-column-label" aria-hidden="true">${escape(timeLabel(chart.breakdown === 'week' ? 'day' : chart.breakdown, point.key ?? point.label))}</span>` : '';
      const inner = `<span class="report-column-bar" data-value="${height}"${point.value ? '' : ' data-zero'}><span class="report-column-tip" aria-hidden="true"><strong>${escape(name)}</strong>${valueText(point.value, unit)}</span></span>${caption}`;
      if (point.filled) return `<span class="report-column" aria-hidden="true">${inner}</span>`;
      const key = point.key === null ? '' : ' data-point-key="' + escape(point.key) + '"';
      return `<button class="chart-drill-button report-column" type="button" data-drill-chart="${index}"${key} ${point.support ? '' : 'disabled'}
        aria-label="${escape(name)}: ${escape(valueText(point.value, unit))} ${escape(label.toLowerCase())}">${inner}</button>`;
    }).join('');
    return `<div class="report-plot"><div class="report-plot-area"><div class="report-gridlines" aria-hidden="true">${grid}</div>
      <div class="report-columns" data-count="${points.length}">${columns}</div></div></div>`;
  }

  function barChart(index, series, unit) {
    const maximum = Math.max(...series.map(point => point.value ?? 0), 0) || 1;
    return `<div class="report-bars">${series.toSorted((a, b) => (b.value ?? -1) - (a.value ?? -1)).map(point =>
      pointButton(index, point, `<span class="report-bar-label">${escape(point.label)}</span>
        <span class="report-bar-track" aria-hidden="true"><span data-value="${Math.max(0, (point.value ?? 0) / maximum * 100)}"></span></span>
        <span class="report-bar-value">${valueText(point.value, unit)}</span>`)).join('')}</div>`;
  }

  function render(data) {
    $('#report-cohort').textContent = count.format(data.total) + (data.total === 1 ? ' conversation' : ' conversations') +
      ' started between ' + prettyDate(data.from) + ' and ' + prettyDate(data.to) + ' (UTC)';
    const cards = active.config.charts.map((chart, index) => {
      const { total, series, prior, definition } = data.charts[index];
      const { unit, label } = metricInfo(chart.metric);
      const fmt = value => valueText(value, unit);
      const number = chart.type === 'number' || chart.breakdown === 'none';
      const explanation = definition ? `<details class="report-definition"><summary>Metric definition</summary><p>${escape(definition)}</p></details>` : '';
      const delta = comparison(chart.metric, unit, total.value, prior);
      if (number) return { number, markup: `<section class="report-chart report-number">
        <div class="report-chart-heading"><h3>${escape(label)}</h3></div>
        <div class="metric-value${total.value === null ? ' is-empty' : ''}">${pointButton(index, total, fmt(total.value))}</div>${delta}${explanation}
      </section>` };
      let body;
      if (!series.length) body = emptyChart();
      else if (chart.type === 'table') body = `<div class="report-table-wrap"><table class="report-breakdown"><thead><tr><th scope="col">${dimensions[chart.breakdown]}</th><th scope="col">${escape(label)}</th></tr></thead>
        <tbody>${series.map(point => `<tr><th scope="row">${escape(point.label)}</th><td>${pointButton(index, point, fmt(point.value))}</td></tr>`).join('')}</tbody></table></div>`;
      else if (timeBreakdowns.has(chart.breakdown)) body = columnChart(chart, index, series, unit, label, data.from, data.to);
      else body = barChart(index, series, unit);
      return { number, markup: `<section class="report-chart report-${chart.type === 'table' ? 'table' : 'graph'}">
        <div class="report-chart-heading"><div><h3>${escape(label)}</h3><span>By ${dimensions[chart.breakdown].toLowerCase().replace(/\bsla\b/, 'SLA')}</span></div>
          <div class="report-chart-total${total.value === null ? ' is-empty' : ''}">${pointButton(index, total, fmt(total.value))}</div></div>${delta}${body}${explanation}
      </section>` };
    });
    let markup = '';
    for (let start = 0; start < cards.length;) {
      let end = start;
      while (end < cards.length && cards[end].number === cards[start].number) end++;
      markup += `<div class="report-row ${cards[start].number ? 'report-row-metrics' : 'report-row-charts'}">${cards.slice(start, end).map(card => card.markup).join('')}</div>`;
      start = end;
    }
    if (markup !== chartMarkup) {
      charts.innerHTML = markup;
      chartMarkup = markup;
      // Inline style attributes are blocked by the CSP, so chart geometry is applied through the CSSOM.
      for (const node of charts.querySelectorAll('[data-value]')) node.style.setProperty('--value', node.dataset.value + '%');
      for (const node of charts.querySelectorAll('[data-at]')) node.style.setProperty('--at', node.dataset.at + '%');
      for (const node of charts.querySelectorAll('[data-count]')) node.style.setProperty('--count', node.dataset.count);
    }
  }

  async function fetchData() {
    if (!workspace || view.hidden) return;
    const id = ++sequence;
    try {
      const data = await api(path('/data'), 'POST', settings());
      if (id !== sequence || view.hidden) return;
      errorAt('#report-error');
      render(data);
    } catch (error) {
      if (id !== sequence || view.hidden) return;
      errorAt('#report-error', error.message);
      charts.replaceChildren();
      $('#report-cohort').textContent = '';
      chartMarkup = undefined;
    }
  }

  function refreshData() {
    sequence++;
    clearTimeout(loadingTimer);
    loadingTimer = setTimeout(fetchData, 150);
  }

  async function reload() {
    if (!workspace || view.hidden) return;
    const request = ++catalogSequence;
    try {
      const latest = await api(path(''));
      if (request !== catalogSequence || view.hidden) return;
      catalog = latest;
      if (!presets.includes(active) && !catalog.reports.some(item => item.id === active.id)) select(presets[0]);
      else {
        renderFilterOptions();
        renderSidebar();
        refreshData();
      }
    } catch (error) {
      if (request === catalogSequence) errorAt('#report-error', error.message);
    }
  }

  function renderEditor() {
    const available = [...metricsOptions, ...Object.entries(catalog.customMetrics).map(([key, item]) => [key, item.label])];
    $('#report-editor-charts').innerHTML = draft.map((chart, index) => `<div class="report-chart-editor" data-chart-index="${index}">
      <div class="report-chart-editor-head"><strong>Chart ${index + 1}</strong></div>
      <label>Metric<select data-config="metric">${options(available, chart.metric)}</select></label>
      <label>Display<select data-config="type">${options(Object.entries(chartTypes), chart.type)}</select></label>
      <label>Breakdown<select data-config="breakdown" ${chart.type === 'number' ? 'disabled' : ''}>${options(Object.entries(dimensions), chart.breakdown)}</select></label>
      <label>Chart assignee<select data-config="teammate">${options([['', 'Any assignee'], ['unassigned', 'Unassigned'], ...catalog.members.map(item => [item.id, item.name])], chart.teammate || '')}</select></label>
      <label>Chart status<select data-config="status">${options([['', 'Any status'], ...Object.entries(statusNames)], chart.status || '')}</select></label>
      <button class="button icon-button" type="button" data-remove-chart aria-label="Remove chart ${index + 1}" ${draft.length < 2 ? 'disabled' : ''}>${icon('close')}</button>
    </div>`).join('');
    $('#add-report-chart').disabled = draft.length >= 12;
  }

  function openEditor(create = false) {
    editTarget = !create && active.canEdit ? active : null;
    draft = structuredClone(create ? defaults().charts : active.config.charts);
    form.elements.name.value = create ? '' : editTarget ? active.name : active.name + ' copy';
    form.elements.visibility.value = editTarget?.visibility || 'private';
    deleting = false;
    $('#report-editor-title').textContent = create ? 'New report' : 'Customize report';
    $('#delete-report').hidden = !editTarget;
    $('#delete-report').textContent = 'Delete report…';
    $('#report-delete-note').hidden = true;
    $('#save-report-copy').hidden = !editTarget;
    errorAt('#report-editor-error');
    renderEditor();
    editor.showModal();
    form.elements.name.select();
  }

  async function write(method, target = editTarget) {
    if (!workspace || saving) return;
    const scoped = workspace;
    const buttons = [...form.querySelectorAll('button')];
    const disabled = buttons.map(button => button.disabled);
    saving = true;
    for (const button of buttons) button.disabled = true;
    errorAt('#report-editor-error');
    try {
      const input = { name: form.elements.name.value, visibility: form.elements.visibility.value,
        config: { ...settings(), charts: draft }, revision: target?.revision };
      const record = await api(path(target ? '/' + target.id : ''), method, input);
      if (workspace !== scoped) return;
      catalog.reports = catalog.reports.filter(record => record.id !== target?.id);
      if (method === 'DELETE') select(presets[0]);
      else {
        catalog.reports.push(record);
        select(record);
      }
      editor.close();
      notice(method === 'DELETE' ? 'Report deleted' : 'Report saved');
      reload();
    } catch (error) { if (workspace === scoped) errorAt('#report-editor-error', error.message); }
    finally { saving = false; buttons.forEach((button, index) => { button.disabled = disabled[index]; }); }
  }

  async function showDrill(page = 1) {
    const id = ++drillSequence;
    const result = $('#report-drill-results');
    try {
      const data = await api(path('/data'), 'POST', { ...settings(), drill: { ...drillTarget, page } });
      if (id !== drillSequence || !drill.open) return;
      const { rows, total, page: current, pageSize } = data.drill;
      drillTarget.page = current;
      const metric = active.config.charts[drillTarget.chart].metric;
      const rating = ['csat', 'ratings', 'averageRating'].includes(metric);
      const showSla = metric === 'slaBreaches' || metric === 'slaMet';
      const showOwnership = rows.some(row => row.ownership);
      const slaDetails = row => `<td><strong>${escape(row.sla?.policy)}</strong>
        <ul class="report-sla-targets">${(row.sla?.targets ?? []).map(({ kind, state, targetMinutes, deadline, finishedAt }) => `<li>
          ${slaTargetLabels[kind]} · ${targetMinutes} min · ${state === 'met' ? 'Met' : 'Breached'}
          ${deadline !== undefined ? `<small>Due ${slaStamp.format(deadline)}</small>` : ''}
          ${finishedAt !== undefined ? `<small>${kind === 'close' ? 'Closed' : 'Replied'} ${slaStamp.format(finishedAt)}</small>` : ''}</li>`).join('')}</ul></td>`;
      const ownershipDetails = row => row.deleted ? '<td></td>' : `<td><details><summary>${row.ownership.length} ownership intervals</summary>
        <ul class="report-sla-targets">${row.ownership.map(({ team, assignee, startsAt, endsAt, handling, activity }) => `<li>
          <strong>${escape(team)} · ${escape(assignee)}</strong><small>${slaStamp.format(new Date(startsAt))} – ${slaStamp.format(new Date(endsAt))}</small>
          <small>${valueText(handling, 'duration')} of assigned open time</small>
          ${activity.map(({ name, replies, notes }) => `<small>${escape(name)} · ${count.format(replies)} replies · ${count.format(notes)} notes</small>`).join('')}</li>`).join('')}</ul></details></td>`;
      result.innerHTML = rows.length ? `<div class="contacts-results"><table><thead><tr><th scope="col">Conversation</th><th scope="col">Status</th><th scope="col">Assignee</th><th scope="col">First reply</th>${rating ? '<th scope="col">Rating</th>' : ''}${showSla ? '<th scope="col">SLA results</th>' : ''}${showOwnership ? '<th scope="col">Ownership timeline</th>' : ''}</tr></thead>
        <tbody>${rows.map(row => `<tr><td>${row.deleted ? '<strong>Deleted conversation</strong>' : `<button class="contact-link" type="button" data-drill-conversation="${row.id}">${escape(row.subject)}</button>`}<small>${row.deleted ? '' : escape(row.contact) + ' · '}${prettyDate(row.startedAt)}</small></td>
          <td>${statusNames[row.status]}</td><td>${escape(row.assignee || 'Unassigned')}</td><td>${valueText(row.firstReply, 'duration')}</td>
          ${rating ? '<td>' + ratingCell(row.rating) + '</td>' : ''}${showSla ? slaDetails(row) : ''}${showOwnership ? ownershipDetails(row) : ''}</tr>`).join('')}</tbody></table></div>` :
        '<p class="list-empty">No conversations match this data point.</p>';
      $('#report-drill-page').hidden = total <= pageSize;
      $('#report-drill-count').textContent = count.format(total) + ' conversations';
      $('#report-drill-previous').disabled = current <= 1;
      $('#report-drill-next').disabled = current * pageSize >= total;
    } catch (error) { if (id === drillSequence) result.textContent = error.message; }
  }

  $('#report-list').addEventListener('click', event => {
    const button = event.target.closest('[data-open-report]');
    if (button) select([...presets, ...catalog.reports].find(record => String(record.id) === button.dataset.openReport));
  });
  filters.addEventListener('submit', event => event.preventDefault());
  filters.addEventListener('change', () => { customDateControls(); refreshData(); });

  $('#new-report-metric').addEventListener('click', () => {
    metricForm.reset();
    const eligible = [['', 'Choose a count metric'], ...metricsOptions.filter(([key]) => metrics[key].unit === 'count')];
    metricForm.elements.numerator.innerHTML = options(eligible, '');
    metricForm.elements.denominator.innerHTML = options(eligible, '');
    errorAt('#report-metric-error');
    metricDialog.showModal();
  });
  metricForm.addEventListener('submit', async event => {
    event.preventDefault();
    const scope = workspace;
    const submit = metricForm.querySelector('button');
    if (submit.disabled) return;
    submit.disabled = true;
    errorAt('#report-metric-error');
    try {
      const metric = await api(path('/metrics'), 'POST', Object.fromEntries(new FormData(metricForm)));
      if (scope !== workspace || !metricDialog.open) return;
      catalog.customMetrics[metric.key] = metric;
      metricDialog.close();
      notice('Metric saved. It is available when customizing a chart.');
    } catch (error) {
      if (scope === workspace && metricDialog.open) errorAt('#report-metric-error', error.message);
    } finally { submit.disabled = false; }
  });

  async function renderSavedFilters() {
    const serial = ++presetSerial;
    try {
      const result = await api(path('/filters'));
      if (!presetDialog.open || serial !== presetSerial) return;
      savedFilters = result.filters;
      presetList.innerHTML = savedFilters.length ? savedFilters.map(item => `<li class="report-filter-preset">
        <button class="button" type="button" data-apply-report-filter="${item.id}">${escape(item.name)}</button>
        ${item.canDelete ? `<button class="button" type="button" data-delete-report-filter="${item.id}" aria-label="Remove ${escape(item.name)}">Remove</button>` : ''}
      </li>`).join('') : '<li>No saved filters yet.</li>';
    } catch (error) {
      if (presetDialog.open && serial === presetSerial) errorAt('#report-filter-error', error.message);
    }
  }

  $('#report-filter-presets').addEventListener('click', () => {
    presetForm.reset();
    presetList.replaceChildren();
    errorAt('#report-filter-error');
    presetDialog.showModal();
    renderSavedFilters();
  });
  presetDialog.addEventListener('close', () => { presetSerial++; });
  presetForm.addEventListener('submit', async event => {
    event.preventDefault();
    const workspaceAtStart = workspace;
    const submit = presetForm.querySelector('button');
    if (submit.disabled) return;
    submit.disabled = true;
    errorAt('#report-filter-error');
    try {
      await api(path('/filters'), 'POST', { name: presetForm.elements.name.value,
        filters: Object.fromEntries(presetFields.map(field => [field, filters.elements[field].value])) });
      if (workspaceAtStart !== workspace || !presetDialog.open) return;
      presetForm.reset();
      renderSavedFilters();
    } catch (error) {
      if (workspaceAtStart === workspace && presetDialog.open) errorAt('#report-filter-error', error.message);
    } finally { submit.disabled = false; }
  });
  presetList.addEventListener('click', async event => {
    const apply = event.target.closest('[data-apply-report-filter]');
    if (apply) {
      const preset = savedFilters.find(item => item.id === Number(apply.dataset.applyReportFilter));
      if (!preset) return;
      for (const field of presetFields) {
        const control = filters.elements[field];
        const value = preset.filters[field] || '';
        if (value && field === 'tag' && ![...control.options].some(item => item.value === value))
          control.add(new Option(value, value));
        control.value = value;
      }
      presetDialog.close();
      refreshData();
    }
    const remove = event.target.closest('[data-delete-report-filter]');
    if (remove) {
      const workspaceAtStart = workspace;
      remove.disabled = true;
      try {
        await api(path('/filters/' + Number(remove.dataset.deleteReportFilter)), 'DELETE');
        if (workspaceAtStart === workspace && presetDialog.open) renderSavedFilters();
      } catch (error) {
        if (workspaceAtStart === workspace && presetDialog.open) errorAt('#report-filter-error', error.message);
      } finally { remove.disabled = false; }
    }
  });
  $('#new-report').addEventListener('click', () => openEditor(true));
  $('#edit-report').addEventListener('click', () => openEditor());
  $('#add-report-chart').addEventListener('click', () => {
    draft.push({ metric: 'started', breakdown: 'none', type: 'number' });
    renderEditor();
    $('#report-editor-charts').lastElementChild.querySelector('select').focus();
  });
  $('#report-editor-charts').addEventListener('change', ({ target }) => {
    const index = Number(target.closest('[data-chart-index]').dataset.chartIndex);
    const chart = draft[index];
    chart[target.dataset.config] = target.value;
    if (target.dataset.config === 'type') {
      if (chart.type === 'number') chart.breakdown = 'none';
      else if (chart.breakdown === 'none') chart.breakdown = 'day';
      renderEditor();
      $('#report-editor-charts').children[index].querySelector('[data-config="type"]').focus();
    }
  });
  $('#report-editor-charts').addEventListener('click', ({ target }) => {
    const button = target.closest('[data-remove-chart]');
    if (!button || draft.length < 2) return;
    draft.splice(Number(button.closest('[data-chart-index]').dataset.chartIndex), 1);
    renderEditor();
    $('#add-report-chart').focus();
  });
  editor.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    write(editTarget ? 'PATCH' : 'POST');
  });
  $('#save-report-copy').addEventListener('click', () => {
    editTarget = null;
    $('#delete-report').hidden = $('#save-report-copy').hidden = $('#report-delete-note').hidden = true;
    form.elements.name.value = form.elements.name.value.slice(0, 75) + ' copy';
    form.elements.name.select();
  });
  $('#delete-report').addEventListener('click', event => {
    if (deleting) return write('DELETE');
    deleting = true;
    $('#report-delete-note').hidden = false;
    event.currentTarget.textContent = 'Confirm deletion';
  });
  charts.addEventListener('click', event => {
    const button = event.target.closest('[data-drill-chart]');
    if (!button) return;
    const index = Number(button.dataset.drillChart);
    drillTarget = { chart: index, key: button.dataset.pointKey ?? null };
    $('#report-drill-title').textContent = metricInfo(active.config.charts[index].metric).label;
    $('#report-drill-results').textContent = 'Loading conversations…';
    $('#report-drill-page').hidden = true;
    drill.showModal();
    showDrill();
  });
  $('#report-drill-results').addEventListener('click', event => {
    const button = event.target.closest('[data-drill-conversation]');
    if (button) { drill.close(); openConversation(Number(button.dataset.drillConversation)); }
  });
  $('#report-drill-previous').addEventListener('click', () => showDrill(drillTarget.page - 1));
  $('#report-drill-next').addEventListener('click', () => showDrill(drillTarget.page + 1));
  $('#export-report').addEventListener('click', async event => {
    const button = event.currentTarget;
    const scope = workspace;
    const title = active.name;
    button.disabled = true;
    try {
      const { csv } = await api(path('/export'), 'POST', settings());
      if (workspace !== scope) return;
      const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
      const download = document.createElement('a');
      download.href = url;
      download.download = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-conversations.csv';
      download.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { if (workspace === scope) notice(error.message); }
    finally { button.disabled = false; }
  });
  return {
    reload, refreshData,
    selectWorkspace(value) {
      workspace = value;
      catalogSequence++;
      sequence++;
      drillSequence++;
      clearTimeout(loadingTimer);
      if (editor.open) editor.close();
      if (drill.open) drill.close();
      if (presetDialog.open) presetDialog.close();
      if (metricDialog.open) metricDialog.close();
      datasetExport.reset();
      snapshots.reset();
      savedFilters = [];
      catalog = { reports: [], members: [], teams: [], tags: [], conversationTags: [], customMetrics: {} };
      chartMarkup = sidebarMarkup = undefined;
      charts.replaceChildren();
      $('#report-cohort').textContent = '';
      errorAt('#report-error');
      select(presets[0]);
    },
  };
}
