const $ = selector => document.querySelector(selector);

export function createTicketFields(fields, initial = {}) {
  const element = document.createElement('div');
  const values = Object.assign(Object.create(null), initial);
  let controls = new Map();

  function readValues() {
    for (const [key, input] of controls) {
      if (input.type === 'checkbox') values[key] = input.checked;
      else if (input.type === 'number') values[key] = input.value ? input.valueAsNumber : null;
      else values[key] = input.value;
    }
    return values;
  }

  function render() {
    const inputs = new Map();
    const labels = [];
    for (const field of fields) {
      if (field.condition && (!inputs.has(field.condition.field) || values[field.condition.field] !== field.condition.value)) {
        delete values[field.key];
        continue;
      }
      const label = document.createElement('label');
      label.append(field.label);
      const input = document.createElement(field.kind === 'select' ? 'select' : 'input');
      input.setAttribute('aria-label', field.label);
      if (field.kind === 'select') {
        input.add(new Option('Choose an option', ''));
        for (const option of field.options) input.add(new Option(option, option));
      } else {
        input.type = field.kind;
        if (field.kind === 'text') input.maxLength = 4000;
        if (field.kind === 'number') input.step = 'any';
      }
      if (field.kind === 'checkbox') input.checked = values[field.key] === true;
      else {
        input.value = values[field.key] ?? '';
        input.required = field.required;
      }
      if (fields.some(item => item.condition?.field === field.key)) input.addEventListener('change', () => {
        if (controls.get(field.key) !== input) return;
        readValues();
        render();
        controls.get(field.key)?.focus();
      });
      inputs.set(field.key, input);
      label.append(input);
      labels.push(label);
    }
    controls = inputs;
    element.replaceChildren(...labels);
  }

  render();
  return { element, readValues };
}

export function initChatTicketSpace({ request, saveToken, visitorToken, closeOtherSpace, openConversation, helpCenter, openSignedInHelp }) {
  const pane = $('#chat-ticket-space');
  const button = $('#choose-ticket-space');
  const widget = $('.chat-card');
  const list = $('#widget-ticket-results');
  const feedback = $('#widget-ticket-feedback');
  const editor = $('#widget-ticket-editor');
  const typeSelect = editor.elements.typeId;
  const guestFields = $('#widget-ticket-contact');
  const attributeContainer = $('#widget-ticket-attributes');
  const newTicket = $('#widget-new-ticket');
  const portal = $('#widget-company-portal');
  const error = $('#widget-ticket-error');
  let data;
  let typesSnapshot;
  let recordsSnapshot;
  let fields;
  let pending = false;
  let session = 0;

  function formatValue(value) {
    return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);
  }

  function renderDetails(ticket, open) {
    const item = document.createElement('details');
    item.dataset.ticketId = ticket.id;
    item.open = open;
    const title = document.createElement('summary');
    const subject = document.createElement('strong');
    subject.textContent = '#' + ticket.id + ' ' + ticket.title;
    const state = document.createElement('span');
    state.textContent = ticket.state;
    title.append(subject, state);
    const type = document.createElement('p');
    type.textContent = ticket.type;
    const attributes = document.createElement('dl');
    for (const { label, value } of ticket.fields) {
      const term = document.createElement('dt');
      term.textContent = label;
      const description = document.createElement('dd');
      description.textContent = formatValue(value);
      attributes.append(term, description);
    }
    item.append(title, type, attributes);
    if (ticket.conversationId) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button';
      button.textContent = 'Open conversation';
      button.addEventListener('click', () => { closeOtherSpace(); openConversation(ticket.conversationId); });
      item.append(button);
    }
    return item;
  }

  function setError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function loadAttributes() {
    const type = data?.types.find(item => item.id === Number(typeSelect.value));
    fields = createTicketFields(type?.fields || [], type?.values);
    attributeContainer.replaceChildren(fields.element);
  }

  function update(next) {
    data = next;
    portal.hidden = !next.portalPath;
    if (next.portalPath) portal.href = next.portalPath;
    const types = JSON.stringify(next.types);
    newTicket.hidden = next.types.length === 0 || !editor.hidden;
    if (types !== typesSnapshot) {
      typesSnapshot = types;
      const active = typeSelect.value;
      typeSelect.replaceChildren(...next.types.map(item => new Option(item.name, item.id, false, String(item.id) === active)));
      if (!editor.hidden) loadAttributes();
    }
    guestFields.hidden = next.identified;
    guestFields.disabled = next.identified;
    if (!next.types.length && !editor.hidden) editor.hidden = true;

    const records = JSON.stringify(next.tickets);
    if (records === recordsSnapshot) return;
    recordsSnapshot = records;
    const open = new Set([...list.querySelectorAll('details[open]')].map(item => Number(item.dataset.ticketId)));
    list.replaceChildren(...next.tickets.map(ticket => renderDetails(ticket, open.has(ticket.id))));
    if (!next.tickets.length) {
      const placeholder = document.createElement('p');
      placeholder.textContent = 'No tickets yet.';
      list.append(placeholder);
    }
  }

  async function read() {
    const response = await request('tickets', undefined, helpCenter ? { helpCenter } : undefined);
    if (!response.ok) throw new Error('Tickets are temporarily unavailable.');
    return response.json();
  }

  async function refresh() {
    if (pane.hidden || pending) return;
    const generation = session;
    pending = true;
    try {
      const next = await read();
      if (generation === session) update(next);
    } catch (failure) {
      if (generation === session) feedback.textContent = failure.message;
    } finally {
      if (generation === session) pending = false;
    }
  }

  function hide() {
    pane.hidden = true;
    button.setAttribute('aria-pressed', 'false');
  }

  function open() {
    closeOtherSpace();
    widget.dataset.space = 'tickets';
    $('#choose-help-space').setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
    pane.hidden = false;
    $('#widget-tickets-title').focus();
    refresh();
  }

  button.addEventListener('click', open);
  portal.addEventListener('click', event => {
    if (openSignedInHelp(portal.href)) event.preventDefault();
  });
  newTicket.addEventListener('click', () => {
    setError();
    editor.hidden = false;
    newTicket.hidden = true;
    loadAttributes();
    editor.elements.title.focus();
  });
  $('#widget-cancel-ticket').addEventListener('click', () => {
    editor.reset();
    setError();
    editor.hidden = true;
    newTicket.hidden = !data?.types.length;
    newTicket.focus();
  });
  typeSelect.addEventListener('change', loadAttributes);
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = editor.querySelector('[type=submit]');
    if (submit.disabled) return;
    const generation = session;
    submit.disabled = true;
    setError();
    try {
      const response = await request('tickets', { typeId: Number(typeSelect.value), title: editor.elements.title.value,
        name: editor.elements.name.value, email: editor.elements.email.value, visitor_token: visitorToken(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, values: fields.readValues(),
      });
      const result = await response.json();
      if (generation !== session) return;
      if (!response.ok) throw new Error(result.error);
      session++;
      pending = false;
      if (result.token) saveToken(result.token);
      feedback.textContent = 'Ticket #' + result.ticket.id + ' submitted.';
      editor.reset();
      editor.hidden = true;
      update({ ...data, identified: true, tickets: [result.ticket, ...data.tickets] });
      list.querySelector('summary')?.focus();
      refresh();
    } catch (failure) {
      if (generation === session) setError(failure.message);
    } finally {
      submit.disabled = false;
    }
  });

  return { hide, refresh, reset() {
    session++;
    pending = false;
    data = undefined;
    typesSnapshot = undefined;
    recordsSnapshot = undefined;
    feedback.textContent = '';
    portal.hidden = true;
    editor.reset();
    editor.hidden = true;
    newTicket.hidden = true;
    list.replaceChildren();
    setError();
    refresh();
  } };
}
