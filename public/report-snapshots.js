const formatUTC = value => new Date(value).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

export function initReportSnapshots({ api, path, report, catalog, escape, valueText }) {
  const dialog = document.querySelector('#report-snapshots-dialog');
  const content = document.querySelector('#report-snapshots-content');
  const status = document.querySelector('#report-snapshots-error');
  let request = 0;
  const action = (key, label, id = '') =>
    `<button type="button" class="button" data-snapshot-action="${key}" data-id="${id}">${label}</button>`;
  const message = text => { status.textContent = text; status.hidden = !text; };

  function people() {
    return `<fieldset class="report-snapshot-recipients"><legend>Teammates</legend>${catalog().members.map(person =>
      `<label><input type="checkbox" name="recipient" value="${person.id}"> ${escape(person.name)}</label>`).join('')}</fieldset>`;
  }

  function shareForm() {
    const title = (report().title + ' snapshot').slice(0, 100);
    return `<form class="desk-form" data-snapshot-form="share">
      <label>Name<input name="title" value="${escape(title)}" maxlength="100" required></label>
      ${people()}<button class="button primary" type="submit">Share snapshot</button>
    </form>`;
  }

  function scheduleView(rows) {
    const current = catalog().reports;
    const time = new Date(Date.now() + 3_600_000).toISOString().slice(0, 16);
    const existing = rows.length ? `<ul class="report-snapshot-list">${rows.map(row => `<li><div><strong>${escape(row.title)}</strong>
      <p>${row.cadence === 'daily' ? 'Daily' : 'Weekly'} · Next copy ${formatUTC(row.nextAt)}</p>
      ${row.failure ? `<p class="form-error">${escape(row.failure)}</p>` : ''}</div>
      ${action('cancel', 'Cancel schedule', row.id)}</li>`).join('')}</ul>` : '<p class="list-empty">No report schedules.</p>';
    const form = current.length ? `<form class="desk-form" data-snapshot-form="schedule">
      <label>Saved report<select name="report" required>${current.map(row =>
        `<option value="${row.id}" ${row.id === report().id ? 'selected' : ''}>${escape(row.name)}</option>`).join('')}</select></label>
      <label>Delivery frequency<select name="cadence"><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>
      <label>First delivery (UTC)<input type="datetime-local" name="firstAt" value="${time}" required></label>
      ${people()}<button class="button primary" type="submit">Create schedule</button>
    </form>` : '<p class="list-empty">Save a report before scheduling delivery.</p>';
    return existing + form;
  }

  function received(rows) {
    return rows.length ? `<ul class="report-snapshot-list">${rows.map(row => `<li><div><strong>${escape(row.title)}</strong>
      <p>${escape(row.author)} · ${formatUTC(row.generatedAt)}${row.scheduleId !== null ? ' · Scheduled' : ''}</p></div>
      ${action('read', 'View snapshot', row.id)}</li>`).join('')}</ul>` : '<p class="list-empty">No snapshots have been shared with you.</p>';
  }

  function snapshot(record) {
    return `<header class="report-snapshot-view-header">${action('back', 'Back to snapshots')}
      <h3>${escape(record.title)}</h3><p>Captured ${formatUTC(record.generatedAt)} · ${escape(record.view.from)} to ${escape(record.view.to)}</p></header>
      <div class="report-snapshot-charts">${record.view.charts.map(chart => `<section class="report-chart">
        <h4>${escape(chart.label)}</h4><strong>${valueText(chart.total.value, chart.unit)}</strong>
        ${chart.series.length ? `<table class="report-breakdown"><thead><tr><th scope="col">${escape(chart.breakdown)}</th><th scope="col">Value</th></tr></thead>
        <tbody>${chart.series.map(row => `<tr><th scope="row">${escape(row.label)}</th><td>${valueText(row.value, chart.unit)}</td></tr>`).join('')}</tbody></table>` : ''}
        ${chart.prior === undefined ? '' : `<p>Previous period ${valueText(chart.prior, chart.unit)}</p>`}
        ${chart.definition ? `<details><summary>Metric definition</summary><p>${escape(chart.definition)}</p></details>` : ''}
      </section>`).join('')}</div>`;
  }

  async function load(resource, render, current) {
    content.textContent = 'Loading…';
    try {
      const data = await api(path(resource));
      if (current === request) content.innerHTML = render(data);
    } catch (error) {
      if (current !== request) return;
      content.replaceChildren();
      message(error.message);
    }
  }

  function select(tab) {
    const current = ++request;
    message('');
    for (const button of dialog.querySelectorAll('[data-snapshot-tab]'))
      button.setAttribute('aria-pressed', button.dataset.snapshotTab === tab);
    if (tab === 'share') content.innerHTML = shareForm();
    if (tab === 'schedule') load('/snapshot-schedules', data => scheduleView(data.schedules), current);
    if (tab === 'received') load('/snapshots', data => received(data.snapshots), current);
  }

  document.querySelector('#open-report-snapshots').addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    select('received');
  });
  dialog.addEventListener('close', () => { request++; });
  dialog.addEventListener('click', async event => {
    const tab = event.target.closest('[data-snapshot-tab]');
    if (tab) return select(tab.dataset.snapshotTab);
    const button = event.target.closest('[data-snapshot-action]');
    if (!button) return;
    const { snapshotAction, id } = button.dataset;
    if (snapshotAction === 'read') return load('/snapshots/' + id, snapshot, ++request);
    if (snapshotAction === 'back') return select('received');
    const current = request;
    try {
      button.disabled = true;
      await api(path('/snapshot-schedules/' + id), 'DELETE');
      if (current === request) select('schedule');
    } catch (error) {
      if (current === request) message(error.message);
    } finally { button.disabled = false; }
  });
  dialog.addEventListener('submit', async event => {
    const form = event.target.closest('[data-snapshot-form]');
    if (!form) return;
    event.preventDefault();
    const current = request;
    const values = new FormData(form);
    const recipients = values.getAll('recipient').map(Number);
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    message('');
    try {
      if (form.dataset.snapshotForm === 'share') {
        const { id } = await api(path('/snapshots'), 'POST', { title: values.get('title'), config: report().config, recipients });
        if (current === request) load('/snapshots/' + id, snapshot, ++request);
      } else {
        await api(path('/snapshot-schedules'), 'POST', { reportId: Number(values.get('report')), firstAt: values.get('firstAt'),
          cadence: values.get('cadence'), recipients });
        if (current === request) select('schedule');
      }
    } catch (error) {
      if (current === request) message(error.message);
    } finally { button.disabled = false; }
  });

  return { reset() { request++; if (dialog.open) dialog.close(); } };
}
