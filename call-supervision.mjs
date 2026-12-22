import { randomUUID } from 'node:crypto';

const modes = new Set(['observe', 'coach', 'join']);
const roles = ['agent', 'customer'];
const expiry = 60_000;

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {Awaited<ReturnType<typeof import('./store.mjs').openStore>>['messengerCallOperations']} journal
 */
export function createCallSupervision(description, journal) {
  function offerDirection(role, mode) {
    return mode === 'join' || (role === 'agent' && mode === 'coach') ? 'sendrecv' : 'recvonly';
  }

  function audioDescription(input, type, direction) {
    const session = description(input, type);
    const lines = session.sdp.split(/\r?\n/);
    const media = lines.filter(line => line.startsWith('m='));
    const directions = lines.filter(line => /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(line));
    if (media.length !== 1 || !media[0].startsWith('m=audio ') ||
        directions.length !== 1 || directions[0] !== 'a=' + direction)
      reject(400, 'This audio path does not match the supervision mode.');
    return session;
  }

  const approved = session => roles.every(role => session.approvals[role]);

  function participantView(room, role) {
    const session = room.supervision;
    if (!session) return undefined;
    const offer = session.links[role]?.offer;
    return {
      id: session.id, revision: session.revision, name: session.name, mode: session.mode, kind: session.kind,
      consented: Boolean(session.approvals[role]), active: approved(session) && Boolean(session.browser),
      ...(session.kind === 'guest' && { joined: Boolean(room.guestJoined) }),
      ...(approved(session) && offer && { offer }),
    };
  }

  function supervisorView(room, actor, browser, now) {
    const session = room?.supervision;
    if (!session || session.actor !== actor.id || session.browser !== browser) return null;
    session.expires = now + expiry;
    return { id: session.id, revision: session.revision, mode: session.mode, active: approved(session),
      accepted: Boolean(session.browser),
      answers: Object.fromEntries(roles.filter(role => session.links[role]?.answer)
        .map(role => [role, session.links[role].answer])) };
  }

  async function close(room, now) {
    if (room.supervision?.kind === 'guest' && room.guestJoined) await journal?.leaveGuest(room, now);
    room.supervision = undefined;
  }

  return {
    close,
    invite(room, guest, now) {
      if (!guest || guest.id === room.teammate) reject(400, 'Choose another full teammate.');
      if (room.guestJoined) reject(409, 'This call already added a teammate.');
      if (room.supervision || (room.recording && !room.recording.saved))
        reject(409, 'This call cannot add a teammate while monitoring or recording.');
      room.supervision = { id: randomUUID(), actor: guest.id, name: guest.name, kind: 'guest', revision: 1,
        mode: 'join', approvals: { agent: true }, links: {}, expires: now + expiry };
    },
    invitation(room, actor, browser) {
      const session = room?.supervision;
      return session?.kind === 'guest' && session.actor === actor && (!session.browser || session.browser === browser)
        ? { call: room.id } : undefined;
    },
    async removeExpired(room, now) {
      if (room.supervision?.expires <= now) await close(room, now);
    },
    participantView,
    async participant(room, role, input, now) {
      const session = room.supervision;
      if (!session || input.supervision !== session.id) reject(404, 'This supervision request is no longer available.');
      if (input.action === 'supervise_remove') await close(room, now);
      else if (input.action === 'supervise_allow') session.approvals[role] = true;
      else if (input.action === 'supervise_answer') {
        const link = session.links[role];
        if (!approved(session) || input.revision !== session.revision || !link?.offer || link.answer)
          reject(409, 'This audio path has changed.');
        const direction = offerDirection(role, session.mode) === 'recvonly' ? 'sendonly' : 'sendrecv';
        link.answer = audioDescription(input.answer, 'answer', direction);
        delete link.offer;
      } else reject(400, 'Choose a valid supervision action.');
    },
    async signal(room, actor, browser, method, input, now, invited = false) {
      if (invited) {
        const session = room?.supervision;
        if (!this.invitation(room, actor.id, browser)) {
          if (method === 'GET') return null;
          reject(404, 'This call invitation is no longer available.');
        }
        if (!session.browser) {
          if (method === 'GET') return { id: session.id, mode: 'join', active: approved(session), accepted: false };
          if (input?.action !== 'request' || !approved(session))
            reject(409, 'Wait for the customer to approve before joining.');
          session.browser = browser;
          return supervisorView(room, actor, browser, now);
        }
      } else if (room?.supervision?.kind === 'guest') {
        if (method === 'GET') return null;
        reject(409, 'This call has invited another teammate.');
      }
      if (method === 'GET') return supervisorView(room, actor, browser, now);
      if (method !== 'POST') reject(405, 'Choose a supervision action.');
      if (!room?.answered || room.agentLeft || room.customerLeft || room.teammate === actor.id)
        reject(409, 'Choose a live call led by another teammate.');
      if (room.recording && !room.recording.saved)
        reject(409, 'Finish or withdraw the recording before monitoring this call.');
      if (!input || typeof input !== 'object' || Array.isArray(input)) reject(400, 'Choose a supervision action.');
      let session = room.supervision;
      const { action } = input;
      if (action === 'request' && !session) {
        session = { id: randomUUID(), actor: actor.id, name: actor.name, browser, kind: 'monitor',
          revision: 1, mode: 'observe', approvals: {}, links: {}, expires: now + expiry };
        room.supervision = session;
      } else {
        if (!session || session.actor !== actor.id || session.browser !== browser || input.id !== session.id)
          reject(409, 'This call already has a supervisor or the request ended.');
        if (action === 'stop') {
          await close(room, now);
          return null;
        }
        if (!approved(session)) reject(409, 'Both participants must approve supervision.');
        if (action === 'mode') {
          if (!modes.has(input.mode) || invited) reject(400, 'Choose a valid supervision mode.');
          session.mode = input.mode;
          session.revision++;
          session.links = {};
        } else if (action === 'offer') {
          if (!roles.includes(input.role) || input.revision !== session.revision || session.links[input.role])
            reject(409, 'This supervision audio path has changed.');
          const direction = offerDirection(input.role, session.mode);
          session.links[input.role] = { offer: audioDescription(input.offer, 'offer', direction) };
        } else if (action === 'received') {
          if (!roles.includes(input.role) || input.revision !== session.revision || !session.links[input.role]?.answer)
            reject(409, 'This supervision audio path has changed.');
          delete session.links[input.role].answer;
          session.links[input.role].received = true;
        } else if (action === 'guest_connected' && invited && roles.every(role => session.links[role]?.received)) {
          if (!room.guestJoined) {
            await journal?.joinGuest(room, actor.id, now);
            room.guestJoined = true;
          }
        } else reject(400, 'Choose a supervision action.');
      }
      return supervisorView(room, actor, browser, now);
    },
  };
}
