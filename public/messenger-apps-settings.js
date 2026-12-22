import { showSettingsEditor } from './workspace-settings.js';
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function initMessengerAppsSettings({ api, escape, workspace, notice }) {
  const dialog = document.querySelector('#messenger-apps-dialog');
  const category = document.querySelector('#messenger-app-category');
  const catalog = document.querySelector('#messenger-app-catalog');
  const main = document.querySelector('#messenger-app-settings');
  const form = document.querySelector('#messenger-app-slot-form');
  const slots = document.querySelector('#messenger-app-slots');
  const reservations = document.querySelector('#messenger-app-reservations');
  const error = document.querySelector('#messenger-app-error');
  let settings;
  let generation = 0;
  let saving = false;
  const path = extra => '/api/workspaces/' + workspace().id + '/messenger-apps' + (extra || '');

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function draw() {
    const apps = settings.apps.filter(app => !category.value || app.category === category.value);
    catalog.innerHTML = apps.map(app => `<article class="messenger-app-entry">
      <header><span class="messenger-app-icon" aria-hidden="true"><svg class="ch-icon"><use href="#ch-icon-${app.key === 'scheduling' ? 'calendar' : 'apps'}"/></svg></span>
        <div><h3>${escape(app.title)}</h3><small>${escape(app.category)}</small></div>
        <span class="badge badge-dot"${app.installed ? ' data-tone="green"' : ''}>${app.installed ? 'Installed' : 'Available'}</span></header>
      <p>${escape(app.description)}</p>
      <button class="button ${app.installed ? '' : 'primary'}" type="button" data-messenger-install="${escape(app.key)}">${app.installed ? 'Uninstall' : 'Install'} ${escape(app.title)}</button>
    </article>`).join('') || '<p class="ch-empty-text">No apps in this category.</p>';
    const scheduling = apps.find(app => app.key === 'scheduling' && app.installed);
    main.hidden = !scheduling;
    if (!scheduling) return;
    slots.innerHTML = settings.slots.length ? `<div class="desk-table-wrap"><table class="desk-table messenger-app-table"><thead><tr><th scope="col">Appointment</th><th scope="col">Seats reserved</th><th scope="col">Status</th><th scope="col"><span class="ch-visually-hidden">Actions</span></th></tr></thead>
      <tbody>${settings.slots.map(slot => `<tr><th scope="row">${escape(date.format(slot.startAt))}</th><td>${slot.reserved} / ${slot.capacity}</td>
        <td><span class="badge badge-dot"${slot.open ? ' data-tone="green"' : ''}>${slot.open ? 'Open' : 'Closed'}</span></td><td class="messenger-app-row-action"><button class="button small" type="button" data-messenger-slot="${slot.id}">${slot.open ? 'Close slot' : 'Open slot'}</button></td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="ch-empty-text">No slots yet. Add your first time above.</p>';
    reservations.innerHTML = settings.reservations.length ? `<div class="desk-table-wrap"><table class="desk-table messenger-app-table"><thead><tr><th scope="col">Appointment</th><th scope="col">Booked by</th><th scope="col">Post</th></tr></thead>
      <tbody>${settings.reservations.map(entry => `<tr><th scope="row">${escape(date.format(entry.startAt))}</th><td>${escape(entry.customer || 'Visitor')}</td>
        <td>${escape(entry.post)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="ch-empty-text">No bookings yet. They appear here when customers book from a post.</p>';
  }

  async function open() {
    if (workspace()?.role !== 'owner' || dialog.open) return;
    const current = ++generation;
    saving = false;
    settings = null;
    catalog.inert = main.inert = false;
    category.value = '';
    catalog.replaceChildren();
    main.hidden = true;
    form.reset();
    showError();
    showSettingsEditor(dialog);
    try {
      const data = await api(path());
      if (current !== generation || !dialog.open) return;
      settings = data;
      draw();
    } catch (failure) { if (current === generation && dialog.open) showError(failure.message); }
  }

  async function write(suffix, method, payload, message) {
    if (saving) return;
    const current = generation;
    saving = true;
    catalog.inert = main.inert = true;
    showError();
    try {
      const data = await api(path(suffix), method, payload);
      if (current !== generation || !dialog.open) return;
      settings = data;
      draw();
      notice(message);
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    } finally {
      if (current === generation) {
        saving = false;
        catalog.inert = main.inert = false;
      }
    }
  }

  category.addEventListener('change', () => { if (settings) draw(); });
  catalog.addEventListener('click', event => {
    const button = event.target.closest('[data-messenger-install]');
    if (!button) return;
    const app = settings.apps.find(app => app.key === button.dataset.messengerInstall);
    void write('', 'POST', { app: app.key, installed: !app.installed }, app.installed ? 'Scheduling uninstalled.' : 'Scheduling installed.');
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const fields = form.elements;
    void write('/scheduling/slots', 'POST', {
      startAt: new Date(fields.startAt.value).getTime(), minutes: fields.minutes.valueAsNumber, capacity: fields.capacity.valueAsNumber,
    }, 'Appointment slot added.');
  });
  slots.addEventListener('click', event => {
    const button = event.target.closest('[data-messenger-slot]');
    if (!button) return;
    const slot = settings.slots.find(slot => slot.id === Number(button.dataset.messengerSlot));
    void write('/scheduling/slots/' + slot.id, 'PATCH', { open: !slot.open }, slot.open ? 'Slot closed.' : 'Slot reopened.');
  });
  return { open, close: () => { if (dialog.open) dialog.close(); } };
}
