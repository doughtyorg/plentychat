export function initInboxStart({ api, openConversation }) {
  const launch = document.querySelector('#inbox-new-conversation');
  const dialog = document.querySelector('#inbox-new-conversation-dialog');
  const form = document.querySelector('#inbox-new-conversation-form');
  const error = form.querySelector('[role=alert]');
  const unavailable = form.querySelector('[data-email-unavailable]');
  const submit = form.querySelector('[type=submit]');
  let workspace;
  let emailEnabled = false;
  let attempt;
  let pending = false;

  function controls() {
    launch.disabled = !workspace;
    unavailable.hidden = emailEnabled;
    submit.disabled = !emailEnabled || pending;
    form.elements.address.disabled = !emailEnabled;
  }

  launch.addEventListener('click', () => {
    if (!workspace) return;
    controls();
    dialog.showModal();
    if (emailEnabled) form.elements.address.focus();
  });
  controls();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!workspace || submit.disabled) return;
    const current = workspace;
    const data = Object.fromEntries(new FormData(form));
    const signature = JSON.stringify(data);
    if (attempt?.signature !== signature) attempt = { signature, id: crypto.randomUUID() };
    error.hidden = true;
    pending = true;
    controls();
    try {
      const conversation = await api(`/api/workspaces/${current}/inbox`, 'POST', { ...data, requestId: attempt.id });
      if (workspace !== current) return;
      dialog.close();
      form.reset();
      attempt = undefined;
      openConversation(conversation);
    } catch (failure) {
      if (workspace === current) { error.textContent = failure.message; error.hidden = false; }
    } finally {
      if (workspace === current) { pending = false; controls(); }
    }
  });

  return { render(id, enabled) {
    if (id !== workspace) {
      if (dialog.open) dialog.close();
      form.reset();
      error.hidden = true;
      attempt = undefined;
      pending = false;
    }
    workspace = id;
    emailEnabled = Boolean(id && enabled);
    controls();
  } };
}
