import { randomUUID } from 'node:crypto';
import { callRecordingDuration } from './messenger-call-recordings.mjs';
import { createCallSupervision } from './call-supervision.mjs';

const identifier = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const negotiationMs = 90_000;
const conversationMs = 60 * 60_000;
const heartbeatMs = 45_000;

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function description(value, type) {
  const sdp = value?.sdp;
  if (value?.type !== type || typeof sdp !== 'string' || sdp.length > 22_000 || !/^v=0\r?\n/.test(sdp))
    reject(400, 'The browser sent invalid call information.');
  const candidates = sdp.split(/\r?\n/).filter(line => line.startsWith('a=candidate:'));
  if (!candidates.length || candidates.some(line => !/\btyp host(?: |$)/.test(line)))
    reject(400, 'This call requires a direct peer connection.');
  return { type, sdp };
}

/**
 * @param {(...args: any[]) => Promise<any>} lineTeammates
 * @param {(...args: any[]) => Promise<any>} onLineOffer
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['messengerCallOperations']} journal
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['messengerCallRecordings']} recordings
 */
export function createMessengerCalls(now = Date.now, journal, recordings, lineTeammates, onLineOffer) {
  const calls = new Map();
  const supervision = createCallSupervision(description, journal);

  async function finish(key, room, outcome, time) {
    await journal?.finish(room, outcome, time);
    calls.delete(key);
  }

  async function leave(key, room, role, time) {
    await supervision.close(room, time);
    const next = { ...room, [role + 'Left']: true, sharing: false, recording: undefined, supervision: undefined, phase: 'wrapping' };
    if (next.agentLeft && next.customerLeft) await finish(key, next, 'answered', time);
    else {
      await journal?.left(next, role, time);
      Object.assign(room, next);
    }
  }

  async function offerLine(room, time, exclude = false, notify = false) {
    if (!room.line || room.line.kind !== 'team' || room.phase !== 'waiting') return;
    const used = new Set([...calls.values()].filter(member => member !== room && member.workspace === room.workspace &&
      !member.agentLeft).map(member => member.teammate));
    const roster = (await lineTeammates?.(room.workspace, room.team, time)) || [];
    const candidates = roster.filter(teammate => !used.has(teammate));
    if (!exclude && room.teammate !== null && room.offeredUntil > time && candidates.includes(room.teammate)) return;
    if (room.teammate !== null) room.declined.add(room.teammate);
    const next = candidates.find(teammate => !room.declined.has(teammate)) ?? null;
    if (next === room.teammate) return;
    const offer = { ...room, teammate: next, offeredUntil: next ? time + 45_000 : null };
    await journal?.phase(offer, null, time);
    Object.assign(room, offer);
    if (notify && next !== null) await onLineOffer?.(room.workspace, room.thread);
  }

  async function prune() {
    const time = now();
    for (const [key, room] of calls) {
      if (room.expires <= time) {
        const outcome = room.answered ? 'answered' : room.phase === 'waiting' ? 'missed'
          : room.direction === 'outgoing' && !room.customerBrowser ? 'missed' : 'interrupted';
        await finish(key, room, outcome, time);
      } else if (room.phase === 'waiting' && room.line?.kind === 'team') {
        await offerLine(room, time, false, true);
      } else if (room.answered) {
        await supervision.removeExpired(room, time);
        if (room.recording?.startedAt !== undefined && !room.recording.saved &&
          time - room.recording.startedAt > callRecordingDuration + 10_000) room.recording = undefined;
        if (!room.agentLeft && room.agentSeen + heartbeatMs <= time) await leave(key, room, 'agent', time);
        if (!room.customerLeft && room.customerSeen + heartbeatMs <= time) await leave(key, room, 'customer', time);
      }
    }
    return time;
  }
  setInterval(async () => {
    try { await prune(); } catch (error) { console.error('Could not finalize a Messenger call:', error.message); }
  }, 5000).unref();

  async function signal({ workspace, thread, contact, team = null, teammate, queueAccess = true, line }, method, browser, input) {
    if (typeof browser !== 'string' || !identifier.test(browser)) reject(400, 'Include a valid browser call ID.');
    const time = await prune();
    const key = `${workspace}:${thread}`;
    let room = calls.get(key);
    if (room && room.contact !== contact) {
      await finish(key, room, room.answered ? 'answered' : 'interrupted', time);
      room = undefined;
    }
    const agent = teammate !== undefined;
    const role = agent ? 'agent' : 'customer';
    const agentPeer = () => room && agent && room.teammate === teammate && room.agentBrowser === browser && !room.agentLeft;
    const customerPeer = () => room && !agent && room.customerBrowser === browser && !room.customerLeft;
    const canAccept = () => room && agent && room.phase === 'waiting' &&
      (room.teammate === teammate || (!room.line && room.teammate === null && queueAccess));

    async function view() {
      if (canAccept()) return { id: room.id, mode: room.mode, waiting: true, ...(room.line && { line: room.line.line }) };
      if (agent && !agentPeer()) {
        const invitation = supervision.invitation(room, teammate, browser);
        return invitation ? { participantInvitation: invitation } : null;
      }
      if (!room || (agent && !agentPeer()) || (!agent && room.customerBrowser && !customerPeer())) return null;
      if (agent) room.agentSeen = time;
      else if (customerPeer()) room.customerSeen = time;
      const waiting = room.phase === 'waiting';
      const settings = room.answered && !room.agentLeft && !room.customerLeft && !room.supervision && (await recordings?.settings(workspace));
      if (!settings?.enabled && room.recording && !room.recording.saved) room.recording = undefined;
      const recording = settings?.enabled && room.recording;
      return { id: room.id, mode: room.mode, joined: !waiting && Boolean(room.customerAccepted), connected: room.connected,
        sharing: room.sharing, ...(waiting && { waiting }), ...(room.answered && { answered: true }),
        ...(room.line && { line: room.line.line }),
        ...(room.guestJoined && { guestJoined: true }),
        ...(settings?.enabled && { recordingEnabled: true, consentGreeting: settings.greeting }),
        ...(recording && { recording: { key: recording.key, agreed: recording.customerAt !== undefined,
          active: recording.startedAt !== undefined && !recording.saved, saved: Boolean(recording.saved) } }),
        ...(room.supervision && { supervision: supervision.participantView(room, role) }),
        ...(room[agent ? 'customerLeft' : 'agentLeft'] && { otherLeft: true }),
        ...(agent && room.answer && { answer: room.answer }) };
    }

    if (method === 'GET') return view();
    if (method !== 'POST') reject(405, 'Choose a call action.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) reject(400, 'Choose a valid call action.');
    const { action } = input;
    if ((!agent && action === 'request') || (agent && action === 'invite' && !input.id)) {
      if (room) reject(409, 'There is already a call in this conversation.');
      if (calls.size >= 500) reject(503, 'Calls are busy. Try again shortly.');
      if (!['video', 'voice'].includes(input.mode)) reject(400, 'Choose a voice or video call.');
      if (agent && line?.kind === 'callback' && !queueAccess) reject(403, 'This callback belongs to another team.');
      room = { id: randomUUID(), workspace, thread, team, contact, mode: input.mode,
        direction: agent ? 'outgoing' : 'incoming', phase: agent ? 'invited' : 'waiting',
        teammate: teammate ?? null, expires: time + (agent ? negotiationMs : 180_000), connected: false, sharing: false,
        ...(line && (agent || line.kind === 'team') && { line, declined: new Set() }) };
      if (agent) Object.assign(room, { offer: description(input.offer, 'offer'), agentBrowser: browser, agentSeen: time });
      else Object.assign(room, { customerBrowser: browser, customerSeen: time });
      await journal?.add(room, time);
      calls.set(key, room);
      if (!agent) await offerLine(room, time);
      return view();
    }
    if (action === 'decline_line' && canAccept() && room.line?.kind === 'team' && room.id === input.id) {
      await offerLine(room, time, true);
      return null;
    }
    if (action === 'invite' && canAccept() && room.id === input.id) {
      const accepted = { ...room, offer: description(input.offer, 'offer'), teammate,
        agentBrowser: browser, agentSeen: time, phase: 'invited', expires: time + negotiationMs };
      await journal?.phase(accepted, 'agent', time);
      Object.assign(room, accepted);
      return view();
    }
    if (!room || room.id !== input.id || (agent && !agentPeer()) || (!agent && room.customerBrowser && !customerPeer()))
      reject(404, 'This call is no longer available.');
    if (action === 'end') {
      const outcome = room.answered || (room.connected && !journal) ? 'answered'
        : !agent && room.direction === 'incoming' ? 'abandoned'
        : agent ? 'canceled' : 'declined';
      await finish(key, room, outcome, time);
      return null;
    }
    if (action === 'leave' && room.answered) {
      await leave(key, room, role, time);
      return null;
    }
    if (action === 'join' && !agent && room.offer) {
      const joined = { ...room, customerBrowser: browser, customerAccepted: true, customerSeen: time, phase: 'connecting' };
      await journal?.phase(joined, 'customer', time);
      Object.assign(room, joined);
      return { ...await view(), offer: room.offer };
    }
    if (action === 'answer' && customerPeer() && !room.answer && room.offer && room.customerAccepted) {
      room.answer = description(input.answer, 'answer');
      delete room.offer;
      room.customerSeen = time;
      return view();
    }
    if (action === 'connected' && agentPeer() && room.answer) {
      delete room.answer;
      room.connected = true;
      if (!journal) room.expires = time + conversationMs;
      return view();
    }
    if (action === 'ready' && (room.connected || room.answer) && (agentPeer() || customerPeer())) {
      room[role + 'Ready'] = true;
      const allReady = room.agentReady && room.customerReady;
      await journal?.ready(room, role, allReady, time);
      if (allReady && !room.answered) {
        room.answered = true;
        room.phase = 'live';
        room.expires = time + conversationMs;
      }
      return view();
    }
    if (action === 'share' && customerPeer() && room.connected && !room.agentLeft && typeof input.sharing === 'boolean' &&
      Number.isSafeInteger(input.revision) && input.revision > (room.shareRevision || 0)) {
      room.sharing = input.sharing;
      room.shareRevision = input.revision;
      return view();
    }
    if (typeof action === 'string' && action.startsWith('record_')) {
      if (!room.answered || room.agentLeft || room.customerLeft || room.supervision || !(await recordings?.settings(workspace)).enabled)
        reject(409, 'This call is not accepting a recording.');
      const recording = room.recording;
      if (action === 'record_request' && agentPeer() && !recording) {
        room.recording = { key: randomUUID(), agentAt: time };
        return view();
      }
      if (!recording || input.key !== recording.key || recording.saved)
        reject(409, 'This recording request is no longer available.');
      if (action === 'record_withdraw') room.recording = undefined;
      else if (action === 'record_agree' && customerPeer() && recording.customerAt === undefined) recording.customerAt = time;
      else if (action === 'record_start' && agentPeer() && recording.customerAt !== undefined && recording.startedAt === undefined)
        recording.startedAt = time;
      else reject(409, 'Both call participants must agree before recording starts.');
      return view();
    }
    if (typeof action === 'string' && action.startsWith('supervise_') && room.answered &&
        (agentPeer() || customerPeer())) {
      await supervision.participant(room, role, input, time);
      return view();
    }
    if (action === 'invite_participant' && room.answered && !room.agentLeft && !room.customerLeft && agentPeer()) {
      supervision.invite(room, input.guestActor, time);
      return view();
    }
    reject(409, 'This call action is no longer available.');
  }

  signal.pin = async (workspace, id, teammate) => {
    await prune();
    const room = [...calls.values()].find(item => item.workspace === workspace && item.id === id && item.phase === 'waiting');
    if (!room) reject(404, 'This caller is no longer waiting.');
    await journal.pin(room, teammate);
    room.teammate = teammate;
    if (room.line?.kind === 'team') {
      room.declined.delete(teammate);
      room.offeredUntil = now() + 45_000;
    }
    return room.thread;
  };

  signal.lineQueue = async (workspace, teammate) => {
    await prune();
    return [...calls.values()].filter(room => room.workspace === workspace && room.phase === 'waiting' &&
      room.line?.kind === 'team' && room.teammate === teammate)
      .map(room => ({ thread: room.thread, line: room.line.line, choice: room.line.choice, state: 'ringing' }));
  };

  signal.supervise = async (workspace, call, actor, browser, method, input, invited = false) => {
    if (typeof browser !== 'string' || !identifier.test(browser)) reject(400, 'Include a valid browser call ID.');
    const time = await prune();
    const room = [...calls.values()].find(item => item.workspace === workspace && item.id === call);
    return supervision.signal(room, actor, browser, method, input, time, invited);
  };

  async function authorizeRecording({ workspace, thread, contact, teammate }, browser, id, consent) {
    const time = await prune();
    const room = calls.get(`${workspace}:${thread}`);
    const recording = room?.recording;
    if (!room || room.id !== id || room.contact !== contact || room.agentLeft || room.customerLeft ||
      room.teammate !== teammate || room.agentBrowser !== browser) reject(404, 'This call is no longer available.');
    if (!recording || recording.key !== consent || recording.saved || recording.startedAt === undefined ||
      recording.customerAt === undefined || !(await recordings?.settings(workspace)).enabled)
      reject(409, 'The call needs current approval from both participants to save audio.');
    return { room, recording, time };
  }

  signal.authorizeRecording = authorizeRecording;
  signal.disableRecording = workspace => {
    for (const room of calls.values())
      if (room.workspace === workspace && !room.recording?.saved) room.recording = undefined;
  };
  signal.saveRecording = async (scope, browser, id, consent, bytes) => {
    const { room, recording, time } = await authorizeRecording(scope, browser, id, consent);
    await recordings.save(room, recording, bytes, time);
    recording.saved = true;
    return { id };
  };

  signal.hasCall = async (workspace, thread) => {
    await prune();
    return calls.has(`${workspace}:${thread}`);
  };

  return signal;
}
