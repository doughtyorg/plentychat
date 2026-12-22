import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);

export function initContactTagManager({ api, escape, notice, viewContacts, changed }) {
  const dialog = $('#contact-tags-dialog');
  const list = $('#contact-tag-list');
  const form = $('#contact-tag-form');
  const save = $('#save-contact-tag');
  const cancel = $('#cancel-contact-tag-edit');
  const alert = $('#contact-tag-error');
  let scope;
  let tags = [];
  let editing;
  let request = 0;
  let saving = false;
  const url = () => '/api/workspaces/' + scope.id + '/contact-tags';

  function showError(message = '') {
    alert.textContent = message;
    alert.hidden = !message;
  }

  function edit(tag) {
    editing = tag;
    form.elements.name.value = tag?.name || '';
    cancel.hidden = !tag;
    save.textContent = tag ? 'Save name' : 'Add tag';
    if (tag) form.elements.name.focus();
  }

  async function load() {
    const current = ++request;
    try {
      const result = await api(url());
      if (current !== request || !dialog.open) return;
      tags = result.tags;
      list.innerHTML = tags.length ? `<div class="desk-table-wrap"><table class="desk-table contact-tag-table">
        <thead><tr><th scope="col">Tag</th><th scope="col">Status</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
        <tbody>${tags.map(tag => `<tr${tag.archived ? ' class="is-archived"' : ''}>
          <th scope="row"><span class="badge contact-tag-name">${escape(tag.name)}</span></th>
          <td>${tag.archived ? '<span class="badge">Archived</span>' : '<span class="badge badge-dot green">Active</span>'}</td>
          <td class="attribute-row-actions">
            <button class="button small ghost" type="button" data-tag-contacts="${tag.id}">View contacts</button>
            ${scope.role === 'owner' ? `<button class="button small ghost" type="button" data-rename-tag="${tag.id}">Rename</button>
            <button class="button small ghost" type="button" data-toggle-tag="${tag.id}">${tag.archived ? 'Restore' : 'Archive'}</button>` : ''}
          </td></tr>`).join('')}</tbody></table></div>`
        : '<div class="desk-empty"><h3>No contact tags yet</h3><p>Tags group contacts so you can filter, segment and message them together.</p></div>';
    } catch (error) {
      if (dialog.open && current === request) showError(error.message);
    }
  }

  async function change(button, tag, changes) {
    if (saving) return;
    const before = scope;
    saving = button.disabled = true;
    showError();
    try {
      await api(url() + (tag ? '/' + tag.id : ''), tag ? 'PATCH' : 'POST', changes);
      if (scope !== before || !dialog.open) return;
      edit();
      changed();
      notice('Contact tag saved');
      await load();
    } catch (error) {
      if (scope === before && dialog.open) showError(error.message);
    } finally {
      saving = button.disabled = false;
    }
  }

  $('#open-contact-tags').addEventListener('click', () => {
    if (!scope) return;
    list.textContent = 'Loading tags…';
    form.hidden = scope.role !== 'owner';
    edit();
    showError();
    showSettingsEditor(dialog);
    load();
  });
  dialog.addEventListener('close', () => { ++request; });
  cancel.addEventListener('click', () => edit());
  form.addEventListener('submit', event => {
    event.preventDefault();
    change(save, editing, { name: form.elements.name.value });
  });
  list.addEventListener('click', event => {
    const { tagContacts, renameTag, toggleTag } = event.target.dataset;
    const tag = tags.find(row => row.id === Number(tagContacts || renameTag || toggleTag));
    if (!tag) return;
    if (tagContacts) {
      dialog.close();
      viewContacts(tag.name);
    } else if (renameTag) edit(tag);
    else change(event.target, tag, { archived: !tag.archived });
  });
  return {
    selectWorkspace(workspace) {
      scope = workspace;
      tags = [];
      ++request;
      if (dialog.open) dialog.close();
    },
  };
}
