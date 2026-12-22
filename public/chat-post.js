import { renderArticle } from './article-content.js';
import { chatText } from './chat-i18n.js';
import { bookingCard } from './chat-booking-card.js';

export const postReactions = [
  ['like', '👍', 'Like'], ['love', '❤️', 'Love'], ['celebrate', '🎉', 'Celebrate'],
];

export function initChatPost(send) {
  const dialog = document.querySelector('#chat-post-dialog');
  const heading = document.querySelector('#chat-post-title');
  const description = document.querySelector('#chat-post-description');
  const body = document.querySelector('#chat-post-content');
  const controls = document.querySelector('#chat-post-controls');
  const status = document.querySelector('#chat-post-status');
  const close = document.querySelector('#close-chat-post');
  const widget = document.querySelector('.chat-card');
  const identity = post => post.id + ':' + post.version;
  let candidates = [];
  let selected;
  let snapshot;
  let saving = false;
  let onscreen = false;
  let generation = 0;
  const dismissed = new Set();

  function button(label, action, className = 'button') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = label;
    button.addEventListener('click', action);
    return button;
  }

  async function act(post, data) {
    const current = generation;
    if (saving) return;
    saving = true;
    let message;
    const updated = await send(post, { stepId: 'post', ...data }, error => { message = error; });
    if (current !== generation) return;
    if (updated && data.action !== 'dismiss' && dismissed.has(identity(post))) {
      await send(updated, { stepId: 'post', action: 'dismiss' });
    }
    if (current !== generation) return;
    saving = false;
    if (!updated && dialog.open) {
      status.textContent = message || chatText('Could not save this announcement action.');
      if (data.action === 'open') controls.append(button(chatText('Try again'), () => {
        status.textContent = '';
        void act(post, { action: 'open' });
      }));
    }
  }

  function dismiss() {
    if (!selected) return;
    const post = selected;
    dismissed.add(identity(post));
    dialog.close();
    selected = snapshot = null;
    if (post.opened && !saving) void act(post, { action: 'dismiss' });
  }

  function render(post) {
    const key = JSON.stringify(post);
    if (key === snapshot) return;
    const focused = document.activeElement?.dataset?.reaction;
    const selectedSlot = controls.querySelector('.chat-booking-card select')?.value;
    snapshot = key;
    dialog.dataset.presentation = post.size;
    heading.textContent = post.title;
    description.textContent = post.description;
    description.hidden = !post.description;
    body.innerHTML = renderArticle(post.body);
    for (const link of body.querySelectorAll('a')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    controls.replaceChildren();
    status.textContent = '';
    if (post.link) {
      const link = document.createElement('a');
      link.className = 'action-button';
      link.href = post.link;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = post.linkLabel;
      link.addEventListener('click', () => { if (post.opened) void act(post, { action: 'click' }); });
      controls.append(link);
    }
    if (post.app?.key === 'scheduling') {
      const card = bookingCard(post.app, { opened: post.opened, selection: selectedSlot,
        submit: slotId => act(post, { action: 'book', slotId }) });
      controls.append(card);
      if (selectedSlot && post.app.booking) card.querySelector('[role="status"]').focus();
    }
    if (post.replyMode === 'reactions') {
      const group = document.createElement('div');
      group.className = 'chat-post-reactions';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', chatText('Announcement reactions'));
      for (const [reaction, emoji, label] of postReactions) {
        const choice = button(emoji, () => { void act(post, { action: 'react', reaction }); });
        choice.dataset.reaction = reaction;
        choice.setAttribute('aria-label', chatText(label));
        choice.title = chatText(label);
        choice.setAttribute('aria-pressed', String(post.reaction === reaction));
        choice.disabled = !post.opened;
        group.append(choice);
      }
      controls.append(group);
      if (focused) group.querySelector(`[data-reaction="${focused}"]`)?.focus();
    }
    if (post.replyMode === 'written') {
      if (post.replied) status.textContent = chatText('Response saved.');
      else {
        const form = document.createElement('form');
        const label = document.createElement('label');
        const reply = document.createElement('textarea');
        label.textContent = chatText('Your response');
        reply.rows = 3;
        reply.maxLength = 1500;
        reply.required = true;
        label.append(reply);
        const submit = document.createElement('button');
        submit.className = 'action-button';
        submit.textContent = chatText('Send response');
        submit.type = 'submit';
        submit.disabled = !post.opened;
        form.append(label, submit);
        form.addEventListener('submit', event => {
          event.preventDefault();
          void act(post, { action: 'reply', reply: reply.value });
        });
        controls.append(form);
      }
    }
  }

  function sync(posts = candidates) {
    candidates = posts;
    if (selected) {
      const current = candidates.find(post => identity(post) === identity(selected) && !post.dismissed);
      if (current) {
        selected = current;
        render(current);
        return;
      }
      dialog.close();
      selected = snapshot = null;
    }
    if (saving || document.hidden || !onscreen || document.querySelector('dialog[open]')) return;
    const next = candidates.find(post => !post.dismissed && !dismissed.has(identity(post)));
    if (!next) return;
    selected = next;
    render(next);
    dialog.showModal();
    heading.focus();
    if (!next.opened) void act(next, { action: 'open' });
  }
  close.addEventListener('click', dismiss);
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  new IntersectionObserver(([visibility]) => {
    onscreen = visibility.isIntersecting && visibility.intersectionRatio > 0;
    if (onscreen) sync();
  }).observe(widget);
  return { sync, reset() {
    generation++;
    saving = false;
    candidates = [];
    dismissed.clear();
    if (dialog.open) dialog.close();
    selected = snapshot = null;
  } };
}
