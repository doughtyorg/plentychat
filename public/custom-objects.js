import { showSettingsEditor } from './workspace-settings.js';
const kindLabels = { text: 'Text', number: 'Number', date: 'Date', checkbox: 'Yes or no' };

export function initCustomObjects({ api, escape, workspace, refresh }) {
  const settings = document.querySelector('#custom-object-settings');
  const typesForm = settings.querySelector('form[data-object-type]');
  const fields = typesForm.querySelector('[data-object-fields]');
  const typeList = settings.querySelector('[data-object-types]');
  const records = document.querySelector('#custom-object-records');
  const recordList = records.querySelector('[data-object-list]');
  const recordForm = records.querySelector('form[data-object-record]');
  const recordType = recordForm.elements.typeId;
  const recordTitle = recordForm.querySelector('[data-object-title]');
  const recordFields = recordForm.querySelector('[data-record-fields]');
  const loadMore = records.querySelector('[data-record-more]');
  let scope = null;
  let contact = null;
  let definitions = [];
  let linked = [];
  let next = null;
  let editing = null;

  const path = (id, section) => '/api/workspaces/' + id + section;
  const scopeMatches = current => current === scope && workspace()?.id === current?.id && current.dialog.open;

  function feedback(dialog, message = '') {
    const error = dialog.querySelector('[data-object-error]');
    error.textContent = message;
    error.hidden = !message;
  }

  function fieldMarkup(field = {}) {
    return `<div class="object-field-definition" data-object-field>
      <label>Field name<input name="label" maxlength="60" required value="${escape(field.label)}"></label>
      <label>Field type<select name="kind">${Object.entries(kindLabels).map(([key, label]) =>
        `<option value="${key}" ${key === field.kind ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label class="object-field-required"><input name="required" type="checkbox" ${field.required ? 'checked' : ''}> Required</label>
      <button type="button" class="button" data-remove-object-field aria-label="Remove field">Remove</button></div>`;
  }

  function showDefinitions() {
    typeList.innerHTML = definitions.length ? `<div class="desk-table-wrap"><table class="desk-table object-type-table">
      <thead><tr><th scope="col">Object type</th><th scope="col">Fields</th></tr></thead>
      <tbody>${definitions.map(type => `<tr><th scope="row">${escape(type.name)}</th><td><ul class="object-field-pills">${
        type.fields.map(field => `<li class="badge">${escape(field.label)}<span>${kindLabels[field.kind] || ''}${field.required ? ' · Required' : ''}</span></li>`).join('')}</ul></td></tr>`).join('')}</tbody>
      </table></div>` : '<div class="desk-empty"><h3>No object types yet</h3><p>Create an object type to define the fields teammates can fill in.</p></div>';
  }

  function rowMarkup(record, edit = false) {
    return `<article class="custom-object-card"><h4>${escape(record.title)}</h4><p>${escape(record.typeName)}</p><dl>${record.fields.filter(field =>
      Object.hasOwn(record.fieldValues, field.key)).map(field => {
      const value = record.fieldValues[field.key];
      return `<div><dt>${escape(field.label)}</dt><dd>${escape(typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value)}</dd></div>`;
    }).join('')}</dl>${edit ? `<button type="button" class="button" data-object-edit="${record.id}" aria-label="Edit ${escape(record.title)}">Edit</button>` : ''}</article>`;
  }

  function drawRecords() {
    recordList.innerHTML = linked.map(record => rowMarkup(record, !contact.archivedAt)).join('') || '<p class="contact-empty">This contact has no linked records.</p>';
    loadMore.hidden = next === null;
  }

  function drawRecordFields() {
    const type = definitions.find(item => item.id === Number(recordType.value));
    recordFields.innerHTML = type?.fields.map(({ key, kind, label, required }) => {
      const values = editing?.fieldValues ?? {};
      const value = Object.hasOwn(values, key) ? values[key] : '';
      const attrs = `name="${key}" data-field-kind="${kind}" ${required ? 'required' : ''}`;
      const control = kind === 'checkbox' ? `<select ${attrs}><option value="">Choose a value</option><option value="yes" ${value === true ? 'selected' : ''}>Yes</option><option value="no" ${value === false ? 'selected' : ''}>No</option></select>` :
        `<input ${attrs} type="${kind}" ${kind === 'number' ? 'step="any"' : kind === 'text' ? 'maxlength="1000"' : ''} value="${escape(value)}">`;
      return `<label>${escape(label)}${control}</label>`;
    }).join('') ?? '';
  }

  function prepareRecord(record = null) {
    editing = record;
    recordForm.reset();
    recordTitle.value = record?.title ?? '';
    recordType.value = record ? String(record.typeId) : '';
    recordType.disabled = Boolean(record);
    recordForm.querySelector('legend').textContent = record ? 'Edit linked record' : 'New linked record';
    recordForm.querySelector('[data-record-cancel]').hidden = !record;
    drawRecordFields();
  }

  async function openSettings() {
    const id = workspace()?.id;
    if (!id || workspace().role !== 'owner' || settings.open) return;
    const current = scope = { id, dialog: settings };
    typesForm.reset();
    fields.innerHTML = fieldMarkup();
    typeList.replaceChildren();
    typesForm.hidden = true;
    feedback(settings);
    showSettingsEditor(settings);
    try {
      const { types } = await api(path(id, '/custom-object-types'));
      if (!scopeMatches(current)) return;
      definitions = types;
      showDefinitions();
      typesForm.hidden = false;
      typesForm.elements.name.focus();
    } catch (error) { if (scopeMatches(current)) feedback(settings, error.message); }
  }

  async function openRecords(contactId) {
    const id = workspace()?.id;
    if (!id || records.open) return;
    const current = scope = { id, dialog: records, contactId };
    contact = null;
    linked = [];
    next = null;
    recordForm.hidden = loadMore.hidden = true;
    recordList.textContent = 'Loading…';
    records.querySelector('h2').textContent = 'Linked records';
    feedback(records);
    records.showModal();
    try {
      const [{ types }, result] = await Promise.all([
        api(path(id, '/custom-object-types')),
        api(path(id, `/contacts/${contactId}/related-records`)),
      ]);
      if (!scopeMatches(current)) return;
      definitions = types;
      ({ contact, records: linked, next } = result);
      records.querySelector('h2').textContent = `Linked records for ${contact.name}`;
      recordType.replaceChildren(new Option('Choose an object type', ''), ...types.map(type => new Option(type.name, type.id)));
      drawRecords();
      prepareRecord();
      recordForm.hidden = contact.archivedAt || definitions.length === 0;
    } catch (error) {
      if (!scopeMatches(current)) return;
      recordList.replaceChildren();
      feedback(records, error.message);
    }
  }

  typesForm.querySelector('[data-add-object-field]').addEventListener('click', () => {
    if (fields.children.length >= 12) return;
    fields.insertAdjacentHTML('beforeend', fieldMarkup());
    fields.lastElementChild.querySelector('input').focus();
  });
  fields.addEventListener('click', event => {
    const button = event.target.closest('[data-remove-object-field]');
    if (button && fields.children.length > 1) button.closest('[data-object-field]').remove();
  });
  typesForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = scope;
    const button = typesForm.querySelector('[type=submit]');
    if (button.disabled) return;
    button.disabled = true;
    const input = { name: typesForm.elements.name.value, fields: [...fields.children].map(field => ({
      label: field.querySelector('[name=label]').value, kind: field.querySelector('[name=kind]').value,
      required: field.querySelector('[name=required]').checked,
    })) };
    feedback(settings);
    try {
      const result = await api(path(current.id, '/custom-object-types'), 'POST', input);
      if (!scopeMatches(current)) return;
      definitions = [...definitions, result].sort((left, right) => left.name.localeCompare(right.name));
      showDefinitions();
      typesForm.reset();
      fields.innerHTML = fieldMarkup();
      typesForm.elements.name.focus();
      refresh();
    } catch (error) { if (scopeMatches(current)) feedback(settings, error.message); }
    finally { button.disabled = false; }
  });

  recordType.addEventListener('change', drawRecordFields);
  recordForm.querySelector('[data-record-cancel]').addEventListener('click', () => prepareRecord());
  recordList.addEventListener('click', event => {
    const button = event.target.closest('[data-object-edit]');
    if (!button) return;
    prepareRecord(linked.find(item => item.id === Number(button.dataset.objectEdit)));
    recordTitle.focus();
  });
  loadMore.addEventListener('click', async () => {
    const current = scope;
    if (next === null || loadMore.disabled) return;
    loadMore.disabled = true;
    try {
      const data = await api(path(current.id, `/contacts/${current.contactId}/related-records?offset=${next}`));
      if (!scopeMatches(current)) return;
      linked.push(...data.records.filter(record => !linked.some(existing => existing.id === record.id)));
      next = data.next;
      drawRecords();
    } catch (error) { if (scopeMatches(current)) feedback(records, error.message); }
    finally { loadMore.disabled = false; }
  });
  recordForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = scope;
    const button = recordForm.querySelector('[type=submit]');
    if (button.disabled) return;
    button.disabled = true;
    feedback(records);
    const selected = editing;
    const section = `/contacts/${current.contactId}/related-records` + (selected ? `/${selected.id}` : '');
    const fieldValues = Object.fromEntries([...recordFields.querySelectorAll('[data-field-kind]')].filter(input => input.value !== '')
      .map(input => [input.name, input.dataset.fieldKind === 'number' ? Number(input.value) :
        input.dataset.fieldKind === 'checkbox' ? input.value === 'yes' : input.value]));
    try {
      const result = await api(path(current.id, section), selected ? 'PATCH' : 'POST', {
        title: recordTitle.value, typeId: Number(recordType.value), fieldValues, revision: selected?.revision,
      });
      if (!scopeMatches(current)) return;
      const index = linked.findIndex(item => item.id === result.id);
      if (index >= 0) linked[index] = result;
      else {
        linked.unshift(result);
        if (next !== null) next++;
      }
      drawRecords();
      prepareRecord();
      refresh();
    } catch (error) { if (scopeMatches(current)) feedback(records, error.message); }
    finally { button.disabled = false; }
  });

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-linked-objects]');
    if (button) void openRecords(Number(button.dataset.linkedObjects));
  });
  return {
    openSettings,
    close() { scope = null; if (settings.open) settings.close(); if (records.open) records.close(); },
    panel(thread) {
      if (!thread.relatedObjects) return '';
      const { records, more } = thread.relatedObjects;
      return `<section class="thread-details"><h3>Linked records</h3>${records.map(record => rowMarkup(record)).join('') ||
        '<p class="contact-empty">This contact has no linked records.</p>'}
        <button type="button" class="button" data-linked-objects="${thread.contactId}">${more ? 'View all linked records' : 'Manage linked records'}</button></section>`;
    },
  };
}
