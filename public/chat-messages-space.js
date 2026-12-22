const $ = selector => document.querySelector(selector);
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fullDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

function shortTime(value) {
  const now = new Date();
  if (value.toDateString() === now.toDateString()) return clock.format(value);
  return (value.getFullYear() === now.getFullYear() ? day : fullDay).format(value);
}
const states = { open: 'Open', waiting: 'Waiting', resolved: 'Closed' };
const svg = 'http://www.w3.org/2000/svg';

function avatar() {
  const badge = document.createElement('span');
  badge.className = 'widget-history-avatar';
  badge.setAttribute('aria-hidden', 'true');
  const icon = document.createElementNS(svg, 'svg');
  icon.setAttribute('class', 'messenger-icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  const path = document.createElementNS(svg, 'path');
  path.setAttribute('d', 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4.5 19.5l1.3-4.1A7.5 7.5 0 1 1 20 11.5z');
  icon.append(path);
  badge.append(icon);
  return badge;
}

// One conversation as a row to open it: Messages lists them all, and Home shows the latest open one.
export function conversationItem(thread) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.conversationId = thread.id;
  const subject = document.createElement('strong');
  subject.textContent = thread.subject;
  const preview = document.createElement('span');
  preview.className = 'widget-history-preview';
  preview.textContent = thread.preview;
  const state = document.createElement('span');
  state.className = 'widget-history-state';
  state.textContent = states[thread.status] || 'Open';
  const date = document.createElement('time');
  date.dateTime = thread.updatedAt;
  const updated = new Date(thread.updatedAt);
  date.textContent = shortTime(updated);
  date.title = timestamp.format(updated);
  button.setAttribute('aria-label', thread.subject);
  button.append(avatar(), subject, state, preview, date);
  item.append(button);
  return item;
}

export function initChatMessages({ request, closeOtherSpaces, openThread, beginNew }) {
  const widget = $('.chat-card');
  const pane = $('#chat-messages-space');
  const navButton = $('#choose-messages-space');
  const list = $('#widget-message-history');
  const status = $('#widget-messages-status');
  const more = $('#widget-more-conversations');
  let entries = [];
  let next = null;
  let paging = false;
  let inFlight = false;
  let generation = 0;
  let snapshot;

  function render() {
    const nextSnapshot = JSON.stringify(entries);
    if (snapshot !== nextSnapshot) {
      const focused = list.contains(document.activeElement) && document.activeElement.dataset.conversationId;
      snapshot = nextSnapshot;
      list.replaceChildren(...entries.map(conversationItem));
      if (focused) {
        const replacement = list.querySelector(`[data-conversation-id="${focused}"]`) || $('#widget-messages-title');
        replacement.focus({ preventScroll: true });
      }
    }
    more.hidden = !next;
    const message = entries.length ? '' : 'No conversations yet.';
    if (status.textContent !== message) status.textContent = message;
  }

  async function load(older = false) {
    if (pane.hidden || inFlight || (older && !next)) return;
    const requestVersion = generation;
    inFlight = true;
    more.disabled = true;
    if (snapshot === undefined) status.textContent = 'Loading conversations…';
    try {
      const response = await request('messages', undefined, older ? { before: next } : undefined);
      if (!response.ok) throw new Error('Conversations are temporarily unavailable.');
      const data = await response.json();
      if (generation !== requestVersion) return;
      if (older) {
        const known = new Set(entries.map(thread => thread.id));
        entries.push(...data.threads.filter(thread => !known.has(thread.id)));
        paging = true;
      } else entries = data.threads;
      next = data.next;
      render();
    } catch (error) {
      if (generation === requestVersion) status.textContent = error.message;
    } finally {
      if (generation === requestVersion) {
        inFlight = false;
        more.disabled = false;
      }
    }
  }

  function hide() {
    pane.hidden = true;
    navButton.setAttribute('aria-pressed', 'false');
  }

  function show() {
    const alreadyOpen = !pane.hidden;
    closeOtherSpaces();
    widget.dataset.space = 'messages';
    $('#choose-help-space').setAttribute('aria-pressed', 'false');
    navButton.setAttribute('aria-pressed', 'true');
    pane.hidden = false;
    $('#widget-messages-title').focus();
    if (!alreadyOpen) paging = false;
    if (!paging) load();
  }

  navButton.addEventListener('click', show);
  more.addEventListener('click', () => load(true));
  $('#widget-new-conversation').addEventListener('click', () => {
    closeOtherSpaces();
    beginNew();
  });
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-conversation-id]');
    if (!button) return;
    closeOtherSpaces();
    openThread(Number(button.dataset.conversationId));
  });

  return { hide, show, refresh: () => { if (!paging) load(); }, reset() {
    generation++;
    entries = [];
    next = null;
    paging = false;
    inFlight = false;
    snapshot = undefined;
    list.replaceChildren();
    status.textContent = '';
    more.hidden = true;
    load();
  } };
}
