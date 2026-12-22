import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createMessengerCalls } from '../messenger-calls.mjs';

const describe = (type, direction = 'sendrecv') => ({ type, sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n' +
  'a=' + direction + '\r\na=candidate:1 1 udp 1 127.0.0.1 50000 typ host\r\n' });

test('supervision waits for both participants, constrains each audio path, and revokes the entire supervisor session', async () => {
  const call = createMessengerCalls(() => 5000);
  const scope = { workspace: 1, thread: 71, contact: 5 };
  const agentScope = { ...scope, teammate: 50 };
  const client = randomUUID();
  const agent = randomUUID();
  const monitor = randomUUID();
  const owner = { id: 51, name: 'Workspace owner' };
  const { id } = await call(agentScope, 'POST', agent, { action: 'invite', mode: 'voice', offer: describe('offer') });
  await call(scope, 'POST', client, { action: 'join', id });
  await call(scope, 'POST', client, { action: 'answer', id, answer: describe('answer') });
  await call(agentScope, 'POST', agent, { action: 'connected', id });
  await call(agentScope, 'POST', agent, { action: 'ready', id });
  await call(scope, 'POST', client, { action: 'ready', id });

  const request = await call.supervise(1, id, owner, monitor, 'POST', { action: 'request' });
  const supervision = request.id;
  assert.equal(await call.supervise(2, id, owner, monitor, 'GET'), null);
  assert.equal(await call.supervise(1, id, owner, randomUUID(), 'GET'), null);
  await call(agentScope, 'POST', agent, { action: 'supervise_allow', id, supervision });
  await assert.rejects(() => call.supervise(1, id, owner, monitor, 'POST', { action: 'mode', id: supervision, mode: 'coach' }), { status: 409 });
  await call(scope, 'POST', client, { action: 'supervise_allow', id, supervision });

  const coach = await call.supervise(1, id, owner, monitor, 'POST', { action: 'mode', id: supervision, mode: 'coach' });
  const revision = coach.revision;
  const participant = role => ({ action: 'offer', id: supervision, role, revision });
  await assert.rejects(() => call.supervise(1, id, owner, monitor, 'POST',
    { ...participant('customer'), offer: describe('offer', 'sendrecv') }), { status: 400 });
  await call.supervise(1, id, owner, monitor, 'POST', { ...participant('agent'), offer: describe('offer', 'sendrecv') });
  await call.supervise(1, id, owner, monitor, 'POST', { ...participant('customer'), offer: describe('offer', 'recvonly') });
  assert.equal((await call(scope, 'GET', client)).supervision.offer.sdp.includes('a=recvonly'), true);
  await assert.rejects(() => call(scope, 'POST', client, { action: 'supervise_answer', id, supervision, revision, answer: describe('answer') }), { status: 400 });
  await call(scope, 'POST', client, { action: 'supervise_remove', id, supervision });
  assert.equal(await call.supervise(1, id, owner, monitor, 'GET'), null);
  assert.equal((await call(scope, 'GET', client)).connected, true);
});

test('only the named invited teammate can join a customer-approved call and create a single attendance entry', async () => {
  const attendance = [];
  const journal = {
    add() {}, phase() {}, ready() {}, finish() {}, left() {},
    joinGuest: (room, user) => attendance.push([room.id, user, 'joined']),
    leaveGuest: room => attendance.push([room.id, 'left']),
  };
  const call = createMessengerCalls(() => 5000, journal);
  const scope = { workspace: 1, thread: 71, contact: 5 };
  const agentScope = { ...scope, teammate: 50 };
  const actor = { id: 51, name: 'Invited teammate' };
  const client = randomUUID();
  const agent = randomUUID();
  const guest = randomUUID();
  const { id } = await call(agentScope, 'POST', agent, { action: 'invite', mode: 'voice', offer: describe('offer') });
  await call(scope, 'POST', client, { action: 'join', id });
  await call(scope, 'POST', client, { action: 'answer', id, answer: describe('answer') });
  await call(agentScope, 'POST', agent, { action: 'connected', id });
  await call(agentScope, 'POST', agent, { action: 'ready', id });
  await call(scope, 'POST', client, { action: 'ready', id });
  const state = await call(agentScope, 'POST', agent, { action: 'invite_participant', id, guestActor: actor });
  const supervision = state.supervision.id;
  assert.equal(await call({ ...scope, teammate: 52 }, 'GET', guest), null);
  assert.deepEqual(await call({ ...scope, teammate: actor.id }, 'GET', guest), { participantInvitation: { call: id } });
  await assert.rejects(() => call.supervise(1, id, actor, guest, 'POST', { action: 'request' }, true), { status: 409 });
  await call(scope, 'POST', client, { action: 'supervise_allow', id, supervision });
  await assert.rejects(() => call.supervise(1, id, { ...actor, id: 52 }, guest, 'POST', { action: 'request' }, true), { status: 404 });
  await call.supervise(1, id, actor, guest, 'POST', { action: 'request' }, true);
  await assert.rejects(() => call.supervise(1, id, actor, guest, 'POST', { action: 'guest_connected', id: supervision }, true), { status: 400 });
  for (const [role, auth, browser] of [['agent', agentScope, agent], ['customer', scope, client]]) {
    await call.supervise(1, id, actor, guest, 'POST',
      { action: 'offer', id: supervision, role, revision: 1, offer: describe('offer') }, true);
    await call(auth, 'POST', browser, { action: 'supervise_answer', id, supervision, revision: 1, answer: describe('answer') });
    await call.supervise(1, id, actor, guest, 'POST', { action: 'received', id: supervision, role, revision: 1 }, true);
  }
  assert.deepEqual(attendance, []);
  for (let index = 0; index < 2; index++)
    await call.supervise(1, id, actor, guest, 'POST', { action: 'guest_connected', id: supervision }, true);
  assert.deepEqual(attendance, [[id, actor.id, 'joined']]);
  await call.supervise(1, id, actor, guest, 'POST', { action: 'stop', id: supervision }, true);
  assert.deepEqual(attendance, [[id, actor.id, 'joined'], [id, 'left']]);
  assert.equal((await call(scope, 'GET', client)).connected, true);
});
