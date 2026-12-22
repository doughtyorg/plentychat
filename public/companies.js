import { companyFilterFields } from './company-fields.js';
import { peopleIcon } from './contact-fields.js';
import { filterOperators, filterLimit } from './contact-filters.js';

const $ = selector => document.querySelector(selector);
const number = new Intl.NumberFormat();
const numeric = ['size', 'monthlySpend', 'webSessions'];
const keys = ['name', 'externalId', 'plan', 'industry', 'website', ...numeric, 'signedUpAt', 'lastSeenAt'];
const noFilter = () => ({ match: 'all', rules: [] });
const companyFields = new Map(companyFilterFields.map(field => [field.id, field]));
const defaultRule = { field: 'company:plan', operator: 'is', value: '' };
const shownLimit = 500;
const backgroundInterval = 60_000;
const initial = name => (String(name || '').trim().match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();

export function initCompanies({ api, escape, notice, onContacts }) {
  const pane = $('#company-pane');
  const results = $('#company-results');
  const search = $('#company-search');
  const editor = $('#company-editor');
  const form = $('#company-form');
  const filterDialog = $('#company-filter-dialog');
  const filterForm = $('#company-filter-form');
  const filters = $('#company-filter-rules');
  const selector = $('#show-company-segment');
  const deleteButton = $('#delete-company-segment');
  let workspace;
  let items = [];
  let editing;
  let sequence = 0;
  let read = 0;
  let savedMarkup;
  let saving = false;
  let segments = [];
  let selected;
  let activeFilter = noFilter();
  let draft = [];
  let editingSegment;
  let loading = null;
  let loadedAt = 0;
  let savingFilter = false;

  const base = () => '/api/workspaces/' + workspace.id + '/';
  const path = key => base() + 'companies' + (key ? '?key=' + encodeURIComponent(key) : '');
  function errorAt(selector, message = '') {
    const element = $(selector);
    element.textContent = message;
    element.hidden = !message;
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const visible = items.filter(item => [item.name, item.plan, item.industry, item.externalId].some(value => value?.toLowerCase().includes(query)));
    // A workspace can hold tens of thousands of companies. Drawing them all would freeze the tab, so the table
    // shows the first rows and the search narrows the rest.
    const shown = visible.slice(0, shownLimit);
    $('#company-count').textContent = (shown.length < visible.length ? 'Showing ' + number.format(shown.length) + ' of ' : '') +
      number.format(visible.length) + (visible.length === 1 ? ' company' : ' companies') +
      (shown.length < visible.length ? '. Search or filter to find the rest.' : '');
    const filtered = Boolean(query || selected || activeFilter.rules.length);
    const markup = visible.length ? `<table class="people-table company-table">
      <thead><tr><th scope="col">Company</th><th scope="col">Plan</th><th scope="col">Industry</th><th scope="col">Linked contacts</th><th scope="col">Monthly spend</th></tr></thead>
      <tbody>${shown.map(item => `<tr><th scope="row"><button type="button" class="contact-link" data-open-company="${escape(item.key)}"><span class="company-avatar" aria-hidden="true">${escape(initial(item.name))}</span><span>${escape(item.name)}</span></button></th>
        <td>${item.plan ? `<span class="badge company-plan">${escape(item.plan)}</span>` : '<span class="contact-cell-muted">—</span>'}</td><td>${escape(item.industry || '—')}</td><td class="company-number">${number.format(item.people)}</td><td class="company-number">${item.monthlySpend == null ? '—' : number.format(item.monthlySpend)}</td></tr>`).join('')}</tbody></table>` :
      `<div class="desk-empty"><span class="desk-empty-icon">${peopleIcon('building')}</span><h3>${filtered ? 'No companies match these filters' : 'No companies yet'}</h3>
        <p>${filtered ? 'Try another segment, filter or search.' : 'Companies appear when contacts are linked to a company, or when you add one.'}</p></div>`;
    if (savedMarkup !== markup) {
      results.innerHTML = markup;
      savedMarkup = markup;
    }
  }

  // Listing companies reads every company and every contact's company links. A background refresh (a new event,
  // a teammate's change) reloads at most once a minute and never while a load is running, so an open Companies
  // pane can't keep the server busy. A teammate's own changes here reload right away.
  async function reload({ background = false } = {}) {
    if (!workspace || pane.hidden) return;
    if (background && (loading || Date.now() - loadedAt < backgroundInterval)) return;
    const request = ++sequence;
    const run = (async () => {
      const catalog = await api(base() + 'company-segments');
      if (request !== sequence || pane.hidden) return;
      segments = catalog.segments;
      if (selected && !segments.some(segment => segment.id === selected)) {
        selected = undefined;
        activeFilter = noFilter();
      }
      renderSegments();
      const result = await api(base() + 'companies/search', 'POST', selected ? { segmentId: selected } : { filter: activeFilter });
      if (request !== sequence || pane.hidden) return;
      items = result.companies;
      loadedAt = Date.now();
      errorAt('#company-error');
      render();
    })();
    loading = run;
    try {
      await run;
    } catch (error) {
      if (request !== sequence) return;
      if ([401, 409].includes(error.status)) throw error;
      errorAt('#company-error', error.message);
    } finally {
      if (loading === run) loading = null;
    }
  }

  function option(value, label, current) {
    return `<option value="${escape(value)}"${value === current ? ' selected' : ''}>${escape(label)}</option>`;
  }

  function renderSegments() {
    const options = option('', 'All companies', selected ? null : '') +
      segments.map(segment => option(segment.id, segment.name, selected)).join('');
    if (selector.innerHTML !== options) selector.innerHTML = options;
    selector.value = selected ? String(selected) : '';
    $('#company-filter-status').textContent = activeFilter.rules.length && !selected ? 'Unsaved filters' : '';
  }

  function renderRules() {
    filters.innerHTML = draft.length ? `<ul>${draft.map((rule, index) => {
      const field = companyFields.get(rule.field);
      const operators = filterOperators[field.type];
      const input = operators.find(op => op.id === rule.operator).input;
      const type = input === 'date' ? 'date' : ['number', 'days'].includes(input) ? 'number' : 'text';
      return `<li><div class="contact-input-grid" data-company-rule="${index}">
        <label>Field<select data-company-field>${companyFilterFields.map(item => option(item.id, item.label, rule.field)).join('')}</select></label>
        <label>Condition<select data-company-operator>${operators.map(op => option(op.id, op.label, rule.operator)).join('')}</select></label>
        ${input ? `<label>Value<input type="${type}" data-company-value required value="${escape(rule.value ?? '')}"${type === 'number' ? ' step="any"' : ''}></label>` : ''}
        </div><button type="button" class="button contact-edit-button" data-remove-company-rule="${index}">Remove</button></li>`;
    }).join('')}</ul>` : '';
    $('#add-company-rule').disabled = draft.length >= filterLimit;
  }

  function openFilter() {
    editingSegment = segments.find(segment => segment.id === selected);
    const current = editingSegment?.filter || activeFilter;
    draft = current.rules.length ? current.rules.map(rule => ({ ...rule })) : [{ ...defaultRule }];
    filterForm.elements.name.value = editingSegment?.name || '';
    filterForm.elements.match.value = current.match;
    deleteButton.hidden = !editingSegment?.canEdit;
    deleteButton.textContent = 'Delete segment';
    errorAt('#company-filter-error');
    renderRules();
    filterDialog.showModal();
  }

  selector.addEventListener('change', () => {
    selected = Number(selector.value) || undefined;
    activeFilter = noFilter();
    reload();
  });
  $('#open-company-filter').addEventListener('click', openFilter);
  $('#add-company-rule').addEventListener('click', () => {
    draft.push({ ...defaultRule });
    renderRules();
    filters.querySelector(`[data-company-rule="${draft.length - 1}"] [data-company-field]`)?.focus();
  });
  filters.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-company-rule]');
    if (!remove) return;
    draft.splice(Number(remove.dataset.removeCompanyRule), 1);
    renderRules();
    $('#add-company-rule').focus();
  });
  filters.addEventListener('input', event => {
    const input = event.target;
    if (input.hasAttribute('data-company-value')) {
      const rule = draft[Number(input.closest('[data-company-rule]').dataset.companyRule)];
      rule.value = input.value;
    }
  });
  filters.addEventListener('change', event => {
    const input = event.target;
    const parent = input.closest('[data-company-rule]');
    const index = Number(parent?.dataset.companyRule);
    const rule = draft[index];
    if (!rule || input.hasAttribute('data-company-value')) return;
    if (input.hasAttribute('data-company-field')) {
      rule.field = input.value;
      const operators = filterOperators[companyFields.get(rule.field).type];
      rule.operator = operators.some(op => op.id === 'is') ? 'is' : operators[0].id;
    } else rule.operator = input.value;
    rule.value = '';
    const attribute = input.hasAttribute('data-company-field') ? 'data-company-field' : 'data-company-operator';
    renderRules();
    filters.querySelector(`[data-company-rule="${index}"] [${attribute}]`)?.focus();
  });
  filterForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!workspace || savingFilter) return;
    const scope = workspace;
    const candidate = editingSegment;
    const filter = { match: filterForm.elements.match.value, rules: draft.map(rule => {
      const field = companyFields.get(rule.field);
      const input = filterOperators[field.type].find(op => op.id === rule.operator).input;
      return { field: rule.field, operator: rule.operator, value: ['number', 'days'].includes(input) ? Number(rule.value) : rule.value };
    }) };
    errorAt('#company-filter-error');
    if (event.submitter?.value !== 'save') {
      selected = undefined;
      activeFilter = filter;
      filterDialog.close();
      reload();
      return;
    }
    const button = event.submitter;
    savingFilter = button.disabled = true;
    try {
      const editable = candidate?.canEdit;
      const result = await api(base() + 'company-segments' + (editable ? '/' + candidate.id : ''), editable ? 'PATCH' : 'POST',
        { name: filterForm.elements.name.value, filter, revision: candidate?.revision });
      if (scope !== workspace || !filterDialog.open) return;
      selected = result.id;
      activeFilter = noFilter();
      filterDialog.close();
      notice('Company segment saved');
      await reload();
    } catch (error) {
      if (scope === workspace && filterDialog.open) errorAt('#company-filter-error', error.message);
    } finally { savingFilter = button.disabled = false; }
  });
  deleteButton.addEventListener('click', async () => {
    if (!workspace || !editingSegment?.canEdit || savingFilter) return;
    if (deleteButton.textContent === 'Delete segment') {
      deleteButton.textContent = 'Confirm deletion';
      return;
    }
    const scope = workspace;
    savingFilter = deleteButton.disabled = true;
    try {
      await api(base() + 'company-segments/' + editingSegment.id, 'DELETE', { revision: editingSegment.revision });
      if (scope !== workspace || !filterDialog.open) return;
      selected = undefined;
      activeFilter = noFilter();
      filterDialog.close();
      await reload();
    } catch (error) {
      if (scope === workspace && filterDialog.open) errorAt('#company-filter-error', error.message);
    } finally { savingFilter = deleteButton.disabled = false; }
  });

  function showEditor(record) {
    editing = record;
    $('#company-editor-title').textContent = record ? 'Company profile' : 'New company';
    const head = $('#company-profile-head');
    head.hidden = !record;
    head.innerHTML = record ? `<span class="company-avatar large" aria-hidden="true">${escape(initial(record.name))}</span>
      <div class="contact-profile-identity"><p class="contact-profile-name"><strong>${escape(record.name)}</strong>${record.plan ? `<span class="badge blue">${escape(record.plan)}</span>` : ''}</p>
        <p class="contact-profile-meta">${[record.industry, record.website, number.format(record.contacts.length) + (record.contacts.length === 1 ? ' linked contact' : ' linked contacts')]
          .filter(Boolean).map(escape).join(' · ')}</p></div>` : '';
    for (const key of keys) form.elements[key].value = record?.[key] ?? '';
    for (const field of form.querySelectorAll('input[type="date"]')) field.toggleAttribute('data-empty', !field.value);
    $('#company-contacts').hidden = !record;
    $('#view-company-contacts').disabled = !record?.contacts.length;
    $('#company-contact-list').innerHTML = record?.contacts.length ? record.contacts.map(contact => `<li><button class="contact-link" type="button" data-edit-contact="${contact.id}">${escape(contact.name)}</button></li>`).join('') :
      '<li class="contact-empty">No contacts linked.</li>';
    errorAt('#company-editor-error');
    editor.showModal();
    form.elements.name.focus();
  }

  results.addEventListener('click', async event => {
    const button = event.target.closest('[data-open-company]');
    if (!button) return;
    const request = ++read;
    try {
      const record = await api(path(button.dataset.openCompany));
      if (request === read && !pane.hidden && !editor.open) showEditor(record);
    } catch (error) { if (request === read) errorAt('#company-error', error.message); }
  });
  $('#new-company').addEventListener('click', () => { read++; showEditor(null); });
  $('#view-company-contacts').addEventListener('click', () => {
    if (!editing) return;
    editor.close();
    onContacts(editing.name);
  });
  $('#company-contact-list').addEventListener('click', event => {
    if (event.target.closest('[data-edit-contact]')) editor.close();
  });
  search.addEventListener('input', render);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!workspace || saving) return;
    const scope = workspace;
    const record = editing;
    const submit = form.querySelector('[type="submit"]');
    const input = Object.fromEntries(new FormData(form));
    for (const key of numeric) input[key] = input[key] === '' ? null : Number(input[key]);
    input.revision = record?.revision;
    errorAt('#company-editor-error');
    saving = submit.disabled = true;
    try {
      await api(path(record?.key), record ? 'PATCH' : 'POST', input);
      if (scope !== workspace || record !== editing) return;
      editor.close();
      notice('Company saved');
      await reload();
    } catch (error) { if (scope === workspace) errorAt('#company-editor-error', error.message); }
    finally { saving = submit.disabled = false; }
  });

  return {
    reload,
    selectWorkspace(value) {
      workspace = value;
      items = [];
      segments = [];
      selected = undefined;
      activeFilter = noFilter();
      editing = null;
      search.value = '';
      read++;
      sequence++;
      savedMarkup = undefined;
      results.replaceChildren();
      if (editor.open) editor.close();
      if (filterDialog.open) filterDialog.close();
      renderSegments();
      errorAt('#company-error');
    },
  };
}
