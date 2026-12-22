export function initSurveyEmailSettings({ api }) {
  const dialog = document.querySelector('#survey-email-dialog');
  const form = document.querySelector('#survey-email-form');
  const result = document.querySelector('#survey-email-results');
  const preview = document.querySelector('#survey-email-preview');
  const download = document.querySelector('#survey-email-download');
  const error = document.querySelector('#survey-email-error');
  const submit = form.querySelector('[type="submit"]');
  let endpoint;
  let generation = 0;

  function open(path) {
    if (!path || dialog.open) return;
    endpoint = path;
    generation++;
    form.reset();
    submit.disabled = false;
    result.hidden = error.hidden = true;
    preview.removeAttribute('href');
    download.removeAttribute('href');
    dialog.showModal();
    form.elements.email.focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = generation;
    submit.disabled = true;
    error.hidden = result.hidden = true;
    try {
      const data = await api(endpoint, 'POST', { email: form.elements.email.value.trim() });
      if (generation !== current || !dialog.open) return;
      preview.href = data.href;
      download.href = data.download;
      result.hidden = false;
      preview.focus();
    } catch (failure) {
      if (generation === current && dialog.open) {
        error.textContent = failure.message;
        error.hidden = false;
      }
    } finally {
      if (generation === current && dialog.open) submit.disabled = false;
    }
  });
  return { open, close: () => { if (dialog.open) dialog.close(); } };
}
