import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const eventDate = event => new Date(event.occurredAt * 1000);

export function initEvents({ api, escape, icon, notice, openView }) {
  const view = $('#events-view');
  const list = $('#events-results');
  const name = $('#event-name-filter');
  const source = $('#event-source-filter');
  const contactFilter = $('#event-contact-filter');
  const latest = $('#refresh-events');
  const older = $('#load-older-events');
  const setup = $('#event-setup-dialog');
  const keyButton = $('#change-event-key');
  const rotate = $('#confirm-event-rotation');
  const keyValue = $('#event-key-value');
  let workspace;
  let contact;
  let rows = [];
  let next;
  let hasOlderPages = false;
  let listRequest = 0;
  let setupRequest = 0;
  let liveTimer;
  let key;
  let changingKey = false;

  const path = resource => `/api/workspaces/${workspace.id}/${resource}`;
  const moment = event => `<time datetime="${eventDate(event).toISOString()}">${timestamp.format(eventDate(event))}</time>`;
  const sourceLabel = event => event.source === 'browser' ? 'Browser' : 'Server';

  const metadataValue = value => typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
  const initials = label => String(label || '').trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] || '').join('').toUpperCase();

  function metadataDisplay(event) {
    const entries = Object.entries(event.metadata);
    if (!entries.length) return '<span class="event-metadata-empty">—</span>';
    const summary = entries.slice(0, 2).map(([key, value]) => `<span class="event-metadata-pair"><span>${escape(key)}</span> ${escape(metadataValue(value))}</span>`).join('') +
      (entries.length > 2 ? `<span class="event-metadata-more">+${entries.length - 2}</span>` : '');
    return `<details class="event-metadata"><summary aria-label="Show metadata for ${escape(event.name)}">${summary}</summary>
      <dl>${entries.map(([key, value]) => `<div><dt>${escape(key)}</dt><dd>${escape(metadataValue(value))}</dd></div>`).join('')}</dl></details>`;
  }

  function emptyState() {
    if (name.value || source.value || contact) return `<div class="desk-empty event-empty"><span class="desk-empty-icon" aria-hidden="true">${icon('search')}</span>
      <h3>No matching events</h3><p>No events match these filters. Try another event name, source, or contact.</p></div>`;
    return `<div class="desk-empty event-empty"><span class="desk-empty-icon" aria-hidden="true">${icon('code')}</span>
      <h3>No events yet</h3><p>Events will appear here when your site or server sends them. Track sign-ups, orders, and other actions to filter contacts and trigger messages.</p>
      <button class="button primary" type="button" data-open-event-setup>Set up tracking</button></div>`;
  }

  function render() {
    older.hidden = !next;
    contactFilter.hidden = !contact;
    if (contact) contactFilter.innerHTML = `<span class="event-chip-label">Contact</span>${escape(contact.name)} ${icon('close')}`;
    if (contact) contactFilter.setAttribute('aria-label', `Remove contact filter: ${contact.name}`);
    list.innerHTML = rows.length ? `<table class="event-table">
      <thead><tr><th scope="col">Event</th><th scope="col">Contact</th><th scope="col">Source</th><th scope="col">Occurred</th><th scope="col">Metadata</th></tr></thead>
      <tbody>${rows.map(event => `<tr><th scope="row"><code class="event-name">${escape(event.name)}</code></th>
        <td><button class="contact-link event-contact" type="button" data-filter-contact="${event.contactId}" data-contact-name="${escape(event.contactName)}">${event.contactAvatarUrl
          ? `<span class="avatar tone-${event.contactId % 5 + 1} has-avatar-img" data-initials="${escape(initials(event.contactName))}" aria-hidden="true"><img class="avatar-img" src="${escape(event.contactAvatarUrl)}" alt=""></span>`
          : `<span class="avatar tone-${event.contactId % 5 + 1}" aria-hidden="true">${escape(initials(event.contactName))}</span>`}<span>${escape(event.contactName)}</span></button></td>
        <td><span class="badge${event.source === 'browser' ? ' blue' : ''}">${sourceLabel(event)}</span></td><td>${moment(event)}</td><td>${metadataDisplay(event)}</td></tr>`).join('')}</tbody>
      </table>` : emptyState();
  }

  async function reload(append = false) {
    if (view.hidden || !workspace || (append && !next)) return;
    const request = ++listRequest;
    const query = new URLSearchParams();
    if (name.value) query.set('name', name.value);
    if (source.value) query.set('source', source.value);
    if (contact) query.set('contact', contact.id);
    if (append) query.set('before', next);
    older.disabled = true;
    latest.hidden = true;
    if (!rows.length) list.innerHTML = '<p class="list-empty">Loading events…</p>';
    try {
      const result = await api(`${path('events')}?${query}`);
      if (request !== listRequest || view.hidden) return;
      const selectedName = name.value;
      const options = '<option value="">All event names</option>' + result.catalog.map(item =>
        `<option value="${escape(item.name)}">${escape(item.name)} (${item.count})</option>`).join('');
      if (name.innerHTML !== options) name.innerHTML = options;
      name.value = selectedName;
      rows = append ? [...rows, ...result.events] : result.events;
      hasOlderPages = append;
      next = result.next;
      render();
    } catch (error) {
      if (request !== listRequest) return;
      if (rows.length) notice(error.message);
      else list.innerHTML = `<p class="list-empty" role="alert">${escape(error.message || 'Could not load events.')}</p>`;
    } finally { if (request === listRequest) older.disabled = false; }
  }

  function openContact(id, label) {
    contact = { id, name: label };
    name.value = '';
    source.value = '';
    openView();
  }

  function onActivity() {
    if (view.hidden || liveTimer) return;
    liveTimer = setTimeout(() => {
      liveTimer = null;
      if (view.hidden) return;
      if (hasOlderPages || list.querySelector('details[open]') || list.contains(document.activeElement)) latest.hidden = false;
      else reload();
    }, 400);
  }

  name.addEventListener('change', () => reload());
  source.addEventListener('change', () => reload());
  latest.addEventListener('click', () => reload());
  older.addEventListener('click', () => reload(true));
  contactFilter.addEventListener('click', () => { contact = null; reload(); });
  list.addEventListener('click', event => {
    if (event.target.closest('[data-open-event-setup]')) return openSetup();
    const button = event.target.closest('[data-filter-contact]');
    if (button) openContact(Number(button.dataset.filterContact), button.dataset.contactName ?? button.textContent);
  });

  function setupError(message = '') {
    const alert = $('#event-setup-error');
    alert.textContent = message;
    alert.hidden = !message;
  }

  function renderKey() {
    const owner = workspace?.role === 'owner';
    const status = $('#event-key-status');
    if (owner && key) status.innerHTML = `<span class="badge green badge-dot">Active</span><span>Key ending in <code>${escape(key.lastFour)}</code></span>`;
    else status.textContent = !owner ? 'Only a workspace owner can generate the event key. Ask an owner to create it and share it with your developer.' :
      'No event key yet. Choose Generate key to create one.';
    keyButton.hidden = !owner;
    keyButton.textContent = key ? 'Replace key…' : 'Generate key';
  }

  function clearKey() {
    setupRequest++;
    rotate.hidden = true;
    $('#new-event-key').hidden = true;
    keyValue.value = '';
    key = null;
    keyButton.hidden = true;
    setupError();
  }

  async function openSetup() {
    if (!workspace || setup.open) return;
    clearKey();
    const request = setupRequest;
    const apiOrigin = document.documentElement.dataset.apiOrigin || location.origin;
    $('#server-event-example').textContent = [
      `POST ${apiOrigin}/events`,
      'Authorization: Bearer <workspace event key>',
      'Content-Type: application/json',
      '',
      '{',
      '  "event_name": "sample-ordered",',
      `  "created_at": ${Math.floor(Date.now() / 1000)},`,
      '  "user_id": "customer-123",',
      '  "metadata": { "order_id": "1234" }',
      '}',
    ].join('\n');
    $('#identity-event-example').textContent = [
      `POST ${apiOrigin}/events/identity`,
      'Authorization: Bearer <workspace event key>',
      'Content-Type: application/json',
      '',
      '{ "user_id": "customer-123", "name": "Sam Lee", "email": "sam@example.com" }',
    ].join('\n');
    if (workspace.role === 'owner') $('#event-key-status').textContent = 'Loading key…';
    else renderKey();
    showSettingsEditor(setup);
    if (workspace.role !== 'owner') return;
    try {
      const result = await api(path('event-key'));
      if (request !== setupRequest) return;
      key = result.key;
      renderKey();
    } catch (error) { if (request === setupRequest) setupError(error.message); }
  }

  async function changeKey(replace) {
    if (changingKey || workspace?.role !== 'owner') return;
    const request = setupRequest;
    const close = $('#close-event-setup');
    const confirm = $('#rotate-event-key');
    changingKey = close.disabled = keyButton.disabled = confirm.disabled = true;
    setupError();
    try {
      const result = await api(path('event-key'), 'POST', { rotate: replace });
      if (request !== setupRequest) return;
      key = { lastFour: result.lastFour };
      rotate.hidden = true;
      renderKey();
      keyValue.value = result.key;
      $('#new-event-key').hidden = false;
      keyValue.select();
    } catch (error) { if (request === setupRequest) setupError(error.message); }
    finally { changingKey = close.disabled = keyButton.disabled = confirm.disabled = false; }
  }

  $('#show-event-setup').addEventListener('click', openSetup);
  setup.addEventListener('click', async event => {
    const button = event.target.closest('[data-copy-event-code]');
    const code = button?.parentElement.querySelector('pre');
    if (!code) return;
    try { await navigator.clipboard.writeText(code.textContent); notice('Example copied'); }
    catch { getSelection().selectAllChildren(code); }
  });
  setup.addEventListener('cancel', event => { if (changingKey) event.preventDefault(); });
  setup.addEventListener('close', () => { if (!setup.open) clearKey(); });
  keyButton.addEventListener('click', () => { if (key) rotate.hidden = false; else changeKey(false); });
  $('#cancel-event-rotation').addEventListener('click', () => { rotate.hidden = true; keyButton.focus(); });
  $('#rotate-event-key').addEventListener('click', () => changeKey(true));
  $('#copy-event-key').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(keyValue.value); notice('Event key copied'); }
    catch { keyValue.select(); setupError('Copy the selected key with your keyboard.'); }
  });

  return {
    reload, onActivity, openContact,
    recent(profile) {
      const events = profile.events || [];
      return `<div class="contact-section-heading"><h3>Recent events</h3>
        <button class="button contact-edit-button" type="button" data-view-contact-events="${profile.id}" data-contact-name="${escape(profile.name)}">View events</button></div>
        ${events.length ? `<ul class="recent-events">${events.map(event => `<li><strong>${escape(event.name)}</strong>
          <span>${sourceLabel(event)} · ${moment(event)}</span></li>`).join('')}</ul>` : '<p class="contact-empty">No events recorded.</p>'}`;
    },
    selectWorkspace(value) {
      workspace = value;
      rows = [];
      next = contact = null;
      hasOlderPages = false;
      listRequest++;
      clearTimeout(liveTimer);
      liveTimer = null;
      name.innerHTML = '<option value="">All event names</option>';
      source.value = '';
      list.replaceChildren();
      contactFilter.hidden = older.hidden = latest.hidden = true;
      if (setup.open) setup.close();
      clearKey();
    },
  };
}
