import { showSettingsEditor } from './workspace-settings.js';
export function initDemoOAuth({ api, workspace }) {
  const dialog = document.querySelector('#demo-oauth-dialog');
  const status = dialog.querySelector('#demo-oauth-status');
  const error = dialog.querySelector('#demo-oauth-error');
  const revoke = dialog.querySelector('#demo-oauth-revoke');
  let selection;

  async function load(removing = false) {
    const key = selection;
    revoke.disabled = true;
    error.hidden = true;
    try {
      const data = await api(`/api/workspaces/${key.id}/demo-oauth`, removing ? 'DELETE' : 'GET');
      if (selection !== key || workspace() !== key || !dialog.open) return;
      revoke.hidden = !data.expiresAt && !data.pending;
      status.dataset.state = removing || !data.configured ? 'off' : data.expiresAt ? 'active' : data.pending ? 'pending' : 'off';
      status.textContent = !data.configured ? 'No test app is registered here yet. Follow step 1 below, then open PlentyChat at http://localhost.' :
        removing ? 'App access revoked for this workspace.' : data.expiresAt ?
          `${data.name} can read test contacts until ${new Date(data.expiresAt).toLocaleTimeString()}.` :
          data.pending ? `${data.name} was approved and is waiting to swap its code for a token (step 4).` :
            `${data.name} isn’t connected yet. Start the install from your test app (step 2).`;
    } catch (problem) {
      if (selection !== key || workspace() !== key || !dialog.open) return;
      error.textContent = problem.message;
      error.hidden = false;
    } finally { revoke.disabled = false; }
  }

  function open() {
    selection = workspace();
    if (!selection || dialog.open) return;
    status.textContent = 'Checking application access…';
    delete status.dataset.state;
    revoke.hidden = true;
    dialog.querySelector('#demo-oauth-authorize-url').textContent = `${location.origin}/oauth/authorize`;
    dialog.querySelector('#demo-oauth-token-url').textContent = `${location.origin}/oauth/token`;
    dialog.querySelector('#demo-oauth-contacts-url').textContent = `${location.origin}/oauth/workspaces/${selection.id}/contacts`;
    showSettingsEditor(dialog);
    void load();
  }

  revoke.addEventListener('click', () => void load(true));
  dialog.addEventListener('close', () => { if (!dialog.open) selection = null; });
  return { open, close() { if (dialog.open) dialog.close(); } };
}
