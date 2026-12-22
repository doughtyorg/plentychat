import { showSettingsEditor } from './workspace-settings.js';
export function initAccountTotp({ api }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#account-totp-dialog');
  const form = $('#account-totp-form');
  const error = $('#account-totp-error');
  const status = $('#account-totp-status');
  const secret = $('#account-totp-secret');
  const recovery = $('#account-totp-recovery');
  const codes = $('#account-totp-recovery-values');
  const submit = $('#account-totp-submit');
  const badge = $('#account-totp-badge');
  const endpoint = '/api/account/two-factor';
  let run;
  let stage;

  function feedback(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function show(data) {
    form.reset();
    stage = data.secret ? 'enable' : data.enabled ? 'disable' : 'start';
    form.hidden = !data.available && !data.enabled && !data.secret;
    $('#account-totp-secret-label').hidden = !data.secret;
    secret.value = data.secret ?? '';
    $('#account-totp-code-label').hidden = stage === 'start';
    form.elements.verificationCode.disabled = stage === 'start';
    form.elements.verificationCode.required = stage !== 'start';
    submit.textContent = stage === 'enable' ? 'Enable two-factor sign-in' : stage === 'disable' ? 'Disable two-factor sign-in' : 'Set up authenticator';
    recovery.hidden = !data.recoveryCodes;
    $('#account-totp-guide').hidden = data.enabled || !(data.available || data.secret);
    codes.textContent = data.recoveryCodes?.join('\n') ?? '';
    badge.hidden = !data.enabled && !data.available;
    badge.textContent = data.enabled ? 'On' : stage === 'enable' ? 'Setting up' : 'Off';
    badge.className = data.enabled ? 'badge green badge-dot' : stage === 'enable' ? 'badge blue' : 'badge';
    status.textContent = stage === 'enable' ? 'Add the setup key to your authenticator app, then enter your password and the app’s current 6-digit code.' :
      data.enabled ? `Two-factor sign-in is on. ${data.recoveryRemaining} recovery codes remain. To turn it off, enter your password and a code.` :
        data.available ? 'Add a code from an authenticator app to your sign-in.' :
          'Authenticator setup isn’t turned on for this server yet. Ask whoever runs PlentyChat to set SUPPORT_TOTP_KEY.';
    if (data.secret) { secret.focus(); secret.select(); }
  }

  $('#open-account-totp').addEventListener('click', async () => {
    if (dialog.open) return;
    $('#account').open = false;
    const key = run = {};
    feedback();
    form.hidden = recovery.hidden = badge.hidden = $('#account-totp-guide').hidden = true;
    status.textContent = 'Checking your two-factor settings…';
    showSettingsEditor(dialog);
    try {
      const data = await api(endpoint);
      if (run === key && dialog.open) show(data);
    } catch (problem) { if (run === key && dialog.open) feedback(problem.message); }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const key = run;
    const data = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    feedback();
    try {
      const response = await api(`${endpoint}/${stage}`, 'POST', data);
      if (run === key && dialog.open) show(response);
    } catch (problem) { if (run === key && dialog.open) feedback(problem.message); }
    finally { submit.disabled = false; }
  });

  dialog.addEventListener('click', async event => {
    const copy = event.target.closest('[data-copy-field]');
    if (!copy || !secret.value) return;
    try {
      await navigator.clipboard.writeText(secret.value);
      copy.lastElementChild.textContent = 'Copied';
      setTimeout(() => { copy.lastElementChild.textContent = 'Copy'; }, 1500);
    } catch { secret.focus(); secret.select(); }
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    run = null;
    form.reset();
    secret.value = '';
    codes.textContent = '';
  });
  return { close() { if (dialog.open) dialog.close(); } };
}
