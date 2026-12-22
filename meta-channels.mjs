import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { rasterMimeType } from './chat-attachments.mjs';
import { directRelayPrefix } from './channel-relay.mjs';
import { mapInOrder } from './in-order.mjs';

// Facebook Messenger and Instagram direct messages, connected straight to Meta. A workspace owner signs in with
// Facebook and picks a Page (and the Instagram account linked to it). Meta then sends each message to the webhook
// below, and PlentyChat sends the team's replies with Meta's Send API. Conversations, contacts, reply windows and
// Story settings are the channel relay's (channel-relay.mjs): each Page or Instagram account is a relay connection
// that PlentyChat delivers itself instead of an outside service.
//
// Needs a Meta app (SUPPORT_META_APP_ID, SUPPORT_META_APP_SECRET) and SUPPORT_AI_SECRET_KEY, which keeps the Page
// tokens encrypted. Without them the feature is off and hidden. A Business-type app signs people in with a
// Facebook Login for Business configuration (SUPPORT_META_LOGIN_CONFIG_ID). Replies more than 24 hours after the
// customer's last message need Meta's Human Agent feature (approved in App Review): SUPPORT_META_HUMAN_AGENT=1 turns
// on the seven-day window. Without it the window is 24 hours.

export const metaCallbackPath = '/meta/oauth/callback';
export const metaWebhookPath = '/meta/webhook';
export const metaDefaultVersion = 'v27.0';
// What PlentyChat asks the person connecting a Page for: list their Pages, subscribe a Page to the app, read and send
// its messages, and the same for the Instagram account linked to it.
const scopes = ['pages_show_list', 'pages_manage_metadata', 'pages_messaging', 'pages_read_engagement', 'business_management',
  'instagram_basic', 'instagram_manage_messages'];
// What Meta sends for a connected Page. Instagram's webhook fields are chosen in the App Dashboard (Meta's API can't
// subscribe them): messages and messaging_postbacks.
const pageFields = ['messages', 'message_echoes', 'messaging_postbacks', 'standby'];
const kinds = { page: 'facebook', instagram: 'instagram' };
const labels = { facebook: 'Facebook', instagram: 'Instagram' };
const day = 86_400_000;
const flowMs = 15 * 60_000;
const imageBytes = 3 * 1024 * 1024;
const graphTimeout = 10_000;
// Meta wants an answer within 5 seconds, so each webhook is saved and answered first, then read here: a failure
// is tried again this many times before it's dropped (and logged).
const inboxDelays = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
// After a failed send: wait this long before trying again; after the last, the reply is marked not delivered.
const retryDelays = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000];
const metaId = /^\d{1,30}$/;
const mediaHost = /(?:^|\.)(?:fbcdn\.net|fbsbx\.com|cdninstagram\.com|facebook\.com|instagram\.com)$/i;
const attachmentLabels = { image: 'Photo', video: 'Video', audio: 'Voice message', file: 'File', sticker: 'Sticker',
  share: 'Shared post', ig_reel: 'Reel', reel: 'Reel', story_mention: 'Story mention', fallback: 'Link', template: 'Product',
  location: 'Location', like_heart: 'Like', animated_image_share: 'GIF', post: 'Post', ig_post: 'Post',
  appointment_booking: 'Appointment request', ephemeral: 'Disappearing photo or video' };

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const eventKey = mid => 'mid-' + createHash('sha256').update(mid).digest('base64url');
const randomToken = () => randomBytes(32).toString('base64url');

// The Meta app this server runs as, or null when Facebook and Instagram are off. A malformed setting turns them off
// with a log line instead of stopping the server.
export function configureMeta(env, log = console) {
  const appId = env.SUPPORT_META_APP_ID?.trim();
  const appSecret = env.SUPPORT_META_APP_SECRET?.trim();
  if (!appId && !appSecret) return null;
  const version = env.SUPPORT_META_GRAPH_VERSION?.trim() || metaDefaultVersion;
  const loginConfig = env.SUPPORT_META_LOGIN_CONFIG_ID?.trim() || null;
  const humanAgent = env.SUPPORT_META_HUMAN_AGENT?.trim() || '';
  if (!metaId.test(appId ?? '') || !/^[A-Za-z0-9]{16,128}$/.test(appSecret ?? '') || !/^v\d{1,3}\.\d$/.test(version) ||
      (loginConfig && !metaId.test(loginConfig)) || !['', '0', '1'].includes(humanAgent)) {
    log.error('Facebook and Instagram are off: SUPPORT_META_APP_ID must be the Meta app ID (digits), SUPPORT_META_APP_SECRET its app secret, ' +
      'SUPPORT_META_LOGIN_CONFIG_ID (optional) a Facebook Login for Business configuration ID, SUPPORT_META_HUMAN_AGENT (optional) 0 or 1, ' +
      'and SUPPORT_META_GRAPH_VERSION (optional) a version like ' + metaDefaultVersion + '.');
    return null;
  }
  return { appId, appSecret, version, loginConfig, humanAgent: humanAgent === '1',
    verifyToken: createHmac('sha256', appSecret).update('bettercom-meta-webhook-verify').digest('base64url') };
}

export function migrateMetaChannels(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_channel_connections (
      connection TEXT PRIMARY KEY CHECK(connection GLOB '${directRelayPrefix}*'),
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('facebook', 'instagram')),
      account_id TEXT NOT NULL,
      page_id TEXT NOT NULL,
      name TEXT NOT NULL,
      token TEXT NOT NULL,
      connected_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      connected_at TEXT NOT NULL,
      last_error TEXT,
      last_error_at TEXT,
      UNIQUE(kind, account_id)
    );
    CREATE INDEX IF NOT EXISTS meta_channel_connections_workspace ON meta_channel_connections(workspace_id);
    CREATE TABLE IF NOT EXISTS meta_channel_sent (
      connection TEXT NOT NULL,
      event_key TEXT NOT NULL,
      sent_at INTEGER NOT NULL,
      PRIMARY KEY(connection, event_key)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS meta_channel_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      received_at INTEGER NOT NULL,
      payload TEXT NOT NULL CHECK(json_type(payload) = 'object'),
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_at INTEGER NOT NULL DEFAULT 0
    );
  `);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ channelRelay: ReturnType<typeof import('./channel-relay.mjs').openChannelRelay>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'], onChange: (...args: any[]) => Promise<any> }} options2
 */
export async function openMetaChannels(db, transaction, { config, secretKey, channelRelay, audit = () => {}, onChange = () => {},
  log = console, request = (...args) => fetch(...args), now = () => Date.now() }) {
  const available = Boolean(config && secretKey);
  const columns = `c.connection, c.workspace_id AS workspaceId, w.slug, c.kind, c.account_id AS accountId, c.page_id AS pageId,
    c.name, c.token, c.connected_at AS connectedAt, c.last_error AS lastError, c.last_error_at AS lastErrorAt
    FROM meta_channel_connections c JOIN workspaces w ON w.id = c.workspace_id`;
  const everyConnection = db.prepare(`SELECT ${columns} ORDER BY c.connection`);
  const workspaceConnections = db.prepare(`SELECT ${columns} WHERE c.workspace_id = ? ORDER BY c.kind, c.name`);
  const byConnection = db.prepare(`SELECT ${columns} WHERE c.connection = ?`);
  const byAccount = db.prepare(`SELECT ${columns} WHERE c.kind = ? AND c.account_id = ?`);
  const save = db.prepare(`INSERT INTO meta_channel_connections
    (connection, workspace_id, kind, account_id, page_id, name, token, connected_by, connected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(connection) DO UPDATE SET page_id = excluded.page_id, name = excluded.name, token = excluded.token,
      connected_by = excluded.connected_by, connected_at = excluded.connected_at, last_error = NULL, last_error_at = NULL
    WHERE meta_channel_connections.workspace_id = excluded.workspace_id`);
  const remove = db.prepare('DELETE FROM meta_channel_connections WHERE workspace_id = ? AND connection = ? RETURNING page_id AS pageId');
  const pageInUse = db.prepare('SELECT 1 FROM meta_channel_connections WHERE page_id = ?');
  const markError = db.prepare('UPDATE meta_channel_connections SET last_error = ?, last_error_at = ? WHERE connection = ?');
  const clearError = db.prepare('UPDATE meta_channel_connections SET last_error = NULL, last_error_at = NULL WHERE connection = ? AND last_error IS NOT NULL');
  const rememberSent = db.prepare('INSERT INTO meta_channel_sent VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const wasSent = db.prepare('SELECT 1 FROM meta_channel_sent WHERE connection = ? AND event_key = ?');
  const forgetSent = db.prepare('DELETE FROM meta_channel_sent WHERE sent_at < ?');
  const keep = db.prepare('INSERT INTO meta_channel_inbox (received_at, payload) VALUES (?, ?)');
  const due = db.prepare('SELECT id, payload, attempts FROM meta_channel_inbox WHERE retry_at <= ? ORDER BY id LIMIT 20');
  const done = db.prepare('DELETE FROM meta_channel_inbox WHERE id = ?');
  const later = db.prepare('UPDATE meta_channel_inbox SET attempts = attempts + 1, retry_at = ? WHERE id = ?');

  // The person connecting a Page, from the Facebook sign-in until they pick it. Page tokens stay here, never in the
  // browser, and are gone after 15 minutes.
  const flows = new Map();
  const running = new Set();
  const again = new Set();
  let appSubscribed = null;
  let reading = false;
  let readAgain = false;

  // Without the Human Agent feature Meta takes replies for 24 hours after the customer's last message, not seven days.
  const binding = row => ({ id: row.connection, workspace: row.slug, kind: row.kind, humanAgent: Boolean(config?.humanAgent) });
  async function refresh() {
    channelRelay.installDirect(available ? (await everyConnection.all()).map(binding) : []);
  }
  await refresh();

  const aad = connection => Buffer.from('bettercom-meta-page-token-v1:' + connection);
  function seal(token, connection) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
    cipher.setAAD(aad(connection));
    const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return `v1.${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
  }
  function unseal(sealed, connection) {
    const parts = String(sealed).split('.');
    if (!secretKey || parts.length !== 4 || parts[0] !== 'v1') return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(parts[1], 'base64url'));
      decipher.setAAD(aad(connection));
      decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
    } catch { return null; }
  }

  // One Graph API call. A user or Page token is sent with its appsecret_proof; errors keep Meta's code and message.
  async function graph(path, { token, method = 'GET', query = {}, body } = {}) {
    const url = new URL(`https://graph.facebook.com/${config.version}/${path}`);
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
    if (token) {
      url.searchParams.set('access_token', token);
      if (!token.includes('|')) url.searchParams.set('appsecret_proof', createHmac('sha256', config.appSecret).update(token).digest('hex'));
    }
    let response;
    try {
      response = await request(url, { method, redirect: 'error', signal: AbortSignal.timeout(graphTimeout),
        ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    } catch (error) {
      throw Object.assign(new Error('Meta didn’t answer.'), { transient: true, cause: error });
    }
    const data = await response.json().catch(() => null);
    if (response.ok && data && !data.error) return data;
    const problem = data?.error ?? {};
    throw Object.assign(new Error(typeof problem.message === 'string' ? problem.message.slice(0, 300) : `Meta answered ${response.status}.`), {
      status: response.status, code: problem.code, subcode: problem.error_subcode,
      transient: response.status >= 500 || response.status === 429 || [1, 2, 4, 17, 32, 341, 613, 80006].includes(problem.code) || problem.is_transient === true,
    });
  }

  // --- Connecting a Page ---------------------------------------------------------------------------------------

  function forgetExpired() {
    const time = now();
    for (const [proof, flow] of flows) if (flow.expiresAt <= time) flows.delete(proof);
  }

  function start({ workspaceId, userId, session, origin }) {
    if (!available) fail(404, 'Facebook and Instagram aren’t set up on this server.');
    forgetExpired();
    if (flows.size >= 500) fail(429, 'Please try again in a few minutes.');
    const proof = randomToken();
    const state = randomToken();
    flows.set(proof, { workspaceId, userId, session, origin, state, expiresAt: now() + flowMs });
    // A Business-type app asks for the permissions in its Login for Business configuration instead of a scope.
    const params = new URLSearchParams({ client_id: config.appId, redirect_uri: origin + metaCallbackPath, state,
      response_type: 'code', ...(config.loginConfig ? { config_id: config.loginConfig } : { scope: scopes.join(','), auth_type: 'rerequest' }) });
    return { proof, destination: `https://www.facebook.com/${config.version}/dialog/oauth?${params}` };
  }

  function flowFor(proof, session) {
    const flow = proof && flows.get(proof);
    if (!flow || flow.expiresAt <= now() || flow.session !== session) return null;
    return flow;
  }

  // Facebook sent the person back. Exchange the code, keep their Pages for 15 minutes, and say which workspace they
  // were connecting; null when the attempt expired, came from another browser, or Facebook refused.
  async function finish(proof, session, origin, params) {
    const flow = flowFor(proof, session);
    if (!flow || flow.origin !== origin || flow.pages || params.getAll('state').length !== 1 || params.get('state') !== flow.state)
      return { expired: true };
    flow.state = null;
    if (params.has('error')) return { workspaceId: flow.workspaceId, cancelled: true };
    const code = params.get('code');
    if (!code || code.length > 4096 || params.getAll('code').length !== 1) return { workspaceId: flow.workspaceId, failed: true };
    try {
      const short = await graph('oauth/access_token', { query: { client_id: config.appId, client_secret: config.appSecret,
        redirect_uri: origin + metaCallbackPath, code } });
      const long = await graph('oauth/access_token', { query: { grant_type: 'fb_exchange_token', client_id: config.appId,
        client_secret: config.appSecret, fb_exchange_token: short.access_token } });
      const token = typeof long.access_token === 'string' ? long.access_token : short.access_token;
      const pages = [];
      const query = { limit: '100', fields: 'id,name,access_token,tasks,instagram_business_account{id,username,name}' };
      let page = await graph('me/accounts', { token, query });
      for (let count = 0; page && count < 5; count++) {
        for (const entry of Array.isArray(page.data) ? page.data : []) {
          if (!metaId.test(String(entry?.id ?? '')) || typeof entry.access_token !== 'string') continue;
          const instagram = entry.instagram_business_account;
          pages.push({ id: String(entry.id), name: String(entry.name || 'Facebook Page').slice(0, 100), token: entry.access_token,
            messaging: !Array.isArray(entry.tasks) || entry.tasks.some(task => task === 'MESSAGING' || task === 'MANAGE'),
            instagram: instagram && metaId.test(String(instagram.id ?? '')) ? { id: String(instagram.id),
              name: '@' + String(instagram.username || instagram.name || 'instagram').slice(0, 99) } : null });
        }
        const after = page.paging?.next && page.paging?.cursors?.after;
        page = typeof after === 'string' && after ? await graph('me/accounts', { token, query: { ...query, after } }) : null;
      }
      flow.pages = pages;
      flow.expiresAt = now() + flowMs;
      return { workspaceId: flow.workspaceId, pages: pages.length };
    } catch (error) {
      log.warn?.('Meta sign-in failed: ' + error.message);
      flows.delete(proof);
      return { workspaceId: flow.workspaceId, failed: true };
    }
  }

  // The Pages the signed-in person can pick right now, for the workspace they started from.
  async function choices(proof, session, workspaceId, userId) {
    const flow = flowFor(proof, session);
    if (!flow?.pages || flow.workspaceId !== workspaceId || flow.userId !== userId) return null;
    const connected = new Set((await everyConnection.all()).map(row => row.kind + ':' + row.accountId));
    return flow.pages.map(({ token, ...page }) => ({ ...page,
      connected: connected.has('facebook:' + page.id), instagramConnected: Boolean(page.instagram && connected.has('instagram:' + page.instagram.id)) }));
  }

  // Point the app's Page webhook at this server (Instagram's is set in the App Dashboard). Done once a process. It can
  // also be set by hand in the dashboard, so a failure here only logs.
  async function subscribeApp(origin) {
    if (appSubscribed === origin) return;
    try {
      await graph(`${config.appId}/subscriptions`, { method: 'POST', token: config.appId + '|' + config.appSecret, query: {
        object: 'page', callback_url: origin + metaWebhookPath, verify_token: config.verifyToken, fields: pageFields.join(',') } });
      appSubscribed = origin;
    } catch (error) {
      log.warn?.('Meta app webhook subscription failed (set it in the App Dashboard instead): ' + error.message);
    }
  }

  async function connect(workspace, actor, proof, session, origin, { pageId, instagram = true, facebook = true } = {}) {
    if (!available) fail(404, 'Facebook and Instagram aren’t set up on this server.');
    const flow = flowFor(proof, session);
    if (!flow?.pages || flow.workspaceId !== workspace.id || flow.userId !== actor)
      fail(409, 'Sign in with Facebook again to choose a Page.');
    const page = flow.pages.find(entry => entry.id === pageId);
    if (!page) fail(400, 'Choose one of your Pages.');
    if (!page.messaging) fail(403, 'Your Facebook account can’t manage messages for this Page. Ask a Page admin to connect it.');
    if (typeof facebook !== 'boolean' || typeof instagram !== 'boolean' || (!facebook && !(instagram && page.instagram)))
      fail(400, 'Choose Facebook Messenger, Instagram, or both.');
    const wanted = [...(facebook ? [{ kind: 'facebook', accountId: page.id, name: page.name }] : []),
      ...(instagram && page.instagram ? [{ kind: 'instagram', accountId: page.instagram.id, name: page.instagram.name }] : [])];
    for (const entry of wanted) {
      const existing = await byAccount.get(entry.kind, entry.accountId);
      if (existing && existing.workspaceId !== workspace.id)
        fail(409, `${entry.name} is already connected to another PlentyChat workspace. Disconnect it there first.`);
    }
    await subscribeApp(origin);
    try {
      await graph(`${page.id}/subscribed_apps`, { method: 'POST', token: page.token, query: { subscribed_fields: pageFields.join(',') } });
    } catch (error) {
      log.warn?.('Meta Page subscription failed: ' + error.message);
      fail(502, 'Meta didn’t let PlentyChat receive this Page’s messages: ' + error.message);
    }
    const at = new Date(now()).toISOString();
    try {
      await transaction(async () => {
        for (const entry of wanted) {
          const connection = `${directRelayPrefix}${entry.kind === 'facebook' ? 'fb' : 'ig'}-${entry.accountId}`;
          if (!(await save.run(connection, workspace.id, entry.kind, entry.accountId, page.id, entry.name, seal(page.token, connection), actor, at)).changes)
            fail(409, `${entry.name} is already connected to another PlentyChat workspace. Disconnect it there first.`);
          await refresh();
          const current = await (await channelRelay.catalog(workspace)).find(row => row.id === connection);
          await channelRelay.configure(workspace, actor, connection, { active: true, trigger: 'all', mention: '',
            storyReplies: current?.revision ? current.storyReplies : true, storyMentions: current?.revision ? current.storyMentions : true,
            workflowId: current?.workflowId ?? null, templates: [], revision: current?.revision ?? 0 });
          await audit(workspace.id, actor, 'Connected ' + labels[entry.kind], entry.name, 'Page ' + page.id);
        }
      });
    } finally { await refresh(); }
    flows.delete(proof);
    await onChange(workspace.id);
    return status(workspace);
  }

  async function disconnect(workspace, actor, connection) {
    const row = await byConnection.get(connection);
    if (!row || row.workspaceId !== workspace.id) fail(404, 'This connection is unavailable.');
    try {
      await transaction(async () => {
        // The relay settings stay, so reconnecting keeps the Story choices and workflow.
        await channelRelay.abandon(workspace.id, connection, 'The connection was removed before this reply was sent.', now());
        await remove.get(workspace.id, connection);
        await audit(workspace.id, actor, 'Disconnected ' + labels[row.kind], row.name, 'Page ' + row.pageId);
      });
    } finally { await refresh(); }
    // Stop Meta sending this Page's messages, unless another connection (its Instagram account, say) still needs them.
    if (!(await pageInUse.get(row.pageId))) {
      const token = unseal(row.token, row.connection);
      if (token) await graph(`${row.pageId}/subscribed_apps`, { method: 'DELETE', token })
        .catch(error => log.warn?.('Meta Page unsubscribe failed: ' + error.message));
    }
    await onChange(workspace.id);
    return status(workspace);
  }

  async function status(workspace, origin = null) {
    if (!available) return { available: false, connections: [] };
    const relays = new Map((await channelRelay.catalog(workspace)).map(row => [row.id, row]));
    return {
      available: true,
      connections: (await mapInOrder((await workspaceConnections.all(workspace.id)), async row => {
        const relay = await relays.get(row.connection);
        return { id: row.connection, kind: row.kind, name: row.name, connectedAt: row.connectedAt,
          lastError: row.lastError, lastErrorAt: row.lastErrorAt, active: Boolean(relay?.active),
          storyReplies: Boolean(relay?.storyReplies), storyMentions: Boolean(relay?.storyMentions),
          workflowId: relay?.workflowId ?? null, revision: relay?.revision ?? 0 };
      })),
      replyWindowHours: config.humanAgent ? 168 : 24,
      ...(origin && { webhook: { callbackUrl: origin + metaWebhookPath, verifyToken: config.verifyToken },
        redirectUrl: origin + metaCallbackPath }),
    };
  }

  // --- Messages from Meta ----------------------------------------------------------------------------------------

  // The answer to Meta's subscription check, or null.
  function verify(params) {
    if (!available || params.get('hub.mode') !== 'subscribe') return null;
    const token = params.get('hub.verify_token') ?? '';
    const expected = Buffer.from(config.verifyToken);
    const given = Buffer.from(token);
    const challenge = params.get('hub.challenge') ?? '';
    return given.length === expected.length && timingSafeEqual(given, expected) && /^[\w.-]{1,200}$/.test(challenge) ? challenge : null;
  }

  function signed(raw, header) {
    const expected = Buffer.from('sha256=' + createHmac('sha256', config.appSecret).update(raw).digest('hex'));
    const given = Buffer.from(typeof header === 'string' ? header : '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  // A signed delivery from Meta is saved and answered at once; read() brings its messages in right after.
  async function webhook(raw, header) {
    if (!available) fail(404, 'Page not found.');
    if (!signed(raw, header)) fail(401, 'The webhook signature doesn’t match.');
    let payload;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { fail(400, 'Send JSON.'); }
    if (!kinds[payload?.object] || !Array.isArray(payload.entry)) return false;
    await keep.run(now(), JSON.stringify(payload));
    setTimeout(() => read().catch(error => log.error('Reading Facebook and Instagram messages failed.', error)), 0).unref?.();
    return true;
  }

  // Bring in saved deliveries, oldest first. One that fails is tried again later; events already brought in are
  // skipped, so trying a whole delivery again is safe.
  async function read() {
    if (!available) return;
    if (reading) { readAgain = true; return; }
    reading = true;
    try {
      for (;;) {
        readAgain = false;
        const rows = await due.all(now());
        for (const row of rows) {
          try {
            await bring(JSON.parse(row.payload));
            await done.run(row.id);
          } catch (error) {
            if (row.attempts >= inboxDelays.length) {
              log.error(`Dropped a Facebook or Instagram delivery after ${row.attempts + 1} tries.`, error);
              await done.run(row.id);
            } else await later.run(now() + inboxDelays[row.attempts], row.id);
          }
        }
        if (!readAgain && rows.length < 20) break;
      }
    } finally { reading = false; }
  }

  async function bring(payload) {
    const kind = kinds[payload?.object];
    if (!kind || !Array.isArray(payload.entry)) return 0;
    let handled = 0;
    for (const entry of payload.entry.slice(0, 200)) {
      const row = await byAccount.get(kind, String(entry?.id ?? ''));
      if (!row) continue;
      // Standby events are the conversations another app (the Page's default in Conversation routing) answers.
      // PlentyChat couldn't reply to them, so only keep external replies as notes and honor unsends.
      const events = [...(Array.isArray(entry.messaging) ? entry.messaging : []),
        ...(Array.isArray(entry.standby) ? entry.standby.filter(event => event?.message?.is_echo || event?.message?.is_deleted === true) : [])];
      for (const event of events.slice(0, 500)) if (await handle(row, event)) handled++;
    }
    return handled;
  }

  async function handle(row, event) {
    // A tapped button or Instagram ice-breaker question arrives as a postback; it reads as what the person chose.
    const postback = event?.postback;
    const message = event?.message ?? (typeof postback?.mid === 'string' && typeof postback.title === 'string'
      ? { mid: postback.mid, text: postback.title } : null);
    if (!message || typeof message.mid !== 'string' || !message.mid || message.mid.length > 2000) return false;
    const key = eventKey(message.mid);
    const time = now();
    const occurredAt = Number.isSafeInteger(event.timestamp) && event.timestamp > 0 ? Math.min(event.timestamp, time) : time;
    if (message.is_echo) {
      // The business wrote this. PlentyChat's own replies are left out; one sent with another app (Meta Business
      // Suite, a previous inbox) becomes a note so the team sees the customer was answered.
      const customer = String(event.recipient?.id ?? '');
      if (!metaId.test(customer) || !message.app_id || String(message.app_id) === config.appId || (await wasSent.get(row.connection, key))) return false;
      const { body } = await describe(message, row.kind, false);
      return Boolean(body && (await channelRelay.echo(row.workspaceId, binding(row), { id: key, thread: customer, body, occurredAt }, time)));
    }
    const customer = String(event.sender?.id ?? '');
    if (message.is_deleted) {
      if (message.is_deleted !== true || row.kind !== 'instagram' || !metaId.test(customer) ||
          customer === row.accountId || String(event.recipient?.id ?? '') !== row.accountId) return false;
      const changed = await channelRelay.unsendInstagram(row.workspaceId, row.connection, key, customer);
      if (changed) await onChange(row.workspaceId);
      return changed;
    }
    if (!metaId.test(customer) || customer === row.accountId || (await channelRelay.known(row.workspaceId, row.connection, key))) return false;
    const attachments = Array.isArray(message.attachments) ? message.attachments.slice(0, 10) : [];
    const kind = row.kind !== 'instagram' ? 'message' : attachments.some(item => item?.type === 'story_mention') ? 'story_mention'
      : message.reply_to?.story ? 'story_reply' : 'message';
    // Nothing is looked up or downloaded for a message the connection won't take.
    if (!(await channelRelay.accepts(row.workspaceId, binding(row), kind))) return false;
    const name = (await channelRelay.hasContact(row.workspaceId, row.connection, customer)) ? '' : await profileName(row, customer);
    const { body, uploads } = await describe(message, row.kind, true);
    try {
      await channelRelay.receive(row.workspaceId, binding(row), { id: key, thread: customer, contact: customer, kind, name, body, occurredAt }, time, uploads);
    } catch (error) {
      // A turned-off connection, an archived contact or a message PlentyChat can't take isn't retried by Meta.
      if (error.status && error.status < 500) {
        log.warn?.(`Meta ${row.kind} message for ${row.connection} not brought in: ${error.message}`);
        return false;
      }
      throw error;
    }
    await onChange(row.workspaceId);
    return true;
  }

  async function profileName(row, customer) {
    const fallback = labels[row.kind] + ' user';
    const token = unseal(row.token, row.connection);
    if (!token) return fallback;
    try {
      const profile = await graph(customer, { token, query: { fields: row.kind === 'facebook' ? 'first_name,last_name' : 'name,username' } });
      const name = row.kind === 'facebook' ? [profile.first_name, profile.last_name].filter(part => typeof part === 'string').join(' ')
        : typeof profile.name === 'string' && profile.name.trim() ? profile.name : typeof profile.username === 'string' ? '@' + profile.username : '';
      return name.replace(/\p{Cc}/gu, '').trim().slice(0, 100) || fallback;
    } catch { return fallback; }
  }

  // The text of a Meta message for the Inbox: what the person wrote, a line for each attachment PlentyChat can't
  // show, and up to two of their photos (downloaded when `download`).
  async function describe(message, kind, download) {
    const lines = [];
    const text = typeof message.text === 'string' ? message.text.replace(/\0/g, '').trim() : '';
    if (text) lines.push(text);
    const uploads = [];
    for (const attachment of Array.isArray(message.attachments) ? message.attachments.slice(0, 10) : []) {
      const type = String(attachment?.type ?? '');
      const url = link(attachment?.payload?.url);
      if (download && (type === 'image' || type === 'sticker' || type === 'animated_image_share') && url && uploads.length < 2) {
        const image = await fetchImage(url);
        if (image) {
          uploads.push({ filename: `${kind}-photo-${uploads.length + 1}.${image.mime.split('/')[1]}`, mime: image.mime, caption: '', content: image.content });
          continue;
        }
      }
      // Meta asks that Story media isn't stored, so Stories stay links.
      if (type === 'story_mention') lines.push('Mentioned you in their Story' + (url ? ': ' + url : '.'));
      else {
        const title = typeof attachment?.payload?.title === 'string' ? attachment.payload.title.trim().slice(0, 200) : '';
        lines.push(`${attachmentLabels[type] ?? 'Attachment'}${title ? ' “' + title + '”' : ''}${url ? ': ' + url : ''}`);
      }
    }
    const story = message.reply_to?.story;
    if (story) lines.push('Replied to your Story' + (link(story.url) ? ': ' + link(story.url) : '.'));
    if (!lines.length) lines.push(uploads.length > 1 ? 'Sent photos.' : uploads.length ? 'Sent a photo.' :
      `Sent a message PlentyChat can’t show. Open it in ${kind === 'instagram' ? 'Instagram' : 'Meta Business Suite'}.`);
    let body = lines.join('\n\n');
    if (body.length > 4000) body = body.slice(0, 3999).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + '…';
    return { body, uploads };
  }

  function link(value) {
    if (typeof value !== 'string' || value.length > 2000) return '';
    try { return new URL(value).protocol === 'https:' ? value : ''; } catch { return ''; }
  }

  // A photo from Meta's own media hosts. Meta's links redirect between its hosts, so each hop is checked before it's
  // followed: nothing outside them is ever asked for.
  async function fetchImage(url) {
    try {
      const signal = AbortSignal.timeout(8_000);
      let response;
      for (let hop = 0; ; hop++) {
        const address = new URL(url);
        if (address.protocol !== 'https:' || !mediaHost.test(address.hostname) || hop > 3) return null;
        response = await request(address, { redirect: 'manual', signal });
        const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
        if (!next) break;
        await response.body?.cancel();
        url = new URL(next, address).href;
      }
      if (!response.ok || !response.body) return null;
      const chunks = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > imageBytes) return null;
        chunks.push(chunk);
      }
      const content = Buffer.concat(chunks);
      const mime = rasterMimeType(content);
      return mime ? { content, mime } : null;
    } catch { return null; }
  }

  // --- Replies to Meta -------------------------------------------------------------------------------------------

  // Send what's waiting for one connection. A second call while one runs makes it look again when it's done.
  async function deliver(connection) {
    if (!available) return;
    if (running.has(connection)) { again.add(connection); return; }
    running.add(connection);
    try {
      do {
        again.delete(connection);
        const row = await byConnection.get(connection);
        if (!row) return;
        let items;
        try { items = await channelRelay.pending(row.workspaceId, binding(row), now()); }
        catch (error) {
          if (error.status !== 409) throw error;
          // Turned off: what was waiting won't go, so say so instead of leaving it "Sending…".
          if ((await channelRelay.abandon(row.workspaceId, connection, labels[row.kind] + ' was turned off before this reply was sent.', now())))
            await onChange(row.workspaceId);
          return;
        }
        if (!items.length) continue;
        const token = unseal(row.token, row.connection);
        if (!token) {
          const reason = 'PlentyChat can’t read this Page’s sign-in. Reconnect it in Settings → Facebook & Instagram.';
          await markError.run(reason, new Date(now()).toISOString(), connection);
          await channelRelay.abandon(row.workspaceId, connection, reason, now());
          await onChange(row.workspaceId);
          return;
        }
        for (const item of items) await send(row, token, item);
        await onChange(row.workspaceId);
      } while (again.has(connection));
    } finally { running.delete(connection); }
  }

  async function send(row, token, item) {
    const relay = binding(row);
    const text = item.payload?.body;
    if (item.payload?.kind || typeof text !== 'string' || !text.trim()) {
      await channelRelay.fail(row.workspaceId, relay, item.id, 'Only text replies can be sent to ' + labels[row.kind] + '.', now());
      return;
    }
    // The Human Agent tag only past 24 hours, and only once Meta approved it for the app.
    const tagged = config.humanAgent && now() - item.lastInbound >= day;
    const body = { recipient: { id: item.payload.thread }, message: { text },
      ...(tagged ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' } : { messaging_type: 'RESPONSE' }) };
    let result;
    try {
      result = await graph(`${row.pageId}/messages`, { method: 'POST', token, body });
    } catch (error) {
      const signedOut = error.code === 190 || error.code === 102;
      if (signedOut) await markError.run('Facebook signed PlentyChat out of this Page. Reconnect it in Settings → Facebook & Instagram.',
        new Date(now()).toISOString(), row.connection);
      if (error.transient && item.attempts < retryDelays.length) {
        await channelRelay.postpone(row.workspaceId, relay, item.id, now() + retryDelays[item.attempts]);
        return;
      }
      const reason = signedOut ? 'Facebook signed PlentyChat out of this Page. Reconnect it in Settings.'
        : error.code === 10 && [2018278, 2534022].includes(error.subcode) ? 'Meta’s reply window for this conversation has closed.'
        : error.code === 551 || error.subcode === 1545041 || error.subcode === 2018108 ? 'This person isn’t available on ' + labels[row.kind] + ' right now.'
        : error.subcode === 2018300 || error.subcode === 2534037 ? 'Another app controls this conversation. In Meta Business Suite, make PlentyChat the default app under Conversation routing.'
        : error.subcode === 2018028 || error.subcode === 2534041 ? 'Meta hasn’t allowed this app to message customers yet: ' + error.message
        : error.transient ? 'Meta didn’t accept the reply after several tries.'
        : 'Meta refused the reply: ' + error.message;
      await channelRelay.fail(row.workspaceId, relay, item.id, reason, now());
      return;
    }
    // Meta has the message now; a problem recording that is PlentyChat's, not a refusal.
    try {
      await transaction(async () => {
        if (typeof result?.message_id === 'string' && result.message_id) await rememberSent.run(row.connection, eventKey(result.message_id), now());
        await forgetSent.run(now() - 7 * day);
        await channelRelay.acknowledge(row.workspaceId, relay, item.id, now());
        await clearError.run(row.connection);
      });
    } catch (error) {
      log.error(`Meta accepted reply ${item.id} on ${row.connection}, but PlentyChat couldn’t record it as sent.`, error);
    }
  }

  function kick(workspace, connection) {
    if (!available || !String(connection).startsWith(directRelayPrefix)) return;
    setTimeout(() => deliver(connection).catch(error => log.error('Meta reply delivery failed.', error)), 0).unref?.();
  }

  // The regular sweep: messages waiting to be read, then replies waiting to go.
  async function deliverAll() {
    if (!available) return;
    await read().catch(error => log.error('Reading Facebook and Instagram messages failed.', error));
    for (const row of (await everyConnection.all())) await deliver(row.connection).catch(error => log.error('Meta reply delivery failed.', error));
  }

  return {
    available, refresh, start, finish, choices, connect, disconnect, status, verify, webhook, read, deliver, deliverAll, kick,
  };
}
