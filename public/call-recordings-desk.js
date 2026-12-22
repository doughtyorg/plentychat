const $ = selector => document.querySelector(selector);
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export function initCallRecordingsDesk(api) {
  const button = $('#thread-call-recordings');
  const dialog = $('#call-recordings');
  const selection = $('#call-recording-select');
  const status = $('#call-recordings-status');
  const details = $('#call-recording-details');
  const consent = $('#call-recording-consent');
  const player = $('#call-recording-player');
  const form = $('#call-transcript');
  let scope;
  let records = [];

  function reset() {
    player.pause();
    player.removeAttribute('src');
    player.load();
    details.hidden = true;
    selection.replaceChildren();
    records = [];
    form.reset();
  }

  function showRecording() {
    const entry = records.find(record => record.id === selection.value);
    if (!scope || !entry) return;
    player.src = scope + '/' + entry.id + '/audio';
    form.elements.transcript.value = entry.transcript;
    consent.textContent = 'Both participants agreed before recording began. Started ' + stamp.format(entry.startedAt) + '.';
    status.textContent = '';
    details.hidden = false;
  }

  button.addEventListener('click', async () => {
    if (!scope) return;
    const target = scope;
    reset();
    status.textContent = 'Loading call recordings…';
    dialog.showModal();
    try {
      const result = await api(target);
      if (target !== scope || !dialog.open) return;
      records = result.recordings;
      for (const entry of records) selection.add(new Option(stamp.format(entry.startedAt), entry.id));
      selection.disabled = !records.length;
      if (records.length) showRecording();
      else status.textContent = 'No recordings are available for this conversation.';
    } catch (error) { if (scope === target && dialog.open) status.textContent = error.message; }
  });
  selection.addEventListener('change', showRecording);
  dialog.addEventListener('close', reset);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const target = scope;
    const id = selection.value;
    const button = form.querySelector('button');
    if (!target || !id || button.disabled) return;
    button.disabled = true;
    try {
      const saved = await api(target + '/' + id, 'PATCH', { transcript: form.elements.transcript.value });
      if (target !== scope || !dialog.open) return;
      const record = records.find(entry => entry.id === id);
      if (record) record.transcript = saved.transcript;
      if (selection.value === id) {
        form.elements.transcript.value = saved.transcript;
        status.textContent = 'Transcript saved.';
      }
    } catch (error) { if (scope === target && dialog.open) status.textContent = error.message; }
    finally { button.disabled = false; }
  });
  return {
    select(url) {
      if (scope === url) return;
      if (dialog.open) dialog.close();
      scope = url;
      button.hidden = !scope;
    },
  };
}
