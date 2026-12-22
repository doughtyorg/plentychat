import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { selfHosted } from '../edition.mjs';

function makePkce() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

async function startMockIntercom(t) {
  const expectedToken = 'dG9rOm1vY2staW50ZXJjb20=';
  const server = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${expectedToken}`) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ errors: [{ code: 'unauthorized', message: 'Unauthorized' }] }));
      return;
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (data, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const path = url.pathname;
    if (path === '/me') {
      return json({
        id: 'admin_1',
        name: 'Workspace Owner',
        email: 'owner@acme.test',
        app: { id_code: 'app_mock_1', name: 'Acme Legacy Intercom', region: 'us' },
      });
    }
    if (path === '/admins') {
      return json({
        admins: [
          { id: 'admin_1', type: 'admin', name: 'Workspace Owner', email: 'owner@acme.test' },
          { id: 'admin_2', type: 'admin', name: 'Samira Support', email: 'samira@acme.test' },
        ],
      });
    }
    if (path === '/teams') return json({ teams: [{ id: 'team_1', name: 'VIP Support', admin_ids: ['admin_1'] }] });
    if (path === '/tags') return json({ data: [{ id: 'tag_1', name: 'Priority' }] });
    if (path === '/data_attributes') return json({ data: [] });
    if (path === '/companies/scroll') return json({ data: [{ id: 'co_1', company_id: 'co-1', name: 'Acme Co' }], scroll_param: null });
    if (path === '/companies') return json({ data: [{ id: 'co_1', company_id: 'co-1', name: 'Acme Co' }], total_count: 1 });
    if (path === '/contacts') {
      return json({
        data: [{ id: 'ct_1', role: 'user', name: 'Dana Buyer', email: 'dana@buyer.test', created_at: 1700000000 }],
        total_count: 1,
        pages: {},
      });
    }
    if (path === '/segments') return json({ segments: [] });
    if (path === '/conversations') {
      return json({
        conversations: [{ id: 'conv_1', created_at: 1700001000, updated_at: 1700002000 }],
        total_count: 1,
        pages: {},
      });
    }
    if (path === '/conversations/conv_1') {
      return json({
        id: 'conv_1',
        created_at: 1700001000,
        updated_at: 1700002000,
        state: 'open',
        source: {
          type: 'conversation',
          subject: 'Shipping question',
          body: '<p>Where is my package?</p>',
          author: { type: 'user', id: 'ct_1', name: 'Dana Buyer', email: 'dana@buyer.test' },
        },
        contacts: { contacts: [{ id: 'ct_1' }] },
        conversation_parts: {
          conversation_parts: [{
            id: 'part_1',
            part_type: 'comment',
            body: '<p>On the way now!</p>',
            created_at: 1700001500,
            author: { type: 'admin', id: 'admin_1', name: 'Workspace Owner', email: 'owner@acme.test' },
          }],
        },
      });
    }
    if (path === '/help_center/help_centers') {
      return json({ data: [{ id: 'hc_1', display_name: 'Acme Legacy Help', identifier: 'help' }], total_count: 1 });
    }
    if (path === '/help_center/collections') {
      return json({ data: [{ id: 'col_1', name: 'Shipping', help_center_id: 'hc_1', url: 'https://help.acme.test/en/collections/1-shipping' }], total_count: 1 });
    }
    if (path === '/articles') {
      return json({
        data: [{
          id: 'art_1',
          title: 'Shipping times',
          description: 'How long delivery takes.',
          body: '<p>Standard shipping takes 3-5 days.</p>',
          state: 'published',
          parent_id: 'col_1',
          url: 'https://help.acme.test/en/articles/555-shipping-times',
        }],
        total_count: 1,
        pages: {},
      });
    }
    if (path === '/internal_articles') return json({ data: [], total_count: 0, pages: {} });
    if (path === '/macros') return json({ data: [{ id: 'mac_1', name: 'Greeting', body: 'Hello there!' }], total_count: 1 });
    if (path === '/ticket_types') return json({ data: [] });
    if (path === '/tickets/search') return json({ tickets: [], total_count: 0, pages: {} });
    if (path === '/export/content/data') return json({ job_identifier: 'job_0', status: 'no_data' });
    return json({ data: [], total_count: 0 });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  return { baseUrl: `http://127.0.0.1:${port}`, token: expectedToken };
}

test('Remote MCP HTTP endpoint supports OAuth 2.1 + PKCE, channel onboarding, Getting Started, Intercom live import, and revocation', { timeout: 25_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plentychat-claude-http-'));
  const dbPath = join(dir, 'support.sqlite');
  const mockIntercom = await startMockIntercom(t);
  const password = 'test-owner-password-for-claude-connector';

  const usePglite = process.env.SUPPORT_TEST_DATABASE === 'pglite';
  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      SUPPORT_DB: usePglite ? ':memory:' : dbPath,
      ...(usePglite && { SUPPORT_TEST_DATABASE: 'pglite' }),
      SUPPORT_USER: 'owner',
      SUPPORT_USER_EMAIL: 'owner@acme.test',
      SUPPORT_PASSWORD: password,
      SUPPORT_SERVICE_NAME: 'PlentyChat',
      SUPPORT_INTERCOM_API_BASE: mockIntercom.baseUrl,
      SUPPORT_GOOGLE_CLIENT_ID: 'google-client-id-for-claude-test',
      SUPPORT_GOOGLE_CLIENT_SECRET: 'google-client-secret-for-claude-test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let stderr = '';
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.stdout.on('data', chunk => {
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(chunk);
      if (match) resolve(match[0]);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(stderr)));
  });

  // 1. Unauthenticated /mcp returns 401 with RFC 9728 WWW-Authenticate header
  const unauth = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  assert.equal(unauth.status, 401);
  assert.match(unauth.headers.get('www-authenticate') || '', /resource_metadata=".*\/\.well-known\/oauth-protected-resource\/mcp"/);

  // 2. Discovery endpoints (RFC 9728 + RFC 8414) + public docs & privacy pages
  const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(prm.resource, `${base}/mcp`);
  assert.equal(prm.resource_documentation, selfHosted() ? 'https://plentychat.co/claude' : `${base}/claude`);
  assert.deepEqual(prm.authorization_servers, [base]);

  if (!selfHosted()) {
    const docsPage = await fetch(`${base}/claude`);
    assert.equal(docsPage.status, 200);
    assert.match(await docsPage.text(), /Connect PlentyChat to <span>Claude\.<\/span>/);
    const privacyPage = await fetch(`${base}/privacy/claude`);
    assert.equal(privacyPage.status, 200);
    assert.match(await privacyPage.text(), /Claude connector privacy policy/);
  }

  const asm = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json();
  assert.equal(asm.authorization_endpoint, `${base}/oauth/claude/authorize`);
  assert.equal(asm.token_endpoint, `${base}/oauth/claude/token`);
  assert.equal(asm.registration_endpoint, `${base}/oauth/claude/register`);

  // 3. Dynamic Client Registration
  const dcrRes = await fetch(asm.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Claude Web',
      redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
      token_endpoint_auth_method: 'none',
    }),
  });
  assert.equal(dcrRes.status, 201);
  const client = await dcrRes.json();

  // 4. OAuth 2.1 Authorize: GET login page → POST login → POST consent → 303 redirect with code
  const pkce = makePkce();
  const authParams = {
    response_type: 'code',
    client_id: client.client_id,
    redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state: 'claude-state-xyz',
    scope: 'claudeai',
    resource: `${base}/mcp`,
  };
  const authPageRes = await fetch(`${asm.authorization_endpoint}?${new URLSearchParams(authParams)}`);
  assert.equal(authPageRes.status, 200);
  const authHtml = await authPageRes.text();
  assert.match(authHtml, /Connect Claude Web/);
  assert.match(authHtml, /name="action" value="google-login"/);
  assert.match(authPageRes.headers.get('content-security-policy') || '', /form-action 'self' https:\/\/claude\.ai https:\/\/accounts\.google\.com/);

  // Clicking "Continue with Google" starts Google OAuth and cancelling returns cleanly to /oauth/claude/authorize
  const googleStartRes = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...authParams, action: 'google-login' }),
  });
  assert.equal(googleStartRes.status, 303);
  const googleDest = new URL(googleStartRes.headers.get('location'));
  assert.equal(googleDest.origin, 'https://accounts.google.com');
  const googleCookieHeader = googleStartRes.headers.get('set-cookie').split(';')[0];
  const googleCancelRes = await fetch(`${base}/auth/google/callback?state=${encodeURIComponent(googleDest.searchParams.get('state'))}&error=access_denied`, {
    redirect: 'manual',
    headers: { Cookie: googleCookieHeader },
  });
  assert.equal(googleCancelRes.status, 303);
  const returnedLoc = googleCancelRes.headers.get('location');
  assert.ok(returnedLoc.startsWith('/oauth/claude/authorize?'));
  assert.match(returnedLoc, /state=claude-state-xyz/);

  const loginRes = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...authParams, action: 'login', email: 'owner@acme.test', password }),
  });
  assert.equal(loginRes.status, 200);
  const sessionCookie = loginRes.headers.get('set-cookie').split(';')[0];
  assert.match(await loginRes.text(), /Authorize Claude Web/);

  const consentRes = await fetch(asm.authorization_endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: base, Cookie: sessionCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...authParams, action: 'consent', workspace: '1', allOwned: '1', decision: 'allow' }),
  });
  assert.equal(consentRes.status, 303);
  const callback = new URL(consentRes.headers.get('location'));
  assert.equal(callback.origin + callback.pathname, 'https://claude.ai/api/mcp/auth_callback');
  assert.equal(callback.searchParams.get('state'), 'claude-state-xyz');
  const code = callback.searchParams.get('code');
  assert.match(code, /^bcmd_/);

  // 5. Token Exchange
  const tokenRes = await fetch(asm.token_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: client.client_id,
      redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
      code,
      code_verifier: pkce.verifier,
      resource: `${base}/mcp`,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const tokenData = await tokenRes.json();
  assert.match(tokenData.access_token, /^bcmc_/);

  // 6. Streamable HTTP MCP calls
  let mcpSessionId = '';
  async function mcpCall(method, params = {}) {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        'Content-Type': 'application/json',
        ...(mcpSessionId && { 'Mcp-Session-Id': mcpSessionId }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    assert.equal(res.status, 200);
    const sid = res.headers.get('mcp-session-id');
    if (sid) mcpSessionId = sid;
    return res.json();
  }

  const init = await mcpCall('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'claude-web', version: '1.0' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.ok(mcpSessionId);

  // Disallowed cross-origin browser call to /mcp is rejected; allowed Origin preflight succeeds
  const badOrigin = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Origin: 'https://evil.example.test',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(badOrigin.status, 403);

  const corsPreflight = await fetch(`${base}/mcp`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://claude.ai' },
  });
  assert.equal(corsPreflight.status, 204);
  assert.equal(corsPreflight.headers.get('access-control-allow-origin'), 'https://claude.ai');

  // JSON-RPC 2.0 batching works and invalid JSON returns JSON-RPC -32700
  const batchRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      'Content-Type': 'application/json',
      'Mcp-Session-Id': mcpSessionId,
    },
    body: JSON.stringify([
      { jsonrpc: '2.0', id: 10, method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]),
  });
  assert.equal(batchRes.status, 200);
  const batchJson = await batchRes.json();
  assert.equal(Array.isArray(batchJson), true);
  assert.equal(batchJson.length, 1);
  assert.equal(batchJson[0].id, 10);

  const badJsonRes = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      'Content-Type': 'application/json',
    },
    body: '{broken',
  });
  assert.equal(badJsonRes.status, 400);
  assert.equal((await badJsonRes.json()).error.code, -32700);

  // Setup iOS channel and verify live public /api/widget/mobile-onboarding returns published screens!
  const iosRes = await mcpCall('tools/call', {
    name: 'setup_customer_channel',
    arguments: { channel: 'ios', companyName: 'PocketDesk', iosBundleId: 'com.pocketdesk.app' },
  });
  assert.equal(iosRes.result.isError, undefined, JSON.stringify(iosRes));
  const onboardingLive = await (await fetch(`${base}/api/widget/mobile-onboarding?workspace=support-workspace`)).json();
  assert.equal(onboardingLive.pages.length, 2);
  assert.equal(onboardingLive.permission, 'notifications');

  // Probe live mock Intercom API (detects unmatched teammate Samira!)
  const probeRes = await mcpCall('tools/call', {
    name: 'intercom_probe',
    arguments: { token: mockIntercom.token, region: 'us' },
  });
  assert.equal(probeRes.result.isError, undefined, JSON.stringify(probeRes));
  assert.equal(probeRes.result.structuredContent.workspace.appName, 'Acme Legacy Intercom');
  assert.equal(probeRes.result.structuredContent.teammateMapping.unmatched.length, 1);
  assert.equal(probeRes.result.structuredContent.teammateMapping.unmatched[0].email, 'samira@acme.test');

  // Start live Intercom API import and poll until completion
  const importStart = await mcpCall('tools/call', {
    name: 'intercom_start_api_import',
    arguments: { token: mockIntercom.token, region: 'us' },
  });
  assert.equal(importStart.result.isError, undefined, JSON.stringify(importStart));
  const jobId = importStart.result.structuredContent.job.id;

  let jobState = 'running';
  let statusPayload = null;
  for (let i = 0; i < 60 && jobState === 'running'; i++) {
    await new Promise(r => setTimeout(r, 100));
    const poll = await mcpCall('tools/call', { name: 'intercom_get_import_status', arguments: { jobId } });
    statusPayload = poll.result.structuredContent;
    jobState = statusPayload.job.state;
  }
  assert.equal(jobState, 'completed', JSON.stringify(statusPayload));

  // Verify Desk Settings API lists OAuth grant, creates & revokes direct token, and revokes OAuth grant
  const settings = await (await fetch(`${base}/api/workspaces/1/claude-connector`, { headers: { Cookie: sessionCookie } })).json();
  assert.equal(settings.mcpUrl, `${base}/mcp`);
  assert.equal(settings.grants.length, 1);

  const createdTokRes = await fetch(`${base}/api/workspaces/1/claude-connector/tokens`, {
    method: 'POST',
    headers: { Origin: base, Cookie: sessionCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'CLI Token', allOwned: true }),
  });
  assert.equal(createdTokRes.status, 201);
  const createdTok = await createdTokRes.json();
  assert.match(createdTok.token, /^bcmt_/);

  // Open GET /mcp SSE stream and verify immediate close when OAuth grant is revoked
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${base}/mcp`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      Accept: 'text/event-stream',
      'Mcp-Session-Id': mcpSessionId,
    },
    signal: sseAbort.signal,
  });
  assert.equal(sseRes.status, 200);
  const sseReader = sseRes.body.getReader();
  const firstChunk = await sseReader.read();
  assert.equal(firstChunk.done, false);

  // Revoke OAuth grant -> open SSE stream ends AND access token immediately returns 401
  const revokeRes = await fetch(`${base}/api/workspaces/1/claude-connector/grants/${settings.grants[0].id}`, {
    method: 'DELETE',
    headers: { Origin: base, Cookie: sessionCookie },
  });
  assert.equal(revokeRes.status, 200);
  const closedChunk = await sseReader.read();
  assert.equal(closedChunk.done, true);
  sseAbort.abort();
  const afterRevoke = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenData.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
  });
  assert.equal(afterRevoke.status, 401);

  // Verify GET /mcp enforces apiNetworks and PATCH /workspace-security closes refused SSE streams
  const secSseRes = await fetch(`${base}/mcp`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${createdTok.token}`, Accept: 'text/event-stream' },
  });
  assert.equal(secSseRes.status, 200);
  const secReader = secSseRes.body.getReader();
  assert.equal((await secReader.read()).done, false);

  const restrictRes = await fetch(`${base}/api/workspaces/1/workspace-security`, {
    method: 'PATCH',
    headers: { Origin: base, Cookie: sessionCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionMinutes: 20160, deskNetworks: [], apiNetworks: ['203.0.113.0/24'] }),
  });
  assert.equal(restrictRes.status, 200);
  assert.equal((await secReader.read()).done, true);
  const blockedSse = await fetch(`${base}/mcp`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${createdTok.token}`, Accept: 'text/event-stream' },
  });
  assert.equal(blockedSse.status, 403);
  await fetch(`${base}/api/workspaces/1/workspace-security`, {
    method: 'PATCH',
    headers: { Origin: base, Cookie: sessionCookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionMinutes: 20160, deskNetworks: [], apiNetworks: [] }),
  });

  // Direct personal token still works, then DELETE session & revoke token
  const delSession = await fetch(`${base}/mcp`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${createdTok.token}`, 'Mcp-Session-Id': mcpSessionId },
  });
  assert.equal(delSession.status, 204);

  const revokePersonal = await fetch(`${base}/api/workspaces/1/claude-connector/tokens/${createdTok.id}`, {
    method: 'DELETE',
    headers: { Origin: base, Cookie: sessionCookie },
  });
  assert.equal(revokePersonal.status, 200);
  const afterPersonalRevoke = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${createdTok.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
  });
  assert.equal(afterPersonalRevoke.status, 401);
});
