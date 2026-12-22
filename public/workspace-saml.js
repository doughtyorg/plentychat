import { showSettingsEditor } from './workspace-settings.js';
export function initWorkspaceSaml({ api, workspace }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#workspace-saml-dialog');
  const status = $('#workspace-saml-status');
  const error = $('#workspace-saml-error');
  const provider = $('#workspace-saml-provider');
  const binding = $('#workspace-saml-binding');
  const enforce = $('#workspace-saml-enforce');
  const remove = $('#workspace-saml-remove-binding');
  const badge = $('#workspace-saml-badge');
  let selection;
  let current;

  function showBinding() {
    const existing = current.subjects.find(subject => subject.user === Number(binding.elements.user.value));
    binding.elements.subject.value = existing?.subject ?? '';
    remove.hidden = !existing;
  }

  function render(data) {
    current = data;
    const { config, verified } = data;
    provider.hidden = Boolean(config?.enforced);
    provider.elements.idpIssuer.value = config?.idpIssuer ?? '';
    provider.elements.entryPoint.value = config?.entryPoint ?? '';
    provider.elements.certificate.value = config?.certificate ?? '';
    $('#workspace-saml-integration').hidden = !config;
    $('#workspace-saml-idp-setup').hidden = false;
    $('#workspace-saml-login').value = data.login;
    $('#workspace-saml-callback').value = data.callback;
    $('#workspace-saml-entity').value = data.entityId;
    $('#workspace-saml-metadata').href = data.entityId;
    $('#workspace-saml-verify').href = data.login;
    enforce.hidden = !verified;
    enforce.textContent = config?.enforced ? 'Make SAML sign-in optional' : 'Require SAML sign-in';
    binding.hidden = Boolean(config?.enforced);
    const selected = binding.elements.user.value;
    binding.elements.user.replaceChildren(...data.teammates.map(person => new Option(person.name, person.id)));
    if (data.teammates.some(person => String(person.id) === selected)) binding.elements.user.value = selected;
    showBinding();
    status.textContent = config?.enforced ? 'SAML sign-in is required for this workspace. To change the identity provider, make it optional first.' :
      verified ? 'Your SAML sign-in passed. You can now require it for this workspace (step 3).' :
        config ? 'Identity provider saved. Link your NameID, then verify your SAML sign-in (step 3).' :
          'Not set up yet. Start with step 1 below.';
    const [label, tone] = config?.enforced ? ['Required', 'green'] : verified ? ['Verified', 'blue'] : config ? ['Configured', 'yellow'] : ['Not configured', ''];
    badge.hidden = false;
    badge.textContent = label;
    badge.className = `badge badge-dot ${tone}`.trim();
  }

  async function request(action = '', input, trigger) {
    const key = selection;
    if (!key) return;
    error.hidden = true;
    if (trigger) trigger.disabled = true;
    try {
      const data = await api(`/api/workspaces/${key.id}/saml${action}`, input ? 'POST' : 'GET', input);
      if (selection === key && workspace() === key && dialog.open) render(data);
    } catch (problem) {
      if (selection === key && dialog.open) {
        error.textContent = problem.message;
        error.hidden = false;
      }
    } finally { if (trigger) trigger.disabled = false; }
  }

  function open() {
    if (dialog.open || workspace()?.role !== 'owner') return;
    selection = workspace();
    current = null;
    provider.hidden = $('#workspace-saml-integration').hidden = $('#workspace-saml-idp-setup').hidden = badge.hidden = true;
    status.textContent = 'Loading SAML settings…';
    showSettingsEditor(dialog);
    void request();
  }

  provider.addEventListener('submit', event => {
    event.preventDefault();
    void request('', Object.fromEntries(new FormData(provider)), event.submitter);
  });
  binding.elements.user.addEventListener('change', showBinding);
  binding.addEventListener('submit', event => {
    event.preventDefault();
    void request('/bind', { user: Number(binding.elements.user.value), subject: binding.elements.subject.value }, event.submitter);
  });
  remove.addEventListener('click', () => void request('/bind', { user: Number(binding.elements.user.value), subject: null }, remove));
  enforce.addEventListener('click', () => void request('/enforce', { enabled: !current.config.enforced }, enforce));
  dialog.addEventListener('close', () => { if (!dialog.open) selection = current = null; });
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
