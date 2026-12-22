export function initEmailSideConversations({ api, workspace, thread, openConversation, notify }) {
  const dialog = document.querySelector('#email-side-dialog');
  const form = dialog.querySelector('form.desk-form');
  const title = dialog.querySelector('h2');
  const quote = dialog.querySelector('[data-forward-preview]');
  const error = dialog.querySelector('[role=alert]');
  const submit = form.querySelector('[type=submit]');
  let attempt;
  let context;
  let revision = 0;

  async function open(messageId) {
    const parent = thread();
    const currentWorkspace = workspace();
    if (!parent || !currentWorkspace || parent.parentThread) return;
    const request = ++revision;
    const path = `/api/workspaces/${currentWorkspace}/inbox/${parent.id}/email-side`;
    form.reset();
    attempt = undefined;
    quote.hidden = error.hidden = true;
    submit.disabled = true;
    title.textContent = messageId ? 'Forward email' : 'New side email';
    submit.textContent = messageId ? 'Forward email' : 'Send side email';
    if (!dialog.open) dialog.showModal();
    try {
      const preview = messageId ? await api(`${path}?message=${messageId}`) : undefined;
      if (request !== revision || !dialog.open || workspace() !== currentWorkspace) return;
      context = { path, workspace: currentWorkspace, request, preview };
      form.elements.subject.value = preview ? (/^fwd:/i.test(preview.subject) ? preview.subject : 'Fwd: ' + preview.subject).slice(0, 240) : '';
      quote.hidden = !preview;
      if (preview) {
        quote.querySelector('strong').textContent = preview.address + ' · ' + preview.subject;
        quote.querySelector('blockquote').textContent = preview.body;
      }
      submit.disabled = false;
      form.elements.address.focus();
    } catch (failure) {
      if (request === revision && dialog.open) { error.textContent = failure.message; error.hidden = false; }
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = context;
    if (submit.disabled || !current || workspace() !== current.workspace) return;
    const payload = Object.fromEntries(new FormData(form));
    const signature = JSON.stringify(payload);
    if (attempt?.signature !== signature) attempt = { signature, id: crypto.randomUUID() };
    submit.disabled = true;
    error.hidden = true;
    try {
      const created = await api(context.path, 'POST', { ...payload, requestId: attempt.id,
        messageId: current.preview?.id, revision: current.preview?.revision });
      if (current.request !== revision || workspace() !== current.workspace) return;
      dialog.close();
      openConversation(created);
      notify(current.preview ? 'Forwarded email queued.' : 'Side email queued.');
    } catch (failure) {
      if (current.request === revision && workspace() === current.workspace) { error.textContent = failure.message; error.hidden = false; }
    } finally { if (current.request === revision) submit.disabled = false; }
  });

  dialog.addEventListener('close', () => { revision++; context = undefined; });
  return { open, close() { if (dialog.open) dialog.close(); } };
}
