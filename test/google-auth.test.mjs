import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { totpCode } from '../account-totp.mjs';
import { hashPassword } from '../accounts.mjs';
import { selfHosted } from '../edition.mjs';
import { passesForService } from '../mail-allowance.mjs';
import { openStore } from '../store.mjs';

async function mockGoogle() {
  const { createHash, generateKeyPairSync, sign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' };
  const fetchReal = globalThis.fetch;
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  globalThis.fetch = async (input, options) => {
    const url = String(input);
    if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [key] });
    if (url !== 'https://oauth2.googleapis.com/token') return fetchReal(input, options);
    const body = options.body;
    const { challenge, redirect, invalidSignature, ...claims } = JSON.parse(Buffer.from(body.get('code'), 'base64url'));
    if (body.get('grant_type') !== 'authorization_code' || body.get('client_secret') !== 'fixture-secret' ||
        body.get('redirect_uri') !== redirect || createHash('sha256').update(body.get('code_verifier')).digest('base64url') !== challenge)
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const now = Math.floor(Date.now() / 1000);
    const signed = `${encode({ alg: key.alg, kid: key.kid })}.${encode({ iss: 'https://accounts.google.com',
      iat: now, exp: now + 300, aud: body.get('client_id'), name: 'Google Teammate', email: 'owner@example.com',
      email_verified: true, ...claims })}`;
    const signature = invalidSignature ? Buffer.alloc(256) : sign('RSA-SHA256', Buffer.from(signed), privateKey);
    return Response.json({ id_token: `${signed}.${signature.toString('base64url')}` });
  };
}

// Runs the desk with Google sign-in pointed at the mock above. `prepare` sets up the database before it starts.
async function startGoogleDesk(t, prepare = () => {}, site = '', env = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-google-auth-'));
  const db = join(directory, 'desk.sqlite');
  const fixture = join(directory, 'google-fixture.mjs');
  await writeFile(fixture, `await (${mockGoogle})();`);
  const owner = { username: 'owner', password: 'fixture-owner-password' };
  const key = randomBytes(32);
  const store = await openStore(db, { username: owner.username }, false, {}, undefined, undefined, null, key);
  const prepared = await prepare(store);
  const server = spawn(process.execPath, ['--import', fixture, 'server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: db,
    SUPPORT_USER: owner.username, SUPPORT_PASSWORD: owner.password, SUPPORT_TOTP_KEY: key.toString('base64url'),
    SUPPORT_ORIGIN: site, SUPPORT_GOOGLE_CLIENT_ID: 'fixture-client', SUPPORT_GOOGLE_CLIENT_SECRET: 'fixture-secret', SUPPORT_SIGNUPS: '1', ...env,
  } });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', chunk => { errors += chunk; });
    server.stdout.on('data', chunk => { const url = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk); if (url) resolve(url[0]); });
    server.once('exit', () => reject(new Error(errors)));
  });

  async function request(path, { data, cookie, origin = site || base } = {}) {
    const form = data instanceof URLSearchParams;
    const options = { method: data ? 'POST' : 'GET', redirect: 'manual',
      headers: { Origin: origin, ...(cookie && { Cookie: cookie }),
        ...(data && { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }) },
      body: data && (form ? data : JSON.stringify(data)) };
    if (!site) return fetch(base + path, options);
    // Request the local fixture with the production Host header, without public traffic.
    return new Promise((resolve, reject) => {
      const req = httpRequest(base + path, { method: options.method, headers: { ...options.headers, Host: new URL(site).host } },
        res => {
          const headers = new Headers();
          for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
          resolve(new Response(res, { status: res.statusCode, headers }));
        });
      req.on('error', reject);
      req.end(options.body);
    });
  }
  const cookie = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(';')[0];
  const browserProof = response => cookie(response, 'bettercom_google');
  async function begin(data = {}, session) {
    const response = await request('/api/account/google/start', { data, cookie: session });
    const body = await response.json();
    assert.equal(response.status, 200, body.error);
    const destination = new URL(body.destination);
    assert.equal(destination.origin, 'https://accounts.google.com');
    assert.equal(destination.searchParams.get('scope'), 'openid email profile');
    assert.equal(destination.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(destination.searchParams.get('redirect_uri'), (site || base) + '/auth/google/callback');
    assert.match(response.headers.getSetCookie()[0], /HttpOnly; SameSite=Lax/);
    return { params: destination.searchParams, cookie: [browserProof(response), session].filter(Boolean).join('; ') };
  }
  async function callback(flow, subject, { proof = flow.cookie, state = flow.params.get('state'), claims = {} } = {}) {
    const code = Buffer.from(JSON.stringify({ sub: subject, nonce: flow.params.get('nonce'),
      challenge: flow.params.get('code_challenge'), redirect: flow.params.get('redirect_uri'), ...claims })).toString('base64url');
    return request('/auth/google/callback?' + new URLSearchParams({ state, code }), { cookie: proof });
  }
  return { store, owner, prepared, base, request, begin, callback, browserProof,
    location: response => response.headers.get('location'),
    deskCookie: response => cookie(response, 'dripshipper_desk'),
    session: async signedIn => (await request('/api/session', { cookie: signedIn })).json() };
}

// Turns on two-factor sign-in for an account and returns its recovery codes.
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function enableTotp(store, user) {
  const pending = await store.accountTotp.start(user);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...pending.secret].map(letter => alphabet.indexOf(letter).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g).map(byte => Number.parseInt(byte, 2)));
  return (await store.accountTotp.activate(user, totpCode(secret, Math.floor(Date.now() / 30_000)))).recoveryCodes;
}

test('Google signup, returning sign-in, teammate invitations and linking preserve account boundaries', async t => {
  const { store, owner, prepared: invite, request, begin, callback, location, deskCookie, browserProof, session } =
    await startGoogleDesk(t, store => store.accounts.invite(1, 'google-teammate@example.com', 'Invited Teammate', { seat: 'limited' }));

  assert.equal((await session()).google.linked, false);
  const crossSite = await request('/api/account/google/start', { data: {}, origin: 'https://unrelated.example' });
  assert.equal(crossSite.status, 403);
  const flow = await begin();
  assert.equal(location(await callback(flow, 'new-user', { proof: '' })), '/desk?google=expired');
  assert.equal(location(await callback(flow, 'new-user', { state: 'different' })), '/desk?google=expired');
  for (const claims of [{ nonce: 'different' }, { aud: 'different' }, { email_verified: false }, { invalidSignature: true }]) {
    const rejected = await callback(await begin(), 'new-user', { claims });
    assert.equal(location(rejected), '/desk?google=failed');
    assert.equal(deskCookie(rejected), undefined);
  }

  const signup = await callback(flow, 'new-user');
  const first = await session(deskCookie(signup));
  assert.equal(signup.status, 303);
  assert.equal(first.workspaces.length, 1);
  assert.notEqual(first.workspaces[0].id, 1);
  assert.equal(first.workspaces[0].role, 'owner');
  assert.equal(location(signup), `/desk?workspace=${first.workspaces[0].id}`);
  assert.notEqual(first.user.id, 1);
  assert.equal(first.google.passwordless, true);
  assert.equal((await request('/api/workspaces/1/inbox', { cookie: deskCookie(signup) })).status, 404);
  assert.equal(deskCookie(await callback(flow, 'new-user')), undefined);
  const returnVisit = await session(deskCookie(await callback(await begin(), 'new-user', { claims: { email: 'changed@example.com' } })));
  assert.equal(returnVisit.user.id, first.user.id);
  assert.deepEqual(returnVisit.workspaces, first.workspaces);

  const wrongInvite = await callback(await begin({ invite: invite.token }), 'new-user');
  assert.equal(location(wrongInvite), `/desk?google=invite#invite=${invite.token}`);
  const joined = await callback(await begin({ invite: invite.token }), 'new-teammate');
  assert.equal(location(joined), '/desk?workspace=1');
  const member = await session(deskCookie(joined));
  assert.equal(member.user.username, 'google-teammate');
  assert.equal(member.user.email, 'google-teammate@example.com');
  assert.deepEqual(member.workspaces.map(({ id, role, seat }) => ({ id, role, seat })), [{ id: 1, role: 'member', seat: 'limited' }]);
  assert.equal(await store.accounts.invitation(invite.token), undefined);

  const ownerSession = deskCookie(await request('/api/login', { data: owner }));
  const refused = await request('/api/account/google/start', { data: { link: true, password: 'wrong' }, cookie: ownerSession });
  assert.equal(refused.status, 401);
  const usedSubject = await callback(await begin({ link: true, password: owner.password }, ownerSession), 'new-user');
  assert.equal(location(usedSubject), '/desk?google=in-use');
  const link = await callback(await begin({ link: true, password: owner.password }, ownerSession), 'owner-connected');
  assert.equal(location(link), '/desk?google=linked');
  assert.equal((await session(ownerSession)).google.linked, true);
  assert.equal((await session(deskCookie(await callback(await begin(), 'owner-connected')))).user.id, 1);

  const recoveryCodes = await enableTotp(store, 1);
  const needsFactor = await callback(await begin(), 'owner-connected');
  assert.equal(location(needsFactor), '/auth/google/verify');
  assert.equal(deskCookie(needsFactor), undefined);
  const challenge = browserProof(needsFactor);
  assert.match(await (await request('/auth/google/verify', { cookie: challenge })).text(), /Authenticator or recovery code/);
  const invalid = await request('/auth/google/verify', { data: new URLSearchParams({ verificationCode: 'bad' }), cookie: challenge });
  assert.equal(invalid.status, 401);
  assert.equal(deskCookie(invalid), undefined);
  const verified = await request('/auth/google/verify', { data: new URLSearchParams({ verificationCode: recoveryCodes[0] }), cookie: challenge });
  assert.equal((await session(deskCookie(verified))).user.id, 1);
  assert.equal(location(await request('/auth/google/verify', { cookie: challenge })), '/desk?google=expired');
});

test('Continue with Google connects to the account that already signs in with that verified email', async t => {
  const { store, request, begin, callback, location, deskCookie, browserProof, session, prepared } = await startGoogleDesk(t, async store => {
    const join = async (email, name) => (await store.accounts.acceptInvitation((await store.accounts.invite(1, email, name)).token, null,
      await hashPassword('teammate-password'))).user;
    const dana = await join('dana@example.com', 'Dana');
    const sam = await join('sam@example.com', 'Sam');
    const taylor = await join('taylor@example.com', 'Taylor');
    // Dana and Sam have opened a link sent to their address; Taylor signs in with Google.
    for (const { id } of [dana, sam])
      await store.accounts.completePasswordReset(await store.accounts.requestPasswordReset(id), await hashPassword('teammate-password'));
    await store.accounts.connectGoogle(taylor.id, 'taylor-google');
    const second = await store.accounts.createWorkspace('Second Workspace', 1, 'live');
    const invite = await store.accounts.invite(second.id, 'sam@example.com', 'Sam');
    return { dana, sam, taylor, second, invite, recoveryCodes: await enableTotp(store, sam.id) };
  });
  const { dana, sam, taylor, second, invite, recoveryCodes } = prepared;
  const workspacesBefore = await store.accounts.workspaces(dana.id);

  // Dana has a password account; Google with the same address signs in to it instead of making a new account and workspace.
  const signIn = await callback(await begin(), 'dana-google', { claims: { email: 'Dana@Example.com', name: 'Dana Google' } });
  assert.equal(location(signIn), '/desk');
  const danaSession = await session(deskCookie(signIn));
  assert.equal(danaSession.user.id, dana.id);
  assert.deepEqual(danaSession.workspaces.map(({ id }) => id), workspacesBefore.map(({ id }) => id));
  assert.equal(danaSession.google.linked, true);
  assert.equal((await store.accounts.workspaces(dana.id)).length, workspacesBefore.length);
  assert.equal((await session(deskCookie(await callback(await begin(), 'dana-google')))).user.id, dana.id);
  // Her password still works too.
  assert.equal((await request('/api/login', { data: { email: 'dana@example.com', password: 'teammate-password' } })).status, 200);

  // An account already connected to one Google account isn't taken over by another with the same address.
  const other = await callback(await begin(), 'another-google', { claims: { email: 'taylor@example.com' } });
  assert.equal(location(other), '/desk?google=other-google');
  assert.equal(deskCookie(other), undefined);
  assert.equal(await store.accounts.googleUser('another-google'), undefined);
  assert.equal((await store.accounts.googleUser('taylor-google')).id, taylor.id);

  // With two-factor sign-in on, Google is connected only after the authenticator check passes.
  const invitation = await (await request('/api/invitations/check', { data: { token: invite.token } })).json();
  assert.deepEqual({ existing: invitation.existing, google: invitation.google }, { existing: true, google: true });
  const needsFactor = await callback(await begin({ invite: invite.token }), 'sam-google', { claims: { email: 'sam@example.com' } });
  assert.equal(location(needsFactor), '/auth/google/verify');
  const challenge = browserProof(needsFactor);
  assert.equal((await request('/auth/google/verify', { data: new URLSearchParams({ verificationCode: 'bad' }), cookie: challenge })).status, 401);
  assert.equal(await store.accounts.hasGoogleAccount(sam.id), false);
  const verified = await request('/auth/google/verify', { data: new URLSearchParams({ verificationCode: recoveryCodes[0] }), cookie: challenge });
  assert.equal(location(verified), `/desk?workspace=${second.id}`);
  const samSession = await session(deskCookie(verified));
  assert.equal(samSession.user.id, sam.id);
  assert.equal(samSession.google.linked, true);
  assert.ok(samSession.workspaces.some(workspace => workspace.id === second.id));
});

test('PlentyChat only measures a consenting new owner once, outside the authenticated desk', { skip: selfHosted() && 'plentychat.co only' }, async t => {
  const { request, begin, callback, location, deskCookie, prepared } = await startGoogleDesk(t,
    store => store.accounts.invite(1, 'team@example.com', 'Team'), 'https://plentychat.co');
  const consent = '__Host-bc_measurement=yes';
  for (const path of ['/', '/pricing', '/compare/intercom', '/product', '/privacy']) {
    const res = await request(path);
    const html = await res.text();
    assert.equal(html.match(/src="\/measurement.js"/g)?.length, 1, path);
    assert.match(html, /id="cookie-settings"/);
    assert.match(res.headers.get('Content-Security-Policy'), /www\.googletagmanager\.com/);
  }
  for (const path of ['/desk', '/desk/settings', '/chat', '/widget', '/help', '/api/session', '/auth/google/callback']) {
    const res = await request(path, { cookie: consent });
    assert.doesNotMatch(await res.text(), /measurement\.js/, path);
    assert.doesNotMatch(res.headers.get('Content-Security-Policy') || '', /googletagmanager/, path);
  }
  const visit = async (subject, email, opts = {}) => {
    const flow = await begin(opts);
    return callback(flow, subject, { proof: flow.cookie + '; ' + consent, claims: { email } });
  };
  const signup = await visit('owner-signup', 'new@example.com');
  assert.equal(location(signup), '/signup-complete');
  const cookie = deskCookie(signup) + '; ' + consent;
  assert.equal(location(await request('/signup-complete', { cookie: consent })), '/desk');
  const confirmation = await request('/signup-complete', { cookie });
  assert.equal(confirmation.status, 200);
  assert.equal(confirmation.headers.get('X-Robots-Tag'), 'noindex');
  const page = await confirmation.text();
  assert.match(page, /data-signup/);
  assert.doesNotMatch(page, /new@example|owner-signup|workspace=|code=/);
  assert.equal(location(await request('/signup-complete', { cookie })), '/desk');
  assert.equal(location(await visit('owner-signup', 'new@example.com')), '/desk');
  assert.equal(location(await visit('member', 'team@example.com', { invite: prepared.token })), '/desk?workspace=1');
  assert.match(location(await callback(await begin(), 'no-consent', { claims: { email: 'other@example.com' } })), /^\/desk\?workspace=/);
});

// Stands in for the Cloudflare email relay and keeps every message sent through it.
async function mailRelay(t) {
  const messages = [];
  const relay = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const parsed = await simpleParser(body);
    messages.push({ to: req.headers['x-bettercom-mail-to'], from: parsed.from.text, subject: parsed.subject, text: parsed.text });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messageId: `relay-${messages.length}@mail.example.test` }));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => relay.close());
  return { url: `http://127.0.0.1:${relay.address().port}/send`, messages };
}

test('a self-hosted server takes new people by invitation only, unless it opens sign-ups', async t => {
  const { store, request, begin, callback, location, deskCookie, session } = await startGoogleDesk(t, () => {}, '', { SUPPORT_EDITION: 'self-hosted', SUPPORT_SIGNUPS: '' });
  const signedOut = await session();
  assert.deepEqual([signedOut.signupsClosed, signedOut.emailSignup, Boolean(signedOut.google)], [true, undefined, true]);
  assert.equal((await request('/api/signup', { data: { email: 'stranger@example.com' } })).status, 404);
  const refused = await callback(await begin(), 'google-stranger', { claims: { email: 'stranger@example.com' } });
  assert.match(location(refused), /google=closed/);
  assert.equal(deskCookie(refused), undefined);
  assert.equal(await store.accounts.emailUser('stranger@example.com'), undefined);
  const invite = await store.accounts.invite(1, 'invited@example.com', 'Invited');
  const welcomed = await callback(await begin({ invite: invite.token }), 'google-invited', { claims: { email: 'invited@example.com' } });
  assert.ok(deskCookie(welcomed), location(welcomed));
});

test('a new owner signs up with an email address once they open the link sent to it', async t => {
  const relay = await mailRelay(t);
  const { store, request, deskCookie, session } = await startGoogleDesk(t, () => {}, 'https://plentychat.co',
    { SUPPORT_SERVICE_NAME: 'PlentyChat', SUPPORT_EMAIL_FROM: 'support@mail.example.test', SUPPORT_EMAIL_RELAY: relay.url });
  const consent = '__Host-bc_measurement=yes';
  const post = async (path, data, { cookie, origin, status = 200 } = {}) => {
    const response = await request(path, { data, cookie, origin });
    const body = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(body)}`);
    return { body, cookie: deskCookie(response) };
  };
  const sentTo = address => relay.messages.filter(message => message.to === address);
  const link = message => /https:\/\/plentychat\.co\/desk#create-account=([\w-]{43})/.exec(message.text)?.[1];
  assert.equal((await session()).emailSignup, true);

  await post('/api/signup', { email: 'new.owner@example.com' }, { origin: 'https://elsewhere.example', status: 403 });
  await post('/api/signup', { email: 'not an address' }, { status: 400 });
  assert.deepEqual((await post('/api/signup', { email: ' New.Owner@Example.com ' })).body, { email: 'new.owner@example.com' });
  const [first] = sentTo('new.owner@example.com');
  assert.deepEqual({ subject: first.subject, from: first.from }, { subject: 'Finish creating your PlentyChat account', from: '"PlentyChat" <support@mail.example.test>' });
  // Asking again sends another link and keeps the first one working.
  await post('/api/signup', { email: 'new.owner@example.com' });
  const [token, again] = sentTo('new.owner@example.com').map(link);
  assert.ok(token && again && token !== again);
  // Nothing exists until the link is opened.
  assert.equal(await store.accounts.emailUser('new.owner@example.com'), undefined);

  await post('/api/signup/check', { token: 'x'.repeat(43) }, { status: 404 });
  assert.deepEqual((await post('/api/signup/check', { token })).body, { email: 'new.owner@example.com' });
  await post('/api/signup/complete', { token, name: 'New Owner', password: 'short' }, { status: 400 });
  await post('/api/signup/complete', { token, name: '  ', password: 'new-owner-password' }, { status: 400 });
  const created = await post('/api/signup/complete', { token, name: ' New Owner ', password: 'new-owner-password' }, { cookie: consent });
  assert.ok(created.cookie);
  assert.deepEqual({ email: created.body.user.email, name: created.body.user.name, username: created.body.user.username },
    { email: 'new.owner@example.com', name: 'New Owner', username: 'new-owner' });
  assert.deepEqual(created.body.workspaces.map(({ id, name, role, seat }) => ({ id, name, role, seat })),
    [{ id: created.body.workspaceId, name: 'New Owner’s workspace', role: 'owner', seat: 'full' }]);
  // With consent, the signup is counted on the same page Google signups open.
  if (!selfHosted()) {
    assert.equal(created.body.signupComplete, '/signup-complete');
    assert.equal((await request('/signup-complete', { cookie: `${created.cookie}; ${consent}` })).status, 200);
  }
  assert.equal((await session(created.cookie)).user.email, 'new.owner@example.com');

  // Every link to the address stops working, and the password signs in.
  await post('/api/signup/complete', { token, name: 'Someone Else', password: 'another-password' }, { status: 404 });
  await post('/api/signup/check', { token: again }, { status: 404 });
  await post('/api/login', { email: 'new.owner@example.com', password: 'new-owner-password' });

  // An address with an account gets the same reply, and an email saying so instead of a link.
  assert.deepEqual((await post('/api/signup', { email: 'new.owner@example.com' })).body, { email: 'new.owner@example.com' });
  const existing = sentTo('new.owner@example.com')[2];
  assert.equal(existing.subject, 'You already have a PlentyChat account');
  assert.equal(link(existing), undefined);
  assert.match(existing.text, /https:\/\/plentychat\.co\/desk#forgot-password/);
  // Each address gets at most three of these emails an hour.
  await post('/api/signup', { email: 'new.owner@example.com' }, { status: 429 });
  assert.equal(sentTo('new.owner@example.com').length, 3);

  // An address that starts signing in another way before its link is opened signs in instead.
  await post('/api/signup', { email: 'race@example.com' });
  const raced = link(sentTo('race@example.com')[0]);
  await store.accounts.createGoogleUser({ subject: 'race-subject', email: 'race@example.com', name: 'Race' });
  await post('/api/signup/check', { token: raced }, { status: 409 });
  await post('/api/signup/complete', { token: raced, name: 'Race', password: 'race-password-1' }, { status: 409 });

  // Without consent there's nothing to count.
  await post('/api/signup', { email: 'quiet@example.com' });
  const quiet = await post('/api/signup/complete', { token: link(sentTo('quiet@example.com')[0]), name: 'Quiet', password: 'quiet-password' });
  assert.equal(quiet.body.signupComplete, undefined);
  assert.equal(quiet.body.user.email, 'quiet@example.com');
});

test('email sign-up is closed on a server that can’t send account email', async t => {
  const { request, session } = await startGoogleDesk(t, () => {}, 'https://plentychat.co');
  assert.equal((await session()).emailSignup, undefined);
  for (const path of ['/api/signup', '/api/signup/check', '/api/signup/complete'])
    assert.equal((await request(path, { data: { email: 'new@example.com', token: 'x'.repeat(43) } })).status, 404, path);
});

test('an account someone else made for an address never opens to them once its owner arrives', async t => {
  const { store, request, begin, callback, location, deskCookie, browserProof, prepared: victim } = await startGoogleDesk(t, async store => {
    // The inviter sees the link, so they can accept it themselves and choose the password.
    const { token } = await store.accounts.invite(1, 'victim@example.com', 'Victim');
    const { user } = await store.accounts.acceptInvitation(token, null, await hashPassword('attacker-password'));
    await enableTotp(store, user.id);
    await store.accounts.connectGoogle(user.id, 'attacker-google');
    return user;
  });
  const login = password => request('/api/login', { data: { email: 'victim@example.com', password } });
  await store.accounts.invite(1, 'other@example.com', 'Other');

  // Google proves the address, but the account isn't handed over with the attacker's password still working.
  const byGoogle = await callback(await begin(), 'victim-google', { claims: { email: 'victim@example.com' } });
  assert.match(location(byGoogle), /google=(other-google|use-password)/);
  assert.equal(deskCookie(byGoogle), undefined);

  // Nor does a sign-in the attacker left waiting at the code page before the reset.
  const waiting = await callback(await begin(), 'attacker-google', { claims: { email: 'attacker@example.com' } });
  assert.equal(location(waiting), '/auth/google/verify');

  // A reset leaves nothing of the attacker's behind.
  const done = await store.accounts.completePasswordReset(await store.accounts.requestPasswordReset(victim.id), await hashPassword('victim-password'));
  assert.equal(done.userId, victim.id);
  assert.equal((await login('attacker-password')).status, 401);
  assert.equal((await login('victim-password')).status, 200);
  assert.equal(await store.accounts.googleUser('attacker-google'), undefined);
  const late = await request('/auth/google/verify', { data: new URLSearchParams({ verificationCode: '000000' }), cookie: browserProof(waiting) });
  assert.equal(location(late), '/desk?google=expired');
  assert.equal(deskCookie(late), undefined);
  assert.equal(await store.accountTotp.enabled(victim.id), false);
  // Now that the address is proven, Google signs in to the same account.
  const again = await callback(await begin(), 'victim-google', { claims: { email: 'victim@example.com' } });
  assert.equal(location(again), '/desk');
  assert.ok(deskCookie(again));

  // Without a Google account on it, the invitation page doesn't offer Google for an unproven account either.
  const { token } = await store.accounts.invite(1, 'planted@example.com', 'Planted');
  await store.accounts.acceptInvitation(token, null, await hashPassword('attacker-password'));
  assert.equal(location(await callback(await begin(), 'planted-google', { claims: { email: 'planted@example.com' } })), '/desk?google=use-password');
  const second = await store.accounts.createWorkspace('Second', 1);
  const invite = await store.accounts.invite(second.id, 'planted@example.com', 'Planted');
  assert.equal((await (await request('/api/invitations/check', { data: { token: invite.token } })).json()).google, false);
});

test('a Free workspace can write to only so many people a day, and never under the service’s name', { timeout: 60_000 }, async t => {
  const relay = await mailRelay(t);
  const { store, request, begin, callback, deskCookie, session } = await startGoogleDesk(t, () => {}, 'https://plentychat.co',
    { SUPPORT_SERVICE_NAME: 'PlentyChat', SUPPORT_EMAIL_FROM: 'support@mail.example.test', SUPPORT_EMAIL_RELAY: relay.url, SUPPORT_SIGNUPS: '1' });
  const cookie = deskCookie(await callback(await begin(), 'spammer', { claims: { email: 'spammer@example.com' } }));
  const post = (path, data) => request(path, { data, cookie });
  const [{ id: first }] = (await session(cookie)).workspaces;
  const made = await post('/api/workspaces', { name: 'PlentyChat Billing' });
  assert.equal(made.status, 201);
  const { id } = await made.json();
  const mail = n => post(`/api/workspaces/${id}/inbox`, { channel: 'email', address: `person${n}@example.com`, name: 'Person', subject: 'Hello', message: 'Hi', requestId: `r-${n}` });
  assert.equal((await mail(1)).status, 201);
  while (!relay.messages.length) await new Promise(done => setTimeout(done, 200));
  assert.doesNotMatch(relay.messages[0].from, /plentychat|billing/i);

  for (let count = await store.mailAllowance.remaining(id); count > 1; count--) assert.equal(await store.mailAllowance.take(id), true);
  // One left: a second email queued at the same time isn't sent.
  assert.deepEqual([(await mail(2)).status, (await mail(3)).status], [201, 201]);
  while (await store.mailAllowance.remaining(id)) await new Promise(done => setTimeout(done, 200));
  await new Promise(done => setTimeout(done, 2_500));
  assert.equal(relay.messages.length, 2);
  assert.equal((await mail(4)).status, 429);
  const invited = await (await post(`/api/workspaces/${id}/invitations`, { email: 'mate@example.com', name: 'Mate' })).json();
  assert.equal(invited.emailed, false);
  assert.ok(invited.token);
  assert.equal(await store.mailAllowance.take(id), false);
  const testMail = await post(`/api/workspaces/${id}/outbound/test-email`, { address: 'stranger@example.com', subject: 'Hello', body: 'Hi' });
  assert.equal(testMail.status, 429);
  assert.equal(relay.messages.length, 2);
  // Tomorrow, other workspaces, and the service's own aren't affected.
  assert.equal(await store.mailAllowance.take(id, Date.now() + 86_400_000), true);
  assert.equal(await store.mailAllowance.take(first), true);
  assert.equal(await store.mailAllowance.remaining(1), Infinity);

  const statuses = [];
  for (let n = 0; n < 6; n++) statuses.push((await post('/api/workspaces', { name: `Extra ${n}` })).status);
  assert.equal(statuses.at(-1), 429);
});

test('only names that read as the service itself are kept from other workspaces', () => {
  for (const name of ['PlentyChat', 'PlentyChat Billing', 'Plenty.Chat', 'Рlеntусhаt', 'P1entyChat', 'plentychat-support', 'Bettercom', 'Better Com', 'B e t t e r c o m', 'BettercomBilling', 'BettercomSecurity', 'BettercomNotifications',
    'BettercomHQ', 'BettercomPayments', 'TheBettercom', 'Bettercom1', 'bettercomco'])
    assert.equal(passesForService(name), true, name);
  for (const name of ['Better Company', 'Sam from Better Computers', 'BetterCommerce', 'BetterCompany', 'BetterCompanies', 'BetterComputing', 'BetterComms', 'better-communities', 'Plenty', 'Chat Support', 'Acme', '', undefined])
    assert.equal(passesForService(name), false, String(name));
});
