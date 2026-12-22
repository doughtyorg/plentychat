import { messageParts } from './message-links.js';
import { articleCardContent, renderArticle } from './article-content.js';
import { initChatHelp } from './chat-help.js';
import { createTicketFields, initChatTicketSpace } from './chat-ticket-space.js';
import { initChatMessages } from './chat-messages-space.js';
import { initChatEngagement } from './chat-engagement.js';
import { applyChatBrand, applyChatColors, colorsFromFragment } from './chat-brand.js';
import { initChatHome } from './chat-home.js';
import { chatText, initChatLanguage } from './chat-i18n.js';
import { attachmentDraft, attachmentGroup, dragsFiles, initChatImageViewer } from './chat-attachments.js';
import { initMessengerCall } from './messenger-call.js';

const $ = selector => document.querySelector(selector);
// The panel stays hidden until it can paint in the workspace's brand colors (from the launcher,
// or from its config), so visitors never see the default palette flash first.
const fragmentColors = colorsFromFragment(location.hash);
if (fragmentColors) applyChatColors(fragmentColors);
const revealPanel = () => $('.chat-card').removeAttribute('data-brand-pending');
if (fragmentColors) revealPanel();
else setTimeout(revealPanel, 4000);
const loading = $('#chat-loading');
const welcome = $('#welcome-chat');
const draft = $('#draft-chat');
const start = $('#start-chat');
const sendFirst = start.querySelector('[type="submit"]');
const edit = $('#edit-message');
const active = $('#active-chat');
const reply = $('#chat-reply');
const firstUploads = attachmentDraft(draft);
const replyUploads = attachmentDraft(reply);
// Files dragged anywhere onto the Messenger attach to the message being written. Without this, Chrome opens a dropped
// file in place of the Messenger and Safari types its path into the text box.
const shown = form => !form.hidden && form.getClientRects().length > 0;
const dropTarget = () => shown(reply) ? [reply, replyUploads] : shown(draft) ? [draft, firstUploads] : [];
let dropHint;
document.addEventListener('dragover', event => {
  if (!dragsFiles(event)) return;
  event.preventDefault();
  const [form, uploads] = dropTarget();
  const accepting = Boolean(uploads?.accepting) && !aiStreaming;
  event.dataTransfer.dropEffect = accepting ? 'copy' : 'none';
  for (const each of [draft, reply]) each.classList.toggle('is-dropping', accepting && each === form);
  // dragover repeats while a file is over the Messenger, so the outline goes once the file leaves.
  clearTimeout(dropHint);
  dropHint = setTimeout(() => { for (const each of [draft, reply]) each.classList.remove('is-dropping'); }, 200);
});
document.addEventListener('drop', event => {
  if (!dragsFiles(event)) return;
  event.preventDefault();
  clearTimeout(dropHint);
  for (const each of [draft, reply]) each.classList.remove('is-dropping');
  const [form, uploads] = dropTarget();
  if (!uploads?.accepting || aiStreaming) return;
  if (uploads.add([...event.dataTransfer.files])) form.elements.message.focus();
});
const workflowChoices = $('#chat-workflow-choices');
const verificationForm = $('#chat-verify-email');
const typingStatus = $('#chat-typing');
const ratingForm = $('#chat-rating');
// Intercom's five rating faces; the score sent and stored stays 1 to 5.
const ratingFaces = { 1: '😠', 2: '🙁', 3: '😐', 4: '😃', 5: '🤩' };
function showRatingFace(score) {
  const face = $('#rating-sent-face');
  const chosen = ratingFaces[score] ?? '';
  if (face.textContent !== chosen) face.textContent = chosen;
}
const log = $('#chat-messages');
// Away and handoff notes stay the transcript's last item, so they scroll with it instead of
// taking a fixed slice of the panel above the composer.
const threadNotes = $('#chat-thread-notes');
const clearLog = () => log.replaceChildren(threadNotes);
const appendToLog = (...nodes) => threadNotes.before(...nodes);
const announcement = $('#chat-announcement');
const callPanel = $('#widget-call');
// Calls exist only when the server turns them on; customers can then ask for one once the workspace
// turns on call requests (Settings > Messenger calls). Both arrive with the Messenger config.
let callsAvailable = false;
let callRequests = false;
let callThread = null;
let lineCallThread;
const customerCall = initMessengerCall(callPanel, undefined, { canRequest: () => callRequests,
  onRequestRefused() { callRequests = false; syncCallButton(); } });
const requestCallButton = $('#request-call');
// While the customer could only request a call, offer that from a header icon instead of a bar.
function syncCallButton() {
  requestCallButton.hidden = !callRequests || callPanel.hidden || !callPanel.hasAttribute('data-idle');
}
new MutationObserver(syncCallButton).observe(callPanel, { attributes: true, attributeFilter: ['hidden', 'data-idle'] });
requestCallButton.addEventListener('click', () => {
  callPanel.querySelector('[data-call="request"]')?.click();
  syncCallButton();
  // The icon hides once the call bar takes over, so keep focus with the bar's controls.
  if (requestCallButton.hidden) callPanel.querySelector('button:not([hidden], :disabled)')?.focus();
});
const whatsappHandoff = $('#whatsapp-handoff');
const prepareWhatsapp = $('#prepare-whatsapp-handoff');
const openWhatsapp = $('#open-whatsapp-handoff');
const whatsappStatus = $('#whatsapp-handoff-status');
const searchForm = $('#chat-search');
const searchButton = $('#open-chat-search');
const errorBox = $('#chat-error');
const articleReader = $('#chat-article-reader');
const imageViewer = initChatImageViewer($('#chat-image-viewer'), log);
window.addEventListener('pagehide', event => {
  if (!event.persisted) imageViewer.reset();
});
const params = new URLSearchParams(location.search);
const workspace = params.get('workspace');
const widgetQuery = workspace === null ? '' : `?workspace=${encodeURIComponent(workspace)}`;
let engagementPage = '/';
const key = !workspace || workspace === 'dripshipper' ? 'dripshipper-chat-token' : `dripshipper-chat-token:${workspace}`;
const setLanguage = initChatLanguage();
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const weekdayTime = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const dayTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function openingTime(when) {
  const midnight = value => new Date(value.getFullYear(), value.getMonth(), value.getDate());
  const days = Math.round((midnight(when) - midnight(new Date())) / 86_400_000);
  if (days <= 0) return `at ${time.format(when)}`;
  if (days === 1) return `tomorrow at ${time.format(when)}`;
  return days < 7 ? weekdayTime.format(when) : dayTime.format(when);
}

function replyDuration(minutes) {
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour' : `${hours} hours`;
  const days = Math.round(hours / 24);
  return days === 1 ? '1 day' : `${days} days`;
}
const expectedOrigin = params.get('parentOrigin');
const parentOrigin = window.parent !== window && /^https?:\/\/[^/?#]+$/.test(expectedOrigin) ? expectedOrigin : null;
const sampleArticle = {
  title: 'Track your order',
  description: 'Find your shipping confirmation and tracking number.',
  body: [
    '## Find your tracking link',
    '1. Open the shipping confirmation email for your order.',
    '2. Choose **Track package** to open the carrier’s tracking page.',
    '3. Check the latest scan and estimated delivery date.',
    '',
    '## If tracking hasn’t updated',
    'The first scan may appear after the carrier picks up the package. If you need help, send us a message with your order number.',
  ].join('\n'),
};
let token;
let visitorToken;
let messengerToken;
let campaign;
let visitorSearchRequired = null;
let brandName;
let searchedForHelp = false;
let sessionVersion = 0;
let identificationVersion = 0;
let languageRequest = 0;
let pendingIdentification;
let polling = false;
let defaultPollPending = false;
let renderedId = null;
let renderedFirstId;
let renderedThreadId;
let embeddedChatVisible = !parentOrigin;
let reportRead = false;
let acknowledgedRead;
let reportingRead;
let selectedThreadId;
// The newest conversation once it has ended (resolved, or moved to email) while the Messenger offers a new
// conversation in its place: a message from the start screen then starts a new one instead of reopening it.
let endedThreadId;
// Whether the conversation on screen has ended, and the last one the customer has seen on screen after it ended.
let renderedEnded = false;
let endedSeenId;
const replyDrafts = new Map();
let startingNew = false;
const startsNewConversation = () => startingNew || endedThreadId !== undefined;
let renderedDay = '';
let renderedLastAt = '';
let renderedSources = 0;
let renderedTickets;
let renderedTicketForms;
let ticketStates = new Map();
let articleRequest;
let searchMatches = [];
let selectedMatch = 0;
let browserLineHandoff;
let aiAgentConfig = null;
let currentThreadAiState = null;
let aiStreaming = false;
let aiStreamAbort = null;
let startForAi = false;
let visitorHasEmail = false;

function safeCitationUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return '';
  const trimmed = url.trim();
  if (/^\/(?![/\\])/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.href;
    if (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && location.hostname === '127.0.0.1') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

function readSseStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const dispatchBlock = block => {
    let eventName = 'message';
    const dataLines = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (!dataLines.length) return;
    let parsed;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    onEvent(eventName, parsed);
  };
  return (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode().replace(/\r\n/g, '\n');
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          dispatchBlock(block);
        }
      }
      if (buffer.trim()) dispatchBlock(buffer);
    } finally {
      reader.releaseLock();
    }
  })();
}

function thumbIcon(vote) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'messenger-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const group = document.createElementNS(ns, 'g');
  // Thumbs down is thumbs up flipped top to bottom.
  if (vote === 'down') group.setAttribute('transform', 'matrix(1 0 0 -1 0 24)');
  for (const d of ['M7 10v11', 'M15 5.9 14 10h5.8a2 2 0 0 1 1.9 2.6l-2.3 7.5a2 2 0 0 1-1.9 1.4H4a1 1 0 0 1-1-1v-9.5a1 1 0 0 1 1-1h2.8a2 2 0 0 0 1.8-1.1L12 3a3.1 3.1 0 0 1 3 2.9z']) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    group.append(path);
  }
  svg.append(group);
  return svg;
}

function setButtonLabel(button, label, iconClass, textContent) {
  button.replaceChildren();
  button.append(label, ' ');
  const span = document.createElement('span');
  span.className = iconClass;
  span.setAttribute('aria-hidden', 'true');
  if (textContent) span.textContent = textContent;
  button.append(span);
}

function syncAiWelcome() {
  const aiWelcome = $('#chat-ai-welcome');
  const aiStarters = $('#chat-ai-starters');
  const submitBtn = draft.querySelector('[type="submit"]');
  if (!aiWelcome || !aiStarters) return;
  if (!aiAgentConfig?.enabled) {
    aiWelcome.hidden = true;
    aiStarters.hidden = true;
    aiStarters.replaceChildren();
    if (submitBtn) setButtonLabel(submitBtn, chatText('Add your details'), 'arrow', '→');
    return;
  }
  const gated = visitorSearchRequired && !messengerToken && !searchedForHelp;
  const searchGatePending = visitorSearchRequired === null;
  $('#chat-ai-welcome-name').textContent = aiAgentConfig.name || 'AI Assistant';
  $('#chat-ai-welcome-text').textContent = aiAgentConfig.welcomeMessage || '';
  aiWelcome.hidden = false;
  const starters = Array.isArray(aiAgentConfig.starterQuestions) ? aiAgentConfig.starterQuestions.slice(0, 5) : [];
  aiStarters.replaceChildren(...starters.map(q => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chat-ai-chip';
    chip.textContent = q;
    chip.addEventListener('click', () => {
      if (aiStreaming || draft.hidden) return;
      draft.elements.message.value = q;
      draft.requestSubmit();
    });
    return chip;
  }));
  aiStarters.hidden = starters.length === 0 || Boolean(gated) || searchGatePending;
  const needsLeadForm = aiAgentConfig.leadCaptureMode === 'before_chat' && !messengerToken && !visitorHasEmail;
  if (submitBtn) {
    if (needsLeadForm) setButtonLabel(submitBtn, chatText('Add your details'), 'arrow', '→');
    else setButtonLabel(submitBtn, chatText('Send message'), 'icon i-send');
  }
}

function updateCall(threadId) {
  callThread = threadId;
  const authorization = credential();
  if (!callsAvailable || !threadId || !authorization || !embeddedChatVisible) return customerCall.select();
  const search = new URLSearchParams(widgetQuery);
  search.set('id', threadId);
  customerCall.select(`/api/widget/call?${search}`, { Authorization: 'Bearer ' + authorization });
}

function findMessageRanges(expression) {
  const results = [];
  for (const message of log.querySelectorAll('.chat-message > p')) {
    const nodes = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
    const parts = [];
    let length = 0;
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
      if (!node.length) continue;
      parts.push({ node, start: length });
      length += node.length;
    }
    let at = 0;
    for (const match of message.textContent.matchAll(expression)) {
      const end = match.index + match[0].length;
      while (parts[at + 1]?.start <= match.index) at++;
      const first = parts[at];
      while (parts[at + 1]?.start < end) at++;
      const last = parts[at];
      const range = new Range();
      range.setStart(first.node, match.index - first.start);
      range.setEnd(last.node, end - last.start);
      results.push({ message, range });
    }
  }
  return results;
}

function renderSearchMatch(scroll) {
  const { length } = searchMatches;
  const current = searchMatches[selectedMatch];
  $('#chat-search-count').textContent = length ? (selectedMatch + 1) + ' of ' + length :
    searchForm.elements.query.value.trim() ? 'No matches' : '';
  $('#chat-search-prev').disabled = length < 2;
  $('#chat-search-next').disabled = length < 2;
  log.querySelector('.chat-search-current')?.classList.remove('chat-search-current');
  if (CSS.highlights && typeof Highlight === 'function') {
    CSS.highlights.delete('chat-search-current');
    if (current) CSS.highlights.set('chat-search-current', new Highlight(current.range));
  } else current?.message.classList.add('chat-search-current');
  if (scroll && current) {
    const viewport = log.getBoundingClientRect();
    const result = current.range.getBoundingClientRect();
    if (result.top < viewport.top || result.bottom > viewport.bottom)
      log.scrollTop += result.top - viewport.top - (log.clientHeight - result.height) / 2;
  }
}

function refreshChatSearch(reset = false) {
  const text = searchForm.elements.query.value.trim();
  searchMatches = text ? findMessageRanges(new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')) : [];
  if (reset) selectedMatch = 0;
  if (CSS.highlights && typeof Highlight === 'function') {
    if (searchMatches.length) {
      const highlights = new Highlight();
      for (const item of searchMatches) highlights.add(item.range);
      CSS.highlights.set('chat-search-results', highlights);
    } else CSS.highlights.delete('chat-search-results');
  }
  renderSearchMatch(reset);
}

function stepSearch(direction) {
  if (!searchMatches.length) return;
  selectedMatch = (selectedMatch + direction + searchMatches.length) % searchMatches.length;
  renderSearchMatch(true);
}

function toggleChatSearch(open, focus = true) {
  searchForm.hidden = !open;
  searchButton.setAttribute('aria-expanded', String(open));
  if (open) searchForm.elements.query.focus();
  else {
    searchForm.reset();
    refreshChatSearch(true);
    if (focus) searchButton.focus();
  }
}

searchButton.addEventListener('click', () => toggleChatSearch(searchForm.hidden));
$('#close-chat-search').addEventListener('click', () => toggleChatSearch(false));
$('#chat-search-prev').addEventListener('click', () => stepSearch(-1));
searchForm.addEventListener('input', () => refreshChatSearch(true));
searchForm.addEventListener('submit', event => {
  event.preventDefault();
  stepSearch(1);
});
searchForm.elements.query.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  stepSearch(event.shiftKey ? -1 : 1);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !searchForm.hidden && !articleReader.open && !imageViewer.isOpen && !event.isComposing) {
    event.preventDefault();
    toggleChatSearch(false);
  }
});

function storeToken(value) {
  token = value;
  if (parentOrigin) {
    window.parent.postMessage({ type: 'dripshipper:token', token }, parentOrigin);
  } else {
    try {
      if (token) localStorage.setItem(key, token);
      else localStorage.removeItem(key);
    } catch { /* The current chat still works with storage disabled. */ }
  }
}

function feedback(message = '') {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

function credential() {
  return messengerToken || token || (visitorToken && 'vmsg.' + visitorToken);
}

const unreachable = 'We couldn’t reach support just now. Try again in a moment.';

async function request(path, data, query) {
  const headers = {};
  const authorization = credential();
  if (authorization) headers.Authorization = 'Bearer ' + authorization;
  if (path === 'engagement' && visitorToken) headers['X-Bettercom-Visitor'] = visitorToken;
  if (data) headers['Content-Type'] = 'application/json';
  const parameters = new URLSearchParams(widgetQuery);
  for (const [key, value] of Object.entries(query || {})) if (value !== undefined) parameters.set(key, value);
  const suffix = parameters.size ? '?' + parameters : '';
  let response;
  try {
    response = await fetch(`/api/widget/${path}${suffix}`, { headers, ...(data && { method: 'POST', body: JSON.stringify(data) }) });
  } catch {
    throw new Error(chatText(unreachable));
  }
  // While PlentyChat restarts, its edge answers in plain text ("PlentyChat is starting…"). Callers read every error
  // as JSON, so hand them one they can show instead of a JSON parse failure.
  if (response.ok || response.headers.get('Content-Type')?.includes('json')) return response;
  await response.body?.cancel().catch(() => {});
  return new Response(JSON.stringify({ error: chatText(unreachable) }),
    { status: response.status, headers: { 'Content-Type': 'application/json' } });
}

function reportVisibleRead() {
  const space = $('.chat-card').dataset.space;
  if (!reportRead || !embeddedChatVisible || document.hidden || active.hidden ||
      (space && space !== 'chat') || !renderedThreadId || !renderedId) return;
  const bounding = log.getBoundingClientRect();
  let visibleMessage = threadNotes.previousElementSibling;
  while (visibleMessage && (!visibleMessage.dataset.messageId || visibleMessage.dataset.historical)) {
    visibleMessage = visibleMessage.previousElementSibling;
  }
  const latest = visibleMessage?.getBoundingClientRect();
  const through = latest && latest.top < bounding.bottom && latest.bottom > bounding.top
    ? Number(visibleMessage.dataset.messageId) || undefined : undefined;
  const historicalReplies = Array.from(log.querySelectorAll('[data-historical-reply]'));
  const visibleHistorical = historicalReplies.findLast(message => {
    const position = message.getBoundingClientRect();
    return position.top < bounding.bottom && position.bottom > bounding.top;
  });
  const historicalReply = visibleHistorical ? Number(visibleHistorical.dataset.messageId) : undefined;
  if (through === undefined && historicalReply === undefined) return;
  const cursor = `${renderedThreadId}:${through ?? ''}:${historicalReply ?? ''}`;
  if (acknowledgedRead === cursor || reportingRead === cursor) return;
  const version = sessionVersion;
  reportingRead = cursor;
  void request('seen', { through, historicalReply }, { id: renderedThreadId }).then(response => {
    if (response.ok && sessionVersion === version) acknowledgedRead = cursor;
  }).catch(() => {}).finally(() => { if (reportingRead === cursor) reportingRead = undefined; });
}

log.addEventListener('scroll', reportVisibleRead);
// When the footer grows (handoff choices, a form, the phone keyboard) the transcript shrinks;
// a reader who was at the latest message stays there instead of losing its last lines.
let logPinned = true;
log.addEventListener('scroll', () => { logPinned = log.scrollHeight - log.scrollTop - log.clientHeight < 8; });
new ResizeObserver(() => { if (logPinned) log.scrollTop = log.scrollHeight; }).observe(log);

function showStart({ keepArticle = false } = {}) {
  updateCall(null);
  imageViewer.reset();
  if (articleReader.open && !keepArticle) articleReader.close();
  const focusDraft = document.activeElement === loading;
  loading.hidden = true;
  active.hidden = true;
  searchButton.hidden = true;
  toggleChatSearch(false, false);
  start.hidden = true;
  welcome.hidden = false;
  startForAi = false;
  currentThreadAiState = null;
  $('#chat-ai-handoff-bar').hidden = true;
  $('#chat-ai-handoff-form').hidden = true;
  $('#chat-ai-handoff-status').hidden = true;
  renderedId = null;
  renderedFirstId = undefined;
  renderedThreadId = undefined;
  renderedEnded = false;
  renderedDay = '';
  renderTicketSpace([], [], true);
  clearLog();
  announcement.replaceChildren();
  syncSearchGate();
  if (focusDraft) draft.elements.message.focus({ preventScroll: true });
}

// A conversation that has ended isn't where a customer starts talking to the team again, so the conversation
// view offers a new conversation in its place; the ended one stays on Home and in Messages.
function offerNewConversation(threadId) {
  endedThreadId = threadId;
  if (!active.hidden || !loading.hidden) showStart({ keepArticle: true });
}

// Reopening the Messenger on a conversation the customer already saw end leaves it for the newest open
// conversation, or for a new one.
function leaveEndedConversation() {
  if (active.hidden || !renderedEnded || aiStreaming) return;
  if (selectedThreadId === undefined) offerNewConversation(renderedThreadId);
  else showConversation(undefined);
}

// As in Intercom's Messenger there is no Chat tab: a conversation, and the screen that starts a new one, open
// full screen from Home, Messages, Tickets or Help, and the back arrow returns to the space they came from.
let backSpace = 'home';
const backTabs = { home: '#choose-home-space', messages: '#choose-messages-space', tickets: '#choose-ticket-space', help: '#choose-help-space' };
function startConversationFrom(space) {
  backSpace = space;
  helpSpace.dismiss();
  // A new conversation the customer already began (its draft or their details) waits where they left it.
  if (!startingNew || !active.hidden || !loading.hidden) beginConversation();
  else if (!welcome.hidden) draft.elements.message.focus();
}
function openConversationFrom(space, id) {
  backSpace = space;
  showConversation(id);
}
$('#start-chat-from-help').addEventListener('click', () => startConversationFrom('help'));

async function openArticle(card) {
  imageViewer.close();
  articleRequest?.abort();
  const controller = new AbortController();
  articleRequest = controller;
  const title = $('#chat-article-title');
  const summary = $('#chat-article-summary');
  const body = $('#chat-article-body');
  const status = $('#chat-article-status');
  $('#chat-article-back-label').textContent = card.fromHelp ? 'Back to Help' : 'Back to chat';
  title.textContent = card.title || 'Help article';
  summary.textContent = card.description || '';
  summary.hidden = !card.description;
  body.replaceChildren();
  const isSample = card.body !== undefined;
  status.textContent = isSample ? '' : 'Loading article…';
  const link = $('#chat-article-link');
  link.hidden = !card.path;
  if (card.path) link.href = card.path;
  else link.removeAttribute('href');
  articleReader.showModal();
  $('#chat-article-scroll').scrollTop = 0;

  try {
    let article = card;
    if (!isSample) {
      const query = new URLSearchParams({ center: card.center, lang: card.locale });
      if (workspace !== null) query.set('workspace', workspace);
      if (card.fromHelp) query.set('source', 'help');
      const response = await fetch(`/api/widget/articles/${card.id}?${query}`, { signal: controller.signal,
        ...(messengerToken && { headers: { Authorization: 'Bearer ' + messengerToken } }) });
      if (!response.ok) throw new Error();
      article = await response.json();
    }
    if (controller.signal.aborted) return;
    title.textContent = article.title;
    summary.textContent = article.description;
    summary.hidden = !article.description;
    if (article.path) {
      link.href = article.path;
      link.hidden = false;
    }
    const content = document.createElement('template');
    content.innerHTML = renderArticle(article.body);
    if (messengerToken) {
      for (const image of content.content.querySelectorAll('img[src^="/help/media/"]')) {
        const src = image.getAttribute('src');
        image.removeAttribute('src');
        fetch(src, { signal: controller.signal, headers: { Authorization: 'Bearer ' + messengerToken } })
          .then(response => response.ok ? response.blob() : null)
          .then(data => {
            if (!data || controller.signal.aborted) return;
            const url = URL.createObjectURL(data);
            controller.signal.addEventListener('abort', () => URL.revokeObjectURL(url), { once: true });
            image.src = url;
          }).catch(() => {});
      }
    }
    body.replaceChildren(content.content);
    for (const link of body.querySelectorAll('a')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    status.textContent = '';
  } catch {
    if (!controller.signal.aborted) status.textContent = 'This article is unavailable right now.';
  }
}

articleReader.addEventListener('close', () => {
  if (!articleReader.open) articleRequest?.abort();
});

function openSignedInHelp(href) {
  const destination = new URL(href, location.origin);
  if (!messengerToken || destination.origin !== location.origin || !destination.pathname.startsWith('/help/')) return false;
  const form = document.createElement('form');
  form.method = 'POST';
  form.target = '_blank';
  form.rel = 'noopener noreferrer';
  form.action = '/help/session';
  form.hidden = true;
  for (const [name, value] of Object.entries({ destination: destination.pathname + destination.search, proof: messengerToken })) {
    const field = document.createElement('input');
    field.type = 'hidden';
    field.name = name;
    field.value = value;
    form.append(field);
  }
  document.body.append(form);
  form.submit();
  form.remove();
  return true;
}

$('#chat-article-link').addEventListener('click', event => {
  if (openSignedInHelp(event.currentTarget.href)) event.preventDefault();
});

function articleButton(card) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'article-card';
  button.setAttribute('aria-haspopup', 'dialog');
  button.innerHTML = articleCardContent(card);
  button.addEventListener('click', () => openArticle(card));
  return button;
}

const helpSpace = initChatHelp({
  workspace, center: params.get('helpCenter'), articleButton, visitorToken: () => visitorToken, getMessengerIdentity: () => messengerToken,
  onSpaceChange: () => { ticketSpace.hide(); messagesSpace.hide(); engagementSpace.hide(); },
  onSearch() {
    searchedForHelp = true;
    syncSearchGate();
  },
});
const ticketSpace = initChatTicketSpace({ request, saveToken: storeToken, visitorToken: () => visitorToken,
  closeOtherSpace: helpSpace.dismiss, openConversation: id => openConversationFrom('tickets', id), helpCenter: params.get('helpCenter'), openSignedInHelp });
const messagesSpace = initChatMessages({ request, closeOtherSpaces: helpSpace.dismiss,
  openThread: id => openConversationFrom('messages', id), beginNew: () => startConversationFrom('messages') });
const engagementSpace = initChatEngagement({ request, dismiss: helpSpace.dismiss,
  getPage: () => engagementPage, shared: params.get('engagement'),
  onUnavailable: () => feedback(chatText('This checklist is unavailable here.')) });
const homeSpace = initChatHome({ request, goChat: helpSpace.dismiss,
  canLand: () => selectedThreadId === undefined && !startingNew && !browserLineHandoff,
  startConversation: () => startConversationFrom('home'), openConversation: id => openConversationFrom('home', id),
  landInConversation });

// A workspace can open the Messenger straight to the customer's open conversation; with none open, it stays on Home.
let landingInConversation = false;
function landInConversation() {
  backSpace = 'home';
  if (!active.hidden && !renderedEnded) helpSpace.dismiss();
  else landingInConversation = !loading.hidden;
}
function finishLanding() {
  const landing = landingInConversation;
  landingInConversation = false;
  if (landing && !active.hidden && !renderedEnded && $('.chat-card').dataset.space === 'home') helpSpace.dismiss();
}

function syncSearchGate() {
  const gated = visitorSearchRequired && !messengerToken && !searchedForHelp;
  draft.hidden = Boolean(gated) || visitorSearchRequired === null;
  $('#chat-search-first-note').hidden = !gated;
  const starters = $('#chat-ai-starters');
  if (starters) {
    starters.hidden = !aiAgentConfig?.enabled || !starters.childElementCount || Boolean(gated) || visitorSearchRequired === null;
  }
  helpSpace.showContinue(Boolean(visitorSearchRequired && !messengerToken && searchedForHelp && active.hidden));
}

function renderTicketSpace(tickets, forms, newThread) {
  const panel = $('#chat-tickets');
  const status = $('#ticket-status-update');
  const previous = newThread ? new Map() : ticketStates;
  const changed = tickets.filter(ticket => previous.has(ticket.id) && previous.get(ticket.id) !== ticket.state);
  ticketStates = new Map(tickets.map(ticket => [ticket.id, ticket.state]));
  if (newThread || changed.length) {
    status.textContent = changed.map(ticket => 'Ticket #' + ticket.id + ' is now ' + ticket.state + '.').join(' ');
    status.hidden = !changed.length;
  }
  panel.hidden = !tickets.length && !forms.length;
  if (panel.hidden) panel.open = false;
  const formSnapshot = JSON.stringify(forms);
  if (renderedTicketForms !== formSnapshot) {
    renderedTicketForms = formSnapshot;
    $('#chat-ticket-forms').replaceChildren(...forms.map(renderTicketForm));
  }
  const snapshot = JSON.stringify(tickets);
  if (renderedTickets === snapshot) return;
  renderedTickets = snapshot;
  $('#chat-ticket-list').replaceChildren(...tickets.map(ticket => {
    const item = document.createElement('article');
    const heading = document.createElement('h3');
    heading.textContent = '#' + ticket.id + ' ' + ticket.title;
    const state = document.createElement('p');
    state.textContent = ticket.type + ' · ' + ticket.state;
    const fields = document.createElement('dl');
    for (const { label, value } of ticket.fields) {
      const term = document.createElement('dt');
      term.textContent = label;
      const description = document.createElement('dd');
      description.textContent = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
      fields.append(term, description);
    }
    item.append(heading, state, fields);
    return item;
  }));
}

function renderTicketForm(requested) {
  const threadId = renderedThreadId;
  const item = document.createElement('details');
  const action = document.createElement('summary');
  action.textContent = requested.name + (requested.ticketId ? ' · Submitted' : ' · Form to complete');
  item.append(action);
  if (requested.ticketId) return item;
  const form = document.createElement('form');
  const attributes = createTicketFields(requested.fields, requested.values);
  const error = document.createElement('p');
  error.setAttribute('role', 'alert');
  error.className = 'chat-ticket-error';
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.className = 'button';
  submit.textContent = 'Submit ticket';
  form.append(attributes.element, error, submit);
  item.append(form);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    error.textContent = '';
    try {
      const response = await request('ticket-forms/' + requested.id, { values: attributes.readValues() }, { id: threadId });
      if (!response.ok) {
        const result = await response.json();
        error.textContent = result.error;
        return;
      }
      await poll();
    } catch {
      error.textContent = 'The ticket could not be submitted. Try again.';
    } finally {
      submit.disabled = false;
    }
  });
  return item;
}

function renderWorkflowChoices(choice) {
  const activeChoice = choice?.dueAt > Date.now() ? choice : null;
  workflowChoices.hidden = !activeChoice;
  if (workflowChoices.dataset.id === (activeChoice?.id ?? '')) return;
  workflowChoices.dataset.id = activeChoice?.id ?? '';
  workflowChoices.replaceChildren(...(activeChoice?.options ?? []).map((label, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button';
    button.dataset.index = index;
    button.textContent = label;
    return button;
  }));
}

prepareWhatsapp.addEventListener('click', async () => {
  const id = renderedThreadId;
  const session = sessionVersion;
  prepareWhatsapp.disabled = true;
  try {
    const response = await request('whatsapp-handoff', {}, { id });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not prepare a WhatsApp link.');
    if (session !== sessionVersion || id !== renderedThreadId || whatsappHandoff.hidden || prepareWhatsapp.hidden) return;
    if (new URL(data.url).origin !== 'https://wa.me') throw new Error('The WhatsApp link is unavailable.');
    openWhatsapp.href = data.url;
    openWhatsapp.hidden = false;
    whatsappStatus.textContent = 'Open WhatsApp and send the prepared message within 10 minutes.';
    whatsappStatus.hidden = false;
    openWhatsapp.focus();
  } catch (failure) {
    if (session === sessionVersion && id === renderedThreadId && !whatsappHandoff.hidden) {
      whatsappStatus.textContent = failure.message;
      whatsappStatus.hidden = false;
    }
  } finally {
    prepareWhatsapp.disabled = false;
  }
});

function refreshMessageUploads(article, message, threadId) {
  if (!article) return;
  const uploads = message.uploads || [];
  const version = JSON.stringify(uploads);
  if (article.dataset.uploadVersion === version) return;
  article.dataset.uploadVersion = version;
  article.querySelector('[data-message-uploads]')?.remove();
  if (!uploads.length) return;
  const group = attachmentGroup(uploads, id => request(`chat-attachments/${id}`, undefined, { id: threadId }), feedback,
    { viewer: imageViewer, threadId });
  group.dataset.messageUploads = 'true';
  article.insertBefore(group, article.querySelector('.chat-message-meta'));
}

// A browser support line option that rings a team queues the call once its conversation and the config are ready.
function ringLine() {
  if (!callsAvailable || lineCallThread === undefined || lineCallThread !== callThread) return;
  lineCallThread = undefined;
  void customerCall.queue?.();
}

function showThread(thread) {
  updateCall(thread.status !== 'resolved' && !thread.movedToEmail ? thread.id : null);
  if (browserLineHandoff?.thread === thread.id) {
    const handoff = browserLineHandoff;
    browserLineHandoff = undefined;
    if (handoff.kind === 'team') {
      lineCallThread = thread.id;
      ringLine();
    }
  }
  reportRead = Boolean(thread.reportRead);
  const firstId = thread.messages[0]?.id;
  const newThread = thread.id !== renderedThreadId;
  whatsappHandoff.hidden = !thread.whatsappHandoff;
  prepareWhatsapp.hidden = thread.whatsappHandoff !== 'available';
  if (newThread || prepareWhatsapp.hidden) {
    openWhatsapp.removeAttribute('href');
    openWhatsapp.hidden = true;
    whatsappStatus.hidden = thread.whatsappHandoff !== 'connected';
    const status = whatsappStatus.hidden ? '' : 'This conversation also continued on WhatsApp.';
    if (whatsappStatus.textContent !== status) whatsappStatus.textContent = status;
  }
  if (newThread) {
    imageViewer.reset();
    renderedId = null;
    renderedDay = '';
    renderedLastAt = '';
    clearLog();
    announcement.replaceChildren();
    replyUploads.clear();
    reply.elements.message.value = replyDrafts.get(thread.id) || '';
    ratingForm.reset();
    $('#chat-ai-handoff-form').hidden = true;
    $('#chat-ai-handoff-form').reset();
    toggleChatSearch(false, false);
  }
  renderedThreadId = thread.id;
  renderedFirstId = firstId;
  const lastId = thread.messages.at(-1)?.id;
  if (renderedId !== null && lastId < renderedId) return;
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  if (active.hidden && selectedThreadId === undefined && (draft.elements.message.value || firstUploads.hasFiles)) {
    reply.elements.message.value = draft.elements.message.value;
    if (firstUploads.hasFiles) firstUploads.moveTo(replyUploads);
    draft.reset();
  }
  const focusTranscript = document.activeElement === loading;
  loading.hidden = true;
  welcome.hidden = true;
  start.hidden = true;
  active.hidden = false;
  syncSearchGate();
  searchButton.hidden = false;
  const closed = thread.status === 'resolved';
  renderedEnded = closed || Boolean(thread.movedToEmail);
  const space = $('.chat-card').dataset.space;
  if (renderedEnded && embeddedChatVisible && !document.hidden && (!space || space === 'chat')) endedSeenId = thread.id;
  currentThreadAiState = thread.aiState || null;
  if (typeof thread.visitorHasEmail === 'boolean') visitorHasEmail = thread.visitorHasEmail;
  const aiHandoffBar = $('#chat-ai-handoff-bar');
  const aiHandoffStatus = $('#chat-ai-handoff-status');
  const aiHandoffForm = $('#chat-ai-handoff-form');
  if (thread.aiState === 'active' && aiAgentConfig?.handoffEnabled && !closed && !thread.movedToEmail) {
    aiHandoffBar.hidden = false;
    // The customer asks the AI first: “Talk to a human” shows only under the latest reply when it offers a person.
    $('#chat-ai-handoff-btn').hidden = !thread.messages.at(-1)?.ai?.handoffOffered;
  } else {
    aiHandoffBar.hidden = true;
  }
  if (closed || thread.movedToEmail || (thread.aiState !== 'active' && thread.aiState !== 'handed_off')) {
    aiHandoffForm.hidden = true;
  }
  if (thread.aiState === 'handed_off' && !renderedEnded) {
    aiHandoffStatus.textContent = chatText('You’re connected to our team. A teammate will reply here.');
    aiHandoffStatus.hidden = false;
  } else if (thread.aiState === 'resolved_by_ai' && closed) {
    aiHandoffStatus.textContent = 'Marked as resolved.';
    aiHandoffStatus.hidden = false;
  } else {
    aiHandoffStatus.hidden = true;
  }
  const positionNode = $('#chat-queue-position');
  const position = thread.queuePosition;
  const positionCopy = position ? `#${position > 1_000 ? '1000+' : position} in queue` : '';
  positionNode.hidden = !positionCopy;
  if (positionNode.textContent !== positionCopy) positionNode.textContent = positionCopy;
  const expectationNode = $('#chat-reply-expectation');
  const expectation = thread.replyExpectation;
  const awayNode = $('#chat-out-of-office');
  const awayMessage = !thread.movedToEmail && expectation?.outOfOfficeMessage || '';
  if (awayNode.textContent !== awayMessage) awayNode.textContent = awayMessage;
  awayNode.hidden = !awayMessage;
  const replyMinutes = expectation?.expectedMinutes;
  const opening = expectation?.nextOpening && new Date(expectation.nextOpening);
  const replyTime = replyMinutes && replyDuration(replyMinutes);
  // The header holds one short line; the full sentence stays available as its tooltip.
  const expectationCopy = !replyMinutes ? '' : opening ? `Back ${openingTime(opening)}` : `Typically replies in ${replyTime}`;
  const expectationDetail = !replyMinutes ? '' : opening
    ? `We’re back ${openingTime(opening)}. Expect a reply within ${replyTime} of reopening.` : expectationCopy;
  expectationNode.hidden = Boolean(position) || !expectationCopy;
  if (expectationNode.textContent !== expectationCopy) expectationNode.textContent = expectationCopy;
  if (expectationDetail) expectationNode.title = expectationDetail;
  else expectationNode.removeAttribute('title');
  if (replyMinutes) {
    const welcomeReplyTime = $('#welcome-reply-time');
    welcomeReplyTime.textContent = `Typically replies in ${replyTime}.`;
    welcomeReplyTime.hidden = false;
  }
  const locked = thread.movedToEmail || (closed && thread.replyLocked);
  $('#closed-thread').hidden = !renderedEnded;
  const closedNotice = $('#closed-thread-text');
  const closedCopy = chatText(thread.movedToEmail ? 'This conversation continued by email. Reply to the email to keep going.' :
    locked ? 'This conversation is closed to replies.' : 'Conversation resolved. Reply to reopen.');
  if (closedNotice.textContent !== closedCopy) closedNotice.textContent = closedCopy;
  reply.hidden = locked;
  const ratingAvailable = thread.ratingAvailable ?? closed;
  ratingForm.hidden = !ratingAvailable || Boolean(thread.rating);
  $('#rating-sent').hidden = !ratingAvailable || !thread.rating;
  showRatingFace(thread.rating);
  renderTicketSpace(thread.tickets || [], thread.ticketForms || [], newThread);
  renderWorkflowChoices(thread.movedToEmail ? undefined : thread.replyChoices);
  renderEmailVerification(thread.emailVerification);
  const typing = thread.agentTyping ? 'Support is typing…' : '';
  if (typingStatus.textContent !== typing) typingStatus.textContent = typing;
  if (renderedId === lastId) {
    const renderedMessages = new Map([...log.querySelectorAll('[data-message-id]')].map(node => [node.dataset.messageId, node]));
    for (const message of thread.messages) {
      refreshMessageUploads(renderedMessages.get(String(message.id)), message, thread.id);
      if (!message.ai?.runId) continue;
      const box = log.querySelector(`[data-ai-run="${message.ai.runId}"]`);
      if (box) {
        for (const btn of box.querySelectorAll('button[data-vote]')) {
          btn.setAttribute('aria-pressed', String(message.ai.feedback === btn.dataset.vote));
        }
      }
    }
    if (focusTranscript) log.focus({ preventScroll: true });
    reportVisibleRead();
    return;
  }

  const newReplies = [];
  let added = thread.messages.filter(message => renderedId === null || message.id > renderedId);
  if (added.some(message => message.createdAt < renderedLastAt)) {
    clearLog();
    renderedDay = '';
    added = [...thread.messages];
  }
  added.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  for (const message of added) {
    const sent = new Date(message.createdAt);
    const day = date.format(sent);
    if (day !== renderedDay) {
      const divider = document.createElement('div');
      divider.className = 'chat-day';
      divider.textContent = day;
      appendToLog(divider);
      renderedDay = day;
    }
    const article = document.createElement('article');
    article.dataset.messageId = message.id;
    if (message.historical) {
      article.dataset.historical = 'true';
      if (message.sender === 'agent') article.dataset.historicalReply = 'true';
    }
    article.className = `chat-message ${message.sender}`;
    const body = document.createElement('p');
    const byline = document.createElement('small');
    for (const part of messageParts(message.body, { labelledWebLinks: message.sender !== 'customer' })) {
      if (!part.href) body.append(part.text);
      else {
        const link = document.createElement('a');
        link.href = part.href;
        link.target = '_blank';
        link.rel = 'noreferrer noopener';
        link.textContent = part.text;
        if (part.checklist || part.article) link.addEventListener('click', event => {
          if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          feedback();
          if (part.checklist) engagementSpace.openShare(part.checklist);
          else openArticle(part.article);
        });
        body.append(link);
      }
    }
    if (message.quote) {
      const quote = document.createElement('blockquote');
      quote.className = 'chat-message-quote';
      const author = document.createElement('strong');
      author.textContent = message.quote.name;
      const text = document.createElement('span');
      text.textContent = message.quote.text;
      quote.append(author, text);
      article.append(quote);
    }
    if (message.body) article.append(body);
    refreshMessageUploads(article, message, thread.id);
    for (const card of message.articles || []) article.append(articleButton(card));
    // Sources stay folded behind a "Sources (n)" button in the time row: a list of titles under
    // every answer took more room than the answer itself.
    let citationBar;
    let sourcesToggle;
    if (message.ai?.citations?.length) {
      citationBar = document.createElement('div');
      citationBar.className = 'chat-ai-citations';
      for (const cite of message.ai.citations) {
        const href = safeCitationUrl(cite.url);
        if (!href) continue;
        const a = document.createElement('a');
        a.className = 'chat-ai-citation';
        a.href = href;
        a.target = '_blank';
        a.rel = 'noreferrer noopener';
        a.textContent = cite.title || href;
        a.addEventListener('click', event => {
          if (openSignedInHelp(a.href)) event.preventDefault();
        });
        citationBar.append(a);
      }
      if (citationBar.childElementCount) {
        const sources = citationBar;
        sources.id = `chat-sources-${++renderedSources}`;
        sources.hidden = true;
        sourcesToggle = document.createElement('button');
        sourcesToggle.type = 'button';
        sourcesToggle.className = 'chat-ai-sources-toggle';
        sourcesToggle.setAttribute('aria-expanded', 'false');
        sourcesToggle.setAttribute('aria-controls', sources.id);
        sourcesToggle.textContent = `${chatText('Sources')} (${sources.childElementCount})`;
        const toggle = sourcesToggle;
        toggle.addEventListener('click', () => {
          sources.hidden = !sources.hidden;
          toggle.setAttribute('aria-expanded', String(!sources.hidden));
          if (sources.hidden) return;
          const below = sources.getBoundingClientRect().bottom - log.getBoundingClientRect().bottom;
          if (below > 0) log.scrollTop += below + 8;
        });
      } else citationBar = undefined;
    }
    let feedbackBar;
    if (message.ai?.runId) {
      feedbackBar = document.createElement('div');
      feedbackBar.className = 'chat-ai-feedback';
      feedbackBar.dataset.aiRun = String(message.ai.runId);
      feedbackBar.setAttribute('role', 'group');
      feedbackBar.setAttribute('aria-label', chatText('Rate this answer'));
      for (const [vote, english] of [['up', 'Helpful'], ['down', 'Not helpful']]) {
        const btn = document.createElement('button');
        const label = chatText(english);
        btn.type = 'button';
        btn.dataset.vote = vote;
        btn.setAttribute('aria-label', label);
        btn.title = label;
        btn.append(thumbIcon(vote));
        btn.setAttribute('aria-pressed', String(message.ai.feedback === vote));
        btn.addEventListener('click', async () => {
          if (aiStreaming) return;
          const version = sessionVersion;
          const targetThreadId = renderedThreadId;
          const next = btn.getAttribute('aria-pressed') === 'true' ? null : vote;
          for (const item of feedbackBar.querySelectorAll('button')) {
            item.setAttribute('aria-pressed', String(item.dataset.vote === next));
            item.disabled = true;
          }
          try {
            const resp = await request('ai/feedback', { runId: message.ai.runId, feedback: next }, { id: targetThreadId });
            if (version !== sessionVersion || renderedThreadId !== targetThreadId || aiStreaming) return;
            if (resp.ok) {
              const res = await resp.json();
              if (version !== sessionVersion || renderedThreadId !== targetThreadId || aiStreaming) return;
              if (res.thread) showThread(res.thread);
            }
          } catch { /* ignore transient vote error */ }
          finally {
            for (const item of feedbackBar.querySelectorAll('button')) item.disabled = false;
          }
        });
        feedbackBar.append(btn);
      }
    }
    const author = message.sender === 'customer' ? 'You' : message.ai?.agentName || message.authorName || thread.agentName;
    if (message.sender === 'customer') {
      // The right-aligned bubble already says who wrote it; screen readers still hear "You".
      const who = document.createElement('span');
      who.className = 'sr-only';
      who.textContent = `${author} · `;
      byline.append(who, time.format(sent));
    } else byline.textContent = `${author} · ${time.format(sent)}`;
    if (message.ai) {
      const badge = document.createElement('span');
      badge.className = 'chat-ai-badge';
      badge.textContent = 'AI';
      byline.append(' ', badge);
    }
    const meta = document.createElement('div');
    meta.className = 'chat-message-meta';
    if (message.sender !== 'customer') {
      const avatar = document.createElement('span');
      const label = String(author || brandName || '').split(/\s+/).filter(Boolean).slice(0, 2)
        .map(word => Array.from(word)[0] || '').join('').toUpperCase() || '?';
      avatar.className = 'chat-message-avatar';
      avatar.setAttribute('aria-hidden', 'true');
      if (message.authorAvatar) {
        avatar.classList.add('has-avatar-img');
        const img = document.createElement('img');
        img.className = 'avatar-img';
        img.alt = '';
        img.src = message.authorAvatar;
        img.addEventListener('error', () => {
          avatar.classList.remove('has-avatar-img');
          avatar.textContent = label;
        }, { once: true });
        avatar.append(img);
      } else {
        avatar.textContent = label;
      }
      meta.append(avatar);
    }
    meta.append(byline);
    if (feedbackBar) meta.append(feedbackBar);
    if (sourcesToggle) meta.append(sourcesToggle);
    article.append(meta);
    if (citationBar) article.append(citationBar);
    appendToLog(article);
    if (!message.historical && Number.isSafeInteger(renderedId) && message.id > renderedId &&
        message.createdAt >= renderedLastAt && message.sender === 'agent') {
      const text = [
        body.textContent,
        ...(message.articles || []).map(card => card.title),
        ...(message.uploads || []).map(upload => upload.caption || upload.filename),
      ].filter(Boolean).join('. ');
      if (text) newReplies.push(`${author}: ${text}`);
    }
  }
  if (renderedId === null || (atBottom && searchForm.hidden)) log.scrollTop = log.scrollHeight;
  if (!searchForm.hidden) refreshChatSearch();
  renderedLastAt = added.at(-1)?.createdAt || renderedLastAt;
  renderedId = lastId;
  if (newReplies.length && embeddedChatVisible && !document.hidden)
    announcement.replaceChildren(document.createTextNode(newReplies.join(' ')));
  if (focusTranscript) log.focus({ preventScroll: true });
  reportVisibleRead();
}

function renderEmailVerification(prompt) {
  verificationForm.hidden = !prompt;
  const id=prompt?.id || '';
  if (verificationForm.dataset.id===id) return;
  verificationForm.dataset.id=id;
  verificationForm.reset();
  $('#chat-verify-address').textContent=prompt ? `Enter the code sent to ${prompt.address}.` : '';
  $('#chat-verify-status').textContent='';
}

verificationForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const id=verificationForm.dataset.id;
  const threadId=renderedThreadId;
  const button=verificationForm.querySelector('[type=submit]');
  const status=$('#chat-verify-status');
  if (!id || !threadId || button.disabled) return;
  button.disabled=true;
  status.textContent='';
  try {
    const response=await request('verify-email',{id,code:verificationForm.elements.code.value},{id:threadId});
    const data=await response.json();
    if (verificationForm.dataset.id!==id || renderedThreadId!==threadId) return;
    if (!response.ok) throw new Error(data.error || 'Could not verify this email.');
    showThread(data.thread);
    if (data.result==='retry') {
      status.textContent=`That code did not match. Attempts remaining ${data.thread.emailVerification.remaining}.`;
      verificationForm.elements.code.select();
    } else if (!reply.hidden) reply.elements.message.focus();
  } catch(error) {
    if (verificationForm.dataset.id===id && renderedThreadId===threadId) status.textContent=error.message;
  } finally { button.disabled=false; }
});

workflowChoices.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const buttons = [...workflowChoices.querySelectorAll('button')];
  for (const item of buttons) item.disabled = true;
  const version = sessionVersion;
  feedback();
  try {
    const response = await request('thread', { anchor: renderedFirstId,
      choice: { id: workflowChoices.dataset.id, index: Number(button.dataset.index) } }, { id: renderedThreadId });
    const result = await response.json();
    if (version !== sessionVersion) return;
    if (!response.ok) {
      feedback(result.error);
      if (response.status === 409) poll();
      return;
    }
    showThread(result);
    if (!reply.hidden) reply.elements.message.focus();
  } catch {
    if (version === sessionVersion) feedback('Could not send that reply. Try again.');
  } finally {
    for (const item of buttons) item.disabled = false;
  }
});

async function poll({ followDefault = false } = {}) {
  if (followDefault) defaultPollPending = true;
  if (!credential() || polling || startingNew || aiStreaming) return;
  const version = sessionVersion;
  polling = true;
  try {
    if (pendingIdentification) await pendingIdentification;
    if (version !== sessionVersion || aiStreaming) return;
    const activeThreadId = active.hidden || defaultPollPending ? undefined : renderedThreadId;
    defaultPollPending = false;
    const requestedThreadId = selectedThreadId ?? activeThreadId;
    const response = await request('thread', undefined, { id: requestedThreadId });
    if (version !== sessionVersion || aiStreaming) return;
    if (response.status === 401) {
      if (!messengerToken) storeToken(null);
      messagesSpace.reset();
      if (!active.hidden || !loading.hidden) showStart();
      feedback(messengerToken ? 'Sign in again to reconnect Messenger.' : 'This chat session expired. Start a new chat to contact support.');
    } else if (response.ok) {
      const thread = await response.json();
      if (version !== sessionVersion || aiStreaming || (!start.hidden && sendFirst.disabled)) return;
      // With no conversation chosen, the Messenger shows the newest one only while it's open (or while the
      // customer is reading it as it ends); an ended one gives way to a new conversation.
      if (thread && selectedThreadId === undefined && (thread.status === 'resolved' || thread.movedToEmail) &&
          (thread.id !== renderedThreadId || active.hidden)) offerNewConversation(thread.id);
      else if (thread) {
        endedThreadId = undefined;
        showThread(thread);
      }
      else if (!active.hidden || !loading.hidden) showStart({ keepArticle: true });
      finishLanding();
    } else if (response.status === 404 && requestedThreadId !== undefined) {
      const manuallySelected = selectedThreadId !== undefined;
      selectedThreadId = undefined;
      showStart();
      if (manuallySelected) messagesSpace.show();
    } else {
      throw new Error('Chat is temporarily unavailable.');
    }
  } catch {
    if (version === sessionVersion && !aiStreaming && !loading.hidden) {
      if (token || messengerToken) loading.textContent = 'Reconnecting to chat…';
      else showStart();
    }
  } finally {
    polling = false;
    if (!aiStreaming && (defaultPollPending || (version !== sessionVersion && !loading.hidden))) poll();
  }
}

async function submit(form, path, data, onSuccess, id) {
  const button = form.querySelector('button[type="submit"]');
  if (button.disabled) return;
  feedback();
  button.disabled = true;
  const version = sessionVersion;
  const attachments = form === start ? firstUploads : form === reply ? replyUploads : null;
  attachments?.lock(true);
  try {
    if (attachments?.hasFiles) data.uploads = await attachments.encode();
    if (version !== sessionVersion) return;
    const response = await request(path, data, { id });
    const result = await response.json();
    if (response.ok && form === reply && replyDrafts.get(id) === data.message) {
      replyDrafts.delete(id);
      if (renderedThreadId === id && reply.elements.message.value === data.message) reply.elements.message.value = '';
    }
    if (version !== sessionVersion) return;
    if (!response.ok) {
      if (path === 'thread' && response.status === 409) poll();
      if (path === 'start' && response.status === 428) {
        visitorSearchRequired = true;
        searchedForHelp = false;
        showStart();
        helpSpace.open();
      }
      throw new Error(result.error);
    }
    onSuccess(result);
  } catch (error) {
    if (version === sessionVersion) feedback(error instanceof TypeError ? 'Could not reach support. Please try again.' : error.message);
  } finally {
    attachments?.lock(false);
    button.disabled = false;
  }
}

// One tap on a face sends the rating, as in Intercom. The tapped face stays lit while it sends.
ratingForm.addEventListener('submit', event => {
  event.preventDefault();
  const face = event.submitter;
  const score = Number(face?.value);
  if (!ratingFaces[score] || ratingForm.getAttribute('aria-busy') === 'true') return;
  ratingForm.setAttribute('aria-busy', 'true');
  face.dataset.chosen = '';
  submit(ratingForm, 'rating', { score }, result => {
    ratingForm.hidden = true;
    showRatingFace(result.rating ?? score);
    $('#rating-sent').hidden = false;
  }, renderedThreadId).finally(() => {
    ratingForm.removeAttribute('aria-busy');
    delete face.dataset.chosen;
  });
});

function createLiveAiPlaceholder(customerText) {
  const nodes = [];
  if (customerText) {
    const cust = document.createElement('article');
    cust.className = 'chat-message customer';
    cust.dataset.aiLive = 'customer';
    const cp = document.createElement('p');
    cp.textContent = customerText;
    cust.append(cp);
    appendToLog(cust);
    nodes.push(cust);
  }
  const aiBubble = document.createElement('article');
  aiBubble.className = 'chat-message agent';
  aiBubble.dataset.aiLive = 'assistant';
  const p = document.createElement('p');
  const statusSpan = document.createElement('span');
  statusSpan.className = 'chat-ai-live-status';
  statusSpan.textContent = 'Thinking…';
  p.append(statusSpan);
  aiBubble.append(p);
  appendToLog(aiBubble);
  nodes.push(aiBubble);
  log.scrollTop = log.scrollHeight;
  return { p, statusSpan, remove() { for (const node of nodes) node.remove(); } };
}

function cancelAiStream() {
  aiStreamAbort?.abort();
  aiStreamAbort = null;
  aiStreaming = false;
  log.querySelectorAll('[data-ai-live]').forEach(el => el.remove());
  const replySubmit = reply.querySelector('[type="submit"]');
  const draftSubmit = draft.querySelector('[type="submit"]');
  if (replySubmit) replySubmit.disabled = false;
  if (draftSubmit) draftSubmit.disabled = false;
}

async function runWidgetAiStream(path, payload, customerText, queryId, onStarted) {
  aiStreamAbort?.abort();
  const controller = new AbortController();
  aiStreamAbort = controller;
  const version = sessionVersion;
  aiStreaming = true;
  const replySubmit = reply.querySelector('[type="submit"]');
  const draftSubmit = draft.querySelector('[type="submit"]');
  if (replySubmit) replySubmit.disabled = true;
  if (draftSubmit) draftSubmit.disabled = true;
  feedback();
  loading.hidden = true;
  welcome.hidden = true;
  start.hidden = true;
  active.hidden = false;
  const placeholder = createLiveAiPlaceholder(customerText);
  let streamedText = '';
  let latestThread = null;
  let escalatedNow = false;
  let accepted = false;
  let shouldPollAfter = false;
  try {
    const headers = { 'Content-Type': 'application/json' };
    const authorization = credential();
    if (authorization) headers.Authorization = 'Bearer ' + authorization;
    const parameters = new URLSearchParams(widgetQuery);
    if (queryId !== undefined) parameters.set('id', queryId);
    const suffix = parameters.size ? '?' + parameters : '';
    const response = await fetch(`/api/widget/${path}${suffix}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok) {
      const err = await response.json().catch(() => ({}));
      if (path === 'ai/reply' && response.status === 409) shouldPollAfter = true;
      if (path === 'ai/start' && response.status === 400 && !payload.email && aiAgentConfig?.leadCaptureMode === 'before_chat') {
        placeholder.remove();
        if (version === sessionVersion) {
          visitorHasEmail = false;
          startForAi = true;
          draft.elements.message.value = customerText;
          $('#draft-text').textContent = customerText;
          $('#draft-text').hidden = !customerText;
          firstUploads.summary($('#draft-file-summary'));
          active.hidden = true;
          welcome.hidden = true;
          start.hidden = false;
          feedback(err.error || 'Enter your name and email address to start chatting.');
          start.elements.name.focus();
        }
        return false;
      }
      if (path === 'ai/start' && response.status === 428) {
        visitorSearchRequired = true;
        searchedForHelp = false;
        showStart();
        helpSpace.open();
      }
      throw new Error(err.error || 'Could not reach AI assistant.');
    }
    accepted = true;
    onStarted?.(payload);
    if (contentType.includes('application/json')) {
      const json = await response.json();
      placeholder.remove();
      if (json.thread && version === sessionVersion) showThread(json.thread);
      return true;
    }
    await readSseStream(response, (evt, data) => {
      if (version !== sessionVersion) return;
      if (evt === 'thread') {
        if (data.token) storeToken(data.token);
        if (data.thread) latestThread = data.thread;
      } else if (evt === 'status' && !streamedText) {
        placeholder.statusSpan.textContent = data.text || 'Checking…';
      } else if (evt === 'delta' && data.text) {
        if (!streamedText) placeholder.p.textContent = '';
        streamedText += data.text;
        placeholder.p.textContent = streamedText;
        log.scrollTop = log.scrollHeight;
      } else if (evt === 'meta') {
        if (data.escalated) escalatedNow = true;
      } else if (evt === 'error') {
        throw new Error(data.error || 'AI assistant could not reply right now.');
      }
    });
    if (version !== sessionVersion) return true;
    placeholder.remove();
    if (latestThread) {
      showThread(latestThread);
      if (escalatedNow && aiAgentConfig?.leadCaptureMode === 'on_handoff' && !messengerToken && !visitorHasEmail) {
        $('#chat-ai-handoff-form').hidden = false;
      }
    } else {
      shouldPollAfter = true;
    }
    return true;
  } catch (error) {
    placeholder.remove();
    if (error.name !== 'AbortError' && version === sessionVersion) {
      feedback(error.message || 'Could not reach support. Please try again.');
      if (latestThread) showThread(latestThread);
      else if (!renderedThreadId) showStart();
    }
    return accepted;
  } finally {
    if (aiStreamAbort === controller) {
      aiStreamAbort = null;
      aiStreaming = false;
      if (replySubmit) replySubmit.disabled = false;
      if (draftSubmit) draftSubmit.disabled = false;
      if (shouldPollAfter && version === sessionVersion && !aiStreaming) {
        void poll();
      }
    }
  }
}

draft.addEventListener('submit', event => {
  event.preventDefault();
  if (aiStreaming) return;
  const message = draft.elements.message.value;
  if (!message.trim() && !firstUploads.hasFiles) return feedback(chatText('Enter a message or attach a file.'));
  feedback();
  if (aiAgentConfig?.enabled && !firstUploads.hasFiles) {
    const needsLeadForm = aiAgentConfig.leadCaptureMode === 'before_chat' && !messengerToken && !visitorHasEmail;
    if (!needsLeadForm) {
      const captured = message.trim();
      void runWidgetAiStream('ai/start', {
        message: captured,
        visitor_token: visitorToken,
        guest_token: messengerToken ? token : undefined,
        campaign,
        new_conversation: startsNewConversation(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }, captured, undefined, () => {
        draft.reset();
        startingNew = false;
        selectedThreadId = undefined;
        endedThreadId = undefined;
        searchedForHelp = false;
      });
      return;
    }
    startForAi = true;
  } else {
    startForAi = false;
  }
  $('#draft-text').textContent = message;
  $('#draft-text').hidden = !message.trim();
  firstUploads.summary($('#draft-file-summary'));
  welcome.hidden = true;
  start.hidden = false;
  start.elements.name.focus();
});

edit.addEventListener('click', () => {
  feedback();
  showStart();
  draft.elements.message.focus();
});

start.addEventListener('submit', async event => {
  event.preventDefault();
  if (sendFirst.disabled || aiStreaming) return;
  const data = { ...Object.fromEntries(new FormData(start)), message: draft.elements.message.value };
  if (startForAi && aiAgentConfig?.enabled && !firstUploads.hasFiles) {
    const payload = {
      name: data.name,
      email: data.email,
      message: data.message,
      visitor_token: visitorToken,
      guest_token: messengerToken ? token : undefined,
      campaign,
      new_conversation: startsNewConversation(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    sendFirst.disabled = true;
    edit.disabled = true;
    await runWidgetAiStream('ai/start', payload, payload.message, undefined, () => {
      if (data.email) visitorHasEmail = true;
      firstUploads.clear();
      draft.reset();
      start.reset();
      startForAi = false;
      startingNew = false;
      selectedThreadId = undefined;
      endedThreadId = undefined;
      searchedForHelp = false;
    });
    sendFirst.disabled = false;
    edit.disabled = false;
    return;
  }
  edit.disabled = true;
  await submit(start, 'start', { ...data, guest_token: messengerToken ? token : undefined, visitor_token: visitorToken, campaign, new_conversation: startsNewConversation(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, result => {
    sessionVersion++;
    if (data.email) visitorHasEmail = true;
    startingNew = false;
    selectedThreadId = undefined;
    endedThreadId = undefined;
    searchedForHelp = false;
    if (result.token) storeToken(result.token);
    firstUploads.clear();
    draft.reset();
    start.reset();
    showThread(result.thread);
    reply.elements.message.focus();
  });
  edit.disabled = false;
});

reply.addEventListener('submit', event => {
  event.preventDefault();
  if (aiStreaming) return;
  const input = reply.elements.message;
  const message = input.value;
  if ((!message.trim() && !replyUploads.hasFiles) || reply.hidden) return;
  const id = renderedThreadId;
  if (aiAgentConfig?.enabled && currentThreadAiState === 'active' && !replyUploads.hasFiles) {
    const clean = message.trim();
    void runWidgetAiStream('ai/reply', { message: clean, anchor: renderedFirstId }, clean, id, () => {
      if (input.value === message) {
        input.value = '';
        replyDrafts.delete(id);
      }
    });
    return;
  }
  submit(reply, 'thread', { message, anchor: renderedFirstId }, thread => {
    replyUploads.clear();
    if (input.value === message) {
      input.value = '';
      replyDrafts.delete(id);
    }
    showThread(thread);
    log.scrollTop = log.scrollHeight;
  }, id);
});

$('#chat-ai-handoff-btn').addEventListener('click', async () => {
  if (!renderedThreadId || aiStreaming) return;
  const needsLead = aiAgentConfig?.leadCaptureMode === 'on_handoff' && !messengerToken && !visitorHasEmail;
  if (needsLead && $('#chat-ai-handoff-form').hidden) {
    $('#chat-ai-handoff-form').hidden = false;
    $('#chat-ai-handoff-form').elements.name.focus();
    return;
  }
  const btn = $('#chat-ai-handoff-btn');
  const version = sessionVersion;
  const targetThreadId = renderedThreadId;
  btn.disabled = true;
  btn.textContent = chatText('Connecting…');
  feedback();
  try {
    const response = await request('ai/handoff', { reason: 'Customer requested a human teammate' }, { id: targetThreadId });
    const res = await response.json();
    if (version !== sessionVersion || renderedThreadId !== targetThreadId || aiStreaming) return;
    if (!response.ok) throw new Error(res.error || 'Could not connect to a teammate.');
    if (res.thread) showThread(res.thread);
  } catch (error) {
    if (version === sessionVersion && renderedThreadId === targetThreadId) feedback(error.message);
  } finally {
    btn.disabled = false;
    btn.textContent = chatText('Talk to a human');
  }
});

$('#chat-ai-handoff-cancel').addEventListener('click', () => {
  $('#chat-ai-handoff-form').hidden = true;
});

$('#chat-ai-handoff-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!renderedThreadId || aiStreaming) return;
  const form = event.currentTarget;
  const formData = Object.fromEntries(new FormData(form));
  const submitBtn = form.querySelector('[type="submit"]');
  const version = sessionVersion;
  const targetThreadId = renderedThreadId;
  submitBtn.disabled = true;
  submitBtn.textContent = chatText('Connecting…');
  feedback();
  try {
    const response = await request('ai/handoff', { name: formData.name, email: formData.email, reason: 'Customer requested a human teammate' }, { id: targetThreadId });
    const res = await response.json();
    if (version !== sessionVersion || renderedThreadId !== targetThreadId || aiStreaming) return;
    if (!response.ok) throw new Error(res.error || 'Could not connect to a teammate.');
    visitorHasEmail = true;
    form.hidden = true;
    form.reset();
    if (res.thread) showThread(res.thread);
  } catch (error) {
    if (version === sessionVersion && renderedThreadId === targetThreadId) feedback(error.message);
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = chatText('Connect to team');
  }
});

$('#chat-ai-resolve-btn').addEventListener('click', async () => {
  const buttons = [...log.querySelectorAll('[data-ai-run]')];
  const lastRunId = Number(buttons.at(-1)?.dataset.aiRun || 0);
  if (!renderedThreadId || !lastRunId || aiStreaming) return;
  const btn = $('#chat-ai-resolve-btn');
  const version = sessionVersion;
  const targetThreadId = renderedThreadId;
  btn.disabled = true;
  try {
    const response = await request('ai/feedback', { runId: lastRunId, feedback: 'up', resolve: true }, { id: targetThreadId });
    const res = await response.json();
    if (version !== sessionVersion || renderedThreadId !== targetThreadId || aiStreaming) return;
    if (!response.ok) throw new Error(res.error || 'Could not resolve conversation.');
    if (res.thread) showThread(res.thread);
  } catch (error) {
    if (version === sessionVersion && renderedThreadId === targetThreadId) feedback(error.message);
  } finally {
    btn.disabled = false;
  }
});

function beginConversation() {
  cancelAiStream();
  sessionVersion++;
  startingNew = true;
  endedThreadId = undefined;
  selectedThreadId = undefined;
  firstUploads.clear();
  replyUploads.clear();
  draft.reset();
  start.reset();
  reply.reset();
  showStart();
  feedback();
  draft.elements.message.focus();
}
$('#start-new-chat').addEventListener('click', beginConversation);
function showConversation(id) {
  imageViewer.close();
  cancelAiStream();
  updateCall(null);
  sessionVersion++;
  startingNew = false;
  endedThreadId = undefined;
  selectedThreadId = id;
  if ($('.chat-card').dataset.space !== 'chat') helpSpace.dismiss();
  replyUploads.clear();
  announcement.replaceChildren();
  welcome.hidden = true;
  start.hidden = true;
  active.hidden = true;
  searchButton.hidden = true;
  loading.textContent = chatText('Opening chat…');
  loading.hidden = false;
  if (document.hasFocus()) loading.focus({ preventScroll: true });
  feedback();
  poll();
}
$('#chat-back').addEventListener('click', () => {
  if (!start.hidden) return edit.click();
  const usable = control => control && !control.hidden && !control.hasAttribute('data-layout-hidden');
  const tab = $(backTabs[backSpace]);
  (usable(tab) ? tab : $('#choose-home-space')).click();
});

reply.elements.message.addEventListener('input', () => {
  if (renderedThreadId === undefined) return;
  const value = reply.elements.message.value;
  if (value) replyDrafts.set(renderedThreadId, value);
  else replyDrafts.delete(renderedThreadId);
});

reply.elements.message.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    reply.requestSubmit();
  }
});

function identifyMerchant(supportRequestId) {
  const version = ++identificationVersion;
  const signed = messengerToken;
  const guest = token;
  pendingIdentification = signed ? request('identify', { guest_token: guest, visitor_token: visitorToken })
    .then(response => response.ok ? response.json() : null)
    .then(result => {
      if (!result) return;
      if (result.merged && signed === messengerToken && guest === token) storeToken(null);
      if (version === identificationVersion && parentOrigin) window.parent.postMessage({ type: 'dripshipper:merchant-session-ready', supportRequestId }, parentOrigin);
    })
    .catch(() => { /* Keep polling when identification is temporarily unavailable. */ }) : null;
}

function startSession(saved, supportRequestId) {
  updateCall(null);
  cancelAiStream();
  visitorHasEmail = false;
  startForAi = false;
  token = /^[\w-]{43}$/.test(saved) ? saved : null;
  syncAiWelcome();
  sessionVersion++;
  acknowledgedRead = reportingRead = undefined;
  void syncLanguage();
  identifyMerchant(supportRequestId);
  ticketSpace.reset();
  messagesSpace.reset();
  engagementSpace.reset();
  homeSpace.reset();
  void request('help-session', {}).catch(() => {});
  selectedThreadId = undefined;
  endedThreadId = endedSeenId = undefined;
  replyDrafts.clear();
  startingNew = false;
  searchedForHelp = false;
  firstUploads.clear();
  replyUploads.clear();
  draft.reset();
  start.reset();
  reply.reset();
  ratingForm.reset();
  $('#draft-text').textContent = '';
  showStart();
  feedback();
  if (credential()) {
    welcome.hidden = true;
    loading.textContent = chatText('Opening chat…');
    loading.hidden = false;
    poll();
  }
}

if (parentOrigin) {
  document.body.classList.add('embedded');
  if (params.get('articlePreview') === '1') {
    const preview = $('#chat-article-preview');
    preview.append(articleButton(sampleArticle));
    preview.hidden = false;
  }
  const close = $('#close-chat');
  close.hidden = false;
  const closeChat = () => window.parent.postMessage({ type: 'dripshipper:close' }, parentOrigin);
  close.addEventListener('click', closeChat);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]') && !event.isComposing) closeChat();
  });
  function receiveSession(event) {
    if (event.source !== window.parent || event.origin !== parentOrigin) return;
    if (event.data?.type === 'dripshipper:page') {
      engagementPage = typeof event.data.path === 'string' ? event.data.path : '/';
      engagementSpace.refresh();
      return;
    }
    if (event.data?.type === 'dripshipper:workflow') {
      // A website workflow opened the Messenger on its conversation.
      const space = $('.chat-card').dataset.space;
      if ((!space || space === 'chat') && !active.hidden && selectedThreadId === undefined) poll({ followDefault: true });
      else openConversationFrom('home', undefined);
      return;
    }
    if (event.data?.type === 'dripshipper:language') { void syncLanguage(); return; }
    if (event.data?.type === 'dripshipper:visibility') {
      const reopened = event.data.open === true && !embeddedChatVisible;
      embeddedChatVisible = event.data.open === true;
      const space = $('.chat-card').dataset.space;
      if (reopened && endedSeenId === renderedThreadId && (!space || space === 'chat')) leaveEndedConversation();
      if (embeddedChatVisible) poll();
      else updateCall(null);
      if (embeddedChatVisible && event.data.focus === true && document.hasFocus()) {
        const dialog = document.querySelector('dialog[open]');
        if (!dialog) $('#chat-title').focus({ preventScroll: true });
        else if (!dialog.contains(document.activeElement))
          dialog.querySelector('button:not([disabled])')?.focus({ preventScroll: true });
      }
      reportVisibleRead();
      return;
    }
    if (event.data?.type === 'dripshipper:open-thread') {
      const id = event.data.id;
      if (messengerToken && Number.isSafeInteger(id) && id > 0) openConversationFrom('home', id);
      return;
    }
    if (event.data?.type === 'dripshipper:campaign') {
      campaign = event.data.campaign;
      return;
    }
    if (event.data?.type === 'dripshipper:article') {
      const { id, center, locale } = event.data.article || {};
      if (Number.isSafeInteger(id) && id > 0 && typeof center === 'string' && typeof locale === 'string')
        openArticle({ id, center, locale });
      return;
    }
    if (event.data?.type === 'dripshipper:identify-request') {
      identifyMerchant(event.data.supportRequestId);
      return;
    }
    if (event.data?.type !== 'dripshipper:session') return;
    embeddedChatVisible = event.data.open === true;
    engagementPage = typeof event.data.path === 'string' ? event.data.path : '/';
    visitorToken = /^[\w-]{43}$/.test(event.data.visitorToken) ? event.data.visitorToken : null;
    campaign = event.data.campaign;
    messengerToken = typeof event.data.messengerToken === 'string' && event.data.messengerToken.startsWith('msgid.')
      ? event.data.messengerToken : null;
    startSession(event.data.token, event.data.supportRequestId);
  }
  window.addEventListener('message', receiveSession);
  const announceReady = () => window.parent.postMessage({ type: 'dripshipper:ready', merchantSessionAcknowledgment: true }, parentOrigin);
  window.addEventListener('pagehide', () => window.parent.postMessage({ type: 'dripshipper:navigating' }, parentOrigin));
  window.addEventListener('pageshow', event => { if (event.persisted) announceReady(); });
  announceReady();
} else {
  let saved;
  try {
    saved = localStorage.getItem(key);
    visitorToken = localStorage.getItem(key + ':visitor');
  } catch { /* Private storage can be disabled. */ }
  if (workspace && location.pathname === '/chat') {
    try {
      const transferKey = 'bettercom:browser-line:' + workspace;
      const transfer = JSON.parse(sessionStorage.getItem(transferKey));
      sessionStorage.removeItem(transferKey);
      if (/^[\w-]{43}$/.test(transfer?.token) && Number.isSafeInteger(transfer.thread) && transfer.thread > 0) {
        saved = transfer.token;
        browserLineHandoff = transfer;
        localStorage.setItem(key, saved);
      }
    } catch { /* The normal Messenger session is still available. */ }
  }
  if (!/^[\w-]{43}$/.test(visitorToken)) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    visitorToken = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    try { localStorage.setItem(key + ':visitor', visitorToken); } catch { /* Progress is available for the current session. */ }
  }
  startSession(saved);
}

function refreshMessenger() {
  if (document.hidden) return;
  poll();
  ticketSpace.refresh();
  messagesSpace.refresh();
  homeSpace.refresh();
  engagementSpace.refresh();
}
setInterval(refreshMessenger, 1800);
document.addEventListener('visibilitychange', refreshMessenger);

function syncIdentityLabel() {
  if (!brandName) return;
  const title = chatText('Chat with') + ' ' + brandName;
  $('.chat-card').setAttribute('aria-label', title);
  document.title = title;
}

async function syncLanguage() {
  const current = ++languageRequest;
  try {
    const response = await request('language');
    if (!response.ok) return;
    const data = await response.json();
    if (current !== languageRequest) return;
    setLanguage(data);
    imageViewer.refreshLanguage();
    syncIdentityLabel();
    syncAiWelcome();
    homeSpace.refreshLanguage();
    helpSpace.useLanguage(data.configured ? data.locale : undefined);
  } catch { /* The current Messenger language remains available. */ }
}

function renderTeamAvatars(teamAvatars) {
  const list = Array.isArray(teamAvatars) ? teamAvatars.slice(0, 3) : [];
  for (const container of document.querySelectorAll('[data-team-avatars]')) {
    container.replaceChildren();
    container.hidden = !list.length;
    for (const member of list) {
      const badge = document.createElement('span');
      const label = String(member.name || '').split(/\s+/).filter(Boolean).slice(0, 2)
        .map(word => Array.from(word)[0] || '').join('').toUpperCase() || '?';
      badge.className = 'chat-team-avatar';
      if (member.avatarUrl) {
        badge.classList.add('has-avatar-img');
        const img = document.createElement('img');
        img.className = 'avatar-img';
        img.alt = '';
        img.src = member.avatarUrl;
        img.addEventListener('error', () => {
          badge.classList.remove('has-avatar-img');
          badge.textContent = label;
        }, { once: true });
        badge.append(img);
      } else {
        badge.textContent = label;
      }
      container.append(badge);
    }
  }
}

request('config', undefined, { parentOrigin: parentOrigin || undefined }).then(async response => {
  if (!response.ok) throw new Error('This chat workspace is unavailable.');
  const { name, requireVisitorSearch, brand, developer, outOfOfficeMessage, teamAvatars, aiAgent, poweredBy,
    calls, callRequests: requests } = await response.json();
  $('.chat-card').toggleAttribute('data-powered-by', poweredBy === true);
  callsAvailable = calls === true;
  callRequests = callsAvailable && requests === true;
  syncCallButton();
  if (callsAvailable) {
    updateCall(callThread);
    ringLine();
  }
  visitorSearchRequired = requireVisitorSearch;
  aiAgentConfig = aiAgent || null;
  syncAiWelcome();
  renderTeamAvatars(teamAvatars);
  for (const note of document.querySelectorAll('[data-workspace-out-of-office]')) {
    note.textContent = outOfOfficeMessage || '';
    note.hidden = !outOfOfficeMessage;
  }
  syncSearchGate();
  if (brand) applyChatBrand(brand);
  if (brand?.helpCenter) helpSpace.useCenter(brand.helpCenter);
  brandName = name;
  $('#chat-title').textContent = name;
  if (developer) $('#chat-subtitle').textContent = 'Developer preview';
  syncIdentityLabel();
}).catch(error => feedback(error.message)).finally(() => {
  $('.chat-card').removeAttribute('data-config-pending');
  revealPanel();
});
