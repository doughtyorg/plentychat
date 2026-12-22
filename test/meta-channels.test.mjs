import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../store.mjs';
import { migrate } from '../schema.mjs';
import { configureAiProviders } from '../ai-providers.mjs';
import { configureMeta, metaCallbackPath, metaDefaultVersion } from '../meta-channels.mjs';

const day = 86_400_000;
const appId = '1111';
const appSecret = 'abcdef0123456789abcdef0123456789';
const pageId = '2222';
const igId = '3333';
const pageToken = 'EAAG-page-token-secret';
const origin = 'https://bettercom.example';
const session = 'session-token';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=', 'base64');
const quiet = { error() {}, warn() {}, info() {} };

// A stand-in for graph.facebook.com and Meta's media hosts. `routes` answers by "METHOD path"; every call is kept.
function meta(routes = {}) {
  const calls = [];
  async function request(url, init = {}) {
    const address = new URL(url);
    const method = init.method ?? 'GET';
    const path = address.hostname === 'graph.facebook.com' ? address.pathname.replace(`/${metaDefaultVersion}/`, '') : address.href;
    const call = { method, path, query: Object.fromEntries(address.searchParams), body: init.body ? JSON.parse(init.body) : null, redirect: init.redirect };
    calls.push(call);
    const route = routes[`${method} ${path}`] ?? routes[path];
    const answer = typeof route === 'function' ? await route(call) : route;
    if (answer instanceof Response) return answer;
    if (answer === undefined) return Response.json({ error: { message: 'Unknown path ' + path, code: 100 } }, { status: 400 });
    return Response.json(answer);
  }
  return { request, calls };
}

async function setup({ humanAgent = false, routes = {}, loginConfig, file = ':memory:' } = {}) {
  const config = configureMeta({ SUPPORT_META_APP_ID: appId, SUPPORT_META_APP_SECRET: appSecret,
    ...(humanAgent && { SUPPORT_META_HUMAN_AGENT: '1' }), ...(loginConfig && { SUPPORT_META_LOGIN_CONFIG_ID: loginConfig }) });
  const api = meta({
    'GET oauth/access_token': call => ({ access_token: call.query.grant_type ? 'long-user-token' : 'short-user-token' }),
    'GET me/accounts': call => call.query.after ? { data: [] } : { data: [
      { id: pageId, name: 'Dripshipper', access_token: pageToken, tasks: ['MESSAGING', 'MODERATE'],
        instagram_business_account: { id: igId, username: 'dripshipper_' } },
      { id: '4444', name: 'Read only', access_token: 'other', tasks: ['ANALYZE'] },
    ], paging: { cursors: { after: 'next-page' }, next: 'https://graph.facebook.com/next' } },
    [`POST ${appId}/subscriptions`]: { success: true },
    [`POST ${pageId}/subscribed_apps`]: { success: true },
    [`DELETE ${pageId}/subscribed_apps`]: { success: true },
    [`GET 9001`]: { first_name: 'Ada', last_name: 'Lovelace' },
    [`GET 9002`]: { name: 'Grace', username: 'grace' },
    ...routes,
  });
  const changes = [];
  const clock = { offset: 0 };
  const aiConfig = configureAiProviders({ SUPPORT_AI_SECRET_KEY: randomBytes(32).toString('base64url') }, true);
  const store = await openStore(file, { username: 'owner', name: 'Owner' }, false, undefined, undefined, undefined, null, null, [],
    undefined, {}, aiConfig, {}, { config, request: api.request, log: quiet, onChange: id => changes.push(id), now: () => Date.now() + clock.offset });
  const workspace = await store.accounts.workspaceFor(1, 1);
  return { store, workspace, api, config, changes, clock, meta: store.metaChannels };
}

async function signIn(context) {
  const flow = context.meta.start({ workspaceId: context.workspace.id, userId: 1, session, origin });
  const state = new URL(flow.destination).searchParams.get('state');
  const result = await context.meta.finish(flow.proof, session, origin, new URLSearchParams({ state, code: 'facebook-code' }));
  return { ...flow, result };
}

async function connected(options) {
  const context = await setup(options);
  const flow = await signIn(context);
  await (context.meta).connect(await context.workspace, 1, flow.proof, session, origin, { pageId, facebook: true, instagram: true });
  return context;
}

function sign(payload) {
  const raw = Buffer.from(JSON.stringify(payload));
  return { raw, header: 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex') };
}

async function deliverWebhook(context, payload) {
  const { raw, header } = sign(payload);
  assert.equal((await context.meta.webhook(raw, header)), true);
  await context.meta.read();
}

const fbMessage = (message, sender = '9001', timestamp = Date.now()) =>
  ({ object: 'page', entry: [{ id: pageId, time: timestamp, messaging: [{ sender: { id: sender }, recipient: { id: pageId }, timestamp, message }] }] });
const igMessage = (message, sender = '9002', timestamp = Date.now()) =>
  ({ object: 'instagram', entry: [{ id: igId, time: timestamp, messaging: [{ sender: { id: sender }, recipient: { id: igId }, timestamp, message }] }] });
const conversations = async context => {
  const threads = [];
  for (const row of await context.store.list(1, 1)) threads.push(await context.store.conversation(1, row.id, 1));
  return threads;
};

test('MET-001 reads the Meta app settings and stays off when they are missing or malformed', async () => {
  assert.equal(configureMeta({}), null);
  const errors = [];
  const log = { error: message => errors.push(message) };
  assert.equal(configureMeta({ SUPPORT_META_APP_ID: 'abc', SUPPORT_META_APP_SECRET: appSecret }, log), null);
  assert.equal(configureMeta({ SUPPORT_META_APP_ID: appId, SUPPORT_META_APP_SECRET: appSecret, SUPPORT_META_HUMAN_AGENT: 'yes' }, log), null);
  assert.equal(configureMeta({ SUPPORT_META_APP_ID: appId, SUPPORT_META_APP_SECRET: appSecret, SUPPORT_META_LOGIN_CONFIG_ID: 'x' }, log), null);
  assert.equal(errors.length, 3);
  const config = configureMeta({ SUPPORT_META_APP_ID: appId, SUPPORT_META_APP_SECRET: appSecret, SUPPORT_META_HUMAN_AGENT: '1' });
  assert.equal(config.version, metaDefaultVersion);
  assert.equal(config.humanAgent, true);
  assert.equal(config.verifyToken, configureMeta({ SUPPORT_META_APP_ID: appId, SUPPORT_META_APP_SECRET: appSecret }).verifyToken);
  const off = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  assert.equal((off.metaChannels).available, false);
  assert.deepEqual((await off.channelRelay.catalog(await off.accounts.workspaceFor(1, 1))).filter(row => row.direct), []);
});

test('MET-002 signs in with Facebook, connects a Page and its Instagram account, and disconnects them', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'bettercom-meta-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'support.sqlite');
  const context = await setup({ file });
  const { meta, workspace, api, store } = context;
  const flow = await signIn(context);
  const destination = new URL(flow.destination);
  assert.equal(destination.searchParams.get('redirect_uri'), origin + metaCallbackPath);
  assert.match(destination.searchParams.get('scope'), /instagram_manage_messages/);
  assert.equal(flow.result.pages, 2);
  assert.equal(api.calls.filter(call => call.path === 'me/accounts').length, 2, 'follows the next page of Pages');
  const longToken = api.calls.find(call => call.path === 'me/accounts').query;
  assert.equal(longToken.access_token, 'long-user-token');
  assert.equal(longToken.appsecret_proof, createHmac('sha256', appSecret).update('long-user-token').digest('hex'));

  // Another browser session or another workspace sees nothing; the person who signed in sees their Pages without tokens.
  assert.equal(await meta.choices(flow.proof, 'other-session', workspace.id, 1), null);
  assert.equal(await meta.choices(flow.proof, session, workspace.id + 1, 1), null);
  const pages = await meta.choices(flow.proof, session, workspace.id, 1);
  assert.deepEqual(pages.map(page => [page.id, page.messaging, page.instagram?.name]), [[pageId, true, '@dripshipper_'], ['4444', false, undefined]]);
  assert.equal(JSON.stringify(pages).includes(pageToken), false);
  await assert.rejects(meta.connect(workspace, 1, flow.proof, session, origin, { pageId: '4444', facebook: true, instagram: false }), { status: 403 });
  // Sign-in state is single use: the same callback can't be replayed.
  assert.equal((await meta.finish(flow.proof, session, origin, new URLSearchParams({ state: 'x', code: 'y' }))).expired, true);

  const status = await meta.connect(workspace, 1, flow.proof, session, origin, { pageId, facebook: true, instagram: true });
  assert.deepEqual(status.connections.map(row => [row.id, row.kind, row.name, row.active, row.storyReplies, row.storyMentions]), [
    [`meta-fb-${pageId}`, 'facebook', 'Dripshipper', true, true, true],
    [`meta-ig-${igId}`, 'instagram', '@dripshipper_', true, true, true],
  ]);
  assert.equal(status.replyWindowHours, 24);
  assert.deepEqual(api.calls.find(call => call.path === `${pageId}/subscribed_apps`).query.subscribed_fields, 'messages,message_echoes,messaging_postbacks,standby');
  assert.equal(api.calls.find(call => call.path === `${appId}/subscriptions`).query.access_token, `${appId}|${appSecret}`);
  assert.equal((await store.channelRelay.catalog(workspace)).filter(row => row.direct).length, 2);
  const reader = new DatabaseSync(file, { readOnly: true });
  const saved = reader.prepare('SELECT token FROM meta_channel_connections').all();
  reader.close();
  assert.equal(saved.length, 2);
  assert.equal(saved.some(row => row.token.includes(pageToken)), false, 'Page tokens are stored encrypted');
  // The sign-in is spent once a Page is connected.
  await assert.rejects(meta.connect(workspace, 1, flow.proof, session, origin, { pageId, facebook: true, instagram: true }), { status: 409 });

  await meta.disconnect(workspace, 1, `meta-ig-${igId}`);
  assert.equal(api.calls.some(call => call.method === 'DELETE'), false, 'the Page still serves Facebook Messenger');
  const after = await meta.disconnect(workspace, 1, `meta-fb-${pageId}`);
  assert.deepEqual(after.connections, []);
  assert.equal(api.calls.filter(call => call.method === 'DELETE').length, 1);
  assert.equal((await store.channelRelay.catalog(workspace)).filter(row => row.direct).length, 0);
  await assert.rejects(meta.disconnect(workspace, 1, `meta-fb-${pageId}`), { status: 404 });
});

test('MET-003 uses a Login for Business configuration and refuses a Page another workspace connected', async () => {
  const context = await setup({ loginConfig: '5555' });
  const flow = (context.meta).start({ workspaceId: (await context.workspace).id, userId: 1, session, origin });
  const params = new URL(flow.destination).searchParams;
  assert.equal(params.get('config_id'), '5555');
  assert.equal(params.has('scope'), false);
  const cancelled = await (context.meta).finish(flow.proof, session, origin, new URLSearchParams({ state: params.get('state'), error: 'access_denied' }));
  assert.equal(cancelled.cancelled, true);

  const other = await context.store.accounts.createWorkspace('Second store', 1);
  const second = await context.store.accounts.workspaceFor(other.id ?? other, 1);
  const firstFlow = await signIn(context);
  await (context.meta).connect(await context.workspace, 1, firstFlow.proof, session, origin, { pageId, facebook: true, instagram: false });
  const secondFlow = (context.meta).start({ workspaceId: second.id, userId: 1, session, origin });
  const state = new URL(secondFlow.destination).searchParams.get('state');
  await (context.meta).finish(secondFlow.proof, session, origin, new URLSearchParams({ state, code: 'c' }));
  await assert.rejects((context.meta).connect(second, 1, secondFlow.proof, session, origin, { pageId, facebook: true, instagram: false }),
    { status: 409, message: /another PlentyChat workspace/ });
});

test('MET-004 brings signed Facebook and Instagram messages into the Inbox once, with photos and Story context', async () => {
  const cdn = 'https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1';
  const context = await connected({ routes: {
    [cdn]: () => new Response(null, { status: 302, headers: { location: 'https://scontent.cdninstagram.com/photo.png' } }),
    'https://scontent.cdninstagram.com/photo.png': () => new Response(png, { headers: { 'content-type': 'image/png' } }),
    'https://scontent.fbcdn.net/redirects-away.png': () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }),
  } });
  const { meta, api, store } = context;
  const { raw } = sign(fbMessage({ mid: 'm_1', text: 'Hi' }));
  await assert.rejects(() => meta.webhook(raw, 'sha256=' + '0'.repeat(64)), { status: 401 });
  await assert.rejects(() => meta.webhook(raw, undefined), { status: 401 });

  await deliverWebhook(context, fbMessage({ mid: 'm_1', text: 'Where is my order?' }));
  await deliverWebhook(context, fbMessage({ mid: 'm_1', text: 'Where is my order?' }));
  let threads = await conversations(context);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].channel, 'facebook');
  assert.equal(threads[0].contact?.name ?? threads[0].contactName ?? threads[0].name, 'Ada Lovelace');
  assert.deepEqual(threads[0].messages.filter(row => row.sender === 'customer').map(row => row.body), ['Where is my order?']);
  // The profile is looked up once per person.
  await deliverWebhook(context, fbMessage({ mid: 'm_2', text: 'Hello?' }));
  assert.equal(api.calls.filter(call => call.path === '9001').length, 1);
  assert.equal((await conversations(context))[0].messages.filter(row => row.sender === 'customer').length, 2);
  // A tapped button (or Instagram ice-breaker) reads as the question the person chose.
  await deliverWebhook(context, { object: 'page', entry: [{ id: pageId, messaging: [{ sender: { id: '9001' }, recipient: { id: pageId },
    timestamp: Date.now(), postback: { mid: 'm_pb_1', title: 'Do you ship to Canada?', payload: 'SHIPPING' } }] }] });
  assert.equal((await conversations(context))[0].messages.filter(row => row.sender === 'customer').at(-1).body, 'Do you ship to Canada?');

  // Instagram: a photo (followed across Meta's own redirect), a Story reply and a Story mention.
  await deliverWebhook(context, igMessage({ mid: 'ig_1', attachments: [{ type: 'image', payload: { url: cdn } }] }));
  await deliverWebhook(context, igMessage({ mid: 'ig_2', text: 'Love this', reply_to: { story: { url: 'https://lookaside.fbsbx.com/story', id: '7' } } }));
  await deliverWebhook(context, igMessage({ mid: 'ig_3', attachments: [{ type: 'story_mention', payload: { url: 'https://lookaside.fbsbx.com/mention' } }] }));
  await deliverWebhook(context, igMessage({ mid: 'ig_4', attachments: [{ type: 'image', payload: { url: 'https://scontent.fbcdn.net/redirects-away.png' } }] }));
  threads = await conversations(context);
  const instagram = threads.find(row => row.channel === 'instagram');
  const customer = instagram.messages.filter(row => row.sender === 'customer');
  assert.equal(customer[0].body, 'Sent a photo.');
  assert.equal(customer[0].uploads.length, 1);
  assert.equal(customer[1].body, 'Love this\n\nReplied to your Story: https://lookaside.fbsbx.com/story');
  assert.equal(customer[2].body, 'Mentioned you in their Story: https://lookaside.fbsbx.com/mention');
  assert.equal(customer[3].uploads?.length ?? 0, 0, 'a redirect off Meta’s hosts is never followed');
  assert.match(customer[3].body, /^Photo: https:\/\/scontent\.fbcdn\.net/);
  assert.equal(api.calls.some(call => call.path.includes('169.254')), false);
  assert.equal(api.calls.filter(call => call.path.startsWith('https://')).every(call => call.redirect === 'manual'), true);

  // Story mentions can be turned off for the Instagram account.
  const ig = (await meta.status(await context.workspace)).connections.find(row => row.kind === 'instagram');
  await store.channelRelay.configure(await context.workspace, 1, ig.id, { active: true, trigger: 'all', mention: '', storyReplies: true,
    storyMentions: false, workflowId: null, templates: [], revision: ig.revision });
  await deliverWebhook(context, igMessage({ mid: 'ig_5', attachments: [{ type: 'story_mention', payload: { url: 'https://lookaside.fbsbx.com/m2' } }] }));
  assert.equal((await conversations(context)).find(row => row.channel === 'instagram').messages.filter(row => row.sender === 'customer').length, 4);

  // A conversation another app answers (standby) isn't brought in; nothing is looked up for it either.
  await deliverWebhook(context, { object: 'page', entry: [{ id: pageId, standby: [{ sender: { id: '9003' }, recipient: { id: pageId },
    timestamp: Date.now(), message: { mid: 'm_standby', text: 'Handled by another app' } }] }] });
  assert.equal((await conversations(context)).filter(row => row.channel === 'facebook').length, 1);
  assert.equal(api.calls.some(call => call.path === '9003'), false);

  // Deliveries for accounts nobody connected, and unsigned objects, are dropped quietly.
  await deliverWebhook(context, { object: 'page', entry: [{ id: '999', messaging: [{ sender: { id: '1' }, message: { mid: 'x', text: 'x' } }] }] });
  assert.equal(await meta.webhook(...Object.values(sign({ object: 'user', entry: [] }))), false);
  assert.equal((await conversations(context)).length, 2);
});

test('MET-005 sends replies with the Send API, notes replies sent from elsewhere, and reports what Meta refused', async () => {
  let answer = { recipient_id: '9001', message_id: 'm_sent_1' };
  const context = await connected({ routes: { [`POST ${pageId}/messages`]: () => answer } });
  const { meta, api, store } = context;
  await deliverWebhook(context, fbMessage({ mid: 'm_1', text: 'Is shipping free?' }));
  const [thread] = await conversations(context);
  const connection = `meta-fb-${pageId}`;

  await store.addReply(1, thread.id, 1, 'agent', 'Yes, on every order.', 'meta-reply-request-0001');
  await meta.deliver(connection);
  const sent = api.calls.filter(call => call.path === `${pageId}/messages`);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body, { recipient: { id: '9001' }, message: { text: 'Yes, on every order.' }, messaging_type: 'RESPONSE' });
  assert.equal(sent[0].query.access_token, pageToken);
  assert.equal((await store.conversation(1, thread.id, 1)).messages.at(-1).relayDelivery, 'Delivered');

  // Meta echoes every message the Page sends. PlentyChat's own is left out; one sent from Meta Business Suite is noted.
  await deliverWebhook(context, { object: 'page', entry: [{ id: pageId, messaging: [{ sender: { id: pageId }, recipient: { id: '9001' },
    timestamp: Date.now(), message: { mid: 'm_sent_1', is_echo: true, app_id: 263902037430900, text: 'Yes, on every order.' } }] }] });
  await deliverWebhook(context, { object: 'page', entry: [{ id: pageId, messaging: [{ sender: { id: pageId }, recipient: { id: '9001' },
    timestamp: Date.now(), message: { mid: 'm_suite_1', is_echo: true, app_id: 263902037430900, text: 'Answered from the phone' } }] }] });
  await deliverWebhook(context, { object: 'page', entry: [{ id: pageId, messaging: [{ sender: { id: pageId }, recipient: { id: '9001' },
    timestamp: Date.now(), message: { mid: 'm_ours_2', is_echo: true, app_id: Number(appId), text: 'Ours' } }] }] });
  const notes = (await store.conversation(1, thread.id, 1)).messages.filter(row => row.sender === 'note').map(row => row.body);
  assert.equal(notes.filter(body => body.startsWith('Sent to the customer from outside PlentyChat')).length, 1);
  assert.equal(notes.some(body => body.includes('Answered from the phone')), true);

  // A busy Meta is tried again later; a closed reply window fails the reply with the reason.
  answer = Response.json({ error: { message: 'Please retry', code: 2, is_transient: true } }, { status: 500 });
  await store.addReply(1, thread.id, 1, 'agent', 'Anything else?', 'meta-reply-request-0002');
  await meta.deliver(connection);
  assert.equal((await store.conversation(1, thread.id, 1)).messages.at(-1).relayDelivery, 'Sending…');
  await meta.deliver(connection);
  assert.equal(api.calls.filter(call => call.path === `${pageId}/messages`).length, 2, 'waits before trying again');
  context.clock.offset = 2 * 60_000;
  answer = Response.json({ error: { message: 'Outside window', code: 10, error_subcode: 2018278 } }, { status: 400 });
  await meta.deliver(connection);
  assert.equal((await store.conversation(1, thread.id, 1)).messages.at(-1).relayDelivery, 'Not delivered: Meta’s reply window for this conversation has closed.');

  // An expired Page token marks the connection so the owner reconnects it.
  answer = Response.json({ error: { message: 'Session expired', code: 190 } }, { status: 401 });
  await store.addReply(1, thread.id, 1, 'agent', 'Still there?', 'meta-reply-request-0003');
  await meta.deliver(connection);
  assert.match((await meta.status(await context.workspace)).connections.find(row => row.id === connection).lastError, /signed PlentyChat out/);
  assert.match((await store.conversation(1, thread.id, 1)).messages.at(-1).relayDelivery, /^Not delivered: Facebook signed PlentyChat out/);

  // A reply waiting when the account is turned off is marked not delivered instead of waiting forever.
  answer = { message_id: 'm_sent_late' };
  context.clock.offset = 0;
  const fb = (await meta.status(await context.workspace)).connections.find(row => row.id === connection);
  const pendingReply = () => store.addReply(1, thread.id, 1, 'agent', 'One more thing', 'meta-reply-request-0006');
  await pendingReply();
  await store.channelRelay.configure(await context.workspace, 1, connection, { active: false, trigger: 'all', mention: '', storyReplies: true,
    storyMentions: true, workflowId: null, templates: [], revision: fb.revision });
  await meta.deliver(connection);
  assert.equal((await store.conversation(1, thread.id, 1)).messages.at(-1).relayDelivery, 'Not delivered: Facebook was turned off before this reply was sent.');
  assert.equal((await store.channelRelay.thread(1, thread.id)).direct, true);
  const turnedOff = (await meta.status(await context.workspace)).connections.find(row => row.id === connection);
  await store.channelRelay.configure(await context.workspace, 1, connection, { active: true, trigger: 'all', mention: '', storyReplies: true,
    storyMentions: true, workflowId: null, templates: [], revision: turnedOff.revision });

  // Images can't be sent to Meta yet, and replies over Instagram's limit are refused before they're saved.
  const png64 = png.toString('base64');
  await assert.rejects(() => store.addReply(1, thread.id, 1, 'agent', 'Photo', 'meta-reply-request-0004', [], undefined, undefined,
    [{ filename: 'a.png', mime: 'image/png', data: png64 }]), { status: 400, message: /only be sent in Messenger and email/ });
  await deliverWebhook(context, igMessage({ mid: 'ig_1', text: 'Hi from Instagram' }));
  const instagram = (await conversations(context)).find(row => row.channel === 'instagram');
  await assert.rejects(() => store.addReply(1, instagram.id, 1, 'agent', '🙂'.repeat(300), 'meta-reply-request-0005'), { status: 400, message: /1,000 bytes/ });
});

test('MET-006 keeps to Meta’s reply windows: 24 hours, or seven days with the Human Agent feature', async () => {
  const older = Date.now() - 2 * day;
  const plain = await connected();
  await deliverWebhook(plain, fbMessage({ mid: 'm_old', text: 'Two days ago' }, '9001', older));
  const [thread] = await conversations(plain);
  assert.equal((await (plain.store).channelRelay.thread(1, thread.id)).windowHours, 24);
  await assert.rejects(async () => (plain.store).addReply(1, thread.id, 1, 'agent', 'Late answer', 'meta-late-request-0001'), { status: 409, message: /24-hour reply window/ });

  const tagged = await connected({ humanAgent: true, routes: { [`POST ${pageId}/messages`]: { message_id: 'm_sent' } } });
  await deliverWebhook(tagged, fbMessage({ mid: 'm_old', text: 'Two days ago' }, '9001', older));
  const [late] = await conversations(tagged);
  assert.equal((await (tagged.store).channelRelay.thread(1, late.id)).windowHours, 168);
  await (tagged.store).addReply(1, late.id, 1, 'agent', 'Late answer', 'meta-late-request-0002');
  await (tagged.meta).deliver(`meta-fb-${pageId}`);
  const sent = tagged.api.calls.find(call => call.path === `${pageId}/messages`);
  assert.equal(sent.body.messaging_type, 'MESSAGE_TAG');
  assert.equal(sent.body.tag, 'HUMAN_AGENT');
  assert.equal((await (tagged.store).conversation(1, late.id, 1)).messages.at(-1).relayDelivery, 'Delivered');
});

test('MET-007 answers Meta’s subscription check only with the right verify token', async () => {
  const { meta, config } = await setup();
  const check = token => meta.verify(new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': token, 'hub.challenge': '1158201444' }));
  assert.equal(check(config.verifyToken), '1158201444');
  assert.equal(check('wrong'), null);
  assert.equal(meta.verify(new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': config.verifyToken, 'hub.challenge': '<script>' })), null);
});

test('MET-008 schema 184 adds the Facebook and Instagram tables and reply delivery columns to a database from before it', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    db.exec(`DROP TABLE meta_channel_connections; DROP TABLE meta_channel_sent; DROP TABLE meta_channel_inbox;
      ALTER TABLE channel_relay_replies DROP COLUMN failed_at; ALTER TABLE channel_relay_replies DROP COLUMN failure;
      ALTER TABLE channel_relay_replies DROP COLUMN attempts; ALTER TABLE channel_relay_replies DROP COLUMN retry_at;
      PRAGMA user_version = 183`);
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
    const columns = db.prepare('PRAGMA table_info(channel_relay_replies)').all().map(column => column.name);
    for (const name of ['failed_at', 'failure', 'attempts', 'retry_at']) assert.ok(columns.includes(name), name);
    for (const table of ['meta_channel_connections', 'meta_channel_sent', 'meta_channel_inbox'])
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0);
    // Running the step again (as an upgrade test that rewinds the version does) changes nothing.
    db.exec('PRAGMA user_version = 183');
    migrate(db, { username: 'owner', workspaceName: 'Existing workspace' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
  } finally {
    db.close();
  }
});

test('MET-009 Instagram unsend clears the body, subject and photos only for the original sender and account', async () => {
  const url = 'https://scontent.cdninstagram.com/unsend.png';
  const context = await connected({ routes: { [url]: () => new Response(png, { headers: { 'content-type': 'image/png' } }) } });
  const image = igMessage({ mid: 'same', text: 'Withdraw this private caption', attachments: [{ type: 'image', payload: { url } }] });
  const unsend = { mid: 'same', is_deleted: true };
  const ig = async () => (await conversations(context)).find(row => row.channel === 'instagram');
  await deliverWebhook(context, fbMessage({ mid: 'same', text: 'Keep the Facebook message' }));
  await deliverWebhook(context, image);
  await deliverWebhook(context, igMessage({ mid: 'later', text: 'Keep this Instagram message' }));
  const before = await ig();
  assert.equal(before.subject, 'Withdraw this private caption');
  assert.equal(before.messages[0].uploads.length, 1);
  await deliverWebhook(context, igMessage(unsend, '9003'));
  const misdirected = igMessage(unsend);
  misdirected.entry[0].messaging[0].recipient.id = '3334';
  await deliverWebhook(context, misdirected);
  await deliverWebhook(context, fbMessage(unsend));
  assert.equal((await ig()).messages[0].body, before.messages[0].body);
  const count = context.changes.length;
  await deliverWebhook(context, igMessage(unsend));
  await deliverWebhook(context, igMessage(unsend));
  await deliverWebhook(context, image);
  assert.equal(context.changes.length, count + 1);
  assert.equal((await ig()).subject, 'Instagram conversation');
  assert.equal((await ig()).messages[0].uploads?.length ?? 0, 0);
  assert.deepEqual((await ig()).messages.map(m => m.body), ['Message unsent on Instagram.', 'Keep this Instagram message']);
  assert.equal((await conversations(context)).find(row => row.channel === 'facebook').messages[0].body, 'Keep the Facebook message');
  assert.equal(context.api.calls.filter(call => call.path === url).length, 1);
});

test('MET-010 Instagram unsend works out of order, in standby and while paused without opening a thread', async () => {
  const context = await connected();
  const early = igMessage({ mid: 'early', is_deleted: true });
  await deliverWebhook(context, early);
  await deliverWebhook(context, igMessage({ mid: 'early', text: 'Do not restore' }));
  assert.equal((await conversations(context)).length, 0);
  assert.equal(context.api.calls.some(call => call.path === '9002'), false);
  await deliverWebhook(context, igMessage({ mid: 'first', text: 'Keep this title' }));
  await deliverWebhook(context, igMessage({ mid: 'second', text: 'Story text', reply_to: { story: { url: 'https://lookaside.fbsbx.com/story' } } }));
  const ig = (await (context.meta).status(await context.workspace)).connections.find(row => row.kind === 'instagram');
  await (context.store).channelRelay.configure(await context.workspace, 1, ig.id, { active: false, trigger: 'all', mention: '',
    storyReplies: false, storyMentions: false, workflowId: null, templates: [], revision: ig.revision });
  const { messaging } = igMessage({ mid: 'second', is_deleted: true }).entry[0];
  await deliverWebhook(context, { object: 'instagram', entry: [{ id: igId, standby: messaging }] });
  const [thread] = await conversations(context);
  assert.equal(thread.subject, 'Keep this title');
  assert.deepEqual(thread.messages.map(m => m.body), ['Keep this title', 'Message unsent on Instagram.']);
});
