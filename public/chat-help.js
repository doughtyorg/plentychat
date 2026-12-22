import { chatText } from './chat-i18n.js';

const $ = selector => document.querySelector(selector);

export function initChatHelp({ workspace, center, articleButton, visitorToken, getMessengerIdentity, onSearch, onSpaceChange }) {
  const widget = $('.chat-card');
  const pane = $('#chat-help-space');
  const help = $('#choose-help-space');
  const form = $('#chat-help-search');
  const query = $('#chat-help-query');
  const heading = $('#chat-help-title');
  const breadcrumbs = $('#chat-help-breadcrumbs');
  const items = $('#chat-help-results');
  const status = $('#chat-help-status');
  const retry = $('#chat-help-retry');
  const continueChat = $('#start-chat-from-help');
  const previewList = $('#welcome-help-links');
  let current = {};
  let controller;
  let selectedCenter = center;
  let language;
  let preference;
  let previewTimer;
  let previewRequest;

  // A few collections or articles for the landing "Search help articles" card.
  function schedulePreview() {
    if (!previewList) return;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 30);
  }

  async function renderPreview() {
    previewRequest?.abort();
    const request = new AbortController();
    previewRequest = request;
    const params = new URLSearchParams();
    if (workspace !== null) params.set('workspace', workspace);
    if (selectedCenter) params.set('center', selectedCenter);
    if (language) params.set('lang', language);
    try {
      const proof = getMessengerIdentity();
      const options = { signal: request.signal, ...(proof && { headers: { Authorization: 'Bearer ' + proof } }) };
      let response = await fetch('/api/widget/help?' + params, options);
      if (response.status === 404 && selectedCenter) {
        params.delete('center');
        response = await fetch('/api/widget/help?' + params, options);
      }
      if (!response.ok) throw new Error();
      const { collections, articles } = await response.json();
      if (request.signal.aborted) return;
      const rows = [
        ...collections.map(group => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'welcome-help-link';
          button.textContent = group.name;
          button.addEventListener('click', () => {
            query.value = '';
            show(true);
            load({ collection: group.id }, true);
          });
          return button;
        }),
        ...articles.map(article => articleButton({ ...article, fromHelp: true })),
      ].slice(0, 4);
      previewList.replaceChildren(...rows);
      previewList.hidden = !rows.length;
    } catch {
      if (request.signal.aborted) return;
      previewList.replaceChildren();
      previewList.hidden = true;
    }
  }

  function collectionButton(id, title, description) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = title;
    if (description) {
      const detail = document.createElement('span');
      detail.textContent = description;
      button.append(detail);
    }
    button.addEventListener('click', () => {
      query.value = '';
      load(id ? { collection: id } : {}, true);
    });
    return button;
  }

  async function load(next = current, moveFocus = false) {
    controller?.abort();
    const request = new AbortController();
    controller = request;
    current = next;
    retry.hidden = true;
    items.replaceChildren();
    status.textContent = chatText('Loading help…');
    const params = new URLSearchParams();
    if (workspace !== null) params.set('workspace', workspace);
    if (selectedCenter) params.set('center', selectedCenter);
    if (language) params.set('lang', language);
    if (next.collection) params.set('collection', next.collection);
    if (next.query) params.set('q', next.query);

    try {
      const token = next.query && visitorToken();
      const proof = getMessengerIdentity();
      const options = { signal: request.signal, headers: {
        ...(token && { 'X-Bettercom-Visitor': token }), ...(proof && { Authorization: 'Bearer ' + proof }),
      } };
      let response = await fetch('/api/widget/help?' + params, options);
      if (response.status === 404 && selectedCenter && !next.collection) {
        params.delete('center');
        response = await fetch('/api/widget/help?' + params, options);
      }
      if (!response.ok) throw new Error();
      const { center, collections, articles, breadcrumbs: trail, searchRecorded } = await response.json();
      if (request.signal.aborted) return;
      if (center) {
        selectedCenter = center.slug;
        language = center.locale;
      }
      heading.textContent = next.query ? chatText('Search results') : trail.at(-1)?.name || center?.name || chatText('Help');
      status.textContent = next.query
        ? articles.length ? articles.length + ' ' + chatText(articles.length === 1 ? 'matching article' : 'matching articles')
          : chatText('No articles match your search.')
        : collections.length || articles.length ? '' : 'No help articles are available yet.';
      breadcrumbs.hidden = !trail.length && !next.query;
      breadcrumbs.replaceChildren(collectionButton(null, chatText('All collections')));
      for (const group of trail.slice(0, -1)) breadcrumbs.append(collectionButton(group.id, group.name));
      items.replaceChildren();
      for (const group of collections) {
        const button = collectionButton(group.id, group.name, group.description);
        button.className = 'chat-help-collection';
        items.append(button);
      }
      for (const article of articles) items.append(articleButton({ ...article, fromHelp: true }));
      if (searchRecorded) onSearch();
      if (moveFocus && !pane.hidden) heading.focus();
    } catch {
      if (request.signal.aborted) return;
      items.replaceChildren();
      breadcrumbs.hidden = true;
      status.textContent = chatText('Could not load help articles.');
      retry.hidden = false;
    }
  }

  function show(showHelp) {
    onSpaceChange?.();
    widget.dataset.space = showHelp ? 'help' : 'chat';
    help.setAttribute('aria-pressed', String(showHelp));
    pane.hidden = !showHelp;
    if (showHelp) {
      load();
      query.focus({ preventScroll: true });
    } else controller?.abort();
  }

  help.addEventListener('click', () => show(true));
  $('#open-help-from-home').addEventListener('click', () => show(true));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const terms = query.value.trim();
    load(terms ? { query: terms } : {});
  });
  retry.addEventListener('click', () => load());
  schedulePreview();
  continueChat.addEventListener('click', () => {
    show(false);
    $('#first-message').focus();
  });
  return {
    open: () => show(true),
    dismiss: () => show(false),
    useCenter: slug => {
      if (selectedCenter === slug) return;
      selectedCenter = slug;
      language = preference;
      if (!pane.hidden) load();
      schedulePreview();
    },
    useLanguage: locale => {
      if (preference === locale) return;
      preference = language = locale;
      if (!pane.hidden) load(current.collection ? {} : current);
      schedulePreview();
    },
    showContinue: enabled => { continueChat.hidden = !enabled; },
  };
}
