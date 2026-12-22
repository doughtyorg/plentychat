import { showSettingsEditor } from './workspace-settings.js';

const kindLabels = { facebook: 'Facebook Messenger', instagram: 'Instagram' };
// Back from Facebook the address says how signing in went. Read it once, before the desk rewrites the address.
const returning = new URLSearchParams(location.search);
let signInResult = ['pages', 'cancelled', 'failed', 'expired'].includes(returning.get('meta')) ? returning.get('meta') : null;
if (returning.has('meta')) {
  returning.delete('meta');
  history.replaceState(history.state, '', location.pathname + (returning.size ? '?' + returning : '') + location.hash);
}

export function initMetaChannels({ api, workspace, notice }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#meta-channels-dialog');
  const status = $('#meta-channels-status');
  const error = $('#meta-channels-error');
  const connectButton = $('#meta-connect');
  const pagesForm = $('#meta-pages-form');
  const list = $('#meta-connection-list');
  let scope;
  let data;

  const path = (key, rest = '') => `/api/workspaces/${key.id}/meta-channels${rest}`;
  const current = key => key === scope && workspace() === key && dialog.open;
  function feedback(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function choosePage() {
    const page = data.pages?.find(entry => entry.id === pagesForm.elements.pageId.value);
    const fields = pagesForm.elements;
    $('#meta-page-instagram').textContent = page?.instagram ? page.instagram.name : 'none linked';
    fields.instagram.disabled = !page?.instagram;
    fields.instagram.checked = Boolean(page?.instagram);
    $('#meta-page-hint').textContent = !page ? '' : !page.messaging
      ? 'Your Facebook account can’t manage this Page’s messages. Ask a Page admin to connect it.'
      : page.connected || page.instagramConnected ? 'Already connected. Connecting again refreshes its sign-in.' :
        page.instagram ? '' : 'No Instagram professional account is linked to this Page. Link one in Meta Business Suite to add Instagram.';
  }

  function connectionRow(row) {
    const item = document.createElement('li');
    item.className = 'meta-connection';
    const name = document.createElement('div');
    name.className = 'meta-connection-name';
    const title = document.createElement('strong');
    title.textContent = row.name;
    const kind = document.createElement('small');
    kind.textContent = kindLabels[row.kind] + (row.lastError ? '' : row.active ? ' · On' : ' · Off');
    name.append(title, kind);
    item.append(name);
    if (row.lastError) {
      const problem = document.createElement('p');
      problem.className = 'form-error';
      problem.textContent = row.lastError;
      item.append(problem);
    }
    const options = document.createElement('div');
    options.className = 'ch-check-list';
    const toggle = (field, label) => {
      const wrapper = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = row[field];
      input.addEventListener('change', () => save(row, { [field]: input.checked }, input));
      wrapper.append(input, ' ' + label);
      return wrapper;
    };
    options.append(toggle('active', 'Bring new messages into the Inbox'));
    if (row.kind === 'instagram') options.append(toggle('storyReplies', 'Accept Story replies'), toggle('storyMentions', 'Accept Story mentions'));
    const workflow = document.createElement('label');
    workflow.textContent = 'Workflow for new conversations';
    const select = document.createElement('select');
    select.append(new Option('No workflow', ''), ...data.workflows.map(entry => new Option(entry.title, entry.id)));
    select.value = row.workflowId ?? '';
    select.addEventListener('change', () => save(row, { workflowId: Number(select.value) || null }, select));
    workflow.append(select);
    const disconnect = document.createElement('button');
    disconnect.type = 'button';
    disconnect.className = 'button';
    disconnect.textContent = 'Disconnect';
    disconnect.addEventListener('click', () => remove(row, disconnect));
    item.append(options, workflow, disconnect);
    return item;
  }

  function render() {
    const fields = pagesForm.elements;
    const pages = data.pages ?? [];
    pagesForm.hidden = !pages.length;
    fields.pageId.replaceChildren(...pages.map(page => new Option(page.name + (page.connected ? ' (connected)' : ''), page.id)));
    if (pages.length) choosePage();
    connectButton.textContent = data.connections.length ? 'Connect another Page' : 'Connect with Facebook';
    $('#meta-connections').hidden = !data.connections.length;
    list.replaceChildren(...data.connections.map(connectionRow));
    $('#meta-reply-window').textContent = data.replyWindowHours === 24
      ? 'You can reply up to 24 hours after a customer’s last message. Meta allows seven days once your Meta app has the Human Agent feature.'
      : 'You can reply up to seven days after a customer’s last message. Automatic replies stop after 24 hours.';
    $('.meta-app-setup').hidden = !data.webhook;
    $('#meta-callback-url').value = data.webhook?.callbackUrl ?? '';
    $('#meta-verify-token').value = data.webhook?.verifyToken ?? '';
    $('#meta-redirect-url').value = data.redirectUrl ?? '';
  }

  async function load(key) {
    const loaded = await api(path(key));
    if (!current(key)) return;
    data = loaded;
    render();
    if (signInResult) {
      status.textContent = { pages: loaded.pages?.length ? 'Choose the Page to connect.' : 'Facebook didn’t share any Pages. Sign in again and select your Page.',
        cancelled: 'Facebook sign-in was cancelled.', failed: 'Facebook sign-in didn’t work. Try again.',
        expired: 'That sign-in expired. Connect with Facebook again.' }[signInResult];
      signInResult = null;
    } else status.textContent = '';
  }

  async function save(row, change, control) {
    const key = scope;
    control.disabled = true;
    feedback();
    try {
      await api(`/api/workspaces/${key.id}/channel-relays/${row.id}`, 'PATCH', { active: row.active, trigger: 'all', mention: '',
        storyReplies: row.storyReplies, storyMentions: row.storyMentions, workflowId: row.workflowId, templates: [], revision: row.revision, ...change });
      if (current(key)) {
        await load(key);
        status.textContent = 'Saved.';
      }
    } catch (failure) {
      if (current(key)) {
        feedback(failure.message);
        await load(key).catch(() => {});
      }
    } finally { control.disabled = false; }
  }

  async function remove(row, control) {
    if (!confirm(`Disconnect ${row.name}? New ${kindLabels[row.kind]} messages stop coming into PlentyChat. Conversations already here stay.`)) return;
    const key = scope;
    control.disabled = true;
    feedback();
    try {
      const result = await api(path(key, '/' + row.id), 'DELETE');
      if (!current(key)) return;
      data = { ...data, ...result };
      render();
      status.textContent = row.name + ' is disconnected.';
    } catch (failure) { if (current(key)) feedback(failure.message); }
    finally { control.disabled = false; }
  }

  connectButton.addEventListener('click', async () => {
    const key = scope;
    if (!key) return;
    connectButton.disabled = true;
    feedback();
    try {
      const { destination } = await api(path(key, '/start'), 'POST', {});
      if (current(key)) location.assign(destination);
    } catch (failure) {
      if (current(key)) feedback(failure.message);
      connectButton.disabled = false;
    }
  });

  pagesForm.elements.pageId.addEventListener('change', choosePage);
  pagesForm.addEventListener('submit', async event => {
    event.preventDefault();
    const key = scope;
    const fields = pagesForm.elements;
    const submit = event.submitter;
    submit.disabled = true;
    feedback();
    status.textContent = 'Connecting…';
    try {
      const result = await api(path(key, '/pages'), 'POST', { pageId: fields.pageId.value,
        facebook: fields.facebook.checked, instagram: fields.instagram.checked && !fields.instagram.disabled });
      if (!current(key)) return;
      data = { ...data, ...result, pages: null };
      render();
      status.textContent = 'Connected. Send your Page a message from another Facebook or Instagram account to check it arrives in the Inbox.';
      notice?.('Facebook and Instagram connected.');
    } catch (failure) {
      if (current(key)) {
        status.textContent = '';
        feedback(failure.message);
      }
    } finally { submit.disabled = false; }
  });

  dialog.addEventListener('close', () => { scope = data = null; });

  return {
    async open() {
      const selected = workspace();
      if (selected?.role !== 'owner' || !selected.metaChannels || dialog.open) return;
      scope = selected;
      feedback();
      status.textContent = 'Loading…';
      pagesForm.hidden = true;
      connectButton.disabled = false;
      showSettingsEditor(dialog);
      try { await load(selected); }
      catch (failure) { if (current(selected)) { status.textContent = ''; feedback(failure.message); } }
    },
    close() { if (dialog.open) dialog.close(); },
  };
}
