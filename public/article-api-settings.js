import { showSettingsEditor } from './workspace-settings.js';
export function initArticleApiSettings({ api, workspace, notice }) {
  const dialog = document.querySelector('#articles-api-dialog');
  const form = document.querySelector('#articles-api-form');
  const status = document.querySelector('#articles-api-status');
  const error = document.querySelector('#articles-api-error');
  const create = form.querySelector('[type="submit"]');
  const revoke = document.querySelector('#articles-api-revoke');
  const reveal = document.querySelector('#articles-api-reveal');
  const secret = document.querySelector('#articles-api-secret');
  let details;
  let generation = 0;
  const path = () => `/api/workspaces/${workspace().id}/articles-key`;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function draw() {
    status.textContent = details
      ? `Active key ending in ${details.lastFour} with ${details.scope === 'read' ? 'read-only' : 'read and write'} access.`
      : 'No key yet. Choose the permissions, then Generate key.';
    status.dataset.state = details ? 'active' : 'off';
    form.elements.scope.value = details?.scope ?? 'read';
    create.textContent = details ? 'Rotate key' : 'Generate key';
    revoke.hidden = !details;
    form.hidden = false;
  }

  async function open() {
    if (workspace()?.role !== 'owner' || dialog.open) return;
    const current = ++generation;
    form.hidden = true;
    form.inert = false;
    status.textContent = 'Loading key status…';
    delete status.dataset.state;
    showError();
    const apiOrigin = document.documentElement.dataset.apiOrigin || location.origin;
    document.querySelector('#articles-api-base').textContent = `${apiOrigin}/api/articles`;
    document.querySelector('#articles-api-example').textContent = `GET ${apiOrigin}/api/articles\nAuthorization: Bearer <articles-api-key>`;
    showSettingsEditor(dialog);
    try {
      const result = await api(path());
      if (current !== generation || !dialog.open) return;
      details = result.key;
      draw();
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    }
  }

  async function change(method, payload) {
    const current = generation;
    const endpoint = path();
    form.inert = true;
    showError();
    try {
      const result = await api(endpoint, method, payload);
      if (current !== generation || !dialog.open) return;
      const { key, ...metadata } = result;
      details = key ? metadata : null;
      secret.value = key ?? '';
      reveal.hidden = !key;
      draw();
      notice(key ? 'Articles API key saved.' : 'Articles API key revoked.');
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    } finally {
      if (current === generation) {
        form.inert = false;
        if (dialog.open && !reveal.hidden) secret.select();
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (details && !window.confirm('Rotate the key and end access for integrations using it?')) return;
    change('POST', { rotate: Boolean(details), scope: form.elements.scope.value });
  });
  revoke.addEventListener('click', () => {
    if (window.confirm('Revoke the key and end access for integrations using it?')) change('DELETE');
  });
  document.querySelector('#articles-api-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(secret.value);
      notice('Articles API key copied.');
    } catch {
      secret.select();
      showError('Copy the selected key with your keyboard.');
    }
  });
  dialog.addEventListener('close', () => {
    secret.value = '';
    reveal.hidden = true;
  });
  return { open, close: () => { if (dialog.open) dialog.close(); } };
}
