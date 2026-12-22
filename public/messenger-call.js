import { initCallRecording } from './call-recording.js';
import { iceComplete, initSupervisedCall } from './call-supervision.js';

function stop(stream) {
  for (const track of stream?.getTracks() || []) track.stop();
}

export function initMessengerCall(panel, inviteButton, { teammates = () => [], openInvitation, canRequest = () => true,
  onRequestRefused } = {}) {
  const staff = Boolean(inviteButton);
  const capable = Boolean(window.isSecureContext && window.RTCPeerConnection && navigator.mediaDevices?.getUserMedia);
  if (!capable) return { select() {}, poke() {} };
  const browser = crypto.randomUUID();
  panel.innerHTML = `
    <p data-call-status role="status"></p>
    <div class="messenger-call-actions">
      <button class="button" type="button" data-call="voice">Invite to voice call</button>
      <button class="button" type="button" data-call="video">Invite to video call</button>
      <button class="button" type="button" data-call="request">Request a call</button>
      <button class="button" type="button" data-call="join">Join call</button>
      <button class="button" type="button" data-call="decline">Decline call</button>
      <button class="button" type="button" data-call="add">Add teammate</button>
      <button class="button" type="button" data-call="invitation">Open call invitation</button>
      <button class="button" type="button" data-call="play" hidden>Play call audio</button>
      <button class="button" type="button" data-call="share">Share screen</button>
      <button class="button" type="button" data-call="leave">Leave call</button>
      <button class="button" type="button" data-call="end">End call</button>
    </div>
    <form class="messenger-call-actions" data-call-invite hidden>
      <label>Teammate<select name="teammate" aria-label="Teammate" required></select></label>
      <button class="button" type="submit">Invite teammate</button>
    </form>
    <audio data-call-audio autoplay></audio>
    <video data-call-camera aria-label="Participant video" playsinline autoplay controls hidden></video>
    <video data-call-screen aria-label="Shared screen" playsinline autoplay muted hidden></video>
    <section class="call-recording-controls" aria-label="Audio recording consent" hidden></section>
    <section class="call-recording-controls call-supervision-controls" aria-label="Call supervision" hidden></section>`;
  const status = panel.querySelector('[data-call-status]');
  const audio = panel.querySelector('[data-call-audio]');
  const camera = panel.querySelector('[data-call-camera]');
  const screen = panel.querySelector('[data-call-screen]');
  const buttons = Object.fromEntries([...panel.querySelectorAll('[data-call]')].map(button => [button.dataset.call, button]));
  const inviteForm = panel.querySelector('[data-call-invite]');
  let scope;
  let room;
  let session;
  let opened = false;
  let busy = false;
  let opening;
  let message = '';
  let refreshing = false;
  let repoke = false;
  let timer;
  let invitation;
  const recording = initCallRecording(panel.querySelector('.call-recording-controls'), { staff,
    async signal(action, key) {
      const target = scope;
      const id = room?.id;
      if (!target || !id) throw new Error('This call is no longer available.');
      const updated = await request(target, { action, id, key });
      if (scope === target && room?.id === id) { room = updated; repaint(); }
    },
    async upload(bytes, consent) {
      const target = scope;
      const id = room?.id;
      if (!target || !id) throw new Error('This call is no longer available.');
      const url = new URL(target.url, location.href);
      url.pathname += '/recording';
      url.searchParams.set('peer', browser);
      url.searchParams.set('id', id);
      url.searchParams.set('consent', consent);
      const response = await fetch(url, { method: 'POST', body: bytes, signal: AbortSignal.timeout(20_000),
        headers: { ...target.headers, 'Content-Type': 'audio/webm' } });
      if (!response.ok) throw new Error((await response.json()).error || 'Could not save this recording.');
      if (scope === target && room?.id === id && room.recording?.key === consent) {
        room = { ...room, recording: { ...room.recording, saved: true, active: false } };
        repaint();
      }
    },
  });

  const supervision = initSupervisedCall(panel.querySelector('.call-supervision-controls'), { staff,
    async signal(action, data) {
      const target = scope;
      const id = room?.id;
      if (!target || !id) throw new Error('This call is no longer available.');
      const updated = await request(target, { action, id, ...data });
      if (scope === target && room?.id === id) { room = updated; repaint(); }
    },
  });

  async function request(target, data, keepalive = false) {
    const url = new URL(target.url, location.href);
    url.searchParams.set('peer', browser);
    const response = await fetch(url, {
      headers: data ? { ...target.headers, 'Content-Type': 'application/json' } : target.headers,
      ...(data && { method: 'POST', body: JSON.stringify(data), keepalive }),
      ...(!keepalive && { signal: AbortSignal.timeout(10_000) }),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
    return result;
  }

  function repaint() {
    const connected = session?.peer.connectionState === 'connected';
    const inviting = staff && opened && !room && !busy && !invitation;
    const canAdd = staff && connected && room?.answered && !room.supervision && !room.guestJoined &&
      (!room.recording || room.recording.saved) && teammates().length > 0;
    const pending = room && !room.joined;
    const waiting = room?.waiting;
    const customerIdle = !staff && !room && !message && !busy;
    const sharing = Boolean(session?.display);
    let copy = message;
    if (!copy && invitation) copy = 'A teammate invited you to join this call.';
    if (!copy && room?.otherLeft)
      copy = staff ? 'The customer left the call. Leave when you are ready.' : 'The teammate left the call. Leave when you are ready.';
    if (!copy && waiting && room.line)
      copy = staff ? 'Incoming call on ' + room.line + '.' : 'Waiting for a teammate on ' + room.line + '.';
    if (!copy && waiting) copy = staff ? 'The customer requested a call.' : 'Waiting for a teammate to accept.';
    if (!copy && connected) copy = room?.sharing ? 'Call connected. Customer is sharing their screen.' : 'Call connected.';
    if (!copy && pending) {
      const callType = room.mode === 'video' ? 'video' : 'voice';
      copy = staff ? 'Waiting for the customer to join.' : `Support invited you to a ${callType} call.`;
    }
    if (!copy && room) copy = 'Connecting call…';
    copy ||= busy ? 'Opening call…' : 'Choose a voice or video call.';
    panel.hidden = !scope || (staff && !opened && !room && !invitation && !message && !busy);
    // A customer with nothing in progress can only request a call; the Messenger shows that as a header icon.
    panel.toggleAttribute('data-idle', customerIdle);
    if (status.textContent !== copy) status.textContent = copy;
    status.hidden = customerIdle;
    if (inviteButton) {
      inviteButton.hidden = !scope;
      inviteButton.setAttribute('aria-expanded', String(!panel.hidden));
    }
    buttons.voice.hidden = buttons.video.hidden = !inviting;
    buttons.request.hidden = staff || !canRequest() || Boolean(room) || busy;
    buttons.join.hidden = staff ? !waiting : !pending || Boolean(waiting);
    buttons.decline.hidden = !staff || !waiting || !room?.line;
    buttons.decline.disabled = busy;
    buttons.add.hidden = !canAdd;
    buttons.invitation.hidden = !invitation || !openInvitation;
    if (!canAdd) inviteForm.hidden = true;
    buttons.join.textContent = staff ? 'Accept request' : 'Join call';
    buttons.play.hidden = !connected || !session?.playbackBlocked;
    buttons.share.hidden = staff || !room?.connected || !connected || !navigator.mediaDevices.getDisplayMedia;
    buttons.share.textContent = sharing ? 'Stop sharing' : 'Share screen';
    buttons.leave.hidden = !room?.answered;
    buttons.end.hidden = customerIdle || Boolean(invitation) || Boolean(room?.otherLeft) || (staff && Boolean(waiting));
    buttons.end.textContent = room ? waiting ? 'Cancel request' : !staff && pending ? 'Decline' : 'End call' : 'Close call controls';
    for (const button of [buttons.voice, buttons.video, buttons.request, buttons.join, buttons.share]) button.disabled = busy;
    camera.hidden = !connected || room?.mode !== 'video';
    screen.hidden = !staff || !connected || !room?.sharing;
    recording.update({ id: room?.id, enabled: connected && room?.recordingEnabled,
      recording: room?.recording, greeting: room?.consentGreeting, local: session?.device, remote: audio.srcObject });
    supervision.update(connected ? room?.supervision : undefined, session?.device);
  }

  function releaseMedia() {
    const active = session;
    session = undefined;
    stop(active?.device);
    stop(active?.display);
    active?.peer.close();
    audio.srcObject = camera.srcObject = screen.srcObject = null;
  }

  function end(note = '', action = 'end') {
    const target = scope;
    const id = room?.id;
    releaseMedia();
    opening = undefined;
    room = undefined;
    invitation = undefined;
    opened = busy = false;
    message = note;
    if (action && target && id) void request(target, { action, id }, true).catch(() => {});
    repaint();
    syncPolling();
  }

  function depart(note) {
    end(note, room?.answered ? 'leave' : 'end');
  }

  async function markReady(current) {
    if (current !== session || current.ready || !room || current.peer.connectionState !== 'connected') return;
    current.ready = true;
    try {
      const result = await request(current.target, { action: 'ready', id: room.id });
      if (current === session) { room = result; repaint(); }
    } catch {
      current.ready = false;
    }
  }

  function connect(target, stream) {
    const peer = new RTCPeerConnection({ iceServers: [] });
    const current = { peer, device: stream, target, revision: 0, remoteCamera: new MediaStream(),
      remoteScreen: new MediaStream() };
    session = current;
    camera.srcObject = current.remoteCamera;
    screen.srcObject = current.remoteScreen;
    peer.addEventListener('track', ({ track, transceiver }) => {
      if (current !== session) return;
      if (track.kind === 'audio') {
        audio.srcObject = new MediaStream([track]);
        void playAudio(current);
      } else {
        const display = peer.getTransceivers()[2] === transceiver;
        (display ? current.remoteScreen : current.remoteCamera).addTrack(track);
      }
    });
    peer.addEventListener('connectionstatechange', () => {
      if (current !== session) return;
      if (peer.connectionState === 'failed') depart('A direct connection to this browser could not be made.');
      else { void markReady(current); repaint(); }
    });
    return current;
  }

  async function playAudio(current) {
    try {
      await audio.play();
      if (current === session) current.playbackBlocked = false;
    } catch {
      if (current === session) current.playbackBlocked = true;
    }
    if (current === session) repaint();
  }

  async function begin(mode) {
    if (!scope || busy || (!staff && !room)) return;
    const target = scope;
    const invitation = room;
    const attempt = {};
    opening = attempt;
    message = '';
    busy = true;
    repaint();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mode === 'video' });
      if (opening !== attempt || (!staff && invitation !== room)) { stop(stream); return; }
      const current = connect(target, stream);
      const { peer } = current;
      if (staff) {
        peer.addTransceiver(stream.getAudioTracks()[0]);
        peer.addTransceiver(stream.getVideoTracks()[0] || 'video');
        peer.addTransceiver('video', { direction: 'recvonly' });
        await peer.setLocalDescription(await peer.createOffer());
        await iceComplete(peer);
        if (current !== session) return;
        const invited = await request(target, { action: 'invite', mode, id: invitation?.waiting ? invitation.id : undefined,
          offer: peer.localDescription });
        if (current !== session) {
          void request(target, { action: 'end', id: invited.id }, true).catch(() => {});
          return;
        }
        room = invited;
      } else {
        const joined = await request(target, { action: 'join', id: invitation.id });
        if (current !== session) return;
        room = joined;
        await peer.setRemoteDescription(joined.offer);
        const [microphone, video, display] = peer.getTransceivers();
        microphone.direction = 'sendrecv';
        await microphone.sender.replaceTrack(stream.getAudioTracks()[0]);
        video.direction = 'sendrecv';
        await video.sender.replaceTrack(stream.getVideoTracks()[0] || null);
        display.direction = 'sendonly';
        current.displaySender = display.sender;
        await peer.setLocalDescription(await peer.createAnswer());
        await iceComplete(peer);
        if (current !== session) return;
        const answered = await request(target, { action: 'answer', id: invitation.id, answer: peer.localDescription });
        if (current === session) room = answered;
      }
    } catch (error) {
      stop(stream);
      if (opening === attempt) {
        const denied = mode === 'video' ? 'Allow microphone and camera access to join the video call.'
          : 'Allow microphone access to join the voice call.';
        const detail = error.name === 'NotAllowedError' ? denied : error.message;
        if (session) end(detail);
        else message = detail;
      }
    } finally {
      if (opening === attempt) {
        opening = undefined;
        busy = false;
        repaint();
        syncPolling();
        if (repoke && scope && !refreshing) { repoke = false; void refresh(); }
      }
    }
  }

  async function stopSharing(current) {
    const display = current.display;
    if (!display) return;
    current.display = undefined;
    stop(display);
    repaint();
    await current.displaySender.replaceTrack(null);
    if (current === session && room) {
      const update = await request(current.target, { action: 'share', id: room.id, sharing: false, revision: ++current.revision });
      if (current === session) { room = update; repaint(); }
    }
  }

  async function toggleShare() {
    const current = session;
    if (!current || !room?.connected || busy) return;
    let display;
    busy = true;
    message = '';
    repaint();
    try {
      if (current.display) return await stopSharing(current);
      display = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
      if (current !== session) { stop(display); return; }
      const track = display.getVideoTracks()[0];
      current.display = display;
      await current.displaySender.replaceTrack(track);
      if (current !== session) return;
      track.addEventListener('ended', () => void stopSharing(current).catch(() => {}), { once: true });
      if (track.readyState === 'ended') return await stopSharing(current);
      const update = await request(current.target, { action: 'share', id: room.id, sharing: true, revision: ++current.revision });
      if (current === session && current.display === display) room = update;
    } catch {
      stop(display);
      if (current === session) {
        current.display = undefined;
        message = 'Screen sharing could not start. You can continue your call.';
      }
    } finally {
      if (current === session) {
        busy = false;
        repaint();
        syncPolling();
        if (repoke && scope && !refreshing) { repoke = false; void refresh(); }
      }
    }
  }

  function syncPolling() {
    const shouldPoll = Boolean(scope) && (!staff || opened || room || invitation || busy);
    if (shouldPoll && !timer) timer = setInterval(refresh, 1200);
    else if (!shouldPoll && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  async function refresh() {
    if (!scope || busy || refreshing) return;
    refreshing = true;
    const target = scope;
    const previous = room;
    try {
      const result = await request(target);
      if (target !== scope || busy || previous !== room) return;
      if (previous && !result) { end('Call ended.', null); return; }
      invitation = result?.participantInvitation;
      room = invitation ? undefined : result;
      const current = session;
      if (result?.otherLeft) releaseMedia();
      if (result?.answer && current) {
        await current.peer.setRemoteDescription(result.answer);
        if (current === session) {
          const connected = await request(target, { action: 'connected', id: result.id });
          if (current === session) room = connected;
        }
      }
      if (room && !previous) message = '';
      if (session) void markReady(session);
      repaint();
    } catch (error) {
      if (target === scope && (error.status === 401 || error.status === 404 || (room?.answer && session)))
        end('This call is no longer available.', null);
    } finally {
      refreshing = false;
      syncPolling();
      if (repoke && scope && !busy) { repoke = false; void refresh(); }
    }
  }

  inviteButton?.addEventListener('click', () => {
    opened = true;
    message = '';
    repaint();
    syncPolling();
    void refresh();
    (invitation ? buttons.invitation : room?.waiting ? buttons.join : room ? buttons.end : buttons.video).focus();
  });
  buttons.voice.addEventListener('click', () => void begin('voice'));
  buttons.video.addEventListener('click', () => void begin('video'));
  buttons.join.addEventListener('click', () => void begin(room?.mode));
  buttons.decline.addEventListener('click', async () => {
    const target = scope;
    const id = room?.id;
    if (!target || !id || busy) return;
    busy = true;
    repaint();
    try {
      await request(target, { action: 'decline_line', id });
      if (target === scope && room?.id === id) end('Call declined.', null);
    } catch (error) {
      if (target === scope) message = error.message;
    } finally {
      if (target === scope) {
        busy = false;
        repaint();
        syncPolling();
        if (repoke && scope && !refreshing) { repoke = false; void refresh(); }
      }
    }
  });
  buttons.invitation.addEventListener('click', () => { if (invitation) openInvitation?.(invitation.call); });
  buttons.add.addEventListener('click', () => {
    inviteForm.elements.teammate.replaceChildren(new Option('Choose a teammate', ''),
      ...teammates().map(teammate => new Option(teammate.name, teammate.id)));
    inviteForm.hidden = false;
    inviteForm.elements.teammate.focus();
  });
  inviteForm.addEventListener('submit', async event => {
    event.preventDefault();
    const target = scope;
    const id = room?.id;
    if (!target || !id || busy) return;
    busy = true;
    message = '';
    try {
      const result = await request(target, { action: 'invite_participant', id, teammate: Number(inviteForm.elements.teammate.value) });
      if (target === scope && room?.id === id) { room = result; inviteForm.hidden = true; }
    } catch (error) { if (target === scope) message = error.message; }
    finally {
      if (target === scope) {
        busy = false;
        repaint();
        syncPolling();
        if (repoke && scope && !refreshing) { repoke = false; void refresh(); }
      }
    }
  });
  async function queue() {
    const target = scope;
    if (!target || busy || room) return;
    busy = true;
    message = '';
    repaint();
    try {
      const result = await request(target, { action: 'request', mode: 'voice' });
      if (target === scope) room = result;
      else void request(target, { action: 'end', id: result.id }, true).catch(() => {});
    } catch (error) {
      // 403: the workspace turned call requests off after this Messenger loaded.
      if (error.status === 403) onRequestRefused?.();
      if (target === scope) message = error.message;
    } finally {
      if (target === scope) {
        busy = false;
        repaint();
        syncPolling();
        if (repoke && scope && !refreshing) { repoke = false; void refresh(); }
      }
    }
  }
  buttons.request.addEventListener('click', () => void queue());
  buttons.play.addEventListener('click', () => { if (session) void playAudio(session); });
  buttons.share.addEventListener('click', () => void toggleShare());
  buttons.leave.addEventListener('click', () => depart('You left the call.'));
  buttons.end.addEventListener('click', () => {
    const active = room;
    end(active ? 'Call ended.' : '');
    syncPolling();
    if (staff && inviteButton && !inviteButton.hidden) inviteButton.focus();
  });
  window.addEventListener('pagehide', () => depart());
  repaint();
  return {
    queue,
    poke() {
      if (!scope) return;
      if (refreshing || busy) { repoke = true; return; }
      void refresh();
    },
    select(url, headers = {}, options = {}) {
      if (scope?.url === url && scope?.headers.Authorization === headers.Authorization &&
        scope?.headers['X-Desk-User'] === headers['X-Desk-User']) {
        if (options.hasCall) {
          if (refreshing || busy) repoke = true;
          else void refresh();
        }
        return;
      }
      repoke = false;
      depart();
      clearInterval(timer);
      timer = undefined;
      scope = url ? { url, headers } : undefined;
      repaint();
      if (scope && (!staff || options.hasCall)) {
        syncPolling();
        if (refreshing || busy) repoke = true;
        else void refresh();
      }
    },
  };
}
