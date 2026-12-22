const day = 86_400_000;
const isoDate = value => new Date(value).toISOString().slice(0, 10);

export function initReportExport({ api, path, reportSettings }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#report-export-dialog');
  const form = $('#report-export-form');
  const preview = $('#report-export-preview');
  const controls = $('#report-export-filters');
  const errorLine = $('#report-export-error');
  const columns = $('#report-export-columns');
  let catalog;
  let version = 0;

  function error(message = '') {
    errorLine.textContent = message;
    errorLine.hidden = !message;
  }

  function options(select, entries, current) {
    select.replaceChildren(...entries.map(([value, label]) =>
      new Option(label, value, false, String(value) === String(current))));
  }

  function hidePreview() {
    preview.hidden = true;
    preview.replaceChildren();
  }

  function select(name, label, entries, current) {
    const element = document.createElement('select');
    element.name = name;
    element.setAttribute('aria-label', label);
    options(element, entries, current);
    const wrapper = document.createElement('label');
    wrapper.append(label, element);
    return wrapper;
  }

  function render(config, filters = {}) {
    const dataset = form.elements.dataset.value;
    const definition = config.datasets[dataset];
    const status = select('status', 'Status', [['', 'Any status'], ...Object.entries(definition.statuses)], filters.status);
    const team = select('team', 'Team', [['', 'Any team'], ...config.teams.map(item => [item.id, item.name])], filters.team);
    const teammate = select('teammate', 'Assignee', [['', 'Any assignee'], ['unassigned', 'Unassigned'],
      ...config.teammates.map(item => [item.id, item.name])], filters.teammate);
    controls.replaceChildren(status, team, teammate);
    if (dataset === 'conversations') {
      controls.append(select('channel', 'Channel', [['', 'Any channel'], ['chat', 'Messenger'], ['email', 'Email']], filters.channel),
        select('tag', 'Contact tag', [['', 'Any contact tag'], ...config.tags.map(name => [name, name])], filters.tag),
        select('conversationTag', 'Conversation tag', [['', 'Any conversation tag'], ...config.conversationTags.map(item => [item.id, item.name])], filters.conversationTag));
    } else {
      controls.append(select('type', 'Ticket type', [['', 'Any type'], ...config.ticketTypes.map(item => [item.id, item.name])], filters.type));
    }
    for (const item of columns.querySelectorAll('label')) item.remove();
    for (const [key, name] of Object.entries(definition.columns)) {
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.name = 'columns';
      check.value = key;
      check.checked = definition.defaults.includes(key);
      label.append(check, ' ' + name);
      columns.append(label);
    }
  }

  function reset() {
    version++;
    if (dialog.open) dialog.close();
    catalog = null;
    hidePreview();
    error();
  }

  $('#open-report-export').addEventListener('click', async () => {
    const requested = ++version;
    const settings = reportSettings();
    error();
    hidePreview();
    form.hidden = true;
    dialog.showModal();
    try {
      const result = await api(path());
      if (requested !== version) return;
      catalog = result;
      const now = Date.parse(isoDate(Date.now()));
      const days = Number(settings.period) || 30;
      form.elements.from.value = settings.period === 'custom' && settings.from ? settings.from : isoDate(now - (days - 1) * day);
      form.elements.to.value = settings.period === 'custom' && settings.to ? settings.to : isoDate(now);
      options(form.elements.dataset, Object.entries(catalog.datasets).map(([key, value]) => [key, value.label]), 'conversations');
      render(catalog, settings);
      form.hidden = false;
    } catch (failure) {
      if (requested === version) error(failure.message);
    }
  });
  dialog.addEventListener('close', () => { version++; });
  form.addEventListener('input', () => {
    version++;
    hidePreview();
    error();
  });
  form.elements.dataset.addEventListener('change', () => render(catalog));

  function resultTable(data) {
    const count = document.createElement('p');
    count.textContent = data.total > data.rows.length
      ? 'Showing ' + data.rows.length + ' of ' + data.total + ' records'
      : data.total + (data.total === 1 ? ' record' : ' records');
    const table = document.createElement('table');
    const head = table.createTHead().insertRow();
    for (const label of data.columns) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      head.append(cell);
    }
    const list = table.createTBody();
    for (const row of data.rows) {
      const item = list.insertRow();
      for (const value of row) item.insertCell().textContent = value ?? '—';
    }
    preview.replaceChildren(count, table);
    preview.hidden = false;
  }

  function download({ csv, filename }) {
    const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    error();
    const requested = ++version;
    const data = new FormData(form);
    const { from, to, dataset, columns: firstColumn, ...filters } = Object.fromEntries(data);
    if (!firstColumn) {
      error('Choose at least one column.');
      return;
    }
    const mode = event.submitter?.value || 'preview';
    for (const button of form.querySelectorAll('[type=submit]')) button.disabled = true;
    try {
      const result = await api(path(), 'POST', { from, to, dataset, columns: data.getAll('columns'), filters, mode });
      if (version !== requested) return;
      if (mode === 'download') download(result);
      else resultTable(result);
    } catch (failure) {
      if (version === requested) error(failure.message);
    } finally {
      for (const button of form.querySelectorAll('[type=submit]')) button.disabled = false;
    }
  });

  return { reset };
}
