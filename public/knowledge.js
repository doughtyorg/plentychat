import { renderArticle, helpColorForeground, helpCustomColor, helpFonts, helpLogoPath, helpPath, helpThemes, helpLocalePattern } from './article-content.js';
import { initKnowledgeDynamic } from './knowledge-dynamic.js';
import { initKnowledgeSources } from './knowledge-sources.js';

const centerThemeChoices = [...Object.entries(helpThemes), ['custom', 'Custom']];
const $ = selector => document.querySelector(selector);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const publicationDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const number = new Intl.NumberFormat();
const languageNames = new Intl.DisplayNames([navigator.language], { type: 'language', fallback: 'code' });
const languageName = locale => { try { return languageNames.of(locale); } catch { return locale; } };
const titles = { articles: 'Articles', folders: 'Folders', collections: 'Collections', centers: 'Help Centers', insights: 'Article reports' };
const labels = { articles: 'New article', folders: 'New folder', collections: 'New collection', centers: 'New Help Center' };
const descriptions = {
  articles: 'Write, organize, and publish articles for your Help Center and team.',
  folders: 'Group articles internally. Folders are only visible to your team.',
  collections: 'Arrange published articles into the collections customers browse in each Help Center.',
  centers: 'Manage where your articles are published, how each Help Center looks, and its redirects.',
  insights: 'See how articles perform and what customers search for.',
};
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });
const relativeDate = input => {
  if (!input) return '—';
  const minutes = Math.round((new Date(input).getTime() - Date.now()) / 60000);
  if (Math.abs(minutes) < 1) return 'Just now';
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  if (Math.abs(minutes) < 1440) return relative.format(Math.round(minutes / 60), 'hour');
  if (Math.abs(minutes) < 10080) return relative.format(Math.round(minutes / 1440), 'day');
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(input));
};
const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
const statusTones = { Published: 'green', 'Draft changes': 'yellow', Scheduled: 'blue', Draft: '', Archived: '' };
// Knowledge icons ("kb-*") are inline SVG symbols defined once in desk.html; others use the shared icon sprite.
const kbIcon = name => name.startsWith('kb-') ? `<svg class="kb-svg" aria-hidden="true"><use href="#kb-i-${name.slice(3)}"></use></svg>` :
  `<span class="icon i-${name}" aria-hidden="true"></span>`;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const encodedImage = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve({ type: file.type, encoded: reader.result.split(',')[1] });
  reader.onerror = () => reject(new Error('Could not read the image.'));
  reader.readAsDataURL(file);
});
let editorModule;

export function initKnowledge({ api, escape, notice, canShare, insertArticle, openConversation }) {
  const view = $('#knowledge-view');
  const library = $('#knowledge-library');
  const result = $('#knowledge-results');
  const reader = $('#kb-reader');
  const readerScroll = $('#kb-reader-scroll');
  const readerBody = $('#kb-reader-body');
  const libraryScroll = library.parentElement;
  const filterOptions = $('#kb-filter-options');
  const moveForm = $('#kb-bulk-move');
  const editor = $('#kb-editor');
  const form = $('#kb-article-form');
  const groupDialog = $('#kb-group-dialog');
  const groupForm = $('#kb-group-form');
  const centerDialog = $('#kb-center-dialog');
  const centerForm = $('#kb-center-form');
  const centerColorInput = $('#kb-custom-color');
  const centerColorField = $('#kb-custom-color-field');
  const centerLogoInput = $('#kb-center-logo');
  const centerFooterRows = $('#kb-center-footer-rows');
  const redirectDialog = $('#kb-redirect-dialog');
  const redirectForm = $('#kb-redirect-form');
  const redirectList = $('#kb-redirect-list');
  const shareDialog = $('#kb-share-dialog');
  const shareSearch = $('#kb-share-search');
  const editorError = '#kb-editor-error';
  const maxBodyLength = 24000;
  let richEditor;
  let editorialBody = '';
  const historyDialog = $('#kb-history-dialog');
  const scheduleDialog = $('#kb-schedule-dialog');
  const scheduleForm = $('#kb-schedule-form');
  const accessDialog = $('#kb-access-dialog');
  const accessForm = $('#kb-access-form');
  const statsDialog = $('#kb-stat-dialog');
  let workspace;
  let catalog;
  const dynamic = initKnowledgeDynamic({ api, escape, notice, getWorkspace: () => workspace,
    getCenters: () => catalog.centers, canPublish: () => canPublish(), currentEditor: () => richEditor,
    onSave: () => { if (readerArticle && !reader.hidden) openArticle(readerArticle.id); } });
  const sources = initKnowledgeSources({ api, getWorkspace: () => workspace, getCenters: () => catalog.centers, reload });
  let tab = 'articles';
  let article;
  let locale;
  let selectedArticleId;
  let readerArticle;
  let readerLocale;
  let readerMarkup;
  let listScrollBeforeEdit = 0;
  let group;
  let center;
  let accessMembers = [];
  let centerLogoChange;
  let centerPreviewURL;
  let redirectCenter;
  let redirectData;
  let editingRedirect;
  let removingRedirect;
  let shareResults = [];
  let pending = new Map();
  let draftTagNames = [];
  let loading = 0;
  let reading = 0;
  let statsRequest = 0;
  let shareRequest = 0;
  let shareTimer;
  let busy = false;
  let confirmArchive = false;
  let confirmGroup = false;
  let preview = false;
  let libraryMarkup;
  let libraryStats;
  let searchTimer;
  let searchSequence = 0;
  let searchMatch;
  let draggingArticle;
  let activeDrop;
  const selectedArticles = new Map();

  const apiPath = suffix => '/api/workspaces/' + workspace.id + '/knowledge' + suffix;
  const publicPath = (center, params) => helpPath(workspace.slug, center.slug, params);
  const options = (pairs, value) => pairs.map(([key, label]) =>
    `<option value="${escape(key)}" ${String(key) === String(value ?? '') ? 'selected' : ''}>${escape(label)}</option>`).join('');
  const folders = () => catalog.groups.filter(entry => entry.centerId === null);
  const groupsFor = id => catalog.groups.filter(entry => entry.centerId === id);
  const centerBy = id => catalog.centers.find(center => center.id === id);
  const displayDate = input => input ? date.format(new Date(input)) : '—';
  const articleStatus = item => item.archived ? 'Archived' : item.publishedCount ? item.dirty ? 'Draft changes' : 'Published'
    : item.scheduledAt ? 'Scheduled' : 'Draft';
  const currentText = () => article?.translations.find(item => item.locale === locale);
  const currentPublication = () => article?.publications?.find(item => item.locale === locale);
  const canEdit = () => catalog.access === 'edit' || catalog.access === 'publish';
  const canPublish = () => catalog.access === 'publish';
  const articleCenters = (record, language) => record.placements.map(entry => centerBy(entry.centerId))
    .filter(center => center?.enabled && center.languages.includes(language));
  const cacheKey = () => (article.id ?? 'new') + ':' + locale;
  const fieldValue = field => form.elements[field].value;
  const librarySearch = () => new URLSearchParams({
    q: $('#knowledge-search').value.trim(), language: $('#kb-language-filter').value,
    author: $('#kb-author-filter').value, center: $('#kb-center-filter').value, tag: $('#kb-tag-filter').value,
  });

  function error(selector, message = '') {
    const node = $(selector);
    node.textContent = message;
    node.hidden = !message;
  }

  function groupName(entry) {
    const parent = catalog.groups.find(group => group.id === entry.parentId);
    return parent ? groupName(parent) + ' / ' + entry.name : entry.name;
  }

  function groupOptions(entries) { return entries.map(entry => [entry.id, groupName(entry)]); }

  function emptyState({ icon = 'kb-article', title, text = '', action = '' }) {
    return `<div class="desk-empty kb-empty"><span class="desk-empty-icon">${kbIcon(icon)}</span><h3>${escape(title)}</h3>
      ${text ? '<p>' + escape(text) + '</p>' : ''}${action}</div>`;
  }

  const createAction = () => $('#kb-new-item').hidden ? '' :
    `<button class="button primary" type="button" data-kb-empty-new>${escape(labels[tab] || 'Create')}</button>`;

  function showTable(headers, rows, empty) {
    const head = headers.map(header => Array.isArray(header) ? `<th scope="col" class="${header[1]}">${header[0]}</th>` : '<th scope="col">' + header + '</th>');
    return rows.length ? `<table class="kb-table"><thead><tr>${head.join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>` :
      typeof empty === 'string' ? '<p class="list-empty">' + empty + '</p>' : emptyState(empty);
  }

  function articleRows() {
    const search = librarySearch();
    const query = search.get('q');
    const language = search.get('language');
    const author = Number(search.get('author'));
    const tag = Number(search.get('tag'));
    const kind = $('#kb-kind-filter').value;
    const status = $('#kb-status-filter').value;
    const folderFilter = Number($('#kb-folder-filter').value);
    const centerFilter = Number($('#kb-center-filter').value);
    const filterCount = [kind, status !== 'current', folderFilter, centerFilter, language, author, tag].filter(Boolean).length;
    const moreFilters = [folderFilter, centerFilter, language, author, tag].filter(Boolean).length;
    const filterBadge = $('#kb-filter-count');
    filterBadge.textContent = moreFilters;
    filterBadge.hidden = !moreFilters;
    if (query && searchMatch?.key !== search.toString()) {
      $('#kb-article-count').textContent = '';
      return '<p class="list-empty" role="status">Searching articles…</p>';
    }
    const rows = catalog.articles.filter(item => (!kind || item.kind === kind) &&
      (!folderFilter || item.folderId === folderFilter) && (!centerFilter || item.centerIds?.includes(centerFilter)) &&
      (!language || item.locales.includes(language)) && (!author || item.authorId === author) &&
      (!tag || item.tagIds.includes(tag)) &&
      (status === 'archived' ? item.archived : !item.archived && (status === 'current' ||
        (status === 'published' ? item.publishedCount : !item.publishedCount || item.dirty))) &&
      (!query || searchMatch.ids.has(item.id)));
    $('#kb-article-count').textContent = number.format(rows.length) + (rows.length === 1 ? ' article' : ' articles');
    const selection = canEdit() ? [['<span class="visually-hidden">Select</span>', 'kb-select-article']] : [];
    const empty = query || filterCount ? { icon: 'search', title: 'No articles match these filters',
      text: 'Try another search term or clear the filters to see every article.',
      action: '<button class="button" type="button" data-kb-clear-filters>Clear filters</button>' } :
      catalog.articles.length ? { title: 'No articles here yet', text: 'Articles you create will appear in this list.', action: createAction() } :
        { title: 'Create your first article', text: 'Articles answer customer questions in your Help Center and help your team share what they know.', action: createAction() };
    return showTable([...selection, ['Title', 'kb-col-title'], 'Status', 'Type', 'Folder', 'Updated', ['Views', 'kb-col-number']], rows.map(item => {
      const folder = catalog.groups.find(entry => entry.id === item.folderId);
      const status = articleStatus(item);
      const tone = statusTones[status];
      const checkbox = canEdit() ? `<td class="kb-select-article"><input type="checkbox" data-select-article="${item.id}"
        aria-label="Select ${escape(item.title)}" ${selectedArticles.has(item.id) ? 'checked' : ''}></td>` : '';
      const locales = item.locales.map(code => `<span class="kb-locale" title="${escape(languageName(code))}">${escape(code.toUpperCase())}</span>`).join('');
      return `<tr class="kb-article-row" data-kind="${item.kind}">${checkbox}
        <th scope="row" class="kb-col-title"><div class="kb-title-cell"><span class="kb-type-icon" data-kind="${item.kind}">${kbIcon(item.kind === 'public' ? 'kb-article' : 'kb-lock')}</span>
        <div class="kb-title-copy"><button class="contact-link" type="button" data-open-article="${item.id}">${escape(item.title)}</button>
        ${item.description ? '<small>' + escape(item.description) + '</small>' : ''}</div></div></th>
        <td><span class="badge badge-dot kb-status"${tone ? ` data-tone="${tone}"` : ''}>${status}</span></td>
        <td><span class="kb-type-cell">${item.kind === 'public' ? 'Public' : 'Internal'}${locales}</span></td>
        <td>${folder ? '<span class="kb-folder-name">' + kbIcon('kb-folder') + '<span>' + escape(folder.name) + '</span></span>' : '<span class="kb-none">—</span>'}</td>
        <td><span class="kb-updated" title="Updated ${escape(displayDate(item.updatedAt))} · Created by ${escape(item.author)}">${item.authorAvatarUrl
          ? `<span class="avatar tone-${Number(item.authorId) % 5 + 1} has-avatar-img" data-initials="${escape(initials(item.author))}" aria-hidden="true"><img class="avatar-img" src="${escape(item.authorAvatarUrl)}" alt=""></span>`
          : `<span class="avatar tone-${Number(item.authorId) % 5 + 1}" aria-hidden="true">${escape(initials(item.author))}</span>`}
          <span>${escape(relativeDate(item.updatedAt))}<span class="visually-hidden"> · Created by ${escape(item.author)}</span></span></span></td>
        <td class="kb-col-number">${number.format(item.views)}</td></tr>`;
    }), empty);
  }

  function organizeRows() {
    return showTable([['Name', 'kb-col-title'], ['Articles', 'kb-col-number'], ['<span class="visually-hidden">Actions</span>', 'kb-col-actions']],
      folders().map(group => `<tr class="kb-group-row">
        <th scope="row" class="kb-col-title"><div class="kb-title-cell"><span class="kb-type-icon">${kbIcon('kb-folder')}</span>
        <div class="kb-title-copy"><span class="kb-row-title">${escape(groupName(group))}</span>${group.description ? '<small>' + escape(group.description) + '</small>' : ''}</div></div></th>
        <td class="kb-col-number">${number.format(catalog.articles.filter(article => article.folderId === group.id).length)}</td>
        <td class="kb-col-actions"><div class="people-row-actions kb-row-actions"><button class="button small" type="button" data-filter-folder="${group.id}">View articles</button>
        ${canPublish() ? '<button class="button small" type="button" data-open-group="' + group.id + '">Edit</button>' : ''}</div></td></tr>`),
      { icon: 'kb-folder', title: 'No folders yet', text: 'Folders keep articles organized for your team. Customers never see them.', action: createAction() });
  }

  function collectionTree() {
    const placements = new Map();
    for (const article of catalog.articles) {
      for (const placement of article.placements) {
        if (!placement.collectionId) continue;
        const children = placements.get(placement.collectionId) || [];
        children.push({ article, position: placement.position });
        placements.set(placement.collectionId, children);
      }
    }
    function branch(collections, parentId = null) {
      const groups = collections.filter(group => group.parentId === parentId);
      if (!groups.length) return '';
      return '<ul class="kb-collection-tree">' + groups.map(group => {
        const items = (placements.get(group.id) || []).sort((a, b) => a.position - b.position ||
          a.article.title.localeCompare(b.article.title, undefined, { sensitivity: 'base' }) || a.article.id - b.article.id);
        return `<li><div class="kb-collection-node" data-drop-collection="${group.id}" data-center="${group.centerId}">
          <span class="kb-collection-icon">${kbIcon('kb-collection')}</span>
          <strong>${escape(group.name)}</strong><span class="kb-collection-count" title="Articles in this collection">${number.format(items.length)}</span>
          ${group.description ? '<small class="kb-collection-description">' + escape(group.description) + '</small>' : ''}
          ${canPublish() ? '<button class="button small kb-row-action" type="button" data-open-group="' + group.id + '">Edit</button>' : ''}
          </div>${items.length ? '<ul class="kb-collection-articles">' + items.map(({ article }) => {
            const status = articleStatus(article);
            const tone = statusTones[status];
            return `<li ${canPublish() ? 'draggable="true"' : ''} class="kb-collection-article" data-collection-article="${article.id}"
              data-drop-collection="${group.id}" data-center="${group.centerId}" data-before-article="${article.id}">
              ${canPublish() ? '<span class="kb-collection-grip" aria-hidden="true">' + kbIcon('kb-grip') + '</span>' : ''}
              <span class="kb-collection-article-icon">${kbIcon('kb-article')}</span>
              <button class="contact-link" type="button" data-open-article="${article.id}">${escape(article.title)}</button>
              <span class="badge badge-dot kb-status"${tone ? ` data-tone="${tone}"` : ''}>${status}</span></li>`;
          }).join('') + '</ul>' : ''}
          ${branch(collections, group.id)}</li>`;
      }).join('') + '</ul>';
    }
    return catalog.centers.map(center => {
      const count = groupsFor(center.id).length;
      return `<section class="kb-collection-center" aria-labelledby="kb-collection-center-${center.id}">
      <header class="kb-collection-center-header">${centerMark(center)}
        <div><h3 id="kb-collection-center-${center.id}">${escape(center.name)}</h3><small>${escape(publicPath(center))}</small></div>
        <span class="badge">${number.format(count)} ${count === 1 ? 'collection' : 'collections'}</span></header>
      ${branch(groupsFor(center.id)) || '<p class="kb-collection-empty">No collections yet. Create one to group this Help Center’s articles.</p>'}</section>`;
    }).join('') ||
      emptyState({ icon: 'kb-globe', title: 'Create a Help Center first', text: 'Collections live inside a Help Center. Create one before adding collections.' });
  }

  function centerMark(record) {
    const color = helpCustomColor(record.theme);
    const theme = color ? 'custom' : record.theme;
    return `<span class="kb-center-mark theme-${escape(theme)}"${color ? ' data-help-color="' + color + '"' : ''}
      aria-hidden="true">${escape(initials(record.name).slice(0, 1))}</span>`;
  }

  function centerRows() {
    return showTable([['Help Center', 'kb-col-title'], 'Languages', 'Status', ['<span class="visually-hidden">Actions</span>', 'kb-col-actions']], catalog.centers.map(item => `<tr class="kb-center-row">
      <th scope="row" class="kb-col-title"><div class="kb-title-cell">${centerMark(item)}
      <div class="kb-title-copy"><span class="kb-row-title">${escape(item.name)}</span><small>${escape(item.customDomain?.phase === 'live' ? item.customDomain.hostname : publicPath(item))}</small></div></div></th>
      <td>${escape(item.languages.map(languageName).join(', '))}</td>
      <td><span class="badge badge-dot"${item.enabled ? ' data-tone="green"' : ''}>${item.enabled ? 'Live' : 'Disabled'}</span></td>
      <td class="kb-col-actions"><div class="people-row-actions kb-row-actions">${item.enabled ? '<a class="button small" href="' + escape(publicPath(item)) + '" target="_blank" rel="noopener">Open ' + kbIcon('external') + '</a>' : ''}
      ${workspace?.role === 'owner' ? '<button class="button small" data-open-redirects="' + item.id + '" type="button">Manage redirects</button>' +
        '<button class="button small" data-open-center="' + item.id + '" type="button">Settings</button>' : ''}</div></td></tr>`),
    { icon: 'kb-globe', title: 'No Help Centers yet', text: 'Create a Help Center to publish articles where customers can find them.', action: createAction() });
  }

  function statsContent(data) {
    const ratio = data.votes ? Math.round(data.helpful * 100 / data.votes) + '%' : '—';
    return `<div class="kb-metric-list">
      <div><span>Article views</span><strong>${number.format(data.views)}</strong></div>
      <div><span>Feedback votes</span><strong>${number.format(data.votes)}</strong></div>
      <div><span>Helpful rate</span><strong>${ratio}</strong></div>
      <div><span>Positive</span><strong>${number.format(data.helpful)}</strong></div>
      <div><span>Neutral</span><strong>${number.format(data.neutral)}</strong></div>
      <div><span>Negative</span><strong>${number.format(data.negative)}</strong></div>
    </div>`;
  }

  function insights() {
    if (!libraryStats) return '<p class="list-empty">Loading article reports…</p>';
    return '<div class="kb-insights"><div class="kb-insights-head"><h3>Overview</h3><span class="badge">Last 30 days</span></div>' + statsContent(libraryStats) +
      '<section class="kb-insights-section" aria-labelledby="kb-insights-searches"><div class="kb-insights-head"><h3 id="kb-insights-searches">Help Center searches</h3>' +
      '<p>What customers searched for, and which searches found nothing.</p></div><div class="kb-table-card">' +
      showTable([['Search term', 'kb-col-title'], ['Searches', 'kb-col-number'], ['No results', 'kb-col-number'], 'Conversations'], libraryStats.searches.map(row =>
        `<tr><th scope="row" class="kb-col-title">${escape(row.term)}</th><td class="kb-col-number">${number.format(row.searches)}</td><td class="kb-col-number">${number.format(row.misses)}</td>
          <td>${conversationEvidence(row.conversations)}</td></tr>`),
      { icon: 'search', title: 'No searches yet', text: 'Searches customers make in your Help Centers will appear here.' }) + '</div></section></div>';
  }

  function conversationEvidence(rows) {
    return rows?.length ? `<ul class="kb-evidence">${rows.map(row => `<li><button type="button" class="button" data-kb-evidence="${row.id}">
      ${escape(row.subject)}</button></li>`).join('')}</ul>` : '—';
  }

  function showEvidence(event) {
    const candidate = event.target.closest('[data-kb-evidence]');
    if (!candidate) return;
    if (statsDialog.open) statsDialog.close();
    openConversation(Number(candidate.dataset.kbEvidence));
  }

  result.addEventListener('click', showEvidence);
  statsDialog.addEventListener('click', showEvidence);

  function renderLibrary() {
    view.dataset.kbTab = tab;
    for (const button of $('#knowledge-nav').querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.kbTab === tab));
    $('#kb-title').textContent = titles[tab];
    $('#kb-description').textContent = descriptions[tab];
    const counts = { articles: catalog.articles.filter(item => !item.archived).length, folders: folders().length,
      collections: catalog.groups.filter(entry => entry.centerId !== null).length, centers: catalog.centers.length };
    for (const node of view.querySelectorAll('[data-kb-count]')) node.textContent = counts[node.dataset.kbCount] ? number.format(counts[node.dataset.kbCount]) : '';
    $('#kb-open-access').hidden = workspace?.role !== 'owner';
    const newItem = $('#kb-new-item');
    newItem.hidden = !labels[tab] || !canEdit() || (tab !== 'articles' && !canPublish()) ||
      (tab === 'centers' && workspace?.role !== 'owner');
    newItem.textContent = labels[tab] || '';
    $('#knowledge-filters').hidden = tab !== 'articles';
    $('#kb-article-count').hidden = tab !== 'articles';
    const defaultCenter = catalog.centers.find(item => item.enabled);
    $('#kb-open-help').hidden = !defaultCenter;
    if (defaultCenter) $('#kb-open-help').href = publicPath(defaultCenter);
    const markup = tab === 'articles' ? articleRows() : tab === 'centers' ? centerRows() : tab === 'insights' ? insights() :
      tab === 'collections' ? collectionTree() : organizeRows();
    if (markup !== libraryMarkup) {
      result.innerHTML = markup;
      for (const mark of result.querySelectorAll('.kb-center-mark[data-help-color]')) {
        const color = mark.dataset.helpColor;
        mark.style.backgroundColor = color;
        mark.style.color = helpColorForeground(color);
      }
      libraryMarkup = markup;
    }
    syncArticleSelection();
    renderBulkMove();
  }

  function renderBulkMove() {
    moveForm.hidden = tab !== 'articles' || !canEdit() || selectedArticles.size === 0;
    $('#kb-bulk-count').textContent = number.format(selectedArticles.size) + ' selected';
  }

  function syncArticleSelection() {
    const prior = result.querySelector('[aria-current="true"]');
    const current = selectedArticleId && result.querySelector(`[data-open-article="${selectedArticleId}"]`);
    if (prior && prior !== current) prior.removeAttribute('aria-current');
    current?.setAttribute('aria-current', 'true');
  }

  function listOptions() {
    const languages = [...new Set(catalog.articles.flatMap(article => article.locales))].map(locale => [locale, languageName(locale)]);
    const authors = [...new Map(catalog.articles.map(article => [article.authorId, article.author]))];
    const alphabetize = pairs => pairs.sort((a, b) => a[1].localeCompare(b[1]));
    for (const [id, choices] of [['#kb-folder-filter', [['', 'All folders'], ...groupOptions(folders())]],
      ['#kb-center-filter', [['', 'All Help Centers'], ...catalog.centers.map(item => [item.id, item.name])]],
      ['#kb-language-filter', [['', 'All languages'], ...alphabetize(languages)]],
      ['#kb-author-filter', [['', 'All authors'], ...alphabetize(authors)]],
      ['#kb-tag-filter', [['', 'All tags'], ...catalog.tags.map(tag => [tag.id, tag.name + (tag.archived ? ' (archived)' : '')])]]]) {
      const select = $(id);
      const previous = select.value;
      select.innerHTML = options(choices, previous);
    }
    const destination = moveForm.elements.folder;
    destination.innerHTML = options([['', 'Choose a folder'], ['root', 'No folder'], ...groupOptions(folders())], destination.value);
  }

  async function reload() {
    if (!workspace || view.hidden) return;
    const sequence = ++loading;
    try {
      const data = await api(apiPath(''));
      if (sequence !== loading || view.hidden) return;
      catalog = data;
      $('#kb-open-sources').hidden = !canPublish();
      if (!canEdit() && article) leaveEditor();
      if (!reader.hidden && !canEdit()) $('#kb-reader-edit').hidden = true;
      listOptions();
      error('#kb-error');
      renderLibrary();
      if (!reader.hidden && readerArticle &&
        catalog.articles.some(item => item.id === readerArticle.id && item.revision !== readerArticle.revision)) {
        openArticle(readerArticle.id);
      }
      if (tab === 'insights' && !article) loadStats();
      if (tab === 'articles' && $('#knowledge-search').value.trim()) updateArticleSearch();
    } catch (err) { if (sequence === loading && !view.hidden) error('#kb-error', err.message); }
  }

  async function openSettings(target, isCurrent) {
    const source = target === 'knowledge-sources';
    const active = workspace;
    const { access, centers } = await api(apiPath(''));
    if (workspace !== active || !isCurrent()) return;
    catalog = { ...catalog, access, centers };
    if (source && !canPublish()) throw new Error('You need publishing access to manage knowledge sources.');
    $(source ? '#kb-open-sources' : target).click();
  }

  function stash() {
    if (!article || editor.hidden) return;
    const current = currentText();
    const draft = readForm();
    if (draft.title !== (current?.title ?? '') || draft.body !== (current?.body ?? '') ||
        draft.description !== (current?.description ?? '') || draft.folderId !== article.folderId ||
        draft.bylineId !== (article.bylineId ?? null) ||
        (draft.kind === 'public' && draft.audience !== (article.audience ?? 'everyone')) ||
        JSON.stringify(draft.tags) !== JSON.stringify(article.tags?.map(tag => tag.name) ?? []) ||
        JSON.stringify(draft.placements) !== JSON.stringify(currentPublication()?.placements ?? article.placements) || draft.kind !== article.kind) {
      pending.set(cacheKey(), draft);
    } else pending.delete(cacheKey());
  }

  function chooseTab(next) {
    if (article) stash();
    richEditor?.close();
    article = null;
    closeReader();
    filterOptions.open = false;
    clearCollectionDrag();
    if (tab !== next) selectedArticles.clear();
    tab = next;
    library.hidden = false;
    editor.hidden = true;
    error('#kb-error');
    renderLibrary();
    if (tab === 'insights') loadStats();
    if (tab === 'articles' && librarySearch().get('q')) updateArticleSearch();
  }

  function displayReader() {
    const record = readerArticle;
    const text = record?.translations.find(entry => entry.locale === readerLocale);
    const published = Boolean(text?.publishedAt && !record.archived);
    const description = (published ? text.publishedDescription : text?.description) || '';
    const status = record?.archived ? 'Archived' : published ? 'Published' : 'Draft';
    const centers = record?.kind === 'public' ? articleCenters(record, readerLocale) : [];
    const listed = catalog.articles.find(item => item.id === selectedArticleId);
    const kind = record?.kind || listed?.kind;
    $('#kb-reader-kind').textContent = kind ? (kind === 'public' ? 'Public article' : 'Internal article') : 'Article';
    $('#kb-reader-title').textContent = (published ? text.publishedTitle : text?.title) || listed?.title || 'Article';
    const summary = $('#kb-reader-summary');
    summary.textContent = description;
    summary.hidden = !description;
    $('#kb-reader-meta').hidden = !record;
    $('#kb-reader-status').textContent = status;
    $('#kb-reader-status').dataset.status = status.toLowerCase();
    const language = $('#kb-reader-language');
    language.innerHTML = options(record?.translations.map(entry => [entry.locale, languageName(entry.locale)]) || [], readerLocale);
    language.disabled = !record || record.translations.length < 2;
    const placement = $('#kb-reader-placement');
    placement.hidden = record?.kind !== 'public';
    placement.textContent = centers.length === 1 ? centers[0].name : centers.length + ' Help Centers';
    const live = $('#kb-reader-live');
    live.hidden = !published || !centers.length;
    if (!live.hidden) live.href = publicPath(centers[0], { article: record.id, locale: readerLocale });
    $('#kb-reader-edit').hidden = !record || !canEdit() || Boolean(record.managedSource);
    const source = $('#kb-reader-source');
    source.textContent = record?.managedSource ? 'Managed source · ' + record.managedSource : '';
    source.hidden = !record?.managedSource;
    const body = published ? text.resolvedPublishedBody ?? text.publishedBody : text?.resolvedBody ?? text?.body;
    const markup = body ? renderArticle(body) : record ? '<p class="kb-reader-empty">This article has no body yet.</p>' : '';
    if (markup !== readerMarkup) {
      readerBody.innerHTML = markup;
      for (const link of readerBody.querySelectorAll('a')) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      readerMarkup = markup;
    }
  }

  function closeReader(restoreFocus = false) {
    const previous = selectedArticleId;
    reading++;
    reader.hidden = true;
    reader.removeAttribute('aria-busy');
    selectedArticleId = readerArticle = readerLocale = undefined;
    readerBody.replaceChildren();
    readerMarkup = undefined;
    syncArticleSelection();
    if (restoreFocus) (result.querySelector(`[data-open-article="${previous}"]`) || $('#knowledge-search')).focus();
  }

  function leaveEditor() {
    const saved = article;
    stash();
    richEditor.close();
    article = null;
    reading++;
    editor.hidden = true;
    library.hidden = false;
    if (readerArticle) {
      if (saved.id === selectedArticleId) {
        readerArticle = saved;
        if (saved.translations.some(entry => entry.locale === locale)) readerLocale = locale;
      }
      displayReader();
      reader.hidden = false;
      reader.focus({ preventScroll: true });
    } else {
      closeReader();
      $('#kb-new-item').focus({ preventScroll: true });
    }
    libraryScroll.scrollTop = listScrollBeforeEdit;
    renderLibrary();
  }

  function placementControls(placements) {
    $('#kb-placement-list').innerHTML = catalog.centers.map(item => {
      const placement = placements.find(entry => entry.centerId === item.id);
      return `<div class="kb-placement" data-kb-placement="${item.id}">
        <label class="kb-checkbox"><input type="checkbox" data-use-center ${placement ? 'checked' : ''}> ${escape(item.name)}</label>
        <div class="kb-placement-options" ${placement ? '' : 'hidden'}>
          <label>Collection<select data-collection>${options([['', 'Unlisted · direct link only'], ...groupOptions(groupsFor(item.id))], placement?.collectionId)}</select></label>
          <label>Order<input type="number" data-position min="0" max="10000" value="${placement?.position || 0}"></label>
        </div>
      </div>`;
    }).join('');
  }

  function renderPreview() {
    $('#kb-preview').innerHTML = '<h1>' + escape(fieldValue('title') || 'Untitled article') + '</h1>' +
      (fieldValue('description') ? '<p class="article-summary">' + escape(fieldValue('description')) + '</p>' : '') +
      renderArticle(editorialBody);
  }

  function previewMode(enabled) {
    preview = enabled;
    $('#kb-preview').hidden = !preview;
    $('#kb-write-area').hidden = preview;
    $('#kb-toggle-preview').setAttribute('aria-pressed', String(preview));
    $('#kb-toggle-preview').textContent = preview ? 'Back to editing' : 'Preview';
    if (preview) renderPreview();
  }

  function renderEditor({ keepBody = false } = {}) {
    const translation = currentText();
    const publication = currentPublication();
    const local = pending.get(cacheKey());
    const text = local ?? translation;
    for (const k of ['title', 'description']) form.elements[k].value = text?.[k] ?? '';
    editorialBody = text?.body ?? '';
    if (!keepBody) richEditor.load(editorialBody);
    syncWordCount();
    form.elements.kind.value = local?.kind || article.kind;
    form.elements.kind.disabled = Boolean(article.id);
    const authors = catalog.teammates.map(member => [member.id, member.name]);
    if (article.bylineId && !authors.some(([id]) => id === article.bylineId)) authors.push([article.bylineId, article.bylineName]);
    const bylineId = local ? local.bylineId : article.bylineId;
    form.elements.bylineId.innerHTML = options([['', article.author || 'Article creator'], ...authors], bylineId);
    $('#kb-public-byline').hidden = fieldValue('kind') !== 'public';
    $('#kb-article-audience').hidden = fieldValue('kind') !== 'public';
    const audiences = [['everyone', 'Everyone'], ['signed-in', 'Signed-in customers'],
      ...(catalog.audiences ?? []).map(({ id, name }) => [id, name])];
    const selectedAudience = local?.audience ?? article.audience ?? 'everyone';
    if (!audiences.some(([id]) => id === selectedAudience)) audiences.push([selectedAudience, 'Unavailable segment']);
    form.elements.audience.innerHTML = options(audiences, selectedAudience);
    form.elements.audience.disabled = !canPublish();
    draftTagNames = [...(local?.tags ?? article.tags?.map(tag => tag.name) ?? [])];
    $('#kb-tag-entry').value = '';
    $('#kb-available-tags').innerHTML = options(catalog.tags.filter(tag => !tag.archived).map(tag => [tag.name, tag.name]));
    renderTagEditor();
    const languages = [...new Set([article.primaryLocale, ...article.translations.map(item => item.locale),
      ...catalog.centers.flatMap(center => center.languages), locale])];
    $('#kb-language').innerHTML = options(languages.map(key => [key, languageName(key)]), locale);
    $('#kb-placements').hidden = fieldValue('kind') !== 'public';
    form.elements.folderId.innerHTML = options([['', 'No folder'], ...groupOptions(folders())], local?.folderId ?? article.folderId);
    placementControls(local?.placements ?? publication?.placements ?? article.placements);
    if (!canPublish() && article.translations.some(item => item.publishedAt)) {
      for (const input of $('#kb-placement-list').querySelectorAll('input, select')) input.disabled = true;
    }
    $('#kb-editor-title').textContent = article.id ? translation?.title || 'New translation' : 'New article';
    $('#kb-editor-status').textContent = local ? 'Unsaved changes' : article.archived ? 'Archived' :
      publication?.error ? 'Publication failed. ' + publication.error : publication ? 'Scheduled for ' + publicationDate.format(publication.dueAt) :
      translation?.publishedAt ? 'Published ' + displayDate(translation.publishedAt) : 'Draft';
    $('#kb-editor-status').dataset.state = local ? 'unsaved' : article.archived ? 'archived' : publication?.error ? 'error' :
      publication ? 'scheduled' : translation?.publishedAt ? 'published' : 'draft';
    $('#kb-byline').textContent = article.id ? 'Created by ' + article.author + ' · Updated ' + displayDate(article.updatedAt) + ' by ' + article.editor : '';
    $('#kb-publication-actions').hidden = !article.id;
    $('#kb-unpublish').hidden = !canPublish() || !translation?.publishedAt || article.archived;
    $('#kb-publish').textContent = translation?.publishedAt ? 'Publish changes' : 'Publish article';
    $('#kb-publish').hidden = !canPublish() || Boolean(article.archived);
    $('#kb-open-schedule').hidden = !canPublish() || Boolean(article.archived) || fieldValue('kind') !== 'public';
    $('#kb-cancel-schedule').hidden = !canPublish() || !publication;
    $('#kb-archive').hidden = !canPublish();
    $('#kb-archive').textContent = article.archived ? 'Restore from archive' : 'Archive';
    confirmArchive = false;
    $('#kb-more-menu').open = false;
    const live = article.kind === 'public' && translation?.publishedAt && !article.archived && articleCenters(article, locale)[0];
    $('#kb-published-link').hidden = !live;
    if (live) $('#kb-published-link').href = publicPath(live, { article: article.id, locale });
    if (preview) renderPreview();
  }

  function syncWordCount() {
    const count = richEditor.wordCount;
    $('#kb-word-count').textContent = count + (count === 1 ? ' word' : ' words');
  }

  function renderTagEditor() {
    $('#kb-article-tags').innerHTML = draftTagNames.map((name, index) => `<li><button type="button" class="button"
      data-detach-tag="${index}" aria-label="Remove tag ${escape(name)}">${escape(name)} <span aria-hidden="true">×</span></button></li>`).join('');
  }

  function attachTag() {
    const field = $('#kb-tag-entry');
    const tag = field.value.trim();
    if (!tag) return;
    if (draftTagNames.length >= 40) return error(editorError, 'An article can have up to 40 tags.');
    if (!draftTagNames.some(name => name.normalize('NFKC').toLowerCase() === tag.normalize('NFKC').toLowerCase())) {
      error(editorError);
      draftTagNames.push(tag);
      renderTagEditor();
      markDraftChanged();
    }
    field.value = '';
    field.focus();
  }

  function markDraftChanged() {
    $('#kb-editor-status').textContent = 'Unsaved changes';
    $('#kb-editor-status').dataset.state = 'unsaved';
    if (preview) renderPreview();
  }

  async function startEditor(record, language = record.primaryLocale) {
    if (!canEdit()) return;
    const request = ++reading;
    try {
      editorModule ??= import('./article-editor.js').catch(err => { editorModule = undefined; throw err; });
      const { initArticleEditor } = await editorModule;
      if (request !== reading || view.hidden) return;
      richEditor ??= initArticleEditor({
        onChange(body) { editorialBody = body; syncWordCount(); markDraftChanged(); },
        onUpload: () => $('#kb-upload-file').click(),
        onImport: () => $('#kb-import-file').click(),
      });
    } catch {
      if (request === reading) error(reader.hidden ? '#kb-error' : '#kb-reader-error', 'The article editor could not load. Try again.');
      return;
    }
    article = record;
    filterOptions.open = false;
    locale = language;
    listScrollBeforeEdit = libraryScroll.scrollTop;
    reader.hidden = true;
    reader.removeAttribute('aria-busy');
    library.hidden = true;
    editor.hidden = false;
    $('#kb-back').setAttribute('aria-label', readerArticle ? 'Back to article' : 'Back to articles');
    libraryScroll.scrollTop = 0;
    $('#kb-new-language').value = '';
    error('#kb-editor-error');
    previewMode(false);
    renderEditor();
    form.elements.title.focus();
  }

  async function openArticle(id, focus = false) {
    const sequence = ++reading;
    if (id !== selectedArticleId) {
      selectedArticleId = id;
      readerArticle = readerLocale = undefined;
      readerScroll.scrollTop = 0;
    }
    reader.hidden = false;
    reader.setAttribute('aria-busy', 'true');
    error('#kb-reader-error');
    displayReader();
    syncArticleSelection();
    if (focus) reader.focus({ preventScroll: true });
    try {
      const record = await api(apiPath('/articles/' + id));
      if (sequence !== reading) return;
      readerArticle = record;
      if (!record.translations.some(entry => entry.locale === readerLocale)) readerLocale = record.primaryLocale;
      displayReader();
    } catch (err) {
      if (sequence === reading) error('#kb-reader-error', err.message);
    } finally {
      if (sequence === reading) reader.removeAttribute('aria-busy');
    }
  }

  function changeLocale(value) {
    if (!helpLocalePattern.test(value)) {
      error('#kb-editor-error', 'Use a language code such as en or es.');
      return;
    }
    stash();
    locale = value;
    $('#kb-new-language').value = '';
    error('#kb-editor-error');
    renderEditor();
  }

  function readForm() {
    const kind = fieldValue('kind');
    const placements = kind === 'public' ? [...$('#kb-placement-list').querySelectorAll('[data-kb-placement]')].flatMap(row => {
      if (!row.querySelector('[data-use-center]').checked) return [];
      return [{ centerId: Number(row.dataset.kbPlacement), collectionId: Number(row.querySelector('[data-collection]').value) || null,
        position: Number(row.querySelector('[data-position]').value) }];
    }) : [];
    return { kind, locale, folderId: Number(fieldValue('folderId')) || null, title: fieldValue('title'),
      ...(kind === 'public' ? { audience: fieldValue('audience') || 'everyone' } : {}),
      description: fieldValue('description'), body: editorialBody, placements,
      tags: draftTagNames, bylineId: kind === 'public' ? Number(fieldValue('bylineId')) || null : null };
  }

  async function writeArticle(action, sourceRevision, dueAt) {
    if (busy || !article) return false;
    const scope = workspace;
    const editing = article;
    let persisted;
    const writing = ['save', 'publish', 'schedule'].includes(action);
    const errorTarget = action === 'schedule' ? '#kb-schedule-error' : editorError;
    if (writing && !form.checkValidity()) {
      if (action === 'schedule') { error(errorTarget, 'Finish the article details before scheduling.'); return false; }
      if (preview) previewMode(false);
      form.reportValidity();
      return false;
    }
    const values = writing ? readForm() : { locale };
    if (values.body?.length > maxBodyLength) {
      error(errorTarget, 'This article has reached the size limit.');
      return false;
    }
    if ((action === 'publish' || action === 'schedule') && !values.body) {
      if (preview) previewMode(false);
      error(errorTarget, 'Write some article content before publishing.');
      if (action === 'publish') richEditor.focus();
      return false;
    }
    const controls = [...editor.querySelectorAll('button, input, select, textarea')];
    const disabled = controls.map(input => input.disabled);
    for (const input of controls) input.disabled = true;
    busy = true;
    richEditor.setEditable(false);
    error(errorTarget);
    try {
      const path = '/articles' + (article.id ? '/' + article.id : '');
      const record = await api(apiPath(path), editing.id ? 'PATCH' : 'POST', {
        ...values, action, sourceRevision, dueAt, revision: editing.revision,
      });
      if (scope !== workspace || editing !== article) return false;
      const oldKey = cacheKey();
      article = persisted = record;
      const oldPrefix = (editing.id ?? 'new') + ':';
      if (!editing.id) {
        for (const [key, value] of pending) if (key.startsWith(oldPrefix)) {
          pending.delete(key);
          pending.set(record.id + ':' + key.slice(oldPrefix.length), value);
        }
      }
      pending.delete(oldKey);
      pending.delete(cacheKey());
      const messages = { save: 'Draft saved', publish: 'Article published', unpublish: 'Language unpublished',
        archive: 'Article archived', restore: 'Article restored', restore_revision: 'Version restored as draft',
        schedule: 'Article scheduled', cancel_schedule: 'Publication canceled' };
      for (const [index, input] of controls.entries()) input.disabled = disabled[index];
      renderEditor({ keepBody: writing });
      notice(messages[action]);
      reload();
      return true;
    } catch (err) { if (scope === workspace && (editing === article || persisted === article)) error(errorTarget, err.message); }
    finally {
      busy = false;
      if (scope === workspace && article === editing) controls.forEach((input, index) => { input.disabled = disabled[index]; });
      richEditor.setEditable(true);
    }
    return false;
  }

  function groupParents(current, preferred = '') {
    const centerId = Number(groupForm.elements.center.value) || null;
    groupForm.elements.parent.innerHTML = options([['', 'Top level'], ...groupOptions(groupsFor(centerId).filter(entry => entry.id !== current?.id))], preferred);
  }

  function openGroup(record = null) {
    group = record;
    confirmGroup = false;
    groupForm.reset();
    const internal = record ? record.centerId === null : tab === 'folders';
    const centerID = internal ? '' : record?.centerId ?? catalog.centers[0]?.id ?? '';
    $('#kb-group-center-label').hidden = internal;
    $('#kb-group-translations').hidden = internal;
    groupForm.elements.center.innerHTML = options(internal ? [['', 'Internal']] : catalog.centers.map(entry => [entry.id, entry.name]), centerID);
    groupForm.elements.center.disabled = Boolean(record);
    groupForm.elements.name.value = record?.name || '';
    groupForm.elements.description.value = record?.description || '';
    groupForm.elements.position.value = record?.position || 0;
    groupParents(record, record?.parentId);
    $('#kb-group-title').textContent = (record ? 'Edit ' : 'New ') + (internal ? 'folder' : 'collection');
    $('#kb-remove-group').hidden = !record;
    $('#kb-remove-group').textContent = 'Delete…';
    $('#kb-remove-group-note').hidden = true;
    error('#kb-group-error');
    groupDialog.showModal();
  }

  async function writeGroup(remove = false) {
    if (busy) return;
    const scope = workspace;
    const saved = group;
    const translations = { ...group?.translations };
    const values = Object.fromEntries(new FormData(groupForm));
    if (values.translationLanguage.trim()) translations[values.translationLanguage.trim().toLowerCase()] = {
      name: values.translationName, description: values.translationDescription,
    };
    const input = {
      name: values.name, description: values.description, position: Number(values.position), translations,
      centerId: Number(values.center) || null, parentId: Number(values.parent) || null,
    };
    busy = true;
    error('#kb-group-error');
    try {
      await api(apiPath('/groups' + (saved ? '/' + saved.id : '')), remove ? 'DELETE' : saved ? 'PATCH' : 'POST', input);
      if (scope !== workspace || saved !== group) return;
      groupDialog.close();
      notice(remove ? 'Deleted' : 'Saved');
      await reload();
    } catch (err) { if (scope === workspace && saved === group) error('#kb-group-error', err.message); }
    finally { busy = false; }
  }

  const copyValue = (id, value) => `<div class="desk-copy-value"><code id="${id}">${escape(value)}</code><button class="button small" type="button" data-copy-target="${id}"><span class="icon i-copy" aria-hidden="true"></span>Copy</button></div>`;
  const domainStep = (index, title, body) => `<li><span class="desk-step-marker" aria-hidden="true">${index}</span><div><strong>${title}</strong>${body}</div></li>`;
  const domainPhases = {
    dns: ['Waiting for DNS', 'yellow'], certificate: ['Securing', 'blue'], live: ['Live', 'green'], failed: ['Needs attention', 'red'],
  };
  let domainBusy = false;
  let domainRemoveArmed = false;
  let domainTimer;

  // Workspace owners connect their own subdomain here. PlentyChat issues the certificate once the CNAME is in place.
  function customDomainSection(record) {
    const domain = record.customDomain;
    const errorLine = '<p id="kb-domain-error" class="form-error" role="alert" hidden></p>';
    if (!domain) return `<span class="kb-field-label">Custom domain</span>
      <p class="desk-field-hint">Show this Help Center at your own address, like <code>help.yourcompany.com</code>. You’ll need access to your domain’s DNS settings.</p>
      <div class="kb-domain-connect"><input id="kb-domain-input" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false"
        maxlength="253" placeholder="help.yourcompany.com" aria-label="Your domain" aria-describedby="kb-domain-error">
        <button class="button" type="button" data-domain-action="connect">Connect domain</button></div>${errorLine}`;
    const [label, tone] = domainPhases[domain.phase] ?? domainPhases.dns;
    const url = 'https://' + domain.hostname;
    const labels = domain.hostname.split('.');
    const shortName = labels.length === 3 ? labels[0] : '';
    const summary = {
      dns: 'Add the DNS record below where you manage your domain. PlentyChat checks for it automatically.',
      certificate: 'Your DNS record is in place. PlentyChat is issuing a security certificate, which usually takes a few minutes.',
      live: `Customers can open this Help Center at <a href="${escape(url)}" target="_blank" rel="noopener">${escape(url)}</a>.`,
      failed: 'PlentyChat couldn’t finish setting up this domain. Check the DNS record below, then try again.',
    }[domain.phase] ?? '';
    const dnsLine = domain.phase === 'live' ? '' : domain.dns === 'missing' ? `We can’t see a CNAME record for <code>${escape(domain.hostname)}</code> yet.` :
      domain.dns === 'other' ? `<code>${escape(domain.hostname)}</code> points to <code>${escape(domain.dnsTarget)}</code>. Change it to <code>${escape(domain.target)}</code>.` :
      domain.dns === 'ok' ? 'We found your DNS record.' : '';
    const checked = domain.checkedAt ? ' Last checked ' + relativeDate(domain.checkedAt).toLowerCase() + '.' : '';
    const steps = domain.phase === 'live' ? '' : `<ol class="desk-steps">
        ${domainStep(1, 'Add a CNAME record', `<p>Sign in where you manage your domain’s DNS (for example Cloudflare, GoDaddy or Namecheap) and add this record:</p>
          <dl class="kb-dns-record"><dt>Type</dt><dd><code>CNAME</code></dd>
            <dt>Name or Host</dt><dd><code>${escape(shortName || domain.hostname)}</code>${shortName ? ' (only the part before your domain)' : ''}</dd>
            <dt>Value or Target</dt><dd>${copyValue('kb-domain-target', domain.target)}</dd></dl>
          <p>If your DNS is on Cloudflare, set the record’s proxy status to <strong>DNS only</strong>.</p>`)}
        ${domainStep(2, 'Wait for PlentyChat to check it', '<p>PlentyChat checks while this page is open. DNS changes usually show up within minutes but can take up to 48 hours.</p>')}
      </ol>`;
    const actions = [
      domain.phase === 'live' ? `<a class="button small" href="${escape(url)}" target="_blank" rel="noopener">Open ${kbIcon('external')}</a>` :
        '<button class="button small" type="button" data-domain-action="check">Check now</button>',
      domain.phase === 'failed' ? '<button class="button small" type="button" data-domain-action="retry">Try again</button>' : '',
      `<button class="button small danger-button" type="button" data-domain-action="remove">${domainRemoveArmed ? 'Remove domain' : 'Remove…'}</button>`,
      domainRemoveArmed ? '<button class="button small" type="button" data-domain-action="keep">Keep domain</button>' : '',
    ].join('');
    return `<span class="kb-field-label">Custom domain</span>
      <div class="kb-domain-card" aria-live="polite">
        <div class="kb-domain-head"><strong>${escape(domain.hostname)}</strong><span class="badge badge-dot" data-tone="${tone}">${label}</span></div>
        <p class="desk-field-hint">${summary}</p>
        ${steps}
        ${dnsLine || checked ? `<p class="desk-field-hint kb-domain-status">${dnsLine}${checked}</p>` : ''}
        ${domain.problem ? `<p class="desk-field-hint kb-domain-problem">${escape(domain.problem)}</p>` : ''}
        ${domainRemoveArmed ? `<p class="desk-field-hint">Customers won’t reach this Help Center at <code>${escape(domain.hostname)}</code> anymore. Remove the CNAME record from your DNS afterward.</p>` : ''}
        <div class="kb-domain-actions">${actions}</div>
        ${errorLine}
      </div>`;
  }

  function renderCenterAddress() {
    const container = $('#kb-center-custom-host');
    if (!center) return;
    container.innerHTML = centerAddress(center);
    clearTimeout(domainTimer);
    // Keep checking while the owner waits for DNS and the certificate.
    if (['dns', 'certificate'].includes(center.customDomain?.phase))
      domainTimer = setTimeout(() => domainRequest('poll'), 20_000);
  }

  async function domainRequest(action) {
    if (domainBusy || !center || !centerDialog.open) return;
    const scope = workspace;
    const record = center;
    const path = apiPath('/centers/' + record.id + '/domain');
    let request;
    if (action === 'connect') {
      const hostname = $('#kb-domain-input').value.trim();
      if (!hostname) return error('#kb-domain-error', 'Enter a domain like help.yourcompany.com.');
      request = () => api(path, 'PUT', { hostname });
    } else if (action === 'remove' || action === 'keep') {
      if (action === 'keep' || !domainRemoveArmed) {
        domainRemoveArmed = action === 'remove';
        renderCenterAddress();
        return;
      }
      request = () => api(path, 'DELETE');
    } else if (action === 'retry') request = () => api(path + '/retry', 'POST');
    // "poll" lets the server decide whether it's time to ask Cloudflare again; "check" always asks.
    else request = () => api(path + (action === 'check' ? '?check=1' : ''));
    const buttons = () => $('#kb-center-custom-host').querySelectorAll('[data-domain-action]');
    domainBusy = true;
    for (const button of buttons()) button.disabled = true;
    try {
      const { domain } = await request();
      if (scope !== workspace || record !== center) return;
      record.customDomain = domain;
      domainRemoveArmed = false;
      renderCenterAddress();
      if (action === 'connect') notice('Domain connected. Add the DNS record to finish.');
      if (action === 'remove') notice('Domain removed');
    } catch (err) {
      if (scope === workspace && record === center) error('#kb-domain-error', err.message);
    } finally {
      domainBusy = false;
      for (const button of buttons()) button.disabled = false;
    }
  }

  $('#kb-center-custom-host').addEventListener('click', event => {
    const button = event.target.closest('[data-domain-action]');
    if (button) domainRequest(button.dataset.domainAction);
  });
  $('#kb-center-custom-host').addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.target.id !== 'kb-domain-input') return;
    event.preventDefault();
    domainRequest('connect');
  });
  centerDialog.addEventListener('close', () => {
    clearTimeout(domainTimer);
    domainRemoveArmed = false;
  });

  function centerAddress(record) {
    const own = record.customHostname;
    const managed = Boolean(catalog?.customDomains) && !own;
    const step = domainStep;
    return `<span class="kb-field-label">Public address</span>${copyValue('kb-center-public-url', location.origin + publicPath(record))}
      ${own ? `<span class="kb-field-label">Your own domain</span>${copyValue('kb-center-own-domain', own)}` : ''}
      <p class="desk-field-hint">Customers can open this Help Center while <strong>Enable this Help Center</strong> is on under Visibility. They see published articles placed in it.${own ?
        ' To change or remove your own domain, ask whoever runs your PlentyChat server.' : ''}</p>
      ${managed ? customDomainSection(record) : ''}
      ${own || managed ? '' : `<details class="settings-disclosure setup-more kb-domain-guide">
        <summary>Use your own domain, like help.yourcompany.com</summary>
        <p>PlentyChat serves your Help Center on your own domain once whoever runs your PlentyChat server approves it. You’ll need access to your domain’s DNS settings.</p>
        <ol class="desk-steps">
          ${step(1, 'Pick a subdomain', '<p>Choose a subdomain of a domain you own that isn’t used for anything else, like <code>help.yourcompany.com</code>.</p>')}
          ${step(2, 'Send these details to whoever runs your PlentyChat server', `<p>Send them your subdomain and these two slugs. They add the domain to the server’s approved list (<code>SUPPORT_HELP_DOMAINS</code>), set up HTTPS for it, and tell you where to point your DNS record.</p>
            <span class="kb-field-label">Workspace slug</span>${copyValue('kb-center-workspace-slug', workspace.slug)}
            <span class="kb-field-label">Help Center slug</span>${copyValue('kb-center-slug', record.slug)}`)}
          ${step(3, 'Add a DNS record where you manage your domain', `<p>Sign in to your domain provider (for example Cloudflare, GoDaddy or Namecheap) and open its DNS settings. Add the record your server operator gives you. It’s usually a CNAME record:</p>
            <dl class="kb-dns-record"><dt>Type</dt><dd><code>CNAME</code></dd><dt>Name or Host</dt><dd><code>help</code> (only the part before your domain)</dd><dt>Value or Target</dt><dd>The address your server operator gave you</dd></dl>
            <p>If they give you an IP address instead, add an <code>A</code> record (or <code>AAAA</code> for an IPv6 address) with that value.</p>`)}
          ${step(4, 'Wait for DNS to update', '<p>It often takes a few minutes, but can take up to 48 hours.</p>')}
        </ol>
        <p class="desk-setup-check"><strong>Check it worked:</strong> Open your subdomain in a private browser window. You should see this Help Center. Once the domain is approved, this page also shows it under <strong>Your own domain</strong>. If you see an error or a security warning, check the DNS record for typos, then ask your server operator to confirm the domain is approved.</p>
      </details>`}`;
  }

  function openCenter(record = null) {
    center = record;
    centerForm.reset();
    centerForm.elements.name.value = record?.name || '';
    centerForm.elements.slug.value = record?.slug || '';
    centerForm.elements.slug.disabled = Boolean(record);
    const hostname = $('#kb-center-custom-host');
    hostname.hidden = !record;
    domainRemoveArmed = false;
    clearTimeout(domainTimer);
    if (record) renderCenterAddress();
    else hostname.innerHTML = '';
    centerForm.elements.heading.value = record?.heading || 'How can we help?';
    centerForm.elements.description.value = record?.description || '';
    const customColor = helpCustomColor(record?.theme);
    centerColorInput.value = customColor || '';
    centerForm.elements.theme.innerHTML = options(centerThemeChoices, customColor ? 'custom' : record?.theme || 'indigo');
    $('#kb-theme-swatches').innerHTML = centerThemeChoices.map(([key, label]) =>
      `<button type="button" class="kb-theme-swatch theme-${escape(key)}" data-theme-choice="${escape(key)}" aria-pressed="false"><span aria-hidden="true"></span>${escape(label)}</button>`).join('');
    syncThemeSwatches();
    centerForm.elements.font.innerHTML = options(Object.entries(helpFonts), record?.font || 'system');
    centerLogoChange = undefined;
    centerFooterRows.replaceChildren();
    for (const link of record?.footerLinks || []) appendFooterLink(link);
    $('#kb-center-preview').open = true;
    centerForm.elements.languages.value = (record?.languages || ['en']).join(', ');
    centerForm.elements.enabled.checked = record?.enabled ?? true;
    centerForm.elements.chatLink.checked = record?.chatLink ?? true;
    centerForm.elements.indexable.checked = record?.indexable ?? true;
    centerForm.elements.relatedArticles.checked = record?.relatedArticles ?? false;
    centerForm.elements.showAuthor.checked = record?.showAuthor ?? false;
    centerForm.elements.analyticsConsent.checked = record?.analyticsConsent ?? false;
    centerForm.elements.analyticsMessage.value = record?.analyticsMessage || '';
    $('#kb-analytics-count').textContent = number.format(record?.analyticsViews ?? 0) + ' consented page views in the last 30 days';
    renderAnalyticsSettings();
    $('#kb-center-title').textContent = record ? 'Help Center settings' : 'New Help Center';
    error('#kb-center-error');
    updateCenterPreview();
    centerDialog.showModal();
  }

  function syncThemeSwatches() {
    const theme = centerForm.elements.theme.value;
    for (const swatch of $('#kb-theme-swatches').children) swatch.setAttribute('aria-pressed', String(swatch.dataset.themeChoice === theme));
    centerColorInput.disabled = theme !== 'custom';
    centerColorField.hidden = centerColorInput.disabled;
  }

  $('#kb-theme-swatches').addEventListener('click', event => {
    const swatch = event.target.closest('[data-theme-choice]');
    if (!swatch) return;
    centerForm.elements.theme.value = swatch.dataset.themeChoice;
    syncThemeSwatches();
    updateCenterPreview();
    if (!centerColorInput.disabled) centerColorInput.focus();
  });

  function appendFooterLink({ label = '', href = '' } = {}) {
    centerFooterRows.insertAdjacentHTML('beforeend', `<div class="kb-center-footer-row">
      <label>Link label<input data-footer-label maxlength="80" required value="${escape(label)}"></label>
      <label>Link address<input data-footer-address maxlength="1200" required value="${escape(href)}"></label>
      <button class="button icon-button" type="button" data-remove-footer aria-label="Remove footer link" title="Remove footer link">${kbIcon('close')}</button></div>`);
  }

  const readFooterLinks = () => Array.from(centerFooterRows.children, row => ({
    label: row.querySelector('[data-footer-label]').value.trim(), href: row.querySelector('[data-footer-address]').value.trim(),
  }));

  function updateCenterPreview() {
    const logo = centerLogoChange === null ? '' : centerPreviewURL || (center?.hasLogo ? helpLogoPath(workspace.slug, center.slug) : '');
    $('#kb-center-clear-logo').hidden = !logo;
    $('#kb-center-add-footer').disabled = centerFooterRows.children.length >= 8;
    const preview = $('#kb-center-preview-page');
    preview.className = 'kb-brand-preview theme-' + centerForm.elements.theme.value + ' help-font-' + centerForm.elements.font.value;
    const color = helpCustomColor(centerColorInput.value);
    const selectedColor = centerColorInput.disabled ? null : color;
    preview.style.setProperty('--preview-accent', selectedColor || '');
    preview.style.setProperty('--preview-foreground', selectedColor ? helpColorForeground(selectedColor) : '');
    $('#kb-theme-swatches [data-theme-choice="custom"]').style.setProperty('--custom-swatch', color || '');
    const links = readFooterLinks().filter(link => link.label && link.href);
    preview.innerHTML = `<header>${logo ? '<img src="' + escape(logo) + '" alt="">' : ''}
      <strong>${escape(centerForm.elements.name.value)}</strong>
      <h3>${escape(centerForm.elements.heading.value)}</h3>
      ${centerForm.elements.description.value ? '<p>' + escape(centerForm.elements.description.value) + '</p>' : ''}
      </header>${links.length ? '<footer>' + links.map(link => '<span>' + escape(link.label) + '</span>').join('') + '</footer>' : ''}`;
  }

  function revokeCenterPreview() {
    if (centerPreviewURL) URL.revokeObjectURL(centerPreviewURL);
    centerPreviewURL = undefined;
  }

  centerDialog.addEventListener('close', revokeCenterPreview);
  centerForm.addEventListener('input', event => { if (event.target !== centerLogoInput) updateCenterPreview(); });
  centerForm.elements.analyticsConsent.addEventListener('input', renderAnalyticsSettings);
  function renderAnalyticsSettings() {
    const enabled = centerForm.elements.analyticsConsent.checked;
    $('#kb-analytics-message').hidden = !enabled;
    $('#kb-analytics-count').hidden = !enabled;
  }
  centerLogoInput.addEventListener('change', () => {
    const file = centerLogoInput.files[0];
    if (!file) return;
    if (file.size > 2_000_000 || !imageTypes.has(file.type)) {
      centerLogoInput.value = '';
      error('#kb-center-error', 'Choose a PNG, JPEG, GIF, or WebP image up to 2 MB.');
      return;
    }
    revokeCenterPreview();
    centerLogoChange = file;
    centerPreviewURL = URL.createObjectURL(file);
    error('#kb-center-error');
    updateCenterPreview();
  });
  $('#kb-center-clear-logo').addEventListener('click', () => {
    revokeCenterPreview();
    centerLogoChange = null;
    centerLogoInput.value = '';
    updateCenterPreview();
  });
  $('#kb-center-add-footer').addEventListener('click', () => {
    if (centerFooterRows.children.length >= 8) return;
    appendFooterLink();
    updateCenterPreview();
    centerFooterRows.lastElementChild.querySelector('input').focus();
  });
  centerFooterRows.addEventListener('click', event => {
    const button = event.target.closest('[data-remove-footer]');
    if (!button) return;
    button.closest('.kb-center-footer-row').remove();
    updateCenterPreview();
    if (!$('#kb-center-add-footer').disabled) $('#kb-center-add-footer').focus();
  });

  centerForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const scope = workspace;
    const saved = center;
    const input = Object.fromEntries(new FormData(centerForm));
    if (input.theme === 'custom') input.theme = centerColorInput.value;
    input.languages = input.languages.split(',').map(code => code.trim().toLowerCase()).filter(Boolean);
    input.enabled = centerForm.elements.enabled.checked;
    input.chatLink = centerForm.elements.chatLink.checked;
    input.indexable = centerForm.elements.indexable.checked;
    input.relatedArticles = centerForm.elements.relatedArticles.checked;
    input.showAuthor = centerForm.elements.showAuthor.checked;
    input.analyticsConsent = centerForm.elements.analyticsConsent.checked;
    input.footerLinks = readFooterLinks();
    input.revision = saved?.revision;
    busy = true;
    error('#kb-center-error');
    try {
      if (centerLogoChange !== undefined) input.logo = centerLogoChange ? await encodedImage(centerLogoChange) : null;
      if (scope !== workspace || saved !== center || !centerDialog.open) return;
      await api(apiPath('/centers' + (saved ? '/' + saved.id : '')), saved ? 'PATCH' : 'POST', input);
      if (scope !== workspace || saved !== center) return;
      centerDialog.close();
      notice('Help Center saved');
      await reload();
    } catch (err) { if (scope === workspace && saved === center) error('#kb-center-error', err.message); }
    finally { busy = false; }
  });

  function populateRedirectForm() {
    redirectForm.elements.source.value = editingRedirect?.source || '';
    redirectForm.elements.source.placeholder = publicPath(redirectCenter) + '/articles/old-name';
    redirectForm.elements.articleId.innerHTML = options([['', 'Choose a published article'], ...redirectData.targets.map(item => [item.id, item.title])],
      editingRedirect?.articleId);
    $('#kb-redirect-reset').hidden = !editingRedirect;
  }

  function renderRedirects() {
    redirectForm.hidden = false;
    const titles = new Map(redirectData.targets.map(item => [item.id, item.title]));
    redirectList.innerHTML = showTable(['Old path', 'Destination', 'Actions'], redirectData.redirects.map(item => `<tr>
      <th scope="row" class="kb-redirect-source">${escape(item.source)}</th>
      <td>${escape(titles.get(item.articleId) || 'Unavailable')}</td>
      <td><div class="people-row-actions"><button class="button contact-edit-button" type="button" data-edit-redirect="${item.id}">Edit</button>
        <button class="button danger-button contact-edit-button" type="button" data-remove-redirect="${item.id}">${removingRedirect === item.id ? 'Confirm removal' : 'Remove'}</button></div></td></tr>`),
    'No article redirects.');
  }

  async function openRedirects(record) {
    redirectCenter = record;
    redirectData = editingRedirect = removingRedirect = undefined;
    redirectForm.hidden = true;
    redirectList.textContent = 'Loading redirects…';
    error('#kb-redirect-error');
    redirectDialog.showModal();
    try {
      const data = await api(apiPath('/centers/' + record.id + '/redirects'));
      if (!redirectDialog.open || redirectCenter !== record) return;
      redirectData = data;
      populateRedirectForm();
      renderRedirects();
    } catch (err) {
      if (redirectDialog.open && redirectCenter === record) redirectList.textContent = err.message;
    }
  }

  async function writeRedirect(method, id, payload) {
    if (busy || !redirectCenter || !redirectData) return;
    const record = redirectCenter;
    const scope = workspace;
    const suffix = '/centers/' + record.id + '/redirects' + (id ? '/' + id : '');
    error('#kb-redirect-error');
    busy = true;
    try {
      const data = await api(apiPath(suffix), method, payload);
      if (scope !== workspace || record !== redirectCenter || !redirectDialog.open) return;
      redirectData = data;
      editingRedirect = removingRedirect = undefined;
      populateRedirectForm();
      renderRedirects();
      notice(method === 'DELETE' ? 'Redirect removed.' : 'Redirect saved.');
    } catch (err) {
      if (scope === workspace && record === redirectCenter && redirectDialog.open) error('#kb-redirect-error', err.message);
    } finally { busy = false; }
  }

  redirectList.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (busy || !button || !redirectData) return;
    if (button.dataset.editRedirect) {
      editingRedirect = redirectData.redirects.find(item => item.id === Number(button.dataset.editRedirect));
      removingRedirect = undefined;
      populateRedirectForm();
      renderRedirects();
      redirectForm.elements.source.focus();
    } else if (button.dataset.removeRedirect) {
      const id = Number(button.dataset.removeRedirect);
      if (removingRedirect === id) writeRedirect('DELETE', id);
      else {
        removingRedirect = id;
        renderRedirects();
        redirectList.querySelector(`[data-remove-redirect="${id}"]`)?.focus();
      }
    }
  });

  redirectForm.addEventListener('submit', event => {
    event.preventDefault();
    writeRedirect(editingRedirect ? 'PATCH' : 'POST', editingRedirect?.id,
      { source: redirectForm.elements.source.value, articleId: Number(redirectForm.elements.articleId.value) });
  });
  $('#kb-redirect-reset').addEventListener('click', () => {
    editingRedirect = undefined;
    populateRedirectForm();
  });

  function showAccessMembers(members) {
    accessMembers = members;
    const select = accessForm.elements.userId;
    select.innerHTML = options(members.map(member => [member.id, member.name]), select.value);
    accessForm.hidden = members.length === 0;
    $('#kb-access-status').textContent = members.length ? '' : 'No non-owner teammates in this workspace.';
    accessForm.elements.access.value = members.find(member => String(member.id) === select.value)?.access || 'publish';
  }

  $('#kb-open-access').addEventListener('click', async () => {
    const scope = workspace;
    if (scope.role !== 'owner' || accessDialog.open) return;
    accessForm.hidden = true;
    $('#kb-access-status').textContent = 'Loading teammates…';
    error('#kb-access-error');
    accessDialog.showModal();
    try {
      const { members } = await api(apiPath('/access'));
      if (scope === workspace && accessDialog.open) showAccessMembers(members);
    } catch (err) {
      if (scope === workspace && accessDialog.open) $('#kb-access-status').textContent = err.message;
    }
  });
  accessForm.elements.userId.addEventListener('change', () => {
    const member = accessMembers.find(item => String(item.id) === accessForm.elements.userId.value);
    if (member) accessForm.elements.access.value = member.access;
  });
  accessForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const scope = workspace;
    const submit = event.submitter;
    const input = { userId: Number(accessForm.elements.userId.value), access: accessForm.elements.access.value };
    busy = submit.disabled = true;
    error('#kb-access-error');
    try {
      const { members } = await api(apiPath('/access'), 'PATCH', input);
      if (scope !== workspace || !accessDialog.open) return;
      showAccessMembers(members);
      accessDialog.close();
      notice('Knowledge access saved.');
    } catch (err) {
      if (scope === workspace && accessDialog.open) error('#kb-access-error', err.message);
    } finally { busy = submit.disabled = false; }
  });

  async function loadStats(id) {
    const sequence = ++statsRequest;
    try {
      const data = await api(apiPath('/stats' + (id ? '/' + id : '')));
      if (sequence !== statsRequest) return;
      if (id) {
        if (statsDialog.open) $('#kb-stat-results').innerHTML = '<p>Last 30 days</p>' + statsContent(data) +
          '<h3>Conversations sharing this article</h3>' + conversationEvidence(data.conversations);
      } else {
        libraryStats = data;
        if (tab === 'insights') renderLibrary();
      }
    } catch (err) {
      if (sequence !== statsRequest) return;
      if (id) $('#kb-stat-results').textContent = err.message;
      else error('#kb-error', err.message);
    }
  }

  function showHistory() {
    $('#kb-history-results').innerHTML = article.history.map(item => `<div class="kb-history-entry">
      <div><strong>${escape(item.title)}</strong><span>${escape(languageName(item.locale))} · ${displayDate(item.savedAt)} · ${escape(item.editor)}</span></div>
      <button class="button contact-edit-button" type="button" data-restore-revision="${item.revision}" data-revision-language="${escape(item.locale)}">Restore draft</button>
    </div>`).join('');
    historyDialog.showModal();
  }

  async function searchArticles() {
    const sequence = ++shareRequest;
    try {
      const data = await api(apiPath('/share?q=' + encodeURIComponent(shareSearch.value)));
      if (sequence !== shareRequest || !shareDialog.open) return;
      shareResults = data.articles;
      $('#kb-share-results').innerHTML = shareResults.map((entry, index) => `<button class="filter-choice kb-share-choice" type="button" data-insert-article="${index}">
        <strong>${escape(entry.title)}</strong><span>${escape(languageName(entry.locale))}${entry.description ? ' · ' + escape(entry.description) : ''}</span></button>`).join('') ||
        '<p class="list-empty">No published articles match your search.</p>';
    } catch (err) { if (sequence === shareRequest && shareDialog.open) $('#kb-share-results').textContent = err.message; }
  }

  function openShare() {
    if (!canShare() || shareDialog.open) return;
    shareSearch.value = '';
    shareResults = [];
    $('#kb-share-results').textContent = 'Loading articles…';
    shareDialog.showModal();
    searchArticles();
  }

  $('#knowledge-nav').addEventListener('click', event => {
    const button = event.target.closest('[data-kb-tab]');
    if (button && !busy) chooseTab(button.dataset.kbTab);
  });
  $('#kb-new-item').addEventListener('click', () => {
    if (tab === 'centers') openCenter();
    else if (tab === 'articles') {
      const center = catalog.centers[0];
      startEditor({ id: null, kind: 'public', folderId: null, primaryLocale: center?.languages[0] || 'en', translations: [],
        placements: center ? [{ centerId: center.id, collectionId: null, position: 0 }] : [] });
    } else openGroup();
  });
  async function updateArticleSearch() {
    const search = librarySearch();
    if (!workspace || !search.get('q') || tab !== 'articles') return;
    const key = search.toString();
    const sequence = ++searchSequence;
    try {
      const { ids } = await api(apiPath('/search?' + key));
      if (sequence !== searchSequence || tab !== 'articles') return;
      searchMatch = { key, ids: new Set(ids) };
      renderLibrary();
    } catch (err) { if (sequence === searchSequence) error('#kb-error', err.message); }
  }

  function clearFilters() {
    $('#knowledge-search').value = '';
    $('#kb-kind-filter').value = '';
    $('#kb-status-filter').value = 'current';
    for (const id of ['#kb-folder-filter', '#kb-center-filter', '#kb-language-filter', '#kb-author-filter', '#kb-tag-filter']) $(id).value = '';
    selectedArticles.clear();
    searchSequence++;
    searchMatch = undefined;
    clearTimeout(searchTimer);
    renderLibrary();
    $('#knowledge-search').focus();
  }

  $('#knowledge-filters').addEventListener('input', event => {
    selectedArticles.clear();
    if (['knowledge-search', 'kb-language-filter', 'kb-author-filter', 'kb-center-filter', 'kb-tag-filter'].includes(event.target.id)) {
      searchSequence++;
      searchMatch = undefined;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(updateArticleSearch, event.target.id === 'knowledge-search' ? 180 : 0);
    }
    renderLibrary();
  });
  result.addEventListener('change', event => {
    const input = event.target.closest('[data-select-article]');
    if (!input) return;
    const record = catalog.articles.find(item => item.id === Number(input.dataset.selectArticle));
    if (!record) return;
    if (input.checked) {
      if (selectedArticles.size >= 500) {
        input.checked = false;
        notice('You can select up to 500 articles.');
        return;
      }
      selectedArticles.set(record.id, record.revision);
    } else selectedArticles.delete(record.id);
    libraryMarkup = undefined;
    renderBulkMove();
  });
  function clearCollectionDrag() {
    activeDrop?.classList.remove('drop-target');
    activeDrop = draggingArticle = undefined;
  }
  result.addEventListener('dragstart', event => {
    const row = event.target.closest('[data-collection-article]');
    if (!workspace || busy || !row || !event.dataTransfer) return;
    const id = Number(row.dataset.collectionArticle);
    const article = catalog.articles.find(entry => entry.id === id);
    if (!article) return;
    draggingArticle = { id, revision: article.revision, centerId: Number(row.dataset.center) };
    event.dataTransfer.setData('text/plain', article.title);
    event.dataTransfer.effectAllowed = 'move';
  });
  function collectionDropTarget(event) {
    const target = event.target.closest('[data-drop-collection]');
    return draggingArticle && target && Number(target.dataset.center) === draggingArticle.centerId &&
      Number(target.dataset.beforeArticle) !== draggingArticle.id ? target : null;
  }
  result.addEventListener('dragover', event => {
    const target = collectionDropTarget(event);
    if (activeDrop !== target) activeDrop?.classList.remove('drop-target');
    activeDrop = target;
    if (!target) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    target.classList.add('drop-target');
  });
  result.addEventListener('dragend', clearCollectionDrag);
  result.addEventListener('drop', async event => {
    const target = collectionDropTarget(event);
    if (!target || busy) return;
    event.preventDefault();
    const scope = workspace;
    const payload = { ...draggingArticle, collectionId: Number(target.dataset.dropCollection),
      beforeId: Number(target.dataset.beforeArticle) || null };
    clearCollectionDrag();
    busy = true;
    error('#kb-error');
    try {
      await api(apiPath('/collections/move-article'), 'POST', payload);
      if (scope !== workspace) return;
      notice('Collection updated.');
      await reload();
    } catch (err) {
      if (scope === workspace) {
        await reload();
        error('#kb-error', err.message);
      }
    } finally { busy = false; }
  });
  $('#kb-clear-selection').addEventListener('click', () => {
    selectedArticles.clear();
    renderLibrary();
    result.querySelector('[data-select-article]')?.focus();
  });
  moveForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !selectedArticles.size) return;
    const scope = workspace;
    const submit = event.submitter;
    const folderId = moveForm.elements.folder.value === 'root' ? null : Number(moveForm.elements.folder.value);
    const articles = [...selectedArticles].map(([id, revision]) => ({ id, revision }));
    busy = submit.disabled = true;
    error('#kb-error');
    try {
      const { moved } = await api(apiPath('/articles/move-folder'), 'POST', { folderId, articles });
      if (scope !== workspace) return;
      selectedArticles.clear();
      notice(moved === 1 ? 'Moved 1 article.' : `Moved ${moved} articles.`);
      await reload();
    } catch (err) {
      if (scope === workspace) {
        if (err.status === 412) {
          selectedArticles.clear();
          await reload();
        }
        error('#kb-error', err.message);
      }
    } finally { busy = submit.disabled = false; }
  });
  const moreMenu = $('#kb-more-menu');
  document.addEventListener('click', event => {
    if (filterOptions.open && !filterOptions.contains(event.target)) filterOptions.open = false;
    if (moreMenu.open && !moreMenu.contains(event.target)) moreMenu.open = false;
  });
  moreMenu.addEventListener('click', event => {
    const button = event.target.closest('.kb-more-popover .button');
    if (button && !(button.id === 'kb-archive' && confirmArchive)) moreMenu.open = false;
  });
  moreMenu.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !moreMenu.open) return;
    event.stopPropagation();
    moreMenu.open = false;
    moreMenu.querySelector('summary').focus();
  });
  filterOptions.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !filterOptions.open || event.target.tagName === 'SELECT') return;
    filterOptions.open = false;
    filterOptions.querySelector('summary').focus();
  });
  result.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const data = button.dataset;
    if ('kbEmptyNew' in data) $('#kb-new-item').click();
    if ('kbClearFilters' in data) clearFilters();
    if (data.openArticle) openArticle(Number(data.openArticle), true);
    if (data.openGroup) openGroup(catalog.groups.find(entry => entry.id === Number(data.openGroup)));
    if (data.openCenter) openCenter(centerBy(Number(data.openCenter)));
    if (data.openRedirects) openRedirects(centerBy(Number(data.openRedirects)));
    if (data.filterFolder) {
      chooseTab('articles');
      $('#kb-folder-filter').value = data.filterFolder;
      renderLibrary();
    }
  });
  $('#kb-reader-close').addEventListener('click', () => closeReader(true));
  $('#kb-reader-edit').addEventListener('click', () => {
    if (readerArticle) startEditor(readerArticle, readerLocale);
  });
  $('#kb-reader-language').addEventListener('change', event => {
    readerLocale = event.currentTarget.value;
    displayReader();
    readerScroll.scrollTop = 0;
  });
  reader.addEventListener('keydown', event => {
    if (event.key === 'Escape' && event.target.tagName !== 'SELECT') closeReader(true);
  });
  $('#kb-back').addEventListener('click', leaveEditor);
  $('#kb-toggle-preview').addEventListener('click', () => previewMode(!preview));
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('input', event => {
    if (event.target.name === 'kind') {
      $('#kb-placements').hidden = fieldValue('kind') !== 'public';
      $('#kb-public-byline').hidden = fieldValue('kind') !== 'public';
      $('#kb-article-audience').hidden = fieldValue('kind') !== 'public';
      $('#kb-open-schedule').hidden = !canPublish() || fieldValue('kind') !== 'public';
    }
    if (event.target.matches('[data-use-center]')) event.target.closest('.kb-placement').querySelector('.kb-placement-options').hidden = !event.target.checked;
    if (event.target.matches('[name="title"], [name="description"], [name="kind"], [name="folderId"], [name="bylineId"], [name="audience"], [data-use-center], [data-position], [data-collection]'))
      markDraftChanged();
  });
  $('#kb-attach-tag').addEventListener('click', attachTag);
  $('#kb-tag-entry').addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    attachTag();
  });
  $('#kb-article-tags').addEventListener('click', event => {
    const button = event.target.closest('[data-detach-tag]');
    if (!button) return;
    draftTagNames.splice(Number(button.dataset.detachTag), 1);
    renderTagEditor();
    markDraftChanged();
    $('#kb-tag-entry').focus();
  });
  $('#kb-open-schedule').addEventListener('click', () => {
    if (!article || busy || !canPublish()) return;
    const date = new Date(currentPublication()?.dueAt ?? Date.now() + 60_000);
    scheduleForm.elements.dueAt.value = new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
    error('#kb-schedule-error');
    scheduleDialog.showModal();
  });
  scheduleForm.addEventListener('submit', async event => {
    event.preventDefault();
    const dueAt = new Date(scheduleForm.elements.dueAt.value).getTime();
    if (!Number.isFinite(dueAt) || dueAt <= Date.now()) {
      error('#kb-schedule-error', 'Choose a future publication time.');
      return;
    }
    if (await writeArticle('schedule', undefined, dueAt)) scheduleDialog.close();
  });
  $('#kb-language').addEventListener('change', event => changeLocale(event.target.value));
  $('#kb-add-translation').addEventListener('click', () => changeLocale($('#kb-new-language').value.trim().toLowerCase()));
  editor.addEventListener('click', event => {
    const button = event.target.closest('[data-kb-action]');
    if (button) writeArticle(button.dataset.kbAction);
  });
  $('#kb-archive').addEventListener('click', () => {
    if (article.archived) return writeArticle('restore');
    if (confirmArchive) return writeArticle('archive');
    confirmArchive = true;
    $('#kb-archive').textContent = 'Confirm archive';
    $('#kb-editor-status').textContent = 'Archiving removes the article from all Help Centers.';
    $('#kb-editor-status').dataset.state = 'warning';
  });
  $('#kb-show-history').addEventListener('click', showHistory);
  $('#kb-history-results').addEventListener('click', async event => {
    const button = event.target.closest('[data-restore-revision]');
    if (!button) return;
    const success = await writeArticle('restore_revision', Number(button.dataset.restoreRevision));
    historyDialog.close();
    if (success) changeLocale(button.dataset.revisionLanguage);
  });
  $('#kb-article-stats').addEventListener('click', () => {
    $('#kb-stat-results').textContent = 'Loading article report…';
    statsDialog.showModal();
    loadStats(article.id);
  });
  let uploading = false;
  $('#kb-upload-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || uploading || !article || busy) return;
    if (file.size > 2_000_000) return error(editorError, 'Choose an image up to 2 MB.');
    const scope = workspace;
    const editingLocale = locale;
    const selection = richEditor.selection;
    uploading = true;
    error(editorError);
    try {
      if (!article.id && !await writeArticle('save')) return;
      if (scope !== workspace || !article || locale !== editingLocale) return;
      const editing = article;
      const original = editorialBody;
      const { encoded } = await encodedImage(file);
      if (scope !== workspace || article !== editing || locale !== editingLocale) return;
      const { url } = await api(apiPath('/articles/' + editing.id + '/images'), 'POST', { type: file.type, encoded });
      if (scope !== workspace || article !== editing || locale !== editingLocale) return;
      richEditor.insertUploadedImage(url, original === editorialBody ? selection : null);
    } catch (err) { if (scope === workspace && locale === editingLocale) error(editorError, err.message); }
    finally { uploading = false; }
  });
  $('#kb-import-file').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !article || busy) return;
    if (file.size > 96_000) return error(editorError, 'Choose a Markdown file up to 24,000 characters.');
    const editing = article;
    const editingLocale = locale;
    try {
      const contents = await file.text();
      if (article !== editing || locale !== editingLocale) return;
      if (editorialBody.length + contents.length > maxBodyLength) return error(editorError, 'This article has reached the size limit.');
      if (!fieldValue('title')) form.elements.title.value = file.name.replace(/\.[^.]+$/, '').slice(0, 180);
      richEditor.append(contents);
    } catch {
      if (article === editing && locale === editingLocale) error(editorError, 'Could not read the article file.');
    }
  });
  groupForm.addEventListener('submit', event => { event.preventDefault(); writeGroup(); });
  groupForm.elements.center.addEventListener('change', () => groupParents(group));
  groupForm.elements.translationLanguage.addEventListener('change', event => {
    const translation = group?.translations[event.target.value.trim().toLowerCase()];
    groupForm.elements.translationName.value = translation?.name ?? '';
    groupForm.elements.translationDescription.value = translation?.description ?? '';
  });
  $('#kb-remove-group').addEventListener('click', event => {
    if (confirmGroup) return writeGroup(true);
    confirmGroup = true;
    $('#kb-remove-group-note').hidden = false;
    event.currentTarget.textContent = 'Confirm deletion';
  });
  $('#open-kb-share').addEventListener('click', openShare);
  shareSearch.addEventListener('input', () => {
    shareRequest++;
    clearTimeout(shareTimer);
    shareTimer = setTimeout(searchArticles, 180);
  });
  $('#kb-share-results').addEventListener('click', event => {
    const selected = event.target.closest('[data-insert-article]');
    if (!selected || !canShare()) return;
    const target = shareResults[Number(selected.dataset.insertArticle)];
    if (!target) return;
    shareDialog.close();
    insertArticle(target);
  });

  return {
    reload, openSettings, openShare, openReports: () => chooseTab('insights'),
    selectWorkspace(value) {
      richEditor?.close();
      dynamic.close();
      sources.close();
      $('#kb-open-sources').hidden = true;
      workspace = value;
      catalog = { articles: [], groups: [], centers: [], tags: [], teammates: [], access: 'view' };
      article = group = center = null;
      redirectCenter = redirectData = editingRedirect = removingRedirect = undefined;
      pending = new Map();
      selectedArticles.clear();
      libraryMarkup = libraryStats = searchMatch = undefined;
      searchSequence++;
      clearTimeout(searchTimer);
      loading++;
      statsRequest++;
      shareRequest++;
      clearTimeout(shareTimer);
      $('#knowledge-search').value = '';
      $('#kb-kind-filter').value = '';
      $('#kb-status-filter').value = 'current';
      $('#kb-folder-filter').value = '';
      $('#kb-center-filter').value = '';
      $('#kb-language-filter').value = '';
      $('#kb-author-filter').value = '';
      $('#kb-tag-filter').value = '';
      for (const dialog of [groupDialog, centerDialog, redirectDialog, historyDialog, scheduleDialog, statsDialog, shareDialog, accessDialog]) if (dialog.open) dialog.close();
      chooseTab('articles');
    },
  };
}
