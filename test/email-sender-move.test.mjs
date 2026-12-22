import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const secret = 'fixture-forwarding-secret-not-for-production';
const origin = 'https://desk.example.test';
const authorization = 'Basic ' + Buffer.from('owner:fixture-owner-password').toString('base64');

async function until(check) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Timed out.');
}

// One run of the server on the database file, sending through the relay as the given service sender.
async function startServer(t, database, relay, settings) {
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_ORIGIN: origin,
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', SUPPORT_WORKSPACE_NAME: 'Acme Support',
      SUPPORT_EMAIL_FORWARDING_ADDRESS: 'inbox@mail.example.test', SUPPORT_EMAIL_FORWARDING_SECRET: secret,
      SUPPORT_EMAIL_WORKSPACE_DOMAIN: 'mail.example.test', SUPPORT_EMAIL_RELAY: relay, ...settings },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const stop = async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    const stopped = once(app, 'exit');
    app.kill();
    await stopped;
  };
  t.after(stop);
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
  async function desk(path, method = 'GET', data, expected = 200) {
    const headers = { Authorization: authorization, Origin: origin };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }
  async function deliver(destination, id) {
    const response = await fetch(base + '/__bettercom/inbound-email', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'message/rfc822', 'X-Bettercom-Mail-To': destination },
      body: ['From: customer@example.test', 'To: ' + destination, 'Subject: Shipping question', 'Message-ID: <' + id + '@example.test>',
        '', 'Where is my order?'].join('\r\n'),
    });
    await response.text();
    return response.status;
  }
  return { desk, deliver, stop };
}

test('a reply queued before the service sender moved goes out after the move', { timeout: 30_000 }, async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sender-move-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const database = join(folder, 'support.sqlite');

  // The relay asks the first send to try again later, so the reply is still queued when the server stops.
  const sent = [];
  const relayServer = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    sent.push({ from: req.headers['x-bettercom-mail-from'], to: req.headers['x-bettercom-mail-to'], body });
    if (sent.length === 1) res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'E_RATE_LIMIT_EXCEEDED' }));
    else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messageId: 'relay-' + sent.length + '@send.example.test' }));
  });
  relayServer.listen(0, '127.0.0.1');
  await once(relayServer, 'listening');
  t.after(() => relayServer.close());
  const relay = 'http://127.0.0.1:' + relayServer.address().port + '/send';

  const own = 'acme-support@mail.example.test';
  const api = '/api/workspaces/1';
  const before = await startServer(t, database, relay, { SUPPORT_EMAIL_FROM: 'support@old.example.test' });
  await before.desk(api + '/inbox/undo-send', 'PATCH', { seconds: 0 });
  assert.equal(await before.deliver(own, 'first'), 204);
  const [thread] = (await before.desk(api + '/inbox')).conversations;
  await before.desk(api + '/inbox/' + thread.id + '/messages', 'POST', { message: 'It ships today.', requestId: 'reply-1' }, 201);
  assert.equal((await until(() => sent[0])).from, own);
  await before.stop();

  // The queued reply kept the sender it was written with. Make it due now rather than in 30 seconds.
  const file = new DatabaseSync(database);
  assert.deepEqual(file.prepare('SELECT state, delivery_from AS sender FROM email_items WHERE state IS NOT NULL').all()
    .map(row => ({ ...row })), [{ state: 'queued', sender: 'support@old.example.test' }]);
  file.prepare("UPDATE email_items SET due_at = 0 WHERE state = 'queued'").run();
  file.close();

  const after = await startServer(t, database, relay,
    { SUPPORT_EMAIL_FROM: 'support@new.example.test', SUPPORT_EMAIL_FROM_EARLIER: 'support@old.example.test' });
  const retried = await until(() => sent[1]);
  assert.equal(retried.from, own);
  assert.equal(retried.to, 'customer@example.test');
  assert.match(retried.body, /^From: Support Admin from Acme Support <acme-support@mail\.example\.test>\r$/m);
  assert.match(retried.body, /^Reply-To: acme-support@mail\.example\.test\r$/m);
  await until(async () => (await after.desk(api + '/inbox/' + thread.id)).messages
    .find(message => message.sender === 'agent')?.emailState === 'sent');

  // Account emails, which have no workspace address, go out from the new sender.
  await after.desk(api + '/invitations', 'POST', { email: 'pat@example.test', name: 'Pat' }, 201);
  const invitation = await until(() => sent.find(message => message.to === 'pat@example.test'));
  assert.equal(invitation.from, 'support@new.example.test');
});
