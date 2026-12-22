import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';
import { escapeHTML } from './public/article-content.js';

const scope = 'contacts:read';
const tokenSeconds = 3600;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const statePattern = /^[A-Za-z0-9._~-]{24,128}$/;
const random = () => randomBytes(32).toString('base64url');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function configureDemoOAuth(source, enabled) {
  if (!source || !enabled) return null;
  let input;
  try { input = JSON.parse(source); } catch { throw new Error('Provide valid JSON in SUPPORT_DEMO_OAUTH_APP.'); }
  const { id, name, redirectUri } = input ?? {};
  const redirect = typeof redirectUri === 'string' && URL.parse(redirectUri);
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{3,80}$/.test(id) || typeof name !== 'string' || !name.trim() || name.length > 80 ||
      !redirect || redirect.href !== redirectUri || redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1' ||
      !redirect.port || redirect.pathname === '/' || redirect.username || redirect.password || redirect.search || redirect.hash)
    throw new Error('Set the demo OAuth app ID, name, and a fixed HTTP callback on 127.0.0.1 with an explicit port and path.');
  return { id, name: name.trim(), redirectUri, redirectOrigin: redirect.origin };
}

function readFields(params, names) {
  return Object.fromEntries(names.map(name => [name, params.getAll(name).length === 1 ? params.get(name) : '']));
}

/**
 * @param {ReturnType<typeof import('./demo-oauth.mjs').configureDemoOAuth>} app
 */
export function oauthRequest(params, app) {
  const fields = readFields(params, ['response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method']);
  if (fields.response_type !== 'code' || fields.client_id !== app.id || fields.redirect_uri !== app.redirectUri || fields.scope !== scope ||
      !statePattern.test(fields.state) || !tokenPattern.test(fields.code_challenge) || fields.code_challenge_method !== 'S256')
    fail(400, 'The app authorization request is invalid.');
  return fields;
}

/**
 * @param {ReturnType<typeof import('./demo-oauth.mjs').configureDemoOAuth>} app
 * @param {Awaited<ReturnType<typeof import('./in-order.mjs').filterInOrder>>} workspaces
 */
export function oauthConsent(app, request, workspaces) {
  const form = !request ? '<p>Sign in to PlentyChat, then reopen the authorization request from the test app.</p><a href="/desk">Open PlentyChat</a>' :
    !workspaces.length ? '<p>Create a Developer workspace as an owner in PlentyChat, then return to the test app.</p><a href="/desk">Open PlentyChat</a>' :
      `<p>${escapeHTML(app.name)} requests permission to read contact names and IDs in the developer workspace you choose.</p>
      <form method="post" action="/oauth/authorize" class="desk-form">
      ${Object.entries(request).map(([key, value]) => `<input type="hidden" name="${key}" value="${escapeHTML(value)}">`).join('')}
      <label>Developer workspace<select name="workspace" required><option value="">Choose workspace</option>
      ${workspaces.map(({ id, name }) => `<option value="${id}">${escapeHTML(name)}</option>`).join('')}</select></label>
      <div class="dialog-actions"><button name="decision" value="deny" class="button" formnovalidate>Cancel</button>
      <button name="decision" value="allow" class="button primary">Authorize app</button></div></form>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Authorize test app</title><link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/desk.css"></head>
    <body><main class="auth-screen"><section class="auth-card"><h1>Authorize test app</h1>${form}</section></main></body></html>`;
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./demo-oauth.mjs').configureDemoOAuth>} app
 */
export function openDemoOAuth(db, transaction, app, audit) {
  const add = db.prepare(`INSERT INTO demo_oauth_codes(digest,workspace_id,actor,client,redirect,scope,challenge,expires_at)
    VALUES(?,?,?,?,?,?,?,?)`);
  const activeOwner = `JOIN active_memberships m ON m.workspace_id=c.workspace_id AND m.user_id=c.actor AND m.role='owner' AND m.seat='full'
    JOIN workspaces w ON w.id=c.workspace_id AND w.environment='developer'`;
  const code = db.prepare(`SELECT c.workspace_id AS workspace,c.challenge,c.used_at AS usedAt,c.expires_at AS expiry FROM demo_oauth_codes c
    ${activeOwner} WHERE c.digest=? AND c.client=? AND c.redirect=?`);
  const consume = db.prepare('UPDATE demo_oauth_codes SET used_at=? WHERE digest=?');
  const addToken = db.prepare('INSERT INTO demo_oauth_tokens(digest,code_digest,workspace_id,expires_at) VALUES(?,?,?,?)');
  const deleteGrant = db.prepare('DELETE FROM demo_oauth_tokens WHERE code_digest=?');
  const tokens = db.prepare(`SELECT c.workspace_id AS workspace,c.scope,t.expires_at AS expiry FROM demo_oauth_tokens t
    JOIN demo_oauth_codes c ON c.digest=t.code_digest AND c.workspace_id=t.workspace_id
    ${activeOwner} WHERE c.client=? AND c.redirect=? AND t.digest=? AND t.expires_at>?`);
  const installation = db.prepare(`SELECT MAX(t.expires_at) AS expiresAt FROM demo_oauth_tokens t
    JOIN demo_oauth_codes c ON c.digest=t.code_digest AND c.workspace_id=t.workspace_id
    ${activeOwner} WHERE c.workspace_id=? AND c.client=? AND c.redirect=? AND t.expires_at>?`);
  const pending = db.prepare(`SELECT 1 FROM demo_oauth_codes WHERE workspace_id=? AND client=? AND redirect=? AND used_at IS NULL AND expires_at>? LIMIT 1`);
  const removeInstallation = db.prepare('DELETE FROM demo_oauth_codes WHERE workspace_id=? AND client=? AND redirect=?');
  const removeExpiredTokens = db.prepare('DELETE FROM demo_oauth_tokens WHERE expires_at<=?');
  const removeExpiredCodes = db.prepare(`DELETE FROM demo_oauth_codes AS c WHERE c.expires_at<=?
    AND NOT EXISTS(SELECT 1 FROM demo_oauth_tokens t WHERE t.code_digest=c.digest)`);
  const contacts = db.prepare(`SELECT id,name FROM contacts WHERE workspace_id=? AND archived_at IS NULL AND merged_into IS NULL ORDER BY id LIMIT 100`);

  async function issue(workspace, actor, request, now = Date.now()) {
    return transaction(async () => {
      await removeExpiredTokens.run(now);
      await removeExpiredCodes.run(now);
      const secret = random();
      await add.run(tokenHash(secret), workspace, actor, app.id, app.redirectUri, scope, request.code_challenge, now + 120_000);
      await audit(workspace, actor, 'Authorized test application', app.name, scope);
      return secret;
    });
  }

  async function exchange(params, now = Date.now()) {
    const { grant_type, client_id, redirect_uri, code: submitted, code_verifier } = readFields(params,
      ['grant_type', 'client_id', 'redirect_uri', 'code', 'code_verifier']);
    if (grant_type !== 'authorization_code') return { error: 'unsupported_grant_type' };
    if (client_id !== app.id || redirect_uri !== app.redirectUri || !tokenPattern.test(submitted) || !verifierPattern.test(code_verifier))
      return { error: 'invalid_grant' };
    const challenge = createHash('sha256').update(code_verifier, 'ascii').digest('base64url');
    return transaction(async () => {
      const hash = tokenHash(submitted);
      const entry = await code.get(hash, app.id, app.redirectUri);
      if (!entry || !timingSafeEqual(Buffer.from(entry.challenge), Buffer.from(challenge))) return { error: 'invalid_grant' };
      if (entry.usedAt !== null) {
        await deleteGrant.run(hash);
        return { error: 'invalid_grant' };
      }
      if (entry.expiry <= now) return { error: 'invalid_grant' };
      await consume.run(now, hash);
      const secret = 'demoapp_' + random();
      await addToken.run(tokenHash(secret), hash, entry.workspace, now + tokenSeconds * 1000);
      return { access_token: secret, token_type: 'Bearer', expires_in: tokenSeconds, scope };
    });
  }

  return {
    issue, exchange,
    token: async (secret, now = Date.now()) => /^demoapp_[\w-]{43}$/.test(secret) && (await tokens.get(app.id, app.redirectUri, tokenHash(secret), now)),
    contacts: workspace => contacts.all(workspace),
    status: async (workspace, now = Date.now()) => ({ name: app.name, expiresAt: (await installation.get(workspace, app.id, app.redirectUri, now)).expiresAt,
      pending: Boolean((await pending.get(workspace, app.id, app.redirectUri, now))) }),
    revoke: (workspace, actor) => transaction(async () => {
      await removeInstallation.run(workspace, app.id, app.redirectUri);
      await audit(workspace, actor, 'Revoked test application', app.name, scope);
    }),
  };
}
