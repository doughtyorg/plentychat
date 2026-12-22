const $ = selector => document.querySelector(selector);
const promptPattern = /\{\{\s*ask:([^{}\r\n]{1,60})\}\}/g;
const fieldPattern = /\{\{\s*(?:(first_name|customer_name|agent_name|workspace_name)\s*|ask:([^{}\r\n]{1,60}))\}\}/g;

const fieldNames = { first_name: 'First name', customer_name: 'Full name', agent_name: 'Your name', workspace_name: 'Workspace name' };
const tokenPattern = /\{\{\s*(?:(first_name|customer_name|agent_name|workspace_name)\s*|ask:([^{}\r\n]{1,80}))\}\}/g;

const visibility = record => record.ownerId === null ? 'shared' : 'personal';
const visibilityLabel = record => record.ownerId === null ? 'Shared' : 'Personal';
const teammateLabel = (name, username) => `${name} (@${username})`;
const replyOwner = record => teammateLabel(record.ownerName, record.ownerUsername);
const matches = (list, query, searchText = record => record.title) => {
  const words = query.trim().toLowerCase().split(/\s+/);
  return list.filter(record => {
    const text = searchText(record).toLowerCase();
    return words.every(word => text.includes(word));
  });
};

export function initSavedReplies({ api, escape, composer, currentDraft, openLibrary, notice }) {
  const libraryPanel = $('#saved-library');
  const library = $('#saved-library-list');
  const librarySearch = $('#saved-library-search');
  const filters = [...document.querySelectorAll('[data-reply-filter]')];
  const managePersonal = $('#manage-personal-replies');
  const personalPanel = $('#saved-personal-management');
  const personalList = $('#saved-personal-list');
  const personalSearch = $('#saved-personal-search');
  const exportPersonal = $('#export-personal-replies');
  const newPersonal = $('#new-personal-reply');
  const restorePersonal = $('#restore-personal-reply');
  const picker = $('#saved-picker');
  const pickerSearch = $('#saved-picker-search');
  const pickerOptions = $('#saved-picker-results');
  const inline = $('#saved-suggestions');
  const inlineOptions = $('#saved-suggestion-options');
  const editor = $('#saved-editor');
  const form = $('#saved-editor-form');
  const fields = form.elements;
  const backup = $('#saved-editor-backup');
  const errorField = $('#saved-editor-error');
  const prompt = $('#saved-reply-prompt');
  const promptForm = $('#saved-reply-prompt-form');
  const promptFields = $('#saved-reply-prompt-fields');
  let workspace;
  let request = 0;
  let replies = [];
  let loaded = false;
  let loadError = '';
  let filter = 'all';
  let libraryMarkup;
  let personalRequest = 0;
  let personalData = null;
  let backupReplies = [];
  let selection;
  let editing;
  let editorMode = 'library';
  let saving = false;
  let prompting;

  const path = () => `/api/workspaces/${workspace.id}/saved-replies`;
  const canEdit = record => !record || record.ownerId !== null || workspace.role === 'owner';

  function visibilityPill(record) {
    return `<span class="reply-visibility" data-visibility="${visibility(record)}">${visibilityLabel(record)}</span>`;
  }

  // Preview text with {{fields}} and {{ask:prompts}} shown as small tokens.
  function preview(body) {
    return escape(body).replace(tokenPattern, (match, key, label) => key ?
      `<span class="saved-token">${fieldNames[key]}</span>` : `<span class="saved-token" data-prompt>${label.trim()}</span>`);
  }

  function renderLibrary() {
    const visible = matches(filter === 'all' ? replies : replies.filter(reply => visibility(reply) === filter), librarySearch.value);
    $('#saved-library-count').textContent = loaded ? `${visible.length} ${visible.length === 1 ? 'reply' : 'replies'}` : '';
    const empty = loadError || (!loaded ? 'Loading saved replies…' : replies.length ? 'No saved replies match this view.' : 'Create a saved reply to reuse it in conversations.');
    const content = visible.length ? visible.map(record => `
      <button class="saved-library-row" type="button" data-saved-id="${record.id}">
        <span class="saved-row-icon" aria-hidden="true">#</span>
        <span class="saved-row-copy"><strong>${escape(record.title)}</strong><span>${preview(record.body)}</span></span>
        ${visibilityPill(record)}
        <span class="saved-row-action">${canEdit(record) ? 'Edit' : 'View'}</span>
      </button>`).join('') : loaded && !loadError && !replies.length ? `<div class="desk-empty saved-library-empty">
        <span class="desk-empty-icon saved-row-icon" aria-hidden="true">#</span><h3>No saved replies yet</h3>
        <p>${escape(empty)} Type # in a reply to insert one.</p>
        <button class="button primary" type="button" data-new-saved-reply><span class="ticket-plus" aria-hidden="true"></span>New saved reply</button></div>` :
      `<p class="list-empty"${loadError ? ' role="alert"' : ''}>${escape(empty)}</p>`;
    if (libraryMarkup === content) return;
    const focused = library.contains(document.activeElement) && document.activeElement.dataset.savedId;
    libraryMarkup = content;
    library.innerHTML = content;
    if (focused) library.querySelector(`[data-saved-id="${Number(focused)}"]`)?.focus({ preventScroll: true });
  }

  function setFilter(value) {
    filter = value;
    for (const button of filters) button.setAttribute('aria-pressed', button.dataset.replyFilter === value);
    renderLibrary();
  }

  function renderPersonalReplies() {
    if (!personalData) return;
    const { replies, teammates } = personalData;
    const visible = matches(replies, personalSearch.value, reply => `${reply.title} ${replyOwner(reply)}`);
    const active = new Set(teammates.map(teammate => teammate.id));
    personalList.innerHTML = visible.length ? visible.map(record => `
      <button class="saved-library-row" type="button" data-saved-id="${record.id}">
        <span class="saved-row-icon" aria-hidden="true">#</span>
        <span class="saved-row-copy"><strong>${escape(record.title)}</strong><span>${escape(replyOwner(record))}${active.has(record.ownerId) ? '' : ' · Removed teammate'}</span><span>${preview(record.body)}</span></span>
        <span class="saved-row-action">View</span>
      </button>`).join('') : `<p class="list-empty">${replies.length ? 'No personal replies match your search.' : 'No personal replies in this workspace.'}</p>`;
  }

  async function reloadPersonalReplies() {
    const current = ++personalRequest;
    if (!personalData) personalList.innerHTML = '<p class="list-empty" role="status">Loading personal replies…</p>';
    try {
      const data = await api(`${path()}/personal`);
      if (current !== personalRequest) return;
      personalData = data;
      newPersonal.disabled = restorePersonal.disabled = !data.teammates.length;
      renderPersonalReplies();
    } catch (error) {
      if (current !== personalRequest) return;
      personalData = null;
      newPersonal.disabled = restorePersonal.disabled = true;
      personalList.innerHTML = `<p class="list-empty" role="alert">${escape(error.message || 'Could not load personal replies.')}</p>`;
    }
  }

  function closePersonalManagement() {
    ++personalRequest;
    personalData = null;
    personalSearch.value = '';
    personalList.replaceChildren();
    personalPanel.hidden = true;
    libraryPanel.hidden = false;
    newPersonal.disabled = restorePersonal.disabled = true;
    if (editor.open && editorMode !== 'library') editor.close();
  }

  async function downloadPersonalReplies() {
    const context = workspace;
    if (context?.role !== 'owner' || exportPersonal.disabled) return;
    exportPersonal.disabled = true;
    try {
      const json = await api(`${path()}/personal/export`, 'GET', undefined, 'text');
      if (workspace !== context || personalPanel.hidden) return;
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'plentychat-personal-replies.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      if (workspace === context && !personalPanel.hidden) notice(error.message || 'Could not export personal replies.');
    } finally {
      exportPersonal.disabled = false;
    }
  }

  function showOptions(container, visible, prefix, input) {
    const selected = container.querySelector('[aria-selected="true"]')?.dataset.savedId;
    container.innerHTML = visible.map(record => `
      <button class="saved-option" type="button" role="option" id="${prefix}-${record.id}" data-saved-id="${record.id}" tabindex="-1">
        <span class="saved-option-copy"><strong>${escape(record.title)}</strong><span>${escape(record.body)}</span></span>
        ${visibilityPill(record)}
      </button>`).join('');
    const next = visible.findIndex(record => String(record.id) === selected);
    highlight(container, input, Math.max(0, next));
  }

  function highlight(container, input, index, scroll = false) {
    const option = container.children[index];
    for (const item of container.children) item.setAttribute('aria-selected', item === option);
    if (option) {
      input.setAttribute('aria-activedescendant', option.id);
      if (scroll) option.scrollIntoView({ block: 'nearest' });
    } else input.removeAttribute('aria-activedescendant');
  }

  function renderPicker() {
    const visible = matches(replies, pickerSearch.value);
    showOptions(pickerOptions, visible, 'picker-reply', pickerSearch);
    const empty = $('#saved-picker-empty');
    empty.hidden = Boolean(visible.length);
    empty.textContent = loadError || (!loaded ? 'Loading saved replies…' : replies.length ? 'No saved replies match your search.' : 'No saved replies yet.');
  }

  async function reload() {
    if (!workspace) return;
    const current = ++request;
    try {
      const result = await api(path());
      if (current !== request) return;
      replies = result.replies;
      loaded = true;
      loadError = '';
    } catch (error) {
      if (current !== request) return;
      loadError = error.message || 'Could not load saved replies.';
    }
    renderLibrary();
    if (picker.open) renderPicker();
    if (!inline.hidden && document.activeElement === composer) updateFromComposer();
  }

  function hideInline() {
    inline.hidden = true;
    if (composer.getAttribute('aria-activedescendant')?.startsWith('inline-reply-')) composer.removeAttribute('aria-activedescendant');
  }

  function inlineSelection() {
    if (composer.selectionStart !== composer.selectionEnd) return null;
    const before = composer.value.slice(0, composer.selectionStart);
    const match = /(?:^|\s)#([^\s#]*)$/.exec(before);
    if (!match) return null;
    const suffix = composer.value.slice(composer.selectionEnd).match(/^[\p{L}\p{N}_-]+/u)?.[0].length || 0;
    return { query: match[1], start: before.length - match[1].length - 1, end: before.length + suffix };
  }

  function updateFromComposer() {
    const range = inlineSelection();
    const visible = range && currentDraft() ? matches(replies, range.query).slice(0, 7) : [];
    if (!visible.length) return hideInline();
    inline.hidden = false;
    showOptions(inlineOptions, visible, 'inline-reply', composer);
  }

  function snapshot(range = {}) {
    return {
      key: currentDraft()?.key,
      value: composer.value,
      start: range.start ?? composer.selectionStart,
      end: range.end ?? composer.selectionEnd,
    };
  }

  function openPicker() {
    selection = snapshot();
    if (!selection.key || picker.open) return;
    hideInline();
    pickerSearch.value = '';
    pickerOptions.replaceChildren();
    picker.showModal();
    renderPicker();
    pickerSearch.focus();
    reload();
  }

  function insertReply(id, anchor) {
    const record = replies.find(reply => reply.id === id);
    if (!record) return;
    const labels = [...new Set([...record.body.matchAll(promptPattern)].map(([, label]) => label.trim()).filter(Boolean))];
    if (labels.length > 20) {
      notice('This saved reply has more than 20 prompts.');
      return;
    }
    if (!labels.length) return pasteReply(record, anchor, new Map());
    if (picker.open) picker.close();
    hideInline();
    prompting = { record, anchor, labels };
    $('#saved-reply-prompt-title').textContent = 'Fill in ' + record.title;
    promptFields.replaceChildren(...labels.map((label, index) => {
      const control = document.createElement('label');
      control.append(label);
      const input = document.createElement('input');
      input.name = 'value-' + index;
      input.required = true;
      input.maxLength = 250;
      control.append(input);
      return control;
    }));
    prompt.showModal();
    promptFields.querySelector('input').focus();
  }

  function pasteReply(record, anchor, values) {
    const context = currentDraft();
    if (!anchor?.key || context?.key !== anchor.key || composer.value !== anchor.value) {
      notice('This draft changed. Open Saved replies again.');
      return;
    }
    const text = record.body.replace(fieldPattern, (match, key, label) => key ? context[key] : values.get(label.trim()) ?? match);
    if (composer.value.length - (anchor.end - anchor.start) + text.length > composer.maxLength) {
      if (picker.open) picker.close();
      hideInline();
      composer.focus();
      notice('This saved reply would put your draft over ' + composer.maxLength.toLocaleString() + ' characters.');
      return;
    }
    if (picker.open) picker.close();
    composer.setRangeText(text, anchor.start, anchor.end, 'end');
    composer.focus();
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    hideInline();
  }

  function insertInline(id) {
    const range = inlineSelection();
    if (range) insertReply(id, snapshot(range));
    else hideInline();
  }

  function optionKeys(event, container, input, insert, allowTab = false) {
    const items = [...container.children];
    if (!items.length || event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
    const index = items.findIndex(option => option.getAttribute('aria-selected') === 'true');
    if (event.key === 'Enter' || (event.key === 'Tab' && allowTab)) {
      event.preventDefault();
      insert(Number(items[Math.max(0, index)].dataset.savedId));
      return true;
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      highlight(container, input, next, true);
      return true;
    }
    return false;
  }

  function handleComposerKey(event) {
    if (event.isComposing) return false;
    if (event.key === '\\' && !event.altKey && !event.metaKey && !event.ctrlKey &&
        /(?:^|\s)$/.test(composer.value.slice(0, composer.selectionStart))) {
      event.preventDefault();
      openPicker();
      return true;
    }
    if (inline.hidden) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hideInline();
      return true;
    }
    return optionKeys(event, inlineOptions, composer, insertInline, true);
  }

  function errorMessage(message = '') {
    errorField.hidden = !message;
    errorField.textContent = message;
  }

  function confirmDelete(show) {
    $('#saved-editor-actions').hidden = show;
    $('#confirm-saved-delete').hidden = !show;
    if (show) $('#cancel-saved-delete').focus();
  }

  function openEditor(record = null, { draft = '', mode = 'library' } = {}) {
    if (!workspace || saving) return;
    const managed = mode !== 'library';
    if (managed && (workspace.role !== 'owner' || !personalData)) return;
    editing = record;
    editorMode = mode;
    const allowed = managed ? !record : canEdit(record);
    form.reset();
    fields.title.value = record?.title || '';
    fields.body.value = record?.body || draft;
    $('#saved-custom-field').value = '';
    backup.hidden = backup.disabled = mode !== 'restore';
    const chooseTeammate = managed && !record;
    fields.ownerId.disabled = $('#saved-editor-teammate').hidden = !chooseTeammate;
    fields.ownerId.replaceChildren(new Option('Choose a teammate', ''));
    if (chooseTeammate) {
      for (const { id, name, username } of personalData.teammates) fields.ownerId.add(new Option(teammateLabel(name, username), id));
    }
    const owner = $('#saved-editor-owner');
    owner.hidden = !(managed && record);
    owner.textContent = owner.hidden ? '' : `Owned by ${replyOwner(record)}`;
    $('#saved-editor-visibility').hidden = managed;
    fields.visibility.value = record ? visibility(record) : workspace.role === 'owner' ? 'shared' : 'personal';
    for (const choice of form.querySelectorAll('[name="visibility"]'))
      choice.disabled = managed || !allowed || (choice.value === 'shared' && workspace.role !== 'owner');
    fields.title.readOnly = !allowed;
    fields.body.readOnly = !allowed;
    $('#saved-editor-title').textContent = mode === 'restore' ? 'Restore a personal reply' :
      managed ? (record ? 'Personal reply' : 'New personal reply') :
      record ? (allowed ? 'Edit saved reply' : 'Saved reply') : 'New saved reply';
    $('#submit-saved-reply').textContent = mode === 'restore' ? 'Restore reply' : 'Save reply';
    $('#delete-saved-reply').hidden = !record || !allowed;
    $('#saved-field-controls').hidden = !allowed;
    confirmDelete(false);
    $('#saved-editor-actions').hidden = !allowed;
    errorMessage();
    editor.showModal();
    (mode === 'restore' ? fields.backupFile : chooseTeammate ? fields.ownerId : fields.title).focus();
  }

  async function sendChange(button, method, payload) {
    if (saving || !workspace) return;
    const managed = editorMode !== 'library';
    if (managed ? editing || workspace.role !== 'owner' : !canEdit(editing)) return;
    const context = workspace;
    const restoring = editorMode === 'restore';
    saving = true;
    button.disabled = true;
    errorMessage();
    try {
      const url = managed ? `${path()}/personal` : editing ? `${path()}/${editing.id}` : path();
      await api(url, method, payload);
      if (workspace !== context) return;
      editor.close();
      await Promise.all([reload(), managed && !personalPanel.hidden && reloadPersonalReplies()]);
      if (workspace === context) notice(restoring ? 'Personal reply restored' : method === 'DELETE' ? 'Saved reply deleted' : 'Saved reply saved');
    } catch (error) {
      if (workspace === context) errorMessage(error.message);
    } finally {
      saving = false;
      button.disabled = false;
    }
  }

  librarySearch.addEventListener('input', renderLibrary);
  for (const button of filters) button.addEventListener('click', () => setFilter(button.dataset.replyFilter));
  $('#new-saved-reply').addEventListener('click', () => openEditor());
  library.addEventListener('click', event => {
    if (event.target.closest('[data-new-saved-reply]')) return openEditor();
    const row = event.target.closest('[data-saved-id]');
    const record = row && replies.find(reply => reply.id === Number(row.dataset.savedId));
    if (record) openEditor(record);
  });
  managePersonal.addEventListener('click', () => {
    if (workspace?.role !== 'owner') return;
    libraryPanel.hidden = true;
    personalPanel.hidden = false;
    $('#saved-personal-title').focus();
    reloadPersonalReplies();
  });
  $('#back-to-saved-library').addEventListener('click', () => {
    closePersonalManagement();
    managePersonal.focus();
  });
  personalSearch.addEventListener('input', renderPersonalReplies);
  exportPersonal.addEventListener('click', downloadPersonalReplies);
  newPersonal.addEventListener('click', () => openEditor(null, { mode: 'personal' }));
  restorePersonal.addEventListener('click', () => openEditor(null, { mode: 'restore' }));
  personalList.addEventListener('click', event => {
    const row = event.target.closest('[data-saved-id]');
    const record = row && personalData?.replies.find(reply => reply.id === Number(row.dataset.savedId));
    if (record) openEditor(record, { mode: 'personal' });
  });

  $('#open-saved-picker').addEventListener('click', openPicker);
  pickerSearch.addEventListener('input', renderPicker);
  pickerSearch.addEventListener('keydown', event => optionKeys(event, pickerOptions, pickerSearch, id => insertReply(id, selection)));
  pickerOptions.addEventListener('click', event => {
    const option = event.target.closest('[data-saved-id]');
    if (option) insertReply(Number(option.dataset.savedId), selection);
  });
  inlineOptions.addEventListener('pointerdown', event => event.preventDefault());
  inlineOptions.addEventListener('click', event => {
    const option = event.target.closest('[data-saved-id]');
    if (option) insertInline(Number(option.dataset.savedId));
  });
  composer.addEventListener('keyup', event => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) ||
        (inline.hidden && ['ArrowUp', 'ArrowDown'].includes(event.key))) updateFromComposer();
  });
  composer.addEventListener('blur', hideInline);
  $('#manage-saved-replies').addEventListener('click', () => { picker.close(); openLibrary(); });
  $('#save-draft-as-reply').addEventListener('click', () => {
    picker.close();
    openEditor(null, { draft: currentDraft()?.key === selection?.key ? composer.value : '' });
  });

  function addEditorField(field) {
    const input = fields.body;
    if (input.value.length - (input.selectionEnd - input.selectionStart) + field.length > input.maxLength) {
      errorMessage('The response is already at the character limit.');
      return;
    }
    input.setRangeText(field, input.selectionStart, input.selectionEnd, 'end');
    input.focus();
    return true;
  }
  $('#saved-field-controls').addEventListener('click', event => {
    const key = event.target.closest('[data-saved-field]')?.dataset.savedField;
    if (key) addEditorField(`{{${key}}}`);
  });
  $('#add-saved-prompt').addEventListener('click', () => {
    const input = $('#saved-custom-field');
    const label = input.value.trim();
    if (!label || /[{}\r\n]/.test(label)) {
      errorMessage('Enter a prompt label without braces.');
      input.focus();
      return;
    }
    if (addEditorField(`{{ask:${label}}}`)) input.value = '';
  });
  promptForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!prompting) return;
    const { record, anchor, labels } = prompting;
    const data = new FormData(promptForm);
    const values = new Map(labels.map((label, index) => [label, data.get('value-' + index).trim()]));
    const blank = labels.findIndex(label => !values.get(label));
    if (blank >= 0) {
      promptForm.elements['value-' + blank].focus();
      return;
    }
    prompt.close();
    pasteReply(record, anchor, values);
  });
  prompt.addEventListener('close', () => { prompting = null; });
  fields.backupFile.addEventListener('change', async () => {
    const file = fields.backupFile.files[0];
    backupReplies = [];
    fields.backupReply.replaceChildren(new Option('Choose a reply', ''));
    fields.title.value = fields.body.value = '';
    errorMessage();
    if (!file) return;
    const stillSelected = () => editor.open && fields.backupFile.files[0] === file;
    try {
      const data = JSON.parse(await file.text());
      if (!stillSelected()) return;
      if (data?.version !== 1 || !Array.isArray(data.replies) || data.replies.some(reply =>
        !reply || ['title', 'body', 'ownerName', 'ownerUsername'].some(key => typeof reply[key] !== 'string'))) {
        errorMessage('Choose a PlentyChat personal replies JSON export.');
        return;
      }
      backupReplies = data.replies;
      for (const [index, reply] of backupReplies.entries()) fields.backupReply.add(new Option(`${reply.title} · ${replyOwner(reply)}`, index));
      if (!backupReplies.length) errorMessage('This export contains no personal replies.');
    } catch {
      if (stillSelected()) errorMessage('Could not read this JSON export.');
    }
  });
  fields.backupReply.addEventListener('change', () => {
    const reply = backupReplies[fields.backupReply.value];
    fields.title.value = reply?.title || '';
    fields.body.value = reply?.body || '';
    fields.ownerId.value = '';
    errorMessage();
  });
  editor.addEventListener('close', () => {
    if (editor.open || editorMode === 'library') return;
    form.reset();
    editing = null;
    backupReplies = [];
    fields.backupReply.replaceChildren(new Option('Choose a reply', ''));
    fields.ownerId.replaceChildren(new Option('Choose a teammate', ''));
    $('#saved-editor-owner').textContent = '';
    errorMessage();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const button = $('#submit-saved-reply');
    const data = Object.fromEntries(new FormData(form));
    if (editorMode === 'library') return sendChange(button, editing ? 'PATCH' : 'POST', data);
    return sendChange(button, 'POST', { title: data.title, body: data.body, ownerId: Number(data.ownerId) });
  });
  $('#delete-saved-reply').addEventListener('click', () => confirmDelete(true));
  $('#cancel-saved-delete').addEventListener('click', () => {
    confirmDelete(false);
    $('#delete-saved-reply').focus();
  });
  $('#execute-saved-delete').addEventListener('click', event => sendChange(event.currentTarget, 'DELETE'));

  return {
    selectWorkspace(next) {
      ++request;
      workspace = next;
      closePersonalManagement();
      managePersonal.hidden = next?.role !== 'owner';
      replies = [];
      loaded = false;
      loadError = '';
      editing = null;
      selection = null;
      librarySearch.value = '';
      setFilter('all');
      hideInline();
      pickerOptions.replaceChildren();
      inlineOptions.replaceChildren();
      form.reset();
      if (picker.open) picker.close();
      if (editor.open) editor.close();
      if (prompt.open) prompt.close();
      if (workspace) reload();
    },
    reload, closePersonalManagement, hideInline, openPicker, updateFromComposer, handleComposerKey,
  };
}
