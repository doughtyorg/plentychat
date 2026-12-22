(() => {
  const $ = selector => document.querySelector(selector);
  const slug = location.pathname.split('/').at(-1);
  const endpoint = '/api/browser-line/' + encodeURIComponent(slug);
  const menu = $('#browser-line-menu');
  const options = $('#browser-line-options');
  const greeting = $('#browser-line-greeting');
  const form = $('#browser-line-intake');
  const submit = form.querySelector('button');
  const status = $('#browser-line-status');
  const handoff = $('#browser-line-handoff');
  const wording = { team: 'Join browser call queue', callback: 'Open Messenger for your callback', chat: 'Continue in Messenger' };
  let selected;

  function showError(message = '') {
    status.textContent = message;
    status.hidden = !message;
  }

  function choose(button) {
    if (!button || submit.disabled || menu.hidden) return;
    selected = Number(button.dataset.digit);
    for (const candidate of options.querySelectorAll('button'))
      candidate.setAttribute('aria-pressed', String(candidate === button));
    submit.textContent = wording[button.dataset.kind];
    form.hidden = false;
    showError();
  }

  options.addEventListener('click', event => choose(event.target.closest('button')));
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
      event.target.closest?.('input,textarea,select,button,[contenteditable]') || !/^[1-9]$/.test(event.key)) return;
    choose(options.querySelector(`[data-digit="${event.key}"]`));
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || submit.disabled) return;
    submit.disabled = true;
    showError();
    try {
      sessionStorage.removeItem('bettercom:browser-line:' + slug);
      const response = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...Object.fromEntries(new FormData(form)), option: selected }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error);
      sessionStorage.setItem('bettercom:browser-line:' + slug,
        JSON.stringify({ token: payload.token, thread: payload.thread, kind: payload.kind }));
      handoff.href = payload.messenger;
      handoff.textContent = wording[payload.kind];
      handoff.hidden = false;
      form.hidden = menu.hidden = true;
      greeting.textContent = payload.kind === 'callback' ? 'Your callback request is in the queue.'
        : payload.kind === 'team' ? 'Your browser call is ready to queue.' : 'Your message is ready in Messenger.';
      handoff.focus();
    } catch (error) {
      showError(error.message || 'Could not open this support line.');
    } finally { submit.disabled = false; }
  });

  fetch(endpoint).then(async response => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    $('#browser-line-name').textContent = data.name;
    greeting.textContent = data.greeting;
    for (const item of data.options) {
      const button = document.createElement('button');
      const digit = document.createElement('span');
      digit.className = 'browser-line-key';
      digit.textContent = item.key;
      button.type = 'button';
      button.className = 'button';
      button.dataset.digit = item.key;
      button.dataset.kind = item.kind;
      button.setAttribute('aria-pressed', 'false');
      button.append(digit, document.createTextNode(' ' + item.title));
      options.append(button);
    }
    menu.hidden = false;
  }).catch(error => {
    greeting.textContent = '';
    showError(error.message);
  });
})();
