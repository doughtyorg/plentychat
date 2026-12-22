import { showSettingsEditor } from './workspace-settings.js';
import { escapeHTML } from './article-content.js';

export function initSmsPreferences({ api, workspace }) {
  const dialog = document.querySelector('#sms-preferences-dialog');
  const get = key => dialog.querySelector(`[data-sms-${key}]`);
  const topicForm = get('topic-form');
  const searchForm = get('search');
  const preview = get('preview');
  const contactSelect = get('contact');
  const sendForm = get('send-form');
  let replyRequest;
  let scope;
  let serial = 0;
  const path = target => `/api/workspaces/${target.id}/sms-preferences`;
  const current = target => scope === target && workspace() === target && dialog.open;

  async function perform(run) {
    const target = scope;
    if (!target) return;
    get('error').hidden = true;
    try { await run(target); }
    catch (failure) {
      if (!current(target)) return;
      get('error').textContent = failure.message;
      get('error').hidden = false;
    }
  }

  async function topics(target, selected) {
    const data = await api(path(target));
    if (!current(target)) return;
    get('topic').replaceChildren(...data.topics.map(item => new Option(item.name, item.id)));
    if (selected) get('topic').value = selected;
    get('topics').innerHTML = data.topics.length ? data.topics.map(item => `<li><span class="ch-list-icon" aria-hidden="true"><span class="icon i-chat"></span></span>
      <span class="ch-list-main"><strong>${escapeHTML(item.name)}</strong></span></li>`).join('')
      : '<li class="ch-list-empty">No SMS topics yet. Add a topic so customers can choose what they hear about.</li>';
    preview.hidden = !data.topics.length;
    sendForm.hidden = !data.relay || !data.topics.length;
    get('relay-note').hidden = Boolean(data.relay);
  }

  async function search(target) {
    const query = searchForm.elements.query.value.trim();
    const request = ++serial;
    const data = await api(path(target) + '/contacts?q=' + encodeURIComponent(query));
    if (!current(target) || request !== serial) return;
    contactSelect.replaceChildren(new Option('Choose a contact', ''), ...data.contacts.map(person => new Option(person.name, person.id)));
    contactSelect.disabled = !data.contacts.length;
    get('issue').disabled = !data.contacts.length;
    get('search-empty').hidden = data.contacts.length > 0;
    get('link-wrap').hidden = true;
  }

  topicForm.addEventListener('submit', event => {
    event.preventDefault();
    void perform(async target => {
      const saved = await api(path(target) + '/topics', 'POST', { name: topicForm.elements.name.value });
      if (!current(target)) return;
      topicForm.reset();
      await topics(target, saved.id);
      if (current(target)) get('result').replaceChildren();
    });
  });
  searchForm.addEventListener('submit', event => {
    event.preventDefault();
    void perform(search);
  });
  get('issue').addEventListener('click', () => void perform(async target => {
    const contactId = Number(contactSelect.value);
    if (!contactId) throw new Error('Choose a contact.');
    const issue = await api(path(target) + '/links', 'POST', { contactId });
    if (!current(target)) return;
    const url = new URL(issue.path, location.origin).href;
    const link = get('link');
    link.href = url;
    link.textContent = 'Preview the page';
    get('link-url').textContent = url;
    get('link-wrap').hidden = false;
  }));
  preview.addEventListener('submit', event => {
    event.preventDefault();
    const topic = get('topic').value;
    void perform(async target => {
      const data = await api(path(target) + '/eligibility?topic=' + encodeURIComponent(topic));
      if (!current(target) || get('topic').value !== topic) return;
      get('result').innerHTML = `<p>${data.count.toLocaleString()} eligible contacts</p>
        ${data.contacts.length ? `<ul>${data.contacts.map(person => `<li>${escapeHTML(person.name)}</li>`).join('')}</ul>` : ''}`;
    });
  });
  get('topic').addEventListener('change', () => get('result').replaceChildren());
  sendForm.addEventListener('submit', event => {
    event.preventDefault();
    const button = sendForm.querySelector('button');
    if (button.disabled) return;
    void perform(async target => {
      const contactId = Number(contactSelect.value);
      const topicId = Number(get('topic').value);
      if (!contactId || !topicId) throw new Error('Choose a contact and a topic.');
      const text = get('message').value;
      const signature = JSON.stringify([target.id, contactId, topicId, text]);
      if (replyRequest?.signature !== signature) {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
        replyRequest = { signature, id };
      }
      button.disabled = true;
      try {
        await api(path(target) + '/start', 'POST', { contactId, topicId, text, requestId: replyRequest.id });
        if (!current(target)) return;
        replyRequest = null;
        sendForm.reset();
        get('send-status').textContent = 'SMS queued. Open the conversation from Inbox to see delivery.';
      } finally {
        button.disabled = false;
      }
    });
  });
  dialog.addEventListener('close', () => { if (!dialog.open) { scope = null; get('link').removeAttribute('href'); } });
  return {
    async open() {
      const target = workspace();
      if (target?.role !== 'owner' || dialog.open) return;
      scope = target;
      preview.hidden = true;
      sendForm.hidden = true;
      sendForm.reset();
      get('send-status').textContent = '';
      contactSelect.disabled = get('issue').disabled = true;
      topicForm.reset();
      searchForm.reset();
      get('result').replaceChildren();
      get('link-wrap').hidden = true;
      showSettingsEditor(dialog);
      await perform(async active => { await topics(active); await search(active); });
    },
    close() { if (dialog.open) dialog.close(); },
  };
}
