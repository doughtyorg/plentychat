import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('SMS relay deduplicates inbox traffic, matches contacts, and applies consent across both directions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-sms-'));
  const database = join(directory, 'support.sqlite');
  const owner = { username: 'owner', password: 'synthetic-sms-admin-passphrase' };
  const store = await openStore(database, owner);
  const workspace = await store.accounts.workspaceById(1);
  const other = await store.accounts.createWorkspace('Other SMS workspace', 1);
  const developer = await store.accounts.createWorkspace('Developer lab', 1, 'developer');
  const sender = '+12025550100';
  const alex = '+12025550101';
  const denise = '+12025550102';
  const alexId = await store.contacts.createContact(workspace.id, { name: 'Alex', phone: '+1 (202) 555-0101' });
  const deniseId = await store.contacts.createContact(workspace.id, { name: 'Denise', phone: '0012025550102' });
  await store.contacts.createContact(other.id, { name: 'Other Alex', phone: alex });
  const topic = await store.smsPreferences.add(workspace.id, 1, { name: 'Delivery updates' });
  for (const contact of [alexId, deniseId]) {
    const token = (await store.smsPreferences.issue(workspace.id, 1, contact)).path.split('/').at(-1);
    await store.smsPreferences.update(token, [topic.id]);
  }
  const loginKey = (await store.events.changeKey(workspace.id, false, true)).key;
  const identity = await store.events.issueMessenger(await store.events.authenticateMessenger(loginKey),
    { user_id: 'test-messenger-alex', name: 'Separate Messenger profile', email: 'alex@example.test' });
  const signedInId = await store.events.identifyMessenger(workspace.id, identity.messenger_token);
  const signedInNumber = '+12025550103';
  const token = randomBytes(32).toString('base64url');
  // A signed-in customer also has an SMS contact record.
  await store.contacts.saveProfile(workspace.id, signedInId, { phone: signedInNumber }, {}, {});

  const alternateToken = randomBytes(32).toString('base64url');
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: owner.username,
      SUPPORT_PASSWORD: owner.password, SUPPORT_SMS_RELAYS: JSON.stringify([
        { workspace: workspace.slug, number: sender, token },
        { workspace: developer.slug, number: '+12025550110', token: alternateToken },
      ]) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
    server.stderr.on('data', data => { errors += data; });
    server.stdout.on('data', data => { const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data); if (match) resolve(match[0]); });
    server.once('exit', () => reject(new Error(errors)));
  });

  async function request(path, code, body, headers = {}) {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    if (response.status !== code) assert.fail(`Expected ${code}, received ${response.status} ${await response.text()}`);
    return response;
  }

  const signedIn = await request('/api/login', 200, owner);
  const desk = { Cookie: signedIn.headers.getSetCookie()[0].split(';')[0] };
  const api = `/api/workspaces/${workspace.id}`;
  const relay = (action, code, body, proof = token, slug = workspace.slug) =>
    request(`/sms-relay/${slug}/${action}`, code, body, { Authorization: 'Bearer ' + proof }).then(reply => reply.json());
  const receive = (id, from, text, code = 201) => relay('inbound', code, { id, from, to: sender, text });
  const inbox = id => request(api + '/inbox/' + id, 200, undefined, desk).then(reply => reply.json());
  const reply = (id, message, code, requestId = randomUUID()) =>
    request(api + '/inbox/' + id + '/messages', code, { message, kind: 'reply', requestId }, desk).then(reply => reply.json());
  const outbound = (contactId, text, code) =>
    request(api + '/sms-preferences/start', code, { contactId, topicId: topic.id, text, requestId: randomUUID() }, desk).then(reply => reply.json());

  await relay('claim', 401, {}, alternateToken);
  await relay('claim', 401, {}, alternateToken, developer.slug);
  await relay('inbound', 400, { id: 'invalid-destination', from: alex, to: denise, text: 'Wrong destination' });
  const first = await receive('first', alex, 'Can you check the status?');
  const second = await receive('second', '0012025550101', 'My order is from Monday.');
  assert.equal(second.threadId, first.threadId);
  assert.equal((await receive('first', alex, 'Can you check the status?', 200)).repeated, true);
  await receive('first', alex, 'Different content', 409);
  let thread = await inbox(first.threadId);
  assert.equal(thread.contactId, alexId);
  assert.equal(thread.channel, 'sms');
  assert.equal(thread.status, 'open');
  assert.deepEqual(thread.messages.map(row => row.body), ['Can you check the status?', 'My order is from Monday.']);

  const replyKey = randomUUID();
  await reply(first.threadId, 'I can help.', 201, replyKey);
  await reply(first.threadId, 'I can help.', 201, replyKey);
  await reply(first.threadId, 'Different reply', 409, replyKey);
  await request(api + '/inbox/' + first.threadId + '/messages', 201, { message: 'Internal only', kind: 'note' }, desk);
  const job = (await relay('claim', 200, {})).message;
  assert.deepEqual([job.from, job.to, job.text], [sender, alex, 'I can help.']);
  assert.equal((await relay('claim', 200, {})).message, null);
  await relay('ack', 404, { id: job.id, lease: randomUUID(), state: 'delivered' });
  await relay('ack', 200, { id: job.id, lease: job.lease, state: 'delivered' });
  await relay('ack', 200, { id: job.id, lease: job.lease, state: 'delivered' });
  thread = await inbox(first.threadId);
  assert.deepEqual(thread.messages.map(row => row.smsState).filter(Boolean), ['delivered']);

  await outbound(alexId, 'A consented update to be canceled.', 201);
  assert.equal((await receive('keyword', alex, ' STOP ', 200)).status, 'opted-out');
  assert.equal((await relay('claim', 200, {})).message, null);
  assert.equal((await receive('blocked', alex, 'Do not create another entry', 200)).status, 'suppressed');
  await reply(first.threadId, 'Should be blocked', 409);
  await outbound(alexId, 'Should be blocked', 409);
  assert.equal((await store.smsPreferences.eligibility(workspace.id, topic.id)).count, 1);
  assert.equal((await receive('resume', alex, 'START', 200)).status, 'opted-in-to-service');
  await outbound(alexId, 'START did not restore topic consent', 409);

  const deniseThread = await outbound(deniseId, 'Your package has arrived.', 201);
  const outgoing = (await relay('claim', 200, {})).message;
  assert.deepEqual([outgoing.from, outgoing.to, outgoing.text], [sender, denise, 'Your package has arrived.']);
  await relay('ack', 200, { id: outgoing.id, lease: outgoing.lease, state: 'delivered' });
  const response = await receive('delivery-question', denise, 'Where can I pick it up?');
  assert.equal(response.threadId, deniseThread.id);
  assert.equal((await inbox(response.threadId)).contactId, deniseId);

  const adjacent = await receive('private-sms', signedInNumber, 'Private external transcript');
  assert.equal((await inbox(adjacent.threadId)).contactId, signedInId);
  assert.equal(await (await store.widgetSession(workspace.id, identity.messenger_token)).thread, null);
  await assert.rejects(() => store.widgetSession(workspace.id, identity.messenger_token, adjacent.threadId), { status: 404 });
  await assert.rejects(() => store.replyInWidget(workspace.id, identity.messenger_token, 'No relay reply', undefined, undefined, adjacent.threadId), { status: 404 });
});
