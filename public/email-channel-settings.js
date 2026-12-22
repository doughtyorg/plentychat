function base64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result.split(',')[1]));
    reader.addEventListener('error', () => reject(new Error('The file could not be read.')));
    reader.readAsDataURL(file);
  });
}

const syncTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

function message(element, text = '') {
  setText(element, text);
  element.hidden = !text;
}

export function initEmailSetup({ api, page, openInbox, openConversation, notice }) {
  const $ = selector => page.querySelector(selector);
  const controls = $('#email-channel-controls');
  const mode = controls.querySelector('#email-sender-mode');
  const fallback = controls.querySelector('#messenger-email-fallback');
  const signatures = controls.querySelector('#email-signature-form');
  const forwarded = controls.querySelector('#email-forward-form');
  const forms = [mode, fallback, signatures, forwarded];
  const settingsError = $('[data-channel-error]');
  const statusError = $('#email-setup-error');
  const forwardingError = $('#email-forwarding-error');
  const info = $('#email-setup-info');
  const liveGuide = $('#email-live-guide');
  const demoGuide = $('#email-demo-guide');
  const refresh = $('#email-refresh-status');
  const checkForwarding = $('#email-check-forwarding');
  const connect = $('#email-connect-address');
  const connectButton = connect.querySelector('[type=submit]');
  const cancelAddress = $('#email-cancel-address');
  const changeAddress = $('#email-change-address');
  const disconnect = $('#email-disconnect-forwarding');
  const disconnectButton = disconnect.querySelector('button');
  const inboxButton = $('#email-open-inbox');
  const gmail = $('#email-forwarding-gmail');
  const sample = $('#email-demo-receive');
  const inbound = $('#email-inbound-status');
  const outbound = $('#email-outbound-status');
  const imapExample = $('#email-imap-example');
  const badge = $('#email-setup-badge');
  const domainCard = $('#email-sending-domain');
  const domainError = $('#email-sending-domain-error');
  const domainButtons = ['start', 'check', 'remove'].map(name => domainCard.querySelector(`[data-domain-${name}]`));
  const [domainStart, domainCheck, domainRemove] = domainButtons;
  let workspace;
  let sendingDomain;
  let domainTimer;
  let settings;
  let forwarding;
  let forwardingTimer;
  let editingAddress = false;
  let version = 0;
  let statusRequest = 0;

  const emailPath = () => `/api/workspaces/${workspace.id}/email`;

  function status(element, dataState, text) {
    element.dataset.state = dataState;
    setText(element, text);
  }

  // Shows a provider's confirmation email as plain text, with only https links clickable.
  function renderProviderMessage(message) {
    const box = $('#email-forwarding-notice');
    box.hidden = !message;
    if (!message) return;
    setText(box.querySelector('[data-notice-from]'), message.from || 'Unknown sender');
    setText(box.querySelector('[data-notice-subject]'), message.subject);
    const body = box.querySelector('[data-notice-text]');
    const parts = String(message.text || '').split(/(https:\/\/[^\s<>"')\]]+)/g);
    body.replaceChildren(...parts.map((part, index) => {
      if (index % 2 === 0) return document.createTextNode(part);
      const link = document.createElement('a');
      link.href = part;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = part;
      return link;
    }));
  }

  function renderForwarding(next) {
    const pending = next?.state === 'pending';
    const verified = next?.state === 'verified';
    forwarding = next;
    if (!pending) editingAddress = false;
    const editing = pending && editingAddress;
    $('#email-forwarding-guide').hidden = !next;
    connect.hidden = next?.state !== 'available' && !editing;
    setText(connectButton, editing ? 'Save address' : 'Set up forwarding');
    cancelAddress.hidden = $('#email-change-note').hidden = !editing;
    $('#email-address-summary').hidden = !pending || editing;
    $('#email-forwarding-pending').hidden = !pending || editing;
    $('#email-forwarding-verified').hidden = !verified;
    disconnect.hidden = !pending && !verified;
    setText($('#email-connect-title'), pending ? 'Set up forwarding' : verified ? 'Support email connected' : 'Connect your support email');
    for (const element of page.querySelectorAll('[data-support-address]')) setText(element, next?.address ?? '');
    setText($('#email-forwarding-destination'), next?.destination ?? '');
    setText($('#email-forwarding-subject'), next?.testSubject ?? '');
    setText(gmail.querySelector('strong'), next?.gmailCode ?? '');
    gmail.hidden = !next?.gmailCode;
    renderProviderMessage(pending ? next.providerMessage : null);
    if (pending && !forwardingTimer) {
      forwardingTimer = setInterval(() => {
        if (!document.hidden) void refreshStatus();
      }, 5000);
    }
    if (!pending) {
      clearInterval(forwardingTimer);
      forwardingTimer = undefined;
    }
  }

  function copyValue(label, value) {
    const row = document.createElement('div');
    const name = document.createElement('span');
    name.className = 'email-dns-label';
    name.textContent = label;
    const box = document.createElement('div');
    box.className = 'email-copy-value';
    const code = document.createElement('code');
    code.tabIndex = 0;
    code.textContent = value;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button small';
    button.innerHTML = '<span class="icon i-copy" aria-hidden="true"></span>Copy';
    button.setAttribute('aria-label', 'Copy ' + label.toLowerCase());
    button.addEventListener('click', () => void copy(code, label + ' copied.'));
    box.append(code, button);
    row.append(name, box);
    return row;
  }

  // The card for sending from the support address's own domain. next is the server's sendingDomain status;
  // sender is the address replies come from right now.
  function renderSendingDomain(next, sender = '') {
    const previous = sendingDomain;
    sendingDomain = next;
    const state = next?.state;
    domainCard.hidden = !next || state === 'needs-forwarding';
    const parts = { available: state === 'available', pending: state === 'pending', verified: state === 'verified' && Boolean(next.sending),
      failed: state === 'failed', remove: ['pending', 'verified', 'failed'].includes(state) };
    for (const part of domainCard.querySelectorAll('[data-domain-part]')) part.hidden = !parts[part.dataset.domainPart];
    for (const element of domainCard.querySelectorAll('[data-domain-name]')) setText(element, next?.domain ?? '');
    for (const element of domainCard.querySelectorAll('[data-domain-address]')) setText(element, next?.address ?? '');
    setText(domainCard.querySelector('[data-domain-suffix]'), next?.domain ? '.' + next.domain : '');
    const summary = !next ? '' : state === 'available' ? `Replies come from ${sender}. Send them from your support address instead.`
      : state === 'unavailable' ? `Replies come from ${sender}. PlentyChat can only send from an address on your company’s own domain.`
        : state === 'pending' ? `Waiting for the DNS records for ${next.domain}. Until they show up, replies come from ${sender}.`
          : state === 'failed' ? `${next.domain} wasn’t verified. Replies come from ${sender}.`
            : next.sending ? `${next.domain} is verified.`
              : `${next.domain} is verified, but your support address is now ${next.address || 'disconnected'}, so replies come from ${sender}. Remove the domain to set up another one.`;
    setText(domainCard.querySelector('[data-domain-summary]'), summary);
    setText(domainCard.querySelector('[data-domain-part="verified"]'), next?.sending
      ? `Email to customers now comes from ${next.sending}. Conversations customers started on your PlentyChat address keep replying from it.` : '');
    const list = domainCard.querySelector('[data-domain-records]');
    const records = state === 'pending' ? next.records ?? [] : [];
    if (JSON.stringify(records) !== JSON.stringify(previous?.state === 'pending' ? previous.records ?? [] : [])) {
      list.replaceChildren(...records.map((record, index) => {
        const item = document.createElement('li');
        const title = document.createElement('h4');
        title.textContent = `Record ${index + 1} · ${record.type}`;
        item.append(title, copyValue('Name', record.name), copyValue('Value', record.value));
        return item;
      }));
    }
    if (state === 'pending' && !domainTimer) {
      domainTimer = setInterval(() => {
        if (!document.hidden) void refreshStatus();
      }, 60_000);
    }
    if (state !== 'pending') {
      clearInterval(domainTimer);
      domainTimer = undefined;
    }
  }

  function renderStatus(data) {
    const incomingLabels = { demo: 'Demo mailbox', connected: 'Connected', connecting: 'Connecting…',
      error: 'Connection error', disconnected: 'Needs setup', 'awaiting-forwarding': 'Waiting for a test email' };
    const outgoingLabels = { demo: 'Demo sender', smtp: 'Configured', unavailable: 'Needs setup' };
    const blocked = data.developer || workspace.rehearsal;
    status(inbound, data.state, data.developer ? 'Unavailable' : incomingLabels[data.state]);
    status(outbound, data.sender.mode, data.developer ? 'Unavailable' : outgoingLabels[data.sender.mode]);
    const [tone, label] = data.developer ? ['', 'Unavailable'] : { demo: ['blue', 'Demo'], connected: ['green', 'Connected'],
      connecting: ['yellow', 'Pending'], 'awaiting-forwarding': ['yellow', 'Pending'], error: ['red', 'Connection error'] }[data.state] ?? ['', 'Not connected'];
    badge.dataset.tone = tone;
    setText(badge, label);
    badge.hidden = false;
    setText($('#email-inbound-address'), data.address ?? data.forwarding?.address ?? '');
    setText($('#email-outbound-address'), data.sender.from ?? '');
    setText($('#email-inbound-detail'), data.state === 'error' ? 'PlentyChat can’t reach your mailbox. Ask the person who runs your PlentyChat server to check its mailbox (IMAP) settings.' :
      data.lastSync ? 'Last synced ' + syncTime.format(data.lastSync) : '');
    message(info, workspace.rehearsal ? 'This rehearsal is read-only.' : data.developer ? 'Email delivery is disabled in developer workspaces.' :
      data.state === 'demo' && workspace.role !== 'owner' ? 'Ask a workspace owner to add a sample email.' : '');
    liveGuide.hidden = blocked || data.state === 'demo';
    demoGuide.hidden = blocked || data.state !== 'demo' || workspace.role !== 'owner';
    const owner = workspace.role === 'owner';
    const previous = forwarding?.state;
    const pendingFocus = $('#email-forwarding-pending').contains(document.activeElement);
    renderForwarding(blocked ? undefined : data.forwarding);
    renderSendingDomain(blocked || !owner ? undefined : data.sendingDomain, data.sender.from ?? '');
    const connected = data.state === 'connected';
    $('#email-manual-guide').hidden = Boolean(data.forwarding) || connected || data.state === 'connecting';
    setText($('#email-manual-instructions'), owner
      ? 'On this PlentyChat server, your support mailbox is connected in the server’s settings. Ask the person who runs the server to follow the steps under Advanced email settings → Server configuration below.'
      : 'Ask a workspace owner to finish setting up your support email.');
    $('#email-replies-help').hidden = data.sender.mode !== 'unavailable' || !connected;
    setText($('[data-reply-sender]'), data.sender.from ?? '');
    $('#email-forwarding-replies').hidden = data.sender.mode !== 'smtp' || !data.sender.from;
    inboxButton.hidden = !connected;
    if (pendingFocus && forwarding?.state === 'verified') inboxButton.focus();
    refresh.hidden = Boolean(data.forwarding) && settingsError.hidden;
    $('#email-advanced').hidden = !owner || workspace.rehearsal;
    $('#email-server-settings').hidden = liveGuide.hidden;
    if (settings && (previous === 'verified') !== (forwarding?.state === 'verified')) void loadSettings(true);
  }

  async function refreshStatus({ force = false, manual = false } = {}) {
    if (!workspace || (!force && (refresh.disabled || connectButton.disabled || disconnectButton.disabled))) return;
    const current = version;
    const request = ++statusRequest;
    const active = () => current === version && request === statusRequest;
    refresh.disabled = checkForwarding.disabled = true;
    message(statusError);
    try {
      const data = await api(emailPath());
      if (!active()) return;
      renderStatus(data);
      if (manual && forwarding?.state === 'pending') notice('No test email yet. Check that forwarding is on and the subject matches, then try again in a minute.');
    } catch (failure) {
      if (!active()) return;
      if (!inbound.dataset.state) {
        status(inbound, '', 'Status unavailable');
        status(outbound, '', 'Status unavailable');
      }
      refresh.hidden = false;
      message(statusError, failure.status ? failure.message : 'Couldn’t check email status. Try again.');
    } finally {
      if (active()) refresh.disabled = checkForwarding.disabled = false;
    }
  }

  function editSignature() {
    const { brand = '', body = '', hasLogo = false } = settings.signatures.find(row => row.address === signatures.elements.address.value) || {};
    signatures.elements.brand.value = brand;
    signatures.elements.body.value = body;
    signatures.elements.logo.value = '';
    signatures.elements.removeLogo.checked = false;
    signatures.querySelector('[data-logo-status]').textContent = hasLogo ? 'Logo on file' : '';
    signatures.querySelector('[data-remove-logo]').hidden = !hasLogo;
  }

  function render(next) {
    settings = next;
    mode.elements.sameAddress.checked = next.sameAddress;
    mode.querySelector('[data-matching-senders]').textContent = next.matchingSenders.length ?
      'Approved sender addresses: ' + next.matchingSenders.join(', ') : 'No inbox addresses are approved as senders.';
    const address = signatures.elements.address.value;
    signatures.elements.address.replaceChildren(new Option('Default signature', ''), ...next.addresses.map(value => new Option(value, value)));
    signatures.elements.address.value = next.addresses.includes(address) ? address : '';
    $('#email-forward-settings').hidden = !next.canForward;
    editSignature();
  }

  function submit(form, action) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const current = version;
      const active = () => current === version;
      const button = form.querySelector('[type=submit]');
      if (button.disabled || !settings) return;
      const error = form.querySelector('.form-error');
      button.disabled = true;
      message(error);
      try {
        await action(emailPath(), active);
      } catch (failure) {
        if (active()) message(error, failure.message);
      } finally {
        if (active()) button.disabled = false;
      }
    });
  }

  signatures.elements.address.addEventListener('change', editSignature);
  submit(mode, async (path, active) => {
    await api(path + '/channel-settings', 'PATCH', { sameAddress: mode.elements.sameAddress.checked });
    if (active()) notice('Reply address settings saved.');
  });
  submit(fallback, async (path, active) => {
    const result = await api(path + '/messenger-fallback', 'PATCH', { minutes: fallback.elements.minutes.valueAsNumber });
    if (active()) { fallback.elements.minutes.value = result.minutes; notice('Reminder settings saved.'); }
  });
  submit(signatures, async (path, active) => {
    const { address, brand, body, logo, removeLogo } = signatures.elements;
    const image = logo.files[0];
    if (image && image.size > 256 * 1024) throw new Error('Choose a logo up to 256 KB.');
    const input = { address: address.value, brand: brand.value, body: body.value, removeLogo: removeLogo.checked };
    if (image) input.logo = await base64(image);
    if (!active()) return;
    const next = await api(path + '/signature', 'PATCH', input);
    if (active()) {
      settings = next;
      if (address.value === input.address) editSignature();
      notice('Email signature saved.');
    }
  });
  submit(forwarded, async (path, active) => {
    const file = forwarded.elements.source.files[0];
    if (!file || file.size > 12 * 1024 * 1024) throw new Error('Choose a forwarded email file up to 12 MB.');
    const source = await base64(file);
    if (!active()) return;
    const thread = await api(path + '/import-forward', 'POST', { source });
    if (active()) { openConversation(thread); notice('Forwarded email imported.'); }
  });

  async function loadSettings(reload = false) {
    if (workspace.role !== 'owner' || workspace.rehearsal || (settings && !reload)) return;
    const current = version;
    const canSend = workspace.environment !== 'developer';
    message(settingsError);
    try {
      const path = emailPath();
      const [data, reminder] = await Promise.all([api(path + '/channel-settings'), canSend ? api(path + '/messenger-fallback') : null]);
      if (current !== version) return;
      render(data);
      mode.closest('details').hidden = signatures.closest('details').hidden = false;
      $('#email-fallback-settings').hidden = !reminder;
      if (reminder) fallback.elements.minutes.value = reminder.minutes;
    } catch (failure) {
      if (current === version) {
        message(settingsError, failure.message);
        refresh.hidden = false;
      }
    } finally {
      if (current === version) controls.hidden = false;
    }
  }

  refresh.addEventListener('click', () => {
    void refreshStatus();
    if (!settingsError.hidden) void loadSettings();
  });
  checkForwarding.addEventListener('click', () => void refreshStatus({ manual: true }));
  inboxButton.addEventListener('click', openInbox);

  async function changeForwarding(button, method, body, focus) {
    if (!workspace || connectButton.disabled || disconnectButton.disabled) return;
    const current = version;
    button.disabled = true;
    message(forwardingError);
    try {
      await api(emailPath() + '/forwarding', method, body);
      if (current !== version) return;
      const changed = editingAddress;
      editingAddress = false;
      await refreshStatus({ force: true });
      if (current === version && !focus.closest('[hidden]')) focus.focus();
      if (changed && current === version) notice('Support address updated.');
    } catch (failure) {
      if (current === version) {
        message(forwardingError, failure.message);
        forwardingError.focus();
      }
    } finally {
      if (current === version) button.disabled = false;
    }
  }

  connect.addEventListener('submit', event => {
    event.preventDefault();
    void changeForwarding(connectButton, 'POST', { address: connect.elements.address.value },
      editingAddress ? changeAddress : $('#email-forwarding-destination'));
  });
  changeAddress.addEventListener('click', () => {
    if (forwarding?.state !== 'pending') return;
    editingAddress = true;
    message(forwardingError);
    connect.elements.address.value = forwarding.address;
    renderForwarding(forwarding);
    connect.elements.address.focus();
    connect.elements.address.select();
  });
  cancelAddress.addEventListener('click', () => {
    editingAddress = false;
    message(forwardingError);
    connect.reset();
    renderForwarding(forwarding);
    changeAddress.focus();
  });
  disconnectButton.addEventListener('click', () => {
    if (forwarding?.destination && window.confirm('Disconnect forwarding? PlentyChat will stop receiving mail sent to this forwarding address.')) {
      void changeForwarding(disconnectButton, 'DELETE', { destination: forwarding.destination }, connect.elements.address);
    }
  });

  sample.addEventListener('click', async () => {
    if (!workspace || sample.disabled) return;
    const current = version;
    sample.disabled = true;
    message(statusError);
    try {
      await api(emailPath() + '/demo', 'POST', {});
      if (current !== version) return;
      openInbox();
      notice('Sample email received.');
    } catch (failure) {
      if (current === version) message(statusError, failure.message);
    } finally {
      if (current === version) sample.disabled = false;
    }
  });
  async function copy(example, copied) {
    const current = version;
    try {
      await navigator.clipboard.writeText(example.textContent);
      if (current === version) notice(copied);
    } catch {
      if (current !== version) return;
      const selection = getSelection();
      selection.selectAllChildren(example);
      notice('Text selected. Copy it with your keyboard or browser menu.');
    }
  }
  for (const button of page.querySelectorAll('[data-email-copy]'))
    button.addEventListener('click', () => void copy($('#' + button.dataset.emailCopy), button.dataset.copyNotice));

  async function changeSendingDomain(button, method, path, body, done) {
    if (!workspace || domainButtons.some(control => control.disabled)) return;
    const current = version;
    button.disabled = true;
    message(domainError);
    try {
      const next = await api(emailPath() + path, method, body);
      if (current !== version) return;
      done?.(next);
      await refreshStatus({ force: true });
    } catch (failure) {
      if (current === version) {
        message(domainError, failure.message);
        domainError.focus();
      }
    } finally {
      if (current === version) button.disabled = false;
    }
  }
  domainStart.addEventListener('click', () => void changeSendingDomain(domainStart, 'POST', '/sending-domain',
    { domain: sendingDomain?.domain }, () => notice('Add the three DNS records below, then check them.')));
  domainCheck.addEventListener('click', () => void changeSendingDomain(domainCheck, 'POST', '/sending-domain/check', {}, next => {
    notice(next.state === 'verified' ? 'Domain verified. Email now comes from your support address.'
      : next.state === 'failed' ? 'Amazon SES stopped checking this domain.'
        : 'Records not found yet. DNS changes can take a while; PlentyChat keeps checking.');
  }));
  domainRemove.addEventListener('click', () => {
    if (sendingDomain?.domain && window.confirm(`Stop sending from ${sendingDomain.domain}? Replies go back to coming from your PlentyChat address.`))
      void changeSendingDomain(domainRemove, 'DELETE', '/sending-domain', {}, () => notice('Sending domain removed.'));
  });

  function clear() {
    version++;
    workspace = settings = null;
    liveGuide.hidden = demoGuide.hidden = controls.hidden = true;
    $('#email-advanced').hidden = true;
    refresh.hidden = false;
    editingAddress = false;
    renderForwarding();
    renderSendingDomain();
    message(domainError);
    for (const button of domainButtons) button.disabled = false;
    connect.reset();
    sample.disabled = refresh.disabled = checkForwarding.disabled = connectButton.disabled = disconnectButton.disabled = false;
    for (const detail of page.querySelectorAll('details[open]')) detail.open = false;
    for (const form of forms) {
      form.reset();
      form.closest('details').hidden = true;
      form.querySelector('[type=submit]').disabled = false;
      message(form.querySelector('.form-error'));
    }
    signatures.elements.address.replaceChildren();
    imapExample.textContent = '';
    for (const id of ['email-inbound-address', 'email-inbound-detail', 'email-outbound-address'])
      $('#' + id).textContent = '';
    message(info);
    message(statusError);
    message(forwardingError);
    message(settingsError);
    status(inbound, '', 'Checking…');
    status(outbound, '', 'Checking…');
    badge.hidden = true;
  }

  return {
    clear,
    open(record) {
      clear();
      workspace = record;
      imapExample.textContent = JSON.stringify([{ workspace: record.slug, address: 'support@example.com', host: 'imap.example.com',
        username: 'support@example.com', password: 'your-imap-credential', port: 993, folder: 'INBOX' }], null, 2);
      page.scrollTop = 0;
      void refreshStatus();
      void loadSettings();
    },
  };
}
