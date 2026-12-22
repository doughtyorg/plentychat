const mime = 'audio/webm;codecs=opus';
const byteLimit = 12 * 1024 * 1024;
const timeLimit = 15 * 60_000;

export function initCallRecording(panel, { staff, signal, upload }) {
  const supported = !staff || Boolean(window.AudioContext && window.MediaRecorder?.isTypeSupported(mime));
  panel.innerHTML = `
    <p data-recording-status role="status"></p>
    <div class="messenger-call-actions">
      <button data-record="request" class="button" type="button">Consent to and request recording</button>
      <button data-record="agree" class="button" type="button">Allow audio recording</button>
      <button data-record="start" class="button" type="button">Start recording</button>
      <button data-record="save" class="button" type="button">Stop and save recording</button>
      <button data-record="withdraw" class="button" type="button">Withdraw recording consent</button>
    </div>`;
  const status = panel.querySelector('[data-recording-status]');
  const controls = Object.fromEntries([...panel.querySelectorAll('[data-record]')].map(button => [button.dataset.record, button]));
  let active = {};
  let capture;
  let busy = false;
  let message = '';

  function render() {
    const { enabled, recording, greeting } = active;
    const pending = recording && !recording.agreed;
    const canEnable = supported && enabled;
    panel.hidden = !canEnable || (!staff && !recording && !message);
    controls.request.hidden = !staff || Boolean(recording);
    controls.agree.hidden = staff || !pending;
    controls.start.hidden = !staff || !recording?.agreed || recording.active || recording.saved;
    controls.save.hidden = !staff || !capture?.recorder || !recording?.active;
    controls.withdraw.hidden = !recording || recording.saved;
    controls.withdraw.textContent = !staff && pending ? 'Decline recording' : 'Withdraw recording consent';
    for (const control of Object.values(controls)) control.disabled = busy;
    const copy = message || (recording?.saved ? 'Audio recording saved.' : recording?.active ? 'Audio is being recorded.'
      : pending ? staff ? 'Waiting for the customer to agree to audio recording.' : greeting
      : recording?.agreed ? 'Both participants agreed to audio recording.' : '');
    if (status.textContent !== copy) status.textContent = copy;
    status.hidden = !copy;
  }

  function release(current) {
    clearTimeout(current.timer);
    if (current.recorder?.state === 'recording') current.recorder.stop();
    current.context.close().catch(() => {});
  }

  function discard(current) {
    if (!current) return;
    if (capture === current) { capture = undefined; busy = false; }
    current.chunks.length = 0;
    release(current);
  }

  async function action(name) {
    if (busy || !active.enabled) return;
    const snapshot = active.recording;
    message = '';
    if (name === 'withdraw') discard(capture);
    busy = true;
    render();
    try {
      await signal('record_' + name, snapshot?.key);
      if (name === 'withdraw')
        message = !staff && !snapshot?.agreed ? 'Recording request declined.' : 'Audio recording consent withdrawn.';
    } catch (error) {
      message = error.message;
    } finally {
      busy = false;
      render();
    }
  }

  function stopAndSave() {
    if (!capture?.recorder || busy) return;
    capture.save = true;
    busy = true;
    message = 'Saving audio recording…';
    render();
    if (capture.recorder.state === 'recording') capture.recorder.stop();
  }

  async function finish(current) {
    const bytes = new Blob(current.chunks, { type: 'audio/webm' });
    release(current);
    current.chunks.length = 0;
    if (current !== capture || !current.save) return;
    try {
      if (bytes.size > byteLimit) throw new Error('This audio recording exceeds 12 MiB.');
      await upload(bytes, current.key);
      message = 'Audio recording saved.';
    } catch (error) {
      message = error.message;
      void signal('record_withdraw', current.key).catch(() => {});
    } finally {
      if (capture === current) capture = undefined;
      busy = false;
      render();
    }
  }

  async function start() {
    const { enabled, recording, local, remote } = active;
    if (!enabled || !recording?.agreed || recording.active || recording.saved || busy || !local || !remote) return;
    let current;
    busy = true;
    message = '';
    render();
    try {
      const context = new AudioContext();
      current = { key: recording.key, context, chunks: [], size: 0 };
      capture = current;
      await Promise.all([context.resume(), signal('record_start', current.key)]);
      if (capture !== current || !active.recording?.active) { discard(current); return; }
      const dest = context.createMediaStreamDestination();
      context.createMediaStreamSource(local).connect(dest);
      context.createMediaStreamSource(remote).connect(dest);
      const recorder = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 64_000 });
      current.recorder = recorder;
      recorder.addEventListener('dataavailable', ({ data }) => {
        if (current !== capture || !data.size) return;
        current.size += data.size;
        if (current.size > byteLimit) {
          discard(current);
          message = 'The recording reached its 12 MiB limit and was discarded.';
          void signal('record_withdraw', current.key).catch(() => {});
          render();
        } else current.chunks.push(data);
      });
      recorder.addEventListener('stop', () => void finish(current), { once: true });
      recorder.addEventListener('error', () => {
        if (current !== capture) return;
        discard(current);
        message = 'Audio recording stopped and was discarded.';
        void signal('record_withdraw', current.key).catch(() => {});
        render();
      }, { once: true });
      recorder.start(750);
      current.timer = setTimeout(stopAndSave, timeLimit);
    } catch (error) {
      discard(current);
      message = error.message;
      if (current) void signal('record_withdraw', current.key).catch(() => {});
    } finally {
      busy = false;
      render();
    }
  }

  for (const name of ['request', 'agree', 'withdraw']) controls[name].addEventListener('click', () => void action(name));
  controls.start.addEventListener('click', () => void start());
  controls.save.addEventListener('click', stopAndSave);
  render();
  return {
    update(state) {
      const before = active;
      active = state;
      if (before.id !== active.id || (active.recording?.key && active.recording.key !== before.recording?.key)) message = '';
      if (capture && (!active.enabled || active.recording?.key !== capture.key)) discard(capture);
      render();
    },
  };
}
