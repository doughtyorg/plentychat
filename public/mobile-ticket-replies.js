export const mobileTicketLayout = matchMedia('(max-width: 710px)');

export async function mountMobileTicketReply({ api, path, root, escape, isCurrent, openConversation }) {
  const original = await api(path);
  if (!isCurrent()) return;
  root.innerHTML = `<div class="mobile-ticket-reply">
    <div><h3>${escape(original.title)}</h3><p>${escape(original.stateLabel)}</p></div>
    <div class="mobile-ticket-transcript" role="log" aria-label="Ticket conversation"></div>
    <form class="desk-form"><label>Reply to customer<textarea name="message" rows="3" maxlength="20000" required></textarea></label>
      <p class="form-error" role="alert" hidden></p><div class="mobile-ticket-actions">
        <button type="submit" class="button primary">Send reply</button>
        <button type="button" class="button" data-ticket-transcript hidden>Open conversation</button>
      </div><p class="mobile-ticket-status" role="status"></p>
    </form>
  </div>`;
  const transcript = root.querySelector('.mobile-ticket-transcript');
  const form = root.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  const source = form.querySelector('[data-ticket-transcript]');
  const info = form.querySelector('.mobile-ticket-status');
  const error = form.querySelector('.form-error');
  let conversation = original.conversationId;
  let attempt;

  function render(data) {
    conversation = data.conversationId;
    source.hidden = !conversation;
    transcript.innerHTML = data.messages.map(message => `<p data-sender="${message.sender}"><strong>${message.sender === 'customer' ? 'Customer' : 'Support'}</strong>
      ${message.emailState && message.emailState !== 'sent' ? `<small>${escape({ queued: 'Queued', sending: 'Sending', failed: 'Delivery failed' }[message.emailState])}</small>` : ''}
      <span>${escape(message.body)}</span></p>`).join('') || '<p>No messages yet.</p>';
    transcript.scrollTop = transcript.scrollHeight;
  }

  source.addEventListener('click', () => { if (conversation) openConversation(conversation); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const message = form.elements.message.value.trim();
    if (submit.disabled || !message) return;
    if (attempt?.message !== message) attempt = { message, requestId: crypto.randomUUID() };
    submit.disabled = true;
    error.hidden = true;
    info.textContent = '';
    try {
      const result = await api(path, 'POST', attempt);
      if (!isCurrent()) return;
      if (result.replyState === 'failed' || result.replyState === 'canceled') {
        attempt = undefined;
        throw new Error('This reply was not sent. Review it before trying again.');
      }
      if (form.elements.message.value.trim() === message) form.elements.message.value = '';
      attempt = undefined;
      render(result);
      info.textContent = result.replyState === 'pending' || result.messages.at(-1)?.emailState === 'queued' ? 'Reply queued.' : 'Reply sent.';
      form.elements.message.focus();
    } catch (failure) {
      if (!isCurrent()) return;
      error.textContent = failure.message;
      error.hidden = false;
    } finally { submit.disabled = false; }
  });
  render(original);
}
