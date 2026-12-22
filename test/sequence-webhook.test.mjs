import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { configureWebhookDelivery } from '../webhook-delivery.mjs';

test('SER-014 sends explicitly mapped contact fields and reports failure after three retries', async t => {
  const requests = [];
  const receiver = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, contentType: req.headers['content-type'], key: req.headers['idempotency-key'],
      body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(req.url === '/success' ? 201 : 503).end();
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => new Promise(resolve => receiver.close(resolve)));
  const endpoint = `http://127.0.0.1:${receiver.address().port}/event`;
  const store = await openStore(':memory:', { username: 'owner' }, false, {}, configureWebhookDelivery(null, true));
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = await store.contacts.createContact(1, { name: 'Synthetic Person', email: 'unmapped@example.test', externalId: 'partner-synthetic' });
  const step = { kind: 'webhook', title: 'Send milestone to a local test receiver', endpoint,
    fields: [{ key: 'customer', field: 'name' }, { key: 'source_id', field: 'user_id' }] };
  const input = { name: 'Milestone webhook', trigger: { kind: 'event', target: 'milestone' }, steps: [step] };
  await assert.rejects(() => store.sequences.save(workspace, 1, undefined, { ...input, steps: [{ ...step,
    endpoint: 'https://not-approved.example.test/event' }] }), { status: 400 });
  const invite = await store.accounts.invite(1, 'member@example.com', 'Member');
  const { id: member } = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  await assert.rejects(async () => store.sequences.save(await store.accounts.workspaceFor(1, member), member, undefined, input), { status: 403 });
  const draft = (await store.sequences.save(workspace, 1, undefined, input)).sequence;
  const now = Date.now();
  await store.sequences.setState(workspace, 1, draft.id, { state: 'live', revision: draft.revision }, now);
  await store.events.record(1, contact, 'server', { name: 'milestone', occurredAt: Math.floor(now / 1000), metadata: '{}' });
  await store.sequences.tick(now);
  const status = () => store.sequences.read(workspace, 1, draft.id);
  assert.equal(((await status()).webhookResults)[0].state, 'queued');
  for (const [index, offset] of [0, 1_000, 4_000, 11_000].entries()) {
    await store.sequenceWebhooks.process(now + offset);
    assert.equal(((await status()).webhookResults)[0].attempts, index + 1);
    assert.equal(((await status()).webhookResults)[0].status, 503);
    assert.equal(((await status()).webhookResults)[0].state, index === 3 ? 'failed' : 'queued');
  }
  await store.sequences.tick(now + 11_001);
  assert.equal(((await status()).activity)[0].exitReason, 'webhook_failed');
  assert.equal((await status()).sequence.running, 0);
  assert.equal((await status()).sequence.failed, 1);
  assert.equal(requests.length, 4);
  assert.equal(new Set(requests.map(request => request.key)).size, 1);
  assert.ok(requests[0].key);
  for (const delivery of requests) {
    assert.equal(delivery.method, 'POST');
    assert.equal(delivery.contentType, 'application/json');
    assert.deepEqual(delivery.body, { customer: 'Synthetic Person', source_id: 'partner-synthetic' });
  }
  assert.equal(Object.hasOwn(((await status()).webhookResults)[0], 'payload'), false);
  const other = await store.accounts.createWorkspace('Other workspace', 1);
  assert.deepEqual(await store.sequenceWebhooks.results(other.id, draft.id), []);

  const following = (await store.sequences.save(workspace, 1, undefined, { name: 'Success then continue',
    trigger: { kind: 'event', target: 'milestone_success' }, steps: [{ ...step, endpoint: endpoint.replace('/event', '/success') },
      { kind: 'message', body: 'The next step proceeds after delivery.' }] })).sequence;
  await store.sequences.setState(workspace, 1, following.id, { state: 'live', revision: following.revision }, now + 12_000);
  await store.events.record(1, contact, 'server', { name: 'milestone_success', occurredAt: Math.floor(now / 1000), metadata: '{}' });
  await store.sequences.tick(now + 12_000);
  assert.equal((await store.list(1, 1)).length, 0);
  await store.sequenceWebhooks.process(now + 12_000);
  await store.sequences.tick(now + 12_001);
  const success = await store.sequences.read(workspace, 1, following.id);
  assert.equal((success.webhookResults)[0].state, 'sent');
  assert.equal((success.webhookResults)[0].status, 201);
  assert.equal(success.sequence.sent, 1);
});
