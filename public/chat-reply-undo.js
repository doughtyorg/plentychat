import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);

export function initChatReplyUndo({ api, inboxPath, currentConversation, restore, notice, refresh }) {
  const list = $('#pending-chat-replies');
  const settings = $('#undo-send-dialog');
  const form = $('#undo-send-form');
  const open = $('#open-undo-send');
  const field = form.elements.seconds;
  const save = form.querySelector('[type=submit]');
  let workspace;
  let snapshot;
  let timer;

  function settingsError(message = '') {
    const error = $('#undo-send-error');
    error.textContent = message;
    error.hidden = !message;
  }

  function countdown() {
    for (const row of list.querySelectorAll('[data-reply-due]')) {
      const seconds = Math.ceil((Number(row.dataset.replyDue) - Date.now()) / 1000);
      const count = row.querySelector('.pending-reply-time');
      const text = seconds > 0 ? 'Sending in ' + seconds + ' s' : 'Sending…';
      if (count.textContent !== text) count.textContent = text;
      const button = row.querySelector('button');
      if (seconds <= 0) button.disabled = true;
    }
  }

  function render(thread) {
    const entries = thread?.pendingReplies ?? [];
    const next = JSON.stringify([thread?.id, entries]);
    if (snapshot === next) return;
    snapshot = next;
    clearInterval(timer);
    list.hidden = !entries.length;
    list.replaceChildren(...entries.map(entry => {
      const item = document.createElement('li');
      const body = document.createElement('span');
      body.className = 'pending-reply-preview';
      body.textContent = entry.body || (entry.files ? (entry.files === 1 ? 'File' : entry.files + ' files') : 'Help Center articles');
      body.title = entry.body;
      const time = document.createElement('span');
      time.className = 'pending-reply-time';
      if (entry.state === 'pending') item.dataset.replyDue = entry.due;
      else time.textContent = entry.error || 'Reply could not be sent.';
      const button = document.createElement('button');
      button.className = 'button';
      button.type = 'button';
      button.textContent = entry.state === 'pending' ? 'Undo send' : 'Restore reply';
      button.dataset.undoReply = entry.id;
      item.append(body, time, button);
      return item;
    }));
    countdown();
    if (entries.some(entry => entry.state === 'pending')) timer = setInterval(countdown, 250);
  }

  list.addEventListener('click', async event => {
    const button = event.target.closest('[data-undo-reply]');
    const thread = currentConversation();
    const requested = workspace;
    if (!button || button.disabled || !thread || !requested) return;
    button.disabled = true;
    try {
      const result = await api(inboxPath() + '/' + thread.id + '/pending-replies/' + button.dataset.undoReply + '/undo', 'POST');
      if (workspace === requested) restore(thread.id, result);
    } catch (error) {
      if (workspace === requested) {
        notice(error.message);
        refresh();
      }
    } finally {
      if (button.isConnected) {
        button.disabled = false;
        countdown();
      }
    }
  });

  open.addEventListener('click', async () => {
    if (!workspace || settings.open) return;
    const requested = workspace;
    settingsError();
    field.disabled = save.disabled = true;
    field.value = '';
    showSettingsEditor(settings);
    try {
      const result = await api(inboxPath() + '/undo-send');
      if (workspace !== requested || !settings.open) return;
      field.value = result.seconds;
      field.disabled = save.disabled = false;
      field.focus();
    } catch (error) {
      if (workspace === requested && settings.open) settingsError(error.message);
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!workspace || save.disabled) return;
    const requested = workspace;
    settingsError();
    field.disabled = save.disabled = true;
    try {
      await api(inboxPath() + '/undo-send', 'PATCH', { seconds: field.valueAsNumber });
      if (workspace !== requested) return;
      if (settings.matches(':modal')) settings.close();
      notice('Undo send delay saved');
    } catch (error) {
      if (workspace === requested && settings.open) settingsError(error.message);
    } finally {
      if (workspace === requested) field.disabled = save.disabled = false;
    }
  });

  return { render, selectWorkspace(next) {
    workspace = next;
    open.hidden = next?.role !== 'owner';
    if (settings.open) settings.close();
    render(null);
  } };
}
