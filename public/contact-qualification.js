import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);

export function initQualification({ api, escape, notice, onChange }) {
  const settings = $('#qualification-settings-dialog');
  const settingsForm = $('#qualification-settings-form');
  const editor = $('#qualify-lead-dialog');
  const editorForm = $('#qualify-lead-form');
  let workspace;
  let contactId;
  let request = 0;
  let originals;

  const base = () => '/api/workspaces/' + workspace.id;
  const path = () => base() + '/contacts/' + contactId + '/qualification';
  function errorAt(selector, message = '') {
    $(selector).textContent = message;
    $(selector).hidden = !message;
  }

  function card(profile) {
    const lead = profile.metadata.role === 'Lead';
    const company = profile.qualificationCompany;
    if (!lead && !company) return '';
    const accounts = [...new Set([profile.store, ...(profile.metadata.companies || [])].filter(Boolean))];
    return `<section class="contact-card"><div class="contact-section-heading"><h3>Lead qualification</h3>
      ${lead ? `<button type="button" class="button contact-edit-button" data-qualify-lead="${profile.id}">Qualify lead</button>` : ''}</div>
      <dl class="contact-fields">
        <div><dt>Qualification company</dt><dd>${company ? escape(company.name || 'Unnamed prospect company') : '—'}</dd></div>
        ${company ? `<div><dt>Qualification ID</dt><dd title="${escape(company.id)}">${escape(company.id)}</dd></div>` : ''}
        ${accounts.length ? `<div><dt>Account companies</dt><dd>${escape(accounts.join(', '))}</dd></div>` : ''}
      </dl></section>`;
  }

  function option(value, label, current) {
    return `<option value="${escape(value)}"${String(value) === String(current) ? ' selected' : ''}>${escape(label)}</option>`;
  }

  function control(field) {
    const value = field.value ?? '';
    if (field.type === 'boolean' || field.type === 'select') {
      const options = field.type === 'boolean' ? [['true', 'Yes'], ['false', 'No']] : field.options.map(choice => [choice, choice]);
      return `<select name="${escape(field.key)}">${option('', 'Not set', value)}${options.map(([item, label]) => option(item, label, value)).join('')}</select>`;
    }
    const type = field.type === 'number' ? 'number' : ['text', 'email', 'url', 'tel', 'date'].includes(field.type) ? field.type : 'text';
    return `<input type="${type}" value="${escape(value)}" name="${escape(field.key)}" placeholder="${field.key === 'name' ? 'Required' : 'Not set'}"${type === 'date' && !value ? ' data-empty' : ''}${field.key === 'name' ? ' required' : ''}${type === 'number' ? ' step="any"' : ''}>`;
  }

  async function edit(id) {
    if (editor.open) return;
    contactId = id;
    const current = ++request;
    const inputs = $('#qualify-lead-fields');
    const submit = $('#save-lead-qualification');
    originals = null;
    inputs.textContent = 'Loading qualification fields…';
    submit.disabled = true;
    errorAt('#qualify-lead-error');
    editor.showModal();
    try {
      const { fields, productCompanies } = await api(path());
      if (current !== request || !editor.open) return;
      $('#qualification-product-companies').textContent = productCompanies.length
        ? 'Account companies: ' + productCompanies.join(', ') : '';
      inputs.innerHTML = fields.map(field => `<label>${escape(field.label)}${control(field)}</label>`).join('') || '<p>No qualification fields are enabled.</p>';
      originals = { values: new Map(new FormData(editorForm)), fields: new Map(fields.map(field => [field.key, field])) };
      submit.disabled = !fields.length;
    } catch (error) {
      if (current === request && editor.open) errorAt('#qualify-lead-error', error.message);
    }
  }

  editorForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#save-lead-qualification');
    const current = request;
    if (button.disabled || !originals) return;
    const values = {};
    for (const [field, value] of new FormData(editorForm)) {
      if (value === originals.values.get(field)) continue;
      const { type } = originals.fields.get(field);
      if (!value.trim()) values[field] = null;
      else if (type === 'boolean') values[field] = value === 'true';
      else values[field] = type === 'number' ? Number(value) : value;
    }
    button.disabled = true;
    try {
      await api(path(), 'PATCH', { values });
      if (current !== request || !editor.open) return;
      editor.close();
      onChange();
      notice('Lead qualification saved');
    } catch (error) {
      if (current === request && editor.open) errorAt('#qualify-lead-error', error.message);
    } finally {
      if (current === request) button.disabled = false;
    }
  });

  document.body.addEventListener('click', event => {
    const button = event.target.closest('[data-qualify-lead]');
    if (button && workspace) edit(Number(button.dataset.qualifyLead));
  });
  editor.addEventListener('close', () => { ++request; });

  $('#open-qualification-settings').addEventListener('click', async () => {
    if (workspace?.role !== 'owner') return;
    const current = ++request;
    const fields = $('#qualification-settings-fields');
    const save = $('#save-qualification-settings');
    fields.textContent = 'Loading qualification fields…';
    save.disabled = true;
    errorAt('#qualification-settings-error');
    showSettingsEditor(settings);
    try {
      const { available, enabled } = await api(base() + '/qualification');
      if (current !== request || !settings.open) return;
      fields.innerHTML = available.map(field => `<label class="check-field">
        <input type="checkbox" name="fields" value="${escape(field.key)}"${enabled.includes(field.key) ? ' checked' : ''}>${escape(field.label)}</label>`).join('');
      save.disabled = false;
    } catch (error) {
      if (current === request && settings.open) errorAt('#qualification-settings-error', error.message);
    }
  });
  settings.addEventListener('close', () => { ++request; });
  settingsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = request;
    const button = $('#save-qualification-settings');
    if (button.disabled) return;
    button.disabled = true;
    try {
      await api(base() + '/qualification', 'PATCH', { fields: new FormData(settingsForm).getAll('fields') });
      if (current !== request || !settings.open) return;
      if (settings.matches(':modal')) settings.close();
      notice('Qualification fields saved');
    } catch (error) {
      if (current === request && settings.open) errorAt('#qualification-settings-error', error.message);
    } finally {
      if (current === request) button.disabled = false;
    }
  });

  return {
    card,
    selectWorkspace(value) {
      workspace = value;
      ++request;
      originals = null;
      for (const dialog of [editor, settings]) if (dialog.open) dialog.close();
      $('#open-qualification-settings').hidden = value?.role !== 'owner';
    },
  };
}
