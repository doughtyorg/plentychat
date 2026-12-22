import { showSettingsEditor } from './workspace-settings.js';
export function initMessengerAgentProfile({ api, getWorkspace, notice }) {
  const dialog = document.querySelector('#messenger-agent-dialog');
  const form = document.querySelector('#messenger-agent-form');
  const field = form.elements.alias;
  const submit = form.querySelector('[type="submit"]');
  const error = document.querySelector('#messenger-agent-error');
  let sequence = 0;

  async function request(save) {
    const workspace = getWorkspace();
    if (!workspace) return;
    const requestId = ++sequence;
    const endpoint = `/api/workspaces/${workspace.id}/messenger/agent-profile`;
    field.disabled = submit.disabled = true;
    error.hidden = true;
    try {
      const { alias } = await api(endpoint, save ? 'PATCH' : 'GET', save ? { alias: field.value } : undefined);
      if (sequence !== requestId) return;
      field.value = alias;
      if (save) {
        if (dialog.matches(':modal')) dialog.close();
        notice('Messenger display name saved.');
      }
    } catch (err) {
      if (sequence !== requestId) return;
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      if (sequence === requestId) {
        field.disabled = submit.disabled = false;
        if (!save) field.focus();
      }
    }
  }

  document.querySelector('#open-messenger-agent-profile').addEventListener('click', () => {
    if (!getWorkspace() || dialog.open) return;
    form.reset();
    showSettingsEditor(dialog);
    request(false);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    request(true);
  });
  dialog.addEventListener('close', () => sequence++);
  return { close() { if (dialog.open) dialog.close(); } };
}
