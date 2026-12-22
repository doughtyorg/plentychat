import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

test('an owner verifies workspace forwarding with a routed test and can revoke the destination', { timeout: 15_000 }, async t => {
  const secret = 'fixture-forwarding-secret-not-for-production';
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password',
      SUPPORT_EMAIL_FORWARDING_ADDRESS: 'inbox@mail.example.test', SUPPORT_EMAIL_FORWARDING_SECRET: secret },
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
    const headers = { Authorization: authorization, Origin: base };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }

  const api = '/api/workspaces/1/email';
  const support = 'support@example.test';
  const other = await desk('/api/workspaces', 'POST', { name: 'Different workspace' }, 201);
  assert.deepEqual((await desk(api)).forwarding, { state: 'available' });
  await desk(api + '/forwarding', 'POST', { address: 'inbox@mail.example.test' }, 400);
  const pending = await desk(api + '/forwarding', 'POST', { address: support });
  const alternate = await desk('/api/workspaces/' + other.id + '/email/forwarding', 'POST', { address: support });
  assert.equal(pending.state, 'pending');
  assert.notEqual(pending.destination, alternate.destination);
  assert.deepEqual(await desk(api + '/forwarding', 'POST', { address: support }), pending);
  // Fixing a typo while waiting for the test keeps the forwarding address and test subject.
  const typo = await desk(api + '/forwarding', 'POST', { address: 'suport@example.test' });
  assert.equal(typo.address, 'suport@example.test');
  assert.equal(typo.destination, pending.destination);
  assert.equal(typo.testSubject, pending.testSubject);
  assert.deepEqual(await desk(api + '/forwarding', 'POST', { address: support }), pending);
  assert.deepEqual((await desk(api + '/channel-settings')).addresses, []);

  async function deliver({ to = support, subject = pending.testSubject, from = 'customer@example.test',
    credential = secret, destination = pending.destination, id = 'test', headers = [], text = 'This is a synthetic email.' } = {}) {
    const response = await fetch(base + '/__bettercom/inbound-email', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + credential, 'Content-Type': 'message/rfc822', 'X-Bettercom-Mail-To': destination },
      body: ['From: ' + from, 'To: ' + to, 'Subject: ' + subject, 'Message-ID: <' + id + '@example.test>', ...headers,
        '', text].join('\r\n'),
    });
    await response.text();
    return response.status;
  }

  assert.equal(await deliver({ credential: 'incorrect' }), 404);
  assert.equal(await deliver({ to: pending.destination }), 204);
  assert.equal((await desk(api)).forwarding.state, 'pending');
  assert.equal(await deliver({ to: pending.destination, from: 'forwarding-noreply@google.com',
    subject: 'Gmail Forwarding Confirmation - Receive Mail (#123456789)' }), 204);
  assert.equal((await desk(api)).forwarding.gmailCode, '123456789');
  assert.equal(await deliver({ to: pending.destination, from: 'noreply@provider.example.test', subject: 'Confirm your forwarding address',
    id: 'provider-confirmation', headers: ['Auto-Submitted: auto-generated'],
    text: 'Your code is 482913.\r\nOr open https://provider.example.test/confirm?id=7 to finish.' }), 204);
  const confirmation = (await desk(api)).forwarding.providerMessage;
  assert.equal(confirmation.from, 'noreply@provider.example.test');
  assert.equal(confirmation.subject, 'Confirm your forwarding address');
  assert.match(confirmation.text, /482913[\s\S]*https:\/\/provider\.example\.test\/confirm\?id=7/);
  // A test subject copied before the rename from Bettercom still verifies.
  assert.match(pending.testSubject, /^PlentyChat forwarding test \S+$/);
  assert.equal(await deliver({ subject: pending.testSubject.replace('PlentyChat', 'Bettercom') }), 204);
  const verified = await desk(api);
  assert.equal(verified.state, 'connected');
  assert.equal(verified.address, support);
  assert.equal(verified.forwarding.gmailCode, undefined);
  assert.equal(verified.forwarding.testSubject, undefined);
  assert.equal(verified.forwarding.providerMessage, undefined);
  await desk(api + '/forwarding', 'POST', { address: 'suport@example.test' }, 409);
  assert.equal((await desk('/api/workspaces/' + other.id + '/email')).forwarding.state, 'pending');

  for (let attempt = 0; attempt < 2; attempt++)
    assert.equal(await deliver({ id: 'customer-mail', subject: 'Shipping question' }), 204);
  const inbox = await desk('/api/workspaces/1/inbox');
  const [thread] = inbox.conversations;
  assert.equal(inbox.conversations.length, 1);
  assert.equal(thread.subject, 'Shipping question');
  assert.equal((await desk('/api/workspaces/1/inbox/' + thread.id)).emailRecipient, 'customer@example.test');
  assert.deepEqual((await desk('/api/workspaces/' + other.id + '/inbox')).conversations, []);

  // A Google Group support address rewrites strict-DMARC senders to the group and keeps them in Reply-To.
  assert.equal(await deliver({ id: 'group-mail', subject: 'Refund please', from: '\'Pat Lee\' via Support <' + support + '>',
    headers: ['Reply-To: pat@strict.example.test'] }), 204);
  assert.equal(await deliver({ id: 'own-mail', subject: 'Sent by us', from: 'Support <' + support + '>',
    headers: ['Reply-To: pat@strict.example.test'] }), 204);
  const grouped = (await desk('/api/workspaces/1/inbox')).conversations;
  assert.deepEqual(grouped.map(conversation => conversation.subject).sort(), ['Refund please', 'Shipping question']);
  const refund = grouped.find(conversation => conversation.subject === 'Refund please');
  assert.equal((await desk('/api/workspaces/1/inbox/' + refund.id)).emailRecipient, 'pat@strict.example.test');

  await desk(api + '/forwarding', 'DELETE', { destination: alternate.destination }, 409);
  await desk(api + '/forwarding', 'DELETE', { destination: pending.destination });
  assert.equal(await deliver(), 404);
  assert.equal((await desk(api)).forwarding.state, 'available');
});

test('an installation on the previous schema gains the forwarding table when it upgrades', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrate } = await import('../schema.mjs');
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Support' });
  const latest = db.prepare('PRAGMA user_version').get().user_version;
  const before143 = 'DROP TABLE help_custom_domains; DROP TABLE workspace_email_names; ALTER TABLE workspaces DROP COLUMN named;';
  db.exec(before143 + 'DROP TABLE workspace_email_forwarding; DROP TABLE workspace_setup; DROP TABLE workspace_messenger_sites; PRAGMA user_version = 139');
  migrate(db, { username: 'owner', workspaceName: 'Support' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace_email_forwarding'").get());
  const columns = () => db.prepare('PRAGMA table_info(workspace_email_forwarding)').all().map(column => column.name);
  assert.ok(columns().includes('provider_message_at'));

  // A database already on version 141 gains the provider message columns and keeps its forwarding rows.
  db.exec(before143 + `ALTER TABLE workspace_email_forwarding DROP COLUMN provider_message;
    ALTER TABLE workspace_email_forwarding DROP COLUMN provider_message_at; PRAGMA user_version = 141`);
  db.prepare("INSERT INTO workspace_email_forwarding(workspace_id, address, token, test_code) VALUES (1, 'help@example.test', ?, 'abc')")
    .run('a'.repeat(36));
  migrate(db, { username: 'owner', workspaceName: 'Support' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
  assert.ok(columns().includes('provider_message') && columns().includes('provider_message_at'));
  assert.equal(db.prepare('SELECT address FROM workspace_email_forwarding').get().address, 'help@example.test');
  db.close();
});
