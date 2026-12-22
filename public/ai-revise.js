// "Improve answer" drawer, like Chatbase's Revise answer: turns a weak AI reply into a Q&A the agent uses next time.
// A revision is linked to its reply, so revising that reply again (or a Q&A it matched) updates the same entry.
export function initReviseAnswer({ api, notice, getWorkspace, onSaved }) {
  const dialog = document.querySelector('#ai-revise-dialog');
  const form = document.querySelector('#ai-revise-form');
  if (!dialog || !form) return { open() {} };
  const heading = dialog.querySelector('#ai-revise-title');
  const intro = dialog.querySelector('#ai-revise-intro');
  const questionLabel = dialog.querySelector('#ai-revise-question-label');
  const replyField = dialog.querySelector('#ai-revise-reply-field');
  const reply = dialog.querySelector('#ai-revise-reply');
  const error = dialog.querySelector('#ai-revise-error');
  const save = dialog.querySelector('#ai-revise-save');
  let target = null;

  function open({ runId = null, qaId = null, title = '', question = '', answer = '', expected = '', revision = null, matched = false } = {}) {
    const workspace = getWorkspace();
    if (!workspace || workspace.role !== 'owner') return;
    const existing = revision?.id ? revision : null;
    target = { workspaceId: workspace.id, runId, qaId: matched ? qaId : null };
    heading.textContent = matched ? 'Improve matched Q&A' : 'Improve answer';
    intro.textContent = matched
      ? 'This updates the Q&A entry this reply matched in your Sources.'
      : existing
        ? 'This updates the Q&A entry you saved for this reply.'
        : 'This will create a new Q&A entry in your Sources.';
    questionLabel.textContent = matched ? 'Question' : 'User message';
    form.elements.title.value = (existing?.title ?? title ?? '').slice(0, 180);
    form.elements.question.value = (existing?.question ?? question ?? '').slice(0, 4000);
    form.elements.answer.value = (existing?.answer ?? expected ?? '').slice(0, 20000);
    reply.textContent = answer || '';
    replyField.hidden = !answer;
    save.textContent = existing || matched ? 'Update answer' : 'Save answer';
    error.hidden = true;
    if (!dialog.open) dialog.showModal();
    (form.elements.question.value ? form.elements.answer : form.elements.question).focus();
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const workspace = getWorkspace();
    if (!target || workspace?.id !== target.workspaceId || workspace.role !== 'owner') return;
    const sent = target;
    error.hidden = true;
    save.disabled = true;
    try {
      const saved = await api(`/api/workspaces/${sent.workspaceId}/ai-agent/revise`, 'POST', {
        title: form.elements.title.value.trim(),
        question: form.elements.question.value.trim(),
        answer: form.elements.answer.value.trim(),
        ...(sent.runId && { runId: sent.runId }),
        ...(sent.qaId && { qaId: sent.qaId }),
      });
      if (target !== sent) return;
      dialog.close();
      notice(saved.updated ? 'Q&A updated. The AI agent uses it from now on.' : 'Saved to Q&A. The AI agent uses it from now on.');
      onSaved?.({ ...sent, entry: saved.entry, updated: saved.updated });
    } catch (failure) {
      if (target !== sent) return;
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      save.disabled = false;
    }
  });
  dialog.querySelector('[data-revise-cancel]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { target = null; });

  return { open };
}
