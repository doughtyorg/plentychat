import { initWorkspaces } from './workspaces.js';
import { initWorkspaceSettings, showSettingsEditor } from './workspace-settings.js';
import { initHistoricalImport } from './historical-import.js';
import { initIntercomImport } from './intercom-import.js';
import { initCustomObjects } from './custom-objects.js';
import { initWorkspaceWebhooks } from './workspace-webhooks.js';
import { initDataConnectors } from './data-connectors.js';
import { initChannelRelays, relayLabels, renderRelayComposer } from './channel-relays.js';
import { initMetaChannels } from './meta-channels.js';
import { initRelayVoiceNotes, relayVoiceBody } from './relay-voice-notes.js';
import { initDemoOAuth } from './demo-oauth.js';
import { initClaudeConnector } from './claude-connector.js';
import { initWorkspaceScim } from './workspace-scim.js';
import { initAccountTotp } from './account-totp.js';
import { initAccountSettings } from './account-settings.js';
import { initUserAvatar } from './user-avatar.js';
import { initWorkspaceSaml } from './workspace-saml.js';
import { initDeploymentLocation } from './deployment-location.js';
import { initMessengerBrands } from './messenger-brands.js';
import { initMessengerHome } from './messenger-home.js';
import { initMessengerAppsSettings } from './messenger-apps-settings.js';
import { renderInboxScheduling } from './inbox-scheduling.js';
import { initInboxOrders } from './inbox-orders.js';
import { initInboxCrm, renderInboxCrm } from './inbox-crm.js';
import { initArticleApiSettings } from './article-api-settings.js';
import { initMessengerLanguageSettings } from './messenger-language-settings.js';
import { initWorkspaceSecurity } from './workspace-security.js';
import { initWorkspaceBilling } from './workspace-billing.js';
import { initMobileOnboarding } from './mobile-onboarding.js';
import { initReportArchive } from './report-archive.js';
import { initSmsPreferences } from './sms-preferences.js';
import { initMobileNotification } from './mobile-notification.js';
import { initWorkspaceTeammates } from './workspace-teammates.js';
import { initMessengerAgentProfile } from './messenger-agent-profile.js';
import { initSavedReplies } from './saved-replies.js';
import { initContacts } from './contacts.js';
import { initContactDirectory } from './contact-directory.js';
import { initEvents } from './events.js';
import { initSequences } from './sequences.js';
import { initWorkflows } from './workflows.js';
import { initAiAgent } from './ai-agents.js';
import { initReviseAnswer } from './ai-revise.js';
import { initOutbound } from './outbound.js';
import { initEngagement } from './engagement.js';
import { initSiteGuides } from './site-guides-admin.js';
import { initReports } from './reports.js';
import { initWorkforce } from './workforce.js';
import { initKnowledge } from './knowledge.js';
import { articleCardContent } from './article-content.js';
import { messageParts } from './message-links.js';
import { initInboxLayout } from './inbox-layout.js';
import { compareInboxRows, inboxPriorities, noteReactions, teamMention } from './inbox-queue.js';
import { inboxConversationAt, inboxRoute } from './inbox-location.js';
import { replyLength } from './reply-limits.js';
import { inboxText, initInboxLanguage } from './inbox-language.js';
import { initInboxTable } from './inbox-table.js';
import { initInboxPresence } from './inbox-presence.js';
import { initInboxPreferences } from './inbox-preferences.js';
import { initInboxViews } from './inbox-views.js';
import { initInboxTeams } from './inbox-teams.js';
import { initInboxNotifications } from './inbox-notifications.js';
import { initInboxStart } from './inbox-start.js';
import { initEmailSetup } from './email-channel-settings.js';
import { initEmailSideConversations } from './email-side-conversations.js';
import { initConversationFields } from './conversation-fields.js';
import { initConversationMerge } from './conversation-merge.js';
import { initOfficeHours } from './office-hours.js';
import { initCopyButtons } from './copy-buttons.js';
import { initSetupGuide } from './setup-guide.js';
import { initSlaSettings, slaPanel, updateSlaDeadlines } from './sla.js';
import { initTickets } from './tickets.js';
import { initChatReplyUndo } from './chat-reply-undo.js';
import { initReplySuggestions } from './reply-suggestions.js';
import { initLauncherVisibility } from './launcher-visibility.js';
import { initMessengerCall } from './messenger-call.js';
import { initCallOperations } from './call-operations.js';
import { initCallRecordingsDesk } from './call-recordings-desk.js';
import { initCallSupervisor } from './call-supervision.js';
import { initBrowserPhoneDesk } from './browser-phone-desk.js';

const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const inboxCall = initMessengerCall($('#inbox-call'), $('#thread-call'), {
  teammates() {
    const team = state.teams.find(team => team.id === state.thread?.teamId);
    return state.members.filter(teammate => teammate.id !== state.user?.id && teammate.seat === 'full' &&
      (!team || team.members.includes(teammate.id)));
  },
  openInvitation(call) { callSupervisor?.open(state.workspace.id, call, true); },
});
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const initials = name => String(name || '?').trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] || '').join('').toUpperCase() || '?';
const icon = name => `<span class="icon i-${name}" aria-hidden="true"></span>`;
const avatar = (name, tone, url) => {
  const label = initials(name);
  return url
    ? `<span class="avatar ${tone} has-avatar-img" data-initials="${escape(label)}" aria-hidden="true"><img class="avatar-img" src="${escape(url)}" alt=""></span>`
    : `<span class="avatar ${tone}" aria-hidden="true">${escape(label)}</span>`;
};
function setAvatarElement(el, name, className, url) {
  const label = initials(name);
  el.className = url ? `${className} has-avatar-img` : className;
  el.dataset.initials = label;
  if (url) {
    const existing = el.querySelector(':scope > img.avatar-img');
    if (existing && existing.getAttribute('src') === url) return;
    const img = document.createElement('img');
    img.className = 'avatar-img';
    img.alt = '';
    img.src = url;
    el.replaceChildren(img);
  } else {
    el.replaceChildren(document.createTextNode(label));
  }
}
document.addEventListener('error', event => {
  const img = event.target;
  if (!(img instanceof HTMLImageElement)) return;
  if (img.classList.contains('attachment-thumb')) {
    img.closest('.attachment-image-trigger')?.setAttribute('data-image-error', 'true');
    return;
  }
  if (!img.classList.contains('avatar-img')) return;
  const wrap = img.parentElement;
  if (!wrap) return;
  wrap.classList.remove('has-avatar-img');
  wrap.replaceChildren(document.createTextNode(wrap.dataset.initials || '?'));
}, true);
const inlineImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
function imageAttachmentItem(src, downloadSrc, filename, caption = '') {
  const label = caption || filename;
  return `<li class="chat-file-image"><button type="button" class="attachment-image-trigger" data-open-image="${escape(src)}" data-image-download="${escape(downloadSrc)}" data-image-name="${escape(filename)}" data-image-caption="${escape(caption)}" aria-label="View ${escape(filename)}" title="${escape(filename)}"><img class="attachment-thumb" src="${escape(src)}" alt="${escape(label)}" loading="lazy" decoding="async"><span class="attachment-image-fallback" aria-hidden="true">${escape(filename)}</span></button>${caption ? `<p class="attachment-image-caption">${escape(caption)}</p>` : ''}</li>`;
}
const tone = record => `tone-${Number(record.color)}`;
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const statuses = { open: 'Open', waiting: 'Waiting', resolved: 'Closed' };
const queues = { all: 'All conversations', mine: 'Assigned to me', unassigned: 'Unassigned', mentions: 'Mentions', following: 'Following', email: 'Email', ai: 'AI handoffs' };
const queueIcons = { all: 'inbox', mine: 'user', unassigned: 'unassigned', mentions: 'chat', following: 'check', email: 'mail', ai: 'am-bolt' };
const statusIndependent = new Set(['mentions', 'following']);
const emailSetupPath = '/desk/email-setup';
const settingsPath = '/desk/settings';
const deskViewPaths = { 'email-setup': emailSetupPath, settings: settingsPath };
const deskViewLabels = { inbox: 'Inbox', tickets: 'Tickets', contacts: 'Contacts', events: 'Events', sequences: 'Sequences', workflows: 'Workflows', 'ai-agent': 'AI Agent',
  outbound: 'Outbound', engagement: 'Interactive content', 'site-guides': 'Tours and tooltips', 'get-started': 'Get started', reports: 'Reports', workforce: 'Workforce', knowledge: 'Knowledge',
  team: 'Team', 'saved-replies': 'Saved replies', settings: 'Settings', 'email-setup': 'Email setup', 'office-hours': 'Office hours' };
const compactInbox = matchMedia('(max-width: 879px)');
const overlayDetails = matchMedia('(max-width: 560px)');
// Between a single column and these widths, the conversation gets the room: the Details panel, then the Inboxes column,
// start hidden, each a click away.
const tightDetails = matchMedia('(max-width: 1099px)');
const tightQueues = matchMedia('(min-width: 880px) and (max-width: 1279px)');
const rail = $('.rail');
let pointerOverRail = false;

const state = { workspace: null, user: null, members: [], teams: [], view: 'inbox', tab: 'open', filter: 'all', sort: 'newest', details: null, selected: null, conversations: [], counts: null, hasMore: false, total: 0, listKey: '', search: null, thread: null, ready: false };
const relayVoiceNotes = initRelayVoiceNotes(thread => {
  cacheThread(thread);
  if (state.thread?.id !== thread.id) return;
  state.thread = thread;
  threadFresh = true;
  showThread();
  refresh();
});
const inboxSearchForm = $('#inbox-search-filters');
const workspaceSecurity = initWorkspaceSecurity({ api, escape, notice: notify });
// The Local orders card is hidden from the Details panel: Intercom shows orders from a connected store, not hand-typed ones.
// Orders, the API and the dialog are kept, so rendering renderInboxOrders(thread, escape) again brings the card back.
const inboxOrders = initInboxOrders({ api, escape, notify,
  selection: () => ({ workspace: state.workspace?.id, thread: state.thread }),
  update: localOrders => { state.thread = { ...state.thread, localOrders }; cacheThread(state.thread); showThread(); },
  openAudit: () => workspaceSecurity.open('audit') });
const inboxCrm = initInboxCrm({ api, notify, selection: () => ({ workspace: state.workspace?.id, thread: state.thread }),
  update: crm => { state.thread = { ...state.thread, crm }; cacheThread(state.thread); showThread(); } });
const workspaceBilling = initWorkspaceBilling({ api, workspace: () => state.workspace, notice: notify });
const mobileOnboarding = initMobileOnboarding({ api, workspace: () => state.workspace });
const reportArchive = initReportArchive({ api, workspace: () => state.workspace });
const smsPreferences = initSmsPreferences({ api, workspace: () => state.workspace });
const mobileNotification = initMobileNotification({ api, workspace: () => state.workspace });
const teammateAccess = initWorkspaceTeammates({ api, escape, notify, refresh });
const messengerBrands = initMessengerBrands({
  api, workspace: () => state.workspace, notice: notify,
  onWorkspaceLogo: (id, url) => workspaceControls.updateLogo(id, url),
});
const messengerHome = initMessengerHome({ api, workspace: () => state.workspace, notice: notify });
const messengerApps = initMessengerAppsSettings({ api, escape, workspace: () => state.workspace, notice: notify });
const articleApiSettings = initArticleApiSettings({ api, workspace: () => state.workspace, notice: notify });
const messengerLanguages = initMessengerLanguageSettings({ api, workspace: () => state.workspace, notice: notify });
const customObjects = initCustomObjects({ api, escape, workspace: () => state.workspace, refresh: () => { invalidateThreadCache(); return refresh({ includeThread: true }); } });
const workspaceWebhooks = initWorkspaceWebhooks({ api, escape, workspace: () => state.workspace });
const dataConnectors = initDataConnectors({ api, workspace: () => state.workspace });
const channelRelays = initChannelRelays({ api, workspace: () => state.workspace, async onLaunched(id) {
  const target = state.workspace;
  const { data: thread, headers } = await api(inboxPath() + '/' + id, 'GET', undefined, 'json', { withHeaders: true });
  if (state.workspace === target) showNewInboxConversation(thread, { hasCall: headers.get('x-bettercom-call') === '1' });
} });
const metaChannels = initMetaChannels({ api, workspace: () => state.workspace, notice: notify });
const demoOAuth = initDemoOAuth({ api, workspace: () => state.workspace });
const claudeConnector = initClaudeConnector({ api, escape, workspace: () => state.workspace, notice: notify });
const workspaceScim = initWorkspaceScim({ api, workspace: () => state.workspace });
const accountTotp = initAccountTotp({ api });
const accountSettings = initAccountSettings({ api, notice: notify, onChange(account) {
  if (state.user) state.user.email = account.email;
  $('#account-email').textContent = account.email || `@${account.username}`;
} });
const userAvatar = initUserAvatar({
  api,
  getWorkspace: () => state.workspace,
  getUser: () => state.user,
  notice: notify,
  onChanged(userId, info) {
    const url = info?.avatarUrl || undefined;
    if (state.user && state.user.id === userId) {
      state.user = { ...state.user, avatarUrl: url };
      if (state.workspace) state.workspace = { ...state.workspace, userAvatarUrl: url };
      setAvatarElement($('#account-avatar'), state.user.name, 'avatar agent-avatar', url);
    }
    state.members = state.members.map(member => member.id === userId ? { ...member, avatarUrl: url } : member);
    if (state.workspace?.seat === 'limited') return;
    invalidateThreadCache();
    showTeamQueues();
    showTeam();
    inboxTeamManager.render(state.workspace, state.teams, state.members.filter(member => member.seat !== 'limited'));
    showList();
    void refresh({ includeThread: true });
  },
});
const workspaceSaml = initWorkspaceSaml({ api, workspace: () => state.workspace });
const deployment = initDeploymentLocation({ api, workspace: () => state.workspace });
const intercomImport = initIntercomImport({ api, escape, getWorkspace: () => state.workspace, onDone: refresh, notice: notify });
const settingsDestination = { updateUrl: false };
const settingsEmailPath = `${emailSetupPath}?from=settings`;
const workspaceSettings = initWorkspaceSettings({ path: settingsPath, emailPath: settingsEmailPath, escape,
  workspace: () => state.workspace, restore: restoreDeskLocation, actions: {
  '#edit-office-hours': () => setView('office-hours', settingsDestination),
  'setup-guide': () => setView('get-started'),
  '#widget-setup': openMessengerSetup,
  'team-members'() { setView('team', settingsDestination); inboxTeamManager.showTab('members'); },
  'team-inboxes'() { setView('team', settingsDestination); inboxTeamManager.showTab('inboxes'); },
  'ticket-types'() { setView('tickets', settingsDestination); $('#ticket-types-section').open = true; $('#ticket-types-section summary').focus(); },
  'inbox-preferences'() { setView('inbox', settingsDestination); setPane('list'); if (!queuesOpen()) setQueuesOpen(true); $('#inbox-preferences').open = true; $('#inbox-preferences summary').focus(); },
  calls() {
    $('#open-call-operations').click();
    $('#call-request-settings').open = true;
    $('#browser-line-settings').open = true;
  },
  email: () => setView('email-setup', { params: { from: 'settings' } }),
  'people-attributes': () => customerProfiles.openAttributes(),
  'help-centers'() { setView('knowledge', settingsDestination); $('[data-kb-tab="centers"]').click(); },
  'knowledge-sources': ({ isCurrent }) => knowledgeView.openSettings('knowledge-sources', isCurrent),
  '#kb-open-dynamic-content': ({ isCurrent }) => knowledgeView.openSettings('#kb-open-dynamic-content', isCurrent),
  'security-review': () => workspaceSecurity.open('review'), 'security-policy': ({ securityField }) => workspaceSecurity.open('policy', securityField),
  'security-redaction': () => workspaceSecurity.open('redaction'), 'security-audience': () => workspaceSecurity.open('audience'),
  'security-attachments': () => workspaceSecurity.open('attachments'), 'security-chat-uploads': () => workspaceSecurity.open('chat-uploads'),
  'security-audit': () => workspaceSecurity.open('audit'),
  brands: messengerBrands.open, closeBrands: messengerBrands.close,
  'messenger-home': messengerHome.open, 'articles-api': articleApiSettings.open,
  'messenger-languages': messengerLanguages.open, 'custom-objects': customObjects.openSettings, webhooks: workspaceWebhooks.open,
  'messenger-apps': messengerApps.open, relays: () => channelRelays.open(), 'meta-channels': metaChannels.open, 'data-connectors': dataConnectors.open,
  'claude-connector': claudeConnector.open, 'demo-oauth': demoOAuth.open, billing: workspaceBilling.open, scim: workspaceScim.open, saml: workspaceSaml.open,
  'mobile-onboarding': mobileOnboarding.open, 'report-archive': reportArchive.open, sms: smsPreferences.open,
  'mobile-push': mobileNotification.open, deployment: deployment.open, 'intercom-import': intercomImport.open,
} });
const messengerAgentProfile = initMessengerAgentProfile({ api, getWorkspace: () => state.workspace, notice: notify });
const historicalImport=initHistoricalImport({api,getWorkspace:()=>state.workspace,onDone:refresh});
let conversationTagCatalog = [];
let slaPolicies = [];
const drafts = new Map();
const articleDrafts = new Map();
const replyTargets = new Map();
const replyRequests = new Map();
const rendered = new WeakMap();
const readRequests = new Set();
const recentReadAcks = new Map();
const reactionRequests = new Set();
const threadCache = new Map();
const threadCallFlags = new Map();
const threadCacheLimit = 50;
const inboxPageSize = 100;
let scope = 0;
let inboxGeneration = 0;
let threadFresh = false;
let stream;
let currentTab = null;
let streamDisconnected = false;
let mode = 'reply';
let noticeTimer;
let refreshing = false;
let activeRefreshToken = 0;
let refreshAgain = false;
let refreshAgainOptions = {};
let scheduledRefreshOptions = {};
let listController = null;
let listRequestSeq = 0;
let loadMoreController = null;
let loadingMore = false;
let pendingLoadMoreFocusId = null;
let inboxRefreshTimer = null;
let threadController = null;
let loadingThreadId = null;
let threadRequestSeq = 0;
let threadError = null;
let prefetchTimer = null;
let prefetchController = null;
let prefetchPromise = null;
let prefetchId = null;
let sending = false;
let changing = false;
let eventRefresh;
let searchTimer;

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function invalidateThreadCache(ids) {
  if (ids) {
    for (const id of ids) {
      threadCache.delete(id);
      if (id === state.selected) threadFresh = false;
      if (id === prefetchId) {
        clearTimeout(prefetchTimer);
        prefetchController?.abort();
        prefetchController = null;
        prefetchPromise = null;
        prefetchId = null;
      }
    }
    return;
  }
  inboxGeneration++;
  threadFresh = false;
  clearTimeout(prefetchTimer);
  prefetchController?.abort();
  prefetchController = null;
  prefetchPromise = null;
  prefetchId = null;
}

function cacheThread(thread, hasCall) {
  if (!thread) return;
  threadCache.delete(thread.id);
  threadCache.set(thread.id, { thread, cachedAt: Date.now(), gen: inboxGeneration });
  while (threadCache.size > threadCacheLimit) threadCache.delete(threadCache.keys().next().value);
  if (hasCall !== undefined) {
    if (hasCall) threadCallFlags.set(thread.id, Date.now());
    else threadCallFlags.delete(thread.id);
  }
  const row = state.conversations.find(item => item.id === thread.id);
  if (row) {
    row.status = thread.status;
    row.subject = thread.subject;
    row.assignee = thread.assignee;
    row.teamId = thread.teamId;
    row.priority = thread.priority;
    row.snoozedUntil = thread.snoozedUntil;
    row.updatedAt = thread.updatedAt;
    row.unread = thread.unread;
    row.mentionCount = thread.mentionCount;
    row.mentioned = thread.mentioned;
    row.following = thread.following;
    row.followNotifications = thread.followNotifications;
    if (thread.preview !== undefined) row.preview = thread.preview;
  }
}

function inboxListKey() {
  const query = inboxSearchParams().toString();
  return `${state.filter}|${state.tab}|${state.sort}|${query}`;
}

function markup(element, template) {
  if (rendered.get(element) === template) return false;
  rendered.set(element, template);
  element.innerHTML = template;
  return true;
}

async function api(path, method = 'GET', data, format = 'json', options = {}) {
  const binary = data instanceof Blob;
  const headers = { ...(data && { 'Content-Type': binary ? 'application/octet-stream' : 'application/json' }), ...options.headers };
  if (state.user && (path.startsWith('/api/workspaces') || path.startsWith('/api/account/') || path === '/api/logout')) headers['X-Desk-User'] = state.user.id;
  const response = await fetch(path, {
    method, headers, ...(data && { body: binary ? data : JSON.stringify(data) }),
    ...(options.signal && { signal: options.signal }),
  });
  let result;
  const contentType = response.headers.get('content-type') || '';
  if (response.ok && format === 'text') {
    result = await response.text();
  } else if (contentType.includes('application/json')) {
    try { result = await response.json(); }
    catch (error) {
      if (error?.name === 'AbortError' || options.signal?.aborted) throw error;
      if (response.ok) throw Object.assign(new Error('Received an invalid server response.'), { status: response.status, transient: true });
      result = { error: `Request failed (${response.status}).` };
    }
  } else {
    let text;
    try { text = (await response.text()).trim(); }
    catch (error) {
      if (error?.name === 'AbortError' || options.signal?.aborted) throw error;
      throw Object.assign(new Error(response.ok ? 'Received an invalid server response.' : `Server temporarily unavailable (${response.status}).`), {
        status: response.status, transient: response.ok || (response.status >= 502 && response.status <= 504),
      });
    }
    if (!response.ok) {
      const message = text && !text.startsWith('<') && text.length <= 180 ? text
        : response.status === 503 ? 'PlentyChat is reconnecting. Please wait a moment.'
        : `Server temporarily unavailable (${response.status}).`;
      throw Object.assign(new Error(message), { status: response.status, transient: response.status >= 502 && response.status <= 504 });
    }
    try { result = JSON.parse(text); }
    catch { throw Object.assign(new Error('Received an unexpected server response.'), { status: response.status, transient: true }); }
  }
  if (!response.ok) {
    throw Object.assign(new Error(result?.error || `Request failed (${response.status}).`), {
      status: response.status, code: result?.code,
      transient: response.status >= 502 && response.status <= 504,
    });
  }
  return options.withHeaders ? { data: result, headers: response.headers } : result;
}

const inboxPath = () => `/api/workspaces/${state.workspace.id}/inbox`;

function notify(text) {
  const notice = $('#notice');
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, 3500);
}

function elapsed(timestamp) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(timestamp)) / 60000));
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return minutes < 10080 ? `${Math.floor(minutes / 1440)}d` : date.format(new Date(timestamp));
}

// AI agent chats appear in the Inbox only once handed to the team; until then they live in AI agent > Activity.
const ownedByAi = record => record.aiState === 'active' || record.aiState === 'resolved_by_ai';

function inQueue(record, queue) {
  if (queue === 'mentions') return Boolean(record.mentioned);
  if (queue === 'following') return Boolean(record.following);
  if (ownedByAi(record)) return false;
  if (queue === 'all') return true;
  if (queue === 'mine') return record.assignee === state.user?.id;
  if (queue === 'unassigned') return record.assignee === null && record.teamId === null;
  if (queue === 'email') return record.channel === 'email';
  if (queue === 'ai') return Boolean(record.aiState);
  if (queue.startsWith('team:')) return record.teamId === Number(queue.slice(5));
  return record.assignee === Number(queue);
}

const queueTitle = queue => (queues[queue] && inboxText(queues[queue])) ||
  (queue.startsWith('team:') ? state.teams.find(team => team.id === Number(queue.slice(5)))?.name
    : state.members.find(member => member.id === Number(queue))?.name) || 'Inbox';

function showTeamQueues() {
  $('#shared-inboxes').hidden = !state.teams.length;
  markup($('#shared-inbox-queues'), state.teams.map(team => `
    <button class="queue-link" type="button" data-filter="team:${team.id}" aria-pressed="false" title="${escape(team.name)}">
      ${icon('people')}<span>${escape(team.name)}</span><span class="queue-count"></span>
    </button>`).join(''));
  const teammates = state.members.filter(member => member.id !== state.user?.id);
  $('#team-queues').hidden = !teammates.length;
  const list = $('#teammate-queues');
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.filter;
  const changed = markup(list, teammates.map((member, index) => `
    <button class="queue-link teammate-queue" type="button" data-filter="${member.id}" aria-pressed="false" title="${escape(member.name)}">
      ${avatar(member.name, `tone-${index % 6}`, member.avatarUrl)}<span>${escape(member.name)}</span><span class="queue-count"></span>
    </button>`).join(''));
  if (changed && focused) list.querySelector(`[data-filter="${Number(focused)}"]`)?.focus({ preventScroll: true });
  inboxPreferences.renderQueues(teammates, state.teams);
}

function inboxSearchParams() {
  const params = new URLSearchParams();
  const query = $('#search').value.trim();
  if (query) params.set('q', query);
  for (const [key, value] of new FormData(inboxSearchForm)) if (value) params.set(key, value);
  for (const [key, value] of Object.entries(conversationFields.filterParams())) params.set(key, value);
  return params;
}

function resetInboxSearch(keepSavedView = false) {
  clearTimeout(searchTimer);
  $('#search').value = '';
  inboxSearchForm.reset();
  conversationFields.restoreFilter();
  if (!keepSavedView) inboxSavedViews.clearSelection();
  $('#inbox-filters').open = false;
  state.search = null;
}

const inboxPresence = initInboxPresence({
  api, escape, initials,
  memberAvatar: id => state.members.find(member => member.id === id)?.avatarUrl,
  context() {
    const visible = state.view === 'inbox' && !document.hidden && (!compactInbox.matches || document.body.dataset.pane === 'thread');
    const conversation = state.thread?.id ?? (loadingThreadId !== null && loadingThreadId === state.selected ? state.selected : null);
    return { path: state.workspace && inboxPath(), conversation: visible ? conversation : null };
  },
  onUpdate() {
    $('#thread-presence').innerHTML = inboxPresence.badge(state.selected, state.user?.id);
    if (state.view === 'inbox') showList();
  },
});

const replyWindow = $('#messenger-reply-window');
const replyWindowForm = $('#messenger-reply-window-form');
const replyWindowError = $('#messenger-reply-window-error');
async function updateReplyWindow(data) {
  if (!state.workspace) return;
  const currentScope = scope;
  const submit = replyWindowForm.querySelector('[type="submit"]');
  submit.disabled = true;
  replyWindowError.hidden = true;
  try {
    const path = `/api/workspaces/${state.workspace.id}/messenger/reply-window`;
    const settings = await api(path, data ? 'PATCH' : 'GET', data);
    if (currentScope !== scope || !replyWindow.open) return;
    for (const field of ['visitors', 'users']) replyWindowForm.elements[field].value = settings[field] ?? '';
    if (data) {
      if (replyWindow.matches(':modal')) replyWindow.close();
      notify('Saved reply limits for closed chats.');
    }
  } catch (error) {
    if (currentScope === scope && replyWindow.open) {
      replyWindowError.textContent = error.message;
      replyWindowError.hidden = false;
    }
  } finally {
    if (currentScope === scope) submit.disabled = false;
  }
}
$('#open-messenger-reply-window').addEventListener('click', () => {
  replyWindowForm.reset();
  showSettingsEditor(replyWindow);
  updateReplyWindow();
});
replyWindowForm.addEventListener('submit', event => {
  event.preventDefault();
  const data = Object.fromEntries([...new FormData(replyWindowForm)]
    .map(([field, value]) => [field, value === '' ? null : Number(value)]));
  updateReplyWindow(data);
});

const inboxPreferences = initInboxPreferences({
  queues, escape,
  onQueuesChanged() { showTeamQueues(); showList(); },
});
const inboxTeamManager = initInboxTeams({
  api, escape, notice: notify, refresh, openQueue,
  openWorkloadQueue(filter) { setTab('open'); openQueue(filter); },
});
const conversationFields = initConversationFields({ api, escape, markup, notice: notify, refresh: () => { invalidateThreadCache(); return refresh({ includeThread: true }); } });
const conversationMerge = initConversationMerge({ api, path: id => inboxPath() + '/' + id, refresh: () => { invalidateThreadCache(); return refresh({ includeThread: true }); }, notice: notify });
const desktopNotifications = initInboxNotifications({
  api,
  openConversation(id) {
    const wasInbox = state.view === 'inbox';
    const record = state.conversations.find(conversation => conversation.id === id);
    resetInboxSearch();
    changeFilter('all');
    if (record) setTab(record.status);
    openConversation(id);
    if (wasInbox && state.listKey !== inboxListKey()) void refresh({ resetPage: true });
  },
  isReading: id => document.hasFocus() && !document.hidden && state.view === 'inbox' && state.thread?.id === id
    && (!compactInbox.matches || document.body.dataset.pane === 'thread'),
});
const inboxSavedViews = initInboxViews({ api, escape, notice: notify, refresh,
  snapshot() {
    const criteria = inboxSearchParams();
    if (!criteria.size) {
      criteria.set('status', state.tab);
      if (state.filter === 'mine') criteria.set('assignee', state.user.id);
      if (state.filter === 'unassigned') criteria.set('assignee', 'unassigned');
      if (/^[1-9]\d*$/.test(state.filter)) criteria.set('assignee', state.filter);
      if (state.filter === 'following') criteria.set('follower', state.user.id);
    }
    return Object.fromEntries(criteria);
  },
  applyView(criteria) {
    closeQueuesOverlay();
    resetInboxSearch(true);
    changeFilter('all');
    $('#search').value = criteria.q || '';
    for (const control of inboxSearchForm.elements) {
      if (['fieldId', 'fieldValue'].includes(control.name) || !Object.hasOwn(criteria, control.name)) continue;
      control.value = criteria[control.name];
    }
    conversationFields.restoreFilter(criteria);
    updateInboxSearch();
  },
});
const officeHoursSettings = initOfficeHours({ api });
const setupGuide = initSetupGuide({
  api, escape, notice: notify, workspace: () => state.workspace, setView: view => setView(view),
  openSetting: (section, setting) => setView('settings', { params: { section, setting } }),
  // Shown first, so the tab opens at its top.
  openAiAgent: tab => { setView('ai-agent'); aiAgentView.showTab(tab); },
  renameWorkspace: name => workspaceControls.rename(name),
});
const slaSettings = initSlaSettings({ api, notice: notify, refresh: () => { invalidateThreadCache(); return refresh({ includeThread: true }); } });
setInterval(updateSlaDeadlines, 1000);

const inboxTable = initInboxTable({
  grid: $('#inbox-view'), escape, statuses, priorities: inboxPriorities, dateTime: elapsed,
  rerender() { syncDetails(); showList(); },
  viewerBadge: id => inboxPresence.badge(id, state.user?.id),
  async onBulk(ids, changes) {
    if (!state.workspace) return false;
    const requestedScope = scope;
    try {
      const { updated } = await api(`${inboxPath()}/bulk`, 'PATCH', { ids, ...changes });
      if (requestedScope !== scope) return false;
      const affected = new Set(updated);
      for (const record of state.conversations) {
        if (!affected.has(record.id)) continue;
        Object.assign(record, changes);
        if (changes.status) record.snoozedUntil = changes.snoozedUntil ?? null;
      }
      state.search = null;
      invalidateThreadCache(updated);
      notify(`Updated ${updated.length} conversation${updated.length === 1 ? '' : 's'}.`);
      refresh({ includeThread: affected.has(state.selected) });
      return true;
    } catch (error) {
      if (requestedScope === scope) {
        notify(error.message);
        refresh();
      }
      return false;
    }
  },
  async onExport(ids, includeNotes) {
    if (!state.workspace) return false;
    const requestedScope = scope;
    try {
      const content = await api(`${inboxPath()}/export`, 'POST', { ids, includeNotes }, 'text');
      if (requestedScope !== scope) return false;
      const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }));
      const link = document.createElement('a');
      link.download = 'plentychat-conversations.txt';
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      return true;
    } catch (error) {
      if (requestedScope === scope) notify(error.message);
      return false;
    }
  },
});

function showList() {
  const params = inboxSearchParams();
  const query = params.toString();
  const expectedKey = inboxListKey();
  const listStale = !state.ready || (state.view === 'inbox' && state.listKey !== expectedKey);
  const matches = query && state.search?.key === query ? state.search.ids : null;
  const filterCount = params.size - Number(params.has('q'));
  $('#inbox-filter-count').textContent = filterCount ? ` · ${filterCount}` : '';
  $('#list-title').textContent = inboxSavedViews.selectedName() || (query ? inboxText('Search results') : queueTitle(state.filter));
  $('.tabs').hidden = Boolean(query) || statusIndependent.has(state.filter);
  $('#conversation-rows').setAttribute('aria-labelledby', $('.tabs').hidden ? 'list-title' : `tab-${state.tab}`);
  $('#conversation-rows').setAttribute('role', $('.tabs').hidden ? 'region' : 'tabpanel');
  const serverCounts = state.counts;
  const open = serverCounts ? null : state.conversations.filter(record => record.status === 'open');
  for (const button of $$('.queue-link[data-filter]')) {
    const queue = button.dataset.filter;
    let count = 0;
    if (serverCounts) count = serverCounts.queues[queue] ?? 0;
    else {
      count = open.filter(record => inQueue(record, queue)).length;
      if (queue === 'mentions') count = state.conversations.reduce((total, record) => total + record.mentionCount, 0);
      if (queue === 'following') count = state.conversations.reduce((total, record) => total + record.followNotifications, 0);
    }
    button.querySelector('.queue-count').textContent = state.ready ? count : '';
    button.setAttribute('aria-pressed', !query && queue === state.filter);
  }
  const tabCounts = serverCounts?.tabs;
  for (const key of Object.keys(statuses)) {
    const count = tabCounts ? (tabCounts[key] ?? 0) : state.conversations.filter(record => record.status === key).length;
    $(`#count-${key}`).textContent = count || '';
  }
  const unread = serverCounts ? serverCounts.navUnread : open.filter(record => record.unread).length;
  $('#nav-unread').hidden = !unread;
  $('#nav-unread').textContent = unread;
  $('.nav-link[data-view="inbox"]').setAttribute('aria-label', unread ? `${inboxText('Inbox')}, ${unread} ${inboxText('unread')}` : inboxText('Inbox'));
  const records = listStale ? [] : state.conversations.filter(record => query ? (!matches || matches.has(record.id)) : inQueue(record, state.filter));
  const visible = query || statusIndependent.has(state.filter) ? records : records.filter(record => record.status === state.tab);
  visible.sort((a, b) => compareInboxRows(a, b, state.sort));
  const tableRows = inboxTable.render(visible, state.selected, state.members, state.teams);
  const rows = tableRows ?? visible.map(record => {
    const stamp = state.sort.startsWith('wait-') ? record.waitSince
      : state.sort.startsWith('started-') ? record.startedAt : record.updatedAt;
    const priority = record.priority !== 'none' ? inboxPriorities[record.priority] : '';
    return `
    <button type="button" class="conversation-row" data-conversation="${record.id}" ${state.selected === record.id ? 'aria-current="true"' : ''}>
      ${avatar(record.name, tone(record), record.avatarUrl)}
      <span>
        <span class="row-top"><strong class="row-name">${escape(record.name)}</strong>${inboxPresence.badge(record.id, state.user?.id)}${stamp ? `<time datetime="${escape(stamp)}" title="${escape(date.format(new Date(stamp)))}">${elapsed(stamp)}</time>` : ''}</span>
        <span class="row-subject">${record.mentionCount ? '<span class="row-mention" role="img" aria-label="New mention">@</span>' : record.unread || record.followNotifications ? '<span class="row-unread" role="img" aria-label="Unread"></span>' : ''}${record.channel === 'email' ? '<span class="icon i-mail" role="img" aria-label="Email"></span>' : ''}${record.aiState ? `<span class="ai-inbox-pill" title="AI state: ${escape(record.aiState)}">AI</span>` : ''}<span>${escape(record.subject)}</span></span>
        <span class="row-preview">${priority ? `<span class="row-priority" data-priority="${record.priority}" aria-label="${priority} priority">${priority}</span>` : ''}${escape(record.preview)}</span>
      </span>
    </button>`;
  }).join('');
  const loadMore = !listStale && state.hasMore && visible.length
    ? `<div class="inbox-load-more-wrap"><button type="button" class="button inbox-load-more" id="inbox-load-more" aria-disabled="${loadingMore}">${loadingMore ? 'Loading more…' : `Load more conversations (${visible.length} of ${state.total})`}</button></div>`
    : '';
  const empty = listStale || (query && !matches) ? 'Loading conversations…'
    : query ? (state.search?.key === query && state.search.stopped) || 'No conversations match your search.'
    : state.filter === 'mentions' ? 'No mentions to show.' : state.filter === 'following' ? 'No followed conversations yet.'
    : `No ${statuses[state.tab].toLowerCase()} conversations in this inbox.`;
  const list = $('#conversation-rows');
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  if (markup(list, (rows ? rows + loadMore : `<p class="list-empty">${inboxText(empty)}</p>`)) && focused) {
    const key = focused.dataset.conversation ? 'data-conversation' : 'data-check-conversation';
    const id = focused.dataset.conversation || focused.dataset.checkConversation;
    let selector = focused.id === 'inbox-check-all' ? '#inbox-check-all' : focused.id === 'inbox-load-more' ? '#inbox-load-more' : `[${key}="${Number(id)}"]`;
    let target = list.querySelector(selector);
    if (!target && focused.id === 'inbox-load-more' && pendingLoadMoreFocusId !== null) {
      target = list.querySelector(`[data-conversation="${Number(pendingLoadMoreFocusId)}"]`);
      pendingLoadMoreFocusId = null;
    }
    target?.focus({ preventScroll: true });
  }
  inboxTable.syncSelectAll();
  return listStale || (query && !matches) ? null : visible;
}

function timelineEventText(event) {
  const action = event.kind === 'routing'
    ? [event.assigneeName ? `assigned this to ${event.assigneeName}` : 'routed this conversation', event.reason && `(${event.reason})`].filter(Boolean).join(' ')
    : event.kind === 'team'
    ? event.assigneeName ? `assigned this to team ${event.assigneeName}` : 'cleared the team'
    : event.kind === 'assignment'
    ? event.assigneeName ? `assigned this to ${event.assigneeName}` : 'unassigned this conversation'
    : event.kind === 'merge' ? event.reason
    : event.status === 'resolved' ? 'closed this conversation'
    : event.status === 'open' ? 'reopened this conversation'
    : `changed the status to ${statuses[event.status]}`;
  return event.actorName ? `${event.actorName} ${action}` : `Automatically ${action}`;
}

// Details sections collapse like Intercom's attribute groups; collapsed titles are remembered in this browser.
const collapsedDetailsKey = 'bettercom-inbox-details-collapsed';
const collapsedDetails = new Set((() => {
  try { return JSON.parse(localStorage.getItem(collapsedDetailsKey)) || []; } catch { return []; }
})());
function setDetailsSection(section, toggle, open) {
  toggle.setAttribute('aria-expanded', open);
  section.toggleAttribute('data-collapsed', !open);
}
function collapsibleDetails(root) {
  for (const section of root.querySelectorAll(':scope > section')) {
    const heading = section.querySelector(':scope > h3, :scope > .contact-section-heading > h3');
    if (!heading || heading.querySelector('.details-section-toggle')) continue;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'details-section-toggle';
    toggle.append(...heading.childNodes);
    heading.append(toggle);
    section.classList.add('details-section');
    setDetailsSection(section, toggle, !collapsedDetails.has(toggle.textContent.trim()));
  }
}
$('#details-content').addEventListener('click', event => {
  const toggle = event.target.closest('.details-section-toggle');
  const section = toggle?.closest('.details-section');
  if (!section) return;
  const open = toggle.getAttribute('aria-expanded') !== 'true';
  setDetailsSection(section, toggle, open);
  const title = toggle.textContent.trim();
  if (open) collapsedDetails.delete(title);
  else collapsedDetails.add(title);
  try { localStorage.setItem(collapsedDetailsKey, JSON.stringify([...collapsedDetails])); } catch { /* Sections still toggle for this page. */ }
});

// Who an email was addressed to. A reply goes only to its sender, so this is where a teammate sees who else got it.
function recipientsLine({ to, cc }) {
  const people = list => list.slice(0, 5).map(({ name, address }) =>
    `<span title="${escape(address)}">${escape(name || address)}</span>`).join(', ') + (list.length > 5 ? ` and ${list.length - 5} more` : '');
  const all = [...to, ...cc].map(({ address }) => address).join(', ');
  if (!all) return '';
  return `<div class="message-recipients"${to.length > 5 || cc.length > 5 ? ` title="${escape(all)}"` : ''}>${to.length ? `<span>To ${people(to)}</span>` : ''}${cc.length ? `<span>Cc ${people(cc)}</span>` : ''}</div>`;
}

// Conversations with other people that continue the same email thread, such as the customer a supplier answered.
function showRelatedEmails(thread) {
  const related = thread?.relatedEmails ?? [];
  const bar = $('#thread-related-emails');
  if (!bar) return; // An older page, loaded while a new release was going out.
  bar.hidden = !related.length;
  markup(bar, related.length ? `<span>Same email thread:</span>${related.map(item =>
    `<button type="button" data-open-side-thread="${item.id}" title="${escape([item.address, item.subject].filter(Boolean).join(' · '))}">${escape(item.name)} <small>${escape(statuses[item.status])}</small></button>`).join('')}` : '');
}

function details(thread) {
  const team = state.teams.find(item => item.id === thread.teamId);
  const canClaim = thread.assignee === null && team?.members.includes(state.user?.id);
  const tags = thread.conversationTags;
  const availableTags = conversationTagCatalog.filter(tag => !tag.archived && !tags.some(item => item.id === tag.id));
  const history = (thread.events || []).map(event => {
    const action = event.kind === 'routing'
      ? [event.assigneeName && `assigned to ${event.assigneeName}.`, event.reason].filter(Boolean).join(' ')
      : event.kind === 'team'
      ? event.assigneeName ? `assigned to team ${event.assigneeName}` : 'cleared the team'
      : event.kind === 'assignment'
      ? event.assigneeName ? `assigned to ${event.assigneeName}` : 'cleared the assignee'
      : event.kind === 'merge' ? event.reason
      : `changed status to ${statuses[event.status]}`;
    return `<li>${escape(event.actorName || 'Automatic')}: ${escape(action)}
      <time datetime="${escape(event.occurredAt)}">${escape(dateTime.format(new Date(event.occurredAt)))}</time></li>`;
  }).join('');
  return `
    <section class="thread-details">
      <h3>Conversation</h3>
      <div class="detail-row"><label class="detail-label" for="thread-team">Team inbox</label><select id="thread-team"><option value="">No team</option>${state.teams.map(item => `<option value="${item.id}" ${thread.teamId === item.id ? 'selected' : ''}>${escape(item.name)}</option>`).join('')}</select></div>
      <div class="detail-row"><label class="detail-label" for="thread-assignee">Assignee</label><select id="thread-assignee"><option value="">Unassigned</option>${state.members.filter(member => member.seat !== 'limited').map(member => `<option value="${member.id}" ${thread.assignee === member.id ? 'selected' : ''}>${escape(member.name)}${member.id === state.user?.id ? ' (you)' : ''}</option>`).join('')}</select></div>
      ${canClaim ? '<div class="details-actions"><button type="button" class="button small claim-button" id="claim-conversation">Claim conversation</button></div>' : ''}
      <div class="detail-row"><label class="detail-label" for="thread-status">Status</label><select id="thread-status">${Object.entries(statuses).map(([key, label]) => `<option value="${key}" ${thread.status === key ? 'selected' : ''}>${label}</option>`).join('')}</select></div>
      ${thread.snoozedUntil ? `<div class="detail-row"><span class="detail-label">Snoozed until</span><time datetime="${new Date(thread.snoozedUntil).toISOString()}">${escape(dateTime.format(thread.snoozedUntil))}</time></div>` : ''}
      <div class="detail-row"><span class="detail-label">Channel</span><span class="channel">${icon(thread.channel === 'email' ? 'mail' : 'chat')} ${escape(relayLabels[thread.channel] || (thread.channel === 'sms' ? 'SMS' : thread.channel === 'email' ? 'Email' : 'Live chat'))}</span></div>
      ${thread.aiState ? `<div class="detail-row"><span class="detail-label">AI status</span><span class="ai-inbox-pill">${escape(thread.aiState.replaceAll('_', ' '))}</span></div>` : ''}
      ${thread.aiHandoffReason ? `<div class="detail-row"><span class="detail-label">Handoff reason</span><span>${escape(thread.aiHandoffReason)}</span></div>` : ''}
      ${thread.channelRelay ? `<div class="detail-row"><span class="detail-label">Relay connection</span><span>${escape(thread.channelRelay.connection)}</span></div>` : ''}
      ${thread.handoffSource ? `<div class="details-actions"><button class="button small claim-button" type="button" data-open-side-thread="${thread.handoffSource}">Original Messenger conversation</button></div>` : ''}
      ${thread.emailMailbox ? `<div class="detail-row"><span class="detail-label">Mailbox</span><span class="channel">${escape(thread.emailMailbox)}</span></div>` : ''}
      ${thread.importedCases?.map(entry=>`<div class="detail-row"><span class="detail-label">Imported case</span><span>${escape(entry.source)} · ${escape(entry.id)}</span></div>`).join('')||''}
      <div class="details-actions">
        <button type="button" class="button small claim-button" id="follow-conversation">${thread.following ? 'Unfollow conversation' : 'Follow conversation'}</button>
        ${thread.channel === 'chat' && state.workspace?.role === 'owner'
          ? `<button type="button" class="button small claim-button" data-merge-conversation="${thread.id}">Merge conversations</button>` : ''}
      </div>
    </section>
    ${thread.emailParticipants ? `<section class="thread-details"><h3>Email participants</h3>
      ${thread.emailParticipants.length ? `<ul class="email-side-links details-list">${thread.emailParticipants.map(participant => `<li><span class="details-list-text">${escape(participant.address)}</span>
        <button type="button" class="button icon-button small" data-remove-email-participant="${participant.id}" aria-label="Remove ${escape(participant.address)}" title="Remove">${icon('close')}</button></li>`).join('')}</ul>` : ''}
      <form data-add-email-participant class="details-inline-form"><label><span class="visually-hidden">Participant email</span><input name="address" type="email" maxlength="254" required placeholder="Add participant email"></label>
        <button type="submit" class="button small">Add</button></form></section>` : ''}
    <section class="thread-details"><h3>Side emails</h3>
      ${thread.parentThread ? `<button type="button" class="button small" data-open-side-thread="${thread.parentThread.id}">Original request</button>` : `
        ${thread.sideThreads?.length ? `<ul class="email-side-links details-list">${thread.sideThreads.map(side => `<li>
          <button type="button" class="details-link" data-open-side-thread="${side.id}">${escape(side.subject)}</button>
          <small>${escape(side.address)} · ${escape(statuses[side.status])}</small></li>`).join('')}</ul>` : ''}
        <button type="button" class="button small ghost details-add" data-new-side-email>New side email</button>`}
    </section>
    ${slaPanel(thread.sla, slaPolicies, escape)}
    ${conversationFields.details(thread)}
    ${thread.workflowOptions?.length ? `
      <section class="thread-details">
        <h3>Workflow</h3>
        <form id="launch-inbox-workflow">
          <div class="detail-row"><label class="detail-label" for="inbox-workflow">Reusable workflow</label>
            <select id="inbox-workflow" name="workflow" required><option value="">Choose a workflow</option>
              ${thread.workflowOptions.map(workflow => `<option value="${workflow.id}">${escape(workflow.title)}</option>`).join('')}</select>
          </div>
          <div class="details-actions"><button class="button small claim-button" type="submit">Run workflow</button></div>
        </form>
      </section>` : ''}
    <section class="thread-details">
      <h3>Conversation tags</h3>
      <div class="conversation-tag-list">${tags.map(tag => `<button type="button" class="button conversation-tag" data-remove-conversation-tag="${tag.id}" aria-label="Remove ${escape(tag.name)} tag">${escape(tag.name)}${tag.archived ? ' (archived)' : ''} <span aria-hidden="true">×</span></button>`).join('')}</div>
      ${availableTags.length ? `<div class="detail-row"><label class="detail-label" for="add-conversation-tag">Add tag</label>
        <select id="add-conversation-tag"><option value="">Choose a tag</option>${availableTags.map(tag => `<option value="${tag.id}">${escape(tag.name)}</option>`).join('')}</select></div>`
        : tags.length ? '' : '<p class="contact-empty">Create tags in Contacts to apply them here.</p>'}
    </section>
    <section class="thread-details"><details class="conversation-history"><summary>Conversation events</summary>
      ${history ? `<ol>${history}</ol>` : '<p class="contact-empty">No events recorded yet.</p>'}
    </details></section>
    ${previousConversationsPanel(thread)}
    ${customerProfiles.panel(thread.profile, thread.possibleDuplicates)}
    ${renderInboxScheduling(thread, escape)}
    ${renderInboxCrm(thread, escape)}
    ${customObjects.panel(thread)}`;
}

// Rows fetched with "Show more" belong to the conversation they were loaded for; the first page comes with the thread.
let previousMore = { conversation: null, items: [], loading: false };
const previousTones = { open: 'blue', waiting: 'yellow' };

function previousConversationRows(thread) {
  const previous = thread.previousConversations;
  const extra = previousMore.conversation === thread.id ? previousMore.items : [];
  const seen = new Set();
  return [...previous.items, ...extra].filter(item => !seen.has(item.id) && seen.add(item.id));
}

function previousConversationsPanel(thread) {
  const previous = thread.previousConversations;
  if (!previous) return '';
  const items = previousConversationRows(thread);
  const loading = previousMore.conversation === thread.id && previousMore.loading;
  const rows = items.map(item => {
    const stamp = new Date(item.updatedAt);
    const channel = relayLabels[item.channel] || (item.channel === 'sms' ? 'SMS' : item.channel === 'email' ? 'Email' : 'Live chat');
    // A conversation with only its opening message would repeat the subject (which is cut from that message).
    const preview = item.preview && !item.preview.startsWith(item.subject.replace(/…$/, '')) ? item.preview : '';
    return `<li><button type="button" class="previous-conversation" data-open-side-thread="${item.id}">
      <span class="previous-conversation-top"><span class="icon i-${item.channel === 'email' ? 'mail' : 'chat'}" role="img" aria-label="${escape(channel)}"></span>
        <strong>${escape(item.subject)}</strong>
        <time datetime="${escape(item.updatedAt)}" title="${escape(dateTime.format(stamp))}">${elapsed(item.updatedAt)}</time></span>
      ${preview ? `<span class="previous-conversation-preview">${escape(preview)}</span>` : ''}
      <span class="badge"${previousTones[item.status] ? ` data-tone="${previousTones[item.status]}"` : ''}>${escape(statuses[item.status] || item.status)}</span>
    </button></li>`;
  }).join('');
  const more = items.length < previous.total
    ? `<button type="button" class="button small ghost previous-conversations-more" data-more-previous aria-disabled="${loading}">${loading
      ? 'Loading…' : `Show more (${items.length} of ${previous.total})`}</button>` : '';
  return `<section class="thread-details previous-conversations"><h3>Previous conversations</h3>
    ${rows ? `<ul class="previous-conversation-list">${rows}</ul>${more}` : '<p class="contact-empty">No other conversations with this customer.</p>'}
  </section>`;
}

async function loadMorePreviousConversations(button) {
  const thread = state.thread;
  if (!thread?.previousConversations || (previousMore.conversation === thread.id && previousMore.loading)) return;
  const requestedScope = scope;
  const offset = previousConversationRows(thread).length;
  previousMore = previousMore.conversation === thread.id ? { ...previousMore, loading: true }
    : { conversation: thread.id, items: [], loading: true };
  button.setAttribute('aria-disabled', 'true');
  button.textContent = 'Loading…';
  let firstNew;
  try {
    const page = await api(`${inboxPath()}/${thread.id}/previous-conversations?offset=${offset}`);
    if (requestedScope !== scope || previousMore.conversation !== thread.id) return;
    previousMore = { conversation: thread.id, items: [...previousMore.items, ...page.items], loading: false };
    firstNew = page.items[0]?.id;
  } catch (error) {
    if (previousMore.conversation === thread.id) previousMore = { ...previousMore, loading: false };
    if (requestedScope === scope) notify(error.message);
  }
  if (requestedScope !== scope || state.thread?.id !== thread.id) return;
  showThread();
  const focus = firstNew === undefined ? $('#details-content [data-more-previous]')
    : $(`#details-content .previous-conversation[data-open-side-thread="${firstNew}"]`);
  focus?.focus();
}

function messageTagControls(message) {
  const tags = message.tags || [];
  const available = conversationTagCatalog.filter(tag => !tag.archived && !tags.some(item => item.id === tag.id));
  if (!tags.length && !available.length) return '';
  return `<details class="message-tags"><summary>${tags.length ? `Tags (${tags.length})` : 'Tag message'}</summary>
    <div class="conversation-tag-list">${tags.map(tag => `<button type="button" class="button conversation-tag" data-message-tag="${tag.id}" data-tag-message="${message.id}" aria-label="Remove ${escape(tag.name)} tag">${escape(tag.name)}${tag.archived ? ' (archived)' : ''} <span aria-hidden="true">×</span></button>`).join('')}</div>
    ${available.length ? `<label>Add message tag <select data-tag-message="${message.id}"><option value="">Choose a tag</option>${available.map(tag => `<option value="${tag.id}">${escape(tag.name)}</option>`).join('')}</select></label>` : ''}</details>`;
}

const threadSkeleton = `<div class="thread-skeleton" aria-label="Loading conversation" role="status">
  <div class="thread-skeleton-row" aria-hidden="true"><span class="thread-skeleton-avatar"></span><span class="thread-skeleton-bubble"></span></div>
  <div class="thread-skeleton-row agent short" aria-hidden="true"><span class="thread-skeleton-avatar"></span><span class="thread-skeleton-bubble"></span></div>
  <div class="thread-skeleton-row" aria-hidden="true"><span class="thread-skeleton-avatar"></span><span class="thread-skeleton-bubble"></span></div>
</div>`;

function chronologicalMessages(thread) {
  return [...(thread?.messages || [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
}

function showThread() {
  const thread = state.thread;
  inboxOrders.select(thread?.id);
  inboxCrm.select(thread?.id);
  const calls = thread?.channel === 'chat' && state.workspace?.calls;
  callRecordings.select(calls ? `${inboxPath()}/${thread.id}/call-recordings` : undefined);
  if (calls && thread.status !== 'resolved')
    inboxCall.select(`${inboxPath()}/${thread.id}/call`, { 'X-Desk-User': state.user.id }, { hasCall: Boolean(threadCallFlags.get(thread.id)) });
  else inboxCall.select();
  chatReplyUndo.render(thread);
  $('#thread-presence').innerHTML = inboxPresence.badge(thread?.id ?? state.selected, state.user?.id);
  $('#thread-empty').hidden = state.selected !== null;
  $('#thread-content').hidden = state.selected === null;
  syncDetails();
  showRelatedEmails(thread);
  $('#timeline').setAttribute('aria-busy', String(!thread && state.selected !== null && !threadError));
  if (!thread) {
    if (state.selected === null) {
      markup($('#details-content'), '');
      return;
    }
    const summary = state.conversations.find(item => item.id === state.selected);
    const displayName = summary?.name || 'Conversation';
    $('#thread-name').textContent = displayName;
    $('#thread-subject').textContent = summary?.subject || 'Loading…';
    $('#thread-subject').title = summary?.subject || '';
    setAvatarElement($('#thread-avatar'), displayName, summary ? `avatar ${tone(summary)}` : 'avatar tone-0', summary?.avatarUrl);
    const status = summary?.status || 'open';
    markup($('#resolve-thread'), status === 'resolved' ? `${icon('reopen')} ${inboxText('Reopen')}` : `${icon('check')} ${inboxText('Close')}`);
    $('#resolve-thread').dataset.action = status === 'resolved' ? 'reopen' : 'close';
    const snoozeLabel = summary?.snoozedUntil ? `Snoozed until ${dateTime.format(summary.snoozedUntil)}` : 'Snooze conversation';
    $('#wait-thread').title = snoozeLabel;
    $('#wait-thread').setAttribute('aria-label', snoozeLabel);
    $('#snooze-menu').toggleAttribute('data-sorted', status === 'waiting');
    $('#cancel-snooze').hidden = status !== 'waiting';
    const priority = summary?.priority && Object.hasOwn(inboxPriorities, summary.priority) ? summary.priority : 'none';
    const priorityName = `Priority: ${inboxPriorities[priority]}`;
    const prioritySummary = $('#priority-summary');
    prioritySummary.title = priorityName;
    prioritySummary.setAttribute('aria-label', priorityName);
    $('#priority-menu').toggleAttribute('data-sorted', priority !== 'none');
    for (const option of $$('[data-thread-priority]')) option.setAttribute('aria-pressed', option.dataset.threadPriority === priority);
    syncThreadControls();
    syncComposer();
    if (threadError) {
      markup($('#message-stream'), `<div class="thread-error-state" role="alert"><p>${escape(threadError)}</p><button type="button" class="button" data-retry-thread>Try again</button></div>`);
      markup($('#details-content'), '<p class="list-empty">Details unavailable.</p>');
    } else {
      markup($('#message-stream'), threadSkeleton);
      markup($('#details-content'), '<p class="list-empty">Loading details…</p>');
    }
    return;
  }
  $('#thread-name').textContent = thread.name;
  $('#thread-subject').textContent = thread.subject;
  $('#thread-subject').title = thread.subject;
  setAvatarElement($('#thread-avatar'), thread.name, `avatar ${tone(thread)}`, thread.avatarUrl || thread.profile?.metadata?.avatarUrl);
  markup($('#resolve-thread'), thread.status === 'resolved' ? `${icon('reopen')} ${inboxText('Reopen')}` : `${icon('check')} ${inboxText('Close')}`);
  $('#resolve-thread').dataset.action = thread.status === 'resolved' ? 'reopen' : 'close';
  const snoozeLabel = thread.snoozedUntil ? `Snoozed until ${dateTime.format(thread.snoozedUntil)}` : 'Snooze conversation';
  $('#wait-thread').title = snoozeLabel;
  $('#wait-thread').setAttribute('aria-label', snoozeLabel);
  $('#snooze-menu').toggleAttribute('data-sorted', thread.status === 'waiting');
  $('#cancel-snooze').hidden = thread.status !== 'waiting';
  const priorityName = `Priority: ${inboxPriorities[thread.priority]}`;
  const prioritySummary = $('#priority-summary');
  prioritySummary.title = priorityName;
  prioritySummary.setAttribute('aria-label', priorityName);
  $('#priority-menu').toggleAttribute('data-sorted', thread.priority !== 'none');
  for (const option of $$('[data-thread-priority]')) option.setAttribute('aria-pressed', option.dataset.threadPriority === thread.priority);
  const detailContent = $('#details-content');
  const sameContact = detailContent.dataset.contact === String(thread.contactId);
  const standardOpen = sameContact && detailContent.querySelector('.contact-more')?.open;
  const duplicatesOpen = sameContact && detailContent.querySelector('.contact-duplicates')?.open;
  const eventsOpen = detailContent.dataset.conversation === String(thread.id) && detailContent.querySelector('.conversation-history')?.open;
  if (markup(detailContent, details(thread))) {
    if (standardOpen && thread.profile) detailContent.querySelector('.contact-more').open = true;
    if (duplicatesOpen && thread.possibleDuplicates?.length) detailContent.querySelector('.contact-duplicates').open = true;
    if (eventsOpen) detailContent.querySelector('.conversation-history').open = true;
    collapsibleDetails(detailContent);
  }
  if (!sameContact) $('#details-panel').scrollTop = 0;
  detailContent.dataset.contact = thread.contactId;
  detailContent.dataset.conversation = thread.id;
  syncThreadControls();
  syncComposer();

  const timeline = $('#timeline');
  const newThread = timeline.dataset.conversation !== String(thread.id);
  const pinned = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 70;
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  let lastDay;
  const dayDivider = stamp => {
    const day = stamp.toDateString();
    if (day === lastDay) return '';
    lastDay = day;
    const label = day === today.toDateString() ? 'Today' : day === yesterday.toDateString() ? 'Yesterday' : date.format(stamp);
    return `<div class="day-divider"><span>${label}</span></div>`;
  };
  // Assignment, status and merge events appear inline as quiet centered lines, like Intercom's timeline.
  const timelineEvents = [...(thread.events || [])].sort((a, b) => new Date(a.occurredAt) - new Date(b.occurredAt));
  let nextEvent = 0;
  const eventsUntil = stamp => {
    let lines = '';
    while (nextEvent < timelineEvents.length && (!stamp || new Date(timelineEvents[nextEvent].occurredAt) <= stamp)) {
      const event = timelineEvents[nextEvent++];
      const at = new Date(event.occurredAt);
      lines += `${dayDivider(at)}<p class="timeline-event"><span>${escape(timelineEventText(event))}</span><time datetime="${escape(event.occurredAt)}" title="${escape(dateTime.format(at))}">${time.format(at)}</time></p>`;
    }
    return lines;
  };
  // "Seen" goes under the latest reply the customer has read in the Messenger, like Intercom's read receipt.
  const seen = thread.customerSeen;
  const chronological = chronologicalMessages(thread);
  const seenReply = seen && chronological.findLast(message => message.sender === 'agent' &&
    (message.historical ? message.id === seen.historicalReply : message.id <= seen.through));
  const seenAt = seenReply?.historical ? seen?.historicalAt : seen?.at;
  const seenLabel = seen && `<span class="email-delivery" data-state="seen" title="${seenAt
    ? `Seen in the Messenger · last read ${escape(dateTime.format(new Date(seenAt)))}` : 'Seen in the Messenger'}">Seen</span>`;
  const messages = chronological.map(message => {
    const stamp = new Date(message.createdAt);
    const heading = eventsUntil(stamp) + dayDivider(stamp);
    const agent = message.sender !== 'customer';
    const note = message.sender === 'note';
    const name = message.sequenceName ? 'Sequence · ' + message.sequenceName : message.outboundName ? 'Outbound · ' + message.outboundName :
      message.ai ? `${message.ai.agentName || 'AI Assistant'}` :
      agent ? message.authorName || 'Support' : message.portalAuthor || thread.name;
    const handles = new Set(message.mentionHandles?.split(',') || []);
    const namedTeams = new Map((message.teamMentions || []).map(team => [team.token, team.name]));
    const annotate = text => escape(text).replace(/(^|[^\w@.+-])@(team:[a-z0-9-]+-\d+|[a-z0-9][a-z0-9_-]{1,31})(?![a-z0-9_-])/gi,
      (tag, before, handle) => {
        const key = handle.toLowerCase();
        if (namedTeams.has(key)) return `${before}<span class="note-mention" title="Team mention">@${escape(namedTeams.get(key))}</span>`;
        return handles.has(key) ? `${before}<span class="note-mention">@${handle}</span>` : tag;
      });
    const body = messageParts(message.body).map(part => part.href
      ? `<a href="${escape(part.href)}" target="_blank" rel="noopener noreferrer">${escape(part.text)}</a>` : annotate(part.text)).join('');
    const files = message.attachments?.length ? `<ul class="email-files" aria-label="Email attachments">${message.attachments.map(file => {
      const permitted = file.safety === 'permitted';
      const href = `${inboxPath()}/${thread.id}/attachments/${file.id}`;
      if (permitted && inlineImageTypes.has(file.mime)) return imageAttachmentItem(href, `${href}?download=1`, file.name);
      // Files a teammate sent are always available, so their size says more than a safety state.
      const label = message.sender === 'agent' && permitted ? fileSize(file.size) : permitted ? 'Permitted' : 'Quarantined';
      return `<li>${permitted ? `<a href="${href}?download=1" download="${escape(file.name)}">${escape(file.name)}</a>` : `<strong>${escape(file.name)}</strong>`}
        <small data-attachment-state="${file.safety}">${label}</small></li>`;
    }).join('')}</ul>` : '';
    const uploads = message.uploads?.length ? `<ul class="chat-files" aria-label="Attached files">${message.uploads.map(file => {
      const caption = file.caption ? `<span>${escape(file.caption)}</span>` : '';
      if (file.safety !== 'permitted') return `<li><strong>${escape(file.filename)}</strong><span data-attachment-state="quarantined">Quarantined</span>${caption}</li>`;
      const href = `${inboxPath()}/${thread.id}/chat-attachments/${file.id}`;
      // A PDF downloads; it is never opened in the Inbox.
      if (!inlineImageTypes.has(file.mime))
        return `<li><a href="${href}?download=1" download="${escape(file.filename)}">${escape(file.filename)}</a><small>${fileSize(file.size)}</small>${caption}</li>`;
      return imageAttachmentItem(href, `${href}?download=1`, file.filename, file.caption || '');
    }).join('')}</ul>` : '';
    const downloads = message.privateDownloads?.length ? `<ul class="chat-files" aria-label="Private downloads">${message.privateDownloads.map(file =>
      `<li><a href="${inboxPath()}/${thread.id}/private-downloads/${file.id}" download>${escape(file.filename)}</a></li>`).join('')}</ul>` : '';
    const delivery = message.relayDelivery || { queued: 'Queued', sending: 'Sending…', sent: 'Sent', failed: message.emailIssue || 'Delivery failed' }[message.emailState];
    const smsDelivery = { queued: 'Queued for SMS relay', claimed: 'Picked up by SMS relay', delivered: 'Delivered', failed: 'SMS delivery failed',
      canceled: 'SMS canceled' }[message.smsState];
    const emailCopy = message.participantDelivery;
    const emailCopyStatus = emailCopy && { queued: 'Email copy queued', sending: 'Email copy sending', sent: 'Email copy sent',
      failed: 'Email copy failed', canceled: 'Email copy canceled' }[emailCopy.state];
    const cards = message.articles?.map(entry => `<a class="article-card" href="${escape(entry.path)}" target="_blank" rel="noopener">${articleCardContent(entry)}</a>`).join('') || '';
    const aiExtras = message.ai ? `${message.ai.citations?.length ? `<div class="ai-msg-meta">${message.ai.citations.map(c => `<span class="ai-tool-badge">Source: ${escape(c.title || c.url || '')}</span>`).join('')}</div>` : ''}${message.ai.toolCalls?.length ? `<div class="ai-msg-meta">${message.ai.toolCalls.map(t => `<span class="ai-tool-badge">${escape(t.name)}${t.ok ? '' : ' (failed)'}</span>`).join('')}</div>` : ''}` : '';
    const quote = message.quote ? `<blockquote class="message-quote"><strong>${escape(message.quote.name)}</strong><span>${escape(message.quote.text)}</span></blockquote>` : '';
    const voice = relayVoiceBody(message, inboxPath() + '/' + thread.id, escape);
    const bubble = note || body || voice || files || uploads || downloads || quote ? `<div class="message-body">${note ? '<strong class="note-label">Internal note</strong>' : ''}${quote}${body}${voice}${files}${uploads}${downloads}</div>` : '';
    const canReplyTo = !note && thread.channel !== 'sms' && (!agent || thread.channel === 'chat' || message.emailState === 'sent');
    const forward = thread.channel === 'email' && !thread.parentThread && canReplyTo
      ? `<button type="button" class="message-reply-action" data-forward-email="${message.id}">Forward</button>` : '';
    const reviseAi = message.ai && state.workspace?.role === 'owner'
      ? `<button type="button" class="message-reply-action" data-revise-ai="${message.id}">Revise answer</button>` : '';
    const aiBadge = message.ai ? `<span class="ai-inbox-pill">AI</span>${message.ai.feedback ? `<span class="ai-tool-badge">${message.ai.feedback === 'up' ? '👍 Helpful' : '👎 Downvoted'}</span>` : ''}` : '';
    const reactions = note ? `<div class="note-reactions" role="group" aria-label="Internal note reactions">${Object.entries(noteReactions).map(([emoji, label]) => {
      const existing = message.reactions?.find(item => item.reaction === emoji);
      return `<button type="button" data-react-note="${message.id}" data-reaction="${emoji}" aria-label="${existing?.selected ? 'Remove ' + label + ' reaction' : 'React with ' + label}"
        aria-pressed="${Boolean(existing?.selected)}"><span aria-hidden="true">${emoji}</span>${existing?.count ? ` ${existing.count}` : ''}</button>`;
    }).join('')}</div>` : '';
    return `${heading}<article class="message ${message.sender}">
      ${avatar(name, agent ? 'agent-avatar' : tone(thread), agent ? message.authorAvatarUrl : (message.portalAuthor ? null : (thread.avatarUrl || thread.profile?.metadata?.avatarUrl)))}
      <div class="message-content">${bubble}${cards}${aiExtras}${message.recipients ? recipientsLine(message.recipients) : ''}<div class="message-byline"><strong>${escape(name)}</strong>${aiBadge}<time datetime="${escape(message.createdAt)}">${time.format(stamp)}</time>${delivery ? `<span class="email-delivery" data-state="${message.emailState}">${escape(delivery)}</span>` : ''}${smsDelivery ? `<span class="email-delivery" data-state="${message.smsState}">${smsDelivery}</span>` : ''}${emailCopyStatus ? `<span class="email-delivery" data-state="${emailCopy.state}" title="${escape(emailCopy.address)}">${emailCopyStatus}</span>` : ''}${message === seenReply ? seenLabel : ''}${canReplyTo ? `<button type="button" class="message-reply-action" data-reply-to="${message.id}" aria-label="Reply to this message">Reply</button>` : ''}${reviseAi}${forward}</div>${reactions}${messageTagControls(message)}</div>
    </article>`;
  }).join('') + eventsUntil();
  if (markup($('#message-stream'), messages) && (newThread || pinned)) timeline.scrollTop = timeline.scrollHeight;
  timeline.dataset.conversation = thread.id;
}

function showTeam() {
  $('#team-count').textContent = `${state.members.length} ${state.members.length === 1 ? 'team member' : 'team members'}`;
  $('#team-members-total').textContent = state.members.length;
  const manage = state.workspace?.role === 'owner';
  markup($('#team-results'), `<table class="team-member-table"><thead><tr><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Seat</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead><tbody>${state.members.map(member => {
    const canEditPhoto = manage || member.id === state.user?.id;
    return `
    <tr><td><button class="contact-link team-member-link" type="button" data-member="${member.id}">${avatar(member.name, `tone-${member.id % 6}`, member.avatarUrl)}<span class="team-cell-text"><strong>${escape(member.name)}${member.id === state.user?.id ? ' <span class="team-you">(you)</span>' : ''}</strong><small>@${escape(member.username)}</small></span></button></td><td>${member.role === 'owner' ? 'Owner' : 'Member'}</td><td><span class="badge${member.seat === 'limited' ? '' : ' blue'}">${member.seat === 'limited' ? 'Limited Inbox' : 'Full'}</span></td><td class="team-row-actions">${canEditPhoto ? `<button class="button small" type="button" data-teammate-avatar="${member.id}" aria-label="Change profile picture for ${escape(member.name)}">Photo</button>` : ''}${manage && member.id !== state.user.id ? `<button class="button small" type="button" data-teammate-access="${member.id}" aria-label="Manage access for ${escape(member.name)}">Manage</button>` : ''}</td></tr>`;
  }).join('')}</tbody></table>`);
}

$('#team-results').addEventListener('click', event => {
  const avatarBtn = event.target.closest('[data-teammate-avatar]');
  if (avatarBtn) {
    const person = state.members.find(member => member.id === Number(avatarBtn.dataset.teammateAvatar));
    if (person && (state.workspace?.role === 'owner' || person.id === state.user?.id)) userAvatar.openForMember(person);
    return;
  }
  const button = event.target.closest('[data-teammate-access]');
  const person = button && state.members.find(member => member.id === Number(button.dataset.teammateAccess));
  if (person && state.workspace?.role === 'owner') teammateAccess.manage(person);
});

function choose(id) {
  if (id === state.selected && (id === null || state.thread?.id === id || !threadError)) return;
  imageLightbox.close();
  $('#snooze-menu').open = false;
  $('#priority-menu').open = false;
  $('#thread-snooze-form').reset();
  state.selected = id;
  threadError = null;
  const cached = id === null ? null : threadCache.get(id);
  state.thread = cached ? cached.thread : null;
  threadFresh = Boolean(cached && cached.gen === inboxGeneration && Date.now() - cached.cachedAt < 5_000);
  setComposeMode('reply');
  showThread();
  if (cached && threadFresh && state.workspace && state.view === 'inbox') markThreadRead(scope, inboxPath(), cached.thread);
}

function selectVisible() {
  const visible = showList();
  if (!visible) return;
  if (!visible.some(record => record.id === state.selected) &&
      !(state.selected !== null && conversationAtDeskLocation() === state.selected)) {
    if (state.selected !== null) setPane('list');
    choose(visible[0]?.id ?? null);
    showList();
  }
  nameShownConversation();
}

// The address names the conversation on screen, including one the desk opened on its own (the first in the
// list, or the next one after a queue or tab change), so a reload reopens it. A narrow screen shows only the list
// until a thread is opened. Waits for this workspace's list, so a conversation the address names isn't dropped.
function nameShownConversation() {
  if (!state.ready || state.view !== 'inbox' || compactInbox.matches && document.body.dataset.pane !== 'thread') return;
  const named = inboxConversationAt(location);
  if (named.conversation === state.selected && (state.selected === null || named.workspace === state.workspace.id)) return;
  writeDeskLocation('inbox', inboxRouteParams(state.selected), true);
}

function restoreLiveBadge() {
  if (stream?.readyState === EventSource.OPEN && $('#connection').dataset.state !== 'live') {
    connection('live', 'Live');
  }
}

function markThreadRead(requestedScope, path, thread) {
  const id = thread.id;
  const visible = !document.hidden && (!compactInbox.matches || document.body.dataset.pane === 'thread');
  const lastId = thread.messages.at(-1)?.id || 0;
  const key = `${requestedScope}:${id}:${lastId}`;
  if (state.workspace?.rehearsal || !visible || !(thread.unread || thread.mentionCount || thread.followNotifications) || readRequests.has(key)) return;
  readRequests.add(key);
  const wasUnreadInAll = thread.status === 'open' && thread.unread;
  const prevMentions = thread.mentionCount || 0;
  const prevFollow = thread.followNotifications || 0;
  recentReadAcks.set(id, { through: lastId, at: Date.now() });
  thread.unread = 0;
  thread.mentionCount = 0;
  thread.followNotifications = 0;
  const cachedRow = state.conversations.find(item => item.id === id);
  if (cachedRow) {
    cachedRow.unread = 0;
    cachedRow.mentionCount = 0;
    cachedRow.followNotifications = 0;
  }
  if (state.counts) {
    if (wasUnreadInAll) state.counts.navUnread = Math.max(0, state.counts.navUnread - 1);
    if (prevMentions) state.counts.queues.mentions = Math.max(0, state.counts.queues.mentions - prevMentions);
    if (prevFollow) state.counts.queues.following = Math.max(0, state.counts.queues.following - prevFollow);
  }
  showList();
  api(`${path}/${id}?ack=1`, 'PATCH', { unread: 0, seenThrough: lastId, ...(currentTab && { tab: currentTab }) })
    .catch(error => {
      recentReadAcks.delete(id);
      if (requestedScope === scope && error.status !== 404) {
        notify(error.message);
        scheduleInboxRefresh({ includeThread: true }, 400);
      }
    })
    .finally(() => readRequests.delete(key));
}

async function fetchWithRetry(path, options, signal) {
  const delays = [350, 1100];
  for (let attempt = 0; ; attempt++) {
    try {
      return await api(path, 'GET', undefined, 'json', { ...options, signal });
    } catch (error) {
      if (error.name === 'AbortError' || attempt >= delays.length) throw error;
      // A search the server stopped (too slow, or too busy) would only be stopped again; the desk keeps its list.
      const retryable = (error.transient && error.code !== 'inbox_search_unavailable') || error.name === 'TypeError';
      if (!retryable) throw error;
      await sleep(delays[attempt], signal);
    }
  }
}

async function loadThread(id, { background = false, force = false } = {}) {
  if (!state.workspace || state.workspace.seat === 'limited' || id === null) return;
  if (loadingThreadId === id && !force && !threadError) return;
  let adopted = null;
  if (prefetchId === id && prefetchPromise && !force) {
    adopted = prefetchPromise;
    prefetchPromise = null;
    prefetchController = null;
    prefetchId = null;
  } else if (prefetchId === id && prefetchController) {
    prefetchController.abort();
    prefetchController = null;
    prefetchPromise = null;
    prefetchId = null;
  }
  if (!background || threadController) threadController?.abort();
  const controller = new AbortController();
  threadController = controller;
  loadingThreadId = id;
  const seq = ++threadRequestSeq;
  const requestedScope = scope;
  const path = inboxPath();
  const startedAt = Date.now();
  if (!background) threadError = null;
  inboxPresence.sync();
  try {
    let response;
    if (adopted) {
      response = await adopted;
      if (!response) response = await fetchWithRetry(`${path}/${id}`, { withHeaders: true }, controller.signal);
    } else {
      response = await fetchWithRetry(`${path}/${id}`, { withHeaders: true }, controller.signal);
    }
    const { data: thread, headers } = response;
    if (requestedScope !== scope || seq !== threadRequestSeq) return;
    if (threadController === controller) {
      threadController = null;
      loadingThreadId = null;
    }
    const callFlagAt = threadCallFlags.get(thread.id) || 0;
    const hasCall = headers.get('x-bettercom-call') === '1' || callFlagAt >= startedAt;
    cacheThread(thread, hasCall);
    restoreLiveBadge();
    if (id !== state.selected || state.view !== 'inbox') return;
    if (thread.id !== id) {
      threadCache.delete(id);
      state.selected = thread.id;
      nameShownConversation();
      showList();
    }
    threadError = null;
    state.thread = thread;
    threadFresh = true;
    showThread();
    markThreadRead(requestedScope, path, thread);
  } catch (error) {
    if (error.name === 'AbortError' || requestedScope !== scope || seq !== threadRequestSeq) return;
    if (threadController === controller) {
      threadController = null;
      loadingThreadId = null;
    }
    if (error.status === 404 && state.view === 'inbox') {
      threadCache.delete(id);
      state.conversations = state.conversations.filter(item => item.id !== id);
      if (id === conversationAtDeskLocation()) writeDeskLocation('inbox', inboxRouteParams(), true);
      choose(null);
      setPane('list');
      selectVisible();
      void refresh({ resetPage: false });
      notify(error.message);
      return;
    }
    if (error.status === 401) { workspaceControls.expired(); return; }
    if (error.status === 409) {
      drafts.clear();
      articleDrafts.clear();
      clearWorkspace();
      workspaceControls.reload();
      return;
    }
    if (id === state.selected && state.view === 'inbox' && !state.thread) {
      threadError = error.message || 'Could not load this conversation.';
      showThread();
    }
    if (!background || !threadFresh) notify(error.message || 'Could not load this conversation.');
  }
}

function prefetchThread(id) {
  if (!state.workspace || state.workspace.seat === 'limited' || !id || id === state.selected) return;
  const cached = threadCache.get(id);
  if (cached && cached.gen === inboxGeneration && Date.now() - cached.cachedAt < 15_000) return;
  if (prefetchId === id) return;
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => {
    if (!state.workspace || state.view !== 'inbox' || id === state.selected) return;
    const existing = threadCache.get(id);
    if (existing && existing.gen === inboxGeneration && Date.now() - existing.cachedAt < 15_000) return;
    prefetchController?.abort();
    const controller = new AbortController();
    prefetchController = controller;
    prefetchId = id;
    const requestedScope = scope;
    const startedGen = inboxGeneration;
    const startedAt = Date.now();
    const run = api(`${inboxPath()}/${id}`, 'GET', undefined, 'json', { signal: controller.signal, withHeaders: true })
      .then(response => {
        if (requestedScope !== scope || startedGen !== inboxGeneration) return null;
        const callFlagAt = threadCallFlags.get(response.data.id) || 0;
        cacheThread(response.data, response.headers.get('x-bettercom-call') === '1' || callFlagAt >= startedAt);
        return response;
      })
      .catch(() => null)
      .finally(() => {
        if (prefetchController === controller) {
          prefetchController = null;
          prefetchPromise = null;
          prefetchId = null;
        }
      });
    prefetchPromise = run;
  }, 90);
}

function buildInboxListUrl({ limit, offset = 0, background = false }) {
  const params = state.view === 'inbox' ? inboxSearchParams() : new URLSearchParams();
  params.set('paged', '1');
  // A refresh nobody asked for may get a word search's matches from up to 30 s ago (see searchInbox in store.mjs).
  if (background) params.set('background', '1');
  params.set('queue', state.filter);
  params.set('tab', state.tab);
  params.set('sort', state.sort);
  params.set('limit', String(limit));
  if (offset > 0) params.set('offset', String(offset));
  return `${inboxPath()}?${params}`;
}

async function loadMoreConversations() {
  if (!state.workspace || state.workspace.seat === 'limited' || loadingMore || !state.hasMore || state.view !== 'inbox') return;
  const expectedKey = inboxListKey();
  if (state.listKey !== expectedKey) return;
  const query = inboxSearchParams().toString();
  loadMoreController?.abort();
  const controller = new AbortController();
  loadMoreController = controller;
  loadingMore = true;
  showList();
  const requestedScope = scope;
  const offset = state.conversations.length;
  try {
    const result = await api(buildInboxListUrl({ limit: inboxPageSize, offset }), 'GET', undefined, 'json', { signal: controller.signal });
    if (requestedScope !== scope || state.listKey !== expectedKey || inboxListKey() !== expectedKey) return;
    const seen = new Set(state.conversations.map(item => item.id));
    let firstAdded = null;
    for (const row of result.conversations) {
      if (!seen.has(row.id)) {
        if (firstAdded === null) firstAdded = row.id;
        state.conversations.push(row);
      }
    }
    state.hasMore = Boolean(result.hasMore);
    state.total = result.total ?? state.conversations.length;
    if (result.counts) state.counts = result.counts;
    if (query && query === inboxSearchParams().toString() && Array.isArray(result.matches)) {
      state.search = { key: query, ids: new Set(result.matches) };
    }
    pendingLoadMoreFocusId = !state.hasMore ? firstAdded : null;
  } catch (error) {
    if (error.name === 'AbortError' || requestedScope !== scope) return;
    if (error.status === 401) { workspaceControls.expired(); return; }
    if (error.status === 409) {
      drafts.clear();
      articleDrafts.clear();
      clearWorkspace();
      workspaceControls.reload();
      return;
    }
    if (inboxListKey() === expectedKey) notify(error.message || 'Could not load more conversations.');
  } finally {
    if (loadMoreController === controller) {
      loadMoreController = null;
      loadingMore = false;
      if (requestedScope === scope) showList();
    }
  }
}

function scheduleInboxRefresh(options = {}, delay = 200) {
  scheduledRefreshOptions = {
    resetPage: Boolean(scheduledRefreshOptions.resetPage || options.resetPage),
    includeThread: Boolean(scheduledRefreshOptions.includeThread || options.includeThread),
    background: Boolean((scheduledRefreshOptions.background ?? true) && options.background),
  };
  clearTimeout(inboxRefreshTimer);
  inboxRefreshTimer = setTimeout(() => {
    inboxRefreshTimer = null;
    const next = scheduledRefreshOptions;
    scheduledRefreshOptions = {};
    void refresh(next);
  }, delay);
}

async function refresh(options = {}) {
  if (!state.workspace) return;
  if (state.workspace.seat === 'limited') return teammateAccess.refresh();
  // `background`: a refresh nobody asked for (new activity), which the server may answer after searches people typed.
  const { resetPage = false, includeThread = false, background = false } = options;
  if (resetPage) loadMoreController?.abort();
  if (refreshing) {
    refreshAgain = true;
    refreshAgainOptions = {
      resetPage: Boolean(refreshAgainOptions.resetPage || resetPage),
      includeThread: Boolean(refreshAgainOptions.includeThread || includeThread),
      background: Boolean((refreshAgainOptions.background ?? true) && background),
    };
    if (resetPage && listController) listController.abort();
    return;
  }
  refreshing = true;
  const token = ++activeRefreshToken;
  let nextOptions = { resetPage, includeThread, background };
  try { do {
      const currentOptions = nextOptions;
      nextOptions = {};
      refreshAgain = false;
      if (!state.workspace) break;
      const requestedScope = scope;
      const seq = ++listRequestSeq;
      const wasInbox = state.view === 'inbox';
      const query = wasInbox ? inboxSearchParams().toString() : '';
      const requestedKey = `${state.filter}|${state.tab}|${state.sort}|${query}`;
      const sameList = wasInbox && !currentOptions.resetPage && state.listKey === requestedKey;
      const prevLength = sameList ? state.conversations.length : inboxPageSize;
      const limit = currentOptions.resetPage ? inboxPageSize : Math.min(250, Math.max(inboxPageSize, prevLength));
      const refreshStartedAt = Date.now();
      listController?.abort();
      const controller = new AbortController();
      listController = controller;
      try {
        const result = await fetchWithRetry(buildInboxListUrl({ limit, offset: 0, background: currentOptions.background }), {}, controller.signal);
        if (requestedScope !== scope || seq !== listRequestSeq) continue;
        if (listController === controller) listController = null;
        restoreLiveBadge();
        if (result.user) {
          state.user = result.user;
          setAvatarElement($('#account-avatar'), state.user.name, 'avatar agent-avatar', state.user.avatarUrl);
        }
        state.members = result.members;
        state.teams = result.teams;
        inboxTeamManager.render(state.workspace, state.teams, state.members.filter(member => member.seat !== 'limited'));
        inboxStart.render(state.workspace.id, result.emailEnabled);
        conversationTagCatalog = result.conversationTagCatalog;
        conversationFields.renderCatalog(result.conversationFieldCatalog);
        inboxSavedViews.render(state.workspace, result.inboxViews);
        slaPolicies = result.slaPolicies;
        officeHoursSettings.render(state.workspace, state.teams);
        slaSettings.render(state.workspace, slaPolicies);
        state.counts = result.counts ?? null;
        const now = Date.now();
        for (const [ackId, ack] of recentReadAcks) {
          if (now - ack.at > 15_000) recentReadAcks.delete(ackId);
        }
        const rows = result.conversations.map(row => {
          const ack = recentReadAcks.get(row.id);
          if (ack && refreshStartedAt < ack.at) {
            if (state.counts) {
              if (row.status === 'open' && row.unread)
                state.counts.navUnread = Math.max(0, state.counts.navUnread - 1);
              if (row.mentionCount)
                state.counts.queues.mentions = Math.max(0, state.counts.queues.mentions - row.mentionCount);
              if (row.followNotifications)
                state.counts.queues.following = Math.max(0, state.counts.queues.following - row.followNotifications);
            }
            return { ...row, unread: 0, mentionCount: 0, followNotifications: 0 };
          }
          return row;
        });
        const keepActiveSearch = !wasInbox && state.ready && inboxSearchParams().size > 0;
        if (!keepActiveSearch) {
          if (sameList && prevLength > 250 && result.hasMore && rows.length) {
            const seen = new Set(rows.map(item => item.id));
            const boundary = rows[rows.length - 1];
            const merged = [...rows];
            for (const existing of state.conversations) {
              if (!seen.has(existing.id) && compareInboxRows(existing, boundary, state.sort) > 0) merged.push(existing);
            }
            state.conversations = merged;
            state.total = result.total ?? merged.length;
            state.hasMore = merged.length < state.total;
          } else {
            state.conversations = rows;
            state.hasMore = Boolean(result.hasMore);
            state.total = result.total ?? rows.length;
          }
          state.listKey = requestedKey;
        }
        state.ready = true;
        if (query && query === inboxSearchParams().toString()) state.search = { key: query, ids: new Set(result.matches) };
        const assignee = inboxSearchForm.elements.assignee;
        const selectedAssignee = assignee.value;
        const teammateOptions = state.members.map(member =>
          `<option value="${member.id}">${escape(member.name)}${member.id === state.user.id ? ' (you)' : ''}</option>`).join('');
        markup(assignee, `<option value="">${inboxText('Any assignee')}</option><option value="unassigned">${inboxText('Unassigned')}</option>` + teammateOptions);
        assignee.value = selectedAssignee;
        if (assignee.selectedIndex === -1) assignee.value = '';
        const follower = inboxSearchForm.elements.follower;
        const selectedFollower = follower.value;
        markup(follower, `<option value="">${inboxText('Any follower')}</option>` + teammateOptions);
        follower.value = selectedFollower;
        if (follower.selectedIndex === -1) follower.value = '';
        const tag = inboxSearchForm.elements.tag;
        const selectedTag = tag.value;
        markup(tag, '<option value="">Any tag</option>' + conversationTagCatalog.map(item =>
          `<option value="${item.id}">${escape(item.name)}${item.archived ? ' (archived)' : ''}</option>`).join(''));
        tag.value = selectedTag;
        if (tag.selectedIndex === -1) tag.value = '';
        showTeamQueues();
        if (state.view !== 'inbox') {
          showList();
          if (state.view === 'contacts') await contactDirectory.reload({ background: Boolean(currentOptions.background) });
          else if (state.view === 'team') showTeam();
        } else {
          selectVisible();
          const id = state.selected;
          if (id !== null && (state.thread?.id !== id || !threadFresh || currentOptions.includeThread)) {
            if (loadingThreadId !== id || currentOptions.includeThread) {
              void loadThread(id, { background: state.thread?.id === id, force: currentOptions.includeThread });
            }
          }
        }
      } catch (error) {
        if (error.name === 'AbortError' || requestedScope !== scope || seq !== listRequestSeq) {
          /* Superseded by a newer refresh or workspace switch. */
        } else {
          if (listController === controller) listController = null;
          if (error.status === 401) workspaceControls.expired();
          else if (error.status === 409) {
            drafts.clear();
            articleDrafts.clear();
            clearWorkspace();
            workspaceControls.reload();
          }
          else if (error.code === 'inbox_search_unavailable' && query) {
            // The server stopped this search (too slow, or too busy). A refresh nobody asked for keeps the list it
            // has; a search someone made shows no matches and says why.
            if (!currentOptions.background && query === inboxSearchParams().toString()) {
              state.search = { key: query, ids: new Set(), stopped: error.message };
              state.listKey = requestedKey;
              selectVisible();
              notify(error.message);
            }
            if (currentOptions.includeThread && state.view === 'inbox' && state.selected !== null)
              void loadThread(state.selected, { background: state.thread?.id === state.selected, force: true });
          } else if (error.status === 400 && query) {
            if (query === inboxSearchParams().toString()) {
              state.search = { key: query, ids: new Set() };
              state.listKey = requestedKey;
              selectVisible();
              notify(error.message);
            }
          } else {
            connection('offline', 'Reconnecting');
            notify(error.message || 'Could not load the inbox.');
          }
        }
      }
      if (activeRefreshToken !== token) break;
      if (refreshAgain) {
        nextOptions = refreshAgainOptions;
        refreshAgainOptions = {};
      }
    } while (refreshAgain && activeRefreshToken === token); } finally {
    if (activeRefreshToken === token) refreshing = false;
  }
}

function setTab(tab) {
  state.tab = tab;
  for (const button of $$('.tabs [role="tab"][data-status]')) {
    const current = button.dataset.status === tab;
    button.setAttribute('aria-selected', current);
    button.tabIndex = current ? 0 : -1;
  }
  $('#conversation-rows').setAttribute('aria-labelledby', statusIndependent.has(state.filter) ? 'list-title' : `tab-${tab}`);
}

let deskMoves = 0;
function writeDeskLocation(view, params = {}, replace = false) {
  const path = deskViewPaths[view] || '/desk';
  const query = new URLSearchParams(params);
  if (path === '/desk' && view !== 'inbox') query.set('view', view);
  const url = path + (query.size ? `?${query}` : '');
  if (location.pathname + location.search === url) return;
  if (!replace) deskMoves += 1;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  workspaceSettings.close();
}

// The conversation the address names in this workspace. One named in another workspace isn't this workspace's.
function conversationAtDeskLocation() {
  const { workspace, conversation } = inboxConversationAt(location);
  return workspace === null || workspace === state.workspace?.id ? conversation : null;
}

function inboxRouteParams(conversation = null) {
  return inboxRoute({ queue: state.filter, status: state.tab, workspace: state.workspace?.id ?? null, conversation });
}

function restoreDeskLocation() {
  const query = new URLSearchParams(location.search);
  const requestedView = Object.keys(deskViewPaths).find(view => deskViewPaths[view] === location.pathname) || query.get('view');
  const view = Object.hasOwn(deskViewLabels, requestedView) && requestedView !== 'office-hours' &&
    (!['site-guides', 'get-started'].includes(requestedView) || state.workspace?.role === 'owner') ? requestedView : 'inbox';
  workspaceSettings.close();
  if (view === 'inbox') {
    const queue = query.get('queue');
    const status = query.get('status');
    const validQueue = Object.hasOwn(queues, queue) || /^(?:team:)?[1-9]\d*$/.test(queue);
    resetInboxSearch();
    inboxTable.resetSelection();
    changeFilter(validQueue ? queue : 'all');
    setTab(Object.hasOwn(statuses, status) ? status : 'open');
    const conversation = conversationAtDeskLocation();
    choose(conversation);
    threadFresh = false;
    setPane(conversation === null ? 'list' : 'thread');
    if (conversation === null && inboxConversationAt(location).conversation !== null) {
      // The address names a conversation in a workspace this person can't open here: show the list instead.
      writeDeskLocation('inbox', inboxRouteParams(), true);
      notify('Conversation not found.');
    }
  }
  setView(view, { updateUrl: false });
}

function emailOpenedFromSettings() {
  return new URLSearchParams(location.search).get('from') === 'settings' || history.state?.fromSettings;
}

function setView(view, { updateUrl = true, params = {} } = {}) {
  if (state.workspace?.seat === 'limited' && view !== 'inbox') return;
  const previous = state.view;
  const emailView = view === 'email-setup';
  if (updateUrl) writeDeskLocation(view, params);
  const emailFromSettings = emailView && emailOpenedFromSettings();
  if (previous === 'email-setup' && !emailView) emailSetup.clear();
  if (previous === 'office-hours' && view !== 'office-hours') officeHoursSettings.close();
  if (view !== 'inbox') {
    inboxPresence.typing(false);
    imageLightbox.close();
  }
  collapseRail();
  state.view = view;
  replySuggestions.sync();
  $('#inbox-view').hidden = view !== 'inbox';
  $('#contacts-view').hidden = view !== 'contacts';
  $('#tickets-view').hidden = view !== 'tickets';
  $('#team-view').hidden = view !== 'team';
  $('#saved-replies-view').hidden = view !== 'saved-replies';
  $('#events-view').hidden = view !== 'events';
  $('#reports-view').hidden = view !== 'reports';
  $('#workforce-view').hidden = view !== 'workforce';
  $('#sequences-view').hidden = view !== 'sequences';
  $('#workflows-view').hidden = view !== 'workflows';
  $('#ai-agent-view').hidden = view !== 'ai-agent';
  $('#outbound-area').hidden = !['outbound', 'engagement', 'site-guides'].includes(view);
  $('#outbound-view').hidden = view !== 'outbound';
  $('#engagement-view').hidden = view !== 'engagement';
  $('#site-guides-view').hidden = view !== 'site-guides';
  $('#knowledge-view').hidden = view !== 'knowledge';
  $('#settings-view').hidden = view !== 'settings';
  $('#email-setup-view').hidden = !emailView;
  $('#office-hours-view').hidden = view !== 'office-hours';
  $('#get-started-view').hidden = view !== 'get-started';
  syncDetails();
  $('#page-title').textContent = view === 'inbox' ? inboxText('Inbox') : deskViewLabels[view];
  document.title = `${$('#page-title').textContent} · ${document.documentElement.dataset.serviceName}`;
  for (const button of $$('.nav-link[data-view]')) {
    if (button.dataset.view === view || ['engagement', 'site-guides'].includes(view) && button.dataset.view === 'outbound' ||
        (emailFromSettings || view === 'office-hours') && button.dataset.view === 'settings') button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const pageIcon = $('.nav-link[data-view][aria-current="page"] .icon');
  $('#workspace-page-icon').className = emailView ? 'icon i-mail' : view === 'get-started' ? 'icon i-check' : pageIcon?.className || 'icon i-chat';
  for (const button of $$('[data-outbound-section]')) {
    if (button.dataset.outboundSection === view) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  if (view === 'team') showTeam();
  if (previous === 'saved-replies' && view !== 'saved-replies') savedReplies.closePersonalManagement();
  if (view === 'saved-replies') savedReplies.reload();
  if (view === 'tickets') ticketView.reload();
  if (view === 'events') eventActivity.reload();
  if (view === 'reports') {
    $('#open-call-operations').hidden = state.workspace?.role !== 'owner' || !state.workspace.calls;
    reportView.reload();
  }
  if (view === 'workforce') workforceView.reload();
  if (view === 'sequences') sequenceView.reload();
  if (view === 'workflows') workflowView.reload();
  if (view === 'ai-agent') void aiAgentView.reload();
  if (view === 'outbound') outboundView.reload();
  if (view === 'engagement') engagementView.reload();
  if (view === 'site-guides') siteGuideView.reload();
  const knowledgeLoad = view === 'knowledge' ? knowledgeView.reload() : undefined;
  if (view === 'settings') workspaceSettings.open();
  else workspaceSettings.showDestination(emailFromSettings);
  if (view === 'office-hours') officeHoursSettings.open();
  if (view === 'get-started') setupGuide.open();
  setupGuide.viewChanged(view);
  if (emailView) {
    $('#email-setup-back').hidden = emailFromSettings;
    emailSetup.open(state.workspace);
    $('#email-setup-title').focus();
  }
  refresh();
  return knowledgeLoad;
}

function openConversation(id) {
  const record = state.conversations.find(item => item.id === id);
  const wasInbox = state.view === 'inbox';
  if (!wasInbox) {
    resetInboxSearch();
    changeFilter('all');
    if (record) setTab(record.status);
    setView('inbox', { params: inboxRouteParams(id) });
  } else writeDeskLocation('inbox', inboxRouteParams(id));
  const hasCached = threadCache.has(id);
  choose(id);
  setPane('thread');
  showList();
  void loadThread(id, { background: hasCached });
}

function changeFilter(filter) {
  state.filter = filter;
  $('#list-title').textContent = queueTitle(filter);
  $('.tabs').hidden = statusIndependent.has(filter);
  setTab(state.tab);
}

function openQueue(filter) {
  closeQueuesOverlay();
  resetInboxSearch();
  inboxTable.resetSelection();
  if (state.view !== 'inbox') setTab('open');
  changeFilter(filter);
  if (state.view !== 'inbox') setView('inbox', { params: inboxRouteParams() });
  else writeDeskLocation('inbox', inboxRouteParams());
  setPane('list');
  selectVisible();
  refresh({ resetPage: true });
}

function syncDetails() {
  const threadVisible = state.view === 'inbox' && state.selected !== null &&
    (!compactInbox.matches || document.body.dataset.pane === 'thread');
  const visible = threadVisible && (state.details ?? (!(tightDetails.matches && !compactInbox.matches) && !overlayDetails.matches && $('#inbox-view').dataset.inboxLayout !== 'table'));
  $('#details-panel').hidden = !visible;
  $('#show-details').hidden = visible;
  $('#thread-duplicate-contact').hidden = visible || !state.thread?.possibleDuplicates?.length;
  inboxPresence.sync();
}

// The Inboxes column. In a wide window it is a column, and hiding it is remembered in this browser. In a tight one it
// opens over the conversation list, until an inbox is chosen. The single-column layout always shows it above the list.
const queuesPreference = 'plentychat-inboxes-column';
let queuesHidden = false;
try { queuesHidden = localStorage.getItem(queuesPreference) === 'hidden'; } catch { /* The column starts shown. */ }
let queuesOverlay = false;

function queuesOpen() {
  return compactInbox.matches || (tightQueues.matches ? queuesOverlay : !queuesHidden);
}

function syncQueues() {
  const toggle = $('#toggle-queues');
  // An older page, loaded while a new release was going out, has no button to bring the column back.
  if (!toggle) return;
  if (!tightQueues.matches) queuesOverlay = false;
  const open = queuesOpen();
  $('#inbox-view').dataset.queues = !open ? 'hidden' : queuesOverlay ? 'overlay' : 'column';
  toggle.setAttribute('aria-expanded', open);
  toggle.title = open ? 'Hide inboxes' : 'Show inboxes';
  toggle.setAttribute('aria-label', toggle.title);
}

function setQueuesOpen(open) {
  if (tightQueues.matches) queuesOverlay = open;
  else {
    queuesHidden = !open;
    try { localStorage.setItem(queuesPreference, open ? 'shown' : 'hidden'); } catch { /* The choice lasts for this tab. */ }
  }
  syncQueues();
}

function closeQueuesOverlay() {
  if (!queuesOverlay) return;
  const focused = $('#queue-panel').contains(document.activeElement);
  queuesOverlay = false;
  syncQueues();
  if (focused) $('#toggle-queues').focus();
}

// Focuses a control in the Inboxes column, or the button that shows the column while it is hidden.
function focusInQueues(control) {
  ((control.getClientRects().length ? null : $('#toggle-queues')) ?? control).focus();
}

function setDetailsOpen(open) {
  state.details = open;
  syncDetails();
  $(open ? '#hide-details' : '#show-details').focus();
}

$('#thread-duplicate-contact').addEventListener('click', () => {
  setDetailsOpen(true);
  const duplicates = $('#details-content .contact-duplicates');
  if (!duplicates) return;
  duplicates.open = true;
  duplicates.querySelector('summary').focus();
});

function setPane(pane) {
  document.body.dataset.pane = pane;
  syncDetails();
}

function syncThreadControls() {
  const disabled = changing || !state.thread;
  for (const control of $$('#snooze-menu button, #snooze-menu input, #resolve-thread, [data-thread-priority], #details-content select, #claim-conversation')) control.disabled = disabled;
}

async function updateThread(changes, claim = false) {
  const id = state.selected;
  if (id === null || changing || !state.workspace) return;
  const requestedScope = scope;
  changing = true;
  syncThreadControls();
  try {
    const path = `${inboxPath()}/${id}`;
    const thread = await (claim ? api(path + '/claim', 'POST', {}) : api(path, 'PATCH', changes));
    if (requestedScope !== scope) return;
    cacheThread(thread);
    const row = state.conversations.find(record => record.id === id);
    if (row) Object.assign(row, changes, { status: thread.status, snoozedUntil: thread.snoozedUntil, assignee: thread.assignee, teamId: thread.teamId });
    // A status change (close, reopen, waiting, snooze) keeps the teammate on the tab they were working in. The
    // conversation leaves that tab's list but stays open, since the address still names it.
    if (state.selected === id && state.view === 'inbox') {
      state.thread = thread;
      threadFresh = true;
      showThread();
    }
    selectVisible();
    refresh();
  } catch (error) {
    if (requestedScope !== scope) return;
    if (error.status === 409 || error.status === 401) refresh();
    if (state.thread) { rendered.delete($('#details-content')); showThread(); }
    notify(error.message);
  } finally {
    changing = false;
    syncThreadControls();
  }
}

function collapseRail() {
  rail.removeAttribute('data-expanded');
}

rail.addEventListener('pointerenter', event => {
  if (event.pointerType === 'touch') return;
  pointerOverRail = true;
  rail.dataset.expanded = '';
});
rail.addEventListener('pointerleave', event => {
  if (event.pointerType === 'touch') return;
  pointerOverRail = false;
  if (!rail.querySelector(':focus-visible')) collapseRail();
});
rail.addEventListener('focusin', event => {
  if (event.target.matches(':focus-visible')) rail.dataset.expanded = '';
});
rail.addEventListener('focusout', event => {
  if (!pointerOverRail && !rail.contains(event.relatedTarget)) collapseRail();
});
rail.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || $('#account').open || !rail.hasAttribute('data-expanded')) return;
  event.stopPropagation();
  collapseRail();
});
window.addEventListener('blur', () => {
  pointerOverRail = false;
  collapseRail();
});

for (const button of $$('.nav-link[data-view]')) button.addEventListener('click', () => {
  if (button.dataset.view === 'inbox') {
    setPane('list');
    setView('inbox', { params: inboxRouteParams() });
  } else setView(button.dataset.view);
});
$('#outbound-navigation').addEventListener('click', event => {
  const button = event.target.closest('[data-outbound-section]');
  if (!button) return;
  if (button.dataset.outboundSection === 'outbound') outboundView.closeEditor();
  setView(button.dataset.outboundSection);
});
// Attribute rows show an empty date's mask in the quiet "Not set" color.
document.addEventListener('input', ({ target }) => {
  if (target.matches?.('.desk-attribute-rows input:is([type="date"], [type="datetime-local"])')) target.toggleAttribute('data-empty', !target.value);
});
document.addEventListener('click', event => {
  const actionMenu = event.target.closest('.desk-actions-items')?.parentElement;
  for (const menu of $$('.desk-actions-menu[open]')) {
    if (actionMenu === menu) {
      menu.open = false;
      menu.querySelector('summary').focus();
    } else if (!menu.contains(event.target)) menu.open = false;
  }
}, true);
document.addEventListener('keydown', event => {
  const menu = event.key === 'Escape' && event.target.closest('.desk-actions-menu[open]');
  if (!menu) return;
  event.preventDefault();
  menu.open = false;
  menu.querySelector('summary').focus();
});
for (const button of $$('.tabs [role="tab"][data-status]')) button.addEventListener('click', () => {
  inboxTable.resetSelection();
  setTab(button.dataset.status);
  writeDeskLocation('inbox', inboxRouteParams());
  selectVisible();
  refresh({ resetPage: true });
});
$('.tabs').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const buttons = $$('.tabs [role="tab"][data-status]');
  const position = buttons.indexOf(document.activeElement);
  const target = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (position + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
  buttons[target].click();
  buttons[target].focus();
});
$('.queue-panel').addEventListener('click', event => {
  const button = event.target.closest('[data-filter]');
  if (button) openQueue(button.dataset.filter);
});
$('#team-results').addEventListener('click', event => {
  const button = event.target.closest('[data-member]');
  if (button) openQueue(Number(button.dataset.member) === state.user.id ? 'mine' : button.dataset.member);
});
const sortMenu = $('#sort-menu');
const priorityMenu = $('#priority-menu');
const snoozeMenu = $('#snooze-menu');
for (const button of $$('[data-sort]')) button.addEventListener('click', () => {
  state.sort = button.dataset.sort;
  sortMenu.toggleAttribute('data-sorted', state.sort !== 'newest');
  for (const option of $$('[data-sort]')) option.setAttribute('aria-pressed', option === button);
  sortMenu.open = false;
  sortMenu.querySelector('summary').focus();
  showList();
  $('#conversation-rows').scrollTop = 0;
  refresh({ resetPage: true });
});
document.addEventListener('click', event => {
  if (!sortMenu.contains(event.target)) sortMenu.open = false;
  if (!priorityMenu.contains(event.target)) priorityMenu.open = false;
  if (!snoozeMenu.contains(event.target)) snoozeMenu.open = false;
});
function updateInboxSearch(delay = 0) {
  clearTimeout(searchTimer);
  inboxTable.resetSelection();
  if (conversationAtDeskLocation() !== null) writeDeskLocation('inbox', inboxRouteParams(), true);
  selectVisible();
  if (delay) searchTimer = setTimeout(() => refresh({ resetPage: true }), delay);
  else refresh({ resetPage: true });
}
$('#search').addEventListener('input', () => updateInboxSearch(180));
inboxSearchForm.addEventListener('change', () => updateInboxSearch());
inboxSearchForm.addEventListener('submit', event => {
  event.preventDefault();
  updateInboxSearch();
});
$('#inbox-clear-search').addEventListener('click', () => {
  resetInboxSearch();
  updateInboxSearch();
  $('#search').focus();
});
for (const selector of ['#conversation-rows', '#contacts-results']) $(selector).addEventListener('click', event => {
  if (event.target.closest('#inbox-load-more')) {
    void loadMoreConversations();
    return;
  }
  const button = event.target.closest('[data-conversation]');
  if (button) openConversation(Number(button.dataset.conversation));
});
$('#conversation-rows').addEventListener('pointerover', event => {
  if (event.pointerType === 'touch') return;
  const button = event.target.closest('[data-conversation]');
  if (button) prefetchThread(Number(button.dataset.conversation));
});
$('#conversation-rows').addEventListener('focusin', event => {
  const button = event.target.closest('[data-conversation]');
  if (button) prefetchThread(Number(button.dataset.conversation));
});
$('#conversation-rows').addEventListener('scroll', event => {
  const list = event.currentTarget;
  if (state.hasMore && !loadingMore && list.scrollHeight - list.scrollTop - list.clientHeight < 200) {
    void loadMoreConversations();
  }
});
$('#back-to-list').addEventListener('click', () => {
  writeDeskLocation('inbox', inboxRouteParams());
  setPane('list');
  $('#conversation-rows [aria-current]')?.focus();
});
$('#show-details').addEventListener('click', () => setDetailsOpen(true));
$('#hide-details').addEventListener('click', () => setDetailsOpen(false));
compactInbox.addEventListener('change', syncDetails);
overlayDetails.addEventListener('change', syncDetails);
tightDetails.addEventListener('change', syncDetails);
tightQueues.addEventListener('change', syncQueues);
compactInbox.addEventListener('change', syncQueues);
$('#toggle-queues')?.addEventListener('click', () => setQueuesOpen(!queuesOpen()));
// Before the click reaches what it was on: a link to a setting in the column opens it, and must not close it again.
document.addEventListener('click', event => {
  if (queuesOverlay && !event.target.closest('#queue-panel, #toggle-queues, dialog')) closeQueuesOverlay();
}, true);
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented || !queuesOverlay || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  closeQueuesOverlay();
  $('#toggle-queues').focus();
});
syncQueues();
function submitSnooze(changes) {
  snoozeMenu.open = false;
  $('#wait-thread').focus();
  updateThread(changes);
}
for (const button of $$('[data-snooze-hours]')) button.addEventListener('click', () =>
  submitSnooze({ status: 'waiting', snoozedUntil: Date.now() + Number(button.dataset.snoozeHours) * 3_600_000 }));
$('#thread-snooze-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = event.target.elements.snooze;
  const until = Date.parse(input.value);
  if (until <= Date.now()) {
    input.setCustomValidity('Choose a future snooze time.');
    input.reportValidity();
    return;
  }
  submitSnooze({ status: 'waiting', snoozedUntil: until });
});
$('#thread-snooze-form').addEventListener('input', event => event.target.setCustomValidity(''));
$('#wait-without-deadline').addEventListener('click', () => submitSnooze({ status: 'waiting' }));
$('#cancel-snooze').addEventListener('click', () => submitSnooze({ status: 'open' }));
$('#resolve-thread').addEventListener('click', () => updateThread({ status: state.thread?.status === 'resolved' ? 'open' : 'resolved' }));
for (const button of $$('[data-thread-priority]')) button.addEventListener('click', () => {
  priorityMenu.open = false;
  $('#priority-summary').focus();
  updateThread({ priority: button.dataset.threadPriority });
});
$('#details-content').addEventListener('change', event => {
  if (event.target.matches('[data-conversation-field]') && state.thread)
    saveConversationField(event.target, state.thread.id);
  if (event.target.id === 'thread-status') updateThread({ status: event.target.value });
  if (event.target.id === 'thread-assignee') updateThread({ assignee: Number(event.target.value) || null });
  if (event.target.id === 'thread-team') updateThread({ teamId: Number(event.target.value) || null });
  if (event.target.id === 'thread-sla' && state.thread) {
    const control = event.target;
    const id = state.thread.id;
    const requestedScope = scope;
    control.disabled = true;
    api(`${inboxPath()}/${id}/sla`, 'PATCH', { policyId: Number(control.value) || null })
      .then(updated => {
        if (scope !== requestedScope) return;
        cacheThread(updated);
        if (state.selected === id) {
          state.thread = updated;
          threadFresh = true;
          showThread();
        }
      })
      .catch(error => { if (scope === requestedScope) notify(error.message); })
      .finally(() => {
        control.disabled = false;
        if (scope === requestedScope) refresh({ includeThread: state.selected === id });
      });
  }
  if (event.target.id === 'add-conversation-tag' && event.target.value)
    updateConversationTag(event.target, Number(event.target.value), true);
});
async function saveConversationField(input, id) {
  const requestedScope = scope;
  try {
    const update = conversationFields.saveValue(id, input);
    input.disabled = true;
    const { fields } = await update;
    if (requestedScope !== scope) return;
    if (state.thread?.id === id) {
      state.thread.conversationFields = fields;
      cacheThread(state.thread);
      showThread();
    } else threadCache.delete(id);
  } catch (error) {
    if (requestedScope === scope && state.thread?.id === id) {
      notify(error.message);
      refresh({ includeThread: true });
    }
  } finally { input.disabled = false; }
}
$('#details-content').addEventListener('submit', async event => {
  if (event.target.id !== 'launch-inbox-workflow') return;
  event.preventDefault();
  const control = event.submitter;
  if (!state.thread || control.disabled) return;
  const id = state.thread.id;
  const requestedScope = scope;
  control.disabled = true;
  try {
    const workflowId = Number(event.target.elements.workflow.value);
    const thread = await api(`${inboxPath()}/${id}/workflow`, 'POST', { workflowId });
    if (requestedScope !== scope) return;
    cacheThread(thread);
    if (state.thread?.id === id) {
      state.thread = thread;
      threadFresh = true;
      showThread();
      notify('Workflow completed.');
    }
    await refresh();
  } catch (error) {
    if (requestedScope === scope) notify(error.message);
  } finally {
    control.disabled = false;
  }
});
async function updateConversationTag(control, tagId, enabled, messageId) {
  if (!state.thread || control.disabled) return;
  const id = state.thread.id;
  const requestedScope = scope;
  control.disabled = true;
  try {
    const { tags } = await api(`${inboxPath()}/${id}/tags`, 'POST', { tagId, enabled, messageId });
    if (requestedScope !== scope) return;
    if (state.thread?.id === id) {
      if (messageId === undefined) state.thread.conversationTags = tags;
      else {
        const message = state.thread.messages.find(item => item.id === messageId);
        if (message) message.tags = tags;
      }
      cacheThread(state.thread);
      showThread();
    } else threadCache.delete(id);
    await refresh();
  } catch (error) {
    if (requestedScope === scope) notify(error.message);
  } finally {
    control.disabled = false;
    if (enabled) control.value = '';
  }
}
$('#message-stream').addEventListener('change', event => {
  const control = event.target.closest('select[data-tag-message]');
  if (control?.value) updateConversationTag(control, Number(control.value), true, Number(control.dataset.tagMessage));
});
$('#message-stream').addEventListener('click', event => {
  const control = event.target.closest('button[data-message-tag]');
  if (control) updateConversationTag(control, Number(control.dataset.messageTag), false, Number(control.dataset.tagMessage));
});
$('#details-content').addEventListener('click', async event => {
  const appointment = event.target.closest('[data-cancel-appointment]');
  if (appointment && state.thread && !appointment.disabled) {
    if (!window.confirm('Cancel this appointment and release its seat?')) return;
    const requestedScope = scope;
    const thread = state.thread.id;
    const booking = Number(appointment.dataset.cancelAppointment);
    appointment.disabled = true;
    try {
      const updated = await api(`${inboxPath()}/${thread}/scheduling/${booking}`, 'DELETE');
      if (requestedScope !== scope) return;
      cacheThread(updated);
      if (state.selected === thread) {
        state.thread = updated;
        threadFresh = true;
        showThread();
        $('#inbox-scheduling-title')?.focus();
      }
      notify('Appointment canceled.');
    } catch (failure) {
      if (requestedScope === scope) notify(failure.message);
    } finally { appointment.disabled = false; }
    return;
  }
  const follow = event.target.closest('#follow-conversation');
  if (follow && state.thread && !follow.disabled) {
    const requestedScope = scope;
    const id = state.thread.id;
    follow.disabled = true;
    try {
      const updated = await api(`${inboxPath()}/${id}/follow`, 'PATCH', { following: !state.thread.following });
      if (requestedScope !== scope) return;
      cacheThread(updated);
      if (state.selected === id) {
        state.thread = updated;
        threadFresh = true;
        showThread();
      }
      refresh();
    } catch (error) {
      if (requestedScope === scope) notify(error.message);
    } finally { follow.disabled = false; }
    return;
  }
  const removeTag = event.target.closest('[data-remove-conversation-tag]');
  if (removeTag) {
    updateConversationTag(removeTag, Number(removeTag.dataset.removeConversationTag), false);
    return;
  }
  if (event.target.closest('#claim-conversation')) {
    updateThread({}, true);
    return;
  }
  if (!event.target.closest('.copy-email') || !state.thread) return;
  try { await navigator.clipboard.writeText(state.thread.email); notify('Email copied'); }
  catch { notify('Could not copy the email address.'); }
});

const reply = $('#reply');
const useCommandForReply = /Mac|iPhone|iPad/.test(navigator.platform);
const replyShortcut = useCommandForReply ? 'Meta+Enter' : 'Alt+Enter';
const replyHint = useCommandForReply
  ? 'Command + Return to send · Return for a new line'
  : 'Alt + Enter to send · Enter for a new line';
const replyArticles = $('#reply-articles');
const replyFiles = $('#reply-files');
const replyFileInput = $('#reply-file-input');
const replyForm = $('#reply-form');
// Files waiting to go out with the next public reply, per conversation: { file, url } where url previews an image.
const fileDrafts = new Map();
const replyImageTypes = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const replyImageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const replyDocumentExtensions = new Set(['pdf', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx']);
const replyFileLimit = 10;
const replyFileBytes = 10 * 1024 * 1024;
function fileExtension(name) {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() || '';
}
function fileSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
}
const attachableChannel = () => ['chat', 'email'].includes(state.thread?.channel);
const canAttach = () => mode === 'reply' && attachableChannel() && !reply.disabled;
const fitsContent = CSS.supports('field-sizing', 'content');

// Shown once a reply nears what its channel can carry, so a long answer isn't cut off or refused by surprise.
function showReplyLength() {
  const { used, max, unit } = replyLength(reply.value, mode === 'note' ? undefined : state.thread?.channel);
  const label = $('#reply-length');
  if (!label) return; // An older page, loaded while a new release was going out.
  label.hidden = used < max * 0.9;
  label.dataset.over = used > max;
  label.textContent = label.hidden ? '' : `${used.toLocaleString()} / ${max.toLocaleString()} ${unit}`;
}

// The reply box grows with its text up to the height CSS allows. Browsers without field-sizing get the same from here.
function fitReply() {
  showReplyLength();
  replySuggestions.sync();
  if (fitsContent) return;
  reply.style.setProperty('height', 'auto');
  reply.style.setProperty('height', reply.scrollHeight + 'px');
}

function replyFile(file, name = file.name) {
  const named = name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified });
  return { file: named, url: replyImageExtensions.has(fileExtension(name)) ? URL.createObjectURL(named) : null };
}

function releaseFiles(items) {
  for (const item of items) if (item.url) URL.revokeObjectURL(item.url);
}

function uniqueName(name, taken) {
  if (!taken.has(name)) return name;
  const extension = fileExtension(name);
  const base = extension ? name.slice(0, -extension.length - 1) : name;
  for (let count = 2; ; count++) {
    const next = `${base}-${count}${extension ? '.' + extension : ''}`;
    if (!taken.has(next)) return next;
  }
}

function addReplyFiles(list, pasted = false) {
  const id = state.selected;
  if (id === null || sending || !state.thread) return;
  if (!canAttach()) {
    notify(mode === 'note' ? 'Internal notes can’t include attachments. Switch to Reply to send a file.'
      : 'Attachments can be sent in Messenger and email replies.');
    return;
  }
  const chat = state.thread.channel === 'chat';
  const current = fileDrafts.get(id) || [];
  const taken = new Set(current.map(item => item.file.name));
  const now = new Date();
  const stamp = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(part => String(part).padStart(2, '0')).join('') + '-' +
    [now.getHours(), now.getMinutes(), now.getSeconds()].map(part => String(part).padStart(2, '0')).join('');
  const added = [];
  for (const raw of list) {
    let name = raw.name || '';
    // Pasted screenshots arrive as "image.png" or with no name at all.
    if (replyImageTypes[raw.type] && (pasted || !fileExtension(name)))
      name = pasted ? `pasted-image-${stamp}.${replyImageTypes[raw.type]}` : `${name || 'image'}.${replyImageTypes[raw.type]}`;
    const extension = fileExtension(name);
    if (!replyImageExtensions.has(extension) && (chat ? extension !== 'pdf' : !replyDocumentExtensions.has(extension))) {
      notify(chat ? 'Messenger replies can include PDFs and PNG, JPEG, GIF and WebP images.'
        : `${name || 'This file'} can’t be attached. Attach images, PDFs, text, CSV, Word, Excel or PowerPoint files.`);
      continue;
    }
    if (!raw.size) { notify(`${name} is empty.`); continue; }
    if (name.length > 160) { notify('Use attachment names of up to 160 characters.'); continue; }
    name = uniqueName(name, taken);
    taken.add(name);
    added.push(replyFile(raw, name));
  }
  if (!added.length) return;
  const next = [...current, ...added];
  const problem = next.length > replyFileLimit ? 'Attach up to 10 files to a reply.'
    : next.reduce((total, item) => total + item.file.size, 0) > replyFileBytes ? 'Attachments can add up to 10 MB per reply.' : '';
  if (problem) {
    releaseFiles(added);
    notify(problem);
    return;
  }
  fileDrafts.set(id, next);
  syncComposer();
}

function restoredFile(filename, data) {
  const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
  const extension = fileExtension(filename);
  const type = Object.keys(replyImageTypes).find(key => replyImageTypes[key] === (extension === 'jpeg' ? 'jpg' : extension)) || '';
  return replyFile(new File([bytes], filename, { type }));
}

const encodeReplyFile = ({ file }) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve({ filename: file.name, data: String(reader.result).split(',')[1] || '' });
  reader.onerror = () => reject(new Error(`${file.name} could not be read. Attach it again.`));
  reader.readAsDataURL(file);
});

const savedReplies = initSavedReplies({
  api, escape, composer: reply, notice: notify,
  openLibrary: () => setView('saved-replies'),
  currentDraft() {
    const thread = state.thread;
    if (!thread || thread.id !== state.selected || state.view !== 'inbox') return null;
    return {
      key: `${scope}:${thread.id}:${mode}`,
      first_name: thread.name.split(/\s+/)[0],
      customer_name: thread.name,
      agent_name: state.user.name,
      workspace_name: state.workspace.name,
    };
  },
});
const replySuggestions = initReplySuggestions({
  api, composer: reply,
  conversation() {
    const { thread } = state;
    if (!thread || thread.id !== state.selected || state.view !== 'inbox' || mode !== 'reply' || reply.disabled || sending ||
        thread.status === 'resolved' || thread.aiState === 'active' || thread.parentThread || thread.pendingReplies?.length) return null;
    return { path: `${inboxPath()}/${thread.id}`, messages: chronologicalMessages(thread) };
  },
});
const mentionList = $('#mention-options');
let suggestions = [];
let mentionIndex = 0;
const draftKey = (id, kind = mode) => `${id}:${kind}`;
const isChatReply = () => mode === 'reply' && state.thread?.channel === 'chat';
const canShareArticle = () => state.thread && state.view === 'inbox' && !sending;

function setComposeMode(next) {
  inboxPresence.typing(false);
  mode = next;
  syncComposer();
  reply.value = drafts.get(draftKey(state.selected)) || '';
  fitReply();
  hideMentions();
  savedReplies.hideInline();
}

function syncComposer() {
  const note = mode === 'note';
  const relayBlocked = renderRelayComposer(state.thread, note, sending);
  const canRecord = !note && !relayBlocked && state.thread?.channel === 'whatsapp' && state.thread.channelRelay?.freeform && state.workspace;
  relayVoiceNotes.select(canRecord ? `${inboxPath()}/${state.thread.id}/voice-notes` : undefined, state.user?.id, sending);
  const unavailable = !state.thread || relayBlocked;
  reply.disabled = unavailable;
  $('#send-reply').disabled = sending || unavailable;
  const address = note ? null : state.thread?.emailRecipient;
  const copies = note ? [] : state.thread?.emailParticipants || [];
  const recipient = $('#reply-email-participant');
  const previousRecipient = state.thread && recipient.dataset.thread === String(state.thread.id) ? recipient.value : '';
  recipient.dataset.thread = state.thread?.id ?? '';
  markup(recipient, '<option value="">Chat only</option>' + copies.map(row => `<option value="${row.id}">${escape(row.address)}</option>`).join(''));
  recipient.value = copies.some(row => String(row.id) === previousRecipient) ? previousRecipient : '';
  $('#reply-email-participant-field').hidden = !copies.length;
  const email = $('#email-reply-address');
  email.hidden = !address;
  email.textContent = address ? 'To ' + address : '';
  const quote = note ? null : state.thread?.messages.find(message => message.id === replyTargets.get(state.selected));
  $('#quote-latest-customer').disabled = !state.thread?.messages.some(message => message.sender === 'customer');
  $('#reply-quote').hidden = !quote;
  if (quote) {
    const name = quote.sender === 'customer' ? state.thread.name : quote.authorName || 'Support';
    $('#reply-quote-heading').textContent = 'Replying to ' + name;
    $('#reply-quote-text').textContent = quote.body.slice(0, 600) || quote.articles?.[0]?.title || quote.uploads?.[0]?.caption || quote.uploads?.[0]?.filename || quote.attachments?.[0]?.name || 'Message';
  }
  $('#reply-form').dataset.composeMode = mode;
  for (const button of $$('.compose-mode')) button.setAttribute('aria-pressed', button.dataset.mode === mode);
  reply.placeholder = note ? 'Write an internal note. Type @ to mention a teammate or team…' : address ? 'Write an email reply…' : 'Write a reply…';
  reply.setAttribute('aria-label', inboxText(note ? 'Write an internal note' : address ? 'Write an email reply' : 'Write a reply'));
  markup($('#send-reply'), note ? 'Add note' : `${address ? 'Send email' : recipient.value ? 'Send chat and email' : 'Send'} ${icon('send')}`);
  $('#send-reply').setAttribute('aria-label', note ? 'Add note' : address ? 'Send email' : recipient.value ? 'Send chat and email' : 'Send reply');
  $('#send-reply').setAttribute('aria-keyshortcuts', note ? 'Control+Enter Meta+Enter' : replyShortcut);
  showReplyLength();
  $('#composer-hint').textContent = note ? 'Visible to teammates only' : replyHint;
  const articles = isChatReply() ? articleDrafts.get(state.selected) || [] : [];
  const attachable = !note && attachableChannel();
  const files = attachable ? fileDrafts.get(state.selected) || [] : [];
  const attach = $('#attach-reply-file');
  attach.hidden = !attachable;
  attach.disabled = sending || unavailable;
  replyFileInput.accept = state.thread?.channel === 'email'
    ? '.png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.csv,.doc,.docx,.xls,.xlsx,.ppt,.pptx' : 'image/png,image/jpeg,image/gif,image/webp,application/pdf,.pdf';
  replyFiles.hidden = !files.length;
  markup(replyFiles, files.map((item, index) => `<li class="reply-file">${item.url ? `<img src="${escape(item.url)}" alt="">`
    : `<span class="reply-file-type" aria-hidden="true">${escape(fileExtension(item.file.name).toUpperCase())}</span>`}
    <span class="reply-file-text"><strong title="${escape(item.file.name)}">${escape(item.file.name)}</strong><small>${fileSize(item.file.size)}</small></span>
    <button class="button icon-button" type="button" data-remove-file="${index}" aria-label="Remove ${escape(item.file.name)}">${icon('close')}</button>
  </li>`).join(''));
  reply.required = !articles.length && !files.length;
  replyArticles.hidden = !articles.length;
  markup(replyArticles, articles.map((entry, index) => `<div class="reply-article">
    <a class="article-card" href="${escape(entry.path)}" target="_blank" rel="noopener">${articleCardContent(entry)}</a>
    <button class="button icon-button" type="button" data-remove-article="${index}" aria-label="Remove ${escape(entry.title)}">${icon('close')}</button>
  </div>`).join(''));
  replySuggestions.sync();
}

function chooseReplyTarget(id) {
  if (!id || !state.thread || sending) return;
  replyTargets.set(state.selected, id);
  setComposeMode('reply');
  reply.focus();
}
const imageLightbox = (() => {
  const dialog = $('#image-lightbox');
  const name = $('#image-lightbox-name');
  const count = $('#image-lightbox-count');
  const zoomButton = $('#image-lightbox-zoom');
  const download = $('#image-lightbox-download');
  const stage = $('#image-lightbox-stage');
  const viewport = $('#image-lightbox-viewport');
  const img = $('#image-lightbox-img');
  const status = $('#image-lightbox-status');
  const prev = $('#image-lightbox-prev');
  const next = $('#image-lightbox-next');
  const caption = $('#image-lightbox-caption');
  let items = [];
  let index = 0;
  let zoomed = false;
  let trigger = null;
  let triggerSrc = '';
  let serial = 0;
  let backdropDown = false;

  function zoomDimensions() {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh) return null;
    const rect = img.getBoundingClientRect();
    const downscaled = rect.width > 0 && rect.height > 0 && (nw > rect.width * 1.05 || nh > rect.height * 1.05);
    if (downscaled) return { width: nw, height: nh };
    const scale = Math.min(2, Math.max(1.25, 4096 / Math.max(nw, nh)));
    return { width: Math.max(1, Math.round(nw * scale)), height: Math.max(1, Math.round(nh * scale)) };
  }

  function setZoom(nextZoomed) {
    if (nextZoomed) {
      if (zoomed) return;
      const dims = zoomDimensions();
      if (!dims) return;
      img.setAttribute('width', String(dims.width));
      img.setAttribute('height', String(dims.height));
      zoomed = true;
      viewport.tabIndex = 0;
    } else {
      if (document.activeElement === viewport) dialog.focus({ preventScroll: true });
      viewport.tabIndex = -1;
      img.removeAttribute('width');
      img.removeAttribute('height');
      zoomed = false;
    }
    dialog.dataset.zoomed = zoomed ? 'true' : 'false';
    zoomButton.textContent = zoomed ? 'Fit to screen' : 'Zoom in';
    zoomButton.setAttribute('aria-pressed', String(zoomed));
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
  }

  function isBackdropHit(event) {
    const target = event.target;
    if (target === dialog || target === stage) return true;
    if (target !== viewport) return false;
    const rect = viewport.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX < rect.left + viewport.clientWidth
      && event.clientY >= rect.top && event.clientY < rect.top + viewport.clientHeight;
  }

  function show(nextIndex) {
    if (!items.length) return;
    index = ((nextIndex % items.length) + items.length) % items.length;
    const item = items[index];
    const token = ++serial;
    setZoom(false);
    name.textContent = item.name;
    count.textContent = `${index + 1} of ${items.length}`;
    count.hidden = items.length <= 1;
    prev.hidden = next.hidden = items.length <= 1;
    if (document.activeElement === zoomButton || document.activeElement === download) dialog.focus({ preventScroll: true });
    download.hidden = true;
    download.removeAttribute('href');
    download.removeAttribute('download');
    caption.textContent = item.caption;
    caption.hidden = !item.caption;
    zoomButton.disabled = true;
    img.hidden = true;
    img.onload = img.onerror = null;
    img.removeAttribute('src');
    status.textContent = 'Loading image…';
    status.hidden = false;
    img.alt = item.caption || item.name;
    if (!item.src) {
      status.textContent = 'This image could not be loaded.';
      return;
    }
    img.onload = () => {
      if (token !== serial || !dialog.open) return;
      status.hidden = true;
      img.hidden = false;
      zoomButton.disabled = false;
      download.href = item.download;
      download.setAttribute('download', item.name);
      download.hidden = false;
    };
    img.onerror = () => {
      if (token !== serial || !dialog.open) return;
      img.hidden = true;
      zoomButton.disabled = true;
      download.hidden = true;
      download.removeAttribute('href');
      download.removeAttribute('download');
      status.textContent = 'This image could not be loaded.';
      status.hidden = false;
    };
    img.src = item.src;
  }

  function open(button) {
    const triggers = [...$('#message-stream').querySelectorAll('[data-open-image]')];
    items = triggers.map(el => ({
      src: el.dataset.openImage,
      download: el.dataset.imageDownload || el.dataset.openImage,
      name: el.dataset.imageName || 'Image',
      caption: el.dataset.imageCaption || '',
    }));
    if (!items.length) return;
    trigger = button;
    triggerSrc = button.dataset.openImage || '';
    const startIndex = triggers.indexOf(button);
    if (!dialog.open) dialog.showModal();
    show(startIndex >= 0 ? startIndex : 0);
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  zoomButton.addEventListener('click', () => {
    if (zoomButton.disabled) return;
    setZoom(!zoomed);
  });
  img.addEventListener('click', () => {
    if (zoomButton.disabled) return;
    setZoom(!zoomed);
    (zoomed ? viewport : dialog).focus({ preventScroll: true });
  });
  prev.addEventListener('click', () => show(index - 1));
  next.addEventListener('click', () => show(index + 1));
  dialog.addEventListener('pointerdown', event => {
    backdropDown = event.button === 0 && isBackdropHit(event);
  });
  dialog.addEventListener('click', event => {
    const shouldClose = backdropDown && isBackdropHit(event);
    backdropDown = false;
    if (shouldClose) close();
  });
  document.addEventListener('keydown', event => {
    if (!dialog.open || event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
    const target = event.target instanceof Element ? event.target : null;
    const activeDialog = target?.closest('dialog[open]');
    if (activeDialog && activeDialog !== dialog) return;
    if (target?.closest('input, textarea, select, [contenteditable]')) return;
    const panningX = zoomed && target === viewport && viewport.scrollWidth > viewport.clientWidth;
    if (event.key === 'ArrowLeft' && items.length > 1 && !panningX) { event.preventDefault(); show(index - 1); }
    else if (event.key === 'ArrowRight' && items.length > 1 && !panningX) { event.preventDefault(); show(index + 1); }
    else if ((event.key === 'z' || event.key === 'Z' || event.key === '+' || event.key === '=') && !zoomButton.disabled) {
      event.preventDefault();
      setZoom(event.key === '+' || event.key === '=' ? true : !zoomed);
      if (zoomed && document.activeElement === dialog) viewport.focus({ preventScroll: true });
    } else if ((event.key === '-' || event.key === '0') && zoomed) {
      event.preventDefault();
      setZoom(false);
    }
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    serial++;
    items = [];
    zoomed = false;
    backdropDown = false;
    viewport.tabIndex = -1;
    delete dialog.dataset.zoomed;
    img.onload = img.onerror = null;
    img.removeAttribute('src');
    img.removeAttribute('width');
    img.removeAttribute('height');
    img.hidden = true;
    download.hidden = true;
    download.removeAttribute('href');
    download.removeAttribute('download');
    status.hidden = true;
    const focusTarget = trigger?.isConnected ? trigger
      : triggerSrc ? [...$('#message-stream').querySelectorAll('[data-open-image]')].find(el => el.dataset.openImage === triggerSrc) : null;
    if (focusTarget) focusTarget.focus({ preventScroll: true });
    trigger = null;
    triggerSrc = '';
  });

  return { open, close };
})();

$('#message-stream').addEventListener('click', event => {
  const imageButton = event.target.closest('[data-open-image]');
  if (imageButton) { imageLightbox.open(imageButton); return; }
  if (event.target.closest('[data-retry-thread]') && state.selected !== null) {
    threadError = null;
    showThread();
    void loadThread(state.selected, { force: true });
    return;
  }
  const forward = event.target.closest('[data-forward-email]');
  if (forward) { void emailSide.open(Number(forward.dataset.forwardEmail)); return; }
  const revise = event.target.closest('[data-revise-ai]');
  if (revise && state.thread) {
    const targetId = Number(revise.dataset.reviseAi);
    const messages = chronologicalMessages(state.thread);
    const idx = messages.findIndex(m => m.id === targetId);
    const aiMsg = idx >= 0 ? messages[idx] : null;
    const prevCustomer = idx > 0 ? messages.slice(0, idx).findLast(message => message.sender === 'customer' && !message.historical) : null;
    reviseAnswer.open({ runId: aiMsg?.ai?.runId ?? null, question: prevCustomer?.body || state.thread.subject || '', answer: aiMsg?.body || '' });
    return;
  }
  const button = event.target.closest('[data-reply-to]');
  if (button) chooseReplyTarget(Number(button.dataset.replyTo));
});
$('#message-stream').addEventListener('click', async event => {
  const button = event.target.closest('[data-react-note]');
  const thread = state.thread;
  if (!button || !thread || !state.workspace) return;
  const { reactNote, reaction } = button.dataset;
  const key = `${scope}:${thread.id}:${reactNote}:${reaction}`;
  if (reactionRequests.has(key)) return;
  const requestedScope = scope;
  reactionRequests.add(key);
  button.disabled = true;
  try {
    const updated = await api(`${inboxPath()}/${thread.id}/notes/${reactNote}/reactions`, 'PATCH',
      { reaction, active: button.getAttribute('aria-pressed') !== 'true' });
    if (requestedScope !== scope) return;
    cacheThread(updated);
    if (state.selected !== thread.id) return;
    state.thread = updated;
    threadFresh = true;
    showThread();
    $(`[data-react-note="${Number(reactNote)}"][data-reaction="${reaction}"]`)?.focus({ preventScroll: true });
  } catch (error) {
    if (requestedScope === scope) notify(error.message);
  } finally {
    button.disabled = false;
    reactionRequests.delete(key);
  }
});
$('#quote-latest-customer').addEventListener('click', () =>
  chooseReplyTarget(chronologicalMessages(state.thread).findLast(message => message.sender === 'customer')?.id));
$('#clear-reply-quote').addEventListener('click', () => {
  if (sending) return;
  replyTargets.delete(state.selected);
  syncComposer();
  reply.focus();
});

replyFiles.addEventListener('click', event => {
  const button = event.target.closest('[data-remove-file]');
  const files = fileDrafts.get(state.selected);
  if (!button || !files || sending) return;
  const index = Number(button.dataset.removeFile);
  releaseFiles(files.slice(index, index + 1));
  const remaining = files.filter((_, position) => position !== index);
  if (remaining.length) fileDrafts.set(state.selected, remaining);
  else fileDrafts.delete(state.selected);
  syncComposer();
  reply.focus();
});
$('#attach-reply-file').addEventListener('click', () => {
  if (canAttach() && !sending) replyFileInput.click();
});
replyFileInput.addEventListener('change', () => {
  addReplyFiles([...replyFileInput.files]);
  replyFileInput.value = '';
  reply.focus();
});
reply.addEventListener('paste', event => {
  const data = event.clipboardData;
  const files = [...(data?.files || [])];
  // Cells copied from a spreadsheet arrive as text and a picture of the cells: paste the text.
  if (!files.length || data.getData('text/plain').trim()) return;
  event.preventDefault();
  addReplyFiles(files, true);
});
const dragsFiles = event => [...(event.dataTransfer?.types || [])].includes('Files');
replyForm.addEventListener('dragover', event => {
  if (!dragsFiles(event)) return;
  // Without this, dropping a file here would open it in place of the Inbox.
  event.preventDefault();
  event.dataTransfer.dropEffect = canAttach() && !sending ? 'copy' : 'none';
  replyForm.classList.toggle('is-dropping', canAttach() && !sending);
});
replyForm.addEventListener('dragleave', event => {
  if (!replyForm.contains(event.relatedTarget)) replyForm.classList.remove('is-dropping');
});
replyForm.addEventListener('drop', event => {
  replyForm.classList.remove('is-dropping');
  if (!dragsFiles(event)) return;
  event.preventDefault();
  addReplyFiles([...event.dataTransfer.files]);
  reply.focus();
});
// Timeline images load after the timeline scrolls to the newest message; keep that message in view as they appear.
$('#message-stream').addEventListener('load', event => {
  if (!event.target.matches?.('.chat-file-image img')) return;
  const timeline = $('#timeline');
  if (timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight - event.target.offsetHeight < 70) timeline.scrollTop = timeline.scrollHeight;
}, true);
// Keeps the newest message in view while the reply box grows.
let replyAreaHeight = 0;
new ResizeObserver(([entry]) => {
  const height = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
  const growth = height - replyAreaHeight;
  replyAreaHeight = height;
  const timeline = $('#timeline');
  if (growth > 0 && timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight - growth < 70) timeline.scrollTop = timeline.scrollHeight;
}).observe($('.reply-area'));

replyArticles.addEventListener('click', event => {
  const button = event.target.closest('[data-remove-article]');
  const articles = articleDrafts.get(state.selected);
  if (!button || !articles || sending) return;
  const remaining = articles.filter((_, index) => index !== Number(button.dataset.removeArticle));
  if (remaining.length) articleDrafts.set(state.selected, remaining);
  else articleDrafts.delete(state.selected);
  syncComposer();
  reply.focus();
});

function hideMentions() {
  mentionList.hidden = true;
  reply.removeAttribute('aria-activedescendant');
}

function mentionAtCaret() {
  return reply.value.slice(0, reply.selectionStart).match(/(?:^|[^\w@.+-])@((?:team:)?[a-z0-9_-]*)$/i);
}

function highlightMention(index) {
  mentionIndex = index;
  for (const button of mentionList.children) button.setAttribute('aria-selected', Number(button.dataset.mention) === index);
  reply.setAttribute('aria-activedescendant', `mention-${index}`);
}

function showMentions() {
  const match = mode === 'note' ? mentionAtCaret() : null;
  if (!match) return hideMentions();
  const query = match[1].toLowerCase();
  const teammates = state.members.filter(member => member.id !== state.user?.id)
    .map(member => ({ name: member.name, token: member.username, hint: '@' + member.username, avatarUrl: member.avatarUrl }));
  const teams = state.teams.map(team => ({ name: team.name, token: teamMention(team), hint: 'Team' }));
  suggestions = [...teammates, ...teams].filter(item =>
    item.name.toLowerCase().includes(query) || item.token.toLowerCase().startsWith(query)).slice(0, 6);
  if (!suggestions.length) return hideMentions();
  markup(mentionList, suggestions.map((member, index) => `<button id="mention-${index}" type="button" role="option" data-mention="${index}" tabindex="-1">${avatar(member.name, `tone-${index % 6}`, member.avatarUrl)}<strong>${escape(member.name)}</strong><span>${escape(member.hint)}</span></button>`).join(''));
  mentionList.hidden = false;
  highlightMention(0);
}

function insertMention(index) {
  const match = mentionAtCaret();
  const member = suggestions[index];
  if (!match || !member) return hideMentions();
  const start = reply.selectionStart - match[1].length - 1;
  const suffix = reply.value.slice(reply.selectionEnd).match(/^[a-z0-9_-]+/i)?.[0].length || 0;
  reply.setRangeText(`@${member.token} `, start, reply.selectionEnd + suffix, 'end');
  fitReply();
  drafts.set(draftKey(state.selected), reply.value);
  hideMentions();
  reply.focus();
}

for (const button of $$('.compose-mode')) button.addEventListener('click', () => {
  if (mode !== button.dataset.mode) setComposeMode(button.dataset.mode);
  reply.focus();
});
mentionList.addEventListener('mousedown', event => event.preventDefault());
mentionList.addEventListener('click', event => {
  const button = event.target.closest('[data-mention]');
  if (button) insertMention(Number(button.dataset.mention));
});
document.addEventListener('click', event => {
  if (event.target !== reply && !mentionList.contains(event.target)) hideMentions();
});
reply.addEventListener('input', () => {
  fitReply();
  inboxPresence.typing(Boolean(isChatReply() && reply.value.trim() && !sending));
  if (reply.value) drafts.set(draftKey(state.selected), reply.value);
  else drafts.delete(draftKey(state.selected));
  showMentions();
  savedReplies.updateFromComposer();
});
reply.addEventListener('paste', event => {
  // The browser drops whatever doesn't fit without a word.
  const text = event.clipboardData?.getData('text/plain').replace(/\r\n?/g, '\n') ?? '';
  if (!event.defaultPrevented && text && reply.value.length - (reply.selectionEnd - reply.selectionStart) + text.length > reply.maxLength)
    notify(`Only part of that text fits. Messages can be up to ${reply.maxLength.toLocaleString()} characters.`);
});
reply.addEventListener('blur', () => inboxPresence.typing(false));
reply.addEventListener('click', () => { showMentions(); savedReplies.updateFromComposer(); });
reply.addEventListener('keydown', event => {
  if (event.isComposing) return;
  if (savedReplies.handleComposerKey(event)) return;
  if (replySuggestions.handleKey(event)) return;
  if (!mentionList.hidden) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      hideMentions();
      return;
    }
    if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab'].includes(event.key) && !event.shiftKey) {
      event.preventDefault();
      if (event.key === 'Enter' || event.key === 'Tab') insertMention(mentionIndex);
      else highlightMention((mentionIndex + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length);
      return;
    }
  }
  if (mode === 'reply' && event.key === 'Enter') {
    const send = useCommandForReply ? event.metaKey && !event.altKey : event.altKey && !event.metaKey;
    if (!send || event.shiftKey || event.ctrlKey) return;
    event.preventDefault();
    if (!event.repeat && !sending && (reply.value.trim() || !reply.required)) $('#reply-form').requestSubmit();
  }
  if (event.key === 'Enter' && mode === 'note' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (reply.value.trim() && !sending) $('#reply-form').requestSubmit();
  }
});
$('#reply-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (reply.disabled) return;
  const id = state.selected;
  const draft = reply.value;
  const articles = isChatReply() ? articleDrafts.get(id) : undefined;
  const files = mode === 'reply' && attachableChannel() ? fileDrafts.get(id) || [] : [];
  if ((!draft.trim() && !articles?.length && !files.length) || id === null || sending || !state.workspace) return;
  const requestedScope = scope;
  const authorId = state.user.id;
  const kind = mode;
  const participant = $('#reply-email-participant');
  const participantId = kind === 'reply' && participant.value ? Number(participant.value) : undefined;
  const replyToMessageId = kind === 'reply' ? replyTargets.get(id) : undefined;
  const key = draftKey(id, kind);
  const articleRefs = articles?.map(({ id, center, locale }) => ({ id, center, locale }));
  let requestId;
  if (kind === 'reply') {
    const previous = replyRequests.get(id);
    const signature = JSON.stringify([draft, replyToMessageId, articleRefs, participantId,
      files.map(({ file }) => [file.name, file.size, file.lastModified])]);
    requestId = previous?.signature === signature ? previous.id :
      Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
    replyRequests.set(id, { signature, id: requestId });
  }
  sending = true;
  inboxPresence.typing(false);
  $('#send-reply').disabled = true;
  hideMentions();
  savedReplies.hideInline();
  try {
    const attachments = files.length ? await Promise.all(files.map(encodeReplyFile)) : undefined;
    const updated = await api(`${inboxPath()}/${id}/messages`, 'POST',
      { message: draft, kind, requestId, articles: articleRefs, replyToMessageId, participantId, attachments });
    if (state.user?.id === authorId) {
      if (drafts.get(key) === draft) drafts.delete(key);
      if (files.length && fileDrafts.get(id) === files) {
        releaseFiles(files);
        fileDrafts.delete(id);
      }
      if (articles && articleDrafts.get(id) === articles) articleDrafts.delete(id);
      if (replyToMessageId && replyTargets.get(id) === replyToMessageId) replyTargets.delete(id);
    }
    if (requestedScope !== scope) return;
    if (requestId) replyRequests.delete(id);
    cacheThread(updated);
    if (state.selected === id) {
      if (mode === kind && reply.value === draft) {
        reply.value = '';
        fitReply();
      }
      if (participantId !== undefined) participant.value = '';
      state.thread = updated;
      threadFresh = true;
      showThread();
      $('#timeline').scrollTop = $('#timeline').scrollHeight;
    }
    refresh();
  } catch (error) {
    if (requestedScope !== scope) return;
    if (error.status === 409 || error.status === 401) refresh();
    notify(error.message);
  }
  finally { sending = false; syncComposer(); }
});

let relayTemplateAttempt;
$('#send-relay-template').addEventListener('click', async event => {
  const { selected, thread } = state;
  const templateId = $('#relay-template-choice').value;
  if (!thread?.channelRelay?.active || !templateId || sending) return;
  const requestedScope = scope;
  if (relayTemplateAttempt?.scope !== scope || relayTemplateAttempt.id !== selected || relayTemplateAttempt.templateId !== templateId)
    relayTemplateAttempt = { scope, id: selected, templateId, requestId: crypto.randomUUID() };
  const attempt = relayTemplateAttempt;
  sending = event.currentTarget.disabled = true;
  syncComposer();
  try {
    const updated = await api(`${inboxPath()}/${selected}/relay-template`, 'POST', { templateId, requestId: attempt.requestId });
    if (scope !== requestedScope) return;
    relayTemplateAttempt = null;
    cacheThread(updated);
    if (state.selected === selected) { state.thread = updated; threadFresh = true; showThread(); }
    refresh();
  } catch (failure) { if (scope === requestedScope) notify(failure.message); }
  finally { sending = false; syncComposer(); }
});
$('#reply-email-participant').addEventListener('change', syncComposer);

initCopyButtons();
const setup = $('#setup-dialog');
const emailSetup = initEmailSetup({ api, page: $('#email-setup-view'), openInbox: () => openQueue('email'),
  openConversation: showNewInboxConversation, notice: notify });
const actionsDialog = $('#actions-dialog');
const actionsSearch = $('#actions-search');
const actionResults = $('#action-results');
let actionItems = [];
let activeAction = 0;

function followDeskLink(link, navigate) {
  link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (state.workspace) navigate();
  });
}

followDeskLink($('#email-setup-button'), () => setView('email-setup'));
followDeskLink($('#email-setup-back'), () => {
  setView('inbox');
  focusInQueues($('#email-setup-button'));
});
followDeskLink($('#email-setup-from-compose'), () => {
  $('#inbox-new-conversation-dialog').close();
  setView('email-setup');
});
followDeskLink($('#edit-office-hours'), () => setView('settings', { params: { section: 'workspace', setting: 'office-hours' } }));
followDeskLink($('#widget-setup'), () => setView('settings', { params: { section: 'channels', setting: 'widget-setup' } }));
window.addEventListener('popstate', () => {
  if (state.workspace?.seat !== 'full') return;
  // Back or Forward to a conversation in another of this person's workspaces switches to that workspace,
  // which then restores the address.
  const { workspace } = inboxConversationAt(location);
  if (workspace !== null && workspace !== state.workspace.id && workspaceControls.select(workspace)) return;
  restoreDeskLocation();
});

function focusInboxSearch() {
  if (state.view !== 'inbox') setView('inbox');
  if (compactInbox.matches) setPane('list');
  $('#search').focus();
}

function listActions() {
  const actions = [
    { title: 'Search conversations', icon: 'search', run: focusInboxSearch },
    ...Object.entries(queues).map(([key, title]) => ({
      title,
      icon: queueIcons[key],
      run: () => {
        openQueue(key);
        focusInQueues($(`.queue-link[data-filter="${key}"]`));
      },
    })),
    { title: 'Open contacts', icon: 'people', run: () => setView('contacts') },
    { title: 'Open events', icon: 'clock', run: () => setView('events') },
    { title: 'Open reports', icon: 'report', run: () => setView('reports') },
    { title: 'Open sequences', icon: 'sequence', run: () => setView('sequences') },
    { title: 'Open workflows', icon: 'workflow', run: () => setView('workflows') },
    { title: 'Open AI Agent', icon: 'chat', run: () => setView('ai-agent') },
    { title: 'Open outbound', icon: 'send', run: () => setView('outbound') },
    { title: 'Open knowledge', icon: 'book', run: () => setView('knowledge') },
    { title: 'Manage saved replies', icon: 'chat', run: () => setView('saved-replies') },
    { title: 'Email setup', icon: 'mail', run: () => setView('email-setup') },
    { title: 'Search workspace settings', icon: 'settings', run: () => { setView('settings'); workspaceSettings.focusSearch(); } },
  ].map(action => ({ group: 'Go to', ...action }));
  const thread = state.thread;
  if (!thread || state.view !== 'inbox' || (compactInbox.matches && document.body.dataset.pane !== 'thread')) return actions;
  const closed = thread.status === 'resolved';
  const waiting = thread.status === 'waiting';
  const showDetails = $('#details-panel').hidden;
  const statusAction = status => () => {
    if (state.selected === thread.id) updateThread({ status });
  };
  return [...actions, ...[
    { title: 'Write a reply', icon: 'chat', run: () => { setComposeMode('reply'); reply.focus(); } },
    { title: 'Insert a saved reply', icon: 'chat', run: savedReplies.openPicker },
    { title: isChatReply() ? 'Insert an article' : 'Insert an article link', icon: 'book', run: () => knowledgeView.openShare() },
    { title: 'Write an internal note', icon: 'chat', run: () => { setComposeMode('note'); reply.focus(); } },
    { title: showDetails ? 'Show details' : 'Hide details', icon: 'panel', run: () => setDetailsOpen(showDetails) },
    { title: waiting ? 'Move back to open' : 'Mark as waiting', icon: 'clock', run: statusAction(waiting ? 'open' : 'waiting') },
    { title: closed ? 'Reopen conversation' : 'Close conversation', icon: closed ? 'reopen' : 'check', run: statusAction(closed ? 'open' : 'resolved') },
  ].map(action => ({ group: 'Conversation', ...action }))];
}

function highlightAction(index) {
  activeAction = index;
  for (const option of actionResults.children) option.setAttribute('aria-selected', Number(option.dataset.index) === index);
  const option = actionResults.children[index];
  if (option) {
    actionsSearch.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  } else actionsSearch.removeAttribute('aria-activedescendant');
}

function filterActions() {
  const terms = actionsSearch.value.toLowerCase().trim().split(/\s+/);
  actionItems = listActions().filter(action => terms.every(term => action.title.toLowerCase().includes(term)));
  actionResults.innerHTML = actionItems.map((action, index) => `<button type="button" role="option" class="action-item" id="action-${index}" data-index="${index}"${action.group && action.group !== actionItems[index - 1]?.group ? ` data-group="${escape(action.group)}"` : ''} tabindex="-1">${icon(action.icon)}${escape(action.title)}</button>`).join('');
  $('#no-actions').hidden = actionItems.length > 0;
  highlightAction(0);
}

function openActions() {
  if (state.workspace?.seat === 'limited') return;
  actionsSearch.value = '';
  actionsDialog.showModal();
  filterActions();
  actionsSearch.focus();
}

function runAction(index) {
  const action = actionItems[index];
  if (!action) return;
  actionsDialog.close();
  action.run();
}

$('#actions-shortcut').textContent = /Mac/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
$('#open-actions').addEventListener('click', openActions);
actionsSearch.addEventListener('input', filterActions);
actionsSearch.addEventListener('keydown', event => {
  if (event.isComposing || !actionItems.length) return;
  if (event.key === 'Enter') {
    event.preventDefault();
    runAction(activeAction);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    highlightAction((activeAction + direction + actionItems.length) % actionItems.length);
  }
});
actionResults.addEventListener('click', event => {
  const option = event.target.closest('[data-index]');
  if (option) runAction(Number(option.dataset.index));
});
actionsDialog.addEventListener('click', event => { if (event.target === actionsDialog) actionsDialog.close(); });

$('#setup-local-note').hidden = location.protocol === 'https:';
const widgetHelpPolicy = $('#widget-help-policy');
const launcherVisibility = initLauncherVisibility({ api, currentWorkspace: () => state.workspace });
const saveWidgetHelpPolicy = $('#save-widget-help-policy');
function widgetHelpPolicyError(text = '') {
  const field = $('#widget-help-policy-error');
  field.textContent = text;
  field.hidden = !text;
}
async function loadWidgetHelpPolicy(workspace) {
  widgetHelpPolicy.hidden = workspace.role !== 'owner';
  if (widgetHelpPolicy.hidden) return;
  const require = widgetHelpPolicy.elements.requireVisitorSearch;
  saveWidgetHelpPolicy.disabled = require.disabled = true;
  widgetHelpPolicyError();
  $('#widget-help-policy-status').textContent = '';
  try {
    const config = await api(`/api/workspaces/${workspace.id}/widget-help-policy`);
    if (state.workspace !== workspace || !setup.open) return;
    require.checked = config.requireVisitorSearch;
    require.disabled = !config.hasHelp && !config.requireVisitorSearch;
    if (!config.hasHelp) $('#widget-help-policy-status').textContent = 'To use this, turn on a Help Center first in Settings → Knowledge → Help Centers.';
    saveWidgetHelpPolicy.disabled = require.disabled;
  } catch (error) {
    if (state.workspace === workspace && setup.open) widgetHelpPolicyError(error.message);
  }
}
widgetHelpPolicy.addEventListener('submit', async event => {
  event.preventDefault();
  const scope = state.workspace;
  if (!scope || saveWidgetHelpPolicy.disabled) return;
  saveWidgetHelpPolicy.disabled = true;
  widgetHelpPolicyError();
  try {
    await api(`/api/workspaces/${scope.id}/widget-help-policy`, 'PATCH',
      { requireVisitorSearch: widgetHelpPolicy.elements.requireVisitorSearch.checked });
    if (state.workspace === scope && setup.open) $('#widget-help-policy-status').textContent = 'Chat requirement saved.';
  } catch (error) {
    if (state.workspace === scope && setup.open) widgetHelpPolicyError(error.message);
  } finally {
    if (state.workspace === scope) saveWidgetHelpPolicy.disabled = false;
  }
});
function openMessengerSetup() {
  collapseRail();
  const developer = state.workspace.environment === 'developer';
  const attribute = ` data-workspace="${state.workspace.slug}"`;
  $('#setup-title').textContent = developer ? 'Messenger preview' : 'Install the chat widget';
  $('#install-snippet-title').textContent = developer ? 'Preview the Messenger' : 'Add the Messenger to your website';
  $('#install-snippet-lead').hidden = $('#widget-preview-hint').hidden = developer;
  $('#developer-preview-instructions').hidden = !developer;
  $('#embed-instructions').hidden = developer;
  $('#setup-local-note').hidden = developer || location.protocol === 'https:';
  $('#embed-code').hidden = developer;
  $('#embed-code').textContent = developer ? '' : `<script async src="${location.origin}/embed.js"${attribute}></script>`;
  $('#copy-code').hidden = developer;
  showSettingsEditor(setup);
  loadWidgetHelpPolicy(state.workspace);
  launcherVisibility.load(state.workspace);
}
$('#copy-code').addEventListener('click', async event => {
  const button = event.currentTarget;
  try {
    await navigator.clipboard.writeText($('#embed-code').textContent);
    button.textContent = 'Copied';
    setTimeout(() => { button.innerHTML = `${icon('copy')} Copy snippet`; }, 1600);
  } catch { button.textContent = 'Select the snippet to copy'; }
});
document.addEventListener('keydown', event => {
  if (!state.workspace || document.querySelector('dialog:modal:not(#actions-dialog)')) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (actionsDialog.open) actionsDialog.close();
    else openActions();
    return;
  }
  if (actionsDialog.open) return;
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'h' && canShareArticle()) {
    event.preventDefault();
    knowledgeView.openShare();
    return;
  }
  if (event.key === '/' && state.view === 'inbox' && !event.target.closest('input, textarea, select, [contenteditable]')) {
    event.preventDefault();
    focusInboxSearch();
  }
  if (event.key.toLowerCase() === 'l' && state.view === 'inbox' && !event.metaKey && !event.ctrlKey && !event.altKey &&
    !event.target.closest('input, textarea, select, [contenteditable]')) {
    event.preventDefault();
    inboxTable.toggleLayout();
  }
  if (event.key !== 'Escape') return;
  if (sortMenu.open) {
    sortMenu.open = false;
    sortMenu.querySelector('summary').focus();
  } else if (priorityMenu.open) {
    priorityMenu.open = false;
    $('#priority-summary').focus();
  } else if (snoozeMenu.open) {
    snoozeMenu.open = false;
    $('#wait-thread').focus();
  } else if (overlayDetails.matches && !$('#details-panel').hidden) setDetailsOpen(false);
});

function connection(status, label) {
  $('#connection').dataset.state = status;
  $('#connection').lastElementChild.textContent = label;
}

function clearWorkspace() {
  workspaceSettings.close();
  setupGuide.clear();
  channelRelays.close();
  inboxOrders.select();
  inboxCrm.select();
  conversationMerge.close();
  collapseRail();
  workspaceBilling.close();
  mobileOnboarding.close();
  reportArchive.close();
  smsPreferences.close();
  mobileNotification.close();
  historicalImport.close();
  intercomImport.close();
  customObjects.close();
  workspaceWebhooks.close();
  dataConnectors.close();
  demoOAuth.close();
  claudeConnector.close();
  workspaceScim.close();
  accountTotp.close();
  accountSettings.close();
  workspaceSaml.close();
  deployment.close();
  messengerBrands.close();
  messengerHome.close();
  articleApiSettings.close();
  messengerLanguages.close();
  messengerApps.close();
  workspaceSecurity.selectWorkspace(null);
  teammateAccess.selectWorkspace(null);
  delete document.body.dataset.seat;
  messengerAgentProfile.close();
  scope++;
  inboxGeneration++;
  threadFresh = false;
  stream?.close();
  currentTab = null;
  streamDisconnected = false;
  listController?.abort();
  listController = null;
  loadMoreController?.abort();
  loadMoreController = null;
  threadController?.abort();
  threadController = null;
  loadingThreadId = null;
  prefetchController?.abort();
  prefetchController = null;
  prefetchPromise = null;
  prefetchId = null;
  clearTimeout(prefetchTimer);
  clearTimeout(inboxRefreshTimer);
  inboxRefreshTimer = null;
  refreshing = false;
  activeRefreshToken++;
  refreshAgain = false;
  refreshAgainOptions = {};
  scheduledRefreshOptions = {};
  loadingMore = false;
  pendingLoadMoreFocusId = null;
  threadError = null;
  recentReadAcks.clear();
  threadCache.clear();
  threadCallFlags.clear();
  desktopNotifications.selectWorkspace(null);
  inboxPresence.reset();
  if (replyWindow.open) replyWindow.close();
  $('#open-messenger-reply-window').hidden = true;
  clearTimeout(eventRefresh);
  eventRefresh = null;
  eventActivity.selectWorkspace(null);
  reportView.selectWorkspace(null);
  workforceView.selectWorkspace(null);
  sequenceView.selectWorkspace(null);
  workflowView.selectWorkspace(null);
  outboundView.selectWorkspace(null);
  engagementView.selectWorkspace(null);
  siteGuideView.reset();
  $('#open-site-guides').hidden = true;
  knowledgeView.selectWorkspace(null);
  savedReplies.selectWorkspace(null);
  ticketView.selectWorkspace(null);
  customerProfiles.selectWorkspace(null);
  contactDirectory.selectWorkspace(null);
  state.workspace = null;
  channelRelays.workspaceChanged();
  inboxStart.render(null, false);
  inboxSavedViews.render(null, []);
  state.user = null;
  state.members = [];
  state.teams = [];
  conversationTagCatalog = [];
  conversationFields.selectWorkspace(null);
  slaPolicies = [];
  officeHoursSettings.render(null, []);
  slaSettings.render(null, []);
  state.conversations = [];
  state.counts = null;
  state.hasMore = false;
  state.total = 0;
  state.listKey = '';
  state.ready = false;
  state.selected = null;
  state.thread = null;
  inboxTable.selectWorkspace(null, null);
  inboxPreferences.selectWorkspace(null, null);
  inboxTeamManager.render(null, [], []);
  replyRequests.clear();
  chatReplyUndo.selectWorkspace(null);
  replySuggestions.clear();
  replyTargets.clear();
  emailSetup.clear();
  if ($('#call-operations').open) $('#call-operations').close();
  browserPhoneDesk.clear();
  if ($('#call-supervision').open) $('#call-supervision').close();
  imageLightbox.close();
  emailSide.close();
  resetInboxSearch();
  $('#contacts-search').value = '';
  setComposeMode('reply');
  showThread();
  showTeamQueues();
  showList();
  markup($('#message-stream'), '');
  markup($('#team-results'), '');
  $('#thread-name').textContent = '';
  $('#thread-subject').textContent = '';
  $('#thread-subject').title = '';
  $('#thread-avatar').className = 'avatar tone-0';
  $('#thread-avatar').replaceChildren();
  userAvatar.close();
  $('#invite-link').value = '';
  actionItems = [];
  actionResults.replaceChildren();
  mentionList.replaceChildren();
  rendered.delete(mentionList);
  $('#mention-options').hidden = true;
  $('#notice').hidden = true;
}

const eventActivity = initEvents({ api, escape, icon, notice: notify, openView: () => setView('events') });
const knowledgeView = initKnowledge({
  api, escape, notice: notify,
  openConversation,
  canShare: canShareArticle,
  insertArticle(article) {
    if (isChatReply()) {
      const articles = articleDrafts.get(state.selected) || [];
      if (!articles.some(entry => entry.path === article.path)) {
        articleDrafts.set(state.selected, [...articles, article]);
        syncComposer();
      }
      reply.focus();
      return;
    }
    const link = new URL(article.path, location.origin).href;
    const start = reply.selectionStart;
    const end = reply.selectionEnd;
    const prefix = start > 0 && !/\s/.test(reply.value[start - 1]) ? '\n' : '';
    const text = prefix + link + '\n';
    if (reply.value.length - (end - start) + text.length > reply.maxLength) {
      notify('Shorten the reply before inserting an article.');
      return;
    }
    reply.setRangeText(text, start, end, 'end');
    reply.dispatchEvent(new Event('input', { bubbles: true }));
    reply.focus();
  },
});
$('#open-knowledge-article-reports').addEventListener('click', () => {
  setView('knowledge');
  knowledgeView.openReports();
});
const sequenceView = initSequences({ api, escape, icon, notice: notify });
const workflowView = initWorkflows({ api, escape, notice: notify });
const reviseAnswer = initReviseAnswer({
  api,
  notice: notify,
  getWorkspace: () => state.workspace,
  onSaved: () => aiAgentView.revised(),
});

const aiAgentView = initAiAgent({
  api,
  escape,
  notice: notify,
  getWorkspace: () => state.workspace,
  getUser: () => state.user,
  openConversation,
  openReviseAnswer: reviseAnswer.open,
});
const engagementView = initEngagement({ api, escape, notice: notify });
const siteGuideView = initSiteGuides({ api, escape, notice: notify, getWorkspace: () => state.workspace });
$('#back-from-engagement').addEventListener('click', () => setView('outbound'));
$('#back-from-site-guides').addEventListener('click', () => setView('outbound'));
const outboundView = initOutbound({ api, escape, icon, notice: notify, openSequence(id) {
  setView('sequences');
  sequenceView.openSequence(id);
} });
const reportView = initReports({ api, escape, icon, notice: notify, openConversation });
const callSupervisor = initCallSupervisor(api);
initCallOperations({ api, escape, workspace: () => state.workspace, openConversation, openSupervision: callSupervisor?.open });
const browserPhoneDesk = initBrowserPhoneDesk({ api, openConversation: async id => {
  const requested = scope;
  try {
    const { data: thread } = await api(`${inboxPath()}/${id}`, 'GET', undefined, 'json', { withHeaders: true });
    if (requested === scope) showNewInboxConversation(thread, { hasCall: true });
  } catch (error) { if (requested === scope) notify(error.message); }
},
  scope: () => state.workspace?.calls && state.user ? { workspace: state.workspace.id, user: state.user.id, seat: state.workspace.seat } : null });
const callRecordings = initCallRecordingsDesk(api);
const workforceView = initWorkforce({ api, escape, notice: notify, members: () => state.members });
const ticketView = initTickets({ api, escape, notice: notify, openConversation, openInbox: () => setView('inbox'),
  currentConversation: () => state.thread });
function showNewInboxConversation(thread, { hasCall = false } = {}) {
  const wasInbox = state.view === 'inbox';
  const prevKey = inboxListKey();
  resetInboxSearch();
  changeFilter('all');
  setTab(thread.status);
  if (!wasInbox) setView('inbox', { params: inboxRouteParams(thread.id) });
  else writeDeskLocation('inbox', inboxRouteParams(thread.id));
  cacheThread(thread, hasCall);
  if (!state.conversations.some(row => row.id === thread.id)) state.conversations.unshift(thread);
  const alreadySelected = state.selected === thread.id;
  choose(thread.id);
  state.thread = thread;
  threadFresh = true;
  setPane('thread');
  showList();
  if (alreadySelected) showThread();
  markThreadRead(scope, inboxPath(), thread);
  if (wasInbox) refresh({ resetPage: prevKey !== inboxListKey() });
}
const inboxStart = initInboxStart({ api, openConversation: showNewInboxConversation });
const emailSide = initEmailSideConversations({ api, workspace: () => state.workspace?.id,
  thread: () => state.thread, openConversation: showNewInboxConversation, notify });
async function updateEmailParticipants(method, data, id) {
  const requestedScope = scope;
  const conversation = state.thread?.id;
  if (!conversation || !state.workspace) return;
  try {
    const path = `${inboxPath()}/${conversation}/email-participants${id === undefined ? '' : '/' + id}`;
    const { participants } = await api(path, method, data);
    if (requestedScope !== scope) return;
    if (state.thread?.id === conversation) {
      state.thread = { ...state.thread, emailParticipants: participants };
      cacheThread(state.thread);
      showThread();
    } else threadCache.delete(conversation);
  } catch (error) { if (requestedScope === scope) notify(error.message); }
}
$('#details-content').addEventListener('submit', event => {
  const form = event.target.closest('[data-add-email-participant]');
  if (!form) return;
  event.preventDefault();
  const submit = form.querySelector('[type=submit]');
  if (submit.disabled) return;
  submit.disabled = true;
  void updateEmailParticipants('POST', { address: form.elements.address.value }).finally(() => { submit.disabled = false; });
});
$('#details-content').addEventListener('click', async event => {
  const remove = event.target.closest('[data-remove-email-participant]');
  if (remove) { void updateEmailParticipants('DELETE', undefined, Number(remove.dataset.removeEmailParticipant)); return; }
  if (event.target.closest('[data-new-side-email]')) { void emailSide.open(); return; }
  const morePrevious = event.target.closest('[data-more-previous]');
  if (morePrevious) {
    if (morePrevious.getAttribute('aria-disabled') !== 'true') void loadMorePreviousConversations(morePrevious);
    return;
  }
  const side = event.target.closest('[data-open-side-thread]');
  if (side) await openLinkedConversation(side);
});
$('#thread-related-emails')?.addEventListener('click', event => {
  const link = event.target.closest('[data-open-side-thread]');
  if (link) void openLinkedConversation(link);
});
async function openLinkedConversation(side) {
  const requestedScope = scope;
  try {
    const { data: thread, headers } = await api(`${inboxPath()}/${Number(side.dataset.openSideThread)}`, 'GET', undefined, 'json', { withHeaders: true });
    if (requestedScope === scope) showNewInboxConversation(thread, { hasCall: headers.get('x-bettercom-call') === '1' });
  } catch (error) { if (requestedScope === scope) notify(error.message); }
}
const chatReplyUndo = initChatReplyUndo({
  api, inboxPath, currentConversation: () => state.thread, notice: notify, refresh: () => { invalidateThreadCache(); return refresh({ includeThread: true }); },
  restore(id, { draft, thread }) {
    const key = draftKey(id, 'reply');
    const canRestore = !draft.empty && !drafts.get(key) && !articleDrafts.get(id)?.length && !fileDrafts.get(id)?.length &&
      !replyTargets.has(id);
    if (canRestore) {
      if (draft.body) drafts.set(key, draft.body);
      if (draft.articles?.length) articleDrafts.set(id, draft.articles);
      if (draft.attachments?.length) fileDrafts.set(id, draft.attachments.map(({ filename, data }) => restoredFile(filename, data)));
      if (draft.replyToMessageId) replyTargets.set(id, draft.replyToMessageId);
    }
    cacheThread(thread);
    if (state.selected === id) {
      state.thread = thread;
      threadFresh = true;
      if (canRestore && mode === 'reply') {
        reply.value = draft.body;
        fitReply();
      }
      showThread();
      if (canRestore && mode === 'reply') reply.focus();
    }
    notify(canRestore ? 'Reply returned to your draft' : 'Reply removed from the send queue');
  },
});
$('#open-ticket-lifecycle-report').addEventListener('click', () => {
  setView('tickets');
  ticketView.showReport();
});
const contactDirectory = initContactDirectory({
  api, escape, avatar, icon, notice: notify,
  newMessage(segment) {
    setView('outbound');
    outboundView.begin(segment.id, segment.name, segment.contactIds);
  },
});
const customerProfiles = initContacts({
  api, escape, avatar, icon, members: () => state.members, onChange: () => { invalidateThreadCache(); return refresh({ includeThread: true }); }, notice: notify, recentEvents: eventActivity.recent,
});
const inboxLayout = initInboxLayout($('#inbox-view'));

document.body.addEventListener('click', event => {
  const button = event.target.closest('[data-view-contact-events]');
  if (!button || !state.workspace) return;
  button.closest('dialog')?.close();
  eventActivity.openContact(Number(button.dataset.viewContactEvents), button.dataset.contactName);
  $('#event-name-filter').focus();
});

initInboxLanguage(() => {
  if (state.view !== 'inbox') return;
  $('#page-title').textContent = inboxText('Inbox');
  document.title = `${inboxText('Inbox')} · ${document.documentElement.dataset.serviceName}`;
  showList();
  showThread();
  refresh();
});
const workspaceControls = initWorkspaces({
  api, notice: notify,
  onAccount: user => accountSettings.remind(user),
  onWorkspace(workspace, user, demo) {
    if (state.workspace?.id === workspace.id && state.user?.id === user.id) return;
    const switchingWorkspace = state.workspace && state.workspace.id !== workspace.id;
    if (state.user && state.user.id !== user.id) {
      drafts.clear();
      articleDrafts.clear();
    }
    clearWorkspace();
    state.workspace = workspace;
    channelRelays.workspaceChanged();
    state.user = user;
    teammateAccess.selectWorkspace(workspace);
    if (workspace.seat === 'limited') {
      document.body.dataset.seat = 'limited';
      setAvatarElement($('#account-avatar'), user.name, 'avatar agent-avatar', workspace.userAvatarUrl || user.avatarUrl);
      writeDeskLocation('inbox', {}, true);
      setView('inbox', { updateUrl: false });
      connection('connecting', 'Connecting');
      const currentScope = scope;
      stream = new EventSource(`${inboxPath()}/stream`);
      stream.addEventListener('open', () => { if (scope === currentScope) connection('live', 'Live'); });
      stream.addEventListener('error', () => { if (scope === currentScope) connection('offline', 'Reconnecting'); });
      stream.addEventListener('inbox', () => { if (scope === currentScope) teammateAccess.refresh(); });
      for (const name of ['workspace-removed', 'workspace-access-ended']) stream.addEventListener(name, () => {
        if (scope !== currentScope) return;
        clearWorkspace();
        workspaceControls.reload();
      });
      return;
    }
    workspaceSecurity.selectWorkspace(workspace);
    desktopNotifications.selectWorkspace(workspace, user);
    conversationFields.selectWorkspace(workspace);
    inboxTeamManager.render(workspace, [], []);
    officeHoursSettings.render(workspace, []);
    slaSettings.render(workspace, []);
    $('#open-messenger-reply-window').hidden = workspace.role !== 'owner';
    chatReplyUndo.selectWorkspace(workspace);
    inboxLayout.selectUser(user.id);
    inboxTable.selectWorkspace(workspace, user);
    inboxPreferences.selectWorkspace(workspace, user);
    customerProfiles.selectWorkspace(workspace, user.id);
    contactDirectory.selectWorkspace(workspace, user.id);
    eventActivity.selectWorkspace(workspace);
    reportView.selectWorkspace(workspace);
    workforceView.selectWorkspace(workspace, user);
    sequenceView.selectWorkspace(workspace);
    workflowView.selectWorkspace(workspace);
    aiAgentView.selectWorkspace(workspace);
    outboundView.selectWorkspace(workspace);
    engagementView.selectWorkspace(workspace);
    $('#open-site-guides').hidden = workspace.role !== 'owner';
    knowledgeView.selectWorkspace(workspace);
    savedReplies.selectWorkspace(workspace);
    ticketView.selectWorkspace(workspace);
    setAvatarElement($('#account-avatar'), user.name, 'avatar agent-avatar', workspace.userAvatarUrl || user.avatarUrl);
    $('#account-button').title = workspace.environment === 'developer' ? `${user.name} · Developer workspace` : demo ? `${user.name} · Demo workspace` : user.name;
    if (switchingWorkspace) {
      const query = new URLSearchParams(location.search);
      if (location.pathname === settingsPath) {
        const section = query.get('section');
        writeDeskLocation('settings', section ? { section } : {}, true);
      } else if (location.pathname === '/desk' && (!query.has('view') || query.get('view') === 'inbox') &&
          inboxConversationAt(location).workspace !== workspace.id) {
        // Back or Forward to this workspace's conversation keeps the address; choosing a workspace starts at its inbox.
        writeDeskLocation('inbox', {}, true);
      }
    }
    void setupGuide.selectWorkspace();
    void browserPhoneDesk.refresh();
    // Get started opens on its own only on the plain inbox, before the person goes anywhere. The address soon names
    // the conversation the inbox shows first, so compare where they landed and whether they have moved since.
    const landing = new URLSearchParams(location.search);
    landing.delete('workspace'); // A sign-in return names the workspace, and workspaces.js removes it next.
    const landedOnInbox = location.pathname === '/desk' && !landing.size;
    const movesAtLanding = deskMoves;
    restoreDeskLocation();
    void setupGuide.firstRun(() => landedOnInbox && deskMoves === movesAtLanding && state.view === 'inbox' && location.pathname === '/desk');
    connection('connecting', 'Connecting');
    const requestedScope = scope;
    const tab = inboxPresence.reset();
    currentTab = tab;
    stream = new EventSource(`${inboxPath()}/stream?tab=${encodeURIComponent(tab)}`);
    stream.addEventListener('billing-alert', event => {
      if (scope === requestedScope && state.workspace?.role === 'owner') workspaceBilling.receive(JSON.parse(event.data));
    });
    stream.addEventListener('open', () => {
      if (scope !== requestedScope) return;
      connection('live', 'Live');
      inboxPresence.connected();
    });
    for (const event of ['presence', 'presence-snapshot']) stream.addEventListener(event, message => {
      if (scope === requestedScope) inboxPresence.receive(JSON.parse(message.data), event === 'presence-snapshot');
    });
    stream.addEventListener('call', event => {
      if (scope !== requestedScope) return;
      let payload = {};
      try { payload = JSON.parse(event.data || '{}'); } catch { /* ignore */ }
      if (payload.thread) {
        threadCallFlags.set(payload.thread, Date.now());
        if (state.thread?.id === payload.thread) inboxCall.poke();
      }
      void browserPhoneDesk.refresh();
    });
    stream.addEventListener('inbox', event => {
      if (scope !== requestedScope) return;
      let payload = {};
      try { payload = JSON.parse(event.data || '{}'); } catch { /* ignore */ }
      if (payload.kind === 'connected') {
        if (streamDisconnected) {
          streamDisconnected = false;
          invalidateThreadCache();
          void browserPhoneDesk.refresh();
          scheduleInboxRefresh({ includeThread: true, background: true }, 150);
        }
        return;
      }
      if (payload.kind === 'seen') {
        if (payload.id) invalidateThreadCache([payload.id]);
        if (payload.id && payload.id === state.selected && state.view === 'inbox') void loadThread(state.selected, { background: true, force: true });
        return;
      }
      if (payload.kind === 'read' && payload.tab === currentTab) return;
      if (payload.kind === 'read') {
        const affectsSelected = payload.id && payload.id === state.selected;
        if (payload.id) invalidateThreadCache([payload.id]);
        scheduleInboxRefresh({ includeThread: Boolean(affectsSelected), background: true }, 250);
        return;
      }
      invalidateThreadCache();
      desktopNotifications.onActivity();
      void browserPhoneDesk.refresh();
      scheduleInboxRefresh({ includeThread: true, background: true }, 200);
      if (state.view === 'reports') reportView.refreshData();
      if (state.view === 'tickets') ticketView.reload();
      setupGuide.refresh();
    });
    stream.addEventListener('notification-settings', event => {
      if (scope === requestedScope) desktopNotifications.settingsChanged(JSON.parse(event.data));
    });
    stream.addEventListener('tickets', () => { if (scope === requestedScope && state.view === 'tickets') ticketView.reload(); });
    stream.addEventListener('knowledge', () => { if (scope === requestedScope && state.view === 'knowledge') knowledgeView.reload(); });
    stream.addEventListener('sequences', () => { if (scope === requestedScope) sequenceView.reload(); });
    stream.addEventListener('workspace', () => { if (scope === requestedScope) void workspaceControls.refreshName(); });
    stream.addEventListener('outbound', () => { if (scope === requestedScope && state.view === 'outbound') outboundView.reload(); });
    stream.addEventListener('reports', () => { if (scope === requestedScope && state.view === 'reports') reportView.reload(); });
    stream.addEventListener('events', () => {
      if (scope !== requestedScope) return;
      eventActivity.onActivity();
      sequenceView.reload();
      if ((state.view === 'contacts' || (state.view === 'inbox' && state.selected !== null)) && !eventRefresh) {
        eventRefresh = setTimeout(() => {
          eventRefresh = null;
          if (state.view === 'contacts') refresh({ background: true });
          else if (state.view === 'inbox' && state.selected !== null) void loadThread(state.selected, { background: true, force: true });
        }, 600);
      }
    });
    stream.addEventListener('contact-segments', () => {
      if (scope !== requestedScope) return;
      if (state.view === 'contacts') refresh();
      if (state.view === 'outbound') outboundView.reload();
      sequenceView.reload();
    });
    stream.addEventListener('saved-replies', () => { if (scope === requestedScope) savedReplies.reload(); });
    stream.addEventListener('ai-agent', () => { if (scope === requestedScope && state.view === 'ai-agent') void aiAgentView.reload({ background: true }); });
    for (const name of ['workspace-removed', 'workspace-access-ended']) stream.addEventListener(name, () => {
      if (scope !== requestedScope) return;
      clearWorkspace();
      workspaceControls.reload();
    });
    stream.addEventListener('error', () => {
      if (scope !== requestedScope) return;
      streamDisconnected = true;
      connection('offline', 'Reconnecting');
      inboxPresence.disconnected();
    });
  },
  onSignOut() {
    drafts.clear();
    articleDrafts.clear();
    inboxLayout.selectUser(null);
    clearWorkspace();
    for (const dialog of $$('dialog[open]')) dialog.close();
  },
});

syncDetails();
document.addEventListener('visibilitychange', () => {
  if (document.hidden) inboxPresence.typing(false);
  inboxPresence.sync();
  if (!document.hidden) refresh({ includeThread: true });
});
let lastPeriodicRefresh = Date.now();
setInterval(() => {
  if (document.hidden || !state.workspace) return;
  const interval = stream?.readyState === EventSource.OPEN ? 120_000 : 20_000;
  if (Date.now() - lastPeriodicRefresh < interval) return;
  lastPeriodicRefresh = Date.now();
  const sseOpen = stream?.readyState === EventSource.OPEN;
  refresh({ includeThread: !sseOpen, background: true });
  if (!sseOpen) void browserPhoneDesk.refresh();
}, 20_000);
