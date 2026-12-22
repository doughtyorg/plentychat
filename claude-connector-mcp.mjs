import { randomBytes, randomUUID } from 'node:crypto';
import { accountEmail } from './accounts.mjs';
import { publicAgent } from './ai-agents.mjs';
import { createIntercomClient } from './intercom-client.mjs';
import { filterInOrder, mapInOrder } from './in-order.mjs';
import {
  buildWebsiteGuide,
  buildEcommerceGuide,
  buildIosGuide,
  buildIntercomCutoverGuide,
} from './claude-connector-guides.mjs';
import { setupSteps } from './workspace-setup.mjs';
import { replyTextLimit } from './public/reply-limits.js';

const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const MAX_SESSIONS = 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_BATCH_SIZE = 20;
const MAX_TEXT_KNOWLEDGE_PER_CALL = 20;
const MAX_QA_ENTRIES_PER_CALL = 50;
const MAX_INVITES_PER_CALL = 25;

function serverInstructions(serviceName) {
  return [
    `You are connected to ${serviceName} via the official ${serviceName} Claude Connector.`,
    'You can perform three end-to-end workflows for workspace owners:',
    '1. New Customer Channel Setup (no prior chat): Create or select a workspace and fully configure live chat, Help Center, branding, keys, and tailored production install code for a Website (HTML/Next.js/React/Vue/Webflow/WordPress/Squarespace/Framer), Ecommerce Store (Shopify/WooCommerce/BigCommerce/custom with order attributes, Order custom object, saved replies, shipping/returns articles, and Local Orders), or iOS App (published Mobile Onboarding carousel, Native Push test .apns payload, and SwiftUI/UIKit integration code).',
    '2. Full Getting Started Setup: Inspect get_getting_started_status and complete all 9 steps (company-name, messenger-look, messenger-install, ai-agent, email, teammates, office-hours, help-article, first-reply) either in one pass via run_getting_started_setup or step-by-step.',
    '3. Full Intercom Migration: Probe Intercom with intercom_probe (token is memory-only and never stored), invite any unmatched teammates first by email, run resumable idempotent API imports via intercom_start_api_import, poll intercom_get_import_status, import Workflows/Series/Outbound/Macros CSV via intercom_import_bundle, configure routing/SLAs/email/office hours, verify parity with intercom_migration_audit, and generate a cutover guide via generate_intercom_cutover_guide.',
    'Never log or repeat raw secrets (Intercom tokens, newly generated API keys, invite tokens) beyond presenting them once to the owner.',
  ].join('\n');
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function requirePlainObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(400, `Each ${label} entry must be an object.`);
  }
  return value;
}

function positiveInt(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    fail(400, `Enter a valid ${label}.`);
  }
  return value;
}

function clamp(text, max) {
  const s = String(text ?? '').trim();
  return s.length <= max ? s : s.slice(0, max - 1).trimEnd() + '…';
}

function normalizeOriginInput(raw, label = 'storefront origin') {
  if (raw === undefined || raw === null || raw === '') return '';
  if (typeof raw !== 'string') fail(400, `Enter a valid ${label}.`);
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const parsed = URL.parse(trimmed);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    fail(400, `Enter a valid HTTP(S) ${label}.`);
  }
  return parsed.origin;
}

function okResult(summary, data) {
  return {
    content: [
      {
        type: 'text',
        text: `${summary}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\``,
      },
    ],
    structuredContent: data,
  };
}

function errResult(message) {
  return {
    isError: true,
    content: [{ type: 'text', text: message }],
  };
}

function credentialKeyOf(auth) {
  return auth.kind === 'oauth' ? `g:${auth.grantId}` : `t:${auth.tokenId}`;
}

function emailSetupInstructions(serviceName, address, destination, testSubject) {
  return {
    supportAddress: address,
    forwardingAddress: destination,
    testSubject,
    providers: {
      gmailOrGoogleWorkspace: [
        `In Gmail / Google Workspace for ${address}, open Settings → Forwarding and POP/IMAP → Add a forwarding address.`,
        `Enter ${destination}. ${serviceName} captures Gmail’s verification code automatically — call configure_support_email (action: "status") to read it.`,
        `Once forwarding is enabled, send an email to ${address} with exact subject: "${testSubject}" to mark email verified.`,
      ],
      microsoft365OrOutlook: [
        `In Exchange Admin Center or Outlook Web for ${address}, set up automatic forwarding / redirect rule to ${destination} (preserving original sender headers).`,
        `Send a test email to ${address} with exact subject: "${testSubject}".`,
      ],
      otherProviders: [
        `Create an automatic forwarding rule from ${address} to ${destination} that preserves the original From and To headers.`,
        `Send a test email to ${address} with exact subject: "${testSubject}".`,
      ],
    },
  };
}

const ECOMMERCE_DEFAULTS = {
  attributes: [
    { label: 'Order Count', type: 'number', options: [] },
    { label: 'Lifetime Value', type: 'number', options: [] },
    { label: 'Latest Order Status', type: 'select', options: ['Pending', 'Processing', 'Shipped', 'Delivered', 'Returned'] },
  ],
  customObject: {
    name: 'Order',
    fields: [
      { key: 'order_number', label: 'Order number', kind: 'text', required: true },
      { key: 'status', label: 'Fulfillment status', kind: 'text', required: true },
      { key: 'tracking_url', label: 'Tracking URL', kind: 'text', required: false },
      { key: 'total', label: 'Order total', kind: 'number', required: false },
    ],
  },
  savedReplies: [
    {
      title: 'Track my order',
      body: 'Hi {{first_name}}! I’d be happy to check on your order right away. Could you share your order number and the email used at checkout?',
    },
    {
      title: 'Return or exchange request',
      body: 'Hi {{first_name}}! We can help you start a return or exchange. Please reply with your order number and which item(s) you’d like to return or swap.',
    },
    {
      title: 'Damaged or missing item',
      body: 'Hi {{first_name}}, I’m sorry about that! Please share your order number and a quick photo of what arrived so we can send a replacement right away.',
    },
  ],
  articles: [
    {
      title: 'How to track your order',
      description: 'Find your shipping confirmation email and follow live carrier tracking updates.',
      body: 'Once your order ships, we email a tracking link to the address used at checkout.\n\n1. Check your inbox (and spam folder) for your shipping confirmation email.\n2. Click the tracking link to view live carrier updates.\n3. If tracking hasn’t updated after 48 hours, reply to us in chat with your order number and we’ll check right away.',
    },
    {
      title: 'Returns, exchanges, and refunds',
      description: 'How to request a return, exchange an item, or check your refund timeline.',
      body: 'Need to return or exchange an item? Message us in chat with your order number and the item you’d like to return or exchange.\n\n- Most unused items can be returned or exchanged within 30 days of delivery.\n- Damaged or incorrect items are replaced at no cost.\n- Approved refunds return to your original payment method within 5–7 business days.',
    },
  ],
};

function defaultIosOnboardingPages(companyName) {
  return [
    {
      title: clamp(`Welcome to ${companyName}`, 80),
      body: 'Get quick answers from our Help Center or message our team right from the app.',
    },
    {
      title: 'Stay in the loop',
      body: 'Turn on notifications so you know the moment our support team replies to your message.',
    },
  ];
}

function buildToolDefinitions(serviceName) {
  const wsParam = {
    workspaceId: { type: 'integer', description: `Optional ${serviceName} workspace ID. Defaults to the authorized workspace.` },
    workspaceSlug: { type: 'string', description: `Optional ${serviceName} workspace slug (alternative to workspaceId).` },
  };
  return [
    {
      name: 'list_workspaces',
      description: `List all ${serviceName} workspaces you own and can access with this connection, including slug, environment (live/developer), Getting Started progress, and detected installed websites.`,
      annotations: { title: 'List workspaces', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'create_workspace',
      description: `Create a brand-new ${serviceName} workspace for a new customer (live or developer sandbox). Requires a grant authorized for creating/managing owned workspaces.`,
      annotations: { title: 'Create workspace', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', description: 'Company or workspace name (up to 70 characters).' },
          environment: { type: 'string', enum: ['live', 'developer'], default: 'live', description: 'Use "live" for real customers or "developer" for an isolated sandbox.' },
          select: { type: 'boolean', default: true, description: 'Make this new workspace the active workspace for subsequent tool calls in this session.' },
        },
      },
    },
    {
      name: 'get_workspace_overview',
      description: 'Inspect the complete configuration of a workspace: company name, plan (Free/Pro), email status, Getting Started progress, Messenger Home, Brands, Languages, Launcher visibility, Office hours, Teammates, Team inboxes, Routing, Help Centers, Articles, Saved replies, AI Agent, Mobile iOS onboarding, Integration keys, and detected live sites.',
      annotations: { title: 'Get workspace overview', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: { ...wsParam } },
    },
    {
      name: 'setup_customer_channel',
      description: 'One-shot onboarding for a new customer with no prior chat onto a website, ecommerce store (Shopify, WooCommerce, BigCommerce, custom), or native iOS app (SwiftUI/UIKit). Configures workspace name, Messenger appearance & brand, languages, launcher visibility, signed-in identity keys, ecommerce starter pack (attributes, Order custom object, Local Orders, saved replies, shipping/returns articles), iOS mobile onboarding carousel & push test payload, office hours, and support email forwarding, then returns tailored production-ready install code.',
      annotations: { title: 'Set up customer channel', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        required: ['channel'],
        properties: {
          ...wsParam,
          channel: { type: 'string', enum: ['website', 'ecommerce', 'ios'], description: 'Target customer surface.' },
          platform: {
            type: 'string',
            description: 'Platform/framework: html, nextjs, react, vue, wordpress, webflow, squarespace, framer (website); shopify, woocommerce, bigcommerce, custom-store (ecommerce); swiftui, uikit (ios).',
          },
          companyName: { type: 'string', description: 'Customer company or store name (sets Step 1 company-name).' },
          storefrontOrigin: { type: 'string', description: 'Public website or store origin, e.g. "https://shop.acme.com" (binds Messenger brand to this origin).' },
          brandColor: { type: 'string', description: 'Primary brand action color as 6-digit hex, e.g. "#1f5eff".' },
          theme: { type: 'string', enum: ['system', 'light', 'dark'], default: 'system' },
          launcherSide: { type: 'string', enum: ['right', 'left'], default: 'right' },
          welcomeHeading: { type: 'string', description: 'Friendly Messenger Home welcome heading (up to 90 characters).' },
          languages: { type: 'array', items: { type: 'string', enum: ['en', 'es', 'fr'] }, description: 'Enabled Messenger languages.' },
          signedInIdentity: { type: 'boolean', default: false, description: 'If true, generates Event & Messenger identity keys (if not already present) and includes signed-in boot code.' },
          supportEmail: { type: 'string', description: 'Optional existing support email (e.g. support@acme.com) to start email forwarding setup.' },
          officeHours: {
            type: 'object',
            description: 'Optional workspace office hours.',
            properties: {
              timezone: { type: 'string', description: 'IANA timezone, e.g. America/Los_Angeles or UTC.' },
              expectedMinutes: { type: 'integer', description: 'Expected reply minutes (1-10080).' },
              days: { type: 'array', description: '7-element array [Sun..Sat] where each item is null or ["HH:MM","HH:MM"].' },
              outOfOfficeMessage: { type: 'string' },
            },
          },
          ecommerceStarterPack: { type: 'boolean', default: true, description: 'For ecommerce channel: enable Local Orders replacements, add ecommerce contact attributes, Order custom object, saved replies, and shipping/returns help articles.' },
          iosBundleId: { type: 'string', description: 'For iOS channel: app bundle identifier for simulator push testing (e.g. com.acme.app).' },
          iosOnboardingPages: {
            type: 'array',
            description: 'For iOS channel: 2-6 mobile onboarding carousel screens ({ title, body }). Defaults to company-tailored welcome screens.',
            items: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } },
          },
          iosRequestNotifications: { type: 'boolean', default: true, description: 'For iOS channel: prompt for iOS push notification permission on the final onboarding screen.' },
          publishStarterHelpArticle: { type: 'boolean', default: true, description: 'If the workspace has no published public Help Center article yet, publish starter help article(s).' },
        },
      },
    },
    {
      name: 'get_channel_install_guide',
      description: 'Generate workspace-specific installation snippets, CSP rules, signed-in customer boot code, and verification checklist for a website, ecommerce store, or iOS app without mutating workspace settings.',
      annotations: { title: 'Get channel install guide', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        required: ['channel'],
        properties: {
          ...wsParam,
          channel: { type: 'string', enum: ['website', 'ecommerce', 'ios'] },
          platform: { type: 'string', description: 'html, nextjs, react, vue, wordpress, webflow, squarespace, framer, shopify, woocommerce, bigcommerce, custom-store, swiftui, uikit.' },
          storefrontOrigin: { type: 'string' },
          helpCenterSlug: { type: 'string' },
          signedInIdentity: { type: 'boolean', default: false },
          iosBundleId: { type: 'string' },
        },
      },
    },
    {
      name: 'verify_channel_installation',
      description: `Check whether ${serviceName} has detected live Messenger traffic from the customer website/store, verify WIDGET_ALLOWED_ORIGINS compatibility, and verify iOS onboarding/Help Center readiness.`,
      annotations: { title: 'Verify channel installation', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          expectedOrigin: { type: 'string', description: 'Optional expected website/store origin (e.g. https://shop.acme.com) to check against detected sites and WIDGET_ALLOWED_ORIGINS.' },
        },
      },
    },
    {
      name: 'configure_mobile_ios',
      description: 'Configure and optionally publish the native iOS Mobile Onboarding carousel (2-6 screens + notification permission) and configure the Native Push Test APNs simulator payload.',
      annotations: { title: 'Configure iOS onboarding & push', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          onboardingPages: {
            type: 'array',
            items: { type: 'object', required: ['title', 'body'], properties: { title: { type: 'string' }, body: { type: 'string' } } },
            description: '2 to 6 onboarding carousel pages.',
          },
          permission: { type: 'string', enum: ['none', 'notifications'], default: 'notifications' },
          publish: { type: 'boolean', default: true, description: 'Publish carousel live immediately for /api/widget/mobile-onboarding.' },
          pushTest: {
            type: 'object',
            description: 'Optional native APNs test notification payload configuration.',
            properties: {
              title: { type: 'string' },
              body: { type: 'string' },
              destination: { type: 'string', enum: ['help', 'onboarding'] },
            },
          },
        },
      },
    },
    {
      name: 'manage_integration_keys',
      description: 'Inspect status or generate/rotate workspace Event Tracking Key (evt_...), Messenger Identity Key (msg_...), or Articles API Key (art_...). Newly generated keys are returned once; rotating invalidates the previous key.',
      annotations: { title: 'Manage integration keys', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          action: { type: 'string', enum: ['status', 'create', 'rotate'], default: 'status' },
          keyType: { type: 'string', enum: ['event', 'messenger', 'articles', 'all'], default: 'all' },
          articlesScope: { type: 'string', enum: ['read', 'write'], default: 'write', description: 'Scope when creating/rotating Articles API key.' },
        },
      },
    },
    {
      name: 'get_getting_started_status',
      description: `Get live status of all 9 ${serviceName} Getting Started steps (company-name, messenger-look, messenger-install, ai-agent, email, teammates, office-hours, help-article, first-reply) with completion count, Pro plan status, and next recommended action.`,
      annotations: { title: 'Get Getting Started status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: { ...wsParam } },
    },
    {
      name: 'run_getting_started_setup',
      description: 'Execute multiple or all 9 Getting Started steps in a single structured call: company name, Messenger appearance/brand, AI agent training & activation, email forwarding setup, teammate email invites (or solo mode), office hours, starter Help Center article, and optional test conversation + reply.',
      annotations: { title: 'Run Getting Started setup', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          companyName: { type: 'string', description: 'Step 1: Company name.' },
          messenger: {
            type: 'object',
            description: 'Step 2: Messenger Home & optional brand.',
            properties: {
              welcomeHeading: { type: 'string' },
              cards: { type: 'array', items: { type: 'string', enum: ['help', 'chat', 'messages', 'tickets', 'survey', 'checklist', 'news'] } },
              brandColor: { type: 'string' },
              theme: { type: 'string', enum: ['system', 'light', 'dark'] },
              launcherSide: { type: 'string', enum: ['right', 'left'] },
              storefrontOrigin: { type: 'string' },
            },
          },
          markMessengerInstalled: { type: 'boolean', description: 'Step 3: Mark messenger-install done manually if already pasted.' },
          aiAgent: {
            type: 'object',
            description: 'Step 4: Train and optionally activate the AI Agent (live status requires Pro plan).',
            properties: {
              name: { type: 'string' },
              status: { type: 'string', enum: ['draft', 'live', 'paused'] },
              generalInstructions: { type: 'string' },
              guardrails: { type: 'string' },
              welcomeMessage: { type: 'string' },
              fallbackMessage: { type: 'string' },
              starterQuestions: { type: 'array', items: { type: 'string' } },
              includeHelpCenter: { type: 'boolean' },
              syncHelpCenter: { type: 'boolean', default: true },
              textKnowledge: {
                type: 'array',
                items: { type: 'object', required: ['title', 'text'], properties: { title: { type: 'string' }, text: { type: 'string' }, content: { type: 'string' } } },
              },
              qaEntries: {
                type: 'array',
                items: { type: 'object', required: ['question', 'answer'], properties: { question: { type: 'string' }, answer: { type: 'string' } } },
              },
            },
          },
          supportEmail: { type: 'string', description: 'Step 5: Existing support email address to start forwarding setup.' },
          teammates: {
            type: 'array',
            description: 'Step 6: Teammates to invite by email ({ name, email, role?, seat? }).',
            items: {
              type: 'object',
              required: ['name', 'email'],
              properties: {
                name: { type: 'string' },
                email: { type: 'string', description: 'Teammate email address.' },
                role: { type: 'string', enum: ['member', 'owner'], default: 'member' },
                seat: { type: 'string', enum: ['full', 'limited'], default: 'full' },
              },
            },
          },
          soloTeam: { type: 'boolean', description: 'Step 6: Mark teammates step done as "I work alone".' },
          officeHours: {
            type: 'object',
            description: 'Step 7: Workspace office hours ({ timezone, expectedMinutes, days, outOfOfficeMessage? }).',
            properties: {
              timezone: { type: 'string' },
              expectedMinutes: { type: 'integer' },
              days: { type: 'array' },
              outOfOfficeMessage: { type: 'string' },
            },
          },
          helpArticle: {
            type: 'object',
            description: 'Step 8: First public Help Center article to publish.',
            properties: {
              title: { type: 'string' },
              description: { type: 'string' },
              body: { type: 'string' },
              collectionName: { type: 'string' },
              publish: { type: 'boolean', default: true },
            },
          },
          runTestConversation: { type: 'boolean', default: false, description: 'Step 9: Send a test chat conversation and teammate reply automatically to verify Inbox & check off first-reply.' },
          resolveTestConversation: { type: 'boolean', default: true, description: 'When runTestConversation is true, resolve the test thread after replying so the inbox stays clean.' },
        },
      },
    },
    {
      name: 'set_company_name',
      description: 'Getting Started Step 1 (company-name): Set or rename the workspace company name, updating its default Help Center name and workspace email address.',
      annotations: { title: 'Set company name', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        required: ['name'],
        properties: {
          ...wsParam,
          name: { type: 'string', description: 'Company name (1-70 characters).' },
        },
      },
    },
    {
      name: 'configure_messenger_appearance',
      description: 'Getting Started Step 2 (messenger-look): Configure Messenger Home (welcome heading, cards, spaces, landing tab), Messenger Brand (colors, theme, launcher side, storefront origin, Help Center), Languages (en/es/fr), Launcher Visibility, and Help-search-first policy.',
      annotations: { title: 'Configure Messenger appearance', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          welcomeHeading: { type: 'string', description: 'Welcome heading for Messenger Home (up to 90 chars).' },
          customerWelcomeHeading: { type: 'string', description: 'Optional separate heading for signed-in customers.' },
          homeEnabled: { type: 'boolean', default: true },
          cards: { type: 'array', items: { type: 'string', enum: ['help', 'chat', 'messages', 'tickets', 'survey', 'checklist', 'news'] } },
          spaces: { type: 'array', items: { type: 'string', enum: ['home', 'messages', 'tickets', 'help', 'survey', 'checklist', 'news'] } },
          landing: { type: 'string', enum: ['home', 'chat'] },
          brand: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              origin: { type: 'string', description: 'Storefront origin (e.g. https://shop.acme.com) or empty string for workspace default brand.' },
              theme: { type: 'string', enum: ['system', 'light', 'dark'] },
              side: { type: 'string', enum: ['right', 'left'] },
              horizontal: { type: 'integer' },
              vertical: { type: 'integer' },
              actionColor: { type: 'string', description: '6-digit hex color for light mode primary action.' },
              darkActionColor: { type: 'string', description: 'Optional 6-digit hex color for dark mode primary action.' },
              helpCenter: { type: 'string', description: 'Published Help Center slug.' },
            },
          },
          languages: {
            type: 'object',
            properties: {
              locales: { type: 'array', items: { type: 'string', enum: ['en', 'es', 'fr'] } },
              defaultLocale: { type: 'string', enum: ['en', 'es', 'fr'] },
              welcome: { type: 'object', description: 'Per-locale welcome headings, e.g. { "en": "Hi!", "es": "¡Hola!" }.' },
            },
          },
          launcherVisibility: {
            type: 'object',
            properties: {
              visitors: { type: 'boolean' },
              users: { type: 'boolean' },
              match: { type: 'string', enum: ['all', 'any'] },
              conditions: { type: 'array', items: { type: 'object' } },
            },
          },
          requireVisitorSearch: { type: 'boolean', description: 'Require visitors to search Help before starting a chat.' },
        },
      },
    },
    {
      name: 'configure_ai_agent',
      description: 'Getting Started Step 4 (ai-agent): Configure and train the workspace AI Agent: name, general instructions, guardrails, welcome message, starter questions, fallback message, handoff team, Help Center sync, Q&A or text knowledge sources, and draft/live/paused status (live requires Pro plan).',
      annotations: { title: 'Configure AI Agent', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          name: { type: 'string' },
          status: { type: 'string', enum: ['draft', 'live', 'paused'] },
          generalInstructions: { type: 'string' },
          guardrails: { type: 'string' },
          welcomeMessage: { type: 'string' },
          fallbackMessage: { type: 'string' },
          starterQuestions: { type: 'array', items: { type: 'string' } },
          handoffEnabled: { type: 'boolean' },
          handoffTeamId: { type: ['integer', 'null'] },
          includeHelpCenter: { type: 'boolean' },
          syncHelpCenter: { type: 'boolean', default: false, description: 'Immediately sync published Help Center articles into AI sources.' },
          textKnowledge: {
            type: 'array',
            description: 'Optional plain-text knowledge snippets to add ({ title, text }).',
            items: { type: 'object', required: ['title', 'text'], properties: { title: { type: 'string' }, text: { type: 'string' }, content: { type: 'string' } } },
          },
          qaEntries: {
            type: 'array',
            description: 'Optional Q&A entries to add ({ question, answer }).',
            items: { type: 'object', required: ['question', 'answer'], properties: { question: { type: 'string' }, answer: { type: 'string' } } },
          },
        },
      },
    },
    {
      name: 'configure_support_email',
      description: 'Getting Started Step 5 (email): Check email status, start or disconnect support email forwarding (returning forwarding address, test subject, provider/Gmail verification codes, and provider instructions), set email signature, and configure Messenger unread email fallback delay.',
      annotations: { title: 'Configure support email', readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          action: { type: 'string', enum: ['status', 'setup_forwarding', 'disconnect_forwarding', 'update_settings'], default: 'status' },
          supportAddress: { type: 'string', description: 'Support email address (e.g. support@acme.com) for setup_forwarding.' },
          destination: { type: 'string', description: 'Forwarding destination address required for disconnect_forwarding.' },
          signature: {
            type: 'object',
            description: 'Optional email signature configuration (use with action: "update_settings" or "setup_forwarding").',
            properties: {
              address: { type: 'string', default: '', description: 'Specific workspace email address or empty string for default signature.' },
              brand: { type: 'string' },
              body: { type: 'string' },
            },
          },
          messengerFallbackMinutes: { type: 'integer', description: 'Minutes (0-120; 0 disables) before unread Messenger replies fall back to email.' },
        },
      },
    },
    {
      name: 'invite_teammates',
      description: 'Getting Started Step 6 (teammates): List existing teammates and generate one-time 7-day email invitation links for new teammates.',
      annotations: { title: 'Invite teammates', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          invites: {
            type: 'array',
            description: 'Teammates to invite by email (up to 25 per call). Leave empty to list existing teammates.',
            items: {
              type: 'object',
              required: ['name', 'email'],
              properties: {
                name: { type: 'string', description: 'Teammate display name (up to 80 chars).' },
                email: { type: 'string', description: 'Teammate email address.' },
                role: { type: 'string', enum: ['member', 'owner'], default: 'member' },
                seat: { type: 'string', enum: ['full', 'limited'], default: 'full' },
              },
            },
          },
        },
      },
    },
    {
      name: 'configure_office_hours',
      description: 'Getting Started Step 7 (office-hours): Set or clear workspace (or team-specific) office hours, timezone, weekly open ranges, expected reply time, and out-of-office message.',
      annotations: { title: 'Configure office hours', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          teamId: { type: 'integer', default: 0, description: '0 for workspace schedule, or a team inbox ID.' },
          clear: { type: 'boolean', default: false, description: 'Set true to clear custom schedule.' },
          timezone: { type: 'string', description: 'IANA timezone, e.g. America/New_York, Europe/London, UTC.' },
          expectedMinutes: { type: 'integer', default: 60, description: 'Expected reply estimate in minutes (1-10080).' },
          days: {
            type: 'array',
            description: '7 entries [Sun, Mon, Tue, Wed, Thu, Fri, Sat], each null (closed) or ["09:00", "17:00"]. Defaults to Mon-Fri 09:00-17:00 when omitted.',
          },
          outOfOfficeMessage: { type: 'string', description: 'Optional away message shown outside office hours (up to 600 chars).' },
        },
      },
    },
    {
      name: 'save_help_article',
      description: 'Getting Started Step 8 (help-article) & Knowledge management: List Help Centers/collections/articles, create collections, create/update/publish public or internal Help Center articles, or bulk-publish draft articles (such as reviewed Intercom imports).',
      annotations: { title: 'Manage Help Center & articles', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          action: { type: 'string', enum: ['list', 'create_collection', 'save', 'publish', 'publish_drafts'], default: 'publish' },
          articleId: { type: 'integer', description: 'Existing article ID when editing or publishing an existing article.' },
          articleIds: { type: 'array', items: { type: 'integer' }, description: 'For publish_drafts: specific article IDs to publish (omit to publish all unpublished public drafts).' },
          kind: { type: 'string', enum: ['public', 'internal'], default: 'public' },
          locale: { type: 'string', default: 'en' },
          title: { type: 'string', description: 'Article or collection title.' },
          description: { type: 'string', description: 'Short summary (up to 500 chars for articles, 360 for collections).' },
          body: { type: 'string', description: 'Article body (plain text, Markdown, or sanitized HTML).' },
          centerId: { type: 'integer', description: 'Help Center ID (defaults to primary Help Center).' },
          collectionId: { type: 'integer', description: 'Optional existing collection ID.' },
          collectionName: { type: 'string', description: 'Optional collection name (reuses existing collection or creates it).' },
          tags: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    {
      name: 'run_test_conversation',
      description: 'Getting Started Step 9 (first-reply): Create a test Messenger customer conversation and send an agent reply from the workspace owner so Getting Started detects a working end-to-end chat flow.',
      annotations: { title: 'Run test conversation', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          customerName: { type: 'string', default: 'Test Customer' },
          customerEmail: { type: 'string', default: 'test-customer@example.test' },
          customerMessage: { type: 'string', default: `Hi! Testing our new ${serviceName} Messenger setup.` },
          agentReply: { type: 'string', default: `Hi there! Your ${serviceName} live chat is connected and ready for customers.` },
          resolve: { type: 'boolean', default: true, description: 'Mark the test conversation resolved after replying so the inbox stays clean.' },
        },
      },
    },
    {
      name: 'update_getting_started_step',
      description: 'Manually mark a Getting Started step as done, skipped, or clear its manual override, or hide/unhide the Getting Started guide.',
      annotations: { title: 'Update Getting Started step', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          step: { type: 'string', enum: setupSteps, description: 'Step identifier to update.' },
          choice: { type: ['string', 'null'], enum: ['done', 'skipped', null], description: '"done", "skipped", or null to clear manual state.' },
          hidden: { type: 'boolean', description: 'Hide or show the Setup guide in Desk sidebar.' },
        },
      },
    },
    {
      name: 'configure_team_and_routing',
      description: 'Create or update Team Inboxes, configure default chat/email routing and round-robin/balanced assignment policies, and create or update SLA policies.',
      annotations: { title: 'Configure teams, routing & SLAs', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          teams: {
            type: 'array',
            description: 'Team inboxes to create or update ({ id?, name, memberIds? }).',
            items: {
              type: 'object',
              required: ['name'],
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                memberIds: { type: 'array', items: { type: 'integer' } },
              },
            },
          },
          routingDefaults: {
            type: 'object',
            description: 'Default team IDs and wrap-up seconds for chat and email (omitted fields keep their current value).',
            properties: {
              chatTeamId: { type: ['integer', 'null'] },
              emailTeamId: { type: ['integer', 'null'] },
              chatWrapSeconds: { type: 'integer' },
              emailWrapSeconds: { type: 'integer' },
            },
          },
          teamPolicies: {
            type: 'array',
            description: 'Per-team routing algorithms.',
            items: {
              type: 'object',
              required: ['teamId', 'algorithm'],
              properties: {
                teamId: { type: 'integer' },
                algorithm: { type: 'string', enum: ['manual', 'round_robin', 'balanced'] },
                reassignAway: { type: 'boolean', default: false },
                requiredSkill: { type: 'string', default: '' },
                showQueuePosition: { type: 'boolean', default: false },
              },
            },
          },
          slaPolicies: {
            type: 'array',
            description: 'SLA policies to create or update.',
            items: {
              type: 'object',
              required: ['name', 'first', 'next'],
              properties: {
                id: { type: 'integer' },
                name: { type: 'string' },
                first: { type: 'integer', description: 'First reply target in minutes.' },
                next: { type: 'integer', description: 'Next reply target in minutes.' },
                close: { type: ['integer', 'null'], default: null, description: 'Close target in minutes, or null.' },
                officeHours: { type: 'boolean', default: true },
                pauseWaiting: { type: 'boolean', default: true },
                pauseSnoozed: { type: 'boolean', default: true },
              },
            },
          },
        },
      },
    },
    {
      name: 'manage_saved_replies',
      description: 'List or create shared/personal saved replies (canned responses / Intercom macros) in the workspace.',
      annotations: { title: 'Manage saved replies', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          replies: {
            type: 'array',
            description: 'Saved replies to create. Omit to list existing saved replies.',
            items: {
              type: 'object',
              required: ['title', 'body'],
              properties: {
                title: { type: 'string' },
                body: { type: 'string' },
                visibility: { type: 'string', enum: ['shared', 'personal'], default: 'shared' },
              },
            },
          },
        },
      },
    },
    {
      name: 'intercom_probe',
      description: `Test an Intercom Access Token (kept strictly in memory, never saved) against US, EU, or AU Intercom REST API. Previews exact counts of all migratable resources, checks token scopes, and compares Intercom teammates against existing ${serviceName} teammates so missing teammates can be invited before importing.`,
      annotations: { title: 'Probe Intercom workspace', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        required: ['token'],
        properties: {
          ...wsParam,
          token: { type: 'string', description: 'Intercom Access Token from Intercom Developer Hub (memory-only, never stored).' },
          region: { type: 'string', enum: ['us', 'eu', 'au'], default: 'us', description: 'Intercom hosting region.' },
        },
      },
    },
    {
      name: 'intercom_start_api_import',
      description: 'Start an idempotent, resumable Intercom REST API migration job (teams, teammate avatars, tags, custom attributes, companies, contacts, notes, events, segments, conversations + local image attachments + CSAT, Help Centers, collections, multilingual public & internal articles + mirrored images + 301 URL redirects, macros, ticket types, tickets, and Series/Outbound skeletons). Safe to re-run for delta syncs without duplicates.',
      annotations: { title: 'Start Intercom API import', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      inputSchema: {
        type: 'object',
        required: ['token'],
        properties: {
          ...wsParam,
          token: { type: 'string', description: 'Intercom Access Token (memory-only, never stored).' },
          region: { type: 'string', enum: ['us', 'eu', 'au'], default: 'us' },
          selected: {
            type: 'object',
            description: 'Optional resource toggles.',
            properties: {
              teammateAvatars: { type: 'boolean' },
              teams: { type: 'boolean' },
              tags: { type: 'boolean' },
              attributes: { type: 'boolean' },
              companies: { type: 'boolean' },
              contacts: { type: 'boolean' },
              contactNotes: { type: 'boolean' },
              contactEvents: { type: 'boolean' },
              conversations: { type: 'boolean' },
              knowledgeBase: { type: 'boolean' },
              internalArticles: { type: 'boolean' },
              macros: { type: 'boolean' },
              sequences: { type: 'boolean' },
              outbound: { type: 'boolean' },
              workflows: { type: 'boolean' },
              tickets: { type: 'boolean' },
            },
          },
          options: {
            type: 'object',
            properties: {
              helpCenterId: { type: ['integer', 'null'] },
              publishArticles: { type: 'boolean', default: false, description: 'True to preserve Intercom published state immediately; false to import as drafts for review.' },
              createRedirects: { type: 'boolean', default: true, description: 'Create 301 URL redirects for old Intercom article and collection paths.' },
              downloadAttachments: { type: 'boolean', default: true },
              mirrorArticleImages: { type: 'boolean', default: true },
              resetCursors: { type: 'boolean', default: false, description: 'Start pagination from page 1 instead of resuming from saved cursor.' },
              maxConversations: { type: 'integer', default: 0, description: '0 = unlimited (import all conversations with resumable cursor).' },
              exportLookbackDays: { type: 'integer', default: 365 },
            },
          },
        },
      },
    },
    {
      name: 'intercom_get_import_status',
      description: 'Inspect Intercom import job status, live phase, per-entity counts (created/updated/skipped/failed), warnings, saved pagination resume cursors, and reply sync status. Set includeCounts=true for full conversation and attachment queue totals.',
      annotations: { title: 'Get Intercom import status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          jobId: { type: 'integer', description: 'Optional specific Intercom import job ID. Omit to list recent jobs and resume cursors.' },
          includeCounts: { type: 'boolean', default: false, description: 'Include full imported conversation and attachment queue counts (slower on large workspaces).' },
        },
      },
    },
    {
      name: 'intercom_cancel_import',
      description: 'Cancel an active Intercom API import job safely while preserving saved pagination cursors for later resumption.',
      annotations: { title: 'Cancel Intercom import', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        required: ['jobId'],
        properties: {
          ...wsParam,
          jobId: { type: 'integer', description: 'Active Intercom import job ID to cancel.' },
        },
      },
    },
    {
      name: 'intercom_import_bundle',
      description: 'Import an Intercom JSON bundle or CSV export (such as Workflows, full Series copy/delays, Outbound campaigns, Macros/Saved Replies, Contacts, Companies, or Articles) idempotently into draft state for review.',
      annotations: { title: 'Import Intercom bundle or CSV', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          sourceLabel: { type: 'string', description: 'Human-readable label for this bundle import.' },
          bundle: {
            type: 'object',
            description: 'Structured Intercom JSON bundle ({ teams?, tags?, attributes?, companies?, contacts?, conversations?, helpCenters?, collections?, articles?, internalArticles?, macros?, sequences?, outbound?, workflows?, ticketTypes?, tickets? }).',
          },
          csv: { type: 'string', description: 'Optional raw CSV text (e.g. Intercom Contacts, Companies, Series/Outbound, or Macros export).' },
          csvKind: { type: 'string', enum: ['auto', 'contacts', 'companies', 'macros', 'sequences', 'outbound'], default: 'auto' },
          usageCsv: { type: 'string', description: 'Optional Intercom Macros Usage CSV to match personal/team macro metadata.' },
          selected: { type: 'object' },
          options: {
            type: 'object',
            properties: {
              helpCenterId: { type: ['integer', 'null'] },
              publishArticles: { type: 'boolean', default: false },
              createRedirects: { type: 'boolean', default: true },
            },
          },
        },
      },
    },
    {
      name: 'intercom_migration_audit',
      description: 'Run a comprehensive Intercom migration readiness & parity audit: checks import job completion, incomplete cursors, attachment queues, draft Help Center articles, 301 URL redirects, draft Sequences/Outbound/Workflows, team routing, SLAs, office hours, email forwarding, reply sync, and live Messenger detection.',
      annotations: { title: 'Audit Intercom migration readiness', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: { type: 'object', properties: { ...wsParam } },
    },
    {
      name: 'generate_intercom_cutover_guide',
      description: `Generate a workspace-specific Intercom → ${serviceName} cutover guide covering Web SDK replacements, Shopify/WooCommerce snippet swaps, iOS SDK mapping, custom Help Center domain 301 redirect setup, reply sync, and zero-downtime delta-sync checklist.`,
      annotations: { title: 'Generate Intercom cutover guide', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        type: 'object',
        properties: {
          ...wsParam,
          channels: {
            type: 'array',
            items: { type: 'string', enum: ['website', 'ecommerce', 'ios'] },
            default: ['website'],
            description: 'Customer channels being cut over from Intercom.',
          },
          customHelpDomain: { type: 'string', description: 'Optional custom Help Center hostname (e.g. help.acme.com).' },
        },
      },
    },
  ];
}

function buildPromptDefinitions(serviceName) {
  return [
    {
      name: 'onboard-new-customer',
      description: `Set up a brand-new ${serviceName} customer (with no prior chat) onto their Website, Ecommerce Store (Shopify/WooCommerce/BigCommerce), or iOS App.`,
      arguments: [
        { name: 'channel', description: 'Target channel: website, ecommerce, or ios', required: false },
        { name: 'companyName', description: 'Customer company or store name', required: false },
        { name: 'platform', description: 'Platform/framework (e.g. shopify, nextjs, wordpress, swiftui)', required: false },
      ],
    },
    {
      name: 'complete-getting-started',
      description: `Walk through and complete all 9 ${serviceName} Getting Started steps for the workspace.`,
      arguments: [
        { name: 'workspaceSlug', description: 'Optional workspace slug to set up', required: false },
      ],
    },
    {
      name: 'migrate-from-intercom',
      description: 'Execute a complete end-to-end Intercom migration (probe, invite teammates, API sync, workflows/series/macros bundle, routing/email/office hours parity, audit, and cutover).',
      arguments: [
        { name: 'region', description: 'Intercom region: us, eu, or au', required: false },
        { name: 'channels', description: 'Comma-separated channels to cut over (website, ecommerce, ios)', required: false },
      ],
    },
  ];
}

function renderPromptMessages(serviceName, name, args = {}) {
  if (name === 'onboard-new-customer') {
    const hints = [
      args.companyName && `Company name: ${args.companyName}`,
      args.channel && `Channel: ${args.channel}`,
      args.platform && `Platform: ${args.platform}`,
    ].filter(Boolean).join(', ');
    return {
      description: 'Set up a new customer with no prior chat onto Website, Ecommerce, or iOS.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Help me onboard a new customer with no prior chat onto ${serviceName}.${hints ? ` Details provided: ${hints}.` : ''}

Please follow this workflow:
1. Call list_workspaces (and get_workspace_overview on the active workspace) to see if we should use the current workspace or create a new one with create_workspace.
2. Ask me only for any missing details needed: company/store name, channel (website, ecommerce, or iOS), platform (e.g., Shopify, WooCommerce, Next.js, HTML, SwiftUI), storefront URL (if web/ecommerce), primary brand hex color, support email, and whether customers sign in.
3. Run setup_customer_channel with all confirmed details so ${serviceName} is configured end-to-end (brand, Messenger Home, starter Help articles, ecommerce attributes/Order custom object/Local Orders/saved replies or iOS mobile onboarding carousel & push payload, keys, and office hours).
4. Present the exact copy-paste installation code for my platform and explain how to verify it.
5. Once I install it, offer to run verify_channel_installation and finish any remaining Getting Started steps.`,
          },
        },
      ],
    };
  }
  if (name === 'complete-getting-started') {
    return {
      description: `Complete all 9 ${serviceName} Getting Started steps.`,
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Complete all 9 ${serviceName} Getting Started steps for my workspace${args.workspaceSlug ? ` (${args.workspaceSlug})` : ''}.

Please follow this workflow:
1. Call get_getting_started_status and get_workspace_overview to see which of the 9 steps are already done and which remain (including AI agent and whether this workspace is on Free or Pro).
2. Collect any missing business inputs in one concise message (company name, welcome message & brand color, website/store/iOS platform, AI agent training notes/Q&A, support email address, teammates' names & emails to invite or solo, timezone & office hours, and topic for the first help article).
3. Execute the steps using run_getting_started_setup (and step tools as needed), including running a real test conversation with run_test_conversation so step 9 (first-reply) verifies cleanly.
4. Call get_getting_started_status again and summarize what is complete plus any external action still needed (such as pasting the embed snippet, turning on email forwarding, or upgrading to Pro to take the AI agent live in Messenger).`,
          },
        },
      ],
    };
  }
  if (name === 'migrate-from-intercom') {
    return {
      description: 'Full end-to-end Intercom migration workflow.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Migrate my workspace fully from Intercom to ${serviceName}.${args.region ? ` Intercom region: ${args.region}.` : ''}${args.channels ? ` Channels to cut over: ${args.channels}.` : ''}

Please execute the complete migration workflow:
1. First check get_workspace_overview and ask for my Intercom Access Token (remind me it is memory-only and never stored) and Intercom region (US, EU, or AU).
2. Run intercom_probe to preview all counts, check scopes, and list Intercom teammates not yet in ${serviceName}. Offer to invite missing teammates by email via invite_teammates before importing so conversation assignments and personal macros map cleanly.
3. Run intercom_start_api_import (unlimited resumable pagination, 301 redirects enabled, mirrored images & local attachments enabled) and poll intercom_get_import_status until finished.
4. For items Intercom's API does not fully expose (Workflows, full Series copy/delays, Macro usage CSVs), ask if I have exports or want you to convert described workflows/series into a structured bundle and import via intercom_import_bundle.
5. Help me review & publish imported draft Help Center articles (save_help_article), set up Team Inboxes, routing, SLAs, office hours, and support email forwarding.
6. Run intercom_migration_audit and generate_intercom_cutover_guide for my channels, then remind me to run one final idempotent delta sync right after switching live traffic.`,
          },
        },
      ],
    };
  }
  fail(404, `Unknown prompt: ${name}.`);
}

function buildResourceDefinitions(serviceName) {
  return [
    {
      uri: 'plentychat://workspace/overview',
      name: 'Workspace Overview',
      description: `Live JSON snapshot of the active ${serviceName} workspace configuration.`,
      mimeType: 'application/json',
    },
    {
      uri: 'plentychat://workspace/getting-started',
      name: 'Getting Started Checklist',
      description: 'Live status of all 9 Getting Started onboarding steps.',
      mimeType: 'application/json',
    },
    {
      uri: 'plentychat://guides/channels',
      name: 'Channel Setup Guides (Website, Ecommerce, iOS)',
      description: 'Live installation snippets and setup guides for Website, Ecommerce, and iOS on this workspace.',
      mimeType: 'application/json',
    },
    {
      uri: 'plentychat://guides/intercom-migration',
      name: 'Intercom Migration & Cutover Guide',
      description: 'Complete Intercom migration coverage, SDK replacements, and cutover checklist for this workspace.',
      mimeType: 'application/json',
    },
    {
      uri: 'plentychat://workspace/migration-audit',
      name: 'Intercom Migration Audit',
      description: 'Live parity and readiness audit for migrating from Intercom.',
      mimeType: 'application/json',
    },
  ];
}

/**
 * @param {{
 *   store: Awaited<ReturnType<typeof import('./store.mjs').openStore>>,
 *   mailboxes?: { hasImap: (workspace: number) => boolean, status: (workspace: number) => Promise<any> } | null,
 *   forwarding?: ReturnType<typeof import('./email-forwarding.mjs').configureEmailForwarding> | null,
 *   forwardingStatus?: (workspaceId: number) => Promise<any>,
 *   workspaceSenders?: ReturnType<typeof import('./workspace-senders.mjs').configureWorkspaceSenders> | null,
 *   workspaceAddress?: (workspaceId: number) => Promise<string | null>,
 *   broadcast?: (workspaceId: number, event?: string) => Promise<any>,
 *   sendInviteMail?: ((workspace: any, inviter: any, invite: { email: string, name: string, token: string }, origin: string) => Promise<boolean>) | null,
 *   limitFreeAi?: ((workspaceId: number, kind: string) => Promise<void>) | null,
 *   limitNewWorkspace?: ((userId: number) => void) | null,
 *   appOrigin?: string | null,
 *   apiOrigin?: string | null,
 *   widgetOrigins?: string[],
 *   serviceName?: string,
 *   intercomApiBase?: string | null,
 *   checkWorkspaceAccess?: (workspaceId: number) => Promise<void>,
 *   rehearsal?: boolean,
 *   now?: () => number,
 * }} options
 */
export function createClaudeMcpServer({
  store,
  mailboxes = null,
  forwarding = null,
  forwardingStatus = async () => ({ state: 'unavailable' }),
  workspaceSenders = null,
  workspaceAddress = async () => null,
  broadcast = async () => {},
  sendInviteMail = null,
  limitFreeAi = null,
  limitNewWorkspace = null,
  appOrigin = null,
  apiOrigin = null,
  widgetOrigins = [],
  serviceName = 'PlentyChat',
  intercomApiBase = null,
  checkWorkspaceAccess = async () => {},
  rehearsal = false,
  now = Date.now,
}) {
  const { accounts, contacts, knowledge, savedReplies, inboxTeams, events } = store;
  const tools = buildToolDefinitions(serviceName);
  const prompts = buildPromptDefinitions(serviceName);
  const resources = buildResourceDefinitions(serviceName);
  const instructions = serverInstructions(serviceName);
  const sessions = new Map();

  function pruneSessions() {
    const cutoff = now() - SESSION_TTL_MS;
    for (const [id, session] of sessions) {
      if (session.touchedAt < cutoff) sessions.delete(id);
    }
    if (sessions.size > MAX_SESSIONS) {
      const oldest = [...sessions.entries()].sort((a, b) => a[1].touchedAt - b[1].touchedAt);
      for (const [id] of oldest.slice(0, sessions.size - MAX_SESSIONS)) sessions.delete(id);
    }
  }

  function createSession(auth, protocolVersion) {
    pruneSessions();
    const id = randomUUID();
    const session = {
      id,
      userId: auth.user.id,
      credentialKey: credentialKeyOf(auth),
      protocolVersion,
      activeWorkspaceId: auth.workspaceId || null,
      touchedAt: now(),
    };
    sessions.set(id, session);
    return session;
  }

  function getSession(sessionId, auth) {
    if (!sessionId) return null;
    const session = sessions.get(sessionId);
    if (!session) return null;
    if (now() - session.touchedAt > SESSION_TTL_MS) {
      sessions.delete(sessionId);
      return null;
    }
    if (session.userId !== auth.user.id || session.credentialKey !== credentialKeyOf(auth)) return null;
    session.touchedAt = now();
    return session;
  }

  function deleteSession(sessionId, auth) {
    const session = getSession(sessionId, auth);
    if (session) sessions.delete(sessionId);
    return Boolean(session);
  }

  function requireScope(auth, required) {
    if (!auth.scopes?.has(required)) {
      fail(403, `This Claude connection lacks the "${required}" scope. Reconnect Claude to grant it.`);
    }
  }

  function requireWritable() {
    if (rehearsal) fail(409, 'This installation is running in read-only rehearsal mode.');
  }

  async function requireSamlCompliance(workspaceId, auth) {
    const requiredRev = await store.workspaceSaml.enforcedRevision(workspaceId);
    if (requiredRev === null) return;
    if (auth.allOwned || auth.workspaceId !== workspaceId || auth.samlRevision !== requiredRev) {
      fail(403, 'This workspace requires SAML single sign-on. Re-authorize a dedicated Claude connection for this workspace after signing in with SAML.');
    }
  }

  async function ownedWorkspaces(auth) {
    const all = await accounts.workspaces(auth.user.id, auth.issuedAt);
    return all
      .filter(ws => ws.role === 'owner' && ws.seat === 'full')
      .filter(ws => auth.allOwned || ws.id === auth.workspaceId);
  }

  async function resolveWorkspace(auth, args = {}, session = null, checkAccess = checkWorkspaceAccess) {
    let targetId = null;
    if (args.workspaceId !== undefined && args.workspaceId !== null) {
      targetId = positiveInt(args.workspaceId, 'workspaceId');
    } else if (typeof args.workspaceSlug === 'string' && args.workspaceSlug.trim()) {
      const found = await accounts.workspaceBySlug(args.workspaceSlug.trim());
      if (!found) fail(404, `Workspace "${args.workspaceSlug.trim()}" was not found.`);
      targetId = found.id;
    } else {
      targetId = session?.activeWorkspaceId || auth.workspaceId || (await ownedWorkspaces(auth))[0]?.id || null;
    }
    if (!targetId) fail(404, 'No owned workspace is available for this connection.');
    if (!auth.allOwned && auth.workspaceId !== targetId) {
      fail(403, 'This Claude connection is scoped to a single workspace. Reconnect with all-workspaces access to manage another workspace.');
    }
    const ws = await accounts.workspaceFor(targetId, auth.user.id, auth.issuedAt);
    if (!ws || ws.role !== 'owner' || ws.seat !== 'full') {
      fail(403, 'Active full-seat workspace owner access is required.');
    }
    await requireSamlCompliance(ws.id, auth);
    await checkAccess(ws.id);
    return ws;
  }

  async function setupContext(workspaceId) {
    const mailState = mailboxes ? (await mailboxes.status(workspaceId))?.state ?? 'none' : 'none';
    return {
      emailConnected: ['connected', 'demo'].includes(mailState),
      named: await store.workspaceNames.named(workspaceId),
      pro: await store.workspacePlans.isPro(workspaceId),
    };
  }

  async function primaryHelpCenter(workspaceId) {
    const centers = (await knowledge.catalog(workspaceId)).centers;
    return centers.find(c => c.enabled) || centers[0] || null;
  }

  async function publishedHelpCenter(workspaceId) {
    const centers = (await knowledge.catalog(workspaceId)).centers;
    return centers.find(c => c.enabled) || null;
  }

  async function getGettingStartedPayload(workspace) {
    const ctx = await setupContext(workspace.id);
    const status = await store.workspaceSetup.status(workspace.id, ctx);
    const remaining = status.steps.filter(step => !step.done && !step.skipped);
    const fresh = await accounts.workspaceById(workspace.id);
    return {
      workspace: {
        id: workspace.id,
        name: fresh.name,
        slug: fresh.slug,
        environment: fresh.environment,
        named: ctx.named,
        pro: ctx.pro,
        ...(workspaceSenders && fresh.environment === 'live' && { emailAddress: await workspaceAddress(workspace.id) }),
      },
      ...status,
      remainingSteps: remaining.map(step => step.id),
      nextStep: remaining[0]?.id ?? null,
      allComplete: status.completed === status.total,
    };
  }

  async function buildOverview(workspace, userId, origin) {
    const id = workspace.id;
    const kb = await knowledge.catalog(id);
    const primaryCenter = kb.centers.find(c => c.enabled) || kb.centers[0] || null;
    const mail = mailboxes ? await mailboxes.status(id) : { state: 'none', addresses: [] };
    const canForward = Boolean(forwarding && workspace.environment === 'live' && !mailboxes?.hasImap(id));
    const fwd = canForward ? await forwardingStatus(id) : { state: 'unavailable' };
    const setup = await getGettingStartedPayload(workspace);
    const publishedArticles = kb.articles.filter(a => a.kind === 'public' && !a.archived && a.publishedCount > 0);
    const draftArticles = kb.articles.filter(a => a.kind === 'public' && !a.archived && !(a.publishedCount > 0));
    const brands = (await store.messengerBrands.list(id)).brands;
    const mobile = await store.mobileOnboarding.view(id);
    const push = await store.mobileNotifications.read(id);
    const ai = publicAgent(await store.aiAgents.getAgent(id));
    const teams = await inboxTeams.list(id);
    const members = await accounts.members(id);
    const jobs = await store.intercomImport.list(id);
    const cursors = await store.intercomImport.cursors(id);

    return {
      workspace: setup.workspace,
      urls: {
        desk: `${origin}/desk?workspace=${id}`,
        messengerPreview: `${origin}/chat?workspace=${encodeURIComponent(workspace.slug)}`,
        embedScript: `${origin}/embed.js`,
        helpCenter: primaryCenter ? `${origin}/help/${encodeURIComponent(workspace.slug)}/${encodeURIComponent(primaryCenter.slug)}` : null,
      },
      gettingStarted: {
        completed: setup.completed,
        total: setup.total,
        allComplete: setup.allComplete,
        nextStep: setup.nextStep,
        site: setup.site,
        pro: setup.pro,
        steps: setup.steps,
      },
      messenger: {
        home: await store.messengerHome.settings(id),
        brands: brands.map(({ id: brandId, name, origin: brandOrigin, theme, side, helpCenter }) => ({
          id: brandId, name, origin: brandOrigin, theme, side, helpCenter,
        })),
        languages: await store.messengerLanguage.settings(id),
        launcherVisibility: await store.launcherVisibility.settings(id),
        requireVisitorSearch: (await store.widgetHelpPolicy.settings(id)).requireVisitorSearch,
        unreadEmailFallbackMinutes: (await store.messengerFallback.settings(id)).minutes,
      },
      email: {
        status: mail,
        forwarding: fwd,
        settings: await store.emailSettings.settings(id),
      },
      team: {
        memberCount: members.length,
        members: members.map(({ id: uid, username, name, role, seat }) => ({ id: uid, username, name, role, seat })),
        teamInboxes: teams,
        officeHours: (await store.officeHours.read(id, 0)).own,
        slaPolicyCount: (await store.sla.catalog(id)).length,
      },
      knowledge: {
        centers: kb.centers.map(({ id: cid, name, slug, enabled, languages }) => ({ id: cid, name, slug, enabled, languages })),
        collectionCount: kb.groups.filter(g => g.centerId !== null).length,
        publishedPublicArticles: publishedArticles.length,
        draftPublicArticles: draftArticles.length,
        internalArticles: kb.articles.filter(a => a.kind === 'internal' && !a.archived).length,
      },
      savedRepliesCount: (await savedReplies.list(id, userId)).length,
      aiAgent: {
        name: ai.name,
        status: ai.status,
        pro: setup.pro,
        includeHelpCenter: ai.includeHelpCenter,
        handoffEnabled: ai.handoffEnabled,
        handoffTeamId: ai.handoffTeamId,
      },
      mobileIos: {
        onboardingPublished: Boolean(mobile.publishedAt),
        onboardingPagesCount: mobile.draft.pages.length,
        onboardingPermission: mobile.draft.permission,
        pushTestConfigured: Boolean(push),
      },
      integrationKeys: {
        eventKey: await events.keyStatus(id, false),
        messengerKey: await events.keyStatus(id, true),
        articlesApiKey: await store.articlesApi.keyStatus(id),
      },
      intercomImports: {
        jobCount: jobs.length,
        latestJob: jobs[0] ?? null,
        pendingCursors: cursors.filter(c => !c.completed && c.cursor),
        replySync: await store.intercomReplySync.status(id),
      },
    };
  }

  async function applyMessengerAppearance(workspace, args) {
    const id = workspace.id;
    const changed = {};
    if (args.welcomeHeading !== undefined || args.customerWelcomeHeading !== undefined || args.cards !== undefined ||
        args.spaces !== undefined || args.landing !== undefined || args.homeEnabled !== undefined) {
      const current = await store.messengerHome.settings(id);
      const currentWsName = (await accounts.workspaceById(id)).name;
      const hasNewHeading = typeof args.welcomeHeading === 'string' && args.welcomeHeading.trim();
      const heading = hasNewHeading
        ? args.welcomeHeading.trim()
        : current.visitor.title || clamp(`Hi there! Welcome to ${currentWsName}`, 90);
      const customerHeading = typeof args.customerWelcomeHeading === 'string' && args.customerWelcomeHeading.trim()
        ? args.customerWelcomeHeading.trim()
        : (hasNewHeading && (!current.customer.title || current.customer.title === current.visitor.title)
          ? heading
          : (current.customer.title || heading));
      const visitorCards = Array.isArray(args.cards) && args.cards.length
        ? args.cards
        : (current.visitor.cards?.length ? current.visitor.cards : ['chat', 'help']);
      const customerCards = Array.isArray(args.cards) && args.cards.length
        ? (args.cards.includes('messages') ? args.cards : [...args.cards, 'messages'].slice(0, 7))
        : (current.customer.cards?.length ? current.customer.cards : ['chat', 'help', 'messages']);
      const customizingHome = args.welcomeHeading !== undefined || args.customerWelcomeHeading !== undefined || args.cards !== undefined;
      const enabled = args.homeEnabled === undefined ? (current.visitor.enabled || customizingHome) : Boolean(args.homeEnabled);
      const layout = (args.spaces !== undefined || args.landing !== undefined) ? {
        spaces: Array.isArray(args.spaces) && args.spaces.length
          ? args.spaces
          : (current.visitor.layout?.spaces ?? ['home', 'messages', 'help']),
        landing: args.landing ?? current.visitor.layout?.landing ?? 'home',
      } : current.visitor.layout;
      changed.home = await store.messengerHome.save(id, {
        revision: current.revision,
        visitor: { enabled, title: heading, cards: visitorCards, ...(layout && { layout }) },
        customer: { enabled, title: customerHeading, cards: customerCards, ...(layout && { layout }) },
      });
    }
    if (args.brand && typeof args.brand === 'object') {
      const b = args.brand;
      const existing = await store.messengerBrands.list(id);
      const targetOrigin = normalizeOriginInput(b.origin, 'brand origin');
      const match = existing.brands.find(item => item.origin === targetOrigin);
      const actionColor = b.actionColor || match?.palettes?.light?.action || '#263ac4';
      const darkActionColor = b.darkActionColor || match?.palettes?.dark?.action || actionColor;
      const helpCenter = b.helpCenter !== undefined ? b.helpCenter : (match?.helpCenter ?? (await publishedHelpCenter(id))?.slug ?? '');
      const currentWsName = (await accounts.workspaceById(id)).name;
      const brandPayload = {
        name: (b.name && String(b.name).trim()) || match?.name || currentWsName,
        origin: targetOrigin,
        theme: b.theme ?? match?.theme ?? 'system',
        side: b.side ?? match?.side ?? 'right',
        horizontal: b.horizontal ?? match?.horizontal ?? 16,
        vertical: b.vertical ?? match?.vertical ?? 16,
        helpCenter,
        palettes: {
          light: { ...(match?.palettes?.light || existing.defaults.palettes.light), action: actionColor },
          dark: { ...(match?.palettes?.dark || existing.defaults.palettes.dark), action: darkActionColor },
        },
        ...(match && { revision: match.revision }),
      };
      changed.brand = await store.messengerBrands.save(id, match?.id, brandPayload);
    }
    if (args.languages && typeof args.languages === 'object') {
      const current = await store.messengerLanguage.settings(id);
      const locales = Array.isArray(args.languages.locales) && args.languages.locales.length ? args.languages.locales : current.locales;
      const defaultLocale = args.languages.defaultLocale || (locales.includes(current.defaultLocale) ? current.defaultLocale : locales[0]) || 'en';
      const welcome = args.languages.welcome && typeof args.languages.welcome === 'object' ? args.languages.welcome : current.welcome;
      changed.languages = await store.messengerLanguage.save(id, {
        revision: current.revision,
        locales,
        defaultLocale,
        welcome,
      });
    }
    if (args.launcherVisibility && typeof args.launcherVisibility === 'object') {
      const current = await store.launcherVisibility.settings(id);
      changed.launcherVisibility = await store.launcherVisibility.save(id, {
        visitors: args.launcherVisibility.visitors ?? current.visitors,
        users: args.launcherVisibility.users ?? current.users,
        match: args.launcherVisibility.match ?? current.match,
        conditions: args.launcherVisibility.conditions ?? current.conditions,
      });
    }
    if (typeof args.requireVisitorSearch === 'boolean') {
      changed.helpPolicy = await store.widgetHelpPolicy.configure(id, args.requireVisitorSearch);
    }
    await broadcast(id);
    return changed;
  }

  async function ensureCollection(workspaceId, centerId, collectionName) {
    const existing = (await knowledge.catalog(workspaceId)).groups.find(
      g => g.centerId === centerId && g.name.toLowerCase() === collectionName.trim().toLowerCase(),
    );
    if (existing) return existing;
    return knowledge.saveGroup(workspaceId, undefined, {
      centerId,
      parentId: null,
      name: collectionName.trim(),
      description: '',
      position: 0,
    });
  }

  async function createOrPublishArticle(workspaceId, userId, { title, description, body, kind, locale = 'en', centerId, collectionId, collectionName, tags, publish = true, articleId }) {
    const resolvedArticleId = articleId === undefined || articleId === null ? undefined : positiveInt(articleId, 'articleId');
    const existing = resolvedArticleId ? await knowledge.article(workspaceId, resolvedArticleId) : null;
    if (resolvedArticleId && !existing) fail(404, 'Article not found.');
    if (existing && kind !== undefined && kind !== existing.kind) {
      fail(400, 'Cannot change an existing article between public and internal.');
    }
    const effectiveKind = existing?.kind ?? (kind || 'public');
    if (!['public', 'internal'].includes(effectiveKind)) {
      fail(400, 'Choose article kind: "public" or "internal".');
    }
    const placementExplicit = centerId !== undefined || collectionId !== undefined || Boolean(collectionName);
    let placements;
    if (effectiveKind !== 'public') {
      placements = [];
    } else if (existing && !placementExplicit && existing.placements.length) {
      placements = existing.placements;
    } else {
      const resolvedCenterId = centerId !== undefined && centerId !== null
        ? positiveInt(centerId, 'centerId')
        : (await primaryHelpCenter(workspaceId))?.id ?? null;
      let resolvedCollectionId = collectionId !== undefined && collectionId !== null
        ? positiveInt(collectionId, 'collectionId')
        : null;
      if (!resolvedCollectionId && collectionName && resolvedCenterId) {
        resolvedCollectionId = (await ensureCollection(workspaceId, resolvedCenterId, collectionName)).id;
      }
      placements = resolvedCenterId ? [{ centerId: resolvedCenterId, collectionId: resolvedCollectionId, position: 0 }] : [];
    }
    const existingTrans = existing?.translations?.find(t => t.locale === locale);
    const saved = await knowledge.saveArticle(workspaceId, userId, resolvedArticleId, {
      action: publish ? 'publish' : 'save',
      kind: effectiveKind,
      locale,
      title: title !== undefined ? title : existingTrans?.title,
      description: description !== undefined ? description : (existingTrans?.description ?? ''),
      body: body !== undefined ? body : (existingTrans?.body ?? ''),
      placements,
      ...(tags && { tags }),
      ...(existing && { revision: existing.revision }),
    });
    await broadcast(workspaceId, 'knowledge');
    if (publish && effectiveKind === 'public') store.aiKnowledge.scheduleHelpCenterSync(workspaceId);
    if (effectiveKind === 'internal') store.aiKnowledge.scheduleInternalArticlesSync(workspaceId);
    return saved;
  }

  async function applyOfficeHours(workspaceId, { teamId = 0, clear = false, timezone, expectedMinutes, days, outOfOfficeMessage }) {
    if (typeof teamId !== 'number' || !Number.isSafeInteger(teamId) || teamId < 0) {
      fail(400, 'Enter a valid teamId (0 for workspace schedule or a positive team inbox ID).');
    }
    if (!clear && days !== undefined && (!Array.isArray(days) || days.length !== 7)) {
      fail(400, 'Provide a 7-element days array [Sun..Sat], where each item is null or ["HH:MM", "HH:MM"].');
    }
    let schedule = null;
    if (!clear) {
      const current = await store.officeHours.read(workspaceId, teamId);
      const base = current.own || current.defaults;
      schedule = {
        timezone: timezone !== undefined ? timezone : base.timezone,
        expectedMinutes: expectedMinutes !== undefined ? expectedMinutes : base.expectedMinutes,
        days: days !== undefined ? days : base.days,
        ...(outOfOfficeMessage !== undefined && { outOfOfficeMessage }),
      };
    }
    const result = await store.officeHours.save(workspaceId, teamId, schedule);
    await broadcast(workspaceId);
    return result;
  }

  async function applyAiAgentConfig(ws, userId, args) {
    const textItems = Array.isArray(args.textKnowledge) ? args.textKnowledge : [];
    const qaItems = Array.isArray(args.qaEntries) ? args.qaEntries : [];
    if (textItems.length > MAX_TEXT_KNOWLEDGE_PER_CALL) {
      fail(400, `Add at most ${MAX_TEXT_KNOWLEDGE_PER_CALL} text knowledge sources per call.`);
    }
    if (qaItems.length > MAX_QA_ENTRIES_PER_CALL) {
      fail(400, `Add at most ${MAX_QA_ENTRIES_PER_CALL} Q&A entries per call.`);
    }
    for (const rawItem of textItems) {
      requirePlainObject(rawItem, 'textKnowledge');
    }
    for (const rawEntry of qaItems) {
      requirePlainObject(rawEntry, 'qaEntries');
    }
    const current = await store.aiAgents.getAgent(ws.id);
    const pro = await store.workspacePlans.isPro(ws.id);
    const requestedStatus = args.status ?? current.status;
    const saved = await store.aiAgents.saveAgent(ws, userId, {
      revision: current.revision,
      name: args.name ?? current.name,
      status: requestedStatus,
      systemPrompt: current.systemPrompt,
      generalInstructions: args.generalInstructions ?? current.generalInstructions,
      guardrails: args.guardrails ?? current.guardrails,
      welcomeMessage: args.welcomeMessage ?? current.welcomeMessage,
      starterQuestions: args.starterQuestions ?? current.starterQuestions,
      fallbackMessage: args.fallbackMessage ?? current.fallbackMessage,
      handoffEnabled: args.handoffEnabled ?? current.handoffEnabled,
      handoffMode: current.handoffMode,
      handoffTeamId: args.handoffTeamId !== undefined ? args.handoffTeamId : current.handoffTeamId,
      leadCaptureMode: current.leadCaptureMode,
      rateLimitMax: current.rateLimitMax,
      rateLimitWindowSeconds: current.rateLimitWindowSeconds,
      includeHelpCenter: args.includeHelpCenter ?? current.includeHelpCenter,
      includeSavedReplies: current.includeSavedReplies,
      includeInternalArticles: current.includeInternalArticles,
      enableCustomerContext: current.enableCustomerContext,
      enableDataConnectors: current.enableDataConnectors,
      customerContextFields: current.customerContextFields,
      helpCenterId: current.helpCenterId,
    });
    const addedSources = [];
    for (const item of textItems) {
      if (limitFreeAi) await limitFreeAi(ws.id, 'sources');
      addedSources.push(await store.aiKnowledge.createTextSource(ws, userId, {
        title: item.title,
        content: item.content ?? item.text,
      }));
    }
    for (const entry of qaItems) {
      if (limitFreeAi) await limitFreeAi(ws.id, 'sources');
      addedSources.push(await store.aiKnowledge.createQaSource(ws, userId, {
        question: entry.question,
        answer: entry.answer,
        ...(entry.title && { title: entry.title }),
      }));
    }
    let helpCenterSync = null;
    if (saved.includeHelpCenter) {
      if (args.syncHelpCenter) {
        if (limitFreeAi) await limitFreeAi(ws.id, 'sources');
        helpCenterSync = await store.aiKnowledge.syncHelpCenter(ws, userId);
      } else {
        store.aiKnowledge.scheduleHelpCenterSync(ws.id);
      }
    }
    await broadcast(ws.id, 'ai-agent');
    return {
      agent: publicAgent(saved),
      pro,
      addedSourcesCount: addedSources.length,
      ...(helpCenterSync && { helpCenterSync }),
    };
  }

  async function sendInvites(ws, inviter, invites, effectiveOrigin) {
    if (invites.length > MAX_INVITES_PER_CALL) {
      fail(400, `Invite at most ${MAX_INVITES_PER_CALL} teammates per call.`);
    }
    return mapInOrder(invites, async item => {
      const email = accountEmail(item?.email);
      if (!email) fail(400, `Enter a valid email address for "${item?.name || 'teammate'}".`);
      const name = String(item?.name || '').trim();
      if (!name || name.length > 80) fail(400, `Enter a valid display name for "${email}".`);
      const role = item?.role === 'owner' ? 'owner' : 'member';
      const seat = item?.seat === 'limited' ? 'limited' : 'full';
      if (role === 'owner' && seat !== 'full') fail(400, 'Owners require a full seat.');
      const invite = await accounts.invite(ws.id, email, name, { role, seat });
      if (!invite) return { email, name, alreadyMember: true };
      let emailed = false;
      if (sendInviteMail && ws.environment !== 'developer') {
        emailed = Boolean(await sendInviteMail(ws, inviter, { email, name, token: invite.token }, effectiveOrigin));
      }
      return {
        email,
        name,
        role,
        seat,
        emailed,
        inviteUrl: `${effectiveOrigin}/desk#invite=${invite.token}`,
        expiresAt: new Date(invite.expiresAt).toISOString(),
      };
    });
  }

  async function createVerifiedTestChat(wsId, userId, { name, email, message, reply, resolve }) {
    const visitorToken = randomBytes(32).toString('base64url');
    await store.widgetHelpPolicy.searched(wsId, visitorToken);
    const started = await store.startChat(wsId, { name, email, message, visitorToken });
    const convId = started.conversation.id;
    let thread = await store.addReply(wsId, convId, userId, 'agent', reply, randomUUID());
    if (resolve) {
      thread = await store.changeConversation(wsId, convId, userId, { status: 'resolved' });
    }
    await broadcast(wsId);
    return { convId, thread };
  }

  async function buildMigrationAudit(workspace, userId, origin) {
    const id = workspace.id;
    const jobs = await store.intercomImport.list(id);
    const cursors = await store.intercomImport.cursors(id);
    const pendingCursors = cursors.filter(c => !c.completed && c.cursor);
    const conversationCounts = await store.intercomImport.conversationCounts(id);
    const attachmentQueues = await store.intercomImport.attachmentQueues(id);
    const replySync = await store.intercomReplySync.status(id);
    const kb = await knowledge.catalog(id);
    const publicArticles = kb.articles.filter(a => a.kind === 'public' && !a.archived);
    const publishedPublic = publicArticles.filter(a => a.publishedCount > 0);
    const draftPublic = publicArticles.filter(a => !(a.publishedCount > 0));
    let totalRedirects = 0;
    for (const center of kb.centers) {
      totalRedirects += (await knowledge.redirectSettings(workspace, center.id)).redirects.length;
    }
    const allSequences = await store.sequences.list(workspace, userId);
    const draftSequences = allSequences.filter(s => s.state === 'draft');
    const allOutbound = await store.outbound.list(workspace, userId);
    const draftOutbound = allOutbound.filter(o => !o.queuedAt);
    const allWorkflows = (await store.workflows.list(id)).workflows || [];
    const draftWorkflows = allWorkflows.filter(w => !w.active || !w.liveRevision);
    const teams = await inboxTeams.list(id);
    const routing = await store.routing.configuration(id, userId, true);
    const slas = await store.sla.catalog(id);
    const officeHours = (await store.officeHours.read(id, 0)).own;
    const setup = await getGettingStartedPayload(workspace);
    const mail = mailboxes ? await mailboxes.status(id) : { state: 'none' };
    const fwd = forwarding && workspace.environment === 'live' && !mailboxes?.hasImap(id) ? await forwardingStatus(id) : { state: 'unavailable' };
    const savedReplyList = await savedReplies.list(id, userId);
    const freshWs = await accounts.workspaceById(id);

    const blockers = [];
    const recommended = [];
    if (!jobs.length) blockers.push('No Intercom import has been run yet. Run intercom_probe and intercom_start_api_import.');
    if (jobs[0]?.state === 'running') blockers.push(`Intercom import job #${jobs[0].id} is still running (phase: ${jobs[0].phase}). Wait for completion.`);
    if (pendingCursors.length) {
      blockers.push(`Incomplete pagination cursor(s) for ${pendingCursors.map(c => `${c.resource} (${c.processed} imported)`).join(', ')}. Re-run intercom_start_api_import to finish.`);
    }
    if (draftPublic.length > 0) {
      recommended.push(`${draftPublic.length} imported public Help Center article(s) are still in draft. Review and publish them with save_help_article (action: "publish_drafts") so 301 redirects activate.`);
    }
    if (draftSequences.length || draftOutbound.length || draftWorkflows.length) {
      recommended.push(`Review imported drafts before going live: ${draftSequences.length} draft sequence(s), ${draftOutbound.length} draft outbound campaign(s), ${draftWorkflows.length} unpublished workflow(s).`);
    }
    if (!['connected', 'demo'].includes(mail.state)) {
      recommended.push('Support email is not verified yet. Configure forwarding via configure_support_email before shutting down Intercom email.');
    }
    if (!setup.site) {
      recommended.push(`Live ${serviceName} Messenger has not been detected on your website/store yet. Swap the Intercom snippet using generate_intercom_cutover_guide.`);
    }
    if (!officeHours) recommended.push('Office hours are not configured yet (configure_office_hours).');
    if (teams.length && !routing.defaults?.chatTeamId && !routing.defaults?.emailTeamId) {
      recommended.push('Team inboxes exist, but default chat/email routing is not set yet (configure_team_and_routing).');
    }

    return {
      workspace: { id, name: freshWs.name, slug: freshWs.slug },
      readyForCutover: blockers.length === 0 && jobs.some(j => j.state === 'completed'),
      blockers,
      recommendedActions: recommended,
      importHistory: {
        totalJobs: jobs.length,
        latestJob: jobs[0] ? {
          id: jobs[0].id,
          mode: jobs[0].mode,
          state: jobs[0].state,
          phase: jobs[0].phase,
          sourceLabel: jobs[0].sourceLabel,
          startedAt: jobs[0].startedAt,
          finishedAt: jobs[0].finishedAt,
          warningsCount: jobs[0].warnings?.length ?? 0,
        } : null,
        pendingCursors,
        conversationCounts,
        attachmentQueues,
        replySync,
      },
      knowledgeBase: {
        helpCenters: kb.centers.length,
        publishedPublicArticles: publishedPublic.length,
        draftPublicArticles: draftPublic.length,
        draftArticleIds: draftPublic.slice(0, 50).map(a => ({ id: a.id, title: a.title })),
        redirectsConfigured: totalRedirects,
      },
      automationsToReview: {
        draftSequences: draftSequences.map(s => ({ id: s.id, name: s.name })),
        draftOutbound: draftOutbound.map(o => ({ id: o.id, name: o.name, channel: o.channel })),
        draftWorkflows: draftWorkflows.map(w => ({ id: w.id, title: w.title })),
      },
      operations: {
        teammates: (await accounts.members(id)).length,
        teamInboxes: teams.length,
        routingDefaults: routing.defaults,
        slaPolicies: slas.length,
        savedReplies: savedReplyList.length,
        officeHoursConfigured: Boolean(officeHours),
        emailState: mail.state,
        forwardingState: fwd.state,
        detectedLiveSite: setup.site,
        eventKeyConfigured: Boolean(await events.keyStatus(id, false)),
        messengerIdentityKeyConfigured: Boolean(await events.keyStatus(id, true)),
      },
      gettingStarted: {
        completed: setup.completed,
        total: setup.total,
        remainingSteps: setup.remainingSteps,
      },
      deskUrls: {
        intercomImporter: `${origin}/desk/settings?section=people-data&setting=intercom-import`,
        knowledge: `${origin}/desk?view=knowledge`,
        workflows: `${origin}/desk?view=workflows`,
        sequences: `${origin}/desk?view=sequences`,
        emailSetup: `${origin}/desk/email-setup`,
      },
    };
  }

  async function executeTool(name, rawArgs, auth, origin, session, checkAccess = checkWorkspaceAccess) {
    const args = asObject(rawArgs);
    const effectiveOrigin = (appOrigin || origin || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const effectiveApiOrigin = (apiOrigin || effectiveOrigin).replace(/\/+$/, '');
    const pickWorkspace = (input = args) => resolveWorkspace(auth, input, session, checkAccess);

    switch (name) {
      case 'list_workspaces': {
        requireScope(auth, 'plentychat:read');
        const owned = await ownedWorkspaces(auth);
        const accessible = await filterInOrder(owned, async ws => {
          try {
            await requireSamlCompliance(ws.id, auth);
            await checkAccess(ws.id);
            return true;
          } catch (error) {
            if (error.status === 401 || error.status === 403) return false;
            throw error;
          }
        });
        const list = await mapInOrder(accessible, async ws => {
          const setup = await store.workspaceSetup.status(ws.id, await setupContext(ws.id));
          return {
            id: ws.id,
            name: ws.name,
            slug: ws.slug,
            environment: ws.environment,
            active: (session?.activeWorkspaceId || auth.workspaceId) === ws.id,
            gettingStarted: { completed: setup.completed, total: setup.total, site: setup.site, pro: setup.pro },
          };
        });
        return okResult(`Found ${list.length} owned workspace(s).`, {
          workspaces: list,
          canCreateWorkspaces: auth.allOwned,
        });
      }

      case 'create_workspace': {
        requireWritable();
        requireScope(auth, 'plentychat:setup');
        if (!auth.allOwned) {
          fail(403, 'This Claude connection is restricted to a single workspace. Reconnect with "Allow creating new workspaces" enabled to provision a new workspace.');
        }
        // Verify the originating owner membership, SAML policy, and network policy are still active.
        const homeId = auth.workspaceId || (await ownedWorkspaces(auth))[0]?.id;
        if (!homeId) fail(403, 'Active full-seat workspace owner access is required.');
        const home = await accounts.workspaceFor(homeId, auth.user.id, auth.issuedAt);
        if (!home || home.role !== 'owner' || home.seat !== 'full') {
          fail(403, 'Active full-seat workspace owner access is required.');
        }
        await requireSamlCompliance(home.id, auth);
        await checkAccess(home.id);

        const rawName = typeof args.name === 'string' ? args.name.trim() : '';
        if (!rawName || rawName.length > 70 || /[\x00-\x1f\x7f]/.test(rawName)) {
          fail(400, 'Enter a workspace name of 1 to 70 characters without control characters.');
        }
        if (args.environment !== undefined && !['live', 'developer'].includes(args.environment)) {
          fail(400, 'Choose environment: "live" or "developer".');
        }
        const environment = args.environment ?? 'live';
        limitNewWorkspace?.(auth.user.id);
        const created = await accounts.createWorkspace(rawName, auth.user.id, environment);
        if (session && args.select !== false) session.activeWorkspaceId = created.id;
        return okResult(`Created ${environment} workspace "${created.name}" (slug: ${created.slug}, id: ${created.id}).`, {
          workspace: created,
          gettingStarted: await getGettingStartedPayload(created),
          previewUrl: `${effectiveOrigin}/chat?workspace=${encodeURIComponent(created.slug)}`,
        });
      }

      case 'get_workspace_overview': {
        requireScope(auth, 'plentychat:read');
        const ws = await pickWorkspace();
        const overview = await buildOverview(ws, auth.user.id, effectiveOrigin);
        return okResult(
          `Workspace "${overview.workspace.name}" (${overview.workspace.slug}): ${overview.gettingStarted.completed}/${overview.gettingStarted.total} Getting Started steps complete.`,
          overview,
        );
      }

      case 'setup_customer_channel': {
        requireWritable();
        requireScope(auth, 'plentychat:setup');
        const ws = await pickWorkspace();
        const channel = String(args.channel || '').toLowerCase();
        if (!['website', 'ecommerce', 'ios'].includes(channel)) {
          fail(400, 'Choose channel: "website", "ecommerce", or "ios".');
        }
        if (channel === 'ios' && args.iosOnboardingPages !== undefined) {
          if (!Array.isArray(args.iosOnboardingPages) || args.iosOnboardingPages.length < 2 || args.iosOnboardingPages.length > 6) {
            fail(400, 'Provide between 2 and 6 iOS onboarding pages.');
          }
        }
        const normalizedStorefront = normalizeOriginInput(args.storefrontOrigin, 'storefrontOrigin');
        const actions = [];

        if (typeof args.companyName === 'string' && args.companyName.trim()) {
          await store.workspaceNames.rename(ws.id, auth.user.id, args.companyName.trim());
          await broadcast(ws.id, 'workspace');
          actions.push(`Set company name to "${args.companyName.trim()}"`);
        }
        const currentName = (await accounts.workspaceById(ws.id)).name;

        const defaultHeading = channel === 'ecommerce'
          ? clamp(`Hi! Need help with an order at ${currentName}?`, 90)
          : clamp(`Hi there! How can ${currentName} help?`, 90);
        const messengerConfig = await applyMessengerAppearance(ws, {
          welcomeHeading: args.welcomeHeading || defaultHeading,
          cards: ['chat', 'help'],
          brand: {
            name: currentName,
            origin: normalizedStorefront,
            theme: args.theme || 'system',
            side: args.launcherSide || 'right',
            ...(args.brandColor && { actionColor: args.brandColor }),
          },
          ...(Array.isArray(args.languages) && args.languages.length && {
            languages: { locales: args.languages, defaultLocale: args.languages[0], welcome: {} },
          }),
        });
        actions.push('Configured Messenger Home and workspace brand');

        const generatedKeys = {};
        if (args.signedInIdentity) {
          if (!(await events.keyStatus(ws.id, false))) {
            generatedKeys.eventKey = await events.changeKey(ws.id, false, false);
            actions.push('Generated Event Tracking Key (evt_...)');
          }
          if (!(await events.keyStatus(ws.id, true))) {
            generatedKeys.messengerIdentityKey = await events.changeKey(ws.id, false, true);
            actions.push('Generated Messenger Identity Key (msg_...)');
          }
        }

        let emailForwardingSetup = null;
        if (typeof args.supportEmail === 'string' && args.supportEmail.trim()) {
          if (forwarding && ws.environment === 'live' && !mailboxes?.hasImap(ws.id)) {
            await store.emailForwarding.create(ws.id, auth.user.id, args.supportEmail.trim(), forwarding.domain);
            const fwd = await forwardingStatus(ws.id);
            emailForwardingSetup = {
              status: fwd,
              ...(fwd.destination && fwd.testSubject && {
                instructions: emailSetupInstructions(serviceName, fwd.address, fwd.destination, fwd.testSubject),
              }),
            };
            actions.push(`Started support email forwarding setup for ${args.supportEmail.trim()}`);
          } else {
            emailForwardingSetup = {
              status: mailboxes ? await mailboxes.status(ws.id) : { state: 'unavailable' },
              note: 'Email forwarding is only enabled on live hosted installations with SUPPORT_EMAIL_FORWARDING_ADDRESS configured.',
            };
          }
        }

        if (args.officeHours && typeof args.officeHours === 'object') {
          await applyOfficeHours(ws.id, args.officeHours);
          actions.push(`Configured office hours (${args.officeHours.timezone || 'UTC'})`);
        }

        const ecommerceProvisioned = {};
        const iosProvisioned = {};

        if (channel === 'ecommerce' && args.ecommerceStarterPack !== false) {
          await store.localOrders.configure(ws.id, auth.user.id, { enabled: true });
          ecommerceProvisioned.localOrdersEnabled = true;

          const existingAttrs = new Set((await contacts.definitions(ws.id)).map(d => d.label.toLowerCase()));
          ecommerceProvisioned.attributesCreated = [];
          for (const attr of ECOMMERCE_DEFAULTS.attributes) {
            if (!existingAttrs.has(attr.label.toLowerCase())) {
              ecommerceProvisioned.attributesCreated.push(await contacts.addDefinition(ws.id, attr));
            }
          }

          const existingObjects = new Set((await store.customObjects.types(ws.id)).map(t => t.name.toLowerCase()));
          if (!existingObjects.has(ECOMMERCE_DEFAULTS.customObject.name.toLowerCase())) {
            ecommerceProvisioned.customObject = await store.customObjects.createType(ws.id, ECOMMERCE_DEFAULTS.customObject);
          }

          ecommerceProvisioned.savedRepliesCreated = [];
          for (const reply of ECOMMERCE_DEFAULTS.savedReplies) {
            const created = await savedReplies.create(ws.id, null, reply.title, reply.body);
            if (created) ecommerceProvisioned.savedRepliesCreated.push(created);
          }

          if (args.publishStarterHelpArticle !== false) {
            const kb = await knowledge.catalog(ws.id);
            const hasPublished = kb.articles.some(a => a.kind === 'public' && !a.archived && a.publishedCount > 0);
            if (!hasPublished) {
              ecommerceProvisioned.articlesPublished = await mapInOrder(ECOMMERCE_DEFAULTS.articles, article =>
                createOrPublishArticle(ws.id, auth.user.id, {
                  ...article,
                  collectionName: 'Orders & Shipping',
                  publish: true,
                }),
              );
            }
          }
          await broadcast(ws.id);
          actions.push('Provisioned ecommerce starter pack (Local Orders, attributes, Order custom object, saved replies, help articles)');
        }

        if (channel === 'website' && args.publishStarterHelpArticle !== false) {
          const kb = await knowledge.catalog(ws.id);
          const hasPublished = kb.articles.some(a => a.kind === 'public' && !a.archived && a.publishedCount > 0);
          if (!hasPublished) {
            await createOrPublishArticle(ws.id, auth.user.id, {
              title: `Getting started with ${currentName}`,
              description: `Quick answers to common questions about ${currentName}.`,
              body: `Welcome to ${currentName}!\n\nHave a question? Search our Help Center anytime or start a live chat and our team will be right with you.`,
              collectionName: 'Getting Started',
              publish: true,
            });
            actions.push('Published starter Help Center article');
          }
        }

        if (channel === 'ios') {
          const pages = args.iosOnboardingPages ?? defaultIosOnboardingPages(currentName);
          const permission = args.iosRequestNotifications === false ? 'none' : 'notifications';
          const currentMobile = await store.mobileOnboarding.view(ws.id);
          const savedMobile = await store.mobileOnboarding.save(ws.id, auth.user.id, {
            revision: currentMobile.revision,
            pages,
            permission,
          });
          iosProvisioned.onboarding = await store.mobileOnboarding.publish(ws.id, auth.user.id, {
            revision: savedMobile.revision,
            live: true,
          });
          await store.mobileNotifications.save(ws.id, auth.user.id, {
            title: clamp(`${currentName} Support`, 80),
            body: 'We replied to your conversation. Tap to view.',
            destination: 'help',
          });
          iosProvisioned.pushTestPayload = await store.mobileNotifications.payload(await accounts.workspaceById(ws.id));
          if (args.publishStarterHelpArticle !== false) {
            const kb = await knowledge.catalog(ws.id);
            const hasPublished = kb.articles.some(a => a.kind === 'public' && !a.archived && a.publishedCount > 0);
            if (!hasPublished) {
              await createOrPublishArticle(ws.id, auth.user.id, {
                title: `Using the ${currentName} iOS app`,
                description: 'How to browse Help and message our support team from iOS.',
                body: `Welcome to the ${currentName} iOS app!\n\nTap Help to search guides anytime or open Messenger to chat with our team directly.`,
                collectionName: 'Mobile App',
                publish: true,
              });
            }
          }
          actions.push('Published iOS mobile onboarding carousel and configured APNs push test payload');
        }

        const updatedWs = await accounts.workspaceById(ws.id);
        const helpCenterSlug = (await primaryHelpCenter(ws.id))?.slug || 'support';
        const installGuide = channel === 'website'
          ? buildWebsiteGuide({
            origin: effectiveOrigin,
            apiOrigin: effectiveApiOrigin,
            serviceName,
            workspace: updatedWs,
            helpCenterSlug,
            platform: args.platform || 'html',
            signedInIdentity: Boolean(args.signedInIdentity),
            widgetAllowedOrigins: widgetOrigins,
          })
          : channel === 'ecommerce'
            ? buildEcommerceGuide({
              origin: effectiveOrigin,
              apiOrigin: effectiveApiOrigin,
              serviceName,
              workspace: updatedWs,
              helpCenterSlug,
              platform: args.platform || 'shopify',
              storefrontOrigin: normalizedStorefront,
              signedInIdentity: Boolean(args.signedInIdentity),
              widgetAllowedOrigins: widgetOrigins,
            })
            : buildIosGuide({
              origin: effectiveOrigin,
              apiOrigin: effectiveApiOrigin,
              serviceName,
              workspace: updatedWs,
              helpCenterSlug,
              framework: args.platform || 'swiftui',
              bundleId: args.iosBundleId || 'com.example.App',
              signedInIdentity: Boolean(args.signedInIdentity),
              hasOnboarding: true,
              hasPushTest: true,
            });

        const gettingStarted = await getGettingStartedPayload(updatedWs);
        return okResult(
          `Configured ${channel} onboarding for "${updatedWs.name}" (${actions.length} setup actions completed; Getting Started ${gettingStarted.completed}/${gettingStarted.total}).`,
          {
            actions,
            messengerConfig,
            ...(Object.keys(generatedKeys).length && { generatedKeys }),
            ...(emailForwardingSetup && { emailForwardingSetup }),
            ...(Object.keys(ecommerceProvisioned).length && { ecommerceProvisioned }),
            ...(Object.keys(iosProvisioned).length && { iosProvisioned }),
            installGuide,
            gettingStarted,
          },
        );
      }

      case 'get_channel_install_guide': {
        requireScope(auth, 'plentychat:read');
        const ws = await pickWorkspace();
        const channel = String(args.channel || '').toLowerCase();
        const helpCenterSlug = args.helpCenterSlug || (await primaryHelpCenter(ws.id))?.slug || 'support';
        let guide;
        if (channel === 'website') {
          guide = buildWebsiteGuide({
            origin: effectiveOrigin,
            apiOrigin: effectiveApiOrigin,
            serviceName,
            workspace: ws,
            helpCenterSlug,
            platform: args.platform || 'html',
            signedInIdentity: Boolean(args.signedInIdentity),
            widgetAllowedOrigins: widgetOrigins,
          });
        } else if (channel === 'ecommerce') {
          guide = buildEcommerceGuide({
            origin: effectiveOrigin,
            apiOrigin: effectiveApiOrigin,
            serviceName,
            workspace: ws,
            helpCenterSlug,
            platform: args.platform || 'shopify',
            storefrontOrigin: args.storefrontOrigin || '',
            signedInIdentity: Boolean(args.signedInIdentity),
            widgetAllowedOrigins: widgetOrigins,
          });
        } else if (channel === 'ios') {
          const mobile = await store.mobileOnboarding.view(ws.id);
          guide = buildIosGuide({
            origin: effectiveOrigin,
            apiOrigin: effectiveApiOrigin,
            serviceName,
            workspace: ws,
            helpCenterSlug,
            framework: args.platform || 'swiftui',
            bundleId: args.iosBundleId || 'com.example.App',
            signedInIdentity: Boolean(args.signedInIdentity),
            hasOnboarding: Boolean(mobile.publishedAt),
            hasPushTest: Boolean(await store.mobileNotifications.read(ws.id)),
          });
        } else {
          fail(400, 'Choose channel: "website", "ecommerce", or "ios".');
        }
        return okResult(`Generated ${channel} installation guide for "${ws.name}".`, guide);
      }

      case 'verify_channel_installation': {
        requireScope(auth, 'plentychat:read');
        const ws = await pickWorkspace();
        const setup = await getGettingStartedPayload(ws);
        const launcher = await store.launcherVisibility.settings(ws.id);
        const mobile = await store.mobileOnboarding.view(ws.id);
        const kb = await knowledge.catalog(ws.id);
        const expected = typeof args.expectedOrigin === 'string' && args.expectedOrigin.trim()
          ? URL.parse(args.expectedOrigin.trim())?.origin ?? args.expectedOrigin.trim()
          : null;
        const originAllowed = !expected || !widgetOrigins.length || widgetOrigins.includes(expected);
        const siteDetected = Boolean(setup.site);
        const expectedMatched = Boolean(expected && setup.site?.origin === expected);
        const issues = [];
        if (ws.environment === 'developer') issues.push('Developer workspaces cannot be embedded on public websites.');
        if (!originAllowed) issues.push(`Origin ${expected} is not in WIDGET_ALLOWED_ORIGINS (${widgetOrigins.join(', ')}).`);
        if (!launcher.visitors && !launcher.users) issues.push('Launcher visibility is currently disabled for both visitors and signed-in users.');
        if (!siteDetected) issues.push('No live website traffic has loaded embed.js for this workspace yet.');

        return okResult(
          siteDetected
            ? `Live Messenger detected on ${setup.site.origin}.`
            : 'No live Messenger traffic detected yet. Check the diagnostics below.',
          {
            workspace: { id: ws.id, name: ws.name, slug: ws.slug, environment: ws.environment },
            webInstallation: {
              detected: siteDetected,
              detectedSite: setup.site,
              expectedOrigin: expected,
              expectedMatched,
              originAllowed,
              widgetAllowedOrigins: widgetOrigins,
              launcherVisibility: { visitors: launcher.visitors, users: launcher.users, conditionCount: launcher.conditions.length },
            },
            iosReadiness: {
              mobileOnboardingPublished: Boolean(mobile.publishedAt),
              onboardingPages: mobile.draft.pages.length,
              pushTestConfigured: Boolean(await store.mobileNotifications.read(ws.id)),
              helpCenterPublishedArticles: kb.articles.filter(a => a.kind === 'public' && !a.archived && a.publishedCount > 0).length,
            },
            issues,
          },
        );
      }

      case 'configure_mobile_ios': {
        requireWritable();
        requireScope(auth, 'plentychat:setup');
        const ws = await pickWorkspace();
        const result = {};
        if (args.onboardingPages !== undefined) {
          if (!Array.isArray(args.onboardingPages) || args.onboardingPages.length < 2 || args.onboardingPages.length > 6) {
            fail(400, 'Provide between 2 and 6 onboarding pages.');
          }
          const current = await store.mobileOnboarding.view(ws.id);
          const saved = await store.mobileOnboarding.save(ws.id, auth.user.id, {
            revision: current.revision,
            pages: args.onboardingPages,
            permission: args.permission ?? 'notifications',
          });
          result.onboarding = args.publish === false
            ? saved
            : await store.mobileOnboarding.publish(ws.id, auth.user.id, { revision: saved.revision, live: true });
        } else if (typeof args.publish === 'boolean') {
          const current = await store.mobileOnboarding.view(ws.id);
          result.onboarding = await store.mobileOnboarding.publish(ws.id, auth.user.id, {
            revision: current.revision,
            live: args.publish,
          });
        }
        if (args.pushTest && typeof args.pushTest === 'object') {
          result.pushTest = await store.mobileNotifications.save(ws.id, auth.user.id, args.pushTest);
          result.apnsPayload = await store.mobileNotifications.payload(ws);
        }
        return okResult(`Updated iOS mobile onboarding & push configuration for "${ws.name}".`, result);
      }

      case 'manage_integration_keys': {
        const action = args.action || 'status';
        const keyType = args.keyType || 'all';
        if (!['status', 'create', 'rotate'].includes(action)) fail(400, 'Choose action: "status", "create", or "rotate".');
        if (!['event', 'messenger', 'articles', 'all'].includes(keyType)) fail(400, 'Choose keyType: "event", "messenger", "articles", or "all".');
        requireScope(auth, action === 'status' ? 'plentychat:read' : 'plentychat:write');
        if (action !== 'status') requireWritable();
        const ws = await pickWorkspace();
        const existingEvent = await events.keyStatus(ws.id, false);
        const existingMessenger = await events.keyStatus(ws.id, true);
        const existingArticles = await store.articlesApi.keyStatus(ws.id);
        if (action === 'status') {
          return okResult(`Integration key status for "${ws.name}".`, {
            eventKey: existingEvent,
            messengerKey: existingMessenger,
            articlesApiKey: existingArticles,
          });
        }
        const rotate = action === 'rotate';
        const wantEvent = keyType === 'event' || keyType === 'all';
        const wantMessenger = keyType === 'messenger' || keyType === 'all';
        const wantArticles = keyType === 'articles' || keyType === 'all';
        const articlesScope = args.articlesScope || 'write';
        if (wantArticles && !['read', 'write'].includes(articlesScope)) {
          fail(400, 'Choose articlesScope: "read" or "write".');
        }
        // Pre-validate all requested keys BEFORE mutating any key so a partial failure never rotates/discards a live key.
        if (rotate) {
          const missing = [];
          if (wantEvent && !existingEvent) missing.push('event');
          if (wantMessenger && !existingMessenger) missing.push('messenger');
          if (wantArticles && !existingArticles) missing.push('articles');
          if (missing.length) {
            fail(409, `Cannot rotate key(s) that have not been created yet: ${missing.join(', ')}. Create them first or rotate individual key types.`);
          }
        } else if (keyType !== 'all') {
          if (wantEvent && existingEvent) fail(409, 'An Event Tracking Key already exists. Use action "rotate" to replace it.');
          if (wantMessenger && existingMessenger) fail(409, 'A Messenger Identity Key already exists. Use action "rotate" to replace it.');
          if (wantArticles && existingArticles) fail(409, 'An Articles API Key already exists. Use action "rotate" to replace it.');
        }

        const created = {};
        const skipped = [];
        if (wantEvent) {
          if (!rotate && existingEvent) skipped.push({ keyType: 'event', reason: 'Already exists' });
          else created.eventKey = await events.changeKey(ws.id, rotate, false);
        }
        if (wantMessenger) {
          if (!rotate && existingMessenger) skipped.push({ keyType: 'messenger', reason: 'Already exists' });
          else created.messengerKey = await events.changeKey(ws.id, rotate, true);
        }
        if (wantArticles) {
          if (!rotate && existingArticles) skipped.push({ keyType: 'articles', reason: 'Already exists' });
          else created.articlesApiKey = await store.articlesApi.changeKey(ws.id, auth.user.id, { scope: articlesScope, rotate });
        }
        return okResult(
          `${rotate ? 'Rotated' : 'Created'} integration key(s) for "${ws.name}". Store these secrets in your backend environment — they are shown only once.`,
          { ...created, ...(skipped.length && { skipped }) },
        );
      }

      case 'get_getting_started_status': {
        requireScope(auth, 'plentychat:read');
        const ws = await pickWorkspace();
        const payload = await getGettingStartedPayload(ws);
        return okResult(
          `Getting Started for "${payload.workspace.name}": ${payload.completed} of ${payload.total} steps complete.${payload.nextStep ? ` Up next: ${payload.nextStep}.` : ' All steps complete!'}`,
          payload,
        );
      }

      case 'run_getting_started_setup': {
        requireWritable();
        requireScope(auth, 'plentychat:setup');
        const ws = await pickWorkspace();
        const results = {};

        if (typeof args.companyName === 'string' && args.companyName.trim()) {
          await store.workspaceNames.rename(ws.id, auth.user.id, args.companyName.trim());
          await broadcast(ws.id, 'workspace');
          results.companyName = (await accounts.workspaceById(ws.id)).name;
        }
        if (args.messenger && typeof args.messenger === 'object') {
          const m = args.messenger;
          const wsName = (await accounts.workspaceById(ws.id)).name;
          results.messenger = await applyMessengerAppearance(ws, {
            welcomeHeading: m.welcomeHeading,
            cards: m.cards,
            ...(m.brandColor || m.theme || m.launcherSide || m.storefrontOrigin ? {
              brand: {
                name: wsName,
                origin: m.storefrontOrigin || '',
                theme: m.theme,
                side: m.launcherSide,
                actionColor: m.brandColor,
              },
            } : {}),
          });
        }
        if (args.markMessengerInstalled === true) {
          await store.workspaceSetup.update(ws.id, { step: 'messenger-install', choice: 'done' }, await setupContext(ws.id));
          results.messengerInstalled = 'marked_done';
        }
        if (typeof args.supportEmail === 'string' && args.supportEmail.trim()) {
          if (forwarding && ws.environment === 'live' && !mailboxes?.hasImap(ws.id)) {
            await store.emailForwarding.create(ws.id, auth.user.id, args.supportEmail.trim(), forwarding.domain);
            const fwd = await forwardingStatus(ws.id);
            results.email = {
              status: fwd,
              ...(fwd.destination && fwd.testSubject && {
                instructions: emailSetupInstructions(serviceName, fwd.address, fwd.destination, fwd.testSubject),
              }),
            };
          } else {
            results.email = {
              status: mailboxes ? await mailboxes.status(ws.id) : { state: 'unavailable' },
              note: 'Email forwarding requires a hosted live installation with SUPPORT_EMAIL_FORWARDING_ADDRESS configured.',
            };
          }
        }
        if (Array.isArray(args.teammates) && args.teammates.length) {
          results.invites = await sendInvites(ws, auth.user, args.teammates, effectiveOrigin);
        } else if (args.soloTeam === true) {
          await store.workspaceSetup.update(ws.id, { step: 'teammates', choice: 'done' }, await setupContext(ws.id));
          results.teammates = 'solo_marked_done';
        }
        if (args.officeHours && typeof args.officeHours === 'object') {
          results.officeHours = await applyOfficeHours(ws.id, args.officeHours);
        }
        if (args.helpArticle && typeof args.helpArticle === 'object') {
          results.helpArticle = await createOrPublishArticle(ws.id, auth.user.id, {
            title: args.helpArticle.title,
            description: args.helpArticle.description || '',
            body: args.helpArticle.body,
            collectionName: args.helpArticle.collectionName,
            publish: args.helpArticle.publish !== false,
          });
        }
        if (args.aiAgent && typeof args.aiAgent === 'object') {
          results.aiAgent = await applyAiAgentConfig(ws, auth.user.id, {
            ...args.aiAgent,
            syncHelpCenter: args.aiAgent.syncHelpCenter !== false,
          });
        }
        if (args.runTestConversation === true) {
          const { convId } = await createVerifiedTestChat(ws.id, auth.user.id, {
            name: 'Test Customer',
            email: 'test-customer@example.test',
            message: `Hi! Testing our ${serviceName} Getting Started setup.`,
            reply: `Hi! Your ${serviceName} inbox and Messenger are working cleanly.`,
            resolve: args.resolveTestConversation !== false,
          });
          results.testConversation = {
            conversationId: convId,
            resolved: args.resolveTestConversation !== false,
          };
        }

        const updated = await getGettingStartedPayload(await accounts.workspaceById(ws.id));
        return okResult(
          `Updated Getting Started for "${updated.workspace.name}": ${updated.completed} of ${updated.total} steps complete.`,
          { applied: results, gettingStarted: updated },
        );
      }

      case 'set_company_name': {
        requireWritable();
        requireScope(auth, 'plentychat:write');
        const ws = await pickWorkspace();
        await store.workspaceNames.rename(ws.id, auth.user.id, args.name);
        await broadcast(ws.id, 'workspace');
        const gettingStarted = await getGettingStartedPayload(await accounts.workspaceById(ws.id));
        return okResult(`Renamed workspace to "${gettingStarted.workspace.name}".`, gettingStarted);
      }

      case 'configure_messenger_appearance': {
        requireWritable();
        requireScope(auth, 'plentychat:write');
        const ws = await pickWorkspace();
        const updated = await applyMessengerAppearance(ws, args);
        return okResult(`Updated Messenger appearance for "${ws.name}".`, {
          updated,
          gettingStarted: await getGettingStartedPayload(ws),
        });
      }

      case 'configure_ai_agent': {
        requireWritable();
        requireScope(auth, 'plentychat:write');
        const ws = await pickWorkspace();
        const result = await applyAiAgentConfig(ws, auth.user.id, args);
        return okResult(`Updated AI Agent "${result.agent.name}" (status: ${result.agent.status}).`, {
          ...result,
          gettingStarted: await getGettingStartedPayload(ws),
        });
      }

      case 'configure_support_email': {
        const action = args.action || 'status';
        if (!['status', 'setup_forwarding', 'disconnect_forwarding', 'update_settings'].includes(action)) {
          fail(400, 'Choose action: "status", "setup_forwarding", "disconnect_forwarding", or "update_settings".');
        }
        const hasWriteFields = args.signature !== undefined || args.messengerFallbackMinutes !== undefined;
        const isWrite = action !== 'status' || hasWriteFields;
        requireScope(auth, isWrite ? 'plentychat:write' : 'plentychat:read');
        if (isWrite) requireWritable();
        if (action === 'status' && hasWriteFields) {
          fail(400, 'Use action "update_settings" to modify email signature or Messenger fallback settings.');
        }
        const ws = await pickWorkspace();
        const canForward = Boolean(forwarding && ws.environment === 'live' && !mailboxes?.hasImap(ws.id));

        if (action === 'setup_forwarding') {
          if (ws.environment !== 'live') fail(409, 'Email forwarding is disabled in Developer workspaces.');
          if (!canForward) fail(409, `Email forwarding is not enabled on this ${serviceName} server (configure SUPPORT_EMAIL_FORWARDING_ADDRESS and SUPPORT_EMAIL_FORWARDING_SECRET, or use IMAP).`);
          await store.emailForwarding.create(ws.id, auth.user.id, args.supportAddress, forwarding.domain);
        } else if (action === 'disconnect_forwarding') {
          if (!canForward) fail(409, 'Email forwarding is unavailable for this workspace.');
          const token = forwarding.token(args.destination);
          if (!token) fail(400, 'Provide the workspace forwarding destination address to disconnect.');
          await store.emailForwarding.disconnect(ws.id, auth.user.id, token);
        }

        const mail = mailboxes ? await mailboxes.status(ws.id) : { state: 'none', addresses: [] };
        if (args.signature !== undefined) {
          if (!args.signature || typeof args.signature !== 'object' || Array.isArray(args.signature)) {
            fail(400, 'Provide a valid signature object.');
          }
          const rawAddress = args.signature.address ?? '';
          if (typeof rawAddress !== 'string') fail(400, 'Enter a valid signature address.');
          const sigAddress = rawAddress.trim().toLowerCase();
          if (sigAddress) {
            const wsAddr = workspaceSenders && ws.environment === 'live' ? (await workspaceAddress(ws.id))?.toLowerCase() : null;
            const knownAddresses = new Set([...(mail.addresses || []).map(a => a.toLowerCase()), ...(wsAddr ? [wsAddr] : [])]);
            if (!knownAddresses.has(sigAddress)) {
              fail(400, 'Signature address must be empty (workspace default) or an active support email address in this workspace.');
            }
          }
          const wsName = (await accounts.workspaceById(ws.id)).name;
          await store.emailSettings.saveSignature(ws.id, auth.user.id, sigAddress, {
            brand: args.signature.brand ?? wsName,
            body: args.signature.body ?? '',
            removeLogo: false,
          });
        }
        if (args.messengerFallbackMinutes !== undefined) {
          if (ws.environment !== 'live') fail(409, 'Email fallback is disabled in Developer workspaces.');
          await store.messengerFallback.save(ws.id, auth.user.id, args.messengerFallbackMinutes);
        }

        const fwd = canForward ? await forwardingStatus(ws.id) : { state: 'unavailable' };
        const updatedMail = mailboxes ? await mailboxes.status(ws.id) : { state: 'none' };
        return okResult(
          fwd.state === 'pending'
            ? `Forwarding ready for ${fwd.address} → ${fwd.destination}. Complete the rule in your email provider and send the test email.`
            : `Support email status for "${ws.name}": ${updatedMail.state}.`,
          {
            mailbox: updatedMail,
            forwarding: fwd,
            ...(fwd.state === 'pending' && {
              instructions: emailSetupInstructions(serviceName, fwd.address, fwd.destination, fwd.testSubject),
            }),
            settings: await store.emailSettings.settings(ws.id),
            messengerFallback: await store.messengerFallback.settings(ws.id),
            gettingStarted: await getGettingStartedPayload(ws),
          },
        );
      }

      case 'invite_teammates': {
        if (args.invites !== undefined && !Array.isArray(args.invites)) {
          fail(400, 'Provide invites as an array of { email, name, role, seat } objects.');
        }
        const listOnly = !args.invites || args.invites.length === 0;
        requireScope(auth, listOnly ? 'plentychat:read' : 'plentychat:write');
        if (!listOnly) requireWritable();
        const ws = await pickWorkspace();
        if (!listOnly) {
          for (const rawInvite of args.invites) requirePlainObject(rawInvite, 'invites');
        }
        const created = listOnly ? [] : await sendInvites(ws, auth.user, args.invites, effectiveOrigin);
        const members = (await accounts.members(ws.id)).map(({ id, username, name, role, seat }) => ({ id, username, name, role, seat }));
        return okResult(
          created.length ? `Created ${created.filter(i => !i.alreadyMember).length} teammate invite link(s).` : `${members.length} teammate(s) in "${ws.name}".`,
          { members, invites: created, gettingStarted: await getGettingStartedPayload(ws) },
        );
      }

      case 'configure_office_hours': {
        requireWritable();
        requireScope(auth, 'plentychat:write');
        const ws = await pickWorkspace();
        const saved = await applyOfficeHours(ws.id, args);
        return okResult(`Saved office hours for "${ws.name}".`, {
          officeHours: saved,
          gettingStarted: await getGettingStartedPayload(ws),
        });
      }

      case 'save_help_article': {
        const action = args.action || 'publish';
        if (!['list', 'create_collection', 'save', 'publish', 'publish_drafts'].includes(action)) {
          fail(400, 'Choose action: "list", "create_collection", "save", "publish", or "publish_drafts".');
        }
        requireScope(auth, action === 'list' ? 'plentychat:read' : 'plentychat:write');
        if (action !== 'list') requireWritable();
        const ws = await pickWorkspace();

        if (action === 'list') {
          const catalog = await knowledge.catalog(ws.id);
          const centers = await mapInOrder(catalog.centers, async ({ id, name, slug, enabled, languages }) => ({
            id, name, slug, enabled, languages,
            redirectsCount: (await knowledge.redirectSettings(ws, id)).redirects.length,
          }));
          return okResult(`Found ${catalog.articles.length} article(s) across ${catalog.centers.length} Help Center(s).`, {
            centers,
            collections: catalog.groups.filter(g => g.centerId !== null),
            articles: catalog.articles.map(({ id, kind, title, archived, publishedCount, primaryLocale }) => ({
              id, kind, title, archived: Boolean(archived), primaryLocale, published: publishedCount > 0, publishedCount,
            })),
          });
        }

        if (action === 'create_collection') {
          const centerId = args.centerId !== undefined && args.centerId !== null
            ? positiveInt(args.centerId, 'centerId')
            : (await primaryHelpCenter(ws.id))?.id;
          if (!centerId) fail(404, 'No Help Center exists in this workspace.');
          const group = await knowledge.saveGroup(ws.id, undefined, {
            centerId,
            parentId: null,
            name: args.title,
            description: args.description || '',
            position: 0,
          });
          await broadcast(ws.id, 'knowledge');
          return okResult(`Created Help Center collection "${group.name}".`, { collection: group });
        }

        if (action === 'publish_drafts') {
          if (args.articleIds !== undefined && !Array.isArray(args.articleIds)) {
            fail(400, 'Provide articleIds as an array of numeric article IDs.');
          }
          const catalog = await knowledge.catalog(ws.id);
          const publicArticles = catalog.articles.filter(a => a.kind === 'public' && !a.archived);
          let requestedIds = null;
          if (Array.isArray(args.articleIds) && args.articleIds.length) {
            requestedIds = new Set(args.articleIds.map(item => positiveInt(item, 'articleIds entry')));
          }
          const targets = requestedIds
            ? publicArticles.filter(a => requestedIds.has(a.id))
            : publicArticles.filter(a => !(a.publishedCount > 0));
          const primaryCenter = await primaryHelpCenter(ws.id);
          const published = [];
          const skipped = [];
          for (const item of targets) {
            try {
              let full = await knowledge.article(ws.id, item.id);
              const unpublished = full.translations.filter(t => !t.publishedAt);
              if (!unpublished.length) continue;
              const placements = full.placements.length
                ? full.placements
                : primaryCenter ? [{ centerId: primaryCenter.id, collectionId: null, position: 0 }] : [];
              const localesPublished = [];
              for (const trans of unpublished) {
                if (!trans?.body?.trim()) {
                  skipped.push({ id: item.id, locale: trans?.locale, title: item.title, reason: 'Empty body' });
                  continue;
                }
                try {
                  const saved = await knowledge.saveArticle(ws.id, auth.user.id, item.id, {
                    action: 'publish',
                    kind: 'public',
                    locale: trans.locale,
                    title: trans.title,
                    description: trans.description || '',
                    body: trans.body,
                    placements,
                    revision: full.revision,
                  });
                  full = { ...full, revision: saved.revision };
                  localesPublished.push(trans.locale);
                } catch (error) {
                  skipped.push({
                    id: item.id,
                    locale: trans.locale,
                    title: item.title,
                    reason: error.status ? error.message : 'Unexpected error.',
                  });
                }
              }
              if (localesPublished.length) {
                published.push({ id: item.id, title: item.title, locales: localesPublished });
              }
            } catch (error) {
              skipped.push({
                id: item.id,
                title: item.title,
                reason: error.status ? error.message : 'Unexpected error.',
              });
            }
          }
          await broadcast(ws.id, 'knowledge');
          if (published.length) store.aiKnowledge.scheduleHelpCenterSync(ws.id);
          return okResult(`Published ${published.length} draft Help Center article(s).`, {
            published,
            skipped,
            gettingStarted: await getGettingStartedPayload(ws),
          });
        }

        const saved = await createOrPublishArticle(ws.id, auth.user.id, {
          articleId: args.articleId,
          kind: args.kind,
          locale: args.locale || 'en',
          title: args.title,
          description: args.description,
          body: args.body,
          centerId: args.centerId,
          collectionId: args.collectionId,
          collectionName: args.collectionName,
          tags: args.tags,
          publish: action === 'publish',
        });
        return okResult(
          `${action === 'publish' ? 'Published' : 'Saved draft'} article #${saved.id}.`,
          { article: saved, gettingStarted: await getGettingStartedPayload(ws) },
        );
      }

      case 'run_test_conversation': {
        requireWritable();
        requireScope(auth, 'plentychat:setup');
        const ws = await pickWorkspace();
        const customerName = args.customerName === undefined
          ? 'Test Customer'
          : (typeof args.customerName === 'string' ? args.customerName.trim() : '');
        if (!customerName || customerName.length > 80 || /[\u0000-\u001f\u007f]/.test(customerName)) {
          fail(400, 'Enter a customerName of 1 to 80 characters.');
        }
        const rawCustomerEmail = args.customerEmail === undefined ? 'test-customer@example.test' : args.customerEmail;
        const customerEmail = accountEmail(rawCustomerEmail);
        if (!customerEmail) fail(400, 'Enter a valid customerEmail address.');
        const customerMessage = args.customerMessage === undefined
          ? `Hi! Testing our new ${serviceName} Messenger setup.`
          : (typeof args.customerMessage === 'string' ? args.customerMessage.trim() : '');
        if (!customerMessage || customerMessage.length > 4000 || customerMessage.includes('\0')) {
          fail(400, 'Enter a customerMessage of 1 to 4,000 characters.');
        }
        const agentReply = args.agentReply === undefined
          ? `Hi there! Your ${serviceName} live chat is connected and ready for customers.`
          : (typeof args.agentReply === 'string' ? args.agentReply.trim() : '');
        if (!agentReply || agentReply.length > 4000 || agentReply.includes('\0')) {
          fail(400, 'Enter an agentReply of 1 to 4,000 characters.');
        }
        const { convId, thread } = await createVerifiedTestChat(ws.id, auth.user.id, {
          name: customerName,
          email: customerEmail,
          message: customerMessage,
          reply: agentReply,
          resolve: args.resolve !== false,
        });
        const gettingStarted = await getGettingStartedPayload(ws);
        return okResult(
          `Completed test conversation #${convId} and verified first-reply (${gettingStarted.completed}/${gettingStarted.total} steps complete).`,
          {
            conversation: {
              id: convId,
              status: thread.status,
              messages: thread.messages.map(({ id, sender, body, authorName }) => ({ id, sender, body, authorName })),
              deskUrl: `${effectiveOrigin}/desk?workspace=${ws.id}`,
            },
            gettingStarted,
          },
        );
      }

      case 'update_getting_started_step': {
        requireWritable();
        requireScope(auth, 'plentychat:setup');
        const ws = await pickWorkspace();
        const input = {};
        if (args.step !== undefined) {
          input.step = args.step;
          input.choice = args.choice ?? null;
        }
        if (args.hidden !== undefined) input.hidden = args.hidden;
        await store.workspaceSetup.update(ws.id, input, await setupContext(ws.id));
        const updated = await getGettingStartedPayload(ws);
        return okResult(`Updated Getting Started guide (${updated.completed}/${updated.total} complete).`, updated);
      }

      case 'configure_team_and_routing': {
        requireWritable();
        requireScope(auth, 'plentychat:write');
        const ws = await pickWorkspace();
        const applied = { teams: [], policies: [], slas: [] };
        if (Array.isArray(args.teams)) {
          for (const rawTeam of args.teams) requirePlainObject(rawTeam, 'teams');
          const existing = await inboxTeams.list(ws.id);
          for (const team of args.teams) {
            let match = null;
            if (team.id !== undefined && team.id !== null) {
              const teamId = positiveInt(team.id, 'team id');
              match = existing.find(t => t.id === teamId);
              if (!match) fail(404, `Team inbox #${teamId} not found.`);
            } else {
              match = existing.find(t => t.name.toLowerCase() === String(team.name || '').trim().toLowerCase()) || null;
            }
            const members = Array.isArray(team.memberIds) ? team.memberIds : (match?.members ?? [auth.user.id]);
            applied.teams.push(await inboxTeams.save(ws.id, match?.id ?? null, { name: team.name, members }, auth.user.id));
          }
        }
        if (args.routingDefaults && typeof args.routingDefaults === 'object') {
          const currentDefaults = (await store.routing.configuration(ws.id, auth.user.id, true)).defaults;
          const d = args.routingDefaults;
          applied.routingDefaults = (await store.routing.save(ws.id, auth.user.id, {
            defaults: {
              chatTeamId: d.chatTeamId !== undefined ? d.chatTeamId : (currentDefaults?.chatTeamId ?? null),
              emailTeamId: d.emailTeamId !== undefined ? d.emailTeamId : (currentDefaults?.emailTeamId ?? null),
              chatWrapSeconds: d.chatWrapSeconds !== undefined ? d.chatWrapSeconds : (currentDefaults?.chatWrapSeconds ?? 0),
              emailWrapSeconds: d.emailWrapSeconds !== undefined ? d.emailWrapSeconds : (currentDefaults?.emailWrapSeconds ?? 0),
            },
          })).defaults;
        }
        if (Array.isArray(args.teamPolicies)) {
          for (const rawPolicy of args.teamPolicies) requirePlainObject(rawPolicy, 'teamPolicies');
          for (const policy of args.teamPolicies) {
            const teamId = positiveInt(policy.teamId, 'teamId');
            await store.routing.save(ws.id, auth.user.id, {
              policy: {
                teamId,
                algorithm: policy.algorithm,
                reassignAway: Boolean(policy.reassignAway),
                requiredSkill: policy.requiredSkill || '',
                showQueuePosition: Boolean(policy.showQueuePosition),
              },
            });
            applied.policies.push({ ...policy, teamId });
          }
        }
        if (Array.isArray(args.slaPolicies)) {
          for (const rawSla of args.slaPolicies) requirePlainObject(rawSla, 'slaPolicies');
          const existingSlas = await store.sla.catalog(ws.id);
          for (const policy of args.slaPolicies) {
            let match = null;
            if (policy.id !== undefined && policy.id !== null) {
              const slaId = positiveInt(policy.id, 'SLA policy id');
              match = existingSlas.find(p => p.id === slaId);
              if (!match) fail(404, `SLA policy #${slaId} not found.`);
            } else {
              match = existingSlas.find(p => p.name.toLowerCase() === String(policy.name || '').trim().toLowerCase()) || null;
            }
            applied.slas.push(await store.sla.writePolicy(ws.id, match?.id ?? null, {
              name: policy.name,
              first: policy.first,
              next: policy.next,
              close: policy.close ?? null,
              officeHours: policy.officeHours !== false,
              pauseWaiting: policy.pauseWaiting !== false,
              pauseSnoozed: policy.pauseSnoozed !== false,
            }));
          }
        }
        await broadcast(ws.id);
        return okResult(`Updated teams, routing, and SLA policies for "${ws.name}".`, {
          applied,
          teams: await inboxTeams.list(ws.id),
          routing: (await store.routing.configuration(ws.id, auth.user.id, true)).defaults,
          slaPolicies: await store.sla.catalog(ws.id),
        });
      }

      case 'manage_saved_replies': {
        if (args.replies !== undefined && !Array.isArray(args.replies)) {
          fail(400, 'Provide replies as an array of { title, body } objects.');
        }
        const listOnly = !args.replies || args.replies.length === 0;
        requireScope(auth, listOnly ? 'plentychat:read' : 'plentychat:write');
        if (!listOnly) requireWritable();
        const ws = await pickWorkspace();
        const created = [];
        for (const rawItem of args.replies || []) {
          const item = requirePlainObject(rawItem, 'replies');
          const title = String(item.title || '').trim();
          const body = String(item.body || '').trim();
          if (!title || title.length > 80) fail(400, 'Enter a saved reply title of 1 to 80 characters.');
          if (!body || body.length > replyTextLimit) fail(400, 'Enter saved reply body text of 1 to 20,000 characters.');
          const ownerId = item.visibility === 'personal' ? auth.user.id : null;
          const record = await savedReplies.create(ws.id, ownerId, title, body);
          created.push(record || { title, skipped: true, reason: 'Already exists' });
        }
        if (created.length) {
          store.aiKnowledge.scheduleSavedRepliesSync(ws.id);
          await broadcast(ws.id, 'saved-replies');
        }
        const replies = await savedReplies.list(ws.id, auth.user.id);
        return okResult(
          created.length ? `Processed ${created.length} saved reply item(s).` : `Found ${replies.length} saved reply(s).`,
          { created, replies },
        );
      }

      case 'intercom_probe': {
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        const token = typeof args.token === 'string' ? args.token.trim() : '';
        if (!token) fail(400, 'Provide your Intercom Access Token.');
        const region = args.region || 'us';
        const preview = await store.intercomImport.probeApi({ token, region });

        let teammateMapping = null;
        const client = createIntercomClient({ token, region, apiBaseOverride: intercomApiBase });
        try {
          const admins = await client.listAdmins();
          const localMembers = await accounts.members(ws.id);
          const localNames = new Set(localMembers.map(m => m.name.trim().toLowerCase()));
          const localHandles = new Set(localMembers.map(m => m.username.trim().toLowerCase()));
          const matched = [];
          const unmatched = [];
          for (const admin of admins) {
            if (admin.type === 'bot' || (admin.away_mode_enabled === undefined && !admin.email && !admin.name)) continue;
            const normalizedEmail = accountEmail(admin.email);
            const emailMatch = normalizedEmail ? await accounts.emailUser(normalizedEmail) : null;
            const isEmailMember = emailMatch ? Boolean(await accounts.member(ws.id, emailMatch.id)) : false;
            const emailPrefix = normalizedEmail ? normalizedEmail.split('@')[0] : '';
            const nameKey = String(admin.name || '').trim().toLowerCase();
            const isMatched = isEmailMember || (emailPrefix && localHandles.has(emailPrefix)) || (nameKey && localNames.has(nameKey));
            const entry = {
              intercomId: String(admin.id ?? ''),
              name: admin.name || '',
              email: normalizedEmail || admin.email || '',
            };
            if (isMatched) matched.push(entry);
            else unmatched.push(entry);
          }
          teammateMapping = { matched, unmatched };
        } catch {
          teammateMapping = { note: 'Could not read Intercom /admins list with this token.' };
        } finally {
          client.close();
        }

        return okResult(
          `Connected to Intercom workspace "${preview.workspace.appName}" (${String(preview.workspace.region || region).toUpperCase()}).`,
          { ...preview, teammateMapping },
        );
      }

      case 'intercom_start_api_import': {
        requireWritable();
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        const job = await store.intercomImport.startApiImport(ws, auth.user.id, {
          token: args.token,
          region: args.region || 'us',
          selected: args.selected,
          options: args.options,
        });
        await broadcast(ws.id);
        return okResult(
          `Started Intercom API import job #${job.id} for "${job.sourceLabel}" (${job.region?.toUpperCase() || 'US'}). Poll intercom_get_import_status with jobId ${job.id} to track progress.`,
          { job },
        );
      }

      case 'intercom_get_import_status': {
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        const includeCounts = args.includeCounts === true;
        const cursors = await store.intercomImport.cursors(ws.id);
        const replySync = await store.intercomReplySync.status(ws.id);
        const counts = includeCounts ? {
          conversationCounts: await store.intercomImport.conversationCounts(ws.id),
          attachmentQueues: await store.intercomImport.attachmentQueues(ws.id),
        } : {};
        if (args.jobId !== undefined && args.jobId !== null) {
          const jobId = positiveInt(args.jobId, 'jobId');
          const job = await store.intercomImport.read(ws.id, jobId);
          return okResult(
            `Intercom import job #${job.id}: ${job.state} (phase: ${job.phase}).`,
            { job, cursors, replySync, ...counts },
          );
        }
        const jobs = await store.intercomImport.list(ws.id);
        return okResult(
          jobs.length ? `Latest Intercom import job #${jobs[0].id}: ${jobs[0].state} (${jobs[0].phase}).` : 'No Intercom import jobs found for this workspace.',
          { jobs, cursors, replySync, ...counts },
        );
      }

      case 'intercom_cancel_import': {
        requireWritable();
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        const jobId = positiveInt(args.jobId, 'jobId');
        const job = await store.intercomImport.cancelJob(ws.id, jobId);
        return okResult(`Canceled Intercom import job #${job.id}. Saved resume cursors remain intact.`, { job });
      }

      case 'intercom_import_bundle': {
        requireWritable();
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        if (!args.bundle && typeof args.csv !== 'string') {
          fail(400, 'Provide either a structured Intercom JSON "bundle" or a "csv" string.');
        }
        const job = await store.intercomImport.runBundleImport(ws, auth.user.id, {
          ...(args.bundle && { bundle: args.bundle }),
          ...(typeof args.csv === 'string' && { csv: args.csv, csvKind: args.csvKind || 'auto' }),
          ...(typeof args.usageCsv === 'string' && { usageCsv: args.usageCsv }),
          ...(args.sourceLabel && { sourceLabel: args.sourceLabel }),
          ...(args.selected && { selected: args.selected }),
          ...(args.options && { options: args.options }),
        });
        store.aiKnowledge.scheduleHelpCenterSync(ws.id);
        store.aiKnowledge.scheduleSavedRepliesSync(ws.id);
        store.aiKnowledge.scheduleInternalArticlesSync(ws.id);
        await broadcast(ws.id);
        return okResult(
          `Completed Intercom bundle import job #${job.id} (${job.sourceLabel}).`,
          { job },
        );
      }

      case 'intercom_migration_audit': {
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        const auditResult = await buildMigrationAudit(ws, auth.user.id, effectiveOrigin);
        return okResult(
          auditResult.readyForCutover
            ? `Workspace "${auditResult.workspace.name}" is ready for Intercom cutover (${auditResult.recommendedActions.length} optional check(s) remaining).`
            : `Migration audit found ${auditResult.blockers.length} blocker(s) and ${auditResult.recommendedActions.length} recommended action(s) before cutover.`,
          auditResult,
        );
      }

      case 'generate_intercom_cutover_guide': {
        requireScope(auth, 'plentychat:migrate');
        const ws = await pickWorkspace();
        const guide = buildIntercomCutoverGuide({
          origin: effectiveOrigin,
          apiOrigin: effectiveApiOrigin,
          serviceName,
          workspace: ws,
          helpCenterSlug: (await primaryHelpCenter(ws.id))?.slug || 'support',
          channels: args.channels || ['website'],
          customHelpDomain: args.customHelpDomain || '',
        });
        return okResult(`Generated Intercom cutover guide for "${ws.name}".`, guide);
      }

      default:
        fail(404, `Unknown tool: ${name}.`);
    }
  }

  async function readResource(uri, auth, origin, session, checkAccess = checkWorkspaceAccess) {
    requireScope(auth, 'plentychat:read');
    const ws = await resolveWorkspace(auth, {}, session, checkAccess);
    const effectiveOrigin = (appOrigin || origin || 'http://127.0.0.1:3000').replace(/\/+$/, '');
    const effectiveApiOrigin = (apiOrigin || effectiveOrigin).replace(/\/+$/, '');
    const helpCenterSlug = (await primaryHelpCenter(ws.id))?.slug || 'support';
    const normalizedUri = uri.startsWith('bettercom://') ? 'plentychat://' + uri.slice('bettercom://'.length) : uri;
    let payload;
    if (normalizedUri === 'plentychat://workspace/overview') {
      payload = await buildOverview(ws, auth.user.id, effectiveOrigin);
    } else if (normalizedUri === 'plentychat://workspace/getting-started') {
      payload = await getGettingStartedPayload(ws);
    } else if (normalizedUri === 'plentychat://guides/channels') {
      const mobile = await store.mobileOnboarding.view(ws.id);
      const push = await store.mobileNotifications.read(ws.id);
      payload = {
        website: buildWebsiteGuide({ origin: effectiveOrigin, apiOrigin: effectiveApiOrigin, serviceName, workspace: ws, helpCenterSlug, platform: 'html', signedInIdentity: true, widgetAllowedOrigins: widgetOrigins }),
        ecommerce: buildEcommerceGuide({ origin: effectiveOrigin, apiOrigin: effectiveApiOrigin, serviceName, workspace: ws, helpCenterSlug, platform: 'shopify', signedInIdentity: true, widgetAllowedOrigins: widgetOrigins }),
        ios: buildIosGuide({ origin: effectiveOrigin, apiOrigin: effectiveApiOrigin, serviceName, workspace: ws, helpCenterSlug, framework: 'swiftui', signedInIdentity: true, hasOnboarding: Boolean(mobile.publishedAt), hasPushTest: Boolean(push) }),
      };
    } else if (normalizedUri === 'plentychat://guides/intercom-migration') {
      payload = buildIntercomCutoverGuide({ origin: effectiveOrigin, apiOrigin: effectiveApiOrigin, serviceName, workspace: ws, helpCenterSlug, channels: ['website', 'ecommerce', 'ios'] });
    } else if (normalizedUri === 'plentychat://workspace/migration-audit') {
      requireScope(auth, 'plentychat:migrate');
      payload = await buildMigrationAudit(ws, auth.user.id, effectiveOrigin);
    } else {
      fail(404, `Resource not found: ${uri}`);
    }
    return {
      contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(payload, null, 2) }],
    };
  }

  async function handleMessage(message, { auth, origin, session, checkAccess }) {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      return {
        response: { jsonrpc: '2.0', id: message?.id ?? null, error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request.' } },
      };
    }
    const { id, method, params } = message;
    const isNotification = id === undefined;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled' || method === 'notifications/roots/list_changed') {
      return { response: null };
    }
    if (method === 'ping') {
      return { response: isNotification ? null : { jsonrpc: '2.0', id, result: {} } };
    }
    if (method === 'initialize') {
      const requested = typeof params?.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      const created = createSession(auth, protocolVersion);
      return {
        sessionId: created.id,
        response: isNotification ? null : {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
              prompts: { listChanged: false },
              resources: { subscribe: false, listChanged: false },
            },
            serverInfo: {
              name: `${serviceName.toLowerCase().replace(/[^a-z0-9-]+/g, '-')}-claude-connector`,
              title: `${serviceName} Claude Connector`,
              version: '1.0.0',
            },
            instructions,
          },
        },
      };
    }
    if (method === 'tools/list') {
      return { response: isNotification ? null : { jsonrpc: '2.0', id, result: { tools } } };
    }
    if (method === 'tools/call') {
      const toolName = params?.name;
      if (typeof toolName !== 'string' || !tools.some(t => t.name === toolName)) {
        return { response: isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool "${toolName}".` } } };
      }
      try {
        const result = await executeTool(toolName, params?.arguments, auth, origin, session, checkAccess);
        return { response: isNotification ? null : { jsonrpc: '2.0', id, result } };
      } catch (error) {
        if (!error.status) console.error('Claude connector tool error:', toolName, error);
        return { response: isNotification ? null : { jsonrpc: '2.0', id, result: errResult(error.status ? error.message : 'An unexpected error occurred.') } };
      }
    }
    if (method === 'prompts/list') {
      return { response: isNotification ? null : { jsonrpc: '2.0', id, result: { prompts } } };
    }
    if (method === 'prompts/get') {
      const promptName = params?.name;
      if (typeof promptName !== 'string') {
        return { response: isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32602, message: 'Provide a prompt name.' } } };
      }
      try {
        const result = renderPromptMessages(serviceName, promptName, asObject(params?.arguments));
        return { response: isNotification ? null : { jsonrpc: '2.0', id, result } };
      } catch (error) {
        return { response: isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32602, message: error.status ? error.message : 'An unexpected error occurred.' } } };
      }
    }
    if (method === 'resources/list') {
      return { response: isNotification ? null : { jsonrpc: '2.0', id, result: { resources } } };
    }
    if (method === 'resources/templates/list') {
      return { response: isNotification ? null : { jsonrpc: '2.0', id, result: { resourceTemplates: [] } } };
    }
    if (method === 'resources/read') {
      const uri = params?.uri;
      if (typeof uri !== 'string') {
        return { response: isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32602, message: 'Provide a resource URI.' } } };
      }
      try {
        const result = await readResource(uri, auth, origin, session, checkAccess);
        return { response: isNotification ? null : { jsonrpc: '2.0', id, result } };
      } catch (error) {
        if (!error.status) console.error('Claude connector resource error:', uri, error);
        const safeMessage = error.status ? error.message : 'An unexpected error occurred.';
        return { response: isNotification ? null : { jsonrpc: '2.0', id, error: { code: error.status === 404 ? -32002 : -32603, message: safeMessage } } };
      }
    }
    return {
      response: isNotification ? null : { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } },
    };
  }

  async function handleRpcPayload(payload, { auth, origin, sessionId, checkWorkspaceAccess: reqCheck = checkWorkspaceAccess }) {
    const isBatch = Array.isArray(payload);
    if (isBatch) {
      if (!payload.length) {
        return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Empty JSON-RPC batch.' } } };
      }
      if (payload.length > MAX_BATCH_SIZE) {
        return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32600, message: `Batch exceeds maximum size of ${MAX_BATCH_SIZE} requests.` } } };
      }
    }
    const existingSession = getSession(sessionId, auth);
    const hasInitialize = isBatch ? payload.some(item => item?.method === 'initialize') : payload?.method === 'initialize';
    // Per MCP Streamable HTTP spec: an unrecognized/expired Mcp-Session-Id on non-initialize calls MUST return 404
    // so the client re-initializes cleanly instead of silently mutating the default workspace after a restart.
    if (sessionId && !existingSession && !hasInitialize) {
      return {
        status: 404,
        body: {
          jsonrpc: '2.0',
          id: isBatch ? null : (payload?.id ?? null),
          error: { code: -32001, message: 'MCP session expired or not found. Re-initialize the session.' },
        },
      };
    }

    if (isBatch) {
      const responses = [];
      let newSessionId = existingSession?.id || null;
      let activeSession = existingSession;
      for (const item of payload) {
        const outcome = await handleMessage(item, { auth, origin, session: activeSession, checkAccess: reqCheck });
        if (outcome.sessionId) {
          newSessionId = outcome.sessionId;
          activeSession = getSession(newSessionId, auth);
        }
        if (outcome.response) responses.push(outcome.response);
      }
      if (!responses.length) return { status: 202, body: null, sessionId: newSessionId };
      return { status: 200, body: responses, sessionId: newSessionId };
    }
    const outcome = await handleMessage(payload, { auth, origin, session: existingSession, checkAccess: reqCheck });
    if (!outcome.response) return { status: 202, body: null, sessionId: outcome.sessionId || existingSession?.id || null };
    return { status: 200, body: outcome.response, sessionId: outcome.sessionId || existingSession?.id || null };
  }

  return {
    tools,
    prompts,
    resources,
    handleRpcPayload,
    getSession,
    deleteSession,
    executeTool,
  };
}
