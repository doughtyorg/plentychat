// Full-page editor for custom HTTP actions, laid out like Chatbase's: General, API, Test response
// and Data access steps on the left, and the Playground chat on the right as a live preview.

export const STEPS = ['general', 'api', 'test', 'data'];
// The runtime cuts a tool result at this many characters (MAX_TOOL_RESULT_CHARS in ai-runtime.mjs).
export const RESULT_LIMIT = 24_000;

const TYPES = [['string', 'text'], ['number', 'number'], ['integer', 'whole number'], ['boolean', 'true or false'], ['choice', 'list of choices']];
const IDENTITY_TOKENS = {
  user_id: 'The signed-in customer’s ID. PlentyChat fills this in.',
  user_hash: 'Signature of the customer ID. PlentyChat fills this in.',
};
const TRASH = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4"/></svg>';
const LOCK = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 7.5h7v5.5h-7zM6 7.5V5.5a2 2 0 0 1 4 0v2"/></svg>';
const EMPTY_SCHEMA = { type: 'object', properties: {}, required: [] };

export function textSize(value) {
  if (value === undefined) return 0;
  return (typeof value === 'string' ? value : JSON.stringify(value) ?? '').length;
}

export function formatSize(chars) {
  if (chars < 1000) return chars + ' B';
  return (chars / 1000).toFixed(chars < 10_000 ? 1 : 0) + ' KB';
}

// Same rules as extractResponsePath in ai-actions.mjs.
export function pickPath(data, path) {
  const segments = String(path || '').split('.').map(s => s.trim()).filter(Boolean);
  let current = data;
  for (const seg of segments) {
    if (current == null || typeof current !== 'object') return null;
    if (Array.isArray(current)) {
      if (!/^\d+$/.test(seg) || Number(seg) >= current.length) return null;
      current = current[Number(seg)];
    } else if (Object.hasOwn(current, seg)) {
      current = current[seg];
    } else {
      return null;
    }
  }
  return current;
}

// Rows for the Data access table, as Chatbase shows them: each top-level field, and one level into objects.
export function responseFields(output, base = '') {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return [];
  const prefix = base ? base + '.' : '';
  const rows = [];
  for (const [key, value] of Object.entries(output)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
      for (const [child, inner] of Object.entries(value)) rows.push({ path: prefix + key + '.' + child, value: inner });
    } else {
      rows.push({ path: prefix + key, value });
    }
  }
  return rows.slice(0, 80).map(row => ({ ...row, size: textSize(row.value) }));
}

export function describeValue(value) {
  if (Array.isArray(value)) return `Array (${value.length} ${value.length === 1 ? 'item' : 'items'})`;
  if (value === null) return 'null';
  if (typeof value === 'object') return 'Object';
  const text = String(value);
  return text.length > 140 ? text.slice(0, 140) + '…' : text;
}

export function schemaFromRows(rows) {
  const properties = Object.create(null);
  const required = [];
  for (const row of rows) {
    const key = row.name.trim();
    if (!key) {
      if (row.description.trim() || row.choices.length) throw new Error('Give each data input a name.');
      continue;
    }
    if (Object.hasOwn(properties, key)) throw new Error('Give each data input a unique name.');
    const type = row.type === 'choice' ? 'string' : row.type;
    properties[key] = { type, description: row.description.trim() };
    if (row.type === 'choice') {
      if (!row.choices.length) throw new Error(`List the choices for ${key}, one per line.`);
      properties[key].enum = row.choices;
    }
    if (row.required) required.push(key);
  }
  return { type: 'object', properties: { ...properties }, required };
}

export function rowsFromSchema(schema) {
  const required = new Set(schema?.required || []);
  return Object.entries(schema?.properties || {}).map(([name, def]) => ({
    name,
    type: def?.enum?.length ? 'choice' : (def?.type || 'string'),
    description: def?.description || '',
    required: required.has(name),
    choices: def?.enum || [],
  }));
}

export function objectFromPairs(pairs, label) {
  const out = {};
  const seen = new Set();
  for (const { key, value } of pairs) {
    const name = key.trim();
    if (!name) {
      if (value.trim()) throw new Error(`Give each ${label} a key.`);
      continue;
    }
    if (seen.has(name.toLowerCase())) throw new Error(`Each ${label} needs a unique key (“${name}”).`);
    seen.add(name.toLowerCase());
    out[name] = value;
  }
  return out;
}

export function previewOnly(action) {
  return Boolean(action && (action.identityMode !== 'none' || action.requireConfirmation || action.resultBindings?.length || action.procedureId));
}

// Data inputs the request never mentions. PlentyChat only sends an input where {{name}} appears.
export function unusedInputs(names, texts) {
  const used = new Set();
  for (const text of texts) for (const [, key] of String(text ?? '').matchAll(/\{\{([a-zA-Z0-9_-]+)\}\}/g)) used.add(key);
  return names.filter(name => name && !used.has(name));
}

export function initActionEditor({ root, panel, api, escape, notice, getWorkspace, onChange, onClose }) {
  const $ = selector => root.querySelector(selector);
  const editor = $('#ai-action-editor');
  const form = $('#ai-action-form');
  const f = form.elements;
  const title = $('#ai-action-form-title');
  const errorEl = $('#ai-action-form-error');
  const secretNote = $('#ai-actions-secret-note');
  const backBtn = $('#ai-action-back');
  const enabledSwitch = f.enabled;
  const moreBtn = $('#ai-action-more');
  const moreMenu = $('#ai-action-menu');
  const deleteBtn = $('#ai-action-delete');
  const procedureOnly = $('#ai-action-procedure-only');
  const inputRows = $('#ai-action-inputs');
  const identityRows = $('#ai-action-identity-inputs');
  const rawSchema = $('#ai-action-schema');
  const schemaModeBtn = $('#ai-action-schema-mode');
  const addInputBtn = $('#ai-action-add-input');
  const paramRows = $('#ai-action-params');
  const headerRows = $('#ai-action-headers');
  const variableBtn = $('#ai-action-add-variable');
  const variableMenu = $('#ai-action-variable-menu');
  const bindingRows = $('#ai-action-bindings');
  const tokenRows = $('#ai-action-test-tokens');
  const testNote = $('#ai-action-test-note');
  const testBtn = $('#ai-action-test-run');
  const testStatus = $('#ai-action-test-status');
  const testOutput = $('#ai-action-test-output');
  const fieldsTable = $('#ai-action-fields');
  const fieldRows = $('#ai-action-field-rows');
  const fieldsHint = $('#ai-action-fields-hint');
  const sizeLabel = $('#ai-action-size-label');
  const sizeFill = $('#ai-action-size-fill');
  const previewSlot = $('#ai-action-preview-slot');
  const chat = $('#ai-panel-playground > [aria-label="Playground chat"]');
  const chatHome = chat && { parent: chat.parentElement, next: chat.nextElementSibling };

  let action = null; // the saved action; null until a new one is first saved
  // A just-created action is missing from action lists fetched before the save. Only treat it as
  // deleted once a list has shown it.
  let listed = false;
  let actionsList = [];
  let procedures = [];
  let owner = false;
  let dirty = false;
  let leaveArmed = false;
  let saving = false;
  let tested = false;
  let lastOutput; // last live test result, for the Data access table
  let outputBase = ''; // the response path that result was already cut to
  let templateField = null;
  const tokenValues = new Map();

  const isOpen = () => !editor.hidden;
  const radio = (name, value) => { f[name].value = value; };

  function showError(message) {
    errorEl.textContent = message;
    errorEl.hidden = !message;
    if (message) errorEl.scrollIntoView({ block: 'nearest' });
  }

  function markDirty() {
    dirty = true;
    leaveArmed = false;
    updateChecks();
  }

  // ----- Chat preview ---------------------------------------------------------------------
  function placeChat(show) {
    if (!chat) return;
    if (show && isOpen()) {
      if (chat.parentElement !== previewSlot) previewSlot.append(chat);
    } else if (chat.parentElement !== chatHome.parent) {
      chatHome.parent.insertBefore(chat, chatHome.next);
    }
  }

  // ----- Menus ----------------------------------------------------------------------------
  function closeMenus(except) {
    for (const [btn, menu] of [[moreBtn, moreMenu], [variableBtn, variableMenu]]) {
      if (menu === except) continue;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
    }
  }
  function toggleMenu(btn, menu) {
    const open = menu.hidden;
    closeMenus(menu);
    menu.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('button')?.focus();
  }
  document.addEventListener('click', event => {
    if (!isOpen() || event.target.closest('.ai-action-more, .ai-action-variable')) return;
    closeMenus();
  });
  editor.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = [[moreBtn, moreMenu], [variableBtn, variableMenu]].find(([, menu]) => !menu.hidden);
    if (!open) return;
    event.stopPropagation();
    closeMenus();
    open[0].focus();
  });
  moreBtn.addEventListener('click', () => toggleMenu(moreBtn, moreMenu));

  // ----- Steps ----------------------------------------------------------------------------
  function stepDone(key) {
    if (key === 'general') return f.name.checkValidity() && f.description.value.trim().length > 0;
    if (key === 'api') return f.urlTemplate.value.trim().length > 0 && f.urlTemplate.checkValidity() && f.timeoutMs.checkValidity();
    if (key === 'test') return tested;
    return Boolean(action) && !dirty;
  }

  function updateChecks() {
    for (const section of form.querySelectorAll('.ai-action-step')) {
      section.classList.toggle('is-done', stepDone(section.dataset.step));
    }
  }

  function setStep(key, { scroll = false } = {}) {
    for (const section of form.querySelectorAll('.ai-action-step')) {
      const open = section.dataset.step === key;
      section.classList.toggle('is-open', open);
      section.querySelector('.ai-action-step-toggle').setAttribute('aria-expanded', String(open));
      section.querySelector('.ai-action-step-body').hidden = !open;
      if (open && scroll) section.scrollIntoView({ block: 'start' });
    }
    if (key === 'api') renderIdentityRows();
    if (key === 'test') renderTest();
    if (key === 'data') renderDataAccess();
    updateChecks();
  }

  form.addEventListener('click', event => {
    const toggle = event.target.closest('.ai-action-step-toggle');
    if (toggle) {
      const section = toggle.closest('.ai-action-step');
      setStep(section.classList.contains('is-open') ? null : section.dataset.step);
      return;
    }
    const next = event.target.closest('[data-step-next]');
    if (next) void continueFrom(next.closest('.ai-action-step').dataset.step);
  });

  async function continueFrom(key) {
    const index = STEPS.indexOf(key);
    if (key === 'general' && !action) {
      // A new action can't be saved before it has a URL, so General only checks its own fields.
      for (const name of ['name', 'description']) {
        if (!f[name].checkValidity()) return f[name].reportValidity();
      }
      return setStep('api', { scroll: true });
    }
    if (!(await save())) return;
    if (key === 'data') {
      close();
      return;
    }
    setStep(STEPS[index + 1], { scroll: true });
  }

  // ----- General ----------------------------------------------------------------------------
  function procedureOptions(selected) {
    f.procedureId.innerHTML = procedures.length
      ? procedures.map(p => `<option value="${p.id}"${Number(selected) === p.id ? ' selected' : ''}>${escape(p.name)}${p.enabled ? '' : ' (disabled)'}</option>`).join('')
      : '<option value="">No procedures yet</option>';
  }

  function updatePolicy() {
    const signed = f.identityMode.value === 'signed';
    $('#ai-action-procedure-row').hidden = !procedureOnly.checked;
    procedureOnly.disabled = !procedures.length && !procedureOnly.checked;
    $('#ai-action-confirmation').hidden = !f.requireConfirmation.checked;
    $('#ai-action-signing').hidden = !signed;
    $('#ai-action-clear-signing').hidden = !signed || !action?.hasSigningSecret;
    f.signingSecret.placeholder = action?.hasSigningSecret ? 'Encrypted, leave blank to keep' : 'Enter signing secret';
    const auth = f.authType.value;
    f.authHeaderName.closest('label').hidden = auth !== 'api_key_header';
    f.authSecret.closest('label').hidden = auth === 'none';
    $('#ai-action-clear-secret-row').hidden = auth === 'none' || !action?.hasAuthSecret;
    const bodyTab = form.querySelector('[data-subtab="body"]');
    const get = f.httpMethod.value === 'GET';
    bodyTab.disabled = get;
    $('#ai-action-body-note').textContent = get ? 'GET requests have no body. Choose another method to send one.' : 'Sent as JSON with this request.';
    if (get && bodyTab.getAttribute('aria-pressed') === 'true') showSubtab(bodyTab.parentElement, 'params');
    renderIdentityRows();
  }

  procedureOnly.addEventListener('change', () => {
    if (procedureOnly.checked && !f.procedureId.value && procedures[0]) f.procedureId.value = String(procedures[0].id);
    updatePolicy();
  });
  for (const name of ['identityMode', 'requireConfirmation', 'authType']) f[name].addEventListener('change', updatePolicy);
  f.httpMethod.addEventListener('change', () => {
    if (!action) f.requireConfirmation.checked = f.httpMethod.value !== 'GET';
    updatePolicy();
  });

  // ----- Data inputs ------------------------------------------------------------------------
  function appendInput(row = { name: '', type: 'string', description: '', required: false, choices: [] }) {
    const el = document.createElement('div');
    el.className = 'ai-action-table-row ai-action-input-row';
    el.innerHTML =
      '<input data-key maxlength="64" pattern="[A-Za-z][A-Za-z0-9_\\-]{0,63}" placeholder="order_number" aria-label="Data input name">' +
      '<select data-type aria-label="Type">' + TYPES.map(([value, label]) => `<option value="${value}">${label}</option>`).join('') + '</select>' +
      '<input data-description maxlength="300" placeholder="What it is and how to find it" aria-label="Description">' +
      '<input data-required type="checkbox" aria-label="Required">' +
      `<button class="ai-action-icon-button" type="button" data-remove aria-label="Remove data input">${TRASH}</button>` +
      '<label class="ai-action-choices-field" hidden><span>Choices, one per line. The AI Agent can only send one of these.</span>' +
      '<textarea data-choices rows="3" aria-label="Choices"></textarea></label>';
    el.querySelector('[data-key]').value = row.name;
    el.querySelector('[data-type]').value = row.type;
    el.querySelector('[data-description]').value = row.description;
    el.querySelector('[data-required]').checked = row.required;
    el.querySelector('[data-choices]').value = row.choices.join('\n');
    el.querySelector('.ai-action-choices-field').hidden = row.type !== 'choice';
    inputRows.append(el);
    return el;
  }

  function inputRowValues() {
    return [...inputRows.children].map(el => ({
      name: el.querySelector('[data-key]').value,
      type: el.querySelector('[data-type]').value,
      description: el.querySelector('[data-description]').value,
      required: el.querySelector('[data-required]').checked,
      choices: el.querySelector('[data-choices]').value.split('\n').map(s => s.trim()).filter(Boolean),
    }));
  }

  function readSchema() {
    if (!rawSchema.hidden) {
      const raw = f.inputSchema.value.trim();
      if (!raw) return EMPTY_SCHEMA;
      try {
        return JSON.parse(raw);
      } catch {
        throw new Error('The input schema must be valid JSON.');
      }
    }
    return schemaFromRows(inputRowValues());
  }

  function safeSchema() {
    try { return readSchema(); } catch { return EMPTY_SCHEMA; }
  }

  function setSchemaMode(json) {
    if (json) {
      f.inputSchema.value = JSON.stringify(readSchema(), null, 2);
    } else {
      const schema = rawSchema.hidden ? null : readSchema();
      if (schema) {
        inputRows.replaceChildren();
        for (const row of rowsFromSchema(schema)) appendInput(row);
      }
    }
    rawSchema.hidden = !json;
    inputRows.hidden = json;
    addInputBtn.hidden = json;
    schemaModeBtn.textContent = json ? 'Edit as table' : 'Edit as JSON';
  }

  inputRows.addEventListener('change', event => {
    const type = event.target.closest('[data-type]');
    if (type) type.closest('.ai-action-input-row').querySelector('.ai-action-choices-field').hidden = type.value !== 'choice';
  });
  addInputBtn.addEventListener('click', () => {
    appendInput().querySelector('[data-key]').focus();
    markDirty();
  });
  schemaModeBtn.addEventListener('click', () => {
    try {
      setSchemaMode(rawSchema.hidden);
    } catch (error) {
      notice(error.message);
    }
  });

  function renderIdentityRows() {
    const mode = f.identityMode.value;
    const tokens = mode === 'signed' ? ['user_id', 'user_hash'] : mode === 'verified' ? ['user_id'] : [];
    identityRows.innerHTML = tokens.map(token => `
      <div class="ai-action-table-row ai-action-input-row is-locked">
        <span class="ai-action-locked-value">${LOCK}${token}</span>
        <span class="ai-action-locked-value">text</span>
        <span class="ai-action-locked-value">${escape(IDENTITY_TOKENS[token])}</span>
        <span class="ai-action-locked-value">Auto</span>
        <span></span>
      </div>`).join('');
  }

  // ----- Parameters, headers and variables ------------------------------------------------
  function appendPair(list, key = '', value = '') {
    const el = document.createElement('div');
    el.className = 'ai-action-table-row ai-action-kv-row';
    el.innerHTML =
      '<input data-pair-key maxlength="80" placeholder="Key" aria-label="Key">' +
      '<input data-pair-value data-template maxlength="1000" placeholder="Value or {{variable}}" aria-label="Value">' +
      `<button class="ai-action-icon-button" type="button" data-remove aria-label="Remove">${TRASH}</button>`;
    el.querySelector('[data-pair-key]').value = key;
    el.querySelector('[data-pair-value]').value = String(value);
    list.append(el);
    return el;
  }

  const pairs = list => [...list.children].map(el => ({
    key: el.querySelector('[data-pair-key]').value,
    value: el.querySelector('[data-pair-value]').value,
  }));

  function updateCounts() {
    $('#ai-action-params-count').textContent = String(pairs(paramRows).filter(p => p.key.trim()).length);
    $('#ai-action-headers-count').textContent = String(pairs(headerRows).filter(p => p.key.trim()).length);
    $('#ai-action-bindings-count').textContent = String(bindingRows.children.length);
    updateUnused();
  }

  const unusedNote = $('#ai-action-unused-inputs');
  function updateUnused() {
    const names = Object.keys(safeSchema().properties || {});
    const texts = [f.urlTemplate.value, f.bodyTemplate.value, ...[...pairs(paramRows), ...pairs(headerRows)].flatMap(p => [p.key, p.value])];
    const unused = unusedInputs(names, texts);
    unusedNote.hidden = !unused.length;
    unusedNote.textContent = unused.length
      ? `${unused.map(n => `{{${n}}}`).join(', ')} ${unused.length === 1 ? 'isn’t' : 'aren’t'} used in the API request yet, so the AI Agent can’t send ${unused.length === 1 ? 'it' : 'them'}. Add ${unused.length === 1 ? 'it' : 'them'} to the URL, a parameter, a header or the body.`
      : '';
  }

  form.addEventListener('click', event => {
    const add = event.target.closest('[data-add-kv]');
    if (add) {
      appendPair(add.dataset.addKv === 'params' ? paramRows : headerRows).querySelector('input').focus();
      markDirty();
      updateCounts();
      return;
    }
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      const row = remove.closest('.ai-action-table-row, .ai-action-binding');
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      (next?.querySelector('input') || addInputBtn).focus();
      markDirty();
      updateCounts();
    }
  });

  function showSubtab(group, key) {
    for (const btn of group.querySelectorAll('[data-subtab]')) btn.setAttribute('aria-pressed', String(btn.dataset.subtab === key));
    for (const pane of group.parentElement.querySelectorAll(':scope > [data-subpanel]')) pane.hidden = pane.dataset.subpanel !== key;
  }
  form.addEventListener('click', event => {
    const btn = event.target.closest('[data-subtabs] [data-subtab]');
    if (btn && !btn.disabled) showSubtab(btn.parentElement, btn.dataset.subtab);
  });

  form.addEventListener('focusin', event => {
    if (event.target.matches('[data-template], [name="urlTemplate"], [name="bodyTemplate"]')) templateField = event.target;
  });

  function renderVariableMenu() {
    const names = [...Object.keys(safeSchema().properties || {}),
      ...(f.identityMode.value === 'none' ? [] : f.identityMode.value === 'signed' ? ['user_id', 'user_hash'] : ['user_id'])];
    variableMenu.innerHTML = names.length
      ? names.map(name => `<button type="button" data-variable="${escape(name)}">{{${escape(name)}}}</button>`).join('')
      : '<p class="ai-action-hint">Add a data input first.</p>';
  }
  variableBtn.addEventListener('click', () => {
    renderVariableMenu();
    toggleMenu(variableBtn, variableMenu);
  });
  variableMenu.addEventListener('click', event => {
    const item = event.target.closest('[data-variable]');
    if (!item) return;
    const field = templateField?.isConnected && !templateField.closest('[hidden]') ? templateField : f.urlTemplate;
    const token = `{{${item.dataset.variable}}}`;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    field.setRangeText(token, start, end, 'end');
    closeMenus();
    field.focus();
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // ----- Required lookups -----------------------------------------------------------------
  function appendBinding(binding = {}) {
    const lookups = actionsList.filter(a => a.kind === 'http' && a.httpMethod === 'GET' && a.id !== action?.id);
    if (!lookups.length && !binding.action) {
      notice('Save a GET action first to use it for a lookup.');
      return null;
    }
    const el = document.createElement('div');
    el.className = 'ai-action-binding';
    el.innerHTML =
      '<label>Required input<input data-input required placeholder="order_id"></label>' +
      '<label>GET action<select data-lookup required><option value="">Select a lookup</option></select></label>' +
      '<label>Result path<input data-path required placeholder="data.id"></label>' +
      '<label>Input filter (optional JSON)<input data-when placeholder="{}"></label>' +
      `<button class="ai-action-icon-button" type="button" data-remove aria-label="Remove lookup">${TRASH}</button>`;
    const select = el.querySelector('[data-lookup]');
    for (const lookup of lookups) select.add(new Option(lookup.name, lookup.name));
    if (binding.action && !lookups.some(l => l.name === binding.action)) select.add(new Option(binding.action, binding.action));
    select.value = binding.action || '';
    el.querySelector('[data-input]').value = binding.input || '';
    el.querySelector('[data-path]').value = binding.path || '';
    el.querySelector('[data-when]').value = binding.when && Object.keys(binding.when).length ? JSON.stringify(binding.when) : '';
    bindingRows.append(el);
    return el;
  }

  function readBindings() {
    return [...bindingRows.children].map(el => {
      const raw = el.querySelector('[data-when]').value.trim();
      let when = {};
      if (raw) {
        try { when = JSON.parse(raw); } catch { throw new Error('Each lookup input filter must be valid JSON.'); }
      }
      return {
        input: el.querySelector('[data-input]').value.trim(),
        action: el.querySelector('[data-lookup]').value,
        path: el.querySelector('[data-path]').value.trim(),
        when,
      };
    });
  }

  $('#ai-action-add-binding').addEventListener('click', () => {
    const el = appendBinding();
    if (!el) return;
    el.querySelector('input').focus();
    markDirty();
    updateCounts();
  });

  // ----- Test response --------------------------------------------------------------------
  const tokenize = text => escape(text).replace(/\{\{([A-Za-z0-9_-]+)\}\}/g, '<span class="ai-action-token">{{$1}}</span>');

  function renderRequest() {
    const method = f.httpMethod.value;
    let query = [];
    let headers = {};
    try { query = Object.entries(objectFromPairs(pairs(paramRows), 'parameter')); } catch { /* shown on save */ }
    try { headers = objectFromPairs(pairs(headerRows), 'header'); } catch { /* shown on save */ }
    const url = f.urlTemplate.value.trim() || 'https://…';
    const full = url + (query.length ? (url.includes('?') ? '&' : '?') + query.map(([k, v]) => `${k}=${v}`).join('&') : '');
    $('#ai-action-request-line').innerHTML = `<strong>${escape(method)}</strong> ${tokenize(full)}`;
    const lines = [];
    const body = method !== 'GET' && f.bodyTemplate.value.trim();
    if (body) lines.push('Content-Type: application/json');
    for (const [k, v] of Object.entries(headers)) lines.push(`${escape(k)}: ${tokenize(v)}`);
    const auth = f.authType.value;
    if (auth === 'bearer' || auth === 'basic') lines.push(`Authorization: ${auth === 'bearer' ? 'Bearer' : 'Basic'} ••••••••`);
    if (auth === 'api_key_header') lines.push(`${escape(f.authHeaderName.value.trim() || 'X-API-Key')}: ••••••••`);
    $('#ai-action-request-headers').innerHTML = lines.join('\n') || 'No headers';
    $('#ai-action-request-body').innerHTML = method === 'GET' ? 'GET requests have no body.' : (body ? tokenize(body) : 'No body');
  }

  function renderTest() {
    // Judge by the form, not the saved action: the test saves first, so it runs what is on screen.
    const preview = previewOnly({
      identityMode: f.identityMode.value, requireConfirmation: f.requireConfirmation.checked,
      procedureId: procedureOnly.checked, resultBindings: bindingRows.children.length ? [1] : [],
    });
    const live = form.querySelector('input[name="testMode"][value="live"]');
    // Return to a live test once the setting that forced a preview is gone.
    if (preview || live.disabled) radio('testMode', preview ? 'preview' : 'live');
    live.disabled = preview;
    testNote.hidden = !preview;
    testNote.textContent = preview
      ? 'This action needs a signed-in customer, the customer’s confirmation, a required lookup or a procedure, so a test here only previews the request. To run it for real, ask about it in the Preview chat and use “Test as” to pick a signed-in customer.'
      : '';
    const schema = safeSchema();
    const rows = Object.entries(schema.properties || {}).map(([key, def]) => `
      <div class="ai-action-table-row ai-action-token-row">
        <label for="ai-action-token-${escape(key)}">${escape(key)}</label>
        <input id="ai-action-token-${escape(key)}" data-token="${escape(key)}" data-kind="${escape(def.type || 'string')}"
          placeholder="${escape(def.enum?.length ? def.enum.join(', ') : def.type === 'boolean' ? 'true or false' : def.type === 'string' ? '' : def.type)}">
      </div>`);
    const identity = f.identityMode.value === 'none' ? [] : f.identityMode.value === 'signed' ? ['user_id', 'user_hash'] : ['user_id'];
    for (const token of identity) {
      rows.push(`<div class="ai-action-table-row ai-action-token-row is-locked"><span>${token}</span><span class="ai-action-locked-value">${LOCK}Filled in for a signed-in customer</span></div>`);
    }
    tokenRows.innerHTML = rows.join('') || '<p class="ai-action-hint ai-action-table-empty">This action has no data inputs.</p>';
    for (const input of tokenRows.querySelectorAll('[data-token]')) input.value = tokenValues.get(input.dataset.token) ?? '';
    renderRequest();
  }

  tokenRows.addEventListener('input', event => {
    const input = event.target.closest('[data-token]');
    if (input) tokenValues.set(input.dataset.token, input.value);
  });

  function readTokens() {
    const args = {};
    for (const input of tokenRows.querySelectorAll('[data-token]')) {
      const raw = input.value.trim();
      if (!raw) continue;
      const kind = input.dataset.kind;
      if (kind === 'number' || kind === 'integer') {
        const n = Number(raw);
        if (!Number.isFinite(n)) throw new Error(`${input.dataset.token} must be a number.`);
        args[input.dataset.token] = n;
      } else if (kind === 'boolean') {
        if (!/^(true|false)$/i.test(raw)) throw new Error(`${input.dataset.token} must be true or false.`);
        args[input.dataset.token] = /^true$/i.test(raw);
      } else {
        args[input.dataset.token] = input.value;
      }
    }
    return args;
  }

  async function runTest() {
    const ws = getWorkspace();
    if (!ws || ws.role !== 'owner') return;
    let args;
    try {
      args = readTokens();
    } catch (error) {
      testStatus.textContent = error.message;
      return;
    }
    testStatus.textContent = '';
    if (!(await save())) {
      if (!errorEl.hidden) testStatus.textContent = 'The action couldn’t be saved, so nothing was tested. See the error below.';
      return;
    }
    renderTest();
    const target = action;
    const preview = f.testMode.value === 'preview' || previewOnly(target);
    testBtn.disabled = true;
    testStatus.textContent = 'Running…';
    try {
      const result = await api(`/api/workspaces/${ws.id}/ai-agent/actions/${target.id}/test`, 'POST', { arguments: args, preview });
      if (action?.id !== target.id) return;
      testStatus.textContent = result.preview
        ? 'Preview only. No request was sent.'
        : `${result.ok ? 'Succeeded' : 'Failed'} in ${result.latencyMs} ms`;
      testOutput.textContent = JSON.stringify(result.output ?? { error: result.error }, null, 2);
      if (result.ok) tested = true;
      if (result.ok && !result.preview) {
        lastOutput = result.output;
        outputBase = target.responsePath || '';
      }
      updateChecks();
      onChange();
    } catch (error) {
      if (action?.id === target.id) testStatus.textContent = error.message;
    } finally {
      testBtn.disabled = false;
    }
  }
  testBtn.addEventListener('click', () => void runTest());

  // ----- Data access ------------------------------------------------------------------------
  function renderDataAccess() {
    const limited = f.dataAccess.value === 'limited';
    $('#ai-action-response-path-row').hidden = !limited;
    const path = f.responsePath.value.trim();
    const rows = responseFields(lastOutput, outputBase);
    fieldsTable.hidden = !rows.length;
    fieldsHint.textContent = !rows.length
      ? 'Run a live test response to see the response fields and their sizes.'
      : outputBase ? `This test returned only “${outputBase}”, the part the AI Agent receives now.`
        : limited ? 'Select the field the AI Agent should receive.' : '';
    fieldsHint.hidden = !fieldsHint.textContent;
    fieldRows.innerHTML = rows.map(row => `
      <button class="ai-action-table-row ai-action-field-row" type="button" data-path="${escape(row.path)}"
        aria-pressed="${limited && path === row.path}" ${limited ? '' : 'disabled'}>
        <span>${escape(row.path)}</span><span>${escape(describeValue(row.value))}</span><span>${formatSize(row.size)}</span>
      </button>`).join('');
    let selected;
    if (lastOutput !== undefined) {
      if (!limited || !path || path === outputBase) selected = lastOutput;
      else if (outputBase && path.startsWith(outputBase + '.')) selected = pickPath(lastOutput, path.slice(outputBase.length + 1));
      else if (!outputBase) selected = pickPath(lastOutput, path);
    }
    const size = selected === undefined ? null : textSize(selected);
    sizeLabel.textContent = size === null ? '–' : `~${formatSize(size)} / ${formatSize(RESULT_LIMIT)}`;
    sizeFill.style.setProperty('width', size === null ? '0%' : Math.min(100, (size / RESULT_LIMIT) * 100).toFixed(1) + '%');
    sizeFill.parentElement.classList.toggle('is-over', size !== null && size > RESULT_LIMIT);
  }

  fieldRows.addEventListener('click', event => {
    const row = event.target.closest('[data-path]');
    if (!row || row.disabled) return;
    f.responsePath.value = row.dataset.path;
    markDirty();
    renderDataAccess();
  });

  // ----- Dirty tracking and save -----------------------------------------------------------
  const untracked = el => el.name === 'testMode' || el.closest('#ai-action-test-tokens');
  form.addEventListener('input', event => {
    if (untracked(event.target)) return;
    markDirty();
    if (event.target.matches('[data-pair-key]')) updateCounts();
    else updateUnused();
    if (!$('#ai-action-step-test').hidden) renderRequest();
  });
  form.addEventListener('change', event => {
    if (untracked(event.target)) return;
    markDirty();
    if (event.target.name === 'dataAccess') {
      if (event.target.value === 'full') f.responsePath.value = '';
      renderDataAccess();
    }
  });
  form.addEventListener('submit', event => event.preventDefault());

  function buildPayload() {
    const parseBody = () => {
      const raw = f.bodyTemplate.value.trim();
      if (!raw) return {};
      try { return JSON.parse(raw); } catch { throw new Error('The JSON body must be valid JSON.'); }
    };
    return {
      name: f.name.value,
      label: f.label.value,
      description: f.description.value,
      httpMethod: f.httpMethod.value,
      timeoutMs: Number(f.timeoutMs.value),
      urlTemplate: f.urlTemplate.value,
      authType: f.authType.value,
      authHeaderName: f.authHeaderName.value,
      authSecret: f.authSecret.value,
      clearAuthSecret: f.clearAuthSecret.checked,
      inputSchema: readSchema(),
      identityMode: f.identityMode.value,
      signingSecret: f.identityMode.value === 'signed' ? f.signingSecret.value : '',
      clearSigningSecret: f.clearSigningSecret.checked,
      procedureId: procedureOnly.checked ? Number(f.procedureId.value) || null : null,
      requireConfirmation: f.requireConfirmation.checked,
      confirmationText: f.confirmationText.value,
      resultBindings: readBindings(),
      queryParams: objectFromPairs(pairs(paramRows), 'parameter'),
      headers: objectFromPairs(pairs(headerRows), 'header'),
      bodyTemplate: parseBody(),
      responsePath: f.dataAccess.value === 'limited' ? f.responsePath.value : '',
      enabled: enabledSwitch.checked,
    };
  }

  async function save() {
    if (action && !dirty) return true;
    const ws = getWorkspace();
    if (!ws || ws.role !== 'owner' || saving) return false;
    showError('');
    for (const [name, key] of [['name', 'general'], ['description', 'general'], ['urlTemplate', 'api'], ['timeoutMs', 'api']]) {
      if (f[name].checkValidity()) continue;
      setStep(key);
      if (key === 'api') showSubtab(form.querySelector('[data-subtabs="request"]'), name === 'timeoutMs' ? 'auth' : 'params');
      f[name].reportValidity();
      return false;
    }
    let payload;
    try {
      payload = buildPayload();
    } catch (error) {
      showError(error.message);
      return false;
    }
    saving = true;
    form.classList.add('is-saving');
    const targetId = ws.id;
    try {
      const created = !action;
      if (created) listed = false;
      const result = created
        ? await api(`/api/workspaces/${targetId}/ai-agent/actions`, 'POST', payload)
        : await api(`/api/workspaces/${targetId}/ai-agent/actions/${action.id}`, 'PUT', payload);
      if (getWorkspace()?.id !== targetId || !isOpen()) return false;
      action = result.action;
      dirty = false;
      leaveArmed = false;
      f.authSecret.value = '';
      f.signingSecret.value = '';
      f.clearAuthSecret.checked = false;
      f.clearSigningSecret.checked = false;
      title.textContent = action.label || action.name;
      moreBtn.hidden = false;
      updatePolicy();
      updateChecks();
      notice(created ? 'Action created' : 'Action saved');
      onChange();
      return true;
    } catch (error) {
      if (getWorkspace()?.id === targetId) showError(error.message);
      return false;
    } finally {
      saving = false;
      form.classList.remove('is-saving');
    }
  }

  enabledSwitch.addEventListener('change', async () => {
    const ws = getWorkspace();
    if (!action || !ws || ws.role !== 'owner') return;
    const target = action;
    try {
      const result = await api(`/api/workspaces/${ws.id}/ai-agent/actions/${target.id}`, 'PUT', { enabled: enabledSwitch.checked });
      if (action?.id === target.id) action = { ...action, enabled: result.action.enabled };
      notice(result.action.enabled ? 'Action enabled' : 'Action disabled');
      onChange();
    } catch (error) {
      if (action?.id === target.id) enabledSwitch.checked = Boolean(action.enabled);
      notice(error.message);
    }
  });

  deleteBtn.addEventListener('click', async () => {
    const ws = getWorkspace();
    closeMenus();
    if (!action || !ws || ws.role !== 'owner') return;
    deleteBtn.disabled = true;
    try {
      await api(`/api/workspaces/${ws.id}/ai-agent/actions/${action.id}`, 'DELETE');
      close();
      notice('Action deleted');
      onChange();
    } catch (error) {
      notice(error.message);
    } finally {
      deleteBtn.disabled = false;
    }
  });

  backBtn.addEventListener('click', () => {
    if (dirty && owner && !leaveArmed) {
      leaveArmed = true;
      notice('You have unsaved changes. Select Continue to save them, or Back again to discard them.');
      return;
    }
    close();
  });

  // ----- Open and close ----------------------------------------------------------------------
  function fill(target) {
    const a = target || {};
    form.reset();
    f.name.value = a.name || '';
    f.label.value = a.label || '';
    f.description.value = a.description || '';
    procedureOnly.checked = Boolean(a.procedureId);
    procedureOptions(a.procedureId);
    f.requireConfirmation.checked = Boolean(a.requireConfirmation);
    f.confirmationText.value = a.confirmationText || '';
    f.httpMethod.value = a.httpMethod || 'GET';
    f.urlTemplate.value = a.urlTemplate || '';
    f.timeoutMs.value = String(a.timeoutMs || 10_000);
    f.authType.value = a.authType || 'none';
    f.authHeaderName.value = a.authHeaderName || '';
    f.identityMode.value = a.identityMode || 'none';
    rawSchema.hidden = true;
    inputRows.replaceChildren();
    for (const row of rowsFromSchema(a.inputSchema || EMPTY_SCHEMA)) appendInput(row);
    setSchemaMode(false);
    paramRows.replaceChildren();
    headerRows.replaceChildren();
    for (const [k, v] of Object.entries(a.queryParams || {})) appendPair(paramRows, k, v);
    for (const [k, v] of Object.entries(a.headers || {})) appendPair(headerRows, k, v);
    const body = a.bodyTemplate;
    f.bodyTemplate.value = body && typeof body === 'object' && !Object.keys(body).length ? '' : body == null ? '' : JSON.stringify(body, null, 2);
    f.responsePath.value = a.responsePath || '';
    radio('dataAccess', a.responsePath ? 'limited' : 'full');
    radio('testMode', 'live');
    enabledSwitch.checked = target ? Boolean(a.enabled) : true;
    bindingRows.replaceChildren();
    for (const binding of a.resultBindings || []) appendBinding(binding);
    $('.ai-action-advanced').open = Boolean(a.resultBindings?.length);
    for (const group of form.querySelectorAll('[data-subtabs]')) showSubtab(group, group.querySelector('[data-subtab]').dataset.subtab);
    title.textContent = target ? (a.label || a.name) : 'New action';
    moreBtn.hidden = !target;
    testOutput.textContent = 'Press “Test response” to see the result';
    testStatus.textContent = '';
    tokenValues.clear();
    showError('');
    updatePolicy();
    updateCounts();
  }

  function open(target = null, step = 'general') {
    action = target;
    listed = Boolean(target);
    dirty = false;
    leaveArmed = false;
    tested = Boolean(target);
    lastOutput = undefined;
    outputBase = '';
    closeMenus();
    fill(target);
    editor.hidden = false;
    panel.classList.add('is-editing-action');
    placeChat(true);
    setStep(step);
    root.querySelector('.ai-agent-body').scrollTop = 0;
    (target ? backBtn : f.name).focus({ preventScroll: true });
  }

  function close() {
    if (!isOpen()) return;
    editor.hidden = true;
    panel.classList.remove('is-editing-action');
    placeChat(false);
    closeMenus();
    action = null;
    dirty = false;
    leaveArmed = false;
    lastOutput = undefined;
    showError('');
    onClose?.();
  }

  function render({ actions, procedures: procs, isOwner, byokEnabled }) {
    actionsList = actions || [];
    procedures = procs || [];
    owner = isOwner;
    secretNote.hidden = Boolean(byokEnabled);
    if (!isOpen()) return;
    if (!owner) return close();
    if (action) {
      const fresh = actionsList.find(a => a.id === action.id);
      if (!fresh && listed) {
        notice('This action was deleted.');
        return close();
      }
      if (fresh) {
        listed = true;
        if (!dirty) action = fresh;
        enabledSwitch.checked = Boolean(fresh.enabled);
      }
    }
    const selected = f.procedureId.value;
    procedureOptions(selected);
    updatePolicy();
  }

  return {
    open,
    close,
    render,
    isOpen,
    tabChanged(tab) { placeChat(tab === 'actions'); },
  };
}
