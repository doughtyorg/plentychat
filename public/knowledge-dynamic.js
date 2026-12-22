import { showSettingsEditor } from './workspace-settings.js';
export function initKnowledgeDynamic({ api, escape, notice, getWorkspace, getCenters, canPublish, currentEditor, onSave }) {
  const dialog = document.querySelector('#kb-dynamic-content-dialog');
  const form = document.querySelector('#kb-dynamic-content-form');
  const feedback = document.querySelector('#kb-dynamic-content-error');
  const list = document.querySelector('#kb-dynamic-content-values');
  const overrides = document.querySelector('#kb-dynamic-content-overrides');
  const create = document.querySelector('#kb-new-dynamic-value');
  const edit = document.querySelector('#kb-insert-dynamic');
  let generation = 0;
  let values = [];
  let selected;
  let inserting = false;

  function error(message = '') { feedback.textContent = message; feedback.hidden = !message; }
  const path = () => '/api/workspaces/' + getWorkspace().id + '/knowledge/dynamic-content';
  function paint() {
    list.innerHTML = values.map(({ label, key, value }) =>
      `<li><button type="button" class="kb-dynamic-row" data-dynamic-key="${escape(key)}"${!inserting && !canPublish() ? ' disabled' : ''}>
        <span class="kb-dynamic-copy"><strong>${escape(label)}</strong><code>${escape(key)}</code></span>
        <span class="kb-dynamic-value">${escape(value)}</span>${inserting ? '<svg class="kb-svg" aria-hidden="true"><use href="#kb-i-plus"></use></svg>' :
          '<span class="icon i-right" aria-hidden="true"></span>'}</button></li>`).join('') ||
      '<li class="list-empty">No dynamic content yet.</li>';
  }

  function addOverride(rule = {}) {
    const row = document.createElement('fieldset');
    row.className = 'kb-dynamic-override';
    const centers = getCenters().map(center =>
      `<option value="${center.id}"${center.id === rule.centerId ? ' selected' : ''}>${escape(center.name)}</option>`).join('');
    row.innerHTML = `<label>Help Center<select data-dynamic-center><option value="">Any center</option>${centers}</select></label>
      <label>Language<input data-dynamic-locale value="${escape(rule.locale ?? '')}" maxlength="20" placeholder="Any language"></label>
      <label>Value<textarea data-dynamic-value maxlength="1000" rows="2" required>${escape(rule.value ?? '')}</textarea></label>
      <button type="button" class="button" data-remove-dynamic-override>Remove override</button>`;
    overrides.append(row);
  }

  function configure(value) {
    selected = value;
    form.reset();
    form.elements.key.value = value?.key ?? '';
    form.elements.key.readOnly = Boolean(value);
    form.elements.label.value = value?.label ?? '';
    form.elements.value.value = value?.value ?? '';
    overrides.replaceChildren();
    for (const rule of value?.overrides ?? []) addOverride(rule);
    form.hidden = false;
    (value ? form.elements.label : form.elements.key).focus();
  }

  async function show(forInsertion) {
    if (!getWorkspace() || dialog.open) return;
    const request = ++generation;
    inserting = forInsertion;
    selected = undefined;
    form.hidden = true;
    error();
    create.hidden = inserting || !canPublish();
    list.innerHTML = '<li>Loading dynamic content…</li>';
    document.querySelector('#kb-dynamic-content-title').textContent = inserting ? 'Insert dynamic content' : 'Dynamic content';
    showSettingsEditor(dialog);
    try {
      const latest = await api(path());
      if (request !== generation || !dialog.open) return;
      values = latest.values;
      paint();
    } catch (failure) { if (request === generation) error(failure.message); }
  }

  document.querySelector('#kb-open-dynamic-content').addEventListener('click', () => show(false));
  edit.addEventListener('click', () => show(true));
  create.addEventListener('click', () => configure(null));
  document.querySelector('#kb-add-dynamic-override').addEventListener('click', () => addOverride());
  overrides.addEventListener('click', event => {
    event.target.closest('[data-remove-dynamic-override]')?.closest('fieldset').remove();
  });
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-dynamic-key]');
    const item = button && values.find(value => value.key === button.dataset.dynamicKey);
    if (!item) return;
    if (inserting) {
      dialog.close();
      currentEditor()?.insertDynamic(item.key);
    } else if (canPublish()) configure(item);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const request = generation;
    const submit = event.submitter;
    submit.disabled = true;
    error();
    try {
      const saved = await api(path() + (selected ? '/' + selected.key : ''), selected ? 'PATCH' : 'POST', {
        key: form.elements.key.value, label: form.elements.label.value, value: form.elements.value.value, revision: selected?.revision,
        overrides: [...overrides.children].map(row => ({
          centerId: Number(row.querySelector('[data-dynamic-center]').value) || null,
          locale: row.querySelector('[data-dynamic-locale]').value.trim() || null,
          value: row.querySelector('[data-dynamic-value]').value,
        })),
      });
      if (request !== generation || !dialog.open) return;
      values = [...values.filter(item => item.key !== saved.key), saved].sort((a, b) => a.label.localeCompare(b.label));
      paint();
      form.hidden = true;
      onSave();
      notice('Dynamic content saved.');
    } catch (failure) { if (request === generation) error(failure.message); }
    finally { submit.disabled = false; }
  });

  return { close() { generation++; if (dialog.open) dialog.close(); } };
}
