import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { configureEmail } from '../email.mjs';

const settings = relay => ({ SUPPORT_EMAIL_RELAY: relay, SUPPORT_EMAIL_FROM: 'support@mail.example.test' });
const job = {
  address: 'customer@example.test', subject: 'Re: Order 42', body: 'Your order shipped.', workspaceName: 'Acme',
  wireId: '<reply-1@support.example.test>', references: ['<first@example.test>', '<customer@example.test>'],
  replyTo: 'help@acme.example.test',
};

async function relayServer(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const [status, payload] = respond(requests.length);
    res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}/send`, requests };
}

test('the email relay sends the whole message so threading headers survive', async t => {
  const relay = await relayServer(t, () => [200, { messageId: 'cf-123@mail.example.test' }]);
  const delivery = configureEmail(settings(relay.url), false, 'https://desk.example.test');
  assert.equal(delivery.emailMode, 'smtp');
  assert.equal(delivery.from, 'support@mail.example.test');

  const receipt = await delivery.deliver(job);
  assert.deepEqual(receipt, { providerId: '<cf-123@mail.example.test>' });
  const [sent] = relay.requests;
  assert.equal(sent.method, 'POST');
  assert.equal(sent.headers['x-bettercom-mail-from'], 'support@mail.example.test');
  assert.equal(sent.headers['x-bettercom-mail-to'], 'customer@example.test');
  assert.match(sent.body, /^Message-ID: <reply-1@support\.example\.test>\r$/m);
  assert.match(sent.body, /^In-Reply-To: <customer@example\.test>\r$/m);
  assert.match(sent.body, /^References: <first@example\.test> <customer@example\.test>\r$/m);
  assert.match(sent.body, /^From: Acme <support@mail\.example\.test>\r$/m);
  assert.match(sent.body, /^Reply-To: help@acme\.example\.test\r$/m);
  assert.match(sent.body, /Your order shipped\./);
});

test('relay failures are retried only when Cloudflare says to try later', async t => {
  const answers = [[502, { code: 'E_RATE_LIMIT_EXCEEDED' }], [502, { code: 'E_RECIPIENT_SUPPRESSED' }], [502, {}], [400, { code: null }]];
  const relay = await relayServer(t, count => answers[count - 1]);
  const delivery = configureEmail(settings(relay.url), false, 'https://desk.example.test');
  for (const expected of [451, 550, 451, 550])
    await assert.rejects(delivery.deliver(job), error => error.responseCode === expected);

  const offline = configureEmail(settings('http://127.0.0.1:9/send'), false, 'https://desk.example.test');
  await assert.rejects(offline.deliver(job), error => error.responseCode === 451);
});

test('the email relay needs a sender and a public HTTPS origin', () => {
  assert.throws(() => configureEmail({ SUPPORT_EMAIL_RELAY: 'http://relay.internal/send' }, false, 'https://desk.example.test'), /SUPPORT_EMAIL_FROM/);
  assert.throws(() => configureEmail(settings('not a url'), false, 'https://desk.example.test'), /SUPPORT_EMAIL_RELAY/);
  assert.throws(() => configureEmail(settings('http://relay.internal/send'), false, 'http://localhost:3000'), /HTTPS/);
  assert.equal(configureEmail({ SUPPORT_EMAIL_FROM: 'support@mail.example.test' }, false, 'https://desk.example.test').emailMode, 'unavailable');
});

test('mail queued with an earlier service sender goes out from the current one', async t => {
  const relay = await relayServer(t, () => [200, { messageId: 'cf-9@mail.example.test' }]);
  const moved = { ...settings(relay.url), SUPPORT_EMAIL_FROM_EARLIER: 'Support@old.example.test, support@mail.example.test' };
  const delivery = configureEmail(moved, false, 'https://desk.example.test');
  assert.deepEqual(delivery.earlierFrom, ['support@old.example.test']);

  await delivery.deliver({ ...job, from: 'support@old.example.test', replyTo: 'SUPPORT@old.example.test' });
  const [sent] = relay.requests;
  assert.equal(sent.headers['x-bettercom-mail-from'], 'support@mail.example.test');
  assert.match(sent.body, /^From: Acme <support@mail\.example\.test>\r$/m);
  assert.match(sent.body, /^Reply-To: support@mail\.example\.test\r$/m);

  // Without the setting the earlier sender is refused for good and nothing reaches the relay.
  const unmoved = configureEmail(settings(relay.url), false, 'https://desk.example.test');
  assert.deepEqual(unmoved.earlierFrom, []);
  await assert.rejects(unmoved.deliver({ ...job, from: 'support@old.example.test' }), error => error.responseCode === 550);
  assert.equal(relay.requests.length, 1);

  assert.throws(() => configureEmail({ ...settings(relay.url), SUPPORT_EMAIL_FROM_EARLIER: 'support at old' }, false,
    'https://desk.example.test'), /SUPPORT_EMAIL_FROM_EARLIER/);
});
