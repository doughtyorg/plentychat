export function mountTicketEngineering(root, { detail, canCreate, api, endpoint, escape, options, ticketButton,
  openComposer, isCurrent, refresh, notice, showError }) {
  const { ticket, engineeringIssue: issue, operationalTickets = [] } = detail;
  const state = row => {
    const group = row.states?.find(item => item.label === row.stateLabel)?.group || '';
    return '<span class="ticket-state" data-group="' + escape(group) + '"><span class="ticket-status-dot" aria-hidden="true"></span>' + escape(row.stateLabel) + '</span>';
  };
  if (ticket.category === 'tracker') {
    if (operationalTickets.length) root.innerHTML = '<header class="ticket-section-heading"><h3>Linked operational tickets</h3></header><ul class="ticket-linked">' +
      operationalTickets.map(row => '<li class="ticket-linked-row">' + ticketButton(row) + ' ' + state(row) + '</li>').join('') + '</ul>';
    else root.hidden = true;
    return;
  }
  if (!issue && !canCreate) { root.hidden = true; return; }

  const path = endpoint('/tickets/' + ticket.id + '/engineering');
  const issueChoices = issue && issue.states.map(state => '<label>When issue moves to ' + escape(state.label) +
    '<select name="map-' + escape(state.key) + '">' +
    options([['', 'Leave ticket unchanged'], ...detail.type.states.map(item => [item.key, item.label])], issue.mapping[state.key] || '') +
    '</select></label>').join('');
  root.innerHTML = '<header class="ticket-section-heading"><h3>Engineering issue</h3></header>' + (issue ?
    '<div class="ticket-linked-row">' + ticketButton(issue) + ' ' + state(issue) + '</div>' +
    '<details class="ticket-engineering-mapping"><summary>Configure status mapping</summary><form class="desk-form" data-engineering-mapping>' +
    '<p class="desk-field-hint">Mapped changes apply when the engineering issue enters the selected state.</p>' + issueChoices +
    '<div class="ticket-section-actions"><button class="button" type="button" data-unlink-issue>Unlink issue</button> ' +
    '<button class="button primary small" type="submit">Save status mapping</button></div></form></details>' :
    '<p class="ticket-section-empty">Link this ticket to a Tracker so engineering progress updates it automatically.</p>' +
    '<div class="ticket-section-actions ticket-section-actions-start"><button class="button small" type="button" data-new-engineering-issue>Create engineering issue</button> ' +
    '<button class="button small" type="button" data-existing-engineering-issue>Link existing Tracker</button></div>' +
    '<form class="desk-form" data-link-existing-issue hidden><label>Tracker ticket<select name="issueId" required></select></label>' +
    '<div class="ticket-section-actions"><button class="button primary small" type="submit">Link issue</button></div></form>') +
    '<p class="form-error" role="alert" hidden></p>';
  const output = root.querySelector('.form-error');
  let pending = false;
  async function save(input, button, success) {
    if (pending) return;
    pending = button.disabled = true;
    showError(output, '');
    try {
      await api(path, 'POST', { ...input, revision: ticket.revision });
      if (isCurrent()) { notice(success); refresh(); }
    } catch (error) { if (isCurrent()) showError(output, error.message); }
    finally { pending = button.disabled = false; }
  }

  if (issue) {
    const mapping = root.querySelector('[data-engineering-mapping]');
    mapping.addEventListener('submit', event => {
      event.preventDefault();
      const pairs = [...new FormData(mapping)].filter(([, choice]) => choice).map(([name, choice]) => [name.slice(4), choice]);
      save({ action: 'configure', mapping: Object.fromEntries(pairs) }, mapping.querySelector('[type=submit]'), 'Status mapping saved');
    });
    root.querySelector('[data-unlink-issue]').addEventListener('click', event =>
      save({ action: 'unlink' }, event.currentTarget, 'Engineering issue unlinked'));
    return;
  }

  root.querySelector('[data-new-engineering-issue]').addEventListener('click', openComposer);
  const switcher = root.querySelector('[data-existing-engineering-issue]');
  const existing = root.querySelector('[data-link-existing-issue]');
  switcher.addEventListener('click', async () => {
    if (!existing.hidden) { existing.hidden = true; return; }
    switcher.disabled = true;
    showError(output, '');
    try {
      const { tickets } = await api(endpoint('/tickets?category=tracker'));
      if (!isCurrent()) return;
      if (!tickets.length) return showError(output, 'No Tracker tickets are available to link.');
      existing.elements.issueId.innerHTML = options(tickets.map(row => [row.id, '#' + row.id + ' ' + row.title]), tickets[0]?.id);
      existing.hidden = false;
      existing.elements.issueId.focus();
    } catch (error) { if (isCurrent()) showError(output, error.message); }
    finally { switcher.disabled = false; }
  });
  existing.addEventListener('submit', event => {
    event.preventDefault();
    save({ action: 'link', issueId: Number(existing.elements.issueId.value) }, existing.querySelector('[type=submit]'), 'Engineering issue linked');
  });
}
