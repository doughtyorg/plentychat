import { showSettingsEditor } from './workspace-settings.js';
export function initDeploymentLocation({ api, workspace }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#deployment-location-dialog');
  const value = $('#deployment-location-value');
  const error = $('#deployment-location-error');
  const details = $('#deployment-location-details');

  async function open() {
    const current = workspace();
    if (current?.role !== 'owner' || dialog.open) return;
    error.hidden = details.hidden = $('#deployment-location-mode').hidden = true;
    value.textContent = 'Loading deployment information…';
    showSettingsEditor(dialog);
    try {
      const location = await api(`/api/workspaces/${current.id}/deployment-location`);
      if (workspace() !== current || !dialog.open) return;
      value.textContent = location.provenance === 'operator' ? `Operator-declared location · ${location.region}` : 'The operator has not declared a deployment location.';
      $('#deployment-location-mode').textContent = location.rehearsal ? 'Read-only rehearsal installation' : 'This location applies to the entire installation.';
      details.hidden = $('#deployment-location-mode').hidden = false;
    } catch (problem) {
      if (workspace() !== current || !dialog.open) return;
      value.textContent = '';
      error.textContent = problem.message;
      error.hidden = false;
    }
  }

  return { open, close() { if (dialog.open) dialog.close(); } };
}
