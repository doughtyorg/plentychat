// AI Agent > Activity, after Chatbase's Activity > Conversations: every conversation the AI agent answered,
// with each reply's confidence score, feedback and actions, and Revise answer to turn weak replies into Q&A.

const svg = (body, viewBox = '0 0 18 18') => `<svg viewBox="${viewBox}" aria-hidden="true" focusable="false">${body}</svg>`;
const ICONS = {
  chat: svg('<path d="M4.5 3.75h9a1.75 1.75 0 0 1 1.75 1.75v5.5a1.75 1.75 0 0 1-1.75 1.75H9.25L5.5 15v-2.25h-1A1.75 1.75 0 0 1 2.75 11V5.5A1.75 1.75 0 0 1 4.5 3.75Z"/><path d="M6.25 7.25h5.5M6.25 9.5h3.5"/>'),
  email: svg('<rect x="2.75" y="4.25" width="12.5" height="9.5" rx="1.75"/><path d="m3.5 5.25 5.5 4.25 5.5-4.25"/>'),
  phone: svg('<path d="M5.25 2.75h2l1 3-1.5 1a8 8 0 0 0 4.5 4.5l1-1.5 3 1v2a1.5 1.5 0 0 1-1.5 1.5A11.5 11.5 0 0 1 3.75 4.25a1.5 1.5 0 0 1 1.5-1.5Z"/>'),
  signal: svg('<path d="M3.5 13.5v-2M7 13.5v-4.5M10.5 13.5V6.5M14 13.5V4"/>'),
  thumbUp: svg('<path d="M6 8.25 8.5 3a1.75 1.75 0 0 1 1.75 1.75v2.5h3.4a1.5 1.5 0 0 1 1.47 1.8l-.9 4.5a1.5 1.5 0 0 1-1.47 1.2H6ZM6 8.25H3.75v6.5H6"/>'),
  thumbDown: svg('<path d="M12 9.75 9.5 15a1.75 1.75 0 0 1-1.75-1.75v-2.5h-3.4a1.5 1.5 0 0 1-1.47-1.8l.9-4.5A1.5 1.5 0 0 1 5.25 3.25H12ZM12 9.75h2.25v-6.5H12"/>'),
  chevron: svg('<path d="m7 4.5 4.5 4.5L7 13.5"/>'),
  action: svg('<circle cx="9" cy="5" r="1.9"/><circle cx="4.75" cy="12.5" r="1.9"/><circle cx="13.25" cy="12.5" r="1.9"/><path d="m8 6.75-2.25 4M10 6.75l2.25 4M6.75 12.5h4.5"/>'),
  handoff: svg('<circle cx="9" cy="6" r="2.75"/><path d="M3.75 15a5.25 5.25 0 0 1 10.5 0"/>'),
  check: svg('<path d="m4 9.25 3 3 7-7"/>'),
  copy: svg('<rect x="6" y="6" width="8.5" height="8.5" rx="1.5"/><path d="M12 6V4.5A1.5 1.5 0 0 0 10.5 3H5a1.5 1.5 0 0 0-1.5 1.5V10A1.5 1.5 0 0 0 5 11.5h1"/>'),
  external: svg('<path d="M10.5 3.5h4v4M14.5 3.5 8.5 9.5M12.5 10.5v3a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 13.5V7A1.5 1.5 0 0 1 5 5.5h3"/>'),
  filter: svg('<path d="M3 4.5h12l-4.5 5.25v4.5l-3 1.25V9.75Z"/>'),
  details: svg('<circle cx="9" cy="9" r="6.25"/><path d="M9 8.25v4M9 5.75v.25"/>'),
};
const CHANNEL_LABELS = { chat: 'Messenger', email: 'Email', whatsapp: 'WhatsApp', sms: 'SMS', phone: 'Phone', messenger: 'Facebook Messenger', instagram: 'Instagram' };
const STATE_LABELS = { active: 'AI answering', resolved_by_ai: 'Resolved by AI', handed_off: 'Handed off', paused: 'Taken over' };
const FILTER_KEYS = ['from', 'to', 'conversation', 'channel', 'state', 'email', 'feedback', 'confidence', 'temperament', 'action', 'actionResult'];
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function timeAgo(value, now = Date.now()) {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return '';
  const seconds = Math.round((at - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return 'just now';
  const units = [['minute', 60], ['hour', 3600], ['day', 86_400], ['week', 604_800], ['month', 2_629_800], ['year', 31_557_600]];
  let unit = units[0];
  for (const candidate of units) if (abs >= candidate[1] * 0.9) unit = candidate;
  return relative.format(Math.round(seconds / unit[1]), unit[0]);
}

function localDay(date) {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

function localMidnight(day, addDays = 0) {
  const date = new Date(`${day}T00:00:00`);
  if (Number.isNaN(date.getTime())) return day;
  date.setDate(date.getDate() + addDays);
  return date.toISOString();
}

export function defaultRange(now = new Date()) {
  return { from: localDay(new Date(now.getTime() - 30 * 86_400_000)), to: localDay(now) };
}

function safeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && parsed.hostname === 'localhost') ? parsed.href : '';
  } catch {
    return '';
  }
}

// Escaped text with **bold**, [label](https://…) and bare https links, as Messenger shows them.
export function formatReply(text, escape) {
  let html = escape(text);
  html = html.replace(/\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)/g, (match, label, url) => {
    const href = safeUrl(url.replaceAll('&amp;', '&'));
    return href ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${label}</a>` : match;
  });
  html = html.replace(/(^|[\s(])(https:\/\/[^\s<)]+[^\s<).,!?:;'"])/g, (match, lead, url) => {
    const href = safeUrl(url.replaceAll('&amp;', '&'));
    return href ? `${lead}<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${url}</a>` : match;
  });
  return html.replace(/\*\*([^*\n]{1,300})\*\*/g, '<strong>$1</strong>');
}

const csvCell = value => {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

export function activityCsv(exported) {
  const header = ['conversation_id', 'conversation_title', 'channel', 'state', 'contact_email', 'sent_at', 'role', 'author', 'message', 'temperament', 'confidence', 'feedback', 'actions'];
  const lines = [header.join(',')];
  for (const conversation of exported.conversations || []) {
    for (const message of conversation.messages || []) {
      lines.push([
        conversation.id, conversation.title, conversation.channel, conversation.aiState, conversation.contact?.email || '',
        message.createdAt, message.role, message.authorName || '', message.body, message.temperament || '',
        message.confidence ?? '', message.feedback || '', (message.actions || []).join(' '),
      ].map(csvCell).join(','));
    }
  }
  return lines.join('\r\n') + '\r\n';
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function initActivity({ panel, api, escape, notice, getWorkspace, openConversation, openRevise }) {
  if (!panel) return { open() {}, refresh() {}, selectWorkspace() {}, revised() {} };
  const $ = selector => panel.querySelector(selector);
  const rowsEl = $('#ai-activity-rows');
  const searchInput = $('#ai-activity-search');
  const filterButton = $('#ai-activity-filter');
  const filterCount = $('#ai-activity-filter-count');
  const refreshButton = $('#ai-activity-refresh');
  const moreButton = $('#ai-activity-more');
  const moreMenu = $('#ai-activity-more-menu');
  const emptyEl = $('#ai-activity-empty');
  const conversationEl = $('#ai-activity-conversation');
  const titleEl = $('#ai-activity-title');
  const channelEl = $('#ai-activity-channel');
  const chatEl = $('#ai-activity-chat');
  const detailsEl = $('#ai-activity-details');
  const takeoverButton = $('#ai-activity-takeover');
  const detailMoreButton = $('#ai-activity-detail-more');
  const detailMenu = $('#ai-activity-detail-menu');
  const viewButtons = [...panel.querySelectorAll('[data-activity-view]')];
  const filterDialog = document.querySelector('#ai-activity-filter-dialog');
  const filterForm = document.querySelector('#ai-activity-filter-form');
  const toolDialog = document.querySelector('#ai-activity-tool-dialog');

  let workspaceId = null;
  let filters = { ...defaultRange() };
  let rows = [];
  let facets = { actions: [], channels: [] };
  let hasMore = false;
  let nextOffset = 0;
  let loaded = false;
  let loadingMore = false;
  let listSeq = 0;
  let detailSeq = 0;
  let selectedId = null;
  let detail = null;
  let view = 'chat';
  const openSources = new Set();
  let toolCall = null;
  let toolView = 'arguments';
  let searchTimer = null;

  const sentinel = document.createElement('div');
  sentinel.className = 'ai-activity-sentinel';
  const observer = 'IntersectionObserver' in window
    ? new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) void loadMore(); }, { root: rowsEl, rootMargin: '200px' })
    : null;

  const isOwner = () => getWorkspace()?.role === 'owner';

  function query(extra = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...filters, ...extra })) {
      if (value !== '' && value !== null && value !== undefined) params.set(key, String(value));
    }
    // Send the teammate's local midnights so the range covers their days, not UTC days.
    if (params.has('from')) params.set('from', localMidnight(params.get('from')));
    if (params.has('to')) params.set('to', localMidnight(params.get('to'), 1));
    return params.toString();
  }

  function activeFilterCount() {
    const range = defaultRange();
    return FILTER_KEYS.filter(key => filters[key] && !((key === 'from' || key === 'to') && filters[key] === range[key])).length;
  }

  async function loadList({ keepSelection = true, prefer = null } = {}) {
    const ws = getWorkspace();
    if (!ws) return;
    const seq = ++listSeq;
    const target = ws.id;
    panel.setAttribute('aria-busy', 'true');
    try {
      const result = await api(`/api/workspaces/${target}/ai-agent/activity?${query()}`);
      if (seq !== listSeq || getWorkspace()?.id !== target) return;
      rows = result.conversations;
      hasMore = result.hasMore;
      nextOffset = result.nextOffset;
      if (result.facets) facets = result.facets;
      loaded = true;
      renderFilterOptions();
      renderRows();
      if (prefer && rows.some(row => row.id === prefer)) {
        if (selectedId === prefer && detail) void loadDetail(prefer, { quiet: true });
        else select(prefer);
      } else if (!keepSelection || (selectedId && !rows.some(row => row.id === selectedId) && !detail)) select(rows[0]?.id ?? null);
      else if (!selectedId && rows.length) select(rows[0].id);
      else if (selectedId) void loadDetail(selectedId, { quiet: true });
    } catch (error) {
      if (seq === listSeq && getWorkspace()?.id === target) {
        rowsEl.innerHTML = `<p class="ai-activity-list-empty" role="alert">${escape(error.message)}</p>`;
      }
    } finally {
      if (seq === listSeq) panel.removeAttribute('aria-busy');
    }
  }

  async function loadMore() {
    if (!hasMore || loadingMore || !loaded) return;
    const ws = getWorkspace();
    if (!ws) return;
    const seq = listSeq;
    loadingMore = true;
    try {
      const result = await api(`/api/workspaces/${ws.id}/ai-agent/activity?${query({ offset: nextOffset })}`);
      if (seq !== listSeq || getWorkspace()?.id !== ws.id) return;
      const known = new Set(rows.map(row => row.id));
      rows = rows.concat(result.conversations.filter(row => !known.has(row.id)));
      hasMore = result.hasMore;
      nextOffset = result.nextOffset;
      renderRows();
    } catch (error) {
      notice(error.message);
    } finally {
      loadingMore = false;
    }
  }

  function badge(row) {
    if (row.thumbsDown) return '<span class="badge ai-activity-badge" data-tone="red">Thumbs down</span>';
    if (row.aiState === 'handed_off') return '<span class="badge ai-activity-badge" data-tone="yellow">Handed off</span>';
    if (row.aiState === 'paused') return '<span class="badge ai-activity-badge">Taken over</span>';
    if (row.thumbsUp) return '<span class="badge ai-activity-badge" data-tone="green">Thumbs up</span>';
    return '';
  }

  // Only Negative and Positive are shown; a neutral customer gets no tag.
  function temperamentBadge(temperament) {
    if (!temperament) return '';
    const negative = temperament.label === 'negative';
    const score = `${temperament.score > 0 ? '+' : '−'}${Math.abs(temperament.score)}`;
    return `<span class="badge ai-activity-badge" data-tone="${negative ? 'red' : 'green'}" title="Customer temperament ${score} on a scale of −5 to +5">${negative ? 'Negative' : 'Positive'}</span>`;
  }

  function channelIcon(channel) {
    return channel === 'email' ? ICONS.email : channel === 'phone' ? ICONS.phone : ICONS.chat;
  }

  function renderRows() {
    observer?.unobserve(sentinel);
    if (!rows.length) {
      const filtered = activeFilterCount() || filters.q;
      rowsEl.innerHTML = `<div class="ai-activity-list-empty"><strong>${filtered ? 'No conversations match' : 'No AI conversations yet'}</strong>
        <p>${filtered ? 'Try a wider date range or clear the filters.' : 'Conversations appear here once the AI agent answers a customer in Messenger.'}</p>
        ${filtered ? '<button class="button small" type="button" data-activity-clear>Clear filters</button>' : ''}</div>`;
      return;
    }
    rowsEl.innerHTML = rows.map(row => `
      <div class="ai-activity-row" role="option" id="ai-activity-row-${row.id}" data-activity-row="${row.id}" aria-selected="${row.id === selectedId}" tabindex="${row.id === selectedId ? 0 : -1}">
        <span class="ai-activity-channel" data-channel="${escape(row.channel || 'chat')}" title="${escape(CHANNEL_LABELS[row.channel] || row.channel || 'Messenger')}">${channelIcon(row.channel)}</span>
        <span class="ai-activity-row-main">
          <span class="ai-activity-row-line">
            <strong class="ai-activity-row-title">${escape(row.title)}</strong>
            ${row.replies > 1 ? `<span class="ai-activity-row-count" title="${row.replies} AI replies">+${row.replies - 1}</span>` : ''}
            <time datetime="${escape(row.lastActivityAt)}" title="${escape(fullDate.format(new Date(row.lastActivityAt)))}">${escape(timeAgo(row.lastActivityAt))}</time>
          </span>
          <span class="ai-activity-row-line">
            <span class="ai-activity-row-preview">${escape(row.preview)}</span>
            ${temperamentBadge(row.temperament)}${badge(row)}
          </span>
        </span>
      </div>`).join('');
    if (!rowsEl.querySelector('[tabindex="0"]')) rowsEl.firstElementChild?.setAttribute('tabindex', '0');
    if (hasMore) {
      rowsEl.append(sentinel);
      if (observer) observer.observe(sentinel);
      else sentinel.innerHTML = '<button class="button small" type="button" data-activity-load-more>Load more</button>';
    }
  }

  function renderFilterOptions() {
    const fill = (select, values, label, labels = {}) => {
      const current = filters[select.name] || '';
      const all = [...new Set([...values, ...(current ? [current] : [])])];
      select.innerHTML = `<option value="">${escape(label)}</option>` +
        all.map(value => `<option value="${escape(value)}">${escape(labels[value] || value)}</option>`).join('');
      select.value = current;
    };
    fill(filterForm.elements.channel, facets.channels, 'Any channel', CHANNEL_LABELS);
    fill(filterForm.elements.action, facets.actions, 'Any action');
    for (const key of FILTER_KEYS) {
      const field = filterForm.elements[key];
      if (field && document.activeElement !== field) field.value = filters[key] || '';
    }
    const count = activeFilterCount();
    filterCount.hidden = !count;
    filterCount.textContent = String(count);
    filterButton.setAttribute('aria-label', count ? `Filter conversations, ${count} active` : 'Filter conversations');
  }

  function select(id, { focus = false } = {}) {
    selectedId = id;
    for (const row of rowsEl.querySelectorAll('[data-activity-row]')) {
      const on = Number(row.dataset.activityRow) === id;
      row.setAttribute('aria-selected', String(on));
      row.tabIndex = on ? 0 : -1;
      if (on && focus) row.focus();
    }
    if (!id) {
      detail = null;
      renderDetail();
      return;
    }
    if (detail?.id !== id) {
      detail = null;
      openSources.clear();
      chatEl.innerHTML = '<p class="ai-activity-loading">Loading conversation…</p>';
      emptyEl.hidden = true;
      conversationEl.hidden = false;
      const row = rows.find(item => item.id === id);
      titleEl.textContent = row?.title || '';
      channelEl.innerHTML = channelIcon(row?.channel);
      detailsEl.hidden = true;
      chatEl.hidden = false;
    }
    void loadDetail(id);
  }

  async function loadDetail(id, { quiet = false } = {}) {
    const ws = getWorkspace();
    if (!ws) return;
    const seq = ++detailSeq;
    try {
      const result = await api(`/api/workspaces/${ws.id}/ai-agent/activity/${id}`);
      if (seq !== detailSeq || selectedId !== id || getWorkspace()?.id !== ws.id) return;
      const changed = JSON.stringify(result) !== JSON.stringify(detail);
      detail = result;
      if (changed) renderDetail({ keepScroll: quiet });
    } catch (error) {
      if (seq !== detailSeq || selectedId !== id) return;
      if (quiet) return;
      detail = null;
      chatEl.innerHTML = `<p class="ai-activity-loading" role="alert">${escape(error.message)}</p>`;
    }
  }

  function confidencePill(value) {
    if (!Number.isFinite(value)) return '';
    const level = value < 0.5 ? 'low' : value < 0.75 ? 'mid' : 'high';
    return `<span class="ai-activity-confidence" data-level="${level}" title="Confidence score: how closely the best source matched the question">${ICONS.signal}${value.toFixed(3)}</span>`;
  }

  function toolChip(message, index) {
    const call = message.run.toolCalls[index];
    const state = call.pendingConfirmation ? 'review' : call.ok ? 'ok' : 'error';
    const label = state === 'review' ? 'Waiting for customer review' : state === 'ok' ? 'Succeeded' : 'Failed';
    return `<div class="ai-activity-tool-row">
      <button type="button" class="ai-activity-tool-call" data-tool-call="${message.id}:${index}" aria-label="${escape(call.name)}, ${label}. Show details">
        <span class="ai-activity-tool-icon" data-state="${state}">${ICONS.action}</span>
        <span class="ai-activity-tool-name">${escape(call.name)}</span>
        ${ICONS.chevron}
      </button>
      <time datetime="${escape(message.run.createdAt)}">${escape(timeAgo(message.run.createdAt))}</time>
    </div>`;
  }

  function sourcesBlock(message) {
    const sources = message.run.sources || [];
    if (!sources.length) return '';
    const open = openSources.has(message.id);
    return `<button type="button" class="ai-activity-link" data-activity-sources="${message.id}" aria-expanded="${open}">Sources (${sources.length})</button>
      ${open ? `<ol class="ai-activity-sources">${sources.map(source => {
        const href = source.url && safeUrl(source.url);
        const title = escape(source.title || source.url || 'Untitled source');
        return `<li>${href ? `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer">${title}</a>` : `<span>${title}</span>`}
          ${source.kind === 'qa' ? '<span class="ai-activity-source-kind">Q&amp;A</span>' : ''}
          ${Number.isFinite(source.similarity) ? `<span class="ai-activity-source-score">${source.similarity.toFixed(3)}</span>` : ''}</li>`;
      }).join('')}</ol>` : ''}`;
  }

  function renderMessage(message) {
    if (message.role === 'user') {
      return `<div class="ai-activity-msg" data-role="user"><div class="ai-activity-bubble">${escape(message.body)}</div>
        <div class="ai-activity-meta">${temperamentBadge(message.temperament)}<time datetime="${escape(message.createdAt)}" title="${escape(fullDate.format(new Date(message.createdAt)))}">${escape(timeAgo(message.createdAt))}</time></div></div>`;
    }
    if (message.role === 'teammate') {
      return `<div class="ai-activity-msg" data-role="teammate"><span class="ai-activity-author">${escape(message.authorName)}</span>
        <div class="ai-activity-bubble">${formatReply(message.body, escape)}</div>
        <div class="ai-activity-meta"><time datetime="${escape(message.createdAt)}">${escape(timeAgo(message.createdAt))}</time></div></div>`;
    }
    const run = message.run;
    const feedback = run.feedback === 'down'
      ? `<span class="ai-activity-feedback" data-feedback="down" title="The customer rated this reply thumbs down" role="img" aria-label="Thumbs down from the customer">${ICONS.thumbDown}</span>`
      : run.feedback === 'up'
        ? `<span class="ai-activity-feedback" data-feedback="up" title="The customer rated this reply thumbs up" role="img" aria-label="Thumbs up from the customer">${ICONS.thumbUp}</span>`
        : '';
    const owner = isOwner();
    const matched = run.matchedQa
      ? `<button type="button" class="ai-activity-chip" data-activity-matched="${message.id}" ${owner ? '' : 'disabled'} title="${escape(run.matchedQa.title)}">Matched Q&amp;A</button>` : '';
    const revised = run.revision ? `<span class="ai-activity-chip" data-tone="success" title="Saved as Q&amp;A: ${escape(run.revision.title)}">${ICONS.check}Revised</span>` : '';
    const revise = owner ? `<button type="button" class="ai-activity-revise" data-activity-revise="${message.id}">${run.revision ? 'Edit revision' : 'Revise answer'}</button>` : '';
    const handoff = run.escalated
      ? `<div class="ai-activity-divider" role="separator"><span>${ICONS.handoff}Handed off to a teammate${run.escalationReason ? ` · ${escape(run.escalationReason)}` : ''}</span></div>` : '';
    return `${run.toolCalls.map((call, index) => toolChip(message, index)).join('')}
      <div class="ai-activity-msg" data-role="ai">
        <div class="ai-activity-bubble">${formatReply(message.body, escape)}</div>
        <div class="ai-activity-meta">
          ${confidencePill(run.confidence)}
          <time datetime="${escape(message.createdAt)}" title="${escape(fullDate.format(new Date(message.createdAt)))}">${escape(timeAgo(message.createdAt))}</time>
          ${feedback}${revised}${matched}${revise}${sourcesBlock(message)}
        </div>
      </div>${handoff}`;
  }

  function detailRow(label, value, extra = '') {
    return `<div class="ai-activity-detail-row"><dt>${escape(label)}</dt><dd>${value}${extra}</dd></div>`;
  }

  function renderDetails() {
    const d = detail;
    const contact = d.contact
      ? `<span class="ai-activity-contact">${escape(d.contact.name || d.contact.email || `Contact #${d.contact.id}`)}${d.contact.email && d.contact.name ? `<small>${escape(d.contact.email)}</small>` : ''}</span>`
      : 'Anonymous visitor';
    const contactTools = d.contact?.email
      ? `<button type="button" class="button icon-button ai-activity-mini" data-activity-filter-contact title="Show this customer’s conversations" aria-label="Show this customer’s conversations">${ICONS.filter}</button>` : '';
    detailsEl.innerHTML = `<section class="ai-activity-general" aria-labelledby="ai-activity-general-title">
      <h4 id="ai-activity-general-title">${ICONS.details}General details</h4>
      <dl>
        ${detailRow('Contact', contact, contactTools)}
        ${detailRow('Channel', escape(CHANNEL_LABELS[d.channel] || d.channel || 'Messenger'))}
        ${detailRow('Status', escape(STATE_LABELS[d.aiState] || d.status))}
        ${d.temperament ? detailRow('Temperament', temperamentBadge(d.temperament)) : ''}
        ${d.handoffReason ? detailRow('Handoff reason', escape(d.handoffReason)) : ''}
        ${d.assigneeName || d.teamName ? detailRow('Assigned to', escape([d.assigneeName, d.teamName].filter(Boolean).join(' · '))) : ''}
        ${detailRow('Messages', escape(String(d.messageCount)))}
        ${detailRow('AI replies', escape(String(d.aiReplies)))}
        ${d.createdAt ? detailRow('Created', escape(fullDate.format(new Date(d.createdAt)))) : ''}
        ${detailRow('Last activity', `<time datetime="${escape(d.lastActivityAt)}" title="${escape(fullDate.format(new Date(d.lastActivityAt)))}">${escape(timeAgo(d.lastActivityAt))}</time>`)}
        ${detailRow('Conversation ID', `<span class="ai-activity-mono">${escape(String(d.id))}</span>`,
          `<button type="button" class="button icon-button ai-activity-mini" data-activity-detail="copy" title="Copy conversation ID" aria-label="Copy conversation ID">${ICONS.copy}</button>`)}
      </dl>
    </section>`;
  }

  function renderDetail({ keepScroll = false } = {}) {
    if (!selectedId || !detail) {
      if (!selectedId) {
        emptyEl.hidden = false;
        conversationEl.hidden = true;
        emptyEl.innerHTML = rows.length || !loaded
          ? '<p>Select a conversation to see what the AI agent answered.</p>'
          : '<p>When the AI agent answers customers, you can review every reply here and revise weak ones into Q&amp;A.</p>';
      }
      return;
    }
    emptyEl.hidden = true;
    conversationEl.hidden = false;
    titleEl.textContent = detail.title;
    channelEl.innerHTML = channelIcon(detail.channel);
    channelEl.dataset.channel = detail.channel || 'chat';
    for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.activityView === view));
    chatEl.hidden = view !== 'chat';
    detailsEl.hidden = view !== 'details';
    const atBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight < 40;
    const scrollTop = chatEl.scrollTop;
    chatEl.innerHTML = detail.messages.map(renderMessage).join('') ||
      '<p class="ai-activity-loading">This conversation has no messages to show.</p>';
    if (!keepScroll) chatEl.scrollTop = 0;
    else chatEl.scrollTop = atBottom ? chatEl.scrollHeight : scrollTop;
    renderDetails();
  }

  function setView(next) {
    view = next;
    if (detail) renderDetail({ keepScroll: true });
  }

  function openTool(messageId, index) {
    const message = detail?.messages.find(item => item.id === messageId);
    const call = message?.run?.toolCalls[index];
    if (!call) return;
    toolCall = call;
    toolView = 'arguments';
    toolDialog.querySelector('#ai-activity-tool-title').innerHTML = `<span class="ai-activity-tool-icon" data-state="${call.pendingConfirmation ? 'review' : call.ok ? 'ok' : 'error'}">${ICONS.action}</span>${escape(call.name)}`;
    toolDialog.querySelector('#ai-activity-tool-status').textContent = [
      call.pendingConfirmation ? 'Waiting for the customer to review' : call.ok ? 'Succeeded' : 'Failed',
      Number.isFinite(call.latencyMs) ? `${call.latencyMs} ms` : '',
    ].filter(Boolean).join(' · ');
    renderTool();
    toolDialog.showModal();
  }

  function renderTool() {
    for (const button of toolDialog.querySelectorAll('[data-tool-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.toolView === toolView));
    }
    const code = toolDialog.querySelector('#ai-activity-tool-code');
    if (toolView === 'arguments') {
      const args = toolCall.arguments || {};
      code.textContent = Object.keys(args).length ? JSON.stringify(args, null, 2) : 'No parameters were recorded for this action.';
      return;
    }
    const preview = toolCall.outputPreview || '';
    let pretty = preview;
    try { pretty = JSON.stringify(JSON.parse(preview), null, 2); } catch { /* A cut-off result stays as text. */ }
    code.textContent = pretty || 'No result was recorded for this action.';
  }

  function openReviseFor(messageId, { matched = false } = {}) {
    const index = detail?.messages.findIndex(item => item.id === messageId) ?? -1;
    const message = index >= 0 ? detail.messages[index] : null;
    if (!message?.run) return;
    const question = detail.messages.slice(0, index).findLast(item => item.role === 'user')?.body || '';
    if (matched && message.run.matchedQa) {
      const qa = message.run.matchedQa;
      openRevise({ runId: message.run.id, qaId: qa.id, matched: true, title: qa.title, question: qa.question, answer: message.body, expected: qa.answer });
      return;
    }
    openRevise({ runId: message.run.id, question, answer: message.body, revision: message.run.revision || null });
  }

  function clearFilters() {
    searchInput.value = '';
    applyFilters({ ...Object.fromEntries([...FILTER_KEYS, 'q'].map(key => [key, ''])), ...defaultRange() });
  }

  function applyFilters(next) {
    filters = { ...filters, ...next };
    for (const key of Object.keys(filters)) if (filters[key] === '' || filters[key] === null) delete filters[key];
    renderFilterOptions();
    // Keep the open conversation when it still matches; otherwise open the first match.
    void loadList({ keepSelection: false, prefer: selectedId });
  }

  async function exportList(format) {
    const ws = getWorkspace();
    if (!ws) return;
    try {
      const exported = await api(`/api/workspaces/${ws.id}/ai-agent/activity/export?${query()}`);
      if (getWorkspace()?.id !== ws.id) return;
      const stamp = new Date().toISOString().slice(0, 10);
      if (format === 'csv') download(`ai-conversations-${stamp}.csv`, activityCsv(exported), 'text/csv;charset=utf-8');
      else download(`ai-conversations-${stamp}.json`, JSON.stringify(exported, null, 2), 'application/json');
      notice(`Exported ${exported.conversations.length} conversation${exported.conversations.length === 1 ? '' : 's'}`);
    } catch (error) {
      notice(error.message);
    }
  }

  function closeMenus(except = null) {
    for (const [button, menu] of [[moreButton, moreMenu], [detailMoreButton, detailMenu]]) {
      if (menu === except) continue;
      menu.hidden = true;
      button.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleMenu(button, menu) {
    const open = menu.hidden;
    closeMenus(menu);
    menu.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('[role="menuitem"]')?.focus();
  }

  async function detailAction(action) {
    if (!detail) return;
    if (action === 'inbox') openConversation?.(detail.id);
    if (action === 'copy') {
      try {
        await navigator.clipboard.writeText(String(detail.id));
        notice('Conversation ID copied');
      } catch {
        notice(`Conversation ID: ${detail.id}`);
      }
    }
    if (action === 'export') download(`ai-conversation-${detail.id}.json`, JSON.stringify(detail, null, 2), 'application/json');
  }

  // Events
  rowsEl.addEventListener('click', event => {
    if (event.target.closest('[data-activity-load-more]')) { void loadMore(); return; }
    if (event.target.closest('[data-activity-clear]')) { clearFilters(); return; }
    const row = event.target.closest('[data-activity-row]');
    if (row) select(Number(row.dataset.activityRow));
  });
  rowsEl.addEventListener('keydown', event => {
    const row = event.target.closest('[data-activity-row]');
    if (!row) return;
    const all = [...rowsEl.querySelectorAll('[data-activity-row]')];
    const index = all.indexOf(row);
    let next = null;
    if (event.key === 'ArrowDown') next = all[index + 1];
    else if (event.key === 'ArrowUp') next = all[index - 1];
    else if (event.key === 'Home') next = all[0];
    else if (event.key === 'End') next = all.at(-1);
    else if (event.key === 'Enter' || event.key === ' ') next = row;
    if (!next) return;
    event.preventDefault();
    select(Number(next.dataset.activityRow), { focus: true });
  });
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applyFilters({ q: searchInput.value.trim() }), 250);
  });
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'Escape' && searchInput.value) {
      searchInput.value = '';
      applyFilters({ q: '' });
    }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== '/' || panel.hidden || panel.closest('[hidden]') || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target.closest?.('input, textarea, select, [contenteditable="true"], dialog')) return;
    event.preventDefault();
    searchInput.focus();
  });
  refreshButton.addEventListener('click', () => { void loadList(); });
  filterButton.addEventListener('click', () => {
    renderFilterOptions();
    filterDialog.showModal();
  });
  filterForm.addEventListener('change', event => {
    const field = event.target;
    if (!field.name || field.type === 'search' || field.name === 'conversation') return;
    applyFilters({ [field.name]: field.value });
  });
  let textTimer = null;
  filterForm.addEventListener('input', event => {
    const field = event.target;
    if (field.name !== 'email' && field.name !== 'conversation') return;
    clearTimeout(textTimer);
    textTimer = setTimeout(() => {
      const value = field.value.trim().replace(/^#/, '');
      if (field.name === 'conversation' && value && !/^\d{1,15}$/.test(value)) return;
      applyFilters({ [field.name]: value });
    }, 350);
  });
  filterForm.addEventListener('submit', event => event.preventDefault());
  filterDialog.querySelector('[data-activity-clear]').addEventListener('click', clearFilters);
  filterDialog.querySelector('[data-activity-filter-close]').addEventListener('click', () => filterDialog.close());
  moreButton.addEventListener('click', () => toggleMenu(moreButton, moreMenu));
  detailMoreButton.addEventListener('click', () => toggleMenu(detailMoreButton, detailMenu));
  moreMenu.addEventListener('click', event => {
    const item = event.target.closest('[data-activity-export]');
    if (!item) return;
    closeMenus();
    void exportList(item.dataset.activityExport);
  });
  panel.addEventListener('click', event => {
    const item = event.target.closest('[data-activity-detail]');
    if (item) {
      closeMenus();
      void detailAction(item.dataset.activityDetail);
    }
  });
  document.addEventListener('click', event => {
    if (!event.target.closest?.('.ai-activity-menu-wrap')) closeMenus();
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (!moreMenu.hidden || !detailMenu.hidden)) {
      const button = !moreMenu.hidden ? moreButton : detailMoreButton;
      closeMenus();
      button.focus();
    }
  });
  takeoverButton.addEventListener('click', () => { if (detail) openConversation?.(detail.id); });
  for (const button of viewButtons) button.addEventListener('click', () => setView(button.dataset.activityView));
  chatEl.addEventListener('click', event => {
    const tool = event.target.closest('[data-tool-call]');
    if (tool) {
      const [messageId, index] = tool.dataset.toolCall.split(':').map(Number);
      openTool(messageId, index);
      return;
    }
    const revise = event.target.closest('[data-activity-revise]');
    if (revise) { openReviseFor(Number(revise.dataset.activityRevise)); return; }
    const matched = event.target.closest('[data-activity-matched]');
    if (matched) { openReviseFor(Number(matched.dataset.activityMatched), { matched: true }); return; }
    const sources = event.target.closest('[data-activity-sources]');
    if (sources) {
      const id = Number(sources.dataset.activitySources);
      if (openSources.has(id)) openSources.delete(id);
      else openSources.add(id);
      renderDetail({ keepScroll: true });
    }
  });
  detailsEl.addEventListener('click', event => {
    if (event.target.closest('[data-activity-filter-contact]') && detail?.contact?.email) {
      view = 'chat';
      applyFilters({ email: detail.contact.email });
    }
  });
  toolDialog.addEventListener('click', event => {
    const button = event.target.closest('[data-tool-view]');
    if (!button || !toolCall) return;
    toolView = button.dataset.toolView;
    renderTool();
  });

  return {
    open() {
      const ws = getWorkspace();
      if (!ws) return;
      if (workspaceId !== ws.id || !loaded) {
        workspaceId = ws.id;
        void loadList({ keepSelection: false });
      } else {
        void loadList();
      }
    },
    refresh() {
      if (loaded && !panel.hidden) void loadList();
    },
    revised() {
      if (selectedId) void loadDetail(selectedId, { quiet: true });
    },
    selectWorkspace() {
      listSeq++;
      detailSeq++;
      workspaceId = null;
      loaded = false;
      rows = [];
      facets = { actions: [], channels: [] };
      filters = { ...defaultRange() };
      selectedId = null;
      detail = null;
      view = 'chat';
      searchInput.value = '';
      rowsEl.replaceChildren();
      renderDetail();
      if (filterDialog.open) filterDialog.close();
      if (toolDialog.open) toolDialog.close();
    },
  };
}
