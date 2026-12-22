const preferenceKey = 'plentychat-suggested-replies';
// Long enough that clicking through the list doesn't ask for a draft of every conversation on the way.
const settleMs = 300;
// A draft written ahead of time comes back sooner than this, so only one still being written says so.
const writingAfterMs = 500;
const unavailableMs = 5 * 60_000;
const retryMs = 60_000;
const keptSuggestions = 200;

// The customer message a suggestion would answer, or null when nobody is waiting: a teammate already replied, or the
// message has no text. The server applies the same rule (conversationToAnswer in reply-suggestions.mjs).
export function waitingMessage(messages) {
  const visible = messages.filter(message => message.sender !== 'note');
  const last = visible.findLastIndex(message => message.sender === 'customer');
  if (last < 0 || !visible[last].body.trim()) return null;
  // Replies from the AI agent and automatic messages have no author.
  return visible.slice(last + 1).some(message => message.authorName || message.historical) ? null : visible[last].id;
}

// A suggested reply above the reply box. It shows only while the box is empty, so it is out of the way as soon as
// someone writes, and it never changes the box unless they insert it.
export function initReplySuggestions({ api, composer, conversation }) {
  const card = document.querySelector('#suggested-reply');
  // An older page, loaded while a new release was going out.
  if (!card) return { sync() {}, clear() {}, handleKey: () => false };
  const text = card.querySelector('#suggested-reply-text');
  const writing = document.querySelector('#suggested-reply-writing');
  const preference = document.querySelector('#suggest-replies');
  const describedBy = composer.getAttribute('aria-describedby') || '';
  const suggestions = new Map(); // By conversation and customer message: the text, or null for nothing to suggest.
  const dismissed = new Set();
  let enabled = true;
  try { enabled = localStorage.getItem(preferenceKey) !== 'off'; } catch { /* Suggestions stay on for this tab. */ }
  let pausedUntil = 0;
  let timer;
  let waitingFor = null;
  const slowOnes = new Set(); // The suggestions that are taking a while.
  let generation = 0;

  function current() {
    const target = enabled && !composer.value ? conversation() : null;
    const message = target && waitingMessage(target.messages);
    return message ? { ...target, key: `${target.path}:${message}`, message } : null;
  }

  function hide() {
    card.hidden = true;
    composer.setAttribute('aria-describedby', describedBy);
  }

  function sync() {
    const target = current();
    const suggestion = target && !dismissed.has(target.key) ? suggestions.get(target.key) : null;
    if (suggestion) {
      if (text.textContent !== suggestion) {
        text.textContent = suggestion;
        text.scrollTop = 0;
      }
      card.hidden = false;
      composer.setAttribute('aria-describedby', `${describedBy} suggested-reply-hint`.trim());
    } else hide();
    if (writing) writing.hidden = !target || !slowOnes.has(target.key) || dismissed.has(target.key) || suggestions.has(target.key);
    const wanted = target && !document.hidden && !dismissed.has(target.key) && !suggestions.has(target.key) ? target.key : null;
    if (wanted === waitingFor) return;
    clearTimeout(timer);
    waitingFor = wanted;
    if (wanted) timer = setTimeout(() => load(target), settleMs);
  }

  async function load(target) {
    const started = generation;
    let suggestion = null;
    let retry = pausedUntil - Date.now();
    if (Date.now() >= pausedUntil) {
      const slow = setTimeout(() => {
        if (started !== generation) return;
        slowOnes.add(target.key);
        sync();
      }, writingAfterMs);
      try {
        const result = await api(`${target.path}/suggested-reply`, 'POST', {});
        if (started !== generation) return;
        // The workspace has no live AI agent.
        if (!result.available) pausedUntil = Date.now() + (retry = unavailableMs);
        // The customer may have written again since: that message asks for its own suggestion.
        else if (result.messageId === target.message) suggestion = result.text;
      } catch {
        // Suggestions are a convenience: without one, the reply box works as it always has.
        if (started !== generation) return;
        retry = retryMs;
      } finally {
        clearTimeout(slow);
        if (started === generation) slowOnes.delete(target.key);
      }
    }
    suggestions.set(target.key, suggestion);
    if (retry > 0) setTimeout(() => { if (started === generation) suggestions.delete(target.key); }, retry);
    while (suggestions.size > keptSuggestions) suggestions.delete(suggestions.keys().next().value);
    if (waitingFor === target.key) waitingFor = null;
    sync();
  }

  function insert() {
    const suggestion = text.textContent;
    composer.focus();
    // Typed in as the teammate would, so Undo takes it back out.
    if (!document.execCommand('insertText', false, suggestion)) {
      composer.setRangeText(suggestion, 0, composer.value.length, 'end');
      composer.dispatchEvent(new Event('input', { bubbles: true }));
    }
    sync();
  }

  function dismiss() {
    const target = current();
    if (target) dismissed.add(target.key);
    composer.focus();
    sync();
  }

  card.querySelector('#insert-suggested-reply').addEventListener('click', insert);
  card.querySelector('#dismiss-suggested-reply').addEventListener('click', dismiss);
  document.addEventListener('visibilitychange', sync);
  if (preference) {
    preference.checked = enabled;
    preference.addEventListener('change', () => {
      enabled = preference.checked;
      try { localStorage.setItem(preferenceKey, enabled ? 'on' : 'off'); } catch { /* The choice lasts for this tab. */ }
      sync();
    });
  }

  return {
    sync,
    // Another workspace or teammate: nothing carries over.
    clear() {
      generation++;
      clearTimeout(timer);
      waitingFor = null;
      slowOnes.clear();
      if (writing) writing.hidden = true;
      pausedUntil = 0;
      suggestions.clear();
      dismissed.clear();
      text.textContent = '';
      hide();
    },
    handleKey(event) {
      if (card.hidden || composer.value || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
          !['Tab', 'Escape'].includes(event.key)) return false;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Tab') insert();
      else dismiss();
      return true;
    },
  };
}
