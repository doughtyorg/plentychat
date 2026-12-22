import { showSettingsEditor } from './workspace-settings.js';
import { initWorkspaceOwners } from './workspace-owners.js';

const $ = selector => document.querySelector(selector);
const remember = 'dripshipper-current-workspace';
// Set while a visitor leaves Create account for Google, so a cancelled or failed sign-up comes back to Create account.
const signupReturnKey = 'plentychat-signup-return';
const googleMessages = new Map([
  ['linked', 'Google account connected.'],
  ['closed', 'New accounts are by invitation on this server. Ask a workspace owner to invite you.'],
  ['in-use', 'That Google account is already connected to a PlentyChat account.'],
  ['other-google', 'The PlentyChat account for this email address is connected to a different Google account. Continue with that Google account, or sign in with your email and password. If you don’t recognize it, choose Forgot password.'],
  ['use-password', 'This email address already has a PlentyChat account. Sign in with its password, or choose a new one with Forgot password. After that you can connect Google in Account settings.'],
  ['cancelled', 'Google sign-in was cancelled.'],
  ['expired', 'Google sign-in expired. Try again.'],
  ['failed', 'Could not verify Google sign-in. Try again.'],
  ['invite', 'This invitation could not be accepted with that Google account. Check the invited email address or ask the workspace owner for a new link.'],
  ['unavailable', 'Sign-in is unavailable for this PlentyChat account.'],
]);

function tell(selector, message = '') {
  const field = $(selector);
  field.textContent = message;
  field.hidden = !message;
}

function fromStorage() {
  try { return Number(localStorage.getItem(remember)); } catch { return 0; }
}

function saveWorkspace(id) {
  try { localStorage.setItem(remember, String(id)); } catch { /* The current tab can still switch workspaces. */ }
}

export function initWorkspaces({ api, onWorkspace, onAccount, onSignOut, notice }) {
  const authForm = $('#auth-form');
  const password = $('#login-password');
  const verification = $('#login-verification-code');
  const googleLogin = $('#google-login');
  const googleDialog = $('#account-google-dialog');
  const googleForm = $('#account-google-form');
  const googleVerification = $('#account-google-verification');
  const workspaceMenu = $('#workspace-switch');
  const workspaceOwners = initWorkspaceOwners({ api, workspaceMenu });
  const accountMenu = $('#account');
  const createDialog = $('#create-workspace-dialog');
  const createForm = $('#create-workspace-form');
  const removeDialog = $('#workspace-removal-dialog');
  const removeForm = $('#workspace-removal-form');
  const removeButton = $('#confirm-workspace-removal');
  const cancelRemoval = $('#cancel-workspace-removal');
  const nameDialog = $('#workspace-name-dialog');
  const nameForm = $('#workspace-name-form');
  const nameTrigger = $('#open-workspace-name');
  const inviteDialog = $('#invite-dialog');
  const inviteForm = $('#invite-form');
  let session;
  let current;
  let invitation;
  let inviteToken;
  // Forgetting a password: { mode: 'forgot' }, then { mode: 'sent', email }; a reset link opens { mode: 'reset', token, email }.
  let recovery = null;
  // A new visitor from "Start free" (/desk#signup) sees Create account instead of the sign-in form: { mode: 'start' }.
  // Signing up with an email address then shows { mode: 'sent', email }, and the link emailed to it opens
  // { mode: 'create', token, email }, where the visitor chooses a name and password.
  let signup = false;
  let signingIn = false;
  let removing = false;

  function showVerification(show) {
    $('#login-verification-label').hidden = !show;
    verification.disabled = !show;
    verification.value = '';
    if (show) verification.focus();
  }

  // plentychat.co's own pages, such as its privacy policy, aren't on a self-hosted server.
  function hideHostedOnly() {
    for (const element of document.querySelectorAll('[data-hosted-only]')) element.hidden = Boolean(session.selfHosted);
  }

  function showAuth() {
    workspaceOwners.render(null);
    $('#desk-loading').hidden = true;
    $('.rail').hidden = true;
    $('.workspace').hidden = true;
    $('#auth-screen').hidden = false;
    const google = Boolean(session?.google);
    const signups = google && !session.signupsClosed;
    const signingUp = Boolean(signup) && signups && !recovery && !inviteToken;
    const step = signingUp ? signup.mode : null;
    const byEmail = signingUp && Boolean(session?.emailSignup);
    authForm.hidden = Boolean(signingUp || recovery || invitation?.googleOnly && !invitation.alreadySignedIn);
    $('#signup-form').hidden = !(byEmail && step === 'start');
    $('#signup-or').hidden = $('#signup-form').hidden;
    $('#signup-restart').hidden = step !== 'sent';
    $('#create-account-form').hidden = step !== 'create';
    $('#forgot-form').hidden = recovery?.mode !== 'forgot';
    $('#reset-form').hidden = recovery?.mode !== 'reset';
    $('#forgot-password').hidden = Boolean(signingUp || recovery || inviteToken || !session?.accountMail);
    // Invitations name the email address, except ones made before email sign-in for a brand-new teammate.
    const askEmail = !invitation || Boolean(invitation.needsEmail);
    $('#login-email-label').hidden = !askEmail;
    $('#login-email').required = askEmail;
    $('#login-email').autocomplete = invitation ? 'email' : 'username';
    $('#login-password-label').hidden = Boolean(invitation?.alreadySignedIn);
    password.required = !invitation?.alreadySignedIn;
    password.minLength = invitation && !invitation.existing ? 10 : 0;
    password.autocomplete = invitation && !invitation.existing ? 'new-password' : 'current-password';
    password.value = '';
    showVerification(false);
    $('#login-password-title').textContent = invitation && !invitation.existing ? 'Choose a password' : 'Password';
    const service = document.documentElement.dataset.serviceName;
    $('#auth-title').textContent = recovery?.mode === 'reset' ? 'Choose a new password' : recovery ? 'Reset your password'
      : invitation ? `Join ${invitation.workspaceName}` : step === 'sent' ? 'Check your email'
      : signingUp ? `Create your ${service} account` : `Sign in to ${service}`;
    document.title = `${signingUp ? 'Create account' : $('#auth-title').textContent.replace(` to ${service}`, '')} · ${service}`;
    $('#auth-submit').textContent = invitation ? 'Join workspace' : 'Sign in';
    googleLogin.hidden = Boolean(recovery || step === 'sent' || step === 'create') || (inviteToken ? !invitation?.google : !google);
    $('#google-login-label').textContent = signingUp ? 'Sign up with Google' : 'Continue with Google';
    $('#google-privacy').hidden = googleLogin.hidden;
    // Switch between signing in and creating an account. Without Google sign-in, accounts come only from invitations.
    $('#auth-switch').hidden = Boolean(recovery || inviteToken || !signups);
    $('#auth-switch-text').textContent = signingUp ? 'Already have an account?' : `New to ${service}?`;
    $('#auth-switch-mode').textContent = signingUp ? 'Sign in' : 'Create an account';
    $('#local-login').hidden = Boolean(signingUp || recovery || invitation || inviteToken || !session?.localAccess);
    $('#local-login').textContent = session?.demo ? 'Open demo workspace' : 'Open local workspace';
    $('#back-to-login').hidden = !inviteToken && !recovery;
    const invitee = invitation?.email || (invitation && `@${invitation.username}`);
    tell('#auth-context', recovery?.mode === 'reset' ? recovery.email : step === 'create' ? signup.email
      : invitation ? `${invitation.name} · ${invitee}${invitation.seat === 'limited' ? ' · Limited Inbox seat' : ''}` : '');
    const orGoogle = invitation?.google ? ' Or click Continue with Google.' : '';
    tell('#auth-invite-help', recovery?.mode === 'forgot' ? `Enter the email address you sign in with, and we’ll email you a link to choose a new password.`
      : recovery?.mode === 'sent' ? `If ${recovery.email} belongs to a ${service} account, we’ve emailed it a link to choose a new password. The link expires in one hour. Check your spam folder if it doesn’t arrive in a few minutes.`
      : recovery?.mode === 'reset' ? 'Use at least 10 characters. Changing it signs this account out everywhere, then you sign in with the new password.'
      : step === 'sent' ? `We’ve emailed ${signup.email}. Open the link in that email to finish creating your account; it expires in 24 hours. Check your spam folder if it doesn’t arrive in a few minutes.`
      : step === 'create' ? `Enter your name and choose a password with at least 10 characters. You’ll sign in with ${signup.email}.`
      : signingUp ? `It’s free for your whole team: live chat, email and a Help Center in one inbox. Sign up with ${byEmail ? 'Google or your work email' : 'your Google account'}, and your workspace and a short setup guide are ready right away.`
      : !invitation ? '' : invitation.alreadySignedIn ? `You’re signed in as ${invitee}. Click Join workspace to add ${invitation.workspaceName} to your workspaces.`
      : invitation.googleOnly ? 'Click Continue with Google to join.'
      : invitation.existing ? `Enter the password you use for ${invitee} to join.${orGoogle}`
      : invitation.needsEmail ? `Enter your email address and choose a password with at least 10 characters. You’ll sign in with that email address.${orGoogle}`
      : `Choose a password with at least 10 characters. You’ll sign in with ${invitation.email}.${orGoogle}`);
    tell('#auth-error');
    tell('#auth-notice');
  }

  // Back to the plain sign-in form, with a message such as "Password changed".
  function showSignIn(email = '', message = '') {
    signup = false;
    recovery = null;
    invitation = null;
    inviteToken = null;
    showAuth();
    $('#login-email').value = email;
    tell('#auth-notice', message);
    (email ? password : $('#login-email')).focus();
  }

  function clearFragment() {
    history.replaceState(null, '', location.pathname + location.search);
  }

  function renderWorkspaceMark() {
    const mark = $('#workspace-mark');
    const { name, logoUrl } = current;
    if (logoUrl && mark.firstElementChild?.getAttribute('src') === logoUrl) return;
    mark.textContent = Array.from(name.trim())[0]?.toUpperCase() || 'B';
    if (!logoUrl) return;
    const image = document.createElement('img');
    image.alt = '';
    image.addEventListener('load', () => {
      if (current?.logoUrl === logoUrl) mark.replaceChildren(image);
    }, { once: true });
    image.src = logoUrl;
  }

  function updateLogo(id, logoUrl) {
    const workspace = session?.workspaces.find(item => item.id === id);
    if (!workspace) return;
    workspace.logoUrl = logoUrl;
    if (current === workspace) renderWorkspaceMark();
  }

  function renderWorkspaces() {
    $('#workspace-name').textContent = current.name;
    renderWorkspaceMark();
    $('#developer-workspace-label').hidden = current.environment !== 'developer';
    $('#workspace-switch summary').setAttribute('aria-label', `Switch workspace. Current workspace: ${current.name}`);
    const list = $('#workspace-options');
    list.replaceChildren(...session.workspaces.map(workspace => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'workspace-option';
      button.setAttribute('aria-current', workspace.id === current.id ? 'true' : 'false');
      const name = document.createElement('span');
      name.textContent = workspace.name;
      const role = document.createElement('small');
      role.textContent = workspace.environment === 'developer' ? 'Developer' : workspace.role === 'owner' ? 'Owner' : 'Member';
      button.append(name, role);
      button.addEventListener('click', () => {
        selectWorkspace(workspace);
        workspaceMenu.querySelector('summary').focus();
      });
      return button;
    }));
  }

  function selectWorkspace(workspace) {
    if (current?.id !== workspace.id && removeDialog.open) removeDialog.close();
    if (current?.id !== workspace.id && nameDialog.open) nameDialog.close();
    current = workspace;
    workspaceOwners.render(workspace);
    $('#open-workspace-removal').hidden = workspace.role !== 'owner' || workspace.id === 1;
    nameTrigger.hidden = workspace.role !== 'owner';
    saveWorkspace(workspace.id);
    workspaceMenu.open = false;
    renderWorkspaces();
    const saml = $('#workspace-saml-sign-in');
    saml.hidden = !workspace.samlSignIn;
    saml.href = workspace.samlSignIn || '#';
    const query = `?workspace=${encodeURIComponent(workspace.slug)}`;
    for (const link of document.querySelectorAll('[data-widget-preview]')) {
      link.href = `/chat${query}`;
      const label = workspace.environment === 'developer' ? 'Open Messenger preview' : 'Open chat widget';
      link.querySelector('[data-widget-preview-label]').textContent = label;
      link.setAttribute('aria-label', label);
      link.title = label;
    }
    $('#show-invite').hidden = workspace.role !== 'owner';
    onWorkspace(workspace, session.user, session.demo);
  }

  function showWorkspace(payload) {
    session = payload;
    signup = false;
    const query = new URLSearchParams(location.search);
    const workspaceQuery = query.get('workspace');
    const id = payload.workspaceId ?? (workspaceQuery && /^\d+$/.test(workspaceQuery) ? Number(workspaceQuery) : fromStorage());
    const workspace = payload.workspaces.find(item => item.id === id) || payload.workspaces[0];
    if (!workspace) {
      current = null;
      onSignOut();
      showAuth();
      tell('#auth-error', 'No workspaces are available for this account.');
      return;
    }
    $('#desk-loading').hidden = true;
    $('#auth-screen').hidden = true;
    $('.rail').hidden = false;
    $('.workspace').hidden = false;
    $('#account-name').textContent = session.user.name;
    $('#account-email').textContent = session.user.email || `@${session.user.username}`;
    $('#account-button').title = session.user.name;
    $('#open-account-google').hidden = !payload.google?.canLink;
    $('#account-google-connected').hidden = !payload.google?.linked;
    $('#open-account-totp').hidden = Boolean(payload.google?.passwordless);
    selectWorkspace(workspace);
    onAccount?.(session.user);
    // A link to a conversation keeps naming its workspace; any other address drops it once it has been used.
    const shown = new URLSearchParams(location.search);
    if (/^\d+$/.test(shown.get('workspace')) && !(shown.has('conversation') && shown.get('workspace') === String(workspace.id))) {
      shown.delete('workspace');
      history.replaceState(null, '', location.pathname + (shown.size ? '?' + shown : '') + location.hash);
    }
  }

  async function start() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    inviteToken = fragment.get('invite');
    invitation = null;
    recovery = null;
    signup = false;
    const signupReturn = sessionStorage.getItem(signupReturnKey) === '1';
    sessionStorage.removeItem(signupReturnKey);
    const resetToken = fragment.get('reset-password');
    const emailToken = fragment.get('confirm-email');
    const signupToken = fragment.get('create-account');
    try {
      // A link from a confirmation email: finish the change first, so the session shows the new address.
      let confirmed;
      if (emailToken) {
        clearFragment();
        try { confirmed = { email: (await api('/api/account/email/confirm', 'POST', { token: emailToken })).email }; }
        catch (error) { confirmed = { error: error.message }; }
      }
      session = await api('/api/session');
      hideHostedOnly();
      if (confirmed) {
        const message = confirmed.error || `Your sign-in email is now ${confirmed.email}.`;
        if (session.user) {
          showWorkspace(session);
          notice(message);
        } else if (confirmed.error) {
          showAuth();
          tell('#auth-error', message);
        } else showSignIn(confirmed.email, `${message} Sign in with it.`);
        return;
      }
      if (resetToken) {
        clearFragment();
        try {
          const { email } = await api('/api/password-reset/check', 'POST', { token: resetToken });
          recovery = { mode: 'reset', token: resetToken, email };
          showAuth();
          $('#reset-account').value = email;
          $('#reset-form').elements.password.focus();
        } catch (error) {
          showAuth();
          tell('#auth-error', error.status === 404 ? `${error.message} Request a new link below.` : error.message);
        }
        return;
      }
      // The link emailed to someone signing up: choose a name and password to create the account.
      if (signupToken) {
        clearFragment();
        try {
          const { email } = await api('/api/signup/check', 'POST', { token: signupToken });
          signup = { mode: 'create', token: signupToken, email };
          showAuth();
          $('#create-account-email').value = email;
          $('#create-account-form').elements.name.focus();
        } catch (error) {
          if (session.user) {
            showWorkspace(session);
            notice(error.message);
            return;
          }
          // An expired link starts over; an address that has an account meanwhile signs in.
          signup = error.status === 404 && session.emailSignup ? { mode: 'start' } : false;
          if (signup) history.replaceState(null, '', location.pathname + location.search + '#signup');
          showAuth();
          tell('#auth-error', signup ? `${error.message} Enter your email again for a new link.` : error.message);
        }
        return;
      }
      if (fragment.has('forgot-password') && session.accountMail) {
        clearFragment();
        recovery = { mode: 'forgot' };
        showAuth();
        return;
      }
      const query = new URLSearchParams(location.search);
      const googleMessage = googleMessages.get(query.get('google'));
      if (googleMessage) {
        query.delete('google');
        history.replaceState(null, '', location.pathname + (query.size ? '?' + query : '') + location.hash);
      }
      if (inviteToken) {
        try { invitation = await api('/api/invitations/check', 'POST', { token: inviteToken }); }
        catch (error) {
          showAuth();
          authForm.hidden = true;
          tell('#auth-error', error.status === 404 ? `${error.message} Ask the workspace owner to send you a new invite link.` : error.message);
          return;
        }
        showAuth();
      } else {
        // Create account only for someone signed out on a server with Google sign-in; anyone else gets their usual page.
        if (fragment.has('signup') || signupReturn && googleMessage) {
          signup = !session.user && session.google && !session.signupsClosed ? { mode: 'start' } : false;
          if (!signup) clearFragment();
          else if (!fragment.has('signup')) history.replaceState(null, '', location.pathname + location.search + '#signup');
        }
        if (session.user) showWorkspace(session);
        else showAuth();
      }
      if (googleMessage) {
        if ($('#auth-screen').hidden) notice(googleMessage);
        else tell('#auth-error', googleMessage);
      }
    } catch {
      showAuth();
      tell('#auth-error', 'Could not reach the support desk. Reload to try again.');
    }
  }

  async function signIn(local = false) {
    if (signingIn) return;
    signingIn = true;
    tell('#auth-error');
    $('#auth-submit').disabled = true;
    $('#local-login').disabled = true;
    try {
      const data = Object.fromEntries(new FormData(authForm));
      const payload = invitation
        ? await api('/api/invitations/accept', 'POST', { token: inviteToken, password: data.password, verificationCode: data.verificationCode,
          ...(invitation.needsEmail && { email: data.email }) })
        : await api('/api/login', 'POST', local ? { local: true, verificationCode: data.verificationCode } : data);
      if (inviteToken) history.replaceState(null, '', location.pathname + location.search);
      inviteToken = null;
      invitation = null;
      authForm.reset();
      showWorkspace(payload);
    } catch (error) {
      if (error.code === 'two_factor_required') showVerification(true);
      tell('#auth-error', error.message);
    }
    finally {
      signingIn = false;
      $('#auth-submit').disabled = false;
      $('#local-login').disabled = false;
    }
  }

  authForm.addEventListener('submit', event => { event.preventDefault(); signIn(); });
  $('#forgot-password').addEventListener('click', () => {
    const email = $('#login-email').value.trim();
    recovery = { mode: 'forgot' };
    showAuth();
    $('#forgot-email').value = email.includes('@') ? email : '';
    $('#forgot-email').focus();
  });
  $('#forgot-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    tell('#auth-error');
    try {
      const { email } = await api('/api/password-reset', 'POST', { email: $('#forgot-email').value });
      recovery = { mode: 'sent', email };
      showAuth();
      $('#back-to-login').focus();
    } catch (error) { tell('#auth-error', error.message); }
    finally { button.disabled = false; }
  });
  $('#reset-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const { password: next, confirmPassword } = Object.fromEntries(new FormData(form));
    tell('#auth-error');
    if (next !== confirmPassword) {
      tell('#auth-error', 'The new passwords don’t match.');
      form.elements.confirmPassword.focus();
      return;
    }
    const button = event.submitter;
    button.disabled = true;
    try {
      const { email } = await api('/api/password-reset/complete', 'POST', { token: recovery.token, password: next });
      form.reset();
      // The reset signed this account out everywhere, including any session in this browser.
      session = await api('/api/session');
      hideHostedOnly();
      showSignIn(email, 'Password changed. Sign in with your new password.');
    } catch (error) { tell('#auth-error', error.message); }
    finally { button.disabled = false; }
  });
  $('#local-login').addEventListener('click', () => signIn(true));
  $('#auth-switch-mode').addEventListener('click', () => {
    signup = signup ? false : { mode: 'start' };
    // The address keeps the choice, so reloading or sharing the page opens the same screen.
    history.replaceState(null, '', location.pathname + location.search + (signup ? '#signup' : ''));
    showAuth();
    (signup ? googleLogin : $('#login-email')).focus();
  });
  $('#signup-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    tell('#auth-error');
    try {
      const { email } = await api('/api/signup', 'POST', { email: $('#signup-email').value });
      signup = { mode: 'sent', email };
      showAuth();
      $('#signup-restart').focus();
    } catch (error) { tell('#auth-error', error.message); }
    finally { button.disabled = false; }
  });
  $('#signup-restart').addEventListener('click', () => {
    signup = { mode: 'start' };
    showAuth();
    $('#signup-email').focus();
  });
  $('#create-account-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = event.submitter;
    button.disabled = true;
    tell('#auth-error');
    try {
      const { name, password: chosen } = Object.fromEntries(new FormData(form));
      const payload = await api('/api/signup/complete', 'POST', { token: signup.token, name, password: chosen });
      form.reset();
      // With consent to measurement, a page counts the signup first and then opens the inbox, as after Google.
      if (payload.signupComplete) location.assign(payload.signupComplete);
      else showWorkspace(payload);
    } catch (error) {
      // The link was used or expired meanwhile, or the address has an account now: start over or sign in.
      if (error.status === 404 || error.status === 409) {
        signup = error.status === 404 ? { mode: 'start' } : false;
        history.replaceState(null, '', location.pathname + location.search + (signup ? '#signup' : ''));
        showAuth();
      }
      tell('#auth-error', error.message);
    }
    finally { button.disabled = false; }
  });
  googleLogin.addEventListener('click', async () => {
    if (signingIn) return;
    signingIn = true;
    googleLogin.disabled = true;
    tell('#auth-error');
    try {
      const { destination } = await api('/api/account/google/start', 'POST', inviteToken ? { invite: inviteToken } : {});
      if (signup && !inviteToken) sessionStorage.setItem(signupReturnKey, '1');
      else sessionStorage.removeItem(signupReturnKey);
      location.assign(destination);
    } catch (error) { tell('#auth-error', error.message); }
    finally {
      signingIn = false;
      googleLogin.disabled = false;
    }
  });
  $('#open-account-google').addEventListener('click', () => {
    accountMenu.open = false;
    googleForm.reset();
    googleVerification.hidden = !session.google.twoFactor;
    googleForm.elements.verificationCode.disabled = googleVerification.hidden;
    tell('#account-google-error');
    showSettingsEditor(googleDialog);
  });
  googleDialog.addEventListener('close', () => googleForm.reset());
  googleForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = googleForm.querySelector('button[type="submit"]');
    button.disabled = true;
    tell('#account-google-error');
    try {
      const { destination } = await api('/api/account/google/start', 'POST', { link: true, ...Object.fromEntries(new FormData(googleForm)) });
      googleForm.reset();
      location.assign(destination);
    } catch (error) {
      if (error.code === 'two_factor_required') {
        googleVerification.hidden = false;
        googleForm.elements.verificationCode.disabled = false;
        googleForm.elements.verificationCode.focus();
      }
      tell('#account-google-error', error.message);
    } finally { button.disabled = false; }
  });
  $('#back-to-login').addEventListener('click', () => {
    history.replaceState(null, '', location.pathname + location.search);
    start();
  });
  $('#sign-out').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      session = await api('/api/logout', 'POST', {});
      accountMenu.open = false;
      onSignOut();
      showAuth();
    } catch (error) { tell('#notice', error.message); }
    finally { button.disabled = false; }
  });

  $('#new-workspace').addEventListener('click', () => {
    workspaceMenu.open = false;
    createForm.reset();
    $('#workspace-type-details').hidden = true;
    tell('#create-workspace-error');
    showSettingsEditor(createDialog);
  });
  createForm.elements.environment.addEventListener('change', () => {
    $('#workspace-type-details').hidden = createForm.elements.environment.value !== 'developer';
  });
  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    tell('#create-workspace-error');
    try {
      const workspace = await api('/api/workspaces', 'POST', Object.fromEntries(new FormData(event.target)));
      session.workspaces.push(workspace);
      createDialog.close();
      selectWorkspace(workspace);
    } catch (error) { tell('#create-workspace-error', error.message); }
    finally { button.disabled = false; }
  });

  // Shows where the workspace's email goes out from, and the earlier addresses that still receive replies.
  function renderEmailNames(naming) {
    const box = $('#workspace-email-name');
    box.hidden = !naming?.emailAddress;
    if (box.hidden) return;
    box.querySelector('[data-workspace-email]').textContent = naming.emailAddress;
    const earlier = naming.earlierAddresses ?? [];
    box.querySelector('[data-workspace-earlier]').hidden = !earlier.length;
    box.querySelector('[data-workspace-earlier-list]').textContent = earlier.join(', ');
  }

  function applyName(workspace, name) {
    const record = session?.workspaces.find(candidate => candidate.id === workspace.id);
    for (const target of new Set([record, workspace].filter(Boolean))) target.name = name;
    if (current?.id === workspace.id) renderWorkspaces();
  }

  // Saves a new workspace name; used by the dialog and the setup guide. Returns the new name and email address.
  async function rename(name) {
    const workspace = current;
    const before = await api(`/api/workspaces/${workspace.id}/name`);
    const naming = await api(`/api/workspaces/${workspace.id}/name`, 'PATCH', { name });
    applyName(workspace, naming.name);
    const moved = naming.emailAddress && naming.emailAddress !== before.emailAddress;
    notice(moved ? `Workspace name saved. Emails now come from ${naming.emailAddress}.` : 'Workspace name saved.');
    return naming;
  }

  nameTrigger.addEventListener('click', async () => {
    if (current?.role !== 'owner') return;
    const workspace = current;
    workspaceMenu.open = false;
    nameForm.reset();
    nameForm.elements.name.value = workspace.name;
    renderEmailNames(null);
    tell('#workspace-name-error');
    showSettingsEditor(nameDialog);
    nameForm.elements.name.focus();
    nameForm.elements.name.select();
    try {
      const naming = await api(`/api/workspaces/${workspace.id}/name`);
      if (current === workspace && nameDialog.open) renderEmailNames(naming);
    } catch (error) { if (current === workspace) tell('#workspace-name-error', error.message); }
  });
  nameForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter ?? nameForm.querySelector('[type=submit]');
    button.disabled = true;
    tell('#workspace-name-error');
    try {
      const naming = await rename(nameForm.elements.name.value);
      nameForm.elements.name.value = naming.name;
      renderEmailNames(naming);
    } catch (error) { tell('#workspace-name-error', error.message); }
    finally { button.disabled = false; }
  });

  $('#open-workspace-removal').addEventListener('click', () => {
    if (current?.role !== 'owner' || current.id === 1 || removing) return;
    workspaceMenu.open = false;
    removeForm.reset();
    tell('#workspace-removal-error');
    removeButton.disabled = true;
    const guidance = $('#workspace-removal-description');
    const slug = document.createElement('strong');
    slug.textContent = current.slug;
    guidance.replaceChildren(`This permanently deletes ${current.name} and its data for all teammates. Enter `, slug, ' to confirm.');
    showSettingsEditor(removeDialog);
  });
  removeForm.elements.confirmation.addEventListener('input', () => {
    removeButton.disabled = removing || removeForm.elements.confirmation.value !== current?.slug;
  });
  cancelRemoval.addEventListener('click', () => removeDialog.close());
  removeDialog.addEventListener('cancel', event => { if (removing) event.preventDefault(); });
  removeForm.addEventListener('submit', async event => {
    event.preventDefault();
    const confirmation = removeForm.elements.confirmation.value;
    if (removing || current?.role !== 'owner' || current.id === 1 || confirmation !== current.slug) return;
    const removed = current;
    removing = true;
    cancelRemoval.disabled = removeButton.disabled = true;
    tell('#workspace-removal-error');
    try {
      const payload = await api(`/api/workspaces/${removed.id}/workspace-removal`, 'DELETE', { confirmation });
      if (removeDialog.open) removeDialog.close();
      showWorkspace(payload);
      notice(`${removed.name} was deleted.`);
    } catch (error) { tell('#workspace-removal-error', error.message); }
    finally {
      removing = false;
      cancelRemoval.disabled = false;
      removeButton.disabled = removeForm.elements.confirmation.value !== current?.slug;
    }
  });

  // Invitations are emailed when the server can send mail; developer workspaces share them by link only.
  const emailsInvites = () => Boolean(session?.accountMail && current?.environment !== 'developer');

  function showInviteResult(result, email) {
    const emailed = Boolean(result.emailed);
    $('#invite-link').value = `${location.origin}/desk#invite=${result.token}`;
    $('#invite-result-title').textContent = emailed ? 'Invitation emailed' : 'Invite link ready';
    $('#invite-result-text').textContent = emailed
      ? `We sent ${email} a link to join ${current.name}. One person can use it, and it expires in seven days.`
      : `${emailsInvites() ? 'The invitation email couldn’t be sent, so send this link yourself. ' : ''}One person can use this link. It expires in seven days.`;
    $('#invite-step-send').hidden = emailed;
    $('#invite-step-copy strong').textContent = emailed ? 'Or share the link yourself' : 'Copy the link';
    $('#invite-step-join strong').textContent = emailed ? 'They open the email and join' : 'They open it and join';
    const steps = emailed ? ['#invite-step-join', '#invite-step-copy'] : ['#invite-step-copy', '#invite-step-send', '#invite-step-join'];
    steps.forEach((selector, index) => {
      const step = $(selector);
      step.querySelector('.desk-step-marker').textContent = String(index + 1);
      $('#invite-steps').append(step);
    });
  }

  $('#show-invite').addEventListener('click', () => {
    const service = document.documentElement.dataset.serviceName;
    $('#invite-intro').textContent = emailsInvites()
      ? `We’ll email your teammate a private link to join. If they already have a ${service} account, enter the email address they sign in with.`
      : `Create a private sign-up link for your teammate, then send it to them yourself. If they already have a ${service} account, enter the email address they sign in with.`;
    $('#invite-submit').textContent = emailsInvites() ? 'Send invite' : 'Create invite link';
    inviteForm.reset();
    inviteForm.elements.seat.disabled = false;
    inviteForm.hidden = false;
    $('#invite-result').hidden = true;
    $('#copy-invite').textContent = 'Copy link';
    tell('#invite-error');
    inviteDialog.showModal();
  });
  inviteForm.elements.role.addEventListener('change', () => {
    const owner = inviteForm.elements.role.value === 'owner';
    if (owner) inviteForm.elements.seat.value = 'full';
    inviteForm.elements.seat.disabled = owner;
  });
  inviteForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter;
    button.disabled = true;
    tell('#invite-error');
    try {
      const data = Object.fromEntries(new FormData(event.target));
      const result = await api(`/api/workspaces/${current.id}/invitations`, 'POST', data);
      showInviteResult(result, data.email.trim());
      $('#invite-form').hidden = true;
      $('#invite-result').hidden = false;
      $('#copy-invite').focus();
    } catch (error) { tell('#invite-error', error.message); }
    finally { button.disabled = false; }
  });
  $('#copy-invite').addEventListener('click', async event => {
    const button = event.currentTarget;
    const input = $('#invite-link');
    try {
      await navigator.clipboard.writeText(input.value);
      button.textContent = 'Copied';
    } catch {
      input.select();
      input.focus();
    }
  });
  document.addEventListener('click', event => {
    for (const menu of [workspaceMenu, accountMenu]) if (!menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = [workspaceMenu, accountMenu].find(menu => menu.open);
    if (open) {
      open.open = false;
      open.querySelector('summary').focus();
    }
  });

  start();
  return {
    reload: start,
    rename,
    // Back or Forward reached a conversation in another of this person's workspaces.
    select(id) {
      const workspace = session?.user && session.workspaces.find(item => item.id === id);
      if (!workspace) return false;
      selectWorkspace(workspace);
      return true;
    },
    updateLogo,
    // Another teammate renamed the workspace.
    async refreshName() {
      const workspace = current;
      if (!workspace) return;
      try {
        const naming = await api(`/api/workspaces/${workspace.id}/name`);
        if (naming.name !== workspace.name) applyName(workspace, naming.name);
      } catch { /* The next page load shows the new name. */ }
    },
    expired() {
      onSignOut();
      if (session) session.user = null;
      authForm.hidden = false;
      showAuth();
      tell('#auth-error', 'Your session ended. Sign in to continue.');
    },
  };
}
