import { showSettingsEditor } from './workspace-settings.js';
import { initCompanies } from './companies.js';
import { initContactTagManager } from './contact-tags.js';
import { companyFilterFields } from './company-fields.js';
import { contactFilterGroups, segmentFilter, filterDepth, filterLimit, filterOperators } from './contact-filters.js';
import { peopleIcon } from './contact-fields.js';

const $ = selector => document.querySelector(selector);
const emptyGroup = () => ({ match: 'all', rules: [] });
const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const defaultColumns = ['contact:email', 'contact:store', 'contact:externalId', 'contact:role', 'contact:lastSeenAt', 'contact:firstSeenAt'];
const numeric = new Set(['number', 'count', 'days', 'duration', 'member']);
const formatCount = new Intl.NumberFormat();
const exportDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const importFields = [
  { id: 'contactId', label: 'Contact ID' }, { id: 'externalId', label: 'User ID' },
  { id: 'email', label: 'Email' }, { id: 'name', label: 'Name' },
  { id: 'phone', label: 'Phone' }, { id: 'signedUpAt', label: 'Signed up' },
];
const importNames = new Map(Object.entries({ contactid: 'contactId', userid: 'externalId', email: 'email',
  emailaddress: 'email', name: 'name', fullname: 'name', phone: 'phone', phonenumber: 'phone',
  signedup: 'signedUpAt', signedupat: 'signedUpAt', signupdate: 'signedUpAt' }));
const fieldName = label => label.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function initContactDirectory({ api, escape, avatar, icon, notice, newMessage }) {
  const view = $('#contacts-view');
  const builder = $('#people-filters');
  const search = $('#contacts-search');
  const sort = $('#contact-sort');
  const results = $('#contacts-results');
  const picker = $('#contact-filter-picker');
  const pickerSearch = $('#filter-picker-search');
  const ruleEditor = $('#contact-rule-editor');
  const ruleForm = $('#contact-rule-form');
  const columnPopup = $('#contact-column-picker');
  const columnSearch = $('#contact-column-search');
  const popovers = [picker, ruleEditor, columnPopup];
  const editor = $('#segment-editor');
  const form = $('#segment-form');
  const segmentList = $('#segment-list');
  const save = $('#save-contact-segment');
  const importDialog = $('#contact-import-dialog');
  const importForm = $('#contact-import-form');
  const importFile = $('#contact-import-file');
  const importButton = $('#run-contact-import');
  const exportDialog = $('#contact-export-dialog');
  const exportForm = $('#contact-export-form');
  const exportButton = $('#start-contact-export');
  const bulkDialog = $('#contact-bulk-dialog');
  const bulkConfirm = $('#confirm-contact-bulk');
  const checked = new Set();
  let workspace;
  let showingCompanies = false;
  let archivedContacts = false;
  let matchingTotal = 0;
  let bulkReview;
  let bulkBusy = false;
  let columnIds = defaultColumns;
  let columnKey;
  let filter;
  let selected;
  let selectDefaultSegment;
  let catalog;
  let catalogSignature;
  let fields;
  let groups;
  let page;
  let request = 0;
  let catalogRequest = 0;
  let timer;
  let pickerTarget;
  let ruleDraft;
  let popupAnchor;
  let editingSegment;
  let deleting;
  let busy = false;
  let resultsMarkup;
  let segmentMarkup;
  let csvSource;
  let importRequest = 0;
  let exportRequest = 0;
  let exportTimer;
  let exportDialogSession;

  const path = resource => '/api/workspaces/' + workspace.id + '/' + resource;
  const currentOptions = field => filterOperators[field?.type] || [];
  const currentOperator = rule => currentOptions(fields.get(rule.field)).find(op => op.id === rule.operator);
  const options = (items, current) => items.map(item =>
    `<option value="${escape(item.id)}" ${String(item.id) === String(current ?? '') ? 'selected' : ''}>${escape(item.label)}</option>`).join('');

  function setError(selector, message = '') {
    const element = $(selector);
    element.textContent = message;
    element.hidden = !message;
  }

  function content(element, markup) {
    element.innerHTML = markup;
  }

  function renderOptions() {
    groups = [
      ...contactFilterGroups,
      { title: 'Company attributes', fields: companyFilterFields },
      { title: 'Custom attributes', fields: catalog.attributes.map(field => ({ ...field, id: 'attribute:' + field.id })) },
      { title: 'Events', fields: catalog.events.map(name => ({ id: 'event:' + name, label: name, type: 'event' })) },
      { title: 'Segments', fields: [segmentFilter] },
    ];
    fields = new Map(groups.flatMap(group => group.fields.map(field => [field.id, field])));
  }

  function at(path) {
    return path === '' ? filter : path.split('.').reduce((node, index) => node.rules[Number(index)], filter);
  }

  function parentOf(path) {
    const split = path.split('.');
    return [at(split.slice(0, -1).join('.')), Number(split.at(-1))];
  }

  function operands(rule, field, input, path) {
    if (!input) return '';
    if (['option', 'member', 'segment'].includes(input)) {
      let items;
      if (input === 'option') items = field.options.map(option => ({ id: option, label: option }));
      if (input === 'member') items = catalog.members.map(member => ({ id: member.id, label: member.name }));
      if (input === 'segment') items = catalog.segments.filter(segment => segment.id !== selected?.id || segment.id === rule.value)
        .map(segment => ({ id: segment.id, label: segment.name }));
      if (rule.value !== undefined && !items.some(item => item.id === rule.value)) items.unshift({ id: rule.value, label: 'Unavailable' });
      return `<select data-value="${path}" aria-label="Value for ${escape(field.label)}">${options([{ id: '', label: 'Choose…' }, ...items], rule.value)}</select>`;
    }
    const type = input === 'date' ? 'date' : numeric.has(input) ? 'number' : 'text';
    const bounds = { number: 'step="any"', count: 'min="0" step="1"', days: 'min="-365000" max="365000" step="1"',
      duration: 'min="1" max="365000" step="1"', date: 'min="1000-01-01" max="9999-12-31"', text: 'maxlength="2048" placeholder="Enter a value"' };
    return `<input type="${type}" data-value="${path}" aria-label="Value for ${escape(field.label)}" value="${escape(rule.value)}" ${bounds[input]}>`;
  }

  function ruleCount(group) {
    return group.rules.reduce((total, rule) => total + 1 + (rule.rules ? ruleCount(rule) : 0), 0);
  }

  function operandLabel(rule, operator) {
    const value = rule.value;
    if (value === undefined || value === '') return '';
    if (operator?.input === 'segment') return catalog.segments.find(row => row.id === value)?.name || 'Unavailable segment';
    if (operator?.input === 'member') return catalog.members.find(row => row.id === value)?.name || 'Unavailable teammate';
    if (operator?.input === 'date' && Number.isFinite(Date.parse(value)))
      return formatDate.format(new Date(value + 'T12:00:00'));
    return String(value);
  }

  function chipDescription(rule) {
    const condition = currentOperator(rule);
    const value = operandLabel(rule, condition);
    const label = condition?.label.toLowerCase() || '';
    return label.includes('…') ? label.replace('…', value) : [label, value].filter(Boolean).join(' ');
  }

  function renderGroup(group, path, depth, limit) {
    const prefix = path ? path + '.' : '';
    const conjunction = group.match === 'all' ? 'AND' : 'OR';
    const rows = group.rules.map((rule, index) => {
      const key = prefix + index;
      const separator = index === 0 ? '' : index === 1 ? `<select class="filter-join desk-control-compact" data-match="${path}"
        aria-label="Match conditions in ${depth ? 'group ' + path : 'main group'}">${options([{ id: 'all', label: 'AND' }, { id: 'any', label: 'OR' }], group.match)}</select>` :
          '<span class="filter-join-label">' + conjunction + '</span>';
      if (rule.rules) return separator + renderGroup(rule, key, depth + 1, limit);
      const field = fields.get(rule.field);
      const label = field ? field.label + (field.archived ? ' (archived)' : '') : 'Unavailable field';
      const condition = chipDescription(rule);
      const chipIcon = field?.type === 'date' || field?.type === 'event' ? 'clock' : field?.type === 'segment' ? 'people' : 'sort';
      return `${separator}<div class="filter-chip">
        <button type="button" class="filter-chip-main" data-edit-rule="${key}" aria-haspopup="dialog" aria-label="Edit ${escape(label)} filter" title="${escape([label, condition].join(' '))}">
          ${icon(chipIcon)}<span><strong>${escape(label)}</strong>${condition ? ' ' + escape(condition) : ''}</span>
        </button>
        <button class="filter-chip-remove" type="button" data-remove-filter="${key}" title="Remove filter" aria-label="Remove ${escape(label)} filter">${icon('close')}</button>
      </div>`;
    }).join('');
    const clear = depth ? `<button type="button" class="filter-group-remove" data-remove-filter="${path}" aria-label="Remove filter group" title="Remove filter group">${icon('close')}</button>` : '';
    return `<div class="filter-group ${depth ? 'nested-filter-group' : ''}">
      <div class="filter-chip-row">${rows}${clear}</div>
      <div class="filter-group-actions">
        <button class="filter-text-action" type="button" data-add-filter="${path}" aria-haspopup="dialog" ${limit ? 'disabled' : ''}>＋ Add filter</button>
        ${depth < filterDepth ? `<button class="filter-text-action filter-add-group" type="button" data-add-group="${path}" ${limit ? 'disabled' : ''}>＋ Add group</button>` : ''}
      </div>
    </div>`;
  }

  function renderBuilder() {
    const focus = document.activeElement;
    const entry = focus && builder.contains(focus) ? Object.entries(focus.dataset)[0] : null;
    content(builder, renderGroup(filter, '', 0, ruleCount(filter) >= filterLimit));
    if (entry) {
      const [key, value] = entry;
      const replacement = [...builder.querySelectorAll('input, select, button')].find(element => element.dataset[key] === value);
      replacement?.focus({ preventScroll: true });
    }
  }

  function renderSidebar() {
    const order = ['all-users', 'all-leads', 'active', 'new'];
    const icons = { '': icon('people'), 'all-users': icon('user'), 'all-leads': peopleIcon('lead'), active: icon('clock'), new: peopleIcon('sparkle') };
    const saved = segment => /^\d+$/.test(segment.id);
    const rank = segment => (order.indexOf(segment.id) + order.length + 1) % (order.length + 1);
    const link = entry => `<button class="segment-link" type="button" data-segment="${escape(entry.id)}"
      aria-pressed="${!showingCompanies && !archivedContacts && entry.id === (selected?.id || '')}" title="${escape(entry.name)}">${icons[entry.id] || peopleIcon('filter')}<span>${escape(entry.name)}</span></button>`;
    const builtIn = catalog.segments.filter(segment => !saved(segment)).sort((a, b) => rank(a) - rank(b));
    const custom = catalog.segments.filter(saved);
    const markup = [{ name: 'All contacts', id: '' }, ...builtIn].map(link).join('') +
      '<h3 class="desk-nav-heading segment-group-heading">Segments</h3>' +
      (custom.length ? custom.map(link).join('') : '<p class="segment-empty">Filter contacts, then save the view as a segment.</p>');
    if (segmentMarkup !== markup) {
      const focus = segmentList.contains(document.activeElement) ? document.activeElement.dataset.segment : undefined;
      content(segmentList, markup);
      segmentMarkup = markup;
      if (focus !== undefined) [...segmentList.querySelectorAll('[data-segment]')].find(item => item.dataset.segment === focus)?.focus({ preventScroll: true });
    }
    $('#people-title').textContent = archivedContacts ? 'Archived contacts' : selected?.name || 'All contacts';
    $('#show-archived-contacts').setAttribute('aria-pressed', String(!showingCompanies && archivedContacts));
  }

  function readyFilter(group) {
    return { match: group.match, rules: group.rules.flatMap(rule => {
      if (rule.rules) {
        const child = readyFilter(rule);
        return child.rules.length ? [child] : [];
      }
      const operator = currentOperator(rule);
      if (!operator || (operator.input && (rule.value === undefined || rule.value === '' || (typeof rule.value === 'string' && !rule.value.trim())))) return operator ? [] : [rule];
      return [rule];
    }) };
  }

  function renderActions() {
    const valid = filter.rules.length > 0 && ruleCount(filter) === ruleCount(readyFilter(filter));
    const dirty = JSON.stringify(filter) !== JSON.stringify(selected?.filter || emptyGroup());
    $('#message-contact-segment').hidden = archivedContacts || !selected || dirty || Boolean(search.value.trim());
    $('#segment-actions').hidden = !selected && !filter.rules.length;
    $('#reset-contact-filters').hidden = !dirty;
    $('#edit-contact-segment').hidden = !selected?.canEdit || dirty;
    save.hidden = !dirty || !filter.rules.length;
    save.disabled = !valid;
    save.textContent = selected?.canEdit ? 'Save changes' : 'Save segment';
  }

  function contactColumn(field) {
    return field && !field.archived && field.id !== 'contact:name' && (field.id.startsWith('contact:') || field.id.startsWith('attribute:'));
  }

  $('#message-contact-segment').addEventListener('click', () => {
    if (selected) newMessage(selected);
  });

  function displayedColumns() {
    return columnIds.map(id => fields.get(id)).filter(contactColumn);
  }

  function displayCell(field, entry) {
    const value = entry.values?.[field.id];
    if (value === undefined || value === null || value === '') return '—';
    if (field.key === 'role') return '<span class="contact-type" data-type="' + escape(String(value).toLowerCase()) + '">' + escape(value) + '</span>';
    if (field.type === 'boolean') return value ? 'Yes' : 'No';
    if (field.type === 'member') return escape(catalog.members.find(member => member.id === value)?.name || '—');
    if (field.type === 'number') return formatCount.format(value);
    if (field.type === 'date' && Number.isFinite(Date.parse(value))) {
      const timestamp = Date.parse(value);
      const age = (Date.now() - timestamp) / 86_400_000;
      const label = ['lastSeenAt', 'firstSeenAt'].includes(field.key) && Math.abs(age) < 365
        ? relative.format(-Math.floor(age), 'day') : formatDate.format(new Date(timestamp));
      return '<time title="' + escape(formatDate.format(new Date(timestamp))) + '">' + escape(label) + '</time>';
    }
    const label = escape(Array.isArray(value) ? value.join(', ') : value);
    return `<span class="contact-cell-value" title="${label}">${label}</span>`;
  }

  function bulkActions() {
    const owner = workspace?.role === 'owner';
    const count = checked.size;
    $('#contact-bulk-actions').hidden = !count;
    $('#contact-selection-count').textContent = count ? count + ' selected' : '';
    $('#message-selected-contacts').hidden = !count || archivedContacts;
    $('#archive-selected-contacts').hidden = !owner || !count;
    $('#archive-selected-contacts').textContent = archivedContacts ? 'Restore selected' : 'Archive selected';
    $('#archive-matching-contacts').hidden = !owner || !matchingTotal;
    $('#archive-matching-contacts').textContent = (archivedContacts ? 'Restore all ' : 'Archive all ') + formatCount.format(matchingTotal) + ' matches';
    $('#clear-contact-selection').hidden = !count;
  }

  function resetSelection() {
    checked.clear();
    for (const box of results.querySelectorAll('[data-select-contact], [data-select-page]')) {
      box.checked = false;
      box.closest('tbody tr')?.classList.remove('is-selected');
    }
    bulkActions();
  }

  function showResults({ contacts, total, workspaceTotal, page: current, pageSize }) {
    page = current;
    matchingTotal = total;
    bulkActions();
    $('#contacts-count').textContent = total === workspaceTotal
      ? formatCount.format(total) + (total === 1 ? ' contact' : ' contacts')
      : formatCount.format(total) + ' of ' + formatCount.format(workspaceTotal) + ' contacts';
    const columns = displayedColumns();
    const selectable = !archivedContacts || workspace.role === 'owner';
    const pageChecked = contacts.length > 0 && contacts.every(entry => checked.has(entry.id));
    const filtered = Boolean(search.value.trim() || filter.rules.length);
    const markup = contacts.length ? `<table class="people-table contacts-table">
      <thead><tr>${selectable ? `<th scope="col" class="people-select"><input type="checkbox" data-select-page aria-label="Select all contacts on this page"${pageChecked ? ' checked' : ''}></th>` : ''}<th scope="col">Name</th>${columns.map(field => '<th scope="col">' + escape(field.label) + '</th>').join('')}<th scope="col" class="people-conversation">Conversation</th></tr></thead>
      <tbody>${contacts.map(entry => `<tr${checked.has(entry.id) ? ' class="is-selected"' : ''}>${selectable ? `<td class="people-select"><input type="checkbox" data-select-contact="${entry.id}" aria-label="Select ${escape(entry.name)}"${checked.has(entry.id) ? ' checked' : ''}></td>` : ''}<th scope="row"><button class="contact-link" type="button" data-edit-contact="${entry.id}">${avatar(entry.name, 'tone-' + Number(entry.color), entry.avatarUrl)}<span>${escape(entry.name)}</span></button></th>
        ${columns.map(field => '<td>' + displayCell(field, entry) + '</td>').join('')}
        <td class="people-conversation">${entry.conversationId == null ? '<span class="contact-cell-muted">—</span>' : `<button class="button icon-button contact-chat-button" type="button" data-conversation="${entry.conversationId}" title="Open conversation" aria-label="Open conversation with ${escape(entry.name)}">${icon('chat')}</button>`}</td></tr>`).join('')}</tbody>
    </table>` : `<div class="desk-empty contacts-empty"><span class="desk-empty-icon">${archivedContacts ? peopleIcon('archive') : icon('people')}</span>
      <h3>${filtered ? 'No contacts match these filters' : archivedContacts ? 'No archived contacts' : 'No contacts yet'}</h3>
      <p>${filtered ? 'Try removing a filter or searching for something else.' : archivedContacts ? 'Contacts you archive appear here and can be restored at any time.' : 'Contacts appear here when customers start a conversation, or when you add or import them.'}</p></div>`;
    if (resultsMarkup !== markup) {
      content(results, markup);
      resultsMarkup = markup;
    }
    const offset = (page - 1) * pageSize;
    $('#people-pagination').hidden = total <= pageSize;
    $('#people-page-range').textContent = formatCount.format(offset + 1) + '–' +
      formatCount.format(offset + contacts.length) + ' of ' + formatCount.format(total);
    $('#previous-contacts').disabled = page <= 1;
    $('#next-contacts').disabled = offset + contacts.length >= total;
  }

  // A background search (a refresh for new activity) waits behind searches people typed, on the server and here:
  // while a search is out, a refresh only runs once it's back, so refreshes can't pile up.
  let outstanding = 0;
  let refreshAfter = false;
  async function runSearch({ background = false } = {}) {
    if (!workspace || view.hidden || showingCompanies) return;
    if (background && outstanding) {
      refreshAfter = true;
      return;
    }
    const sequence = ++request;
    outstanding++;
    try {
      const data = await api(path('contacts/search'), 'POST', {
        filter: readyFilter(filter), query: search.value, sort: sort.value, page, archived: archivedContacts, columns: displayedColumns().map(field => field.id),
        ...(background && { background: true }),
      });
      if (sequence !== request || view.hidden || showingCompanies) return;
      setError('#contact-search-error');
      showResults(data);
    } catch (error) {
      if (sequence !== request || view.hidden || showingCompanies) return;
      if ([401, 409].includes(error.status)) throw error;
      setError('#contact-search-error', error.message || 'Could not load contacts.');
      results.replaceChildren();
      resultsMarkup = undefined;
      $('#contacts-count').textContent = 'Contacts';
      $('#people-pagination').hidden = true;
    } finally {
      if (!--outstanding && refreshAfter) {
        refreshAfter = false;
        runSearch({ background: true }).catch(error => notice(error.message));
      }
    }
  }

  function schedule(delay = 0) {
    request++;
    clearTimeout(timer);
    timer = setTimeout(() => runSearch().catch(error => notice(error.message)), delay);
  }

  function changed({ rebuild = true } = {}) {
    matchingTotal = 0;
    resetSelection();
    if (rebuild) renderBuilder();
    renderActions();
    page = 1;
    schedule();
  }

  async function reload({ background = false } = {}) {
    if (!workspace || view.hidden) return;
    if (showingCompanies) return companies.reload({ background: true });
    const sequence = ++catalogRequest;
    const updated = await api(path('contact-segments'));
    if (sequence !== catalogRequest || view.hidden) return;
    const signature = JSON.stringify(updated);
    if (signature !== catalogSignature) {
      const old = selected;
      if (old) {
        const fresh = updated.segments.find(segment => segment.id === old.id);
        if (!fresh) {
          selected = undefined;
          if (JSON.stringify(filter) === JSON.stringify(old.filter)) filter = emptyGroup();
        } else if (JSON.stringify(filter) === JSON.stringify(old.filter) && !editor.open) {
          selected = fresh;
          filter = structuredClone(fresh.filter);
        }
      }
      catalog = updated;
      catalogSignature = signature;
      if (selectDefaultSegment) {
        selectDefaultSegment = false;
        selected = catalog.segments.find(segment => segment.id === 'active');
        if (selected) filter = structuredClone(selected.filter);
      }
      renderOptions();
      renderSidebar();
      if (!popupOpen()) renderBuilder();
      renderActions();
      if (picker.matches(':popover-open')) renderPicker();
    }
    await runSearch({ background });
  }

  function setCompanyPane(show) {
    hidePopups();
    showingCompanies = show;
    $('#company-pane').hidden = !show;
    $('#contact-people-pane').hidden = show;
    $('#show-companies').setAttribute('aria-pressed', String(show));
    if (show) {
      request++;
      catalogRequest++;
      renderSidebar();
      companies.reload().catch(error => notice(error.message));
    }
  }

  function choose(id, archived = false) {
    setCompanyPane(false);
    archivedContacts = archived;
    selectDefaultSegment = false;
    selected = catalog.segments.find(item => item.id === id);
    filter = selected ? structuredClone(selected.filter) : emptyGroup();
    search.value = '';
    renderSidebar();
    changed();
  }

  function renderPicker() {
    const query = pickerSearch.value.trim().toLowerCase();
    const matches = groups.map(group => ({ ...group, fields: group.fields.filter(field => !field.archived &&
      (field.label + ' ' + group.title).toLowerCase().includes(query)) })).filter(group => group.fields.length);
    content($('#filter-picker-results'), matches.map(group => `<section><h3>${escape(group.title)}</h3>
      ${group.fields.map(field => `<button class="filter-choice" type="button" data-pick-field="${escape(field.id)}">${escape(field.label)}</button>`).join('')}</section>`).join('') ||
      '<p class="list-empty">No filters match your search.</p>');
  }

  function popupOpen() {
    return popovers.some(element => element.matches(':popover-open'));
  }

  function hidePopups() {
    for (const el of popovers) if (el.matches(':popover-open')) el.hidePopover();
  }

  function placePopup(el) {
    if (!popupAnchor?.isConnected) return;
    const box = popupAnchor.getBoundingClientRect();
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const gutter = 10;
    const bottom = box.bottom + 6;
    const top = box.top - height - 6;
    const y = bottom + height > innerHeight - gutter && top >= gutter ? top : Math.min(bottom, innerHeight - height - gutter);
    el.style.left = Math.max(gutter, Math.min(box.left, innerWidth - width - gutter)) + 'px';
    el.style.top = Math.max(gutter, y) + 'px';
  }

  function renderColumnOptions() {
    const filter = columnSearch.value.trim().toLowerCase();
    const choices = [...fields.values()].filter(field => contactColumn(field) && field.label.toLowerCase().includes(filter))
      .sort((a, b) => Number(columnIds.includes(b.id)) - Number(columnIds.includes(a.id)) || a.label.localeCompare(b.label));
    $('#contact-column-options').innerHTML = choices.map(field => `<label><input type="checkbox" data-column="${escape(field.id)}"
      ${columnIds.includes(field.id) ? 'checked' : ''} ${!columnIds.includes(field.id) && displayedColumns().length >= 12 ? 'disabled' : ''}>
      ${escape(field.label)}</label>`).join('') || '<p class="list-empty">No columns match.</p>';
  }

  $('#contact-columns-button').addEventListener('click', event => {
    columnSearch.value = '';
    renderColumnOptions();
    showPopup(columnPopup, event.currentTarget);
    columnSearch.focus({ preventScroll: true });
  });
  columnSearch.addEventListener('input', () => { renderColumnOptions(); placePopup(columnPopup); });
  $('#contact-column-options').addEventListener('change', ({ target }) => {
    const id = target.dataset.column;
    if (!id) return;
    const current = displayedColumns().map(field => field.id);
    columnIds = target.checked ? [...current, id] : current.filter(column => column !== id);
    try { localStorage.setItem(columnKey, JSON.stringify(columnIds)); } catch { /* Selection is retained for this tab. */ }
    const limit = columnIds.length >= 12;
    for (const box of columnPopup.querySelectorAll('[data-column]')) box.disabled = !box.checked && limit;
    schedule();
  });

  function showPopup(el, anchor) {
    hidePopups();
    popupAnchor = anchor;
    el.showPopover({ source: anchor });
    placePopup(el);
  }

  function openPicker(path, replace, anchor) {
    pickerTarget = { path, replace };
    pickerSearch.value = '';
    renderPicker();
    showPopup(picker, anchor);
    pickerSearch.focus({ preventScroll: true });
  }

  function operatorGroups(field) {
    const choices = currentOptions(field);
    if (field.type !== 'date') return [{ choices }];
    return [
      { label: 'Relative date', choices: choices.filter(op => op.input === 'days') },
      { label: 'Calendar date', choices: choices.filter(op => op.input === 'date') },
      { label: 'Value', choices: choices.filter(op => !op.input) },
    ];
  }

  function renderRuleEditor() {
    const field = fields.get(ruleDraft.rule.field);
    const current = currentOperator(ruleDraft.rule);
    $('#contact-rule-title').textContent = field?.label || 'Unavailable field';
    const list = $('#contact-rule-choices');
    if (!field) {
      list.innerHTML = '<p class="list-empty">Choose an available field.</p>';
      ruleForm.querySelector('[type="submit"]').disabled = true;
      return;
    }
    ruleForm.querySelector('[type="submit"]').disabled = Boolean(field.archived);
    list.innerHTML = operatorGroups(field).map(({ label, choices }) => `<fieldset class="filter-operator-group">
      ${label ? '<legend>' + label + '</legend>' : '<legend class="visually-hidden">Operator</legend>'}
      ${choices.map(op => {
        const active = op.id === current?.id;
        const name = op.input === 'days' ? { days_less: 'Less than', days_more: 'More than', days_exact: 'Exactly' }[op.id] : op.label;
        return `<div class="operator-choice">
          <label><input type="radio" name="ruleOperator" value="${escape(op.id)}" ${active ? 'checked' : ''}>${escape(name)}</label>
          ${active && op.input ? `<div class="filter-operand">${operands(ruleDraft.rule, field, op.input, 'pending')}${op.input === 'days' ? '<span>days ago</span>' : ''}</div>` : ''}
        </div>`;
      }).join('')}
    </fieldset>`).join('');
    const input = list.querySelector('[data-value]');
    if (input) input.required = true;
  }

  function openRule(rule, target, anchor) {
    ruleDraft = { ...target, rule: structuredClone(rule) };
    renderRuleEditor();
    showPopup(ruleEditor, anchor);
    (ruleForm.querySelector('[data-value], input:checked') || $('#change-contact-rule-field')).focus({ preventScroll: true });
  }

  builder.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { addFilter, editRule, addGroup, removeFilter } = button.dataset;
    if (addFilter !== undefined) openPicker(addFilter, false, button);
    if (editRule !== undefined) openRule(at(editRule), { path: editRule, replace: true }, button);
    if (addGroup !== undefined) {
      const group = at(addGroup);
      const path = (addGroup ? addGroup + '.' : '') + group.rules.length;
      group.rules.push(emptyGroup());
      changed();
      const anchor = builder.querySelector(`[data-add-filter="${path}"]`);
      openPicker(path, false, anchor);
    }
    if (removeFilter !== undefined) {
      const [group, index] = parentOf(removeFilter);
      group.rules.splice(index, 1);
      changed();
      builder.querySelector('[data-add-filter=""]')?.focus({ preventScroll: true });
    }
  });

  builder.addEventListener('change', ({ target }) => {
    if (target.dataset.match === undefined) return;
    at(target.dataset.match).match = target.value;
    changed();
  });

  pickerSearch.addEventListener('input', () => { renderPicker(); placePopup(picker); });
  $('#filter-picker-results').addEventListener('click', event => {
    const button = event.target.closest('[data-pick-field]');
    if (!button) return;
    const field = fields.get(button.dataset.pickField);
    openRule({ field: field.id, operator: currentOptions(field)[0].id }, pickerTarget, popupAnchor);
  });
  $('#change-contact-rule-field').addEventListener('click', () => openPicker(ruleDraft.path, ruleDraft.replace, popupAnchor));

  function readOperand() {
    const input = ruleForm.querySelector('[data-value]');
    if (!input || !input.checkValidity() || !input.value.trim()) {
      delete ruleDraft.rule.value;
      return;
    }
    const type = currentOperator(ruleDraft.rule).input;
    ruleDraft.rule.value = numeric.has(type) ? Number(input.value) : input.value.trim();
  }

  ruleForm.addEventListener('change', ({ target }) => {
    if (target.name !== 'ruleOperator') return;
    const previous = currentOperator(ruleDraft.rule).input;
    ruleDraft.rule.operator = target.value;
    if (previous !== currentOperator(ruleDraft.rule).input) delete ruleDraft.rule.value;
    renderRuleEditor();
    const active = ruleForm.querySelector('[data-value]') || ruleForm.querySelector('input:checked');
    active?.focus({ preventScroll: true });
    placePopup(ruleEditor);
  });
  ruleForm.addEventListener('input', ({ target }) => { if (target.dataset.value) readOperand(); });
  ruleForm.addEventListener('submit', event => {
    event.preventDefault();
    const { path, replace, rule } = ruleDraft;
    readOperand();
    let key = path;
    if (currentOperator(rule)?.input && rule.value === undefined) {
      ruleForm.querySelector('[data-value]')?.focus();
      return;
    }
    if (replace) {
      const [group, index] = parentOf(path);
      group.rules[index] = rule;
    } else {
      const group = at(path);
      key = (path ? path + '.' : '') + group.rules.length;
      group.rules.push(rule);
    }
    ruleEditor.hidePopover();
    changed();
    builder.querySelector(`[data-edit-rule="${key}"]`)?.focus({ preventScroll: true });
  });
  window.addEventListener('resize', () => {
    for (const el of popovers) if (el.matches(':popover-open')) placePopup(el);
  });
  view.querySelector('.people-content').addEventListener('scroll', () => {
    for (const el of popovers) if (el.matches(':popover-open')) placePopup(el);
  }, { passive: true });

  function openEditor(segment) {
    editingSegment = segment;
    deleting = false;
    form.elements.name.value = segment?.name || '';
    $('#segment-editor-title').textContent = segment ? 'Manage segment' : 'Save segment';
    $('#delete-contact-segment').hidden = !segment;
    $('#delete-contact-segment').textContent = 'Delete segment…';
    $('#duplicate-contact-segment').hidden = !segment;
    $('#submit-contact-segment').textContent = segment ? 'Save changes' : 'Save segment';
    $('#segment-delete-note').hidden = true;
    setError('#segment-editor-error');
    editor.showModal();
    form.elements.name.focus();
    form.elements.name.select();
  }

  async function writeSegment(method) {
    if (busy || !workspace) return;
    const target = editingSegment;
    const scope = workspace;
    const buttons = editor.querySelectorAll('button');
    busy = true;
    for (const button of buttons) button.disabled = true;
    setError('#segment-editor-error');
    try {
      const record = await api(path('contact-segments' + (target ? '/' + target.id : '')), method, {
        revision: target?.revision, name: form.elements.name.value, filter: readyFilter(filter),
      });
      if (scope !== workspace) return;
      if (method === 'DELETE') {
        catalog.segments = catalog.segments.filter(item => item.id !== target.id);
        choose('');
      } else {
        catalog.segments = [...catalog.segments.filter(item => item.id !== record.id), record];
        choose(record.id);
      }
      editor.close();
      notice(method === 'DELETE' ? 'Segment deleted' : 'Segment saved');
      reload().catch(error => notice(error.message));
    } catch (error) { if (scope === workspace) setError('#segment-editor-error', error.message); }
    finally { busy = false; for (const button of buttons) button.disabled = false; }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    writeSegment(editingSegment ? 'PATCH' : 'POST');
  });
  editor.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $('#duplicate-contact-segment').addEventListener('click', () => {
    const name = editingSegment.name;
    editor.close();
    openEditor(null);
    form.elements.name.value = name.slice(0, 63) + ' copy';
    form.elements.name.select();
  });
  $('#delete-contact-segment').addEventListener('click', event => {
    if (deleting) return writeSegment('DELETE');
    deleting = true;
    $('#segment-delete-note').hidden = false;
    event.currentTarget.textContent = 'Confirm deletion';
  });
  $('#reset-contact-filters').addEventListener('click', () => choose(selected?.id || ''));
  $('#edit-contact-segment').addEventListener('click', () => openEditor(selected));
  save.addEventListener('click', () => openEditor(selected?.canEdit ? selected : null));
  segmentList.addEventListener('click', event => {
    const segment = event.target.closest('[data-segment]');
    if (segment) choose(segment.dataset.segment);
  });
  $('#show-archived-contacts').addEventListener('click', () => choose('', true));
  search.addEventListener('input', () => { page = 1; matchingTotal = 0; resetSelection(); renderActions(); schedule(180); });
  sort.addEventListener('change', () => { page = 1; schedule(); });
  $('#previous-contacts').addEventListener('click', () => { page = Math.max(1, page - 1); schedule(); });
  $('#next-contacts').addEventListener('click', () => { page++; schedule(); });
  results.addEventListener('change', event => {
    if (event.target.matches('[data-select-page]')) {
      for (const box of results.querySelectorAll('[data-select-contact]')) {
        box.checked = event.target.checked;
        box.closest('tr')?.classList.toggle('is-selected', box.checked);
        if (box.checked) checked.add(Number(box.dataset.selectContact));
        else checked.delete(Number(box.dataset.selectContact));
      }
      resultsMarkup = undefined;
      bulkActions();
      return;
    }
    if (!event.target.matches('[data-select-contact]')) return;
    const id = Number(event.target.dataset.selectContact);
    if (event.target.checked) checked.add(id);
    else checked.delete(id);
    event.target.closest('tr')?.classList.toggle('is-selected', event.target.checked);
    const all = results.querySelector('[data-select-page]');
    if (all) all.checked = [...results.querySelectorAll('[data-select-contact]')].every(box => box.checked);
    resultsMarkup = undefined;
    bulkActions();
  });
  $('#clear-contact-selection').addEventListener('click', () => {
    resetSelection();
    resultsMarkup = undefined;
  });
  $('#message-selected-contacts').addEventListener('click', () => {
    if (checked.size && !archivedContacts) newMessage({ contactIds: [...checked] });
  });

  async function reviewBulk(all) {
    if (bulkBusy || workspace?.role !== 'owner') return;
    const scope = workspace;
    const payload = { archived: !archivedContacts, ...(all
      ? { criteria: { filter: readyFilter(filter), query: search.value } } : { ids: [...checked] }) };
    bulkBusy = true;
    try {
      const { total, revision } = await api(path('contacts/archive-preview'), 'POST', payload);
      if (workspace !== scope) return;
      bulkReview = { ...payload, revision };
      const action = payload.archived ? 'Archive' : 'Restore';
      $('#contact-bulk-title').textContent = action + (total === 1 ? ' contact' : ' contacts');
      $('#contact-bulk-description').textContent = action + ' ' + formatCount.format(total) +
        (total === 1 ? ' contact? ' : ' contacts? ') + (payload.archived ? 'Conversation history is retained.' : 'Restored contacts return to the active list.');
      bulkConfirm.textContent = action;
      setError('#contact-bulk-error');
      bulkDialog.showModal();
    } catch (error) { if (scope === workspace) notice(error.message); }
    finally { bulkBusy = false; }
  }
  $('#archive-selected-contacts').addEventListener('click', () => reviewBulk(false));
  $('#archive-matching-contacts').addEventListener('click', () => reviewBulk(true));
  bulkConfirm.addEventListener('click', async () => {
    if (bulkBusy || !bulkReview) return;
    const scope = workspace;
    const payload = bulkReview;
    bulkBusy = bulkConfirm.disabled = true;
    try {
      const { changed: total } = await api(path('contacts/archive'), 'POST', payload);
      if (scope !== workspace) return;
      bulkDialog.close();
      notice(formatCount.format(total) + (payload.archived ? ' archived.' : ' restored.'));
      changed({ rebuild: false });
    } catch (error) {
      if (scope === workspace) setError('#contact-bulk-error', error.message);
    } finally { bulkBusy = bulkConfirm.disabled = false; }
  });
  bulkDialog.addEventListener('close', () => { bulkReview = undefined; });

  const companies = initCompanies({ api, escape, notice, onContacts(name) {
    choose('');
    filter = { match: 'all', rules: [{ field: 'company:name', operator: 'is', value: name }] };
    changed();
  } });
  const tagManager = initContactTagManager({ api, escape, notice, changed: () => schedule(), viewContacts(name) {
    choose('');
    filter = { match: 'all', rules: [{ field: 'contact:tags', operator: 'has', value: name }] };
    changed();
  } });
  $('#show-companies').addEventListener('click', () => setCompanyPane(true));
  function resetImport() {
    ++importRequest;
    csvSource = undefined;
    importForm.reset();
    importFile.disabled = false;
    importButton.disabled = true;
    $('#contact-import-columns').replaceChildren();
    $('#contact-import-failures').replaceChildren();
    $('#contact-import-error-rows').hidden = true;
    setError('#contact-import-error');
    setError('#contact-import-result');
  }

  $('#open-contact-import').addEventListener('click', () => {
    resetImport();
    importDialog.showModal();
  });
  importDialog.addEventListener('close', resetImport);

  importFile.addEventListener('change', async () => {
    const request = ++importRequest;
    const scope = workspace;
    const [file] = importFile.files;
    csvSource = undefined;
    importButton.disabled = true;
    $('#contact-import-columns').replaceChildren();
    $('#contact-import-error-rows').hidden = true;
    setError('#contact-import-error');
    setError('#contact-import-result');
    if (!file) return;
    try {
      if (file.size > 512_000) throw Error('Choose a CSV file of up to 512 KB.');
      const csv = await file.text();
      if (request !== importRequest || workspace !== scope) return;
      const preview = await api(path('contacts/import'), 'POST', { mode: 'preview', csv });
      if (request !== importRequest || workspace !== scope) return;
      const custom = preview.attributes.map(a => ({ id: 'attribute:' + a.id, label: a.label }));
      const choices = [{ id: '', label: 'Skip column' }, ...importFields, ...custom.map(a => ({ ...a, label: a.label + ' (custom)' }))];
      const used = new Set();
      content($('#contact-import-columns'), preview.headers.map((heading, index) => {
        const key = fieldName(heading);
        let selected = importNames.get(key) || custom.find(a => fieldName(a.label) === key)?.id;
        if (used.has(selected)) selected = '';
        if (selected) used.add(selected);
        const sample = preview.sample.map(row => row[index]?.trim()).find(Boolean)?.slice(0, 60);
        return `<label class="import-map-row"><span class="import-map-source"><strong>${escape(heading || 'Column ' + (index + 1))}</strong>${sample ? `<small>${escape(sample)}</small>` : ''}</span>
          <span class="import-map-arrow" aria-hidden="true">→</span><select data-import-field>${options(choices, selected)}</select></label>`;
      }).join(''));
      csvSource = csv;
      importButton.disabled = false;
    } catch (error) {
      if (request === importRequest && workspace === scope) setError('#contact-import-error', error.message);
    }
  });

  importForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!csvSource || importButton.disabled) return;
    const scope = workspace;
    const request = importRequest;
    importButton.disabled = importFile.disabled = true;
    setError('#contact-import-error');
    try {
      const mapping = [...importForm.querySelectorAll('[data-import-field]')].map(select => select.value);
      const result = await api(path('contacts/import'), 'POST', { mode: 'import', csv: csvSource, mapping,
        role: importForm.elements.role.value });
      if (request !== importRequest || scope !== workspace) return;
      const { created, updated, errors } = result;
      setError('#contact-import-result', `${created} added, ${updated} updated, ${errors.length} failed.`);
      content($('#contact-import-failures'), errors.map(row => `<li>Row ${row.row} · ${escape(row.message)}</li>`).join(''));
      $('#contact-import-error-rows').hidden = !errors.length;
      csvSource = undefined;
      if (created || updated) choose('all-' + importForm.elements.role.value.toLowerCase() + 's');
    } catch (error) {
      if (request === importRequest && scope === workspace) {
        setError('#contact-import-error', error.message);
        importButton.disabled = false;
      }
    } finally {
      if (request === importRequest && scope === workspace) importFile.disabled = false;
    }
  });

  async function refreshExports() {
    if (!exportDialog.open) return;
    const scope = workspace;
    const ticket = ++exportRequest;
    clearTimeout(exportTimer);
    try {
      const { jobs } = await api(path('contacts/exports'));
      if (!exportDialog.open || workspace !== scope || ticket !== exportRequest) return;
      const list = $('#contact-export-jobs');
      const entries = jobs.map(job => {
        const label = { queued: 'In progress', done: 'Done', failed: 'Failed' }[job.state];
        const tone = { queued: 'blue', done: 'green', failed: 'red' }[job.state] || '';
        const download = job.state === 'done' ? `<a class="button small" href="${path('contacts/exports/' + job.id + '/download')}" download>Download CSV</a>` : '';
        return `<tr><th scope="row"><span class="contact-export-name">${escape(job.name)}</span>
          ${job.columns ? '<small class="contact-export-columns">' + escape(job.columns.join(', ')) + '</small>' : ''}
          ${job.error ? '<small class="contact-export-failure">' + escape(job.error) + '</small>' : ''}</th>
          <td><time datetime="${new Date(job.createdAt).toISOString()}">${exportDate.format(job.createdAt)}</time></td>
          <td><span class="badge badge-dot ${tone}">${label}</span></td>
          <td class="contact-export-count">${job.rowCount != null ? formatCount.format(job.rowCount) : '—'}</td>
          <td class="contact-export-download">${download}</td></tr>`;
      });
      const html = entries.length ? `<div class="desk-table-wrap"><table class="desk-table contact-export-table"><thead><tr>
          <th scope="col">Export</th><th scope="col">Created</th><th scope="col">Status</th><th scope="col">Contacts</th><th scope="col"><span class="visually-hidden">Download</span></th>
        </tr></thead><tbody>${entries.join('')}</tbody></table></div>`
        : `<div class="desk-empty contact-export-empty"><span class="desk-empty-icon">${peopleIcon('download')}</span><h3>No recent exports</h3>
          <p>No contact exports in the last 30 days. Exports you start from the contacts list appear here.</p></div>`;
      if (list.innerHTML !== html) content(list, html);
      if (jobs.some(job => job.state === 'queued')) exportTimer = setTimeout(refreshExports, 650);
    } catch (error) {
      if (workspace === scope && ticket === exportRequest && exportDialog.open) setError('#contact-export-error', error.message);
    }
  }

  function showExports(showForm) {
    exportDialogSession = {};
    exportForm.reset();
    exportForm.hidden = !showForm;
    exportButton.disabled = false;
    $('#contact-export-scope').textContent = 'Includes contacts matching the current search and filters across all pages.';
    setError('#contact-export-error');
    setError('#contact-export-status');
    $('#contact-export-jobs').replaceChildren();
    showSettingsEditor(exportDialog);
    refreshExports();
  }

  $('#export-contacts').addEventListener('click', () => showExports(true));
  $('#contact-export-history').addEventListener('click', () => showExports(false));
  exportDialog.addEventListener('close', () => {
    exportDialogSession = undefined;
    ++exportRequest;
    clearTimeout(exportTimer);
  });
  exportForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!workspace || exportButton.disabled) return;
    const scope = workspace;
    const session = exportDialogSession;
    exportButton.disabled = true;
    setError('#contact-export-error');
    try {
      await api(path('contacts/exports'), 'POST', {
        mode: exportForm.elements.mode.value, name: selected?.name || 'Contacts',
        filter: readyFilter(filter), query: search.value, sort: sort.value, archived: archivedContacts, columns: displayedColumns().map(field => field.id),
      });
      if (workspace !== scope || session !== exportDialogSession) return;
      exportForm.hidden = true;
      setError('#contact-export-status', 'Export started. Download the CSV when the job finishes.');
      await refreshExports();
    } catch (error) {
      if (workspace === scope && session === exportDialogSession) setError('#contact-export-error', error.message);
    } finally {
      if (workspace === scope && session === exportDialogSession) exportButton.disabled = false;
    }
  });

  return {
    reload,
    selectWorkspace(value, userId) {
      workspace = value;
      columnKey = value ? 'dripshipper-contact-columns:' + userId + ':' + value.id : null;
      columnIds = defaultColumns;
      try {
        const saved = columnKey && JSON.parse(localStorage.getItem(columnKey));
        if (Array.isArray(saved)) columnIds = [...new Set(saved.filter(id => typeof id === 'string'))].slice(0, 12);
      } catch { /* Use the default columns if preferences are unavailable. */ }
      companies.selectWorkspace(value);
      tagManager.selectWorkspace(value);
      setCompanyPane(false);
      archivedContacts = false;
      matchingTotal = 0;
      resetSelection();
      selected = undefined;
      filter = emptyGroup();
      selectDefaultSegment = Boolean(value);
      catalog = { segments: [], events: [], attributes: [], members: [] };
      catalogSignature = resultsMarkup = segmentMarkup = undefined;
      page = 1;
      request++;
      catalogRequest++;
      clearTimeout(timer);
      search.value = '';
      sort.value = 'name';
      if (editor.open) editor.close();
      if (importDialog.open) importDialog.close();
      if (exportDialog.open) exportDialog.close();
      if (bulkDialog.open) bulkDialog.close();
      $('#open-contact-import').hidden = value?.role !== 'owner';
      hidePopups();
      renderOptions();
      renderSidebar();
      renderBuilder();
      renderActions();
      results.textContent = '';
      $('#contacts-count').textContent = 'Contacts';
      $('#people-pagination').hidden = true;
      setError('#contact-search-error');
    },
  };
}
