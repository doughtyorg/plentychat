import { showSettingsEditor } from './workspace-settings.js';
export function initMobileNotification({ api, workspace }) {
  const dialog = document.querySelector('#mobile-notification-dialog');
  const form = dialog.querySelector('form[data-notification-form]');
  const status = dialog.querySelector('[data-notification-status]');
  const error = dialog.querySelector('[data-notification-error]');
  const payload = dialog.querySelector('[data-notification-payload]');
  let scope;
  const endpoint = target => `/api/workspaces/${target.id}/mobile-notification`;
  const current = target => scope === target && workspace() === target && dialog.open;

  function preview() {
    const value = name => form.elements[name].value.trim();
    const set = (key, text, placeholder) => {
      const node = dialog.querySelector(`[data-notification-preview-${key}]`);
      node.textContent = text || placeholder;
      node.classList.toggle('is-placeholder', !text);
    };
    set('app', workspace()?.name, 'Your app');
    set('title', value('title'), 'Notification title');
    set('body', value('body'), 'Message');
    set('destination', form.elements.destination.selectedOptions[0]?.textContent, '');
  }

  form.addEventListener('input', preview);

  function render(target, record) {
    for (const field of ['title', 'body', 'destination'])
      form.elements[field].value = record?.[field] ?? (field === 'destination' ? 'help' : '');
    payload.href = endpoint(target) + '/payload';
    payload.hidden = !record;
    form.hidden = false;
    preview();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const target = scope;
    if (!target) return;
    error.hidden = true;
    status.textContent = '';
    const submit = event.submitter;
    submit.disabled = true;
    try {
      const record = await api(endpoint(target), 'PUT', Object.fromEntries(new FormData(form)));
      if (!current(target)) return;
      render(target, record);
      status.textContent = 'Test notification saved.';
    } catch (failure) {
      if (current(target)) { error.textContent = failure.message; error.hidden = false; }
    } finally { submit.disabled = false; }
  });

  dialog.addEventListener('close', () => { if (!dialog.open) scope = null; });

  return {
    async open() {
      const target = workspace();
      if (target?.role !== 'owner' || dialog.open) return;
      scope = target;
      error.hidden = payload.hidden = form.hidden = true;
      status.textContent = 'Loading test notification…';
      showSettingsEditor(dialog);
      try {
        const record = await api(endpoint(target));
        if (current(target)) { render(target, record); status.textContent = ''; }
      } catch (failure) {
        if (current(target)) { status.textContent = ''; error.textContent = failure.message; error.hidden = false; }
      }
    },
    close() { if (dialog.open) dialog.close(); },
  };
}
