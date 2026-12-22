const $ = selector => document.querySelector(selector);
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function renderInboxCrm(thread, escape) {
  const crm = thread.crm;
  if (!crm) return '';
  const account = crm.account;
  return `<section class="thread-details" aria-labelledby="inbox-crm-heading">
    <h3 id="inbox-crm-heading">CRM account</h3>
    ${account ? `<p>Account <strong>${escape(account.accountId)}</strong><br>
      <small>Synced ${escape(date.format(new Date(account.syncedAt)))}</small></p>
      <dl class="contact-properties">${account.fields.map(({ field, value }) => `<div class="detail-row"><dt>${escape(field)}</dt>
        <dd>${escape(value === null ? 'Unavailable' : String(value))}</dd></div>`).join('')}</dl>` : '<p class="contact-empty">No synced account for this contact.</p>'}
    ${crm.canManage && crm.connectors.length ? `<form class="desk-form" data-inbox-crm-sync>
      <label>Authorized account lookup<select name="connectorId">${crm.connectors.map(row => `<option value="${row.id}">${escape(row.name)}</option>`).join('')}</select></label>
      <button class="button" type="submit">Sync account</button></form>` : ''}
    ${crm.canManage && account ? '<button class="button" type="button" data-open-crm-case>' +
      (crm.pending ? 'Retry CRM case' : 'Create linked CRM case') + '</button>' : ''}
    ${crm.cases.length ? '<h4>Cases linked to this conversation</h4><ul class="email-side-links">' + crm.cases.map(row =>
      `<li><strong>${escape(row.caseId)}</strong> · ${escape(row.subject)}<small>Account ${escape(row.accountId)}</small></li>`).join('') + '</ul>' : ''}
  </section>`;
}

export function initInboxCrm({ api, selection, update, notify }) {
  const dialog = $('#inbox-crm-dialog');
  const form = $('#inbox-crm-case');
  const error = $('#inbox-crm-error');
  let current;
  const isCurrent = requested => {
    const { workspace, thread } = selection();
    return workspace === requested.workspace && thread?.id === requested.thread;
  };
  const url = (selected, action) => '/api/workspaces/' + selected.workspace + '/inbox/' + selected.thread + '/crm/' + action;
  function status(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }

  $('#details-content').addEventListener('submit', async event => {
    const sync = event.target.closest('[data-inbox-crm-sync]');
    if (!sync) return;
    event.preventDefault();
    const { workspace, thread } = selection();
    if (!workspace || !thread?.crm?.canManage || event.submitter.disabled) return;
    const target = { workspace, thread: thread.id };
    event.submitter.disabled = true;
    try {
      const card = await api(url(target, 'sync'), 'POST', { connectorId: Number(sync.elements.connectorId.value) });
      if (isCurrent(target)) { update(card); notify('CRM account synced.'); }
    } catch (failure) { if (isCurrent(target)) notify(failure.message); }
    finally { event.submitter.disabled = false; }
  });

  $('#details-content').addEventListener('click', event => {
    if (!event.target.closest('[data-open-crm-case]')) return;
    const { workspace, thread } = selection();
    if (!workspace || !thread?.crm?.account || !thread.crm.canManage) return;
    const pending = thread.crm.pending;
    current = { workspace, thread: thread.id, accountId: thread.crm.account.accountId, requestId: pending?.requestId || crypto.randomUUID() };
    form.reset();
    status();
    $('#inbox-crm-account').textContent = 'Account ' + thread.crm.account.accountId;
    form.elements.subject.value = pending?.subject || thread.subject?.slice(0, 180) || '';
    form.elements.subject.readOnly = Boolean(pending);
    dialog.showModal();
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const selected = current;
    const submit = event.submitter;
    if (!selected || !isCurrent(selected) || submit.disabled) return;
    submit.disabled = true;
    status();
    try {
      const result = await api(url(selected, 'cases'), 'POST',
        { requestId: selected.requestId, accountId: selected.accountId, subject: form.elements.subject.value });
      if (!isCurrent(selected)) return;
      update(result.card);
      if (current === selected && dialog.open) dialog.close();
      notify('Case ' + result.caseId + ' linked.');
    } catch (failure) {
      if (current === selected && isCurrent(selected)) status(failure.message);
    } finally { submit.disabled = false; }
  });

  return { select(id) { if (current && current.thread !== id) { current = null; dialog.close(); } } };
}
