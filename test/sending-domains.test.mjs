import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openSqliteDatabase } from '../db.mjs';
import { migrate } from '../schema.mjs';
import { dkimRecords, openSendingDomainSetup, openSendingDomains } from '../sending-domains.mjs';
import { configureSesSending, openSesSending, sesMessageId } from '../ses-sending.mjs';

const credentials = { accessKeyId: 'AKIAFIXTURE000000002', secretAccessKey: 'fixture-sending-secret-not-real' };
const quiet = { error() {}, warn() {} };
const minute = 60_000;

function database() {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  db.exec("INSERT INTO workspaces (id, name, slug, environment) VALUES (2, 'Other', 'other', 'live'), (3, 'Third', 'third', 'live')");
  const database = openSqliteDatabase(db);
  const audits = [];
  const domains = openSendingDomains(database, database.transaction, async (...entry) => { audits.push(entry); });
  return { db, domains, audits };
}

// A stand-in for the SES client in ses-sending.mjs, keeping identities in memory.
function fakeSes() {
  const identities = new Map();
  let next = 0;
  const refuse = type => Object.assign(new Error(type), { sesType: type, sesStatus: 400 });
  return {
    identities,
    async createIdentity(domain, tags) {
      if (identities.has(domain)) throw refuse('AlreadyExistsException');
      const tokens = [1, 2, 3].map(() => 'token' + String(++next).padStart(20, '0'));
      identities.set(domain, { tokens, tags: Object.fromEntries(tags.map(tag => [tag.Key, tag.Value])), verified: false, dkimStatus: 'PENDING' });
      return { tokens };
    },
    async getIdentity(domain) {
      const identity = identities.get(domain);
      if (!identity) throw refuse('NotFoundException');
      return { ...identity };
    },
    async deleteIdentity(domain) {
      if (!identities.delete(domain)) throw refuse('NotFoundException');
    },
  };
}

const verifiedForwarding = address => ({ address, verifiedAt: 1 });

test('a fresh database and one from the previous release both get the sending domains table', () => {
  const { db } = database();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
  db.exec('DROP TABLE workspace_sending_domains; PRAGMA user_version = 184');
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
  assert.equal(db.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name = 'workspace_sending_domains'").get().count, 1);
});

test('an owner verifies the support address domain, and only that address sends while it stays verified', async () => {
  const { domains, audits } = database();
  const ses = fakeSes();
  const setup = openSendingDomainSetup({ domains, ses, installation: 'desk.example.test', log: quiet,
    reserved: ['desk.example.test', 'mail.bettercom.example', 'bettercom-mail.example'] });
  const forwarding = verifiedForwarding('Help@Acme.example.test');

  assert.deepEqual(await setup.status(1, null), { state: 'needs-forwarding' });
  assert.deepEqual(await setup.status(1, { address: 'help@acme.example.test', verifiedAt: null }), { state: 'needs-forwarding' });
  assert.deepEqual(await setup.status(1, forwarding), { state: 'available', domain: 'acme.example.test', address: 'Help@Acme.example.test' });
  assert.deepEqual(await setup.status(1, verifiedForwarding('me@gmail.com')), { state: 'unavailable', domain: 'gmail.com', reason: 'mailbox-provider' });
  assert.deepEqual(await setup.status(1, verifiedForwarding('x@bettercom.example')), { state: 'unavailable', domain: 'bettercom.example', reason: 'reserved' });

  await assert.rejects(setup.start(1, 1, 'acme.example.test', { address: 'help@acme.example.test', verifiedAt: null }), { status: 409 });
  await assert.rejects(setup.start(1, 1, 'other.example.test', forwarding), { status: 409 });
  await assert.rejects(setup.start(1, 1, 'gmail.com', verifiedForwarding('me@gmail.com')), { status: 400 });
  await assert.rejects(setup.start(1, 1, 'mail.bettercom.example', verifiedForwarding('x@mail.bettercom.example')), { status: 400 });
  assert.equal(ses.identities.size, 0);

  const started = await setup.start(1, 1, ' ACME.example.test ', forwarding, 10 * minute);
  assert.equal(started.status, 'pending');
  const identity = ses.identities.get('acme.example.test');
  assert.deepEqual(identity.tags, { 'bettercom-installation': 'desk.example.test', 'bettercom-workspace': '1' });
  const status = await setup.status(1, forwarding);
  assert.equal(status.state, 'pending');
  assert.deepEqual(status.records, dkimRecords('acme.example.test', identity.tokens));
  assert.equal(status.records[0].name, identity.tokens[0] + '._domainkey.acme.example.test');
  assert.equal(status.records[0].value, identity.tokens[0] + '.dkim.amazonses.com');
  assert.equal(await setup.sender(1, forwarding), null);
  await assert.rejects(setup.start(1, 1, 'acme.example.test', forwarding), { status: 409 });
  // One domain belongs to one workspace.
  await assert.rejects(setup.start(2, 2, 'acme.example.test', verifiedForwarding('sales@acme.example.test'), 11 * minute), /Another PlentyChat workspace/);

  // Pending domains wait five minutes between checks; nothing changes until SES sees the records.
  assert.equal(await domains.due(14 * minute), undefined);
  assert.equal((await setup.checkDue(15 * minute)).status, 'pending');
  assert.equal(await domains.due(16 * minute), undefined);
  identity.verified = true;
  identity.dkimStatus = 'SUCCESS';
  assert.equal((await setup.check(1, 1, 17 * minute)).status, 'verified');
  assert.equal(await setup.sender(1, forwarding), 'help@acme.example.test');
  assert.equal((await setup.status(1, forwarding)).sending, 'help@acme.example.test');
  // A different support address, or forwarding that isn't verified, stops the custom sender.
  assert.equal(await setup.sender(1, verifiedForwarding('help@other.example.test')), null);
  assert.equal(await setup.sender(1, { address: 'help@acme.example.test', verifiedAt: null }), null);
  assert.equal(await setup.sender(2, verifiedForwarding('help@acme.example.test')), null);

  // Verified domains are checked again after six hours. A temporary SES failure keeps them; removed records stop them.
  assert.equal(await domains.due(17 * minute + 6 * 60 * minute - 1), undefined);
  identity.dkimStatus = 'TEMPORARY_FAILURE';
  assert.equal((await setup.checkDue(17 * minute + 6 * 60 * minute)).status, 'verified');
  identity.dkimStatus = 'FAILED';
  identity.verified = false;
  assert.equal((await setup.check(1, null, 20 * 60 * minute)).status, 'failed');
  assert.equal(await setup.sender(1, forwarding), null);
  assert.equal(await domains.due(40 * 60 * minute), undefined);
  assert.deepEqual(audits.map(entry => entry[2]), ['Started sending domain setup', 'Verified sending domain', 'Sending domain stopped verifying']);

  await setup.remove(1, 1);
  assert.equal(ses.identities.has('acme.example.test'), false);
  assert.equal(await domains.get(1), undefined);
  assert.equal((await setup.status(1, forwarding)).state, 'available');
  await setup.remove(1, 1);
});

test('a domain verified before the server moved to a new address stays its own and keeps sending', async () => {
  const { domains } = database();
  const ses = fakeSes();
  const forwarding = verifiedForwarding('help@acme.example.test');
  const before = openSendingDomainSetup({ domains, ses, installation: 'desk.example.test', log: quiet });
  await before.start(1, 1, 'acme.example.test', forwarding, minute);
  Object.assign(ses.identities.get('acme.example.test'), { verified: true, dkimStatus: 'SUCCESS' });
  assert.equal((await before.check(1, 1, 2 * minute)).status, 'verified');

  // The server now answers on support.example.test; desk.example.test is its earlier address.
  const after = openSendingDomainSetup({ domains, ses, installation: 'support.example.test',
    earlierInstallations: ['desk.example.test'], log: quiet });
  assert.equal((await after.check(1, null, 3 * minute)).status, 'verified');
  assert.equal(await after.sender(1, forwarding), 'help@acme.example.test');
  // New identities carry the new name.
  await after.start(2, 2, 'shop.example.test', verifiedForwarding('help@shop.example.test'), 4 * minute);
  assert.equal(ses.identities.get('shop.example.test').tags['bettercom-installation'], 'support.example.test');
  // A server that never had that address still doesn't take it.
  const stranger = openSendingDomainSetup({ domains, ses, installation: 'support.example.test', log: quiet });
  assert.equal((await stranger.check(1, null, 5 * minute)).status, 'failed');
});

test('an identity SES already has is replaced only when this server made it and nobody uses it', async () => {
  const { domains } = database();
  const ses = fakeSes();
  const setup = openSendingDomainSetup({ domains, ses, installation: 'desk.example.test', log: quiet });
  const forwarding = verifiedForwarding('help@acme.example.test');

  // Made outside PlentyChat, or by another PlentyChat server: refused and left alone.
  for (const tags of [{}, { 'bettercom-installation': 'staging.example.test', 'bettercom-workspace': '1' }]) {
    ses.identities.set('acme.example.test', { tokens: ['outside'], tags, verified: true, dkimStatus: 'SUCCESS' });
    await assert.rejects(setup.start(1, 1, 'acme.example.test', forwarding), /outside PlentyChat/);
    assert.deepEqual(ses.identities.get('acme.example.test').tokens, ['outside']);
  }

  // Left behind by a workspace that no longer has it: replaced, so the new owner gets new records to prove control.
  ses.identities.set('acme.example.test', { tokens: ['earlier'], tags: { 'bettercom-installation': 'desk.example.test', 'bettercom-workspace': '9' },
    verified: true, dkimStatus: 'SUCCESS' });
  const started = await setup.start(1, 1, 'acme.example.test', forwarding);
  assert.equal(started.status, 'pending');
  assert.notDeepEqual(started.tokens, ['earlier']);
  assert.equal(ses.identities.get('acme.example.test').verified, false);
  assert.equal(await setup.sender(1, forwarding), null);

  // Removing leaves an identity alone that belongs to someone else.
  ses.identities.get('acme.example.test').tags['bettercom-installation'] = 'staging.example.test';
  await setup.remove(1, 1);
  assert.equal(ses.identities.has('acme.example.test'), true);
  assert.equal(await domains.get(1), undefined);

  // SES errors become a short message, and an identity deleted in SES fails the domain.
  const broken = openSendingDomainSetup({ domains, ses: { ...fakeSes(), createIdentity: async () => { throw Object.assign(new Error('down'), { sesStatus: 0 }); } },
    installation: 'desk.example.test', log: quiet });
  await assert.rejects(broken.start(1, 1, 'shop.example.test', verifiedForwarding('help@shop.example.test')), { status: 502 });
  ses.identities.clear();
  await setup.start(1, 1, 'acme.example.test', forwarding);
  ses.identities.clear();
  assert.equal((await setup.check(1, 1)).status, 'failed');
});

test('an unverified claim holds a domain for 72 hours, then another workspace can set it up', async () => {
  const { domains, audits } = database();
  const ses = fakeSes();
  const setup = openSendingDomainSetup({ domains, ses, installation: 'desk.example.test', log: quiet });
  const hour = 60 * minute;
  // Connecting a support address proves nothing about its domain, so a squatter can start first.
  const squatter = verifiedForwarding('help@acme.example.test');
  const owner = verifiedForwarding('support@acme.example.test');
  await setup.start(2, 2, 'acme.example.test', squatter, 0);
  await assert.rejects(setup.start(1, 1, 'acme.example.test', owner, 71 * hour), /within 72 hours/);
  assert.equal(await domains.get(1), undefined);
  // Removing and adding the domain again doesn't renew the squatter's hold.
  await setup.remove(2, 2);
  await setup.start(2, 2, 'acme.example.test', squatter, 71 * hour);
  const squatted = ses.identities.get('acme.example.test');

  // Once the claim lapses, the owner takes the domain with new records and the squatter's check fails.
  const started = await setup.start(1, 1, 'acme.example.test', owner, 72 * hour);
  assert.equal(started.workspace, 1);
  assert.notDeepEqual(started.tokens, squatted.tokens);
  assert.equal(ses.identities.get('acme.example.test').tags['bettercom-workspace'], '1');
  assert.equal(await domains.get(2), undefined);
  assert.deepEqual(audits.at(-2).slice(0, 3), [2, null, 'Removed sending domain']);
  // Now the squatter can't take it back while the owner's claim stands, or ever once it's verified.
  await assert.rejects(setup.start(2, 2, 'acme.example.test', squatter, 100 * hour), /within 72 hours/);
  ses.identities.get('acme.example.test').verified = true;
  ses.identities.get('acme.example.test').dkimStatus = 'SUCCESS';
  assert.equal((await setup.check(1, 1, 101 * hour)).status, 'verified');
  await assert.rejects(setup.start(2, 2, 'acme.example.test', squatter, 1000 * hour), /is using acme\.example\.test\. Contact PlentyChat support/);

  // A failed claim passes on at once.
  await setup.start(2, 2, 'shop.example.test', verifiedForwarding('help@shop.example.test'), 0);
  ses.identities.delete('shop.example.test');
  assert.equal((await setup.check(2, 2, minute)).status, 'failed');
  assert.equal((await setup.start(3, 3, 'shop.example.test', verifiedForwarding('help@shop.example.test'), 2 * minute)).workspace, 3);
});

test('an SES identity is deleted when saving the domain fails and when the workspace is deleted', async () => {
  const { db, domains } = database();
  const ses = fakeSes();
  const setup = openSendingDomainSetup({ domains, ses, installation: 'desk.example.test', log: quiet });
  // Saving fails after SES created the identity (here another workspace saved the domain in the meantime).
  const slowCreate = ses.createIdentity;
  ses.createIdentity = async (...args) => {
    const result = await slowCreate(...args);
    db.prepare(`INSERT INTO workspace_sending_domains(workspace_id, domain, dkim_tokens, status, created_at)
      VALUES (3, 'acme.example.test', '[]', 'verified', ?)`).run(Date.now());
    return result;
  };
  await assert.rejects(setup.start(2, 2, 'acme.example.test', verifiedForwarding('help@acme.example.test')));
  assert.equal(ses.identities.has('acme.example.test'), false);
  ses.createIdentity = slowCreate;

  await setup.start(1, 1, 'shop.example.test', verifiedForwarding('help@shop.example.test'));
  db.exec('DELETE FROM workspace_sending_domains');
  await setup.forget(1, 'shop.example.test');
  assert.equal(ses.identities.has('shop.example.test'), false);
  // An identity belonging to another workspace, or one already gone, is left alone.
  ses.identities.set('shop.example.test', { tokens: [], tags: { 'bettercom-installation': 'desk.example.test', 'bettercom-workspace': '5' } });
  await setup.forget(1, 'shop.example.test');
  assert.equal(ses.identities.has('shop.example.test'), true);
  await setup.forget(1, 'missing.example.test');
});

test('SES sending settings must be complete', () => {
  assert.equal(configureSesSending({}), null);
  assert.throws(() => configureSesSending({ SUPPORT_SES_SENDING_REGION: 'us-east-1' }), /SUPPORT_SES_SENDING_REGION/);
  assert.throws(() => configureSesSending({ SUPPORT_SES_SENDING_REGION: 'nowhere', SUPPORT_SES_SENDING_ACCESS_KEY_ID: credentials.accessKeyId,
    SUPPORT_SES_SENDING_SECRET_ACCESS_KEY: credentials.secretAccessKey }), /SUPPORT_SES_SENDING_REGION/);
  assert.deepEqual(configureSesSending({ SUPPORT_SES_SENDING_REGION: 'eu-west-1', SUPPORT_SES_SENDING_ACCESS_KEY_ID: credentials.accessKeyId,
    SUPPORT_SES_SENDING_SECRET_ACCESS_KEY: credentials.secretAccessKey }), { region: 'eu-west-1', credentials, endpoint: null });
  assert.equal(sesMessageId('abc', 'us-east-1'), '<abc@email.amazonses.com>');
  assert.equal(sesMessageId('abc', 'eu-west-1'), '<abc@eu-west-1.amazonses.com>');
});

// A stand-in for the SES v2 API. Identities live in memory; sent messages are kept.
async function sesServer(t) {
  const identities = new Map();
  const sent = [];
  const state = { refuse: null, created: 0 };
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const reply = (status, data, type) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...(type && { 'x-amzn-ErrorType': type + ':http://internal.example/' }) });
      res.end(JSON.stringify(data ?? {}));
    };
    if (!/^AWS4-HMAC-SHA256 Credential=AKIAFIXTURE000000002\/\d{8}\/us-east-1\/ses\/aws4_request, /.test(req.headers.authorization ?? ''))
      return reply(403, { message: 'unsigned' }, 'UnrecognizedClientException');
    const input = body ? JSON.parse(body) : null;
    const path = new URL(req.url, 'http://ses.local').pathname;
    const named = /^\/v2\/email\/identities\/(.+)$/.exec(path);
    if (req.method === 'POST' && path === '/v2/email/identities') {
      if (identities.has(input.EmailIdentity)) return reply(400, { message: 'exists' }, 'AlreadyExistsException');
      const tokens = [1, 2, 3].map(index => 'tok' + (++state.created) + 'x'.repeat(20) + index);
      identities.set(input.EmailIdentity, { tokens, tags: input.Tags, status: 'PENDING', verified: false });
      return reply(200, { IdentityType: 'DOMAIN', VerifiedForSendingStatus: false, DkimAttributes: { Tokens: tokens, Status: 'PENDING' } });
    }
    const identity = named && identities.get(decodeURIComponent(named[1]));
    if (named && !identity) return reply(404, { message: 'missing' }, 'NotFoundException');
    if (req.method === 'GET' && named) return reply(200, { VerifiedForSendingStatus: identity.verified, Tags: identity.tags,
      DkimAttributes: { Tokens: identity.tokens, Status: identity.status } });
    if (req.method === 'DELETE' && named) {
      identities.delete(decodeURIComponent(named[1]));
      return reply(200, {});
    }
    if (req.method === 'POST' && path === '/v2/email/outbound-emails') {
      if (state.refuse) return reply(state.refuse === 'TooManyRequestsException' ? 429 : 400, { message: 'no' }, state.refuse);
      const message = Buffer.from(input.Content.Raw.Data, 'base64').toString();
      sent.push({ from: input.FromEmailAddress, to: input.Destination.ToAddresses[0], body: message });
      return reply(200, { MessageId: 'ses-' + sent.length });
    }
    reply(404, { message: 'unknown' }, 'NotFoundException');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { endpoint: 'http://127.0.0.1:' + server.address().port, identities, sent, state };
}

test('the SES client signs its calls, sends raw mail and keeps the SES message ID', async t => {
  const ses = await sesServer(t);
  const client = openSesSending({ region: 'us-east-1', credentials, endpoint: ses.endpoint }, { origin: 'https://desk.example.test' });
  const { tokens } = await client.createIdentity('acme.example.test', [{ Key: 'bettercom-installation', Value: 'desk.example.test' }]);
  assert.equal(tokens.length, 3);
  await assert.rejects(client.createIdentity('acme.example.test', []), { sesType: 'AlreadyExistsException', sesStatus: 400 });
  assert.deepEqual(await client.getIdentity('acme.example.test'),
    { verified: false, dkimStatus: 'PENDING', tokens, tags: { 'bettercom-installation': 'desk.example.test' } });
  await assert.rejects(client.getIdentity('missing.example.test'), { sesType: 'NotFoundException' });

  const job = { address: 'customer@example.test', subject: 'Re: Refund', body: 'Refund sent.', from: 'Help@Acme.example.test',
    replyTo: 'help@acme.example.test', fromName: 'Pat from Acme', wireId: '<local@mail.example.test>' };
  assert.deepEqual(await client.deliver(job), { providerId: '<ses-1@email.amazonses.com>' });
  assert.equal(ses.sent[0].from, 'help@acme.example.test');
  assert.equal(ses.sent[0].to, 'customer@example.test');
  assert.match(ses.sent[0].body, /^From: Pat from Acme <help@acme\.example\.test>\r$/m);
  assert.match(ses.sent[0].body, /^Reply-To: help@acme\.example\.test\r$/m);
  ses.state.refuse = 'MessageRejected';
  await assert.rejects(client.deliver(job), { responseCode: 550, sesType: 'MessageRejected' });
  ses.state.refuse = 'TooManyRequestsException';
  await assert.rejects(client.deliver(job), { responseCode: 451 });
  const offline = openSesSending({ region: 'us-east-1', credentials, endpoint: 'http://127.0.0.1:9' }, { origin: 'https://desk.example.test' });
  await assert.rejects(offline.deliver(job), { responseCode: 451 });
  await client.deleteIdentity('acme.example.test');
  assert.equal(ses.identities.size, 0);
});

test('a workspace sends from its verified support address and replies still thread', { timeout: 30_000 }, async t => {
  const secret = 'fixture-forwarding-secret-not-for-production';
  const relayed = [];
  const relay = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    relayed.push({ from: req.headers['x-bettercom-mail-from'], to: req.headers['x-bettercom-mail-to'], body });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messageId: 'relay-' + relayed.length + '@send.example.test' }));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => relay.close());
  const ses = await sesServer(t);

  const origin = 'https://desk.example.test';
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_ORIGIN: origin,
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', SUPPORT_WORKSPACE_NAME: 'Acme Support',
      SUPPORT_EMAIL_FORWARDING_ADDRESS: 'inbox@mail.example.test', SUPPORT_EMAIL_FORWARDING_SECRET: secret,
      SUPPORT_EMAIL_WORKSPACE_DOMAIN: 'mail.example.test', SUPPORT_EMAIL_FROM: 'support@send.example.test',
      SUPPORT_EMAIL_RELAY: 'http://127.0.0.1:' + relay.address().port + '/send',
      SUPPORT_SES_SENDING_REGION: 'us-east-1', SUPPORT_SES_SENDING_ACCESS_KEY_ID: credentials.accessKeyId,
      SUPPORT_SES_SENDING_SECRET_ACCESS_KEY: credentials.secretAccessKey, SUPPORT_SES_SENDING_ENDPOINT: ses.endpoint },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });
  const base = await new Promise((resolve, reject) => {
    app.stderr.on('data', data => { logs += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(logs)));
  });

  const authorization = 'Basic ' + Buffer.from('owner:fixture-owner-password').toString('base64');
  async function desk(path, method = 'GET', data, expected = 200) {
    const headers = { Authorization: authorization, Origin: origin };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }
  async function deliver(destination, { to = destination, from = 'customer@example.test', subject, id, headers = [] }) {
    const response = await fetch(base + '/__bettercom/inbound-email', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'message/rfc822', 'X-Bettercom-Mail-To': destination },
      body: ['From: ' + from, 'To: ' + to, 'Subject: ' + subject, 'Message-ID: <' + id + '@example.test>', ...headers,
        '', 'Where is my order?'].join('\r\n'),
    });
    await response.text();
    assert.equal(response.status, 204);
  }
  async function until(check) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Timed out.');
  }

  const api = '/api/workspaces/1';
  const own = 'acme-support@mail.example.test';
  const support = 'help@acme.example.test';
  await desk(api + '/inbox/undo-send', 'PATCH', { seconds: 0 });
  // Before forwarding is connected there's nothing to send from.
  assert.deepEqual((await desk(api + '/email')).sendingDomain, { state: 'needs-forwarding' });
  await desk(api + '/email/sending-domain', 'POST', { domain: 'acme.example.test' }, 409);

  const pending = await desk(api + '/email/forwarding', 'POST', { address: support });
  await deliver(pending.destination, { id: 'verify', to: support, subject: pending.testSubject });
  assert.deepEqual((await desk(api + '/email')).sendingDomain, { state: 'available', domain: 'acme.example.test', address: support });
  await desk(api + '/email/sending-domain', 'POST', { domain: 'other.example.test' }, 409);
  const started = await desk(api + '/email/sending-domain', 'POST', { domain: 'acme.example.test' });
  assert.equal(started.state, 'pending');
  assert.equal(started.records.length, 3);
  assert.match(started.records[0].name, /^tok1x+1\._domainkey\.acme\.example\.test$/);
  assert.equal((await desk(api + '/email/sending-domain/check', 'POST', {})).state, 'pending');
  assert.equal((await desk(api + '/email')).sender.from, own);

  // A thread on the PlentyChat address before the domain is verified replies from the PlentyChat address.
  await deliver(own, { id: 'shipping', subject: 'Shipping question' });
  ses.identities.get('acme.example.test').status = 'SUCCESS';
  ses.identities.get('acme.example.test').verified = true;
  const verified = await desk(api + '/email/sending-domain/check', 'POST', {});
  assert.equal(verified.state, 'verified');
  assert.equal(verified.sending, support);
  assert.equal((await desk(api + '/email')).sender.from, support);

  // A customer who wrote to the support address gets the reply from it, through SES.
  await deliver(pending.destination, { id: 'refund', to: support, from: 'pat@example.test', subject: 'Refund' });
  const conversations = (await desk(api + '/inbox')).conversations;
  const refund = conversations.find(conversation => conversation.subject === 'Refund');
  const shipping = conversations.find(conversation => conversation.subject === 'Shipping question');
  await desk(api + '/inbox/' + refund.id + '/messages', 'POST', { message: 'Refund sent.', requestId: 'reply-1' }, 201);
  const first = await until(() => ses.sent[0]);
  assert.equal(first.from, support);
  assert.equal(first.to, 'pat@example.test');
  assert.match(first.body, /^From: Support Admin from Acme Support <help@acme\.example\.test>\r$/m);
  assert.match(first.body, /^Reply-To: help@acme\.example\.test\r$/m);
  assert.equal(relayed.length, 0);

  // Pat's answer quotes the Message-ID SES gave the reply, and lands in the same conversation.
  await deliver(pending.destination, { id: 'refund-2', to: support, from: 'pat@example.test', subject: 'Re: Refund',
    headers: ['In-Reply-To: <ses-1@email.amazonses.com>'] });
  assert.equal((await desk(api + '/inbox')).conversations.filter(conversation => conversation.subject.includes('Refund')).length, 1);
  assert.equal((await desk(api + '/inbox/' + refund.id)).messages.filter(message => message.sender === 'customer').length, 2);

  // The thread the customer started on the PlentyChat address keeps that sender.
  await desk(api + '/inbox/' + shipping.id + '/messages', 'POST', { message: 'It ships today.', requestId: 'reply-2' }, 201);
  const second = await until(() => relayed[0]);
  assert.equal(second.from, own);
  assert.equal(ses.sent.length, 1);

  // When SES refuses the message for good, it still reaches the customer from the PlentyChat address.
  ses.state.refuse = 'MessageRejected';
  await desk(api + '/inbox/' + refund.id + '/messages', 'POST', { message: 'Any questions?', requestId: 'reply-3' }, 201);
  const fallback = await until(() => relayed[1]);
  assert.equal(fallback.from, own);
  assert.match(fallback.body, /^Reply-To: help@acme\.example\.test\r$/m);
  await until(() => logs.includes('Amazon SES refused mail from acme.example.test'));
  // Another refusal within the hour still falls back, without another warning.
  await desk(api + '/inbox/' + refund.id + '/messages', 'POST', { message: 'Following up.', requestId: 'reply-3b' }, 201);
  await until(() => relayed[2]);
  assert.equal(logs.split('Amazon SES refused mail').length, 2);
  ses.state.refuse = null;

  // Removing the domain deletes the SES identity and goes back to the PlentyChat address.
  assert.equal((await desk(api + '/email/sending-domain', 'DELETE', {})).state, 'available');
  assert.equal(ses.identities.has('acme.example.test'), false);
  await desk(api + '/inbox/' + refund.id + '/messages', 'POST', { message: 'Closing this.', requestId: 'reply-4' }, 201);
  const last = await until(() => relayed[3]);
  assert.equal(last.from, own);
  assert.equal(ses.sent.length, 1);
});

test('a database at schema 191 gets every change since', () => {
  const { db } = database();
  const { user_version: latest } = db.prepare('PRAGMA user_version').get();
  db.exec(`DROP TABLE workspace_mail_days; ALTER TABLE users DROP COLUMN email_verified; DROP TABLE reply_suggestions;
    DROP TABLE pro_licenses; DROP TABLE pro_engine; DROP TABLE self_hosted_licenses; PRAGMA user_version = 191`);
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
  db.prepare('SELECT email_verified FROM users').all();
  db.prepare('SELECT kind FROM workspace_mail_days').all();
  db.prepare('SELECT license FROM self_hosted_licenses').all();
  db.prepare('SELECT due_at FROM reply_suggestions').all();
});
