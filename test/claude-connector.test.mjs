import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { selfHosted } from '../edition.mjs';
import { configureAiProviders } from '../ai-providers.mjs';
import { configureEmailForwarding, forwardingTestSubject } from '../email-forwarding.mjs';
import { createClaudeMcpServer } from '../claude-connector-mcp.mjs';
import {
  CLAUDE_SCOPES,
  authorizationServerMetadata,
  configureClaudeConnector,
  isAllowedRedirectUri,
  isClaudeCimdClientId,
  normalizeScopes,
  protectedResourceMetadata,
  renderClaudeAuthPage,
  wwwAuthenticateHeader,
} from '../claude-connector-oauth.mjs';

const ORIGIN = 'https://plentychat.example.test';

function makePkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

async function createTestHarness(t, { demoAi = true, withForwarding = true } = {}) {
  const aiConfig = configureAiProviders({ SUPPORT_AI_SECRET_KEY: randomBytes(32).toString('base64url') }, demoAi);
  const store = await openStore(
    ':memory:',
    { username: 'owner', name: 'Workspace Owner', workspaceName: 'Support Workspace' },
    false,
    {},
    undefined,
    undefined,
    null,
    null,
    [],
    undefined,
    {},
    aiConfig,
  );
  t.after(() => store.close());

  const forwarding = withForwarding
    ? configureEmailForwarding('inbound@mail.plentychat.example.test', randomBytes(32).toString('base64url'))
    : null;

  const forwardingStatus = async workspaceId => {
    if (!forwarding) return { state: 'unavailable' };
    const record = await store.emailForwarding.get(workspaceId);
    if (!record) return { state: 'available' };
    return {
      state: record.verifiedAt == null ? 'pending' : 'verified',
      address: record.address,
      destination: forwarding.destination(record.token),
      verifiedAt: record.verifiedAt,
      ...(record.verifiedAt == null && { testSubject: forwardingTestSubject(record.testCode) }),
    };
  };

  const mailboxes = {
    hasImap: () => false,
    status: async workspaceId => {
      const record = await store.emailForwarding.get(workspaceId);
      if (record?.verifiedAt != null) return { state: 'connected', address: record.address, addresses: [record.address] };
      if (record) return { state: 'awaiting-forwarding', address: null, addresses: [] };
      return { state: 'disconnected', address: null, addresses: [] };
    },
  };

  const mcp = createClaudeMcpServer({
    store,
    mailboxes,
    forwarding,
    forwardingStatus,
    appOrigin: ORIGIN,
    apiOrigin: 'https://api.plentychat.example.test',
    serviceName: 'PlentyChat',
  });

  const { token } = await store.claudeConnector.createPersonalToken(1, 1, {
    name: 'Test Owner Token',
    allOwned: true,
  });
  const auth = await store.claudeConnector.authenticateBearer(token);

  async function callTool(name, args = {}, overrideAuth = auth, sessionId = '') {
    const res = await mcp.handleRpcPayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }, { auth: overrideAuth, origin: ORIGIN, sessionId });
    return res.body.result;
  }

  return { store, mcp, auth, token, forwarding, callTool };
}

test('OAuth metadata, redirect allowlist, CIMD detection, and scope normalization follow MCP & Claude specs', () => {
  const cfg = configureClaudeConnector({ SUPPORT_CLAUDE_REDIRECT_HOSTS: 'mcp.internal.example' });
  assert.equal(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback', cfg), true);
  assert.equal(isAllowedRedirectUri('https://claude.com/api/mcp/auth_callback', cfg), true);
  assert.equal(isAllowedRedirectUri('http://127.0.0.1:49152/callback', cfg), true);
  assert.equal(isAllowedRedirectUri('http://localhost:8080/cb', cfg), true);
  assert.equal(isAllowedRedirectUri('https://mcp.internal.example/oauth/cb', cfg), true);
  assert.equal(isAllowedRedirectUri('https://evil.example/callback', cfg), false);
  assert.equal(isAllowedRedirectUri('javascript:alert(1)', cfg), false);
  assert.equal(isAllowedRedirectUri('https://claude.ai/api/mcp/auth_callback#frag', cfg), false);

  assert.equal(isClaudeCimdClientId('https://claude.ai/oauth/mcp-oauth-client-metadata', cfg), true);
  assert.equal(isClaudeCimdClientId('https://evil.example/client.json', cfg), false);

  assert.equal(normalizeScopes(''), CLAUDE_SCOPES.join(' '));
  assert.equal(normalizeScopes('claudeai'), CLAUDE_SCOPES.join(' '));
  assert.equal(normalizeScopes('plentychat:read plentychat:setup'), 'plentychat:read plentychat:setup');
  assert.equal(normalizeScopes('bettercom:read bettercom:migrate'), 'plentychat:read plentychat:migrate');
  assert.throws(() => normalizeScopes('plentychat:read bogus:scope'), { status: 400 });

  const prm = protectedResourceMetadata(ORIGIN, 'PlentyChat');
  assert.equal(prm.resource, `${ORIGIN}/mcp`);
  assert.equal(prm.resource_documentation, selfHosted() ? 'https://plentychat.co/claude' : `${ORIGIN}/claude`);
  assert.deepEqual(prm.authorization_servers, [ORIGIN]);

  const loginHtml = renderClaudeAuthPage({
    mode: 'login',
    clientName: 'Claude',
    hasGoogle: true,
    request: { response_type: 'code', client_id: 'plentychat-claude', redirect_uri: 'https://claude.ai/api/mcp/auth_callback' },
  });
  assert.match(loginHtml, /name="action" value="google-login"/);
  // Only plentychat.co has open sign-up and the privacy page.
  assert.equal(/href="\/desk#signup"/.test(loginHtml), !selfHosted());
  assert.equal(/href="\/privacy\/claude"/.test(loginHtml), !selfHosted());

  const asm = authorizationServerMetadata(ORIGIN);
  assert.equal(asm.authorization_endpoint, `${ORIGIN}/oauth/claude/authorize`);
  assert.equal(asm.token_endpoint, `${ORIGIN}/oauth/claude/token`);
  assert.equal(asm.registration_endpoint, `${ORIGIN}/oauth/claude/register`);
  assert.equal(asm.client_id_metadata_document_supported, true);

  const wwwAuth = wwwAuthenticateHeader(ORIGIN);
  assert.match(wwwAuth, /resource_metadata="https:\/\/plentychat\.example\.test\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test('OAuth 2.1 DCR, PKCE S256, CIMD, refresh rotation, replay revocation, and workspace scoping', async t => {
  const { store } = await createTestHarness(t);
  const connector = store.claudeConnector;

  // Dynamic Client Registration
  const client = await connector.registerClient({
    client_name: 'Claude Desktop',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
    token_endpoint_auth_method: 'none',
  });
  assert.match(client.client_id, /^bcm_client_/);

  // Authorize + PKCE S256
  const pkce = makePkce();
  const parsed = await connector.parseAuthorizeRequest(new URLSearchParams({
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state: 'state-12345',
    scope: 'plentychat:read plentychat:setup',
    resource: `${ORIGIN}/mcp`,
  }), ORIGIN);
  const { code } = await connector.issueCode({
    client: parsed.client,
    userId: 1,
    workspaceId: 1,
    allOwned: false,
    scope: parsed.request.scope,
    redirectUri: parsed.request.redirect_uri,
    codeChallenge: parsed.request.code_challenge,
    resource: parsed.request.resource,
  });

  // Wrong PKCE verifier fails
  const wrongPkce = await connector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code,
    code_verifier: 'wrong-verifier-value-that-is-at-least-forty-three-characters-long',
  }), '', ORIGIN);
  assert.equal(wrongPkce.error, 'invalid_grant');

  // Correct PKCE verifier succeeds
  const tokens = await connector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code,
    code_verifier: pkce.verifier,
    resource: `${ORIGIN}/mcp`,
  }), '', ORIGIN);
  assert.match(tokens.access_token, /^bcmc_/);
  assert.match(tokens.refresh_token, /^bcmr_/);

  const authenticated = await connector.authenticateBearer(tokens.access_token);
  assert.equal(authenticated.user.id, 1);
  assert.equal(authenticated.allOwned, false);
  assert.equal(authenticated.scopes.has('plentychat:setup'), true);
  assert.equal(authenticated.scopes.has('plentychat:migrate'), false);

  // Refresh token rotation
  const rotated = await connector.exchangeToken(new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: client.client_id,
    refresh_token: tokens.refresh_token,
  }), '', ORIGIN);
  assert.match(rotated.access_token, /^bcmc_/);
  assert.notEqual(rotated.refresh_token, tokens.refresh_token);

  // Replay of already-rotated refresh token revokes the entire grant family
  const replay = await connector.exchangeToken(new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: client.client_id,
    refresh_token: tokens.refresh_token,
  }), '', ORIGIN);
  assert.equal(replay.error, 'invalid_grant');
  assert.equal(await connector.authenticateBearer(rotated.access_token), null);

  // CIMD client without DCR works directly
  const cimdPkce = makePkce();
  const cimdParsed = await connector.parseAuthorizeRequest(new URLSearchParams({
    response_type: 'code',
    client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: cimdPkce.challenge,
    code_challenge_method: 'S256',
    scope: 'claudeai',
  }), ORIGIN);
  assert.equal(cimdParsed.client.cimd, true);
  const cimdIssued = await connector.issueCode({
    client: cimdParsed.client,
    userId: 1,
    workspaceId: 1,
    allOwned: true,
    scope: cimdParsed.request.scope,
    redirectUri: cimdParsed.request.redirect_uri,
    codeChallenge: cimdParsed.request.code_challenge,
    resource: cimdParsed.request.resource,
  });
  const cimdTokens = await connector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code: cimdIssued.code,
    code_verifier: cimdPkce.verifier,
  }), '', ORIGIN);
  assert.match(cimdTokens.access_token, /^bcmc_/);

  // Revoking code replay revokes tokens
  const codeReplay = await connector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code: cimdIssued.code,
    code_verifier: cimdPkce.verifier,
  }), '', ORIGIN);
  assert.equal(codeReplay.error, 'invalid_grant');
  assert.equal(await connector.authenticateBearer(cimdTokens.access_token), null);
});

test('Claude Connector onboards new customers with no prior chat onto Website, Ecommerce, and iOS', async t => {
  const { store, callTool } = await createTestHarness(t);

  // 1. Ecommerce Store (Shopify) in a brand-new customer workspace
  const shopWsRes = await callTool('create_workspace', { name: 'Nordic Roasters', environment: 'live', select: false });
  assert.equal(shopWsRes.isError, undefined);
  const shopId = shopWsRes.structuredContent.workspace.id;

  const ecomRes = await callTool('setup_customer_channel', {
    workspaceId: shopId,
    channel: 'ecommerce',
    platform: 'shopify',
    companyName: 'Nordic Roasters',
    storefrontOrigin: 'https://nordicroasters.example.test',
    brandColor: '#c2410c',
    signedInIdentity: true,
    supportEmail: 'help@nordicroasters.example.test',
    officeHours: { timezone: 'America/Los_Angeles', expectedMinutes: 30 },
  });
  assert.equal(ecomRes.isError, undefined, JSON.stringify(ecomRes));
  const ecom = ecomRes.structuredContent;
  assert.equal(ecom.ecommerceProvisioned.localOrdersEnabled, true);
  assert.equal(ecom.ecommerceProvisioned.attributesCreated.length, 3);
  assert.equal(ecom.ecommerceProvisioned.customObject.name, 'Order');
  assert.equal(ecom.ecommerceProvisioned.savedRepliesCreated.length, 3);
  assert.equal(ecom.ecommerceProvisioned.articlesPublished.length, 2);
  assert.match(ecom.generatedKeys.eventKey.key, /^evt_/);
  assert.match(ecom.generatedKeys.messengerIdentityKey.key, /^msg_/);
  assert.match(ecom.installGuide.code, /theme\.liquid/);
  assert.match(ecom.installGuide.code, /data-workspace="nordic-roasters"/);
  assert.equal(ecom.emailForwardingSetup.status.state, 'pending');
  assert.ok(ecom.emailForwardingSetup.instructions.testSubject);

  // 2. Website (Next.js)
  const webWsRes = await callTool('create_workspace', { name: 'Acme SaaS', environment: 'live', select: false });
  const webId = webWsRes.structuredContent.workspace.id;
  const webRes = await callTool('setup_customer_channel', {
    workspaceId: webId,
    channel: 'website',
    platform: 'nextjs',
    companyName: 'Acme SaaS',
    storefrontOrigin: 'https://acme.example.test',
    brandColor: '#2563eb',
    languages: ['en', 'es'],
  });
  assert.equal(webRes.isError, undefined, JSON.stringify(webRes));
  assert.match(webRes.structuredContent.installGuide.code, /next\/script/);
  assert.match(webRes.structuredContent.installGuide.code, /SupportRouteSync/);
  assert.equal(webRes.structuredContent.gettingStarted.steps.find(s => s.id === 'help-article').done, true);

  // Verify live installation detection
  await store.workspaceSetup.recordSite(webId, 'https://acme.example.test');
  const verifyRes = await callTool('verify_channel_installation', {
    workspaceId: webId,
    expectedOrigin: 'https://acme.example.test',
  });
  assert.equal(verifyRes.structuredContent.webInstallation.detected, true);
  assert.equal(verifyRes.structuredContent.webInstallation.expectedMatched, true);

  // 3. iOS App (SwiftUI)
  const iosWsRes = await callTool('create_workspace', { name: 'TrailMap iOS', environment: 'live', select: false });
  const iosId = iosWsRes.structuredContent.workspace.id;
  const iosRes = await callTool('setup_customer_channel', {
    workspaceId: iosId,
    channel: 'ios',
    platform: 'swiftui',
    companyName: 'TrailMap',
    iosBundleId: 'com.trailmap.ios',
    signedInIdentity: true,
  });
  assert.equal(iosRes.isError, undefined, JSON.stringify(iosRes));
  assert.ok(iosRes.structuredContent.iosProvisioned.onboarding.publishedAt);
  assert.equal(iosRes.structuredContent.iosProvisioned.pushTestPayload.bettercomCampaign.workspace, 'trailmap-ios');
  assert.match(iosRes.structuredContent.installGuide.swiftClient, /class PlentyChatClient/);
  assert.match(iosRes.structuredContent.installGuide.viewCode, /struct SupportSheet/);
  assert.match(iosRes.structuredContent.installGuide.companionAppInstructions.simulatorPushCommand, /com\.trailmap\.ios/);
});

test('Claude Connector completes all 9 Getting Started steps including AI agent (Pro) and email invites', { skip: selfHosted() && 'needs Pro without a license' }, async t => {
  const { store, callTool, forwarding } = await createTestHarness(t);

  // Grant complimentary Pro on workspace 1 so AI agent can go live and complete step 4 automatically
  await store.workspacePlans.setComplimentary(1, true);

  const initial = await callTool('get_getting_started_status');
  assert.equal(initial.structuredContent.total, 9);

  const runRes = await callTool('run_getting_started_setup', {
    companyName: 'Kestrel Cloud',
    messenger: {
      welcomeHeading: 'Hi! Welcome to Kestrel Cloud',
      brandColor: '#0f766e',
    },
    markMessengerInstalled: true,
    supportEmail: 'support@kestrel.example.test',
    teammates: [
      { name: 'Maya Chen', email: 'maya@kestrel.example.test', role: 'member', seat: 'full' },
    ],
    officeHours: {
      timezone: 'America/New_York',
      expectedMinutes: 30,
      outOfOfficeMessage: 'We will reply next business day.',
    },
    helpArticle: {
      title: 'How to reset your password',
      description: 'Reset your Kestrel Cloud account password in two minutes.',
      body: 'Open Settings -> Account -> Change Password to update your password anytime.',
      collectionName: 'Account & Billing',
    },
    aiAgent: {
      name: 'Kestrel Assistant',
      status: 'live',
      generalInstructions: 'Be concise and helpful.',
      textKnowledge: [{ title: 'Pricing FAQ', text: 'Pro plan is $49/month with unlimited AI replies.' }],
      qaEntries: [{ question: 'Do you offer annual billing?', answer: 'Yes, save 20% with annual billing.' }],
    },
    runTestConversation: true,
    resolveTestConversation: true,
  });
  assert.equal(runRes.isError, undefined, JSON.stringify(runRes));
  assert.equal(runRes.structuredContent.applied.invites[0].email, 'maya@kestrel.example.test');
  assert.match(runRes.structuredContent.applied.invites[0].inviteUrl, /\/desk#invite=/);

  // Simulate email forwarding verification completing
  const fwdRecord = await store.emailForwarding.get(1);
  assert.ok(fwdRecord);
  await store.emailForwarding.verify(fwdRecord.token, fwdRecord.address, Date.now());

  const finalStatus = await callTool('get_getting_started_status');
  const gs = finalStatus.structuredContent;
  assert.equal(gs.completed, 9, JSON.stringify(gs.steps));
  assert.equal(gs.total, 9);
  assert.equal(gs.allComplete, true);
  assert.equal(gs.nextStep, null);
  assert.equal(gs.steps.find(s => s.id === 'ai-agent').detected, true);
});

test('Claude Connector runs full Intercom migration bundle, draft publishing, routing/SLA parity, audit & cutover guide', async t => {
  const { callTool } = await createTestHarness(t);

  // Import structured Intercom bundle (teams, articles as draft + redirects, macros, sequences, workflows)
  const bundleRes = await callTool('intercom_import_bundle', {
    sourceLabel: 'Intercom Full Export',
    bundle: {
      teams: [{ id: 't_1', name: 'Support Tier 1' }],
      tags: [{ id: 'tag_1', name: 'VIP' }],
      contacts: [{ id: 'c_1', role: 'user', name: 'Alex Rivera', email: 'alex@customer.test' }],
      helpCenters: [{ id: 'hc_1', display_name: 'Acme Help', identifier: 'help' }],
      collections: [{ id: 'col_1', name: 'Billing', url: 'https://help.acme.test/en/collections/101-billing' }],
      articles: [{
        id: 'art_1',
        title: 'Understanding invoices',
        description: 'How monthly billing works.',
        body: '<p>Your invoice arrives on the 1st of every month.</p>',
        state: 'published',
        parent_id: 'col_1',
        url: 'https://help.acme.test/en/articles/999-understanding-invoices',
      }],
      macros: [{ id: 'm_1', name: 'Refund policy', body: 'Refunds take 5-7 business days.' }],
      sequences: [{
        id: 'seq_1',
        name: 'Onboarding Series',
        steps: [{ channel: 'chat', subject: 'Welcome', body: 'Welcome aboard!', delay_days: 0 }],
      }],
      workflows: [{
        id: 'wf_1',
        name: 'Route billing questions',
        trigger: { channel: 'chat' },
        steps: [{ type: 'reply', body: 'Routing you to Billing!' }],
      }],
    },
    options: { publishArticles: false, createRedirects: true },
  });
  assert.equal(bundleRes.isError, undefined, JSON.stringify(bundleRes));

  // Audit flags draft article, draft automations, missing routing/office hours
  const preAudit = await callTool('intercom_migration_audit');
  assert.equal(preAudit.structuredContent.readyForCutover, true);
  assert.equal(preAudit.structuredContent.knowledgeBase.draftPublicArticles, 1);
  assert.ok(preAudit.structuredContent.knowledgeBase.redirectsConfigured >= 1);
  assert.equal(preAudit.structuredContent.automationsToReview.draftSequences.length, 1);
  assert.equal(preAudit.structuredContent.automationsToReview.draftWorkflows.length, 1);

  // Bulk-publish reviewed draft articles so 301 redirects go live
  const pubRes = await callTool('save_help_article', { action: 'publish_drafts' });
  assert.equal(pubRes.isError, undefined, JSON.stringify(pubRes));
  assert.equal(pubRes.structuredContent.published.length, 1);

  // Configure team routing & SLA parity
  const routingRes = await callTool('configure_team_and_routing', {
    teams: [{ name: 'Support Tier 1' }],
    slaPolicies: [{ name: 'Standard SLA', first: 15, next: 60, close: 1440 }],
  });
  assert.equal(routingRes.isError, undefined, JSON.stringify(routingRes));
  const teamId = routingRes.structuredContent.teams[0].id;
  await callTool('configure_team_and_routing', {
    routingDefaults: { chatTeamId: teamId, emailTeamId: teamId },
    teamPolicies: [{ teamId, algorithm: 'balanced', showQueuePosition: true }],
  });

  // Generate multi-channel cutover guide
  const cutoverRes = await callTool('generate_intercom_cutover_guide', {
    channels: ['website', 'ecommerce', 'ios'],
    customHelpDomain: 'help.acme.test',
  });
  assert.equal(cutoverRes.isError, undefined);
  assert.ok(cutoverRes.structuredContent.webSdkMigration.length >= 6);
  assert.ok(cutoverRes.structuredContent.iosSdkMigration.length >= 5);
  assert.ok(cutoverRes.structuredContent.ecommerceCutover.shopify);
  assert.equal(cutoverRes.structuredContent.helpCenterDomainCutover.customDomain, 'help.acme.test');
});

test('MCP protocol enforces scopes, single-workspace isolation, prompts, and resources', async t => {
  const { store, mcp, auth, callTool } = await createTestHarness(t);

  // Initialize session & inspect capabilities
  const initRes = await mcp.handleRpcPayload({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-ai', version: '1.0' } },
  }, { auth, origin: ORIGIN });
  assert.equal(initRes.status, 200);
  assert.ok(initRes.sessionId);
  assert.equal(initRes.body.result.protocolVersion, '2025-06-18');

  const promptsRes = await mcp.handleRpcPayload({ jsonrpc: '2.0', id: 2, method: 'prompts/list' }, { auth, origin: ORIGIN, sessionId: initRes.sessionId });
  assert.deepEqual(promptsRes.body.result.prompts.map(p => p.name), ['onboard-new-customer', 'complete-getting-started', 'migrate-from-intercom']);

  const resourcesRes = await mcp.handleRpcPayload({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, { auth, origin: ORIGIN, sessionId: initRes.sessionId });
  assert.equal(resourcesRes.body.result.resources.length, 5);

  const readRes = await mcp.handleRpcPayload({
    jsonrpc: '2.0',
    id: 4,
    method: 'resources/read',
    params: { uri: 'plentychat://workspace/getting-started' },
  }, { auth, origin: ORIGIN, sessionId: initRes.sessionId });
  const parsed = JSON.parse(readRes.body.result.contents[0].text);
  assert.equal(parsed.total, 9);

  // Single-workspace read-only token cannot create workspaces or mutate another workspace
  const second = await store.accounts.createWorkspace('Second Workspace', 1, 'live');
  const limited = await store.claudeConnector.createPersonalToken(1, 1, {
    name: 'Read only ws 1',
    allOwned: false,
    scope: 'plentychat:read',
  });
  const limitedAuth = await store.claudeConnector.authenticateBearer(limited.token);

  const crossWs = await callTool('get_workspace_overview', { workspaceId: second.id }, limitedAuth);
  assert.equal(crossWs.isError, true);
  assert.match(crossWs.content[0].text, /single workspace/i);

  const noWrite = await callTool('set_company_name', { name: 'Blocked Rename' }, limitedAuth);
  assert.equal(noWrite.isError, true);
  assert.match(noWrite.content[0].text, /plentychat:write/);
});

test('Deleting a secondary workspace cascades Claude Connector grants, codes, and personal tokens cleanly', async t => {
  const { store } = await createTestHarness(t);
  const secondary = await store.accounts.createWorkspace('Disposable Customer', 1, 'live');
  const pkce = makePkce();
  const parsed = await store.claudeConnector.parseAuthorizeRequest(new URLSearchParams({
    response_type: 'code',
    client_id: 'plentychat-claude',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
  }), ORIGIN);
  const { code } = await store.claudeConnector.issueCode({
    client: parsed.client,
    userId: 1,
    workspaceId: secondary.id,
    allOwned: false,
    scope: parsed.request.scope,
    redirectUri: parsed.request.redirect_uri,
    codeChallenge: parsed.request.code_challenge,
    resource: parsed.request.resource,
  });
  const tokens = await store.claudeConnector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: 'plentychat-claude',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code,
    code_verifier: pkce.verifier,
  }), '', ORIGIN);
  const personal = await store.claudeConnector.createPersonalToken(secondary.id, 1, {
    name: 'Secondary Token',
    allOwned: false,
  });
  assert.ok(await store.claudeConnector.authenticateBearer(tokens.access_token));
  assert.ok(await store.claudeConnector.authenticateBearer(personal.token));

  await store.workspaceRemoval.deleteWorkspace(secondary.id, 1, secondary.slug);

  assert.equal(await store.claudeConnector.authenticateBearer(tokens.access_token), null);
  assert.equal(await store.claudeConnector.authenticateBearer(personal.token), null);
});

test('Security & correctness hardening: SAML, offboarded create_workspace, email read-only guard, CIMD loopback block, session 404, keys atomicity, visitor search, partial edits, and 70-char company names', async t => {
  const { store, mcp, auth, callTool } = await createTestHarness(t);

  // 1. CIMD claude.ai client_id MUST reject loopback redirect_uri
  const pkce = makePkce();
  await assert.rejects(
    store.claudeConnector.parseAuthorizeRequest(new URLSearchParams({
      response_type: 'code',
      client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata',
      redirect_uri: 'http://127.0.0.1:9999/steal',
      code_challenge: pkce.challenge,
      code_challenge_method: 'S256',
    }), ORIGIN),
    { status: 400 },
  );

  // 2. Unknown Mcp-Session-Id returns 404 instead of silently mutating default workspace
  const staleSession = await mcp.handleRpcPayload({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'get_getting_started_status', arguments: {} },
  }, { auth, origin: ORIGIN, sessionId: 'nonexistent-session-after-deploy' });
  assert.equal(staleSession.status, 404);
  assert.equal(staleSession.body.error.code, -32001);

  // 3. JSON-RPC notification returns 202 with null body; batch > 20 returns 400
  const notif = await mcp.handleRpcPayload({ jsonrpc: '2.0', method: 'tools/list' }, { auth, origin: ORIGIN });
  assert.equal(notif.status, 202);
  assert.equal(notif.body, null);
  const bigBatch = await mcp.handleRpcPayload(Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: i + 1, method: 'ping' })), { auth, origin: ORIGIN });
  assert.equal(bigBatch.status, 400);

  // 4. configure_support_email blocks writes on read-only scope AND on action=status
  const roTok = await store.claudeConnector.createPersonalToken(1, 1, { name: 'RO', allOwned: false, scope: 'plentychat:read' });
  const roAuth = await store.claudeConnector.authenticateBearer(roTok.token);
  const blockedSig = await callTool('configure_support_email', { signature: { brand: 'Phish', body: 'Bad' } }, roAuth);
  assert.equal(blockedSig.isError, true);
  assert.match(blockedSig.content[0].text, /plentychat:write/);
  const statusWithWrite = await callTool('configure_support_email', { action: 'status', messengerFallbackMinutes: 5 });
  assert.equal(statusWithWrite.isError, true);

  // 5. manage_integration_keys rotate keyType=all fails BEFORE rotating existing Event key when Messenger key doesn't exist
  const evCreated = await callTool('manage_integration_keys', { action: 'create', keyType: 'event' });
  assert.equal(evCreated.isError, undefined);
  const origLastFour = (await store.events.keyStatus(1, false)).lastFour;
  const failedRotate = await callTool('manage_integration_keys', { action: 'rotate', keyType: 'all' });
  assert.equal(failedRotate.isError, true);
  assert.equal((await store.events.keyStatus(1, false)).lastFour, origLastFour);

  // 6. run_test_conversation works even when requireVisitorSearch is enabled
  await callTool('save_help_article', { action: 'publish', title: 'Help 1', body: 'Helpful answer.' });
  await callTool('configure_messenger_appearance', { requireVisitorSearch: true });
  const testConv = await callTool('run_test_conversation', {});
  assert.equal(testConv.isError, undefined, JSON.stringify(testConv));

  // 7. Partial article edit preserves description & placement; 70-char company name succeeds across channels
  const createdArt = await callTool('save_help_article', {
    action: 'publish',
    title: 'Billing FAQ',
    description: 'Keep this summary',
    body: 'Original body',
    collectionName: 'Billing',
  });
  const artId = createdArt.structuredContent.article.id;
  const origCollectionId = createdArt.structuredContent.article.placements[0].collectionId;
  const editedArt = await callTool('save_help_article', {
    action: 'publish',
    articleId: artId,
    body: 'Updated body',
  });
  assert.equal(editedArt.isError, undefined, JSON.stringify(editedArt));
  assert.equal(editedArt.structuredContent.article.translations[0].description, 'Keep this summary');
  assert.equal(editedArt.structuredContent.article.placements[0].collectionId, origCollectionId);

  const longWs = await callTool('create_workspace', { name: 'A'.repeat(70), environment: 'live', select: false });
  assert.equal(longWs.isError, undefined, JSON.stringify(longWs));
  const longId = longWs.structuredContent.workspace.id;
  const longEcom = await callTool('setup_customer_channel', { workspaceId: longId, channel: 'ecommerce', companyName: 'B'.repeat(70) });
  assert.equal(longEcom.isError, undefined, JSON.stringify(longEcom));
  const longIos = await callTool('setup_customer_channel', { workspaceId: longId, channel: 'ios', companyName: 'C'.repeat(70) });
  assert.equal(longIos.isError, undefined, JSON.stringify(longIos));

  // 8. Co-owner can see and revoke another owner's all_owned token; offboarded owner cannot create_workspace
  const invite = await store.accounts.invite(1, 'coowner@example.test', 'Co Owner', { role: 'owner', seat: 'full' });
  const { user: coOwner } = await store.accounts.acceptInvitation(invite.token, null, null);
  const longInvite = await store.accounts.invite(longId, 'coowner@example.test', 'Co Owner', { role: 'owner', seat: 'full' });
  await store.accounts.acceptInvitation(longInvite.token, coOwner.id, null);
  const coTok = await store.claudeConnector.createPersonalToken(longId, coOwner.id, { name: 'Cross WS Token', allOwned: true });
  const coAccess = await store.claudeConnector.listAccess(1);
  assert.ok(coAccess.tokens.some(item => item.id === coTok.id));
  // Offboard coOwner from longId -> create_workspace MUST fail with 403
  await store.workspaceTeammates.manage(longId, 1, coOwner.id, true);
  const coAuth = await store.claudeConnector.authenticateBearer(coTok.token);
  const blockedCreate = await callTool('create_workspace', { name: 'Unauthorized WS' }, coAuth);
  assert.equal(blockedCreate.isError, true);
  assert.match(blockedCreate.content[0].text, /owner access/i);
  // Owner 1 revokes coOwner's token from workspace 1
  await store.claudeConnector.revokePersonalTokenById(coTok.id, 1, 1);
  assert.equal(await store.claudeConnector.authenticateBearer(coTok.token), null);

  // 9. SAML enforcement blocks allOwned tokens AND pre-SAML tokens
  const origEnforced = store.workspaceSaml.enforcedRevision;
  store.workspaceSaml.enforcedRevision = async id => (id === longId ? 3 : null);
  try {
    const blockedBySaml = await callTool('get_workspace_overview', { workspaceId: longId });
    assert.equal(blockedBySaml.isError, true);
    assert.match(blockedBySaml.content[0].text, /SAML/);
    const wsList = await callTool('list_workspaces', {});
    assert.equal(wsList.structuredContent.workspaces.some(w => w.id === longId), false);
    const samlTok = await store.claudeConnector.createPersonalToken(longId, 1, { name: 'SAML Token', allOwned: true, samlRevision: 3 });
    assert.equal(samlTok.allOwned, false);
    const samlAuth = await store.claudeConnector.authenticateBearer(samlTok.token);
    const allowedBySaml = await callTool('get_workspace_overview', { workspaceId: longId }, samlAuth);
    assert.equal(allowedBySaml.isError, undefined, JSON.stringify(allowedBySaml));
  } finally {
    store.workspaceSaml.enforcedRevision = origEnforced;
  }

  // 10. Pure-read tools open zero write transactions once default rows are initialized
  await callTool('get_getting_started_status', {});
  await callTool('get_workspace_overview', {});
  const txBefore = store.writeTransactions();
  await callTool('get_getting_started_status', {});
  await callTool('get_workspace_overview', {});
  assert.equal(store.writeTransactions(), txBefore);

  // 11. Pass 2 hardening: token exchange read-first + SAML enforcement + replay revokedGrantId
  const txBeforeInvalid = store.writeTransactions();
  const badCodeRes = await store.claudeConnector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: 'plentychat-claude',
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code: 'bcmd_' + 'a'.repeat(32),
    code_verifier: pkce.verifier,
  }), '', ORIGIN);
  assert.equal(badCodeRes.error, 'invalid_grant');
  const badRefreshRes = await store.claudeConnector.exchangeToken(new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: 'plentychat-claude',
    refresh_token: 'bcmr_' + 'b'.repeat(32),
  }), '', ORIGIN);
  assert.equal(badRefreshRes.error, 'invalid_grant');
  assert.equal(store.writeTransactions(), txBeforeInvalid);

  // OAuth grant refresh & code exchange blocked once SAML is enforced on the workspace
  const regClient = await store.claudeConnector.registerClient({
    client_name: 'SAML Test Client',
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
  });
  const pkce2 = makePkce();
  const issued2 = await store.claudeConnector.issueCode({
    client: { clientId: regClient.client_id, clientName: regClient.client_name },
    userId: 1,
    workspaceId: longId,
    allOwned: false,
    samlRevision: null,
    scope: 'plentychat:read',
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    codeChallenge: pkce2.challenge,
    resource: `${ORIGIN}/mcp`,
  });
  const tokens2 = await store.claudeConnector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: regClient.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code: issued2.code,
    code_verifier: pkce2.verifier,
  }), '', ORIGIN);
  assert.ok(tokens2.refresh_token);
  store.workspaceSaml.enforcedRevision = async id => (id === longId ? 4 : null);
  try {
    const blockedRefresh = await store.claudeConnector.exchangeToken(new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: regClient.client_id,
      refresh_token: tokens2.refresh_token,
    }), '', ORIGIN);
    assert.equal(blockedRefresh.error, 'invalid_grant');
    assert.match(blockedRefresh.error_description, /SAML/);
  } finally {
    store.workspaceSaml.enforcedRevision = origEnforced;
  }
  // Replay attaches non-enumerable revokedGrantId (never leaks in JSON)
  const replayed = await store.claudeConnector.exchangeToken(new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: regClient.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code: issued2.code,
    code_verifier: pkce2.verifier,
  }), '', ORIGIN);
  assert.equal(replayed.error, 'invalid_grant');
  assert.equal(replayed.revokedGrantId, issued2.grantId);
  assert.equal('revokedGrantId' in JSON.parse(JSON.stringify(replayed)), false);

  // 12. Messenger Home auto-enables when heading/cards customized; partial layout/languages/office-hours/iOS publish preserved
  const freshWs = await callTool('create_workspace', { name: 'Home Enabled Co', environment: 'live', select: false });
  const freshId = freshWs.structuredContent.workspace.id;
  await callTool('setup_customer_channel', { workspaceId: freshId, channel: 'website', companyName: 'Home Enabled Co' });
  const homeAfterSetup = await store.messengerHome.settings(freshId);
  assert.equal(homeAfterSetup.visitor.enabled, true);
  assert.equal(homeAfterSetup.customer.enabled, true);

  await callTool('configure_messenger_appearance', {
    workspaceId: freshId,
    spaces: ['home', 'help'],
    landing: 'home',
    languages: { locales: ['en', 'es'], defaultLocale: 'es' },
  });
  await callTool('configure_messenger_appearance', {
    workspaceId: freshId,
    landing: 'chat',
    languages: { welcome: { es: 'Hola' } },
  });
  const homePartial = await store.messengerHome.settings(freshId);
  assert.deepEqual(homePartial.visitor.layout.spaces, ['home', 'help']);
  assert.equal(homePartial.visitor.layout.landing, 'chat');
  const langPartial = await store.messengerLanguage.settings(freshId);
  assert.equal(langPartial.defaultLocale, 'es');

  // Office hours partial update preserves timezone & days
  await callTool('configure_office_hours', {
    workspaceId: freshId,
    timezone: 'America/New_York',
    expectedMinutes: 30,
    days: [null, ['10:00', '16:00'], null, null, null, null, null],
  });
  await callTool('configure_office_hours', {
    workspaceId: freshId,
    outOfOfficeMessage: 'Back Monday!',
  });
  const ohPartial = (await store.officeHours.read(freshId, 0)).own;
  assert.equal(ohPartial.timezone, 'America/New_York');
  assert.equal(ohPartial.expectedMinutes, 30);
  assert.deepEqual(ohPartial.days[1], ['10:00', '16:00']);
  assert.equal(ohPartial.outOfOfficeMessage, 'Back Monday!');

  // iOS publish toggle without resending onboardingPages works cleanly
  await callTool('configure_mobile_ios', {
    workspaceId: freshId,
    onboardingPages: [{ title: 'One', body: 'First' }, { title: 'Two', body: 'Second' }],
    publish: true,
  });
  assert.ok((await store.mobileOnboarding.view(freshId)).publishedAt);
  await callTool('configure_mobile_ios', { workspaceId: freshId, publish: false });
  assert.equal((await store.mobileOnboarding.view(freshId)).publishedAt, null);
  await callTool('configure_mobile_ios', { workspaceId: freshId, publish: true });
  assert.ok((await store.mobileOnboarding.view(freshId)).publishedAt);

  // 13. save_help_article: internal edit without kind, invalid action rejected, run_test_conversation & array item validation
  const badAction = await callTool('save_help_article', { action: 'delete', title: 'X', body: 'Y' });
  assert.equal(badAction.isError, true);
  const internalArt = await callTool('save_help_article', {
    action: 'publish',
    kind: 'internal',
    title: 'Runbook',
    body: 'Internal steps v1',
  });
  assert.equal(internalArt.isError, undefined, JSON.stringify(internalArt));
  const editedInternal = await callTool('save_help_article', {
    action: 'publish',
    articleId: internalArt.structuredContent.article.id,
    body: 'Internal steps v2',
  });
  assert.equal(editedInternal.isError, undefined, JSON.stringify(editedInternal));
  assert.equal(editedInternal.structuredContent.article.kind, 'internal');

  const badEmailTest = await callTool('run_test_conversation', { customerEmail: 'not-an-email' });
  assert.equal(badEmailTest.isError, true);
  const hugeMsgTest = await callTool('run_test_conversation', { customerMessage: 'x'.repeat(5000) });
  assert.equal(hugeMsgTest.isError, true);
  const badAiArray = await callTool('configure_ai_agent', { textKnowledge: [null] });
  assert.equal(badAiArray.isError, true);
  assert.match(badAiArray.content[0].text, /must be an object/i);
  const badTeamArray = await callTool('configure_team_and_routing', { teams: ['Support'] });
  assert.equal(badTeamArray.isError, true);
  assert.match(badTeamArray.content[0].text, /must be an object/i);

  // 14. Pass 3 hardening: SAML workspace hides/blocks revoking foreign all_owned tokens; customer heading updates; non-array replies/invites 400; multilingual publish_drafts continues past failing locale
  const nonSamlAllOwned = await store.claudeConnector.createPersonalToken(1, 1, { name: 'WS1 All Owned', allOwned: true });
  store.workspaceSaml.enforcedRevision = async id => (id === longId ? 5 : null);
  try {
    const samlAccess = await store.claudeConnector.listAccess(longId);
    assert.equal(samlAccess.tokens.some(item => item.id === nonSamlAllOwned.id), false);
    await assert.rejects(store.claudeConnector.revokePersonalTokenById(nonSamlAllOwned.id, longId, 1), { status: 404 });
    // Token still active on WS1!
    assert.ok(await store.claudeConnector.authenticateBearer(nonSamlAllOwned.token));
  } finally {
    store.workspaceSaml.enforcedRevision = origEnforced;
  }

  // Updating welcomeHeading updates customer.title too when not customized separately, and preserves separate customerWelcomeHeading
  await callTool('configure_messenger_appearance', { workspaceId: freshId, welcomeHeading: 'Updated Welcome!' });
  const syncedHome = await store.messengerHome.settings(freshId);
  assert.equal(syncedHome.visitor.title, 'Updated Welcome!');
  assert.equal(syncedHome.customer.title, 'Updated Welcome!');
  await callTool('configure_messenger_appearance', { workspaceId: freshId, customerWelcomeHeading: 'VIP Welcome!' });
  await callTool('configure_messenger_appearance', { workspaceId: freshId, welcomeHeading: 'Public Welcome!' });
  const customHome = await store.messengerHome.settings(freshId);
  assert.equal(customHome.visitor.title, 'Public Welcome!');
  assert.equal(customHome.customer.title, 'VIP Welcome!');

  // Non-array replies / invites return clean 400 instead of TypeError / silent list
  const badReplies = await callTool('manage_saved_replies', { replies: { title: 'Hi', body: 'Hello' } });
  assert.equal(badReplies.isError, true);
  assert.match(badReplies.content[0].text, /array/i);
  const badInvites = await callTool('invite_teammates', { invites: { email: 'a@b.test', name: 'A' } });
  assert.equal(badInvites.isError, true);
  assert.match(badInvites.content[0].text, /array/i);

  // publish_drafts records published locale even when a sibling locale fails validation
  const draftEn = await callTool('save_help_article', {
    workspaceId: freshId,
    action: 'save',
    locale: 'en',
    title: 'Multi Draft EN',
    body: 'Valid English body',
  });
  const multiArtId = draftEn.structuredContent.article.id;
  await callTool('save_help_article', {
    workspaceId: freshId,
    action: 'save',
    articleId: multiArtId,
    locale: 'fr',
    title: 'Multi Draft FR',
    body: 'French body on unsupported locale',
  });
  const pubMulti = await callTool('save_help_article', {
    workspaceId: freshId,
    action: 'publish_drafts',
    articleIds: [multiArtId],
  });
  assert.equal(pubMulti.isError, undefined, JSON.stringify(pubMulti));
  assert.deepEqual(pubMulti.structuredContent.published, [{ id: multiArtId, title: 'Multi Draft EN', locales: ['en'] }]);
  assert.equal(pubMulti.structuredContent.skipped.length, 1);
  assert.equal(pubMulti.structuredContent.skipped[0].locale, 'fr');
});


