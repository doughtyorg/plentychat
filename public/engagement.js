import { isRichArticle, renderArticle } from './article-content.js';
import { postReactions } from './chat-post.js';
import { initSurveyEmailSettings } from './survey-email-settings.js';

const types = { survey: 'Survey', checklist: 'Checklist', news: 'Newsfeed', post: 'Post' };
const noun = { survey: 'question', checklist: 'task', news: 'item', post: 'announcement' };
const keyOf = { survey: 'questions', checklist: 'tasks', news: 'items', post: 'items' };
const questionTypes = [['rating', 'Rating (1–5)'], ['number', 'Number'], ['text', 'Long text'], ['short_text', 'Short text'], ['choice', 'Multiple choice']];
const comparators = [['eq', 'is equal to'], ['lt', 'is less than'], ['lte', 'is at most'], ['gt', 'is greater than'], ['gte', 'is at least']];
const taskTypes = [['manual', 'Manual'], ['event', 'Tracked event'], ['either', 'Manual or tracked event']];
const date = timestamp => new Date(timestamp).toISOString().slice(0, 10);
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const glyph = name => `<span class="icon i-${name}" aria-hidden="true"></span>`;
const typeIcons = { survey: 'report', checklist: 'check', news: 'book', post: 'post' };
const typeHelp = { survey: 'Ask customers questions in the Messenger.', checklist: 'Guide customers through setup tasks.',
  news: 'Share product news and updates.', post: 'Announce something with a rich post.' };
const audiences = { everyone: 'Everyone', visitors: 'Visitors', identified: 'Signed-in users' };
const stateOf = row => row?.active ? 'live' : row?.version ? 'paused' : 'draft';
const stateLabels = { live: 'Live', paused: 'Paused', draft: 'Draft' };
const makeId = () => 's-' + crypto.randomUUID().slice(0, 18);

function newStep(kind) {
  const id = makeId();
  if (kind === 'survey') return { id, label: '', type: 'rating', options: [], rules: [], next: null, attributeId: null };
  if (kind === 'checklist') return { id, label: '', mode: 'manual', event: '', link: '' };
  return { id, title: '', body: '', link: '', linkLabel: '' };
}

export function initEngagement({ api, escape, notice }) {
  const root = document.querySelector('#engagement-view');
  const content = document.querySelector('#engagement-content');
  const preview = document.querySelector('#engagement-preview');
  const intro = document.querySelector('#engagement-feedback');
  const newMenu = document.querySelector('#engagement-new-menu');
  const emailSettings = initSurveyEmailSettings({ api });
  let workspace;
  let generation = 0;
  let catalog = [];
  let options = { segments: [], attributes: [] };
  let selected;
  let draft;
  let kind;
  let saving = false;
  let report;
  let range;

  const path = suffix => '/api/workspaces/' + workspace.id + '/engagement' + (suffix || '');
  const optionList = (pairs, selected) => pairs.map(([value, label]) =>
    `<option value="${escape(value)}"${String(value) === String(selected ?? '') ? ' selected' : ''}>${escape(label)}</option>`).join('');
  const input = (label, field, value, extra = '') => `<label>${label}<input data-field="${field}" value="${escape(value ?? '')}" ${extra}></label>`;
  const select = (label, field, value, pairs) => `<label>${label}<select data-field="${field}">${optionList(pairs, value)}</select></label>`;
  const textarea = (label, field, value, extra = '') => `<label>${label}<textarea data-field="${field}" ${extra}>${escape(value ?? '')}</textarea></label>`;
  const steps = () => draft[keyOf[kind]];
  const actions = (label, action, options = '') => `<button type="button" class="button${action === 'publish' ? ' primary' : ''}" data-engagement-action="${action}" ${options}>${label}</button>`;

  function error(message = '') { intro.textContent = message; intro.hidden = !message; }

  async function reload() {
    if (!workspace || root.hidden) return;
    error();
    if (workspace.role !== 'owner') {
      newMenu.hidden = true;
      content.textContent = 'Workspace owners can manage interactive content.';
      return;
    }
    const request = ++generation;
    newMenu.hidden = true;
    content.innerHTML = '<p class="engagement-loading">Loading interactive content…</p>';
    try {
      const result = await api(path());
      if (generation !== request || root.hidden) return;
      catalog = result.items;
      options = result.options;
      selected = draft = report = range = kind = undefined;
      render();
    } catch (failure) { if (generation === request) error(failure.message); }
  }

  const audienceName = value => audiences[value] ?? options.segments.find(segment => String(segment.id) === String(value))?.name ?? 'Saved segment';
  const typeWell = type => `<span class="outbound-row-icon" data-kind="${type}" aria-hidden="true">${glyph(typeIcons[type])}</span>`;

  function library() {
    if (!catalog.length) return `<div class="engagement-start">
      <div class="desk-empty"><span class="desk-empty-icon" aria-hidden="true">${glyph('check')}</span>
        <h3>Create interactive content</h3><p>Create a survey, checklist, Newsfeed, or post.</p></div>
      <div class="engagement-type-grid">${Object.entries(types).map(([key, label]) => `<button type="button" class="engagement-type-card" data-engagement-action="new" data-kind="${key}">
        ${typeWell(key)}<strong>${label}</strong><small>${typeHelp[key]}</small></button>`).join('')}</div></div>`;
    return `<div class="desk-table-wrap engagement-table-wrap"><table class="engagement-table outbound-list-table">
      <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Audience</th><th scope="col">Last updated</th><th scope="col" class="outbound-row-open"><span class="visually-hidden">Open</span></th></tr></thead>
      <tbody>${catalog.map(row => `<tr>
        <th scope="row"><button type="button" class="engagement-item outbound-row-link" data-engagement-action="edit" data-id="${row.id}">
          ${typeWell(row.kind)}<span class="outbound-row-text"><span class="outbound-row-name">${escape(row.draft.title || 'Untitled ' + types[row.kind].toLowerCase())}</span>
          ${row.draft.description ? `<small class="outbound-row-meta">${escape(row.draft.description)}</small>` : ''}</span></button></th>
        <td>${types[row.kind]}</td>
        <td><span class="sequence-badge" data-state="${stateOf(row)}">${stateLabels[stateOf(row)]}</span></td>
        <td>${escape(audienceName(row.draft.audience))}</td>
        <td>${row.updatedAt ? `<time>${escape(day.format(row.updatedAt))}</time>` : '—'}</td>
        <td class="outbound-row-open" aria-hidden="true">${glyph('right')}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function branchEditor(question, index) {
    const destinations = [...draft.questions.slice(index + 1).map((item, offset) => [item.id, item.label || 'Question ' + (index + offset + 2)]), ['finish', 'Finish survey']];
    const fields = question.rules.map((rule, ruleIndex) => {
      const source = draft.questions.find(item => item.id === rule.questionId) ?? question;
      const numeric = ['rating', 'number'].includes(source.type);
      return `<div class="engagement-rule" data-engagement-rule="${ruleIndex}">
        ${select('Answer from', 'questionId', rule.questionId, draft.questions.slice(0, index + 1).map((item, offset) => [item.id, item.label || 'Question ' + (offset + 1)]))}
        ${select('Comparison', 'operator', rule.operator, numeric ? comparators : comparators.slice(0, 1))}
        ${source.type === 'choice' ? select('Value', 'value', rule.value, [['', 'Choose a value'], ...source.options.map(value => [value, value])])
          : input('Value', 'value', rule.value, numeric ? 'type="number" step="any"' : 'maxlength="200"')}
        ${select('Go to', 'target', rule.target, destinations)}
        ${actions('Remove rule', 'remove-rule')}
      </div>`;
    }).join('');
    return `<details class="engagement-branch"${question.rules.length || question.next ? ' open' : ''}><summary>Branching</summary>
      <p>Rules are checked from top to bottom.</p>${fields}
      ${actions('Add branch rule', 'add-rule')}${select('Otherwise', 'next', question.next, [['', 'Next question'], ...destinations])}</details>`;
  }

  function surveyQuestion(question, index) {
    const keys = {
      rating: ['number'],
      number: ['number'],
      short_text: ['text'],
      choice: ['text', 'select'],
    }[question.type] ?? [];
    return `${input('Question', 'label', question.label, 'maxlength="250"')}
      ${select('Format', 'type', question.type, questionTypes)}
      ${question.type === 'choice' ? textarea('Choices (one per line)', 'options', question.options.join('\n'), 'rows="3"') : ''}
      ${keys.length ? select('Save answer to contact attribute', 'attributeId', question.attributeId,
      [['', 'Keep answer in survey only'], ...options.attributes.filter(attribute => keys.includes(attribute.type) &&
        (attribute.type !== 'select' || question.options.every(value => attribute.options.includes(value)))).map(attribute => [attribute.id, attribute.label])]) : ''}
      ${branchEditor(question, index)}`;
  }

  function checklistTask(task) {
    return `${input('Task label', 'label', task.label, 'maxlength="180"')}${select('Completed by', 'mode', task.mode, taskTypes)}
      ${task.mode === 'manual' ? '' : input('Tracked event name', 'event', task.event, 'maxlength="100"')}
      ${input('Task link', 'link', task.link, 'placeholder="/help" maxlength="1024"')}`;
  }
  function newsPost(item) {
    return `${input('News item title', 'title', item.title, 'maxlength="120"')}
      ${textarea('Content', 'body', item.body, 'rows="4" maxlength="8000"')}
      ${input('Link', 'link', item.link, 'placeholder="/updates" maxlength="1024"')}
      ${input('Link label', 'linkLabel', item.linkLabel, 'maxlength="100"')}`;
  }

  function postFields(item) {
    return `${textarea('Announcement (Markdown supported)', 'body', item.body, 'rows="7" maxlength="8000"')}
      ${input('Optional button link', 'link', item.link, 'placeholder="/updates" maxlength="1024"')}
      ${input('Button label', 'linkLabel', item.linkLabel, 'maxlength="100"')}`;
  }

  function shareLink() {
    if (!selected?.active || kind === 'post') return '';
    const url = new URL(kind === 'news' ? '/news/' + selected.slug : '/chat', location.origin);
    if (kind !== 'news') {
      if (workspace.id !== 1) url.searchParams.set('workspace', workspace.slug);
      url.searchParams.set('engagement', selected.slug);
    }
    if (kind === 'news' && !draft.publicCenter) return '';
    return `<div class="engagement-share"><label>${kind === 'news' ? 'Public News Center' : 'Share link'}<input id="engagement-share-url" readonly value="${escape(url.href)}"></label>
      ${actions('Copy link', 'copy')}${kind === 'news' ? `<a class="button" href="${escape(url.href)}" target="_blank" rel="noopener noreferrer">Open News Center</a>` : ''}</div>`;
  }

  function stepBadge(step) {
    const label = kind === 'survey' ? questionTypes.find(([value]) => value === step.type)?.[1]
      : kind === 'checklist' ? taskTypes.find(([value]) => value === step.mode)?.[1] : '';
    return label ? `<span class="badge">${escape(label)}</span>` : '';
  }

  const backButton = (label, action) => `<button type="button" class="button icon-button engagement-back" data-engagement-action="${action}" aria-label="${label}" title="${label}">${glyph('left')}</button>`;

  function editor() {
    const title = selected ? escape(draft.title || types[kind]) : 'New ' + types[kind].toLowerCase();
    const state = selected?.active ? 'live' : 'draft';
    return `<div class="desk-content-editor engagement-editor"><header class="desk-content-editor-header">
        <div class="engagement-editor-header">${backButton('Back to list', 'library')}${typeWell(kind)}<h3>${title}</h3><span class="sequence-badge" data-state="${state}">${stateLabels[state]}</span></div>
        <div class="engagement-actions">
          ${selected?.version ? actions('Results', 'report') : ''}
          ${selected?.active ? actions('Pause', 'pause') : ''}
          ${actions('Preview', 'preview')}${actions('Save draft', 'save')}${actions('Publish', 'publish')}
        </div>
      </header><div class="desk-content-editor-grid engagement-editor-grid"><div class="engagement-editor-column">
      <section class="desk-content-editor-settings engagement-description-form" aria-label="Content settings">
        <h4>Settings</h4>
        ${input('Title', 'title', draft.title, 'maxlength="120"')}
        ${textarea('Description', 'description', draft.description, 'rows="2" maxlength="500"')}
        <div class="engagement-fields">${select('Audience', 'audience', draft.audience, [['everyone', 'Everyone'], ['visitors', 'Visitors'],
          ['identified', 'Signed-in users'], ...options.segments.map(segment => [segment.id, segment.name])])}
        ${kind === 'news' ? input('Feed priority (lowest number first)', 'priority', draft.priority ?? 1, 'type="number" min="1" max="10000"')
          : kind === 'post' ? select('Device', 'device', draft.device, [['any', 'Desktop and mobile web'], ['desktop', 'Desktop web'], ['mobile', 'Mobile web']])
            : select('Delivery', 'delivery', draft.delivery, [['automatic', 'Show in Messenger'], ['link', 'Share link only']])}
        ${input('Page path', 'page', draft.page, 'placeholder="/pricing" maxlength="200"')}
        ${kind === 'survey' ? select('Presentation', 'size', draft.size, [['small', 'Compact'], ['large', 'Full width']]) : ''}
        ${kind === 'post' ? select('Presentation', 'size', draft.size, [['small', 'Small post'], ['large', 'Large post']])
          + select('Responses', 'replyMode', draft.replyMode, [['reactions', 'Emoji reactions'], ['written', 'Written feedback'], ['disabled', 'Disabled']]) : ''}
        ${kind === 'post' && (options.apps?.length || draft.app) ? select('Insert app', 'app', draft.app,
          [['', 'No app'], ...((options.apps || []).map(app => [app.key, app.title]))]) : ''}
        ${kind === 'news' ? `<label class="engagement-check"><input data-field="publicCenter" type="checkbox"${draft.publicCenter ? ' checked' : ''}> Enable public News Center</label>` : ''}
        </div>
      </section>
      <section class="desk-content-editor-main" aria-label="Content">
        <div class="engagement-steps-heading"><h4>${kind === 'post' ? 'Content' : noun[kind][0].toUpperCase() + noun[kind].slice(1) + 's'}</h4>
          ${kind === 'post' ? '' : `<span class="outbound-status-count">${steps().length}</span>`}</div>
        <div class="engagement-edit-steps">${steps().map((step, index) => `<fieldset class="engagement-step" data-engagement-step="${index}">
        <legend><span class="engagement-step-handle" aria-hidden="true"></span><span class="engagement-step-name">${kind === 'post' ? 'Content' : noun[kind][0].toUpperCase() + noun[kind].slice(1) + ' ' + (index + 1)}</span>${stepBadge(step)}</legend>
        ${kind === 'survey' ? surveyQuestion(step, index) : kind === 'checklist' ? checklistTask(step) : kind === 'post' ? postFields(step) : newsPost(step)}
        ${steps().length > 1 ? actions('Remove ' + noun[kind], 'remove-step') : ''}
      </fieldset>`).join('')}</div>
      <div class="engagement-actions">${kind === 'post' ? '' : actions('Add ' + noun[kind], 'add-step')}
        ${selected?.active && kind === 'survey' && options.surveyDemoEmail ? actions('Create test email', 'survey-email') : ''}
      </div>${shareLink()}</section></div>
      <aside class="engagement-live-preview" aria-label="Live preview">
        <div class="engagement-live-preview-head"><span>Messenger preview</span><small>Updates as you edit</small></div>
        <div class="engagement-live-preview-frame"><div class="engagement-live-preview-card" data-live-preview inert>${previewMarkup()}</div></div>
      </aside></div></div>`;
  }

  function reportView() {
    const columns = report.kind === 'news' ? ['Opened', 'Clicked', 'Reacted']
      : report.kind === 'post' ? ['Opened', 'Clicked', ...({ reactions: ['Reacted'], written: ['Replied'], disabled: [] }[report.config.replyMode])]
        : [report.kind === 'survey' ? 'Answered' : 'Completed'];
    return `<div class="desk-content-editor engagement-report"><header class="desk-content-editor-header">
        <div class="engagement-editor-header">${backButton('Back to editor', 'editor')}${typeWell(report.kind)}<h3>${escape(report.config.title)} results</h3></div>
        <div class="engagement-actions">${report.kind === 'survey' ? actions('Download CSV', 'export') : ''}</div>
      </header>
      <div class="engagement-fields engagement-report-filters">
        <label>Published version <select data-report-field="version">${optionList(report.publications.map(item => [item.version, 'Version ' + item.version + ' · ' + date(item.publishedAt)]), report.version)}</select></label>
        <label>From <input data-report-field="from" type="date" value="${escape(range.from || '')}"></label>
        <label>To <input data-report-field="to" type="date" value="${escape(range.to || '')}"></label>
      </div>
      <dl class="engagement-report-stats"><div><dt>${report.kind === 'checklist' ? 'Viewed' : 'Respondents'}</dt><dd>${report.participants}</dd></div>
        ${report.completed === null ? '' : `<div><dt>Completed</dt><dd>${report.completed}</dd></div>`}</dl>
      <p class="visually-hidden">${report.participants} ${report.kind === 'checklist' ? 'viewed' : 'respondents'}${report.completed === null ? '' : ` · ${report.completed} completed`}</p>
      <div class="desk-table-wrap"><table class="engagement-results"><thead><tr><th scope="col">${noun[kind]}</th>${columns.map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
        <tbody>${report.stats.map(row => `<tr><th scope="row">${escape(row.label)}</th>${columns.map(label => `<td>${row[label.toLowerCase()]}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>${report.kind === 'post' && report.config.replyMode === 'reactions' ? `
        <ul class="post-results-reactions" aria-label="Emoji reaction totals">${postReactions.map(([key, emoji, label]) =>
          `<li>${emoji} ${label} <strong>${report.stats[0].reactions[key]}</strong></li>`).join('')}</ul>` : ''}
      ${report.kind === 'post' && report.written.length ? `<h4>Written feedback</h4><ul class="post-written-responses">${report.written.map(response =>
        `<li><strong>${escape(response.respondent)}</strong><p>${escape(response.reply)}</p></li>`).join('')}</ul>` : ''}
      ${report.kind === 'survey' ? `<h4>Individual responses</h4><div class="desk-table-wrap"><table class="engagement-results">
      <thead><tr><th scope="col">Respondent</th><th scope="col">Status</th>${report.config.questions.map(question => `<th scope="col">${escape(question.label)}</th>`).join('')}</tr></thead>
      <tbody>${report.responses.map(row => `<tr><th scope="row">${escape(row.respondent)}</th><td>${row.progress.cursor === 'finish' ? 'Complete' : 'In progress'}</td>
        ${report.config.questions.map(question => `<td>${escape(Object.hasOwn(row.progress.answers, question.id) ? row.progress.answers[question.id] : '—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : ''}</div>`;
  }

  function render() {
    content.innerHTML = report ? reportView() : draft ? editor() : library();
    newMenu.hidden = Boolean(report || draft);
  }
  function renderLivePreview() {
    const frame = content.querySelector('[data-live-preview]');
    if (frame && draft) frame.innerHTML = previewMarkup();
  }
  function begin(type) {
    selected = report = range = undefined;
    kind = type;
    draft = { title: '', description: '', audience: 'everyone', delivery: 'automatic', page: '', size: 'small', [keyOf[kind]]: [newStep(kind)] };
    if (kind === 'post') Object.assign(draft, { device: 'any', replyMode: 'reactions' });
    error();
    render();
    content.querySelector('[data-field="title"]')?.focus();
  }

  async function updateDocument(action) {
    if (saving) return;
    const request = generation;
    saving = true;
    error();
    try {
      if (action !== 'pause') {
        const previous = selected;
        const saved = await api(path(previous ? '/' + previous.id : ''), previous ? 'PATCH' : 'POST', { ...draft, kind, revision: previous?.revision });
        if (generation !== request) return;
        selected = saved;
      }
      if (action !== 'save') {
        const published = await api(path('/' + selected.id + '/publish'), 'POST', { revision: selected.revision, active: action === 'publish' });
        if (generation !== request) return;
        selected = published;
      }
      draft = structuredClone(selected.draft);
      catalog = [selected, ...catalog.filter(row => row.id !== selected.id)];
      render();
      notice(action === 'publish' ? 'Published to Messenger.' : action === 'pause' ? 'Item paused.' : 'Draft saved.');
    } catch (failure) { if (generation === request) error(failure.message); }
    finally { if (generation === request) saving = false; }
  }

  async function getReport() {
    const request = generation;
    const id = selected.id;
    const query = new URLSearchParams();
    if (range.version) query.set('version', range.version);
    if (range.from) query.set('from', Date.parse(range.from));
    if (range.to) query.set('to', Date.parse(range.to) + 86_400_000 - 1);
    try {
      const data = await api(path('/' + id + '/report' + (query.size ? '?' + query : '')));
      if (generation !== request || selected?.id !== id || !range) return;
      report = data;
      render();
    } catch (failure) { if (generation === request) error(failure.message); }
  }

  async function exportReport() {
    const request = generation;
    try {
      const query = new URLSearchParams({ version: report.version });
      if (range.from) query.set('from', Date.parse(range.from));
      if (range.to) query.set('to', Date.parse(range.to) + 86_400_000 - 1);
      const csv = await api(path('/' + selected.id + '/export?' + query), 'GET', undefined, 'text');
      if (generation !== request) return;
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const download = document.createElement('a');
      download.href = url;
      download.download = 'survey-responses.csv';
      download.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) { if (generation === request) error(failure.message); }
  }

  function previewMarkup() {
    const first = steps()[0];
    const sample = kind === 'survey' ? `<form class="widget-survey" data-size="${draft.size}">
      <label>${escape(first.label || 'Question')}${first.type === 'text' ? '<textarea rows="3"></textarea>' :
        ['rating', 'choice'].includes(first.type) ? `<select>${optionList((first.type === 'rating' ? ['1','2','3','4','5'] : first.options).map(value => [value, value]))}</select>` :
          `<input type="${first.type === 'number' ? 'number' : 'text'}">`}</label><button type="button" class="action-button">Continue</button></form>` :
      kind === 'checklist' ? `<ul class="widget-task-list">${steps().map(item => `<li>${escape(item.label)}</li>`).join('')}</ul>`
        : kind === 'post' ? `<article class="post-preview-paper" data-presentation="${draft.size}">
          <div class="article-prose">${isRichArticle(first.body) ? escape(first.body) : renderArticle(first.body)}</div>
          ${draft.app === 'scheduling' ? '<div class="chat-booking-card"><h3>Schedule a meeting</h3><p>Eligible customers can choose an appointment time.</p></div>' : ''}
          ${first.link ? `<button type="button" class="button" disabled>${escape(first.linkLabel || 'Learn more')}</button>` : ''}
          ${draft.replyMode === 'reactions' ? `<div class="chat-post-reactions">${postReactions.map(([, emoji, label]) =>
            `<button type="button" class="button" aria-label="${label}" disabled>${emoji}</button>`).join('')}</div>` : ''}
          ${draft.replyMode === 'written' ? '<label>Your response<textarea rows="3" disabled></textarea></label>' : ''}</article>`
          : `<article><h3>${escape(first.title)}</h3><p class="widget-news-body">${escape(first.body)}</p></article>`;
    return `<h3>${escape(draft.title || types[kind])}</h3><p>${escape(draft.description)}</p>${sample}`;
  }

  function showPreview() {
    preview.querySelector('[data-preview-content]').innerHTML = previewMarkup();
    preview.showModal();
  }

  content.addEventListener('input', event => {
    const { field } = event.target.dataset;
    if (!field || !draft) return;
    const stepIndex = event.target.closest('[data-engagement-step]')?.dataset.engagementStep;
    const step = stepIndex === undefined ? draft : steps()[Number(stepIndex)];
    const ruleIndex = event.target.closest('[data-engagement-rule]')?.dataset.engagementRule;
    const current = ruleIndex === undefined ? step : step.rules[Number(ruleIndex)];
    const value = event.target.value;
    current[field] = field === 'options' ? value.split('\n').map(line => line.trim()).filter(Boolean)
      : field === 'attributeId' ? Number(value) || null : field === 'priority' ? Number(value)
      : field === 'value' && event.target.type === 'number' ? value === '' ? null : Number(value) :
        event.target.type === 'checkbox' ? event.target.checked : value;
    if (field === 'questionId') {
      current.operator = 'eq';
      current.value = '';
    }
    if (field === 'type') current.attributeId = null;
    renderLivePreview();
  });

  content.addEventListener('change', event => {
    const { reportField, field } = event.target.dataset;
    if (reportField) { range[reportField] = event.target.value; void getReport(); }
    else if (['type', 'mode', 'questionId'].includes(field)) render();
  });

  root.addEventListener('click', event => {
    const control = event.target.closest('button[data-engagement-action]');
    if (!control || saving) return;
    const { engagementAction: action, id, kind: type } = control.dataset;
    error();
    if (action === 'library') { selected = draft = report = range = kind = undefined; render(); }
    if (action === 'new') begin(type);
    if (action === 'edit') {
      selected = catalog.find(item => item.id === Number(id));
      if (!selected) return;
      draft = structuredClone(selected.draft);
      kind = selected.kind;
      report = range = undefined;
      render();
    }
    if (action === 'editor') { report = range = undefined; render(); }
    if (action === 'report') { range = {}; void getReport(); }
    if (action === 'export') void exportReport();
    if (action === 'add-step') { steps().push(newStep(kind)); render(); content.querySelector('fieldset:last-child input')?.focus(); }
    const stepIndex = Number(control.closest('[data-engagement-step]')?.dataset.engagementStep);
    if (action === 'remove-step') {
      const [removed] = steps().splice(stepIndex, 1);
      if (kind === 'survey') for (const question of steps()) {
        question.rules = question.rules.filter(rule => rule.target !== removed.id && rule.questionId !== removed.id);
        if (question.next === removed.id) question.next = null;
      }
      render();
    }
    if (action === 'add-rule') {
      const question = steps()[stepIndex];
      question.rules.push({ questionId: question.id, operator: 'eq', value: '', target: steps()[stepIndex + 1]?.id ?? 'finish' });
      render();
    }
    if (action === 'remove-rule') {
      steps()[stepIndex].rules.splice(Number(control.closest('[data-engagement-rule]').dataset.engagementRule), 1);
      render();
    }
    if (action === 'preview') showPreview();
    if (action === 'survey-email') emailSettings.open(path('/' + selected.id + '/email'));
    if (['save', 'publish', 'pause'].includes(action)) void updateDocument(action);
    if (action === 'copy') {
      const field = document.querySelector('#engagement-share-url');
      void navigator.clipboard.writeText(field.value).then(() => notice('Link copied.'), () => field.select());
    }
  });

  return { reload, selectWorkspace(next) {
    generation++;
    workspace = next;
    saving = false;
    catalog = [];
    emailSettings.close();
    selected = draft = report = range = kind = undefined;
    document.querySelector('#open-engagement-view').hidden = next?.role !== 'owner';
    newMenu.hidden = true;
    error();
    content.replaceChildren();
  } };
}
