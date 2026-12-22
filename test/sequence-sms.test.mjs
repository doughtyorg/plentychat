import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { migrateSequenceSms, migrateSmsRelay } from '../sms-relay.mjs';
import { openStore } from '../store.mjs';

test('The SMS Series migration preserves existing relay claims and issued job IDs', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE workspaces(id INTEGER PRIMARY KEY);
      CREATE TABLE conversations(workspace_id INTEGER, id INTEGER, PRIMARY KEY(workspace_id,id));
      CREATE TABLE messages(id INTEGER PRIMARY KEY);
      CREATE TABLE sequence_runs(workspace_id INTEGER, id INTEGER, contact_id INTEGER, PRIMARY KEY(workspace_id,id,contact_id));
      INSERT INTO workspaces VALUES (1);
      INSERT INTO conversations VALUES (1,1);
      INSERT INTO messages VALUES (1),(2);
    `);
    migrateSmsRelay(db);
    db.exec(`
      INSERT INTO sms_relay_outbox VALUES
        (5,1,1,1,'+12025550100','+12025550101',NULL,'first','one','claimed','existing-lease',60000),
        (10,1,1,2,'+12025550100','+12025550101',NULL,'removed','two','delivered','used-lease',60000);
      DELETE FROM sms_relay_outbox WHERE id=10;
    `);
    migrateSequenceSms(db);
    const retained = db.prepare('SELECT state,lease,lease_end,run_id,message_id FROM sms_relay_outbox WHERE id=5').get();
    assert.deepEqual({ ...retained }, { state: 'claimed', lease: 'existing-lease', lease_end: 60000, run_id: null, message_id: 1 });
    const inserted = db.prepare(`INSERT INTO sms_relay_outbox(workspace_id,conversation_id,message_id,sender,phone,request_key,digest)
      VALUES (1,1,2,'+12025550100','+12025550101','new','two') RETURNING id`).get();
    assert.equal(inserted.id, 11);
    db.exec(`
      INSERT INTO sequence_runs VALUES (1,1,7);
      INSERT INTO sms_relay_outbox(workspace_id,conversation_id,sender,phone,topic_id,state,lease,run_id,step_index,contact_id,body)
      VALUES (1,1,'+12025550100','+12025550101',1,'claimed','series-lease',1,2,7,'Private draft');
      DELETE FROM conversations WHERE id=1;
    `);
    const canceled = db.prepare('SELECT conversation_id,phone,lease,body,state FROM sms_relay_outbox WHERE run_id=1 AND step_index=2').get();
    assert.deepEqual({ ...canceled }, { conversation_id: null, phone: null, lease: null, body: null, state: 'canceled' });
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM sms_relay_outbox WHERE run_id IS NULL').get().count, 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('SER-011 sends email, then Messenger, then consented SMS through the workspace relay', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-sequence-sms-'));
  const database = join(directory, 'support.sqlite');
  const owner = { username: 'owner', password: 'synthetic-series-sms-password' };
  const seed = await openStore(database, owner);
  const workspace = await seed.accounts.workspaceById(1);
  const other = await seed.accounts.createWorkspace('Other SMS workspace', 1);
  const topic = await seed.smsPreferences.add(workspace.id, 1, { name: 'Product updates' });
  const otherTopic = await seed.smsPreferences.add(other.id, 1, { name: 'Other updates' });
  const numbers = new Map();
  const ids = new Map();
  const preference = new Map();
  for (const [i, name] of ['Delivered', 'Failed', 'Revoked', 'Unsubscribed', 'Replied'].entries()) {
    const phone = '+1202555012' + i;
    const id = await seed.contacts.createContact(workspace.id, {
      name, phone, email: name.toLowerCase() + '@example.test', externalId: 'sms-' + name, metadata: { role: 'User' },
    });
    numbers.set(phone, name);
    ids.set(name, id);
    if (name !== 'Unsubscribed') {
      const path = (await seed.smsPreferences.issue(workspace.id, 1, id)).path;
      preference.set(name, path);
      await seed.smsPreferences.update(path.split('/').at(-1), [topic.id]);
    }
  }
  const eventKey = (await seed.events.changeKey(workspace.id, false)).key;
  const relayToken = randomBytes(32).toString('base64url');
  const sender = '+12025550100';
  const server = spawn(process.execPath, ['server.mjs', '--demo'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: owner.username,
      SUPPORT_PASSWORD: owner.password, SUPPORT_SMS_RELAYS: JSON.stringify([{ workspace: workspace.slug, number: sender, token: relayToken }]) },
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
    server.stdout.on('data', data => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (match) resolve(match[0]);
    });
    server.once('exit', () => reject(new Error(errors)));
  });

  async function request(path, code, body, headers = {}) {
    const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    if (response.status !== code) assert.fail(`Expected ${code} from ${path}, received ${response.status} ${await response.text()}`);
    return response;
  }
  async function expectActivity(completed) {
    for (let attempt = 0; attempt < 125; attempt++) {
      const data = await request(seriesPath, 200, undefined, desk).then(response => response.json());
      if (completed(data)) return data;
      await sleep(100);
    }
    assert.fail('Series activity did not reach the expected state.');
  }
  const signedIn = await request('/api/login', 200, owner);
  const desk = { Cookie: signedIn.headers.getSetCookie()[0].split(';')[0] };
  const api = `/api/workspaces/${workspace.id}`;
  const relay = (action, body, code = 200) => request(`/sms-relay/${workspace.slug}/${action}`, code, body,
    { Authorization: 'Bearer ' + relayToken }).then(response => response.json());
  const catalog = await request(api + '/sequences', 200, undefined, desk).then(response => response.json());
  assert.deepEqual(catalog.sms, { available: true, topics: [{ ...topic }] });
  const journey = { name: 'Three welcome channels', trigger: { kind: 'event', target: 'start_sms_journey' }, stopOnReply: true,
    steps: [{ kind: 'email', subject: 'Welcome by email', body: 'First touchpoint' },
      { kind: 'message', body: 'In-app welcome' }, { kind: 'sms', topicId: topic.id, body: 'SMS welcome, {{first_name}}.' }] };
  await request(api + '/sequences', 422, { ...journey, steps: [ { ...journey.steps[2], topicId: otherTopic.id } ] }, desk);
  const draft = (await request(api + '/sequences', 201, journey, desk).then(response => response.json())).sequence;
  const seriesPath = api + '/sequences/' + draft.id;
  const state = (state, revision) => request(seriesPath + '/state', 200, { state, revision }, desk).then(response => response.json());
  const live = (await state('live', draft.revision)).sequence;
  assert.deepEqual(live.steps.map(step => step.kind), ['email', 'message', 'sms']);
  for (const name of ids.keys()) {
    await request('/events', 202, { event_name: 'start_sms_journey', user_id: 'sms-' + name,
      created_at: Math.floor(Date.now() / 1000) }, { Authorization: 'Bearer ' + eventKey });
  }

  const queued = await expectActivity(({ activity }) => activity.filter(row => row.smsPending).length === 4 &&
    activity.some(row => row.name === 'Unsubscribed' && row.state === 'completed'));
  assert.ok(queued.activity.every(row => row.sent === 2));
  assert.equal(queued.sequence.skipped, 1);
  const getReport = (suffix = '') => request(seriesPath + '/report' + suffix, 200, undefined, desk).then(response => response.json());
  const queuedReport = await getReport();
  assert.deepEqual(queuedReport.blocks.map(row => [row.type, row.sent]), [['Email', 5], ['In-app message', 5], ['SMS', 0]]);
  assert.equal(queuedReport.blocks[2].pending, 4);
  const paused = (await state('paused', live.revision)).sequence;
  assert.equal((await relay('claim', {})).message, null);
  await state('live', paused.revision);

  // The customer can revoke consent on the preference page after the step was queued.
  await seed.smsPreferences.update(preference.get('Revoked').split('/').at(-1), []);
  const repliedPhone = [...numbers].find(([, name]) => name === 'Replied')[0];
  await relay('inbound', { id: 'reply-stops-series', from: repliedPhone, to: sender, text: 'Thanks, I am all set.' }, 201);
  const jobs = new Map();
  for (let index = 0; index < 2; index++) {
    const { message } = await relay('claim', {});
    assert.ok(message);
    const name = numbers.get(message.to);
    assert.equal(message.from, sender);
    assert.equal(message.text, 'SMS welcome, ' + name + '.');
    jobs.set(name, message);
  }
  assert.deepEqual([...jobs.keys()].sort(), ['Delivered', 'Failed']);
  assert.equal((await relay('claim', {})).message, null);
  assert.equal((await getReport()).blocks[2].sent, 0);
  for (const [name, job] of jobs) {
    const result = { id: job.id, lease: job.lease, state: name === 'Delivered' ? 'delivered' : 'failed' };
    await relay('ack', { ...result, lease: randomUUID() }, 404);
    await relay('ack', result);
    await relay('ack', result);
  }
  const finished = await expectActivity(({ activity }) => activity.length === 5 && activity.every(row => row.state !== 'running'));
  assert.equal(finished.sequence.sent, 11);
  assert.equal(finished.sequence.failed, 1);
  assert.equal(finished.sequence.skipped, 3);
  assert.deepEqual((await getReport()).blocks.map(row => [row.type, row.sent]), [['Email', 5], ['In-app message', 5], ['SMS', 1]]);
  assert.equal((await getReport('?cohort=completed&step=2')).people.total, 4);
  const recipientThreads = (await seed.list(1, 1)).filter(row => row.contactId === ids.get('Delivered'));
  const customerThread = recipientThreads.find(row => row.channel === 'chat');
  const smsThread = recipientThreads.find(row => row.channel === 'sms');
  assert.deepEqual((await seed.conversation(1, customerThread.id, 1)).messages.map(row => row.body), ['In-app welcome']);
  assert.deepEqual((await seed.conversation(1, smsThread.id, 1)).messages.map(row => [row.body, row.smsState]), [
    ['SMS welcome, Delivered.', 'delivered'],
  ]);
});
