import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { restoreCloudflareSqlite } from './cloudflare-sqlite.mjs';
import { readReplyAttachments } from './reply-attachments.mjs';
import { offersHumanHelp } from './ai-handoff-offer.mjs';
import { TEMPERAMENT_OFFER_AT } from './ai-temperament.mjs';
import { openAccounts, tokenHash, tokenPattern } from './accounts.mjs';
import { openWorkspaceOwners } from './workspace-owners.mjs';
import { openWorkspaceBilling } from './workspace-billing.mjs';
import { openMobileOnboarding } from './mobile-onboarding.mjs';
import { openSmsPreferences } from './sms-preferences.mjs';
import { openSmsRelay } from './sms-relay.mjs';
import { openWhatsappHandoff } from './whatsapp-handoff.mjs';
import { openMobileNotifications } from './mobile-notification.mjs';
import { openWorkspaceWebhooks } from './workspace-webhooks.mjs';
import { configureDataConnectors, openDataConnectors } from './data-connectors.mjs';
import { openCrmCases } from './crm-cases.mjs';
import { openChannelRelay } from './channel-relay.mjs';
import { openMetaChannels } from './meta-channels.mjs';
import { openChannelRelayVoiceNotes } from './channel-relay-voice-notes.mjs';
import { openDemoOAuth } from './demo-oauth.mjs';
import { configureClaudeConnector, openClaudeConnectorAuth } from './claude-connector-oauth.mjs';
import { openAccountTotp } from './account-totp.mjs';
import { openWorkspaceSaml } from './workspace-saml.mjs';
import { openSequenceWebhooks } from './sequence-webhooks.mjs';
import { configureWebhookDelivery } from './webhook-delivery.mjs';
import { openContacts } from './contacts.mjs';
import { openContactLifecycle } from './contact-lifecycle.mjs';
import { openCustomObjects } from './custom-objects.mjs';
import { openConversationMerge } from './conversation-merge.mjs';
import { openConversationDeletion, openConversationRetention } from './conversation-retention.mjs';
import { openHistoricalImport } from './historical-import.mjs';
import { openIntercomImport } from './intercom-import.mjs';
import { openIntercomAttachmentRecovery } from './intercom-attachment-recovery.mjs';
import { openStoredFiles } from './file-store.mjs';
import { openIntercomReplySync } from './intercom-reply-sync.mjs';
import { openChatAttachments } from './chat-attachments.mjs';
import { openReplySuggestionStore } from './reply-suggestion-store.mjs';
import { openChatAttachmentPolicy } from './chat-attachment-policy.mjs';
import { openInboundAttachmentSafety } from './inbound-attachment-safety.mjs';
import { openEmailChannelSettings } from './email-channel-settings.mjs';
import { openEmailForwarding } from './email-forwarding.mjs';
import { openSendingDomains } from './sending-domains.mjs';
import { openHelpCustomDomains } from './help-custom-domains.mjs';
import { openWorkspaceNames } from './workspace-names.mjs';
import { openWorkspaceSetup } from './workspace-setup.mjs';
import { openEmailSideConversations } from './email-side-conversations.mjs';
import { openMessengerEmailFallback } from './messenger-email-fallback.mjs';
import { openChatEmailParticipants } from './chat-email-participants.mjs';
import { openCompanyTicketPortal } from './company-ticket-portal.mjs';
import { openCompanies } from './companies.mjs';
import { openCompanySegments } from './company-segments.mjs';
import { openLeadQualification } from './lead-qualification.mjs';
import { openWidgetHelpPolicy } from './widget-help-policy.mjs';
import { openLauncherVisibility } from './launcher-visibility.mjs';
import { openContactSearch } from './contact-search.mjs';
import { openContactExports } from './contact-exports.mjs';
import { openEvents } from './events.mjs';
import { openReports } from './reports.mjs';
import { openReportSnapshots } from './report-snapshots.mjs';
import { openReportArchive } from './report-archive.mjs';
import { openAssignmentTimeline } from './report-assignment.mjs';
import { openKnowledge } from './knowledge.mjs';
import { openArticlesApi } from './articles-api.mjs';
import { openSavedReplies } from './saved-replies.mjs';
import { openSequences } from './sequences.mjs';
import { openOutbound } from './outbound.mjs';
import { openEngagement } from './engagement.mjs';
import { openMessengerApps } from './messenger-apps.mjs';
import { openSurveyEmail } from './survey-email.mjs';
import { openSiteGuides } from './site-guides.mjs';
import { openEmailInbox } from './email-inbox.mjs';
import { openInboxTeams } from './inbox-teams.mjs';
import { openMessengerCallOperations } from './messenger-call-operations.mjs';
import { openMessengerCallRecordings } from './messenger-call-recordings.mjs';
import { openBrowserPhoneLine } from './browser-phone-line.mjs';
import { openWorkspaceSecurity } from './workspace-security.mjs';
import { openConversationRedaction } from './conversation-redaction.mjs';
import { openOutboundAudiencePolicy } from './outbound-audience-policy.mjs';
import { openWorkspaceTeammates } from './workspace-teammates.mjs';
import { openWorkspaceScim } from './workspace-scim.mjs';
import { openWorkspaceRemoval } from './workspace-removal.mjs';
import { openMessengerAgentProfiles } from './messenger-agent-profile.mjs';
import { openMessengerBrands } from './messenger-brands.mjs';
import { openMessengerHome } from './messenger-home.mjs';
import { openMessengerBranding } from './messenger-branding.mjs';
import { openMailAllowance } from './mail-allowance.mjs';
import { openWorkspacePlans } from './workspace-plans.mjs';
import { openSelfHostedPro } from './self-hosted-pro.mjs';
import { selfHosted } from './edition.mjs';
import { openMessengerCallSettings } from './messenger-call-settings.mjs';
import { openMessengerLanguage } from './messenger-language.mjs';
import { openOutboundLibrary } from './outbound-library.mjs';
import { openOutboundEmailAssets } from './outbound-email-design.mjs';
import { openOutboundEngagement } from './outbound-engagement.mjs';
import { openInboxViews } from './inbox-views.mjs';
import { openOfficeHours } from './office-hours.mjs';
import { openSla } from './sla.mjs';
import { openInboxRouting } from './inbox-routing.mjs';
import { openInboxNotifications } from './inbox-notifications.mjs';
import { openTickets } from './tickets.mjs';
import { openLocalOrders } from './local-orders.mjs';
import { openChatReplyQueue } from './chat-reply-queue.mjs';
import { openConversationTags } from './conversation-tags.mjs';
import { openConversationFields } from './conversation-fields.mjs';
import { openWorkflows } from './workflows.mjs';
import { openWorkflowTriggers } from './workflow-trigger.mjs';
import { openWorkflowRatings } from './workflow-ratings.mjs';
import { openWorkforce } from './workforce.mjs';
import { openUserAvatars, widgetAvatarUrl, workspaceAvatarUrl } from './user-avatars.mjs';
import { configureAiProviders } from './ai-providers.mjs';
import { openAiAgents } from './ai-agents.mjs';
import { openAiActivity } from './ai-activity.mjs';
import { openAiTestQuestions } from './ai-test-questions.mjs';
import { openAiKnowledge } from './ai-knowledge.mjs';
import { openAiActions } from './ai-actions.mjs';
import { createAiCustomerContext } from './ai-context.mjs';
import { openAiDistill } from './ai-distill.mjs';
import { openAiProcedures } from './ai-procedures.mjs';
import { openAiEval } from './ai-eval.mjs';
import { teamMention } from './public/inbox-queue.js';
import { migrate } from './schema.mjs';
import { inboxLower } from './read-sql-functions.mjs';
import { createReadPool, mainThreadReads } from './read-pool.mjs';
import { openSqliteDatabase } from './db.mjs';
import { isPostgresAddress, openPostgresStore } from './postgres-store.mjs';
import { mapInOrder, everyInOrder } from './in-order.mjs';

/**
 * @param {ReturnType<typeof import('./email.mjs').configureEmail>} delivery
 * @param {ReturnType<typeof import('./webhook-delivery.mjs').configureWebhookDelivery>} webhookDelivery
 * @param {ReturnType<typeof import('./data-connectors.mjs').configureDataConnectors>} connectorDelivery
 * @param {ReturnType<typeof import('./demo-oauth.mjs').configureDemoOAuth>} demoApp
 * @param {ReturnType<typeof import('./ai-providers.mjs').configureAiProviders>} aiConfig
 * @param {{ onReplySync: (...args: any[]) => Promise<any>, onProgress: (...args: any[]) => Promise<any> }} intercomOptions
 * @param {{ onChange: (...args: any[]) => Promise<any> }} metaOptions
 */
export async function openStore(filename, owner, demo, delivery, webhookDelivery = configureWebhookDelivery(null,demo),
  connectorDelivery = configureDataConnectors({}, demo), demoApp = null, accountAuthKey = null, reportBuckets = [],
  cloudflareState, intercomOptions = {}, aiConfig = configureAiProviders({}, demo), readOptions = {}, metaOptions = {},
  fileStore = null) {
  // A postgres:// address opens Postgres (postgres-db.mjs); tests run on PGlite with SUPPORT_TEST_DATABASE=pglite.
  const postgres = isPostgresAddress(filename) || (filename === ':memory:' && process.env.SUPPORT_TEST_DATABASE === 'pglite');
  let connection = null;
  let database;
  if (postgres) {
    database = await openPostgresStore(filename, owner, demo);
  } else {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    const state = restoreCloudflareSqlite(filename, cloudflareState, { commits: readOptions.durableCommits });
    const localDb = new DatabaseSync(filename);
    localDb.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    if (state) localDb.exec('PRAGMA wal_autocheckpoint = 0; PRAGMA synchronous = FULL;');
    if (state && state.revision > 0) {
      connection = state.connect(localDb);
      migrate(connection, owner, demo);
    } else {
      migrate(localDb, owner, demo);
      connection = state ? state.connect(localDb) : localDb;
    }
    readOptions = { ...readOptions, gate: state?.readerGate };
    // From here on every query goes through `db` (db.mjs): each returns a promise, and a transaction holds the
    // connection until it ends, so another request's queries wait for it.
    database = openSqliteDatabase(connection);
  }
  // Set up before the server takes requests.
  const existingOwner = await database.get('SELECT name, username, email FROM users WHERE id = 1');
  const ownerName = owner.name ?? existingOwner.name;
  if (ownerName !== existingOwner.name || owner.username !== existingOwner.username)
    await database.run('UPDATE users SET name = ?, username = ? WHERE id = 1', ownerName, owner.username);
  // SUPPORT_USER_EMAIL gives the owner a sign-in address once; after that they change it in Account settings.
  if (owner.email && !existingOwner.email && !(await database.get('SELECT 1 FROM users WHERE email = ?', owner.email)))
    await database.run('UPDATE users SET email = ?, email_verified = 1 WHERE id = 1', owner.email);
  // SUPPORT_WORKSPACE_OWNER_EMAILS makes existing accounts owners of the first workspace, once: an account that has
  // ever been a member keeps what Team says, so a later removal or role change sticks. Unknown addresses wait, and so does
  // one whose account hasn't shown that it receives mail there: anyone could have made that account.
  for (const email of owner.workspaceOwnerEmails ?? []) {
    const account = await database.get('SELECT id FROM users WHERE email = ? AND COALESCE(email_verified, 1) = 1', email);
    if (account) await database.run(`INSERT INTO memberships (workspace_id, user_id, role, seat) VALUES (1, ?, 'owner', 'full')
      ON CONFLICT(workspace_id, user_id) DO NOTHING`, account.id);
  }
  const db = database;
  // Slow read-only queries (contact searches, import status) run in read processes; see read-pool.mjs.
  // On Postgres every read has its own pooled connection already.
  const { processes: readProcesses = 1, timeLimitMs: readTimeLimitMs } = readOptions;
  const reads = postgres || filename === ':memory:' || !readProcesses ? mainThreadReads(database)
    : createReadPool({ filename, processes: readProcesses, timeLimitMs: readTimeLimitMs, gate: readOptions.gate });

  // An AI agent chat stays out of the Inbox while the AI agent owns it (answering, or resolved by the AI):
  // it shows only in AI agent > Activity until it is handed to the team or a teammate takes over.
  // Mentions and Following still list it for the teammates who were pulled in or chose to follow it.
  const inboxOwned = "(c.ai_state IS NULL OR c.ai_state NOT IN ('active', 'resolved_by_ai'))";
  const startedAt = `COALESCE((SELECT created_at FROM messages WHERE conversation_id = c.id ORDER BY created_at, id LIMIT 1), c.updated_at)`;
  const recoveredIntercomMessage = (alias, workspace = "c.workspace_id") => `SELECT 1 FROM historical_messages h JOIN intercom_import_records source
    ON source.workspace_id = ${workspace} AND source.entity_type = 'message' AND source.local_id = CAST(${alias}.id AS TEXT)
    WHERE h.message_id = ${alias}.id`;
  const customerUnread = `COALESCE((SELECT MAX(m.id) FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'customer'
    AND NOT EXISTS (${recoveredIntercomMessage('m')})), 0) >
    COALESCE((SELECT through_id FROM conversation_reads WHERE conversation_id = c.id AND user_id = ?), 0)`;
  const latestPreview = `(SELECT CASE WHEN sender = 'note' THEN 'Internal note: ' ELSE '' END || substr(COALESCE(NULLIF(body, ''), json_extract(articles, '$[0].title'), ''), 1, 240)
      FROM messages WHERE conversation_id = c.id ORDER BY created_at DESC, id DESC LIMIT 1)`;
  const columns = `
    c.id, c.contact_id AS contactId, c.workspace_id AS workspaceId, c.subject, c.status,
    COALESCE(c.relay_channel,c.channel) AS channel, c.assignee_id AS assignee, c.team_id AS teamId,
    c.ai_agent_id AS aiAgentId, c.ai_state AS aiState, c.ai_handoff_reason AS aiHandoffReason,
    c.priority, c.snoozed_until AS snoozedUntil, c.updated_at AS updatedAt, ${startedAt} AS startedAt, p.name, p.email, p.store, p.color, json_extract(p.profile_data, '$.avatarUrl') AS avatarUrl, p.created_at AS customerSince,
    (SELECT m.created_at FROM messages m
      WHERE c.status <> 'resolved' AND m.conversation_id = c.id AND m.sender = 'customer'
        AND NOT EXISTS (${recoveredIntercomMessage('m')})
        AND (m.created_at, m.id) > (
          SELECT COALESCE(r.created_at, ''), COALESCE(r.id, 0)
          FROM (SELECT 1) LEFT JOIN messages r ON r.id = (
            SELECT reply.id FROM messages reply WHERE reply.conversation_id = c.id AND reply.sender = 'agent' AND reply.author_id IS NOT NULL
              AND NOT EXISTS (${recoveredIntercomMessage('reply')})
            ORDER BY reply.created_at DESC, reply.id DESC LIMIT 1))
      ORDER BY m.created_at, m.id LIMIT 1) AS waitSince,
    ${latestPreview} AS preview,
    ${customerUnread} AS unread,
    (SELECT COUNT(*) FROM mentions a JOIN messages m ON m.id = a.message_id
      WHERE m.conversation_id = c.id AND a.user_id = ? AND a.seen = 0) AS mentionCount,
    EXISTS(SELECT 1 FROM mentions a JOIN messages m ON m.id = a.message_id
      WHERE m.conversation_id = c.id AND a.user_id = ?) AS mentioned,
    cf.user_id IS NOT NULL AS following,
    (SELECT COUNT(*) FROM messages m
      WHERE cf.user_id IS NOT NULL AND m.conversation_id = c.id
        AND NOT EXISTS (${recoveredIntercomMessage('m')})
        AND m.id > MAX(cf.followed_after, COALESCE((SELECT through_id FROM conversation_reads
          WHERE conversation_id = c.id AND user_id = cf.user_id), 0))
        AND (m.sender = 'customer' OR (m.sender IN ('agent', 'note') AND m.author_id <> cf.user_id
          AND NOT EXISTS (SELECT 1 FROM email_items e WHERE e.message_id = m.id AND e.state <> 'sent')))) AS followNotifications
  `;
  const inboxProjection = `SELECT ${columns} FROM conversations c JOIN contacts p ON p.id = c.contact_id
    LEFT JOIN conversation_followers cf ON cf.workspace_id = c.workspace_id AND cf.conversation_id = c.id AND cf.user_id = ?`;
  const listSql = `${inboxProjection}
    WHERE c.workspace_id = ? AND (${inboxOwned} OR cf.user_id IS NOT NULL
      OR EXISTS(SELECT 1 FROM mentions a JOIN messages m ON m.id = a.message_id WHERE m.conversation_id = c.id AND a.user_id = ?))
    ORDER BY c.updated_at DESC, c.id DESC`;
  const list = database.prepare(listSql);
  // The demo seed's check, still synchronous. It binds four of the list's six parameters, so the workspace is NULL and
  // the check never finds a conversation: demo data is added on every start (as it always has been).
  const demoSeeded = db.prepare(listSql);
  const openQueueCounts = database.prepare(`SELECT c.assignee_id AS assignee, c.team_id AS teamId,
    COALESCE(c.relay_channel, c.channel) AS channel, (c.ai_state IS NOT NULL) AS isAi, COUNT(*) AS n
    FROM conversations c WHERE c.workspace_id = ? AND c.status = 'open' AND ${inboxOwned}
    GROUP BY c.assignee_id, c.team_id, COALESCE(c.relay_channel, c.channel), (c.ai_state IS NOT NULL)`);
  const unreadMentionsCount = database.prepare(`SELECT COUNT(*) AS n FROM mentions a
    JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id
    WHERE a.user_id = ? AND a.seen = 0 AND c.workspace_id = ?`);
  const followAlertsCount = database.prepare(`SELECT COALESCE(SUM(
    (SELECT COUNT(*) FROM messages m
      WHERE m.conversation_id = cf.conversation_id
        AND NOT EXISTS (${recoveredIntercomMessage('m', 'cf.workspace_id')})
        AND m.id > MAX(cf.followed_after, COALESCE((SELECT through_id FROM conversation_reads
          WHERE conversation_id = cf.conversation_id AND user_id = cf.user_id), 0))
        AND (m.sender = 'customer' OR (m.sender IN ('agent', 'note') AND m.author_id <> cf.user_id
          AND NOT EXISTS (SELECT 1 FROM email_items e WHERE e.message_id = m.id AND e.state <> 'sent'))))
    ), 0) AS n FROM conversation_followers cf WHERE cf.workspace_id = ? AND cf.user_id = ?`);
  const navUnreadCount = database.prepare(`SELECT COUNT(*) AS n FROM conversations c
    WHERE c.workspace_id = ? AND c.status = 'open' AND ${inboxOwned} AND ${customerUnread}`);
  const followingStatusCounts = database.prepare(`SELECT c.status, COUNT(*) AS n
    FROM conversation_followers cf JOIN conversations c ON c.id = cf.conversation_id AND c.workspace_id = cf.workspace_id
    WHERE cf.workspace_id = ? AND cf.user_id = ? GROUP BY c.status`);
  // A search's matching conversations, one parameter. Postgres takes them as an array: json_each (sqlite_json_each,
  // postgres-functions.mjs) unpacks about 10,000 ids a second, so 33,000 matches took 3.5 s per query, the array 30 ms.
  const matchingIds = db.dialect === 'postgres'
    ? { sql: 'c.id = ANY(CAST(? AS bigint[]))', value: ids => `{${ids.map(id => Number(id)).join(',')}}` }
    : { sql: 'c.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))', value: ids => JSON.stringify(ids) };
  const searchStatusCounts = database.prepare(`SELECT c.status, COUNT(*) AS n FROM conversations c
    WHERE c.workspace_id = ? AND ${matchingIds.sql} GROUP BY c.status`);
  const pageQueries = new Map();
  const statusCountQueries = new Map();
  const pageSorts = {
    newest: 'c.updated_at DESC, c.id DESC',
    oldest: 'c.updated_at ASC, c.id ASC',
    'started-newest': 'startedAt DESC, c.updated_at DESC, c.id DESC',
    'started-oldest': 'startedAt ASC, c.updated_at DESC, c.id DESC',
    'priority-highest': "CASE c.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END DESC, c.updated_at DESC, c.id DESC",
    'priority-lowest': "CASE c.priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END ASC, c.updated_at DESC, c.id DESC",
    'wait-longest': 'waitSince IS NULL ASC, waitSince ASC, c.updated_at DESC, c.id DESC',
    'wait-shortest': 'waitSince IS NULL ASC, waitSince DESC, c.updated_at DESC, c.id DESC',
  };
  function queueClause(queue, user, workspace) {
    const clause = queueScope(queue, user, workspace);
    return clause.key === 'mentions' || clause.key === 'following' ? clause : { ...clause, sql: `${clause.sql} AND ${inboxOwned}` };
  }
  function queueScope(queue, user, workspace) {
    if (queue === 'mine') return { key: 'assignee', sql: 'AND c.assignee_id = ?', params: [user] };
    if (queue === 'unassigned') return { key: 'unassigned', sql: 'AND c.assignee_id IS NULL AND c.team_id IS NULL', params: [] };
    if (queue === 'mentions') return { key: 'mentions', sql: 'AND EXISTS(SELECT 1 FROM mentions a JOIN messages m ON m.id = a.message_id WHERE m.conversation_id = c.id AND a.user_id = ?)', params: [user] };
    if (queue === 'following') return { key: 'following', sql: 'AND c.id IN (SELECT conversation_id FROM conversation_followers WHERE workspace_id = ? AND user_id = ?)', params: [workspace, user] };
    if (queue === 'email') return { key: 'email', sql: "AND COALESCE(c.relay_channel, c.channel) = 'email'", params: [] };
    if (queue === 'ai') return { key: 'ai', sql: 'AND c.ai_state IS NOT NULL', params: [] };
    if (typeof queue === 'string' && queue.startsWith('team:')) {
      const raw = queue.slice(5);
      const id = Number(raw);
      if (/^[1-9]\d{0,15}$/.test(raw) && Number.isSafeInteger(id)) return { key: 'team', sql: 'AND c.team_id = ?', params: [id] };
    }
    if (typeof queue === 'string' && /^[1-9]\d{0,15}$/.test(queue)) {
      const id = Number(queue);
      if (Number.isSafeInteger(id)) return { key: 'assignee', sql: 'AND c.assignee_id = ?', params: [id] };
    }
    return { key: 'all', sql: '', params: [] };
  }
  async function listPage(workspace, user, { queue = 'all', tab = 'open', sort = 'newest', limit = 100, offset = 0, matches } = {}) {
    const rawLimit = Math.trunc(Number(limit));
    const rawOffset = Math.trunc(Number(offset));
    const safeLimit = Number.isSafeInteger(rawLimit) && rawLimit > 0 ? Math.min(250, rawLimit) : 100;
    const safeOffset = Number.isSafeInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const sortKey = Object.hasOwn(pageSorts, sort) ? sort : 'newest';
    const queueCounts = { all: 0, mine: 0, unassigned: 0, email: 0, ai: 0, mentions: 0, following: 0 };
    for (const row of await openQueueCounts.all(workspace)) {
      queueCounts.all += row.n;
      if (row.assignee === user) queueCounts.mine += row.n;
      if (row.assignee === null && row.teamId === null) queueCounts.unassigned += row.n;
      if (row.channel === 'email') queueCounts.email += row.n;
      if (row.isAi) queueCounts.ai += row.n;
      if (row.teamId !== null) queueCounts['team:' + row.teamId] = (queueCounts['team:' + row.teamId] || 0) + row.n;
      if (row.assignee !== null) queueCounts[String(row.assignee)] = (queueCounts[String(row.assignee)] || 0) + row.n;
    }
    queueCounts.mentions = (await unreadMentionsCount.get(user, workspace)).n;
    queueCounts.following = (await followAlertsCount.get(workspace, user)).n;
    const navUnread = (await navUnreadCount.get(workspace, user)).n;
    const tabs = { open: 0, waiting: 0, resolved: 0 };
    const safeTab = Object.hasOwn(tabs, tab) ? tab : 'open';
    const searching = Array.isArray(matches);
    const statusIndependentQueue = queue === 'mentions' || queue === 'following';
    const q = searching ? { key: 'search', sql: `AND ${matchingIds.sql}`, params: [matchingIds.value(matches)] }
      : queueClause(queue, user, workspace);
    if (searching) {
      if (matches.length) {
        for (const row of await searchStatusCounts.all(workspace, q.params[0])) tabs[row.status] = row.n;
      }
    } else if (q.key === 'following') {
      for (const row of await followingStatusCounts.all(workspace, user)) tabs[row.status] = row.n;
    } else {
      let countStmt = statusCountQueries.get(q.key);
      if (!countStmt) {
        countStmt = database.prepare(`SELECT c.status, COUNT(*) AS n FROM conversations c
          WHERE c.workspace_id = ? ${q.sql} GROUP BY c.status`);
        statusCountQueries.set(q.key, countStmt);
      }
      for (const row of await countStmt.all(workspace, ...q.params)) tabs[row.status] = row.n;
    }
    const filterByTab = !searching && !statusIndependentQueue;
    const total = filterByTab ? (tabs[safeTab] || 0) : (tabs.open + tabs.waiting + tabs.resolved);
    let conversations = [];
    let hasMore = false;
    if (total > 0 && safeOffset < total) {
      const cacheKey = `${q.key}:${filterByTab ? 1 : 0}:${sortKey}`;
      let stmt = pageQueries.get(cacheKey);
      if (!stmt) {
        stmt = database.prepare(`${inboxProjection}
          WHERE c.workspace_id = ? ${q.sql} ${filterByTab ? 'AND c.status = ?' : ''}
          ORDER BY ${pageSorts[sortKey]} LIMIT ? OFFSET ?`);
        pageQueries.set(cacheKey, stmt);
      }
      const params = [user, user, user, user, workspace, ...q.params, ...(filterByTab ? [safeTab] : []), safeLimit + 1, safeOffset];
      const rows = await stmt.all(...params);
      hasMore = rows.length > safeLimit;
      conversations = hasMore ? rows.slice(0, safeLimit) : rows;
    }
    return { conversations, hasMore, total, counts: { queues: queueCounts, tabs, navUnread } };
  }
  db.function('inbox_lower', { deterministic: true }, inboxLower);
  const searchFilters = `c.workspace_id = $workspace AND c.id BETWEEN $low AND $high AND ${inboxOwned}
      AND ($assignee = '' OR ($assignee = 'unassigned' AND c.assignee_id IS NULL) OR c.assignee_id = CAST($assignee AS INTEGER))
      AND ($priority = '' OR c.priority = $priority)
      AND ($tag = '' OR EXISTS(SELECT 1 FROM effective_conversation_tags ct
        WHERE ct.workspace_id = c.workspace_id AND ct.conversation_id = c.id AND ct.tag_id = CAST($tag AS INTEGER)))
      AND ($follower = '' OR EXISTS(SELECT 1 FROM conversation_followers cf
        WHERE cf.workspace_id = c.workspace_id AND cf.conversation_id = c.id AND cf.user_id = CAST($follower AS INTEGER)))
      AND ($fieldValue = '' OR EXISTS(SELECT 1 FROM conversation_field_values cv
        WHERE cv.workspace_id = c.workspace_id AND cv.conversation_id = c.id AND cv.field_id = CAST($fieldId AS INTEGER)
          AND cv.value = $fieldValue))
      AND ($status = '' OR c.status = $status)
      AND ($from = '' OR ${startedAt} >= $from)
      AND ($to = '' OR substr(${startedAt}, 1, 10) <= $to)`;
  const search = db.prepare(`
    SELECT c.id FROM conversations c JOIN contacts p ON p.id = c.contact_id
    WHERE ${searchFilters}
      AND NOT EXISTS (SELECT 1 FROM json_each($terms) term WHERE NOT (
        CAST(c.id AS TEXT) = term.value
        OR INSTR(inbox_lower(p.name), term.value)
        OR INSTR(inbox_lower(p.email), term.value)
        OR INSTR(inbox_lower(p.store), term.value)
        OR INSTR(inbox_lower(c.subject), term.value)
        OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND (
          INSTR(inbox_lower(m.body), term.value) OR EXISTS (
            SELECT 1 FROM json_each(m.articles) a
            WHERE INSTR(inbox_lower(json_extract(a.value, '$.title')), term.value)
          )
        ))
      ))
  `);
  // On Postgres a word search reads messages.search_text, each message's inbox_lower(body) kept by Postgres, through
  // its trigram index (scripts/postgres-schema.mjs), instead of normalizing every message again: that took 19 s on
  // a large workspace's messages. Subjects and contacts' names, emails and stores have trigram indexes on inbox_lower too.
  // Each word is its own set of conversations (its id, contact, subject, a message or an article title), so Postgres
  // joins them rather than testing every conversation; one statement per word count.
  const wordSearches = new Map();
  const likeAnywhere = term => '%' + term.replace(/[\\%_]/g, '\\$&') + '%';
  function wordSearch(count) {
    if (!wordSearches.has(count)) {
      const words = Array.from({ length: count }, (_, at) => `
      AND c.id IN (
        SELECT w.id FROM conversations w WHERE w.workspace_id = $workspace AND CAST(w.id AS TEXT) = $term${at}
        UNION SELECT w.id FROM conversations w WHERE w.workspace_id = $workspace AND inbox_lower(w.subject) LIKE $pattern${at} ESCAPE '\\'
        UNION SELECT w.id FROM conversations w JOIN contacts wp ON wp.id = w.contact_id WHERE w.workspace_id = $workspace AND (
          inbox_lower(wp.name) LIKE $pattern${at} ESCAPE '\\' OR inbox_lower(wp.email) LIKE $pattern${at} ESCAPE '\\'
          OR inbox_lower(wp.store) LIKE $pattern${at} ESCAPE '\\')
        UNION SELECT m.conversation_id FROM messages m JOIN conversations mc ON mc.id = m.conversation_id
          WHERE mc.workspace_id = $workspace AND m.search_text LIKE $pattern${at} ESCAPE '\\'
        UNION SELECT m.conversation_id FROM messages m JOIN conversations mc ON mc.id = m.conversation_id
          WHERE mc.workspace_id = $workspace AND m.articles IS NOT NULL AND EXISTS (
          SELECT 1 FROM json_each(m.articles) a WHERE INSTR(inbox_lower(json_extract(a.value, '$.title')), $term${at})))`);
      wordSearches.set(count, db.prepare(`SELECT c.id FROM conversations c JOIN contacts p ON p.id = c.contact_id
        WHERE ${searchFilters}${words.join('')}`));
    }
    return wordSearches.get(count);
  }
  const conversationIdRange = db.prepare('SELECT MIN(id) AS low, MAX(id) AS high FROM conversations WHERE workspace_id = ?');
  const find = db.prepare(`${inboxProjection}
    WHERE c.workspace_id = ? AND c.id = ?`);
  const inboxHasConversation = db.prepare('SELECT 1 FROM conversations WHERE workspace_id = ? AND id = ?');
  // A customer's other conversations, newest activity first, for the Details panel's Previous conversations list.
  const contactOfConversation = db.prepare('SELECT contact_id AS contactId FROM conversations WHERE workspace_id = ? AND id = ?');
  const contactThreads = db.prepare(`SELECT c.id, c.subject, c.status, COALESCE(c.relay_channel, c.channel) AS channel,
    c.updated_at AS updatedAt, ${latestPreview} AS preview
    FROM conversations c WHERE c.workspace_id = ? AND c.contact_id = ? AND c.id <> ?
    ORDER BY c.updated_at DESC, c.id DESC LIMIT ? OFFSET ?`);
  const contactThreadCount = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE workspace_id = ? AND contact_id = ? AND id <> ?');
  const inboxCanType = db.prepare(`SELECT 1 FROM conversations c WHERE c.workspace_id=? AND c.id=? AND c.channel='chat' AND c.relay_channel IS NULL
    AND c.status<>'resolved' AND EXISTS (
      SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.sender='agent' AND m.author_id=?
    )`);
  const widgetConversation = `SELECT c.id, c.contact_id AS contactId, c.workspace_id AS workspaceId, c.channel,
    c.status, c.assignee_id AS assignee, c.team_id AS teamId, p.name, (p.email <> '') AS contactHasEmail, w.name AS workspaceName,
    c.ai_agent_id AS aiAgentId, c.ai_state AS aiState, c.ai_handoff_reason AS aiHandoffReason,
    (SELECT a.name FROM ai_agents a WHERE a.id = c.ai_agent_id) AS aiAgentName
    FROM conversations c JOIN contacts p ON p.id = c.contact_id JOIN workspaces w ON w.id = c.workspace_id
    WHERE c.workspace_id = ? AND c.relay_channel IS NULL
    AND NOT EXISTS (SELECT 1 FROM company_portal_requests p WHERE p.workspace_id = c.workspace_id AND p.conversation_id = c.id)`;
  const findWidgetById = db.prepare(widgetConversation + ' AND c.id = ?');
  const setConversationAi = db.prepare('UPDATE conversations SET ai_agent_id = ?, ai_state = ?, ai_handoff_reason = ?, status = ?, updated_at = ? WHERE workspace_id = ? AND id = ?');
  const pauseConversationAi = db.prepare("UPDATE conversations SET ai_state = 'paused' WHERE workspace_id = ? AND id = ? AND ai_state = 'active'");
  const readConversationAi = db.prepare('SELECT ai_agent_id AS aiAgentId, ai_state AS aiState, ai_handoff_reason AS aiHandoffReason, status, team_id AS teamId FROM conversations WHERE workspace_id = ? AND id = ?');
  const isSideConversation = db.prepare('SELECT 1 FROM email_side_conversations WHERE workspace_id = ? AND side_id = ?');
  const suggestionMessages = db.prepare(`SELECT m.id, m.sender, m.body, e.address AS emailFrom, e.recipients_json AS recipients,
    (m.sender = 'agent' AND (m.author_id IS NOT NULL OR EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id) OR EXISTS (
      SELECT 1 FROM intercom_import_records r WHERE r.workspace_id = ? AND r.entity_type = 'message' AND r.local_id = CAST(m.id AS TEXT)))) AS answered
    FROM messages m LEFT JOIN email_items e ON e.message_id = m.id AND e.ingest_key IS NOT NULL
    WHERE m.conversation_id = ? AND m.sender IN ('customer', 'agent') ORDER BY m.created_at DESC, m.id DESC LIMIT 20`);
  const suggestedReplies = openReplySuggestionStore(db);
  // What each file is, never its bytes.
  const suggestionFiles = db.prepare(`SELECT a.message_id AS message, a.id, a.filename AS name, a.mime AS type, a.caption, a.safety_state AS safety,
    COALESCE(a.received_size, a.content_size, length(a.content)) AS size, 0 AS email
    FROM chat_attachments a WHERE a.workspace_id = ? AND a.conversation_id = ?
    UNION ALL SELECT a.message_id, a.id, a.name, a.detected_type, '', a.safety_state,
    COALESCE(a.received_size, a.content_size, length(a.content)), 1
    FROM messages m JOIN email_attachments a ON a.message_id = m.id WHERE m.conversation_id = ?
    ORDER BY message, id`);
  const aiHistoryStmt = db.prepare(`SELECT sender, body FROM messages WHERE conversation_id = ? AND sender IN ('customer', 'agent') AND body <> '' ORDER BY created_at DESC, id DESC LIMIT 20`);
  const visitorSelect = widgetConversation + " AND c.channel = 'chat'";
  // Every Messenger request runs this several times, so it must start from the conversation's own historical case.
  // Written as a join, SQLite started from intercom_import_records and read every imported conversation in the
  // workspace on each check: about 4 s per Messenger request on a large import, one request at a time.
  const importedFromIntercom = alias => `EXISTS (SELECT 1 FROM historical_cases h
    WHERE h.workspace_id = ${alias}.workspace_id AND h.conversation_id = ${alias}.id AND h.source = 'intercom'
      AND EXISTS (SELECT 1 FROM intercom_import_records r WHERE r.workspace_id = h.workspace_id
        AND r.entity_type = 'conversation' AND r.local_id = CAST(h.conversation_id AS TEXT) AND r.external_id = h.external_id))`;
  const newestNativeChat = `(SELECT MAX(native.id) FROM conversations native
    WHERE native.workspace_id = c.workspace_id AND native.contact_id = c.contact_id AND native.channel = 'chat'
    AND native.relay_channel IS NULL AND NOT EXISTS (
      SELECT 1 FROM company_portal_requests p WHERE p.workspace_id = native.workspace_id AND p.conversation_id = native.id)
    AND NOT ${importedFromIntercom('native')})`;
  const defaultWidgetOrder = ` ORDER BY CASE
    WHEN NOT ${importedFromIntercom('c')} AND c.id = ${newestNativeChat} AND c.status <> 'resolved' THEN 0
    WHEN ${importedFromIntercom('c')} AND c.status <> 'resolved' THEN 1
    WHEN NOT ${importedFromIntercom('c')} THEN 2 ELSE 3 END,
    CASE WHEN ${importedFromIntercom('c')} THEN c.updated_at ELSE '' END DESC, c.id DESC LIMIT 1`;

  // A visitor's own token stops working once their contact gets a User ID: from then on it holds a customer's records, and the
  // customer signs in.
  const findVisitor = db.prepare(visitorSelect + ' AND p.token_hash = ? AND p.external_id IS NULL AND p.archived_at IS NULL' + defaultWidgetOrder);
  const findVisitorContact = db.prepare('SELECT id AS contactId FROM contacts WHERE workspace_id = ? AND token_hash = ? AND external_id IS NULL AND archived_at IS NULL LIMIT 1');
  const findByContact = db.prepare(visitorSelect + ' AND c.contact_id = ?' + defaultWidgetOrder);
  const continuation = `EXISTS (SELECT 1 FROM messenger_email_continuations x WHERE x.conversation_id = c.id AND x.workspace_id = c.workspace_id)`;
  const ownedWidgetThread = db.prepare(widgetConversation + ` AND (c.channel = 'chat' OR ${continuation}) AND c.contact_id = ? AND c.id = ?`);
  const widgetThreadHistory = db.prepare(`SELECT c.id, c.subject, c.status, m.id AS cursor, m.created_at AS updatedAt,
    substr(COALESCE(NULLIF(m.body, ''), json_extract(m.articles, '$[0].title'), ''), 1, 160) AS preview
    FROM conversations c JOIN messages m ON m.id = (
      SELECT id FROM messages WHERE conversation_id = c.id AND sender <> 'note' ORDER BY created_at DESC, id DESC LIMIT 1)
    WHERE c.workspace_id = $workspace AND c.contact_id = $contact AND c.relay_channel IS NULL AND (c.channel = 'chat' OR ${continuation})
      AND NOT EXISTS (SELECT 1 FROM company_portal_requests p WHERE p.workspace_id = c.workspace_id AND p.conversation_id = c.id)
      AND ($thread IS NULL OR c.id = $thread)
      AND (($beforeAt IS NOT NULL AND (m.created_at, m.id) < ($beforeAt, $before))
        OR ($beforeAt IS NULL AND m.id < $before))
      ORDER BY m.created_at DESC, m.id DESC LIMIT 51`);
  const widgetHistoryAnchor = db.prepare(`SELECT m.created_at AS at FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.id = ? AND m.sender <> 'note' AND c.workspace_id = ? AND c.contact_id = ?`);
  const findAnonymous = db.prepare(visitorSelect + `
    AND c.contact_id = ? AND p.token_hash IS NULL AND p.external_id IS NULL AND p.archived_at IS NULL
    AND json_extract(p.profile_data, '$.role') = 'Visitor'
    AND EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND (
      EXISTS (SELECT 1 FROM sequence_deliveries d WHERE d.message_id = m.id) OR
      EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.message_id = m.id) OR
      EXISTS (SELECT 1 FROM workflow_website_exposures e JOIN workflow_runs r ON r.id = e.workflow_run_id
        WHERE r.message_id = m.id AND EXISTS (SELECT 1 FROM messages visible WHERE visible.conversation_id = c.id AND visible.sender = 'agent'))))
    ORDER BY c.id DESC LIMIT 1`);
  const websiteVisitorContact = db.prepare(`SELECT 1 FROM contacts WHERE workspace_id = ? AND id = ?
    AND external_id IS NULL AND token_hash IS NULL AND json_extract(profile_data, '$.role') = 'Visitor'`);
  const messageColumns = 'm.id, m.sender, m.body, m.articles, m.created_at AS createdAt';
  const quoteColumns = `q.id AS quoteId, q.sender AS quoteSender,
    substr(COALESCE(NULLIF(q.body, ''), json_extract(q.articles, '$[0].title'), ''), 1, 600) AS quoteText`;
  const quoteJoin = `LEFT JOIN messages q ON q.id = m.reply_to_message_id AND q.conversation_id = m.conversation_id AND q.sender <> 'note'
    LEFT JOIN users qu ON qu.id = q.author_id`;
  const sequenceName = `COALESCE(
    (SELECT s.name FROM sequence_deliveries d JOIN sequence_runs r ON r.id = d.run_id JOIN sequences s ON s.id = r.sequence_id WHERE d.message_id = m.id),
    (SELECT s.name FROM outbound_deliveries d JOIN sequence_runs r ON r.id = d.run_id JOIN sequences s ON s.id = r.sequence_id WHERE d.message_id = m.id)
  ) AS sequenceName`;
  const getMessages = db.prepare(`SELECT ${messageColumns}, m.author_id AS authorId, u.name AS authorName,
    EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id) AS historical,
    COALESCE('w' || wa.revision, 'g' || ua.revision) AS authorAvatarVersion, ${sequenceName}, ${quoteColumns}, qu.name AS quoteAuthor,
    (SELECT p.name FROM company_portal_reply_authors a JOIN contacts p ON p.id = a.contact_id AND p.workspace_id = a.workspace_id
      WHERE a.message_id = m.id) AS portalAuthor,
    e.state AS emailState, e.issue AS emailIssue, e.recipients_json AS recipients,
    (SELECT state FROM sms_relay_outbox WHERE message_id=m.id) AS smsState,
    (SELECT json_group_array(json_object('id', a.id, 'name', a.name, 'size', COALESCE(a.received_size, a.content_size, length(a.content)), 'mime', a.detected_type, 'safety', a.safety_state))
      FROM email_attachments a WHERE a.message_id = e.message_id) AS attachments,
    (SELECT x.name FROM outbound_deliveries d JOIN outbound_messages x ON x.id = d.campaign_id WHERE d.message_id = m.id) AS outboundName,
    (SELECT GROUP_CONCAT(t.username) FROM mentions a JOIN users t ON t.id = a.user_id
      WHERE a.message_id = m.id) AS mentionHandles,
    (SELECT json_group_array(json_object('token', token, 'name', team_name))
      FROM note_team_mentions WHERE message_id = m.id) AS teamMentions,
    (SELECT json_group_array(json_object('reaction', reaction, 'count', count, 'selected', selected))
      FROM (SELECT reaction, COUNT(*) AS count, MAX(user_id = ?) AS selected
        FROM note_reactions WHERE message_id = m.id GROUP BY reaction)) AS reactions
    FROM messages m JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN users u ON u.id = m.author_id
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = c.workspace_id AND wa.user_id = m.author_id
    LEFT JOIN user_avatars ua ON ua.user_id = m.author_id
    LEFT JOIN email_items e ON e.message_id = m.id ${quoteJoin}
    WHERE m.conversation_id = ? ORDER BY m.id`);
  const publicMessages = db.prepare(`SELECT ${messageColumns}, m.author_id AS authorId, ${quoteColumns},
    EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id) AS historical,
    COALESCE(profile.alias, u.name) AS authorName, COALESCE(quoteProfile.alias, qu.name) AS quoteAuthor,
    COALESCE('w' || wa.revision, 'g' || ua.revision) AS authorAvatarVersion
    FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN users u ON u.id = m.author_id ${quoteJoin}
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = c.workspace_id AND wa.user_id = m.author_id
    LEFT JOIN user_avatars ua ON ua.user_id = m.author_id
    LEFT JOIN messenger_agent_profiles profile ON profile.workspace_id = c.workspace_id AND profile.user_id = m.author_id
    LEFT JOIN messenger_agent_profiles quoteProfile ON quoteProfile.workspace_id = c.workspace_id AND quoteProfile.user_id = q.author_id
    WHERE m.conversation_id = ? AND m.sender <> 'note' ORDER BY m.id`);
  const transcriptMessages = db.prepare(`
    SELECT c.id, c.subject, COALESCE(c.relay_channel,c.channel) AS channel, p.name, m.sender, m.body, m.articles, m.created_at AS createdAt, u.name AS authorName
    FROM json_each(?) selected JOIN conversations c ON c.id = CAST(selected.value AS INTEGER)
    JOIN contacts p ON p.id = c.contact_id
    LEFT JOIN messages m ON m.conversation_id = c.id AND (? = 1 OR m.sender <> 'note')
    LEFT JOIN users u ON u.id = m.author_id
    WHERE c.workspace_id = ?
    ORDER BY CAST(selected.key AS INTEGER), m.created_at, m.id
  `);
  const getMessengerReplyWindow = db.prepare(`SELECT messenger_visitor_reply_days AS visitors, messenger_user_reply_days AS users
    FROM workspaces WHERE id = ?`);
  const setMessengerReplyWindow = db.prepare('UPDATE workspaces SET messenger_visitor_reply_days = ?, messenger_user_reply_days = ? WHERE id = ?');
  const latestVisible = db.prepare("SELECT MAX(created_at) AS at FROM messages WHERE conversation_id = ? AND sender <> 'note'");
  const firstVisible = db.prepare("SELECT id FROM messages WHERE conversation_id = ? AND sender <> 'note' ORDER BY id LIMIT 1");
  const lastMessage = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE conversation_id = ?');
  const follow = db.prepare(`INSERT INTO conversation_followers(workspace_id, conversation_id, user_id, followed_after)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  const unfollow = db.prepare('DELETE FROM conversation_followers WHERE workspace_id = ? AND conversation_id = ? AND user_id = ?');
  const addConversation = db.prepare(`INSERT INTO conversations (id, workspace_id, contact_id, subject, status, assignee_id, updated_at, channel, relay_channel, team_id)
    VALUES ((SELECT latest + 1 FROM stable_record_ids WHERE kind = 'conversation'), ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addMessage = db.prepare('INSERT INTO messages (conversation_id, sender, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)');
  const messageWorkspace = db.prepare('SELECT workspace_id AS workspace FROM conversations WHERE id = ?');
  const addArticleReply = db.prepare("INSERT INTO messages (conversation_id, sender, author_id, body, created_at, articles) VALUES (?, 'agent', ?, ?, ?, ?)");
  const canQuote = db.prepare("SELECT 1 FROM messages WHERE id = ? AND conversation_id = ? AND sender <> 'note'");
  const attachQuote = db.prepare('UPDATE messages SET reply_to_message_id = ? WHERE id = ?');
  const addMention = db.prepare('INSERT INTO mentions (message_id, user_id) VALUES (?, ?)');
  const addTeamMention = db.prepare('INSERT INTO note_team_mentions(message_id, token, team_name) VALUES (?, ?, ?)');
  const noteExists = db.prepare("SELECT 1 FROM messages WHERE id = ? AND conversation_id = ? AND sender = 'note'");
  const addReaction = db.prepare('INSERT INTO note_reactions(message_id, user_id, reaction) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const removeReaction = db.prepare('DELETE FROM note_reactions WHERE message_id = ? AND user_id = ? AND reaction = ?');
  const addStatus = db.prepare('INSERT INTO conversation_status_history (conversation_id, actor_id, status, occurred_at) VALUES (?, ?, ?, ?)');
  const addAssignment = db.prepare('INSERT INTO conversation_assignment_history (conversation_id, actor_id, assignee_id, occurred_at) VALUES (?, ?, ?, ?)');
  const addTeamAssignment = db.prepare('INSERT INTO conversation_team_history (conversation_id, actor_id, team_name, occurred_at) VALUES (?, ?, ?, ?)');
  const history = db.prepare(`
    SELECT h.id AS eventId, 'status' AS kind, h.status, NULL AS assigneeName, u.name AS actorName, h.occurred_at AS occurredAt, NULL AS reason
      FROM conversation_status_history h LEFT JOIN users u ON u.id = h.actor_id WHERE h.conversation_id = ?
    UNION ALL
    SELECT h.id, 'assignment', NULL, a.name, u.name, h.occurred_at, NULL
      FROM conversation_assignment_history h JOIN users u ON u.id = h.actor_id
      LEFT JOIN users a ON a.id = h.assignee_id WHERE h.conversation_id = ?
    UNION ALL
    SELECT h.id, 'team', NULL, h.team_name, u.name, h.occurred_at, NULL
      FROM conversation_team_history h JOIN users u ON u.id = h.actor_id WHERE h.conversation_id = ?
    UNION ALL
    SELECT id, 'routing', NULL, assignee_name, NULL, occurred_at, reason
      FROM inbox_routing_decisions WHERE workspace_id = ? AND conversation_id = ?
    UNION ALL
    SELECT h.previous_id, 'merge', NULL, NULL, u.name, h.occurred_at, 'merged conversation #' || h.previous_id
      FROM conversation_merges h LEFT JOIN users u ON u.id = h.actor_id WHERE h.workspace_id = ? AND h.survivor_id = ?
    ORDER BY occurredAt DESC, kind, eventId DESC
  `);
  const getRating = db.prepare('SELECT score FROM conversation_ratings WHERE conversation_id = ?');
  const saveRating = db.prepare('INSERT INTO conversation_ratings (conversation_id, score, feedback, rated_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const updateConversation = db.prepare('UPDATE conversations SET status = ?, assignee_id = ?, updated_at = ? WHERE id = ?');
  const touchConversation = db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?');
  const updatePriority = db.prepare('UPDATE conversations SET priority = ? WHERE id = ?');
  const updateTeam = db.prepare('UPDATE conversations SET team_id = ? WHERE id = ?');
  const activeAssignments = db.prepare(`SELECT id FROM conversations
    WHERE workspace_id = ? AND assignee_id = ? AND status <> 'resolved'`);
  const updateSnoozedUntil = db.prepare('UPDATE conversations SET snoozed_until = ? WHERE id = ? AND snoozed_until IS NOT ?');
  const dueSnoozes = db.prepare(`SELECT id, workspace_id AS workspace FROM conversations
    WHERE status = 'waiting' AND snoozed_until IS NOT NULL AND snoozed_until <= ? ORDER BY snoozed_until, id LIMIT 250`);
  const wakeSnooze = db.prepare("UPDATE conversations SET status = 'open', snoozed_until = NULL WHERE id = ?");
  const currentRead = db.prepare('SELECT through_id AS through FROM conversation_reads WHERE conversation_id = ? AND user_id = ?');
  const unseenMentions = db.prepare(`SELECT 1 FROM mentions a JOIN messages m ON m.id = a.message_id
    WHERE a.user_id = ? AND a.seen = 0 AND m.conversation_id = ? AND m.id <= ? LIMIT 1`);
  const upsertRead = db.prepare(`INSERT INTO conversation_reads (conversation_id, user_id, through_id) VALUES (?, ?, ?)
    ON CONFLICT (conversation_id, user_id) DO UPDATE SET through_id = MAX(through_id, excluded.through_id)`);
  const removeRead = db.prepare('DELETE FROM conversation_reads WHERE conversation_id = ? AND user_id = ?');
  const clearMentions = db.prepare(`UPDATE mentions SET seen = 1 WHERE user_id = ? AND seen = 0
    AND message_id IN (SELECT id FROM messages WHERE conversation_id = ? AND id <= ?)`);

  // A write transaction (a savepoint inside one); see db.mjs.
  const transaction = database.transaction;

  const accounts = openAccounts(db, transaction);
  const accountTotp = openAccountTotp(db, transaction, accounts, accountAuthKey);
  const workspaceSecurity = openWorkspaceSecurity(db, transaction);
  const workspaceSaml = openWorkspaceSaml(db, transaction, accounts, workspaceSecurity.audit);
  const workspaceWebhooks = openWorkspaceWebhooks(db, transaction, webhookDelivery, workspaceSecurity.audit, accounts.isDeveloper);
  const dataConnectors = openDataConnectors(db, transaction, connectorDelivery, workspaceSecurity.audit);
  const crmCases = openCrmCases(db, transaction, dataConnectors, workspaceSecurity.audit);
  const whatsappHandoff = openWhatsappHandoff(db, transaction);
  const channelRelayVoiceNotes = openChannelRelayVoiceNotes(db);
  const channelRelay = openChannelRelay(db, transaction, {
    contact: (workspace, name, at) => contacts.createContact(workspace, { name, customerSince: at, metadata: { role: 'Lead' } }),
    thread: (workspace, contact, body, at, channel) => createThread(workspace, contact, shortSubject(body), 'open', null, at, 'chat', channel),
    async message(workspace, id, body, at, uploads = []) {
      const record = await findConversation(workspace, id, null);
      if (!(await contacts.isActive(workspace, record.contactId)))
        throw Object.assign(new Error('Restore this relay contact before receiving more messages.'), { status: 409 });
      const activity = record.updatedAt > at ? record.updatedAt : at;
      const message = await appendCustomer(record, body, activity, { channel: record.channel, runWorkflows: false, stop: false, uploads });
      await routing.routeThread(workspace, id, activity, 'inbound');
      return message;
    },
    async note(id, body, now) { return transaction(async () => {
      await insertMessage(id, 'note', null, body, now);
      await touchConversation.run(now, id);
    }); },
    handoff: whatsappHandoff.redeem,
    async connectHandoff(workspace, source, target, actor, now) {
      const record = await findConversation(workspace, target, null);
      if (record.contactId !== source.contact)
        throw Object.assign(new Error('The WhatsApp participant does not match this conversation.'), { status: 409 });
      await whatsappHandoff.connect(workspace, source.id, target);
      const original = await findConversation(workspace, source.id, null);
      if (actor && (await accounts.member(workspace, actor))?.role === 'owner' &&
          !record.teamId && !record.assignee && (original.teamId || original.assignee)) {
        await applyConversationChanges(record, actor, { teamId: original.teamId,
          assignee: (await accounts.assignable(workspace, original.assignee)) ? original.assignee : null }, now);
      }
    },
    workflowOptions: workspace => workflows.inboxChoices(workspace, 'chat'),
    async runWorkflow(workspace, id, workflow, actor, now) {
      if ((await accounts.member(workspace, actor))?.role !== 'owner' || !(await workflows.inboxChoices(workspace, 'chat')).some(row => row.id === workflow))
        return;
      const record = await findConversation(workspace, id, null);
      await workflows.runFromInbox(workspace, { ...record, channel: 'chat' }, workflow, now,
        body => insertMessage(id, 'note', actor, body, now), actor);
      await touchConversation.run(now, id);
    },
    audit: workspaceSecurity.audit, author: async actor => (await accounts.user(actor))?.name || 'Support',
    teams: async workspace => (await inboxTeams.list(workspace)).map(({ id, name }) => ({ id, name })),
    assignTeam: async (workspace, id, actor, teamId, at) =>
      applyConversationChanges(await findConversation(workspace, id, null), actor, { teamId, assignee: null }, at),
    async writeOutbound(workspace, id, actor, body, at) {
      const message = await conversationRedaction.text(workspace, body);
      return { id: (await addMessage.run(id, 'agent', actor, message, at)).lastInsertRowid, body: message };
    },
    // Facebook and Instagram replies go out from this server as soon as they're saved.
    queued: (workspace, connection) => metaChannels.kick(workspace, connection),
  });
  const metaChannels = await openMetaChannels(db, transaction, { config: metaOptions.config ?? null, secretKey: aiConfig.secretKey,
    channelRelay, audit: workspaceSecurity.audit, onChange: id => metaOptions.onChange?.(id), ...(metaOptions.request && { request: metaOptions.request }),
    ...(metaOptions.log && { log: metaOptions.log }), ...(metaOptions.now && { now: metaOptions.now }) });
  const demoOAuth = demoApp ? openDemoOAuth(db, transaction, demoApp, workspaceSecurity.audit) : null;
  const sequenceWebhooks = openSequenceWebhooks(db, transaction, webhookDelivery, (run, now) => sequences.checkEmailRun(run, now));
  const workspaceTeammates = openWorkspaceTeammates(db, transaction, accounts, workspaceSecurity.audit,
    async (workspace, actor, user, now) => {
      for (const { id } of (await activeAssignments.all(workspace, user)))
        await applyConversationChanges(await findConversation(workspace, id, actor), actor, { assignee: null }, now);
      await tickets.releaseAssignee(workspace, actor, user, now);
    });
  const workspaceScim = openWorkspaceScim(db, transaction, accounts, workspaceTeammates, workspaceSecurity.audit);
  const claudeConnector = openClaudeConnectorAuth(db, transaction, accounts, workspaceSecurity.audit, configureClaudeConnector(process.env), Date.now, workspaceScim, workspaceSaml);
  const conversationRedaction = openConversationRedaction(db, transaction, workspaceSecurity.audit);
  const outboundAudiencePolicy = openOutboundAudiencePolicy(db, transaction, accounts, workspaceSecurity.audit);
  const workspaceRemoval = await openWorkspaceRemoval(db, transaction, accounts);
  const chatReplyQueue = openChatReplyQueue(db, transaction, prepareChatReply, deliverChatReply);
  const workspaceOwners = openWorkspaceOwners(db, transaction, accounts);
  const workspaceBilling = openWorkspaceBilling(db, transaction, workspaceSecurity.audit);
  const mobileOnboarding = openMobileOnboarding(db, transaction, workspaceSecurity.audit);
  const smsPreferences = openSmsPreferences(db, transaction, workspaceSecurity.audit);
  const smsRelay = openSmsRelay(db, transaction, {
    mask: (workspace, body) => conversationRedaction.text(workspace, body),
    checkSequence: (run, index, now) => sequences.checkSmsRun(run, index, now),
    contact: (workspace, phone, now) => contacts.createContact(workspace, { name: 'SMS · ' + phone.slice(-4), phone, customerSince: now }),
    thread: (workspace, person, now) => createThread(workspace, person, 'SMS conversation', 'open', null, now, 'chat', 'sms'),
    async customer(workspace, id, body, now) {
      await appendCustomer(await findConversation(workspace, id, null), body, now, { runWorkflows: false });
      await routing.routeThread(workspace, id, now, 'inbound');
    },
    async agent(workspace, id, actor, body, now) { return transaction(async () => {
      const message = await insertMessage(id, 'agent', actor, body, now);
      await touchConversation.run(now, id);
      if (actor) await markRead(id, actor, message);
      return message;
    }); },
  });
  const mobileNotifications = openMobileNotifications(db, transaction, workspaceSecurity.audit);
  const reportArchive = openReportArchive(db, transaction, reportBuckets, workspaceSecurity.audit);
  const conversationTags = openConversationTags(db);
  const conversationFields = openConversationFields(db, transaction);
  const inboxTeams = openInboxTeams(db, transaction, accounts, workspaceSecurity.audit);
  const browserPhoneLine = openBrowserPhoneLine(db, inboxTeams, accounts);
  const messengerAgentProfiles = openMessengerAgentProfiles(db);
  const messengerBrands = openMessengerBrands(db, transaction);
  const messengerHome = openMessengerHome(db, transaction);
  const selfHostedPro = selfHosted() ? openSelfHostedPro(db, transaction, workspaceSecurity.audit, workspaceSecurity.auditSystem) : null;
  const messengerBranding = openMessengerBranding(db, transaction, workspaceSecurity.audit, selfHostedPro?.isActive);
  const workspacePlans = openWorkspacePlans(db, transaction, workspaceSecurity.audit, selfHostedPro);
  const mailAllowance = openMailAllowance(db, workspacePlans);
  // SUPPORT_COMPLIMENTARY_PRO_WORKSPACES gives the listed workspaces (by slug) Pro at no charge when the server starts,
  // such as the operator's own. Taking one off the list doesn't end its Pro. A slug with no workspace is skipped, and
  // so is a workspace that pays for Pro through Stripe, since the grant wouldn't stop the subscription charging.
  for (const slug of selfHostedPro ? [] : owner.complimentaryProWorkspaces ?? []) {
    const workspace = await accounts.workspaceBySlug(slug);
    const plan = workspace && (await workspacePlans.summary(workspace.id));
    if (!workspace) console.warn(`SUPPORT_COMPLIMENTARY_PRO_WORKSPACES lists "${slug}", which is no workspace's address.`);
    else if (plan.complimentary) continue;
    else if (plan.plan === 'pro') console.warn(`SUPPORT_COMPLIMENTARY_PRO_WORKSPACES lists "${slug}", which pays for Pro through Stripe. Cancel that subscription first.`);
    else await workspacePlans.setComplimentary(workspace.id, true);
  }
  const messengerCallSettings = openMessengerCallSettings(db, transaction, workspaceSecurity.audit);
  const messengerLanguage = openMessengerLanguage(db, transaction);
  const inboxViews = openInboxViews(db, transaction);
  const officeHours = openOfficeHours(db, inboxTeams);
  const sla = openSla(db, transaction, officeHours);
  const workforce = openWorkforce(db, transaction, accounts);
  const ownership = openAssignmentTimeline(db, officeHours);
  const routing = openInboxRouting(db, transaction, accounts, inboxTeams, officeHours, workforce.recordStatus, ownership.record, workspaceSecurity.audit);
  const tickets = openTickets(db, transaction, routing);
  const inboxNotifications = openInboxNotifications(db, transaction);
  const contacts = openContacts(db, transaction);
  const customObjects = openCustomObjects(db, transaction);
  const localOrders = openLocalOrders(db, workspaceSecurity.audit);
  const contactLifecycle = openContactLifecycle(db, transaction);
  const conversationMerge = openConversationMerge(db, transaction);
  const qualification = openLeadQualification(db, contacts);
  const companies = openCompanies(db, transaction);
  const companyPortal = openCompanyTicketPortal(db, transaction, workspaceSecurity.audit);
  const companySegments = openCompanySegments(db, transaction, companies);
  const contactSearch = openContactSearch(db, transaction, contacts, accounts);
  const chatAttachmentPolicy = openChatAttachmentPolicy(db, transaction, contactSearch, workspaceSecurity.audit);
  const chatAttachments = openChatAttachments(db, chatAttachmentPolicy.allowed);
  const storedFiles = openStoredFiles(db, transaction, fileStore);
  const intercomRecovery = openIntercomAttachmentRecovery(db, transaction, chatAttachments, storedFiles);
  const messengerApps = openMessengerApps(db, transaction);
  const engagement = openEngagement(db, transaction, contacts, contactSearch, messengerApps);
  const siteGuides = openSiteGuides(db, transaction, contactSearch);
  const contactExports = openContactExports(db, transaction, accounts, contactSearch);
  const reports = openReports(db, transaction, accounts, conversationTags, sla, ownership, openConversationRetention(db));
  const deleteConversation = openConversationDeletion(db, transaction, reports, workspaceSecurity.audit);
  const reportSnapshots = openReportSnapshots(db, transaction, accounts, reports);
  const knowledge = openKnowledge(db, transaction, contacts.tags, contactSearch);
  const aiAgents = openAiAgents(db, transaction, { inboxTeams, audit: workspaceSecurity.audit, aiConfig, plans: workspacePlans });
  const aiKnowledge = openAiKnowledge(db, transaction, {
    aiAgents,
    aiConfig,
    knowledgeTools: knowledge.tools,
    audit: workspaceSecurity.audit,
    demo,
    allowedCrawlHosts: aiConfig.crawlHosts,
    onSync: aiConfig.onKnowledgeSync,
  });
  const aiTestQuestions = openAiTestQuestions(db, { aiAgents, aiKnowledge, conversationRedaction });
  const aiActivity = openAiActivity(db);
  const aiActions = openAiActions(db, transaction, {
    aiAgents,
    aiKnowledge,
    contacts,
    tickets,
    localOrders,
    dataConnectors,
    accounts,
    inboxTeams,
    conversationTags,
    conversationRedaction,
    aiConfig,
    audit: workspaceSecurity.audit,
    demo,
  });
  const aiProcedures = openAiProcedures(db, transaction, {
    aiAgents,
    inboxTeams,
    audit: workspaceSecurity.audit,
  });
  const aiContext = createAiCustomerContext(db, {
    contacts,
    localOrders,
    customObjects,
    officeHours,
    conversationRedaction,
  });
  const aiDistill = openAiDistill(db, transaction, {
    aiAgents,
    aiKnowledge,
    conversationRedaction,
    aiConfig,
    audit: workspaceSecurity.audit,
  });
  const aiEval = openAiEval(db, transaction, {
    aiAgents,
    aiKnowledge,
    aiActions,
    aiProcedures,
    aiDistill,
    aiContext,
    inboxTeams,
    conversationRedaction,
    aiConfig,
    audit: workspaceSecurity.audit,
  });
  const articlesApi = openArticlesApi(db, transaction, knowledge, accounts);
  const widgetHelpPolicy = openWidgetHelpPolicy(db);
  const launcherVisibility = openLauncherVisibility(db, contacts);
  const outboundEmailAssets = openOutboundEmailAssets(db, transaction);
  const outboundEngagement = openOutboundEngagement(db);
  const outbound = openOutbound(db, transaction, contactSearch, deliverInApp, delivery, (run, now) => sequences.checkEmailRun(run, now), officeHours, outboundAudiencePolicy, outboundEmailAssets, outboundEngagement, workspaceSecurity.audit);
  const surveyEmail = openSurveyEmail(db, engagement, contacts, outbound);
  const outboundLibrary = openOutboundLibrary(db, transaction, outbound.email);
  const historicalImport = openHistoricalImport(db,transaction,{ contacts,createThread,insertMessage,mask: conversationRedaction.text,
    async setStatus(previous,status,at) { return transaction(async () => {
      if (status!==previous.status) await addStatus.run(previous.id,null,status,at);
      await updateConversation.run(status,previous.assignee,at,previous.id);
    }); },
  });
  const sequences = openSequences(db, transaction, contactSearch, deliverInApp, outbound, contacts.tags, companies, companySegments, sequenceWebhooks, smsRelay);
  const savedReplies = openSavedReplies(db);
  const events = openEvents(db, transaction, contacts, sequences.onEventRecorded, messengerLanguage);
  const workflowTriggers = openWorkflowTriggers(db, contactSearch, officeHours);
  const workflowRatings = openWorkflowRatings(db);
  const workflows = openWorkflows(db, transaction, { inboxTeams, conversationTags, workflowTriggers, workflowRatings,
    routing, sla, tickets, applyAction: applyWorkflowAction, delivery });
  const userAvatars = openUserAvatars(db, transaction, accounts, workspaceSecurity.audit);
  const intercomImport = await openIntercomImport(db, transaction, {
    accounts, userAvatars, contacts, contactSearch, companies, inboxTeams, conversationTags, conversationFields,
    knowledge, messengerBrands, savedReplies, sequences, outbound, tickets, chatAttachments, workflows, createThread, insertMessage,
    mask: conversationRedaction.text, audit: workspaceSecurity.audit,
    apiBaseOverride: intercomOptions.apiBaseOverride ?? null,
    scrollBusyWaitMs: intercomOptions.scrollBusyWaitMs,
    onProgress: (...args) => intercomOptions.onProgress?.(...args),
    mailbox: workspace => messengerFallback.mailbox(workspace),
  });
  // A customer reply the Intercom reply sync brought in acts like any other customer message: it reopens the
  // conversation, alerts the team and routes it.
  const intercomReplySync = openIntercomReplySync(db, transaction, {
    intercomImport, accounts, secretKey: aiConfig.secretKey, audit: workspaceSecurity.audit,
    async arrived(workspace, thread, message, body, at) {
      const record = await findConversation(workspace, thread, null);
      if (record) await customerWrote(record, message, body, record.updatedAt > at ? record.updatedAt : at);
    },
    onChange: (...args) => intercomOptions.onReplySync?.(...args),
    mailbox: workspace => messengerFallback.mailbox(workspace),
  });
  const messengerCallOperations = openMessengerCallOperations(db, transaction, { accounts, inboxTeams,
    async onStart(room) {
      if (room.direction === 'outgoing') await browserPhoneLine.attempt(room.workspace, room.thread);
    },
    async onWorkflow(workspace, thread, event, direction, outcome, time) {
      const now = new Date(time).toISOString();
      if (event === 'call_ended') await browserPhoneLine.finish({ workspace, thread, direction }, outcome);
      await workflows.onCall(workspace, thread, event, direction, outcome, now, text => insertMessage(thread, 'note', null, text, now));
    },
    async onGuest(workspace, thread, agent, guest, mode, time) { return transaction(async () => {
      const record = await findConversation(workspace, thread, agent);
      const participants = [record?.name, (await accounts.user(agent))?.name, (await accounts.user(guest))?.name].filter(Boolean);
      const now = new Date(time).toISOString();
      await insertMessage(thread, 'note', null, (mode === 'video' ? 'Video call' : 'Voice call') +
        ' participants: ' + participants.join(', ') + '.', now);
      await touchConversation.run(now, thread);
    }); },
  });
  const messengerCallRecordings = openMessengerCallRecordings(db);
  const attachmentSafety = openInboundAttachmentSafety(db, transaction, workspaceSecurity.audit);
  const emailSettings = openEmailChannelSettings(db, transaction, workspaceSecurity.audit, delivery ?? {});
  const emailForwarding = openEmailForwarding(db, transaction, workspaceSecurity.audit);
  const sendingDomains = openSendingDomains(db, transaction, workspaceSecurity.audit);
  const helpCustomDomains = openHelpCustomDomains(db, transaction, workspaceSecurity.audit);
  const workspaceNames = openWorkspaceNames(db, transaction, workspaceSecurity.audit);
  const workspaceSetup = openWorkspaceSetup(db);
  const messengerFallback = openMessengerEmailFallback(db, transaction, delivery ?? {}, workspaceSecurity.audit);
  const emailParticipants = openChatEmailParticipants(db, transaction, workspaceSecurity.audit, delivery ?? {}, accounts.isDeveloper);
  const emailInbox = openEmailInbox({ db, transaction, contacts, outbound, delivery: delivery ?? {}, isDeveloper: accounts.isDeveloper, emailSettings, messengerFallback, attachmentSafety, createThread, insertMessage, appendCustomer, onInboundMessage,
    touch: (...params) => updateConversation.run(...params), markRead });
  const emailSideThreads = openEmailSideConversations(db, transaction, emailInbox.startQueued);
  const findConversation = (workspace, id, user) => find.get(user, user, user, user, workspace, id);

  async function contactProfile(workspace, id) {
    const profile = await contacts.profile(workspace, id);
    return profile ? { ...profile, events: await events.recent(workspace, id), qualificationCompany: await qualification.company(workspace, id) } : null;
  }

  async function cancelInboxBooking(workspace, thread, user, booking, issuedAt, now = Date.now()) {
    await transaction(async () => {
      const actor = await accounts.workspaceFor(workspace, user, issuedAt);
      const record = await findConversation(workspace, thread, user);
      if (!record) throw Object.assign(new Error('Conversation not found.'), { status: 404 });
      if (actor?.seat !== 'full' || (actor.role !== 'owner' && record.assignee !== user))
        throw Object.assign(new Error('Only workspace owners or the conversation assignee can cancel this appointment.'), { status: 403 });
      await messengerApps.cancel(workspace, record.contactId, booking, now);
      await workspaceSecurity.audit(workspace, user, 'Canceled scheduling appointment', 'Booking #' + booking, 'Conversation #' + thread);
    });
    return conversation(workspace, thread, user);
  }

  async function writeInboxOrder(workspace, thread, user, issuedAt, action, orderId, input) {
    return transaction(async () => {
      const actor = await accounts.workspaceFor(workspace, user, issuedAt);
      const record = await findConversation(workspace, thread, user);
      if (!record) throw Object.assign(new Error('Conversation not found.'), { status: 404 });
      if (actor?.seat !== 'full' || actor.role !== 'owner')
        throw Object.assign(new Error('Only workspace owners can manage local orders and replacement requests.'), { status: 403 });
      if (!(await contacts.isActive(workspace, record.contactId)))
        throw Object.assign(new Error('Restore this contact before changing local orders.'), { status: 409 });
      const now = new Date().toISOString();
      let result;
      if (action === 'configure') await localOrders.configure(workspace, user, input);
      else if (action === 'create') result = await localOrders.create(workspace, record.contactId, user, input, now);
      else if (action === 'replace') result = await localOrders.replace(workspace, record.contactId, user, thread, orderId, input, now);
      else throw Object.assign(new Error('This local order action is unavailable.'), { status: 400 });
      return { result, localOrders: await localOrders.card(workspace, record.contactId, true) };
    });
  }

  async function crmContext(workspace, thread, user, issuedAt) {
    const access = await accounts.workspaceFor(workspace, user, issuedAt);
    const record = await findConversation(workspace, thread, user);
    if (!record) throw Object.assign(new Error('Conversation not found.'), { status: 404 });
    if (access?.seat !== 'full' || access.role !== 'owner' || access.environment === 'developer')
      throw Object.assign(new Error('Only workspace owners can sync CRM accounts and create cases.'), { status: 403 });
    if (!(await contacts.isActive(workspace, record.contactId)))
      throw Object.assign(new Error('Restore the selected contact before using CRM actions.'), { status: 409 });
    const email = (await contacts.profile(workspace, record.contactId))?.email || '';
    return { contact: record.contactId, email, actor: user, thread, access };
  }

  async function writeInboxCrm(workspace, thread, user, issuedAt, action, input) {
    const initial = await crmContext(workspace, thread, user, issuedAt);
    const confirmScope = async () => {
      const current = await crmContext(workspace, thread, user, issuedAt);
      if (current.contact !== initial.contact || current.email !== initial.email)
        throw Object.assign(new Error('The selected contact changed. Reopen the conversation.'), { status: 409 });
    };
    if (action === 'sync') return crmCases.sync(await initial.access, initial, input, confirmScope);
    return crmCases.create(await initial.access, initial, input, confirmScope);
  }

  async function previousConversations(workspace, id, { offset = 0, limit = 5 } = {}) {
    const contactId = (await contactOfConversation.get(workspace, id))?.contactId;
    if (contactId === undefined) return null;
    const total = (await contactThreadCount.get(workspace, contactId, id)).n;
    const items = total > offset ? (await contactThreads.all(workspace, contactId, id, limit, offset)) : [];
    return { total, items, hasMore: offset + items.length < total };
  }

  async function conversation(workspace, id, user) {
    const record = await findConversation(workspace, id, user);
    if (!record) return null;
    const access = await accounts.workspaceFor(workspace, user);
    const email = record.channel === 'email' ? (await emailInbox.thread(workspace, id)) : null;
    // Records the safety of the thread's attachments, which the messages below read.
    if (email) await attachmentSafety.inspectThread(workspace, id);
    const full = access?.seat === 'full';
    // The rest only reads, and no read needs another's result: on Postgres they run at the same time (db.together),
    // as many as the pool has connections, so opening a conversation waits for a handful of round trips, not about 40.
    const loaded = await db.together({
      allowedAttachments: async () => email ? new Set((await attachmentSafety.read(workspace)).allowed) : null,
      sideThreads: () => emailSideThreads.details(workspace, id),
      relatedEmails: async () => email ? (await emailInbox.related(workspace, id)) : [],
      participantDelivery: () => emailParticipants.status(workspace, id),
      messageTags: () => conversationTags.forMessages(workspace, id),
      uploads: () => chatAttachments.list(workspace, id),
      privateDownloads: async () => full ? (await intercomRecovery.listDownloads(workspace, id)) : null,
      relay: async () => {
        const thread = await channelRelay.thread(workspace, id);
        return { thread, delivery: thread && (await channelRelay.delivery(workspace, id)) };
      },
      relayVoice: async () => record.channel === 'whatsapp' ? (await channelRelayVoiceNotes.list(workspace, id)) : null,
      workflowOptions: () => workflows.inboxChoices(workspace, record.channel),
      aiRuns: async () => record.aiAgentId ? (await aiAgents.runsForConversation(workspace, id)) : null,
      messages: () => getMessages.all(user, id),
      contact: async () => {
        const profile = await contactProfile(workspace, record.contactId);
        const possibleDuplicates = profile ? (await contacts.possibleDuplicates(workspace, profile)) : [];
        const crm = full && access.environment !== 'developer' &&
          (await crmCases.card(access, record.contactId, id, profile?.email, access.role === 'owner' && (await contacts.isActive(workspace, record.contactId)), user));
        return { profile, possibleDuplicates, crm };
      },
      pendingReplies: async () => record.channel === 'chat' ? (await chatReplyQueue.available(workspace, id, user)) : [],
      scheduling: async () => full && (await messengerApps.contactCard(workspace, record.contactId,
        access.role === 'owner' || record.assignee === user)),
      orderCard: async () => full && (await localOrders.card(workspace, record.contactId,
        access.role === 'owner' && (await contacts.isActive(workspace, record.contactId)))),
      handoffSource: () => whatsappHandoff.origin(workspace, id),
      aiAgentName: async () => record.aiAgentId ? (await aiAgents.getAgent(workspace))?.name : null,
      customerSeen: () => messengerFallback.lastSeen(workspace, id),
      events: () => history.all(id, id, id, workspace, id, workspace, id),
      conversationTags: () => conversationTags.read(workspace, id),
      importedCases: () => historicalImport.reference(workspace, id),
      relatedObjects: () => customObjects.inInbox(workspace, record.contactId),
      previousConversations: () => previousConversations(workspace, id),
      conversationFields: () => conversationFields.read(workspace, id),
      sla: () => sla.status(record),
      emailParticipants: async () => record.channel === 'chat' && (await emailParticipants.available(workspace, id))
        ? (await emailParticipants.list(workspace, id)) : null,
    });
    const { allowedAttachments, participantDelivery, messageTags, uploads, privateDownloads, relayVoice, aiRuns } = loaded;
    const { sideThreads, parentThread } = loaded.sideThreads;
    const relay = loaded.relay.thread;
    const relayDelivery = loaded.relay.delivery;
    const { profile, possibleDuplicates, crm } = loaded.contact;
    const { workflowOptions, pendingReplies, scheduling, orderCard, handoffSource, aiAgentName, customerSeen } = loaded;
    const messages = loaded.messages.map(({ articles, attachments, teamMentions, reactions, portalAuthor, authorId, authorAvatarVersion, historical, recipients, ...message }) => {
      const authorAvatarUrl = workspaceAvatarUrl(workspace, authorId, authorAvatarVersion);
      return {
        ...withQuote(message, record.name),
        ...(historical && { historical: true }),
        ...(recipients && { recipients: JSON.parse(recipients) }),
        ...(authorAvatarUrl && { authorAvatarUrl }),
        attachments: JSON.parse(attachments).map(({ mime, safety, ...file }) => {
          const permitted = safety === 'permitted' && (message.sender === 'agent' || allowedAttachments?.has(mime));
          return { ...file, ...(permitted && mime && { mime }), safety: permitted ? 'permitted' : 'quarantined' };
        }),
        ...(articles && { articles: JSON.parse(articles) }),
        ...(portalAuthor && { portalAuthor }),
        ...(participantDelivery.has(message.id) && { participantDelivery: participantDelivery.get(message.id) }),
        ...(messageTags.has(message.id) && { tags: messageTags.get(message.id) }),
        ...(uploads.has(message.id) && { uploads: uploads.get(message.id) }),
        ...(privateDownloads?.has(message.id) && { privateDownloads: privateDownloads.get(message.id) }),
        ...(relayDelivery?.has(message.id) && { relayDelivery: relayDelivery.get(message.id) }),
        ...(relayVoice?.has(message.id) && { voiceNote: relayVoice.get(message.id) }),
        ...(message.sender === 'note' && { teamMentions: JSON.parse(teamMentions), reactions: JSON.parse(reactions) }),
        ...(aiRuns?.has(message.id) && { ai: aiRuns.get(message.id) }),
      };
    });
    return { ...record, messages, events: loaded.events, conversationTags: loaded.conversationTags,
      ...(handoffSource && { handoffSource }),
      ...(aiAgentName && { aiAgentName }),
      ...(customerSeen && { customerSeen }),
      importedCases: loaded.importedCases,
      relatedObjects: loaded.relatedObjects,
      previousConversations: loaded.previousConversations,
      ...(scheduling && { scheduling }),
      ...(orderCard && { localOrders: orderCard }),
      ...(crm && { crm }),
      ...(relay && { channelRelay: relay }),
      conversationFields: loaded.conversationFields, sla: loaded.sla,
      profile, ...(possibleDuplicates.length && { possibleDuplicates }), ...(workflowOptions.length > 0 && { workflowOptions }),
      ...(pendingReplies.length && { pendingReplies }),
      ...(sideThreads.length && { sideThreads }), ...(parentThread && { parentThread }),
      ...(loaded.relatedEmails.length && { relatedEmails: loaded.relatedEmails }),
      ...(loaded.emailParticipants && { emailParticipants: loaded.emailParticipants }),
      ...(email && { emailRecipient: email.address, emailMailbox: email.mailbox }) };
  }

  function withQuote({ quoteId, quoteSender, quoteAuthor, quoteText, ...message }, customerName) {
    return quoteId ? { ...message, quote: { id: quoteId, text: quoteText,
      name: quoteSender === 'customer' ? customerName : quoteAuthor || 'Support' } } : message;
  }

  async function replyLocked(record, signedIn, now) {
    if (record.status !== 'resolved') return false;
    const settings = await getMessengerReplyWindow.get(record.workspaceId);
    const days = signedIn ? settings.users : settings.visitors;
    if (days === null) return false;
    const at = (await latestVisible.get(record.id)).at;
    return at !== null && now - Date.parse(at) >= days * 86_400_000;
  }

  async function publicThread(record, signedIn = false) {
    if (!record) return null;
    const viewer = signedIn ? { contactId: record.contactId } : null;
    const open = record.status !== 'resolved';
    // Every Messenger visitor polls this. The reads don't depend on each other: on Postgres they run at the same time
    // (db.together); on SQLite, and inside a transaction, one after another as before.
    const loaded = await db.together({
      uploads: () => chatAttachments.list(record.workspaceId, record.id),
      workspace: () => accounts.workspaceById(record.workspaceId),
      rows: () => publicMessages.all(record.id),
      aiRuns: async () => record.aiAgentId ? aiAgents.runsForConversation(record.workspaceId, record.id) : null,
      sharedTickets: () => tickets.customerThread(record.workspaceId, record.id),
      ticketForms: () => tickets.customerForms(record.workspaceId, record.id),
      replyExpectation: async () => open ? officeHours.expectation(record.workspaceId, record.teamId) : null,
      replyChoices: async () => open && workflows.replyChoices(record.workspaceId, record.id),
      emailVerification: async () => signedIn && open && workflows.emailPrompt(record.workspaceId, record.id),
      ratingAvailable: () => workflowRatings.available(record.workspaceId, record.id),
      rating: () => getRating.get(record.id),
      replyLocked: () => replyLocked(record, signedIn, Date.now()),
    });
    const { uploads, rows, aiRuns, sharedTickets, ticketForms, replyExpectation, replyChoices, emailVerification, ratingAvailable } = loaded;
    const workspaceSlug = loaded.workspace?.slug || '';
    // Every card article of the thread is checked at once: one audience query, one check per segment.
    const cards = rows.filter(message => message.articles).map(({ id, articles }) => [id, JSON.parse(articles)]);
    const readable = new Set((await knowledge.visibleAmong(record.workspaceId, cards.flatMap(([, articles]) => articles), viewer))
      .map(article => Number(article.id)));
    const visibleCards = new Map(cards.map(([id, articles]) => [id, articles.filter(article => readable.has(Number(article.id)))]));
    const articleOnly = new Set(rows.filter(message => message.articles && !message.body).map(message => message.id));
    const messages = rows.map(({ articles, authorId, authorAvatarVersion, historical, ...message }) => {
      if (articleOnly.has(message.quoteId)) {
        const quoted = visibleCards.get(message.quoteId)[0];
        if (quoted) message.quoteText = quoted.title;
        else message.quoteId = null;
      }
      const authorAvatar = message.sender === 'agent' && workspaceSlug
        ? widgetAvatarUrl(workspaceSlug, authorId, authorAvatarVersion)
        : null;
      const runInfo = aiRuns?.get(message.id);
      const publicAi = runInfo ? {
        runId: runInfo.runId,
        agentName: runInfo.agentName,
        citations: runInfo.citations,
        feedback: runInfo.feedback,
        escalated: runInfo.escalated,
        // The canned fallback means the AI couldn't answer, and a low temperament score makes it ask about a person,
        // so the customer can reach one whatever the reply's wording.
        ...((runInfo.usedFallback || runInfo.temperament <= TEMPERAMENT_OFFER_AT || offersHumanHelp(message.body)) && { handoffOffered: true }),
      } : null;
      return { ...withQuote(message, record.name), ...(authorAvatar && { authorAvatar }),
        ...(historical && { historical: true }),
        ...(articles && { articles: visibleCards.get(message.id) }),
        ...(uploads.has(message.id) && { uploads: uploads.get(message.id) }),
        ...(publicAi && { ai: publicAi }) };
    });
    const { teamId, contactHasEmail, ...thread } = record;
    const queuePosition = !replyExpectation?.nextOpening && (await routing.queuePosition(record.workspaceId, record.id));
    return { ...thread, visitorHasEmail: Boolean(contactHasEmail), messages, rating: loaded.rating?.score ?? null, replyLocked: loaded.replyLocked,
      ...(record.channel === 'email' && { movedToEmail: true }),
      // Every Messenger visitor reports what they've read: the Inbox shows it as "Seen", and it stops an unread-reply email.
      ...(record.channel === 'chat' && { reportRead: true }),
      ...(replyExpectation && { replyExpectation }), ...(queuePosition && { queuePosition }),
      ...(replyChoices && { replyChoices }),
      ...(emailVerification && { emailVerification }),
      ...(ratingAvailable !== undefined && { ratingAvailable }),
      ...(sharedTickets.length > 0 && { tickets: sharedTickets }), ...(ticketForms.length > 0 && { ticketForms }) };
  }

  async function widgetRecord(workspace, token) {
    if (tokenPattern.test(token)) {
      const hash = tokenHash(token);
      const record = await findVisitor.get(workspace, hash);
      const contactId = record?.contactId ?? (await findVisitorContact.get(workspace, hash))?.contactId;
      return contactId && (await contacts.isActive(workspace, contactId)) ? { record, contactId, signedIn: false } : null;
    }
    if (/^vmsg\.[\w-]{43}$/.test(token)) {
      const anonymousId = await events.visitorContact(workspace, token.slice(5));
      const record = anonymousId ? (await findAnonymous.get(workspace, anonymousId)) : null;
      return { record, signedIn: false };
    }
    const identified = await events.identifyMessenger(workspace, token);
    return identified && (await contacts.isActive(workspace, identified))
      ? { record: await findByContact.get(workspace, identified), contactId: identified, signedIn: true } : null;
  }

  async function selectedWidgetRecord(workspace, token, id) {
    const session = await widgetRecord(workspace, token);
    if (!session || id === undefined) return session;
    id = await conversationMerge.alias(workspace, id);
    const record = session.contactId ? (await ownedWidgetThread.get(workspace, session.contactId, id)) :
      session.record?.id === id ? session.record : null;
    if (!record) throw Object.assign(new Error('Conversation not found.'), { status: 404 });
    return { ...session, record };
  }

  async function widgetSession(workspace, token, id, trackPresence = false) {
    const session = await selectedWidgetRecord(workspace, token, id);
    const contact = session?.contactId ?? (await session?.record)?.contactId;
    // widgetRecord already checked a session's own contact; only a contact found through the record needs checking.
    if (trackPresence && contact && (session.contactId || (await contacts.isActive(workspace, contact))))
      await sequences.messengerPresence(workspace, contact);
    if (!session) return null;
    const thread = await publicThread(session.record, session.signedIn);
    if (thread?.channel === 'chat' && thread.status !== 'resolved' && (session.signedIn || tokenPattern.test(token)))
      thread.whatsappHandoff = await whatsappHandoff.availability(workspace, thread.id, channelRelay.catalog);
    return { thread };
  }

  async function issueWhatsappHandoff(workspace, token, id) {
    const session = await selectedWidgetRecord(workspace, token, id);
    if (!(await session?.record) || (!session.signedIn && !tokenPattern.test(token)))
      throw Object.assign(new Error('Open the Messenger conversation to continue on WhatsApp.'), { status: 404 });
    return whatsappHandoff.issue(session.record, channelRelay.catalog);
  }

  // Returns false when the visitor can't open the conversation, else its id and whether this moved the read cursor.
  async function widgetSeen(workspace, authorization, id, through, historicalReply) {
    return transaction(async () => {
      const selected = await selectedWidgetRecord(workspace, authorization, id);
      if (!(await selected?.record)) return false;
      const moved = (await selected.record).channel === 'chat' &&
        (await messengerFallback.seen(workspace, (await selected.record).id, through, Date.now(), historicalReply));
      return { conversation: (await selected.record).id, moved };
    });
  }

  async function messengerEmailView(workspace, contact, id) {
    const record = (await contacts.isActive(workspace, contact)) && (await ownedWidgetThread.get(workspace, contact, id));
    return record ? publicThread(record, true) : null;
  }

  async function widgetHistory(workspace, token, before = Number.MAX_SAFE_INTEGER) {
    const session = await widgetRecord(workspace, token);
    const contact = session?.contactId ?? (await session?.record)?.contactId;
    if (!contact) return { threads: [], next: null };
    const beforeId = typeof before === 'number' ? before : before.id;
    const beforeAt = typeof before === 'number' ? (await widgetHistoryAnchor.get(beforeId, workspace, contact))?.at ?? null : before.at;
    const records = await widgetThreadHistory.all({ workspace, contact, before: beforeId, beforeAt,
      thread: session.contactId ? null : session.record.id });
    const visible = records.slice(0, 50);
    const final = visible.at(-1);
    return { threads: visible.map(({ cursor, ...entry }) => entry),
      next: records.length > 50 ? final.updatedAt + '|' + final.cursor : null };
  }

  async function widgetLauncher(workspace, source, path, token) {
    return launcherVisibility.visible(workspace, source, path, await widgetRecord(workspace, token));
  }

  async function widgetEngagementViewer(workspace, authorization, visitor, page) {
    const session = await widgetRecord(workspace, authorization);
    if (authorization.startsWith('msgid.') && !session) throw Object.assign(new Error('Sign in again to reconnect Messenger.'), { status: 401 });
    const visitorToken = typeof visitor === 'string' && tokenPattern.test(visitor) ? visitor : null;
    const provisionalId = visitorToken ? (await events.visitorContact(workspace, visitorToken)) : null;
    const provisional = provisionalId && (await contacts.profile(workspace, provisionalId));
    const contactId = session?.contactId ?? null;
    return { contactId, signedIn: session?.signedIn ?? false, visitorToken,
      eventContactId: contactId ?? (provisional?.metadata.role === 'Visitor' ? provisionalId : null),
      page: typeof page === 'string' ? page : '/' };
  }

  async function widgetTickets(workspace, token) {
    const session = await widgetRecord(workspace, token);
    return { ...await tickets.messengerSpace(workspace, session?.contactId, !session?.signedIn),
      ...(session?.signedIn && (await companyPortal.access(workspace, session.contactId)) && { portalAvailable: true }) };
  }

  async function openPortalRequest(workspace, contact, type, id) {
    const record = await companyPortal.read(workspace, contact, type, id);
    const thread = record.channel === 'chat' ? (await findConversation(workspace, record.conversationId, null)) : null;
    return { record, messages: await companyPortal.messages(record), canReply:
      !record.conversationId || (thread ? !(await replyLocked(thread, true, Date.now())) : false) };
  }

  async function createPortalRequest(workspace, contact, input, share) {
    return transaction(async () => {
      const member = await companyPortal.access(workspace, contact);
      if (!member || (share && member.visibility !== 'company'))
        throw Object.assign(new Error('This customer account cannot share company requests.'), { status: 403 });
      const ticket = await tickets.createMessengerTicket(workspace, contact, input);
      const { source } = await tickets.replyThread(workspace, ticket.id, null, async (record, now) => {
        const thread = await createThread(workspace, contact, record.title, 'open', record.assigneeId, now);
        const message = await insertMessage(thread, 'customer', null, input.message, now);
        await onInboundMessage(workspace, thread, message, input.message, 'chat', now);
        return thread;
      });
      if (share) await companyPortal.share(workspace, contact, ticket.id, source.id);
      return ticket.id;
    });
  }

  async function replyInPortal(workspace, contact, type, id, message) {
    return transaction(async () => {
      const request = await companyPortal.read(workspace, contact, type, id);
      let thread = request.conversationId;
      if (!thread && type === 'tickets') {
        thread = (await (await tickets.replyThread(workspace, id, null, async (ticket, now) => {
          const conversation = await createThread(workspace, ticket.contactId, ticket.title, 'open', ticket.assigneeId, now);
          await insertMessage(conversation, 'customer', null, ticket.title, ticket.createdAt);
          return conversation;
        })).source).id;
      }
      const record = await findConversation(workspace, thread, null);
      if (!record || record.channel !== 'chat' || (await replyLocked(record, true, Date.now())))
        throw Object.assign(new Error('This request is closed to portal replies.'), { status: 409 });
      const companyMember = record.contactId !== contact;
      const reply = await appendCustomer(record, message, new Date().toISOString(), { stop: !companyMember, runWorkflows: !companyMember });
      if (companyMember) await companyPortal.recordReply(workspace, contact, reply);
    });
  }

  async function createWidgetTicket(workspace, authorization, visitorToken, input, getGuestDetails) {
    return transaction(async () => {
      const session = await widgetRecord(workspace, authorization);
      if (authorization.startsWith('msgid.') && !session?.contactId)
        throw Object.assign(new Error('Sign in again to reconnect Messenger.'), { status: 401 });
      let contactId = session?.contactId;
      let token = null;
      if (!contactId) {
        await widgetHelpPolicy.allowGuestStart(workspace, visitorToken);
        token = randomBytes(32).toString('base64url');
        contactId = await contacts.createContact(workspace, { ...getGuestDetails(), token: tokenHash(token), customerSince: new Date().toISOString() });
        await events.rememberVisitor(workspace, visitorToken, contactId);
      }
      return { token, ticket: await tickets.createMessengerTicket(workspace, contactId, input) };
    });
  }

  async function submitWidgetTicketForm(workspace, token, id, values, threadId) {
    const session = await selectedWidgetRecord(workspace, token, threadId);
    if (!(await session?.record)) return null;
    return tickets.submitForm(workspace, session.record.id, id, values);
  }

  async function publishTrackerUpdate(workspace, id, user, input) {
    return tickets.updateLinkedReports(workspace, user, id, input, async (conversation, message, now) => {
      const record = await findConversation(workspace, conversation, user);
      const entry = await insertMessage(conversation, 'agent', user, message, now);
      await updateConversation.run(record.status, record.assignee, now, conversation);
      await markRead(conversation, user, entry);
    });
  }

  async function replyInWidget(workspace, token, message, anchor, choice, threadId, uploads = []) {
    return transaction(async () => {
      const session = await selectedWidgetRecord(workspace, token, threadId);
      if (!(await session?.record)) return null;
      const { record, signedIn } = session;
      if (record.channel === 'email') throw Object.assign(new Error('Reply to the email to continue this conversation.'), { status: 409 });
      if (anchor !== undefined && (await firstVisible.get(record.id))?.id !== anchor)
        throw Object.assign(new Error('The active conversation changed. Review the latest conversation before replying.'), { status: 409 });
      const now = Date.now();
      if ((await replyLocked(record, signedIn, now)))
        throw Object.assign(new Error('This conversation is closed to replies. Start a new conversation.'), { status: 409 });
      const when = new Date(now).toISOString();
      if (choice) await workflows.selectReply(workspace, record.id, choice.id, choice.index, when,
        label => appendCustomer(record, label, when, { runWorkflows: false }));
      else await appendCustomer(record, message, when, {
        uploads: await chatAttachmentPolicy.screen(workspace, signedIn ? record.contactId : null, uploads, now),
      });
      return publicThread(await (await selectedWidgetRecord(workspace, token, record.id)).record, signedIn);
    });
  }

  async function verifyWidgetEmail(workspace, token, threadId, id, code, now = Date.now()) {
    return transaction(async () => {
      const session=await selectedWidgetRecord(workspace,token,threadId);
      if (!session?.signedIn || !session.record) return null;
      const result=await workflows.verifyCode(workspace,session.record.id,id,code,now);
      return {result,thread:await publicThread(await (await selectedWidgetRecord(workspace,token,threadId))?.record,true)};
    });
  }

  function shortSubject(text) {
    const line = text.split('\n', 1)[0];
    return line.length > 64 ? line.slice(0, 63) + '…' : line;
  }

  async function createThread(workspace, contact, subject, status, assignee, now, channel = 'chat', relayChannel = null, team = null) {
    const title = await conversationRedaction.text(workspace, subject);
    const id = (await addConversation.run(workspace, contact, title, status, assignee, now, channel, relayChannel, team)).lastInsertRowid;
    await ownership.record(workspace, id, now);
    return id;
  }

  async function insertMessage(id, sender, author, message, now) { return transaction(async () => {
    const { workspace } = await messageWorkspace.get(id);
    return (await addMessage.run(id, sender, author, await conversationRedaction.text(workspace, message), now)).lastInsertRowid;
  }); }

  async function deliverInApp(workspace, contact, name, body, now, senderMode) { return transaction(async () => {
    const existing = await findByContact.get(workspace, contact);
    const id = existing?.id ?? (await createThread(workspace, contact, shortSubject(name), 'waiting', null, now));
    const owner = senderMode === 'owner' ? (await contacts.profile(workspace, contact))?.metadata.ownerId : null;
    const message = insertMessage(id, 'agent', owner && (await accounts.assignable(workspace, owner)) ? owner : null, body, now);
    if (existing) await updateConversation.run(existing.status, existing.assignee, now, id);
    return message;
  }); }

  const campaignReplyTeam = db.prepare(`SELECT json_extract(o.runtime, '$.replyTeamId') AS team, o.author_id AS actor
    FROM messages m JOIN outbound_deliveries d ON d.message_id = m.id
    JOIN outbound_messages o ON o.id = d.campaign_id AND o.workspace_id = d.workspace_id
    JOIN messages reply ON reply.id = $reply AND reply.conversation_id = m.conversation_id
    LEFT JOIN messages prior_customer ON prior_customer.id = (
      SELECT previous.id FROM messages previous WHERE previous.conversation_id = $conversation AND previous.sender = 'customer'
        AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = previous.id)
        AND (previous.created_at, previous.id) < (reply.created_at, reply.id)
      ORDER BY previous.created_at DESC, previous.id DESC LIMIT 1)
    WHERE d.workspace_id = $workspace AND d.channel = 'in-app' AND d.state = 'sent' AND m.conversation_id = $conversation
      AND (m.created_at, m.id) < (reply.created_at, reply.id)
      AND (m.created_at, m.id) > (COALESCE(prior_customer.created_at, ''), COALESCE(prior_customer.id, 0))
    ORDER BY m.created_at DESC, m.id DESC LIMIT 1`);

  async function onInboundMessage(workspace, id, messageId, body, channel, now) { return transaction(async () => {
    await workflows.onMessage(workspace, id, messageId, await conversationRedaction.text(workspace, body), channel, now);
    const campaign = channel === 'chat' && (await campaignReplyTeam.get({ workspace, conversation: id, reply: messageId }));
    if (campaign?.team && (await inboxTeams.name(workspace, campaign.team))) {
      const record = await findConversation(workspace, id, null);
      if (record.teamId !== campaign.team) await applyConversationChanges(record, campaign.actor, { teamId: campaign.team, assignee: null }, now);
    }
    await routing.routeThread(workspace, id, now, 'inbound');
    await suggestedReplies.queue(workspace, id);
  }); }

  async function applyWorkflowAction(workspace, id, { kind, value }, now, actor = null) { return transaction(async () => {
    if (kind === 'tag') await conversationTags.apply(workspace, id, value, true);
    if (kind === 'rating') await workflowRatings.request(workspace, id, now, value);
    if (kind === 'sla') await sla.assign(await findConversation(workspace, id, null), value, now);
    if (kind === 'ticket-state') {
      const [typeId, stateKey] = value.split(':');
      await tickets.applyWorkflowState(workspace, id, Number(typeId), stateKey, now);
    }
    if (kind === 'ticket-form') {
      if (!actor) throw Object.assign(new Error('Start this workflow from the Inbox to send its ticket form.'),{status:400});
      await tickets.queueForm(workspace,actor,{conversationId:id,typeId:value},now);
    }
    if (kind === 'note' || kind === 'reply') {
      const relay = kind === 'reply' && (await channelRelay.thread(workspace, id));
      if (relay && !relay.automated) {
        await insertMessage(id, 'note', null, 'Relay reply skipped because the automated reply window is closed.', now);
      } else {
        const message = relay ? (await conversationRedaction.text(workspace, value.trim())) : value.trim();
        const inserted = await insertMessage(id, kind === 'note' ? 'note' : 'agent', null, message, now);
        if (relay) {
          const plan = await channelRelay.replyPlan(workspace, id, null, message, 'automatic-' + String(inserted).padStart(16, '0'), undefined, undefined, Date.parse(now));
          await channelRelay.queued(workspace, id, inserted, plan);
        }
      }
      await touchConversation.run(now, id);
    }
    if (kind === 'state') {
      const record = await findConversation(workspace, id, null);
      await applyConversationChanges(record, null, { status: value }, now);
    }
    if (kind === 'team') {
      const record = await findConversation(workspace, id, null);
      if (record.teamId === value) return;
      if (!(await inboxTeams.name(workspace, value)))
        throw Object.assign(new Error('The workflow team is unavailable.'), { status: 400 });
      await updateTeam.run(value, id);
      await updateConversation.run(record.status, null, record.updatedAt, id);
      await ownership.record(workspace, id, now);
    }
  }); }

  async function appendCustomer(record, message, now, { stop = true, sequenceRun = null, channel = record.channel ?? 'chat', runWorkflows = true, uploads = [] } = {}) { return transaction(async () => {
    const id = await insertMessage(record.id, 'customer', null, message, now);
    await chatAttachments.attach(record.workspaceId, record.id, id, uploads);
    await customerWrote(record, id, message, now, { stop, sequenceRun, channel, runWorkflows, attachment: uploads.length > 0 });
    return id;
  }); }

  // What every customer message does to its conversation: it reopens it, restarts its SLA, takes it back from the
  // AI agent, stops sequences and runs workflows and routing.
  async function customerWrote(record, id, message, now, { stop = true, sequenceRun = null, channel = record.channel ?? 'chat', runWorkflows = true, attachment = false } = {}) { return transaction(async () => {
    await tickets.onCustomerReply(record.workspaceId, record.id, now);
    if (record.status !== 'open') await addStatus.run(record.id, null, 'open', now);
    await updateConversation.run('open', record.assignee, now, record.id);
    await updateSnoozedUntil.run(null, record.id, null);
    await sla.recordState(record.workspaceId, record.id, 'open', now);
    // The AI agent answers only through the AI chat. A message it will not answer (an attachment, an email reply,
    // a reply after it resolved the chat) goes to the team, or it would wait unseen outside the Inbox.
    const aiState = record.aiState && (await readConversationAi.get(record.workspaceId, record.id))?.aiState;
    if (aiState === 'active' || aiState === 'resolved_by_ai') {
      await performAiHandoff(record.workspaceId, record.id, {
        reason: attachment ? 'Customer sent an attachment'
          : aiState === 'resolved_by_ai' ? 'Customer wrote again after the AI agent resolved the conversation'
            : 'Customer wrote outside the AI chat',
        now,
      });
    }
    if (stop && (await sequences.stopOnReply(record.workspaceId, record.contactId, Date.parse(now), sequenceRun)))
      await outbound.stopQueued(record.workspaceId, record.contactId);
    if (runWorkflows) await onInboundMessage(record.workspaceId, record.id, id, message, channel, now);
    else await suggestedReplies.queue(record.workspaceId, record.id);
    return id;
  }); }

  async function runInboxWorkflow(workspace, id, user, workflowId) {
    return transaction(async () => {
      const record = await findConversation(workspace, id, user);
      if (!record) return null;
      const now = new Date().toISOString();
      await workflows.runFromInbox(workspace, record, workflowId, now, body => insertMessage(id, 'note', user, body, now), user);
      await touchConversation.run(now, id);
      return conversation(workspace, id, user);
    });
  }

  async function startWebsiteWorkflow(workspace, authorization, visitorToken, signal, allowNewVisitor, now = new Date().toISOString()) {
    return transaction(async () => workflows.onWebsite(workspace, signal, async () => {
      if (authorization) {
        const contactId = tokenPattern.test(authorization) ? (await findVisitor.get(workspace, tokenHash(authorization)))?.contactId
          : (await events.identifyMessenger(workspace, authorization));
        if (!contactId) throw Object.assign(new Error('This Messenger session is no longer available.'), { status: 401 });
        return { contactId, key: 'contact:' + contactId };
      }
      if (typeof visitorToken !== 'string' || !tokenPattern.test(visitorToken))
        throw Object.assign(new Error('Send a valid visitor token.'), { status: 400 });
      const contactId = await events.visitorContact(workspace, visitorToken);
      if (contactId && !(await websiteVisitorContact.get(workspace, contactId))) return null;
      return { contactId, key: 'visitor:' + tokenHash(visitorToken) };
    }, async (visitor, title) => {
      if (!visitor.contactId) {
        allowNewVisitor();
        visitor.contactId = await contacts.createContact(workspace, { name: 'Anonymous visitor', metadata: { role: 'Visitor' } });
        await events.rememberVisitor(workspace, visitorToken, visitor.contactId);
      }
      const latest = await findByContact.get(workspace, visitor.contactId);
      return latest && latest.status !== 'resolved' ? latest.id
        : createThread(workspace, visitor.contactId, shortSubject(title), 'waiting', null, now);
    }, (conversation, body) => insertMessage(conversation, 'note', null, body, now), now));
  }

  async function startChat(workspace, { name, email, message, metadata, visitorToken, messengerToken, guestToken, newConversation, campaign, uploads = [] }) {
    return transaction(async () => {
      const now = new Date().toISOString();
      const identified = messengerToken && (await events.identifyMessenger(workspace, messengerToken));
      if (messengerToken && !identified) return null;
      uploads = await chatAttachmentPolicy.screen(workspace, identified, uploads, Date.parse(now));
      if (identified) await contactLifecycle.identify(workspace, identified, guestToken, visitorToken);
      if (!identified) await widgetHelpPolicy.allowGuestStart(workspace, visitorToken);
      const previousGuest = !identified && tokenPattern.test(guestToken || '') && (await findVisitorContact.get(workspace, tokenHash(guestToken)));
      const token = identified ? null : previousGuest ? guestToken : randomBytes(32).toString('base64url');
      const details = { name, email, customerSince: now, token: token ? tokenHash(token) : null, metadata };
      const visitorId = !identified && (await events.visitorContact(workspace, visitorToken));
      const contactId = identified || previousGuest?.contactId || (visitorId && (await contacts.claimVisitor(workspace, visitorId, details))) || (await contacts.createContact(workspace, details));
      if (campaign) await contacts.captureCampaign(workspace, contactId, campaign);
      if (!identified) await events.rememberVisitor(workspace, visitorToken, contactId);
      const record = await findByContact.get(workspace, contactId);
      let id;
      if (record && !newConversation && !(await replyLocked(record, Boolean(identified), Date.parse(now)))) {
        id = record.id;
        await appendCustomer(record, message, now, { uploads });
      } else {
        const subject = shortSubject((await conversationRedaction.text(workspace, message.trim())) || 'Images sent to support');
        id = await createThread(workspace, contactId, subject, 'open', null, now);
        const messageId = await insertMessage(id, 'customer', null, message, now);
        await chatAttachments.attach(workspace, id, messageId, uploads);
        await onInboundMessage(workspace, id, messageId, message, 'chat', now);
      }
      return { token, conversation: await publicThread(await findWidgetById.get(workspace, id), Boolean(identified)) };
    });
  }

  async function startBrowserPhoneLine(workspace, optionKey, { name, email, message }) {
    return transaction(async () => {
      const choice = await browserPhoneLine.route(workspace, optionKey);
      const now = new Date().toISOString();
      const token = randomBytes(32).toString('base64url');
      const contact = await contacts.createContact(workspace, { name, email, token: tokenHash(token), customerSince: now });
      const subject = shortSubject(await conversationRedaction.text(workspace, message));
      const thread = await createThread(workspace, contact, subject, 'open', null, now);
      const first = await insertMessage(thread, 'customer', null, message, now);
      await applyWorkflowAction(workspace, thread, { kind: 'team', value: choice.team }, now);
      await browserPhoneLine.capture(workspace, thread, choice, Date.parse(now));
      const details = choice.kind === 'callback' ? 'Browser callback requested.' : choice.kind === 'chat'
        ? 'Continued in Messenger.' : 'Routed to the browser call queue.';
      await insertMessage(thread, 'note', null, choice.line + ' · ' + choice.key + ' · ' + choice.title + '. ' + details, now);
      if (choice.kind === 'chat') await onInboundMessage(workspace, thread, first, message, 'chat', now);
      return { token, thread, kind: choice.kind };
    });
  }

  async function markRead(id, user, through) { return transaction(async () => {
    let changed = false;
    const existing = (await currentRead.get(id, user))?.through ?? 0;
    if (through > existing) {
      await upsertRead.run(id, user, through);
      changed = true;
    }
    if ((await unseenMentions.get(user, id, through))) {
      await clearMentions.run(user, id, through);
      changed = true;
    }
    return changed;
  }); }

  async function validateReply(record, sender, articleRefs, replyToMessageId) {
    if (replyToMessageId !== undefined && (sender !== 'agent' || !(await canQuote.get(replyToMessageId, record.id))))
      throw Object.assign(new Error('Choose a public message from this conversation.'), { status: 400 });
    if (articleRefs.length && (sender !== 'agent' || record.channel !== 'chat'))
      throw Object.assign(new Error('Article cards can only be sent in chat replies.'), { status: 400 });
  }

  async function articleCards(workspace, articleRefs) {
    if (!articleRefs.length) return [];
    const articleWorkspace = await accounts.workspaceById(workspace);
    const cards = new Map();
    for (const reference of articleRefs) {
      const card = await knowledge.sharedArticle(articleWorkspace, reference);
      cards.set(card.path, card);
    }
    return [...cards.values()];
  }

  async function prepareChatReply(workspace, id, user, input) {
    const record = await findConversation(workspace, id, user);
    if (record?.channel !== 'chat') return null;
    await validateReply(record, 'agent', input.articleRefs, input.replyToMessageId);
    if (input.participantId !== undefined) await emailParticipants.requireAddress(workspace, id, input.participantId);
    readReplyAttachments(input.attachments, record.channel);
    return { ...input, body: await conversationRedaction.text(workspace, input.body), articles: await articleCards(workspace, input.articleRefs) };
  }

  async function deliverChatReply(workspace, id, user, input) {
    const teammate = await accounts.member(workspace, user);
    if (!teammate || (input.participantId !== undefined && teammate.seat === 'limited')) return null;
    return writeReply(workspace, id, user, 'agent', input.body, undefined, input.articleRefs, input.replyToMessageId, false, input.participantId,
      undefined, undefined, input.attachments);
  }

  async function addReply(workspace, id, user, sender, message, requestId, articleRefs = [], replyToMessageId, participantId, attachments = []) {
    return transaction(async () => {
      const thread = await writeReply(workspace, id, user, sender, message, requestId, articleRefs, replyToMessageId, true, participantId,
        undefined, undefined, attachments);
      if (thread && participantId !== undefined)
        await chatReplyQueue.recordSent(workspace, id, user, requestId,
          { body: message, articleRefs, replyToMessageId, participantId, ...(attachments.length && { attachments }) });
      return thread;
    });
  }

  async function limitedInboxThread(workspace, id, user, issuedAt, note) {
    return transaction(async () => {
      if ((await accounts.workspaceFor(workspace,user,issuedAt))?.seat !== 'limited' ||
          !(await workspaceTeammates.canCollaborate(workspace,user,id))) return null;
      if (note !== undefined) return writeReply(workspace,id,user,'note',note,undefined,[]);
      return conversation(workspace,id,user);
    });
  }

  async function limitedInboxExport(workspace, ids, user, issuedAt, includeNotes) {
    return transaction(async () => {
      if ((await accounts.workspaceFor(workspace,user,issuedAt))?.seat !== 'limited' ||
          !(await everyInOrder(ids, id => workspaceTeammates.canCollaborate(workspace,user,id,true)))) return null;
      return exportConversations(workspace,ids,includeNotes);
    });
  }

  async function ticketReplyView(workspace, user, { ticket, source }, thread) {
    if (thread === undefined) thread = source && await conversation(workspace, source.id, user);
    const { id, title, stateLabel } = ticket;
    return { id, title, stateLabel, conversationId: thread?.id ?? null, messages: (thread?.messages ?? [])
      .filter(message => message.sender !== 'note').slice(-80).map(({ id, sender, body, createdAt, emailState }) =>
        ({ id, sender, body, createdAt, ...(emailState && { emailState }) })) };
  }

  async function replyToTicket(workspace, id, user, message, requestId) {
    return transaction(async () => {
      const details = await tickets.replyThread(workspace, id, user, async (ticket, now) => {
        if (!(await contacts.isActive(workspace, ticket.contactId)))
          throw Object.assign(new Error('Restore the customer before replying.'), { status: 409 });
        const thread = await createThread(workspace, ticket.contactId, ticket.title, 'open', ticket.assigneeId, now);
        await insertMessage(thread, 'customer', null, ticket.title, ticket.createdAt);
        return thread;
      });
      if (!(await contacts.isActive(workspace, details.ticket.contactId)))
        throw Object.assign(new Error('Restore the customer before replying.'), { status: 409 });
      const threadId = details.ticket.conversationId;
      const delivery = { body: message, articleRefs: [] };
      if ((await details.source).channel === 'chat') {
        const queued = await chatReplyQueue.schedule(workspace, threadId, user, requestId, delivery);
        if (queued) return { ...await ticketReplyView(workspace, user, details), replyState: queued.state };
      }
      const thread = await writeReply(workspace, threadId, user, 'agent', message, requestId, []);
      if ((await details.source).channel === 'chat') await chatReplyQueue.recordSent(workspace, threadId, user, requestId, delivery);
      return ticketReplyView(workspace, user, details, thread);
    });
  }

  async function writeReply(workspace, id, user, sender, message, requestId, articleRefs, replyToMessageId, hydrate = true, participantId, relayTemplate, voice,
    attachments = []) { return transaction(async () => {
    const record = await findConversation(workspace, id, user);
    if (!record) return null;
    await validateReply(record, sender, articleRefs, replyToMessageId);
    if (attachments?.length && sender !== 'agent') throw Object.assign(new Error('Internal notes can’t include attachments.'), { status: 400 });
    const files = readReplyAttachments(attachments, record.channel);
    if (participantId !== undefined) {
      if (sender !== 'agent' || record.channel !== 'chat' || typeof message !== 'string' || !message.trim())
        throw Object.assign(new Error('Write a public Messenger reply to email the participant.'), { status: 400 });
      await emailParticipants.requireAddress(workspace, id, participantId);
    }
    message = await conversationRedaction.text(workspace, message);
    const now = new Date().toISOString();
    const at = Date.parse(now);
    const relayPlan = voice ? (await channelRelay.voicePlan(workspace, id, user, voice, requestId, at)) :
      sender === 'agent' ? (await channelRelay.replyPlan(workspace, id, user, message, requestId, replyToMessageId, relayTemplate, at)) : null;
    if (relayPlan?.repeated) return hydrate ? conversation(workspace, id, user) : true;
    if (sender === 'customer') {
      await appendCustomer(record, message, now);
      return true;
    }
    if (record.channel === 'email' && sender === 'agent') {
      const idOfReply = await emailInbox.reply(workspace, id, user, message, requestId, replyToMessageId, files);
      if (replyToMessageId && idOfReply) await attachQuote.run(replyToMessageId, idOfReply);
      return conversation(workspace, id, user);
    }
    if (record.channel === 'sms' && sender === 'agent') {
      if (replyToMessageId) throw Object.assign(new Error('SMS replies use plain text.'), { status: 400 });
      await smsRelay.reply(workspace, id, user, requestId, message, now);
      return conversation(workspace, id, user);
    }
    let entry;
    if (articleRefs.length) {
      entry = await addArticleReply.run(id, user, message, now, JSON.stringify(await articleCards(workspace, articleRefs)));
    } else {
      entry = await addMessage.run(id, sender, user, message, now);
    }
    if (replyToMessageId) await attachQuote.run(replyToMessageId, entry.lastInsertRowid);
    if (files.length) await chatAttachments.attach(workspace, id, entry.lastInsertRowid, files.map(file => ({ ...file, caption: '' })));
    if (relayPlan) await channelRelay.queued(workspace, id, entry.lastInsertRowid, relayPlan);
    if (voice) await channelRelayVoiceNotes.add(workspace, relayPlan.connection, id, entry.lastInsertRowid, voice.audio, voice.transcript);
    if (participantId !== undefined) await emailParticipants.enqueue(workspace, id, participantId, entry.lastInsertRowid, Date.parse(now));
    if (sender === 'note') {
      const handles = new Set([...message.matchAll(/(?:^|[^\w@.+-])@(?!team:)([a-z0-9][a-z0-9_-]{1,31})(?![a-z0-9_-])/gi)]
        .map(match => match[1].toLowerCase()));
      const teamHandles = new Set([...message.matchAll(/(?:^|[^\w@.+-])@(team:[a-z0-9-]+-\d+)(?![a-z0-9_-])/gi)]
        .map(match => match[1].toLowerCase()));
      const recipients = new Set();
      for (const member of (await accounts.members(workspace))) {
        if (handles.has(member.username.toLowerCase())) recipients.add(member.id);
      }
      if (teamHandles.size) for (const team of (await inboxTeams.list(workspace))) {
        const token = teamMention(team);
        if (!teamHandles.has(token)) continue;
        await addTeamMention.run(entry.lastInsertRowid, token, team.name);
        for (const member of team.members) recipients.add(member);
      }
      recipients.delete(user);
      for (const member of recipients) await addMention.run(entry.lastInsertRowid, member);
    }
    const status = sender === 'agent' && (record.channel === 'chat' || relayPlan) && record.status === 'resolved' ? 'open' : record.status;
    if (status !== record.status) {
      await addStatus.run(id, user, status, now);
      await sla.recordState(workspace, id, status, now);
    }
    await updateConversation.run(status, record.assignee, now, id);
    if (sender === 'agent' && user != null && record.aiState === 'active') {
      await pauseConversationAi.run(workspace, id);
    }
    if (record.channel === 'chat' && sender === 'agent' && user) await messengerFallback.schedule(workspace, id, entry.lastInsertRowid, now);
    if (user) await markRead(id, user, entry.lastInsertRowid);
    return hydrate ? conversation(workspace, id, user) : true;
  }); }

  async function sendRelayTemplate(workspace, id, user, input) {
    return transaction(async () => {
      const record = await findConversation(workspace, id, user);
      if (!record) return null;
      const template = (await channelRelay.thread(workspace, id))?.templates?.find(item => item.id === input?.templateId);
      if (!template) throw Object.assign(new Error('Choose an approved local template.'), { status: 409 });
      return writeReply(workspace, id, user, 'agent', template.body, input.requestId, [], undefined, true, undefined, template.id);
    });
  }

  async function sendRelayVoiceNote(workspace, id, user, input) {
    return transaction(async () => {
      const record = await findConversation(workspace, id, user);
      if (!record || !(await contacts.isActive(workspace, record.contactId))) return null;
      const voice = { audio: input.audio, transcript: await conversationRedaction.text(workspace, input.transcript) };
      return writeReply(workspace, id, user, 'agent', 'Voice note', input.requestId, [], undefined, true, undefined, undefined, voice);
    });
  }

  async function reactToNote(workspace, id, user, messageId, reaction, active) {
    return transaction(async () => {
      if (!(await inboxHasConversation.get(workspace, id)) || !(await noteExists.get(messageId, id))) return null;
      await (active ? addReaction : removeReaction).run(messageId, user, reaction);
      return conversation(workspace, id, user);
    });
  }

  async function applyConversationChanges(record, user, changes, now) { return transaction(async () => {
    const { id } = record;
    if (changes.unread === 0) await markRead(id, user, Math.min(changes.seenThrough ?? Infinity, (await lastMessage.get(id)).id));
    if (changes.unread === 1) await removeRead.run(id, user);
    const status = changes.status ?? record.status;
    const assignee = Object.hasOwn(changes, 'assignee') ? changes.assignee : record.assignee;
    if (status !== record.status) await addStatus.run(id, user, status, now);
    if (assignee !== record.assignee) await addAssignment.run(id, user, assignee, now);
    if (status !== record.status || assignee !== record.assignee) await updateConversation.run(status, assignee, record.updatedAt, id);
    if (changes.priority !== undefined && changes.priority !== record.priority) await updatePriority.run(changes.priority, id);
    if (changes.teamId !== undefined && changes.teamId !== record.teamId) {
      const name = changes.teamId === null ? null : (await inboxTeams.name(record.workspaceId, changes.teamId));
      if (name === undefined) throw Object.assign(new Error('Choose a team inbox in this workspace.'), { status: 400 });
      await updateTeam.run(changes.teamId, id);
      await addTeamAssignment.run(id, user, name, now);
    }
    if (changes.status !== undefined) {
      const until = changes.snoozedUntil ?? null;
      await updateSnoozedUntil.run(until, id, until);
      await sla.recordState(record.workspaceId, id, sla.clockState({ status, snoozedUntil: until }), now);
    }
    if (assignee !== record.assignee || (changes.teamId !== undefined && changes.teamId !== record.teamId))
      await ownership.record(record.workspaceId, id, now);
    await routing.conversationChanged(record, changes, now);
  }); }

  async function wakeSnoozes(now) {
    if (!(await dueSnoozes.get(now))) return [];
    return transaction(async () => {
      const workspaces = new Set();
      const when = new Date(now).toISOString();
      for (const { id, workspace } of await dueSnoozes.all(now)) {
        await wakeSnooze.run(id);
        await addStatus.run(id, null, 'open', when);
        await sla.recordState(workspace, id, 'open', when);
        workspaces.add(workspace);
      }
      return [...workspaces];
    });
  }

  const lastCustomerMessage = db.prepare(`SELECT COALESCE(MAX(m.id), 0) AS id
    FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE m.conversation_id = ? AND m.sender = 'customer'
      AND NOT EXISTS (${recoveredIntercomMessage('m')})`);
  async function markConversationRead(workspace, id, user, seenThrough) {
    if (!(await inboxHasConversation.get(workspace, id))) return null;
    const through = Math.min(seenThrough ?? Infinity, (await lastMessage.get(id)).id);
    const existing = (await currentRead.get(id, user))?.through ?? 0;
    const effective = Math.max(existing, through);
    const unread = (await lastCustomerMessage.get(id)).id > effective ? 1 : 0;
    const needsRead = through > existing;
    const needsMentions = Boolean((await unseenMentions.get(user, id, through)));
    if (!needsRead && !needsMentions) return { id, unread, changed: false };
    await transaction(async () => { await markRead(id, user, through); });
    return { id, unread, changed: true };
  }

  async function changeConversation(workspace, id, user, changes) {
    const readOnlyKeys = Object.keys(changes).every(key => (key === 'unread' && changes.unread === 0) || key === 'seenThrough' || changes[key] === undefined);
    if (readOnlyKeys && changes.unread === 0) {
      const result = await markConversationRead(workspace, id, user, changes.seenThrough);
      return result ? conversation(workspace, id, user) : null;
    }
    return transaction(async () => {
      const record = await findConversation(workspace, id, user);
      if (!record) return null;
      await applyConversationChanges(record, user, changes, new Date().toISOString());
      return conversation(workspace, id, user);
    });
  }

  async function changeConversations(workspace, ids, user, changes) {
    return transaction(async () => {
      const records = (await mapInOrder(ids, id => findConversation(workspace, id, user)));
      if (records.some(record => !record)) return false;
      const now = new Date().toISOString();
      for (const record of records) await applyConversationChanges(record, user, changes, now);
      return true;
    });
  }

  async function claimConversation(workspace, id, user) {
    return transaction(async () => {
      const record = await findConversation(workspace, id, user);
      if (!record) return null;
      if (record.teamId === null || !(await inboxTeams.member(workspace, record.teamId, user)))
        throw Object.assign(new Error('Join this team inbox before claiming conversations.'), { status: 403 });
      if (record.assignee !== null && record.assignee !== user)
        throw Object.assign(new Error('This conversation has already been claimed.'), { status: 409 });
      if (record.assignee === null) await applyConversationChanges(record, user, { assignee: user }, new Date().toISOString());
      return conversation(workspace, id, user);
    });
  }

  // Searching words reads every message in the workspace, so it runs in a read process (read-pool.mjs), where it
  // can't hold up other requests. Filters without words are quick and stay on the server's own connection.
  //
  // It reads `searchBatch` conversations at a time. node:sqlite keeps every value its SQL functions (inbox_lower)
  // return until the query ends, so one query over a whole workspace's messages would need memory for all of their
  // text, more than a read process has. The batches together get the read time limit.
  //
  // A desk refreshes its list on every live update (`background`), which is often in a busy workspace. Those
  // refreshes, and later pages of the same results (`reuse`), take a word search's matches from up to
  // `searchReuseMs` ago, or wait for the same search if it's still running, so a search left in the box doesn't
  // read every message again each time; the list's queue, tab and order still come fresh from listPage. A search
  // the read process stopped (too slow, or too busy) is refused to them for as long, so it doesn't keep it busy.
  // Postgres searches a workspace in one statement: there, each batch would read the search index again.
  const searchBatch = db.dialect === 'postgres' ? Number.MAX_SAFE_INTEGER : readOptions.searchBatch ?? 2_000;
  const searchTimeLimitMs = readTimeLimitMs ?? 30_000;
  const recentSearches = new Map();
  const searchReuseMs = 30_000;
  function rememberSearch(key, entry) {
    recentSearches.delete(key);
    recentSearches.set(key, entry);
    if (recentSearches.size > 50) recentSearches.delete(recentSearches.keys().next().value);
  }
  async function readSearch(workspace, args, options) {
    const { low, high } = await conversationIdRange.get(workspace);
    const words = JSON.parse(args.terms);
    const statement = db.dialect === 'postgres' ? wordSearch(words.length) : search;
    const values = batch => {
      if (db.dialect !== 'postgres') return batch;
      const { terms, ...rest } = batch;
      return { ...rest, ...Object.fromEntries(words.flatMap((term, at) => [[`term${at}`, term], [`pattern${at}`, likeAnywhere(term)]])) };
    };
    const deadline = Date.now() + searchTimeLimitMs;
    const ids = [];
    for (let from = low ?? 1; low !== null && from <= high; from += searchBatch) {
      if (Date.now() >= deadline) {
        const seconds = Math.round(searchTimeLimitMs / 1000);
        console.warn(`An inbox search in workspace ${workspace} was stopped after ${seconds}s.`);
        throw Object.assign(new Error(`This took longer than ${seconds} second${seconds === 1 ? '' : 's'}, so Bettercom ` +
          'stopped it. Narrow it down and try again.'), { status: 503 });
      }
      const batch = { ...args, low: from, high: Math.min(high, from + searchBatch - 1) };
      // Postgres searches in one statement, so it gets what is left of the time limit as its own.
      const limit = db.dialect === 'postgres' ? { ...options, limitMs: deadline - Date.now() } : options;
      for (const row of await reads.all(statement, [values(batch)], limit)) ids.push(row.id);
    }
    return ids;
  }
  async function searchInbox(workspace, { q, assignee, priority, status, from, to, tag = '', follower = '', fieldId = '', fieldValue = '' },
    { signal, background = false, reuse = background } = {}) {
    const terms = [...q.normalize('NFKC').toLowerCase().matchAll(/"([^"]+)"|([^\s"]+)/g)]
      .map(match => (match[1] ?? match[2]).trim()).filter(Boolean);
    const value = await conversationFields.filter(workspace, fieldId, fieldValue);
    const args = { workspace, terms: JSON.stringify(terms), assignee, priority, status, from, to, tag, follower,
      fieldId, fieldValue: value };
    if (!terms.length) return (await search.all({ ...args, low: 0, high: Number.MAX_SAFE_INTEGER })).map(row => row.id);
    const key = JSON.stringify(args);
    const started = Date.now();
    // A running search stays until it ends (within the read time limit), so a refresh can't start it again.
    for (const [old, entry] of recentSearches) if (!entry.running && started - entry.at >= searchReuseMs) recentSearches.delete(old);
    const recent = recentSearches.get(key);
    if (reuse && recent?.running) {
      // One that ended any other way (its request was closed) is run again below.
      try { return await recent.running; } catch (error) { if (error.status === 503) throw error; }
    } else if (reuse && recent) {
      if (recent.error) throw recent.error;
      return recent.ids;
    }
    const running = readSearch(workspace, args, { signal, background });
    const entry = { at: started, running };
    rememberSearch(key, entry);
    try {
      const ids = await running;
      if (recentSearches.get(key) === entry) rememberSearch(key, { at: started, ids });
      return ids;
    } catch (error) {
      if (recentSearches.get(key) !== entry) throw error;
      if (error.status === 503) rememberSearch(key, { at: Date.now(), error });
      else recentSearches.delete(key);
      throw error;
    }
  }

  async function exportConversations(workspace, ids, includeNotes) {
    const threads = new Map();
    for (const row of await transcriptMessages.all(JSON.stringify(ids), Number(includeNotes), workspace)) {
      if (!threads.has(row.id)) {
        const title = `Conversation #${row.id}: ${row.subject}`;
        threads.set(row.id, [title, `Customer: ${row.name}`, `Channel: ${row.channel}`]);
      }
      if (!row.sender) continue;
      const author = row.sender === 'customer' ? row.name : row.authorName || 'Support';
      const label = row.sender === 'note' ? `Internal note by ${author}` : author;
      const articles = row.articles ? JSON.parse(row.articles).map(article => `[Article: ${article.title}]`) : [];
      threads.get(row.id).push('', `[${row.createdAt}] ${label}`, row.body, ...articles);
    }
    if (threads.size !== ids.length) return null;
    return [...threads.values()].map(lines => lines.join('\n')).join('\n\n--------------------\n\n') + '\n';
  }

  async function rate(token, workspace, score, feedback, threadId) {
    return transaction(async () => {
      const thread = await (await widgetSession(workspace, token, threadId))?.thread;
      if (!thread || !(thread.ratingAvailable ?? (thread.status === 'resolved'))) return null;
      if (thread.rating === null) await saveRating.run(thread.id, score, feedback, new Date().toISOString());
      return (await getRating.get(thread.id)).score;
    });
  }

  async function seedDemo() {
    await transaction(async () => {
      if ((await demoSeeded.get(1, 1, 1, 1))) return;
      const now = Date.now();
      const minutesAgo = minutes => new Date(now - minutes * 60_000).toISOString();
      const examples = [
        ['Olivia Bennett', 'Juniper Coffee Co.', 'Order #DS-1048 hasn’t shipped', 'open', 'owner', 0, 2, [
          ['customer', 'Hi! I’m checking on order #DS-1048 for Juniper Coffee Co. It’s been a few days and my customer is asking for a shipping update.', 36],
          ['agent', 'Hey Olivia! I’ll check with our fulfillment team and see when we can get a tracking number for you.', 29],
          ['customer', 'Thank you! If it helps, it’s a 12 oz bag of the Guatemala medium roast.', 4],
        ]],
        ['Marcus Reed', 'First Pour Coffee', 'Uploading a custom label', 'open', null, 1, 0, [
          ['customer', 'Hey! What size should I use for my label artwork?', 22],
        ]],
        ['Priya Patel', 'Morrow Coffee', 'Sample pack tracking', 'open', 'owner', 0, 1, [
          ['customer', 'I ordered a sample pack last week. Could you help me track it down?', 53],
        ]],
        ['Noah Wilson', 'Daymark Roasters', 'Connecting my Shopify store', 'open', null, 1, 3, [
          ['customer', 'I installed the app but my store is still showing as disconnected. Can you help?', 141],
        ]],
        ['Isabella Torres', 'Mesa Morning Coffee', 'Adding a new roast', 'open', null, 0, 4, [
          ['customer', 'Is there a way to add a decaf option to my existing collection?', 310],
        ]],
        ['Ethan Brooks', 'Westward Coffee', 'Changing a shipping address', 'waiting', 'owner', 0, 5, [
          ['customer', 'Can I change the shipping address on an order I placed this morning?', 350],
          ['agent', 'Can you send the order number and the new postal code?', 330],
        ]],
        ['Mia Foster', 'Little Lake Coffee', 'Bag size and pricing', 'waiting', null, 0, 1, [
          ['customer', 'I have a question about bag sizes for a new product.', 480],
        ]],
        ['Avery Kim', 'Common Ground', 'Product sync complete', 'resolved', 'owner', 0, 3, [
          ['customer', 'My product sync is working now. Thanks for the help!', 1550],
        ]],
      ];
      for (const [name, store, subject, status, assignee, unread, color, messages] of examples) {
        const email = `${name.split(' ')[0].toLowerCase()}@${store.toLowerCase().replace(/[^a-z]/g, '')}.example`;
        const contactId = await contacts.createContact(1, { name, email, store, color, customerSince: minutesAgo(98_300), metadata: { role: 'User' } });
        const id = await createThread(1, contactId, subject, status, assignee ? 1 : null, minutesAgo(messages.at(-1)[2]));
        for (const [sender, body, elapsed] of messages) await insertMessage(id, sender, sender === 'agent' ? 1 : null, body, minutesAgo(elapsed));
        if (!unread) await markRead(id, 1, (await lastMessage.get(id)).id);
      }
    });
  }

  async function aiThreadHistory(conversationId) {
    return (await aiHistoryStmt.all(conversationId))
      .reverse()
      .map(row => ({
        role: row.sender === 'customer' ? 'user' : 'assistant',
        content: String(row.body || '').trim().slice(0, 8000),
      }))
      .filter(entry => entry.content.length > 0);
  }

  // What a suggested reply is written from (reply-suggestions.mjs): the latest public messages, oldest first. A message
  // with an author, or one imported from before PlentyChat, is a teammate's answer; the rest are automatic.
  async function conversationForSuggestion(workspace, id) {
    const record = await findConversation(workspace, id, null);
    if (!record) return null;
    const files = new Map();
    for (const { message, name, type, caption, safety, size, email } of await suggestionFiles.all(workspace, id, id)) {
      if (!files.has(message)) files.set(message, []);
      files.get(message).push({ name, type, caption, blocked: safety === 'quarantined', size, email: Boolean(email) });
    }
    const messages = (await suggestionMessages.all(workspace, id)).reverse()
      .map(({ emailFrom, recipients, ...message }) => ({ ...message, files: files.get(message.id) ?? [],
        ...(emailFrom && { email: { from: { name: record.name, address: emailFrom }, ...(recipients && JSON.parse(recipients)) } }) }));
    return { id: record.id, mailbox: (await emailInbox.thread(workspace, id))?.mailbox ?? null, contactId: record.contactId, status: record.status, aiState: record.aiState,
      side: Boolean(await isSideConversation.get(workspace, id)), messages };
  }

  async function widgetThreadById(workspace, id, signedIn = false) {
    return publicThread(await findWidgetById.get(workspace, id), signedIn);
  }

  async function performAiHandoff(workspace, conversationId, { reason = null, summary = null, handoffTeamId = null, agentId = null, now = new Date().toISOString() } = {}) { return transaction(async () => {
    const record = await findConversation(workspace, conversationId, null);
    if (!record) return null;
    const current = await readConversationAi.get(workspace, conversationId);
    if (current?.aiState === 'handed_off') return record;
    const cleanReason = (reason || 'Customer requested a human teammate').trim().slice(0, 300);
    const agent = await aiAgents.getAgent(workspace);
    const effectiveAgentId = current?.aiAgentId ?? agentId ?? agent.id;
    const requestedTeamName = handoffTeamId ? (await inboxTeams.name(workspace, handoffTeamId)) : null;
    const targetTeamId = requestedTeamName
      ? handoffTeamId
      : (agent.handoffTeamId && (await inboxTeams.name(workspace, agent.handoffTeamId)) ? agent.handoffTeamId : null);
    const targetTeamName = targetTeamId ? (await inboxTeams.name(workspace, targetTeamId)) : null;
    await setConversationAi.run(effectiveAgentId, 'handed_off', cleanReason, 'open', now, workspace, conversationId);
    if (record.status !== 'open') {
      await addStatus.run(conversationId, null, 'open', now);
      await sla.recordState(workspace, conversationId, 'open', now);
    }
    const cleanSummary = typeof summary === 'string' && summary.trim() ? summary.trim().slice(0, 1000) : '';
    const noteText = `AI handoff (${agent.name}): ${cleanReason}${targetTeamName ? `\nRouted team: ${targetTeamName}` : ''}${cleanSummary ? `\nSummary: ${cleanSummary}` : ''}`;
    await insertMessage(conversationId, 'note', null, noteText, now);
    if (targetTeamId && record.teamId !== targetTeamId) {
      await updateTeam.run(targetTeamId, conversationId);
      await updateConversation.run('open', null, now, conversationId);
      await ownership.record(workspace, conversationId, now);
    }
    await routing.routeThread(workspace, conversationId, now, 'inbound');
    await suggestedReplies.queue(workspace, conversationId);
    return findConversation(workspace, conversationId, null);
  }); }

  async function startAiChat(workspace, { name = '', email = '', message, metadata, visitorToken, messengerToken, guestToken, newConversation, campaign, agent }) {
    return transaction(async () => {
      const now = new Date().toISOString();
      const identified = messengerToken && (await events.identifyMessenger(workspace, messengerToken));
      if (messengerToken && !identified) return null;
      let token = null;
      let contactId = identified;
      if (identified) {
        await contactLifecycle.identify(workspace, identified, guestToken, visitorToken);
      } else {
        await widgetHelpPolicy.allowGuestStart(workspace, visitorToken);
        const guest = tokenPattern.test(guestToken || '') && (await findVisitorContact.get(workspace, tokenHash(guestToken)));
        const previousGuest = guest && (await contacts.isActive(workspace, guest.contactId)) ? guest : null;
        const guestEmail = previousGuest ? (await contacts.profile(workspace, previousGuest.contactId))?.email : '';
        if (agent.leadCaptureMode === 'before_chat' && !guestEmail && (!name || !email)) {
          throw Object.assign(new Error('Enter your name and email address to start chatting.'), { status: 400 });
        }
        if (previousGuest) {
          token = guestToken;
          contactId = previousGuest.contactId;
          if (!guestEmail && (name || email)) await contacts.promoteVisitor(workspace, contactId, { name, email });
        } else {
          token = randomBytes(32).toString('base64url');
          const details = {
            name: name || 'Anonymous visitor',
            email: email || '',
            customerSince: now,
            token: tokenHash(token),
            metadata: { ...metadata, role: email ? 'Lead' : 'Visitor' },
          };
          const visitorId = await events.visitorContact(workspace, visitorToken);
          contactId = (visitorId && (await contacts.claimVisitor(workspace, visitorId, details))) || (await contacts.createContact(workspace, details));
        }
        if (campaign) await contacts.captureCampaign(workspace, contactId, campaign);
        if (visitorToken) await events.rememberVisitor(workspace, visitorToken, contactId);
      }

      const existing = await findByContact.get(workspace, contactId);
      let threadId;
      if (existing && !newConversation && existing.aiState === 'active' && !(await replyLocked(existing, Boolean(identified), Date.parse(now)))) {
        threadId = existing.id;
        if (existing.status !== 'open') {
          await addStatus.run(threadId, null, 'open', now);
          await sla.recordState(workspace, threadId, 'open', now);
        }
        await updateConversation.run('open', existing.assignee, now, threadId);
        await updateSnoozedUntil.run(null, threadId, null);
        await insertMessage(threadId, 'customer', null, message, now);
      } else {
        const subject = shortSubject((await conversationRedaction.text(workspace, message.trim())) || 'AI support chat');
        threadId = await createThread(workspace, contactId, subject, 'open', null, now);
        await setConversationAi.run(agent.id, 'active', null, 'open', now, workspace, threadId);
        await insertMessage(threadId, 'customer', null, message, now);
      }
      return {
        token,
        conversationId: threadId,
        contactId,
        signedIn: Boolean(identified),
        history: await aiThreadHistory(threadId),
        thread: await widgetThreadById(workspace, threadId, Boolean(identified)),
      };
    });
  }

  async function resolveWidgetAiSession(workspace, token, threadId) {
    return selectedWidgetRecord(workspace, token, threadId);
  }

  async function isConversationAiActive(workspace, id) {
    return (await readConversationAi.get(workspace, id))?.aiState === 'active';
  }

  // A turn that failed leaves the customer's message unanswered, so the team takes the conversation.
  async function handOffFailedAiTurn(workspace, id) {
    return transaction(async () => {
      if ((await readConversationAi.get(workspace, id))?.aiState !== 'active') return false;
      await performAiHandoff(workspace, id, { reason: 'The AI agent could not reply' });
      return true;
    });
  }

  async function appendAiCustomerMessage(workspace, token, message, threadId, anchor, aiLive = true) {
    return transaction(async () => {
      const session = await selectedWidgetRecord(workspace, token, threadId);
      if (!(await session?.record)) return null;
      const { record, signedIn } = session;
      if (record.channel === 'email') throw Object.assign(new Error('Reply to the email to continue this conversation.'), { status: 409 });
      if (anchor !== undefined && (await firstVisible.get(record.id))?.id !== anchor)
        throw Object.assign(new Error('The active conversation changed. Review the latest conversation before replying.'), { status: 409 });
      const now = Date.now();
      if ((await replyLocked(record, signedIn, now)))
        throw Object.assign(new Error('This conversation is closed to replies. Start a new conversation.'), { status: 409 });
      const when = new Date(now).toISOString();
      if (record.aiState !== 'active' || !aiLive) {
        if (!aiLive && record.aiState === 'active') {
          await pauseConversationAi.run(workspace, record.id);
        }
        await appendCustomer(record, message, when);
        return { handedOff: true, conversationId: record.id, thread: await widgetThreadById(workspace, record.id, signedIn) };
      }
      await insertMessage(record.id, 'customer', null, message, when);
      if (record.status !== 'open') {
        await addStatus.run(record.id, null, 'open', when);
        await sla.recordState(workspace, record.id, 'open', when);
      }
      await updateConversation.run('open', record.assignee, when, record.id);
      await updateSnoozedUntil.run(null, record.id, null);
      return {
        handedOff: false,
        conversationId: record.id,
        contactId: record.contactId,
        signedIn,
        history: await aiThreadHistory(record.id),
        thread: await widgetThreadById(workspace, record.id, signedIn),
      };
    });
  }

  async function recordAiReply(workspace, conversationId, agentId, body, runData = {}) {
    return transaction(async () => {
      const current = await readConversationAi.get(workspace, conversationId);
      if (!current || current.aiState !== 'active') {
        return { abortedByHuman: true, thread: null };
      }
      const now = new Date().toISOString();
      const messageId = await insertMessage(conversationId, 'agent', null, body, now);
      await touchConversation.run(now, conversationId);
      const canEscalate = Boolean(runData.escalated) && Boolean((await aiAgents.getAgent(workspace))?.handoffEnabled);
      const run = await aiAgents.recordRun(workspace, agentId, {
        ...runData,
        escalated: canEscalate,
        escalationReason: canEscalate ? runData.escalationReason : null,
        conversationId,
        messageId,
      });
      if (canEscalate) {
        await performAiHandoff(workspace, conversationId, {
          reason: runData.escalationReason,
          summary: runData.escalationSummary,
          handoffTeamId: runData.escalationTeamId ?? null,
          agentId,
          now,
        });
      }
      return {
        abortedByHuman: false,
        messageId,
        run,
        escalated: canEscalate,
      };
    });
  }

  async function handoffAiChat(workspace, token, threadId, { name = '', email = '', reason = '' } = {}) {
    return transaction(async () => {
      const session = await selectedWidgetRecord(workspace, token, threadId);
      if (!(await session?.record)) return null;
      const { record, signedIn } = session;
      if (record.channel === 'email') throw Object.assign(new Error('Reply to the email to continue this conversation.'), { status: 409 });
      if ((await replyLocked(record, signedIn, Date.now()))) {
        throw Object.assign(new Error('This conversation is closed to replies. Start a new conversation.'), { status: 409 });
      }
      const agent = await aiAgents.getAgent(workspace);
      if (!agent.handoffEnabled) {
        throw Object.assign(new Error('Human handoff is disabled for this AI assistant.'), { status: 403 });
      }
      if (record.aiState === 'handed_off') {
        if (!signedIn && session.contactId && (name || email)) {
          await contacts.promoteVisitor(workspace, record.contactId, { name, email });
        }
        return { thread: await widgetThreadById(workspace, record.id, signedIn) };
      }
      if (record.aiState !== 'active') {
        throw Object.assign(new Error('This conversation is not currently handled by the AI assistant.'), { status: 409 });
      }
      if (!signedIn && session.contactId && (name || email)) {
        await contacts.promoteVisitor(workspace, record.contactId, { name, email });
      }
      const now = new Date().toISOString();
      await performAiHandoff(workspace, record.id, {
        reason: reason || 'Customer requested a human teammate',
        agentId: record.aiAgentId,
        now,
      });
      return { thread: await widgetThreadById(workspace, record.id, signedIn) };
    });
  }

  async function feedbackAiWidget(workspace, token, threadId, { runId, feedback, resolve = false } = {}) {
    return transaction(async () => {
      const session = await selectedWidgetRecord(workspace, token, threadId);
      if (!(await session?.record)) return null;
      const { record, signedIn } = session;
      const run = await aiAgents.setRunFeedback(workspace, runId, record.id, feedback);
      if (!run) throw Object.assign(new Error('AI response not found in this conversation.'), { status: 404 });
      if (resolve === true && record.aiState === 'active') {
        const now = new Date().toISOString();
        await setConversationAi.run(record.aiAgentId, 'resolved_by_ai', record.aiHandoffReason, 'resolved', now, workspace, record.id);
        if (record.status !== 'resolved') {
          await addStatus.run(record.id, null, 'resolved', now);
          await sla.recordState(workspace, record.id, 'resolved', now);
        }
      }
      return {
        run: { runId: run.id, feedback: run.feedback, escalated: run.escalated },
        thread: await widgetThreadById(workspace, record.id, signedIn),
      };
    });
  }

  return {
    reads,
    // The health check's query (server.mjs), and closing the database when the process stops. SQLite's connection
    // stays open until the process ends, as it always has: stopReads runs its checkpoint.
    ping: () => database.get('SELECT 1 AS ok'),
    // Whether the caller runs inside a write transaction, which on Postgres holds the database's write lock (tests
    // check that slow reads happen outside one).
    inWriteTransaction: () => database.inWriteTransaction,
    writeTransactions: () => database.writeTransactions,
    statementsRun: () => database.statementsRun,
    close: async () => {
      if (!postgres) return;
      await database.channel?.close();
      await database.close();
    },
    // Messages to the app's other processes on Postgres (process-events.mjs); null on SQLite, which has one process.
    channel: database.channel ?? null,
    // Async durable commits (cloudflare-sqlite.mjs): resolves when everything committed so far is durable.
    // These belong to the connection itself (the Cloudflare wrapper), not to the async interface around it.
    durableBarrier: seq => connection?.durableBarrier?.(seq) ?? null,
    onCommit: listener => connection?.onCommit?.(listener),
    committedSeq: () => connection?.committedSeq ?? 0,
    // A stopping server ends its reads and runs the checkpoint they held back, so the next start can reuse the file.
    stopReads(wait = 2_000) {
      reads.close();
      connection?.settleCheckpoint?.(wait);
    },
    limitedInboxThread, limitedInboxExport,
    // Opens a module server.mjs loads itself, such as pro-licenses.mjs, on this store's database.
    /** @template T @param {(database: import('./db.mjs').Database) => T} open @returns {T} */
    extend: open => open(db),
    intercomRecovery,
    storedFiles,
    accounts, userAvatars, workspaceOwners, workspaceBilling, mobileOnboarding, mobileNotifications, smsPreferences, smsRelay, reportArchive, inboxNotifications, contacts, contactSearch, contactExports, companies, companySegments, qualification, events, reports, knowledge, widgetHelpPolicy, outbound, outboundLibrary, sequences, emailInbox, engagement, messengerApps, surveyEmail, siteGuides, widgetEngagementViewer,
    savedReplies, inboxTeams, officeHours, routing, conversationTags, conversationFields, workflows, sla, workforce, reportSnapshots, workspaceSecurity,
    workspaceRemoval: {
      async deleteWorkspace(id, actor, confirmation) {
        await workspaceRemoval.deleteWorkspace(id, actor, confirmation);
        aiKnowledge.clearWorkspace(id);
      },
    },
    conversationRedaction, outboundAudiencePolicy, workspaceTeammates, workspaceScim, workspaceSaml,
    aiAgents, aiKnowledge, aiTestQuestions, aiActivity, aiActions, aiContext, aiDistill, aiProcedures, aiEval,
    tickets, publishTrackerUpdate, runInboxWorkflow, startWebsiteWorkflow, launcherVisibility, widgetLauncher, cancelInboxBooking, writeInboxOrder, writeInboxCrm,
    channelRelay, sendRelayTemplate, channelRelayVoiceNotes, sendRelayVoiceNote, metaChannels,
    whatsappHandoff, issueWhatsappHandoff,
    setConversationTag: (workspace, id, tagId, enabled, messageId) =>
      transaction(async () => conversationTags.apply(workspace, id, tagId, enabled, messageId)),
    setConversationSla: (workspace, id, userId, policyId) => transaction(async () => {
      const record = await findConversation(workspace, id, userId);
      if (!record) return null;
      await sla.assign(record, policyId, new Date().toISOString());
      return conversation(workspace, id, userId);
    }),
    list: (workspace, user) => list.all(user, user, user, user, workspace, user), listPage, searchInbox, exportConversations,
    inboxViews, chatReplyQueue, messengerAgentProfiles, messengerBrands, messengerBranding, workspacePlans, selfHostedPro, mailAllowance, messengerHome, messengerLanguage, articlesApi, contactLifecycle, conversationMerge, chatAttachments, historicalImport, intercomImport, intercomReplySync, workspaceWebhooks, dataConnectors, demoOAuth, claudeConnector, localOrders, accountTotp, sequenceWebhooks, outboundEmailAssets, outboundEngagement,
    deleteConversation, replyToTicket, attachmentSafety, chatAttachmentPolicy, customObjects, companyPortal, openPortalRequest, createPortalRequest, replyInPortal, emailSettings, emailForwarding, sendingDomains, helpCustomDomains, workspaceNames, workspaceSetup, emailSideThreads, verifyWidgetEmail,
    messengerFallback, widgetSeen, messengerEmailView, emailParticipants, messengerCallOperations, messengerCallRecordings, messengerCallSettings,
    browserPhoneLine, startBrowserPhoneLine,
    async messengerCallScope(workspace, id, viewer, agent = false) {
      const record = agent ? (await findConversation(workspace, id, viewer)) : (await (await selectedWidgetRecord(workspace, viewer, id))?.record);
      if (record?.id !== id || record.channel !== 'chat' || record.status === 'resolved' || !(await contacts.isActive(workspace, record.contactId)))
        return null;
      const team = record.teamId ?? null;
      const queueAccess = !agent || team === null || (await inboxTeams.member(workspace, team, viewer)) ||
        (await accounts.member(workspace, viewer))?.role === 'owner';
      const line = await browserPhoneLine.context(workspace, id);
      return { contact: record.contactId, team, queueAccess, ...(line && { line }) };
    },
    ticketReply: async (workspace, ticket, user) => ticketReplyView(workspace, user, await tickets.replyThread(workspace, ticket, user)),
    async widgetChatAttachment(workspace, token, thread, attachment) {
      const { record } = (await selectedWidgetRecord(workspace, token, thread)) || {};
      return record && chatAttachments.read(workspace, record.id, attachment);
    },
    async leadRevisit(workspace, credential, visit, now = Date.now()) {
      if (!tokenPattern.test(credential) || typeof visit !== 'string' || !/^[\w-]{20,64}$/.test(visit)) return null;
      const id = (await findVisitorContact.get(workspace, tokenHash(credential)))?.contactId;
      return id ? inboxNotifications.leadRevisit(workspace, id, visit, now) : null;
    },
    identifyWidget: (workspace, token, guestToken, visitorToken) => transaction(async () =>
      contactLifecycle.identify(workspace, await events.identifyMessenger(workspace, token), guestToken, visitorToken)),
    setFollowing: (workspace, id, user, enabled) => transaction(async () => {
      if (!(await inboxHasConversation.get(workspace, id)) || !(await accounts.member(workspace, user))) return null;
      if (enabled) await follow.run(workspace, id, user, (await lastMessage.get(id)).id);
      else await unfollow.run(workspace, id, user);
      return conversation(workspace, id, user);
    }),
    inboxHasConversation: async (workspace, id) => Boolean((await inboxHasConversation.get(workspace, id))),
    inboxCanType: async (workspace, id, user) => Boolean((await inboxCanType.get(workspace, id, user))),
    messengerReplyWindow: workspace => getMessengerReplyWindow.get(workspace),
    setMessengerReplyWindow: (workspace, visitors, users) => setMessengerReplyWindow.run(visitors, users, workspace),
    contactProfile, conversation, conversationForSuggestion, suggestedReplies, previousConversations, widgetSession, widgetHistory, widgetTickets, createWidgetTicket, submitWidgetTicketForm, startChat, replyInWidget, resolveWidgetAiSession, isConversationAiActive, handOffFailedAiTurn, startAiChat, appendAiCustomerMessage, recordAiReply, handoffAiChat, feedbackAiWidget, widgetThreadById, addReply, changeConversation, markConversationRead, changeConversations, claimConversation, reactToNote, wakeSnoozes, rate, seedDemo,
  };
}
