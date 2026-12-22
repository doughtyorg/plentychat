const mime = 'audio/webm;codecs=opus';
const maxBytes = 6 * 1024 * 1024;
const maxTime = 5 * 60_000;
const $ = selector => document.querySelector(selector);

export function relayVoiceBody(message, path, escape) {
  if (!message.voiceNote) return '';
  const transcript = message.voiceNote.transcript;
  return `<div class="relay-voice-message">
    <audio controls preload="none" src="${escape(path + '/voice-notes/' + message.id)}" aria-label="WhatsApp voice note"></audio>
    ${transcript ? `<details><summary>Manual transcript</summary><p>${escape(transcript)}</p></details>` : ''}
  </div>`;
}

export function initRelayVoiceNotes(onSent) {
  const open = $('#open-relay-voice-note');
  const dialog = $('#relay-voice-note');
  const status = $('#relay-voice-status');
  const start = $('#relay-voice-start');
  const pause = $('#relay-voice-pause');
  const stop = $('#relay-voice-stop');
  const discard = $('#relay-voice-discard');
  const preview = $('#relay-voice-preview');
  const form = $('#relay-voice-form');
  const send = form.querySelector('[type=submit]');
  const supported = Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder?.isTypeSupported(mime));
  let scope;
  let requesting = false;
  let take;
  let draft;
  let posting = false;
  let serial = 0;

  function paint(message) {
    if (message !== undefined) status.textContent = message;
    const state = take?.recorder.state;
    start.hidden = Boolean(take || draft);
    start.disabled = requesting;
    pause.hidden = stop.hidden = !state || state === 'inactive';
    pause.textContent = state === 'paused' ? 'Resume recording' : 'Pause recording';
    preview.hidden = form.hidden = discard.hidden = !draft;
    send.disabled = discard.disabled = posting;
  }

  function stopMedia(recording) {
    if (!recording) return;
    clearTimeout(recording.timer);
    for (const track of recording.stream.getTracks()) track.stop();
  }

  function finishTake(recording) {
    if (!recording || take !== recording) return;
    if (recording.recorder.state !== 'inactive') recording.recorder.stop();
    stopMedia(recording);
    paint('Preparing your preview…');
  }

  function reset() {
    serial++;
    requesting = posting = false;
    const recording = take;
    take = undefined;
    if (recording && recording.recorder.state !== 'inactive') recording.recorder.stop();
    stopMedia(recording);
    if (draft) {
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      URL.revokeObjectURL(draft.url);
      draft = undefined;
    }
    form.reset();
    paint('Start recording when you are ready.');
  }

  open.addEventListener('click', () => {
    if (!scope || dialog.open) return;
    reset();
    dialog.showModal();
  });
  dialog.addEventListener('close', reset);
  window.addEventListener('pagehide', reset);
  discard.addEventListener('click', () => { reset(); start.focus(); });
  start.addEventListener('click', async () => {
    if (!scope || !dialog.open || requesting || take || draft) return;
    const request = ++serial;
    requesting = true;
    paint('Requesting microphone access…');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (request !== serial || !dialog.open || !scope) return;
      const recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 64_000 });
      const current = { recorder, stream, chunks: [], size: 0, requestId: crypto.randomUUID() };
      take = current;
      stream = undefined;
      recorder.addEventListener('dataavailable', ({ data }) => {
        if (take !== current || !data.size) return;
        current.size += data.size;
        if (current.size > maxBytes) {
          reset();
          paint('The recording reached its 6 MiB limit. Record a shorter reply.');
          return;
        }
        current.chunks.push(data);
      });
      recorder.addEventListener('stop', () => {
        if (take !== current) return;
        stopMedia(current);
        take = undefined;
        const audio = new Blob(current.chunks, { type: 'audio/webm' });
        if (audio.size < 96) { paint('There was no audio. Try recording again.'); return; }
        draft = { audio, url: URL.createObjectURL(audio), requestId: current.requestId };
        preview.src = draft.url;
        paint('Listen to the recording before sending.');
        preview.focus({ preventScroll: true });
      });
      recorder.addEventListener('pause', () => { if (take === current) paint('Recording paused.'); });
      recorder.addEventListener('resume', () => { if (take === current) paint('Recording audio.'); });
      recorder.addEventListener('error', () => {
        if (take !== current) return;
        reset();
        paint('Recording stopped. Try again.');
      }, { once: true });
      recorder.start(500);
      current.timer = setTimeout(() => finishTake(current), maxTime);
      paint('Recording audio.');
    } catch {
      if (request === serial) {
        reset();
        paint('Microphone unavailable. Check browser access and try again.');
      }
    } finally {
      for (const track of stream?.getTracks() || []) track.stop();
      if (request === serial) { requesting = false; paint(); }
    }
  });
  pause.addEventListener('click', () => {
    const recorder = take?.recorder;
    if (recorder?.state === 'recording') recorder.pause();
    else if (recorder?.state === 'paused') recorder.resume();
  });
  stop.addEventListener('click', () => finishTake(take));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const target = scope;
    const item = draft;
    const version = serial;
    if (!target || !item || posting) return;
    posting = true;
    paint('Sending voice note…');
    const body = new FormData(form);
    body.append('audio', item.audio, 'voice-note.webm');
    body.append('requestId', item.requestId);
    try {
      const response = await fetch(target.url, { method: 'POST', body, headers: { 'X-Desk-User': target.user },
        signal: AbortSignal.timeout(30_000) });
      const data = await response.json();
      if (target !== scope || version !== serial) return;
      if (!response.ok) throw new Error(data.error || 'Could not send your voice note.');
      dialog.close();
      onSent(data);
    } catch (error) {
      if (target === scope && version === serial) paint(error.message);
    } finally {
      if (target === scope && version === serial) { posting = false; paint(); }
    }
  });

  return {
    select(url, user, busy) {
      const available = supported && url;
      const same = scope?.url === available && scope?.user === user;
      open.hidden = !available;
      open.disabled = Boolean(busy);
      if (same) return;
      scope = available ? { url, user } : undefined;
      if (dialog.open) dialog.close();
    },
  };
}
