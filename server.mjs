// First, so the log drain sees everything the other modules print while they load.
import { logDrain } from './log-drain.mjs';
import { onShutdown, shuttingDown } from './shutdown.mjs';
import { processRole } from './process-role.mjs';
import { freeDailyMail, nextMailDay, passesForService } from './mail-allowance.mjs';
import { lockReport, timeBackground, timeRequest } from './query-timing.mjs';
import { openProcessEvents } from './process-events.mjs';
import { isPostgresAddress } from './postgres-store.mjs';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { buildBundle } from './bundles.mjs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gzip, gzipSync } from 'node:zlib';
import { simpleParser } from 'mailparser';
import { accountEmail, hashPassword, sessionSeconds, tokenPattern, verifyPassword, verifyPasswordSync } from './accounts.mjs';
import { newMessageId } from './mail-identifiers.mjs';
import { attributeTypes } from './contacts.mjs';
import { importPeople } from './contact-import.mjs';
import { contactAttribution } from './campaign-attribution.mjs';
import { parseEvent, parseServerEventRequest } from './events.mjs';
import { historicalEventBundleType, mixpanelEventRepairType } from './mixpanel-event-repair.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { openStore } from './store.mjs';
import { readPoolOptions } from './read-pool.mjs';
import { maxAvatarRequestBytes, workspaceAvatarUrl } from './user-avatars.mjs';
import { helpColorPath, helpColorStylesheet } from './help-theme.mjs';
import { helpPage, helpNotFound } from './help-page.mjs';
import { configureHelpDomains, helpDomainAssets, helpDomainLinks, helpDomainRequest } from './help-domains.mjs';
import { configureCustomDomains, openCustomDomainService } from './help-custom-domains.mjs';
import { configureKnowledgeSnapshots } from './knowledge-snapshot-pulls.mjs';
import { companyPortalPage } from './company-portal-page.mjs';
import { configureEmail, unsubscribePage } from './email.mjs';
import { configureWebhookDelivery } from './webhook-delivery.mjs';
import { configureDataConnectors } from './data-connectors.mjs';
import { configureChannelRelays } from './channel-relay.mjs';
import { configureMeta, metaCallbackPath, metaWebhookPath } from './meta-channels.mjs';
import { configureSmsRelays } from './sms-relay.mjs';
import { configureWhatsappHandoffs } from './whatsapp-handoff.mjs';
import { configureReportArchive } from './report-archive.mjs';
import { configureFileStore } from './file-store.mjs';
import { configureDemoOAuth, oauthConsent, oauthRequest } from './demo-oauth.mjs';
import {
  authorizationServerMetadata,
  protectedResourceMetadata,
  renderClaudeAuthPage,
  wwwAuthenticateHeader,
} from './claude-connector-oauth.mjs';
import { createClaudeMcpServer } from './claude-connector-mcp.mjs';
import { configureGoogleAuth, googleCallback } from './google-auth.mjs';
import { scimPassword, scimSchema } from './workspace-scim.mjs';
import { totpKey } from './account-totp.mjs';
import { deploymentLocation, requireDatabaseMode, validateRehearsal } from './deployment-location.mjs';
import { maxMailBytes, parseForwardedInbound, parseInbound, parseRoutedInbound } from './email-inbox.mjs';
import { configureEmailForwarding, forwardingTestSubject, isForwardingTest } from './email-forwarding.mjs';
import { configureSesInbound, startSesInbound } from './ses-inbound.mjs';
import { configureSesSending, openSesSending } from './ses-sending.mjs';
import { domainOf, openSendingDomainSetup } from './sending-domains.mjs';
import { configureStripe, checkoutSessionPattern } from './stripe-billing.mjs';
import { proPriceMinor } from './workspace-plans.mjs';
import { configureWorkspaceSenders } from './workspace-senders.mjs';
import { emailPattern } from './outbound.mjs';
import { openMailboxes } from './mailboxes.mjs';
import { openInboxPresence } from './inbox-presence.mjs';
import { openReportExport } from './report-export.mjs';
import { renderNewsCenter } from './engagement.mjs';
import { responsePage as surveyResponsePage } from './survey-email.mjs';
import { googleScripts, googleImages, googleConnections, measurementOrigin, withMeasurement,
  signupPath, queueSignup, takeSignup, signupPage } from './marketing/measurement.mjs';
import { finishPage as finishMarketingPage, marketingPages } from './marketing/site.mjs';
import { llmsText } from './marketing/llms.mjs';
import { demoChatPages } from './marketing/layout.mjs';
import { readWebsiteSignal } from './workflow-website.mjs';
import { chatAttachmentRequestLimit, readChatAttachments } from './chat-attachments.mjs';
import { createRateLimits, rateLimitAddress } from './rate-limits.mjs';
import { replyAttachmentRequestLimit } from './reply-attachments.mjs';
import { replyTextLimit } from './public/reply-limits.js';
import { maximumRecoveredFileBytes } from './intercom-attachment-recovery.mjs';
import { createMessengerCalls } from './messenger-calls.mjs';
import { callAudioLimit, verifyCallAudio } from './messenger-call-recordings.mjs';
import { relayVoiceLimit } from './channel-relay-voice-notes.mjs';
import { articleEmbedOrigins } from './public/article-embeds.js';
import { escapeHTML, helpPath } from './public/article-content.js';
import { messengerText } from './public/chat-i18n.js';
import { inboxPriorities, noteReactions } from './public/inbox-queue.js';
import { issueActionImportKey, openActionCredentials } from './ai-action-credentials.mjs';
import { importActionBundle } from './ai-action-import.mjs';
import { parseActivityFilters, revisionKey } from './ai-activity.mjs';
import { configureAiProviders } from './ai-providers.mjs';
import { publicAgent } from './ai-agents.mjs';
import { buildRetrievalQuery } from './ai-retrieval.mjs';
import { sanitizeMessages } from './ai-messages.mjs';
import { selfHosted } from './edition.mjs';
import { createReplySuggestions } from './reply-suggestions.mjs';
import { mapInOrder, filterInOrder } from './in-order.mjs';

const demo = process.argv.includes('--demo');
const rehearsal = process.argv.includes('--rehearsal');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
const ownerPassword = process.env.SUPPORT_PASSWORD;
const database = process.env.SUPPORT_DB || (demo ? 'data/support-demo.sqlite' : 'data/support.sqlite');
const location = deploymentLocation(process.env.SUPPORT_DEPLOYMENT_REGION, rehearsal);
if (rehearsal) validateRehearsal(process.env, demo);
requireDatabaseMode(database, rehearsal);
// What this process does (process-role.mjs): requests, background work, or both.
const role = processRole(process.env.SUPPORT_ROLE, database);
const serviceName = process.env.SUPPORT_SERVICE_NAME?.trim() || 'Support Desk';
const owner = {
  name: process.env.SUPPORT_AGENT_NAME?.trim() || undefined,
  username: (process.env.SUPPORT_USER || 'admin').trim().toLowerCase(),
  email: process.env.SUPPORT_USER_EMAIL?.trim() ? accountEmail(process.env.SUPPORT_USER_EMAIL) : undefined,
  workspaceName: process.env.SUPPORT_WORKSPACE_NAME?.trim() || undefined,
  workspaceOwnerEmails: (process.env.SUPPORT_WORKSPACE_OWNER_EMAILS || '').split(',').map(value => value.trim())
    .filter(Boolean).map(accountEmail),
  complimentaryProWorkspaces: (process.env.SUPPORT_COMPLIMENTARY_PRO_WORKSPACES || '').split(',')
    .map(value => value.trim().toLowerCase()).filter(Boolean),
};
const loopback = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '::ffff:127.0.0.1']);
const appOrigin = process.env.SUPPORT_ORIGIN ? origin(process.env.SUPPORT_ORIGIN) : null;
const apiOrigin = process.env.SUPPORT_API_ORIGIN ? origin(process.env.SUPPORT_API_ORIGIN) : null;
// Addresses this installation used before SUPPORT_ORIGIN (PlentyChat was Bettercom, on bettercom.co). They still reach
// it: Messenger snippets installed with them keep working, and a Desk tab still open there can save. Links, emails and
// new snippets use SUPPORT_ORIGIN.
const aliasOrigins = (process.env.SUPPORT_ORIGIN_ALIASES || '').split(/[\s,]+/).filter(Boolean).map(origin);
if (aliasOrigins.some(alias => !alias.startsWith('https:') || alias === appOrigin) || (aliasOrigins.length && !appOrigin?.startsWith('https:')))
  throw new Error('SUPPORT_ORIGIN_ALIASES lists earlier HTTPS origins of an installation with an HTTPS SUPPORT_ORIGIN.');
// Whether a browser Origin is this installation's own page.
const ownOrigin = (value, url) => value === (appOrigin || url.origin) || aliasOrigins.includes(value);
// Cloudflare adds its Web Analytics script to pages when the zone has it turned on.
const cloudflareAnalytics = process.env.SUPPORT_CLOUDFLARE_WEB_ANALYTICS === '1' && !demo && !rehearsal;
// Calls (Messenger voice and video, the browser support line, recordings and supervision) connect browsers directly,
// which rarely works between networks. They stay hidden and unreachable unless the server sets SUPPORT_CALLS=1.
const callsEnabled = process.env.SUPPORT_CALLS === '1';
// On a self-hosted server only invited people get an account, unless it sets SUPPORT_SIGNUPS=1.
const signupsOpen = !selfHosted() || process.env.SUPPORT_SIGNUPS === '1';
const callPath = /^\/(?:inbox\/browser-line$|reports\/calls(?:\/|$)|inbox\/calls\/|inbox\/\d+\/call(?:-recordings)?(?:\/|$))/;
const marketingOrigin = !demo && appOrigin?.startsWith('https:') && !loopback.has(new URL(appOrigin).hostname) ? appOrigin : null;
const widgetOrigins = (process.env.WIDGET_ALLOWED_ORIGINS || '').split(/\s+/).filter(Boolean).map(origin);
const usernamePattern = /^[a-z0-9][a-z0-9_-]{1,31}$/;

function origin(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || value.replace(/\/$/, '') !== url.origin)
    throw new Error('Expected an HTTP(S) origin with no path, credentials, or query.');
  return url.origin;
}

if (!usernamePattern.test(owner.username)) throw new Error('SUPPORT_USER must be 2–32 letters, digits, hyphens, or underscores.');
if (owner.email === null) throw new Error('SUPPORT_USER_EMAIL must be an email address.');
if (owner.workspaceOwnerEmails.includes(null)) throw new Error('SUPPORT_WORKSPACE_OWNER_EMAILS must be email addresses separated by commas.');
if (owner.complimentaryProWorkspaces.some(slug => !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)))
  throw new Error('SUPPORT_COMPLIMENTARY_PRO_WORKSPACES must be workspace addresses (slugs) separated by commas.');
if (serviceName.length > 70 || owner.workspaceName?.length > 70) throw new Error('Service and workspace names must be at most 70 characters.');
if (!ownerPassword && (!loopback.has(host) || (appOrigin && !loopback.has(new URL(appOrigin).hostname)) ||
  (apiOrigin && !loopback.has(new URL(apiOrigin).hostname)))) {
  throw new Error('Set SUPPORT_PASSWORD before serving the support desk on a public address.');
}

const emailDelivery = configureEmail(process.env, demo, appOrigin);
// Account email: confirming a new sign-in address, resetting a password, and workspace invitations.
// A local server with no mail service prints these to its log instead, so each flow can still be followed.
const accountMail = emailDelivery.emailMode === 'smtp' ? 'email'
  : loopback.has(host) && (!appOrigin || loopback.has(new URL(appOrigin).hostname)) ? 'log' : null;
const webhookDelivery = configureWebhookDelivery(process.env.SUPPORT_WEBHOOK_HOSTS,demo);
const connectorDelivery = configureDataConnectors(process.env, demo);
// Event webhooks reach only the hosts in SUPPORT_WEBHOOK_HOSTS, and data connectors only the credentials in
// SUPPORT_DATA_CONNECTOR_CREDENTIALS. Until the server sets them up, both stay hidden in Desk and unreachable.
const eventWebhooksEnabled = webhookDelivery.available;
const dataConnectorsEnabled = connectorDelivery.credentials.size > 0;
const knowledgeSnapshots = configureKnowledgeSnapshots(process.env, demo && loopback.has(host) && !appOrigin);
const customDomainProvider = rehearsal ? null : configureCustomDomains(process.env);
const helpDomains = configureHelpDomains(process.env.SUPPORT_HELP_DOMAINS, process.env.SUPPORT_HELP_PROXY_KEY, {
  appOrigin, aliasOrigins: [...aliasOrigins, apiOrigin].filter(Boolean), demo, localBackend: loopback.has(host), isLoopback: value => loopback.has(value),
  // Behind the PlentyChat Cloudflare Worker the container is reachable only through the Worker.
  edge: Boolean(process.env.SUPPORT_CLOUDFLARE_STATE),
  managed: customDomainProvider && (hostname => store.helpCustomDomains.route(hostname)),
});
const demoApp = configureDemoOAuth(process.env.SUPPORT_DEMO_OAUTH_APP, demo && loopback.has(host) && !appOrigin);
const googleAuth = !demo && !rehearsal ? configureGoogleAuth(process.env) : null;
// Where anyone can sign up and send from the server's own address, what a workspace can do for free has limits. On a
// self-hosted server where people join by invitation, it doesn't.
const sharedService = Boolean(googleAuth) && signupsOpen;
const intercomApiBase = process.env.SUPPORT_INTERCOM_API_BASE?.trim() || null;
const importBroadcastAt = new Map();
const importBroadcastPhase = new Map();
const importBroadcastTimers = new Map();
const importVisiblePhases = new Set(['conversations', 'conversation-reconciliation', 'conversation-images']);
const aiConfig = configureAiProviders(process.env, demo);
aiConfig.onKnowledgeSync = workspaceId => broadcast(workspaceId, 'ai-agent');
// 'async' lets the server keep working while commits travel to the Cloudflare durable copy (cloudflare-sqlite.mjs);
// responses and outgoing requests then wait for the commits made before them instead.
const durableCommits = process.env.SUPPORT_DURABLE_COMMITS || 'sync';
const store = await openStore(database, owner, demo,
  emailDelivery, webhookDelivery, connectorDelivery, demoApp, totpKey(process.env.SUPPORT_TOTP_KEY),
  configureReportArchive(process.env.SUPPORT_REPORT_BUCKETS), process.env.SUPPORT_CLOUDFLARE_STATE,
  { apiBaseOverride: intercomApiBase, onReplySync: id => broadcast(id), async onProgress(id, _jobId, info) {
    const done = Boolean(info?.state && info.state !== 'running');
    const phase = info?.phase || null;
    const prevPhase = importBroadcastPhase.get(id) || null;
    const phaseChanged = Boolean(phase && prevPhase && phase !== prevPhase);
    if (phase) importBroadcastPhase.set(id, phase);
    if (done) {
      clearTimeout(importBroadcastTimers.get(id));
      importBroadcastTimers.delete(id);
      importBroadcastAt.delete(id);
      importBroadcastPhase.delete(id);
      store.aiKnowledge.scheduleHelpCenterSync(id);
      store.aiKnowledge.scheduleSavedRepliesSync(id);
      store.aiKnowledge.scheduleInternalArticlesSync(id);
      await broadcast(id);
      return;
    }
    if (!importVisiblePhases.has(phase) && !phaseChanged) return;
    const now = Date.now();
    const wait = 5_000 - (now - (importBroadcastAt.get(id) || 0));
    if (wait <= 0 || phaseChanged) {
      clearTimeout(importBroadcastTimers.get(id));
      importBroadcastTimers.delete(id);
      importBroadcastAt.set(id, now);
      await broadcast(id);
    } else if (!importBroadcastTimers.has(id)) {
      const timer = setTimeout(async () => {
        importBroadcastTimers.delete(id);
        importBroadcastAt.set(id, Date.now());
        await broadcast(id);
      }, wait);
      timer.unref();
      importBroadcastTimers.set(id, timer);
    }
  } }, aiConfig, { ...readPoolOptions(process.env), durableCommits: durableCommits },
  { config: configureMeta(process.env), onChange: id => broadcast(id) }, configureFileStore(process.env.SUPPORT_FILE_STORE));
// Another process's broadcasts and stream endings, for the streams connected here (process-events.mjs).
const processEvents = openProcessEvents(store.channel, async message => {
  if (message.kind === 'broadcast') await deliverBroadcast(message.workspace, message.event, message.user, message.payload);
  else if (message.kind === 'end') endLocalWorkspaceStreams(message.workspace, message.event, message.user);
  else if (message.kind === 'end-user') endLocalUserStreams(message.user);
  else if (message.kind === 'recheck') await endRefusedStreams(message.workspace ?? null);
  else if (message.kind === 'claude-recheck') await closeClaudeMcpStreams(message);
  else if (message.kind === 'retrieval') store.aiKnowledge.forgetRetrieval(message.workspace, message.agent);
}, {
  // Messages sent while the connection was down are lost: every stream here reloads what it shows, and the AI agents'
  // knowledge is read again.
  onReconnect: () => {
    store.aiKnowledge.forgetRetrieval();
    for (const workspace of new Set([...listeners.values()].map(scope => scope.workspace))) {
      void (async () => {
        for (const event of ['inbox', 'knowledge', 'sequences']) await deliverBroadcast(workspace, event);
      })().catch(error => console.error('Catching up the live streams failed:', error));
    }
  },
});
// An AI agent's knowledge changed here: the other processes drop their copy of it (ai-retrieval.mjs).
store.aiKnowledge.onRetrievalChange((workspace, agent) => processEvents.share({ kind: 'retrieval', workspace, agent }));
// Files saved in the database move to the file store (SUPPORT_FILE_STORE) in the background; see file-store.mjs.
if (!rehearsal && role.jobs) timeBackground('file store', () => store.storedFiles.start());
/** @type {Parameters<typeof import('./pro-ai-runtime.mjs').createAiRuntime>[0]} */
const aiServices = {
  aiAgents: store.aiAgents,
  aiConfig,
  aiActions: store.aiActions,
  aiKnowledge: store.aiKnowledge,
  conversationRedaction: store.conversationRedaction,
  helpLinks: { origin: appOrigin, workspaceSlug: async id => (await store.accounts.workspaceById(id))?.slug },
};
// The AI engine is part of Pro: here in the private repository, sent to a licensed self-hosted server otherwise.
const aiRuntime = store.selfHostedPro ? store.selfHostedPro.runtime(aiServices)
  : (await import('./pro-ai-runtime.mjs')).createAiRuntime(aiServices);
const replySuggestions = createReplySuggestions({ store, aiRuntime, ownAddresses: async workspace => [
  ...(await mailboxes.status(workspace)).addresses, ...(emailDelivery.allowedFrom ?? []),
  ...(emailDelivery.from ? [emailDelivery.from] : []), await workspaceAddress(workspace),
  ...(await workspaceSenders?.earlierAddresses(workspace) ?? [])].filter(Boolean) });
// Only a reviewed, literal answer to a public first question can bypass the model.
// Match the entire message before retrieval can truncate or combine turns.
/**
 * @param {Awaited<ReturnType<typeof import('./ai-messages.mjs').sanitizeMessages>>} history
 */
async function approvedAnswer(workspaceId, agent, history, original, procedures, personalized, overrides) {
  if (agent.generalInstructions?.trim() || agent.guardrails?.trim()) return null;
  if (personalized || procedures.length || Object.keys(overrides || {}).length || history.length !== 1 ||
      history[0].role !== 'user' || history[0].content !== original?.trim()) return null;
  return store.aiKnowledge.instantAnswer(workspaceId, agent.id, history[0].content);
}

const smsRelays = configureSmsRelays(process.env.SUPPORT_SMS_RELAYS);
store.smsRelay.install(smsRelays);
store.whatsappHandoff.install(configureWhatsappHandoffs(process.env.SUPPORT_WHATSAPP_HANDOFFS));
const { accounts, contacts, contactSearch, contactExports, companies, companySegments, qualification, events, reports, knowledge, widgetHelpPolicy, outbound, sequences, savedReplies, emailInbox, inboxTeams, workspaceSecurity } = store;
const channelRelays = configureChannelRelays(process.env.SUPPORT_CHANNEL_RELAYS);
store.channelRelay.install(channelRelays.bindings);
const reportExport = openReportExport(reports, store.tickets);
const messengerCalls = createMessengerCalls(Date.now, store.messengerCallOperations, store.messengerCallRecordings,
  async (workspace, team, time) => {
    const online = new Set((await filterInOrder([...listeners.values()], async scope => scope.workspace === workspace &&
      scope.seat === 'full' && scope.tab && !(await streamRefused(scope)))).map(scope => scope.user));
    return (await store.routing.browserLineTeammates(workspace, team, time)).filter(teammate => online.has(teammate));
  },
  async (workspace, thread) => {
    await broadcast(workspace);
    await broadcast(workspace, 'call', null, { thread });
  });
// Work a stopped process left half done goes back in its queue. Only the process that runs the jobs does it, so a
// web process starting beside it doesn't take back work it is doing.
if (!rehearsal && role.jobs) {
  await store.messengerCallOperations.recover(Date.now());
  await store.browserPhoneLine.recover();
  await outbound.recover();
  await emailInbox.recover();
  await store.emailParticipants.recover();
  await store.aiKnowledge.recover();
}
// One process seeds the demo data: the one that runs the jobs.
if (demo && role.jobs) await store.seedDemo();
const primaryWorkspace = await accounts.workspaceById(1);
const widgetWorkspace = url => url.searchParams.has('workspace')
  ? accounts.workspaceBySlug(url.searchParams.get('workspace')) : primaryWorkspace;

const hash = value => createHash('sha256').update(value).digest();
const cookieName = 'dripshipper_desk';
const requestWorkspace = new WeakMap();
const listeners = new Map();
const streamRefused = async scope => (scope.token && !(await accounts.sessionUser(scope.token)))
  || !(await accounts.workspaceFor(scope.workspace, scope.user, scope.client.issuedAt)) || workspaceAccessRefusal(scope.workspace, scope.client);
const presence = openInboxPresence(listeners, async scope => !(await streamRefused(scope)));
const presenceSweep = setInterval(presence.sweep, 5_000);
presenceSweep.unref();
// Every 10 minutes, how long each request kind and background job held the database's write lock (query-timing.mjs).
const lockReports = setInterval(() => {
  const line = lockReport();
  if (line) console.log(`${role.name}: ${line}`);
}, 10 * 60_000);
lockReports.unref();
// Background work runs where the jobs run (process-role.mjs). A stopping process starts no new round and waits for
// the rounds that are running (see the shutdown steps at the end of this file).
const backgroundTimers = new Set();
let backgroundRunning = 0;
let backgroundIdle = null;
/**
 * @param {string} name What the work is called in the write-lock report (lockReport, query-timing.mjs).
 * @param {(...args: any[]) => Promise<any> | void} run
 * @param {number} interval
 */
function backgroundWork(name, run, interval) {
  if (rehearsal || !role.jobs) return;
  // A round still running when the next is due makes that one skip. On Postgres a round slower than its interval
  // would otherwise start again and again, and the rounds would queue for the write transaction without end.
  let running = false;
  const timer = setInterval(async () => {
    if (shuttingDown() || running) return;
    running = true;
    backgroundRunning++;
    try {
      await timeBackground(name, run);
    } catch (error) {
      console.error('Background work failed:', error);
    } finally {
      running = false;
      if (--backgroundRunning === 0) backgroundIdle?.();
    }
  }, interval);
  timer.unref();
  backgroundTimers.add(timer);
}
backgroundWork('report schedules', async () => {
  try { await store.reportSnapshots.deliverDue(); }
  catch (error) { console.error('Report snapshot scheduling failed.', error); }
}, 5_000);
// Replies customers still send to Intercom's addresses: each workspace that turned this on is checked every two minutes.
backgroundWork('Intercom reply sync', async () => {
  try { await store.intercomReplySync.runDue(); }
  catch (error) { console.error('Intercom reply sync scheduling failed.', error); }
}, 15_000);
// Facebook and Instagram replies go out when they're saved; this sends any that waited for a retry or a restart.
backgroundWork('Facebook and Instagram delivery', async () => {
  (store.metaChannels).deliverAll().catch(error => console.error('Facebook and Instagram delivery failed.', error));
}, 15_000);
// A suggested reply for each customer message that waits for the team, written before anyone opens it.
backgroundWork('suggested replies', () => replySuggestions.prepareDue(), 2_000);
backgroundWork('old suggested replies', () => store.suggestedReplies.purge(), 60 * 60_000);
const rateLimits = createRateLimits();
const heartbeat = setInterval(async () => {
  for (const [listener, scope] of listeners) {
    if ((await streamRefused(scope))) listener.end();
    else listener.write(': heartbeat\n\n');
  }
  rateLimits.sweep();
}, 20_000);
heartbeat.unref();

/**
 * @param {{ unread: Awaited<ReturnType<typeof import('./contact-import.mjs').importPeople>>['unread'] }} payload
 */
async function broadcast(workspace, event = 'inbox', user = null, payload = {}) {
  processEvents.share({ kind: 'broadcast', workspace, event, user, payload });
  await deliverBroadcast(workspace, event, user, payload);
}

// The live event streams connected to this process.
async function deliverBroadcast(workspace, event = 'inbox', user = null, payload = {}) {
  for (const [listener, scope] of listeners) {
    if (scope.workspace !== workspace || (user !== null && scope.user !== user)) continue;
    if (scope.seat === 'limited' && event !== 'inbox') continue;
    if ((await streamRefused(scope))) listener.end();
    else listener.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }
}

function endWorkspaceStreams(workspace, event, user = null) {
  processEvents.share({ kind: 'end', workspace, event, user });
  endLocalWorkspaceStreams(workspace, event, user);
}

function endLocalWorkspaceStreams(workspace, event, user = null) {
  for (const [listener, scope] of listeners) {
    if (scope.workspace !== workspace || (user !== null && scope.user !== user)) continue;
    listener.end(`event: ${event}\ndata: {}\n\n`);
  }
}

// Streams whose sign-in or access no longer holds end (the heartbeat does this every 20 s as well).
async function endRefusedStreams(workspace = null) {
  for (const [listener, scope] of listeners) {
    if ((workspace === null || scope.workspace === workspace) && (await streamRefused(scope))) listener.end();
  }
}

function endUserStreams(id) {
  processEvents.share({ kind: 'end-user', user: id });
  endLocalUserStreams(id);
}

function endLocalUserStreams(id) {
  for (const [listener, scope] of listeners) if (scope.user === id && scope.token) listener.end();
}

// Every process hears the others: a web process once its own streams can be reached, and a jobs process too, since
// AI replies it writes in the background need the agents' current knowledge.
const stopHearingProcesses = await processEvents.listen();

const presenceTab = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);

const forwarding = demo || rehearsal ? null :
  configureEmailForwarding(process.env.SUPPORT_EMAIL_FORWARDING_ADDRESS, process.env.SUPPORT_EMAIL_FORWARDING_SECRET);
const emailForwarding = store.emailForwarding;
const customDomains = customDomainProvider && openCustomDomainService(store.helpCustomDomains, customDomainProvider, {
  // PlentyChat's own addresses, and hostnames the operator mapped in SUPPORT_HELP_DOMAINS, can't be connected.
  reserved: hostname => {
    const own = [appOrigin, ...aliasOrigins].filter(Boolean).map(value => new URL(value).hostname);
    return helpDomains.configured(hostname) || own.some(name => hostname === name || hostname.endsWith('.' + name));
  },
});
async function inboxMailChanged(workspace) {
  await broadcast(workspace);
  await broadcast(workspace, 'sequences');
}
const mailboxes = await openMailboxes(process.env.SUPPORT_IMAP_ACCOUNTS, demo, accounts, emailInbox, inboxMailChanged,
  emailDelivery.allowedFrom, forwarding && emailForwarding, { poll: role.jobs });
const mailboxAllowsMatching = async (workspace, address) => (demo || mailboxes.hasImap(workspace)) &&
  (await mailboxes.status(workspace)).addresses.includes(address);
if (forwarding) store.emailSettings.setMailboxMatchingPolicy(mailboxAllowsMatching);
const workspaceSenders = forwarding &&
  configureWorkspaceSenders(process.env.SUPPORT_EMAIL_WORKSPACE_DOMAIN, forwarding, store.workspaceNames);
// Checked at startup so a mistyped setting stops the server before it serves anything.
const sesInbound = forwarding && configureSesInbound(process.env);
// Stripe sells the Pro plan. Off (null) until its three settings are set, and always off in a read-only rehearsal.
const stripe = !rehearsal && !store.selfHostedPro && configureStripe(process.env);
// Sells Pro to self-hosted servers, on plentychat.co only (pro-licenses.mjs).
const licenseSales = stripe ? await (async () => {
  const { configureLicenseKey, openLicenseSales } = await import('./pro-licenses.mjs');
  const key = configureLicenseKey(process.env);
  return key && store.extend(database => openLicenseSales(database, stripe, key));
})() : null;
const workspaceAddress = async workspace => (await workspaceSenders?.address(workspace)) ?? null;
const claudeMcpStreams = new Set();
const MAX_CLAUDE_MCP_STREAMS = 100;
const MAX_CLAUDE_MCP_STREAMS_PER_CREDENTIAL = 4;

async function claudeStreamAccessDenial(entry) {
  if (!(await store.claudeConnector.isCredentialActive(entry))) {
    return { status: 401, reason: 'Access token is no longer active.' };
  }
  const checkOneWorkspace = async wsId => {
    const ws = await accounts.workspaceFor(wsId, entry.userId, entry.issuedAt);
    if (!ws || ws.role !== 'owner' || ws.seat !== 'full') {
      return { status: 403, reason: 'Active full-seat workspace owner access is required.' };
    }
    const requiredRev = await store.workspaceSaml.enforcedRevision(wsId);
    if (requiredRev !== null && (entry.allOwned || entry.workspaceId !== wsId || entry.samlRevision !== requiredRev)) {
      return { status: 403, reason: 'This workspace requires SAML single sign-on. Re-authorize Claude after signing in with SAML.' };
    }
    const refusal = await workspaceAccessRefusal(wsId, entry.client);
    if (refusal) return refusal;
    return null;
  };
  const targets = new Set();
  if (entry.workspaceId) targets.add(entry.workspaceId);
  if (entry.activeWorkspaceId) targets.add(entry.activeWorkspaceId);
  if (targets.size) {
    for (const wsId of targets) {
      const denial = await checkOneWorkspace(wsId);
      if (denial) return denial;
    }
    return null;
  }
  if (entry.allOwned) {
    const owned = (await accounts.workspaces(entry.userId, entry.issuedAt)).filter(w => w.role === 'owner' && w.seat === 'full');
    for (const w of owned) {
      const requiredRev = await store.workspaceSaml.enforcedRevision(w.id);
      if (requiredRev !== null) continue;
      if (!(await workspaceAccessRefusal(w.id, entry.client))) return null;
    }
  }
  return { status: 403, reason: 'Active full-seat workspace owner access is required.' };
}

function endClaudeMcpStream(entry) {
  clearInterval(entry.keepalive);
  claudeMcpStreams.delete(entry);
  if (!entry.res.writableEnded) entry.res.end();
}

async function closeClaudeMcpStreams({ grantId = null, tokenId = null, userId = null, workspaceId = null, recheck = false } = {}) {
  for (const entry of [...claudeMcpStreams]) {
    if (recheck) {
      try {
        if (await claudeStreamAccessDenial(entry)) endClaudeMcpStream(entry);
      } catch {
        endClaudeMcpStream(entry);
      }
      continue;
    }
    const match = (grantId !== null && entry.grantId === grantId) ||
      (tokenId !== null && entry.tokenId === tokenId) ||
      (userId !== null && entry.userId === userId) ||
      (workspaceId !== null && (entry.workspaceId === workspaceId || entry.activeWorkspaceId === workspaceId));
    if (match) endClaudeMcpStream(entry);
  }
}

function broadcastClaudeRecheck(filter) {
  void closeClaudeMcpStreams(filter);
  processEvents.share({ kind: 'claude-recheck', ...filter });
}

const claudeMcp = createClaudeMcpServer({
  store,
  mailboxes,
  forwarding,
  forwardingStatus: id => forwardingStatus(id),
  workspaceSenders,
  workspaceAddress,
  broadcast: (id, event) => broadcast(id, event),
  sendInviteMail: async (ws, inviter, invite, origin) => sendInvitationMail(
    ws.id,
    invite.email,
    `${inviter.name} invited you to ${ws.name} on ${serviceName}`,
    [
      `Hi ${invite.name},`,
      `${inviter.name} invited you to join ${ws.name} on ${serviceName}. Open this link to accept:`,
      `${origin}/desk#invite=${invite.token}`,
      'The link works for one person and expires in seven days. If you weren’t expecting it, ignore this email.',
    ],
  ),
  limitFreeAi: (workspaceId, kind) => limitFreeAi(workspaceId, kind),
  limitNewWorkspace: userId => limitNewWorkspace(userId),
  appOrigin,
  apiOrigin,
  widgetOrigins,
  serviceName,
  intercomApiBase,
  rehearsal,
});
// Workspaces can send from their own support address once Amazon SES has verified its domain (sending-domains.mjs).
// It needs forwarding, which brings customers' replies to that address back into PlentyChat, and the installation's own
// sender, which mail falls back to. Off in a rehearsal.
const sesSending = forwarding && !rehearsal && emailDelivery.deliver && configureSesSending(process.env);
if (sesSending && !appOrigin?.startsWith('https://') && !(appOrigin && loopback.has(new URL(appOrigin).hostname)))
  throw new Error('Sending from workspace domains requires an HTTPS SUPPORT_ORIGIN.');
const sesMail = sesSending && openSesSending(sesSending, { origin: appOrigin, footer: process.env.SUPPORT_EMAIL_FOOTER?.trim() });
const sendingDomains = sesMail && openSendingDomainSetup({ domains: store.sendingDomains, ses: sesMail,
  installation: new URL(appOrigin).hostname, earlierInstallations: aliasOrigins.map(alias => new URL(alias).hostname),
  reserved: [new URL(appOrigin).hostname, ...aliasOrigins.map(alias => new URL(alias).hostname), apiOrigin && new URL(apiOrigin).hostname,
    forwarding.domain, workspaceSenders?.domain,
    domainOf(emailDelivery.from), domainOf(emailDelivery.replyTo), ...(emailDelivery.earlierFrom ?? []).map(domainOf)] });
const customSender = async workspace => (await sendingDomains?.sender(workspace, await emailForwarding.get(workspace))) ?? null;
// Pending sending domains are checked every few minutes and verified ones a few times a day, one per tick.
if (sendingDomains) backgroundWork('sending domains', () => { void sendingDomains.checkDue(); }, 15_000);
// The service's earlier sender addresses (SUPPORT_EMAIL_FROM_EARLIER) count as shared too: a reply queued before the
// sender moved still goes out from the workspace's own address.
const sharedSenders = new Set([emailDelivery.from, emailDelivery.replyTo, ...(emailDelivery.earlierFrom ?? [])].filter(Boolean)
  .map(address => address.toLowerCase()));
const sharedSender = address => !address || sharedSenders.has(address.toLowerCase());
// Email that would go out from the service's shared address uses the workspace's own address instead, so customers
// see which company wrote and their replies come back to that workspace. Once the workspace's support address can send,
// email whose replies go to that support address comes from it, while threads customers started on the workspace's
// PlentyChat address keep replying from that one.
async function workspaceMail(job) {
  const own = await workspaceAddress(job.workspace);
  const replyTo = own && sharedSender(job.replyTo) ? own : job.replyTo;
  if (!sharedSender(job.from)) return { ...job, replyTo };
  const custom = await customSender(job.workspace);
  return { ...job, from: custom && replyTo?.toLowerCase() === custom ? custom : own ?? job.from, replyTo };
}
// Sends one support email. Mail from a workspace's own address goes through Amazon SES. If SES refuses it for good
// (an AWS account still in the SES sandbox, say), it goes out from the workspace's PlentyChat address instead, and the
// server warns once an hour per workspace and reason.
const sesRefusalsLogged = new Map();
async function deliverWorkspaceMail(job) {
  const mail = await workspaceMail(job);
  // Only the service's own workspace writes under the service's name.
  if (sharedService && mail.workspace !== 1 && passesForService(mail.fromName || mail.brand || mail.workspaceName)) mail.fromName = 'Customer support';
  const custom = sesMail && mail.from ? (await customSender(mail.workspace)) : null;
  if (!custom || mail.from.toLowerCase() !== custom) return emailDelivery.deliver(mail);
  try {
    return await sesMail.deliver(mail);
  } catch (error) {
    if (error.responseCode !== 550) throw error;
    const key = mail.workspace + ':' + (error.sesType || '');
    const now = Date.now();
    if (!(sesRefusalsLogged.get(key) > now - 3_600_000)) {
      if (sesRefusalsLogged.size >= 1000) sesRefusalsLogged.clear();
      sesRefusalsLogged.set(key, now);
      console.warn(`Amazon SES refused mail from ${domainOf(custom)} for workspace ${mail.workspace} (${error.sesType || 'no reason given'}). ` +
        'It was sent from the workspace’s PlentyChat address instead.');
    }
    return emailDelivery.deliver({ ...mail, from: (await workspaceAddress(mail.workspace)) ?? emailDelivery.from });
  }
}
store.messengerFallback.setMailboxReader(async workspace => (await accounts.isDeveloper(workspace)) ? null :
  (await mailboxes.address(workspace)) || (await workspaceAddress(workspace)) || emailDelivery.replyTo || emailDelivery.from);

let nextSegmentScan = 0;
backgroundWork('sequences', async () => {
  const now = Date.now();
  const scanSegments = now >= nextSegmentScan;
  if (scanSegments) nextSegmentScan = now + 5_000;
  try {
    const { inbox, changed } = await sequences.tick(now, scanSegments);
    for (const workspace of inbox) await broadcast(workspace);
    for (const workspace of changed) await broadcast(workspace, 'sequences');
  } catch (error) { console.error('Sequence worker:', error); }
}, 1_000);

backgroundWork('contact exports', async () => {
  try { await contactExports.process(Date.now()); }
  catch (error) { console.error('Contact export queue:', error); }
}, 1_000);

backgroundWork('article publication', async () => {
  try {
    for (const workspace of (await knowledge.publishDue(Date.now()))) {
      await broadcast(workspace, 'knowledge');
      store.aiKnowledge.scheduleHelpCenterSync(workspace);
    }
  } catch (error) { console.error('Article publication queue:', error); }
}, 1_000);

backgroundWork('inbox queues', async () => {
  try {
    const now = Date.now();
    const at = new Date(now).toISOString();
    const ticketsChanged = await store.tickets.drainAssignmentQueue(at);
    const changed = new Set([...await store.wakeSnoozes(now), ...await store.routing.drain(at), ...ticketsChanged,
      ...await store.workflows.expireChoices(now), ...await store.workflows.sweepSla(now)]);
    for (const workspace of changed) await broadcast(workspace);
    for (const workspace of ticketsChanged) await broadcast(workspace, 'tickets');
  } catch (error) { console.error('Inbox queues:', error); }
}, 1_000);

backgroundWork('chat reply queue', async () => {
  try {
    for (const workspace of (await store.chatReplyQueue.flush(Date.now()))) await broadcast(workspace);
  } catch (error) { console.error('Chat reply queue:', error); }
}, 250);

// Reads an email's files back from the file store: a reply's attachments and signature logo, a campaign's image.
async function storedEmailFiles(job) {
  const [files, emailImage, signatureLogo] = await Promise.all([
    job.files && Promise.all(job.files.map(file => store.storedFiles.load(file))),
    job.emailImage && loadImage(job.emailImage),
    job.signatureLogoKey && loadImage({ content: job.signatureLogo, contentKey: job.signatureLogoKey, contentSize: job.signatureLogoSize }),
  ]);
  return { ...(files && { files }), ...(emailImage && { emailImage }), ...(signatureLogo && { signatureLogo: signatureLogo.content }) };
}

// Where anyone can sign up, a Free workspace can write to only so many people a day who didn't write to it (mail-allowance.mjs).
const { mailAllowance } = store;
const limitsMail = sharedService;
const mailUsedUp = `This workspace has reached the ${freeDailyMail} new emails a day that Free includes. Try again tomorrow, or upgrade to Pro.`;
const mailLeft = workspace => limitsMail ? mailAllowance.remaining(workspace) : Infinity;
async function takeMail(workspace, kind = 'new', now = Date.now()) {
  if (limitsMail && !(await mailAllowance.take(workspace, now, kind)))
    throw Object.assign(new Error('This workspace reached the emails a day that Free includes.'),
      { mailLimit: true, postponedUntil: nextMailDay(now) + Math.floor(Math.random() * 3_600_000) });
}

let mailWorking = false;
// Whether the last round found mail to send (deliverQueuedEmail).
let mailSending = false;

async function requireLiveDelivery(workspace) {
  if ((await accounts.workspaceById(workspace))?.environment !== 'live')
    throw Object.assign(new Error('Email delivery is disabled in this workspace.'), { status: 409, responseCode: 550 });
}

// Sends one queued email: a verification code, a copy for a chat's email participant, a reply or a campaign email, the
// first that is due. False when none was. Each claim reads before it opens a write transaction, so a queue with nothing
// due costs one read and never takes the database's write lock.
async function deliverOneEmail(now) {
  const verification = await store.workflows.verification.claim(now);
  if (verification) {
    try {
      await requireLiveDelivery(verification.workspace);
      await takeMail(verification.workspace, 'reply');
      await deliverWorkspaceMail(verification);
      await store.workflows.verification.finish(verification.id, false);
    } catch {
      await store.workflows.verification.finish(verification.id, true);
    }
    return true;
  }
  const participant = await store.emailParticipants.claim(now);
  if (participant) {
    let failure;
    try {
      await requireLiveDelivery(participant.workspace);
      await takeMail(participant.workspace);
      await deliverWorkspaceMail({ ...participant, replyTo: (await mailboxes.address(participant.workspace)) || participant.replyTo });
    } catch (error) { failure = error; }
    await store.emailParticipants.finish(participant, failure, Date.now());
    await broadcast(participant.workspace, 'inbox');
    return true;
  }
  const emailOrigin = appOrigin || `http://${host.includes(':') ? `[${host}]` : host}:${server.address()?.port ?? port}`;
  const reply = await emailInbox.claimReply(now, emailOrigin);
  const job = reply || (await outbound.claimEmail(now));
  if (!job) return false;
  if (reply || job.ready) {
    let failure;
    let receipt;
    try {
      await requireLiveDelivery(job.workspace);
      // Attachments, the campaign image and the signature logo may already be in the file store. A file that can't be
      // read yet is a temporary failure (451), so the email is tried again instead of failing.
      const stored = await storedEmailFiles(job).catch(error => {
        throw Object.assign(new Error('An attached file could not be read.'),
          { responseCode: 451, fileStoreUnavailable: Boolean(error?.storeUnavailable) });
      });
      // Answers to someone who emailed first, and notices to a signed-in Messenger customer, count apart.
      const kind = reply && (job.customerWrote || job.fallback) ? 'reply' : 'new';
      const counted = Date.now();
      await takeMail(job.workspace, kind, counted);
      try {
        receipt = await deliverWorkspaceMail({ ...job, ...stored,
          replyTo: reply ? job.replyTo : (await mailboxes.address(job.workspace)) || job.replyTo });
      } catch (error) {
        const code = Number(error?.responseCode);
        if (limitsMail && code >= 400 && code < 500) await mailAllowance.giveBack(job.workspace, counted, kind);
        throw error;
      }
    } catch (error) { failure = error; }
    const at = Date.now();
    if (reply) await emailInbox.finishReply(job, failure, at, receipt?.providerId ?? null);
    else await outbound.finishEmail(job, failure, at, receipt?.providerId ?? null);
  }
  await broadcast(job.workspace, reply ? 'inbox' : job.campaign === null ? 'sequences' : 'outbound');
  return true;
}

async function deliverQueuedEmail(now) {
  if (mailWorking || !emailDelivery.deliver) return;
  mailWorking = true;
  try {
    // Most seconds nothing is due: one sender looks. Once it finds mail, four send at once until a round finds none.
    const results = await Promise.allSettled(Array.from({ length: mailSending ? 4 : 1 }, () => deliverOneEmail(now)));
    mailSending = results.some(result => result.status === 'fulfilled' && result.value);
    for (const result of results) if (result.status === 'rejected') console.error('Email queue:', result.reason);
  } finally {
    mailWorking = false;
  }
}

backgroundWork('campaigns', async () => {
  const now = Date.now();
  try {
    const { inbox, changed } = await outbound.deliverInApp(now);
    for (const workspace of inbox) await broadcast(workspace);
    for (const workspace of changed) await broadcast(workspace, 'outbound');
  } catch (error) { console.error('Outbound worker:', error); }
  timeBackground('email queue', () => deliverQueuedEmail(now)).catch(error => console.error('Email queue:', error));
}, 1_000);

async function publishUsageAlert(alert) {
  for (const member of (await accounts.members(alert.workspace))) {
    if (member.role === 'owner') await broadcast(alert.workspace, 'billing-alert', member.id,
      { channel: alert.channel, count: alert.count, threshold: alert.threshold });
  }
}

backgroundWork('usage alerts', async () => {
  try {
    for (const alert of (await store.workspaceBilling.evaluateAlerts())) await publishUsageAlert(alert);
  } catch (error) {
    console.error('Usage alert evaluation:', error);
  }
}, 15_000);

let webhookWorking=false;
if (webhookDelivery.available) backgroundWork('webhooks', async()=>{
  if (webhookWorking) return;
  webhookWorking=true;
  try { await store.workspaceWebhooks.process(); }
  catch (error) { console.error('Webhook queue:',error); }
  finally { webhookWorking=false; }
},1000);

// Self-hosted: renews each Pro license once a day (self-hosted-pro.mjs).
const { selfHostedPro } = store;
if (selfHostedPro) backgroundWork('Pro licenses', async () => {
  for (const workspace of await selfHostedPro.refreshDue()) await broadcast(workspace, 'ai-agent');
}, 15 * 60_000);

let sequenceWebhookWorking = false;
if (webhookDelivery.available) backgroundWork('sequence webhooks', async () => {
  if (sequenceWebhookWorking) return;
  sequenceWebhookWorking = true;
  try {
    const workspace = await store.sequenceWebhooks.process();
    if (workspace) await broadcast(workspace, 'sequences');
  } catch (error) { console.error('Sequence webhook queue:', error); }
  finally { sequenceWebhookWorking = false; }
}, 1000);

const deskPages = new Set(['/desk', '/desk/email-setup', '/desk/settings']);
const assets = new Map([
  ...marketingPages,
  ['/case-study.css', ['case-study.css', 'text/css']],
  ['/marketing.css', ['marketing.css', 'text/css']],
  ['/marketing-card.png', ['marketing-card.png', 'image/png']],
  ['/home.css', ['home.css', 'text/css']],
  ['/home.js', ['home.js', 'text/javascript']],
  ['/measurement.js', ['measurement.js', 'text/javascript']],
  ['/site-nav.js', ['site-nav.js', 'text/javascript']],
  ['/demo-chat.js', ['demo-chat.js', 'text/javascript']],
  ...Array.from(deskPages, path => [path, ['desk.html', 'text/html']]),
  ['/chat', ['chat.html', 'text/html']],
  ['/widget', ['chat.html', 'text/html']],
  ['/desk.js', ['desk.js', 'text/javascript']],
  ['/desk-theme.js', ['desk-theme.js', 'text/javascript']],
  ['/desk-boot.js', ['desk-boot.js', 'text/javascript']],
  ['/inbox-layout.js', ['inbox-layout.js', 'text/javascript']],
  ['/inbox-queue.js', ['inbox-queue.js', 'text/javascript']],
  ['/inbox-location.js', ['inbox-location.js', 'text/javascript']],
  ['/inbox-language.js', ['inbox-language.js', 'text/javascript']],
  ['/inbox-table.js', ['inbox-table.js', 'text/javascript']],
  ['/inbox-presence.js', ['inbox-presence.js', 'text/javascript']],
  ['/inbox-preferences.js', ['inbox-preferences.js', 'text/javascript']],
  ['/inbox-views.js', ['inbox-views.js', 'text/javascript']],
  ['/inbox-teams.js', ['inbox-teams.js', 'text/javascript']],
  ['/office-hours.js', ['office-hours.js', 'text/javascript']],
  ['/copy-buttons.js', ['copy-buttons.js', 'text/javascript']],
  ['/setup-guide.js', ['setup-guide.js', 'text/javascript']],
  ['/sla.js', ['sla.js', 'text/javascript']],
  ['/inbox-routing.js', ['inbox-routing.js', 'text/javascript']],
  ['/inbox-notifications.js', ['inbox-notifications.js', 'text/javascript']],
  ['/inbox-workload.js', ['inbox-workload.js', 'text/javascript']],
  ['/tickets.js', ['tickets.js', 'text/javascript']],
  ['/ticket-engineering.js', ['ticket-engineering.js', 'text/javascript']],
  ['/reply-suggestions.js', ['reply-suggestions.js', 'text/javascript']],
  ['/chat-reply-undo.js', ['chat-reply-undo.js', 'text/javascript']],
  ['/launcher-visibility.js', ['launcher-visibility.js', 'text/javascript']],
  ['/chat-ticket-space.js', ['chat-ticket-space.js', 'text/javascript']],
  ['/chat-messages-space.js', ['chat-messages-space.js', 'text/javascript']],
  ['/chat-attachments.js', ['chat-attachments.js', 'text/javascript']],
  ['/messenger-call.js', ['messenger-call.js', 'text/javascript']],
  ['/call-operations.js', ['call-operations.js', 'text/javascript']],
  ['/call-recording.js', ['call-recording.js', 'text/javascript']],
  ['/call-recordings-desk.js', ['call-recordings-desk.js', 'text/javascript']],
  ['/call-supervision.js', ['call-supervision.js', 'text/javascript']],
  ['/browser-phone-line.js', ['browser-phone-line.js', 'text/javascript']],
  ['/browser-phone-line.css', ['browser-phone-line.css', 'text/css']],
  ['/browser-phone-desk.js', ['browser-phone-desk.js', 'text/javascript']],
  ['/mobile-ticket-replies.js', ['mobile-ticket-replies.js', 'text/javascript']],
  ['/inbox-start.js', ['inbox-start.js', 'text/javascript']],
  ['/email-channel-settings.js', ['email-channel-settings.js', 'text/javascript']],
  ['/email-side-conversations.js', ['email-side-conversations.js', 'text/javascript']],
  ['/workspaces.js', ['workspaces.js', 'text/javascript']],
  ['/workspace-owners.js', ['workspace-owners.js', 'text/javascript']],
  ['/workspace-settings.js', ['workspace-settings.js', 'text/javascript']],
  ['/workspace-scim.js', ['workspace-scim.js', 'text/javascript']],
  ['/account-totp.js', ['account-totp.js', 'text/javascript']],
  ['/account-settings.js', ['account-settings.js', 'text/javascript']],
  ['/user-avatar.js', ['user-avatar.js', 'text/javascript']],
  ['/workspace-saml.js', ['workspace-saml.js', 'text/javascript']],
  ['/deployment-location.js', ['deployment-location.js', 'text/javascript']],
  ['/historical-import.js', ['historical-import.js', 'text/javascript']],
  ['/intercom-import.js', ['intercom-import.js', 'text/javascript']],
  ['/custom-objects.js', ['custom-objects.js', 'text/javascript']],
  ['/workspace-webhooks.js', ['workspace-webhooks.js', 'text/javascript']],
  ['/data-connectors.js', ['data-connectors.js', 'text/javascript']],
  ['/channel-relays.js', ['channel-relays.js', 'text/javascript']],
  ['/meta-channels.js', ['meta-channels.js', 'text/javascript']],
  ['/relay-voice-notes.js', ['relay-voice-notes.js', 'text/javascript']],
  ['/demo-oauth.js', ['demo-oauth.js', 'text/javascript']],
  ['/claude-connector.js', ['claude-connector.js', 'text/javascript']],
  ['/outbound-engagement.js', ['outbound-engagement.js', 'text/javascript']],
  ['/workspace-security.js', ['workspace-security.js', 'text/javascript']],
  ['/workspace-billing.js', ['workspace-billing.js', 'text/javascript']],
  ['/mobile-onboarding.js', ['mobile-onboarding.js', 'text/javascript']],
  ['/sms-preferences.js', ['sms-preferences.js', 'text/javascript']],
  ['/mobile-notification.js', ['mobile-notification.js', 'text/javascript']],
  ['/workspace-teammates.js', ['workspace-teammates.js', 'text/javascript']],
  ['/messenger-agent-profile.js', ['messenger-agent-profile.js', 'text/javascript']],
  ['/messenger-brands.js', ['messenger-brands.js', 'text/javascript']],
  ['/messenger-brand-preview.html', ['messenger-brand-preview.html', 'text/html']],
  ['/chat-brand.js', ['chat-brand.js', 'text/javascript']],
  ['/chat-home.js', ['chat-home.js', 'text/javascript']],
  ['/chat-i18n.js', ['chat-i18n.js', 'text/javascript']],
  ['/messenger-language-settings.js', ['messenger-language-settings.js', 'text/javascript']],
  ['/messenger-home.js', ['messenger-home.js', 'text/javascript']],
  ['/messenger-home-cards.js', ['messenger-home-cards.js', 'text/javascript']],
  ['/article-api-settings.js', ['article-api-settings.js', 'text/javascript']],
  ['/outbound-smart-links.js', ['outbound-smart-links.js', 'text/javascript']],
  ['/conversation-fields.js', ['conversation-fields.js', 'text/javascript']],
  ['/conversation-merge.js', ['conversation-merge.js', 'text/javascript']],
  ['/saved-replies.js', ['saved-replies.js', 'text/javascript']],
  ['/reply-limits.js', ['reply-limits.js', 'text/javascript']],
  ['/contacts.js', ['contacts.js', 'text/javascript']],
  ['/contact-filters.js', ['contact-filters.js', 'text/javascript']],
  ['/company-fields.js', ['company-fields.js', 'text/javascript']],
  ['/companies.js', ['companies.js', 'text/javascript']],
  ['/contact-directory.js', ['contact-directory.js', 'text/javascript']],
  ['/contact-tags.js', ['contact-tags.js', 'text/javascript']],
  ['/contact-qualification.js', ['contact-qualification.js', 'text/javascript']],
  ['/events.js', ['events.js', 'text/javascript']],
  ['/sequences.js', ['sequences.js', 'text/javascript']],
  ['/sequences.css', ['sequences.css', 'text/css']],
  ['/sequence-canvas.js', ['sequence-canvas.js', 'text/javascript']],
  ['/workflows.js', ['workflows.js', 'text/javascript']],
  ['/workflows.css', ['workflows.css', 'text/css']],
  ['/ai-batch.js', ['ai-batch.js', 'text/javascript']],
  ['/ai-activity.js', ['ai-activity.js', 'text/javascript']],
  ['/ai-revise.js', ['ai-revise.js', 'text/javascript']],
  ['/ai-action-editor.js', ['ai-action-editor.js', 'text/javascript']],
  ['/ai-agents.js', ['ai-agents.js', 'text/javascript']],
  ['/ai-instructions.js', ['ai-instructions.js', 'text/javascript']],
  ['/ui-ai.css', ['ui-ai.css', 'text/css']],
  ['/workforce.js', ['workforce.js', 'text/javascript']],
  ['/workforce.css', ['workforce.css', 'text/css']],
  ['/outbound.js', ['outbound.js', 'text/javascript']],
  ['/engagement.js', ['engagement.js', 'text/javascript']],
  ['/survey-response.css', ['survey-response.css', 'text/css']],
  ['/survey-email-settings.js', ['survey-email-settings.js', 'text/javascript']],
  ['/site-guides-admin.js', ['site-guides-admin.js', 'text/javascript']],
  ['/site-guides-desk.css', ['site-guides-desk.css', 'text/css']],
  ['/chat-engagement.js', ['chat-engagement.js', 'text/javascript']],
  ['/chat-post.js', ['chat-post.js', 'text/javascript']],
  ['/chat-booking-card.js', ['chat-booking-card.js', 'text/javascript']],
  ['/messenger-apps-settings.js', ['messenger-apps-settings.js', 'text/javascript']],
  ['/inbox-scheduling.js', ['inbox-scheduling.js', 'text/javascript']],
  ['/inbox-orders.js', ['inbox-orders.js', 'text/javascript']],
  ['/inbox-crm.js', ['inbox-crm.js', 'text/javascript']],
  ['/engagement.css', ['engagement.css', 'text/css']],
  ['/unsubscribe.css', ['unsubscribe.css', 'text/css']],
  ['/public-pages.css', ['public-pages.css', 'text/css']],
  ['/reports.js', ['reports.js', 'text/javascript']],
  ['/report-export.js', ['report-export.js', 'text/javascript']],
  ['/report-fields.js', ['report-fields.js', 'text/javascript']],
  ['/report-snapshots.js', ['report-snapshots.js', 'text/javascript']],
  ['/report-archive.js', ['report-archive.js', 'text/javascript']],
  ['/knowledge.js', ['knowledge.js', 'text/javascript']],
  ['/knowledge-dynamic.js', ['knowledge-dynamic.js', 'text/javascript']],
  ['/knowledge-sources.js', ['knowledge-sources.js', 'text/javascript']],
  ['/article-content.js', ['article-content.js', 'text/javascript']],
  ['/article-editor.js', ['article-editor.js', 'text/javascript']],
  ['/message-links.js', ['message-links.js', 'text/javascript']],
  ['/help.js', ['help.js', 'text/javascript']],
  ['/help.css', ['help.css', 'text/css']],
  ['/article.css', ['article.css', 'text/css']],
  ['/contact-fields.js', ['contact-fields.js', 'text/javascript']],
  ['/chat.js', ['chat.js', 'text/javascript']],
  ['/chat-help.js', ['chat-help.js', 'text/javascript']],
  ['/embed.js', ['embed.js', 'text/javascript']],
  ['/desk.css', ['desk.css', 'text/css']],
  ['/desk-controls.css', ['desk-controls.css', 'text/css']],
  ['/desk-layout.css', ['desk-layout.css', 'text/css']],
  ['/desk-editors.css', ['desk-editors.css', 'text/css']],
  ['/ui-inbox.css', ['ui-inbox.css', 'text/css']],
  ['/ui-tickets.css', ['ui-tickets.css', 'text/css']],
  ['/ui-contacts.css', ['ui-contacts.css', 'text/css']],
  ['/ui-outbound.css', ['ui-outbound.css', 'text/css']],
  ['/ui-automation.css', ['ui-automation.css', 'text/css']],
  ['/ui-knowledge.css', ['ui-knowledge.css', 'text/css']],
  ['/ui-reports.css', ['ui-reports.css', 'text/css']],
  ['/ui-settings.css', ['ui-settings.css', 'text/css']],
  ['/ui-channels.css', ['ui-channels.css', 'text/css']],
  ['/ui-setup.css', ['ui-setup.css', 'text/css']],
  ['/messenger-brand-editor.css', ['messenger-brand-editor.css', 'text/css']],
  ['/chat.css', ['chat.css', 'text/css']],
  ['/shared.css', ['shared.css', 'text/css']],
  ['/plentychat-mark.png', ['plentychat-mark.png', 'image/png']],
  ['/google-sign-in.png', ['google-sign-in.png', 'image/png']],
  ['/customers/dripshipper.webp', ['customers/dripshipper.webp', 'image/webp']],
  ['/customers/nichestar.webp', ['customers/nichestar.webp', 'image/webp']],
  ['/customers/logscout.webp', ['customers/logscout.webp', 'image/webp']],
  ['/icons.png', ['icons.png', 'image/png']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
]);

// The public repository leaves out PlentyChat's own website, so its files aren't there to serve.
if (selfHosted()) for (const [path, [source]] of assets) {
  if (typeof source === 'string' && !existsSync(new URL(`./public/${source}`, import.meta.url))) assets.delete(path);
}

const compressible = /^(?:application\/json|text\/javascript|text\/css|text\/plain)$/;
function acceptsGzip(header) {
  if (typeof header !== 'string' || !header) return false;
  for (const part of header.split(',')) {
    const [encoding, ...params] = part.trim().toLowerCase().split(';');
    if (encoding.trim() !== 'gzip') continue;
    let q = 1;
    for (const param of params) {
      const [key, value] = param.split('=');
      if (key?.trim() === 'q') {
        q = Number(value?.trim());
        break;
      }
    }
    if (!Number.isNaN(q) && q > 0) return true;
  }
  return false;
}
function setVaryAcceptEncoding(res) {
  const vary = res.getHeader('Vary');
  if (!vary) res.setHeader('Vary', 'Accept-Encoding');
  else if (!String(vary).toLowerCase().includes('accept-encoding')) res.setHeader('Vary', `${vary}, Accept-Encoding`);
}
/**
 * @param {{ email: ReturnType<typeof import('./accounts.mjs').accountEmail> }} value
 */
function send(res, status, value, type = 'application/json') {
  const body = type === 'application/json' ? JSON.stringify(value) : value;
  const headers = { 'Content-Type': type.startsWith('image/') ? type : `${type}; charset=utf-8` };
  if (res.acceptsGzip && status >= 200 && status !== 204 && status !== 304 && !res.getHeader('Content-Encoding') && compressible.test(type)) {
    const raw = typeof body === 'string' ? Buffer.from(body) : body;
    if ((Buffer.isBuffer(raw) || ArrayBuffer.isView(raw)) && raw.byteLength >= 1024) {
      if (raw.byteLength >= 32_768) {
        gzip(raw, { level: 4 }, (err, compressed) => {
          if (res.writableEnded || res.destroyed || res.headersSent) return;
          if (!err && compressed) {
            setVaryAcceptEncoding(res);
            headers['Content-Encoding'] = 'gzip';
            res.writeHead(status, headers);
            res.end(compressed);
          } else {
            res.writeHead(status, headers);
            res.end(raw);
          }
        });
        res.sendingAsync = true;
        return;
      }
      setVaryAcceptEncoding(res);
      headers['Content-Encoding'] = 'gzip';
      res.writeHead(status, headers);
      return res.end(gzipSync(raw, { level: 4 }));
    }
  }
  res.writeHead(status, headers);
  res.end(body);
}
function packBundle(raw) {
  const buffer = Buffer.from(raw);
  return { raw: buffer, gzip: buffer.byteLength >= 1024 ? gzipSync(buffer, { level: 6 }) : null };
}
function sendBundle(res, bundle, type) {
  const headers = { 'Content-Type': `${type}; charset=utf-8` };
  if (res.acceptsGzip && bundle.gzip) {
    setVaryAcceptEncoding(res);
    headers['Content-Encoding'] = 'gzip';
    res.writeHead(200, headers);
    return res.end(bundle.gzip);
  }
  res.writeHead(200, headers);
  res.end(bundle.raw);
}

const inlineImageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

async function sendChatAttachment(res, found, cache = 'private, no-store', download = false) {
  if (!found) fail(404, 'Attachment not found.');
  const file = await store.storedFiles.load(found);
  const name = encodeURIComponent(file.filename.toWellFormed()).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
  const image = inlineImageTypes.has(file.mime);
  const inline = !download && image;
  const fallback = image ? 'image' : file.mime === 'application/pdf' ? 'document.pdf' : 'attachment';
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename=${fallback}; filename*=UTF-8''` + name);
  res.setHeader('Cache-Control', inline ? cache : 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (image) {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    return send(res, 200, Buffer.from(file.content), file.mime);
  }
  // A PDF or other file only downloads. Were a browser to open it here anyway, the sandbox keeps it from this origin.
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.writeHead(200, { 'Content-Type': file.mime });
  return res.end(Buffer.from(file.content));
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

async function readBody(req, maxBytes) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > maxBytes) {
      req.resume();
      fail(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const IDENTITY_BODY_BYTES = 200_000;

// Room for the longest reply in any script, with characters escaped as \uXXXX.
const replyRequestLimit = replyTextLimit * 6 + 16 * 1024;
async function readJson(req, maxBytes = 32_768, scim = false) {
  const contentType = req.headers['content-type']?.split(';')[0];
  if (contentType !== 'application/json' && !(scim && contentType === 'application/scim+json')) fail(415, 'Send a JSON request.');
  const body = await readBody(req, maxBytes);
  let data;
  try { data = JSON.parse(body); } catch { fail(400, 'Invalid JSON.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, 'Invalid request.');
  const scope = requestWorkspace.get(req);
  if (scope && !(scope.user ? (await accounts.workspaceFor(scope.workspace, scope.user, scope.issuedAt)) : (await accounts.workspaceById(scope.workspace))))
    fail(404, 'Workspace not found.');
  if (scope?.client) await requireWorkspaceAccess(scope.workspace, scope.client);
  return data;
}

/**
 * @param {ReturnType<typeof import('./campaign-attribution.mjs').contactAttribution>['message']} value
 */
function field(value, max, label) {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!cleaned || cleaned.length > max) fail(400, `Enter ${label} of up to ${max.toLocaleString('en-US')} characters.`);
  return cleaned;
}

function limit(key, max) {
  return limitWindow(key, max, 600_000);
}

function limitWindow(key, max, windowMs, message = 'Please try again in a few minutes.') {
  if (!rateLimits.hit(key, max, windowMs)) fail(429, message);
}

// Free workspaces try the AI agent on PlentyChat's AI key, so each gets a daily allowance; Pro has none.
const freeAiAllowance = { test: 200, eval: 5, distill: 5, sources: 100, retrain: 5 };
async function limitFreeAi(workspaceId, kind) {
  if ((await store.workspacePlans.isPro(workspaceId))) return;
  if (store.selfHostedPro) {
    // Adding knowledge costs nothing here and gets it ready; answering, testing and learning use the AI engine.
    if (kind === 'sources' || kind === 'retrain') return;
    fail(402, 'The AI chatbot needs Pro ($49/month). An owner can upgrade in Settings → Workspace → Billing and usage.');
  }
  limitWindow(`ai-free-${kind}:${workspaceId}`, freeAiAllowance[kind], 86_400_000,
    'This workspace has used today’s AI test allowance on Free. Try again tomorrow, or upgrade to Pro for unlimited use.');
}

// Every Free workspace has allowances of its own, so one account can't make them without end.
function limitNewWorkspace(userId) {
  if (sharedService) limitWindow(`workspace-new:${userId}`, 5, 86_400_000, 'You’ve created several workspaces today. Try again tomorrow.');
}

function localAccess(req, url) {
  return !ownerPassword && loopback.has(requestAddress(req)) && loopback.has(url.hostname) &&
    (!appOrigin || loopback.has(new URL(appOrigin).hostname));
}

function sessionToken(req) {
  return (req.headers.cookie || '').match(/(?:^|;\s*)dripshipper_desk=([\w-]{43})(?:;|$)/)?.[1];
}

async function authenticate(req) {
  const token = sessionToken(req);
  const signedIn = token && (await accounts.sessionInfo(token));
  if (signedIn && (await store.workspaceScim.canSignIn(signedIn.user.id))) return { ...signedIn, token };
  return (await basicOwner(req)) ? { user: await accounts.user(1) } : null;
}

// HTTP Basic authentication opens the owner's account with the same password as the sign-in page,
// so it follows the owner's own password once they choose one. It is off once they turn on two-factor sign-in.
const basicResults = new Map();
async function basicOwner(req) {
  const basic = /^Basic ([a-zA-Z0-9+/=]{1,1500})$/i.exec(req.headers.authorization || '');
  if (!basic || (await store.accountTotp.enabled(1))) return false;
  const decoded = Buffer.from(basic[1], 'base64').toString();
  const split = decoded.indexOf(':');
  const name = decoded.slice(0, split).trim().toLowerCase();
  const input = decoded.slice(split + 1);
  const account = await accounts.credentials(1);
  if (split < 1 || !input || input.length > 1024 || !account || ![account.username, account.email].includes(name)) return false;
  if (!account.passwordHash) return Boolean(ownerPassword) && timingSafeEqual(hash(input), hash(ownerPassword));
  // Checking a stored password is slow on purpose, so remember recent answers and limit new guesses.
  const key = hash(`${account.passwordHash}\n${decoded}`).toString('base64');
  if (basicResults.has(key)) return basicResults.get(key);
  limit(`basic:${limitAddress(req)}`, 30);
  const valid = verifyPasswordSync(input, account.passwordHash);
  if (basicResults.size >= 64) basicResults.delete(basicResults.keys().next().value);
  basicResults.set(key, valid);
  return valid;
}

// A process behind PlentyChat's Cloudflare Worker, or behind Caddy as docker-compose.yml sets it up
// (SUPPORT_BEHIND_WORKER=1), gets every request through that proxy, which removes the x-bettercom-client-ip and x-bettercom-tooling headers from what it forwards and sets them itself.
// Only such a process believes them: anywhere else, anyone could send them. The old SQLite container
// (SUPPORT_CLOUDFLARE_STATE) is reached only through the Worker too, and has always believed the client address.
const behindWorker = process.env.SUPPORT_BEHIND_WORKER === '1';
const workerClientAddress = behindWorker || Boolean(process.env.SUPPORT_CLOUDFLARE_STATE);

// The visitor's address, for rate limits and workspace network rules. Behind the Worker, the socket's address is the
// container's own proxy (127.0.0.1), so the Worker passes on the visitor's (cf-connecting-ip) in x-bettercom-client-ip.
function requestAddress(req) {
  const forwarded = workerClientAddress && req.headers['x-bettercom-client-ip'];
  return typeof forwarded === 'string' && isIP(forwarded) ? forwarded : req.socket.remoteAddress;
}

// Whom a rate limit counts. One IPv6 network (a /64) is one visitor: a home or a phone gets a whole /64 and can pick
// any address in it, so a limit on single addresses would stop no one.
function limitAddress(req) {
  return rateLimitAddress(requestAddress(req));
}

// PlentyChat's own tooling (a deploy's load test, a probe) sends the admin token. The Cloudflare Worker checks it, and
// marks such a request x-bettercom-tooling. The request is served and read like any visitor's, but left out of the
// workspace's Help Center views and searches.
function recorded(req) {
  return !(behindWorker && req.headers['x-bettercom-tooling'] === '1');
}

function workspaceClient(req, auth) {
  return { type: auth?.token ? 'desk' : 'api', address: requestAddress(req), issuedAt: auth?.issuedAt,
    teammate: Boolean(auth?.user), session: auth?.token };
}

async function workspaceAccessRefusal(workspace, client) {
  const denial = await workspaceSecurity.refusal(workspace, client);
  if (denial) return denial;
  if (client.teammate && (await store.workspaceSaml.restricted(client.session)) && !(await store.workspaceSaml.access(workspace, client.session)))
    return { status: 403, reason: 'This SAML session is limited to its verified workspace.' };
  if (client.teammate && (await store.workspaceSaml.required(workspace)) && !(await store.workspaceSaml.access(workspace, client.session)))
    return { status: 403, reason: 'This workspace requires SAML single sign-on.' };
}

async function requireWorkspaceAccess(workspace, client) {
  const denial = await workspaceAccessRefusal(workspace, client);
  if (denial) fail(denial.status, denial.reason);
}

async function agentWorkspace(req, workspace) {
  const auth = await authenticate(req);
  const access = auth && (await accounts.workspaceFor(workspace, (await auth.user).id, auth.issuedAt));
  return access?.seat === 'full' && !(await workspaceAccessRefusal(workspace, workspaceClient(req, auth))) && access;
}

async function requireDeveloperPreview(req, res, url, workspace) {
  if (workspace?.environment !== 'developer') return;
  const auth = await authenticate(req);
  const access = auth?.token && (await agentWorkspace(req, workspace.id));
  if (!access || url.pathname === '/widget' || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) ||
      (req.headers.origin && !ownOrigin(req.headers.origin, url))) fail(404, 'This workspace preview is unavailable.');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  requestWorkspace.set(req, { workspace: workspace.id, user: (await auth.user).id, issuedAt: auth.issuedAt, client: workspaceClient(req, auth) });
}

function cookie(res, value, age) {
  const secure = appOrigin?.startsWith('https:') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${cookieName}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

async function revoke(req) {
  const token = sessionToken(req);
  if (!token) return;
  await accounts.removeSession(token);
  for (const [listener, scope] of listeners) if (scope.token === token) listener.end();
  // The token isn't sent: the other processes end the streams whose session is gone.
  processEvents.share({ kind: 'recheck' });
}

async function establishSession(req, res, user) {
  await revoke(req);
  const session = await accounts.newSession(user.id);
  cookie(res, session, sessionSeconds);
  return session;
}

async function sessionPayload(req, url, user, workspaceId, issuedAt) {
  const session = sessionToken(req);
  const restricted = await store.workspaceSaml.restricted(session);
  const userAvatar = user ? (await accounts.globalAvatarUrl(user.id)) : null;
  const userPayload = user ? { ...user, ...(userAvatar && { avatarUrl: userAvatar }) } : null;
  const workspaces = user ? await mapInOrder(await filterInOrder(await accounts.workspaces(user.id, issuedAt),
    async workspace => !restricted || (await store.workspaceSaml.access(workspace.id, session))), async workspace => {
      const logoUrl = await store.messengerBrands.workspaceLogoUrl(workspace.id);
      const userAvatarUrl = workspaceAvatarUrl(workspace.id, user.id, await store.userAvatars.versionFor(workspace.id, user.id));
      const requiresSaml = (await store.workspaceSaml.required(workspace.id)) && !(await store.workspaceSaml.access(workspace.id, session));
      return { ...workspace, ...(logoUrl && { logoUrl }), ...(userAvatarUrl && { userAvatarUrl }), ...(requiresSaml && { samlSignIn: `/saml/${workspace.slug}/login` }),
        ...(callsEnabled && { calls: true }), ...(eventWebhooksEnabled && { eventWebhooks: true }),
        ...(dataConnectorsEnabled && { dataConnectors: true }), ...(store.metaChannels.available && { metaChannels: true }) };
    }) : [];
  if (rehearsal) for (const workspace of workspaces) workspace.rehearsal = true;
  const payload = { user: userPayload, workspaces, localAccess: localAccess(req, url), demo, workspaceId, accountMail: Boolean(accountMail),
    ...(emailSignupOpen(req, url) && { emailSignup: true }), ...(!signupsOpen && { signupsClosed: true }), ...(store.selfHostedPro && { selfHosted: true }), ...(apiOrigin && { apiOrigin }) };
  if (googleAuth && authenticationOrigin(req, url)) {
    const linked = Boolean(user && (await accounts.hasGoogleAccount(user.id)));
    const password = user && hasPassword(await accounts.credentials(user.id));
    payload.google = { linked, canLink: Boolean(password && !restricted && !linked),
      passwordless: linked && !password, twoFactor: Boolean(user && (await store.accountTotp.enabled(user.id))) };
  }
  return payload;
}

function passwordInput(value, minimum = 1) {
  if (typeof value !== 'string' || value.length < minimum || value.length > 1024)
    fail(400, minimum > 1 ? `Choose a password of at least ${minimum} characters.` : 'Enter your password.');
  return value;
}

// The owner signs in with SUPPORT_PASSWORD until they choose their own password in Account settings.
const hasPassword = account => Boolean(account?.passwordHash || account?.id === 1 && ownerPassword);

async function checkPassword(account, input) {
  return account?.id === 1 && !account.passwordHash
    ? Boolean(ownerPassword) && timingSafeEqual(hash(input), hash(ownerPassword))
    : await verifyPassword(input, account?.passwordHash);
}

function emailInput(value) {
  const email = accountEmail(value);
  if (!email) fail(400, 'Enter a valid email address.');
  return email;
}

function sameOrigin(req, url) {
  if (!ownOrigin(req.headers.origin, url)) fail(403, 'Open the support desk to make changes.');
}

function sameAccount(req, user) {
  const expected = req.headers['x-desk-user'];
  if (expected && expected !== String(user?.id)) fail(409, 'The signed-in account changed. Reload this tab.');
}

function protectAuthenticator(req, url) {
  if (!appOrigin?.startsWith('https:') && !(loopback.has(host) && loopback.has(requestAddress(req)) && loopback.has(url.hostname)))
    fail(409, 'Two-factor sign-in requires HTTPS or a local instance.');
}

async function verifySecondFactor(req, url, user, value) {
  protectAuthenticator(req, url);
  if (typeof value === 'string' && value.trim()) {
    limit('account-totp:' + user, 12);
    return store.accountTotp.verify(user, value);
  }
  return false;
}

async function checkSecondFactor(req, res, url, user, value) {
  if (!(await store.accountTotp.enabled(user)) || (await verifySecondFactor(req, url, user, value))) return true;
  send(res, 401, { error: 'Enter a valid authenticator or unused recovery code.', code: 'two_factor_required' });
  return false;
}

async function handleAccountTotp(req, res, url) {
  const auth = await authenticate(req);
  if (!auth?.token) fail(401, 'Sign in to manage your two-factor settings.');
  if ((await store.workspaceSaml.restricted(auth.token))) fail(403, 'Sign in to your PlentyChat account to change your personal two-factor settings.');
  const { user } = auth;
  sameAccount(req, user);
  protectAuthenticator(req, url);
  res.setHeader('Cache-Control', 'private, no-store');
  const account = store.accountTotp;
  const path = url.pathname;
  if (req.method === 'GET' && path === '/api/account/two-factor') return send(res, 200, await account.status(user.id));
  if (req.method !== 'POST') fail(405, 'This method is unavailable.');
  const action = /^\/api\/account\/two-factor\/(start|enable|disable)$/.exec(path)?.[1];
  if (!action) fail(404, 'Account setting unavailable.');
  sameOrigin(req, url);
  limit('account-totp-settings:' + user.id, 12);
  const { password, verificationCode } = await readJson(req, 5_000);
  if (!await checkPassword(await accounts.credentials(user.id), passwordInput(password))) fail(401, 'Your current password is incorrect.');
  if ((await accounts.sessionUser(auth.token))?.id !== user.id) fail(401, 'Sign in to manage your two-factor settings.');
  if (action === 'start') return send(res, 200, await account.start(user.id));
  const result = action === 'enable' ? (await account.activate(user.id, verificationCode)) : (await account.disable(user.id, verificationCode));
  endUserStreams(user.id);
  await establishSession(req, res, user);
  return send(res, 200, result);
}

const accountLink = (url, fragment) => `${appOrigin || url.origin}/desk#${fragment}`;

// An invitation's email. Over the workspace's daily allowance it isn't sent, and the inviter shares the link instead.
async function sendInvitationMail(workspace, address, subject, lines) {
  if (limitsMail && !(await mailAllowance.take(workspace))) return false;
  return sendAccountMail(address, subject, lines);
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').accountEmail>} address
 */
async function sendAccountMail(address, subject, lines) {
  const body = lines.join('\n\n');
  if (accountMail === 'log') {
    console.log(`\n[account email] To: ${address}\nSubject: ${subject}\n\n${body}\n`);
    return true;
  }
  if (!accountMail) return false;
  try {
    await emailDelivery.deliver({ address, subject, body, fromName: serviceName, wireId: newMessageId(emailDelivery.from), emailPurpose: 'transactional' });
    return true;
  } catch (error) {
    console.error('Account email was not sent:', error.message);
    return false;
  }
}

// Profile pictures, logos and email images are small and read often, so once read from the file store they are kept in
// memory (file-store.mjs).
const loadImage = image => store.storedFiles.load(image, { keep: true });

async function sendAvatarImage(res, image, visibility = 'private', versioned = false) {
  if (!image) fail(404, 'Profile picture not found.');
  const { content } = await loadImage(image);
  res.setHeader('Cache-Control', versioned ? `${visibility}, max-age=31536000, immutable` : `${visibility}, no-cache`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return send(res, 200, content, image.mime);
}

async function accountPayload(req, url, id) {
  const account = await accounts.credentials(id);
  const avatarUrl = await accounts.globalAvatarUrl(id);
  return { name: account.name, username: account.username, email: account.email, ...(avatarUrl && { avatarUrl }),
    pendingEmail: await accounts.pendingEmail(id), confirmsEmail: Boolean(accountMail),
    password: account.passwordHash ? 'set' : hasPassword(account) ? 'server' : 'none',
    google: await accounts.hasGoogleAccount(id), googleAvailable: Boolean(googleAuth && authenticationOrigin(req, url)),
    twoFactor: await store.accountTotp.enabled(id) };
}

// Account settings: the signed-in teammate's sign-in email, password, and account profile picture.
async function handleAccount(req, res, url) {
  const auth = await authenticate(req);
  if (!auth?.token) fail(401, 'Sign in to manage your account.');
  const { user } = auth;
  const path = url.pathname;
  if (path === '/api/account/avatar' && req.method === 'GET') {
    sameAccount(req, user);
    return sendAvatarImage(res, await store.userAvatars.readImage(null, user.id, 'account'), 'private', url.searchParams.has('v'));
  }
  if ((await store.workspaceSaml.restricted(auth.token))) fail(403, 'Sign in to your PlentyChat account to change your account settings.');
  sameAccount(req, user);
  res.setHeader('Cache-Control', 'private, no-store');
  if (path === '/api/account/avatar') {
    if (req.method === 'PUT') {
      sameOrigin(req, url);
      limit('account-avatar:' + user.id, 30);
      const body = await readJson(req, maxAvatarRequestBytes);
      const saved = await store.userAvatars.saveAccount(user.id, body?.image ?? body);
      for (const ws of (await accounts.workspaces(user.id))) await broadcast(ws.id);
      return send(res, 200, saved);
    }
    if (req.method === 'DELETE') {
      sameOrigin(req, url);
      await store.userAvatars.removeAccount(user.id);
      for (const ws of (await accounts.workspaces(user.id))) await broadcast(ws.id);
      return send(res, 200, { avatarUrl: null });
    }
    fail(405, 'This method is unavailable.');
  }
  if (path === '/api/account/profile') {
    if (req.method !== 'GET') fail(405, 'This method is unavailable.');
    return send(res, 200, await accountPayload(req, url, user.id));
  }
  if (req.method !== 'POST') fail(405, 'This method is unavailable.');
  sameOrigin(req, url);
  limit('account-settings:' + user.id, 20);
  const data = await readJson(req, 5_000);
  const account = await accounts.credentials(user.id);
  // An account with no password signs in only with Google, so its email address alone can't open it.
  const confirm = async () => {
    if (hasPassword(account) && !await checkPassword(account, passwordInput(data.password))) fail(401, 'Your current password is incorrect.');
    if ((await accounts.sessionUser(auth.token))?.id !== user.id) fail(401, 'Sign in to manage your account.');
  };
  if (path === '/api/account/email/cancel') {
    await accounts.cancelEmailChange(user.id);
    return send(res, 200, await accountPayload(req, url, user.id));
  }
  if (path === '/api/account/email') {
    const email = emailInput(data.email);
    await confirm();
    const taken = () => fail(409, 'Another PlentyChat account already uses that email address.');
    if (email === account.email) await accounts.cancelEmailChange(user.id);
    else if (!(await accounts.emailFree(email, user.id))) taken();
    // With a mail service, the new address takes over only once its owner opens the link sent to it.
    else if (!accountMail) { if (!(await accounts.setEmail(user.id, email))) taken(); }
    else {
      const token = await accounts.requestEmailChange(user.id, email);
      const sent = await sendAccountMail(email, `Confirm your new ${serviceName} sign-in email`, [
        `Hi ${account.name},`,
        `You asked to sign in to ${serviceName} with ${email}${account.email ? ` instead of ${account.email}` : ''}. Open this link to confirm the change:`,
        accountLink(url, `confirm-email=${token}`),
        'The link expires in 24 hours. Until you open it, you keep signing in the way you do now. If you didn’t ask for this, ignore this email.']);
      if (!sent) {
        await accounts.cancelEmailChange(user.id);
        fail(502, 'The confirmation email couldn’t be sent. Try again in a few minutes.');
      }
    }
    return send(res, 200, await accountPayload(req, url, user.id));
  }
  if (!hasPassword(account)) fail(409, 'This account doesn’t have a password to change.');
  const next = passwordInput(data.newPassword, 10);
  await confirm();
  // A new password signs out every other device.
  await accounts.setPassword(user.id, await hashPassword(next));
  endUserStreams(user.id);
  await establishSession(req, res, user);
  return send(res, 200, await accountPayload(req, url, user.id));
}

// Links sent by email: confirming a new sign-in address and resetting a forgotten password.
// Each works without being signed in, since it may be opened on another device.
async function handleAccountRecovery(req, res, url) {
  if (req.method !== 'POST') fail(405, 'This method is unavailable.');
  sameOrigin(req, url);
  res.setHeader('Cache-Control', 'private, no-store');
  const path = url.pathname;
  limit(`account-recovery:${limitAddress(req)}`, 30);
  const data = await readJson(req, 3_000);
  const token = typeof data.token === 'string' ? data.token : '';
  const expired = () => fail(404, 'This link has expired or has already been used.');

  if (path === '/api/account/email/confirm') {
    const signedIn = await authenticate(req);
    const changed = await accounts.confirmEmailChange(token, signedIn?.token ? signedIn.user?.id : null);
    if (!changed) expired();
    if (changed.otherAccount) fail(409, `Sign in to the ${serviceName} account whose email you’re changing, then open this link again.`);
    if (changed.conflict) fail(409, 'Another PlentyChat account started using that email address. Choose a different one in Account settings.');
    if (changed.previous) void sendAccountMail(changed.previous, `Your ${serviceName} sign-in email changed`, [
      `Your ${serviceName} account now signs in with ${changed.email} instead of this address.`,
      `If you didn’t make this change, reset your password at ${accountLink(url, 'forgot-password')} and tell your workspace owner.`]);
    return send(res, 200, { email: changed.email });
  }

  if (path === '/api/password-reset') {
    if (!accountMail) fail(409, 'Password reset by email isn’t available on this server. Ask your workspace owner for help.');
    const email = emailInput(data.email);
    limit(`password-reset:${email}`, 5);
    const account = await accounts.emailUser(email);
    // The reply is the same whether or not the address has an account; the email goes out in the background.
    if (account && (await store.workspaceScim.canSignIn(account.id))) {
      const reset = await accounts.requestPasswordReset(account.id);
      void sendAccountMail(email, `Reset your ${serviceName} password`, [
        `Hi ${account.name},`,
        `Someone asked to reset the password for your ${serviceName} account, ${email}. Open this link to choose a new password:`,
        accountLink(url, `reset-password=${reset}`),
        'The link works once and expires in one hour. If you didn’t ask for this, ignore this email; your password won’t change.']);
    }
    return send(res, 200, { email });
  }

  const reset = await accounts.passwordReset(token);
  if (!reset) expired();
  if (path === '/api/password-reset/check') return send(res, 200, { email: reset.email });
  const password = passwordInput(data.password, 10);
  const done = await accounts.completePasswordReset(token, await hashPassword(password));
  if (!done) expired();
  // A reset ends every session. It doesn't sign in here, so two-factor sign-in still applies.
  endUserStreams(done.userId);
  broadcastClaudeRecheck({ userId: done.userId });
  return send(res, 200, { email: done.email });
}

// Sign-up is open on a server that offers Google sign-in, and there an email address works too when the server can send
// email. The address's owner opens the link sent to it and only then chooses a name and password, so nobody can make
// an account for an address they don't receive mail at.
const emailSignupOpen = (req, url) => Boolean(signupsOpen && googleAuth && accountMail && authenticationOrigin(req, url));

async function handleSignup(req, res, url) {
  if (req.method !== 'POST') fail(405, 'This method is unavailable.');
  sameOrigin(req, url);
  res.setHeader('Cache-Control', 'private, no-store');
  if (!emailSignupOpen(req, url)) fail(404, 'Signing up with an email address isn’t available here.');
  const path = url.pathname;
  limit(`signup:${limitAddress(req)}`, 30);
  const data = await readJson(req, 8_000);
  const expired = () => fail(404, 'This link has expired or has already been used.');
  const taken = email => fail(409, `${email} already has a ${serviceName} account. Sign in with it instead.`);

  if (path === '/api/signup') {
    const email = emailInput(data.email);
    limit(`signup-email:${limitAddress(req)}`, 10);
    limitWindow(`signup-address:${email}`, 3, 3_600_000,
      'We’ve already emailed that address several times. Check its inbox and spam folder, or try again in an hour.');
    // The reply is the same whether or not the address has an account; its owner learns which from the email.
    const existing = await accounts.emailUser(email);
    let sent = true;
    if (!existing) {
      const token = await accounts.requestSignup(email);
      sent = await sendAccountMail(email, `Finish creating your ${serviceName} account`, [
        `Open this link to finish creating your ${serviceName} account. You’ll choose your name and a password, and your workspace will be ready:`,
        accountLink(url, `create-account=${token}`),
        'The link expires in 24 hours. If you didn’t ask for this, ignore this email: no account is made until the link is opened.']);
    } else if (await store.workspaceScim.canSignIn(existing.id)) {
      sent = await sendAccountMail(email, `You already have a ${serviceName} account`, [
        `Hi ${existing.name},`,
        `Someone asked to create a ${serviceName} account for ${email}, but this address already has one. Sign in at ${appOrigin || url.origin}/desk.`,
        `If you don’t know your password, choose a new one at ${accountLink(url, 'forgot-password')}. If you didn’t ask for this, ignore this email.`]);
    }
    if (!sent) fail(502, 'The email couldn’t be sent. Try again in a few minutes.');
    return send(res, 200, { email });
  }

  const token = typeof data.token === 'string' ? data.token : '';
  if (path === '/api/signup/check') {
    const email = await accounts.signupEmail(token);
    if (!email) expired();
    if (!(await accounts.emailFree(email))) taken(email);
    return send(res, 200, { email });
  }
  const name = field(data.name, 80, 'your name');
  const passwordHash = await hashPassword(passwordInput(data.password, 10));
  const created = await accounts.createEmailUser(token, name, passwordHash);
  if (!created) expired();
  if (created.conflict) taken(created.email);
  const session = await establishSession(req, res, created.user);
  // As after signing up with Google: the conversion is counted on the page it opens, with the visitor's consent.
  const counted = authenticationOrigin(req, url) === measurementOrigin && queueSignup(req, session);
  return send(res, 200, { ...(await sessionPayload(req, url, created.user, created.workspaceId)), ...(counted && { signupComplete: signupPath }) });
}

async function handleSession(req, res, url) {
  const { pathname: path } = url;
  const { method } = req;
  const auth = await authenticate(req);
  const signedIn = (await auth?.user) || null;
  if (path === '/api/session' && method === 'GET') return send(res, 200, await sessionPayload(req, url, signedIn, undefined, auth?.issuedAt));
  if (method !== 'POST') fail(405, 'This method is unavailable.');
  sameOrigin(req, url);

  if (path === '/api/logout') {
    sameAccount(req, signedIn);
    await revoke(req);
    cookie(res, '', 0);
    return send(res, 200, await sessionPayload(req, url, null));
  }

  const data = await readJson(req);
  if (path === '/api/login') {
    limit(`login:${limitAddress(req)}`, 40);
    let user;
    if (data.local === true && localAccess(req, url)) user = await accounts.user(1);
    else {
      // Older clients send the address as `username`. Accounts with no email address yet still sign in with their username.
      const identifier = field(data.email ?? data.username, 254, 'your email address').toLowerCase();
      const candidate = await accounts.signInUser(identifier);
      if (!await checkPassword(candidate, passwordInput(data.password)) || !(await store.workspaceScim.canSignIn(candidate.id)))
        fail(401, 'Email or password is incorrect.');
      user = await accounts.user(candidate.id);
    }
    if (!(await checkSecondFactor(req, res, url, user.id, data.verificationCode))) return;
    await establishSession(req, res, user);
    return send(res, 200, await sessionPayload(req, url, user));
  }

  const token = data.token;
  const entry = typeof token === 'string' && (await accounts.invitation(token));
  if (!entry) fail(404, 'This invitation is expired or has already been used.');
  const existing = await accounts.invitee(entry);
  const alreadySignedIn = Boolean(auth?.token && !(await store.workspaceSaml.restricted(auth.token)) && existing && signedIn?.id === existing.id);
  if (path === '/api/invitations/check') {
    const linked = existing && (await accounts.hasGoogleAccount(existing.id));
    return send(res, 200, {
      name: existing?.name || entry.name, email: existing?.email ?? entry.email, username: existing?.username ?? entry.username,
      // Invitations made before email sign-in name only a username, so a new teammate gives their address.
      needsEmail: !existing && !entry.email,
      workspaceName: entry.workspaceName, seat: entry.seat, role: entry.role, existing: Boolean(existing), alreadySignedIn,
      ...(googleAuth && authenticationOrigin(req, url) && { google: !alreadySignedIn && (!existing || Boolean(linked || existing.email && existing.emailVerified === 1)),
        googleOnly: Boolean(linked && existing.id !== 1 && !existing.passwordHash) }),
    });
  }
  limit(`invite:${limitAddress(req)}`, 40);
  let digest = null;
  const email = !existing && !entry.email ? emailInput(data.email) : null;
  if (email && !(await accounts.emailFree(email))) fail(409, 'Another PlentyChat account already uses that email address. Ask the workspace owner to invite that address.');
  if (!alreadySignedIn) {
    const input = passwordInput(data.password, existing ? 1 : 10);
    if (existing && !await checkPassword(existing, input)) fail(401, 'The password for this account is incorrect.');
    if (existing && !(await checkSecondFactor(req, res, url, existing.id, data.verificationCode))) return;
    if (!existing) digest = await hashPassword(input);
  }
  const accepted = await accounts.acceptInvitation(token, existing?.id ?? null, digest, email);
  if (!accepted) fail(409, 'This invitation changed. Open the invitation link again.');
  await establishSession(req, res, accepted.user);
  await broadcast(accepted.workspaceId);
  return send(res, 200, await sessionPayload(req, url, accepted.user, accepted.workspaceId));
}

function googleCookie(res, origin, value, age) {
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  res.appendHeader('Set-Cookie', `bettercom_google=${value}; Max-Age=${age}; Path=/auth/google; HttpOnly; SameSite=Lax${secure}`);
}

function safeClaudeReturnTo(value) {
  return typeof value === 'string' && value.startsWith('/oauth/claude/authorize?') && value.length <= 4096 && !/[\r\n]/.test(value)
    ? value
    : null;
}

function googleReturn(res, origin, { message, workspaceId, invite, returnTo } = {}) {
  googleCookie(res, origin, '', 0);
  const safeReturn = safeClaudeReturnTo(returnTo);
  if (safeReturn && (!message || message === 'cancelled')) {
    return res.writeHead(303, { Location: safeReturn }).end();
  }
  const query = new URLSearchParams();
  if (workspaceId) query.set('workspace', workspaceId);
  if (message) query.set('google', message);
  const fragment = invite ? `#invite=${invite}` : '';
  return res.writeHead(303, { Location: `/desk${query.size ? '?' + query : ''}${fragment}` }).end();
}

async function finishGoogleLogin(req, res, origin, user, invite, connect, returnTo = null) {
  // Google is connected to an account found by its email only once the sign-in succeeds, after any two-factor check.
  if (connect && !(await accounts.connectGoogle(user.id, connect))) return googleReturn(res, origin, { message: 'other-google', invite });
  const accepted = invite && (await accounts.acceptInvitation(invite, user.id, null));
  if (invite && !accepted) return googleReturn(res, origin, { message: 'invite', invite });
  await establishSession(req, res, user);
  if (accepted) await broadcast(accepted.workspaceId);
  return googleReturn(res, origin, { workspaceId: accepted?.workspaceId, returnTo });
}

function googleVerificationPage(res, invalid = false) {
  return send(res, invalid ? 401 : 200, `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Verify your sign-in</title>
    <script src="/desk-theme.js"></script><link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/desk-controls.css"><link rel="stylesheet" href="/desk.css"></head>
    <body class="desk-ui"><main class="auth-screen"><div class="auth-card"><span class="brand-mark" aria-hidden="true"></span>
    <h1>Verify your sign-in</h1><form class="desk-form" method="post" action="/auth/google/verify">
    <label>Authenticator or recovery code<input name="verificationCode" autocomplete="one-time-code" autocapitalize="none" maxlength="22" required autofocus></label>
    ${invalid ? '<p class="form-error" role="alert">Enter a valid authenticator or unused recovery code.</p>' : ''}
    <button class="button primary" type="submit">Sign in</button></form><a href="/desk">Back to sign in</a></div></main></body></html>`, 'text/html');
}

async function handleGoogleAuth(req, res, url) {
  const origin = googleAuth && authenticationOrigin(req, url);
  if (!origin) fail(404, 'Google sign-in is unavailable.');
  res.setHeader('X-Robots-Tag', 'noindex');
  const session = sessionToken(req);
  const path = url.pathname;
  if (path === '/api/account/google/start' && req.method === 'POST') {
    sameOrigin(req, url);
    limit(`google-start:${limitAddress(req)}`, 40);
    const { link, invite, password, verificationCode } = await readJson(req, 6_000);
    const auth = await authenticate(req);
    sameAccount(req, await auth?.user);
    let linkUser;
    if (link === true) {
      if (!auth?.token || (await store.workspaceSaml.restricted(auth.token))) fail(401, 'Sign in to connect a Google account.');
      linkUser = (await auth.user).id;
      if ((await accounts.hasGoogleAccount(linkUser))) fail(409, 'This account is already connected to Google.');
      limit('google-link:' + linkUser, 12);
      if (!await checkPassword(await accounts.credentials(linkUser), passwordInput(password))) fail(401, 'Your current password is incorrect.');
      if ((await (await authenticate(req))?.user).id !== linkUser) fail(401, 'Sign in to connect a Google account.');
      if (!(await checkSecondFactor(req, res, url, linkUser, verificationCode))) return;
    } else if (invite !== undefined) {
      const entry = typeof invite === 'string' && (await accounts.invitation(invite));
      if (!entry) fail(404, 'This invitation is expired or has already been used.');
      const existing = await accounts.invitee(entry);
      if (existing && !existing.email && !(await accounts.hasGoogleAccount(existing.id))) fail(409, 'Sign in with your PlentyChat password to accept this invitation.');
    }
    const flow = googleAuth.start({ origin, session, linkUser, invite: linkUser ? undefined : invite });
    if (!flow) fail(429, 'Please try again in a few minutes.');
    googleCookie(res, origin, flow.proof, 600);
    return send(res, 200, { destination: flow.destination });
  }

  const proof = (req.headers.cookie || '').match(/(?:^|;\s*)bettercom_google=([\w-]{43})(?:;|$)/)?.[1];
  if (path === googleCallback && req.method === 'GET') {
    limit(`google-callback:${limitAddress(req)}`, 80);
    const params = url.searchParams;
    const flow = params.getAll('state').length === 1 && googleAuth.callback(proof, origin, session, params.get('state'));
    if (!flow) return googleReturn(res, origin, { message: 'expired' });
    const { invite, linkUser, returnTo } = flow;
    if (params.has('error')) return googleReturn(res, origin, { message: 'cancelled', invite, returnTo });
    const code = params.get('code');
    if (!code || code.length > 4096 || params.getAll('code').length !== 1)
      return googleReturn(res, origin, { message: 'failed', invite });
    let profile;
    try { profile = await googleAuth.profile(code, flow); }
    catch { return googleReturn(res, origin, { message: 'failed', invite }); }

    if (linkUser) {
      const auth = await authenticate(req);
      if ((await auth?.user).id !== linkUser || !auth.token || (await store.workspaceSaml.restricted(auth.token)))
        return googleReturn(res, origin, { message: 'expired' });
      const linked = await accounts.connectGoogle(linkUser, profile.subject);
      if (linked) {
        await accounts.adoptEmail(linkUser, profile.email);
        await accounts.confirmEmail(linkUser, profile.email);
      }
      return googleReturn(res, origin, { message: linked ? 'linked' : 'in-use' });
    }

    let user = await accounts.googleUser(profile.subject);
    // An account from before email sign-in takes its verified Google address, so invitations to that address find it.
    if (user) await accounts.adoptEmail(user.id, profile.email);
    const entry = invite && (await accounts.invitation(invite));
    if (invite && !entry) return googleReturn(res, origin, { message: 'invite', invite });
    const invitee = entry && (await accounts.invitee(entry));
    // A PlentyChat account that already signs in with this verified address gets Google connected to it, not a second account,
    // unless the link is an invitation for someone else. Two-factor sign-in still applies. The account must have shown that
    // the address is its owner's: otherwise someone else may have made it and still know its password, so the address's
    // owner signs in with the password first, or resets it, which ends that person's access.
    const sameEmail = !user && (await accounts.emailUser(accountEmail(profile.email) ?? ''));
    let connect = null;
    if (sameEmail && (!entry || invitee?.id === sameEmail.id)) {
      if ((await accounts.hasGoogleAccount(sameEmail.id))) return googleReturn(res, origin, { message: 'other-google', invite });
      if (sameEmail.emailVerified !== 1) return googleReturn(res, origin, { message: 'use-password', invite });
      user = await accounts.user(sameEmail.id);
      connect = profile.subject;
    }
    if (entry && (invitee?.id ?? null) !== (user?.id ?? null)) return googleReturn(res, origin, { message: 'invite', invite });
    if (!user) {
      if (!invite && !signupsOpen) return googleReturn(res, origin, { message: 'closed' });
      const created = await accounts.createGoogleUser(profile, invite);
      if (!created) return googleReturn(res, origin, { message: invite ? 'invite' : 'failed', invite });
      const newSession = await establishSession(req, res, created.user);
      if (!safeClaudeReturnTo(returnTo) && !invite && origin === measurementOrigin && queueSignup(req, newSession)) {
        googleCookie(res, origin, '', 0);
        return res.writeHead(303, { Location: signupPath }).end();
      }
      if (invite) await broadcast(created.workspaceId);
      return googleReturn(res, origin, { workspaceId: created.workspaceId, returnTo });
    }
    if (!(await store.workspaceScim.canSignIn(user.id))) return googleReturn(res, origin, { message: 'unavailable', invite });
    if (!(await store.accountTotp.enabled(user.id))) return finishGoogleLogin(req, res, origin, user, invite, connect, returnTo);
    const challenge = googleAuth.requireVerification({ origin, session, verifyUser: user.id, subject: profile.subject,
      email: accountEmail(profile.email), invite, connect, returnTo });
    if (!challenge) fail(429, 'Please try again in a few minutes.');
    googleCookie(res, origin, challenge, 300);
    return res.writeHead(303, { Location: '/auth/google/verify' }).end();
  }

  if (path === '/auth/google/verify' && ['GET', 'POST'].includes(req.method)) {
    if (req.method === 'POST') helpFormOrigin(req, url);
    const flow = googleAuth.verification(proof, origin, session);
    if (!flow) return googleReturn(res, origin, { message: 'expired' });
    if (req.method === 'GET') return googleVerificationPage(res);
    limit(`google-verify:${limitAddress(req)}`, 80);
    const form = await readHelpForm(req, 1_000, 'Submit an authenticator or recovery code.');
    if (googleAuth.verification(proof, origin, session) !== flow) return googleReturn(res, origin, { message: 'expired', invite: flow.invite });
    const user = await accounts.user(flow.verifyUser);
    if (!user || !(await store.workspaceScim.canSignIn(user.id))) {
      googleAuth.clear(proof);
      return googleReturn(res, origin, { message: 'unavailable', invite: flow.invite });
    }
    // A password reset since the code page opened may have ended this Google account's way in.
    const account = await accounts.credentials(user.id);
    if (flow.connect ? account.emailVerified !== 1 || account.email?.toLowerCase() !== flow.email
      : (await accounts.googleUser(flow.subject))?.id !== user.id) {
      googleAuth.clear(proof);
      return googleReturn(res, origin, { message: 'expired', invite: flow.invite });
    }
    if ((await store.accountTotp.enabled(user.id)) && !(await verifySecondFactor(req, url, user.id, form.get('verificationCode'))))
      return googleVerificationPage(res, true);
    googleAuth.clear(proof);
    return finishGoogleLogin(req, res, origin, user, flow.invite, flow.connect, flow.returnTo);
  }
  fail(405, 'This method is unavailable.');
}

function visitorThread(thread) {
  const agentTyping = thread.status !== 'resolved' && presence.isTyping(thread.workspaceId, thread.id);
  return { id: thread.id, name: thread.name, messages: thread.messages, status: thread.status, rating: thread.rating,
    replyLocked: thread.replyLocked, agentName: `${thread.workspaceName} Support`, ...(thread.tickets && { tickets: thread.tickets }),
    ...(thread.aiState && { aiState: thread.aiState }),
    ...(thread.aiAgentName && { aiAgentName: thread.aiAgentName }),
    ...(thread.aiHandoffReason && { aiHandoffReason: thread.aiHandoffReason }),
    ...(typeof thread.visitorHasEmail === 'boolean' && { visitorHasEmail: thread.visitorHasEmail }),
    ...(thread.ticketForms && { ticketForms: thread.ticketForms }),
    ...(thread.replyExpectation && { replyExpectation: thread.replyExpectation }),
    ...(thread.emailVerification && { emailVerification: thread.emailVerification }),
    ...(thread.reportRead && { reportRead: true }), ...(thread.movedToEmail && { movedToEmail: true }),
    ...(thread.whatsappHandoff && { whatsappHandoff: thread.whatsappHandoff }),
    ...(thread.queuePosition && { queuePosition: thread.queuePosition }), ...(thread.replyChoices && { replyChoices: thread.replyChoices }),
    ...(thread.ratingAvailable !== undefined && { ratingAvailable: thread.ratingAvailable }), ...(agentTyping && { agentTyping }) };
}

function widgetHistoryCursor(url, key) {
  const raw = url.searchParams.get(key);
  if (raw === null) return undefined;
  const cursor = key === 'before' && /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z)\|([1-9]\d*)$/.exec(raw);
  if (cursor && Number.isSafeInteger(Number(cursor[2]))) return { at: cursor[1], id: Number(cursor[2]) };
  const value = Number(raw);
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(value)) fail(400, 'Choose a valid conversation.');
  return value;
}

async function handleTickets(req, res, url, sub, workspace, user) {
  const { method } = req;
  const { id: workspaceId } = workspace;
  const { tickets } = store;
  const ticketId = key => url.searchParams.has(key) ? Number(url.searchParams.get(key)) : undefined;
  const typeRoute = /^\/ticket-types(?:\/(\d+))?$/.exec(sub);
  if (typeRoute) {
    const id = typeRoute[1] === undefined ? undefined : Number(typeRoute[1]);
    if (method === 'GET' && id === undefined) return send(res, 200, { types: await tickets.types(workspaceId) });
    if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined)) {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage ticket types.');
      const type = await tickets.saveType(workspaceId, await readJson(req), id);
      await broadcast(workspaceId, 'tickets');
      return send(res, id === undefined ? 201 : 200, type);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/tickets/prefill' && method === 'GET')
    return send(res, 200, await tickets.prefill(workspaceId, ticketId('type'), ticketId('conversation')));
  if (sub === '/tickets/config' && method === 'GET') return send(res, 200, await tickets.config(workspaceId));
  if (sub === '/tickets/report' && method === 'GET') return send(res, 200, await tickets.report(workspaceId, Number(url.searchParams.get('days') || 30)));
  if (sub === '/tickets/forms' && method === 'GET') return send(res, 200, { forms: await tickets.forms(workspaceId, ticketId('conversation')) });
  if (sub === '/tickets/forms' && method === 'POST') {
    const form = await tickets.sendForm(workspaceId, user.id, await readJson(req));
    await broadcast(workspaceId, 'tickets');
    return send(res, 201, form);
  }
  if (sub === '/tickets' && method === 'GET') {
    return send(res, 200, { tickets: await tickets.list(workspaceId, {
      query: url.searchParams.get('q') || '', typeId: ticketId('type'), group: url.searchParams.get('group'),
      category: url.searchParams.get('category'),
      sharedOnly: url.searchParams.get('shared') === 'true',
      conversationId: ticketId('conversation'), trackerId: ticketId('tracker'),
    }) });
  }
  if (sub === '/tickets' && method === 'POST') {
    const detail = await tickets.create(workspaceId, user.id, await readJson(req));
    await broadcast(workspaceId, 'tickets');
    return send(res, 201, detail);
  }
  const ticketRoute = /^\/tickets\/(\d+)(\/notes|\/lifecycle|\/tracker-updates|\/reply|\/engineering)?$/.exec(sub);
  if (!ticketRoute) fail(404, 'Page not found.');
  const id = Number(ticketRoute[1]);
  if (!ticketRoute[2] && method === 'GET') return send(res, 200, await tickets.detail(workspaceId, id));
  if (ticketRoute[2] === '/engineering' && method === 'POST') {
    const result = await tickets.changeEngineeringLink(workspaceId, user.id, id, await readJson(req));
    await broadcast(workspaceId, 'tickets');
    return send(res, 200, result);
  }
  if (ticketRoute[2] === '/reply' && method === 'GET') return send(res, 200, await store.ticketReply(workspaceId, id, user.id));
  if (ticketRoute[2] === '/reply' && method === 'POST') {
    const { message, requestId } = await readJson(req, replyRequestLimit);
    if (typeof requestId !== 'string' || !/^[\w-]{1,70}$/.test(requestId)) fail(400, 'Invalid reply identifier.');
    const result = await store.replyToTicket(workspaceId, id, user.id, field(message, replyTextLimit, 'a message'), requestId);
    await broadcast(workspaceId);
    await broadcast(workspaceId, 'tickets');
    return send(res, 201, result);
  }
  if (ticketRoute[2] === '/lifecycle' && method === 'GET') return send(res, 200, await tickets.lifecycle(workspaceId, id));
  if (ticketRoute[2] === '/tracker-updates' && method === 'POST') {
    const result = await store.publishTrackerUpdate(workspaceId, id, user.id, await readJson(req));
    await broadcast(workspaceId, 'tickets');
    await broadcast(workspaceId);
    return send(res, 200, result);
  }
  if ((!ticketRoute[2] && method === 'PATCH') || (ticketRoute[2] === '/notes' && method === 'POST')) {
    const input = await readJson(req);
    const detail = ticketRoute[2] ? (await tickets.addNote(workspaceId, user.id, id, input)) : (await tickets.edit(workspaceId, user.id, id, input));
    await broadcast(workspaceId, 'tickets');
    return send(res, ticketRoute[2] ? 201 : 200, detail);
  }
  fail(405, 'This method is unavailable.');
}

function bearer(req) {
  return /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1] || '';
}

async function widgetLanguage(req, workspace, contact) {
  if (contact === undefined) contact = await events.identifyMessenger(workspace, bearer(req));
  return store.messengerLanguage.widget(workspace, contact, req.headers['accept-language']);
}

async function handleArticlesApi(req, res, url) {
  limit('articles-api-source:' + limitAddress(req), 6_000);
  const { articlesApi } = store;
  const token = bearer(req);
  const auth = await articlesApi.authenticate(token);
  if (!auth) fail(401, 'Provide a valid Articles API key.');
  const { workspaceId } = auth;
  await requireWorkspaceAccess(workspaceId, workspaceClient(req));
  limit('articles-api-workspace:' + workspaceId, 12_000);
  const { pathname } = url;
  const { method } = req;
  const record = /^\/api\/articles\/(\d+)$/.exec(pathname);
  const id = record ? Number(record[1]) : undefined;
  if (record && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Public article not found.');
  const listing = pathname === '/api/articles';
  const placementList = pathname === '/api/articles/placements';
  if (!record && !listing && !placementList) fail(404, 'Articles API endpoint not found.');

  if (method === 'GET') {
    if (placementList) return send(res, 200, await articlesApi.placements(workspaceId));
    if (record) return send(res, 200, await articlesApi.article(workspaceId, id));
    const after = Number(url.searchParams.get('after') ?? 0);
    const size = Number(url.searchParams.get('limit') ?? 25);
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(size) || size < 1 || size > 50)
      fail(400, 'Use a valid article cursor and a page size from 1 to 50.');
    return send(res, 200, await articlesApi.list(workspaceId, after, size));
  }
  if ((method === 'POST' && listing) || (method === 'PATCH' && record)) {
    if (auth.scope !== 'write') fail(403, 'This Articles API key has read-only access.');
    const input = await readJson(req, 175_000);
    if (!(await articlesApi.authenticate(token))) fail(401, 'Provide a valid Articles API key.');
    await requireWorkspaceAccess(workspaceId, workspaceClient(req));
    const article = await articlesApi.save(auth, id, input);
    await broadcast(workspaceId);
    store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
    return send(res, listing ? 201 : 200, article);
  }
  fail(405, 'This method is unavailable.');
}

const helpCookieName = workspaceId => 'bettercom_help_' + workspaceId;

async function helpViewer(req, workspaceId) {
  const cookie = (req.headers.cookie || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(helpCookieName(workspaceId) + '='))?.split('=').slice(1).join('=') || '';
  const token = bearer(req) || cookie;
  const contactId = await events.identifyMessenger(workspaceId, token);
  return contactId ? { contactId } : null;
}

function helpCookie(res, workspaceId, token) {
  const secure = appOrigin?.startsWith('https:') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${helpCookieName(workspaceId)}=${token}; Max-Age=${token ? 900 : 0}; Path=/help; HttpOnly; SameSite=Lax${secure}`);
}

const helpAnalyticsCookie = 'bettercom_help_analytics';
function helpAnalyticsPreference(req) {
  const value = (req.headers.cookie || '').split(';').map(cookie => cookie.trim())
    .find(cookie => cookie.startsWith(helpAnalyticsCookie + '='))?.slice(helpAnalyticsCookie.length + 1);
  return ['accept', 'decline'].includes(value) ? value : '';
}

async function handleMessengerIdentity(req, res) {
  if (req.method !== 'POST') fail(405, 'Use POST to create a Messenger identity.');
  const key = await events.authenticateMessenger(bearer(req));
  if (!key) fail(401, 'Provide a valid Messenger identity key.');
  // Room for 50 custom attributes of 1,000 characters each, read only for a valid key.
  const input = await readJson(req, IDENTITY_BODY_BYTES);
  await requireWorkspaceAccess(key.workspaceId, workspaceClient(req));
  limit('messenger-identity:' + key.workspaceId, 12000);
  const identity = await events.issueMessenger(key, input);
  if (identity.restored) await broadcast(key.workspaceId);
  return send(res, 201, identity);
}

const serverEventBatchLimit = 50;
const serverEventQueueMax = 2000;
const serverEventCoalesceMs = process.env.SUPPORT_CLOUDFLARE_STATE ? 25 : 0;
const serverEventQueue = [];
let serverEventTimer = null;
let serverEventImmediate = null;

function scheduleServerEventFlush() {
  if (!serverEventQueue.length) return;
  if (serverEventQueue.length >= serverEventBatchLimit) {
    if (serverEventTimer) { clearTimeout(serverEventTimer); serverEventTimer = null; }
    if (!serverEventImmediate) serverEventImmediate = setImmediate(flushServerEvents);
    return;
  }
  if (serverEventTimer || serverEventImmediate) return;
  if (serverEventCoalesceMs > 0) {
    serverEventTimer = setTimeout(flushServerEvents, serverEventCoalesceMs);
    serverEventTimer.unref?.();
  } else {
    serverEventImmediate = setImmediate(flushServerEvents);
  }
}

async function flushServerEvents() {
  if (serverEventTimer) { clearTimeout(serverEventTimer); serverEventTimer = null; }
  if (serverEventImmediate) { clearImmediate(serverEventImmediate); serverEventImmediate = null; }
  if (!serverEventQueue.length) return;
  const batch = serverEventQueue.splice(0, serverEventBatchLimit);
  let outcomes;
  let changed;
  try {
    ({ outcomes, changed } = await events.recordServerBatch(batch, async item => {
      const current = await events.authenticate(item.token);
      if (!current || current.workspaceId !== item.workspaceId) fail(401, 'Provide a valid workspace event key.');
      await requireWorkspaceAccess(item.workspaceId, item.client);
    }));
  } catch (error) {
    for (const item of batch) item.reject(error);
    if (serverEventQueue.length) scheduleServerEventFlush();
    return;
  }
  // The batch was committed outside the requests that sent it: each still waits for it to be durable.
  const committed = store.committedSeq();
  for (const item of batch) if (item.own) item.own.seq = Math.max(item.own.seq, committed);
  for (let i = 0; i < batch.length; i++) batch[i].resolve(outcomes[i]);
  for (const workspaceId of changed) {
    try { await broadcast(workspaceId, 'events'); }
    catch (error) { console.error('Event broadcast:', error); }
  }
  if (serverEventQueue.length) scheduleServerEventFlush();
}

async function enqueueServerEvent(entry) {
  if (serverEventQueue.length >= serverEventQueueMax) {
    const error = Object.assign(new Error('Event ingestion is busy. Retry shortly.'), { status: 503 });
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    serverEventQueue.push({ ...entry, own: requestCommits.getStore(), resolve, reject });
    scheduleServerEventFlush();
  });
}

async function handleEventIngestion(req, res, path) {
  if (req.method !== 'POST') fail(405, 'Use POST to send events.');
  const token = bearer(req);
  const key = await events.authenticate(token);
  if (!key) fail(401, 'Provide a valid workspace event key.');
  // Identity calls get room for 50 custom attributes of 1,000 characters each, read only for a valid key.
  const data = await readJson(req, path === '/events/identity' ? IDENTITY_BODY_BYTES : undefined);
  const client = workspaceClient(req);
  await requireWorkspaceAccess(key.workspaceId, client);
  // Identity calls keep contacts' profiles current (a nightly billing sync sends one per merchant), so they
  // get their own allowance and never use up the one events depend on.
  if (path === '/events/identity') {
    limit(`events-identity:${key.workspaceId}`, 12000);
    return send(res, 201, await events.issueIdentity(key, data));
  }
  limit(`events-server:${key.workspaceId}`, 12000);
  const { event, target } = parseServerEventRequest(data);
  let outcome;
  try {
    outcome = await enqueueServerEvent({ workspaceId: key.workspaceId, token, client, event, target });
  } catch (error) {
    if (error?.status === 503 && !res.headersSent) res.setHeader('Retry-After', '2');
    throw error;
  }
  if (outcome.status !== 202) fail(outcome.status, outcome.error);
  if (!res.writableEnded && !res.destroyed) res.writeHead(202).end();
}

function allowEventOrigin(req, res, url) {
  res.setHeader('Vary', 'Origin');
  let source;
  try { source = origin(req.headers.origin); } catch { fail(403, 'A valid storefront origin is required.'); }
  if (widgetOrigins.length && !widgetOrigins.includes(source) && !ownOrigin(source, url))
    fail(403, 'This storefront is unavailable for events.');
  res.setHeader('Access-Control-Allow-Origin', source);
  return source;
}

async function handleBrowserEvent(req, res, url) {
  allowEventOrigin(req, res, url);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }).end();
    return;
  }
  if (req.method !== 'POST') fail(405, 'Use POST to send events.');
  const workspace = await widgetWorkspace(url);
  if (!workspace) fail(404, 'This event workspace is unavailable.');
  const client = `${workspace.id}:${limitAddress(req)}`;
  limit(`events-browser:${client}`, 6000);
  const data = await readJson(req);
  const event = parseEvent(data);
  if ((await events.recordBrowser(workspace.id, bearer(req), data.visitor_token, event, () => limit(`event-visitors:${client}`, 1000))))
    await broadcast(workspace.id, 'events');
  res.writeHead(202).end();
}

async function handleSiteGuides(req, res, url) {
  const source = allowEventOrigin(req, res, url);
  if (req.method === 'OPTIONS') {
    return res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '300' }).end();
  }
  if (req.method !== 'POST') fail(405, 'Use POST to load site guides.');
  const workspace = await widgetWorkspace(url);
  if (!workspace) fail(404, 'This website workspace is unavailable.');
  limit(`site-guides:${workspace.id}:${limitAddress(req)}`, 9000);
  const input = await readJson(req, 8_000);
  const { siteGuides } = store;
  if (input.preview) return send(res, 200, await siteGuides.widgetPreview(workspace.id, source, input));
  const viewer = await store.widgetEngagementViewer(workspace.id, bearer(req), input.visitor_token, input.path);
  return send(res, 200, input.action === 'load' ? (await siteGuides.widget(workspace.id, source, viewer, input))
    : (await siteGuides.act(workspace.id, source, viewer, input)));
}

async function handleWebsiteWorkflow(req, res, url) {
  const source = allowEventOrigin(req, res, url);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }).end();
    return;
  }
  if (req.method !== 'POST') fail(405, 'Use POST to check a website workflow.');
  const workspace = await widgetWorkspace(url);
  if (!workspace) fail(404, 'This Messenger workspace is unavailable.');
  const client = `${workspace.id}:${limitAddress(req)}`;
  limit('website-workflow:' + client, 6000);
  const input = await readJson(req, 4_000);
  const signal = readWebsiteSignal(source, input);
  const credential = bearer(req);
  const result = await store.startWebsiteWorkflow(workspace.id, credential, input.visitor_token, signal,
    () => limit('website-workflow-visitors:' + client, 1000));
  const revisit = signal.event === 'page' && (await store.leadRevisit(workspace.id, credential, input.visit_id));
  if (revisit) await broadcast(workspace.id, 'inbox', revisit);
  if (result.changed) await broadcast(workspace.id);
  return send(res, 200, { open: await result.open, assigned: result.assigned, ...(result.retryAfter && { retryAfter: result.retryAfter }) });
}

async function handleWidgetLauncher(req, res, url) {
  const source = allowEventOrigin(req, res, url);
  if (req.method === 'OPTIONS')
    return res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }).end();
  if (req.method !== 'POST') fail(405, 'Use POST to check launcher visibility.');
  const workspace = await widgetWorkspace(url);
  if (!workspace) fail(404, 'This Messenger workspace is unavailable.');
  limit(`widget-launcher:${workspace.id}:${limitAddress(req)}`, 6000);
  const input = await readJson(req, 4_000);
  const brand = await store.messengerBrands.select(workspace, source);
  const credential = bearer(req);
  const visible = await store.widgetLauncher(workspace.id, source, input?.path, credential);
  // Only a valid check from another website counts as the Messenger being installed.
  if (!ownOrigin(source, url)) {
    try { await store.workspaceSetup.recordSite(workspace.id, source); }
    catch (error) { console.error('Messenger site check failed', error.message); }
  }
  const contact = visible && (await events.identifyMessenger(workspace.id, credential));
  const teaser = contact && (await store.outbound.teaser(workspace.id, contact));
  if (contact && (await outbound.pageVisit(workspace.id,contact,source,input.path))) await broadcast(workspace.id,'outbound');
  const banner = contact && (await store.outbound.banner(workspace.id, contact, Date.now(),source,input.path));
  if (contact) res.setHeader('Cache-Control', 'private, no-store');
  const { locale } = await widgetLanguage(req, workspace.id, contact || null);
  const language = locale === 'en' ? null : {
    locale, open: messengerText(locale, 'Chat with us'), close: messengerText(locale, 'Close chat'),
    support: messengerText(locale, 'Chat with support'), prefix: messengerText(locale, 'Chat with'),
  };
  return send(res, 200, { visible, ...(brand && { brand }), ...(teaser && { teaser }), ...(banner && { banner }), ...(language && { language }) });
}

async function handleWorkflowCallback(req, res) {
  if (req.method !== 'POST') fail(405, 'Use POST to resume a workflow.');
  limit('workflow-callback:' + limitAddress(req), 1200);
  const token = bearer(req);
  if (!/^[\w-]{43}$/.test(token)) fail(404, 'This workflow callback is unavailable.');
  const input = await readJson(req, 8_000);
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (input.message !== undefined && (typeof input.message !== 'string' || input.message.length > 4_000)))
    fail(400, 'Send a JSON object with an optional message of up to 4,000 characters.');
  await broadcast(await store.workflows.acceptCallback(token, input.message ?? ''));
  res.writeHead(204).end();
}

async function handleAttribution(req, res, url) {
  allowEventOrigin(req, res, url);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }).end();
    return;
  }
  if (req.method !== 'POST') fail(405, 'Use POST to record attribution.');
  const workspace = await widgetWorkspace(url);
  if (!workspace) fail(404, 'This chat workspace is unavailable.');
  limit(`attribution:${workspace.id}:${limitAddress(req)}`, 12000);
  const payload = contactAttribution(await readJson(req, 8_000));
  const id = await events.identifyAttribution(workspace.id, bearer(req));
  if (!id) fail(401, 'This chat or event session is unavailable.');
  if (!payload) fail(400, 'Send a tagged campaign visit.');
  if ((await contacts.captureCampaign(workspace.id, id, payload))) await broadcast(workspace.id);
  res.writeHead(204).end();
}

function widgetContactData(req, data) {
  const metadata = { role: 'Lead' };
  const language = req.headers['accept-language']?.split(/[;,]/, 1)[0]?.trim();
  if (/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i.test(language || '') && language.length <= 40) metadata.browserLanguage = language;
  if (typeof data.timezone === 'string' && data.timezone.length <= 64) {
    try { metadata.timezone = new Intl.DateTimeFormat('en', { timeZone: data.timezone }).resolvedOptions().timeZone; }
    catch { /* An unavailable time zone is left empty. */ }
  }
  const ua = req.headers['user-agent'] || '';
  const browser = [
    ['Microsoft Edge', /Edg(?:A|iOS)?\/([\d.]+)/], ['Opera', /OPR\/([\d.]+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/], ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
    ['Safari', /Version\/([\d.]+).*Safari/],
  ].find(([, pattern]) => pattern.test(ua));
  if (browser) [metadata.browser, metadata.browserVersion] = [browser[0], ua.match(browser[1])[1].slice(0, 32)];
  const platform = [['Android', /Android/], ['iOS', /iPhone|iPad|iPod/], ['Windows', /Windows/], ['macOS', /Macintosh|Mac OS X/], ['Linux', /Linux/]]
    .find(([, pattern]) => pattern.test(ua));
  if (platform) metadata.os = platform[0];
  return metadata;
}

async function handleWidget(req, res, url) {
  const path = url.pathname;
  const { method } = req;
  const workspace = await widgetWorkspace(url);
  if (!workspace) fail(404, 'This chat workspace is unavailable.');
  if (!requestWorkspace.has(req)) requestWorkspace.set(req, { workspace: workspace.id });
  if (path === '/api/widget/config' && method === 'GET') {
    const brand = await store.messengerBrands.select(workspace, url.searchParams.get('parentOrigin'));
    const outOfOfficeMessage = (await store.officeHours.expectation(workspace.id, 0))?.outOfOfficeMessage;
    const aiAgent = await store.aiAgents.liveConfig(workspace.id);
    return send(res, 200, { name: brand?.name || workspace.name, requireVisitorSearch: await widgetHelpPolicy.enforced(workspace.id),
      teamAvatars: await store.userAvatars.widgetTeamAvatars(workspace), poweredBy: await store.messengerBranding.showPoweredBy(workspace.id),
      ...(callsEnabled && { calls: true, callRequests: await store.messengerCallSettings.customerRequests(workspace.id) }),
      ...(aiAgent && { aiAgent }),
      ...(workspace.environment === 'developer' && { developer: true }), ...(brand && { brand }),
      ...(outOfOfficeMessage && { outOfOfficeMessage }) });
  }
  if (path === '/api/widget/agent-avatar' && method === 'GET') {
    const id = Number(url.searchParams.get('id'));
    if (!Number.isSafeInteger(id) || id < 1 || !(await store.userAvatars.canServeInWidget(workspace.id, id)))
      fail(404, 'Profile picture not found.');
    return sendAvatarImage(res, await store.userAvatars.readImage(workspace.id, id, 'effective'), 'public', url.searchParams.has('v'));
  }
  if (path === '/api/widget/mobile-onboarding' && method === 'GET') {
    limit('mobile-onboarding:' + limitAddress(req), 4000);
    res.setHeader('Cache-Control', 'no-store');
    return send(res, 200, await store.mobileOnboarding.live(workspace.id));
  }
  if (path === '/api/widget/call' && callsEnabled) {
    const thread = widgetHistoryCursor(url, 'id');
    if (!thread) fail(404, 'Conversation not found.');
    return handleMessengerCall(req, res, url, workspace.id, thread, bearer(req));
  }
  if (path === '/api/widget/whatsapp-handoff' && method === 'POST') {
    sameOrigin(req, url);
    const thread = widgetHistoryCursor(url, 'id');
    if (!thread) fail(400, 'Open a Messenger conversation first.');
    limit('whatsapp-handoff:' + limitAddress(req), 120);
    await readJson(req, 1000);
    return send(res, 201, await store.issueWhatsappHandoff(workspace.id, bearer(req), thread));
  }
  if (path === '/api/widget/home' && method === 'GET')
    return send(res, 200, await store.messengerHome.widget(workspace.id, Boolean((await events.identifyMessenger(workspace.id, bearer(req))))));
  if (path === '/api/widget/language' && method === 'GET')
    return send(res, 200, await widgetLanguage(req, workspace.id));
  if (path === '/api/widget/brand-logo' && method === 'GET') {
    const id = Number(url.searchParams.get('id'));
    const image = Number.isSafeInteger(id) && id > 0 && (await store.messengerBrands.logo(workspace.id, id));
    if (!image) fail(404, 'This Messenger logo is unavailable.');
    const { content } = await loadImage(image);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return send(res, 200, content, image.type);
  }
  if (path === '/api/widget/help-session' && method === 'POST') {
    sameOrigin(req, url);
    const token = bearer(req);
    helpCookie(res, workspace.id, (await events.identifyMessenger(workspace.id, token)) ? token : '');
    return res.writeHead(204).end();
  }
  if (path === '/api/widget/identify' && method === 'POST') {
    limit(`widget-identify:${workspace.id}:${limitAddress(req)}`, 120);
    const { guest_token: guestToken, visitor_token: visitorToken } = await readJson(req);
    const result = await store.identifyWidget(workspace.id, bearer(req), guestToken, visitorToken);
    if (result.merged || result.restored) await broadcast(workspace.id);
    return send(res, 200, result);
  }
  if (path === '/api/widget/seen' && method === 'POST') {
    limit(`widget-seen:${workspace.id}:${limitAddress(req)}`, 1200);
    const id = widgetHistoryCursor(url, 'id');
    const { through, historicalReply } = await readJson(req, 500);
    if (!id || (through === undefined && historicalReply === undefined) ||
        (through !== undefined && (!Number.isSafeInteger(through) || through < 1)) ||
        (historicalReply !== undefined && (!Number.isSafeInteger(historicalReply) || historicalReply < 1))) {
      fail(400, 'Choose a valid conversation and message.');
    }
    const seen = await store.widgetSeen(workspace.id, bearer(req), id, through, historicalReply);
    if (!seen) fail(404, 'Conversation not found.');
    // Teammates with the conversation open see "Seen" appear under the reply.
    if (seen.moved) await broadcast(workspace.id, 'inbox', null, { kind: 'seen', id: seen.conversation });
    return res.writeHead(204).end();
  }
  const chatFile = /^\/api\/widget\/chat-attachments\/(\d+)$/.exec(path);
  if (chatFile && method === 'GET') {
    const attachment = Number(chatFile[1]);
    const thread = widgetHistoryCursor(url, 'id');
    if (!Number.isSafeInteger(attachment) || attachment < 1 || !thread) fail(404, 'Attachment not found.');
    return sendChatAttachment(res, await store.widgetChatAttachment(workspace.id, bearer(req), thread, attachment),
      'private, no-store', url.searchParams.get('download') === '1');
  }
  if (path === '/api/widget/engagement') {
    const viewer = await store.widgetEngagementViewer(workspace.id, bearer(req), req.headers['x-bettercom-visitor'], url.searchParams.get('page'));
    viewer.device = req.headers['sec-ch-ua-mobile'] === '?1' || /\b(Android|Mobile|iPad|iPhone|iPod)\b/i.test(req.headers['user-agent'] || '')
      ? 'mobile' : 'desktop';
    if (method === 'GET') {
      limit(`widget-engagement:${workspace.id}:${limitAddress(req)}`, 6000);
      return send(res, 200, { items: await store.engagement.widget(workspace.id, viewer, url.searchParams.get('share')) });
    }
    if (method === 'POST') {
      limit(`widget-engagement-write:${workspace.id}:${limitAddress(req)}`, 1200);
      const result = await store.engagement.act(workspace.id, viewer, await readJson(req, 8_000));
      if (result.kind === 'survey') await broadcast(workspace.id);
      return send(res, 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (path === '/api/widget/messages' && method === 'GET') {
    limit(`widget-messages:${workspace.id}:${limitAddress(req)}`, 6000);
    return send(res, 200, await store.widgetHistory(workspace.id, bearer(req), widgetHistoryCursor(url, 'before')));
  }
  if (path === '/api/widget/tickets' && method === 'GET') {
    limit('widget-tickets:' + limitAddress(req), 6000);
    const result = await store.widgetTickets(workspace.id, bearer(req));
    const requested = url.searchParams.get('helpCenter');
    const center = requested && /^[a-z0-9-]+$/.test(requested) ? requested : 'support';
    return send(res, 200, { ...result, ...(result.portalAvailable && { portalPath: `/help/${workspace.slug}/${center}/portal` }) });
  }
  if (path === '/api/widget/tickets' && method === 'POST') {
    limit('widget-ticket-submit:' + limitAddress(req), 40);
    const input = await readJson(req);
    const result = await store.createWidgetTicket(workspace.id, bearer(req), input.visitor_token, input, () => {
      const name = field(input.name, 80, 'a name');
      const email = field(input.email, 254, 'an email address');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email address.');
      return { name, email, metadata: widgetContactData(req, input) };
    });
    await broadcast(workspace.id, 'tickets');
    return send(res, 201, result);
  }
  const ticketForm = /^\/api\/widget\/ticket-forms\/(\d+)$/.exec(path);
  if (ticketForm && method === 'POST') {
    limit('ticket-forms:' + limitAddress(req), 120);
    const { values } = await readJson(req);
    const ticketId = await store.submitWidgetTicketForm(workspace.id, bearer(req), Number(ticketForm[1]), values, widgetHistoryCursor(url, 'id'));
    if (!ticketId) fail(401, 'This chat session is no longer available.');
    await broadcast(workspace.id, 'tickets');
    return send(res, 201, { ticketId });
  }
  if (path === '/api/widget/help' && method === 'GET') {
    limit('widget-help:' + limitAddress(req), 4000);
    const rawCollection = url.searchParams.get('collection');
    const collection = rawCollection === null ? undefined : Number(rawCollection);
    if (collection !== undefined && (!Number.isSafeInteger(collection) || collection < 1)) fail(404, 'Collection not found.');
    const query = (url.searchParams.get('q') || '').trim();
    const help = await knowledge.helpSpace(workspace, url.searchParams.get('center'), {
      language: url.searchParams.get('lang'), browserLanguages: req.headers['accept-language'], collection, query,
      viewer: await helpViewer(req, workspace.id), record: recorded(req),
    });
    const visitor = req.headers['x-bettercom-visitor'];
    const searchRecorded = Boolean(query && help.center && (await widgetHelpPolicy.searched(workspace.id, visitor)));
    if (query && help.center && help.articles.length === 0) await knowledge.tools.searchMiss(workspace.id, help.center.slug, query, visitor);
    return send(res, 200, { ...help, searchRecorded });
  }
  const article = /^\/api\/widget\/articles\/(\d+)$/.exec(path);
  if (article && method === 'GET') {
    limit('widget-article:' + limitAddress(req), 4000);
    return send(res, 200, await knowledge.sharedArticle(workspace, {
      id: Number(article[1]), center: url.searchParams.get('center'), locale: url.searchParams.get('lang'),
    }, { read: true, listed: url.searchParams.get('source') === 'help', viewer: await helpViewer(req, workspace.id),
      record: recorded(req) }));
  }
  async function streamWidgetAiTurn({ res, workspaceId, agent, conversationId, contactId, signedIn, token, messengerToken, history, initialThread, lastUserMessage }) {
    const controller = requestAbortSignal(res);
    if (controller.signal.aborted || res.writableEnded) return;
    const sendSse = (event, data) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    sendSse('thread', { ...(token && { token }), thread: visitorThread(initialThread) });

    let iterator = null;
    let finalMeta = null;
    let streamedText = '';
    const forwardEvent = evt => {
      if (!evt) return;
      if (evt.type === 'delta' && evt.text) {
        streamedText += evt.text;
        sendSse('delta', { text: evt.text });
      } else if (evt.type === 'status') {
        sendSse('status', { text: 'Checking…' });
      } else if (evt.type === 'meta') {
        finalMeta = evt;
      } else if (evt.type === 'done' && typeof evt.text === 'string') {
        streamedText = evt.text;
      }
    };

    try {
      const startedAt = Date.now();
      let retrieved = { chunks: [], citations: [] };
      const redactedHistory = history?.length ? (await sanitizeMessages(workspaceId, history, store.conversationRedaction)) : [];
      const retrievalQuery = buildRetrievalQuery(redactedHistory) || lastUserMessage;
      const activeProcedures = await store.aiProcedures.match(workspaceId, history, { agentId: agent.id });
      const instantAnswer = await approvedAnswer(workspaceId, agent, redactedHistory, lastUserMessage, activeProcedures, signedIn || history.length !== 1);
      // Runs alongside the knowledge search; the reply waits for it only if it is slower.
      const temperament = aiRuntime.scoreTemperament({ workspace: workspaceId, agent, messages: history, signal: controller.signal });
      if (!instantAnswer && retrievalQuery) {
        try {
          retrieved = await store.aiKnowledge.retrieve(workspaceId, retrievalQuery, { topK: 6, signal: controller.signal });
        } catch {
          retrieved = { chunks: [], citations: [] };
        }
      }
      if (controller.signal.aborted || res.writableEnded) return;

      const customerContext = !instantAnswer && agent.enableCustomerContext
        ? (await store.aiContext.buildContextBrief(workspaceId, {
          contactId,
          conversationId,
          handoffTeamId: agent.handoffTeamId,
          fields: agent.customerContextFields,
          guest: !signedIn,
        }))
        : '';

      iterator = aiRuntime.runTurn({
        workspace: workspaceId,
        agent,
        messages: history,
        source: 'widget',
        conversationId,
        contactId,
        customerMessageId: initialThread.messages.at(-1)?.id,
        temperament,
        verifyContact: signedIn ? () => store.events.identifyMessenger(workspaceId, messengerToken) : null,
        contextChunks: retrieved.chunks,
        citations: retrieved.citations,
        customerContext,
        voiceProfile: await store.aiDistill.getVoiceProfile(workspaceId),
        activeProcedures,
        instantAnswer,
        startedAt,
        searchHit: retrieved.searchHit,
        availableTeams: await store.inboxTeams.list(workspaceId),
        persistRun: false,
        shouldContinue: () => store.isConversationAiActive(workspaceId, conversationId),
        signal: controller.signal,
      });

      for await (const evt of iterator) {
        if (controller.signal.aborted) break;
        forwardEvent(evt);
      }
      if (controller.signal.aborted || res.writableEnded) return;
      if (!(await store.isConversationAiActive(workspaceId, conversationId))) {
        const updatedThread = await store.widgetThreadById(workspaceId, conversationId, signedIn);
        sendSse('meta', {
          runId: null,
          messageId: null,
          citations: [],
          escalated: false,
          escalationReason: null,
          abortedByHuman: true,
        });
        if (updatedThread) {
          sendSse('thread', { ...(token && { token }), thread: visitorThread(updatedThread) });
        }
        sendSse('done', { text: '', runId: null, messageId: null, escalated: false, abortedByHuman: true });
        return;
      }
      const replyBody = streamedText.trim() || agent.fallbackMessage;
      const saved = await store.recordAiReply(workspaceId, conversationId, agent.id, replyBody, {
        ...(finalMeta || {}),
        provider: finalMeta?.provider || agent.provider,
        model: finalMeta?.model || agent.model,
        source: 'widget',
      });
      await broadcast(workspaceId);
      await broadcast(workspaceId, 'ai-agent');
      const updatedThread = await store.widgetThreadById(workspaceId, conversationId, signedIn);
      sendSse('meta', {
        runId: saved.run?.id ?? null,
        messageId: saved.messageId ?? null,
        citations: finalMeta?.citations || [],
        escalated: Boolean(saved.escalated),
        escalationReason: finalMeta?.escalationReason || null,
        abortedByHuman: Boolean(saved.abortedByHuman),
      });
      if (updatedThread) {
        sendSse('thread', { ...(token && { token }), thread: visitorThread(updatedThread) });
      }
      sendSse('done', {
        text: replyBody,
        runId: saved.run?.id ?? null,
        messageId: saved.messageId ?? null,
        escalated: Boolean(saved.escalated),
        abortedByHuman: Boolean(saved.abortedByHuman),
      });
    } catch {
      if (!controller.signal.aborted) {
        // AI chats stay out of the Inbox until handed off, so a failed turn goes to the team instead of waiting unseen.
        let handedOff = false;
        try {
          handedOff = await store.handOffFailedAiTurn(workspaceId, conversationId);
        } catch (error) {
          console.error('AI handoff after a failed turn:', error);
        }
        if (handedOff) {
          await broadcast(workspaceId);
          await broadcast(workspaceId, 'ai-agent');
          const updatedThread = await store.widgetThreadById(workspaceId, conversationId, signedIn);
          if (updatedThread) sendSse('thread', { ...(token && { token }), thread: visitorThread(updatedThread) });
        }
        sendSse('error', { error: handedOff
          ? 'The AI assistant could not reply, so a teammate will pick this up.'
          : 'AI assistant could not reply right now.' });
      }
    } finally {
      if (controller.signal.aborted && iterator) await iterator.return?.().catch(() => {});
      if (!res.writableEnded) res.end();
    }
  }
  if (path === '/api/widget/ai/start' && method === 'POST') {
    const agent = await store.aiAgents.isLive(workspace.id);
    if (!agent) fail(409, 'AI Agent is not live in this workspace.');
    limit('widget-ai-start:' + limitAddress(req), 60);
    limitWindow(`widget-ai:${workspace.id}:${limitAddress(req)}`, agent.rateLimitMax, agent.rateLimitWindowSeconds * 1000);
    const data = await readJson(req, 16_000);
    const message = field(data.message, 4000, 'a message');
    let name = '';
    let email = '';
    if (data.name !== undefined && data.name !== null && (typeof data.name !== 'string' || data.name.trim())) {
      name = field(data.name, 80, 'a name');
    }
    if (data.email !== undefined && data.email !== null && (typeof data.email !== 'string' || data.email.trim())) {
      email = field(data.email, 254, 'an email address');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email address.');
    }
    if (data.new_conversation !== undefined && typeof data.new_conversation !== 'boolean') {
      fail(400, 'Choose a valid conversation option.');
    }
    const authorization = bearer(req);
    const started = await store.startAiChat(workspace.id, {
      name,
      email,
      message,
      metadata: widgetContactData(req, data),
      visitorToken: data.visitor_token,
      messengerToken: authorization.startsWith('msgid.') ? authorization : null,
      guestToken: authorization.startsWith('msgid.') ? data.guest_token : authorization,
      newConversation: data.new_conversation === true,
      campaign: contactAttribution(data.campaign),
      agent,
    });
    if (!started) fail(401, 'This Messenger identity is no longer available.');
    await knowledge.tools.linkSearch(workspace.id, started.conversationId, data.visitor_token);
    await broadcast(workspace.id);
    return await streamWidgetAiTurn({
      res,
      workspaceId: workspace.id,
      agent,
      conversationId: started.conversationId,
      contactId: started.contactId,
      signedIn: started.signedIn,
      messengerToken: authorization,
      token: started.token,
      history: started.history,
      initialThread: started.thread,
      lastUserMessage: message,
    });
  }
  if (path === '/api/widget/ai/reply' && method === 'POST') {
    limit('widget-ai-reply-ip:' + limitAddress(req), 120);
    const token = bearer(req);
    const threadId = widgetHistoryCursor(url, 'id');
    const session = await store.resolveWidgetAiSession(workspace.id, token, threadId);
    if (!(await session?.record)) fail(401, 'This chat session is no longer available.');
    const payload = await readJson(req, 16_000);
    const message = field(payload.message, 4000, 'a message');
    if (payload.anchor !== undefined && (!Number.isSafeInteger(payload.anchor) || payload.anchor < 1)) {
      fail(400, 'Open the conversation before replying.');
    }
    const agent = await store.aiAgents.isLive(workspace.id);
    if (agent && (await session.record).aiState === 'active') {
      limitWindow(`widget-ai:${workspace.id}:${limitAddress(req)}`, agent.rateLimitMax, agent.rateLimitWindowSeconds * 1000);
      limitWindow(`widget-ai-thread:${workspace.id}:${(await session.record).id}`, agent.rateLimitMax, agent.rateLimitWindowSeconds * 1000);
    } else {
      limit('reply:' + (await session.record).id, 120);
    }
    const appended = await store.appendAiCustomerMessage(workspace.id, token, message, threadId, payload.anchor, Boolean(agent));
    if (!appended) fail(401, 'This chat session is no longer available.');
    await broadcast(workspace.id);
    if (appended.handedOff || !agent) {
      return send(res, 200, { handedOff: true, thread: visitorThread(appended.thread) });
    }
    return await streamWidgetAiTurn({
      res,
      workspaceId: workspace.id,
      agent,
      conversationId: appended.conversationId,
      contactId: appended.contactId,
      signedIn: appended.signedIn,
      messengerToken: token,
      token: null,
      history: appended.history,
      initialThread: appended.thread,
      lastUserMessage: message,
    });
  }
  if (path === '/api/widget/ai/handoff' && method === 'POST') {
    limit('widget-ai-handoff:' + limitAddress(req), 60);
    const token = bearer(req);
    const threadId = widgetHistoryCursor(url, 'id');
    const payload = await readJson(req, 4_000);
    let name = '';
    let email = '';
    if (payload?.name !== undefined && payload?.name !== null && (typeof payload.name !== 'string' || payload.name.trim())) {
      name = field(payload.name, 80, 'a name');
    }
    if (payload?.email !== undefined && payload?.email !== null && (typeof payload.email !== 'string' || payload.email.trim())) {
      email = field(payload.email, 254, 'an email address');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email address.');
    }
    const reason = typeof payload?.reason === 'string' ? payload.reason.trim().slice(0, 300) : '';
    const result = await store.handoffAiChat(workspace.id, token, threadId, { name, email, reason });
    if (!result) fail(401, 'This chat session is no longer available.');
    await broadcast(workspace.id);
    await broadcast(workspace.id, 'ai-agent');
    return send(res, 200, { thread: visitorThread(result.thread) });
  }
  if (path === '/api/widget/ai/feedback' && method === 'POST') {
    limit('widget-ai-feedback:' + limitAddress(req), 120);
    const token = bearer(req);
    const threadId = widgetHistoryCursor(url, 'id');
    const payload = await readJson(req, 2_000);
    const runId = Number(payload?.runId);
    if (!Number.isSafeInteger(runId) || runId < 1) fail(400, 'Choose an AI reply.');
    const feedback = payload?.feedback === undefined ? null : payload.feedback;
    if (feedback !== null && feedback !== 'up' && feedback !== 'down') fail(400, 'Choose thumbs up or thumbs down.');
    if (payload?.resolve !== undefined && typeof payload.resolve !== 'boolean') fail(400, 'Choose whether to resolve the conversation.');
    const result = await store.feedbackAiWidget(workspace.id, token, threadId, { runId, feedback, resolve: payload?.resolve === true });
    if (!result) fail(401, 'This chat session is no longer available.');
    await broadcast(workspace.id);
    await broadcast(workspace.id, 'ai-agent');
    return send(res, 200, { run: result.run, thread: visitorThread(result.thread) });
  }
  if (path === '/api/widget/start' && method === 'POST') {
    limit(`start:${limitAddress(req)}`, 40);
    const data = await readJson(req, chatAttachmentRequestLimit);
    const name = field(data.name, 80, 'a name');
    const email = field(data.email, 254, 'an email address');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Enter a valid email address.');
    const uploads = readChatAttachments(data.uploads);
    const message = uploads.length && typeof data.message === 'string' && !data.message.trim() ? '' : field(data.message, 4000, 'a message');
    const authorization = bearer(req);
    if (data.new_conversation !== undefined && typeof data.new_conversation !== 'boolean') fail(400, 'Choose a valid conversation option.');
    const started = await store.startChat(workspace.id, {
      name, email, message, uploads, metadata: widgetContactData(req, data), visitorToken: data.visitor_token,
      messengerToken: authorization.startsWith('msgid.') ? authorization : null,
      guestToken: authorization.startsWith('msgid.') ? data.guest_token : authorization, newConversation: data.new_conversation === true,
      campaign: contactAttribution(data.campaign),
    });
    if (!started) fail(401, 'This Messenger identity is no longer available.');
    await knowledge.tools.linkSearch(workspace.id, started.conversation.id, data.visitor_token);
    await broadcast(workspace.id);
    await broadcast(workspace.id, 'sequences');
    return send(res, 201, { token: started.token, thread: visitorThread(started.conversation) });
  }
  if (path === '/api/widget/rating' && method === 'POST') {
    const token = bearer(req);
    const { score, feedback = '' } = await readJson(req);
    if (!Number.isSafeInteger(score) || score < 1 || score > 5 || typeof feedback !== 'string' || feedback.length > 1000)
      fail(400, 'Select a rating from 1 to 5.');
    const threadId = widgetHistoryCursor(url, 'id');
    const thread = await (await store.widgetSession(workspace.id, token, threadId))?.thread;
    if (!thread) fail(401, 'This chat session is no longer available.');
    limit('rating:' + thread.id, 12);
    const saved = await store.rate(token, workspace.id, score, feedback.trim(), threadId);
    if (saved === null) fail(404, 'This conversation is unavailable for rating.');
    await broadcast(workspace.id, 'reports');
    return send(res, 201, { rating: saved });
  }
  if (path === '/api/widget/verify-email' && method === 'POST') {
    const thread=widgetHistoryCursor(url,'id');
    if (!thread) fail(400, 'Open the conversation before verifying an address.');
    limit('verify-widget-email:' + limitAddress(req), 300);
    const { id, code } = await readJson(req, 1000) ?? {};
    if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id) || typeof code !== 'string' || !/^\d{6}$/.test(code))
      fail(400, 'Enter the six-digit code from your email.');
    const result=await store.verifyWidgetEmail(workspace.id,bearer(req),thread,id,code);
    if (!result?.thread) fail(404, 'This email verification is unavailable.');
    await broadcast(workspace.id);
    return send(res,200,{result:await result.result,thread:visitorThread(result.thread)});
  }
  if (path !== '/api/widget/thread' || !['GET', 'POST'].includes(method)) fail(404, 'Page not found.');
  const token = bearer(req);
  const threadId = widgetHistoryCursor(url, 'id');
  const session = await store.widgetSession(workspace.id, token, threadId, method === 'GET');
  if (!session) fail(401, 'This chat session is no longer available.');
  const { thread } = session;
  if (method === 'GET') return send(res, 200, thread ? visitorThread(thread) : null);
  if (!thread) fail(404, 'Start a conversation before replying.');
  limit(`reply:${thread.id}`, 120);
  const payload = await readJson(req, chatAttachmentRequestLimit);
  const choice = payload.choice;
  const uploads = readChatAttachments(payload.uploads);
  if (choice !== undefined && (!choice || typeof choice.id !== 'string' || !/^[a-f0-9-]{36}$/.test(choice.id)
    || !Number.isSafeInteger(choice.index) || choice.index < 0 || choice.index > 4 || uploads.length))
    fail(400, 'Choose one of the available replies.');
  const body = choice ? null : uploads.length && typeof payload.message === 'string' && !payload.message.trim()
    ? '' : field(payload.message, 4000, 'a message');
  if (payload.anchor !== undefined && (!Number.isSafeInteger(payload.anchor) || payload.anchor < 1))
    fail(400, 'Open the conversation before replying.');
  const updated = await store.replyInWidget(workspace.id, token, body, payload.anchor, choice, threadId, uploads);
  if (!updated) fail(404, 'Start a conversation before replying.');
  await broadcast(workspace.id);
  await broadcast(workspace.id, 'sequences');
  return send(res, 201, visitorThread(updated));
}

async function handleMessengerCall(req, res, url, workspace, thread, viewer, agent = false) {
  const method = req.method;
  let input;
  if (method === 'POST') {
    sameOrigin(req, url);
    input = await readJson(req, 26_000);
  } else if (method !== 'GET') fail(405, 'Choose a call action.');
  const record = await store.messengerCallScope(workspace, thread, viewer, agent);
  if (!record) fail(404, 'This conversation cannot start a Messenger call.');
  if (method === 'POST') limit(`messenger-call:${workspace}:${thread}:${agent ? viewer : 'customer'}`, 100);
  if (!agent && input?.action === 'request' && !(await store.messengerCallSettings.allowsRequest(workspace, await record.line)))
    fail(403, 'Calls are not available in this Messenger.');
  if (input?.action === 'invite_participant') {
    const teammate = input.teammate;
    if (!agent || !Number.isSafeInteger(teammate) || teammate === viewer || !(await accounts.assignable(workspace, teammate)) ||
        (record.team !== null && !(await inboxTeams.member(workspace, record.team, teammate))))
      fail(400, 'Choose another full teammate in the conversation team.');
    input.guestActor = await accounts.user(teammate);
  }
  const scope = { workspace, thread, ...record, ...(agent && { teammate: viewer }) };
  const result = await messengerCalls(scope, method, url.searchParams.get('peer'), input);
  if (['request', 'ready', 'end', 'leave', 'decline_line', 'invite_participant'].includes(input?.action)) {
    await broadcast(workspace);
    await broadcast(workspace, 'call', null, { thread });
  }
  return send(res, 200, result);
}

async function handleBrowserPhoneLine(req, res, url, slug, json) {
  const workspace = await accounts.workspaceBySlug(slug);
  if (!workspace) fail(404, 'This browser support line is unavailable.');
  await requireDeveloperPreview(req, res, url, workspace);
  const menu = await store.browserPhoneLine.menu(workspace.id);
  if (req.method === 'GET') {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (json) return send(res, 200, menu);
    return send(res, 200, await readFile(new URL('./public/browser-phone-line.html', import.meta.url)), 'text/html');
  }
  if (!json || req.method !== 'POST') fail(405, 'Choose a browser support line option.');
  sameOrigin(req, url);
  limit(`browser-line:${workspace.id}:${limitAddress(req)}`, 20);
  if (!requestWorkspace.has(req)) requestWorkspace.set(req, { workspace: workspace.id });
  const input = await readJson(req, 18_000);
  const name = field(input.name, 80, 'your name');
  const email = field(input.email, 254, 'an email address').toLowerCase();
  if (!emailPattern.test(email)) fail(400, 'Enter a valid email address.');
  const message = field(input.message, 2000, 'a brief description');
  const result = await store.startBrowserPhoneLine(workspace.id, input.option, { name, email, message });
  await broadcast(workspace.id);
  return send(res, 201, { ...result, messenger: '/chat?' + new URLSearchParams({ workspace: workspace.slug }) });
}

async function readCallAudio(req) {
  const mime = req.headers['content-type']?.split(';')[0].trim();
  if (mime !== 'audio/webm') fail(415, 'Send Opus WebM audio.');
  if (Number(req.headers['content-length']) > callAudioLimit) fail(413, 'Call recordings are limited to 12 MiB.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > callAudioLimit) {
      req.resume();
      fail(413, 'Call recordings are limited to 12 MiB.');
    }
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  verifyCallAudio(bytes, mime);
  return bytes;
}

async function readRelayVoiceNote(req) {
  const contentType = req.headers['content-type'];
  if (!/^multipart\/form-data\s*;/i.test(contentType ?? '')) fail(415, 'Send a recorded Opus WebM voice note.');
  const maxBytes = relayVoiceLimit + 128_000;
  if (Number(req.headers['content-length']) > maxBytes) fail(413, 'Voice notes are limited to 6 MiB.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      fail(413, 'Voice notes are limited to 6 MiB.');
    }
    chunks.push(chunk);
  }
  let parts;
  try { parts = await new Response(Buffer.concat(chunks, size), { headers: { 'Content-Type': contentType } }).formData(); }
  catch { fail(400, 'Send a valid voice note form.'); }
  const fields = ['audio', 'transcript', 'requestId'];
  if ([...parts.keys()].some(key => !fields.includes(key)) || fields.some(key => parts.getAll(key).length > 1))
    fail(400, 'Send one voice note and one manual transcript.');
  const clip = parts.get('audio');
  if (!(clip instanceof Blob)) fail(400, 'Record and review a voice note first.');
  if (clip.size > relayVoiceLimit) fail(413, 'Voice notes are limited to 6 MiB.');
  const transcript = parts.get('transcript') ?? '';
  if (typeof transcript !== 'string' || transcript.length > 20_000) fail(400, 'Enter a manual transcript of up to 20,000 characters.');
  const audio = Buffer.from(await clip.arrayBuffer());
  verifyCallAudio(audio, clip.type);
  return { audio, transcript: transcript.trim(), requestId: parts.get('requestId') };
}

function sendRelayVoiceAudio(res, audio) {
  if (!audio) fail(404, 'Voice note unavailable.');
  res.writeHead(200, { 'Content-Type': 'audio/webm', 'Content-Length': audio.length,
    'Content-Disposition': 'inline; filename="whatsapp-voice-note.webm"', 'Cross-Origin-Resource-Policy': 'same-origin' });
  res.end(audio);
}

async function handleSavedReplies(req, res, workspace, user, id) {
  const { method } = req;
  if (method === 'GET' && id === undefined) return send(res, 200, { replies: await savedReplies.list(workspace.id, user.id) });
  const creating = method === 'POST' && id === undefined;
  if (!creating && !(id !== undefined && ['PATCH', 'DELETE'].includes(method))) fail(405, 'This method is unavailable.');

  const data = method === 'DELETE' ? null : await readJson(req, replyRequestLimit);
  const reply = id !== undefined && (await savedReplies.read(workspace.id, id, user.id));
  if (!creating && !reply) fail(404, 'Saved reply not found.');
  if (reply && reply.ownerId === null && workspace.role !== 'owner') fail(403, 'Only a workspace owner can edit shared replies.');
  if (method === 'DELETE') {
    await savedReplies.remove(workspace.id, id);
    if (reply.ownerId === null) store.aiKnowledge.scheduleSavedRepliesSync(workspace.id);
    await broadcast(workspace.id, 'saved-replies', reply.ownerId);
    return send(res, 200, { deleted: id });
  }

  const title = field(data.title, 80, 'a title');
  const body = field(data.body, replyTextLimit, 'reply text');
  if (!['shared', 'personal'].includes(data.visibility)) fail(400, 'Choose who can use this saved reply.');
  if (data.visibility === 'shared' && workspace.role !== 'owner') fail(403, 'Only a workspace owner can create shared replies.');
  const ownerId = data.visibility === 'shared' ? null : user.id;
  const record = creating ? (await savedReplies.create(workspace.id, ownerId, title, body))
    : (await savedReplies.update(workspace.id, id, ownerId, title, body));
  if (!record) fail(409, 'A saved reply with this title already exists for that visibility.');
  if (record.ownerId === null || reply?.ownerId === null) {
    store.aiKnowledge.scheduleSavedRepliesSync(workspace.id);
  }
  await broadcast(workspace.id, 'saved-replies', reply?.ownerId === null ? null : record.ownerId);
  return send(res, creating ? 201 : 200, record);
}

async function handlePersonalSavedReplies(req, res, workspace, exporting) {
  const ownerOnly = 'Only a workspace owner can manage personal saved replies.';
  if (workspace.role !== 'owner') fail(403, ownerOnly);
  res.setHeader('Cache-Control', 'private, no-store');
  const { id, name, slug } = workspace;
  if (req.method === 'GET') {
    const replies = await savedReplies.listPersonal(id);
    if (exporting) {
      res.setHeader('Content-Disposition', 'attachment; filename="plentychat-personal-replies.json"');
      return send(res, 200, { version: 1, workspace: { id, name, slug }, replies });
    }
    const teammates = (await accounts.members(id)).map(({ id, name, username }) => ({ id, name, username }));
    return send(res, 200, { replies, teammates });
  }
  if (req.method !== 'POST' || exporting) fail(405, 'This method is unavailable.');
  const data = await readJson(req, replyRequestLimit);
  if ((await agentWorkspace(req, id))?.role !== 'owner') fail(403, ownerOnly);
  const { ownerId } = data;
  if (!Number.isSafeInteger(ownerId) || ownerId < 1 || !(await accounts.member(id, ownerId)))
    fail(400, 'Choose an active teammate from this workspace.');
  const title = field(data.title, 80, 'a title');
  const body = field(data.body, replyTextLimit, 'reply text');
  const record = await savedReplies.create(id, ownerId, title, body);
  if (!record) fail(409, 'This teammate already has a personal reply with that title.');
  await broadcast(id, 'saved-replies', ownerId);
  return send(res, 201, record);
}

function contactObject(value) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Enter valid contact details.');
  return value;
}

function contactDetails(changes, creating) {
  const details = {};
  if (creating || Object.hasOwn(changes, 'name')) details.name = field(changes.name, 80, 'a name');
  for (const [key, max, label] of [['email', 254, 'an email address'], ['phone', 64, 'a phone number'],
    ['store', 180, 'a store or company'], ['externalId', 180, 'a user ID']]) {
    if (!Object.hasOwn(changes, key)) continue;
    const value = changes[key];
    details[key] = value === null || (typeof value === 'string' && !value.trim()) ? (key === 'email' ? '' : null) : field(value, max, label);
  }
  if (details.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email)) fail(400, 'Enter a valid email address.');
  return details;
}

async function handleContacts(req, res, workspace, user, id, notes, noteId) {
  const { method } = req;
  if (method === 'GET' && id === undefined) return send(res, 200, { contacts: await contacts.list(workspace.id) });
  if (method === 'GET' && !notes) {
    const profile = await store.contactProfile(workspace.id, id);
    if (!profile) fail(404, 'Contact not found.');
    return send(res, 200, profile);
  }
  if (method === 'POST' && notes && noteId === undefined) {
    const { body } = await readJson(req);
    const profile = await contacts.addNote(workspace.id, id, user.id, field(body, 4000, 'a note'));
    if (!profile) fail(404, 'Contact not found.');
    await broadcast(workspace.id);
    return send(res, 201, { ...profile, events: await events.recent(workspace.id, id) });
  }
  if (method === 'DELETE' && noteId !== undefined) {
    const profile = await contacts.removeNote(workspace, id, noteId, user.id);
    await broadcast(workspace.id);
    return send(res, 200, { ...profile, events: await events.recent(workspace.id, id) });
  }
  const creating = method === 'POST' && id === undefined;
  if (!creating && !(method === 'PATCH' && id !== undefined && !notes)) fail(405, 'This method is unavailable.');
  const data = await readJson(req);
  const { metadata, attributes } = data;
  const details = contactDetails(contactObject(data.details), creating);
  const standard = contactObject(metadata);
  if (workspace.role === 'member') {
    const rule = await store.outboundAudiencePolicy.read(workspace.id);
    if (rule.values.length && Object.hasOwn(standard, rule.field)) fail(403, 'Only owners can update the location used by campaign audience restrictions.');
    if (rule.values.length && id !== undefined && (Object.hasOwn(details, 'email') || Object.hasOwn(details, 'externalId'))) {
      const previous = await contacts.profile(workspace.id, id);
      if (previous && !(await store.outboundAudiencePolicy.guard(workspace.id, [user.id]))(previous.metadata))
        fail(403, 'Only owners can change delivery addresses or linked user IDs for contacts eligible under the campaign rule.');
    }
  }
  const profile = await contacts.saveProfile(workspace.id, id, details, standard, contactObject(attributes));
  if (!profile) fail(404, 'Contact not found.');
  await broadcast(workspace.id);
  return send(res, creating ? 201 : 200, { ...profile, events: await events.recent(workspace.id, profile.id) });
}

async function handleContactAttributes(req, res, workspace, id) {
  const { method } = req;
  if (method === 'GET' && id === undefined) return send(res, 200, { attributes: await contacts.definitions(workspace.id) });
  if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can manage custom attributes.');
  if (method === 'POST' && id === undefined) {
    const data = await readJson(req);
    const label = field(data.label, 80, 'an attribute name');
    if (!attributeTypes.has(data.type)) fail(400, 'Choose a valid attribute type.');
    let options = [];
    if (data.type === 'select') {
      if (!Array.isArray(data.options) || data.options.length < 2 || data.options.length > 35) fail(400, 'Enter 2–35 dropdown choices.');
      options = data.options.map(option => field(option, 100, 'a dropdown choice'));
      if (new Set(options.map(option => option.toLowerCase())).size !== options.length) fail(400, 'Use a different name for each choice.');
    }
    const definition = await contacts.addDefinition(workspace.id, { label, type: data.type, options });
    await broadcast(workspace.id);
    return send(res, 201, definition);
  }
  if (method === 'PATCH' && id !== undefined) {
    const data = await readJson(req);
    const changes = {};
    if (Object.hasOwn(data, 'label')) changes.label = field(data.label, 80, 'an attribute name');
    if (Object.hasOwn(data, 'archived')) {
      if (typeof data.archived !== 'boolean') fail(400, 'Enter a valid archive state.');
      changes.archived = Number(data.archived);
    }
    const definition = await contacts.changeDefinition(workspace.id, id, changes);
    if (!definition) fail(404, 'Attribute not found.');
    await broadcast(workspace.id);
    return send(res, 200, definition);
  }
  fail(405, 'This method is unavailable.');
}

function requestAbortSignal(res) {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller;
}

async function handleAiAgent(req, res, url, workspace, user, route) {
  if (workspace.seat === 'limited') fail(403, 'Limited seats cannot access AI Agent settings.');
  const workspaceId = workspace.id;
  const method = req.method;
  // Owners run their own AI Agent without rate limits; teammates keep them.
  const limitTeammate = (key, max) => { if (workspace.role !== 'owner') limit(key, max); };
  if (route === '/ai-agent/analytics' && method === 'GET') {
    const days = Number(url.searchParams.get('days') || 30);
    return send(res, 200, await store.aiAgents.analytics(workspace, days));
  }
  if (route === '/ai-agent/activity' && method === 'GET') {
    return send(res, 200, await store.aiActivity.list(workspace, parseActivityFilters(url.searchParams)));
  }
  if (route === '/ai-agent/activity/export' && method === 'GET') {
    limitTeammate(`ai-activity-export:${workspaceId}:${user.id}`, 10);
    return send(res, 200, await store.aiActivity.exportConversations(workspace, parseActivityFilters(url.searchParams)));
  }
  const activityRoute = /^\/ai-agent\/activity\/(\d+)$/.exec(route);
  if (activityRoute && method === 'GET') {
    const conversation = await store.aiActivity.conversation(workspace, Number(activityRoute[1]));
    if (!conversation) fail(404, 'This conversation has no AI replies.');
    return send(res, 200, conversation);
  }
  if (route === '/ai-agent/revise' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can revise AI answers.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 60);
    await limitFreeAi(workspaceId, 'sources');
    const body = await readJson(req, 64_000);
    const input = {
      title: typeof body?.title === 'string' ? body.title : undefined,
      question: field(body?.question, 4000, 'the customer question'),
      answer: field(body?.answer, 20_000, 'the expected response'),
    };
    // A revision of an AI reply is linked to it: revising that reply again, or a Q&A it matched, updates the entry.
    const runId = body?.runId === undefined || body.runId === null ? null : Number(body.runId);
    const qaId = body?.qaId === undefined || body.qaId === null ? null : Number(body.qaId);
    if (runId !== null && (!Number.isSafeInteger(runId) || runId < 1)) fail(400, 'Choose an AI reply to revise.');
    if (qaId !== null && (!Number.isSafeInteger(qaId) || qaId < 1)) fail(400, 'Choose a Q&A entry to update.');
    const run = runId === null ? null : (await store.aiActivity.runForRevision(workspace, runId));
    if (runId !== null && !run) fail(404, 'This AI reply is no longer available.');
    const existing = qaId !== null ? (await store.aiActivity.qaEntry(workspace, qaId)) : run?.revision;
    if (qaId !== null && !existing) fail(404, 'Q&A entry not found.');
    const controller = requestAbortSignal(res);
    const saved = existing
      ? { entry: await store.aiKnowledge.saveQaEntry(workspace, user.id, existing.id, input, { signal: controller.signal }), updated: true }
      : { ...await store.aiKnowledge.createQaSource(workspace, user.id, input, {
        signal: controller.signal, ...(run && { externalKey: revisionKey(run.id) }),
      }), updated: false };
    await store.workspaceSecurity.audit(workspaceId, user.id, 'Revised AI answer', (input.title || input.question).slice(0, 80),
      saved.updated ? 'Updated AI Q&A knowledge' : 'Saved to AI Q&A knowledge');
    await broadcast(workspaceId, 'ai-agent');
    return send(res, saved.updated ? 200 : 201, saved);
  }
  if (route === '/ai-agent/action-import-key' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only owners can prepare an action import.');
    limit('action-import-key:' + workspaceId + ':' + user.id, 5);
    if (!aiConfig.secretKey) fail(503, 'Configure encrypted action storage first.');
    return send(res, 200, { publicKey: await issueActionImportKey(workspaceId, user.id) });
  }
  if (route === '/ai-agent/import-chatbase' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can import Chatbase bots.');
    limitTeammate(`ai-import:${workspaceId}:${user.id}`, 10);
    await limitFreeAi(workspaceId, 'sources');
    const bundle = await readJson(req, 2_000_000);
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
      fail(400, 'Provide a valid Chatbase JSON export object.');
    }
    const credentials = openActionCredentials(workspaceId, user.id, bundle);
    const controller = requestAbortSignal(res);
    const current = await store.aiAgents.getAgent(workspaceId);
    const warnings = [];
    let settingsUpdated = false;
    const imported = { settingsUpdated: false, qaAdded: 0, textsAdded: 0, actionsAdded: 0, urlsCrawled: 0 };

    const rawName = bundle.name ?? bundle.chatbotName;
    const rawPrompt = bundle.systemPrompt ?? bundle.basePrompt ?? bundle.prompt;
    const rawGuardrails = bundle.guardrails;
    const rawInstructions = bundle.generalInstructions ?? bundle.general_instructions ?? bundle.instructions;
    const rawWelcome = bundle.welcomeMessage ?? (Array.isArray(bundle.initialMessages) ? bundle.initialMessages[0] : undefined);
    const rawStarters = bundle.starterQuestions ?? bundle.suggestedMessages;

    // A Chatbase model, provider or temperature is ignored: every agent shares one model setup.
    if ([rawName, rawPrompt, rawInstructions, rawGuardrails, rawWelcome, rawStarters].some(v => v !== undefined)) {
      const starters = Array.isArray(rawStarters)
        ? rawStarters.map(item => String(item || '').trim().slice(0, 120)).filter(Boolean).slice(0, 5)
        : current.starterQuestions;
      try {
        await store.aiAgents.saveAgent(workspace, user.id, {
          ...current,
          name: typeof rawName === 'string' && rawName.trim() ? rawName.trim().slice(0, 80) : current.name,
          systemPrompt: typeof rawPrompt === 'string' ? rawPrompt.trim().slice(0, 8000) : current.systemPrompt,
          generalInstructions: rawInstructions ?? current.generalInstructions,
          guardrails: rawGuardrails ?? current.guardrails,
          welcomeMessage: typeof rawWelcome === 'string' && rawWelcome.trim() ? rawWelcome.trim().slice(0, 500) : current.welcomeMessage,
          starterQuestions: starters,
        });
        settingsUpdated = true;
      } catch (err) {
        warnings.push(`Settings skipped: ${err.message}`);
      }
    }
    imported.settingsUpdated = settingsUpdated;

    const qaList = Array.isArray(bundle.qaPairs) ? bundle.qaPairs : Array.isArray(bundle.qa) ? bundle.qa : [];
    for (const pair of qaList.slice(0, 100)) {
      if (controller.signal.aborted) return;
      const q = typeof pair?.question === 'string' ? pair.question.trim() : '';
      const a = typeof pair?.answer === 'string' ? pair.answer.trim() : '';
      if (!q || !a) continue;
      try {
        await store.aiKnowledge.createQaSource(workspace, user.id, { question: q.slice(0, 500), answer: a.slice(0, 20_000) }, { signal: controller.signal });
        imported.qaAdded++;
      } catch (err) {
        if (controller.signal.aborted || err.name === 'AbortError') return;
        warnings.push(`Q&A skipped (${q.slice(0, 40)}): ${err.message}`);
      }
    }

    const textList = Array.isArray(bundle.texts) ? bundle.texts : Array.isArray(bundle.textSources) ? bundle.textSources : [];
    for (let i = 0; i < Math.min(20, textList.length); i++) {
      if (controller.signal.aborted) return;
      const item = textList[i];
      const title = typeof item === 'string' ? `Imported text ${i + 1}` : String(item?.title || `Imported text ${i + 1}`).trim().slice(0, 180);
      const content = typeof item === 'string' ? item.trim() : String(item?.content || '').trim();
      if (!content) continue;
      try {
        await store.aiKnowledge.createTextSource(workspace, user.id, { title, content: content.slice(0, 200_000) }, { signal: controller.signal });
        imported.textsAdded++;
      } catch (err) {
        if (controller.signal.aborted || err.name === 'AbortError') return;
        warnings.push(`Text skipped (${title}): ${err.message}`);
      }
    }

    if (controller.signal.aborted) return;
    const actions = await importActionBundle(store, workspace, user.id, bundle, credentials);
    imported.actionsAdded = actions.actionsAdded;
    imported.proceduresAdded = actions.proceduresAdded;
    warnings.push(...actions.warnings);

    const urlList = Array.isArray(bundle.urls) ? bundle.urls.filter(u => typeof u === 'string' && u.trim()) : [];
    if (urlList.length) {
      if (bundle.crawlUrls === true) {
        for (const siteUrl of urlList.slice(0, 5)) {
          if (controller.signal.aborted) return;
          try {
            await store.aiKnowledge.createWebSource(workspace, user.id, { mode: 'website', url: siteUrl.trim(), maxPages: 10, maxDepth: 1 }, { signal: controller.signal });
            imported.urlsCrawled++;
          } catch (err) {
            if (controller.signal.aborted || err.name === 'AbortError') return;
            warnings.push(`URL crawl skipped (${siteUrl}): ${err.message}`);
          }
        }
      } else {
        warnings.push(`${urlList.length} URL(s) listed in export; add or enable crawlUrls to fetch live web pages.`);
      }
    }
    if (controller.signal.aborted) return;

    await store.workspaceSecurity.audit(workspaceId, user.id, 'Imported Chatbase configuration', `${imported.qaAdded} Q&A, ${imported.textsAdded} texts, ${imported.actionsAdded} actions`, '');
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, { imported, warnings, agent: publicAgent(await store.aiAgents.getAgent(workspaceId)) });
  }
  if (route === '/ai-agent/saved-keys' && method === 'DELETE') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can remove saved AI keys.');
    const removed = await store.aiAgents.removeSavedKeys(workspace, user.id);
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, { removed });
  }
  if (route === '/ai-agent') {
    if (method === 'GET') return send(res, 200, { ...await store.aiAgents.summary(workspace), ...(store.selfHostedPro && { selfHosted: true }) });
    if (method === 'PUT') {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can update AI Agent settings.');
      const previous = await store.aiAgents.getAgent(workspaceId);
      const saved = await store.aiAgents.saveAgent(workspace, user.id, await readJson(req, 1_000_000));
      if (previous.includeHelpCenter && !saved.includeHelpCenter) {
        await store.aiKnowledge.syncHelpCenter(workspace);
      } else if (previous.includeHelpCenter !== saved.includeHelpCenter || previous.helpCenterId !== saved.helpCenterId) {
        store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
      }
      if (previous.includeSavedReplies && !saved.includeSavedReplies) {
        await store.aiKnowledge.syncSavedReplies(workspace);
      } else if (previous.includeSavedReplies !== saved.includeSavedReplies) {
        store.aiKnowledge.scheduleSavedRepliesSync(workspaceId);
      }
      if (previous.includeInternalArticles && !saved.includeInternalArticles) {
        await store.aiKnowledge.syncInternalArticles(workspace);
      } else if (previous.includeInternalArticles !== saved.includeInternalArticles) {
        store.aiKnowledge.scheduleInternalArticlesSync(workspaceId);
      }
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { agent: publicAgent(saved) });
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/ai-agent/actions') {
    if (method === 'GET') return send(res, 200, await store.aiActions.listActions(workspace));
    if (method === 'POST') {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI actions.');
      const action = await store.aiActions.createAction(workspace, user.id, await readJson(req, 64_000));
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 201, { action });
    }
    fail(405, 'This method is unavailable.');
  }
  const actionItemRoute = /^\/ai-agent\/actions\/(\d+)(?:\/(test))?$/.exec(route);
  if (actionItemRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI actions.');
    const actionId = Number(actionItemRoute[1]);
    if (!Number.isSafeInteger(actionId) || actionId < 1) fail(404, 'AI action not found.');
    if (actionItemRoute[2] === 'test' && method === 'POST') {
      limitTeammate(`ai-action-test:${workspaceId}:${user.id}`, 30);
      const body = await readJson(req, 32_000);
      const controller = requestAbortSignal(res);
      const result = await store.aiActions.testAction(workspace, actionId, body?.arguments || {}, { signal: controller.signal, preview: body?.preview === true });
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, result);
    }
    if (!actionItemRoute[2] && method === 'PUT') {
      const action = await store.aiActions.updateAction(workspace, user.id, actionId, await readJson(req, 64_000));
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { action });
    }
    if (!actionItemRoute[2] && method === 'DELETE') {
      const deleted = await store.aiActions.deleteAction(workspace, user.id, actionId);
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, deleted);
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/ai-agent/sources' && method === 'GET') {
    return send(res, 200, await store.aiKnowledge.listSources(workspace));
  }
  if (route === '/ai-agent/sources/text' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 60);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const saved = await store.aiKnowledge.createTextSource(workspace, user.id, await readJson(req, 850_000), { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 201, { source: saved });
  }
  if (route === '/ai-agent/sources/qa' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 60);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const saved = await store.aiKnowledge.createQaSource(workspace, user.id, await readJson(req, 64_000), { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 201, saved);
  }
  const qaDocRoute = /^\/ai-agent\/sources\/qa\/(\d+)$/.exec(route);
  if (qaDocRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    const docId = Number(qaDocRoute[1]);
    if (!Number.isSafeInteger(docId) || docId < 1) fail(404, 'Q&A entry not found.');
    if (method === 'PATCH') {
      const controller = requestAbortSignal(res);
      const input = await readJson(req, 64_000);
      const toggleOnly = input?.instantReply !== undefined && input.question === undefined && input.answer === undefined;
      if (!toggleOnly) await limitFreeAi(workspaceId, 'sources');
      const entry = toggleOnly
        ? (await store.aiKnowledge.setInstantReply(workspace, user.id, docId, input))
        : await store.aiKnowledge.saveQaEntry(workspace, user.id, docId, input, { signal: controller.signal });
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { entry });
    }
    if (method === 'DELETE') {
      const deleted = await store.aiKnowledge.deleteQaEntry(workspace, user.id, docId);
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, deleted);
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/ai-agent/sources/file' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 30);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const saved = await store.aiKnowledge.createFileSource(workspace, user.id, await readJson(req, 7_500_000), { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 201, { source: saved });
  }
  if (route === '/ai-agent/sources/website' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-crawl:${workspaceId}:${user.id}`, 15);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const saved = await store.aiKnowledge.createWebSource(workspace, user.id, await readJson(req, 16_000), { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 201, { source: saved });
  }
  if (route === '/ai-agent/sources/help-center/sync' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 30);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const result = await store.aiKnowledge.syncHelpCenter(workspace, user.id, { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  if (route === '/ai-agent/sources/saved-replies/sync' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 30);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const result = await store.aiKnowledge.syncSavedReplies(workspace, user.id, { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  if (route === '/ai-agent/sources/internal-articles/sync' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-source:${workspaceId}:${user.id}`, 30);
    await limitFreeAi(workspaceId, 'sources');
    const controller = requestAbortSignal(res);
    const result = await store.aiKnowledge.syncInternalArticles(workspace, user.id, { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  if (route === '/ai-agent/sources/retrain' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    limitTeammate(`ai-retrain:${workspaceId}:${user.id}`, 10);
    await limitFreeAi(workspaceId, 'retrain');
    const controller = requestAbortSignal(res);
    const result = await store.aiKnowledge.retrainAll(workspace, user.id, { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  const sourceItemRoute = /^\/ai-agent\/sources\/(\d+)(?:\/(sync))?$/.exec(route);
  if (sourceItemRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI knowledge sources.');
    const sourceId = Number(sourceItemRoute[1]);
    if (!Number.isSafeInteger(sourceId) || sourceId < 1) fail(404, 'Knowledge source not found.');
    if (sourceItemRoute[2] === 'sync' && method === 'POST') {
      limitTeammate(`ai-crawl:${workspaceId}:${user.id}`, 15);
      await limitFreeAi(workspaceId, 'sources');
      const controller = requestAbortSignal(res);
      const source = await store.aiKnowledge.syncWebSource(workspace, user.id, sourceId, { signal: controller.signal });
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { source });
    }
    if (!sourceItemRoute[2] && method === 'PATCH') {
      const body = await readJson(req, 2_000);
      const source = body?.priority !== undefined
        ? (await store.aiKnowledge.setSourcePriority(workspace, user.id, sourceId, body.priority))
        : (await store.aiKnowledge.toggleSource(workspace, user.id, sourceId, body?.enabled));
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { source });
    }
    if (!sourceItemRoute[2] && method === 'DELETE') {
      const deleted = await store.aiKnowledge.deleteSource(workspace, user.id, sourceId);
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, deleted);
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/ai-agent/distill' && method === 'GET') {
    return send(res, 200, await store.aiDistill.summary(workspace));
  }
  if (route === '/ai-agent/distill/run' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can distill conversations into AI knowledge.');
    limitTeammate(`ai-distill:${workspaceId}:${user.id}`, 10);
    await limitFreeAi(workspaceId, 'distill');
    const controller = requestAbortSignal(res);
    const body = await readJson(req, 4_000).catch(() => ({}));
    const result = await store.aiDistill.runDistillation(workspace, user.id, {
      maxConversations: body?.maxConversations,
      signal: controller.signal,
    });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  const distillCandRoute = /^\/ai-agent\/distill\/candidates\/(\d+)\/(approve|reject)$/.exec(route);
  if (distillCandRoute && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can review distilled AI knowledge.');
    const candId = Number(distillCandRoute[1]);
    if (!Number.isSafeInteger(candId) || candId < 1) fail(404, 'Distillation candidate not found.');
    const controller = requestAbortSignal(res);
    if (distillCandRoute[2] === 'approve') {
      const body = await readJson(req, 16_000).catch(() => ({}));
      const result = await store.aiDistill.approveCandidate(workspace, user.id, candId, body, { signal: controller.signal });
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, result);
    }
    const result = await store.aiDistill.rejectCandidate(workspace, user.id, candId, { signal: controller.signal });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  if (route === '/ai-agent/voice') {
    if (method === 'GET') return send(res, 200, { voiceProfile: await store.aiDistill.getVoiceProfile(workspace) });
    if (method === 'PUT') {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can update the AI brand voice profile.');
      const saved = await store.aiDistill.saveVoiceProfile(workspace, user.id, await readJson(req, 16_000));
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { voiceProfile: saved });
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/ai-agent/procedures') {
    if (method === 'GET') return send(res, 200, await store.aiProcedures.list(workspace));
    if (method === 'POST') {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can create AI procedures.');
      limitTeammate(`ai-proc:${workspaceId}:${user.id}`, 40);
      const procedure = await store.aiProcedures.create(workspace, user.id, await readJson(req, 16_000));
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 201, { procedure });
    }
    fail(405, 'This method is unavailable.');
  }
  const procItemRoute = /^\/ai-agent\/procedures\/(\d+)$/.exec(route);
  if (procItemRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage AI procedures.');
    const procId = Number(procItemRoute[1]);
    if (!Number.isSafeInteger(procId) || procId < 1) fail(404, 'AI procedure not found.');
    if (method === 'PUT') {
      const procedure = await store.aiProcedures.update(workspace, user.id, procId, await readJson(req, 16_000));
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, { procedure });
    }
    if (method === 'DELETE') {
      const deleted = await store.aiProcedures.remove(workspace, user.id, procId);
      await broadcast(workspaceId, 'ai-agent');
      return send(res, 200, deleted);
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/ai-agent/evals' && method === 'GET') {
    return send(res, 200, await store.aiEval.listEvals(workspace));
  }
  if (route === '/ai-agent/evals/run' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can run AI shadow evaluations.');
    limitTeammate(`ai-eval:${workspaceId}:${user.id}`, 10);
    await limitFreeAi(workspaceId, 'eval');
    const controller = requestAbortSignal(res);
    const body = await readJson(req, 32_000).catch(() => ({}));
    const result = await store.aiEval.runShadowEval(workspace, user.id, {
      aiRuntime,
      maxCases: body?.maxCases,
      cases: body?.cases,
      signal: controller.signal,
    });
    await broadcast(workspaceId, 'ai-agent');
    return send(res, 200, result);
  }
  const evalItemRoute = /^\/ai-agent\/evals\/(\d+)$/.exec(route);
  if (evalItemRoute && method === 'GET') {
    const evalId = Number(evalItemRoute[1]);
    if (!Number.isSafeInteger(evalId) || evalId < 1) fail(404, 'Evaluation run not found.');
    return send(res, 200, await store.aiEval.getEval(workspace, evalId));
  }
  if (route === '/ai-agent/gaps' && method === 'GET') {
    return send(res, 200, await store.aiEval.mineKnowledgeGaps(workspace));
  }
  if (route === '/ai-agent/test-customers' && method === 'GET') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can test the AI Agent as a customer.');
    res.setHeader('Cache-Control', 'private, no-store');
    return send(res, 200, { customers: await store.contacts.signedInMatches(workspaceId, url.searchParams.get('q')) });
  }
  if (route === '/ai-agent/test-questions' && method === 'GET') {
    return send(res, 200, { questions: await store.aiTestQuestions(workspace) });
  }
  const testAnswer = route === '/ai-agent/test-answer';
  if ((testAnswer || route === '/ai-agent/playground') && method === 'POST') {
    limitTeammate(`ai-playground:${workspaceId}:${user.id}`, 600);
    const body = await readJson(req, testAnswer ? 1_000_000 : 2_500_000);
    const messages = testAnswer
      ? [{ role: 'user', content: field(body?.question, 1000, 'a test question') }]
      : body?.messages;
    const sanitizedMessages = await sanitizeMessages(workspaceId, messages, store.conversationRedaction);
    const rawOverrides = body?.overrides;
    if (workspace.role !== 'owner' && rawOverrides && typeof rawOverrides === 'object' && Object.keys(rawOverrides).length > 0) {
      fail(403, 'Only workspace owners can test unsaved AI Agent overrides.');
    }
    const overrides = workspace.role === 'owner' ? rawOverrides : undefined;
    const agent = await store.aiAgents.getAgent(workspaceId);
    if (testAnswer && body.revision !== agent.revision) fail(412, 'Agent settings changed. Refresh the AI Agent before testing again.');
    let previewContactId = null;
    let previewUserId = null;
    if (!testAnswer && body?.contactId !== undefined && body?.contactId !== null) {
      const cid = Number(body.contactId);
      const profile = Number.isSafeInteger(cid) && cid > 0 ? (await store.contacts.profile(workspaceId, cid)) : null;
      if (!profile) fail(404, 'Contact not found.');
      previewContactId = cid;
      // Owners can preview account actions as a signed-in customer. Lookups run; changes stop at their review.
      if (workspace.role === 'owner' && profile.externalId) previewUserId = profile.externalId;
    }
    // Counted once the request is valid, so a rejected test doesn't use up a Free workspace's allowance.
    await limitFreeAi(workspaceId, 'test');
    const controller = requestAbortSignal(res);
    const startedAt = Date.now();
    const activeProcedures = await store.aiProcedures.match(workspaceId, sanitizedMessages, { agentId: agent.id });
    const instantAnswer = await approvedAnswer(workspaceId, agent, sanitizedMessages, messages[0]?.content,
      activeProcedures, previewContactId || messages.length !== 1, overrides);
    const retrievalQuery = buildRetrievalQuery(sanitizedMessages);
    const temperament = testAnswer ? null
      : aiRuntime.scoreTemperament({ workspace, agent, messages: sanitizedMessages, overrides, signal: controller.signal });
    const retrieved = !instantAnswer && retrievalQuery
      ? await store.aiKnowledge.retrieve(workspace, retrievalQuery, { topK: 6, signal: controller.signal })
      : { chunks: [], citations: [] };
    if (controller.signal.aborted || res.writableEnded) return;
    async function checkTestSources() {
      if (!(await store.aiKnowledge.testSourcesCurrent(agent, retrieved.chunks))) {
        fail(409, 'Knowledge changed during this test. Sync your sources and try again.');
      }
    }
    if (testAnswer) await checkTestSources();
    const customerContext = !instantAnswer && agent.enableCustomerContext
      ? (await store.aiContext.buildContextBrief(workspaceId, {
        contactId: previewContactId,
        conversationId: null,
        handoffTeamId: agent.handoffTeamId,
        fields: agent.customerContextFields,
      }))
      : '';
    const sendSse = (event, data) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const iterator = aiRuntime.runTurn({
      workspace,
      agent,
      messages: sanitizedMessages,
      overrides,
      source: 'playground',
      tools: testAnswer ? [] : null,
      contactId: previewContactId,
      previewUserId,
      contextChunks: retrieved.chunks,
      citations: retrieved.citations,
      customerContext,
      voiceProfile: await store.aiDistill.getVoiceProfile(workspaceId),
      activeProcedures,
      instantAnswer,
      startedAt,
      searchHit: retrieved.searchHit,
      temperament,
      availableTeams: await store.inboxTeams.list(workspaceId),
      signal: controller.signal,
    });
    if (testAnswer) {
      // Each question runs alone, with Messenger instructions and no live conversation or actions.
      let answer = '';
      let meta;
      for await (const event of iterator) {
        if (event.type === 'meta') meta = event;
        if (event.type === 'done') answer = event.text.trim();
      }
      if (controller.signal.aborted || res.writableEnded) return;
      if (!answer || !meta) fail(502, 'The AI provider returned an empty answer.');
      await checkTestSources();
      const sources = instantAnswer
        ? [{ title: instantAnswer.title, content: instantAnswer.answer }]
        : retrieved.chunks.filter(chunk => chunk.visibility === 'public');
      return send(res, 200, {
        answer: await store.conversationRedaction.text(workspaceId, answer),
        sources: sources.map(({ title, url, content }) => ({
          title, url, excerpt: content.length > 800 ? content.slice(0, 800) + '…' : content,
        })),
      });
    }
    let first;
    try {
      first = await iterator.next();
    } catch (error) {
      await iterator.return?.().catch(() => {});
      if (controller.signal.aborted || res.writableEnded) return;
      throw error;
    }
    if (controller.signal.aborted || res.writableEnded) {
      await iterator.return?.().catch(() => {});
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    // The Desk isn't told which provider and model answered.
    const deskEvent = event => {
      if (event.type !== 'meta') return event;
      const { provider, model, groundingMode, ...visible } = event;
      return visible;
    };
    try {
      if (!first.done) {
        sendSse(first.value.type, deskEvent(first.value));
        for await (const event of iterator) {
          if (controller.signal.aborted) break;
          sendSse(event.type, deskEvent(event));
        }
      }
    } catch (error) {
      if (!controller.signal.aborted && !res.writableEnded) {
        sendSse('error', { error: error.status ? error.message : 'AI Playground request failed.' });
      }
    } finally {
      if (controller.signal.aborted) await iterator.return?.().catch(() => {});
      if (!res.writableEnded) res.end();
    }
    return;
  }
  fail(404, 'AI Agent endpoint not found.');
}

async function handleKnowledge(req, res, url, workspace, user, route) {
  const workspaceId = workspace.id;
  const method = req.method;
  const access = await knowledge.access(workspace, user.id);
  const sourceRoute = /^\/knowledge\/sources(?:\/(\d+))?$/.exec(route);
  if (sourceRoute) {
    const sourceId = sourceRoute[1] === undefined ? undefined : Number(sourceRoute[1]);
    if (access !== 'publish') fail(403, 'Only teammates with Knowledge publishing access can manage source imports.');
    if (method === 'GET' && sourceId === undefined) return send(res, 200, {
      sources: await knowledge.sources.list(workspaceId), approved: knowledgeSnapshots.forWorkspace(workspace.slug),
    });
    if ((method === 'POST' && sourceId === undefined) || (method === 'PATCH' && sourceId !== undefined)) {
      limit('knowledge-source:' + workspaceId + ':' + user.id, 30);
      const input = await readJson(req, 3_000_000);
      const existing = sourceId === undefined ? null : (await knowledge.sources.read(workspaceId, sourceId));
      if (existing && existing.revision !== input?.revision) fail(412, 'This source changed. Reopen it and try again.');
      const snapshotKey = existing ? existing.snapshotKey : input?.snapshotKey ?? null;
      const format = existing?.format ?? (['zendesk', 'zendesk-managed'].includes(input?.mode) ? 'zendesk' : 'wiki');
      const source = snapshotKey === null ? input : { ...input, exported: await knowledgeSnapshots.read(workspace.slug, snapshotKey, format) };
      const saved = await knowledge.sources.save(workspaceId, user.id, sourceId, source, snapshotKey);
      await broadcast(workspaceId, 'knowledge');
      store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
      store.aiKnowledge.scheduleInternalArticlesSync(workspaceId);
      return send(res, sourceId === undefined ? 201 : 200, saved);
    }
    fail(405, 'This method is unavailable.');
  }
  const dynamicRoute = /^\/knowledge\/dynamic-content(?:\/([a-z0-9-]{1,60}))?$/.exec(route);
  if (dynamicRoute) {
    const key = dynamicRoute[1];
    if (method === 'GET' && !key) return send(res, 200, { values: await knowledge.tools.list(workspaceId) });
    if ((method === 'POST' && !key) || (method === 'PATCH' && key)) {
      if (access !== 'publish')
        fail(403, 'Only teammates with Knowledge publishing access can manage dynamic content.');
      const saved = await knowledge.tools.save(workspaceId, key, await readJson(req, 36_000));
      await broadcast(workspaceId, 'knowledge');
      store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
      store.aiKnowledge.scheduleInternalArticlesSync(workspaceId);
      return send(res, key ? 200 : 201, saved);
    }
    fail(405, 'This method is unavailable.');
  }
  if (route === '/knowledge/access') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can configure Knowledge access.');
    if (method === 'GET') return send(res, 200, await knowledge.listAccess(workspaceId));
    if (method === 'PATCH') {
      const saved = await knowledge.saveAccess(workspaceId, await readJson(req));
      await broadcast(workspaceId, 'knowledge');
      return send(res, 200, saved);
    }
    fail(405, 'This method is unavailable.');
  }
  if (method !== 'GET' && access === 'view') fail(403, 'You have view-only access to Knowledge.');
  const imageRoute = /^\/knowledge\/articles\/(\d+)\/images$/.exec(route);
  if (imageRoute && method === 'POST') {
    const id = Number(imageRoute[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Article not found.');
    limit('knowledge-image:' + workspaceId + ':' + user.id, 60);
    return send(res, 201, await knowledge.addImage(workspaceId, id, await readJson(req, 2_670_000)));
  }
  if (route === '/knowledge' && method === 'GET') {
    const catalog = await knowledge.catalog(workspaceId);
    if (workspace.role === 'owner' && workspace.environment !== 'developer') {
      const connected = new Map(((await customDomains?.list(workspaceId)) ?? []).map(({ centerId, ...domain }) => [centerId, domain]));
      catalog.centers = catalog.centers.map(center => ({ ...center, customHostname: helpDomains.approved(workspace.slug, center.slug),
        ...(customDomains && { customDomain: connected.get(center.id) ?? null }) }));
      if (customDomains) catalog.customDomains = { target: customDomains.target };
    }
    return send(res, 200, { ...catalog, access });
  }
  if (route === '/knowledge/search' && method === 'GET') {
    const { searchParams } = url;
    const filterId = name => searchParams.get(name) ? Number(searchParams.get(name)) : null;
    return send(res, 200, await knowledge.search(workspaceId, searchParams.get('q') || '', {
      language: searchParams.get('language') || null, authorId: filterId('author'), centerId: filterId('center'), tagId: filterId('tag'),
    }));
  }
  if (route === '/knowledge/share' && method === 'GET')
    return send(res, 200, { articles: await knowledge.share(workspace, url.searchParams.get('q') || '') });
  if (route === '/knowledge/articles/move-folder' && method === 'POST') {
    const result = await knowledge.moveToFolder(workspaceId, user.id, await readJson(req));
    await broadcast(workspaceId, 'knowledge');
    return send(res, 200, result);
  }
  if (route === '/knowledge/collections/move-article' && method === 'POST') {
    if (access !== 'publish') fail(403, 'Only Knowledge publishers can change public collection placement.');
    const result = await knowledge.moveCollectionArticle(workspaceId, user.id, await readJson(req));
    await broadcast(workspaceId, 'knowledge');
    store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
    return send(res, 200, result);
  }
  const redirectRoute = /^\/knowledge\/centers\/(\d+)\/redirects(?:\/(\d+))?$/.exec(route);
  if (redirectRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can configure Help Center redirects.');
    const centerId = Number(redirectRoute[1]);
    const id = redirectRoute[2] === undefined ? undefined : Number(redirectRoute[2]);
    if (!Number.isSafeInteger(centerId) || centerId < 1 || (id !== undefined && (!Number.isSafeInteger(id) || id < 1)))
      fail(404, 'Redirect not found.');
    if (method === 'GET' && id === undefined) return send(res, 200, await knowledge.redirectSettings(workspace, centerId));
    if (method === 'DELETE' && id !== undefined) return send(res, 200, await knowledge.removeRedirect(workspace, centerId, id));
    if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined))
      return send(res, id === undefined ? 201 : 200, await knowledge.saveRedirect(workspace, centerId, id, await readJson(req), appOrigin || url.origin,
        aliasOrigins));
    fail(405, 'This method is unavailable.');
  }
  const domainRoute = /^\/knowledge\/centers\/(\d+)\/domain(\/retry)?$/.exec(route);
  if (domainRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can connect Help Center domains.');
    if (!customDomains || workspace.environment === 'developer') fail(404, 'Custom domains aren’t available in this workspace.');
    const centerId = Number(domainRoute[1]);
    if (!Number.isSafeInteger(centerId) || centerId < 1) fail(404, 'Help Center not found.');
    if (method === 'GET' && !domainRoute[2]) {
      const force = url.searchParams.get('check') === '1';
      if (force) limit('help-domain-check:' + workspaceId, 120);
      return send(res, 200, { domain: await customDomains.refresh(workspaceId, centerId, { force }) });
    }
    limit('help-domain:' + workspaceId, 30);
    let domain;
    if (domainRoute[2] && method === 'POST') domain = await customDomains.retry(workspaceId, centerId);
    else if (!domainRoute[2] && method === 'PUT') domain = await customDomains.connect(workspaceId, user.id, centerId, (await readJson(req))?.hostname);
    else if (!domainRoute[2] && method === 'DELETE') domain = await customDomains.remove(workspaceId, user.id, centerId);
    else fail(405, 'This method is unavailable.');
    await broadcast(workspaceId, 'knowledge');
    return send(res, method === 'PUT' ? 201 : 200, { domain });
  }
  const match = /^\/knowledge\/(articles|groups|centers|stats)(?:\/(\d+))?$/.exec(route);
  if (!match) fail(404, 'Knowledge page not found.');
  const [, resource, rawId] = match;
  const id = rawId === undefined ? undefined : Number(rawId);
  if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Knowledge item not found.');
  if (method === 'GET') {
    if (resource === 'stats') return send(res, 200, await knowledge.stats(workspaceId, id ?? null));
    if (resource === 'articles' && id !== undefined) return send(res, 200, await knowledge.article(workspaceId, id));
  }
  if (resource === 'centers' && workspace.role !== 'owner') fail(403, 'Only workspace owners can configure Help Centers.');
  if (resource === 'groups' && method !== 'GET' && access !== 'publish')
    fail(403, 'Only Knowledge publishers can manage folders and collections.');
  if (method === 'DELETE' && resource === 'groups' && id !== undefined) {
    const result = await knowledge.removeGroup(workspaceId, id);
    await broadcast(workspaceId, 'knowledge');
    store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
    return send(res, 200, result);
  }
  if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined)) {
    const input = await readJson(req, resource === 'centers' ? 2_690_000 : 132_000);
    if (resource === 'articles' && access === 'edit') {
      if (Object.hasOwn(input, 'audience')) {
        const article = id === undefined ? null : (await knowledge.article(workspaceId, id));
        if (input.audience !== (article?.audience ?? 'everyone')) fail(403, 'Only Knowledge publishers can restrict an article audience.');
      }
      if (!['save', 'restore_revision'].includes(input.action ?? 'save'))
        fail(403, 'Only Knowledge publishers can publish or remove live articles.');
      if (id !== undefined && input.placements !== undefined) {
        const article = await knowledge.article(workspaceId, id);
        if (article.translations.some(translation => translation.publishedAt)) {
          const existing = new Map((await article.placements).map(placement => [placement.centerId, placement]));
          if (!Array.isArray(input.placements) || input.placements.length !== existing.size ||
              !input.placements.every(entry => {
                const saved = existing.get(entry?.centerId);
                return saved && saved.collectionId === (entry.collectionId ?? null) && saved.position === (entry.position ?? 0);
              })) fail(403, 'Only Knowledge publishers can change placement for a live article.');
        }
      }
    }
    let result;
    if (resource === 'articles') result = await knowledge.saveArticle(workspaceId, user.id, id, input);
    else if (resource === 'groups') result = await knowledge.saveGroup(workspaceId, id, input);
    else if (resource === 'centers') result = await knowledge.saveCenter(workspaceId, id, input);
    else fail(405, 'This method is unavailable.');
    await broadcast(workspaceId, 'knowledge');
    if (resource === 'articles' || resource === 'centers') {
      store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
      if (resource === 'articles') store.aiKnowledge.scheduleInternalArticlesSync(workspaceId);
    }
    return send(res, id === undefined ? 201 : 200, result);
  }
  fail(405, 'This method is unavailable.');
}

function helpFormOrigin(req, url) {
  const ownedNavigation = req.headers.origin === 'null' && req.headers['sec-fetch-site'] === 'same-origin'
    && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' && req.headers['sec-fetch-user'] === '?1';
  if (!ownedNavigation) sameOrigin(req, url);
}

async function readHelpForm(req, maxBytes, message = 'Submit a Help Center form.') {
  if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') fail(415, message);
  let bytes = 0;
  const parts = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) { req.resume(); fail(413, 'The request is too large.'); }
    parts.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(parts).toString('utf8'));
}

function demoOAuthAvailable(req, url) {
  return demoApp && url.hostname === 'localhost' && Number(url.port || 80) === req.socket.localPort && loopback.has(requestAddress(req)) &&
    !Object.keys(req.headers).some(name => name === 'via' || name === 'forwarded' || name.startsWith('x-forwarded-'));
}

async function handleDemoOAuth(req, res, url) {
  if (!demoOAuthAvailable(req, url)) fail(404, 'This demo app is unavailable.');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex');
  const { pathname, searchParams } = url;
  const { demoOAuth } = store;
  limit('demo-oauth:' + limitAddress(req), 240);

  if (pathname === '/oauth/authorize') {
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Open the consent page to authorize the demo application.');
    const auth = await authenticate(req);
    const user = auth?.token && (await auth.user);
    if (req.method === 'GET') {
      const request = oauthRequest(searchParams, demoApp);
      const workspaces = user ? (await filterInOrder((await accounts.workspaces(user.id, auth.issuedAt)), async workspace =>
        workspace.environment === 'developer' && workspace.role === 'owner' && workspace.seat === 'full' &&
        !(await workspaceAccessRefusal(workspace.id, workspaceClient(req, auth))))) : [];
      res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' ${demoApp.redirectOrigin}`);
      return send(res, user ? 200 : 401, oauthConsent(demoApp, user ? request : null, workspaces), 'text/html');
    }
    if (!user) fail(401, 'Sign in to the support desk.');
    helpFormOrigin(req, url);
    const form = await readHelpForm(req, 5_000, 'Submit the demo consent form.');
    const request = oauthRequest(form, demoApp);
    if (form.getAll('decision').length !== 1 || !['allow', 'deny'].includes(form.get('decision'))) fail(400, 'Choose whether to authorize this application.');
    const response = new URL(demoApp.redirectUri);
    response.searchParams.set('state', request.state);
    if (form.get('decision') === 'deny') response.searchParams.set('error', 'access_denied');
    else {
      const rawId = form.get('workspace');
      const id = Number(rawId);
      if (form.getAll('workspace').length !== 1 || !/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id < 1)
        fail(400, 'Choose a developer workspace.');
      const owner = await accounts.workspaceFor(id, user.id, auth.issuedAt);
      if ((await accounts.sessionUser(auth.token))?.id !== user.id || owner?.environment !== 'developer' || owner.role !== 'owner' || owner.seat !== 'full')
        fail(403, 'Only a developer workspace owner can authorize this application.');
      await requireWorkspaceAccess(id, workspaceClient(req, auth));
      response.searchParams.set('code', await demoOAuth.issue(id, user.id, request));
    }
    return res.writeHead(303, { Location: response.href }).end();
  }

  if ((req.headers.origin && req.headers.origin !== url.origin) || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']))
    fail(403, 'This app endpoint only accepts local same-origin browser requests.');
  if (pathname === '/oauth/token' && req.method === 'POST') {
    const form = await readHelpForm(req, 5_000, 'Send a URL-encoded authorization code exchange.');
    const result = await demoOAuth.exchange(form);
    return send(res, result.error ? 400 : 200, result);
  }
  const route = /^\/oauth\/workspaces\/(\d+)\/contacts$/.exec(pathname);
  if (route) {
    const token = await demoOAuth.token(bearer(req));
    if (!token) {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      fail(401, 'Provide a valid application access token.');
    }
    if (token.workspace !== Number(route[1])) fail(404, 'Workspace not found.');
    await requireWorkspaceAccess(token.workspace, workspaceClient(req));
    if (req.method !== 'GET' || token.scope !== 'contacts:read') fail(403, 'This application has read-only contact access.');
    return send(res, 200, { contacts: await demoOAuth.contacts(token.workspace) });
  }
  fail(404, 'This demo app endpoint is unavailable.');
}

function claudeEffectiveOrigin(url) {
  return (appOrigin || url.origin).replace(/\/+$/, '');
}

function claudeOriginAllowed(req, url) {
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  if (ownOrigin(originHeader, url)) return true;
  const parsed = URL.parse(originHeader);
  if (!parsed) return false;
  const hostName = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'https:' && (['claude.ai', 'www.claude.ai', 'claude.com', 'www.claude.com'].includes(hostName) ||
    store.claudeConnector.config.extraRedirectHosts.has(hostName))) return true;
  return parsed.protocol === 'http:' && loopback.has(hostName);
}

function applyClaudeCors(req, res, url, methods) {
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  if (!claudeOriginAllowed(req, url)) return false;
  res.setHeader('Access-Control-Allow-Origin', originHeader);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version');
  res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
  return true;
}

async function readMcpJson(req, maxBytes = 11_000_000) {
  const body = await readBody(req, maxBytes);
  let data;
  try {
    data = JSON.parse(body.toString('utf8'));
  } catch {
    throw Object.assign(new Error('Parse error: invalid JSON.'), { status: 400, jsonRpcCode: -32700 });
  }
  if (!data || typeof data !== 'object') {
    throw Object.assign(new Error('Invalid JSON-RPC 2.0 request.'), { status: 400, jsonRpcCode: -32600 });
  }
  return data;
}

function handleClaudeWellKnown(req, res, url) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, MCP-Protocol-Version');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'Use GET for OAuth metadata discovery.');
  const origin = claudeEffectiveOrigin(url);
  if (url.pathname === '/.well-known/oauth-authorization-server') {
    return send(res, 200, authorizationServerMetadata(origin));
  }
  return send(res, 200, protectedResourceMetadata(origin, serviceName));
}

async function handleClaudeOAuth(req, res, url) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Robots-Tag', 'noindex');
  const { pathname, searchParams } = url;
  const effectiveOrigin = claudeEffectiveOrigin(url);
  const connectorAuth = store.claudeConnector;
  limit('claude-oauth:' + limitAddress(req), 240);

  if (pathname === '/oauth/claude/register') {
    if (!applyClaudeCors(req, res, url, 'POST, OPTIONS')) fail(403, 'Origin is not permitted for client registration.');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') fail(405, 'Use POST for dynamic client registration.');
    limit('claude-dcr:' + limitAddress(req), 30);
    try {
      const body = await readJson(req, 16_000);
      const registered = await connectorAuth.registerClient(body);
      return send(res, 201, registered);
    } catch (error) {
      if (!error.status) console.error('Claude OAuth DCR error:', error);
      return send(res, error.status || 500, {
        error: error.status ? (error.oauthError || 'invalid_client_metadata') : 'server_error',
        error_description: error.status ? error.message : 'Client registration failed.',
      });
    }
  }

  if (pathname === '/oauth/claude/authorize') {
    if (!['GET', 'POST'].includes(req.method)) fail(405, 'Open the authorization page to connect Claude.');
    const hasGoogle = Boolean(googleAuth && authenticationOrigin(req, url));
    const allowLocalOwner = localAccess(req, url);
    const renderPage = (status, opts, redirectOrigin = '') => {
      const formActions = ["'self'"];
      if (redirectOrigin) formActions.push(redirectOrigin);
      if (hasGoogle) formActions.push('https://accounts.google.com');
      res.setHeader('Content-Security-Policy', `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action ${formActions.join(' ')}`);
      return send(res, status, renderClaudeAuthPage({ serviceName, hasGoogle, allowLocalOwner, ...opts }), 'text/html');
    };
    const eligibleWorkspaces = async (user, authObj) => filterInOrder(
      await accounts.workspaces(user.id, authObj.issuedAt),
      async ws => ws.role === 'owner' && ws.seat === 'full' && !(await workspaceAccessRefusal(ws.id, workspaceClient(req, authObj))),
    );

    if (req.method === 'GET') {
      let parsed;
      try {
        parsed = await connectorAuth.parseAuthorizeRequest(searchParams, effectiveOrigin);
      } catch (error) {
        return renderPage(400, { mode: 'error', error: error.message });
      }
      const redirectOrigin = URL.parse(parsed.request.redirect_uri)?.origin || '';
      const auth = await authenticate(req);
      const user = auth?.token ? auth.user : null;
      if (!user) {
        return renderPage(200, { mode: 'login', clientName: parsed.client.clientName, request: parsed.request }, redirectOrigin);
      }
      const restricted = await store.workspaceSaml.restricted(auth.token);
      const workspaces = await eligibleWorkspaces(user, auth);
      const nonSamlWorkspaces = await filterInOrder(workspaces, async ws => !(await store.workspaceSaml.required(ws.id)));
      return renderPage(200, {
        mode: 'consent',
        clientName: parsed.client.clientName,
        request: parsed.request,
        workspaces,
        allowAllOwned: !restricted && nonSamlWorkspaces.length > 0,
        user,
      }, redirectOrigin);
    }

    helpFormOrigin(req, url);
    const form = await readHelpForm(req, 8_000, 'Submit the Claude authorization form.');
    let parsed;
    try {
      parsed = await connectorAuth.parseAuthorizeRequest(form, effectiveOrigin);
    } catch (error) {
      return renderPage(400, { mode: 'error', error: error.message });
    }
    const redirectOrigin = URL.parse(parsed.request.redirect_uri)?.origin || '';
    const action = form.get('action');

    if (action === 'google-login') {
      const authOrigin = googleAuth && authenticationOrigin(req, url);
      if (!authOrigin) return renderPage(404, { mode: 'error', error: 'Google sign-in is unavailable.' });
      limit(`google-start:${limitAddress(req)}`, 40);
      const returnParams = new URLSearchParams();
      for (const [k, v] of Object.entries(parsed.request)) {
        if (v !== undefined && v !== null && v !== '') returnParams.set(k, String(v));
      }
      const returnTo = safeClaudeReturnTo(`/oauth/claude/authorize?${returnParams.toString()}`);
      if (!returnTo) return renderPage(400, { mode: 'error', error: 'Authorization request parameters are too long.' });
      const flow = googleAuth.start({ origin: authOrigin, session: sessionToken(req), returnTo });
      if (!flow) fail(429, 'Please try again in a few minutes.');
      googleCookie(res, authOrigin, flow.proof, 600);
      return res.writeHead(303, { Location: flow.destination }).end();
    }

    if (action === 'local-login') {
      if (!allowLocalOwner) return renderPage(403, { mode: 'error', error: 'Local sign-in is unavailable.' });
      const ownerUser = await accounts.user(1);
      if (!ownerUser || !(await store.workspaceScim.canSignIn(ownerUser.id))) {
        return renderPage(401, { mode: 'login', clientName: parsed.client.clientName, request: parsed.request, error: 'Local owner sign-in is unavailable.' }, redirectOrigin);
      }
      if (await store.accountTotp.enabled(ownerUser.id)) {
        return renderPage(401, {
          mode: 'login',
          clientName: parsed.client.clientName,
          request: parsed.request,
          needTwoFactor: true,
          error: 'Sign in with your email, password, and authenticator code.',
        }, redirectOrigin);
      }
      const sessionTok = await establishSession(req, res, ownerUser);
      const workspaces = await eligibleWorkspaces(ownerUser, { user: ownerUser, token: sessionTok, issuedAt: Date.now() });
      const nonSamlWorkspaces = await filterInOrder(workspaces, async ws => !(await store.workspaceSaml.required(ws.id)));
      return renderPage(200, {
        mode: 'consent',
        clientName: parsed.client.clientName,
        request: parsed.request,
        workspaces,
        allowAllOwned: nonSamlWorkspaces.length > 0,
        user: ownerUser,
      }, redirectOrigin);
    }

    if (action === 'login') {
      limit('claude-oauth-login:' + limitAddress(req), 40);
      const identifier = String(form.get('email') || form.get('username') || '').trim().toLowerCase();
      const password = String(form.get('password') || '');
      const verificationCode = String(form.get('verificationCode') || '').trim();
      const candidate = identifier && identifier.length <= 254 ? await accounts.signInUser(identifier) : null;
      if (!candidate || !password || password.length > 1024 || !(await checkPassword(candidate, password)) || !(await store.workspaceScim.canSignIn(candidate.id))) {
        return renderPage(401, {
          mode: 'login',
          clientName: parsed.client.clientName,
          request: parsed.request,
          error: 'Email or password is incorrect.',
        }, redirectOrigin);
      }
      if (await store.accountTotp.enabled(candidate.id)) {
        let verified = false;
        try {
          verified = await verifySecondFactor(req, url, candidate.id, verificationCode);
        } catch (error) {
          return renderPage(error.status || 401, {
            mode: 'login',
            clientName: parsed.client.clientName,
            request: parsed.request,
            needTwoFactor: true,
            error: error.message,
          }, redirectOrigin);
        }
        if (!verified) {
          return renderPage(401, {
            mode: 'login',
            clientName: parsed.client.clientName,
            request: parsed.request,
            needTwoFactor: true,
            error: verificationCode ? 'Enter a valid authenticator or unused recovery code.' : 'Enter your authenticator or recovery code to continue.',
          }, redirectOrigin);
        }
      }
      const user = await accounts.user(candidate.id);
      const sessionTok = await establishSession(req, res, user);
      const workspaces = await eligibleWorkspaces(user, { user, token: sessionTok, issuedAt: Date.now() });
      const nonSamlWorkspaces = await filterInOrder(workspaces, async ws => !(await store.workspaceSaml.required(ws.id)));
      return renderPage(200, {
        mode: 'consent',
        clientName: parsed.client.clientName,
        request: parsed.request,
        workspaces,
        allowAllOwned: nonSamlWorkspaces.length > 0,
        user,
      }, redirectOrigin);
    }

    if (action === 'consent') {
      const auth = await authenticate(req);
      const user = auth?.token ? auth.user : null;
      if (!user || (await accounts.sessionUser(auth.token))?.id !== user.id) {
        return renderPage(401, { mode: 'login', clientName: parsed.client.clientName, request: parsed.request, error: 'Your session expired. Sign in again to authorize Claude.' }, redirectOrigin);
      }
      const decision = form.get('decision');
      if (form.getAll('decision').length !== 1 || !['allow', 'deny'].includes(decision)) {
        fail(400, 'Choose whether to authorize Claude.');
      }
      const redirect = new URL(parsed.request.redirect_uri);
      if (parsed.request.state) redirect.searchParams.set('state', parsed.request.state);
      if (decision === 'deny') {
        redirect.searchParams.set('error', 'access_denied');
        return res.writeHead(303, { Location: redirect.href }).end();
      }
      const rawId = form.get('workspace') || '';
      const wsId = Number(rawId);
      if (form.getAll('workspace').length !== 1 || !/^\d+$/.test(rawId) || !Number.isSafeInteger(wsId) || wsId < 1) {
        fail(400, 'Choose a valid workspace.');
      }
      const owner = await accounts.workspaceFor(wsId, user.id, auth.issuedAt);
      if (!owner || owner.role !== 'owner' || owner.seat !== 'full') {
        fail(403, 'Only a workspace owner with a full seat can authorize Claude.');
      }
      await requireWorkspaceAccess(wsId, workspaceClient(req, auth));
      const restricted = await store.workspaceSaml.restricted(auth.token);
      const samlRevision = await store.workspaceSaml.enforcedRevision(wsId);
      const allOwned = !restricted && samlRevision === null && form.get('allOwned') === '1';
      const { code } = await connectorAuth.issueCode({
        client: parsed.client,
        userId: user.id,
        workspaceId: wsId,
        allOwned,
        samlRevision,
        scope: parsed.request.scope,
        redirectUri: parsed.request.redirect_uri,
        codeChallenge: parsed.request.code_challenge,
        resource: parsed.request.resource,
      });
      redirect.searchParams.set('code', code);
      return res.writeHead(303, { Location: redirect.href }).end();
    }

    fail(400, 'Unsupported authorization action.');
  }

  if (pathname === '/oauth/claude/token') {
    if (!applyClaudeCors(req, res, url, 'POST, OPTIONS')) fail(403, 'Origin is not permitted for token exchange.');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') fail(405, 'Use POST to exchange OAuth tokens.');
    let form;
    try {
      form = await readHelpForm(req, 8_000, 'Send a URL-encoded OAuth token request.');
      const result = await connectorAuth.exchangeToken(form, req.headers.authorization, effectiveOrigin);
      if (result.revokedGrantId) broadcastClaudeRecheck({ grantId: result.revokedGrantId });
      if (result.error === 'invalid_client') {
        if (req.headers.authorization?.toLowerCase().startsWith('basic ')) {
          res.setHeader('WWW-Authenticate', 'Basic realm="claude-oauth"');
        }
        return send(res, 401, result);
      }
      return send(res, result.error ? 400 : 200, result);
    } catch (error) {
      if (!error.status) console.error('Claude OAuth token error:', error);
      return send(res, error.status || 500, {
        error: error.status ? (error.oauthError || 'invalid_request') : 'server_error',
        error_description: error.status ? error.message : 'Token exchange failed.',
      });
    }
  }

  if (pathname === '/oauth/claude/revoke') {
    if (!applyClaudeCors(req, res, url, 'POST, OPTIONS')) fail(403, 'Origin is not permitted for token revocation.');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') fail(405, 'Use POST to revoke OAuth tokens.');
    const form = await readHelpForm(req, 4_000, 'Send a URL-encoded token revocation request.');
    const outcome = await connectorAuth.revokeToken(form.get('token') || '');
    if (outcome.grantId) broadcastClaudeRecheck({ grantId: outcome.grantId });
    if (outcome.tokenId) broadcastClaudeRecheck({ tokenId: outcome.tokenId });
    return send(res, 200, { revoked: true });
  }

  fail(404, 'Claude OAuth endpoint not found.');
}

async function handleClaudeMcp(req, res, url) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (!applyClaudeCors(req, res, url, 'POST, GET, DELETE, OPTIONS')) {
    fail(403, 'Origin is not permitted for the MCP endpoint.');
  }
  if (req.method === 'OPTIONS') return res.writeHead(204).end();
  const effectiveOrigin = claudeEffectiveOrigin(url);
  limit('claude-mcp:' + limitAddress(req), 600);

  const token = bearer(req);
  const auth = await store.claudeConnector.authenticateBearer(token);
  if (!auth) {
    res.setHeader('WWW-Authenticate', wwwAuthenticateHeader(
      effectiveOrigin,
      token ? 'invalid_token' : null,
      token ? 'Access token is invalid or expired.' : 'Authorization required.',
    ));
    return send(res, 401, { error: 'Authorization required.' });
  }

  const client = workspaceClient(req);
  const credentialKey = auth.kind === 'oauth' ? `g:${auth.grantId}` : `t:${auth.tokenId}`;

  if (req.method === 'GET') {
    const accept = String(req.headers.accept || '');
    if (!accept.includes('text/event-stream')) {
      res.setHeader('Allow', 'POST, GET, DELETE, OPTIONS');
      return send(res, 405, { error: 'Accept text/event-stream for GET /mcp or send JSON-RPC via POST /mcp.' });
    }
    const sid = String(req.headers['mcp-session-id'] || '');
    const session = sid ? claudeMcp.getSession(sid, auth) : null;
    if (sid && !session) {
      return send(res, 404, { error: 'MCP session expired or not found.' });
    }
    const streamCheck = {
      grantId: auth.grantId ?? null,
      tokenId: auth.tokenId ?? null,
      userId: auth.user.id,
      workspaceId: auth.workspaceId ?? null,
      activeWorkspaceId: session?.activeWorkspaceId ?? null,
      allOwned: Boolean(auth.allOwned),
      samlRevision: auth.samlRevision ?? null,
      issuedAt: auth.issuedAt,
      expiresAt: auth.expiresAt ?? null,
      client,
    };
    const streamDenial = await claudeStreamAccessDenial(streamCheck);
    if (streamDenial) {
      if (streamDenial.status === 401) {
        res.setHeader('WWW-Authenticate', wwwAuthenticateHeader(effectiveOrigin, 'invalid_token', streamDenial.reason));
      }
      fail(streamDenial.status, streamDenial.reason);
    }
    let perCredential = 0;
    for (const existing of claudeMcpStreams) {
      if (existing.credentialKey === credentialKey) perCredential++;
    }
    if (claudeMcpStreams.size >= MAX_CLAUDE_MCP_STREAMS || perCredential >= MAX_CLAUDE_MCP_STREAMS_PER_CREDENTIAL) {
      return send(res, 429, { error: 'Too many open MCP event streams.' });
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'private, no-store',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    const entry = {
      ...streamCheck,
      res,
      keepalive: null,
      credentialKey,
    };
    entry.keepalive = setInterval(async () => {
      try {
        const denial = await claudeStreamAccessDenial(entry);
        if (denial || res.writableEnded) {
          endClaudeMcpStream(entry);
          return;
        }
        res.write(': ping\n\n');
      } catch {
        endClaudeMcpStream(entry);
      }
    }, 25_000);
    entry.keepalive.unref();
    claudeMcpStreams.add(entry);
    res.once('close', () => {
      clearInterval(entry.keepalive);
      claudeMcpStreams.delete(entry);
    });
    return;
  }

  if (req.method === 'DELETE') {
    const sid = String(req.headers['mcp-session-id'] || '');
    if (sid) claudeMcp.deleteSession(sid, auth);
    return res.writeHead(204).end();
  }

  if (req.method === 'POST') {
    let payload;
    try {
      payload = await readMcpJson(req, 11_000_000);
    } catch (error) {
      return send(res, error.status || 400, {
        jsonrpc: '2.0',
        id: null,
        error: { code: error.jsonRpcCode || -32700, message: error.status ? error.message : 'Invalid request.' },
      });
    }
    const outcome = await claudeMcp.handleRpcPayload(payload, {
      auth,
      origin: effectiveOrigin,
      sessionId: String(req.headers['mcp-session-id'] || ''),
      checkWorkspaceAccess: wsId => requireWorkspaceAccess(wsId, client),
    });
    if (outcome.sessionId) res.setHeader('Mcp-Session-Id', outcome.sessionId);
    if (outcome.status === 202 || outcome.body === null) return res.writeHead(202).end();
    return send(res, outcome.status, outcome.body);
  }

  res.setHeader('Allow', 'POST, GET, DELETE, OPTIONS');
  fail(405, 'Use POST, GET, or DELETE for /mcp.');
}

async function handleScim(req, res, url) {
  const respond = (status, data) => send(res, status, JSON.stringify(data), 'application/scim+json');
  res.setHeader('Cache-Control', 'private, no-store');
  const { workspaceScim } = store;
  try {
    if (!appOrigin?.startsWith('https:') && !(loopback.has(host) && loopback.has(requestAddress(req)) && loopback.has(url.hostname)))
      fail(404, 'SCIM requires HTTPS or a local test instance.');
    const match = /^\/scim\/v2\/([a-z0-9-]+)\/(Users|Groups|ServiceProviderConfig)(?:\/([a-f\d-]{36}))?$/.exec(url.pathname);
    if (!match) fail(404, 'SCIM resource not found.');
    const [, slug, type, id] = match;
    limit('scim-source:' + limitAddress(req), 600);
    const secret = bearer(req);
    const auth = await workspaceScim.authenticate(secret, slug);
    if (!auth) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      fail(401, 'Provide a valid workspace provisioning credential.');
    }
    await requireWorkspaceAccess(auth.workspace, workspaceClient(req));
    const base = (apiOrigin || appOrigin || url.origin) + `/scim/v2/${slug}`;
    if (type === 'ServiceProviderConfig' && req.method === 'GET' && id === undefined)
      return respond(200, { schemas: [scimSchema.service], patch: { supported: true }, filter: { supported: true, maxResults: 100 },
        bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, changePassword: { supported: false }, sort: { supported: false },
        etag: { supported: false }, authenticationSchemes: [{ name: 'Workspace bearer credential', type: 'oauthbearertoken',
          description: 'Generate a credential in PlentyChat’s workspace SCIM settings.' }],
        meta: { resourceType: 'ServiceProviderConfig', location: base + '/ServiceProviderConfig' } });
    if (type === 'ServiceProviderConfig') fail(405, 'This SCIM method is unavailable.');
    if (req.method === 'GET') return respond(200, await workspaceScim.read(auth, type, id, url.searchParams, base));
    if ((id === undefined && req.method !== 'POST') || (id !== undefined && !['PATCH', 'DELETE'].includes(req.method)))
      fail(405, 'This SCIM method is unavailable.');
    const input = req.method === 'DELETE' ? null : await readJson(req, 32_000, true);
    const password = type === 'Users' && id === undefined ? await scimPassword(input) : null;
    await requireWorkspaceAccess(auth.workspace, workspaceClient(req));
    const result = await workspaceScim.write(secret, slug, type, id, req.method, input, password, base);
    broadcastClaudeRecheck({ workspaceId: auth.workspace, recheck: true });
    await broadcast(auth.workspace);
    if (req.method === 'DELETE') return res.writeHead(204).end();
    if (req.method === 'POST') res.setHeader('Location', result.meta.location);
    return respond(req.method === 'POST' ? 201 : 200, result);
  } catch (error) {
    if (!error.status) throw error;
    return respond(error.status, { schemas: [scimSchema.error], status: String(error.status), detail: error.message,
      ...(error.scimType && { scimType: error.scimType }) });
  }
}

function authenticationOrigin(req, url) {
  if (appOrigin?.startsWith('https:') && new URL(appOrigin).host === url.host) return appOrigin;
  if (!appOrigin && loopback.has(host) && loopback.has(requestAddress(req)) && loopback.has(url.hostname) &&
      Number(url.port || 80) === req.socket.localPort &&
      !Object.keys(req.headers).some(name => name === 'via' || name === 'forwarded' || name.startsWith('x-forwarded-'))) return url.origin;
  return null;
}

function samlOrigin(req, url) {
  const base = authenticationOrigin(req, url);
  if (base) return base;
  fail(404, 'SAML requires the configured HTTPS origin or a direct local instance.');
}

async function handleSaml(req, res, url) {
  const origin = samlOrigin(req, url);
  const match = /^\/saml\/([a-z0-9-]+)\/(login|metadata|consume)$/.exec(url.pathname);
  const workspace = match && (await accounts.workspaceBySlug(match[1]));
  if (!workspace) fail(404, 'SAML workspace not found.');
  const action = match[2];
  const service = store.workspaceSaml;
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  if (action === 'metadata' && req.method === 'GET') return send(res, 200, await service.metadata(workspace, origin), 'application/samlmetadata+xml');
  limit(`saml:${workspace.id}:${limitAddress(req)}`, 80);
  const client = { type: 'desk', address: requestAddress(req), issuedAt: Date.now() };
  const refusal = await workspaceSecurity.refusal(workspace.id, client);
  if (refusal) fail(refusal.status, refusal.reason);
  const auth = await authenticate(req);
  const correlation = `bettercom_saml_${workspace.id}`;
  const attributes = `Path=/saml/${workspace.slug}/consume; HttpOnly; ${origin.startsWith('https:') ? 'SameSite=None; Secure' : 'SameSite=Lax'}`;
  if (action === 'login' && req.method === 'GET') {
    const { state, destination } = await service.start(workspace, origin, auth);
    res.setHeader('Set-Cookie', `${correlation}=${state}; Max-Age=300; ${attributes}`);
    return res.writeHead(303, { Location: destination }).end();
  }
  if (action !== 'consume' || req.method !== 'POST') fail(405, 'Open the workspace SAML sign-in link.');
  const form = await readHelpForm(req, 290_000, 'Send a SAML sign-in form.');
  const state = form.get('RelayState') || '';
  const proof = (req.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith(correlation + '='))?.slice(correlation.length + 1);
  if (form.getAll('RelayState').length !== 1 || form.getAll('SAMLResponse').length !== 1 || !proof || state !== proof)
    fail(401, 'SAML sign-in expired or could not be verified.');
  const token = await service.finish(workspace, origin, state, form.get('SAMLResponse'), auth);
  cookie(res, token, sessionSeconds);
  res.appendHeader('Set-Cookie', `${correlation}=; Max-Age=0; ${attributes}`);
  return res.writeHead(303, { Location: `/desk?workspace=${workspace.id}` }).end();
}

async function handleSurveyResponse(req, res, url, match) {
  const [, token, choice] = match;
  res.setHeader('X-Robots-Tag', 'noindex');
  limit('survey-response:' + limitAddress(req), 1000);
  const current = await store.surveyEmail.read(token);
  await requireDeveloperPreview(req, res, url, await accounts.workspaceById(current.workspace));
  const selection = choice === undefined ? undefined : Number(choice);
  if (selection !== undefined && !Object.hasOwn(current.first.options, selection)) fail(404, 'This survey answer is unavailable.');
  if (req.method === 'GET' || req.method === 'HEAD') return send(res, 200, surveyResponsePage(token, current, selection), 'text/html');
  if (req.method !== 'POST' || choice !== undefined) fail(405, 'Submit an answer from the survey page.');
  helpFormOrigin(req, url);
  const form = await readHelpForm(req, 8_000, 'Submit a survey answer.');
  try { await store.surveyEmail.answer(token, form); }
  catch (failure) {
    if (failure.status !== 400) throw failure;
    const selected = /^\d{1,2}$/.test(form.get('choice') || '') ? Number(form.get('choice')) : undefined;
    return send(res, 400, surveyResponsePage(token, current, selected, failure.message), 'text/html');
  }
  res.writeHead(303, { Location: '/survey-response/' + token }).end();
}

async function handleCompanyPortal(req, res, url, route) {
  const [, slug, centerSlug, kind, rawId, newRequest] = route;
  const workspace = await accounts.workspaceBySlug(slug);
  await requireDeveloperPreview(req, res, url, workspace);
  if (!workspace) fail(404, 'This Help Center is unavailable.');
  if (!requestWorkspace.has(req)) requestWorkspace.set(req, { workspace: workspace.id });
  const viewer = await helpViewer(req, workspace.id);
  const { center } = await knowledge.publicContent(workspace, centerSlug, { count: false, viewer });
  const portal = `/help/${slug}/${centerSlug}/portal`;
  const id = Number(rawId);
  const member = await store.companyPortal.access(workspace.id, await viewer?.contactId);
  const render = (data, status = 200) => send(res, status, companyPortalPage(workspace, center, { member, ...data }), 'text/html');
  if (!member) return render({ denied: true }, viewer ? 403 : 401);
  const types = newRequest ? (await store.tickets.messengerSpace(workspace.id, await viewer.contactId)).types : undefined;
  if (req.method === 'POST') {
    helpFormOrigin(req, url);
    limit(`customer-portal:${workspace.id}:${await viewer.contactId}`, 1500);
    const form = await readHelpForm(req, 100_000);
    if (newRequest) {
      const type = types.find(row => row.id === Number(form.get('type')));
      if (!type) return render({ types, type: types[0], error: 'Choose an available customer ticket type.' }, 400);
      const values = Object.fromEntries(type.fields.flatMap(({ key, kind }) => {
        const value = form.get('field-' + key);
        return value === null && kind !== 'checkbox' ? [] : [[key, kind === 'checkbox' ? value === 'yes' :
          kind === 'number' && value !== '' ? Number(value) : value]];
      }));
      try {
        const ticket = await store.createPortalRequest(workspace.id, await viewer.contactId, { typeId: type.id,
          title: field(form.get('title'), 160, 'a subject'), message: field(form.get('message'), 4000, 'a message'), values },
          form.get('visibility') === 'company');
        await broadcast(workspace.id);
        await broadcast(workspace.id, 'tickets');
        return res.writeHead(303, { Location: `${portal}/tickets/${ticket}` }).end();
      } catch (error) {
        if (!Number.isSafeInteger(error.status) || error.status >= 500) throw error;
        return render({ types, type, error: error.message }, error.status);
      }
    }
    if (!kind || !Number.isSafeInteger(id) || id < 1) fail(404, 'Request not found.');
    await store.replyInPortal(workspace.id, await viewer.contactId, kind, id, field(form.get('message'), 4000, 'a message'));
    await broadcast(workspace.id);
    await broadcast(workspace.id, 'tickets');
    return res.writeHead(303, { Location: `${portal}/${kind}/${id}` }).end();
  }
  if (req.method !== 'GET') fail(405, 'This method is unavailable.');
  if (newRequest) return render({ types, type: types.find(row => row.id === Number(url.searchParams.get('type'))) ?? types[0] });
  if (kind) {
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Request not found.');
    return render({ detail: { ...await store.openPortalRequest(workspace.id, await viewer.contactId, kind, id), kind } });
  }
  const view = ['tickets', 'conversations'].includes(url.searchParams.get('view')) ? url.searchParams.get('view') : 'all';
  const query = (url.searchParams.get('q') || '').trim().slice(0, 150);
  return render({ view, query, rows: await store.companyPortal.list(workspace.id, await viewer.contactId, view, query) });
}

function sendHelpColor(res, color) {
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return send(res, 200, helpColorStylesheet(color), 'text/css');
}

async function handleHelp(req, res, url) {
  const path = url.pathname;
  const color = helpColorPath.exec(path)?.[1];
  if (color && ['GET', 'HEAD'].includes(req.method)) return sendHelpColor(res, color);
  const analytics = /^\/help\/([a-z0-9-]+)\/([a-z0-9-]+)\/analytics$/.exec(path);
  if (analytics) {
    const [, workspaceSlug, center] = analytics;
    const workspace = await accounts.workspaceBySlug(workspaceSlug);
    await requireDeveloperPreview(req, res, url, workspace);
    if (!workspace) fail(404, 'Help Center not found.');
    if (req.method !== 'POST') fail(405, 'Use POST to manage analytics preferences.');
    sameOrigin(req, url);
    limit('help-analytics:' + workspace.id + ':' + limitAddress(req), 4000);
    const { choice } = await readJson(req, 800);
    await knowledge.helpAnalytics(workspace, center, choice, helpAnalyticsPreference(req) === 'accept');
    if (choice !== 'view') {
      const secure = (appOrigin || url.origin).startsWith('https:') ? '; Secure' : '';
      res.setHeader('Set-Cookie', `${helpAnalyticsCookie}=${choice}; Max-Age=15552000; Path=${helpPath(workspaceSlug, center)}; HttpOnly; SameSite=Lax${secure}`);
    }
    return send(res, 200, { saved: true });
  }
  const emailedMessenger = /^\/help\/([a-z0-9-]+)\/messenger-email\/(\d+)$/.exec(path);
  if (emailedMessenger && req.method === 'GET') {
    const workspace = await accounts.workspaceBySlug(emailedMessenger[1]);
    await requireDeveloperPreview(req, res, url, workspace);
    const id = Number(emailedMessenger[2]);
    if (!workspace || !Number.isSafeInteger(id) || id < 1) fail(404, 'Conversation not found.');
    limit(`messenger-email-view:${workspace.id}:${limitAddress(req)}`, 180);
    const viewer = await helpViewer(req, workspace.id);
    const thread = viewer && (await store.messengerEmailView(workspace.id, await viewer.contactId, id));
    if (viewer && !thread) fail(404, 'Conversation not found.');
    const content = thread ? `<ol class="portal-transcript" aria-label="Conversation messages">${thread.messages.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id).map(message => `<li class="${message.sender === 'customer' ? 'from-customer' : 'from-support'}"><strong>${message.sender === 'customer' ? 'You' : 'Support'}</strong><p>${escapeHTML(message.body)}</p></li>`).join('')}</ol>
      <p class="portal-note">Reply to your notification email to continue the conversation.</p>` :
      '<p class="portal-note">Sign in to the account you used to contact support, then reopen this link.</p>';
    return send(res, thread ? 200 : 401, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <meta name="robots" content="noindex"><title>Support conversation</title><link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/help.css"></head>
      <body class="help-site support-conversation-page"><main class="help-wrap help-main portal-main"><div class="portal-card"><p class="portal-card-eyebrow">${escapeHTML(workspace.name || '')}</p><h1>Support conversation</h1>${content}</div></main></body></html>`, 'text/html');
  }
  if (path === '/help/session' && req.method === 'POST') {
    helpFormOrigin(req, url);
    limit('help-session:' + limitAddress(req), 500);
    const form = await readHelpForm(req, 8_000);
    const target = URL.parse(form.get('destination') || '', url.origin);
    const match = target?.origin === url.origin && /^\/help\/([a-z0-9-]+)\/[a-z0-9-]+(?:\/(?:article|collection)\/\d+|\/portal)?\/?$/.exec(target.pathname);
    const workspace = match && (await accounts.workspaceBySlug(match[1]));
    await requireDeveloperPreview(req, res, url, workspace);
    const token = form.get('proof') || '';
    if (!workspace || !(await events.identifyMessenger(workspace.id, token))) fail(401, 'Open a signed-in Messenger session to view this Help Center.');
    helpCookie(res, workspace.id, token);
    return res.writeHead(303, { Location: target.pathname + target.search }).end();
  }
  const portal = /^\/help\/([a-z0-9-]+)\/([a-z0-9-]+)\/portal(?:\/(?:(tickets|conversations)\/(\d+)|(new)))?\/?$/.exec(path);
  if (portal) return handleCompanyPortal(req, res, url, portal);
  const logo = /^\/help\/([a-z0-9-]+)\/([a-z0-9-]+)\/logo$/.exec(path);
  if (logo && req.method === 'GET') {
    const workspace = await accounts.workspaceBySlug(logo[1]);
    await requireDeveloperPreview(req, res, url, workspace);
    const image = workspace && (await knowledge.logo(workspace.id, logo[2], await agentWorkspace(req, workspace.id)));
    if (!image) fail(404, 'Help Center logo not found.');
    return send(res, 200, (await loadImage(image)).content, image.type);
  }
  const authorAvatar = /^\/help\/([a-z0-9-]+)\/([a-z0-9-]+)\/author-avatar\/(\d+)$/.exec(path);
  if (authorAvatar && req.method === 'GET') {
    const workspace = await accounts.workspaceBySlug(authorAvatar[1]);
    const userId = Number(authorAvatar[3]);
    await requireDeveloperPreview(req, res, url, workspace);
    if (!workspace || !Number.isSafeInteger(userId) || userId < 1 ||
        !(await store.userAvatars.canServeInHelpCenter(workspace.id, authorAvatar[2], userId, Boolean((await agentWorkspace(req, workspace.id))))))
      fail(404, 'Author photo not found.');
    return sendAvatarImage(res, await store.userAvatars.readImage(workspace.id, userId, 'effective'), 'public', url.searchParams.has('v'));
  }
  const media = /^\/help\/media\/([\w-]{43})$/.exec(path);
  if (media && req.method === 'GET') {
    const image = await knowledge.image(media[1]);
    if (!image) fail(404, 'Image not found.');
    await requireDeveloperPreview(req, res, url, await accounts.workspaceById(image.workspaceId));
    const publicImage = image.public && (await knowledge.visibleTo(image.workspaceId, image.articleId, await helpViewer(req, image.workspaceId)));
    if (!publicImage && !(await agentWorkspace(req, image.workspaceId))) fail(404, 'Image not found.');
    return send(res, 200, (await loadImage(image)).content, image.type);
  }
  if (req.method === 'GET' && (path === '/help' || path === '/help/'))
    return res.writeHead(302, { Location: '/help/' + primaryWorkspace.slug + '/support' }).end();
  async function redirectLegacyArticle() {
    const legacy = req.method === 'GET' && /^\/help\/([a-z0-9-]+)\/([a-z0-9-]+)\/.+$/.exec(path);
    const workspace = legacy && (await accounts.workspaceBySlug(legacy[1]));
    await requireDeveloperPreview(req, res, url, workspace);
    if (!workspace) return false;
    const target = await knowledge.legacyArticleRedirect(workspace, legacy[2], path, url.searchParams.get('lang'));
    if (!target) return false;
    res.writeHead(301, { Location: target, 'Cache-Control': 'no-cache' }).end();
    return true;
  }
  const match = /^\/help\/([a-z0-9-]+)\/([a-z0-9-]+)(?:\/(article|collection)\/(\d+)(\/feedback)?)?\/?$/.exec(path);
  if (!match) {
    if ((await redirectLegacyArticle())) return;
    fail(404, 'Help Center page not found.');
  }
  const [, workspaceSlug, center, section, rawId, feedback] = match;
  const workspace = await accounts.workspaceBySlug(workspaceSlug);
  await requireDeveloperPreview(req, res, url, workspace);
  const id = rawId === undefined ? undefined : Number(rawId);
  if (!workspace || (id !== undefined && (!Number.isSafeInteger(id) || id < 1))) fail(404, 'Help Center page not found.');
  if (req.method === 'POST' && feedback && section === 'article') {
    sameOrigin(req, url);
    limit('help-vote:' + limitAddress(req), 400);
    return send(res, 201, await knowledge.vote(workspace, center, id, await readJson(req), await helpViewer(req, workspace.id)));
  }
  if (req.method !== 'GET' || feedback) fail(405, 'This method is unavailable.');
  if (req.headers['sec-fetch-dest'] === 'document' || !req.headers['sec-fetch-dest']) limit('help:' + limitAddress(req), 4000);
  const options = {
    language: url.searchParams.get('lang'), query: url.searchParams.get('q') || '',
    browserLanguages: req.headers['accept-language'], viewer: await helpViewer(req, workspace.id), record: recorded(req),
    ...(section === 'article' ? { id } : section === 'collection' ? { collection: id } : {}),
  };
  let data;
  try { data = await knowledge.publicContent(workspace, center, options); }
  catch (err) {
    if (err.status === 404 && (await redirectLegacyArticle())) return;
    throw err;
  }
  const page = helpPage(workspace, { ...data, analyticsPreference: helpAnalyticsPreference(req),
    portalAvailable: Boolean(await store.companyPortal.access(workspace.id, options.viewer?.contactId)) });
  if (!options.language) res.setHeader('Vary', 'Accept-Language');
  return send(res, 200, page, 'text/html');
}

async function handleMappedHelp(req, res, binding) {
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'This Help Center only serves published pages.');
  const workspace = await accounts.workspaceBySlug(binding.workspace);
  if (!workspace || workspace.environment === 'developer') fail(404, 'Help Center not found.');
  let route;
  try {
    route = helpDomainRequest(req.url);
  } catch (err) {
    if (err.status === 404 && typeof req.url === 'string' && !/[\\#\s]/.test(req.url)) {
      const sep = req.url.indexOf('?');
      const rawPath = (sep === -1 ? req.url : req.url.slice(0, sep)).replace(/\/$/, '');
      const params = new URLSearchParams(sep === -1 ? '' : req.url.slice(sep));
      const root = helpPath(binding.workspace, binding.center);
      if (rawPath.startsWith('/') && rawPath.length > 1) {
        limit('help-domain:' + binding.hostname + ':' + limitAddress(req), 4000);
        const target = await knowledge.legacyArticleRedirect(workspace, binding.center, root + rawPath, params.get('lang'));
        if (target && target.startsWith(root + '/')) {
          res.writeHead(301, { Location: target.slice(root.length), 'Cache-Control': 'no-cache' }).end();
          return;
        }
      }
    }
    throw err;
  }
  if (route.color) return sendHelpColor(res, route.color);
  if (helpDomainAssets.has(route.path)) return serveAsset(res, route.path);
  if (route.path === '/logo' || route.media) {
    const image = route.media ? (await knowledge.mappedImage(workspace, binding.center, route.media, true)) : (await knowledge.logo(workspace.id, binding.center, false));
    if (!image) fail(404, 'Image not found.');
    return send(res, 200, (await loadImage(image)).content, image.type);
  }
  if (route.authorAvatar) {
    if (!(await store.userAvatars.canServeInHelpCenter(workspace.id, binding.center, route.authorAvatar, false)))
      fail(404, 'Author photo not found.');
    return sendAvatarImage(res, await store.userAvatars.readImage(workspace.id, route.authorAvatar, 'effective'), 'public', /-[gw]\d+$/.test(route.path));
  }
  limit('help-domain:' + binding.hostname + ':' + limitAddress(req), 4000);
  const options = { ...route, browserLanguages: req.headers['accept-language'], publishedCollectionsOnly: true, count: req.method === 'GET',
    record: recorded(req) };
  const data = await knowledge.publicContent(workspace, binding.center, options);
  const domainLinks = helpDomainLinks(binding.workspace, binding.center, {
    appOrigin, aliasOrigins,
    visiblePage: page => knowledge.mappedPageVisible(workspace, binding.center, page),
    visibleImage: token => knowledge.mappedImage(workspace, binding.center, token),
  });
  if (!route.language) res.setHeader('Vary', 'Accept-Language');
  // The first render finds the links and images the page shows; once their visibility is known, the second uses it.
  let page = helpPage(workspace, { ...data, domainLinks });
  if (await domainLinks.settle()) page = helpPage(workspace, { ...data, domainLinks });
  return send(res, 200, page, 'text/html');
}

async function handleAgent(req, res, url) {
  const { pathname: path } = url;
  const { method } = req;
  const auth = await authenticate(req);
  if (!auth) fail(401, 'Sign in to the support desk.');
  const { user, token } = auth;
  sameAccount(req, user);
  if (method !== 'GET') sameOrigin(req, url);
  if (path === '/api/workspaces' && method === 'POST') {
    if ((await store.workspaceSaml.restricted(token))) fail(403, 'Sign in to your PlentyChat account to create a workspace.');
    const { name, environment = 'live' } = await readJson(req);
    if (!['live', 'developer'].includes(environment)) fail(400, 'Choose Live or Developer for the workspace type.');
    const workspaceName = field(name, 70, 'a workspace name');
    limitNewWorkspace(user.id);
    return send(res, 201, await accounts.createWorkspace(workspaceName, user.id, environment));
  }
  const route = /^\/api\/workspaces\/(\d+)(\/.*)$/.exec(path);
  const legacy = path === '/api/inbox' || path.startsWith('/api/inbox/');
  if (!legacy && !route) fail(404, 'Page not found.');
  const workspace = await accounts.workspaceFor(legacy ? 1 : Number(route[1]), user.id, auth.issuedAt);
  if (!workspace) fail(404, 'Workspace not found.');
  const workspaceId = workspace.id;
  const developer = workspace.environment === 'developer';
  const ownAddress = !developer && outbound.email.from && ((await customSender(workspaceId)) || (await workspaceAddress(workspaceId)));
  const workspaceEmail = developer ? { mode: 'unavailable' } : ownAddress ? { ...outbound.email, from: ownAddress } : outbound.email;
  const client = workspaceClient(req, auth);
  requestWorkspace.set(req, { workspace: workspaceId, user: user.id, issuedAt: auth.issuedAt, client });
  await requireWorkspaceAccess(workspaceId, client);
  const sub = legacy ? path.slice('/api'.length) : route[2];
  if (sub === '/logo' && method === 'GET') {
    const image = await store.messengerBrands.workspaceLogo(workspaceId);
    if (!image) fail(404, 'This workspace has no logo.');
    return send(res, 200, (await loadImage(image)).content, image.type);
  }
  const userAvatarRoute = /^\/avatars\/(\d+)(\/info)?$/.exec(sub);
  if (userAvatarRoute) {
    const targetId = Number(userAvatarRoute[1]);
    const infoOnly = Boolean(userAvatarRoute[2]);
    if (!Number.isSafeInteger(targetId) || targetId < 1) fail(404, 'Profile picture not found.');
    const isSelf = targetId === user.id;
    if (infoOnly) {
      if (method !== 'GET') fail(405, 'This method is unavailable.');
      if (!isSelf && workspace.role !== 'owner') fail(403, 'Only workspace owners can manage another teammate’s profile picture.');
      if (!(await accounts.member(workspaceId, targetId))) fail(404, 'Teammate not found in this workspace.');
      return send(res, 200, await store.userAvatars.info(workspaceId, targetId));
    }
    if (method === 'GET') {
      if (!(await store.userAvatars.canServeInWorkspace(workspaceId, targetId))) fail(404, 'Profile picture not found.');
      const rawScope = url.searchParams.get('scope');
      const scope = rawScope === 'workspace' ? 'workspace' : rawScope === 'account' ? 'account' : 'effective';
      return sendAvatarImage(res, await store.userAvatars.readImage(workspaceId, targetId, scope), 'private', url.searchParams.has('v'));
    }
    if (!isSelf && workspace.role !== 'owner') fail(403, 'Only workspace owners can change another teammate’s profile picture.');
    if (method === 'PUT') {
      limit(`workspace-avatar:${workspaceId}:${user.id}`, 30);
      const body = await readJson(req, maxAvatarRequestBytes);
      const scope = body?.scope === 'account' ? 'account' : 'workspace';
      if (scope === 'account') {
        if (!isSelf) fail(403, 'You can only set a workspace-specific photo for another teammate.');
        if ((await store.workspaceSaml.restricted(token))) fail(403, 'Sign in to your PlentyChat account to change your account profile picture.');
        await store.userAvatars.saveAccount(user.id, body?.image ?? body);
        for (const ws of (await accounts.workspaces(user.id))) await broadcast(ws.id);
        return send(res, 200, await store.userAvatars.info(workspaceId, user.id));
      }
      const info = await store.userAvatars.saveWorkspace(workspaceId, user.id, targetId, body?.image ?? body);
      await broadcast(workspaceId);
      return send(res, 200, info);
    }
    if (method === 'DELETE') {
      const rawScope = url.searchParams.get('scope') || (isSelf ? 'effective' : 'workspace');
      if (rawScope === 'workspace') {
        const info = await store.userAvatars.removeWorkspace(workspaceId, user.id, targetId);
        await broadcast(workspaceId);
        return send(res, 200, info);
      }
      if (!isSelf) fail(403, 'You can only remove a workspace-specific photo for another teammate.');
      if ((await store.workspaceSaml.restricted(token))) fail(403, 'Sign in to your PlentyChat account to change your account profile picture.');
      if (rawScope === 'effective') {
        await store.userAvatars.removeWorkspace(workspaceId, user.id, user.id);
        await store.userAvatars.removeAccount(user.id);
      } else if (rawScope === 'account') {
        await store.userAvatars.removeAccount(user.id);
      } else {
        fail(400, 'Choose a valid profile picture scope.');
      }
      for (const ws of (await accounts.workspaces(user.id))) await broadcast(ws.id);
      return send(res, 200, await store.userAvatars.info(workspaceId, user.id));
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/deployment-location' && method === 'GET') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can view the deployment location.');
    return send(res, 200, location);
  }
  if (workspace.seat === 'limited' && !(sub === '/inbox/stream' && method === 'GET' && !url.searchParams.has('tab'))) {
    const threads = store.workspaceTeammates;
    if (sub === '/limited-inbox' && method === 'GET') {
      const query = (url.searchParams.get('q') || '').trim();
      if (query.length>150) fail(400,'Enter a search of up to 150 characters.');
      return send(res, 200, await threads.inbox(workspaceId,user.id,query));
    }
    if (sub === '/limited-inbox/export' && method === 'POST') {
      const { ids, includeNotes = false } = await readJson(req) ?? {};
      if (!Array.isArray(ids) || !ids.length || ids.length>100 || ids.some(id=>!Number.isSafeInteger(id) || id<1) ||
          typeof includeNotes!=='boolean') fail(400,'Select up to 100 conversations to export.');
      const transcript=await store.limitedInboxExport(workspaceId,[...new Set(ids)],user.id,auth.issuedAt,includeNotes);
      if (transcript===null) fail(404,'Some selected conversations are unavailable.');
      res.setHeader('Content-Disposition','attachment; filename="plentychat-conversations.txt"');
      return send(res,200,transcript,'text/plain');
    }
    const selected = /^\/limited-inbox\/(\d+)$/.exec(sub);
    if (!selected) fail(403, 'Your seat can access only your assigned Inbox scope.');
    const id = Number(selected[1]);
    if (!Number.isSafeInteger(id)) fail(404,'Conversation not found.');
    if (!['GET','POST'].includes(method)) fail(405,'This method is unavailable.');
    const note = method==='POST' ? field((await readJson(req,replyRequestLimit))?.note,replyTextLimit,'an internal note') : undefined;
    const conversation=await store.limitedInboxThread(workspaceId,id,user.id,auth.issuedAt,note);
    if (!conversation) fail(404,'Conversation not found.');
    if (method==='POST') await broadcast(workspaceId);
    const { subject, status, messages } = conversation;
    return send(res, method === 'POST' ? 201 : 200, { id, subject, status,
      messages: messages.map(({ id, body, sender, authorName, createdAt }) => ({ id, body, sender, authorName, createdAt })) });
  }
  const teammateScope = /^\/teammates\/(\d+)\/inbox-scope$/.exec(sub);
  if (teammateScope) {
    const subject=Number(teammateScope[1]);
    if (!Number.isSafeInteger(subject) || subject<1) fail(404,'Teammate not found.');
    if (method==='GET') return send(res,200,{scope:await store.workspaceTeammates.inboxScope(workspaceId,user.id,subject),teams:await inboxTeams.list(workspaceId)});
    if (method!=='PUT') fail(405,'This method is unavailable.');
    const { teamId } = await readJson(req) ?? {};
    const scope=await store.workspaceTeammates.setInboxScope(workspaceId,user.id,subject,teamId);
    await broadcast(workspaceId,'inbox',subject);
    return send(res,200,{scope});
  }
  const teammate = /^\/teammates\/(\d+)(\/revoke-sessions)?$/.exec(sub);
  if (teammate) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage teammate access.');
    const id = Number(teammate[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Teammate not found.');
    const offboard = method === 'DELETE' && !teammate[2];
    if (!offboard && !(method === 'POST' && teammate[2])) fail(405, 'This method is unavailable.');
    const result = await store.workspaceTeammates.manage(workspaceId, user.id, id, offboard);
    endWorkspaceStreams(workspaceId, 'workspace-access-ended', id);
    broadcastClaudeRecheck({ userId: id });
    await broadcast(workspaceId);
    return send(res, 200, result);
  }
  if (sub === '/workspace-removal' && method === 'DELETE') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can delete this workspace.');
    const { confirmation } = await readJson(req);
    if ((await mailboxes.address(workspaceId))) fail(409, 'Disconnect the configured email inbox before deleting this workspace.');
    const connectedDomains = (await customDomains?.providerIds(workspaceId)) ?? [];
    const sendingDomain = sendingDomains && (await store.sendingDomains.get(workspaceId));
    if (workspaceId !== 1 && confirmation === workspace.slug) await store.selfHostedPro?.prepareRemoval(workspaceId);
    await store.workspaceRemoval.deleteWorkspace(workspaceId, user.id, confirmation);
    if (connectedDomains.length) await customDomains.forget(connectedDomains);
    if (sendingDomain) void sendingDomains.forget(workspaceId, sendingDomain.domain);
    endWorkspaceStreams(workspaceId, 'workspace-removed');
    broadcastClaudeRecheck({ workspaceId });
    return send(res, 200, await sessionPayload(req, url, user));
  }
  const billingRoute = /^\/billing(?:\/(profile|invoices|alerts)(?:\/(\d+)(\/copy)?)?)?$/.exec(sub);
  const planRoute = /^\/billing\/plan\/(checkout|confirm|portal)$/.exec(sub);
  if (sub === '/sms-preferences' || sub.startsWith('/sms-preferences/')) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage SMS topics.');
    const { smsPreferences } = store;
    res.setHeader('Cache-Control', 'private, no-store');
    if (method === 'GET') {
      if (sub === '/sms-preferences') return send(res, 200, { topics: await smsPreferences.topics(workspaceId), relay: Boolean((await store.smsRelay.sender(workspaceId))) });
      if (sub === '/sms-preferences/contacts')
        return send(res, 200, { contacts: await smsPreferences.search(workspaceId, (url.searchParams.get('q') || '').trim()) });
      if (sub === '/sms-preferences/eligibility') {
        const id = Number(url.searchParams.get('topic'));
        if (!Number.isSafeInteger(id) || id<1) fail(400, 'Choose an SMS topic.');
        return send(res, 200, await smsPreferences.eligibility(workspaceId, id));
      }
    }
    if (sub === '/sms-preferences/start' && method === 'POST') {
      const id = await store.smsRelay.start(workspaceId, user.id, await readJson(req, 12_000));
      await broadcast(workspaceId);
      return send(res, 201, { id });
    }
    if (method !== 'POST' || !['topics','links'].includes(sub.slice('/sms-preferences/'.length)))
      fail(405, 'This action is unavailable.');
    const input = await readJson(req, 3000);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only workspace owners can manage SMS topics.');
    return send(res, 201, sub.endsWith('/topics') ? (await smsPreferences.add(workspaceId, user.id, input))
      : (await smsPreferences.issue(workspaceId, user.id, input?.contactId)));
  }
  if (sub === '/report-archive' || sub === '/report-archive/run') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can export to the report archive.');
    const { reportArchive } = store;
    res.setHeader('Cache-Control', 'private, no-store');
    if (method === 'GET' && sub === '/report-archive') return send(res, 200, await reportArchive.view(workspace));
    const run = sub.endsWith('/run');
    if (method !== (run ? 'POST' : 'PUT')) fail(405, 'This action is unavailable.');
    const input = await readJson(req, 3_000);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only workspace owners can export to the report archive.');
    if (!run) return send(res, 200, await reportArchive.configure(workspace, user.id, input));
    limit(`report-archive:${workspaceId}`, 10);
    return send(res, 201, await reportArchive.run(workspace, user.id, input));
  }
  if (['/mobile-notification', '/mobile-notification/payload'].includes(sub)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage native push tests.');
    const { mobileNotifications } = store;
    res.setHeader('Cache-Control', 'private, no-store');
    if (method === 'GET') {
      if (sub === '/mobile-notification') return send(res, 200, await mobileNotifications.read(workspaceId));
      res.setHeader('Content-Disposition', 'attachment; filename="bettercom-test.apns"');
      return send(res, 200, await mobileNotifications.payload(workspace));
    }
    if (method !== 'PUT' || sub.endsWith('/payload')) fail(405, 'This action is unavailable.');
    const input = await readJson(req, 4_000);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only workspace owners can manage native push tests.');
    return send(res, 200, await mobileNotifications.save(workspaceId, user.id, input));
  }
  if (sub === '/mobile-onboarding' || sub === '/mobile-onboarding/publish') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage mobile onboarding.');
    const { mobileOnboarding } = store;
    res.setHeader('Cache-Control', 'private, no-store');
    if (method === 'GET' && sub === '/mobile-onboarding') return send(res, 200, await mobileOnboarding.view(workspaceId));
    if (method !== 'PUT') fail(405, 'This action is unavailable.');
    const input = await readJson(req, 12_000);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only workspace owners can manage mobile onboarding.');
    return send(res, 200, sub === '/mobile-onboarding'
      ? (await mobileOnboarding.save(workspaceId, user.id, input)) : (await mobileOnboarding.publish(workspaceId, user.id, input)));
  }
  if (planRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage billing and usage.');
    if (method !== 'POST') fail(405, 'This action is unavailable.');
    const input = await readJson(req, 2_000);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only workspace owners can manage billing and usage.');
    const { selfHostedPro } = store;
    if (selfHostedPro) {
      limit(`pro-license:${workspaceId}`, 60);
      if (planRoute[1] === 'checkout') {
        const page = await selfHostedPro.checkout(workspaceId, user.id);
        return send(res, 200, page ? { url: page } : { plan: await planView(workspaceId) });
      }
      if (planRoute[1] === 'portal') return send(res, 200, { url: await selfHostedPro.portal(workspaceId) });
      await selfHostedPro.refresh(workspaceId, user.id);
      return send(res, 200, await planView(workspaceId));
    }
    if (!stripe) fail(503, 'Upgrades aren’t available on this server yet.');
    const { workspacePlans } = store;
    const billingPage = `${appOrigin || url.origin}/desk/settings?section=workspace&setting=billing&workspace=${workspaceId}`;
    const action = planRoute[1];
    if (action === 'checkout') {
      const current = await workspacePlans.summary(workspaceId);
      if (current.plan === 'pro') fail(409, current.complimentary ? 'This workspace already has Pro at no charge.'
        : 'This workspace is already on Pro. Use Manage subscription to change it.');
      const customer = (await workspacePlans.customerFor(workspaceId)) ?? (await workspacePlans.linkCustomer(workspaceId,
        (await stripe.createCustomer({ workspaceId, email: user.email, name: workspace.name, origin: appOrigin || url.origin })).id));
      // A subscription PlentyChat hasn't heard about yet (its webhook is late) is linked instead of sold twice.
      const existing = (await stripe.proSubscriptions(customer)).find(subscription => payingStatuses.has(subscription.status));
      if (existing) {
        await applySubscription(workspaceId, existing, user.id);
        fail(409, 'This workspace already has a Pro subscription in Stripe. Reload Billing to see it.');
      }
      await stripe.expireOpenCheckouts(customer);
      const session = await stripe.createCheckout({ customer, workspaceId,
        successUrl: billingPage + '&checkout={CHECKOUT_SESSION_ID}', cancelUrl: billingPage });
      return send(res, 200, { url: session.url });
    }
    if (action === 'portal') {
      const customer = await workspacePlans.customerFor(workspaceId);
      if (!customer) fail(409, 'This workspace has no Stripe subscription to manage.');
      return send(res, 200, { url: (await stripe.createPortal({ customer, returnUrl: billingPage })).url });
    }
    // Back from Stripe Checkout: the plan changes now, without waiting for Stripe's webhook.
    if (typeof input.sessionId !== 'string' || !checkoutSessionPattern.test(input.sessionId)) fail(400, 'This checkout link is not valid.');
    const session = await stripe.retrieveCheckout(input.sessionId);
    if (session.client_reference_id !== String(workspaceId)) fail(404, 'This checkout belongs to another workspace.');
    const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
    if (session.status === 'complete' && subscriptionId) {
      const subscription = await stripe.retrieveSubscription(subscriptionId);
      if (stripe.sellsPro(subscription)) await applySubscription(workspaceId, subscription, user.id);
    }
    return send(res, 200, await planView(workspaceId));
  }
  if (billingRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage billing and usage.');
    const { workspaceBilling } = store;
    const [, section, rawId, copy] = billingRoute;
    const invoiceId = rawId ? Number(rawId) : null;
    res.setHeader('Cache-Control', 'private, no-store');
    if (method === 'GET' && !section) {
      await store.selfHostedPro?.refreshPending(workspaceId, () => broadcast(workspaceId, 'ai-agent'));
      return send(res, 200, { ...await workspaceBilling.view(workspaceId), plan: await planView(workspaceId) });
    }
    if (method === 'GET' && section === 'invoices' && Number.isSafeInteger(invoiceId) && invoiceId > 0) {
      const invoice = await workspaceBilling.findInvoice(workspaceId, invoiceId);
      if (!copy) return send(res, 200, invoice);
      const amount = new Intl.NumberFormat('en', { style: 'currency', currency: invoice.currency, currencyDisplay: 'code' })
        .format(invoice.totalMinor / 100);
      res.setHeader('Content-Disposition', `attachment; filename="invoice-${invoiceId}.txt"`);
      return send(res, 200, [`Invoice ${invoice.number}`, `Issued ${invoice.issuedOn}`,
        `Billing period ${invoice.startsOn} to ${invoice.endsOn}`, `Total ${amount}`].join('\n') + '\n', 'text/plain');
    }
    const writes = { profile: 'PUT', invoices: 'POST', alerts: 'PUT' };
    if (!section || rawId || method !== writes[section]) fail(405, 'This action is unavailable.');
    const input = await readJson(req, 5_000);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only workspace owners can manage billing and usage.');
    if (section === 'profile') return send(res, 200, await workspaceBilling.setProfile(workspaceId, user.id, input));
    if (section === 'invoices') return send(res, 201, await workspaceBilling.record(workspaceId, user.id, input));
    const result = await workspaceBilling.setAlert(workspaceId, user.id, input?.channel, input?.threshold);
    if (result.alert) await publishUsageAlert(result.alert);
    return send(res, 200, result.view);
  }
  if (sub === '/workspace-security/redaction') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage content redaction.');
    if (method === 'GET') return send(res, 200, await store.conversationRedaction.read(workspaceId));
    if (method === 'PATCH') return send(res, 200, await store.conversationRedaction.save(workspaceId, user.id, await readJson(req)));
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/workspace-security/audiences') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage campaign audience restrictions.');
    if (method === 'GET') return send(res, 200, await store.outboundAudiencePolicy.read(workspaceId));
    if (method === 'PATCH') return send(res, 200, await store.outboundAudiencePolicy.save(workspaceId, user.id, await readJson(req)));
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/workspace-security/attachments') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage attachment settings.');
    if (method === 'GET') return send(res, 200, await store.attachmentSafety.read(workspaceId));
    if (method === 'PATCH') {
      const result = await store.attachmentSafety.save(workspaceId, user.id, await readJson(req));
      await broadcast(workspaceId);
      return send(res, 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/workspace-security/chat-uploads') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage Messenger uploads.');
    if (method === 'GET') return send(res, 200, await store.chatAttachmentPolicy.view(workspace, user.id));
    if (method === 'PATCH') {
      const result = await store.chatAttachmentPolicy.save(workspace, user.id, await readJson(req));
      await broadcast(workspaceId);
      return send(res, 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (['/workspace-security', '/workspace-security/audit', '/workspace-security/review'].includes(sub)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can view or manage security settings.');
    if (method === 'GET') {
      if (sub === '/workspace-security') return send(res, 200, await workspaceSecurity.read(workspaceId));
      if (sub === '/workspace-security/review') return send(res, 200, await workspaceSecurity.review(workspaceId));
      return send(res, 200, await workspaceSecurity.findAudit(workspaceId, url.searchParams.get('q') ?? '',
        Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER)));
    }
    if (method === 'PATCH' && sub === '/workspace-security') {
      const policy = await workspaceSecurity.save(workspaceId, user.id, await readJson(req), client);
      processEvents.share({ kind: 'recheck', workspace: workspaceId });
      await endRefusedStreams(workspaceId);
      broadcastClaudeRecheck({ workspaceId, recheck: true });
      return send(res, 200, policy);
    }
    fail(405, 'This method is unavailable.');
  }
  const lookup = id => store.conversation(workspaceId, id, user.id);
  const voiceNote = /^\/inbox\/(\d+)\/voice-notes(?:\/(\d+))?$/.exec(sub);
  if (voiceNote) {
    const thread = Number(voiceNote[1]);
    const message = voiceNote[2] === undefined ? null : Number(voiceNote[2]);
    if (!Number.isSafeInteger(thread) || thread < 1 ||
      (message !== null && (!Number.isSafeInteger(message) || message < 1)) || (await lookup(thread))?.channel !== 'whatsapp')
      fail(404, 'Voice note unavailable.');
    if (method === 'GET' && message !== null)
      return sendRelayVoiceAudio(res, await store.channelRelayVoiceNotes.desk(workspaceId, thread, message));
    if (method === 'POST' && message === null) {
      limit(`voice-note:${workspaceId}:${thread}:${user.id}`, 30);
      const input = await readRelayVoiceNote(req);
      if ((await accounts.workspaceFor(workspaceId, user.id, auth.issuedAt))?.seat !== 'full') fail(404, 'Voice note unavailable.');
      await requireWorkspaceAccess(workspaceId, client);
      const updated = await store.sendRelayVoiceNote(workspaceId, thread, user.id, input);
      if (!updated) fail(404, 'Voice note unavailable.');
      await broadcast(workspaceId);
      return send(res, 201, updated);
    }
    fail(405, 'Choose a voice note action.');
  }
  const metaSettings = /^\/meta-channels(?:\/(start|pages|meta-(?:fb|ig)-\d{1,30}))?$/.exec(sub);
  if (metaSettings) {
    if (!store.metaChannels.available) fail(404, 'Facebook and Instagram aren’t set up on this server.');
    if (workspace.role !== 'owner' || workspace.environment === 'developer')
      fail(403, 'Only live workspace owners can connect Facebook and Instagram.');
    const origin = authenticationOrigin(req, url);
    if (!origin) fail(404, 'Facebook and Instagram need the configured HTTPS address.');
    const proof = metaProof(req);
    const session = sessionToken(req);
    // The Meta app is the server's: only the installation's own workspace sees its webhook and redirect settings.
    if (!metaSettings[1] && method === 'GET') return send(res, 200, { ...await (store.metaChannels).status(workspace, workspaceId === 1 ? origin : null),
      pages: await (store.metaChannels).choices(proof, session, workspaceId, user.id), workflows: await store.workflows.inboxChoices(workspaceId, 'chat') });
    if (metaSettings[1] === 'start' && method === 'POST') {
      limit('meta-start:' + user.id, 30);
      const flow = (store.metaChannels).start({ workspaceId, userId: user.id, session, origin });
      metaCookie(res, origin, flow.proof, 900);
      return send(res, 200, { destination: flow.destination });
    }
    if (metaSettings[1] === 'pages' && method === 'POST') {
      limit('meta-connect:' + user.id, 30);
      const input = await readJson(req, 2_000);
      const result = await (store.metaChannels).connect(workspace, user.id, proof, session, origin,
        { pageId: String(input.pageId ?? ''), facebook: input.facebook, instagram: input.instagram });
      metaCookie(res, origin, '', 0);
      return send(res, 200, result);
    }
    if (metaSettings[1]?.startsWith('meta-') && method === 'DELETE')
      return send(res, 200, await (store.metaChannels).disconnect(workspace, user.id, metaSettings[1]));
    fail(405, 'This Facebook and Instagram action is unavailable.');
  }
  const relaySettings = /^\/channel-relays(?:\/([a-z0-9-]{1,70})(\/outbound)?)?$/.exec(sub);
  if (relaySettings) {
    if (workspace.role !== 'owner' || workspace.environment === 'developer')
      fail(403, 'Only live workspace owners can configure channel relays.');
    if (!relaySettings[1] && method === 'GET') return send(res, 200, { relays: await store.channelRelay.catalog(workspace),
      workflows: await store.workflows.inboxChoices(workspaceId, 'chat') });
    if (relaySettings[2] && method === 'GET') return send(res, 200, await store.channelRelay.outboundOptions(workspace, relaySettings[1]));
    if (relaySettings[2] && method === 'POST') {
      const result = await store.channelRelay.launch(workspace, user.id, relaySettings[1], await readJson(req, 2000));
      await broadcast(workspaceId);
      return send(res, result.repeated ? 200 : 201, result);
    }
    if (relaySettings[1] && !relaySettings[2] && method === 'PATCH') {
      const relays = await store.channelRelay.configure(workspace, user.id, relaySettings[1], await readJson(req, 26_000));
      await broadcast(workspaceId);
      return send(res, 200, { relays });
    }
    fail(405, 'This relay setting is unavailable.');
  }
  const relayTemplate = /^\/inbox\/(\d+)\/relay-template$/.exec(sub);
  if (relayTemplate) {
    if (method !== 'POST') fail(405, 'Use POST to send a relay template.');
    const id = Number(relayTemplate[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Conversation not found.');
    const result = await store.sendRelayTemplate(workspaceId, id, user.id, await readJson(req, 2_000));
    if (!result) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    return send(res, 201, result);
  }
  if (!callsEnabled && callPath.test(sub)) fail(404, 'Page not found.');
  if (sub === '/inbox/browser-line' && method === 'GET') {
    const enabled = Boolean((await store.browserPhoneLine.read(workspaceId)).enabled);
    return send(res, 200, { entries: [...await messengerCalls.lineQueue(workspaceId, user.id), ...await store.browserPhoneLine.callbacks(workspaceId, user.id)], enabled });
  }
  if (sub === '/reports/calls/browser-line') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can configure the browser support line.');
    if (method === 'GET') return send(res, 200, { ...await store.browserPhoneLine.read(workspaceId), teams: await inboxTeams.list(workspaceId),
      publicPath: '/browser-line/' + encodeURIComponent(workspace.slug) });
    if (method === 'PATCH') {
      const saved = await store.browserPhoneLine.save(workspaceId, await readJson(req, 14_000));
      await broadcast(workspaceId, 'call');
      return send(res, 200, saved);
    }
    fail(405, 'Choose a browser support line settings action.');
  }
  const supervise = /^\/reports\/calls\/([a-f0-9-]{36})\/supervision$/.exec(sub);
  if (supervise) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can supervise calls.');
    if (!['GET', 'POST'].includes(method)) fail(405, 'Choose a supervision action.');
    const input = method === 'POST' ? await readJson(req, 26_000) : undefined;
    if (method === 'POST') limit(`call-supervision:${workspaceId}:${user.id}`, 100);
    return send(res, 200, await messengerCalls.supervise(workspaceId, supervise[1], user, url.searchParams.get('peer'), method, input));
  }
  const participate = /^\/inbox\/calls\/([a-f0-9-]{36})\/participation$/.exec(sub);
  if (participate) {
    if (!['GET', 'POST'].includes(method)) fail(405, 'Choose a call participant action.');
    const input = method === 'POST' ? await readJson(req, 26_000) : undefined;
    if (method === 'POST') limit(`call-participation:${workspaceId}:${user.id}`, 100);
    const result = await messengerCalls.supervise(workspaceId, participate[1], user, url.searchParams.get('peer'), method, input, true);
    if (input?.action === 'guest_connected') await broadcast(workspaceId);
    return send(res, 200, result);
  }
  if (['/reports/calls', '/reports/calls/tabs', '/reports/calls/pin', '/reports/calls/recording', '/reports/calls/requests'].includes(sub)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can access call operations.');
    const operations = store.messengerCallOperations;
    if (sub === '/reports/calls' && method === 'GET') {
      const value = url.searchParams.get('team');
      const team = value === null ? null : Number(value);
      if (team !== null && (!Number.isSafeInteger(team) || team < 1)) fail(400, 'Choose a valid team.');
      return send(res, 200, { ...await operations.data(workspaceId, user.id, team),
        recording: await store.messengerCallRecordings.settings(workspaceId), requests: await store.messengerCallSettings.settings(workspaceId) });
    }
    if (sub === '/reports/calls/tabs' && method === 'POST')
      return send(res, 200, await operations.save(workspaceId, user.id, await readJson(req, 5000)));
    if (sub === '/reports/calls/pin' && method === 'POST') {
      const { id, teammate } = await readJson(req, 5000);
      if (typeof id !== 'string' || id.length > 40) fail(400, 'Choose a waiting call.');
      const thread = await messengerCalls.pin(workspaceId, id, teammate);
      await broadcast(workspaceId);
      if (thread) await broadcast(workspaceId, 'call', null, { thread });
      return send(res, 200, { id, teammate });
    }
    if (sub === '/reports/calls/requests' && method === 'PATCH')
      return send(res, 200, await store.messengerCallSettings.save(workspaceId, user.id, await readJson(req, 1_000)));
    if (sub === '/reports/calls/recording' && method === 'PATCH') {
      const saved = await store.messengerCallRecordings.configure(workspaceId, await readJson(req, 4000));
      if (!saved.enabled) messengerCalls.disableRecording(workspaceId);
      return send(res, 200, saved);
    }
    fail(405, 'This call operations action is unavailable.');
  }
  const recording = /^\/inbox\/(\d+)\/call-recordings(?:\/([a-f0-9-]{36})(\/audio)?)?$/.exec(sub);
  if (recording) {
    const thread = Number(recording[1]);
    const [, , id, file] = recording;
    if (!Number.isSafeInteger(thread) || thread < 1 || !(await lookup(thread))) fail(404, 'Conversation not found.');
    const visible = [workspaceId, thread, user.id, workspace.role === 'owner'];
    const recordings = store.messengerCallRecordings;
    if (method === 'GET' && !id) return send(res, 200, { recordings: await recordings.list(...visible) });
    if (method === 'GET' && file) {
      const recorded = await recordings.audio(...visible, id);
      if (!recorded) fail(404, 'Recording not found.');
      const audio = Buffer.from((await store.storedFiles.load(recorded)).content);
      res.writeHead(200, { 'Content-Type': 'audio/webm', 'Content-Length': audio.length,
        'Content-Disposition': 'inline; filename="messenger-call.webm"', 'Cross-Origin-Resource-Policy': 'same-origin' });
      return res.end(audio);
    }
    if (method === 'PATCH' && id && !file) {
      const { transcript } = await readJson(req, 125_000);
      const saved = await recordings.transcript(...visible, id, transcript);
      if (!saved) fail(404, 'Recording not found.');
      return send(res, 200, saved);
    }
    fail(405, 'This recording action is unavailable.');
  }
  const call = /^\/inbox\/(\d+)\/call(\/recording)?$/.exec(sub);
  if (call) {
    const thread = Number(call[1]);
    if (!Number.isSafeInteger(thread) || thread < 1) fail(404, 'Conversation not found.');
    if (call[2]) {
      if (method !== 'POST') fail(405, 'Upload audio using POST.');
      const room = await store.messengerCallScope(workspaceId, thread, user.id, true);
      if (!room) fail(404, 'Conversation not found.');
      limit(`call-audio:${workspaceId}:${thread}:${user.id}`, 15);
      const scope = { workspace: workspaceId, thread, ...room, teammate: user.id };
      const keys = ['peer', 'id', 'consent'].map(key => url.searchParams.get(key));
      await messengerCalls.authorizeRecording(scope, ...keys);
      const bytes = await readCallAudio(req);
      if ((await accounts.workspaceFor(workspaceId, user.id, auth.issuedAt))?.seat !== 'full' ||
          (await store.messengerCallScope(workspaceId, thread, user.id, true))?.contact !== scope.contact)
        fail(404, 'Conversation not found.');
      return send(res, 201, await messengerCalls.saveRecording(scope, ...keys, bytes));
    }
    return handleMessengerCall(req, res, url, workspaceId, thread, user.id, true);
  }
  const schedulingBooking = /^\/inbox\/(\d+)\/scheduling\/(\d+)$/.exec(sub);
  if (schedulingBooking) {
    if (method !== 'DELETE') fail(405, 'Use DELETE to cancel a booking.');
    const [, rawThread, rawBooking] = schedulingBooking;
    const thread = Number(rawThread);
    const booking = Number(rawBooking);
    if (![thread, booking].every(value => Number.isSafeInteger(value) && value > 0))
      fail(404, 'This appointment is unavailable.');
    const updated = await store.cancelInboxBooking(workspaceId, thread, user.id, booking, auth.issuedAt);
    await broadcast(workspaceId);
    return send(res, 200, updated);
  }
  const orderRoute = /^\/inbox\/(\d+)\/orders(?:\/(settings|(\d+)\/replacement))?$/.exec(sub);
  if (orderRoute) {
    const [, rawThread, operation, rawOrder] = orderRoute;
    const thread = Number(rawThread);
    const order = rawOrder === undefined ? null : Number(rawOrder);
    if (![thread, ...(order === null ? [] : [order])].every(value => Number.isSafeInteger(value) && value > 0))
      fail(404, 'This order action is unavailable.');
    const action = operation === 'settings' ? 'configure' : order === null ? 'create' : 'replace';
    if (method !== (action === 'configure' ? 'PATCH' : 'POST')) fail(405, 'This order action is unavailable.');
    limit('local-order:' + workspaceId + ':' + user.id, 60);
    const saved = await store.writeInboxOrder(workspaceId, thread, user.id, auth.issuedAt, action, order, await readJson(req, 24_000));
    await broadcast(workspaceId);
    return send(res, action === 'configure' || saved.result?.repeated ? 200 : 201, saved);
  }
  const crmRoute = /^\/inbox\/(\d+)\/crm\/(sync|cases)$/.exec(sub);
  if (crmRoute) {
    const [, rawThread, action] = crmRoute;
    const thread = Number(rawThread);
    if (!Number.isSafeInteger(thread) || thread < 1) fail(404, 'Conversation not found.');
    if (method !== 'POST') fail(405, 'Use POST for CRM actions.');
    limit('inbox-crm:' + workspaceId + ':' + user.id, 60);
    const result = await store.writeInboxCrm(workspaceId, thread, user.id, auth.issuedAt, action, await readJson(req, 4000));
    await broadcast(workspaceId);
    return send(res, action === 'sync' || result.repeated ? 200 : 201, result);
  }
  const webhook = /^\/event-webhooks(?:\/(\d+))?$/.exec(sub);
  if (webhook) {
    if (!eventWebhooksEnabled) fail(404, 'Page not found.');
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage event subscriptions.');
    const id = webhook[1] ? Number(webhook[1]) : null;
    if (id!==null && (!Number.isSafeInteger(id) || id<1)) fail(404, 'Webhook not found.');
    res.setHeader('Cache-Control','private, no-store');
    if (method==='GET') return send(res,200,id===null ? (await store.workspaceWebhooks.catalog(workspaceId)) :
      {deliveries:await store.workspaceWebhooks.deliveries(workspaceId,id)});
    if (method==='POST' && id===null)
      return send(res,201,await store.workspaceWebhooks.add(workspaceId,user.id,await readJson(req,5_000)));
    if (method==='PATCH' && id!==null) {
      const {active}=await readJson(req,5_000) ?? {};
      return send(res,200,await store.workspaceWebhooks.setActive(workspaceId,user.id,id,active));
    }
    fail(405, 'This method is unavailable.');
  }
  const connector = /^\/data-connectors(?:\/(\d+)(?:\/(authorization|test))?)?$/.exec(sub);
  if (connector) {
    if (!dataConnectorsEnabled) fail(404, 'Page not found.');
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage data connectors.');
    const id = connector[1] === undefined ? undefined : Number(connector[1]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'This data connector is unavailable.');
    const action = connector[2];
    const connectors = store.dataConnectors;
    res.setHeader('Cache-Control', 'private, no-store');
    if (method === 'GET' && id === undefined) return send(res, 200, await connectors.list(workspace));
    const editing = !action && (method === 'POST' && id === undefined || method === 'PATCH' && id !== undefined);
    const accessChange = action === 'authorization' && method === 'POST';
    const testLookup = action === 'test' && method === 'POST';
    if (!(editing || accessChange || testLookup || (!action && method === 'DELETE' && id !== undefined)))
      fail(405, 'This method is unavailable.');
    if (testLookup) limit(`data-connector-test:${workspaceId}`, 60);
    const input = await readJson(req, editing ? 10_000 : testLookup ? 2_000 : 500);
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Enter connector details.');
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Workspace connector access changed.');
    if (editing) return send(res, id === undefined ? 201 : 200, await connectors.save(workspace, user.id, id, input));
    if (!action && method === 'DELETE' && id !== undefined) {
      await connectors.remove(workspace, user.id, id, input.revision);
      return send(res, 200, {});
    }
    if (accessChange) return send(res, 200, await connectors.authorize(workspace, user.id, id, input));
    const result = await connectors.test(workspace, id, input);
    if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Workspace connector access changed.');
    return send(res, 200, result);
  }
  if (sub === '/custom-object-types') {
    if (method === 'GET') return send(res, 200, { types: await store.customObjects.types(workspaceId) });
    if (method === 'POST') {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can define custom object types.');
      const result = await store.customObjects.createType(workspaceId, await readJson(req, 16_000));
      await broadcast(workspaceId);
      return send(res, 201, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/demo-oauth') {
    if (!developer || workspace.role !== 'owner') fail(403, 'Only a developer workspace owner can manage its test application.');
    if (!demoOAuthAvailable(req, url)) return send(res, 200, { configured: false });
    if (method === 'GET') return send(res, 200, { configured: true, ...await store.demoOAuth.status(workspaceId) });
    if (method === 'DELETE') {
      await store.demoOAuth.revoke(workspaceId, user.id);
      return send(res, 200, { configured: true, ...await store.demoOAuth.status(workspaceId) });
    }
    fail(405, 'This method is unavailable.');
  }
  const claudeRoute = /^\/claude-connector(?:\/(grants|tokens)(?:\/(\d+))?)?$/.exec(sub);
  if (claudeRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage the Claude connector.');
    const [, kind, rawTargetId] = claudeRoute;
    const effectiveOrigin = claudeEffectiveOrigin(url);
    const mcpUrl = `${effectiveOrigin}/mcp`;
    if (!kind && method === 'GET') {
      const access = await store.claudeConnector.listAccess(workspaceId);
      return send(res, 200, {
        mcpUrl,
        claudeCodeCommand: `claude mcp add --transport http plentychat ${mcpUrl}`,
        localOriginWarning: !effectiveOrigin.startsWith('https://'),
        ...access,
      });
    }
    if (kind === 'tokens' && !rawTargetId && method === 'POST') {
      const body = await readJson(req, 2_000);
      const restricted = auth.token ? await store.workspaceSaml.restricted(auth.token) : false;
      const samlRevision = await store.workspaceSaml.enforcedRevision(workspaceId);
      const created = await store.claudeConnector.createPersonalToken(workspaceId, user.id, {
        name: body?.name,
        allOwned: !restricted && samlRevision === null && Boolean(body?.allOwned),
        samlRevision,
        scope: body?.scope,
      });
      return send(res, 201, created);
    }
    if (kind === 'grants' && rawTargetId && method === 'DELETE') {
      const targetId = Number(rawTargetId);
      if (!Number.isSafeInteger(targetId) || targetId < 1) fail(404, 'Claude connection not found.');
      const result = await store.claudeConnector.revokeGrantById(targetId, workspaceId, user.id);
      broadcastClaudeRecheck({ grantId: targetId });
      return send(res, 200, result);
    }
    if (kind === 'tokens' && rawTargetId && method === 'DELETE') {
      const targetId = Number(rawTargetId);
      if (!Number.isSafeInteger(targetId) || targetId < 1) fail(404, 'Claude connector token not found.');
      const result = await store.claudeConnector.revokePersonalTokenById(targetId, workspaceId, user.id);
      broadcastClaudeRecheck({ tokenId: targetId });
      return send(res, 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  const provisioning = /^\/scim(?:\/(groups)\/([a-f\d-]{36}))?$/.exec(sub);
  if (provisioning) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage SCIM provisioning.');
    const service = store.workspaceScim;
    const result = data => ({ ...data, endpoint: (apiOrigin || appOrigin || url.origin) + `/scim/v2/${workspace.slug}` });
    if (method === 'GET' && !provisioning[2]) return send(res, 200, result(await service.settings(workspaceId)));
    if (method === 'POST' && !provisioning[2]) {
      const { enabled } = await readJson(req, 500);
      return send(res, 200, result(await service.key(workspaceId, user.id, enabled)));
    }
    if (method === 'PATCH' && provisioning[2]) {
      const { mapping } = await readJson(req, 500);
      const changed = await service.mapping(workspaceId, user.id, provisioning[2], mapping);
      broadcastClaudeRecheck({ workspaceId, recheck: true });
      await broadcast(workspaceId);
      return send(res, 200, result(changed));
    }
    fail(405, 'This method is unavailable.');
  }
  const samlSettings = /^\/saml(?:\/(bind|enforce))?$/.exec(sub);
  if (samlSettings) {
    if (workspace.role !== 'owner' || !auth.token) fail(403, 'Only workspace owners can manage SAML from Desk.');
    const origin = samlOrigin(req, url);
    const settings = store.workspaceSaml;
    const action = samlSettings[1];
    if (method === 'GET' && !action) return send(res, 200, await settings.settings(workspace, origin, token));
    if (method !== 'POST') fail(405, 'This method is unavailable.');
    const input = await readJson(req, 10_000);
    if (action === 'bind') await settings.bind(workspaceId, user.id, input);
    else if (action === 'enforce') await settings.enforce(workspaceId, user.id, token, input.enabled);
    else await settings.configure(workspaceId, user.id, input, origin.startsWith('http:'));
    broadcastClaudeRecheck({ workspaceId });
    await broadcast(workspaceId);
    return send(res, 200, await settings.settings(workspace, origin, token));
  }
  const customObject = /^\/contacts\/(\d+)\/related-records(?:\/(\d+))?$/.exec(sub);
  if (customObject) {
    const contactId = Number(customObject[1]);
    const recordId = customObject[2] === undefined ? null : Number(customObject[2]);
    if (method === 'GET' && recordId === null)
      return send(res, 200, await store.customObjects.forContact(workspaceId, contactId, Number(url.searchParams.get('offset') ?? 0)));
    if ((method === 'POST' && recordId === null) || (method === 'PATCH' && recordId !== null)) {
      const result = await store.customObjects.save(workspaceId, contactId, recordId, await readJson(req, 24_000));
      await broadcast(workspaceId);
      return send(res, recordId === null ? 201 : 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/outbound-smart-links') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can create Outbound links.');
    if (method !== 'GET') fail(405, 'This method is unavailable.');
    const query = url.searchParams.get('q') || '';
    if (query.length > 150) fail(400, 'Search up to 150 characters.');
    const checklists = (await store.engagement.checklistLinks(workspaceId, query)).map(({ slug, title, description }) => ({
      type: 'checklist', title, description, path: '/chat?engagement=' + slug + (workspaceId === 1 ? '' : '&workspace=' + workspace.slug),
    }));
    const articles = (await knowledge.share(workspace, query, true)).map(({ title, description, path }) => ({ type: 'article', title, description, path }));
    return send(res, 200, { links: [...checklists, ...await store.siteGuides.shareLinks(workspaceId, query), ...articles] });
  }
  const workforceRoute = /^\/workforce(?:\/([a-z-]+))?(?:\/(\d+))?$/.exec(sub);
  if (workforceRoute) {
    const [, resource, part] = workforceRoute;
    const id = part ? Number(part) : null;
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Workforce record not found.');
    const { workforce } = store;
    const date = url.searchParams.get('date') ?? new Date().toISOString().slice(0, 10);
    const days = Number(url.searchParams.get('days') ?? 7);
    if (resource === 'my-schedule' && method === 'GET' && id === null)
      return send(res, 200, await workforce.schedule(workspaceId, user.id, date, days));
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage Workforce.');
    if (!resource && method === 'GET') return send(res, 200, await workforce.catalog(workspaceId));
    if (resource === 'schedule' && id === null && method === 'GET')
      return send(res, 200, await workforce.schedule(workspaceId, null, date, days));
    if (resource === 'schedule-export' && id === null && method === 'GET')
      return send(res, 200, await workforce.scheduleCsv(workspaceId, date, days), 'text/csv');
    if (resource === 'forecast' && id !== null && method === 'GET')
      return send(res, 200, await workforce.forecast(workspaceId, id, date));
    if (resource === 'performance' && id !== null && method === 'GET')
      return send(res, 200, await workforce.performance(workspaceId, id, date));
    if ((method === 'POST' && id === null) || (method === 'PATCH' && id !== null)) {
      const save = { streams: workforce.saveStream, activities: workforce.saveActivity, templates: workforce.saveTemplate, shifts: workforce.saveShift };
      if (Object.hasOwn(save, resource)) return send(res, method === 'POST' ? 201 : 200, await save[resource](workspaceId, id, await readJson(req)));
    }
    if (id === null && method === 'POST' && resource === 'template-apply')
      return send(res, 201, await workforce.applyTemplate(workspaceId, await readJson(req)));
    if (id === null && method === 'POST' && ['forecast-import', 'schedule-import'].includes(resource)) {
      const { csv } = await readJson(req, 1_050_000);
      const imported = resource === 'forecast-import' ? (await workforce.forecastImport(workspaceId, csv)) : (await workforce.scheduleImport(workspaceId, csv));
      return send(res, 201, imported);
    }
    if (id === null && method === 'POST' && resource === 'status')
      return send(res, 201, await workforce.saveStatus(workspaceId, await readJson(req)));
    if (id !== null && method === 'DELETE' && resource === 'shifts')
      return send(res, 200, await workforce.deleteShift(workspaceId, id));
    if (id !== null && method === 'DELETE' && resource === 'status')
      return send(res, 200, await workforce.deleteStatus(workspaceId, id));
    if (id !== null && method === 'DELETE' && resource === 'forecast')
      return send(res, 200, await workforce.clearForecastOverride(workspaceId, id, url.searchParams.get('hour')));
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/messenger-language') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can choose Messenger languages.');
    if (method === 'GET') return send(res, 200, await store.messengerLanguage.settings(workspaceId));
    if (method === 'PATCH') return send(res, 200, await store.messengerLanguage.save(workspaceId, await readJson(req, 5_000)));
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/messenger-home') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage Messenger Home.');
    if (method === 'GET') return send(res, 200, await store.messengerHome.settings(workspaceId));
    if (method === 'PATCH') return send(res, 200, await store.messengerHome.save(workspaceId, await readJson(req, 8_000)));
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/messenger-branding') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage Messenger branding.');
    if (method === 'GET') return send(res, 200, await store.messengerBranding.settings(workspaceId));
    if (method === 'PATCH') return send(res, 200, await store.messengerBranding.save(workspaceId, user.id, await readJson(req, 1_000)));
    fail(405, 'This method is unavailable.');
  }
  const brandRoute = /^\/messenger-brands(?:\/(\d+))?$/.exec(sub);
  if (brandRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage Messenger brands.');
    const id = brandRoute[1] === undefined ? undefined : Number(brandRoute[1]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'This Messenger brand is unavailable.');
    if (method === 'GET' && id === undefined) return send(res, 200, await store.messengerBrands.list(workspaceId));
    if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined)) {
      const brand = await store.messengerBrands.save(workspaceId, id, await readJson(req, 410_000));
      return send(res, id === undefined ? 201 : 200, { ...brand, workspaceLogoUrl: await store.messengerBrands.workspaceLogoUrl(workspaceId) });
    }
    fail(405, 'This method is unavailable.');
  }
  const guideRoute = /^\/site-guides(?:\/(\d+)(?:\/(publish|report))?)?$/.exec(sub);
  const guidePreview = /^\/site-guides\/previews(?:\/(\d+))?$/.exec(sub);
  if (guideRoute || guidePreview) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage site guides.');
    const { siteGuides } = store;
    const rawId = (guideRoute ?? guidePreview)[1];
    const id = rawId === undefined ? undefined : Number(rawId);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'This site guide is unavailable.');
    if (guidePreview) {
      if (method === 'POST' && id === undefined)
        return send(res, 201, await siteGuides.createPreview(workspaceId, user.id, await readJson(req, 170_000)));
      if (method === 'GET' && id !== undefined) return send(res, 200, await siteGuides.pollPreview(workspaceId, user.id, id));
      fail(405, 'This method is unavailable.');
    }
    const operation = guideRoute[2];
    if (method === 'GET' && id === undefined)
      return send(res, 200, { guides: await siteGuides.list(workspaceId), segments: await siteGuides.catalog(workspaceId) });
    if (method === 'GET' && operation === 'report') return send(res, 200, await siteGuides.report(workspaceId, id));
    if (method === 'POST' && operation === 'publish') return send(res, 200, await siteGuides.publish(workspaceId, id, await readJson(req, 4_000)));
    if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined && !operation))
      return send(res, id === undefined ? 201 : 200, await siteGuides.save(workspaceId, id, await readJson(req, 170_000)));
    fail(405, 'This method is unavailable.');
  }
  const appRoute = /^\/messenger-apps(?:\/scheduling\/slots(?:\/(\d+))?)?$/.exec(sub);
  if (appRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage Messenger apps.');
    const { messengerApps } = store;
    if (sub === '/messenger-apps') {
      if (method === 'GET') return send(res, 200, await messengerApps.settings(workspaceId));
      if (method === 'POST') return send(res, 200, await messengerApps.install(workspaceId, user.id, await readJson(req, 4_000)));
    } else {
      const id = appRoute[1] === undefined ? undefined : Number(appRoute[1]);
      if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'This appointment slot is unavailable.');
      if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined))
        return send(res, id === undefined ? 201 : 200, await messengerApps.slot(workspaceId, id, await readJson(req, 4_000)));
    }
    fail(405, 'This method is unavailable.');
  }
  const surveyMailRoute = /^\/engagement\/(\d+)\/email(?:\/(\d+))?$/.exec(sub);
  if (surveyMailRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can preview survey emails.');
    if (!emailDelivery.deliverSurvey) fail(409, 'Survey test email is available in demo mode.');
    await requireLiveDelivery(workspaceId);
    const survey = Number(surveyMailRoute[1]);
    const id = surveyMailRoute[2] === undefined ? undefined : Number(surveyMailRoute[2]);
    if (!Number.isSafeInteger(survey) || survey < 1 || id !== undefined && (!Number.isSafeInteger(id) || id < 1))
      fail(404, 'This survey email is unavailable.');
    const { surveyEmail } = store;
    if (method === 'POST' && id === undefined) {
      limit('survey-demo-mail:' + workspaceId, 80);
      const pending = await surveyEmail.draft(workspace, user.id, survey, await readJson(req, 4_000), appOrigin || url.origin);
      try {
        const receipt = await emailDelivery.deliverSurvey(pending.job);
        if (!Buffer.isBuffer(receipt.message)) throw new Error('Demo mail did not produce a message.');
        await surveyEmail.complete(workspaceId, survey, pending.id, receipt.message);
      } catch {
        await surveyEmail.cancel(workspaceId, survey, pending.id);
        fail(502, 'Could not generate the local survey email.');
      }
      const href = `/api/workspaces/${workspaceId}/engagement/${survey}/email/${pending.id}`;
      return send(res, 201, { href, download: href + '?download=1' });
    }
    if (method === 'GET' && id !== undefined) {
      const message = await surveyEmail.mail(workspaceId, survey, id);
      if (url.searchParams.get('download') === '1') {
        res.setHeader('Content-Disposition', 'attachment; filename="bettercom-survey-test.eml"');
        return send(res, 200, message, 'message/rfc822');
      }
      const parsed = await simpleParser(message);
      return send(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <title>Demo email</title><link rel="stylesheet" href="/survey-response.css"></head><body class="public-page"><main class="public-card public-email-preview"><p class="public-eyebrow">Demo email preview</p><p class="public-email-meta">To · ${escapeHTML(parsed.to?.text || '')}</p>${parsed.html || ''}</main></body></html>`, 'text/html');
    }
    fail(405, 'This method is unavailable.');
  }
  const engagementRoute = /^\/engagement(?:\/(\d+)(?:\/(publish|report|export))?)?$/.exec(sub);
  if (engagementRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage interactive content.');
    const [, recordId, action] = engagementRoute;
    const id = recordId === undefined ? undefined : Number(recordId);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'This interactive item is unavailable.');
    if (method === 'GET') {
      if (!id) return send(res, 200, { items: await store.engagement.list(workspaceId),
        options: { ...await store.engagement.options(workspaceId), surveyDemoEmail: !developer && Boolean(emailDelivery.deliverSurvey) } });
      const readInteger = name => {
        if (!url.searchParams.has(name)) return undefined;
        const value = url.searchParams.get(name);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) fail(400, 'Choose a valid reporting range.');
        return Number(value);
      };
      if (action === 'report') return send(res, 200, await store.engagement.report(workspaceId, id, readInteger('version'), readInteger('from'), readInteger('to')));
      if (action === 'export') {
        const csv = await store.engagement.csv(workspaceId, id, readInteger('version'), readInteger('from'), readInteger('to'));
        res.setHeader('Content-Disposition', 'attachment; filename="survey-responses.csv"');
        return send(res, 200, csv, 'text/csv');
      }
      if (!action) return send(res, 200, await store.engagement.detail(workspaceId, id));
    }
    if ((method === 'POST' && !id) || (method === 'PATCH' && id && !action)) {
      const { kind, ...draft } = await readJson(req, 300_000);
      return send(res, id ? 200 : 201, await store.engagement.save(workspaceId, kind, id, draft));
    }
    if (method === 'POST' && action === 'publish') {
      const { revision, active } = await readJson(req);
      if (typeof active !== 'boolean') fail(400, 'Choose whether to publish or pause this item.');
      return send(res, 200, await store.engagement.publish(workspaceId, id, revision, active));
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/inbox-notifications') {
    if (method === 'GET') {
      const after = url.searchParams.get('after');
      if (after === null) return send(res, 200, await store.inboxNotifications.snapshot(workspaceId, user.id));
      if (!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) fail(400, 'Choose a valid alert cursor.');
      return send(res, 200, await store.inboxNotifications.pending(workspaceId, user.id, Number(after)));
    }
    if (method === 'PATCH') {
      const saved = await store.inboxNotifications.save(workspaceId, user.id, await readJson(req));
      await broadcast(workspaceId, 'notification-settings', user.id, saved);
      return send(res, 200, saved);
    }
    fail(405, 'This method is unavailable.');
  }
  const ownerRoute = /^\/workspace-owners(?:\/(\d+))?$/.exec(sub);
  if (ownerRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage service notice recipients.');
    const { workspaceOwners } = store;
    const ownerId = ownerRoute[1] === undefined ? null : Number(ownerRoute[1]);
    if (ownerId !== null && (!Number.isSafeInteger(ownerId) || ownerId < 1)) fail(404, 'Workspace owner not found.');
    if (method === 'GET' && ownerId === null) return send(res, 200, await workspaceOwners.read(workspaceId));
    if (method === 'POST' && ownerId === null) return send(res, 201, await workspaceOwners.nominate(workspaceId, await readJson(req)));
    if (method === 'PATCH' && ownerId !== null) return send(res, 200, await workspaceOwners.edit(workspaceId, ownerId, await readJson(req)));
    if (method === 'DELETE' && ownerId !== null) return send(res, 200, await workspaceOwners.revoke(workspaceId, ownerId));
    fail(405, 'This method is unavailable.');
  }
  const previousRoute = /^\/inbox\/(\d+)\/previous-conversations$/.exec(sub);
  if (previousRoute) {
    if (method !== 'GET') fail(405, 'This method is unavailable.');
    const rawOffset = url.searchParams.get('offset') ?? '0';
    if (!/^\d{1,6}$/.test(rawOffset)) fail(400, 'Choose a valid offset.');
    const thread = Number(previousRoute[1]);
    const previous = Number.isSafeInteger(thread) &&
      (await store.previousConversations(workspaceId, thread, { offset: Number(rawOffset), limit: 20 }));
    if (!previous) fail(404, 'Conversation not found.');
    return send(res, 200, previous);
  }
  const followRoute = /^\/inbox\/(\d+)\/follow$/.exec(sub);
  if (followRoute && method === 'PATCH') {
    const { following } = await readJson(req);
    if (typeof following !== 'boolean') fail(400, 'Choose whether to follow the conversation.');
    const changed = await store.setFollowing(workspaceId, Number(followRoute[1]), user.id, following);
    if (!changed) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    return send(res, 200, changed);
  }
  const combine = /^\/inbox\/(\d+)\/(merge|merge-preview)$/.exec(sub);
  if (combine) {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can merge conversations.');
    const id = Number(combine[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Conversation not found.');
    const operation = combine[2];
    const merger = store.conversationMerge;
    if (method === 'GET' && operation === 'merge') return send(res, 200, { candidates: await merger.candidates(workspaceId, id) });
    if (method === 'POST') {
      const { sourceId, revision } = await readJson(req);
      if (operation === 'merge-preview') return send(res, 200, await merger.preview(workspaceId, id, sourceId));
      const result = await merger.merge(workspaceId, id, sourceId, user.id, revision);
      await broadcast(workspaceId);
      await broadcast(workspaceId, 'tickets');
      return send(res, 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  const slaPolicy = /^\/sla-policies(?:\/(\d+))?$/.exec(sub);
  if (slaPolicy) {
    if (method === 'GET' && slaPolicy[1] === undefined) return send(res, 200, { policies: await store.sla.catalog(workspaceId) });
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage SLA policies.');
    const id = slaPolicy[1] === undefined ? null : Number(slaPolicy[1]);
    if (method === 'POST' && id === null || method === 'PATCH' && id !== null) {
      const policy = await store.sla.writePolicy(workspaceId, id, await readJson(req));
      await broadcast(workspaceId);
      return send(res, id === null ? 201 : 200, policy);
    }
    fail(405, 'This method is unavailable.');
  }
  const conversationSla = /^\/inbox\/(\d+)\/sla$/.exec(sub);
  if (conversationSla && method === 'PATCH') {
    const { policyId } = await readJson(req);
    const updated = await store.setConversationSla(workspaceId, Number(conversationSla[1]), user.id, policyId);
    if (!updated) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    return send(res, 200, updated);
  }
  if (sub === '/inbox-routing/dashboard' && method === 'GET') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can view team workload.');
    return send(res, 200, await store.routing.dashboard(workspaceId, user.id));
  }
  if (sub === '/inbox-routing/dashboard/settings' && method === 'PATCH') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can configure team workload.');
    return send(res, 200, await store.routing.saveDashboardSettings(workspaceId, await readJson(req)));
  }
  const hoursRoute = /^\/office-hours(?:\/(\d+))?$/.exec(sub);
  if (hoursRoute) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage office hours.');
    const team = Number(hoursRoute[1] ?? 0);
    if (method === 'GET') return send(res, 200, await store.officeHours.read(workspaceId, team));
    if (method === 'PATCH') {
      const { schedule } = await readJson(req);
      const saved = await store.officeHours.save(workspaceId, team, schedule);
      await broadcast(workspaceId);
      return send(res, 200, saved);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/inbox-routing' && method === 'GET')
    return send(res, 200, await store.routing.configuration(workspaceId, user.id, workspace.role === 'owner'));
  if (sub === '/inbox-routing' && method === 'PATCH') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage routing settings.');
    return send(res, 200, await store.routing.save(workspaceId, user.id, await readJson(req)));
  }
  if (sub === '/inbox-routing/availability' && method === 'PATCH') {
    const input = await readJson(req);
    return send(res, 200, await store.routing.setAvailability(workspaceId, user.id, input?.availability, input?.reason));
  }
  if (sub === '/inbox-routing/activity' && method === 'POST') {
    await store.routing.activity(workspaceId, user.id, Date.now());
    return send(res, 200, {});
  }
  const workflowRoute = /^\/workflows(?:\/(\d+)(?:\/(preview|live|priority))?)?$/.exec(sub);
  if (workflowRoute) {
    const [, rawId, operation] = workflowRoute;
    const id = rawId === undefined ? null : Number(rawId);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Workflow not found.');
    const { workflows } = store;
    if (method === 'GET' && !operation) return send(res, 200, id === null
      ? (await workflows.list(workspaceId)) : (await workflows.detail(workspaceId, id, workspace.role === 'owner')));
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage workflows.');
    if (method === 'POST' && id === null) return send(res, 201, await workflows.insert(workspaceId, await readJson(req)));
    if (method === 'PATCH' && id !== null && !operation) return send(res, 200, await workflows.update(workspaceId, id, await readJson(req, 512_000)));
    if (method === 'POST' && operation === 'preview') return send(res, 200, await workflows.preview(workspaceId, id, await readJson(req, 512_000)));
    if (method === 'POST' && operation === 'live') return send(res, 200, await workflows.setLive(workspaceId, id, await readJson(req)));
    if (method === 'POST' && operation === 'priority') return send(res, 200, await workflows.reorder(workspaceId, id, (await readJson(req))?.direction));
    fail(405, 'This method is unavailable.');
  }
  if (/^\/(ticket-types|tickets)(?:\/|$)/.test(sub)) return handleTickets(req, res, url, sub, workspace, user);
  const inboxTeamRoute = /^\/inbox-teams(?:\/(\d+))?$/.exec(sub);
  if (inboxTeamRoute) {
    const id = inboxTeamRoute[1] === undefined ? null : Number(inboxTeamRoute[1]);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Team inbox not found.');
    if (method === 'GET' && id === null) return send(res, 200, { teams: await inboxTeams.list(workspaceId) });
    if (method === 'GET' && id !== null) {
      const team = await inboxTeams.find(workspaceId, id);
      if (!team) fail(404, 'Team inbox not found.');
      return send(res, 200, team);
    }
    if ((method === 'POST' && id === null) || (method === 'PATCH' && id !== null)) {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage team inboxes.');
      const team = await inboxTeams.save(workspaceId, id, await readJson(req), user.id);
      await broadcast(workspaceId);
      return send(res, id === null ? 201 : 200, team);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/messenger/agent-profile') {
    if (method === 'GET') return send(res, 200, await store.messengerAgentProfiles.read(workspaceId, user.id));
    if (method === 'PATCH') {
      const { alias } = await readJson(req);
      const profile = await store.messengerAgentProfiles.save(workspaceId, user.id, alias);
      await broadcast(workspaceId);
      return send(res, 200, profile);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/messenger/reply-window' && ['GET', 'PATCH'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can change reply limits for closed Messenger chats.');
    if (method === 'PATCH') {
      const { visitors, users } = await readJson(req);
      for (const days of [visitors, users]) {
        if (days !== null && (!Number.isSafeInteger(days) || days < 0 || !Number.isSafeInteger(days * 86_400_000)))
          fail(400, 'Enter a whole number of days, 0 or higher, or leave the field blank for no limit.');
      }
      await store.setMessengerReplyWindow(workspaceId, visitors, users);
      await broadcast(workspaceId);
    }
    return send(res, 200, await store.messengerReplyWindow(workspaceId));
  }
  if (sub === '/inbox/undo-send' && ['GET', 'PATCH'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can change the undo send delay.');
    if (method === 'GET') return send(res, 200, await store.chatReplyQueue.delay(workspaceId));
    const { seconds } = await readJson(req);
    return send(res, 200, await store.chatReplyQueue.setDelay(workspaceId, seconds));
  }

  // The workspace's name and, where workspaces have their own email addresses, the current and earlier ones.
  const naming = async () => ({ name: (await accounts.workspaceById(workspaceId)).name, named: await store.workspaceNames.named(workspaceId),
    ...(workspaceSenders && !developer && { emailAddress: await workspaceAddress(workspaceId),
      earlierAddresses: await workspaceSenders.earlierAddresses(workspaceId) }) });
  if (sub === '/name' && ['GET', 'PATCH'].includes(method)) {
    if (method === 'PATCH') {
      if (workspace.role !== 'owner') fail(403, 'Only workspace owners can change the workspace name.');
      await store.workspaceNames.rename(workspaceId, user.id, (await readJson(req, 1024)).name);
      await broadcast(workspaceId, 'workspace');
    }
    return send(res, 200, await naming());
  }
  if (sub === '/setup' && ['GET', 'PATCH'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can use the setup guide.');
    const context = { emailConnected: ['connected', 'demo'].includes((await mailboxes.status(workspaceId)).state),
      named: await store.workspaceNames.named(workspaceId), pro: await store.workspacePlans.isPro(workspaceId) };
    const selfHostedServer = store.selfHostedPro && { selfHosted: true };
    const status = method === 'GET' ? (await store.workspaceSetup.status(workspaceId, context))
      : (await store.workspaceSetup.update(workspaceId, await readJson(req, 1024), context));
    return send(res, 200, { ...status, ...selfHostedServer, workspace: await naming() });
  }
  if (sub === '/email' && method === 'GET') {
    const canForward = Boolean(forwarding && !developer && workspace.role === 'owner' && !mailboxes.hasImap(workspaceId));
    return send(res, 200, { ...await mailboxes.status(workspaceId), sender: workspaceEmail, ...(developer && { developer: true }),
      ...(canForward && { forwarding: await forwardingStatus(workspaceId) }),
      ...(canForward && sendingDomains && { sendingDomain: await sendingDomains.status(workspaceId, await emailForwarding.get(workspaceId)) }) });
  }
  // Sending from the support address's own domain: add it (Amazon SES gives DKIM records), check it, or remove it.
  if (['/email/sending-domain', '/email/sending-domain/check'].includes(sub) && ['POST', 'DELETE'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can set up a sending domain.');
    await requireLiveDelivery(workspaceId);
    if (!sendingDomains || mailboxes.hasImap(workspaceId)) fail(409, 'Sending from your own domain is unavailable for this workspace.');
    const forwarded = () => emailForwarding.get(workspaceId);
    if (sub === '/email/sending-domain/check' && method === 'POST') {
      limitWindow(`sending-domain-check:${workspaceId}`, 10, 60_000, 'Wait a minute before checking again.');
      await sendingDomains.check(workspaceId, user.id);
    } else if (sub === '/email/sending-domain' && method === 'POST') {
      limit(`sending-domain:${workspaceId}`, 10);
      await sendingDomains.start(workspaceId, user.id, (await readJson(req, 1024)).domain, await forwarded());
    } else if (sub === '/email/sending-domain' && method === 'DELETE') {
      await sendingDomains.remove(workspaceId, user.id);
    } else fail(405, 'This method is unavailable.');
    await broadcast(workspaceId, 'workspace');
    return send(res, 200, await sendingDomains.status(workspaceId, await forwarded()));
  }
  if (sub === '/email/forwarding' && ['POST', 'DELETE'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can set up email forwarding.');
    await requireLiveDelivery(workspaceId);
    if (!forwarding || mailboxes.hasImap(workspaceId)) fail(409, 'Forwarding setup is unavailable for this workspace.');
    const input = await readJson(req, 1024);
    if (method === 'POST') await emailForwarding.create(workspaceId, user.id, input.address, forwarding.domain);
    else await emailForwarding.disconnect(workspaceId, user.id, forwarding.token(input.destination));
    return send(res, 200, await forwardingStatus(workspaceId));
  }
  if (sub === '/email/messenger-fallback' && ['GET', 'PATCH'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can configure Messenger email fallback.');
    if (method === 'GET') return send(res, 200, await store.messengerFallback.settings(workspaceId));
    await requireLiveDelivery(workspaceId);
    const { minutes } = await readJson(req);
    return send(res, 200, await store.messengerFallback.save(workspaceId, user.id, minutes));
  }
  if (['/email/channel-settings', '/email/signature', '/email/import-forward'].includes(sub)) {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage email settings or import a forward.');
    const mailbox = await mailboxes.status(workspaceId);
    const details = async settings => ({ ...settings, addresses: mailbox.addresses, canForward: Boolean(mailbox.address),
      matchingSenders: (await filterInOrder(mailbox.addresses, async address => (!forwarding || (await mailboxAllowsMatching(workspaceId, address))) &&
        emailDelivery.allowedFrom?.includes(address))) });
    if (sub === '/email/channel-settings' && method === 'GET') return send(res, 200, await details(await store.emailSettings.settings(workspaceId)));
    if (sub === '/email/channel-settings' && method === 'PATCH') {
      const { sameAddress } = await readJson(req);
      return send(res, 200, await details(await store.emailSettings.saveMode(workspaceId, user.id, sameAddress)));
    }
    if (sub === '/email/signature' && method === 'PATCH') {
      const input = await readJson(req, 380_000);
      if (input.address !== '' && !mailbox.addresses.includes(input.address)) fail(400, 'Choose a support address in this workspace.');
      return send(res, 200, await details(await store.emailSettings.saveSignature(workspaceId, user.id, input.address, input)));
    }
    if (sub === '/email/import-forward' && method === 'POST') {
      if (!mailbox.address) fail(409, 'Connect an inbox before importing a forwarded email.');
      limit(`import-forward:${workspaceId}:${user.id}`, 200);
      const { source } = await readJson(req, 4 * Math.ceil(maxMailBytes / 3) + 1024);
      if (typeof source !== 'string' || source.length > 4 * Math.ceil(maxMailBytes / 3) || source.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(source))
        fail(400, 'Choose a forwarded email file up to 12 MB.');
      const bytes = Buffer.from(source, 'base64');
      const mail = await parseForwardedInbound(bytes, mailbox.address, mailbox.addresses).catch(() => null);
      if (!mail) fail(400, 'Attach the original email to the forward as an email file.');
      // An imported file can name anyone as its sender, so each counts as writing to someone new.
      if (!(await mailLeft(workspaceId))) fail(429, mailUsedUp);
      const id = await emailInbox.ingest(workspaceId, mailbox.address, mail);
      if (!id) fail(409, 'This original email has already been received.');
      if (limitsMail) await mailAllowance.take(workspaceId);
      await workspaceSecurity.audit(workspaceId, user.id, 'Imported forwarded email', 'Conversation #' + id, 'Used the attached original as the requester');
      await broadcast(workspaceId);
      return send(res, 201, await store.conversation(workspaceId, id, user.id));
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/email/demo' && method === 'POST') {
    if (!demo || workspace.role !== 'owner') fail(404, 'Page not found.');
    await requireLiveDelivery(workspaceId);
    const mailbox = (await mailboxes.status(workspaceId)).address;
    const fixture = [
      'From: Taylor Rivers <taylor@example.test>', 'To: ' + mailbox, 'Subject: Question about my first shipment',
      'Message-ID: <' + randomUUID() + '@example.test>', 'Content-Type: text/plain; charset=utf-8', '',
      'Hi, can you tell me when my first sample pack will ship? Thanks, Taylor',
    ].join('\r\n');
    const id = await emailInbox.ingest(workspaceId, mailbox, await parseInbound(Buffer.from(fixture), mailbox));
    await broadcast(workspaceId);
    return send(res, 201, { id });
  }
  const chatParticipants = /^\/inbox\/(\d+)\/email-participants(?:\/(\d+))?$/.exec(sub);
  if (chatParticipants) {
    await requireLiveDelivery(workspaceId);
    const conversation = Number(chatParticipants[1]);
    const participant = chatParticipants[2] ? Number(chatParticipants[2]) : null;
    if (!Number.isSafeInteger(conversation) || conversation < 1 || (participant !== null && (!Number.isSafeInteger(participant) || participant < 1)))
      fail(404, 'Conversation or email participant not found.');
    const { emailParticipants } = store;
    if (!(await emailParticipants.available(workspaceId, conversation))) fail(404, 'Choose an active Messenger conversation.');
    if (method === 'GET' && participant === null) return send(res, 200, { participants: await emailParticipants.list(workspaceId, conversation) });
    let participants;
    if (method === 'POST' && participant === null) {
      participants = await emailParticipants.add(workspaceId, conversation, user.id, (await readJson(req)).address);
    } else if (method === 'DELETE' && participant !== null) participants = await emailParticipants.remove(workspaceId, conversation, user.id, participant);
    else fail(405, 'This method is unavailable.');
    await broadcast(workspaceId);
    return send(res, 200, { participants });
  }
  const emailSide = /^\/inbox\/(\d+)\/email-side$/.exec(sub);
  if (emailSide && ['GET', 'POST'].includes(method)) {
    const conversation = Number(emailSide[1]);
    if (!Number.isSafeInteger(conversation) || conversation < 1) fail(404, 'Conversation not found.');
    if (method === 'GET') {
      const id = Number(url.searchParams.get('message'));
      if (!Number.isSafeInteger(id) || id < 1) fail(400, 'Choose an email to forward.');
      return send(res, 200, await store.emailSideThreads.preview(workspaceId, conversation, id));
    }
    const data = await readJson(req, replyRequestLimit);
    const address = field(data.address, 254, 'a recipient email').toLowerCase();
    if (!emailPattern.test(address)) fail(400, 'Enter one valid recipient email address.');
    const subject = field(typeof data.subject === 'string' ? data.subject.replace(/[\x00-\x1f\x7f]/g, ' ') : undefined, 240, 'a subject');
    const body = field(data.message, replyTextLimit, 'a message');
    const { messageId, revision, requestId } = data;
    if (messageId !== undefined && (!Number.isSafeInteger(messageId) || messageId < 1)) fail(400, 'Choose an email to forward.');
    if (typeof requestId !== 'string' || !/^[\w-]{1,70}$/.test(requestId)) fail(400, 'Invalid conversation request identifier.');
    if (!(await mailLeft(workspaceId))) fail(429, mailUsedUp);
    const id = await store.emailSideThreads.start(workspaceId, conversation, user.id, { address, subject, body, messageId, revision, requestId },
      (await mailboxes.status(workspaceId)).address ?? (await workspaceAddress(workspaceId)) ?? emailDelivery.replyTo);
    await broadcast(workspaceId);
    return send(res, 201, await store.conversation(workspaceId, id, user.id));
  }
  const attachmentRoute = /^\/inbox\/(\d+)\/attachments\/(\d+)$/.exec(sub);
  if (attachmentRoute && method === 'GET') {
    const id = Number(attachmentRoute[1]);
    const attachment = Number(attachmentRoute[2]);
    const found = Number.isSafeInteger(id) && Number.isSafeInteger(attachment) && (await emailInbox.attachment(workspaceId, id, attachment));
    if (!found) fail(404, 'Attachment not found.');
    const file = await store.storedFiles.load(found);
    const download = url.searchParams.get('download') === '1';
    const inline = !download && inlineImageTypes.has(file.mime);
    const name = encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename=attachment; filename*=UTF-8''` + name);
    res.setHeader('Cache-Control', inline ? 'private, max-age=600' : 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (inline) {
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      return send(res, 200, Buffer.from(file.content), file.mime);
    }
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
    return res.end(Buffer.from(file.content));
  }
  const chatAttachment = /^\/inbox\/(\d+)\/chat-attachments\/(\d+)$/.exec(sub);
  if (chatAttachment && method === 'GET') {
    const id = Number(chatAttachment[1]);
    const attachment = Number(chatAttachment[2]);
    if (![id, attachment].every(value => Number.isSafeInteger(value) && value > 0)) fail(404, 'Attachment not found.');
    // The Inbox shows these images inline and redraws the timeline often; a file never changes once stored.
    return sendChatAttachment(res, await store.chatAttachments.read(workspaceId, await store.conversationMerge.alias(workspaceId, id), attachment),
      'private, max-age=600', url.searchParams.get('download') === '1');
  }
  const privateDownload = /^\/inbox\/(\d+)\/private-downloads\/(\d+)$/.exec(sub);
  if (privateDownload && method === 'GET') {
    const [id, fileId] = privateDownload.slice(1).map(Number);
    if (![id, fileId].every(value => Number.isSafeInteger(value) && value > 0)) fail(404, 'Attachment not found.');
    return sendChatAttachment(res, await store.intercomRecovery.download(workspaceId, await store.conversationMerge.alias(workspaceId, id), fileId),
      'private, no-store', true);
  }

  const campaignExport = /^\/outbound\/(\d+)\/results\.csv$/.exec(sub);
  const engagementReport = /^\/outbound\/(\d+)\/engagement$/.exec(sub);
  if (engagementReport && method==='GET')
    return send(res,200,await store.outboundEngagement.report(workspaceId,Number(engagementReport[1]),url.searchParams.get('metric')||'sent',
      Number(url.searchParams.get('offset')||'0')));
  const emailAsset = /^\/outbound-images(?:\/(\d+))?$/.exec(sub);
  if (emailAsset) {
    if (!emailAsset[1] && method === 'POST') {
      limit(`outbound-images:${workspaceId}:${user.id}`, 20);
      return send(res,201,await store.outboundEmailAssets.save(workspaceId,await readJson(req,710_000)));
    }
    if (emailAsset[1] && method === 'GET') {
      const id=Number(emailAsset[1]);
      const asset=Number.isSafeInteger(id) && (await store.outboundEmailAssets.read(workspaceId,id));
      if (!asset) fail(404,'Email image not found.');
      const { content } = await loadImage(asset);
      res.setHeader('Cache-Control','private, no-store');
      res.setHeader('X-Content-Type-Options','nosniff');
      return send(res,200,Buffer.from(content),asset.mime);
    }
    fail(405,'This method is unavailable.');
  }
  if (sub === '/outbound/test-email' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403,'Only workspace owners can send test emails.');
    limit(`outbound-test-mail:${workspaceId}:${user.id}`,5);
    const job=await outbound.testEmail(workspace,await readJson(req,16_000));
    await requireLiveDelivery(workspaceId);
    const stored=await storedEmailFiles(job);
    if (limitsMail && !(await mailAllowance.take(workspaceId))) fail(429, mailUsedUp);
    let receipt;
    try { receipt=await deliverWorkspaceMail({ ...job, ...stored, workspace: workspaceId, replyTo: (await mailboxes.address(workspaceId)) || job.replyTo }); }
    catch { fail(502,'Test email could not be delivered. Check the configured sender.'); }
    res.setHeader('Cache-Control','private, no-store');
    return send(res,201,{ mode:outbound.email.mode, ...(receipt?.message && outbound.email.mode==='demo' &&
      {messageBase64:Buffer.from(receipt.message).toString('base64')}) });
  }
  const campaignVersions = /^\/outbound\/(\d+)\/versions$/.exec(sub);
  if (campaignVersions && method === 'GET')
    return send(res,200,{versions:await outbound.history(workspace,user.id,Number(campaignVersions[1]))});
  if (campaignVersions && method === 'POST') {
    const result=await outbound.createVersion(workspace,user.id,Number(campaignVersions[1]),await readJson(req));
    await broadcast(workspaceId,'outbound');
    return send(res,201,result);
  }
  const campaignWinner = /^\/outbound\/(\d+)\/winner$/.exec(sub);
  if (campaignWinner && method === 'POST') {
    const result = await outbound.chooseWinner(workspace,user.id,Number(campaignWinner[1]),await readJson(req));
    await broadcast(workspaceId,'outbound');
    return send(res,200,result);
  }
  if (campaignExport && method === 'GET') {
    const csv = await store.outboundLibrary.exportResults(workspace, Number(campaignExport[1]));
    res.setHeader('Content-Disposition', 'attachment; filename="campaign-results.csv"');
    return send(res, 200, csv, 'text/csv');
  }
  if (sub === '/outbound/bulk' && method === 'POST') {
    const result = await store.outboundLibrary.change(workspace, user.id, await readJson(req));
    await broadcast(workspaceId, 'outbound');
    return send(res, 200, result);
  }
  if (sub === '/historical-import' && method === 'POST') {
    if (workspace.role!=='owner') fail(403,'Only a workspace owner can import historical conversations.');
    const result=await store.historicalImport.run(workspaceId,await readJson(req,2_000_000));
    await broadcast(workspaceId);
    return send(res,200,result);
  }
  if (sub === '/intercom-import' || sub.startsWith('/intercom-import/')) {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can import from Intercom.');
    res.setHeader('Cache-Control', 'private, no-store');
    if (sub === '/intercom-import/recovered-attachments' && method === 'GET') {
      return send(res, 200, { files: await store.intercomRecovery.receipts(workspaceId) });
    }
    if (sub === '/intercom-import/recovered-attachments' && method === 'POST') {
      limit(`intercom-recovery:${workspaceId}:${user.id}`, 150);
      if (req.headers['content-type'] !== 'application/octet-stream') fail(415, 'Send a recovery file.');
      const header = req.headers['x-bettercom-attachment'];
      if (typeof header !== 'string' || header.length > 4096) fail(400, 'The recovery file manifest is invalid.');
      let entry;
      try { entry = JSON.parse(decodeURIComponent(header)); }
      catch { fail(400, 'The recovery file manifest is invalid.'); }
      const content = await readBody(req, maximumRecoveredFileBytes);
      if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only a workspace owner can recover attachments.');
      await requireWorkspaceAccess(workspaceId, client);
      const file = await store.intercomRecovery.recover(workspaceId, entry, content);
      return send(res, 201, { file });
    }
    if (sub === '/intercom-import' && method === 'GET') {
      // The import page asks with ?counts=0: it doesn't show the counts, which can take most of a minute to read.
      const status = await store.intercomImport.status(workspaceId, store.reads, { signal: whileConnected(res) },
        { counts: url.searchParams.get('counts') !== '0' });
      return send(res, 200, {
        ...status,
        replySync: await store.intercomReplySync.status(workspaceId),
        helpCenters: (await knowledge.catalog(workspaceId)).centers.map(({ id, name, slug }) => ({ id, name, slug })),
      });
    }
    if (sub === '/intercom-import/reply-sync') {
      if (method === 'GET') return send(res, 200, { replySync: await store.intercomReplySync.status(workspaceId) });
      if (method === 'POST') {
        limit(`intercom-reply-sync:${workspaceId}:${user.id}`, 10);
        const body = await readJson(req, 4_000);
        const replySync = await store.intercomReplySync.enable(workspace, user.id,
          { token: body?.token, region: body?.region, since: body?.since });
        return send(res, 200, { replySync });
      }
      if (method === 'DELETE') return send(res, 200, { replySync: await store.intercomReplySync.disable(workspaceId, user.id) });
    }
    if (sub === '/intercom-import/reply-sync/email-conversations' && method === 'POST') {
      limit(`intercom-email-conversations:${workspaceId}:${user.id}`, 10);
      const body = await readJson(req, 1_000);
      const replySync = await store.intercomReplySync.switchEmailConversations(workspace, user.id, { dryRun: body?.dryRun === true });
      return send(res, 202, { replySync });
    }
    if (sub === '/intercom-import/reply-sync/check' && method === 'POST') {
      limit(`intercom-reply-sync-check:${workspaceId}:${user.id}`, 20);
      store.intercomReplySync.run(workspaceId).catch(() => {});
      return send(res, 202, { replySync: await store.intercomReplySync.status(workspaceId) });
    }
    if (sub === '/intercom-import/probe' && method === 'POST') {
      limit(`intercom-probe:${workspaceId}:${user.id}`, 20);
      const body = await readJson(req, 4_000);
      const preview = await store.intercomImport.probeApi({ token: body?.token, region: body?.region });
      return send(res, 200, preview);
    }
    if (sub === '/intercom-import/api' && method === 'POST') {
      limit(`intercom-import:${workspaceId}:${user.id}`, 10);
      const body = await readJson(req, 16_000);
      const job = await store.intercomImport.startApiImport(workspace, user.id, body);
      return send(res, 202, { job });
    }
    if (sub === '/intercom-import/bundle' && method === 'POST') {
      const body = await readJson(req, 10_500_000);
      if ((await agentWorkspace(req, workspaceId))?.role !== 'owner') fail(403, 'Only a workspace owner can import from Intercom.');
      if ([historicalEventBundleType, mixpanelEventRepairType].includes(body.bundle?.type)) {
        limit(`historical-event-import:${workspaceId}:${user.id}`, 120);
      } else {
        limit(`intercom-import:${workspaceId}:${user.id}`, 20);
      }
      const job = await store.intercomImport.runBundleImport(workspace, user.id, body);
      store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
      store.aiKnowledge.scheduleSavedRepliesSync(workspaceId);
      store.aiKnowledge.scheduleInternalArticlesSync(workspaceId);
      await broadcast(workspaceId);
      return send(res, 201, { job });
    }
    const intercomJobMatch = /^\/intercom-import\/jobs\/(\d+)(\/cancel)?$/.exec(sub);
    if (intercomJobMatch) {
      const jobId = Number(intercomJobMatch[1]);
      if (!intercomJobMatch[2] && method === 'GET') {
        return send(res, 200, { job: await store.intercomImport.read(workspaceId, jobId) });
      }
      if (intercomJobMatch[2] === '/cancel' && method === 'POST') {
        return send(res, 200, { job: await store.intercomImport.cancelJob(workspaceId, jobId) });
      }
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/outbound/diagnose' && method === 'POST')
    return send(res,200,await outbound.diagnose(workspace,user.id,await readJson(req)));
  if (sub === '/outbound/views' && method === 'POST') {
    const result = await store.outboundLibrary.saveView(workspace, user.id, await readJson(req));
    await broadcast(workspaceId, 'outbound');
    return send(res, 201, result);
  }
  if (sub === '/outbound/templates' && method === 'POST') {
    const result = await store.outboundLibrary.saveTemplate(workspace, await readJson(req));
    await broadcast(workspaceId, 'outbound');
    return send(res, 201, result);
  }
  if (sub==='/outbound/transfer' && method==='POST') {
    if (workspace.role!=='owner' || developer) fail(403,'Only live workspace owners may transfer delivery history.');
    const input=await readJson(req,12*1024*1024);
    const commit=input.action==='activate';
    if (!commit && input.action!=='review') fail(400,'Choose review or activate.');
    if (commit && (!input.sourcePaused || !emailDelivery.deliver || demo || rehearsal))
      fail(409,'Confirm the source campaigns are paused and live delivery is available.');
    const results=await outbound.transfers.prepare(workspace,user.id,input,commit);
    if (commit) await broadcast(workspaceId,'outbound');
    return send(res,200,{results,activated:commit});
  }
  const outboundRoute = /^\/outbound(?:\/(audience|\d+)(\/send)?)?$/.exec(sub);
  if (outboundRoute) {
    const [, target, sending] = outboundRoute;
    if (target === 'audience') {
      if (method !== 'POST' || sending) fail(405, 'This method is unavailable.');
      return send(res, 200, await outbound.preview(workspace, user.id, await readJson(req)));
    }
    if (target === undefined && method === 'GET') {
      const { segments, attributes } = await contactSearch.catalog(workspace, user.id);
      return send(res, 200, { messages: await outbound.list(workspace, user.id), email: workspaceEmail, ...await store.outboundLibrary.catalog(workspace),
        replyTeams: (await inboxTeams.list(workspaceId)).map(({ id, name }) => ({ id, name })),
        segments: segments.map(({ id, name }) => ({ id, name })),
        attributes: attributes.filter(row=>!row.archived).map(({id,label,type})=>({id,label,type})) });
    }
    const id = target === undefined ? undefined : Number(target);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Outbound message not found.');
    if (method === 'GET' && !sending) return send(res, 200, await outbound.read(workspace, user.id, id));
    if ((method === 'POST' && (id === undefined || sending)) || (method === 'PATCH' && id !== undefined && !sending)) {
      const data = await readJson(req);
      if (sending && data?.eligible > await mailLeft(workspaceId) && (await outbound.read(workspace, user.id, id)).channel === 'email')
        fail(403, `On Free a workspace can email up to ${freeDailyMail} people a day who haven’t written to it, and this campaign goes to more than are left today. Upgrade to Pro, or choose a smaller audience.`);
      const result = sending ? (await outbound.send(workspace, user.id, id, data)) : (await outbound.save(workspace, user.id, id, data));
      await broadcast(workspaceId, 'outbound');
      return send(res, sending || id !== undefined ? 200 : 201, result);
    }
    fail(405, 'This method is unavailable.');
  }

  const sequenceRoute = /^\/sequences(?:\/(\d+)(\/(?:state|report|wait))?)?$/.exec(sub);
  if (sequenceRoute) {
    const id = sequenceRoute[1] === undefined ? undefined : Number(sequenceRoute[1]);
    const changingState = Boolean(sequenceRoute[2]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Sequence not found.');
    if (sequenceRoute[2] === '/report') {
      if (method !== 'GET') fail(405, 'This method is unavailable.');
      return send(res, 200, await sequences.report(workspaceId, id, url.searchParams));
    }
    if (sequenceRoute[2] === '/wait') {
      if (method !== 'PATCH') fail(405, 'This method is unavailable.');
      const result = await sequences.changeLiveWait(workspace, user.id, id, await readJson(req));
      await broadcast(workspaceId, 'sequences');
      return send(res, 200, result);
    }
    if (method === 'GET' && !changingState) {
      if (id !== undefined) return send(res, 200, await sequences.read(workspace, user.id, id));
      const catalog = await contactSearch.catalog(workspace, user.id);
      return send(res, 200, { sequences: await sequences.list(workspace, user.id), events: catalog.events, email: workspaceEmail,
        segments: catalog.segments.map(({ id, name }) => ({ id, name })), tags: await contacts.tags.list(workspaceId),
        webhookConfigured: !developer && webhookDelivery.available,
        sms: { available: Boolean((await store.smsRelay.sender(workspaceId))), topics: await store.smsPreferences.topics(workspaceId) },
        companySegments: (await companySegments.list(workspace, user.id)).map(({ id, name }) => ({ id, name })) });
    }
    if ((method === 'POST' && (id === undefined || changingState)) || (method === 'PATCH' && id !== undefined && !changingState)) {
      const input = await readJson(req, 512_000);
      const result = changingState ? (await sequences.setState(workspace, user.id, id, input)) : (await sequences.save(workspace, user.id, id, input));
      if (result.sequence.state === 'live') nextSegmentScan = 0;
      await broadcast(workspaceId, 'sequences');
      return send(res, id === undefined ? 201 : 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/events' && method === 'GET') return send(res, 200, await events.list(workspaceId, url.searchParams));
  if (sub === '/widget-help-policy') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can manage the visitor search requirement.');
    if (method === 'GET') return send(res, 200, await widgetHelpPolicy.settings(workspaceId));
    if (method === 'PATCH') {
      const { requireVisitorSearch } = await readJson(req);
      return send(res, 200, await widgetHelpPolicy.configure(workspaceId, requireVisitorSearch));
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/widget-launcher') {
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can change launcher visibility.');
    if (method === 'GET') return send(res, 200, await store.launcherVisibility.settings(workspaceId));
    if (method === 'PATCH') return send(res, 200, await store.launcherVisibility.save(workspaceId, await readJson(req)));
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/event-key' || sub === '/messenger-key') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can manage this key.');
    const messenger = sub === '/messenger-key';
    if (method === 'GET') return send(res, 200, { key: await events.keyStatus(workspaceId, messenger) });
    if (method === 'POST') {
      const data = await readJson(req);
      return send(res, 201, await events.changeKey(workspaceId, data.rotate === true, messenger));
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/articles-key') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can manage Articles API keys.');
    const { articlesApi } = store;
    if (method === 'GET') return send(res, 200, { key: await articlesApi.keyStatus(workspaceId) });
    if (method === 'POST') return send(res, 201, await articlesApi.changeKey(workspaceId, user.id, await readJson(req, 4_000)));
    if (method === 'DELETE') {
      await articlesApi.revoke(workspaceId);
      return send(res, 200, { key: null });
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/ai-agent' || sub.startsWith('/ai-agent/')) return await handleAiAgent(req, res, url, workspace, user, sub);
  if (sub === '/knowledge' || sub.startsWith('/knowledge/')) return handleKnowledge(req, res, url, workspace, user, sub);
  const snapshotsRoute = /^\/reports\/(snapshots|snapshot-schedules)(?:\/(\d+))?$/.exec(sub);
  if (snapshotsRoute) {
    const [, resource, part] = snapshotsRoute;
    const id = part ? Number(part) : null;
    const snapshots = store.reportSnapshots;
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Report snapshot not found.');
    if (resource === 'snapshots') {
      if (method === 'GET') return send(res, 200, id === null ? { snapshots: await snapshots.list(workspace, user.id) }
        : (await snapshots.lookup(workspace, user.id, id)));
      if (method === 'POST' && id === null) return send(res, 201, await snapshots.share(workspace, user.id, await readJson(req)));
    } else {
      if (method === 'GET' && id === null) return send(res, 200, { schedules: await snapshots.schedules(workspace, user.id) });
      if (method === 'POST' && id === null) return send(res, 201, await snapshots.schedule(workspace, user.id, await readJson(req)));
      if (method === 'DELETE' && id !== null) return send(res, 200, await snapshots.removeSchedule(workspace, user.id, id));
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/reports/dataset' && method === 'GET') return send(res, 200, await reportExport.catalog(workspace, user.id));
  if (sub === '/reports/dataset' && method === 'POST') return send(res, 200, await reportExport.generate(workspace, await readJson(req)));
  if ((sub === '/reports/data' || sub === '/reports/export') && method === 'POST') {
    return send(res, 200, await reports.analyze(workspace, await readJson(req), sub === '/reports/export' ? 'csv' : 'data'));
  }
  if (sub === '/reports/metrics' && method === 'POST') {
    const metric = await reports.saveMetric(workspace, await readJson(req));
    await broadcast(workspaceId, 'reports');
    return send(res, 201, metric);
  }
  const reportFilterRoute = /^\/reports\/filters(?:\/(\d+))?$/.exec(sub);
  if (reportFilterRoute) {
    const id = reportFilterRoute[1] === undefined ? undefined : Number(reportFilterRoute[1]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Saved report filter not found.');
    if (method === 'GET' && id === undefined) return send(res, 200, { filters: await reports.listFilters(workspace, user.id) });
    if (method === 'POST' && id === undefined) return send(res, 201, await reports.saveFilter(workspace, user.id, await readJson(req)));
    if (method === 'DELETE' && id !== undefined) return send(res, 200, await reports.deleteFilter(workspace, user.id, id));
    fail(405, 'This method is unavailable.');
  }
  const reportRoute = /^\/reports(?:\/(\d+))?$/.exec(sub);
  if (reportRoute) {
    const id = reportRoute[1] === undefined ? undefined : Number(reportRoute[1]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Report not found.');
    if (method === 'GET' && id === undefined) return send(res, 200, await reports.catalog(workspace, user.id));
    if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined)) {
      const report = await reports.save(workspace, user.id, id, await readJson(req));
      await broadcast(workspaceId, 'reports');
      return send(res, id === undefined ? 201 : 200, report);
    }
    if (method === 'DELETE' && id !== undefined) {
      const { revision } = await readJson(req);
      const result = await reports.deleteReport(workspace, user.id, id, revision);
      await broadcast(workspaceId, 'reports');
      return send(res, 200, result);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/companies') {
    const key = url.searchParams.get('key');
    if (key !== null && (!key.trim() || key.length > 200)) fail(400, 'Enter a valid company name.');
    if (method === 'GET') return send(res, 200, key ? (await companies.read(workspaceId, key)) : { companies: await companies.directory(workspaceId) });
    if ((method === 'POST' && key === null) || (method === 'PATCH' && key !== null)) {
      const record = await companies.save(workspaceId, await readJson(req), key ?? undefined);
      await broadcast(workspaceId);
      return send(res, key ? 200 : 201, record);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/companies/search' && method === 'POST') {
    const input = await readJson(req);
    if (input.segmentId !== undefined && (!Number.isSafeInteger(input.segmentId) || input.segmentId < 1)) fail(404, 'Company segment not found.');
    return send(res, 200, { companies: await companySegments.search(workspace, input) });
  }
  const companySegment = /^\/company-segments(?:\/(\d+))?$/.exec(sub);
  if (companySegment) {
    const id = companySegment[1] === undefined ? undefined : Number(companySegment[1]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Company segment not found.');
    if (method === 'GET' && id === undefined) return send(res, 200, { segments: await companySegments.list(workspace, user.id) });
    if ((method === 'POST' && id === undefined) || (method === 'PATCH' && id !== undefined)) {
      const segment = await companySegments.save(workspace, user.id, id, await readJson(req));
      await broadcast(workspaceId);
      return send(res, id === undefined ? 201 : 200, segment);
    }
    if (method === 'DELETE' && id !== undefined) {
      const { revision } = await readJson(req);
      const deleted = await companySegments.remove(workspace, user.id, id, revision);
      await broadcast(workspaceId);
      return send(res, 200, deleted);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/qualification') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can configure qualification fields.');
    if (method === 'GET') return send(res, 200, await qualification.settings(workspaceId));
    if (method === 'PATCH') {
      const { fields } = await readJson(req);
      const settings = await qualification.configure(workspaceId, fields);
      await broadcast(workspaceId);
      return send(res, 200, settings);
    }
    fail(405, 'This method is unavailable.');
  }
  const qualifyContact = /^\/contacts\/(\d+)\/qualification$/.exec(sub);
  if (qualifyContact) {
    const id = Number(qualifyContact[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Contact not found.');
    if (method === 'GET') return send(res, 200, await qualification.read(workspaceId, id));
    if (method === 'PATCH') {
      const { values } = await readJson(req);
      const saved = await qualification.save(workspaceId, id, values, contactDetails);
      await broadcast(workspaceId);
      return send(res, 200, saved);
    }
    fail(405, 'This method is unavailable.');
  }
  const contactTag = /^\/contact-tags(?:\/(\d+))?$/.exec(sub);
  if (contactTag) {
    const id = contactTag[1] === undefined ? undefined : Number(contactTag[1]);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Contact tag not found.');
    if (method === 'GET' && id === undefined) return send(res, 200, { tags: await contacts.tags.list(workspaceId) });
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can manage contact tags.');
    if (method === 'POST' && id === undefined) {
      const { name } = await readJson(req);
      const tag = await contacts.tags.add(workspaceId, field(name, 300, 'a tag name'));
      await broadcast(workspaceId);
      return send(res, 201, tag);
    }
    if (method === 'PATCH' && id !== undefined) {
      const { name, archived } = await readJson(req);
      if (archived !== undefined && typeof archived !== 'boolean') fail(400, 'Choose whether to archive this tag.');
      const tag = await contacts.tags.change(workspaceId, id, { name: name === undefined ? undefined : field(name, 300, 'a tag name'), archived });
      await broadcast(workspaceId);
      return send(res, 200, tag);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/contacts/search' && method === 'POST') {
    const payload = await readJson(req);
    return send(res, 200, await contactSearch.searchPage(workspace, user.id, payload, store.reads, { signal: whileConnected(res) }));
  }
  if (sub === '/contacts/export' && method === 'POST') {
    return send(res, 200, await contactSearch.search(workspace, user.id, await readJson(req), true));
  }
  const lifecycle = store.contactLifecycle;
  if (sub === '/contacts/changes' && method === 'GET') {
    const after = url.searchParams.get('after');
    const limit = url.searchParams.get('limit');
    return send(res, 200, await lifecycle.changes(workspaceId, after === null ? undefined : Number(after),
      limit === null ? undefined : Number(limit)));
  }
  const eraseContact = /^\/contacts\/(\d+)\/erase$/.exec(sub);
  const portalAccess = /^\/contacts\/(\d+)\/portal-access$/.exec(sub);
  if (portalAccess && ['GET', 'PATCH'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can manage customer portal access.');
    const id = Number(portalAccess[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Contact not found.');
    return send(res, 200, method === 'GET' ? (await store.companyPortal.options(workspaceId, id)) :
      (await store.companyPortal.grant(workspaceId, id, user.id, await readJson(req))));
  }
  if (eraseContact && ['GET', 'POST'].includes(method)) {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can permanently delete contacts.');
    const id = Number(eraseContact[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Contact not found.');
    if (method === 'GET') return send(res, 200, await lifecycle.erasePreview(workspaceId, id));
    const { revision, confirmation } = await readJson(req);
    const result = await lifecycle.erase(workspaceId, id, revision, confirmation);
    await broadcast(workspaceId);
    await broadcast(workspaceId, 'tickets');
    return send(res, 200, result);
  }
  if (['/contacts/merge-preview', '/contacts/merge', '/contacts/archive-preview', '/contacts/archive'].includes(sub) && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can merge or archive contacts.');
    const data = await readJson(req, 350000);
    if (sub === '/contacts/merge-preview') {
      const { firstId, secondId } = data;
      if (![firstId, secondId].every(id => Number.isSafeInteger(id) && id > 0)) fail(400, 'Choose two valid contacts.');
      return send(res, 200, await lifecycle.previewPair(workspaceId, firstId, secondId));
    }
    if (sub === '/contacts/merge') {
      const result = await lifecycle.merge(workspaceId, data.sourceId, data.targetId, data.revision);
      await broadcast(workspaceId);
      return send(res, 200, result);
    }
    const { ids, criteria, archived = true, revision } = data;
    if (typeof archived !== 'boolean' || (ids === undefined) === (criteria === undefined)) fail(400, 'Choose contacts or all matches.');
    if (ids !== undefined && (!Array.isArray(ids) || ids.length > 25000 || !ids.every(id => Number.isSafeInteger(id) && id > 0)))
      fail(400, 'Select up to 25,000 valid contacts.');
    if (criteria !== undefined && (!criteria || typeof criteria !== 'object' || Array.isArray(criteria)))
      fail(400, 'Choose a valid search.');
    if (sub === '/contacts/archive' && typeof revision !== 'string') fail(400, 'Review the selection before confirming.');
    const result = await lifecycle.bulk(workspaceId, () => ids ?? contactSearch.matchingIds(workspace, user.id,
      { ...criteria, archived: !archived }), archived, sub === '/contacts/archive' ? revision : undefined);
    if (result.changed) await broadcast(workspaceId);
    return send(res, 200, result);
  }
  if (sub === '/contacts/exports') {
    if (method === 'GET') return send(res, 200, { jobs: await contactExports.list(workspaceId, user.id) });
    if (method === 'POST') return send(res, 202, await contactExports.enqueue(workspaceId, user.id, await readJson(req)));
    fail(405, 'This method is unavailable.');
  }
  const downloadExport = /^\/contacts\/exports\/(\d+)\/download$/.exec(sub);
  if (downloadExport && method === 'GET') {
    const id = Number(downloadExport[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Export not found.');
    const csv = await contactExports.download(workspaceId, user.id, id);
    res.setHeader('Content-Disposition', `attachment; filename="contacts-${id}.csv"`);
    return send(res, 200, '\ufeff' + csv, 'text/csv');
  }
  if (sub === '/contacts/import' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can import contacts.');
    const data = await readJson(req, 1_080_000);
    const result = await importPeople(contacts, workspaceId, data, contactDetails);
    if (result.created || result.updated) await broadcast(workspaceId);
    return send(res, 200, result);
  }
  const segmentRoute = /^\/contact-segments(?:\/(\d+))?$/.exec(sub);
  if (segmentRoute) {
    const id = segmentRoute[1];
    if (method === 'GET' && !id) return send(res, 200, await contactSearch.catalog(workspace, user.id));
    if ((method === 'POST' && !id) || (method === 'PATCH' && id)) {
      const segment = await contactSearch.save(workspace, user.id, id, await readJson(req));
      await broadcast(workspaceId, 'contact-segments');
      return send(res, id ? 200 : 201, segment);
    }
    if (method === 'DELETE' && id) {
      const { revision } = await readJson(req);
      const deleted = await contactSearch.deleteSegment(workspace, user.id, id, revision);
      await broadcast(workspaceId, 'contact-segments');
      return send(res, 200, deleted);
    }
    fail(405, 'This method is unavailable.');
  }
  const contactRoute = /^\/contacts(?:\/(\d+)(\/notes(?:\/(\d+))?)?)?$/.exec(sub);
  const attributeRoute = /^\/contact-attributes(?:\/(\d+))?$/.exec(sub);
  if (contactRoute || attributeRoute) {
    const key = (contactRoute || attributeRoute)[1];
    const id = key === undefined ? undefined : Number(key);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Page not found.');
    if (contactRoute) {
      const noteId = contactRoute[3] === undefined ? undefined : Number(contactRoute[3]);
      if (noteId !== undefined && (!Number.isSafeInteger(noteId) || noteId < 1)) fail(404, 'Contact note not found.');
      return handleContacts(req, res, workspace, user, id, Boolean(contactRoute[2]), noteId);
    }
    return handleContactAttributes(req, res, workspace, id);
  }
  if (sub === '/saved-replies/personal' || sub === '/saved-replies/personal/export')
    return handlePersonalSavedReplies(req, res, workspace, sub.endsWith('/export'));
  const savedReplyRoute = /^\/saved-replies(?:\/(\d+))?$/.exec(sub);
  if (savedReplyRoute) {
    const id = savedReplyRoute[1] === undefined ? undefined : Number(savedReplyRoute[1]);
    if (id !== undefined && !Number.isSafeInteger(id)) fail(404, 'Saved reply not found.');
    return handleSavedReplies(req, res, workspace, user, id);
  }
  if (sub === '/invitations' && method === 'POST') {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can invite teammates.');
    const data = await readJson(req);
    const email = accountEmail(data.email);
    if (!email) fail(400, 'Enter your teammate’s email address.');
    const name = field(data.name, 80, 'a display name');
    const { role = 'member', seat = 'full' } = data;
    if (!['owner', 'member'].includes(role) || !['full', 'limited'].includes(seat) || role === 'owner' && seat !== 'full')
      fail(400, 'Choose a valid workspace role and seat. Owners require a full seat.');
    const invite = await accounts.invite(workspaceId, email, name, { role, seat });
    if (!invite) fail(409, 'That teammate already belongs to this workspace.');
    // Developer workspaces send no email, so their invitations are shared by link only.
    const emailed = !developer && await sendInvitationMail(workspaceId, email, `${user.name} invited you to ${workspace.name} on ${serviceName}`, [
      `Hi ${name},`,
      `${user.name} invited you to join ${workspace.name} on ${serviceName}. Open this link to accept:`,
      accountLink(url, `invite=${invite.token}`),
      'The link works for one person and expires in seven days. If you weren’t expecting it, ignore this email.']);
    return send(res, 201, { ...invite, emailed });
  }
  async function readInboxSearch(params, tagCatalog) {
    const search = Object.fromEntries(['q', 'assignee', 'priority', 'status', 'from', 'to', 'tag', 'follower', 'fieldId', 'fieldValue']
      .map(key => [key, (params.get(key) ?? '').trim()]));
    const { q, assignee, priority, status, from, to, tag, follower } = search;
    if (q.length > 200) fail(400, 'Use 200 characters or fewer to search conversations.');
    if (assignee && assignee !== 'unassigned' && (!/^[1-9]\d*$/.test(assignee) ||
      !Number.isSafeInteger(Number(assignee)) || !(await accounts.member(workspaceId, Number(assignee)))))
      fail(400, 'Select a teammate from this workspace.');
    if (follower && (!/^[1-9]\d*$/.test(follower) || !Number.isSafeInteger(Number(follower)) || !(await accounts.member(workspaceId, Number(follower)))))
      fail(400, 'Select a follower from this workspace.');
    if (priority && !Object.hasOwn(inboxPriorities, priority)) fail(400, 'Invalid priority.');
    if (status && !['open', 'waiting', 'resolved'].includes(status)) fail(400, 'Invalid status.');
    if (tag && !tagCatalog.some(item => String(item.id) === tag)) fail(400, 'Select a conversation tag from this workspace.');
    for (const date of [from, to]) {
      if (date && (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date))
        fail(400, 'Select valid search dates.');
    }
    if (from && to && from > to) fail(400, 'The start date must be before or on the end date.');
    return search;
  }
  const savedInboxView = /^\/inbox-views(?:\/(\d+))?$/.exec(sub);
  if (savedInboxView) {
    const id = savedInboxView[1] === undefined ? null : Number(savedInboxView[1]);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Saved view not found.');
    if (method === 'GET' && id === null) return send(res, 200, { views: await store.inboxViews.list(workspace, user.id) });
    if ((method === 'POST' && id === null) || (method === 'PATCH' && id !== null)) {
      const input = await readJson(req);
      const criteria = input?.filters;
      if (!criteria || typeof criteria !== 'object' || Array.isArray(criteria) || Object.values(criteria).some(value => typeof value !== 'string'))
        fail(400, 'Choose valid Inbox filters.');
      const parsed = await readInboxSearch(new URLSearchParams(criteria), await store.conversationTags.catalog(workspaceId));
      await store.conversationFields.filter(workspaceId, parsed.fieldId, parsed.fieldValue);
      const filters = Object.fromEntries(Object.entries(parsed).filter(([, value]) => value));
      const view = await store.inboxViews.save(workspace, user.id, id, { ...input, filters });
      await broadcast(workspaceId);
      return send(res, id === null ? 201 : 200, view);
    }
    if (method === 'DELETE' && id !== null) {
      const { revision } = await readJson(req);
      const removed = await store.inboxViews.remove(workspace, user.id, id, revision);
      await broadcast(workspaceId);
      return send(res, 200, removed);
    }
    fail(405, 'This method is unavailable.');
  }
  if (sub === '/inbox' && method === 'POST') {
    const data = await readJson(req, replyRequestLimit);
    if (data.channel !== 'email') fail(400, 'Choose email as the conversation channel.');
    const address = field(data.address, 254, 'a recipient email').toLowerCase();
    if (!emailPattern.test(address)) fail(400, 'Enter one valid recipient email address.');
    const name = data.name ? field(data.name, 100, 'a recipient name') : '';
    const subject = field(typeof data.subject === 'string' ? data.subject.replace(/[\x00-\x1f\x7f]/g, ' ') : undefined, 240, 'a subject');
    const body = field(data.message, replyTextLimit, 'a message');
    const { requestId } = data;
    if (typeof requestId !== 'string' || !/^[\w-]{1,70}$/.test(requestId)) fail(400, 'Invalid conversation request identifier.');
    if (!(await mailLeft(workspaceId))) fail(429, mailUsedUp);
    const id = await emailInbox.start(workspaceId, user.id, { address, name, subject, body, requestId },
      (await mailboxes.status(workspaceId)).address ?? (await workspaceAddress(workspaceId)) ?? emailDelivery.replyTo);
    await broadcast(workspaceId);
    return send(res, 201, await store.conversation(workspaceId, id, user.id));
  }
  if (sub === '/inbox' && method === 'GET') {
    const tagCatalog = await store.conversationTags.catalog(workspaceId);
    const search = await readInboxSearch(url.searchParams, tagCatalog);
    let matches;
    if (Object.values(search).some(Boolean)) {
      try {
        // A refresh nobody asked for, or a later page of the same results, may reuse a recent word search.
        const background = url.searchParams.get('background') === '1';
        const reuse = background || Number(url.searchParams.get('offset')) > 0;
        matches = await store.searchInbox(workspaceId, search, { signal: whileConnected(res), background, reuse });
      } catch (error) {
        // The read process stopped the search (too slow, or too busy). The desk keeps the list it has.
        if (error.status !== 503) throw error;
        return send(res, 503, { error: error.message, code: 'inbox_search_unavailable' });
      }
    }
    const userAvatarUrl = workspaceAvatarUrl(workspaceId, user.id, await store.userAvatars.versionFor(workspaceId, user.id));
    const inboxUser = userAvatarUrl ? { ...user, avatarUrl: userAvatarUrl } : user;
    if (url.searchParams.get('paged') === '1') {
      const rawQueue = (url.searchParams.get('queue') || 'all').trim();
      const queue = ['all', 'mine', 'unassigned', 'mentions', 'following', 'email', 'ai'].includes(rawQueue) || /^(?:team:)?[1-9]\d{0,15}$/.test(rawQueue) ? rawQueue : 'all';
      const rawTab = (url.searchParams.get('tab') || 'open').trim();
      const tab = ['open', 'waiting', 'resolved'].includes(rawTab) ? rawTab : 'open';
      const sort = (url.searchParams.get('sort') || 'newest').trim();
      const limit = Math.trunc(Number(url.searchParams.get('limit') || 100));
      const offset = Math.trunc(Number(url.searchParams.get('offset') || 0));
      const page = await store.listPage(workspaceId, user.id, { queue, tab, sort, limit, offset, matches });
      return send(res, 200, { user: inboxUser, agentName: user.name, workspace, demo, emailEnabled: workspaceEmail.mode !== 'unavailable',
        members: await accounts.members(workspaceId), teams: await inboxTeams.list(workspaceId),
        conversations: page.conversations, hasMore: page.hasMore, total: page.total, counts: page.counts,
        conversationTagCatalog: tagCatalog, conversationFieldCatalog: await store.conversationFields.catalog(workspaceId),
        slaPolicies: await store.sla.catalog(workspaceId), inboxViews: await store.inboxViews.list(workspace, user.id), matches });
    }
    return send(res, 200, { user: inboxUser, agentName: user.name, workspace, demo, emailEnabled: workspaceEmail.mode !== 'unavailable', members: await accounts.members(workspaceId),
      teams: await inboxTeams.list(workspaceId), conversations: await store.list(workspaceId, user.id),
      conversationTagCatalog: tagCatalog, conversationFieldCatalog: await store.conversationFields.catalog(workspaceId),
      slaPolicies: await store.sla.catalog(workspaceId), inboxViews: await store.inboxViews.list(workspace, user.id), matches });
  }
  const conversationTag = /^\/inbox\/(\d+)\/tags$/.exec(sub);
  const conversationFieldCatalog = /^\/conversation-fields(?:\/(\d+))?$/.exec(sub);
  if (conversationFieldCatalog) {
    const id = conversationFieldCatalog[1] === undefined ? null : Number(conversationFieldCatalog[1]);
    if (id !== null && (!Number.isSafeInteger(id) || id < 1)) fail(404, 'Conversation field not found.');
    if (method === 'GET' && id === null) return send(res, 200, { fields: await store.conversationFields.catalog(workspaceId) });
    if (workspace.role !== 'owner') fail(403, 'Only workspace owners can manage conversation fields.');
    if ((method === 'POST' && id === null) || (method === 'PATCH' && id !== null)) {
      const field = await store.conversationFields.saveDefinition(workspaceId, id, await readJson(req));
      await broadcast(workspaceId);
      return send(res, id === null ? 201 : 200, field);
    }
    fail(405, 'This method is unavailable.');
  }
  const conversationFieldValue = /^\/inbox\/(\d+)\/fields\/(\d+)$/.exec(sub);
  if (conversationFieldValue && method === 'PATCH') {
    const [id, fieldId] = conversationFieldValue.slice(1).map(Number);
    if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(fieldId) || fieldId < 1)
      fail(404, 'Conversation field not found.');
    const { value } = await readJson(req) ?? {};
    const fields = await store.conversationFields.saveValue(workspaceId, id, fieldId, value);
    await broadcast(workspaceId);
    return send(res, 200, { fields });
  }
  if (conversationTag && method === 'POST') {
    const id = Number(conversationTag[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Conversation not found.');
    const { tagId, enabled, messageId } = await readJson(req);
    const tags = await store.setConversationTag(workspaceId, id, tagId, enabled, messageId);
    await broadcast(workspaceId);
    return send(res, 200, { tags });
  }
  const validateInboxChanges = async ({ status, assignee, priority, snoozedUntil, teamId }) => {
    if (status !== undefined && !['open', 'waiting', 'resolved'].includes(status)) fail(400, 'Invalid status.');
    if (priority !== undefined && (typeof priority !== 'string' || !Object.hasOwn(inboxPriorities, priority))) fail(400, 'Invalid priority.');
    if (assignee != null && (!Number.isSafeInteger(assignee) || !(await accounts.assignable(workspaceId, assignee))))
      fail(400, 'Select a teammate with a full seat in this workspace.');
    if (teamId != null && (!Number.isSafeInteger(teamId) || !(await inboxTeams.name(workspaceId, teamId))))
      fail(400, 'Choose a team inbox in this workspace.');
    if (snoozedUntil !== undefined && (status !== undefined && status !== 'waiting' ||
      !Number.isSafeInteger(snoozedUntil) || snoozedUntil <= Date.now() || !Number.isFinite(new Date(snoozedUntil).getTime())))
      fail(400, 'Choose a future snooze time.');
    if (snoozedUntil !== undefined) status = 'waiting';
    return Object.fromEntries(Object.entries({ status, assignee, priority, snoozedUntil, teamId }).filter(([, value]) => value !== undefined));
  };
  const selectedInboxIds = ids => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 250 || ids.some(id => !Number.isSafeInteger(id) || id < 1))
      fail(400, 'Select 1–250 conversations.');
    return [...new Set(ids)];
  };
  if (sub === '/inbox/bulk' && method === 'PATCH') {
    const { ids, status, assignee, priority, snoozedUntil, teamId } = await readJson(req);
    const unique = selectedInboxIds(ids);
    const changes = await validateInboxChanges({ status, assignee, priority, snoozedUntil, teamId });
    if (!Object.keys(changes).length) fail(400, 'Choose a conversation change.');
    if (!(await store.changeConversations(workspaceId, unique, user.id, changes))) fail(404, 'Some selected conversations are no longer available.');
    await broadcast(workspaceId);
    return send(res, 200, { updated: unique });
  }
  if (sub === '/inbox/export' && method === 'POST') {
    const { ids, includeNotes = false } = await readJson(req);
    if (typeof includeNotes !== 'boolean') fail(400, 'Choose whether to include internal notes.');
    const transcript = await store.exportConversations(workspaceId, selectedInboxIds(ids), includeNotes);
    if (transcript === null) fail(404, 'Some selected conversations are no longer available.');
    res.setHeader('Content-Disposition', 'attachment; filename="plentychat-conversations.txt"');
    return send(res, 200, transcript, 'text/plain');
  }
  if (sub === '/inbox/presence' && method === 'PATCH') {
    const { tab, revision, conversation } = await readJson(req);
    if (!presenceTab(tab) || !Number.isSafeInteger(revision) || revision < 1 ||
      (conversation !== null && (!Number.isSafeInteger(conversation) || conversation < 1)))
      fail(400, 'Choose a valid conversation and open tab.');
    if (conversation !== null && !(await store.inboxHasConversation(workspaceId, conversation)))
      fail(404, 'Conversation not found.');
    return send(res, 200, { connected: await presence.update(workspaceId, user.id, token, tab, revision, conversation) });
  }
  const typingRoute = /^\/inbox\/(\d+)\/typing$/.exec(sub);
  if (typingRoute && method === 'PATCH') {
    limit(`inbox-typing:${workspaceId}:${user.id}`, 450);
    const id = Number(typingRoute[1]);
    const { tab, revision, active } = await readJson(req, 512);
    if (!presenceTab(tab) || !Number.isSafeInteger(revision) || revision < 1 || typeof active !== 'boolean')
      fail(400, 'Choose a valid typing state and open tab.');
    if (!Number.isSafeInteger(id) || id < 1 || !(await store.inboxHasConversation(workspaceId, id)))
      fail(404, 'Conversation not found.');
    return send(res, 200, { connected: presence.typing(workspaceId, user.id, token, tab, revision, id,
      active && (await store.inboxCanType(workspaceId, id, user.id))) });
  }
  if (sub === '/inbox/stream' && method === 'GET') {
    if (listeners.size >= 100) fail(503, 'The live inbox has too many open tabs.');
    const tab = url.searchParams.get('tab');
    if (tab !== null && !presenceTab(tab)) fail(400, 'Choose a valid tab.');
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    if (tab) {
      for (const [listener, scope] of listeners) {
        if (scope.workspace === workspaceId && scope.user === user.id && scope.token === token && scope.tab === tab) {
          await presence.leave(listener);
          listener.end();
        }
      }
    }
    listeners.set(res, { workspace: workspaceId, user: user.id, name: user.name, token, client, tab, seat: workspace.seat, revision: 0, conversation: null });
    res.on('close', () => presence.leave(res));
    if (tab) await presence.snapshot(res, workspaceId);
    return res.write('event: inbox\ndata: {"kind":"connected"}\n\n');
  }

  const reactionRoute = /^\/inbox\/(\d+)\/notes\/(\d+)\/reactions$/.exec(sub);
  if (reactionRoute && method === 'PATCH') {
    const [id, message] = reactionRoute.slice(1).map(Number);
    if (!Number.isSafeInteger(id) || !Number.isSafeInteger(message)) fail(404, 'Internal note not found.');
    const { reaction, active } = await readJson(req);
    if (typeof reaction !== 'string' || !Object.hasOwn(noteReactions, reaction) || typeof active !== 'boolean')
      fail(400, 'Choose a valid note reaction.');
    const thread = await store.reactToNote(workspaceId, id, user.id, message, reaction, active);
    if (!thread) fail(404, 'Internal note not found.');
    await broadcast(workspaceId);
    return send(res, 200, thread);
  }
  const claim = /^\/inbox\/(\d+)\/claim$/.exec(sub);
  const launchWorkflow = /^\/inbox\/(\d+)\/workflow$/.exec(sub);
  if (launchWorkflow && method === 'POST') {
    const id = Number(launchWorkflow[1]);
    const { workflowId } = await readJson(req);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Conversation not found.');
    if (!Number.isSafeInteger(workflowId) || workflowId < 1) fail(400, 'Choose a reusable workflow.');
    const thread = await store.runInboxWorkflow(workspaceId, id, user.id, workflowId);
    if (!thread) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    return send(res, 200, thread);
  }
  if (claim && method === 'POST') {
    const id = Number(claim[1]);
    if (!Number.isSafeInteger(id)) fail(404, 'Conversation not found.');
    const thread = await store.claimConversation(workspaceId, id, user.id);
    if (!thread) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    return send(res, 200, thread);
  }
  const undoReply = /^\/inbox\/(\d+)\/pending-replies\/(\d+)\/undo$/.exec(sub);
  if (undoReply && method === 'POST') {
    const id = Number(undoReply[1]);
    const pendingId = Number(undoReply[2]);
    if (![id, pendingId].every(value => Number.isSafeInteger(value) && value > 0)) fail(404, 'Queued reply not found.');
    const draft = await store.chatReplyQueue.undo(workspaceId, id, user.id, pendingId);
    await broadcast(workspaceId, 'inbox', user.id);
    return send(res, 200, { draft, thread: await lookup(id) });
  }
  const suggestedReply = /^\/inbox\/(\d+)\/suggested-reply$/.exec(sub);
  if (suggestedReply && method === 'POST') {
    const id = Number(suggestedReply[1]);
    if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Conversation not found.');
    limit(`suggested-reply:${workspaceId}:${user.id}`, 240);
    const suggestion = await replySuggestions.suggest(workspaceId, id);
    if (!suggestion) fail(404, 'Conversation not found.');
    res.setHeader('Cache-Control', 'private, no-store');
    return send(res, 200, suggestion);
  }
  const match = /^\/inbox\/(\d+)(\/messages)?$/.exec(sub);
  if (!match) fail(404, 'Page not found.');
  const id = Number(match[1]);
  if (!Number.isSafeInteger(id)) fail(404, 'Conversation not found.');
  if (method === 'GET' && !match[2]) {
    const thread = await lookup(await store.conversationMerge.alias(workspaceId, id));
    if (!thread) fail(404, 'Conversation not found.');
    if ((await messengerCalls.hasCall(workspaceId, thread.id))) res.setHeader('X-Bettercom-Call', '1');
    return send(res, 200, thread);
  }
  if (method === 'DELETE' && !match[2]) {
    if (workspace.role !== 'owner') fail(403, 'Only a workspace owner can permanently delete conversations.');
    const retention = url.searchParams.get('retain_metrics') ?? 'true';
    if (!['true', 'false'].includes(retention)) fail(400, 'Choose whether to retain reporting metrics.');
    const { confirmation } = await readJson(req);
    const result = await store.deleteConversation(workspaceId, id, user.id, confirmation, retention === 'true');
    if (!result) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    await broadcast(workspaceId, 'tickets');
    return send(res, 200, result);
  }
  if (method === 'POST' && match[2]) {
    const { message = '', kind = 'reply', requestId, articles = [], replyToMessageId, participantId, attachments = [] } =
      await readJson(req, replyAttachmentRequestLimit);
    if (!['reply', 'note'].includes(kind)) fail(400, 'Invalid message type.');
    if (!Array.isArray(articles)) fail(400, 'Choose published Help Center articles.');
    if (!Array.isArray(attachments)) fail(400, 'Attach files to the reply.');
    if (attachments.length && kind !== 'reply') fail(400, 'Internal notes can’t include attachments.');
    if (requestId !== undefined && (typeof requestId !== 'string' || !/^[\w-]{1,70}$/.test(requestId))) fail(400, 'Invalid reply identifier.');
    if (replyToMessageId !== undefined && (!Number.isSafeInteger(replyToMessageId) || replyToMessageId < 1))
      fail(400, 'Choose a valid message to reply to.');
    if (participantId !== undefined && (!Number.isSafeInteger(participantId) || participantId < 1 || kind !== 'reply' || !requestId ||
        typeof message !== 'string' || !message.trim())) fail(400, 'Choose an email participant and write a public reply.');
    const body = (articles.length || attachments.length) && typeof message === 'string' && !message.trim() ? '' : field(message, replyTextLimit, 'a message');
    if (kind === 'reply') {
      presence.clearTyping(workspaceId, id, user.id);
      const queued = await store.chatReplyQueue.enqueue(workspaceId, id, user.id, requestId,
        { body, articleRefs: articles, replyToMessageId, participantId, ...(attachments.length && { attachments }) });
      if (queued) {
        if (queued.state === 'pending') await broadcast(workspaceId, 'inbox', user.id);
        return send(res, queued.state === 'pending' ? 202 : 200, { ...await lookup(id), queuedReply: queued });
      }
    }
    const thread = await store.addReply(workspaceId, id, user.id, kind === 'note' ? 'note' : 'agent', body, requestId, articles, replyToMessageId, participantId,
      attachments);
    if (!thread) fail(404, 'Conversation not found.');
    await broadcast(workspaceId);
    return send(res, 201, thread);
  }
  if (method === 'PATCH' && !match[2]) {
    const { status, assignee, unread, seenThrough, priority, snoozedUntil, teamId, tab } = await readJson(req);
    const assigneeId = legacy && assignee === 'owner' ? 1 : assignee;
    const changes = await validateInboxChanges({ status, assignee: assigneeId, priority, snoozedUntil, teamId });
    if (unread !== undefined && ![0, 1].includes(unread)) fail(400, 'Invalid unread state.');
    if (seenThrough !== undefined && (!Number.isSafeInteger(seenThrough) || seenThrough < 0)) fail(400, 'Invalid message cursor.');
    const readOnly = Object.keys(changes).length === 0 && unread !== undefined;
    if (readOnly && unread === 0 && url.searchParams.get('ack') === '1') {
      const result = await store.markConversationRead(workspaceId, id, user.id, seenThrough);
      if (!result) fail(404, 'Conversation not found.');
      if (result.changed) await broadcast(workspaceId, 'inbox', user.id, { kind: 'read', id, unread: result.unread, ...(presenceTab(tab) && { tab }) });
      return send(res, 200, result);
    }
    const thread = await store.changeConversation(workspaceId, id, user.id, { ...changes, unread, seenThrough });
    if (!thread) fail(404, 'Conversation not found.');
    if (readOnly) await broadcast(workspaceId, 'inbox', user.id, { kind: 'read', id, unread: thread.unread, ...(presenceTab(tab) && { tab }) });
    else await broadcast(workspaceId);
    return send(res, 200, thread);
  }
  fail(405, 'This method is unavailable.');
}

// In production the desk's ~100 ES modules go out as one file, so a desk load waits for a single request instead of
// a module waterfall in which any failed file blanks the page. Development keeps the plain modules: edits show up on
// reload without a restart or rebuild, and devtools show the original files. The article editor stays a lazy,
// separately bundled import so tiptap isn't in the desk bundle (bundles.mjs).
const deskBundled = process.env.NODE_ENV === 'production';
// A release carries its bundles ready-made (package-release.sh), so production reads them instead of running esbuild.
// SUPPORT_BUNDLES names another directory; development always builds them, so edits show up.
const prebuiltBundles = deskBundled ? process.env.SUPPORT_BUNDLES || fileURLToPath(new URL('./public/.bundles', import.meta.url)) : null;
/** @param {keyof typeof import('./bundles.mjs').bundles} name */
async function loadBundle(name) {
  if (prebuiltBundles) {
    try {
      return packBundle(await readFile(join(prebuiltBundles, name)));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return packBundle(await buildBundle(name));
}
let deskBundle;
function buildDeskBundle() {
  deskBundle ??= loadBundle('desk.js').catch(error => {
    // desk.js still works as plain modules. The files can't change while this process runs, so don't retry.
    // A release package rehearsed on a Mac lands here because it carries Linux esbuild.
    console.error(`Serving /desk.js as separate modules because it couldn't be bundled: ${error.message}`);
    return null;
  });
  return deskBundle;
}
if (deskBundled) buildDeskBundle();

let articleEditorBundle;
let embedBundle;
const staticAssetCache = new Map();
const unindexedPages = new Set([...deskPages, '/chat', '/widget', '/messenger-brand-preview.html']);
async function serveAsset(res, path, measure = false) {
  const [source, type] = assets.get(path);
  if (path === '/desk.js' && deskBundled) {
    const bundle = await buildDeskBundle();
    if (bundle) return sendBundle(res, bundle, type);
  }
  if (path === '/embed.js') {
    embedBundle ??= loadBundle('embed.js').catch(error => {
      embedBundle = undefined;
      throw error;
    });
    return sendBundle(res, await embedBundle, type);
  }
  if (path === '/article-editor.js') {
    articleEditorBundle ??= loadBundle('article-editor.js').catch(error => {
      articleEditorBundle = undefined;
      throw error;
    });
    return sendBundle(res, await articleEditorBundle, type);
  }
  if (deskBundled && typeof source === 'string' && compressible.test(type) && !deskPages.has(path) && !marketingPages.has(path) && !unindexedPages.has(path) && path !== '/') {
    let cached = staticAssetCache.get(path);
    if (!cached) {
      cached = readFile(new URL(`./public/${source}`, import.meta.url)).then(packBundle).catch(error => {
        staticAssetCache.delete(path);
        throw error;
      });
      staticAssetCache.set(path, cached);
    }
    return sendBundle(res, await cached, type);
  }
  let content = typeof source === 'function' ? source() : await readFile(new URL(`./public/${source}`, import.meta.url));
  if (unindexedPages.has(path) || (demo && marketingPages.has(path))) res.setHeader('X-Robots-Tag', 'noindex');
  if (marketingPages.has(path)) {
    const page = finishMarketingPage(content.toString(), path, marketingOrigin);
    return send(res, 200, measure ? withMeasurement(page) : page, type);
  }
  const html = deskPages.has(path) ? content.toString()
    .replaceAll('%SERVICE_NAME%', () => escapeHTML(serviceName))
    .replaceAll('%API_ORIGIN%', () => escapeHTML(apiOrigin || '')) : content;
  send(res, 200, html, type);
}

const sessionPaths = new Set(['/api/session', '/api/login', '/api/logout', '/api/invitations/check', '/api/invitations/accept']);
const rehearsalSessions = new Set(['/api/session', '/api/login', '/api/logout']);

async function forwardingStatus(workspace) {
  const record = await emailForwarding.get(workspace);
  if (!record) return { state: 'available' };
  return { state: record.verifiedAt == null ? 'pending' : 'verified', address: record.address,
    destination: forwarding.destination(record.token), verifiedAt: record.verifiedAt,
    ...(record.verifiedAt == null && { testSubject: forwardingTestSubject(record.testCode) }),
    ...(Date.now() - record.gmailCodeAt < 30 * 60_000 && record.gmailCode && { gmailCode: record.gmailCode }),
    ...(record.verifiedAt == null && providerMessage(record)) };
}

// The provider's confirmation email (or any message sent straight to the forwarding address), shown for a day.
function providerMessage(record) {
  if (!record.providerMessage || !(Date.now() - record.providerMessageAt < 24 * 60 * 60_000)) return null;
  try {
    const { from, subject, text } = JSON.parse(record.providerMessage);
    return { providerMessage: { from, subject, text, receivedAt: record.providerMessageAt } };
  } catch {
    return null;
  }
}

const payingStatuses = new Set(['active', 'trialing', 'past_due']);

// Stores a Pro subscription for the workspace. When another paying subscription is already linked, that one is read back
// from Stripe first, so a cancellation PlentyChat missed doesn't keep the new subscription out. A workspace keeps one
// linked subscription; a second paying one (two checkouts finished at once) is logged for a refund, never linked.
async function applySubscription(workspace, subscription, actor = null) {
  const { workspacePlans } = store;
  const stored = await workspacePlans.otherPayingSubscription(workspace, subscription.id);
  if (stored) {
    // A subscription Stripe no longer has (test data wiped, say) counts as cancelled.
    const fresh = await stripe.retrieveSubscription(stored).catch(error => {
      if (error.stripeStatus === 404) return { id: stored, status: 'canceled' };
      throw error;
    });
    await workspacePlans.syncSubscription(workspace, fresh, actor);
  }
  if ((await workspacePlans.otherPayingSubscription(workspace, subscription.id)) && payingStatuses.has(subscription.status))
    console.warn(`Workspace ${workspace} has a second Pro subscription in Stripe (${subscription.id}, ${subscription.status}) besides ${stored}. It isn't linked: cancel and refund it in Stripe.`);
  return workspacePlans.syncSubscription(workspace, subscription, actor);
}

// The workspace's plan as the Billing page shows it.
async function planView(workspace) {
  return { ...await store.workspacePlans.summary(workspace), priceMinor: proPriceMinor, canUpgrade: Boolean(stripe || store.selfHostedPro),
    ...(store.selfHostedPro && { selfHosted: true }) };
}

// A self-hosted server buying or renewing Pro (pro-licenses.mjs). Servers call this, not browsers.
async function handleLicense(req, res, action) {
  if (!licenseSales || req.method !== 'POST') fail(404, 'Page not found.');
  limit(`license:${limitAddress(req)}`, 120);
  if (action === 'checkout') limit(`license-checkout:${limitAddress(req)}`, 15);
  return send(res, 200, await licenseSales.handle(action, bearer(req), await readJson(req, 2_000), Date.now(),
    () => {
      limit(`license-new:${limitAddress(req)}`, 5);
      limit('license-new', 2_000);
    }));
}

// Stripe tells PlentyChat when a Pro subscription starts, changes, or ends. Each event names a subscription, which is
// read back from Stripe, so events that arrive late or out of order still leave the latest state.
async function handleStripeWebhook(req, res) {
  if (!stripe || req.method !== 'POST') fail(404, 'Page not found.');
  const event = stripe.verify(await readBody(req, 512_000), req.headers['stripe-signature']);
  const object = event?.data?.object;
  const id = value => typeof value === 'string' ? value : value?.id;
  let target = null;
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event?.type) && object?.mode === 'subscription') {
    target = { subscriptionId: id(object.subscription), workspace: await store.workspacePlans.workspaceFor({ workspaceId: object.client_reference_id }) };
  } else if (typeof event?.type === 'string' && event.type.startsWith('customer.subscription.')) {
    target = { subscriptionId: object?.id, workspace: await store.workspacePlans.workspaceFor({
      subscriptionId: object?.id, customerId: id(object?.customer), workspaceId: object?.metadata?.workspace_id }) };
  }
  if ((await target?.workspace) && target.subscriptionId) {
    const subscription = await stripe.retrieveSubscription(target.subscriptionId);
    if (stripe.sellsPro(subscription)) {
      const before = (await store.workspacePlans.summary(await target.workspace)).plan;
      const after = (await applySubscription(await target.workspace, subscription)).plan;
      if (before !== after) console.log(`Workspace ${await target.workspace} moved to ${after === 'pro' ? 'Pro' : 'Free'} (Stripe ${subscription.status}).`);
    }
  }
  return send(res, 200, { received: true });
}

// Cloudflare Email Routing hands each email to the Worker, which posts it here with the envelope recipient.
async function handleRoutedEmail(req, res) {
  const credential = bearer(req);
  if (!forwarding || req.method !== 'POST' || !credential ||
    !timingSafeEqual(hash(credential), hash(forwarding.secret))) fail(404, 'Page not found.');
  const destination = req.headers['x-bettercom-mail-to']?.toLowerCase();
  const received = await receiveRoutedMail(destination, async () => {
    if (req.headers['content-type'] !== 'message/rfc822') fail(415, 'Send an email message.');
    return readBody(req, maxMailBytes);
  });
  if (!received) fail(404, 'This forwarding address is unavailable.');
  return send(res, 204, '');
}

// Files one email that arrived for one of PlentyChat's addresses: a workspace's forwarding address or its own address.
// readSource is called only when a live workspace receives mail there. Resolves to false when none does.
/**
 * @param {(...args: any[]) => Promise<any>} readSource
 */
async function receiveRoutedMail(destination, readSource) {
  const token = forwarding.token(destination);
  const ownWorkspace = !token && (await workspaceSenders?.workspaceFor(destination));
  if (ownWorkspace) return await receiveWorkspaceMail(await readSource(), ownWorkspace, destination);
  const record = token && (await emailForwarding.find(token));
  const active = async () => record && !mailboxes.hasImap(record.workspace) && (await accounts.workspaceById(record.workspace))?.environment === 'live';
  if (!(await active())) return false;
  const source = await readSource();
  const { mail, toSupport, gmailCode, notice } = await parseRoutedInbound(source, record.address, destination);
  const current = await emailForwarding.find(token);
  if (!current || !(await active())) return false;
  const now = Date.now();
  if (!current.verifiedAt && gmailCode) await emailForwarding.saveGmailCode(token, gmailCode, now);
  if (!current.verifiedAt && notice) await emailForwarding.saveProviderMessage(token, notice, now);
  if (mail && toSupport && isForwardingTest(mail.subject, record.testCode)) {
    await emailForwarding.verify(token, record.address, now);
  } else if (mail && (current.verifiedAt || toSupport) && (await emailInbox.ingest(record.workspace, record.address, mail))) {
    await inboxMailChanged(record.workspace);
  }
  return true;
}

// Mail sent straight to one of a workspace's addresses, usually a customer replying to an email from PlentyChat. Only mail
// addressed to it is kept, so nobody can forward another mailbox into a workspace whose address they can guess.
async function receiveWorkspaceMail(source, workspace, address) {
  const { mail, toSupport } = await parseRoutedInbound(source, address, address);
  if (mail && toSupport && (await workspaceSenders.workspaceFor(address)) === workspace && (await emailInbox.ingest(workspace, address, mail)))
    await inboxMailChanged(workspace);
  return true;
}

// Amazon SES reports the sender's authentication instead of rejecting mail, so PlentyChat applies the policy itself.
// A workspace's own address keeps refusing mail that fails a DMARC policy of reject or quarantine, as Cloudflare
// did. Forwarded mail often fails those checks, so it relies on the filtering of the mailbox that forwarded it.
async function receiveSesMail(source, destination, verdicts) {
  if (!forwarding.token(destination) && verdicts.dmarc === 'FAIL' && ['reject', 'quarantine'].includes(verdicts.dmarcPolicy))
    return false;
  return receiveRoutedMail(destination, () => source);
}

async function handleSmsRelay(req, res, url) {
  const route = /^\/sms-relay\/([a-z0-9-]{1,70})\/(inbound|claim|ack)$/.exec(url.pathname);
  if (!route) fail(404, 'This SMS relay endpoint is unavailable.');
  if (!appOrigin?.startsWith('https:') && !(loopback.has(host) && loopback.has(requestAddress(req)) && loopback.has(url.hostname)))
    fail(403, 'Use HTTPS to access SMS relays.');
  const sender = smsRelays.authenticate(route[1], bearer(req));
  const workspace = sender && (await accounts.workspaceBySlug(route[1]));
  if (workspace?.environment !== 'live') fail(401, 'Provide a valid SMS relay credential.');
  await requireWorkspaceAccess(workspace.id, workspaceClient(req));
  limit('sms-relay:' + workspace.id, 3600);
  if (req.method !== 'POST') fail(405, 'This relay action requires POST.');
  const input = await readJson(req, 12_000);
  if (route[2] === 'claim') {
    const message = await store.smsRelay.claim(workspace.id, sender);
    if (message) await broadcast(workspace.id);
    return send(res, 200, { message });
  }
  if (route[2] === 'ack') {
    await store.smsRelay.acknowledge(workspace.id, sender, input);
    await broadcast(workspace.id);
    await broadcast(workspace.id, 'sequences');
    return send(res, 200, { acknowledged: true });
  }
  const result = await store.smsRelay.inbound(workspace.id, sender, input);
  if (!result.repeated && result.status !== 'suppressed') await broadcast(workspace.id);
  return send(res, result.threadId && !result.repeated ? 201 : 200, result);
}

function metaProof(req) {
  return (req.headers.cookie || '').match(/(?:^|;\s*)bettercom_meta=([\w-]{43})(?:;|$)/)?.[1];
}

function metaCookie(res, origin, value, age) {
  const secure = origin.startsWith('https:') ? '; Secure' : '';
  res.appendHeader('Set-Cookie', `bettercom_meta=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${secure}`);
}

// Facebook sends the person who connected a Page back here; they then pick the Page in Settings.
async function handleMetaCallback(req, res, url) {
  const origin = store.metaChannels.available && authenticationOrigin(req, url);
  if (!origin || req.method !== 'GET') fail(404, 'Page not found.');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Referrer-Policy', 'no-referrer');
  limit('meta-callback:' + limitAddress(req), 60);
  const result = await (store.metaChannels).finish(metaProof(req), sessionToken(req), origin, url.searchParams);
  if (result.expired) metaCookie(res, origin, '', 0);
  const query = new URLSearchParams({ section: 'channels', setting: 'meta-channels',
    meta: result.expired ? 'expired' : result.cancelled ? 'cancelled' : result.failed ? 'failed' : 'pages' });
  if (result.workspaceId) query.set('workspace', result.workspaceId);
  return res.writeHead(303, { Location: '/desk/settings?' + query }).end();
}

// Meta checks the address once with a GET, then POSTs every Facebook and Instagram message, signed with the app secret.
async function handleMetaWebhook(req, res, url) {
  if (!store.metaChannels.available) fail(404, 'Page not found.');
  if (req.method === 'GET') {
    limit('meta-verify:' + limitAddress(req), 60);
    const challenge = (store.metaChannels).verify(url.searchParams);
    if (!challenge) fail(403, 'This verification request doesn’t match.');
    return send(res, 200, challenge, 'text/plain');
  }
  if (req.method !== 'POST') fail(405, 'Use POST.');
  limit('meta-webhook', 60_000);
  await (store.metaChannels).webhook(await readBody(req, 1_000_000), req.headers['x-hub-signature-256']);
  return send(res, 200, 'EVENT_RECEIVED', 'text/plain');
}

async function handleChannelRelay(req, res, url) {
  const match = /^\/channel-relay\/([a-z0-9-]{1,70})\/(events|replies|consent)(?:\/(\d+)\/(ack|media))?$/.exec(url.pathname);
  if (!match || (match[2] !== 'replies' && match[3])) fail(404, 'This relay endpoint is unavailable.');
  if (!appOrigin?.startsWith('https:') && !(loopback.has(host) && loopback.has(requestAddress(req)) && loopback.has(url.hostname)))
    fail(403, 'Use HTTPS to access channel relays.');
  const binding = channelRelays.authenticate(match[1], bearer(req));
  const workspace = binding && (await accounts.workspaceBySlug(binding.workspace));
  if (!workspace || workspace.environment === 'developer') fail(401, 'Provide a valid channel relay credential.');
  await requireWorkspaceAccess(workspace.id, workspaceClient(req));
  limit('channel-relay:' + binding.id, 6000);
  if (req.method === 'POST' && match[2] === 'events') {
    const result = await store.channelRelay.receive(workspace.id, binding, await readJson(req, 28_000));
    if (!result.ignored && !result.repeated) await broadcast(workspace.id);
    return send(res, result.ignored || result.repeated ? 200 : 201, result);
  }
  if (req.method === 'POST' && match[2] === 'consent') {
    const result = await store.channelRelay.markConsent(workspace.id, binding, await readJson(req, 2_000));
    await broadcast(workspace.id);
    return send(res, 200, result);
  }
  if (req.method === 'GET' && match[2] === 'replies' && !match[3])
    return send(res, 200, { replies: await store.channelRelay.list(workspace.id, binding) });
  if (req.method === 'GET' && match[4] === 'media') {
    const reply = Number(match[3]);
    if (binding.kind !== 'whatsapp' || !Number.isSafeInteger(reply) || reply < 1) fail(404, 'Voice note unavailable.');
    const file = await store.channelRelayVoiceNotes.pending(workspace.id, binding.id, reply);
    if (!file || !(await store.channelRelay.thread(workspace.id, file.conversation))?.freeform) fail(404, 'Voice note unavailable.');
    return sendRelayVoiceAudio(res, file.bytes);
  }
  if (req.method === 'POST' && match[4] === 'ack') {
    const reply = Number(match[3]);
    if (!Number.isSafeInteger(reply) || reply < 1) fail(404, 'This relay reply is unavailable.');
    await store.channelRelay.acknowledge(workspace.id, binding, reply);
    await broadcast(workspace.id);
    return send(res, 200, { acknowledged: true });
  }
  fail(405, 'This relay action is unavailable.');
}

// With async durable commits, nothing leaves the server before the commits made ahead of it are durable: each write
// to a response, and each outgoing request, waits for them. A failed transfer stops the server first.
// 'async-relaxed' holds a response only for the request's own commits: another request may show a commit that is still
// travelling (as a primary does under Postgres synchronous replication), but nothing is acknowledged before it's durable.
const requestCommits = new AsyncLocalStorage();
if (durableCommits === 'async-relaxed') store.onCommit(seq => {
  const own = requestCommits.getStore();
  if (own) own.seq = seq;
});
function holdUntilDurable(res, own) {
  let queue = null;
  for (const name of ['write', 'end']) {
    const direct = res[name];
    res[name] = function (...args) {
      const barrier = own ? (own.seq ? store.durableBarrier(own.seq) : null) : store.durableBarrier();
      if (!queue && !barrier) return direct.apply(this, args);
      queue = Promise.all([queue, barrier]).then(() => {
        try { direct.apply(this, args); } catch (error) { res.destroy(error); }
      });
      return name === 'end' ? this : true;
    };
  }
}
if (durableCommits !== 'sync') {
  const direct = globalThis.fetch;
  globalThis.fetch = async (...args) => {
    await store.durableBarrier();
    return direct(...args);
  };
}

// Requests being answered, so a stopping server can wait for them.
let requestsInFlight = 0;
let requestsDone = null;
const server = createServer(async (req, res) => {
  requestsInFlight++;
  res.once('close', () => {
    if (--requestsInFlight === 0) requestsDone?.();
  });
  return timeRequest(req, res, () => serve(req, res));
});
function serve(req, res) {
  if (req.url === '/healthz' || req.url?.startsWith('/healthz?')) return answerHealth(res);
  if (!role.web) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end('This PlentyChat process runs background work (SUPPORT_ROLE=jobs) and answers only /healthz.\n');
  }
  if (durableCommits === 'sync') return handleRequest(req, res);
  const own = durableCommits === 'async-relaxed' ? { seq: 0 } : null;
  holdUntilDurable(res, own);
  return own ? requestCommits.run(own, handleRequest, req, res) : handleRequest(req, res);
}
// GET /healthz: 200 while the process can answer and reach its database, 503 once it is stopping or the database
// doesn't answer within two seconds. It names the role and the release; it needs no sign-in and says nothing else.
// Only the supervisor's start of a new release (BETTERCOM_READY_PATH) and outside monitors ask: a 503 restarts nothing.
// While the database restarts or fails over, a new connection is asked for again for about 12 s (retryConnect in
// postgres-db.mjs): checks within 2 s of each other share one database ping instead of each queueing its own (a ping
// older than that may be stuck on a connection that went silent, so the next check starts a new one), and the
// warning is written at most every 10 s.
let healthPing = null;
let healthPingAt = 0;
let healthPings = 0;
let healthWarnedAt = -Infinity;
async function answerHealth(res) {
  const answer = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ...body, role: role.name, release: process.env.BETTERCOM_RELEASE?.slice(0, 12) || null }));
  };
  if (shuttingDown()) return answer(503, { status: 'stopping' });
  let timer;
  try {
    if (!healthPing || Date.now() - healthPingAt >= 2_000) {
      const number = ++healthPings;
      healthPing = Promise.resolve().then(() => store.ping());
      healthPing.catch(() => {}).finally(() => { if (healthPings === number) healthPing = null; });
      healthPingAt = Date.now();
    }
    await Promise.race([healthPing, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('The database did not answer within 2 s.')), 2_000);
    })]);
  } catch (error) {
    if (Date.now() - healthWarnedAt >= 10_000) {
      healthWarnedAt = Date.now();
      console.warn('Health check: ' + (error?.message ?? error));
    }
    return answer(503, { status: 'database unavailable' });
  } finally {
    clearTimeout(timer);
  }
  return answer(200, { status: 'ok' });
}

async function handleRequest(req, res) {
  res.acceptsGzip = req.method !== 'HEAD' && acceptsGzip(req.headers['accept-encoding']);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  // Tells the tooling its request reached a server that leaves it out of the statistics (the load script checks it).
  if (!recorded(req)) res.setHeader('X-Bettercom-Tooling', 'unrecorded');
  let mappedHelp;
  try {
    mappedHelp = await helpDomains.route(req);
    if (mappedHelp) return await handleMappedHelp(req, res, mappedHelp);
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const { pathname: path } = url;
    if (rehearsal && !rehearsalSessions.has(path)) {
      const deskEndpoint = path.startsWith('/api/workspaces/') || path === '/api/inbox' || path.startsWith('/api/inbox/');
      const asset = assets.has(path) && !['/chat', '/widget', '/embed.js'].includes(path) && !demoChatPages.has(path);
      if (!deskEndpoint && !asset) fail(404, 'This surface is unavailable during a local rehearsal.');
      if (req.method !== 'GET') fail(409, 'A rehearsal is read-only.');
    }
    if (path === '/__bettercom/inbound-email') return await handleRoutedEmail(req, res);
    if (path === '/api/stripe/webhook') return await handleStripeWebhook(req, res);
    const licenseAction = /^\/api\/licenses\/(checkout|refresh|portal|engine)$/.exec(path);
    if (licenseAction) return await handleLicense(req, res, licenseAction[1]);
    if (['/chat', '/widget'].includes(path) || path.startsWith('/api/widget/')) await requireDeveloperPreview(req, res, url, await widgetWorkspace(url));
    const brandPreview = path === '/messenger-brand-preview.html';
    const ancestors = brandPreview ? "'self'" : path === '/widget' ? (widgetOrigins.length ? ["'self'", ...widgetOrigins].join(' ') : '*') : "'none'";
    const help = path === '/help' || path.startsWith('/help/');
    const hasArticles = help || deskPages.has(path) || ['/chat', '/widget'].includes(path);
    const frameSources = [...(!rehearsal && hasArticles ? articleEmbedOrigins : []),
      ...(deskPages.has(path) || !rehearsal && demoChatPages.has(path) ? ["'self'"] : [])];
    const productionSite = !rehearsal && marketingOrigin === measurementOrigin && url.host === new URL(measurementOrigin).host;
    const measure = productionSite && req.method === 'GET' && (marketingPages.has(path) || path === signupPath);
    if (measure) frameSources.push('https://www.googletagmanager.com');
    const frames = frameSources.length ? ' frame-src ' + frameSources.join(' ') + ';' : '';
    const images = measure ? googleImages : brandPreview ? ' blob:' : hasArticles ? (rehearsal ? '' : ' https:') + (help ? '' : ' blob:') : '';
    const media = deskPages.has(path) ? " media-src 'self' blob:;" : '';
    const scripts = " 'self'" + (cloudflareAnalytics ? ' https://static.cloudflareinsights.com' : '') + (measure ? googleScripts : '');
    const connections = " 'self'" + (cloudflareAnalytics ? ' https://cloudflareinsights.com' : '') + (measure ? googleConnections : '');
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src${scripts}; style-src 'self'; img-src 'self'${images}; connect-src${connections}; base-uri 'none'; form-action 'self';${frames}${media} frame-ancestors ${ancestors}`);
    if (measure && path === signupPath) {
      res.setHeader('X-Robots-Tag', 'noindex');
      if (url.search || !takeSignup(req, sessionToken(req))) return res.writeHead(303, { Location: '/desk' }).end();
      return send(res, 200, signupPage, 'text/html');
    }
    if (req.method === 'GET' && path === '/robots.txt') {
      const rules = demo ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nDisallow: /api/\n';
      const sitemap = marketingOrigin ? `Sitemap: ${marketingOrigin}/sitemap.xml\n` : '';
      return send(res, 200, rules + sitemap, 'text/plain');
    }
    if (req.method === 'GET' && path === '/llms.txt' && !demo) return send(res, 200, llmsText(marketingOrigin), 'text/plain');
    if (req.method === 'GET' && path === '/sitemap.xml' && marketingOrigin) {
      const entries = Array.from(marketingPages.keys(), page => `  <url><loc>${marketingOrigin}${page}</loc></url>`);
      const sitemap = ['<?xml version="1.0" encoding="UTF-8"?>', '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...entries, '</urlset>'].join('\n');
      return send(res, 200, sitemap, 'application/xml');
    }
    if (help) return await handleHelp(req, res, url);
    const surveyResponse = /^\/survey-response\/([\w-]{43})(?:\/(\d{1,2}))?$/.exec(path);
    if (surveyResponse) return await handleSurveyResponse(req, res, url, surveyResponse);
    const newsRoute = /^\/news\/([\w-]{22})$/.exec(path);
    if (newsRoute && req.method === 'GET') {
      const center = await store.engagement.newsCenter(newsRoute[1], async workspace =>
        requireDeveloperPreview(req, res, url, await accounts.workspaceById(workspace)));
      if (!center) fail(404, 'This News Center is unavailable.');
      return send(res, 200, renderNewsCenter(center), 'text/html');
    }
    const emailActivity = /^\/email-engagement\/([\w-]{43})\/(open\.png|click)$/.exec(path);
    if (emailActivity && ['GET','HEAD'].includes(req.method)) {
      const isOpen=emailActivity[2]==='open.png';
      res.setHeader('Referrer-Policy','no-referrer');
      res.setHeader('Cache-Control','private, no-store');
      limit('email-engagement:'+limitAddress(req),3000);
      const observed=await store.outboundEngagement.track(emailActivity[1],isOpen ? 'open' : 'click',Date.now(),req.method==='GET');
      if (isOpen) return send(res,200,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=','base64'),'image/png');
      if (!observed?.destination) fail(404,'This campaign link is unavailable.');
      return res.writeHead(302,{Location:observed.destination}).end();
    }
    const optOut = /^\/unsubscribe\/([\w-]{43})$/.exec(path);
    if (optOut) {
      const token = optOut[1];
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'private, no-store');
      const category=await outbound.unsubscribeCategory(token);
      if (req.method === 'GET') {
        if (!(await outbound.canUnsubscribe(token))) fail(404, 'This unsubscribe link is unavailable.');
        return send(res, 200, unsubscribePage(false,category), 'text/html');
      }
      if (req.method !== 'POST') fail(405, 'This method is unavailable.');
      const workspace = await outbound.unsubscribe(token);
      if (workspace === null) fail(404, 'This unsubscribe link is unavailable.');
      await broadcast(workspace);
      return send(res, 200, unsubscribePage(true,category), 'text/html');
    }
    if (sessionPaths.has(path)) return await handleSession(req, res, url);
    if (path === '/api/account/google/start' || path === googleCallback || path === '/auth/google/verify') return await handleGoogleAuth(req, res, url);
    if (path === '/api/account/two-factor' || path.startsWith('/api/account/two-factor/')) return await handleAccountTotp(req, res, url);
    if (['/api/account/profile', '/api/account/avatar', '/api/account/email', '/api/account/email/cancel', '/api/account/password'].includes(path)) return await handleAccount(req, res, url);
    if (['/api/account/email/confirm', '/api/password-reset', '/api/password-reset/check', '/api/password-reset/complete'].includes(path))
      return await handleAccountRecovery(req, res, url);
    if (['/api/signup', '/api/signup/check', '/api/signup/complete'].includes(path)) return await handleSignup(req, res, url);
    if (path.startsWith('/scim/v2/')) return await handleScim(req, res, url);
    if (path.startsWith('/saml/')) return await handleSaml(req, res, url);
    if (path.startsWith('/channel-relay/')) return await handleChannelRelay(req, res, url);
    if (path === metaWebhookPath) return await handleMetaWebhook(req, res, url);
    if (path === metaCallbackPath) return await handleMetaCallback(req, res, url);
    if (path.startsWith('/sms-relay/')) return await handleSmsRelay(req, res, url);
    const smsPreference = /^\/sms-preferences\/([\w-]{43})$/.exec(path);
    if (smsPreference) {
      const key = smsPreference[1];
      limit('sms-preferences:' + limitAddress(req), 120);
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Robots-Tag', 'noindex');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      let data;
      if (req.method === 'GET') data = await store.smsPreferences.read(key);
      else if (req.method === 'POST') {
        helpFormOrigin(req, url);
        const fields = await readHelpForm(req, 3000, 'Submit the preference form.');
        data = await store.smsPreferences.update(key, fields.getAll('topic').map(value => /^\d+$/.test(value) ? Number(value) : NaN));
      } else fail(405, 'This action is unavailable.');
      const options = data.topics.map(item => `<p><label><input type="checkbox" name="topic" value="${item.id}" ${item.subscribed ? 'checked' : ''}>
        ${escapeHTML(item.name)}</label></p>`).join('');
      return send(res, 200, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
        <title>SMS preferences</title><link rel="stylesheet" href="/public-pages.css"></head><body class="public-page"><main class="public-card"><p class="public-eyebrow">Text message preferences</p><h1>SMS preferences</h1>
        <p class="public-lead">Choose messages for the number ending in ${escapeHTML(data.suffix)}.</p>
        ${req.method === 'POST' ? '<p class="public-success" role="status">Your preferences were saved.</p>' : ''}
        ${options ? `<form method="post"><div class="public-options">${options}</div><button type="submit">Save SMS preferences</button></form>` : '<p class="public-lead">No topics are available.</p>'}
        </main></body></html>`, 'text/html');
    }
    if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp' ||
      path === '/.well-known/oauth-authorization-server') return handleClaudeWellKnown(req, res, url);
    if (path.startsWith('/oauth/claude/')) return await handleClaudeOAuth(req, res, url);
    if (path === '/mcp') return await handleClaudeMcp(req, res, url);
    if (path.startsWith('/oauth/')) return await handleDemoOAuth(req, res, url);
    if (path === '/messenger/identity') return await handleMessengerIdentity(req, res);
    if (path === '/events' || path === '/events/identity') return await handleEventIngestion(req, res, path);
    const browserLine = /^\/(api\/)?browser-line\/([a-z0-9-]{1,120})$/.exec(path);
    if (browserLine && callsEnabled) return await handleBrowserPhoneLine(req, res, url, browserLine[2], Boolean(browserLine[1]));
    if (path === '/api/articles' || path.startsWith('/api/articles/')) return await handleArticlesApi(req, res, url);
    if (path === '/api/widget/events') return await handleBrowserEvent(req, res, url);
    if (path === '/api/widget/website-workflow') return await handleWebsiteWorkflow(req, res, url);
    if (path === '/api/widget/site-guides') return await handleSiteGuides(req, res, url);
    if (path === '/api/widget/launcher') return await handleWidgetLauncher(req, res, url);
    if (path === '/api/workflow-callback') return await handleWorkflowCallback(req, res);
    if (path === '/api/widget/attribution') return await handleAttribution(req, res, url);
    if (path.startsWith('/api/workspaces') || path === '/api/inbox' || path.startsWith('/api/inbox/')) return await handleAgent(req, res, url);
    if (path.startsWith('/api/widget/')) return await handleWidget(req, res, url);
    if (req.method === 'GET' && !assets.has(path)) {
      if (path === '/') return res.writeHead(302, { Location: '/desk' }).end();
      if (path === '/intercom-importer-guide') return res.writeHead(302, { Location: 'https://plentychat.co' + path }).end();
    }
    if (assets.has(path) && req.method === 'GET') return await serveAsset(res, path, measure);
    fail(404, 'Page not found.');
  } catch (error) {
    if (!error.status) console.error(error);
    if (res.sendingAsync || res.writableEnded) return;
    if (!res.headersSent && (mappedHelp && ['GET', 'HEAD'].includes(req.method) ||
      req.method === 'GET' && /^\/help(?:\/|\?|$)/.test(req.url))) send(res, error.status || 500, helpNotFound(), 'text/html');
    else if (!res.headersSent) send(res, error.status || 500, { error: error.status ? error.message : 'Something went wrong.' });
    else res.end();
  }
}

// Aborts when the client goes away before its answer is sent, so a read process stops work nobody will see.
function whileConnected(res) {
  const controller = new AbortController();
  res.once('close', () => {
    if (!res.writableEnded) controller.abort(Object.assign(new Error('The request was closed.'), { status: 499 }));
  });
  return controller.signal;
}

// Stopping (SIGTERM, see shutdown.mjs). In the Cloudflare container the supervisor has already let requests finish,
// and ends the server 5 s after SIGTERM. So first, as before, the read processes stop and run the checkpoint they
// held back, so the next server in this container can reuse the SQLite file (on Postgres there are none).
onShutdown('stopping the read processes', () => {
  store.storedFiles.stop();
  store.stopReads();
}, { order: 5, timeoutMs: 3_000 });
// Then the server stops taking requests: the health check answers 503 from the moment SIGTERM arrives, live event
// streams end (browsers reconnect to another process), and requests already started get up to
// SUPPORT_SHUTDOWN_WAIT_MS to finish (default 10 s on Postgres). On SQLite the default is no wait, as before: the
// Cloudflare supervisor has already let requests finish, and holds new ones until this server exits.
const shutdownWaitMs = Math.max(0, Number(process.env.SUPPORT_SHUTDOWN_WAIT_MS ?? (isPostgresAddress(database) ? 10_000 : 0)) || 0);
onShutdown('stopping the server', async () => {
  server.close();
  await stopHearingProcesses?.();
  for (const listener of listeners.keys()) listener.end();
  for (const entry of claudeMcpStreams) {
    clearInterval(entry.keepalive);
    entry.res.end();
  }
  claudeMcpStreams.clear();
  if (requestsInFlight && shutdownWaitMs) await new Promise(resolve => {
    requestsDone = resolve;
    setTimeout(resolve, shutdownWaitMs).unref();
  });
  server.closeAllConnections?.();
}, { order: 10, timeoutMs: shutdownWaitMs + 1_000 });
// Then background work starts no new rounds and the running ones get SUPPORT_SHUTDOWN_WAIT_MS to finish (none by
// default on SQLite, where a round cut short rolls back, as it always has), and a Postgres pool closes. The log drain
// sends its last lines after this (log-drain.mjs).
/** @type {{ stop(): Promise<any> } | null} */
let sesInboundPoller = null;
onShutdown('stopping suggested replies', () => replySuggestions.stop(), { order: 30, timeoutMs: 2_000 });
onShutdown('stopping background work', async () => {
  for (const timer of backgroundTimers) clearInterval(timer);
  const ses = sesInboundPoller?.stop().catch(error => console.error('Stopping the SES inbound poller failed:', error));
  if (!shutdownWaitMs) return;
  await ses;
  if (backgroundRunning) await new Promise(resolve => { backgroundIdle = resolve; });
}, { order: 40, timeoutMs: shutdownWaitMs + 1_000 });
onShutdown('closing the database', () => store.close(), { order: 50, timeoutMs: 3_000 });

logDrain?.observe(server);
server.listen(port, host, () => {
  const bound = server.address();
  const address = bound.address.includes(':') ? `[${bound.address}]` : bound.address;
  console.log(`${serviceName}${demo ? ' demo' : ''} at http://${address}:${bound.port}`);
  // Once the server is up, a promise that fails with nothing to catch it fails only that piece of work, so the
  // server logs it and keeps serving. Each request already answers its own errors (above). An uncaught exception
  // still ends the process, after the log drain sends it, because the server's state can't be trusted after one; in
  // the Cloudflare container, container-supervisor.mjs starts it again from the database on disk within a second
  // or so, while requests wait.
  process.on('unhandledRejection', error => console.error('Unhandled promise rejection (the server keeps running):', error));
  if (sesInbound && !rehearsal && role.jobs && !shuttingDown())
    sesInboundPoller = timeBackground('inbound email', () => startSesInbound(sesInbound, { deliver: receiveSesMail }));
});
