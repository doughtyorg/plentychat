import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { tokenHash } from './accounts.mjs';
import { selfHosted } from './edition.mjs';
import { escapeHTML } from './public/article-content.js';

export const CLAUDE_SCOPES = Object.freeze([
  'plentychat:setup',
  'plentychat:migrate',
  'plentychat:read',
  'plentychat:write',
]);

export const DEFAULT_CLAUDE_SCOPE = CLAUDE_SCOPES.join(' ');
const SCOPE_SET = new Set(CLAUDE_SCOPES);

const ACCESS_TOKEN_SECONDS = 3600;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 3600;
const AUTH_CODE_TTL_MS = 120_000;
const MAX_DYNAMIC_CLIENTS = 500;
const MAX_PERSONAL_TOKENS = 25;
const TOUCH_INTERVAL_MS = 60_000;

const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const STATE_RE = /^[\x20-\x7e]{1,512}$/;
const ACCESS_TOKEN_RE = /^bcmc_[\w-]{43}$/;
const REFRESH_TOKEN_RE = /^bcmr_[\w-]{43}$/;
const PERSONAL_TOKEN_RE = /^bcmt_[\w-]{43}$/;
const AUTH_CODE_RE = /^bcmd_[\w-]{43}$/;

const CLAUDE_CALLBACK_URIS = new Set([
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
  'https://www.claude.ai/api/mcp/auth_callback',
  'https://www.claude.com/api/mcp/auth_callback',
]);

const CLAUDE_CIMD_HOSTS = new Set(['claude.ai', 'www.claude.ai', 'claude.com', 'www.claude.com']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const BUILTIN_CLIENT_IDS = new Set(['plentychat-claude', 'bettercom-claude']);

const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

function fail(status, message, code = 'invalid_request') {
  throw Object.assign(new Error(message), { status, oauthError: code });
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function configureClaudeConnector(env = {}) {
  const extraHosts = new Set();
  const raw = typeof env.SUPPORT_CLAUDE_REDIRECT_HOSTS === 'string' ? env.SUPPORT_CLAUDE_REDIRECT_HOSTS.trim() : '';
  if (raw) {
    for (const part of raw.split(/[\s,]+/).filter(Boolean)) {
      const host = part.toLowerCase();
      if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.')) {
        throw new Error('Provide valid hostnames in SUPPORT_CLAUDE_REDIRECT_HOSTS.');
      }
      extraHosts.add(host);
    }
  }
  return { extraRedirectHosts: extraHosts };
}

export function isAllowedRedirectUri(rawUri, config = { extraRedirectHosts: new Set() }) {
  if (typeof rawUri !== 'string' || !rawUri || rawUri.length > 2048) return false;
  if (CLAUDE_CALLBACK_URIS.has(rawUri)) return true;
  const parsed = URL.parse(rawUri);
  if (!parsed || parsed.href !== rawUri || parsed.username || parsed.password || parsed.hash) return false;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    return parsed.pathname.length >= 1;
  }
  if (parsed.protocol === 'https:' && !parsed.port) {
    const host = parsed.hostname.toLowerCase();
    if (config.extraRedirectHosts?.has(host) && parsed.pathname && parsed.pathname !== '/') return true;
  }
  return false;
}

export function isClaudeCimdClientId(clientId, config = { extraRedirectHosts: new Set() }) {
  if (typeof clientId !== 'string' || !clientId.startsWith('https://') || clientId.length > 1024) return false;
  const parsed = URL.parse(clientId);
  if (!parsed || parsed.username || parsed.password || parsed.port || parsed.hash || parsed.pathname === '/') return false;
  const host = parsed.hostname.toLowerCase();
  return CLAUDE_CIMD_HOSTS.has(host) || Boolean(config.extraRedirectHosts?.has(host));
}

export function normalizeScopes(rawScope) {
  if (rawScope === undefined || rawScope === null || String(rawScope).trim() === '') {
    return DEFAULT_CLAUDE_SCOPE;
  }
  const tokens = String(rawScope).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length || (tokens.length === 1 && tokens[0].toLowerCase() === 'claudeai')) {
    return DEFAULT_CLAUDE_SCOPE;
  }
  const valid = [];
  for (const rawToken of tokens) {
    if (rawToken.toLowerCase() === 'claudeai') continue;
    const token = rawToken.startsWith('bettercom:') ? 'plentychat:' + rawToken.slice('bettercom:'.length) : rawToken;
    if (!SCOPE_SET.has(token)) {
      fail(400, `Unsupported scope "${rawToken}". Supported scopes: ${CLAUDE_SCOPES.join(', ')}.`, 'invalid_scope');
    }
    if (!valid.includes(token)) valid.push(token);
  }
  return valid.length ? valid.join(' ') : DEFAULT_CLAUDE_SCOPE;
}

export function normalizeResource(rawResource, origin) {
  const canonical = origin.replace(/\/+$/, '') + '/mcp';
  if (rawResource === undefined || rawResource === null || String(rawResource).trim() === '') {
    return canonical;
  }
  const value = String(rawResource).trim().replace(/\/+$/, '');
  if (value === canonical || value === origin.replace(/\/+$/, '')) {
    return canonical;
  }
  fail(400, 'The requested resource does not match this MCP connector.', 'invalid_target');
}

export function protectedResourceMetadata(origin, serviceName = 'PlentyChat') {
  const base = origin.replace(/\/+$/, '');
  return {
    resource: `${base}/mcp`,
    authorization_servers: [base],
    scopes_supported: [...CLAUDE_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: `${serviceName} Claude Connector`,
    resource_documentation: selfHosted() ? 'https://plentychat.co/claude' : `${base}/claude`,
  };
}

export function authorizationServerMetadata(origin) {
  const base = origin.replace(/\/+$/, '');
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/claude/authorize`,
    token_endpoint: `${base}/oauth/claude/token`,
    registration_endpoint: `${base}/oauth/claude/register`,
    revocation_endpoint: `${base}/oauth/claude/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: [...CLAUDE_SCOPES],
    client_id_metadata_document_supported: true,
  };
}

export function wwwAuthenticateHeader(origin, error = null, description = null) {
  const base = origin.replace(/\/+$/, '');
  const parts = [
    `resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
    `scope="${DEFAULT_CLAUDE_SCOPE}"`,
  ];
  if (error) parts.push(`error="${error.replace(/"/g, '')}"`);
  if (description) parts.push(`error_description="${description.replace(/[\r\n"]/g, ' ').slice(0, 200)}"`);
  return `Bearer ${parts.join(', ')}`;
}

function readSingleParam(params, name) {
  if (params instanceof URLSearchParams) {
    const all = params.getAll(name);
    if (all.length > 1) fail(400, `Duplicate parameter: ${name}.`);
    return all[0] ?? '';
  }
  const value = params?.[name];
  if (Array.isArray(value)) fail(400, `Duplicate parameter: ${name}.`);
  return typeof value === 'string' ? value : '';
}

function parseBasicClientAuth(authHeader) {
  if (typeof authHeader !== 'string') return null;
  const match = /^Basic\s+([A-Za-z0-9+/=]{1,2048})$/i.exec(authHeader.trim());
  if (!match) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  const sep = decoded.indexOf(':');
  if (sep < 0) return null;
  try {
    return {
      clientId: decodeURIComponent(decoded.slice(0, sep)),
      clientSecret: decodeURIComponent(decoded.slice(sep + 1)),
    };
  } catch {
    return {
      clientId: decoded.slice(0, sep),
      clientSecret: decoded.slice(sep + 1),
    };
  }
}

const SCOPE_LABELS = {
  'plentychat:setup': 'Set up new customers (Website, Ecommerce, iOS) and complete Getting Started steps',
  'plentychat:migrate': 'Run Intercom API and bundle migrations, readiness audits, and cutover guides',
  'plentychat:read': 'Inspect workspace settings, Help Center articles, teams, and installation status',
  'plentychat:write': 'Update workspace settings, Messenger branding, AI Agent, office hours, invites, and articles',
};

export function renderClaudeAuthPage({
  mode,
  serviceName = 'PlentyChat',
  clientName = 'Claude',
  request = null,
  workspaces = [],
  error = '',
  needTwoFactor = false,
  hasGoogle = false,
  allowLocalOwner = false,
  allowAllOwned = true,
  user = null,
}) {
  const hiddenFields = request
    ? Object.entries(request)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `<input type="hidden" name="${escapeHTML(key)}" value="${escapeHTML(String(value))}">`)
      .join('')
    : '';

  const showRedirectTarget = request?.redirect_uri && !CLAUDE_CALLBACK_URIS.has(request.redirect_uri);
  const redirectHint = showRedirectTarget
    ? `<p class="desk-field-hint">After approval, you will be redirected to <code>${escapeHTML(request.redirect_uri)}</code>.</p>`
    : '';

  let body;
  if (mode === 'error') {
    body = `<p class="form-error" role="alert">${escapeHTML(error || 'This authorization request is invalid.')}</p>
      <p><a class="button" href="/desk">Open ${escapeHTML(serviceName)}</a></p>`;
  } else if (mode === 'login') {
    body = `<p>Sign in to your ${escapeHTML(serviceName)} owner account to connect <strong>${escapeHTML(clientName)}</strong>.</p>
      ${redirectHint}
      ${hasGoogle ? `<form method="post" action="/oauth/claude/authorize" class="desk-form">
        ${hiddenFields}
        <input type="hidden" name="action" value="google-login">
        <button type="submit" class="button google-button"><img src="/google-sign-in.png" alt="" width="18" height="18"><span>Continue with Google</span></button>
      </form>
      <p class="auth-divider"><span>or</span></p>` : ''}
      <form method="post" action="/oauth/claude/authorize" class="desk-form">
        ${hiddenFields}
        <input type="hidden" name="action" value="login">
        <label>Email<input name="email" type="text" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="254" required autofocus></label>
        <label>Password<input name="password" type="password" autocomplete="current-password" maxlength="1024" required></label>
        ${needTwoFactor ? '<label>Authenticator or recovery code<input name="verificationCode" autocomplete="one-time-code" autocapitalize="none" maxlength="22" required></label>' : ''}
        ${error ? `<p class="form-error" role="alert">${escapeHTML(error)}</p>` : ''}
        <div class="dialog-actions">
          <button type="submit" class="button primary">Sign in &amp; continue</button>
        </div>
      </form>
      ${allowLocalOwner ? `<form method="post" action="/oauth/claude/authorize" class="desk-form">
        ${hiddenFields}
        <input type="hidden" name="action" value="local-login">
        <button type="submit" class="button">Continue with local owner account</button>
      </form>` : ''}
      ${selfHosted() ? '' : `<p class="desk-field-hint">New to ${escapeHTML(serviceName)}? <a href="/desk#signup" target="_blank" rel="noopener">Create a free account</a> · <a href="/privacy/claude" target="_blank" rel="noopener">Privacy policy</a></p>`}`;
  } else if (!workspaces.length) {
    body = `<p>Signed in as <strong>${escapeHTML(user?.name || user?.email || user?.username || '')}</strong>, but this account does not own any accessible workspaces with a full seat.</p>
      <p class="desk-field-hint">Only workspace owners can connect Claude to configure channels, Getting Started steps, and Intercom migrations.</p>
      <div class="dialog-actions"><a class="button" href="/desk">Open ${escapeHTML(serviceName)}</a></div>`;
  } else {
    const scopeList = String(request?.scope || DEFAULT_CLAUDE_SCOPE).split(/\s+/).filter(Boolean);
    body = `<p><strong>${escapeHTML(clientName)}</strong> wants to connect to your ${escapeHTML(serviceName)} workspace as <strong>${escapeHTML(user?.name || user?.email || user?.username || '')}</strong>.</p>
      ${redirectHint}
      <ul class="desk-list">${scopeList.map(scope => `<li>${escapeHTML(SCOPE_LABELS[scope] || scope)}</li>`).join('')}</ul>
      <form method="post" action="/oauth/claude/authorize" class="desk-form">
        ${hiddenFields}
        <input type="hidden" name="action" value="consent">
        <label>Default workspace
          <select name="workspace" required>
            ${workspaces.map(({ id, name, environment }) =>
              `<option value="${id}">${escapeHTML(name)}${environment === 'developer' ? ' (Developer)' : ''}</option>`
            ).join('')}
          </select>
        </label>
        ${allowAllOwned ? `<label class="routing-checkbox">
          <input type="checkbox" name="allOwned" value="1" checked>
          <span>Allow creating new workspaces for new customers and switching between workspaces I own</span>
        </label>` : ''}
        ${error ? `<p class="form-error" role="alert">${escapeHTML(error)}</p>` : ''}
        <div class="dialog-actions">
          <button name="decision" value="deny" class="button" formnovalidate>Cancel</button>
          <button name="decision" value="allow" class="button primary">Authorize ${escapeHTML(clientName)}</button>
        </div>
      </form>
      <p class="desk-field-hint">Review what this connector accesses in the ${selfHosted() ? '<a href="https://plentychat.co/claude" target="_blank" rel="noopener">connector docs</a>'
        : '<a href="/privacy/claude" target="_blank" rel="noopener">privacy policy</a> or <a href="/claude" target="_blank" rel="noopener">connector docs</a>'}. You can revoke access anytime in Desk.</p>`;
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Connect ${escapeHTML(clientName)} · ${escapeHTML(serviceName)}</title>
    <link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/desk-controls.css"><link rel="stylesheet" href="/desk.css">
  </head><body class="desk-ui"><main class="auth-screen"><section class="auth-card">
    <span class="brand-mark" aria-hidden="true"></span>
    <h1>Connect ${escapeHTML(clientName)}</h1>
    ${body}
  </section></main></body></html>`;
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {ReturnType<typeof import('./claude-connector-oauth.mjs').configureClaudeConnector>} [config]
 * @param {() => number} [now]
 * @param {ReturnType<typeof import('./workspace-scim.mjs').openWorkspaceScim> | null} [scim]
 * @param {ReturnType<typeof import('./workspace-saml.mjs').openWorkspaceSaml> | null} [saml]
 */
export function openClaudeConnectorAuth(
  db,
  transaction,
  accounts,
  audit,
  config = configureClaudeConnector({}),
  now = Date.now,
  scim = null,
  saml = null,
) {
  const getClient = db.prepare(`SELECT client_id AS clientId, client_name AS clientName, redirect_uris AS redirectUris,
    auth_method AS authMethod, secret_hash AS secretHash, is_dynamic AS isDynamic, created_at AS createdAt
    FROM claude_oauth_clients WHERE client_id = ?`);
  const insertClient = db.prepare(`INSERT INTO claude_oauth_clients
    (client_id, client_name, redirect_uris, auth_method, secret_hash, is_dynamic, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?)`);
  const pruneDynamicClients = db.prepare(`DELETE FROM claude_oauth_clients WHERE is_dynamic = 1
    AND client_id NOT IN (SELECT client_id FROM claude_oauth_clients WHERE is_dynamic = 1 ORDER BY created_at DESC LIMIT ?)
    AND NOT EXISTS (SELECT 1 FROM claude_oauth_grants g WHERE g.client_id = claude_oauth_clients.client_id AND g.revoked_at IS NULL)`);

  const insertGrant = db.prepare(`INSERT INTO claude_oauth_grants
    (client_id, client_name, user_id, workspace_id, all_owned, saml_revision, scope, resource, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const getGrant = db.prepare(`SELECT id, client_id AS clientId, client_name AS clientName, user_id AS userId,
    workspace_id AS workspaceId, all_owned AS allOwned, saml_revision AS samlRevision, scope, resource,
    created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
    FROM claude_oauth_grants WHERE id = ?`);
  const revokeGrantRow = db.prepare('UPDATE claude_oauth_grants SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?');
  const revokeGrantTokens = db.prepare('UPDATE claude_oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE grant_id = ?');
  const touchGrant = db.prepare('UPDATE claude_oauth_grants SET last_used_at = ? WHERE id = ?');

  const insertCode = db.prepare(`INSERT INTO claude_oauth_codes
    (digest, grant_id, client_id, redirect_uri, challenge, resource, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const getCode = db.prepare(`SELECT digest, grant_id AS grantId, client_id AS clientId, redirect_uri AS redirectUri,
    challenge, resource, expires_at AS expiresAt, used_at AS usedAt
    FROM claude_oauth_codes WHERE digest = ?`);
  const consumeCode = db.prepare('UPDATE claude_oauth_codes SET used_at = ? WHERE digest = ?');
  const pruneCodes = db.prepare('DELETE FROM claude_oauth_codes WHERE expires_at <= ?');

  const insertToken = db.prepare(`INSERT INTO claude_oauth_tokens (digest, grant_id, kind, expires_at) VALUES (?, ?, ?, ?)`);
  const getToken = db.prepare(`SELECT t.digest, t.grant_id AS grantId, t.kind, t.expires_at AS expiresAt, t.revoked_at AS tokenRevokedAt,
    g.client_id AS clientId, g.client_name AS clientName, g.user_id AS userId, g.workspace_id AS workspaceId,
    g.all_owned AS allOwned, g.saml_revision AS samlRevision, g.scope, g.resource,
    g.created_at AS issuedAt, g.last_used_at AS lastUsedAt, g.revoked_at AS grantRevokedAt
    FROM claude_oauth_tokens t JOIN claude_oauth_grants g ON g.id = t.grant_id
    WHERE t.digest = ?`);
  const revokeOneToken = db.prepare('UPDATE claude_oauth_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE digest = ?');
  const pruneTokens = db.prepare('DELETE FROM claude_oauth_tokens WHERE expires_at <= ?');
  const hasActiveGrantToken = db.prepare(`SELECT 1 FROM claude_oauth_grants g
    WHERE g.id = ? AND g.revoked_at IS NULL
      AND EXISTS (SELECT 1 FROM claude_oauth_tokens t WHERE t.grant_id = g.id AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > ?)`);

  // Every workspace owner can see and revoke grants targeting this workspace directly OR all_owned grants
  // belonging to any active full-seat owner of this workspace (unless SAML blocks cross-workspace access).
  const listGrantsForWorkspace = db.prepare(`SELECT g.id, g.client_id AS clientId, g.client_name AS clientName,
    g.user_id AS userId, u.name AS userName, g.workspace_id AS workspaceId, g.all_owned AS allOwned,
    g.scope, g.created_at AS createdAt, g.last_used_at AS lastUsedAt,
    (SELECT MAX(t.expires_at) FROM claude_oauth_tokens t WHERE t.grant_id = g.id AND t.revoked_at IS NULL AND t.expires_at > ?) AS activeUntil
    FROM claude_oauth_grants g JOIN users u ON u.id = g.user_id
    WHERE g.revoked_at IS NULL AND (
      g.workspace_id = ?
      OR (? = 1 AND g.all_owned = 1 AND EXISTS (
        SELECT 1 FROM active_memberships m
        WHERE m.workspace_id = ? AND m.user_id = g.user_id AND m.role = 'owner' AND m.seat = 'full' AND m.active_since <= g.created_at
      ))
    )
    ORDER BY COALESCE(g.last_used_at, g.created_at) DESC, g.id DESC LIMIT 50`);

  const countPersonalTokens = db.prepare(`SELECT COUNT(*) AS count FROM claude_connector_tokens
    WHERE workspace_id = ? AND revoked_at IS NULL`);
  const insertPersonalToken = db.prepare(`INSERT INTO claude_connector_tokens
    (workspace_id, user_id, all_owned, saml_revision, name, token_hash, last_four, scope, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const getPersonalByHash = db.prepare(`SELECT id, workspace_id AS workspaceId, user_id AS userId, all_owned AS allOwned,
    saml_revision AS samlRevision, name, scope, created_at AS createdAt, last_used_at AS lastUsedAt, revoked_at AS revokedAt
    FROM claude_connector_tokens WHERE token_hash = ?`);
  const touchPersonalToken = db.prepare('UPDATE claude_connector_tokens SET last_used_at = ? WHERE id = ?');
  const listPersonalTokens = db.prepare(`SELECT t.id, t.workspace_id AS workspaceId, t.user_id AS userId, u.name AS userName,
    t.all_owned AS allOwned, t.name, t.last_four AS lastFour, t.scope, t.created_at AS createdAt, t.last_used_at AS lastUsedAt
    FROM claude_connector_tokens t JOIN users u ON u.id = t.user_id
    WHERE t.revoked_at IS NULL AND (
      t.workspace_id = ?
      OR (? = 1 AND t.all_owned = 1 AND EXISTS (
        SELECT 1 FROM active_memberships m
        WHERE m.workspace_id = ? AND m.user_id = t.user_id AND m.role = 'owner' AND m.seat = 'full' AND m.active_since <= t.created_at
      ))
    )
    ORDER BY t.id DESC LIMIT 50`);
  const getPersonalById = db.prepare(`SELECT id, workspace_id AS workspaceId, user_id AS userId, all_owned AS allOwned,
    name, created_at AS createdAt, revoked_at AS revokedAt FROM claude_connector_tokens WHERE id = ?`);
  const revokePersonalRow = db.prepare('UPDATE claude_connector_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?');
  const activeOwnerOnWorkspace = db.prepare(`SELECT 1 FROM active_memberships
    WHERE workspace_id = ? AND user_id = ? AND role = 'owner' AND seat = 'full' AND active_since <= ?`);

  async function registerClient(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      fail(400, 'Provide a valid client registration payload.', 'invalid_client_metadata');
    }
    const rawName = typeof input.client_name === 'string' && input.client_name.trim()
      ? input.client_name.trim().slice(0, 80) : 'Claude';
    const uris = input.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || uris.some(uri => !isAllowedRedirectUri(uri, config))) {
      fail(400, 'Provide allowed Claude or loopback redirect_uris.', 'invalid_redirect_uri');
    }
    const uniqueUris = [...new Set(uris)];
    const authMethod = input.token_endpoint_auth_method ?? 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(authMethod)) {
      fail(400, 'Unsupported token_endpoint_auth_method.', 'invalid_client_metadata');
    }
    const clientId = 'bcm_client_' + randomToken(16);
    const clientSecret = authMethod === 'none' ? null : 'bcm_secret_' + randomToken(24);
    const createdAt = now();
    return transaction(async () => {
      await insertClient.run(clientId, rawName, JSON.stringify(uniqueUris), authMethod, clientSecret ? tokenHash(clientSecret) : null, createdAt);
      await pruneDynamicClients.run(MAX_DYNAMIC_CLIENTS);
      return {
        client_id: clientId,
        client_id_issued_at: Math.floor(createdAt / 1000),
        client_name: rawName,
        redirect_uris: uniqueUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: authMethod,
        ...(clientSecret && { client_secret: clientSecret, client_secret_expires_at: 0 }),
      };
    });
  }

  async function resolveClient(clientId, redirectUri = null) {
    if (typeof clientId !== 'string' || !clientId.trim() || clientId.length > 1024) return null;
    const trimmed = clientId.trim();
    const stored = await getClient.get(trimmed);
    if (stored) {
      const redirectUris = JSON.parse(stored.redirectUris);
      if (redirectUri !== null && !redirectUris.includes(redirectUri)) return null;
      return {
        clientId: stored.clientId,
        clientName: stored.clientName,
        redirectUris,
        authMethod: stored.authMethod,
        secretHash: stored.secretHash,
      };
    }
    if (BUILTIN_CLIENT_IDS.has(trimmed)) {
      if (redirectUri !== null && !isAllowedRedirectUri(redirectUri, config)) return null;
      return {
        clientId: trimmed,
        clientName: 'Claude Connector',
        redirectUris: [...CLAUDE_CALLBACK_URIS],
        authMethod: 'none',
        secretHash: null,
        cimd: false,
      };
    }
    if (isClaudeCimdClientId(trimmed, config)) {
      const clientHost = URL.parse(trimmed)?.hostname?.toLowerCase() || '';
      if (CLAUDE_CIMD_HOSTS.has(clientHost)) {
        // Official Claude CIMD client IDs may ONLY redirect to official Claude callbacks (never loopback).
        if (redirectUri !== null && !CLAUDE_CALLBACK_URIS.has(redirectUri)) return null;
        return {
          clientId: trimmed,
          clientName: 'Claude',
          redirectUris: [...CLAUDE_CALLBACK_URIS],
          authMethod: 'none',
          secretHash: null,
          cimd: true,
        };
      }
      // Extra operator-configured CIMD host: redirect_uri must stay on the exact same HTTPS host.
      if (redirectUri !== null) {
        const parsedRedirect = URL.parse(redirectUri);
        if (!parsedRedirect || parsedRedirect.href !== redirectUri || parsedRedirect.protocol !== 'https:' ||
            parsedRedirect.port || parsedRedirect.username || parsedRedirect.password || parsedRedirect.hash ||
            parsedRedirect.pathname === '/' || parsedRedirect.hostname.toLowerCase() !== clientHost) {
          return null;
        }
      }
      return {
        clientId: trimmed,
        clientName: clientHost,
        redirectUris: [],
        authMethod: 'none',
        secretHash: null,
        cimd: true,
      };
    }
    return null;
  }

  async function parseAuthorizeRequest(params, origin) {
    const response_type = readSingleParam(params, 'response_type');
    const client_id = readSingleParam(params, 'client_id');
    const redirect_uri = readSingleParam(params, 'redirect_uri');
    const state = readSingleParam(params, 'state');
    const code_challenge = readSingleParam(params, 'code_challenge');
    const code_challenge_method = readSingleParam(params, 'code_challenge_method');
    const rawScope = readSingleParam(params, 'scope');
    const rawResource = readSingleParam(params, 'resource');

    if (response_type !== 'code') fail(400, 'response_type must be "code".', 'unsupported_response_type');
    if (!redirect_uri || !isAllowedRedirectUri(redirect_uri, config)) {
      fail(400, 'This redirect_uri is not allowed for the Claude connector.');
    }
    const client = await resolveClient(client_id, redirect_uri);
    if (!client) fail(400, 'Unknown client_id or mismatched redirect_uri.');
    if (code_challenge_method !== 'S256' || !PKCE_CHALLENGE_RE.test(code_challenge)) {
      fail(400, 'PKCE with code_challenge_method=S256 is required.');
    }
    if (state && !STATE_RE.test(state)) fail(400, 'Invalid state parameter.');
    const scope = normalizeScopes(rawScope);
    const resource = normalizeResource(rawResource, origin);

    return {
      client,
      request: {
        response_type,
        client_id,
        redirect_uri,
        ...(state && { state }),
        code_challenge,
        code_challenge_method,
        scope,
        resource,
      },
    };
  }

  async function issueCode({ client, userId, workspaceId, allOwned, samlRevision = null, scope, redirectUri, codeChallenge, resource }) {
    const at = now();
    const effectiveAllOwned = samlRevision !== null ? false : Boolean(allOwned);
    return transaction(async () => {
      await pruneCodes.run(at);
      await pruneTokens.run(at);
      const { id: grantId } = await insertGrant.get(
        client.clientId,
        client.clientName,
        userId,
        workspaceId,
        effectiveAllOwned ? 1 : 0,
        samlRevision,
        scope,
        resource,
        at,
      );
      const code = 'bcmd_' + randomToken(32);
      await insertCode.run(tokenHash(code), grantId, client.clientId, redirectUri, codeChallenge, resource, at + AUTH_CODE_TTL_MS);
      if (audit && workspaceId) {
        await audit(workspaceId, userId, 'Authorized Claude connector', client.clientName, effectiveAllOwned ? 'All owned workspaces' : 'Selected workspace');
      }
      return { code, grantId };
    });
  }

  function verifyClientSecret(client, params, authHeader) {
    if (client.authMethod === 'none') return true;
    const basic = parseBasicClientAuth(authHeader);
    let submitted = '';
    if (basic && basic.clientId === client.clientId) submitted = basic.clientSecret;
    else submitted = readSingleParam(params, 'client_secret');
    if (!submitted || !client.secretHash) return false;
    return safeEqual(tokenHash(submitted), client.secretHash);
  }

  async function exchangeToken(params, authHeader, origin) {
    const grantType = readSingleParam(params, 'grant_type');
    const basic = parseBasicClientAuth(authHeader);
    const clientId = readSingleParam(params, 'client_id') || basic?.clientId || '';
    const at = now();

    async function samlBlocked(workspaceId, allOwned, samlRevision) {
      if (!saml || !workspaceId) return false;
      const requiredRev = await saml.enforcedRevision(workspaceId);
      if (requiredRev === null) return false;
      return Boolean(allOwned) || samlRevision !== requiredRev;
    }

    function replayError(description, grantId) {
      const result = { error: 'invalid_grant', error_description: description };
      Object.defineProperty(result, 'revokedGrantId', { value: grantId, enumerable: false });
      return result;
    }

    if (grantType === 'authorization_code') {
      const code = readSingleParam(params, 'code');
      const redirectUri = readSingleParam(params, 'redirect_uri');
      const verifier = readSingleParam(params, 'code_verifier');
      const rawResource = readSingleParam(params, 'resource');
      if (!clientId || !AUTH_CODE_RE.test(code) || !PKCE_VERIFIER_RE.test(verifier)) {
        return { error: 'invalid_grant', error_description: 'Missing or invalid authorization code parameters.' };
      }
      const client = await resolveClient(clientId, redirectUri || null);
      if (!client || !verifyClientSecret(client, params, authHeader)) {
        return { error: 'invalid_client', error_description: 'Client authentication failed.' };
      }
      const expectedChallenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
      const codeDigest = tokenHash(code);
      // Read-first before transaction() so unknown/expired/invalid codes never acquire Postgres's write lock.
      const preEntry = await getCode.get(codeDigest);
      if (!preEntry || preEntry.clientId !== client.clientId || preEntry.redirectUri !== redirectUri) {
        return { error: 'invalid_grant', error_description: 'Authorization code is invalid.' };
      }
      if (preEntry.usedAt === null) {
        if (preEntry.expiresAt <= at) {
          return { error: 'invalid_grant', error_description: 'Authorization code expired.' };
        }
        if (!safeEqual(preEntry.challenge, expectedChallenge)) {
          return { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' };
        }
      }
      return transaction(async () => {
        const entry = await getCode.get(codeDigest);
        if (!entry || entry.clientId !== client.clientId || entry.redirectUri !== redirectUri) {
          return { error: 'invalid_grant', error_description: 'Authorization code is invalid.' };
        }
        if (entry.usedAt !== null) {
          // RFC 6749 §4.1.2 / OAuth 2.1: revoke all tokens issued under this grant on replay.
          await revokeGrantRow.run(at, entry.grantId);
          await revokeGrantTokens.run(at, entry.grantId);
          return replayError('Authorization code was already used.', entry.grantId);
        }
        if (entry.expiresAt <= at) {
          return { error: 'invalid_grant', error_description: 'Authorization code expired.' };
        }
        if (!safeEqual(entry.challenge, expectedChallenge)) {
          return { error: 'invalid_grant', error_description: 'PKCE code_verifier verification failed.' };
        }
        if (rawResource) {
          let normalized;
          try { normalized = normalizeResource(rawResource, origin); } catch { return { error: 'invalid_target', error_description: 'Resource mismatch.' }; }
          if (normalized !== entry.resource) return { error: 'invalid_target', error_description: 'Resource mismatch.' };
        }
        const grant = await getGrant.get(entry.grantId);
        if (!grant || grant.revokedAt !== null) {
          return { error: 'invalid_grant', error_description: 'Authorization grant was revoked.' };
        }
        if (scim && !(await scim.canSignIn(grant.userId))) {
          return { error: 'invalid_grant', error_description: 'This account is suspended.' };
        }
        if (grant.workspaceId) {
          const membership = await accounts.workspaceFor(grant.workspaceId, grant.userId, grant.createdAt);
          if (!membership || membership.role !== 'owner' || membership.seat !== 'full') {
            return { error: 'invalid_grant', error_description: 'Workspace owner permissions are no longer active.' };
          }
          if (await samlBlocked(grant.workspaceId, grant.allOwned, grant.samlRevision)) {
            return { error: 'invalid_grant', error_description: 'This workspace requires SAML single sign-on. Re-authorize Claude after signing in with SAML.' };
          }
        }
        await consumeCode.run(at, entry.digest);
        const accessToken = 'bcmc_' + randomToken(32);
        const refreshToken = 'bcmr_' + randomToken(32);
        await insertToken.run(tokenHash(accessToken), grant.id, 'access', at + ACCESS_TOKEN_SECONDS * 1000);
        await insertToken.run(tokenHash(refreshToken), grant.id, 'refresh', at + REFRESH_TOKEN_SECONDS * 1000);
        await touchGrant.run(at, grant.id);
        return {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_SECONDS,
          refresh_token: refreshToken,
          scope: grant.scope,
        };
      });
    }

    if (grantType === 'refresh_token') {
      const submitted = readSingleParam(params, 'refresh_token');
      const rawResource = readSingleParam(params, 'resource');
      if (!REFRESH_TOKEN_RE.test(submitted)) {
        return { error: 'invalid_grant', error_description: 'Invalid refresh token.' };
      }
      const tokenDigest = tokenHash(submitted);
      // Read-first and authenticate client before transaction() so invalid refresh requests never take Postgres's write lock.
      const preRecord = await getToken.get(tokenDigest);
      if (!preRecord || preRecord.kind !== 'refresh') {
        return { error: 'invalid_grant', error_description: 'Invalid refresh token.' };
      }
      if (clientId && preRecord.clientId !== clientId) {
        return { error: 'invalid_grant', error_description: 'Refresh token does not belong to this client.' };
      }
      const client = await resolveClient(preRecord.clientId, null);
      if (!client || !verifyClientSecret(client, params, authHeader)) {
        return { error: 'invalid_client', error_description: 'Client authentication failed.' };
      }
      if (preRecord.tokenRevokedAt === null && (preRecord.grantRevokedAt !== null || preRecord.expiresAt <= at)) {
        return { error: 'invalid_grant', error_description: 'Refresh token expired or revoked.' };
      }
      return transaction(async () => {
        const record = await getToken.get(tokenDigest);
        if (!record || record.kind !== 'refresh') {
          return { error: 'invalid_grant', error_description: 'Invalid refresh token.' };
        }
        if (record.tokenRevokedAt !== null) {
          // Refresh token replay: revoke entire grant family.
          await revokeGrantRow.run(at, record.grantId);
          await revokeGrantTokens.run(at, record.grantId);
          return replayError('Refresh token was already rotated or revoked.', record.grantId);
        }
        if (record.grantRevokedAt !== null || record.expiresAt <= at) {
          return { error: 'invalid_grant', error_description: 'Refresh token expired or revoked.' };
        }
        if (rawResource) {
          let normalized;
          try { normalized = normalizeResource(rawResource, origin); } catch { return { error: 'invalid_target', error_description: 'Resource mismatch.' }; }
          if (normalized !== record.resource) return { error: 'invalid_target', error_description: 'Resource mismatch.' };
        }
        if (scim && !(await scim.canSignIn(record.userId))) {
          return { error: 'invalid_grant', error_description: 'This account is suspended.' };
        }
        if (record.workspaceId) {
          const membership = await accounts.workspaceFor(record.workspaceId, record.userId, record.issuedAt);
          if (!membership || membership.role !== 'owner' || membership.seat !== 'full') {
            return { error: 'invalid_grant', error_description: 'Workspace owner permissions are no longer active.' };
          }
          if (await samlBlocked(record.workspaceId, record.allOwned, record.samlRevision)) {
            return { error: 'invalid_grant', error_description: 'This workspace requires SAML single sign-on. Re-authorize Claude after signing in with SAML.' };
          }
        }
        await revokeOneToken.run(at, record.digest);
        const accessToken = 'bcmc_' + randomToken(32);
        const refreshToken = 'bcmr_' + randomToken(32);
        await insertToken.run(tokenHash(accessToken), record.grantId, 'access', at + ACCESS_TOKEN_SECONDS * 1000);
        await insertToken.run(tokenHash(refreshToken), record.grantId, 'refresh', at + REFRESH_TOKEN_SECONDS * 1000);
        await touchGrant.run(at, record.grantId);
        return {
          access_token: accessToken,
          token_type: 'Bearer',
          expires_in: ACCESS_TOKEN_SECONDS,
          refresh_token: refreshToken,
          scope: record.scope,
        };
      });
    }

    return { error: 'unsupported_grant_type', error_description: 'Use authorization_code or refresh_token.' };
  }

  async function revokeToken(token) {
    if (typeof token !== 'string' || !token) return { revoked: false };
    const at = now();
    if (ACCESS_TOKEN_RE.test(token) || REFRESH_TOKEN_RE.test(token)) {
      const record = await getToken.get(tokenHash(token));
      if (!record) return { revoked: false };
      await transaction(async () => {
        if (record.kind === 'refresh') {
          await revokeGrantRow.run(at, record.grantId);
          await revokeGrantTokens.run(at, record.grantId);
        } else {
          await revokeOneToken.run(at, record.digest);
        }
      });
      return { revoked: true, grantId: record.grantId };
    }
    if (PERSONAL_TOKEN_RE.test(token)) {
      const record = await getPersonalByHash.get(tokenHash(token));
      if (!record) return { revoked: false };
      await revokePersonalRow.run(at, record.id);
      return { revoked: true, tokenId: record.id };
    }
    return { revoked: false };
  }

  async function authenticateBearer(token) {
    if (typeof token !== 'string' || !token) return null;
    const at = now();
    if (ACCESS_TOKEN_RE.test(token)) {
      const record = await getToken.get(tokenHash(token));
      if (!record || record.kind !== 'access' || record.tokenRevokedAt !== null || record.grantRevokedAt !== null || record.expiresAt <= at) {
        return null;
      }
      if (scim && !(await scim.canSignIn(record.userId))) return null;
      const user = await accounts.user(record.userId);
      if (!user) return null;
      if (!record.lastUsedAt || at - record.lastUsedAt >= TOUCH_INTERVAL_MS) {
        await touchGrant.run(at, record.grantId);
      }
      return {
        kind: 'oauth',
        grantId: record.grantId,
        clientId: record.clientId,
        clientName: record.clientName,
        user,
        workspaceId: record.workspaceId,
        allOwned: Boolean(record.allOwned),
        samlRevision: record.samlRevision ?? null,
        scopes: new Set(normalizeScopes(record.scope).split(/\s+/).filter(Boolean)),
        resource: record.resource,
        issuedAt: record.issuedAt,
        expiresAt: record.expiresAt,
      };
    }
    if (PERSONAL_TOKEN_RE.test(token)) {
      const record = await getPersonalByHash.get(tokenHash(token));
      if (!record || record.revokedAt !== null) return null;
      if (scim && !(await scim.canSignIn(record.userId))) return null;
      const user = await accounts.user(record.userId);
      if (!user) return null;
      if (!record.lastUsedAt || at - record.lastUsedAt >= TOUCH_INTERVAL_MS) {
        await touchPersonalToken.run(at, record.id);
      }
      return {
        kind: 'personal',
        tokenId: record.id,
        clientName: record.name,
        user,
        workspaceId: record.workspaceId,
        allOwned: Boolean(record.allOwned),
        samlRevision: record.samlRevision ?? null,
        scopes: new Set(normalizeScopes(record.scope).split(/\s+/).filter(Boolean)),
        resource: null,
        issuedAt: record.createdAt,
        expiresAt: null,
      };
    }
    return null;
  }

  async function isCredentialActive({ grantId = null, tokenId = null, userId, expiresAt = null }) {
    const at = now();
    if (expiresAt !== null && at >= expiresAt) return false;
    if (scim && !(await scim.canSignIn(userId))) return false;
    if (grantId !== null) return Boolean(await hasActiveGrantToken.get(grantId, at));
    if (tokenId !== null) {
      const row = await getPersonalById.get(tokenId);
      return Boolean(row && row.revokedAt === null);
    }
    return false;
  }

  async function createPersonalToken(workspaceId, userId, input = {}) {
    const rawName = typeof input?.name === 'string' ? input.name.trim() : '';
    const name = rawName || 'Claude connector token';
    if (name.length > 80) fail(400, 'Enter a token name of up to 80 characters.');
    const samlRevision = input?.samlRevision ?? null;
    const allOwned = samlRevision !== null ? false : Boolean(input?.allOwned);
    const scope = normalizeScopes(input?.scope);
    const at = now();
    return transaction(async () => {
      if ((await countPersonalTokens.get(workspaceId)).count >= MAX_PERSONAL_TOKENS) {
        fail(409, `Revoke an unused token before creating more than ${MAX_PERSONAL_TOKENS} tokens.`);
      }
      const secret = 'bcmt_' + randomToken(32);
      const lastFour = secret.slice(-4);
      const { id } = await insertPersonalToken.get(
        workspaceId,
        userId,
        allOwned ? 1 : 0,
        samlRevision,
        name,
        tokenHash(secret),
        lastFour,
        scope,
        at,
      );
      if (audit) {
        await audit(workspaceId, userId, 'Created Claude connector token', name, allOwned ? 'All owned workspaces' : 'This workspace');
      }
      return {
        id,
        name,
        token: secret,
        lastFour,
        allOwned,
        scope,
        createdAt: at,
      };
    });
  }

  async function listAccess(workspaceId) {
    const at = now();
    const allowAllOwned = !saml || (await saml.enforcedRevision(workspaceId)) === null;
    const grants = await listGrantsForWorkspace.all(at, workspaceId, allowAllOwned ? 1 : 0, workspaceId);
    const tokens = await listPersonalTokens.all(workspaceId, allowAllOwned ? 1 : 0, workspaceId);
    return {
      grants: grants.map(row => ({
        ...row,
        allOwned: Boolean(row.allOwned),
        active: Boolean(row.activeUntil),
      })),
      tokens: tokens.map(row => ({
        ...row,
        allOwned: Boolean(row.allOwned),
      })),
    };
  }

  async function revokeGrantById(grantId, workspaceId, userId) {
    if (!Number.isSafeInteger(grantId) || grantId < 1) fail(404, 'Claude connection not found.');
    const at = now();
    return transaction(async () => {
      const grant = await getGrant.get(grantId);
      const allowAllOwned = !saml || (await saml.enforcedRevision(workspaceId)) === null;
      const coversWorkspace = grant && (
        grant.workspaceId === workspaceId ||
        (allowAllOwned && Boolean(grant.allOwned) && Boolean(await activeOwnerOnWorkspace.get(workspaceId, grant.userId, grant.createdAt)))
      );
      if (!grant || grant.revokedAt !== null || !coversWorkspace) {
        fail(404, 'Claude connection not found.');
      }
      await revokeGrantRow.run(at, grantId);
      await revokeGrantTokens.run(at, grantId);
      if (audit) await audit(workspaceId, userId, 'Revoked Claude connector grant', grant.clientName, '');
      return { revoked: true, id: grantId };
    });
  }

  async function revokePersonalTokenById(tokenId, workspaceId, userId) {
    if (!Number.isSafeInteger(tokenId) || tokenId < 1) fail(404, 'Claude connector token not found.');
    const at = now();
    return transaction(async () => {
      const token = await getPersonalById.get(tokenId);
      const allowAllOwned = !saml || (await saml.enforcedRevision(workspaceId)) === null;
      const coversWorkspace = token && (
        token.workspaceId === workspaceId ||
        (allowAllOwned && Boolean(token.allOwned) && Boolean(await activeOwnerOnWorkspace.get(workspaceId, token.userId, token.createdAt)))
      );
      if (!token || token.revokedAt !== null || !coversWorkspace) {
        fail(404, 'Claude connector token not found.');
      }
      await revokePersonalRow.run(at, tokenId);
      if (audit) await audit(workspaceId, userId, 'Revoked Claude connector token', token.name, '');
      return { revoked: true, id: tokenId };
    });
  }

  return {
    config,
    registerClient,
    resolveClient,
    parseAuthorizeRequest,
    issueCode,
    exchangeToken,
    revokeToken,
    authenticateBearer,
    isCredentialActive,
    createPersonalToken,
    listAccess,
    revokeGrantById,
    revokePersonalTokenById,
  };
}
