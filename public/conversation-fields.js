import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);
const typeLabels = { select: 'Dropdown', text: 'Text', number: 'Number', boolean: 'Yes or no', date: 'Date' };

function valueFrom(type, value) {
  if (value === '') return null;
  if (type === 'number') return Number(value);
  if (type === 'boolean') return value === 'true';
  return value.trim();
}

export function initConversationFields({ api, escape, markup, notice, refresh }) {
  const trigger = $('#open-conversation-fields');
  const dialog = $('#conversation-fields-dialog');
  const settingsList = $('#conversation-fields-list');
  const settingsForm = $('#conversation-field-form');
  const settingsError = $('#conversation-fields-error');
  const typePicker = settingsForm.elements.type;
  const choices = settingsForm.elements.options;
  const cancel = $('#cancel-conversation-field-edit');
  const filterId = $('#inbox-field-filter');
  const filterValue = $('#inbox-field-filter-value');
  const filterRow = filterId.closest('label');
  let workspace, fields = [], catalogMarkup, editing, pendingFilter;

  function control(field, value, attributes, empty) {
    const option = (valueOfChoice, label) => `<option value="${escape(valueOfChoice)}" ${String(value) === valueOfChoice ? 'selected' : ''}>${escape(label)}</option>`;
    const blank = `<option value="">${empty}</option>`;
    if (field.type === 'select') return `<select ${attributes}>${blank}${field.options.map(choice => option(choice, choice)).join('')}</select>`;
    if (field.type === 'boolean') return `<select ${attributes}>${blank}${option('true', 'Yes')}${option('false', 'No')}</select>`;
    const extra = { text: 'maxlength="1000"', date: 'min="1000-01-01" max="9999-12-31"', number: 'step="any"' };
    return `<input ${attributes} type="${field.type}" value="${escape(value ?? '')}" ${extra[field.type]}>`;
  }

  function drawFilter(field, value) {
    filterValue.hidden = !field;
    filterValue.innerHTML = field ? `<label><span id="inbox-field-value-label">Value</span>
      ${control(field, value, 'id="inbox-field-value" aria-labelledby="inbox-field-value-label"', 'Any value')}</label>` : '';
  }

  function restoreFilter(criteria = {}) {
    const { fieldId = '', fieldValue } = criteria;
    const target = fields.find(field => String(field.id) === fieldId);
    filterId.value = target ? fieldId : '';
    let value;
    if (target && fieldValue !== undefined) {
      try { value = JSON.parse(fieldValue); } catch { /* Unrecognized filters fall back to any value. */ }
    }
    pendingFilter = !target && fieldId && catalogMarkup === undefined ? { fieldId, fieldValue } : undefined;
    drawFilter(target, value);
  }

  function filterParams() {
    if (!filterId.value && pendingFilter) return pendingFilter;
    const field = fields.find(item => String(item.id) === filterId.value);
    const input = $('#inbox-field-value');
    if (!field || !input?.value || !input.validity.valid) return {};
    const value = valueFrom(field.type, input.value);
    return value === '' ? {} : { fieldId: filterId.value, fieldValue: JSON.stringify(value) };
  }

  function renderCatalog(next) {
    const previous = pendingFilter ?? filterParams();
    fields = next;
    filterRow.hidden = fields.length === 0;
    const options = '<option value="">Any field</option>' + fields.map(field =>
      `<option value="${field.id}">${escape(field.label)}${field.archived ? ' (archived)' : ''}</option>`).join('');
    if (options === catalogMarkup) return;
    const previousId = filterId.value;
    catalogMarkup = options;
    markup(filterId, options);
    if (pendingFilter || previous.fieldId) {
      restoreFilter(previous);
      pendingFilter = undefined;
    } else {
      filterId.value = fields.some(field => String(field.id) === previousId) ? previousId : '';
    }
  }

  function details(thread) {
    const values = thread.conversationFields;
    if (!values?.length) return '';
    return `<section class="thread-details" id="thread-conversation-fields"><h3>Conversation fields</h3>
      ${values.map(field => {
        const inputAttributes = `id="conversation-field-${field.id}" data-conversation-field="${field.id}" data-field-type="${field.type}"`;
        const label = `<label class="detail-label" for="conversation-field-${field.id}">${escape(field.label)}</label>`;
        if (!field.archived) return `<div class="detail-row">${label}${control(field, field.value, inputAttributes, 'Not set')}</div>`;
        const value = field.type === 'boolean' ? field.value ? 'Yes' : 'No' : field.value;
        return `<div class="detail-row"><span class="detail-label">${escape(field.label)} (archived)</span><span>${escape(value)}</span></div>`;
      }).join('')}
    </section>`;
  }

  async function saveValue(threadId, input) {
    const { conversationField, fieldType } = input.dataset;
    if (!input.validity.valid) throw Error(input.validationMessage);
    return api(`/api/workspaces/${workspace.id}/inbox/${threadId}/fields/${conversationField}`, 'PATCH',
      { value: valueFrom(fieldType, input.value) });
  }

  const path = id => `/api/workspaces/${workspace.id}/conversation-fields` + (id ? '/' + id : '');
  function error(message = '') {
    settingsError.textContent = message;
    settingsError.hidden = !message;
  }

  function edit(field) {
    settingsForm.reset();
    editing = field?.id;
    settingsForm.elements.label.value = field?.label ?? '';
    typePicker.value = field?.type ?? 'select';
    typePicker.disabled = Boolean(field);
    choices.disabled = Boolean(field);
    choices.value = field?.options?.join('\n') ?? '';
    choices.closest('label').hidden = typePicker.value !== 'select';
    cancel.hidden = !field;
    settingsForm.querySelector('[type="submit"]').textContent = field ? 'Save field name' : 'Add field';
    $('#conversation-field-form-title').textContent = field ? `Edit ${field.label}` : 'Add a field';
    if (field) settingsForm.elements.label.focus();
  }

  function drawSettings() {
    settingsList.innerHTML = fields.length ? fields.map(field =>
      `<li data-archived="${Boolean(field.archived)}"><span class="conversation-field-main"><strong>${escape(field.label)}</strong>
        <span class="badge" data-field-type="${field.type}">${typeLabels[field.type]}</span>${field.archived ? '<span class="badge yellow">Archived</span>' : ''}
        ${field.type === 'select' && field.options?.length ? `<small>${field.options.length} ${field.options.length === 1 ? 'choice' : 'choices'}</small>` : ''}</span>
        <span>
          <button type="button" class="button small" data-edit-field="${field.id}" aria-label="Edit ${escape(field.label)}">Edit</button>
          <button type="button" class="button small ghost" data-archive-field="${field.id}" aria-label="${field.archived ? 'Restore' : 'Archive'} ${escape(field.label)}">
            ${field.archived ? 'Restore' : 'Archive'}
          </button>
        </span></li>`).join('') : '<li class="conversation-fields-empty">No conversation fields yet. Add one below.</li>';
  }

  async function update(id, input) {
    const scope = workspace?.id;
    const submit = settingsForm.querySelector('[type="submit"]');
    if (!workspace || submit.disabled) return;
    submit.disabled = true;
    error();
    try {
      await api(path(id), id ? 'PATCH' : 'POST', input);
      if (scope !== workspace?.id || !dialog.open) return;
      const response = await api(path());
      if (scope !== workspace?.id || !dialog.open) return;
      renderCatalog(response.fields);
      drawSettings();
      edit();
      notice('Saved conversation field.');
      refresh();
    } catch (cause) {
      if (scope === workspace?.id && dialog.open) error(cause.message);
    } finally { submit.disabled = false; }
  }

  trigger.addEventListener('click', () => {
    error();
    drawSettings();
    edit();
    showSettingsEditor(dialog);
  });
  filterId.addEventListener('change', () => drawFilter(fields.find(field => String(field.id) === filterId.value)));
  typePicker.addEventListener('change', () => { choices.closest('label').hidden = typePicker.value !== 'select'; });
  cancel.addEventListener('click', () => edit());
  settingsList.addEventListener('click', event => {
    const editButton = event.target.closest('[data-edit-field]');
    const archiveButton = event.target.closest('[data-archive-field]');
    if (editButton) edit(fields.find(field => field.id === Number(editButton.dataset.editField)));
    if (archiveButton) {
      const field = fields.find(field => field.id === Number(archiveButton.dataset.archiveField));
      update(field.id, { archived: !field.archived });
    }
  });
  settingsForm.addEventListener('submit', event => {
    event.preventDefault();
    const label = settingsForm.elements.label.value;
    const type = typePicker.value;
    const options = choices.value.split('\n').map(choice => choice.trim()).filter(Boolean);
    update(editing, editing ? { label } : { label, type, options });
  });

  return {
    details, saveValue, renderCatalog, filterParams, restoreFilter,
    selectWorkspace(next) {
      if (workspace?.id !== next?.id) {
        if (dialog.open) dialog.close();
        fields = [];
        catalogMarkup = pendingFilter = undefined;
        filterId.value = '';
        filterRow.hidden = true;
        drawFilter();
      }
      workspace = next;
      trigger.hidden = workspace?.role !== 'owner';
    },
  };
}
