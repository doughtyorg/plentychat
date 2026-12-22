import { showSettingsEditor } from './workspace-settings.js';
const labels = { en: 'English', es: 'Spanish', fr: 'French' };

export function initMessengerLanguageSettings({ api, workspace, notice }) {
  const dialog = document.querySelector('#messenger-language-dialog');
  const form = document.querySelector('#messenger-language-form');
  const checks = Array.from(form.querySelectorAll('input[name="locale"]'));
  const defaultLocale = form.elements.defaultLocale;
  const status = document.querySelector('#messenger-language-error');
  let revision = 0;
  let generation = 0;
  const path = () => `/api/workspaces/${workspace().id}/messenger-language`;
  const enabled = () => checks.filter(check => check.checked).map(check => check.value);

  function showError(message = '') {
    status.textContent = message;
    status.hidden = !message;
  }

  function drawDefault(selected = defaultLocale.value) {
    const active = enabled();
    defaultLocale.replaceChildren(...active.map(code => new Option(labels[code], code)));
    defaultLocale.value = active.includes(selected) ? selected : active[0] ?? '';
    for (const code of Object.keys(labels)) form.elements[`welcome-${code}`].disabled = !active.includes(code);
  }

  function draw(settings) {
    revision = settings.revision;
    for (const check of checks) {
      check.checked = settings.locales.includes(check.value);
      form.elements[`welcome-${check.value}`].value = settings.welcome[check.value] ?? '';
    }
    drawDefault(settings.defaultLocale);
  }

  async function open() {
    if (workspace()?.role !== 'owner' || dialog.open) return;
    const current = ++generation;
    form.hidden = true;
    form.inert = false;
    showError();
    showSettingsEditor(dialog);
    try {
      const settings = await api(path());
      if (current !== generation || !dialog.open) return;
      draw(settings);
      form.hidden = false;
      checks[0].focus();
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    }
  }

  for (const check of checks) check.addEventListener('change', () => drawDefault());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!enabled().length) { showError('Enable at least one language.'); return; }
    const current = generation;
    const payload = {
      revision, locales: enabled(), defaultLocale: defaultLocale.value,
      welcome: Object.fromEntries(Object.keys(labels).map(code => [code, form.elements[`welcome-${code}`].value])),
    };
    form.inert = true;
    showError();
    try {
      const actual = await api(path(), 'PATCH', payload);
      if (current !== generation || !dialog.open) return;
      draw(actual);
      notice('Messenger languages saved.');
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    } finally {
      if (current === generation) {
        form.inert = false;
        if (dialog.open) form.querySelector('[type="submit"]').focus();
      }
    }
  });
  return { open, close: () => { if (dialog.open) dialog.close(); } };
}
