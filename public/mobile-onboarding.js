import { showSettingsEditor } from './workspace-settings.js';
import { escapeHTML } from './article-content.js';

export function initMobileOnboarding({ api, workspace }) {
  const dialog = document.querySelector('#mobile-onboarding-dialog');
  const get = key => dialog.querySelector(`[data-mobile-${key}]`);
  const form = get('edit');
  const list = get('pages');
  const status = get('status');
  const error = get('error');
  let scope;
  let record;
  let dirty = false;
  let working = false;
  let active = 0;

  const endpoint = target => `/api/workspaces/${target.id}/mobile-onboarding`;
  const current = target => scope === target && workspace() === target && dialog.open;
  const rows = () => [...list.querySelectorAll('fieldset')];
  const values = () => rows().map(node => ({
    title: node.querySelector('input').value, body: node.querySelector('textarea').value,
  }));

  function feedback(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function actions() {
    const count = rows().length;
    get('add').disabled = working || count >= 6;
    get('save').disabled = working;
    get('publish').disabled = working || !record?.revision || dirty;
    get('unpublish').hidden = !record?.publishedAt;
    get('unpublish').disabled = working;
    for (const button of list.querySelectorAll('[data-mobile-remove]')) button.disabled = working || count <= 2;
  }

  function preview() {
    const items = values();
    active = Math.max(0, Math.min(active, items.length - 1));
    const page = items[active] ?? { title: '', body: '' };
    const last = active === items.length - 1;
    get('preview-title').textContent = page.title.trim() || 'Page title';
    get('preview-title').classList.toggle('is-placeholder', !page.title.trim());
    get('preview-body').textContent = page.body.trim() || 'Page description';
    get('preview-body').classList.toggle('is-placeholder', !page.body.trim());
    get('preview-count').textContent = `Page ${active + 1} of ${items.length}`;
    get('preview-back').classList.toggle('is-disabled', active === 0);
    get('preview-action').textContent = !last ? 'Next' : form.elements.permission.value === 'notifications' ? 'Enable notifications' : 'Finish';
    rows().forEach((row, index) => row.classList.toggle('is-previewing', index === active));
  }

  function pages(items) {
    list.innerHTML = items.map((page, index) => `<fieldset class="mobile-onboarding-page">
      <legend class="ch-visually-hidden">Page ${index + 1}</legend>
      <div class="mobile-onboarding-page-head"><span class="mobile-onboarding-page-number" aria-hidden="true">${index + 1}</span>
        <span aria-hidden="true">Page ${index + 1}</span>
        <button class="button icon-button ch-row-remove" type="button" data-mobile-remove="${index}" aria-label="Remove page ${index + 1}" title="Remove page"><svg class="ch-icon" aria-hidden="true"><use href="#ch-icon-trash"/></svg></button></div>
      <label>Title<input maxlength="80" required value="${escapeHTML(page.title)}"></label>
      <label>Description<textarea rows="2" maxlength="400" required>${escapeHTML(page.body)}</textarea></label>
    </fieldset>`).join('');
    actions();
    preview();
  }

  function render(value) {
    record = value;
    dirty = false;
    form.elements.permission.value = record.draft.permission;
    const empty = { title: '', body: '' };
    pages(record.draft.pages.length ? record.draft.pages : [empty, empty]);
    form.hidden = false;
    status.textContent = record.publishedAt ? 'Published to the native app.' : record.revision ? 'Saved as a draft.' : '';
    status.dataset.state = record.publishedAt ? 'active' : 'draft';
  }

  async function send(segment, body) {
    const target = scope;
    if (!target || working) return;
    working = true;
    feedback();
    actions();
    try {
      const result = await api(endpoint(target) + segment, 'PUT', { ...body, revision: record.revision });
      if (current(target)) render(result);
    } catch (failure) {
      if (current(target)) feedback(failure.message);
    } finally { working = false; if (current(target)) actions(); }
  }

  form.addEventListener('input', () => { dirty = true; actions(); preview(); });
  list.addEventListener('focusin', event => {
    const row = event.target.closest('fieldset');
    if (!row || rows().indexOf(row) === active) return;
    active = rows().indexOf(row);
    preview();
  });
  get('add').addEventListener('click', () => {
    dirty = true;
    pages([...values(), { title: '', body: '' }]);
    rows().at(-1).querySelector('input').focus();
  });
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-mobile-remove]');
    if (!button || rows().length <= 2) return;
    const index = Number(button.dataset.mobileRemove);
    dirty = true;
    pages(values().filter((_, i) => i !== index));
    rows()[Math.min(index, rows().length - 1)].querySelector('input').focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!record) return;
    void send('', { pages: values(), permission: form.elements.permission.value });
  });
  get('publish').addEventListener('click', () => void send('/publish', { live: true }));
  get('unpublish').addEventListener('click', () => void send('/publish', { live: false }));
  dialog.addEventListener('close', () => { if (!dialog.open) scope = null; });

  return {
    async open() {
      const target = workspace();
      if (target?.role !== 'owner' || dialog.open) return;
      scope = target;
      record = null;
      working = false;
      active = 0;
      form.hidden = true;
      feedback();
      status.textContent = 'Loading mobile onboarding…';
      delete status.dataset.state;
      showSettingsEditor(dialog);
      try {
        const data = await api(endpoint(target));
        if (current(target)) render(data);
      } catch (failure) {
        if (current(target)) { status.textContent = ''; feedback(failure.message); }
      }
    },
    close() { if (dialog.open) dialog.close(); },
  };
}
