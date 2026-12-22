import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { supportMailOptions } from '../email.mjs';
import { configureEmailForwarding } from '../email-forwarding.mjs';
import { openSqliteDatabase } from '../db.mjs';
import { migrate } from '../schema.mjs';
import { openWorkspaceNames } from '../workspace-names.mjs';
import { openWorkspaceSetup } from '../workspace-setup.mjs';
import { configureWorkspaceSenders } from '../workspace-senders.mjs';

const secret = 'fixture-forwarding-secret-not-for-production';

function namesFixture() {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  const audits = [];
  const database = openSqliteDatabase(db);
  const add = db.prepare('INSERT INTO workspaces (id, name, slug, environment, named) VALUES (?, ?, ?, ?, ?)');
  return { db, database, audits, add, names: openWorkspaceNames(database, database.transaction, async (...entry) => { audits.push(entry); }) };
}

test('renaming a workspace moves its email name and keeps the earlier ones for replies', async () => {
  const { db, audits, add, names } = namesFixture();
  add.run(2, 'Sandbox', 'sandbox', 'developer', 1);
  add.run(3, 'Pat’s workspace', 'pat-s-workspace', 'live', 0);
  add.run(4, 'Postmaster', 'postmaster', 'live', 1);
  assert.equal(await names.emailName(1), 'acme');
  assert.equal(await names.emailName(2), null);
  assert.equal(await names.emailName(4), 'postmaster-2');
  assert.equal(await names.emailName(3), 'pat-s-workspace');
  assert.equal(await names.named(3), false);
  assert.equal((await openWorkspaceSetup(db).status(3, { named: await names.named(3) })).steps[0].done, false);

  await names.rename(1, 1, '  Acme Inc  ');
  assert.equal(db.prepare('SELECT name FROM workspaces WHERE id = 1').get().name, 'Acme Inc');
  assert.equal(db.prepare('SELECT name FROM kb_centers WHERE workspace_id = 1').get().name, 'Acme Inc Help Center');
  assert.equal(await names.emailName(1), 'acme-inc');
  assert.deepEqual(await names.earlierEmailNames(1), ['acme']);
  assert.equal(await names.workspaceFor('acme'), 1);
  assert.equal(await names.workspaceFor('acme-inc'), 1);
  assert.deepEqual(audits.at(-1), [1, 1, 'Renamed workspace', 'Acme Inc', 'Previously Acme']);

  // Another company called Acme can't take a name the first one still receives replies at.
  await names.rename(3, 1, 'Acme');
  assert.equal(await names.named(3), true);
  assert.equal(await names.emailName(3), 'acme-2');
  assert.deepEqual(await names.earlierEmailNames(3), ['pat-s-workspace']);
  assert.equal((await openWorkspaceSetup(db).status(3, { named: await names.named(3) })).steps[0].done, true);

  // Going back to an earlier name reuses it.
  await names.rename(1, 1, 'ACME');
  assert.equal(await names.emailName(1), 'acme');
  assert.deepEqual(await names.earlierEmailNames(1), ['acme-inc']);
  await names.rename(1, 1, 'Acme');
  assert.equal(audits.length, 4);
  assert.equal(await names.emailName(1), 'acme');

  for (const bad of ['', '   ', 'x'.repeat(71), 'Line\nbreak', undefined])
    await assert.rejects(() => names.rename(1, 1, bad), error => error.status === 400);
  assert.equal(await names.emailName(2), null);
  await names.rename(2, 1, 'Sandbox Two');
  assert.equal(await names.emailName(2), null);

  // Deleting a workspace removes every table row with a workspace_id; its email names must survive that.
  assert.ok(!db.prepare("SELECT 1 FROM pragma_table_info('workspace_email_names') WHERE name = 'workspace_id'").get());
  db.exec('PRAGMA foreign_keys = OFF; DELETE FROM workspaces WHERE id = 3; PRAGMA foreign_keys = ON');
  assert.equal(await names.workspaceFor('acme-2'), null);
  add.run(5, 'Acme', 'acme-5', 'live', 1);
  assert.equal(await names.emailName(5), 'acme-3');
});

test('workspace addresses use the email names on the forwarding domain', async () => {
  const forwarding = configureEmailForwarding('inbox@mail.example.test', secret);
  const owners = new Map([['acme', 1], ['acme-inc', 1]]);
  const senders = configureWorkspaceSenders('Mail.Example.Test', forwarding, {
    emailName: async id => id === 1 ? 'acme-inc' : null, earlierEmailNames: async id => id === 1 ? ['acme'] : [],
    workspaceFor: async name => owners.get(name) ?? null,
  });
  assert.equal(await senders.address(1), 'acme-inc@mail.example.test');
  assert.equal(await senders.address(2), null);
  assert.deepEqual(await senders.earlierAddresses(1), ['acme@mail.example.test']);
  assert.equal(await senders.workspaceFor('acme@mail.example.test'), 1);
  assert.equal(await senders.workspaceFor('acme-inc@mail.example.test'), 1);
  for (const other of ['acme@example.test', 'missing@mail.example.test', 'ac me@mail.example.test', '@mail.example.test', undefined])
    assert.equal(await senders.workspaceFor(other), null, other);
  assert.equal(configureWorkspaceSenders('', forwarding), null);
  assert.throws(() => configureWorkspaceSenders('other.example.test', forwarding), /must match/);
  assert.throws(() => configureWorkspaceSenders('mail.example.test', null), /must match/);
});

test('an installation on schema 142 keeps the addresses its workspaces already send from', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  const latest = db.prepare('PRAGMA user_version').get().user_version;
  db.exec(`DROP TABLE help_custom_domains; DROP TABLE workspace_email_names; ALTER TABLE workspaces DROP COLUMN named; PRAGMA user_version = 142;
    INSERT INTO workspaces (id, name, slug, environment) VALUES (2, 'Pat’s workspace', 'pat-s-workspace', 'live'),
      (3, 'Postmaster', 'postmaster', 'live'), (4, 'Sandbox', 'sandbox', 'developer')`);
  migrate(db, { username: 'owner', workspaceName: 'Acme' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
  assert.deepEqual(db.prepare('SELECT name, workspace, current FROM workspace_email_names ORDER BY workspace').all().map(row => ({ ...row })),
    [{ name: 'acme', workspace: 1, current: 1 }, { name: 'pat-s-workspace', workspace: 2, current: 1 },
      { name: 'postmaster.3', workspace: 3, current: 1 }]);
  assert.deepEqual(db.prepare('SELECT id, named FROM workspaces ORDER BY id').all().map(row => ({ ...row })),
    [{ id: 1, named: 1 }, { id: 2, named: 0 }, { id: 3, named: 1 }, { id: 4, named: 1 }]);
});

test('the sender check accepts workspace addresses on the configured domain only', () => {
  const job = { address: 'customer@example.test', subject: 'Hello', body: 'Hi', workspaceName: 'Acme' };
  const options = { from: 'support@send.example.test', workspaceDomain: 'mail.example.test' };
  assert.equal(supportMailOptions({ ...job, from: 'acme@mail.example.test' }, options).from.address, 'acme@mail.example.test');
  assert.throws(() => supportMailOptions({ ...job, from: 'acme@other.example.test' }, options), /no longer approved/);
  assert.throws(() => supportMailOptions({ ...job, from: 'acme@mail.example.test' }, { from: options.from }), /no longer approved/);
});

// A server with email forwarding and workspace addresses on mail.example.test, and an HTTP relay that records what it
// sends. It starts with no support mailbox connected.
async function launch(t) {
  const sent = [];
  const relay = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    sent.push({ from: req.headers['x-bettercom-mail-from'], to: req.headers['x-bettercom-mail-to'], body });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messageId: 'relay-' + sent.length + '@send.example.test' }));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => relay.close());

  const origin = 'https://desk.example.test';
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_ORIGIN: origin,
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', SUPPORT_WORKSPACE_NAME: 'Acme Support',
      SUPPORT_EMAIL_FORWARDING_ADDRESS: 'inbox@mail.example.test', SUPPORT_EMAIL_FORWARDING_SECRET: secret,
      SUPPORT_EMAIL_WORKSPACE_DOMAIN: 'mail.example.test', SUPPORT_EMAIL_FROM: 'support@send.example.test',
      SUPPORT_EMAIL_RELAY: 'http://127.0.0.1:' + relay.address().port + '/send' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });
  const base = await new Promise((resolve, reject) => {
    let stderr = '';
    app.stderr.on('data', data => { stderr += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(stderr)));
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
  async function deliver(destination, { to = destination, from = 'customer@example.test', subject = 'Shipping question', id, headers = [] }) {
    const response = await fetch(base + '/__bettercom/inbound-email', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'message/rfc822', 'X-Bettercom-Mail-To': destination },
      body: ['From: ' + from, 'To: ' + to, 'Subject: ' + subject, 'Message-ID: <' + id + '@example.test>', ...headers,
        '', 'Where is my order?'].join('\r\n'),
    });
    await response.text();
    return response.status;
  }
  async function until(check) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Timed out.');
  }

  return { base, sent, desk, deliver, until };
}

test('workspace email goes out from the workspace address and replies to it come back', { timeout: 20_000 }, async t => {
  const { sent, desk, deliver, until } = await launch(t);
  const own = 'acme-support@mail.example.test';
  const api = '/api/workspaces/1';
  assert.equal((await desk(api + '/email')).sender.from, own);
  await desk(api + '/inbox/undo-send', 'PATCH', { seconds: 0 });

  // Mail to the workspace address starts a conversation; mail that only forwards to it is ignored.
  assert.equal(await deliver(own, { id: 'forwarded', to: 'someone@example.test', subject: 'Forwarded elsewhere' }), 204);
  assert.equal(await deliver(own, { id: 'first' }), 204);
  assert.equal(await deliver('nobody@mail.example.test', { id: 'unknown' }), 404);
  const [thread] = (await desk(api + '/inbox')).conversations;
  assert.equal((await desk(api + '/inbox')).conversations.length, 1);
  assert.equal(thread.subject, 'Shipping question');

  await desk(api + '/inbox/' + thread.id + '/messages', 'POST', { message: 'It ships today.', requestId: 'reply-1' }, 201);
  const reply = await until(() => sent[0]);
  assert.equal(reply.from, own);
  assert.equal(reply.to, 'customer@example.test');
  assert.match(reply.body, /^From: Support Admin from Acme Support <acme-support@mail\.example\.test>\r$/m);
  assert.match(reply.body, /^Reply-To: acme-support@mail\.example\.test\r$/m);

  // The customer's answer threads back into the same conversation.
  const sentId = /^Message-ID: (<[^>]+>)\r$/m.exec(reply.body)[1];
  assert.equal(await deliver(own, { id: 'second', subject: 'Re: Shipping question', headers: ['In-Reply-To: ' + sentId] }), 204);
  const conversations = (await desk(api + '/inbox')).conversations;
  assert.equal(conversations.length, 1);
  const messages = (await desk(api + '/inbox/' + thread.id)).messages.filter(message => message.sender === 'customer');
  assert.equal(messages.length, 2);

  // A connected support address keeps the workspace sender and takes over Reply-To for new threads.
  const pending = await desk(api + '/email/forwarding', 'POST', { address: 'help@acme.example.test' });
  assert.equal(await deliver(pending.destination, { id: 'verify', to: 'help@acme.example.test', subject: pending.testSubject }), 204);
  assert.equal((await desk(api + '/email')).state, 'connected');
  assert.equal(await deliver(pending.destination, { id: 'via-support', to: 'help@acme.example.test', from: 'pat@example.test',
    subject: 'Refund' }), 204);
  const refund = (await desk(api + '/inbox')).conversations.find(conversation => conversation.subject === 'Refund');
  await desk(api + '/inbox/' + refund.id + '/messages', 'POST', { message: 'Refund sent.', requestId: 'reply-2' }, 201);
  const second = await until(() => sent.find(message => message.to === 'pat@example.test'));
  assert.equal(second.from, own);
  assert.match(second.body, /^Reply-To: help@acme\.example\.test\r$/m);

  // Renaming the workspace moves its address; replies to the earlier one still arrive.
  assert.equal((await desk(api + '/setup')).workspace.name, 'Acme Support');
  const renamed = await desk(api + '/name', 'PATCH', { name: 'Acme' });
  assert.deepEqual(renamed, { name: 'Acme', named: true, emailAddress: 'acme@mail.example.test', earlierAddresses: [own] });
  assert.equal((await desk(api + '/email')).sender.from, 'acme@mail.example.test');
  const setup = await desk(api + '/setup');
  assert.equal(setup.workspace.emailAddress, 'acme@mail.example.test');
  assert.equal(setup.steps.find(step => step.id === 'company-name').done, true);
  assert.equal(await deliver(own, { id: 'third', subject: 'Re: Shipping question', headers: ['In-Reply-To: ' + sentId] }), 204);
  assert.equal((await desk(api + '/inbox/' + thread.id)).messages.filter(message => message.sender === 'customer').length, 3);
  await desk(api + '/inbox/' + thread.id + '/messages', 'POST', { message: 'On its way.', requestId: 'reply-3' }, 201);
  const third = await until(() => sent[2]);
  assert.equal(third.from, 'acme@mail.example.test');
  assert.match(third.body, /^From: Support Admin from Acme <acme@mail\.example\.test>\r$/m);
  await desk(api + '/name', 'PATCH', { name: '' }, 400);
});

// A new email conversation and a side email from a Messenger chat take the connected support address as their mailbox,
// else the workspace's own address. Without a connected mailbox both use the workspace address.
test('without a connected mailbox, new email conversations and side emails use the workspace address', { timeout: 20_000 }, async t => {
  const { base, sent, desk, until } = await launch(t);
  const own = 'acme-support@mail.example.test';
  const api = '/api/workspaces/1';
  const email = await desk(api + '/email');
  assert.equal(email.address, null);
  assert.equal(email.sender.from, own);
  await desk(api + '/inbox/undo-send', 'PATCH', { seconds: 0 });

  const started = await desk(api + '/inbox', 'POST', { channel: 'email', address: 'pat@example.test', name: 'Pat',
    subject: 'Your order', message: 'Your order shipped today.', requestId: 'new-email' }, 201);
  assert.equal(started.emailRecipient, 'pat@example.test');
  assert.equal(started.emailMailbox, own);
  const first = await until(() => sent.find(message => message.to === 'pat@example.test'));
  assert.equal(first.from, own);
  assert.match(first.body, /^Reply-To: acme-support@mail\.example\.test\r$/m);

  // A Messenger chat has no email thread of its own, so its side email takes the workspace's mailbox.
  const chat = await fetch(base + '/api/widget/start', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Riley', email: 'riley@example.test', message: 'Is the replacement in stock?' }) });
  const opened = await chat.json();
  assert.equal(chat.status, 201, JSON.stringify(opened));
  const { thread } = opened;
  const sideEmail = { subject: 'Stock check', message: 'Is the replacement in stock?', requestId: 'side-email' };
  // The workspace address is the customer thread's own address, so it can't be the collaborator.
  await desk(api + '/inbox/' + thread.id + '/email-side', 'POST', { ...sideEmail, address: own }, 400);
  const side = await desk(api + '/inbox/' + thread.id + '/email-side', 'POST', { ...sideEmail, address: 'supplier@example.test' }, 201);
  assert.equal(side.parentThread.id, thread.id);
  assert.equal(side.emailMailbox, own);
  const second = await until(() => sent.find(message => message.to === 'supplier@example.test'));
  assert.equal(second.from, own);
  assert.match(second.body, /^Reply-To: acme-support@mail\.example\.test\r$/m);
});

test('a new workspace asked for its email name by two requests at once gets one name', async () => {
  const { add, names, db } = namesFixture();
  add.run(5, 'Brand New', 'brand-new', 'live', 1);
  const [first, second] = await Promise.all([names.emailName(5), names.emailName(5)]);
  assert.equal(first, 'brand-new');
  assert.equal(second, 'brand-new');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM workspace_email_names WHERE workspace = 5').get().count, 1);
});
