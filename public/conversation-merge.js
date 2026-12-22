export function initConversationMerge({ api, path, refresh, notice }) {
  const dialog = document.querySelector('#conversation-merge-dialog');
  const form = document.querySelector('#conversation-merge-form');
  const suggest = form.elements.source;
  const confirm = form.querySelector('[type="submit"]');
  const status = document.querySelector('#conversation-merge-status');
  const reviewText = document.querySelector('#conversation-merge-review');
  let session;

  document.querySelector('#details-content').addEventListener('click', async event => {
    const button = event.target.closest('[data-merge-conversation]');
    if (!button || dialog.open) return;
    const current = { url: path(button.dataset.mergeConversation) };
    session = current;
    status.textContent = 'Loading eligible conversations…';
    reviewText.textContent = '';
    suggest.replaceChildren(new Option('Choose a conversation', ''));
    suggest.disabled = confirm.disabled = true;
    dialog.showModal();
    try {
      const { candidates } = await api(current.url + '/merge');
      if (session !== current) return;
      suggest.append(...candidates.map(thread => new Option(thread.subject + ' (#' + thread.id + ')', thread.id)));
      suggest.disabled = !candidates.length;
      status.textContent = candidates.length ? '' : 'No other eligible conversations for this contact.';
      if (candidates.length) suggest.focus();
    } catch (error) { if (session === current) status.textContent = error.message; }
  });

  suggest.addEventListener('change', async () => {
    const current = session;
    if (!current) return;
    const sourceId = Number(suggest.value);
    current.review = null;
    confirm.disabled = true;
    reviewText.textContent = '';
    status.textContent = '';
    if (!sourceId) return;
    try {
      const review = await api(current.url + '/merge-preview', 'POST', { sourceId });
      if (current !== session || Number(suggest.value) !== sourceId) return;
      current.review = review;
      reviewText.textContent = `Move ${review.from.messages} messages from “${review.from.subject}” into “${review.into.subject}”. The current conversation remains in the Inbox.`;
      confirm.disabled = false;
    } catch (error) { if (session === current) status.textContent = error.message; }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = session;
    if (!current?.review || confirm.disabled) return;
    confirm.disabled = suggest.disabled = true;
    const { from, revision } = current.review;
    try {
      await api(current.url + '/merge', 'POST', { sourceId: from.id, revision });
      if (session !== current) return;
      dialog.close();
      notice('Conversations merged.');
      refresh();
    } catch (error) {
      if (session === current) {
        status.textContent = error.message;
        suggest.value = '';
      }
    } finally { if (session === current) suggest.disabled = false; }
  });
  dialog.addEventListener('close', () => { session = undefined; });
  return { close() { if (dialog.open) dialog.close(); } };
}
