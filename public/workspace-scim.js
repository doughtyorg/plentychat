import { showSettingsEditor } from './workspace-settings.js';
const options = new Map([['none', 'No workspace access'], ['limited', 'Member · Limited seat'], ['full', 'Member · Full seat'], ['owner', 'Owner · Full seat']]);

export function initWorkspaceScim({ api, workspace }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#workspace-scim-dialog');
  const status = $('#workspace-scim-status');
  const error = $('#workspace-scim-error');
  const groups = $('#workspace-scim-groups');
  const create = $('#workspace-scim-key');
  const revoke = $('#workspace-scim-revoke');
  const secret = $('#workspace-scim-secret');
  const secretLabel = $('#workspace-scim-secret-label');
  const badge = $('#workspace-scim-badge');
  let scope;

  function feedback(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function render(data) {
    $('#workspace-scim-endpoint').value = data.endpoint;
    create.textContent = data.credential ? 'Rotate credential' : 'Create credential';
    revoke.hidden = !data.credential;
    status.textContent = data.credential ? `Provisioning credential ending in ${data.credential.lastFour} is active.` : 'No active credential. Choose Create credential to connect your identity provider.';
    badge.hidden = false;
    badge.textContent = data.credential ? 'Active' : 'Not connected';
    badge.className = data.credential ? 'badge green badge-dot' : 'badge';
    groups.replaceChildren();
    if (!data.groups.length) {
      const empty = document.createElement('p');
      empty.className = 'settings-inline-empty';
      empty.textContent = 'No groups yet. Push a group from your identity provider, then reopen this page to map it.';
      groups.append(empty);
    }
    for (const group of data.groups) {
      const block = document.createElement('form');
      block.className = 'desk-form scim-group-row';
      block.dataset.group = group.id;
      const label = document.createElement('label');
      label.textContent = `${group.name} · ${group.members} ${group.members === 1 ? 'person' : 'people'}`;
      const select = document.createElement('select');
      select.name = 'mapping';
      select.setAttribute('aria-label', `${group.name} mapping`);
      select.replaceChildren(...[...options].map(([value, name]) => new Option(name, value)));
      select.value = group.mapping;
      label.append(select);
      const save = document.createElement('button');
      save.className = 'button';
      save.type = 'submit';
      save.textContent = 'Save mapping';
      save.setAttribute('aria-label', `Save ${group.name} mapping`);
      block.append(label, save);
      groups.append(block);
    }
  }

  async function request(suffix = '', method = 'GET', input, source) {
    const key = scope;
    if (!key) return;
    feedback();
    create.disabled = revoke.disabled = true;
    if (source) source.disabled = true;
    try {
      const data = await api(`/api/workspaces/${key.id}/scim${suffix}`, method, input);
      if (scope !== key || workspace() !== key || !dialog.open) return;
      render(data);
      if (!suffix) {
        secretLabel.hidden = !data.secret;
        secret.value = data.secret ?? '';
        if (data.secret) { secret.focus(); secret.select(); }
      }
    } catch (problem) { if (scope === key && dialog.open) feedback(problem.message); }
    finally {
      create.disabled = revoke.disabled = false;
      if (source) source.disabled = false;
    }
  }

  function open() {
    if (workspace()?.role !== 'owner' || dialog.open) return;
    scope = workspace();
    groups.replaceChildren();
    status.textContent = 'Loading provisioning settings…';
    $('#workspace-scim-endpoint').value = '';
    revoke.hidden = secretLabel.hidden = badge.hidden = true;
    secret.value = '';
    showSettingsEditor(dialog);
    void request();
  }

  create.addEventListener('click', () => void request('', 'POST', { enabled: true }));
  revoke.addEventListener('click', () => void request('', 'POST', { enabled: false }));
  groups.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    void request(`/groups/${form.dataset.group}`, 'PATCH', { mapping: form.elements.mapping.value }, event.submitter);
  });
  dialog.addEventListener('close', () => { if (!dialog.open) { scope = null; secret.value = ''; } });
  dialog.addEventListener('click', async event => {
    const copy = event.target.closest('[data-copy-field]');
    const field = copy && document.getElementById(copy.dataset.copyField);
    if (!field?.value) return;
    try {
      await navigator.clipboard.writeText(field.value);
      copy.lastElementChild.textContent = 'Copied';
      setTimeout(() => { copy.lastElementChild.textContent = 'Copy'; }, 1500);
    } catch { field.focus(); field.select(); }
  });
  return { open, close() { if (dialog.open) dialog.close(); } };
}
