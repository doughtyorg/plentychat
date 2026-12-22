import { workspaceSlug } from './accounts.mjs';
import { tagKey } from './contact-tags.mjs';
import { migrateTickets, migrateTicketExtensions, migrateTicketMessengerSpace } from './ticket-schema.mjs';
import { migrateRouting, migrateRoutingAdditions } from './routing-schema.mjs';
import { migrateWorkflows } from './workflow-schema.mjs';
import { migrateSla } from './sla-schema.mjs';
import { migrateWorkflowChoices } from './workflow-choices.mjs';
import { migrateWorkflowRatings } from './workflow-ratings.mjs';
import { migrateWorkspaceOwners } from './workspace-owners-schema.mjs';
import { migrateConversationFields } from './conversation-fields-schema.mjs';
import { migrateWorkflowPageDwell, migrateWorkflowWebsite } from './workflow-website.mjs';
import { migrateInboxViews } from './inbox-views.mjs';
import { migrateChatReplyQueue } from './chat-reply-queue.mjs';
import { migrateInboxNotifications } from './inbox-notifications-schema.mjs';
import { migrateTicketRouting } from './ticket-routing-schema.mjs';
import { migrateLauncherVisibility } from './launcher-visibility.mjs';
import { migrateMessengerAgentProfiles } from './messenger-agent-profile.mjs';
import { migrateOutboundLibrary } from './outbound-library.mjs';
import { migrateEngagement } from './engagement-schema.mjs';
import { migrateContactLifecycle } from './contact-lifecycle-schema.mjs';
import { migrateWorkforce } from './workforce-schema.mjs';
import { migrateOutboundEmailCategories, migrateOutboundRuntime, migrateOutboundVersions } from './outbound-runtime.mjs';
import { migrateContactErasure } from './contact-erasure-schema.mjs';
import { migrateAssignmentReports } from './report-assignment-schema.mjs';
import { migrateKnowledgeTools, migrateKnowledgeAudiences } from './knowledge-tools-schema.mjs';
import { migrateLeadRevisits } from './inbox-revisit-schema.mjs';
import { migrateReportSnapshots } from './report-snapshot-schema.mjs';
import { migrateConversationMerge, migrateStableRecordIds } from './conversation-merge-schema.mjs';
import { migrateMessengerBrands } from './messenger-brands-schema.mjs';
import { migrateChatAttachments, migrateChatDocuments } from './chat-attachment-schema.mjs';
import { migrateWorkspaceSecurity } from './workspace-security-schema.mjs';
import { migrateHistoricalImport } from './historical-import.mjs';
import { migrateConversationRetention } from './conversation-retention.mjs';
import { migrateWorkspaceRemoval } from './workspace-removal-schema.mjs';
import { migrateMessengerHome } from './messenger-home-schema.mjs';
import { migrateArticlesApi } from './articles-api-schema.mjs';
import { migrateConversationRedaction } from './conversation-redaction-schema.mjs';
import { migrateOutboundAudiencePolicy } from './outbound-audience-policy-schema.mjs';
import { migrateInboundAttachmentSafety } from './inbound-attachment-safety.mjs';
import { migrateMessengerLanguage } from './messenger-language-schema.mjs';
import { migrateSequenceExperiments } from './sequences.mjs';
import { migrateOutboundEventCampaigns } from './outbound-event-campaign.mjs';
import { migrateTeammateAccess } from './teammate-access-schema.mjs';
import { migrateCompanyTicketPortal } from './company-ticket-portal.mjs';
import { migrateMessengerPosts } from './messenger-posts-schema.mjs';
import { migrateCustomObjects } from './custom-objects.mjs';
import { migrateSiteGuides } from './site-guides-schema.mjs';
import { migrateSequenceEntry } from './sequence-entry-schema.mjs';
import { migrateEmailChannelSettings } from './email-channel-settings.mjs';
import { migrateEmailForwarding, migrateForwardingNotices } from './email-forwarding.mjs';
import { migrateWorkspaceNames } from './workspace-names.mjs';
import { migrateIntercomImport, migrateIntercomImportUpgrades, migrateIntercomAttachmentQueue, migrateIntercomAttachmentScopes,
  migrateIntercomEventImports } from './intercom-import-schema.mjs';
import { migrateWorkspaceSetup } from './workspace-setup.mjs';
import { migrateChatAttachmentPolicy } from './chat-attachment-policy.mjs';
import { migrateSequenceOnline } from './sequence-online-schema.mjs';
import { migrateWorkflowVerification } from './workflow-verification.mjs';
import { migrateEmailSideConversations } from './email-side-conversations.mjs';
import { migrateWorkspaceWebhooks } from './workspace-webhooks.mjs';
import { migrateSequenceCompany } from './sequence-company-schema.mjs';
import { migrateMessengerEmailFallback, migrateMessengerReadTimes, migrateMessengerHistoricalRead } from './messenger-email-fallback.mjs';
import { migrateSurveyEmail } from './survey-email-schema.mjs';
import { migrateHelpCustomDomains } from './help-custom-domains.mjs';
import { migrateOutboundEmailAssets } from './outbound-email-design.mjs';
import { migrateSequenceWebhooks } from './sequence-webhook-schema.mjs';
import { migrateMessengerApps } from './messenger-apps-schema.mjs';
import { migrateChatEmailParticipants } from './chat-email-participants.mjs';
import { migrateOutboundEmailEngagement } from './outbound-engagement.mjs';
import { migrateWorkspaceSandbox } from './workspace-sandbox-schema.mjs';
import { migrateTeammateInboxScopes } from './workspace-teammates.mjs';
import { migrateDataConnectors } from './data-connectors-schema.mjs';
import { migrateDemoOAuth } from './demo-oauth-schema.mjs';
import { migrateMessengerCallOperations } from './messenger-call-operations-schema.mjs';
import { migrateWorkspaceBilling } from './workspace-billing.mjs';
import { migrateWorkspaceScim } from './workspace-scim-schema.mjs';
import { migrateKnowledgeSources, migrateHelpConsent, migrateKnowledgeSnapshotPulls } from './knowledge-sources-schema.mjs';
import { migrateAccountTotp } from './account-totp-schema.mjs';
import { migrateMobileOnboarding } from './mobile-onboarding.mjs';
import { migrateTicketEngineering } from './ticket-engineering-schema.mjs';
import { migrateReportArchive } from './report-archive.mjs';
import { migrateMessengerCallRecordings } from './messenger-call-recording-schema.mjs';
import { migrateWorkspaceSaml } from './workspace-saml-schema.mjs';
import { migrateLocalOrders } from './local-orders-schema.mjs';
import { migrateSmsPreferences } from './sms-preferences.mjs';
import { migrateMobileNotifications } from './mobile-notification.mjs';
import { migrateCrmCases } from './crm-cases-schema.mjs';
import { migrateMessengerCallGuests } from './messenger-call-guests-schema.mjs';
import { migrateSequenceSms, migrateSmsRelay } from './sms-relay.mjs';
import { migrateChannelRelay, migrateChannelRelayOutbound, migrateChannelRelayGuards, migrateChannelRelayDelivery } from './channel-relay-schema.mjs';
import { migrateMetaChannels } from './meta-channels.mjs';
import { migrateSendingDomains } from './sending-domains.mjs';
import { migrateBrowserPhoneLines } from './browser-phone-line-schema.mjs';
import { migrateWhatsappHandoff } from './whatsapp-handoff.mjs';
import { migrateChannelRelayVoiceNotes } from './channel-relay-voice-note-schema.mjs';
import { migrateMailAllowance } from './mail-allowance.mjs';
import { migrateAccountEmail, migrateAccountSignups, migrateVerifiedEmail } from './account-email-schema.mjs';
import { migrateIntercomAttachmentRecovery } from './intercom-attachment-recovery.mjs';
import { migrateUserAvatars } from './user-avatars.mjs';
import { migrateAiAgentContextFields, migrateAiAgentProviders, migrateAiAgents, migrateAiProviderKeys, migrateAiRunTemperament } from './ai-agents-schema.mjs';
import { migrateAiKnowledge } from './ai-knowledge-schema.mjs';
import { migrateAiActions } from './ai-actions-schema.mjs';
import { migrateAiDistill } from './ai-distill-schema.mjs';
import { migrateAiProcedures } from './ai-procedures-schema.mjs';
import { migrateAiEval } from './ai-eval-schema.mjs';
import { migrateIntercomReplySync } from './intercom-reply-sync.mjs';
import { migrateMessengerBranding } from './messenger-branding.mjs';
import { migrateWorkspacePlans } from './workspace-plans.mjs';
import { migrateSelfHosting } from './self-hosting-schema.mjs';
import { migrateOutboundTransfers } from './outbound-transfer.mjs';
import { migrateMessengerCallSettings } from './messenger-call-settings.mjs';
import { migrateStoredFiles } from './file-store.mjs';
import { migrateClaudeConnector } from './claude-connector-schema.mjs';
import { migrateReplySuggestions } from './reply-suggestion-store.mjs';
import { migrateRelatedEmails } from './related-emails.mjs';

export function migrate(db, { username, name = 'Support Admin', workspaceName }, demo = false) {
  let needsInboxIndexes = false;
  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version >= 195) {
      db.exec('COMMIT');
      return;
    }
    if (version < 1) migrateWorkspaces(db, username, name, workspaceName || (demo ? 'Demo Workspace' : 'Support Workspace'));
    if (version < 2) migrateSavedReplies(db, demo);
    if (version < 3) migrateContactProfiles(db);
    if (version < 4) migrateContactEvents(db);
    if (version < 5) migrateContactSegments(db);
    if (version < 6) migrateReporting(db);
    if (version < 7) migrateKnowledge(db);
    if (version < 8) migrateCompanies(db);
    if (version < 9) migrateArticleImages(db);
    if (version < 10) migrateSequences(db);
    if (version < 11) migrateOutbound(db);
    if (version < 12) {
      migrateEmailInbox(db);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Email Inbox migration failed its foreign-key check.');
    }
    if (version < 13) db.exec(`ALTER TABLE messages ADD COLUMN articles TEXT
      CHECK (articles IS NULL OR json_type(articles) = 'array');`);
    if (version < 14) migrateHelpCenterControls(db);
    if (version < 15) db.exec(`ALTER TABLE conversations ADD COLUMN priority TEXT NOT NULL DEFAULT 'none'
      CHECK (priority IN ('none', 'low', 'medium', 'high', 'urgent'));`);
    if (version < 16) db.exec('ALTER TABLE sequences ADD COLUMN entry_segment TEXT');
    if (version < 17) db.exec(`
      CREATE TABLE sequence_history (
        workspace_id INTEGER NOT NULL,
        sequence_id INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        editor_id INTEGER NOT NULL REFERENCES users(id),
        changed_at INTEGER NOT NULL,
        changes TEXT NOT NULL CHECK(json_valid(changes)),
        PRIMARY KEY(workspace_id, sequence_id, revision),
        FOREIGN KEY(workspace_id, sequence_id) REFERENCES sequences(workspace_id, id) ON DELETE CASCADE
      );
    `);
    if (version < 18) db.exec(`ALTER TABLE kb_centers ADD COLUMN related_articles INTEGER NOT NULL DEFAULT 0
      CHECK(related_articles IN (0, 1));`);
    if (version < 19) db.exec(`
      CREATE TABLE contact_export_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        author_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('queued', 'done', 'failed')),
        request TEXT CHECK (request IS NULL OR json_valid(request)),
        csv TEXT,
        columns TEXT CHECK (columns IS NULL OR json_valid(columns)),
        row_count INTEGER,
        error TEXT,
        FOREIGN KEY(workspace_id, author_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
      );
      CREATE INDEX contact_export_history ON contact_export_jobs(workspace_id, author_id, created_at DESC, id DESC);
      CREATE INDEX contact_export_queue ON contact_export_jobs(id) WHERE state = 'queued';
      CREATE INDEX contact_export_expiration ON contact_export_jobs(created_at);
    `);
    if (version < 20) db.exec(`
      ALTER TABLE conversations ADD COLUMN snoozed_until INTEGER;
      CREATE INDEX inbox_snoozes_due ON conversations(snoozed_until, id)
        WHERE status = 'waiting' AND snoozed_until IS NOT NULL;
      CREATE TABLE conversation_assignment_history (
        id INTEGER PRIMARY KEY,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        actor_id INTEGER NOT NULL REFERENCES users(id),
        assignee_id INTEGER REFERENCES users(id),
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX inbox_assignments_by_thread ON conversation_assignment_history(conversation_id, occurred_at, id);
    `);
    if (version < 21) migrateContactTaxonomy(db);
    if (version < 22) db.exec(`
      ALTER TABLE sequences ADD COLUMN exit_segment TEXT;
      ALTER TABLE sequences ADD COLUMN exit_error TEXT;
      ALTER TABLE sequence_runs ADD COLUMN exit_reason TEXT;
    `);
    if (version < 23) db.exec('ALTER TABLE messages ADD COLUMN reply_to_message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL');
    if (version < 24) db.exec(`
      CREATE TABLE kb_redirects (
        id INTEGER PRIMARY KEY,
        workspace_id INTEGER NOT NULL,
        center_id INTEGER NOT NULL,
        source_path TEXT NOT NULL,
        article_id INTEGER NOT NULL,
        UNIQUE(center_id, source_path),
        FOREIGN KEY (workspace_id, center_id) REFERENCES kb_centers(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, article_id) REFERENCES kb_articles(workspace_id, id) ON DELETE CASCADE
      );
    `);
    if (version < 25) db.exec(`
      CREATE TABLE lead_qualification_settings (
        workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
        fields TEXT NOT NULL CHECK(json_valid(fields))
      );
      CREATE TABLE lead_qualification_companies (
        id TEXT PRIMARY KEY,
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name_key TEXT,
        name TEXT,
        size INTEGER,
        website TEXT,
        industry TEXT,
        UNIQUE(workspace_id, id),
        UNIQUE(workspace_id, name_key)
      );
      CREATE TABLE lead_qualification_links (
        workspace_id INTEGER NOT NULL,
        contact_id INTEGER NOT NULL,
        company_id TEXT NOT NULL,
        PRIMARY KEY(workspace_id, contact_id),
        FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY(workspace_id, company_id) REFERENCES lead_qualification_companies(workspace_id, id)
      );
    `);
    if (version < 26) db.exec(`
      ALTER TABLE sequences ADD COLUMN after_sequence_id INTEGER;
      ALTER TABLE sequences ADD COLUMN goal_event TEXT;
      ALTER TABLE sequences ADD COLUMN goal_days INTEGER;
      ALTER TABLE sequence_runs ADD COLUMN goal_event TEXT;
      ALTER TABLE sequence_runs ADD COLUMN goal_days INTEGER;
      ALTER TABLE sequence_runs ADD COLUMN goal_event_cursor INTEGER;
    `);
    if (version < 27) db.exec(`
      CREATE TABLE kb_article_tags (
        workspace_id INTEGER NOT NULL,
        article_id INTEGER NOT NULL,
        tag_id INTEGER NOT NULL,
        PRIMARY KEY(article_id, tag_id),
        FOREIGN KEY (workspace_id, article_id) REFERENCES kb_articles(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, tag_id) REFERENCES contact_tags(workspace_id, id) ON DELETE CASCADE
      );
      CREATE INDEX kb_tag_articles ON kb_article_tags(workspace_id, tag_id, article_id);
      ALTER TABLE kb_centers ADD COLUMN show_author INTEGER NOT NULL DEFAULT 0 CHECK(show_author IN (0, 1));
      ALTER TABLE kb_articles ADD COLUMN byline_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE kb_translations ADD COLUMN published_byline_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    `);
    if (version < 28) db.exec(`
      ALTER TABLE workspaces ADD COLUMN messenger_visitor_reply_days INTEGER;
      ALTER TABLE workspaces ADD COLUMN messenger_user_reply_days INTEGER;
      DROP INDEX contact_chat;
      CREATE INDEX contact_chat ON conversations(workspace_id, contact_id, id DESC) WHERE channel = 'chat';
    `);
    if (version < 29) db.exec(`
      CREATE TABLE kb_publication_jobs (
        workspace_id INTEGER NOT NULL,
        article_id INTEGER NOT NULL,
        locale TEXT NOT NULL,
        editor_id INTEGER NOT NULL REFERENCES users(id),
        due_at INTEGER NOT NULL,
        snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
        error TEXT,
        PRIMARY KEY(article_id, locale),
        FOREIGN KEY (workspace_id, article_id) REFERENCES kb_articles(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (article_id, locale) REFERENCES kb_translations(article_id, locale) ON DELETE CASCADE
      );
      CREATE INDEX kb_publication_due ON kb_publication_jobs(due_at, article_id, locale) WHERE error IS NULL;
    `);
    if (version < 30) db.exec(`
      CREATE TABLE inbox_teams (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        UNIQUE(workspace_id, id),
        UNIQUE(workspace_id, name_key)
      );
      CREATE TABLE inbox_team_members (
        workspace_id INTEGER NOT NULL,
        team_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        PRIMARY KEY(team_id, user_id),
        FOREIGN KEY (workspace_id, team_id) REFERENCES inbox_teams(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
      );
      ALTER TABLE conversations ADD COLUMN team_id INTEGER REFERENCES inbox_teams(id) ON DELETE SET NULL;
      CREATE INDEX inbox_team_conversations ON conversations(workspace_id, team_id, status, id) WHERE team_id IS NOT NULL;
      CREATE TABLE conversation_team_history (
        id INTEGER PRIMARY KEY,
        conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        actor_id INTEGER NOT NULL REFERENCES users(id),
        team_name TEXT,
        occurred_at TEXT NOT NULL
      );
      CREATE INDEX inbox_team_history_by_thread ON conversation_team_history(conversation_id, occurred_at, id);
    `);
    if (version < 31) db.exec(`
      ALTER TABLE kb_centers ADD COLUMN font TEXT NOT NULL DEFAULT 'system';
      ALTER TABLE kb_centers ADD COLUMN footer_links TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(footer_links));
      ALTER TABLE kb_centers ADD COLUMN logo_type TEXT;
      ALTER TABLE kb_centers ADD COLUMN logo_content BLOB;
      CREATE TABLE kb_member_access (
        workspace_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        access TEXT NOT NULL CHECK(access IN ('view', 'edit', 'publish')),
        PRIMARY KEY(workspace_id, user_id),
        FOREIGN KEY (workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
      );
    `);
    if (version < 32) db.exec(`
      CREATE TABLE report_filter_presets (
        id INTEGER PRIMARY KEY,
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        author_id INTEGER NOT NULL REFERENCES users(id),
        name TEXT NOT NULL COLLATE NOCASE,
        filters TEXT NOT NULL CHECK(json_valid(filters)),
        UNIQUE(workspace_id, name)
      );
    `);
    if (version < 33) db.exec(`
      CREATE TABLE note_team_mentions (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        team_name TEXT NOT NULL,
        PRIMARY KEY(message_id, token)
      );
      CREATE TABLE note_reactions (
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        reaction TEXT NOT NULL CHECK(reaction IN ('👍', '❤️', '🙌')),
        PRIMARY KEY(message_id, user_id, reaction)
      );
    `);
    if (version < 34) db.exec(`
      ALTER TABLE workspaces ADD COLUMN require_visitor_search INTEGER NOT NULL DEFAULT 0 CHECK(require_visitor_search IN (0, 1));
      CREATE TABLE messenger_help_searches (
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        visitor_key TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        PRIMARY KEY(workspace_id, visitor_key)
      );
      CREATE INDEX messenger_help_searches_expiration ON messenger_help_searches(expires_at);
    `);
    if (version < 35) db.exec(`
      CREATE TABLE report_custom_metrics (
        id INTEGER PRIMARY KEY,
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE,
        numerator TEXT NOT NULL,
        denominator TEXT NOT NULL,
        UNIQUE(workspace_id, name)
      );
    `);
    if (version < 36) db.exec(`
      CREATE UNIQUE INDEX conversations_workspace_id ON conversations(workspace_id, id);
      CREATE TABLE conversation_tags (
        workspace_id INTEGER NOT NULL,
        conversation_id INTEGER NOT NULL,
        tag_id INTEGER NOT NULL,
        PRIMARY KEY(conversation_id, tag_id),
        FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY(workspace_id, tag_id) REFERENCES contact_tags(workspace_id, id) ON DELETE CASCADE
      );
      CREATE INDEX conversation_tags_by_workspace ON conversation_tags(workspace_id, tag_id, conversation_id);
    `);
    if (version < 37) migrateTickets(db);
    if (version < 38) migrateRouting(db);
    if (version < 39) migrateWorkflows(db);
    if (version < 40) db.exec(`
      CREATE UNIQUE INDEX messages_conversation_id ON messages(conversation_id, id);
      CREATE TABLE message_tags (
        workspace_id INTEGER NOT NULL,
        conversation_id INTEGER NOT NULL,
        message_id INTEGER NOT NULL,
        tag_id INTEGER NOT NULL,
        PRIMARY KEY(message_id, tag_id),
        FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY(conversation_id, message_id) REFERENCES messages(conversation_id, id) ON DELETE CASCADE,
        FOREIGN KEY(workspace_id, tag_id) REFERENCES contact_tags(workspace_id, id) ON DELETE CASCADE
      );
      CREATE INDEX message_tags_by_workspace ON message_tags(workspace_id, conversation_id, tag_id);
      CREATE VIEW effective_conversation_tags AS
        SELECT workspace_id, conversation_id, tag_id FROM conversation_tags
        UNION ALL
        SELECT workspace_id, conversation_id, tag_id FROM message_tags;
    `);
    if (version < 41) db.exec(`
      CREATE TABLE office_hours (
        workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
        team_scope INTEGER NOT NULL CHECK(team_scope >= 0),
        schedule TEXT NOT NULL CHECK(json_valid(schedule)),
        PRIMARY KEY(workspace_id, team_scope)
      );
    `);
    if (version < 42) migrateTicketExtensions(db);
    if (version < 43) migrateSla(db);
    if (version < 44) migrateWorkflowChoices(db);
    if (version < 45) db.exec(`
      CREATE TABLE conversation_followers (
        workspace_id INTEGER NOT NULL,
        conversation_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        followed_after INTEGER NOT NULL,
        PRIMARY KEY(conversation_id, user_id),
        FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE,
        FOREIGN KEY(workspace_id, user_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
      );
    `);
    if (version < 46) migrateRoutingAdditions(db);
    if (version < 47) migrateWorkflowRatings(db);
    if (version < 48) migrateWorkspaceOwners(db);
    if (version < 49) migrateTicketMessengerSpace(db);
    if (version < 50) migrateConversationFields(db);
    if (version < 51) migrateWorkflowWebsite(db);
    if (version < 52) migrateInboxViews(db);
    if (version < 53) migrateChatReplyQueue(db);
    if (version < 54) migrateInboxNotifications(db);
    if (version < 55) migrateTicketRouting(db);
    if (version < 56) migrateLauncherVisibility(db);
    if (version < 57) migrateMessengerAgentProfiles(db);
    if (version < 58) migrateOutboundLibrary(db);
    if (version < 59) migrateEngagement(db);
    if (version < 60) migrateContactLifecycle(db);
    if (version < 61) migrateWorkforce(db);
    if (version < 62) migrateOutboundRuntime(db);
    if (version < 63) migrateContactErasure(db);
    if (version < 64) migrateAssignmentReports(db);
    if (version < 65) migrateKnowledgeTools(db);
    if (version < 66) migrateLeadRevisits(db);
    if (version < 67) migrateReportSnapshots(db);
    if (version < 68) migrateKnowledgeAudiences(db);
    if (version < 69) db.exec(`
      ALTER TABLE outbound_deliveries ADD COLUMN cohort TEXT CHECK(cohort IN ('control','variant','holdout'));
      ALTER TABLE outbound_deliveries ADD COLUMN assigned_at INTEGER;
    `);
    if (version < 70) migrateConversationMerge(db);
    if (version < 71) db.exec(`
      ALTER TABLE outbound_deliveries ADD COLUMN email_subject_snapshot TEXT;
      ALTER TABLE outbound_deliveries ADD COLUMN email_body_snapshot TEXT;
    `);
    if (version < 72) migrateStableRecordIds(db);
    if (version < 73) migrateMessengerBrands(db);
    if (version < 74) migrateChatAttachments(db);
    if (version < 75) migrateWorkspaceSecurity(db);
    if (version < 76) migrateHistoricalImport(db);
    if (version < 77) migrateConversationRetention(db);
    if (version < 78) migrateWorkspaceRemoval(db);
    if (version < 79) migrateWorkflowPageDwell(db);
    if (version < 80) migrateMessengerHome(db);
    if (version < 81) migrateArticlesApi(db);
    if (version < 82) migrateConversationRedaction(db);
    if (version < 83) migrateOutboundAudiencePolicy(db);
    if (version < 84) migrateInboundAttachmentSafety(db);
    if (version < 85) migrateMessengerLanguage(db);
    if (version < 86) migrateSequenceExperiments(db);
    if (version < 87) migrateOutboundEventCampaigns(db);
    if (version < 88) migrateTeammateAccess(db);
    if (version < 89) migrateCompanyTicketPortal(db);
    if (version < 90) migrateOutboundVersions(db);
    if (version < 91) migrateMessengerPosts(db);
    if (version < 92) migrateOutboundEmailCategories(db);
    if (version < 93) migrateCustomObjects(db);
    if (version < 94) migrateSiteGuides(db);
    if (version < 95) migrateSequenceEntry(db);
    if (version < 96) migrateEmailChannelSettings(db);
    if (version < 97) migrateChatAttachmentPolicy(db);
    if (version < 98) migrateSequenceOnline(db);
    if (version < 99) migrateWorkflowVerification(db);
    if (version < 100) migrateEmailSideConversations(db);
    if (version < 101) migrateWorkspaceWebhooks(db);
    if (version < 102) migrateSequenceCompany(db);
    if (version < 103) migrateMessengerEmailFallback(db);
    if (version < 104) migrateSurveyEmail(db);
    if (version < 105) migrateOutboundEmailAssets(db);
    if (version < 106) migrateSequenceWebhooks(db);
    if (version < 107) migrateMessengerApps(db);
    if (version < 108) migrateChatEmailParticipants(db);
    if (version < 109) migrateOutboundEmailEngagement(db);
    if (version < 110) migrateWorkspaceSandbox(db);
    if (version < 111) migrateTeammateInboxScopes(db);
    if (version < 112) migrateDataConnectors(db);
    if (version < 113) migrateDemoOAuth(db);
    if (version < 114) migrateMessengerCallOperations(db);
    if (version < 115) migrateWorkspaceBilling(db);
    if (version < 116) migrateWorkspaceScim(db);
    if (version < 117) migrateKnowledgeSources(db);
    if (version < 118) migrateHelpConsent(db);
    if (version < 119) migrateAccountTotp(db);
    if (version < 120) migrateKnowledgeSnapshotPulls(db);
    if (version < 121) migrateMobileOnboarding(db);
    if (version < 122) migrateTicketEngineering(db);
    if (version < 123) migrateReportArchive(db);
    if (version < 124) migrateMessengerCallRecordings(db);
    if (version < 125) migrateWorkspaceSaml(db);
    if (version < 126) migrateLocalOrders(db);
    if (version < 127) migrateSmsPreferences(db);
    if (version < 128) migrateMobileNotifications(db);
    if (version < 129) migrateCrmCases(db);
    if (version < 130) migrateMessengerCallGuests(db);
    if (version < 131) migrateSmsRelay(db);
    if (version < 132) migrateChannelRelay(db);
    if (version < 133) migrateBrowserPhoneLines(db);
    if (version < 134) migrateSequenceSms(db);
    if (version < 135) migrateChannelRelayOutbound(db);
    if (version < 136) migrateWhatsappHandoff(db);
    if (version < 137) migrateChannelRelayVoiceNotes(db);
    if (version < 138) migrateChannelRelayGuards(db);
    if (version < 139) db.exec(`CREATE TABLE google_accounts (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      subject TEXT NOT NULL UNIQUE
    )`);
    if (version < 140) migrateEmailForwarding(db);
    if (version < 141) migrateWorkspaceSetup(db);
    if (version < 142) migrateForwardingNotices(db);
    if (version < 143) migrateWorkspaceNames(db);
    if (version < 144) migrateHelpCustomDomains(db);
    if (version < 145) migrateAccountEmail(db);
    if (version < 146) migrateIntercomImport(db);
    if (version < 147) migrateIntercomImportUpgrades(db);
    if (version < 148) migrateIntercomAttachmentQueue(db);
    if (version < 149) migrateIntercomAttachmentScopes(db);
    migrateIntercomAttachmentRecovery(db);
    migrateIntercomEventImports(db);
    if (version < 153) migrateUserAvatars(db);
    if (version < 167) migrateAiAgents(db);
    if (version < 155) migrateAiKnowledge(db);
    if (version < 162) migrateAiActions(db);
    if (version < 157) migrateAiKnowledge(db);
    if (version < 158) migrateAiDistill(db);
    if (version < 159) migrateAiProcedures(db);
    if (version < 160) {
      migrateAiKnowledge(db);
      migrateAiEval(db);
    }
    if (version < 161) db.prepare(`
      UPDATE ai_agents
      SET model = 'gpt-6-luna', revision = revision + 1, updated_at = ?
      WHERE provider = 'openai' AND model IN ('gpt-4.1-mini', 'gpt-4.1-mini-2025-04-14');
    `).run(new Date().toISOString());
    if (version < 164) {
      // Null denotes a run recorded before cache measurements were available.
      const runs = new Set(db.prepare('PRAGMA table_info(ai_runs)').all().map(row => row.name));
      if (!runs.has('cache_json')) db.exec('ALTER TABLE ai_runs ADD COLUMN cache_json TEXT CHECK (cache_json IS NULL OR json_valid(cache_json))');
      const docs = db.prepare('PRAGMA table_info(ai_source_documents)').all();
      if (!docs.some(row => row.name === 'instant_reply')) {
        db.exec('ALTER TABLE ai_source_documents ADD COLUMN instant_reply INTEGER NOT NULL DEFAULT 0 CHECK(instant_reply IN (0,1))');
      }
    }
    if (version < 166) migrateAiActions(db);
    if (version < 168) migrateMessengerReadTimes(db);
    if (version < 169) migrateAiProviderKeys(db);
    if (version < 170) migrateAiAgentProviders(db);
    if (version < 171) migrateAiAgentContextFields(db);
    if (version < 172) {
      db.exec('CREATE INDEX IF NOT EXISTS messages_conversation_created ON messages(conversation_id, created_at, id)');
      db.exec('CREATE INDEX IF NOT EXISTS contacts_workspace_merged_into ON contacts(workspace_id, merged_into)');
      db.exec(`CREATE INDEX IF NOT EXISTS messages_conversation_human_reply
        ON messages(conversation_id, created_at, id) WHERE sender = 'agent' AND author_id IS NOT NULL`);
    }
    if (version < 173) migrateMessengerHistoricalRead(db);
    if (version < 174) db.exec(`CREATE INDEX IF NOT EXISTS inbox_notification_historical_message
      ON inbox_notification_events(message_id) WHERE kind = 'message'`);
    if (version < 175) db.exec(`CREATE INDEX IF NOT EXISTS historical_cases_conversation_source
      ON historical_cases(workspace_id, conversation_id, source)`);
    if (version < 176 && !db.prepare('PRAGMA table_info(messenger_email_reads)').all().some(column => column.name === 'historical_seen_at'))
      db.exec('ALTER TABLE messenger_email_reads ADD COLUMN historical_seen_at INTEGER');
    if (version < 177) db.exec(`
      WITH legacy_receipts AS (
        SELECT reads.workspace_id, reads.conversation_id, (SELECT m.id FROM messages m
          JOIN historical_messages historical ON historical.message_id = m.id
          WHERE m.conversation_id = reads.conversation_id AND m.sender = 'agent' AND m.id <= reads.seen_through
            AND NOT EXISTS (SELECT 1 FROM intercom_import_records r WHERE r.workspace_id = reads.workspace_id
              AND r.entity_type = 'message' AND r.local_id = CAST(m.id AS TEXT))
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS reply_id
        FROM messenger_email_reads reads WHERE reads.historical_reply_id IS NULL AND reads.seen_through > 0
      )
      UPDATE messenger_email_reads AS reads
      SET historical_reply_id = legacy_receipts.reply_id, historical_seen_at = reads.seen_at
      FROM legacy_receipts WHERE legacy_receipts.reply_id IS NOT NULL AND legacy_receipts.workspace_id = reads.workspace_id
        AND legacy_receipts.conversation_id = reads.conversation_id`);
    if (version < 178) migrateAiRunTemperament(db);
    if (version < 179) migrateIntercomReplySync(db);
    if (version < 180) migrateMessengerBranding(db);
    if (version < 181) migrateWorkspacePlans(db);
    if (version < 182) migrateMessengerCallSettings(db);
    if (version < 183) migrateOutboundTransfers(db);
    if (version < 184) {
      migrateChannelRelayDelivery(db);
      migrateMetaChannels(db);
    }
    if (version < 185) migrateSendingDomains(db);
    if (version < 188) migrateStoredFiles(db);
    if (version < 189) migrateChatDocuments(db);
    if (version < 190) migrateAccountSignups(db);
    if (version < 191) migrateClaudeConnector(db);
    if (version < 192) {
      migrateVerifiedEmail(db);
      migrateMailAllowance(db);
    }
    if (version < 193) migrateReplySuggestions(db);
    if (version < 194) migrateRelatedEmails(db);
    if (version < 195) migrateSelfHosting(db);
    if (version >= 150) db.exec('PRAGMA user_version = 195');
    if (version < 149) db.exec('PRAGMA user_version = 149');
    needsInboxIndexes = version < 150;
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  if (needsInboxIndexes) {
    migrateInboxPerformance(db);
    db.exec('PRAGMA user_version = 195');
  }
}

function migrateContactTaxonomy(db) {
  db.exec(`
    CREATE TABLE contact_tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0, 1)),
      UNIQUE(workspace_id, id)
    );
    CREATE TABLE contact_tag_aliases (
      workspace_id INTEGER NOT NULL,
      alias TEXT NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, alias),
      FOREIGN KEY(workspace_id, tag_id) REFERENCES contact_tags(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE company_segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE,
      filter TEXT NOT NULL CHECK(json_valid(filter)),
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, name),
      FOREIGN KEY(workspace_id, author_id) REFERENCES memberships(workspace_id, user_id) ON DELETE CASCADE
    );
  `);
  const create = db.prepare('INSERT INTO contact_tags(workspace_id, name) VALUES (?, ?) RETURNING id');
  const alias = db.prepare('INSERT INTO contact_tag_aliases(workspace_id, alias, tag_id) VALUES (?, ?, ?)');
  const tags = db.prepare(`SELECT DISTINCT p.workspace_id AS workspace, j.value AS name FROM contacts p,
    json_each(p.profile_data, '$.tags') j WHERE j.type = 'text' ORDER BY p.workspace_id, j.value`);
  let known = new Set();
  let current;
  for (const { workspace, name } of tags.iterate()) {
    if (workspace !== current) {
      current = workspace;
      known = new Set();
    }
    const key = tagKey(name);
    if (!key || known.has(key)) continue;
    known.add(key);
    alias.run(workspace, key, create.get(workspace, name.trim()).id);
  }
}

function migrateHelpCenterControls(db) {
  db.exec(`
    ALTER TABLE kb_centers ADD COLUMN indexable INTEGER NOT NULL DEFAULT 1 CHECK(indexable IN (0, 1));
    CREATE TABLE kb_reactions (
      article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
      center_id INTEGER NOT NULL REFERENCES kb_centers(id),
      locale TEXT NOT NULL,
      voter TEXT NOT NULL,
      reaction TEXT NOT NULL CHECK(reaction IN ('positive', 'neutral', 'negative')),
      voted_at TEXT NOT NULL,
      PRIMARY KEY(article_id, center_id, locale, voter)
    );
    INSERT INTO kb_reactions (article_id, center_id, locale, voter, reaction, voted_at)
      SELECT article_id, center_id, locale, voter, CASE positive WHEN 1 THEN 'positive' ELSE 'negative' END, voted_at
      FROM kb_votes;
    DROP TABLE kb_votes;
    ALTER TABLE kb_reactions RENAME TO kb_votes;
  `);
}

function migrateWorkspaces(db, username, name, workspaceName) {
  const legacy = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'conversations'").get();
  if (legacy) db.exec('ALTER TABLE messages RENAME TO legacy_messages; ALTER TABLE conversations RENAME TO legacy_conversations;');
  db.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      password_hash TEXT
    );
    CREATE TABLE workspaces (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE
    );
    CREATE TABLE memberships (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
      PRIMARY KEY (workspace_id, user_id)
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE invitations (
      token_hash TEXT PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      username TEXT NOT NULL COLLATE NOCASE,
      name TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      UNIQUE (workspace_id, username)
    );
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL,
      store TEXT,
      color INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      token_hash TEXT UNIQUE
    );
    CREATE TABLE conversations (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      contact_id INTEGER NOT NULL UNIQUE REFERENCES contacts(id),
      subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'resolved')),
      assignee_id INTEGER,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id, assignee_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id),
      sender TEXT NOT NULL CHECK (sender IN ('customer', 'agent', 'note')),
      author_id INTEGER REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE conversation_reads (
      conversation_id INTEGER NOT NULL REFERENCES conversations(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      through_id INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, user_id)
    );
    CREATE TABLE mentions (
      message_id INTEGER NOT NULL REFERENCES messages(id),
      user_id INTEGER NOT NULL REFERENCES users(id),
      seen INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (message_id, user_id)
    );
    CREATE INDEX workspace_conversations ON conversations(workspace_id, updated_at DESC);
    CREATE INDEX conversation_messages ON messages(conversation_id, id);
    CREATE INDEX user_mentions ON mentions(user_id, seen);
  `);
  db.prepare('INSERT INTO users (id, username, name) VALUES (1, ?, ?)').run(username, name);
  db.prepare('INSERT INTO workspaces (id, name, slug) VALUES (1, ?, ?)').run(workspaceName, workspaceSlug(workspaceName));
  db.exec("INSERT INTO memberships (workspace_id, user_id, role) VALUES (1, 1, 'owner')");
  if (legacy) db.exec(`
    INSERT INTO conversations (id, workspace_id, contact_id, subject, status, assignee_id, updated_at)
      SELECT id, 1, contact_id, subject, status, CASE WHEN assignee = 'owner' THEN 1 END, updated_at
      FROM legacy_conversations;
    INSERT INTO messages (id, conversation_id, sender, author_id, body, created_at)
      SELECT id, conversation_id, sender, CASE WHEN sender = 'agent' THEN 1 END, body, created_at
      FROM legacy_messages;
    INSERT INTO conversation_reads (conversation_id, user_id, through_id)
      SELECT c.id, 1, COALESCE((SELECT MAX(id) FROM messages WHERE conversation_id = c.id), 0)
      FROM legacy_conversations c WHERE c.unread = 0;
    DROP TABLE legacy_messages;
    DROP TABLE legacy_conversations;
  `);
}

function migrateSavedReplies(db, demo) {
  db.exec(`
    CREATE TABLE saved_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      owner_id INTEGER,
      title TEXT NOT NULL COLLATE NOCASE,
      body TEXT NOT NULL,
      FOREIGN KEY (workspace_id, owner_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE UNIQUE INDEX shared_reply_title ON saved_replies(workspace_id, title) WHERE owner_id IS NULL;
    CREATE UNIQUE INDEX personal_reply_title ON saved_replies(workspace_id, owner_id, title) WHERE owner_id IS NOT NULL;
  `);
  if (!demo) return;
  const insert = db.prepare('INSERT INTO saved_replies (workspace_id, title, body) VALUES (1, ?, ?)');
  insert.run('Order status', 'Hi {{first_name}}! I can check on that shipment. Could you send me your order number?');
  insert.run('Custom label artwork', 'Hi {{first_name}}! Please send the label file and the product it’s for. I can take a look and let you know what needs adjusting.');
  insert.run('Shopify connection', 'Hi {{first_name}}! Could you share your Shopify store URL and what you see when you try to connect it? A screenshot of any error message would help.');
  insert.run('Thanks for reaching out', 'Hi {{first_name}}, thanks for reaching out! Is there anything else I can help you with today?');
}

function migrateContactProfiles(db) {
  db.exec(`
    ALTER TABLE contacts ADD COLUMN workspace_id INTEGER REFERENCES workspaces(id);
    ALTER TABLE contacts ADD COLUMN phone TEXT;
    ALTER TABLE contacts ADD COLUMN external_id TEXT;
    ALTER TABLE contacts ADD COLUMN profile_data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(profile_data));
    ALTER TABLE contacts ADD COLUMN updated_at TEXT;
    UPDATE contacts SET workspace_id = COALESCE(
      (SELECT workspace_id FROM conversations WHERE contact_id = contacts.id), 1), updated_at = created_at;
    CREATE UNIQUE INDEX contacts_workspace_id ON contacts(workspace_id, id);
    CREATE UNIQUE INDEX contacts_external_id ON contacts(workspace_id, external_id) WHERE external_id IS NOT NULL;
    CREATE TABLE contact_attributes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      label TEXT NOT NULL COLLATE NOCASE,
      type TEXT NOT NULL CHECK (type IN ('text', 'number', 'date', 'boolean', 'select')),
      options TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(options)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      UNIQUE (workspace_id, id),
      UNIQUE (workspace_id, label)
    );
    CREATE TABLE contact_attribute_values (
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      attribute_id INTEGER NOT NULL,
      value TEXT NOT NULL CHECK (json_valid(value)),
      PRIMARY KEY (contact_id, attribute_id),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id),
      FOREIGN KEY (workspace_id, attribute_id) REFERENCES contact_attributes(workspace_id, id)
    );
    CREATE TABLE contact_notes (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      author_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id),
      FOREIGN KEY (workspace_id, author_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE INDEX contact_notes_by_contact ON contact_notes (contact_id, id);
  `);
}

function migrateContactEvents(db) {
  db.exec(`
    CREATE TABLE event_write_keys (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id),
      token_hash TEXT NOT NULL UNIQUE,
      last_four TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE event_visitors (
      workspace_id INTEGER NOT NULL,
      token_hash TEXT NOT NULL,
      contact_id INTEGER NOT NULL,
      PRIMARY KEY (workspace_id, token_hash),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id)
    );
    CREATE TABLE contact_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      event_name TEXT NOT NULL,
      occurred_at INTEGER NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('browser', 'server')),
      metadata TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata)),
      UNIQUE (workspace_id, contact_id, event_name, occurred_at),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id)
    );
    CREATE INDEX contact_events_history ON contact_events(workspace_id, contact_id, occurred_at DESC, id DESC);
    CREATE INDEX workspace_event_history ON contact_events(workspace_id, occurred_at DESC, id DESC);
    CREATE INDEX workspace_event_names ON contact_events(workspace_id, event_name, occurred_at DESC, id DESC);
    CREATE INDEX contacts_work_email ON contacts(workspace_id, email COLLATE NOCASE);
  `);
}

function migrateContactSegments(db) {
  db.exec(`
    CREATE TABLE contact_segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      author_id INTEGER NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE,
      filter TEXT NOT NULL CHECK (json_valid(filter)),
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE (workspace_id, name),
      FOREIGN KEY (workspace_id, author_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE INDEX workspace_contact_names ON contacts(workspace_id, name COLLATE NOCASE, id);
  `);
}

function migrateReporting(db) {
  db.exec(`
    CREATE TABLE conversation_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      actor_id INTEGER REFERENCES users(id),
      status TEXT NOT NULL CHECK (status IN ('open', 'waiting', 'resolved')),
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX conversation_status_by_thread ON conversation_status_history(conversation_id, occurred_at, id);
    CREATE TABLE conversation_ratings (
      conversation_id INTEGER PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
      feedback TEXT NOT NULL DEFAULT '',
      rated_at TEXT NOT NULL
    );
    CREATE TABLE workspace_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      author_id INTEGER NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE,
      visibility TEXT NOT NULL CHECK (visibility IN ('private', 'workspace')),
      config TEXT NOT NULL CHECK(json_valid(config)),
      revision INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (workspace_id, author_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE INDEX workspace_reports_by_name ON workspace_reports(workspace_id, name COLLATE NOCASE, id);
    CREATE INDEX workspace_conversations_by_contact ON conversations(workspace_id, contact_id);
  `);
}

function migrateKnowledge(db) {
  db.exec(`
    CREATE TABLE kb_centers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      heading TEXT NOT NULL DEFAULT 'How can we help?',
      description TEXT NOT NULL DEFAULT '',
      theme TEXT NOT NULL DEFAULT 'indigo',
      languages TEXT NOT NULL DEFAULT '["en"]' CHECK(json_valid(languages)),
      enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
      chat_link INTEGER NOT NULL DEFAULT 1 CHECK(chat_link IN (0,1)),
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, slug), UNIQUE(workspace_id, id)
    );
    INSERT INTO kb_centers(workspace_id, slug, name) SELECT id, 'support', name || ' Help Center' FROM workspaces;
    CREATE TRIGGER create_workspace_help_center AFTER INSERT ON workspaces BEGIN
      INSERT INTO kb_centers(workspace_id, slug, name) VALUES (new.id, 'support', new.name || ' Help Center');
    END;
    CREATE TABLE kb_groups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      center_id INTEGER,
      parent_id INTEGER,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0,
      translations TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(translations)),
      UNIQUE(workspace_id, id),
      FOREIGN KEY(workspace_id, center_id) REFERENCES kb_centers(workspace_id, id),
      FOREIGN KEY(workspace_id, parent_id) REFERENCES kb_groups(workspace_id, id)
    );
    CREATE INDEX kb_groups_by_parent ON kb_groups(workspace_id, center_id, parent_id, position);
    CREATE TABLE kb_articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      author_id INTEGER NOT NULL REFERENCES users(id),
      editor_id INTEGER NOT NULL REFERENCES users(id),
      folder_id INTEGER,
      kind TEXT NOT NULL CHECK(kind IN ('public', 'internal')),
      primary_locale TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1)),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, id),
      FOREIGN KEY(workspace_id, folder_id) REFERENCES kb_groups(workspace_id, id)
    );
    CREATE INDEX kb_articles_by_workspace ON kb_articles(workspace_id, updated_at DESC, id);
    CREATE TABLE kb_translations (
      article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
      locale TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      published_title TEXT,
      published_description TEXT,
      published_body TEXT,
      published_at TEXT,
      PRIMARY KEY(article_id, locale)
    );
    CREATE TABLE kb_placements (
      workspace_id INTEGER NOT NULL,
      article_id INTEGER NOT NULL,
      center_id INTEGER NOT NULL,
      collection_id INTEGER,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(article_id, center_id),
      FOREIGN KEY(workspace_id, article_id) REFERENCES kb_articles(workspace_id, id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id, center_id) REFERENCES kb_centers(workspace_id, id),
      FOREIGN KEY(workspace_id, collection_id) REFERENCES kb_groups(workspace_id, id)
    );
    CREATE INDEX kb_placements_by_collection ON kb_placements(center_id, collection_id, position);
    CREATE TABLE kb_article_revisions (
      article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      locale TEXT NOT NULL,
      editor_id INTEGER NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      body TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      PRIMARY KEY(article_id, revision)
    );
    CREATE TABLE kb_views (
      article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
      center_id INTEGER NOT NULL REFERENCES kb_centers(id),
      locale TEXT NOT NULL,
      day TEXT NOT NULL,
      views INTEGER NOT NULL,
      PRIMARY KEY(article_id, center_id, locale, day)
    );
    CREATE TABLE kb_votes (
      article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
      center_id INTEGER NOT NULL REFERENCES kb_centers(id),
      locale TEXT NOT NULL,
      voter TEXT NOT NULL,
      positive INTEGER NOT NULL CHECK(positive IN (0,1)),
      voted_at TEXT NOT NULL,
      PRIMARY KEY(article_id, center_id, locale, voter)
    );
    CREATE TABLE kb_searches (
      center_id INTEGER NOT NULL REFERENCES kb_centers(id),
      locale TEXT NOT NULL,
      day TEXT NOT NULL,
      term TEXT NOT NULL,
      searches INTEGER NOT NULL DEFAULT 0,
      misses INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(center_id, locale, day, term)
    );
  `);
}

function migrateCompanies(db) {
  db.exec(`
    CREATE TABLE contact_companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      company_key TEXT NOT NULL,
      name TEXT NOT NULL,
      external_id TEXT,
      plan TEXT,
      website TEXT,
      industry TEXT,
      size INTEGER CHECK(size >= 0),
      monthly_spend REAL CHECK(monthly_spend >= 0),
      web_sessions INTEGER CHECK(web_sessions >= 0),
      signed_up_at TEXT,
      last_seen_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(workspace_id, company_key),
      UNIQUE(workspace_id, external_id)
    );
  `);
}

function migrateArticleImages(db) {
  db.exec(`
    CREATE TABLE kb_images (
      id TEXT PRIMARY KEY,
      article_id INTEGER NOT NULL REFERENCES kb_articles(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      content BLOB NOT NULL CHECK(length(content) <= 2000000)
    );
    CREATE INDEX kb_images_by_article ON kb_images(article_id);
  `);
}

function migrateSequences(db) {
  db.exec(`
    CREATE TABLE messenger_identity_keys (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id),
      token_hash TEXT NOT NULL UNIQUE,
      last_four TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE sequences (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      author_id INTEGER NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE,
      state TEXT NOT NULL DEFAULT 'draft' CHECK(state IN ('draft', 'live', 'paused')),
      trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('event', 'segment')),
      trigger_target TEXT NOT NULL,
      steps TEXT NOT NULL CHECK(json_valid(steps)),
      stop_on_reply INTEGER NOT NULL DEFAULT 0 CHECK(stop_on_reply IN (0, 1)),
      event_cursor INTEGER NOT NULL DEFAULT 0,
      paused_at INTEGER,
      trigger_error TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      UNIQUE(workspace_id, id),
      UNIQUE(workspace_id, name),
      FOREIGN KEY(workspace_id, author_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE TABLE sequence_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL,
      sequence_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      steps TEXT NOT NULL CHECK(json_valid(steps)),
      stop_on_reply INTEGER NOT NULL CHECK(stop_on_reply IN (0, 1)),
      next_step INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      finished_at INTEGER,
      state TEXT NOT NULL DEFAULT 'running' CHECK(state IN ('running', 'completed', 'stopped')),
      UNIQUE(sequence_id, contact_id),
      FOREIGN KEY (workspace_id, sequence_id) REFERENCES sequences(workspace_id, id),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id)
    );
    CREATE INDEX active_sequence_runs ON sequence_runs(state, due_at, id);
    CREATE INDEX sequence_runs_by_contact ON sequence_runs(workspace_id, contact_id, state);
    CREATE TABLE sequence_deliveries (
      run_id INTEGER NOT NULL REFERENCES sequence_runs(id),
      step_index INTEGER NOT NULL,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id),
      PRIMARY KEY(run_id, step_index)
    );
    CREATE INDEX contact_events_for_sequences ON contact_events(workspace_id, event_name, id);
  `);
}

function migrateOutbound(db) {
  db.exec(`
    CREATE TABLE outbound_messages (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      author_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      channel TEXT NOT NULL CHECK(channel IN ('email', 'in-app')),
      segment_id TEXT NOT NULL,
      segment_name TEXT NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL,
      queued_at INTEGER,
      matched INTEGER NOT NULL DEFAULT 0,
      UNIQUE(workspace_id, id),
      FOREIGN KEY(workspace_id, author_id) REFERENCES memberships(workspace_id, user_id)
    );
    CREATE INDEX outbound_messages_by_workspace ON outbound_messages(workspace_id, updated_at DESC, id DESC);
    CREATE UNIQUE INDEX delivery_run_parent ON sequence_runs(workspace_id, id, contact_id);
    CREATE TABLE outbound_deliveries (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      campaign_id INTEGER,
      run_id INTEGER,
      step_index INTEGER,
      channel TEXT NOT NULL CHECK(channel IN ('email', 'in-app')),
      address TEXT,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued', 'sending', 'sent', 'skipped', 'failed')),
      due_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      started_at INTEGER,
      message_id INTEGER UNIQUE REFERENCES messages(id),
      unsubscribe_hash TEXT UNIQUE,
      reason TEXT,
      CHECK((campaign_id IS NOT NULL AND run_id IS NULL AND step_index IS NULL) OR
        (campaign_id IS NULL AND run_id IS NOT NULL AND step_index IS NOT NULL AND step_index >= 0 AND channel = 'email')),
      UNIQUE(campaign_id, contact_id),
      UNIQUE(run_id, step_index),
      FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id),
      FOREIGN KEY(workspace_id, campaign_id) REFERENCES outbound_messages(workspace_id, id),
      FOREIGN KEY(workspace_id, run_id, contact_id) REFERENCES sequence_runs(workspace_id, id, contact_id)
    );
    CREATE INDEX outbound_ready ON outbound_deliveries(channel, state, due_at, id);
    CREATE INDEX outbound_states ON outbound_deliveries(campaign_id, state) WHERE campaign_id IS NOT NULL;
    CREATE INDEX contacts_email_preferences ON contacts(workspace_id, lower(trim(email)));
    CREATE INDEX event_visitor_contacts ON event_visitors(workspace_id, contact_id);
    CREATE TABLE email_suppressions (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      address TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, address)
    );
  `);
}

function migrateEmailInbox(db) {
  db.exec(`
    CREATE TABLE channel_conversations (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      contact_id INTEGER NOT NULL,
      subject TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'resolved')),
      assignee_id INTEGER,
      updated_at TEXT NOT NULL,
      channel TEXT NOT NULL DEFAULT 'chat' CHECK (channel IN ('chat', 'email')),
      UNIQUE(workspace_id, id),
      FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts(workspace_id, id),
      FOREIGN KEY (workspace_id, assignee_id) REFERENCES memberships(workspace_id, user_id)
    );
    INSERT INTO channel_conversations(id, workspace_id, contact_id, subject, status, assignee_id, updated_at)
      SELECT id, workspace_id, contact_id, subject, status, assignee_id, updated_at FROM conversations;
    DROP TABLE conversations;
    ALTER TABLE channel_conversations RENAME TO conversations;
    CREATE INDEX workspace_conversations ON conversations(workspace_id, updated_at DESC);
    CREATE INDEX contact_conversations ON conversations(workspace_id, contact_id, updated_at DESC, id DESC);
    CREATE UNIQUE INDEX contact_chat ON conversations(workspace_id, contact_id) WHERE channel = 'chat';

    CREATE TABLE email_threads (
      conversation_id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL,
      address TEXT NOT NULL,
      mailbox TEXT NOT NULL,
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id)
    );
    CREATE INDEX email_threads_by_sender ON email_threads(workspace_id, lower(address), conversation_id);
    CREATE TABLE email_items (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id),
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      address TEXT NOT NULL,
      wire_id TEXT,
      provider_id TEXT,
      ingest_key TEXT,
      send_key TEXT,
      references_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(references_json)),
      state TEXT CHECK(state IS NULL OR state IN ('queued', 'sending', 'sent', 'failed')),
      due_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      issue TEXT,
      UNIQUE(workspace_id, ingest_key),
      UNIQUE(workspace_id, send_key)
    );
    CREATE INDEX email_thread_wire ON email_items(workspace_id, lower(address), wire_id);
    CREATE INDEX email_thread_provider ON email_items(workspace_id, lower(address), provider_id);
    CREATE INDEX email_reply_queue ON email_items(due_at, message_id) WHERE state = 'queued';
    CREATE TABLE email_attachments (
      id INTEGER PRIMARY KEY,
      message_id INTEGER NOT NULL REFERENCES email_items(message_id),
      name TEXT NOT NULL,
      content BLOB NOT NULL
    );
    CREATE INDEX email_attachments_by_message ON email_attachments(message_id);
    ALTER TABLE outbound_deliveries ADD COLUMN smtp_message_id TEXT;
    ALTER TABLE outbound_deliveries ADD COLUMN smtp_provider_id TEXT;
    ALTER TABLE outbound_deliveries ADD COLUMN sent_at INTEGER;
    CREATE INDEX outbound_smtp_wire ON outbound_deliveries(workspace_id, lower(address), smtp_message_id) WHERE channel = 'email';
    CREATE INDEX outbound_smtp_provider ON outbound_deliveries(workspace_id, lower(address), smtp_provider_id) WHERE channel = 'email';
    CREATE TABLE mailbox_cursors (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id),
      mailbox_key TEXT NOT NULL,
      uid_validity TEXT NOT NULL,
      uid INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, mailbox_key)
    );
  `);
}

function migrateInboxPerformance(db) {
  db.exec(`CREATE INDEX IF NOT EXISTS conversations_workspace_status_updated
    ON conversations(workspace_id, status, updated_at DESC, id DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS conversations_workspace_assignee_status
    ON conversations(workspace_id, assignee_id, status, updated_at DESC, id DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS messages_conversation_sender_id
    ON messages(conversation_id, sender, id DESC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS conversation_followers_by_user
    ON conversation_followers(workspace_id, user_id, conversation_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS contacts_workspace_phone_digits
    ON contacts(workspace_id, replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(phone, ' ', ''), char(9), ''), char(10), ''), char(13), ''), char(160), ''), char(8239), ''), '-', ''), '(', ''), ')', ''), '+', ''), '.', ''))
    WHERE archived_at IS NULL AND phone IS NOT NULL`);
}
