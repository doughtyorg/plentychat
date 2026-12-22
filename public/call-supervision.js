export function iceComplete(peer) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', update);
      resolve();
    }
    function update() {
      if (peer.iceGatheringState === 'complete') finish();
    }
    const timer = setTimeout(finish, 6500);
    peer.addEventListener('icegatheringstatechange', update);
  });
}

const modes = { observe: 'Observe', coach: 'Coach teammate', join: 'Join call' };
const roles = ['agent', 'customer'];
const direction = (role, mode) => mode === 'join' || (role === 'agent' && mode === 'coach');
const peerConnection = () => new RTCPeerConnection({ iceServers: [] });

function media(element, track) {
  element.srcObject = track ? new MediaStream([track]) : null;
  if (track) return element.play();
}

export function initSupervisedCall(panel, { staff, signal }) {
  const role = staff ? 'agent' : 'customer';
  panel.innerHTML = `
    <p data-supervision-status role="status"></p>
    <div class="messenger-call-actions">
      <button class="button" type="button" data-supervision-allow>Allow supervision</button>
      <button class="button" type="button" data-supervision-remove>Decline supervision</button>
      <button class="button" type="button" data-supervision-play hidden>Play supervisor audio</button>
    </div>
    <audio autoplay></audio>`;
  const status = panel.querySelector('[data-supervision-status]');
  const allow = panel.querySelector('[data-supervision-allow]');
  const remove = panel.querySelector('[data-supervision-remove]');
  const play = panel.querySelector('[data-supervision-play]');
  const audio = panel.querySelector('audio');
  let session;
  let peer;
  let action = false;
  let pending;
  let skipped;
  let error = '';

  function closeMedia() {
    const current = peer;
    peer = undefined;
    current?.close();
    media(audio);
    play.hidden = true;
  }

  function render() {
    panel.hidden = !session;
    if (!session) return;
    const guest = session.kind === 'guest';
    let message = error;
    if (!message && !session.consented)
      message = guest ? 'Support invited ' + session.name + ' to join. They can hear and speak to both participants.'
        : session.name + ' would like to supervise this call. They can listen and may speak to one or both participants.';
    if (!message && !session.active) message = guest ? 'Waiting for the teammate to join.' : 'Waiting for the other participant to allow supervision.';
    if (!message && guest) message = session.name + (session.joined ? ' joined the call.' : ' is joining the call.');
    if (!message) message = 'Supervisor present. ' + (session.mode === 'join' ? 'Both participants can hear the supervisor.'
      : 'coach' === session.mode ? 'Only the teammate can hear private coaching.' : 'The supervisor is listening with their microphone off.');
    if (status.textContent !== message) status.textContent = message;
    allow.hidden = session.consented;
    allow.textContent = guest ? 'Allow teammate to join' : 'Allow supervision';
    allow.disabled = remove.disabled = action;
    remove.textContent = guest ? session.consented ? 'Remove teammate' : 'Decline teammate'
      : session.consented ? 'Remove supervisor' : 'Decline supervision';
    play.textContent = guest ? 'Play added teammate audio' : 'Play supervisor audio';
  }

  async function choose(agree) {
    const current = session;
    if (!current || action) return;
    action = true;
    error = '';
    if (!agree) {
      skipped = current.id;
      closeMedia();
    }
    render();
    try {
      await signal(agree ? 'supervise_allow' : 'supervise_remove', { supervision: current.id });
    } catch (exception) { error = exception.message; }
    finally { action = false; render(); }
  }

  async function answer(snapshot, track) {
    const current = peerConnection();
    peer = current;
    pending = snapshot.revision;
    const canHear = direction(role, snapshot.mode);
    current.addEventListener('track', ({ track: remote }) => {
      if (peer !== current || !canHear || remote.kind !== 'audio') return;
      media(audio, remote).catch(() => { if (peer === current) play.hidden = false; });
    });
    try {
      await current.setRemoteDescription(snapshot.offer);
      const [transceiver] = current.getTransceivers();
      transceiver.direction = canHear ? 'sendrecv' : 'sendonly';
      await transceiver.sender.replaceTrack(track);
      await current.setLocalDescription(await current.createAnswer());
      await iceComplete(current);
      if (peer !== current) return;
      await signal('supervise_answer', { supervision: snapshot.id, revision: snapshot.revision, answer: current.localDescription });
    } catch (exception) {
      if (peer === current) {
        closeMedia();
        error = exception.message;
        render();
      }
    } finally {
      if (pending === snapshot.revision) pending = undefined;
    }
  }

  allow.addEventListener('click', () => void choose(true));
  remove.addEventListener('click', () => void choose(false));
  play.addEventListener('click', async () => {
    try { await audio.play(); play.hidden = true; } catch (exception) { error = exception.message; render(); }
  });

  return {
    update(snapshot, liveStream) {
      if (session?.id !== snapshot?.id || session?.revision !== snapshot?.revision) {
        closeMedia();
        pending = undefined;
        error = '';
        if (session?.id !== snapshot?.id) skipped = undefined;
      }
      session = snapshot;
      const track = liveStream?.getAudioTracks()[0];
      if (snapshot?.offer && track && !peer && !pending && snapshot.id !== skipped)
        void answer(snapshot, track);
      render();
    },
  };
}

export function initCallSupervisor(api) {
  if (!window.isSecureContext || !window.RTCPeerConnection || !navigator.mediaDevices?.getUserMedia) return null;
  const dialog = document.querySelector('#call-supervision');
  const title = dialog.querySelector('h2');
  const dismiss = dialog.querySelector('[aria-label="Stop supervision"]');
  const status = dialog.querySelector('[data-supervision-status]');
  const request = dialog.querySelector('[data-supervision-request]');
  const controls = [...dialog.querySelectorAll('[data-supervision-mode]')];
  const players = Object.fromEntries(roles.map(role => [role, dialog.querySelector(`[data-supervision-${role}]`)]));
  const browser = crypto.randomUUID();
  let scope;
  let session;
  let links = {};
  let stream;
  let timer;
  let busy = false;
  let polling = false;
  let error = '';
  let turn = 0;
  let invited = false;
  let guestReported = false;

  function clearAudio() {
    for (const link of Object.values(links)) link.peer.close();
    for (const player of Object.values(players)) media(player);
    for (const track of stream?.getTracks() || []) track.stop();
    links = {};
    stream = undefined;
  }

  function render() {
    let copy = error;
    if (!copy && invited) copy = guestReported ? 'You joined the call.'
      : session?.accepted ? 'Connecting your audio…'
      : session?.active ? 'The customer approved. Join when you are ready.' : 'Waiting for the customer to approve.';
    if (!copy) copy = session?.active ? modes[session.mode] : session
      ? 'Waiting for both participants to allow supervision.' : 'Both call participants must allow supervision before you can listen.';
    if (status.textContent !== copy) status.textContent = copy;
    request.textContent = invited ? 'Join as invited teammate' : 'Request supervision';
    request.hidden = invited ? Boolean(session?.accepted) : Boolean(session);
    request.disabled = busy || (invited && !session?.active);
    for (const button of controls) {
      button.hidden = invited;
      button.disabled = !session?.active || busy;
      button.setAttribute('aria-pressed', String(Boolean(session?.active && session.mode === button.dataset.supervisionMode)));
    }
  }

  const post = (target, body) => api(target, 'POST', body);

  async function offer(role, snapshot, target) {
    const peer = peerConnection();
    const link = { peer };
    links[role] = link;
    const track = direction(role, snapshot.mode) ? stream?.getAudioTracks()[0] : undefined;
    peer.addTransceiver(track || 'audio', { direction: direction(role, snapshot.mode) ? 'sendrecv' : 'recvonly' });
    peer.addEventListener('track', ({ track: remote }) => {
      if (links[role] === link && remote.kind === 'audio') void media(players[role], remote).catch(() => {});
    });
    await peer.setLocalDescription(await peer.createOffer());
    await iceComplete(peer);
    if (scope === target && links[role] === link) await post(target, { action: 'offer', id: snapshot.id, role,
      revision: snapshot.revision, offer: peer.localDescription });
  }

  async function refresh() {
    if (!scope || polling || busy || (!session && !invited)) return;
    const target = scope;
    const version = turn;
    polling = true;
    try {
      const result = await api(target);
      if (scope !== target || version !== turn || busy) return;
      if (!result) {
        clearAudio();
        session = undefined;
        error = invited ? 'This call invitation ended.' : 'Supervision ended.';
        render();
        return;
      }
      session = result;
      if (session.active && session.accepted) {
        await Promise.all(roles.filter(role => !links[role]).map(role => offer(role, result, target)));
        for (const role of roles) {
          if (scope !== target || version !== turn) return;
          const link = links[role];
          const answer = result.answers[role];
          if (!answer || !link || link.answer) continue;
          await link.peer.setRemoteDescription(answer);
          link.answer = true;
          if (scope === target && version === turn)
            await post(target, { action: 'received', id: result.id, role, revision: result.revision });
        }
        if (invited && !guestReported && scope === target && version === turn &&
            roles.every(role => links[role]?.answer && links[role].peer.connectionState === 'connected')) {
          await post(target, { action: 'guest_connected', id: result.id });
          if (scope === target && version === turn) guestReported = true;
        }
      }
    } catch (exception) {
      if (scope === target && version === turn) {
        clearAudio();
        if (session) void post(target, { action: 'stop', id: session.id }).catch(() => {});
        session = undefined;
        const ended = exception.status === 404 || exception.status === 409;
        error = ended ? (invited ? 'This call invitation ended.' : 'Supervision ended.') : exception.message;
      }
    } finally {
      polling = false;
      render();
    }
  }

  request.addEventListener('click', async () => {
    if (!scope || busy || (invited ? !session?.active || session.accepted : session)) return;
    const target = scope;
    busy = true;
    error = '';
    render();
    let microphone;
    try {
      if (invited) microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (scope !== target) return;
      const result = await post(target, { action: 'request' });
      if (scope === target) { session = result; stream = microphone; microphone = undefined; }
      else void post(target, { action: 'stop', id: result.id }).catch(() => {});
    } catch (exception) { if (scope === target) error = exception.message; }
    finally {
      for (const track of microphone?.getTracks() || []) track.stop();
      busy = false;
      render();
      void refresh();
    }
  });

  async function changeMode(mode) {
    if (!session?.active || busy || mode === session.mode) return;
    const target = scope;
    const before = session;
    busy = true;
    turn++;
    error = '';
    render();
    // Retire both directions before negotiating any replacement paths.
    clearAudio();
    let microphone;
    try {
      if (mode !== 'observe') microphone = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (scope !== target || session !== before) return;
      session = await post(target, { action: 'mode', id: before.id, mode });
      if (scope !== target) return;
      stream = microphone;
      microphone = undefined;
    } catch (exception) {
      if (scope === target) {
        error = exception.message;
        session = await post(target, { action: 'mode', id: before.id, mode: 'observe' }).catch(() => undefined);
      }
    } finally {
      for (const track of microphone?.getTracks() || []) track.stop();
      busy = false;
      render();
      void refresh();
    }
  }
  for (const button of controls) button.addEventListener('click', () => void changeMode(button.dataset.supervisionMode));

  function close() {
    const target = scope;
    const current = session;
    scope = session = undefined;
    turn++;
    clearInterval(timer);
    clearAudio();
    if (target && current) void post(target, { action: 'stop', id: current.id }).catch(() => {});
  }

  dialog.addEventListener('close', close);
  window.addEventListener('pagehide', close);
  return {
    open(workspace, call, asGuest = false) {
      if (dialog.open) return;
      invited = asGuest;
      guestReported = false;
      title.textContent = invited ? 'Join Messenger call' : 'Call supervision';
      dismiss.setAttribute('aria-label', invited ? 'Leave added call' : 'Stop supervision');
      scope = '/api/workspaces/' + workspace + (invited ? '/inbox/calls/' + call + '/participation' : '/reports/calls/' + call + '/supervision') +
        '?peer=' + browser;
      error = '';
      render();
      dialog.showModal();
      timer = setInterval(refresh, 1000);
      void refresh();
    },
  };
}
