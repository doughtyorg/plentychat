const appointmentTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const endTime = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

function element(tag, value) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  return node;
}

export function bookingCard(app, { opened, selection, submit }) {
  const card = element('section');
  card.className = 'chat-booking-card';
  const heading = element('h3', app.title);
  const body = element('p');
  card.append(heading, body);
  if (app.booking) {
    body.setAttribute('role', 'status');
    body.tabIndex = -1;
    body.textContent = 'Appointment booked for ' + appointmentTime.format(app.booking.startAt) + '.';
    return card;
  }
  if (!app.slots.length) {
    body.textContent = 'There are no available appointments.';
    return card;
  }
  body.textContent = 'Times are shown in your time zone.';
  const form = element('form');
  const label = element('label', 'Appointment time');
  const select = element('select');
  select.name = 'slot';
  select.required = true;
  select.append(new Option('Choose an appointment', ''), ...app.slots.map(slot =>
    new Option(`${appointmentTime.format(slot.startAt)} – ${endTime.format(slot.endAt)}`, slot.id)));
  if (selection && app.slots.some(slot => String(slot.id) === selection)) select.value = selection;
  label.append(select);
  const save = element('button', 'Book appointment');
  save.className = 'action-button';
  save.type = 'submit';
  save.disabled = !opened;
  form.append(label, save);
  card.append(form);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    try { await submit(Number(select.value)); }
    finally { save.disabled = false; }
  });
  return card;
}
