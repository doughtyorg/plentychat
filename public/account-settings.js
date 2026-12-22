import { showSettingsEditor } from './workspace-settings.js';

const reminded = 'bettercom-account-email-reminded';

// Account settings: the signed-in teammate's name, sign-in email, password, and sign-in security.
export function initAccountSettings({ api, notice, onChange }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#account-settings-dialog');
  const body = $('#account-settings-body');
  const loading = $('#account-settings-loading');
  const emailForm = $('#account-email-form');
  const passwordForm = $('#account-password-form');
  let run;

  function feedback(target, message = '') {
    target.textContent = message;
    target.hidden = !message;
  }
  const formError = form => form.querySelector('.form-error');

  function render(account) {
    const confirms = account.password !== 'none';
    $('#account-summary-name').textContent = account.name;
    const summaryAvatar = $('#account-summary-avatar');
    if (summaryAvatar) {
      const label = String(account.name || '?').trim().split(/\s+/).slice(0, 2)
        .map(word => Array.from(word)[0] || '').join('').toUpperCase() || '?';
      summaryAvatar.dataset.initials = label;
      summaryAvatar.classList.toggle('has-avatar-img', Boolean(account.avatarUrl));
      if (account.avatarUrl) {
        const img = document.createElement('img');
        img.className = 'avatar-img';
        img.alt = '';
        img.src = account.avatarUrl;
        summaryAvatar.replaceChildren(img);
      } else {
        summaryAvatar.replaceChildren(document.createTextNode(label));
      }
    }
    const email = $('#account-summary-email');
    email.textContent = account.email || 'Not set';
    email.classList.toggle('account-summary-empty', !account.email);
    $('#account-summary-handle').textContent = `@${account.username}`;

    emailForm.elements.email.value = account.email ?? '';
    const service = document.documentElement.dataset.serviceName;
    $('#account-email-help').textContent = account.confirmsEmail
      ? `You sign in to ${service} with this address. To change it, we email a link to the new address, and the change takes effect once you open it.`
      : `You sign in to ${service} with this address.`;
    $('#account-email-pending').hidden = !account.pendingEmail;
    $('#account-email-pending-text').textContent = account.pendingEmail
      ? `We sent a link to ${account.pendingEmail}. Open it within 24 hours to start signing in with that address.` : '';
    const current = emailForm.querySelector('[data-account-current]');
    current.hidden = !confirms;
    emailForm.elements.password.disabled = !confirms;
    emailForm.querySelector('button[type="submit"]').textContent = account.email ? 'Save email' : 'Add email';

    $('#account-password-status').textContent = account.password === 'server'
      ? 'You sign in with the password from the server’s SUPPORT_PASSWORD setting. Once you choose your own here, that setting no longer signs you in.'
      : account.password === 'set' ? 'Changing your password signs you out on your other devices.'
        : account.google ? 'You sign in with Google, so this account has no password.' : 'This account doesn’t have a password.';
    $('#account-password-fields').hidden = !confirms;
    passwordForm.querySelector('footer').hidden = !confirms;
    for (const field of passwordForm.elements) field.disabled = !confirms;
    passwordForm.elements.account.value = account.email || account.username;

    // Managing two-factor and connecting Google both need the current password.
    $('#account-security-totp-row').hidden = !confirms;
    const totp = $('#account-security-totp');
    totp.textContent = account.twoFactor ? 'On' : 'Off';
    totp.className = account.twoFactor ? 'badge green badge-dot' : 'badge';
    $('#account-security-google-row').hidden = !account.googleAvailable;
    const google = $('#account-security-google');
    google.textContent = account.google ? 'Connected' : 'Not connected';
    google.className = account.google ? 'badge green badge-dot' : 'badge';
    $('#account-security-google-row button').hidden = account.google || !confirms;
    $('#account-security-section').hidden = !confirms && !account.googleAvailable;
    onChange(account);
  }

  async function open({ prompt = false } = {}) {
    if (dialog.open) return;
    $('#account').open = false;
    const key = run = {};
    emailForm.reset();
    passwordForm.reset();
    for (const target of [$('#account-settings-error'), formError(emailForm), formError(passwordForm)]) feedback(target);
    $('#account-settings-prompt').hidden = !prompt;
    body.hidden = true;
    loading.hidden = false;
    showSettingsEditor(dialog);
    try {
      const account = await api('/api/account/profile');
      if (run !== key || !dialog.open) return;
      render(account);
      body.hidden = false;
      if (prompt) emailForm.elements.email.focus();
    } catch (problem) {
      if (run === key && dialog.open) feedback($('#account-settings-error'), problem.message);
    } finally {
      if (run === key) loading.hidden = true;
    }
  }

  async function submit(event, path, data, done) {
    event.preventDefault();
    const form = event.currentTarget;
    const key = run;
    const button = form.querySelector('button[type="submit"]');
    feedback(formError(form));
    button.disabled = true;
    try {
      const account = await api(path, 'POST', data);
      if (run !== key || !dialog.open) return;
      render(account);
      done(account);
    } catch (problem) {
      if (run === key && dialog.open) feedback(formError(form), problem.message);
    } finally { button.disabled = false; }
  }

  emailForm.addEventListener('submit', event => {
    const { email, password } = Object.fromEntries(new FormData(emailForm));
    submit(event, '/api/account/email', { email, password }, account => {
      // A reset (not clearing the field) keeps the emptied password field from showing as invalid.
      emailForm.reset();
      emailForm.elements.email.value = account.email ?? '';
      $('#account-settings-prompt').hidden = true;
      notice(account.pendingEmail ? `Check ${account.pendingEmail} for a link to confirm it.` : `You’ll now sign in with ${account.email}.`);
    });
  });

  $('#account-email-cancel').addEventListener('click', async event => {
    const button = event.currentTarget;
    const key = run;
    button.disabled = true;
    feedback(formError(emailForm));
    try {
      const account = await api('/api/account/email/cancel', 'POST', {});
      if (run === key && dialog.open) render(account);
    } catch (problem) {
      if (run === key && dialog.open) feedback(formError(emailForm), problem.message);
    } finally { button.disabled = false; }
  });

  passwordForm.addEventListener('submit', event => {
    const { password, newPassword, confirmPassword } = Object.fromEntries(new FormData(passwordForm));
    if (newPassword !== confirmPassword) {
      event.preventDefault();
      feedback(formError(passwordForm), 'The new passwords don’t match.');
      passwordForm.elements.confirmPassword.focus();
      return;
    }
    submit(event, '/api/account/password', { password, newPassword }, () => {
      passwordForm.reset();
      notice('Password changed. Other devices are signed out.');
    });
  });

  dialog.addEventListener('click', event => {
    const trigger = event.target.closest('[data-account-open]');
    if (!trigger) return;
    dialog.close();
    $(trigger.dataset.accountOpen).click();
  });

  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    run = null;
    emailForm.reset();
    passwordForm.reset();
  });

  $('#open-account-settings').addEventListener('click', () => open());

  return {
    open,
    close() { if (dialog.open) dialog.close(); },
    // Accounts from before email sign-in are asked once per browser session to add an address.
    async remind(user) {
      if (user.email) return;
      try {
        if (sessionStorage.getItem(reminded) === String(user.id)) return;
        sessionStorage.setItem(reminded, String(user.id));
      } catch { /* Without storage the reminder shows on each visit. */ }
      try {
        const account = await api('/api/account/profile');
        if (!account.email && !account.pendingEmail && account.password !== 'none') open({ prompt: true });
      } catch { /* The menu still offers Account settings. */ }
    },
  };
}
