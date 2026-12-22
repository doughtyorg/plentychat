import { showSettingsEditor } from './workspace-settings.js';
import { escapeHTML } from './article-content.js';

export function initReportArchive({ api, workspace }) {
  const dialog = document.querySelector('#report-archive-dialog');
  const get = key => dialog.querySelector(`[data-archive-${key}]`);
  const configuration = get('configuration');
  const run = get('run');
  let scope;
  const endpoint = target => `/api/workspaces/${target.id}/report-archive`;
  const current = target => scope === target && workspace() === target && dialog.open;
  const datasetLabels = { conversations: 'Conversation messages', 'teammate-activity': 'Teammate activity' };

  function error(message = '') {
    get('error').hidden = !message;
    get('error').textContent = message;
  }

  function showOptions() {
    get('note-field').hidden = configuration.elements.dataset.value !== 'conversations';
  }

  function render({ buckets, settings, runs }) {
    configuration.hidden = !buckets.length;
    const configured = settings && buckets.includes(settings.bucket);
    if (!buckets.length) get('status').textContent = 'No archive bucket is configured for this workspace.';
    get('empty').hidden = Boolean(buckets.length);
    get('status').classList.toggle('visually-hidden', !buckets.length);
    configuration.elements.bucket.replaceChildren(...buckets.map(value => new Option(value, value)));
    if (configured) {
      configuration.elements.bucket.value = settings.bucket;
      configuration.elements.dataset.value = settings.dataset;
      configuration.elements.includeNotes.checked = settings.includeNotes;
    }
    showOptions();
    run.hidden = !configured;
    get('history').innerHTML = runs.length ? `<h3 class="report-archive-history-title">Recent exports</h3>
      <div class="report-archive-table"><table><thead><tr><th scope="col">Dataset</th><th scope="col">Bucket</th>
      <th scope="col">Dates (UTC)</th><th scope="col">Rows</th><th scope="col">File</th></tr></thead><tbody>${runs.map(row =>
      `<tr><th scope="row">${escapeHTML(datasetLabels[row.dataset])}</th><td>${escapeHTML(row.bucket)}</td>
        <td>${escapeHTML(row.fromDay)} to ${escapeHTML(row.toDay)}</td><td>${row.rows.toLocaleString()}</td>
        <td><span class="report-archive-file" title="${escapeHTML(row.filename)}">${escapeHTML(row.filename)}</span></td></tr>`).join('')}</tbody></table></div>` : '';
  }

  function bind(form, segment, method, read, success) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const target = scope;
      if (!target) return;
      const button = event.submitter;
      button.disabled = true;
      error();
      get('status').textContent = '';
      try {
        const result = await api(endpoint(target) + segment, method, read(form.elements));
        if (current(target)) { render(result); get('status').textContent = success; }
      } catch (failure) {
        if (current(target)) error(failure.message);
      } finally { button.disabled = false; }
    });
  }

  bind(configuration, '', 'PUT', form => ({
    bucket: form.bucket.value, dataset: form.dataset.value, includeNotes: form.includeNotes.checked,
  }), 'Archive settings saved.');
  bind(run, '/run', 'POST', form => ({ fromDay: form.fromDay.value, toDay: form.toDay.value }), 'Export saved to the archive bucket.');
  configuration.elements.dataset.addEventListener('change', showOptions);
  dialog.addEventListener('close', () => { if (!dialog.open) scope = null; });

  return {
    async open() {
      const target = workspace();
      if (target?.role !== 'owner' || dialog.open) return;
      scope = target;
      configuration.reset();
      configuration.hidden = run.hidden = true;
      get('history').replaceChildren();
      const date = new Date().toISOString().slice(0, 10);
      run.elements.fromDay.value = run.elements.toDay.value = date;
      get('status').textContent = 'Loading report archive…';
      get('status').classList.remove('visually-hidden');
      get('empty').hidden = true;
      error();
      showSettingsEditor(dialog);
      try {
        const data = await api(endpoint(target));
        if (current(target)) { get('status').textContent = ''; render(data); }
      } catch (failure) {
        if (current(target)) error(failure.message);
      }
    },
    close() { if (dialog.open) dialog.close(); },
  };
}
