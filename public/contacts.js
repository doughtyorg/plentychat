import { showSettingsEditor } from './workspace-settings.js';
import { contactGroups, coreContactFields, peopleIcon } from './contact-fields.js';
import { initQualification } from './contact-qualification.js';

const $ = selector => document.querySelector(selector);
const attributeTypes = { text: 'Text', number: 'Number', date: 'Date', boolean: 'Yes / no', select: 'Dropdown' };
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const calendarDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const editable = field => !['readonly', 'timestamp'].includes(field.type);

function ago(value) {
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return '';
  const minutes = Math.round((stamp - Date.now()) / 60000);
  if (Math.abs(minutes) < 60) return relativeTime.format(minutes, 'minute');
  if (Math.abs(minutes) < 1440) return relativeTime.format(Math.round(minutes / 60), 'hour');
  if (Math.abs(minutes) < 43200) return relativeTime.format(Math.round(minutes / 1440), 'day');
  return shortDate.format(new Date(stamp));
}

function errorText(selector, text = '') {
  const status = $(selector);
  status.textContent = text;
  status.hidden = !text;
}

function localDateTime(value) {
  if (!value) return '';
  const stamp = new Date(value);
  return new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function initContacts({ api, escape, avatar, icon, members, onChange, notice, recentEvents }) {
  const qualification = initQualification({ api, escape, notice, onChange });
  const editor = $('#contact-editor');
  const editorFields = $('#contact-editor-fields');
  const contactForm = $('#contact-form');
  const manager = $('#attributes-manager');
  const attributeForm = $('#attribute-form');
  const noteDialog = $('#contact-note-dialog');
  const noteForm = $('#contact-note-form');
  const deleteNoteDialog = $('#delete-contact-note-dialog');
  const deleteNoteForm = $('#delete-contact-note-form');
  const mergeDialog = $('#contact-merge-dialog');
  const mergeConfirm = $('#confirm-contact-merge');
  const eraseDialog = $('#contact-erase-dialog');
  const eraseForm = $('#contact-erase-form');
  let workspace;
  let userId;
  let definitions = [];
  let editingContact;
  let editingAttribute;
  let editingNoteContact;
  let deletedNoteTarget;
  let profileRequest = 0;
  let originalFields;
  let controls = new Map();
  let changingAttribute = false;
  let mergeReview;
  let mergeVersion = 0;
  let eraseRevision;
  let eraseVersion = 0;

  const contactsPath = () => `/api/workspaces/${workspace.id}/contacts`;
  const attributesPath = () => `/api/workspaces/${workspace.id}/contact-attributes`;
  const tone = profile => `tone-${Number(profile.color)}`;

  function display(field, value, profile) {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length)) return '—';
    if (field.type === 'boolean') return value ? 'Yes' : 'No';
    if (field.type === 'date') return calendarDate.format(new Date(`${value}T00:00:00Z`));
    if (['timestamp', 'datetime'].includes(field.type)) return dateTime.format(new Date(value));
    if (field.type === 'member') return escape(profile.observed.ownerName || '—');
    if (field.type === 'url') return `<a href="${escape(value)}" rel="noreferrer" target="_blank">${escape(value)}</a>`;
    if (field.key === 'email') return `<a href="mailto:${encodeURIComponent(value).replace('%40', '@')}">${escape(value)}</a><button class="copy-email" type="button" aria-label="Copy email" title="Copy email">${icon('copy')}</button>`;
    return escape(Array.isArray(value) ? value.join(', ') : value);
  }

  function valuesList(fields, read, profile) {
    return `<dl class="contact-fields">${fields.map(field =>
      `<div><dt>${escape(field.label)}</dt><dd>${display(field, read(field), profile)}</dd></div>`).join('')}</dl>`;
  }

  function noteList(profile) {
    return profile.notes.length ? `<ul class="contact-notes">${profile.notes.map(note => `
      <li class="contact-note"><div class="contact-note-meta"><strong>${escape(note.authorName)}</strong><time datetime="${escape(note.createdAt)}">${dateTime.format(new Date(note.createdAt))}</time>
        ${workspace?.role === 'owner' || note.authorId === userId
          ? `<button class="button icon-button contact-note-delete" type="button" data-delete-contact-note="${note.id}" data-note-contact="${profile.id}" aria-label="Delete note" title="Delete note">${icon('close')}</button>` : ''}</div>
        <p>${escape(note.body)}</p></li>`).join('')}</ul>`
      : '<p class="contact-empty">No notes yet.</p>';
  }

  function typeBadge(role) {
    return role ? `<span class="contact-type" data-type="${escape(String(role).toLowerCase())}">${escape(role)}</span>` : '';
  }

  function tagPills(profile) {
    const tags = Array.isArray(profile.metadata?.tags) ? profile.metadata.tags : [];
    return tags.length ? `<ul class="contact-tag-pills" aria-label="Tags">${tags.map(tag => `<li class="badge">${escape(tag)}</li>`).join('')}</ul>` : '';
  }

  function panel(profile, possibleDuplicates = []) {
    if (!profile) return '';
    const read = field => Object.hasOwn(profile.observed, field.key) ? profile.observed[field.key]
      : profile[field.key] ?? profile.metadata[field.key];
    const summaryFields = [...coreContactFields.filter(field => ['email', 'phone', 'externalId'].includes(field.key)),
      { key: 'customerSince', label: 'Contact created', type: 'timestamp' }];
    return `
      <section class="contact-card">
        <div class="contact-section-heading"><h3>User details</h3><button class="button contact-edit-button" type="button" data-edit-contact="${profile.id}">Edit</button></div>
        <div class="contact-summary">${avatar(profile.name, tone(profile), profile.avatarUrl || profile.metadata?.avatarUrl)}<div><strong>${escape(profile.name)}</strong>${typeBadge(profile.metadata?.role)}${profile.store ? `<p>${escape(profile.store)}</p>` : ''}</div></div>
        ${tagPills(profile)}
        ${valuesList(summaryFields, read, profile)}
        ${portalButton(profile)}
        ${possibleDuplicates.length ? `<details class="contact-duplicates"><summary>Potential duplicate contact</summary>
          <ul>${possibleDuplicates.map(candidate =>
            `<li><button class="button contact-edit-button" type="button" data-edit-contact="${candidate.id}" aria-label="Open profile for ${escape(candidate.name)}">${escape(candidate.name)}</button>
              <span>${candidate.matched.map(field => field === 'email' ? 'Email' : 'Phone').join(' and ')} match</span>
              ${workspace?.role === 'owner' ? `<button class="button contact-edit-button" type="button"
                data-preview-contact-merge="${candidate.id}" data-merge-contact="${profile.id}">Preview merge</button>` : ''}</li>`).join('')}</ul>
        </details>` : ''}
        <details class="contact-more" data-profile-section="standard"><summary>All standard details</summary>
          ${contactGroups.map(group => `<div class="contact-field-group"><h4>${group.title}</h4>${valuesList(group.fields, read, profile)}</div>`).join('')}
        </details>
      </section>
      <section class="contact-card">
        <div class="contact-section-heading"><h3>Custom attributes</h3><button class="button contact-edit-button" type="button" data-manage-attributes>${workspace?.role === 'owner' ? 'Manage' : 'View'}</button></div>
        ${profile.attributes.length ? valuesList(profile.attributes, field => field.value, profile) : '<p class="contact-empty">No custom attributes yet.</p>'}
      </section>
      ${qualification.card(profile)}
      <section class="contact-card">${recentEvents(profile)}</section>
      <section class="contact-card">
        <div class="contact-section-heading"><h3>User notes</h3><button class="button contact-edit-button" type="button" data-add-contact-note="${profile.id}">Add note</button></div>
        ${noteList(profile)}
      </section>`;
  }

  function portalButton(profile) {
    return workspace?.role === 'owner' && profile.externalId && !profile.archivedAt
      ? `<button type="button" class="button" data-contact-portal="${profile.id}">Customer portal access</button>` : '';
  }

  function inputField(field, value, group) {
    const key = field.key ?? field.id;
    const name = `${group}:${key}`;
    controls.set(name, field);
    const type = field.type;
    const option = (label, key, selected) => `<option value="${escape(key)}" ${String(selected) === String(key) ? 'selected' : ''}>${escape(label)}</option>`;
    let control;
    if (type === 'boolean') {
      control = `<select name="${name}">${option('Not set', '', value)}${option('Yes', true, value)}${option('No', false, value)}</select>`;
    } else if (type === 'select' || type === 'member') {
      const options = type === 'member' ? members().map(member => [member.name, member.id])
        : field.options.map(choice => [choice, choice]);
      control = `<select name="${name}">${option('Not set', '', value)}${options.map(([label, key]) => option(label, key, value)).join('')}</select>`;
    } else if (type === 'list') {
      control = `<textarea name="${name}" rows="2" maxlength="12040" placeholder="One value per line">${escape(value?.join('\n'))}</textarea>`;
    } else {
      const inputType = { count: 'number', datetime: 'datetime-local' }[type] || type;
      const valueString = type === 'datetime' ? localDateTime(value) : value;
      const max = { name: 80, email: 254, phone: 64, store: 180, externalId: 180 }[key] ??
        ({ text: 1000, tel: 64, url: 2048 }[type] || null);
      control = `<input name="${name}" type="${inputType}" value="${escape(valueString)}" placeholder="${key === 'name' ? 'Required' : 'Not set'}"${type === 'datetime' && !valueString ? ' data-empty' : ''}${max ? ` maxlength="${max}"` : ''}${type === 'number' ? ' step="any"' : ''}${type === 'count' ? ' min="0" step="1"' : ''}${key === 'name' ? ' required' : ''}>`;
    }
    return `<label>${escape(field.label)}${control}</label>`;
  }

  function renderNotesInEditor(profile) {
    const details = $('#profile-note-list');
    if (details && profile.id === editingContact) details.innerHTML = noteList(profile);
  }

  async function openProfile(id) {
    const scope = workspace;
    if (!scope) return;
    const request = ++profileRequest;
    try {
      const record = id === undefined
        ? { attributes: (await api(attributesPath())).attributes.filter(field => !field.archived), metadata: {} }
        : await api(`${contactsPath()}/${id}`);
      if (scope !== workspace || request !== profileRequest) return;
      editingContact = id;
      controls = new Map();
      $('#contact-editor-title').textContent = id === undefined ? 'New contact' : `Edit ${record.name}`;
      const seen = record.observed?.lastSeenAt;
      const facts = id === undefined ? [] : [['Last seen', seen ? ago(seen) : '—'],
        ['First seen', record.observed?.firstSeenAt ? ago(record.observed.firstSeenAt) : '—'],
        ['Created', record.customerSince ? shortDate.format(new Date(record.customerSince)) : '—']];
      editorFields.innerHTML = `
        ${id === undefined ? '' : `<header class="contact-profile-head">
          ${avatar(record.name, tone(record), record.avatarUrl || record.metadata?.avatarUrl)}
          <div class="contact-profile-identity">
            <p class="contact-profile-name"><strong>${escape(record.name)}</strong>${typeBadge(record.metadata?.role)}${record.archivedAt ? '<span class="badge">Archived</span>' : ''}</p>
            <p class="contact-profile-meta">${[record.email, record.store].filter(Boolean).map(escape).join(' · ') || 'No email address'}</p>
            ${tagPills(record)}
          </div>
        </header>
        <dl class="contact-profile-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>`}
        <fieldset class="desk-editor-section"><legend>Contact details</legend>
          <div class="contact-input-grid desk-attribute-rows">${coreContactFields.map(field => inputField(field, record[field.key], 'details')).join('')}</div>
        </fieldset>
        ${record.attributes.length ? `<details class="contact-form-section" open><summary>Custom attributes</summary><div class="contact-input-grid desk-attribute-rows">
          ${record.attributes.map(field => inputField(field, field.value, 'attributes')).join('')}</div></details>` : ''}
        ${contactGroups.map(group => `<details class="contact-form-section"><summary>${group.title}</summary><div class="contact-input-grid desk-attribute-rows">
          ${group.fields.filter(editable).map(field => inputField(field, record.metadata[field.key], 'metadata')).join('')}</div></details>`).join('')}
        ${id === undefined ? '' : `<details class="contact-form-section"><summary>Recent events</summary>
          <div class="profile-events">${recentEvents(record)}</div></details>
        <details class="contact-form-section" open><summary>User notes</summary>
          <div id="profile-note-list">${noteList(record)}</div><button class="button small" type="button" data-add-contact-note="${id}">Add note</button></details>
        ${portalButton(record) || scope.role === 'owner' ? `<div class="contact-profile-actions">${portalButton(record)}${scope.role === 'owner'
          ? `<button class="button danger-button" type="button" data-delete-contact-record="${id}">Delete contact…</button>` : ''}</div>` : ''}`}`;
      originalFields = new Map(new FormData(contactForm));
      errorText('#contact-editor-error');
      if (!editor.open) editor.showModal();
      contactForm.elements.namedItem('details:name').focus();
    } catch (error) { if (scope === workspace && request === profileRequest) notice(error.message); }
  }

  const portalDialog = $('#contact-portal-dialog');
  const portalForm = $('#contact-portal-form');
  let portalContact;
  let portalRequest = 0;
  async function openPortalAccess(button) {
    const id = Number(button.dataset.contactPortal);
    const owner = workspace;
    const request = ++portalRequest;
    button.disabled = true;
    try {
      const { contact, companies, membership } = await api(`${contactsPath()}/${id}/portal-access`);
      if (workspace !== owner || request !== portalRequest) return;
      portalContact = id;
      $('#portal-access-contact').textContent = contact.name;
      portalForm.elements.company.replaceChildren(new Option('No portal access', ''), ...companies.map(company => new Option(company.name, company.id)));
      portalForm.elements.company.value = membership?.companyId ?? '';
      portalForm.elements.visibility.value = membership?.visibility ?? 'own';
      portalForm.elements.visibility.disabled = !portalForm.elements.company.value;
      errorText('#contact-portal-error');
      if (!portalDialog.open) portalDialog.showModal();
      portalForm.elements.company.focus();
    } catch (error) { if (workspace === owner && request === portalRequest) notice(error.message); }
    finally { button.disabled = false; }
  }
  portalForm.elements.company.addEventListener('change', () => { portalForm.elements.visibility.disabled = !portalForm.elements.company.value; });
  portalForm.addEventListener('submit', async event => {
    event.preventDefault();
    const workspaceBefore = workspace;
    const id = portalContact;
    const request = portalRequest;
    const submit = portalForm.querySelector('[type=submit]');
    if (!id || submit.disabled) return;
    submit.disabled = true;
    errorText('#contact-portal-error');
    try {
      const companyId = Number(portalForm.elements.company.value) || null;
      await api(`${contactsPath()}/${id}/portal-access`, 'PATCH', { companyId, visibility: portalForm.elements.visibility.value });
      if (workspace === workspaceBefore && request === portalRequest) { portalDialog.close(); notice('Customer portal access saved.'); }
    } catch (error) { if (workspace === workspaceBefore && request === portalRequest) errorText('#contact-portal-error', error.message); }
    finally { submit.disabled = false; }
  });

  async function previewMerge(button) {
    const version = ++mergeVersion;
    const scope = workspace;
    button.disabled = true;
    try {
      const preview = await api(contactsPath() + '/merge-preview', 'POST', {
        firstId: Number(button.dataset.mergeContact), secondId: Number(button.dataset.previewContactMerge),
      });
      if (scope !== workspace || version !== mergeVersion) return;
      mergeReview = preview;
      const { source, target, conflicts, conversations, notes, events, tickets, records = 0 } = preview;
      const showValue = value => escape(Array.isArray(value) ? value.join(', ') : value);
      $('#contact-merge-review').innerHTML = `
        <dl class="contact-fields">
          <div><dt>Merge from</dt><dd>${escape(source.name)} <small>${escape(source.email)}</small></dd></div>
          <div><dt>Keep</dt><dd>${escape(target.name)} <small>${escape(target.email)}</small></dd></div>
          <div><dt>Transfer</dt><dd>${conversations.length} conversations, ${notes} notes, ${events} events, ${tickets} tickets${records ? `, ${records} linked records` : ''}</dd></div>
        </dl>
        ${conversations.length ? `<ul>${conversations.map(thread => `<li>${escape(thread.subject)}</li>`).join('')}</ul>` : ''}
        ${conflicts.length ? `<h3>Values kept from ${escape(target.name)}</h3><dl class="contact-fields">
          ${conflicts.map(entry => `<div><dt>${escape(entry.label)}</dt><dd>${showValue(entry.to)} <small>replaces ${showValue(entry.from)}</small></dd></div>`).join('')}</dl>` : ''}
        <p>The merged lead’s guest session ends. The surviving user keeps access to the transferred conversations.</p>`;
      errorText('#contact-merge-error');
      mergeDialog.showModal();
      mergeDialog.querySelector('button[type="submit"]').focus();
    } catch (error) { if (scope === workspace && version === mergeVersion) notice(error.message); }
    finally { button.disabled = false; }
  }

  mergeConfirm.addEventListener('click', async () => {
    if (!mergeReview || mergeConfirm.disabled) return;
    const scope = workspace;
    const version = mergeVersion;
    const { source, target, revision } = mergeReview;
    mergeConfirm.disabled = true;
    try {
      await api(contactsPath() + '/merge', 'POST', { sourceId: source.id, targetId: target.id, revision });
      if (scope !== workspace) return;
      if (mergeVersion === version) mergeDialog.close();
      notice('Merged into ' + target.name + '.');
      onChange();
    } catch (error) {
      if (scope === workspace && mergeVersion === version) errorText('#contact-merge-error', error.message);
    } finally { mergeConfirm.disabled = false; }
  });

  async function reviewErase(button) {
    const scope = workspace;
    const version = ++eraseVersion;
    const id = Number(button.dataset.deleteContactRecord);
    button.disabled = true;
    try {
      const record = await api(contactsPath() + '/' + id + '/erase');
      if (scope !== workspace || version !== eraseVersion) return;
      eraseRevision = record;
      const fields = [['Contact', record.name], ['Contact ID', record.id], ['Email', record.email],
        ['User ID', record.externalId], ['Conversations', record.conversations], ['Tickets', record.tickets], ['Linked records', record.records]];
      $('#contact-erase-review').innerHTML = fields.map(([label, value]) =>
        `<div><dt>${label}</dt><dd>${escape(value ?? '—')}</dd></div>`).join('');
      eraseForm.reset();
      errorText('#contact-erase-error');
      eraseDialog.showModal();
      eraseForm.elements.confirmation.focus();
    } catch (error) { if (scope === workspace && version === eraseVersion) notice(error.message); }
    finally { button.disabled = false; }
  }

  $('#cancel-contact-erase').addEventListener('click', () => eraseDialog.close());
  eraseForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!eraseRevision) return;
    const scope = workspace;
    const version = eraseVersion;
    const { id, revision } = eraseRevision;
    const button = eraseForm.querySelector('[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      await api(contactsPath() + '/' + id + '/erase', 'POST', { revision, confirmation: eraseForm.elements.confirmation.value.trim() });
      if (scope !== workspace || version !== eraseVersion) return;
      eraseDialog.close();
      if (editingContact === id && editor.open) editor.close();
      onChange();
      notice('Contact permanently deleted.');
    } catch (error) { if (scope === workspace && version === eraseVersion) errorText('#contact-erase-error', error.message); }
    finally { button.disabled = false; }
  });

  function typed(type, raw) {
    const value = raw.trim();
    if (!value) return null;
    if (type === 'boolean') return value === 'true';
    if (['number', 'count', 'member'].includes(type)) return Number(value);
    if (type === 'datetime') return new Date(value).toISOString();
    if (type === 'list') return value.split(/\r?\n/).map(item => item.trim()).filter(Boolean);
    return value;
  }

  async function saveContact(event) {
    event.preventDefault();
    const scope = workspace;
    const id = editingContact;
    const button = $('#save-contact');
    const payload = { details: {}, metadata: {}, attributes: {} };
    button.disabled = true;
    errorText('#contact-editor-error');
    try {
      for (const [name, value] of new FormData(contactForm)) {
        if (originalFields.get(name) === value) continue;
        const [group, key] = name.split(':');
        payload[group][key] = typed(controls.get(name).type, value);
      }
      if (id === undefined) await api(contactsPath(), 'POST', payload);
      else await api(`${contactsPath()}/${id}`, 'PATCH', payload);
      if (scope !== workspace) return;
      editor.close();
      onChange();
      notice(id === undefined ? 'Contact added' : 'Contact updated');
    } catch (error) { if (scope === workspace) errorText('#contact-editor-error', error.message); }
    finally { button.disabled = false; }
  }

  function renderAttributes() {
    const list = $('#attribute-list');
    const owner = workspace.role === 'owner';
    list.innerHTML = definitions.length ? `<div class="desk-table-wrap"><table class="desk-table attribute-table">
      <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">API ID</th><th scope="col">Status</th>${owner ? '<th scope="col"><span class="visually-hidden">Actions</span></th>' : ''}</tr></thead>
      <tbody>${definitions.map(definition => `<tr${definition.archived ? ' class="is-archived"' : ''}>
        <th scope="row">${escape(definition.label)}</th>
        <td><span class="badge attribute-type">${attributeTypes[definition.type]}</span></td>
        <td><code class="attribute-api-id">${definition.id}</code></td>
        <td>${definition.archived ? '<span class="badge">Archived</span>' : '<span class="badge badge-dot green">Active</span>'}</td>
        ${owner ? `<td class="attribute-row-actions">
          <button type="button" class="button small ghost" data-rename-attribute="${definition.id}">Rename</button>
          <button type="button" class="button small ghost" data-toggle-attribute="${definition.id}">${definition.archived ? 'Restore' : 'Archive'}</button></td>` : ''}
      </tr>`).join('')}</tbody></table></div>`
      : `<div class="desk-empty"><span class="desk-empty-icon">${peopleIcon('list')}</span><h3>No custom attributes yet</h3>
        <p>Custom attributes add your own fields, like plan or renewal date, to every contact profile.</p></div>`;
  }

  async function reloadAttributes() {
    const scope = workspace;
    const result = await api(attributesPath());
    if (scope !== workspace) return;
    definitions = result.attributes;
    renderAttributes();
  }

  function toggleOptions() {
    const visible = !editingAttribute && attributeForm.elements.type.value === 'select';
    $('#attribute-options-label').hidden = !visible;
    attributeForm.elements.options.required = visible;
  }

  function editAttribute(definition = null) {
    editingAttribute = definition;
    attributeForm.reset();
    if (definition) attributeForm.elements.label.value = definition.label;
    $('#attribute-type-label').hidden = Boolean(definition);
    $('#attribute-rename-hint').hidden = !definition;
    $('#attribute-form-title').textContent = definition ? 'Rename attribute' : 'Add an attribute';
    $('#save-attribute').textContent = definition ? 'Save name' : 'Add attribute';
    $('#cancel-attribute-rename').hidden = !definition;
    toggleOptions();
  }

  async function openAttributes() {
    if (!workspace || manager.open) return;
    const scope = workspace;
    errorText('#attributes-error');
    editAttribute();
    $('#attribute-list').textContent = 'Loading attributes…';
    attributeForm.hidden = scope.role !== 'owner';
    showSettingsEditor(manager);
    try { await reloadAttributes(); }
    catch (error) { if (scope === workspace) errorText('#attributes-error', error.message); }
  }

  async function updateAttribute(button, id, changes) {
    if (changingAttribute) return;
    const scope = workspace;
    changingAttribute = true;
    button.disabled = true;
    errorText('#attributes-error');
    try {
      if (id === undefined) await api(attributesPath(), 'POST', changes);
      else await api(`${attributesPath()}/${id}`, 'PATCH', changes);
      if (workspace !== scope) return;
      editAttribute();
      onChange();
      await reloadAttributes();
    } catch (error) { if (scope === workspace) errorText('#attributes-error', error.message); }
    finally { changingAttribute = false; button.disabled = false; }
  }

  function openNote(id) {
    editingNoteContact = id;
    noteForm.reset();
    errorText('#contact-note-error');
    noteDialog.showModal();
    noteForm.elements.body.focus();
  }

  async function saveNote(event) {
    event.preventDefault();
    const scope = workspace;
    const button = $('#save-contact-note');
    const id = editingNoteContact;
    button.disabled = true;
    errorText('#contact-note-error');
    try {
      const profile = await api(`${contactsPath()}/${id}/notes`, 'POST', { body: noteForm.elements.body.value });
      if (workspace !== scope) return;
      noteDialog.close();
      renderNotesInEditor(profile);
      onChange();
      notice('User note added');
    } catch (error) { if (workspace === scope) errorText('#contact-note-error', error.message); }
    finally { button.disabled = false; }
  }

  function openDeleteNote(button) {
    deletedNoteTarget = { contactId: Number(button.dataset.noteContact), noteId: Number(button.dataset.deleteContactNote) };
    errorText('#delete-contact-note-error');
    deleteNoteDialog.showModal();
  }

  async function confirmDeleteNote(event) {
    event.preventDefault();
    const scope = workspace;
    const target = deletedNoteTarget;
    const button = $('#delete-contact-note');
    if (!target || button.disabled) return;
    button.disabled = true;
    errorText('#delete-contact-note-error');
    try {
      const profile = await api(`${contactsPath()}/${target.contactId}/notes/${target.noteId}`, 'DELETE');
      if (workspace !== scope) return;
      if (deletedNoteTarget === target) deleteNoteDialog.close();
      renderNotesInEditor(profile);
      if (editor.open && editingContact === profile.id) editor.querySelector('[data-add-contact-note]')?.focus();
      onChange();
      notice('User note deleted');
    } catch (error) {
      if (workspace === scope && deletedNoteTarget === target) errorText('#delete-contact-note-error', error.message);
    } finally {
      button.disabled = false;
    }
  }

  $('body').addEventListener('click', event => {
    if (!workspace) return;
    const edit = event.target.closest('[data-edit-contact]');
    const manage = event.target.closest('[data-manage-attributes]');
    const note = event.target.closest('[data-add-contact-note]');
    const deleteNote = event.target.closest('[data-delete-contact-note]');
    const merge = event.target.closest('[data-preview-contact-merge]');
    const erase = event.target.closest('[data-delete-contact-record]');
    const portal = event.target.closest('[data-contact-portal]');
    if (edit) openProfile(Number(edit.dataset.editContact));
    if (manage) openAttributes();
    if (note) openNote(Number(note.dataset.addContactNote));
    if (deleteNote) openDeleteNote(deleteNote);
    if (merge) previewMerge(merge);
    if (erase) reviewErase(erase);
    if (portal) openPortalAccess(portal);
  });
  $('#new-contact').addEventListener('click', () => openProfile());
  contactForm.addEventListener('submit', saveContact);
  noteForm.addEventListener('submit', saveNote);
  deleteNoteForm.addEventListener('submit', confirmDeleteNote);
  attributeForm.elements.type.addEventListener('change', toggleOptions);
  $('#cancel-attribute-rename').addEventListener('click', () => editAttribute());
  attributeForm.addEventListener('submit', event => {
    event.preventDefault();
    const { label, type, options } = Object.fromEntries(new FormData(attributeForm));
    updateAttribute($('#save-attribute'), editingAttribute?.id, editingAttribute ? { label }
      : { label, type, options: options.trim().split(/\r?\n/).map(option => option.trim()).filter(Boolean) });
  });
  $('#attribute-list').addEventListener('click', event => {
    const rename = event.target.closest('[data-rename-attribute]');
    const toggle = event.target.closest('[data-toggle-attribute]');
    if (rename) {
      editAttribute(definitions.find(definition => definition.id === Number(rename.dataset.renameAttribute)));
      attributeForm.elements.label.focus();
    }
    if (toggle) {
      const definition = definitions.find(definition => definition.id === Number(toggle.dataset.toggleAttribute));
      if (definition) updateAttribute(toggle, definition.id, { archived: !definition.archived });
    }
  });

  return {
    panel,
    openAttributes,
    selectWorkspace(next, nextUserId) {
      workspace = next;
      qualification.selectWorkspace(next);
      userId = nextUserId;
      ++profileRequest;
      ++mergeVersion;
      ++eraseVersion;
      ++portalRequest;
      mergeReview = undefined;
      eraseRevision = undefined;
      definitions = [];
      editingContact = undefined;
      editingAttribute = null;
      editingNoteContact = undefined;
      deletedNoteTarget = undefined;
      originalFields = undefined;
      controls.clear();
      editorFields.replaceChildren();
      $('#attribute-list').replaceChildren();
      noteForm.reset();
      for (const dialog of [editor, manager, noteDialog, deleteNoteDialog, mergeDialog, eraseDialog, portalDialog]) if (dialog.open) dialog.close();
    },
  };
}
