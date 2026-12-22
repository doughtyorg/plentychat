import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createMessengerCalls } from '../messenger-calls.mjs';

function peers() {
  let time = 0;
  const signal = createMessengerCalls(() => time);
  const scope = { workspace: 1, thread: 20, contact: 7 };
  const teammate = { ...scope, teammate: 5 };
  const agent = randomUUID();
  const customer = randomUUID();
  const offer = {
    type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 1 127.0.0.1 50000 typ host\r\n',
  };
  const answer = { ...offer, type: 'answer' };
  return { signal, setTime: value => { time = value; }, scope, teammate, agent, customer, offer, answer };
}

test('CHN-015 sends negotiation only to the inviting agent and the customer who joined', async () => {
  const { signal, scope, teammate, agent, customer, offer, answer } = peers();
  const invite = await signal(teammate, 'POST', agent, { action: 'invite', mode: 'video', offer });
  const { id } = invite;
  assert.equal(await signal({ ...scope, workspace: 2 }, 'GET', customer), null);
  assert.equal(await signal({ ...scope, thread: 21 }, 'GET', customer), null);
  assert.equal(await signal(teammate, 'GET', randomUUID()), null);
  assert.equal(await signal({ ...teammate, teammate: 6 }, 'GET', agent), null);
  assert.deepEqual(await signal(scope, 'GET', customer), invite);
  assert.equal(invite.offer, undefined);
  await assert.rejects(() => signal(scope, 'POST', customer, { action: 'answer', id, answer }), { status: 409 });
  assert.deepEqual((await signal(scope, 'POST', customer, { action: 'join', id })).offer, offer);
  assert.equal(await signal(scope, 'GET', randomUUID()), null);
  await assert.rejects(() => signal(scope, 'POST', randomUUID(), { action: 'join', id }), { status: 404 });
  assert.equal((await signal(scope, 'POST', customer, { action: 'answer', id, answer })).answer, undefined);
  assert.deepEqual((await signal(teammate, 'GET', agent)).answer, answer);
  assert.equal((await signal(teammate, 'POST', agent, { action: 'connected', id })).answer, undefined);
  assert.equal((await signal(scope, 'POST', customer, { action: 'share', id, sharing: true, revision: 1 })).sharing, true);
  assert.equal((await signal(scope, 'POST', customer, { action: 'share', id, sharing: false, revision: 2 })).sharing, false);
  await assert.rejects(() => signal(scope, 'POST', customer, { action: 'share', id, sharing: true, revision: 1 }), { status: 409 });
  assert.equal((await signal(teammate, 'GET', agent)).sharing, false);
  assert.equal(await signal(scope, 'POST', customer, { action: 'end', id }), null);
  assert.equal(await signal(teammate, 'GET', agent), null);
});

test('CHN-015 rejects malformed or relayed offers and expires an unopened invitation', async () => {
  const { signal, setTime, scope, teammate, agent, customer, offer } = peers();
  await assert.rejects(() => signal(teammate, 'POST', agent, null), { status: 400 });
  const relayed = { ...offer, sdp: offer.sdp.replace('typ host', 'typ relay') };
  await assert.rejects(() => signal(teammate, 'POST', agent, { action: 'invite', mode: 'video', offer: relayed }), { status: 400 });
  assert.equal((await signal(teammate, 'POST', agent, { action: 'invite', mode: 'voice', offer })).mode, 'voice');
  setTime(90_001);
  assert.equal(await signal(scope, 'GET', customer), null);
  assert.equal(await signal(teammate, 'GET', agent), null);
});

test('call operations credit a pinned abandoned request and finalize answered calls after both participants leave', async () => {
  const { openStore } = await import('../store.mjs');
  const store = await openStore(':memory:', { username: 'admin', name: 'Operations Owner' });
  let time = 500_000;
  const operations = store.messengerCallOperations;
  const signal = createMessengerCalls(() => time, operations);
  const team = await store.inboxTeams.save(1, null, { name: 'Call team', members: [1] });
  const customerThread = (await store.startChat(1, { name: 'Test customer', email: 'call@example.test', message: 'Call me' })).conversation;
  const scope = { workspace: 1, thread: customerThread.id, contact: (await store.list(1, 1))[0].contactId, team: team.id };
  const agent = randomUUID();
  const customer = randomUUID();
  const teammate = { ...scope, teammate: 1 };
  const offer = { type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 1 127.0.0.1 50000 typ host\r\n' };

  const waiting = await signal(scope, 'POST', customer, { action: 'request', mode: 'voice' });
  assert.equal(await signal({ ...teammate, queueAccess: false }, 'GET', agent), null);
  await assert.rejects(() => signal.pin(2, waiting.id, 1), { status: 404 });
  await signal.pin(1, waiting.id, 1);
  assert.equal((await signal({ ...teammate, queueAccess: false }, 'GET', agent)).waiting, true);
  await signal(scope, 'POST', customer, { action: 'end', id: waiting.id });
  assert.equal((await operations.data(1, 1, team.id, time)).daily.agents[0].abandoned, 1);

  const { id } = await signal(teammate, 'POST', agent, { action: 'invite', mode: 'voice', offer });
  await signal(scope, 'POST', customer, { action: 'join', id });
  await signal(scope, 'POST', customer, { action: 'answer', id, answer: { ...offer, type: 'answer' } });
  await signal(teammate, 'POST', agent, { action: 'connected', id });
  await signal(teammate, 'POST', agent, { action: 'ready', id });
  assert.equal(((await operations.data(1, 1, team.id, time)).queue)[0].phase, 'connecting');
  await signal(scope, 'POST', customer, { action: 'ready', id });
  assert.equal(((await operations.data(1, 1, team.id, time)).queue)[0].phase, 'live');
  await signal(teammate, 'POST', agent, { action: 'leave', id });
  assert.equal((await signal(scope, 'GET', customer)).otherLeft, true);
  assert.equal((await operations.data(1, 1, team.id, time)).daily.totals.answered, 0);
  await signal(scope, 'POST', customer, { action: 'leave', id });
  assert.equal((await operations.data(1, 1, team.id, time)).daily.totals.answered, 1);

  await signal(teammate, 'POST', agent, { action: 'invite', mode: 'voice', offer });
  time += 90_001;
  assert.equal(await signal(scope, 'GET', customer), null);
  assert.equal((await operations.data(1, 1, team.id, time)).daily.agents[0].missed, 1);

  const saved = await operations.save(1, 1, { name: 'Weekly queue', cards: ['live', 'weekly'], teamId: team.id });
  assert.deepEqual((await operations.data(1, 1, team.id, time)).tabs, [saved]);
  await store.close?.();
});

test('recording upload authorization requires both existing consents and expires on withdrawal or departure', async () => {
  let enabled = false;
  const recordings = { settings: () => ({ enabled }) };
  const signal = createMessengerCalls(() => 600_000, undefined, recordings);
  const customer = randomUUID();
  const agent = randomUUID();
  const scope = { workspace: 1, thread: 20, contact: 7 };
  const teammate = { ...scope, teammate: 5 };
  const offer = { type: 'offer', sdp: 'v=0\r\na=candidate:1 1 udp 1 127.0.0.1 50000 typ host\r\n' };
  const { id } = await signal(teammate, 'POST', agent, { action: 'invite', mode: 'voice', offer });
  await signal(scope, 'POST', customer, { action: 'join', id });
  await signal(scope, 'POST', customer, { action: 'answer', id, answer: { ...offer, type: 'answer' } });
  await signal(teammate, 'POST', agent, { action: 'connected', id });
  await signal(teammate, 'POST', agent, { action: 'ready', id });
  await signal(scope, 'POST', customer, { action: 'ready', id });
  await assert.rejects(() => signal(teammate, 'POST', agent, { action: 'record_request', id }), { status: 409 });
  enabled = true;
  const first = (await signal(teammate, 'POST', agent, { action: 'record_request', id })).recording.key;
  await assert.rejects(() => signal.authorizeRecording(teammate, agent, id, first), { status: 409 });
  await assert.rejects(() => signal(teammate, 'POST', agent, { action: 'record_start', id, key: first }), { status: 409 });
  await signal(scope, 'POST', customer, { action: 'record_agree', id, key: first });
  await signal(teammate, 'POST', agent, { action: 'record_start', id, key: first });
  assert.equal((await signal.authorizeRecording(teammate, agent, id, first)).recording.startedAt, 600_000);
  await signal(scope, 'POST', customer, { action: 'record_withdraw', id, key: first });
  await assert.rejects(() => signal.authorizeRecording(teammate, agent, id, first), { status: 409 });

  const second = (await signal(teammate, 'POST', agent, { action: 'record_request', id })).recording.key;
  assert.notEqual(first, second);
  await signal(scope, 'POST', customer, { action: 'record_agree', id, key: second });
  await signal(teammate, 'POST', agent, { action: 'record_start', id, key: second });
  await signal(scope, 'POST', customer, { action: 'leave', id });
  await assert.rejects(() => signal.authorizeRecording(teammate, agent, id, second), { status: 404 });
});
