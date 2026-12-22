import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);
const groups = new Set(['slack', 'teams', 'discord']);
export const relayLabels = { slack: 'Slack relay', teams: 'Teams relay', facebook: 'Facebook Messenger', instagram: 'Instagram',
  discord: 'Discord relay', telegram: 'Telegram relay', whatsapp: 'WhatsApp relay' };
// Pages and Instagram accounts connected in Settings → Facebook & Instagram are managed there, not here.
const approvedOnly = loaded => ({ ...loaded, ...(loaded.relays && { relays: loaded.relays.filter(row => !row.direct) }) });

export function initChannelRelays({ api, workspace, onLaunched }) {
  const dialog = $('#channel-relays-dialog');
  const form = $('#channel-relays-form');
  const status = $('#channel-relays-status');
  const error = $('#channel-relays-error');
  const fields = form.elements;
  const outbound = $('#relay-outbound-form');
  const launchStatus = $('#relay-outbound-status');
  const outboundEntry = $('#open-whatsapp-outbound');
  let scope;
  let data;
  let current;
  let launchChoices;
  let sendAttempt;
  const path = id => '/api/workspaces/' + scope.id + '/channel-relays' + (id ? '/' + id : '');
  function message(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }
  function options() {
    $('#relay-trigger-settings').hidden = !groups.has(current.kind);
    $('#relay-mention-field').hidden = fields.trigger.value !== 'mention';
    $('#relay-story-settings').hidden = current.kind !== 'instagram';
    $('#relay-template-settings').hidden = current.kind !== 'whatsapp';
  }
  function show(id) {
    message();
    form.hidden = !data.relays.length;
    $('#channel-relays-empty').hidden = !form.hidden;
    status.textContent = data.relays.length ? '' : 'No relays are set up for this workspace yet.';
    if (form.hidden) return;
    current = data.relays.find(row => row.id === id) || data.relays[0];
    fields.relay.replaceChildren(...data.relays.map(row => new Option(row.label + ' · ' + row.id, row.id)));
    fields.relay.value = current.id;
    fields.workflowId.replaceChildren(new Option('No workflow', ''), ...data.workflows.map(row => new Option(row.title, row.id)));
    for (const name of ['active', 'storyReplies', 'storyMentions']) fields[name].checked = current[name];
    fields.trigger.value = current.trigger;
    fields.mention.value = current.mention;
    fields.workflowId.value = current.workflowId || '';
    fields.templates.value = current.templates.map(row => row.name + ' | ' + row.language + ' | ' + row.body).join('\n');
    $('#relay-outbound-settings').hidden = current.kind !== 'whatsapp' || !current.active;
    outbound.hidden = true;
    launchStatus.textContent = '';
    launchChoices = null;
    options();
  }
  fields.relay.addEventListener('change', () => show(fields.relay.value));
  fields.trigger.addEventListener('change', options);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!scope || scope !== workspace() || !current) return;
    const activeScope = scope;
    const selected = current;
    const rows = fields.templates.value.trim() ? fields.templates.value.trim().split('\n') : [];
    const templates = rows.map(line => {
      const [name, language, ...body] = line.split('|');
      return { name: name.trim(), language: language?.trim(), body: body.join('|').trim() };
    });
    const submit = event.submitter;
    submit.disabled = true;
    message();
    try {
      const result = await api(path(current.id), 'PATCH', { active: fields.active.checked, trigger: fields.trigger.value,
        mention: fields.mention.value.trim(), storyReplies: fields.storyReplies.checked, storyMentions: fields.storyMentions.checked,
        workflowId: Number(fields.workflowId.value) || null, templates, revision: selected.revision });
      if (scope !== activeScope || workspace() !== activeScope || current !== selected) return;
      data = { ...data, ...approvedOnly(result) };
      show(selected.id);
      status.textContent = 'Relay settings saved.';
    } catch (failure) {
      if (scope === activeScope && workspace() === activeScope && current === selected) message(failure.message);
    } finally { submit.disabled = false; }
  });
  const preview = () => { $('#relay-outbound-preview').textContent =
    launchChoices?.templates.find(row => row.id === outbound.elements.templateId.value)?.body || ''; };
  outbound.elements.templateId.addEventListener('change', preview);

  async function prepareOutbound() {
    const target = current;
    const targetScope = scope;
    if (!target || target.kind !== 'whatsapp' || !target.active) return;
    launchStatus.textContent = 'Loading opted-in contacts…';
    outbound.hidden = true;
    try {
      const choices = await api(path(target.id) + '/outbound');
      if (!dialog.open || current !== target || scope !== targetScope) return;
      launchChoices = choices;
      const fields = outbound.elements;
      fields.contact.replaceChildren(...choices.contacts.map(row => new Option(row.name + ' · #' + row.id, row.key)));
      fields.templateId.replaceChildren(...choices.templates.map(row => new Option(row.name + ' · ' + row.language, row.id)));
      fields.teamId.replaceChildren(new Option('Choose an Inbox team', ''), ...choices.teams.map(row => new Option(row.name, row.id)));
      preview();
      outbound.hidden = !choices.contacts.length || !choices.templates.length || !choices.teams.length;
      launchStatus.textContent = !choices.contacts.length ? 'No contacts have opted in to WhatsApp messages through this relay yet.' :
        !choices.templates.length ? 'Add a template under Approved local templates above, save the relay, then try again.' :
          !choices.teams.length ? 'Create a team inbox first (Settings → Inbox → Team inboxes) so replies have somewhere to go.' : '';
    } catch (failure) { if (dialog.open && current === target && scope === targetScope) launchStatus.textContent = failure.message; }
  }
  $('#prepare-relay-outbound').addEventListener('click', prepareOutbound);
  outbound.addEventListener('submit', async event => {
    event.preventDefault();
    const target = current;
    const targetScope = scope;
    if (!target || !launchChoices || workspace() !== targetScope) return;
    const fields = outbound.elements;
    const input = { contact: fields.contact.value, templateId: fields.templateId.value, teamId: Number(fields.teamId.value) };
    const signature = JSON.stringify([targetScope.id, target.id, input]);
    if (sendAttempt?.signature !== signature) sendAttempt = { signature, requestId: crypto.randomUUID() };
    event.submitter.disabled = true;
    try {
      const result = await api(path(target.id) + '/outbound', 'POST', { ...input, requestId: sendAttempt.requestId });
      if (scope !== targetScope || workspace() !== targetScope) return;
      sendAttempt = null;
      dialog.close();
      await onLaunched(result.conversationId);
    } catch (failure) { if (scope === targetScope && current === target) launchStatus.textContent = failure.message; }
    finally { event.submitter.disabled = false; }
  });

  dialog.addEventListener('close', () => { scope = current = data = launchChoices = null; });
  async function open(whatsapp = false) {
      const selected = workspace();
      if (selected?.role !== 'owner' || selected.environment === 'developer' || dialog.open) return;
      scope = selected;
      status.textContent = 'Loading approved relays…';
      form.hidden = true;
      $('#channel-relays-empty').hidden = true;
      showSettingsEditor(dialog);
      try {
        const loaded = await api(path());
        if (scope === selected && workspace() === selected && dialog.open) {
          data = approvedOnly(loaded);
          show(whatsapp ? data.relays.find(item => item.kind === 'whatsapp')?.id : undefined);
          if (whatsapp && data.relays.some(item => item.kind === 'whatsapp')) await prepareOutbound();
        }
      } catch (failure) {
        if (scope === selected && dialog.open) status.textContent = failure.message;
      }
  }
  outboundEntry.addEventListener('click', () => open(true));
  return {
    open,
    workspaceChanged() {
      outboundEntry.hidden = workspace()?.role !== 'owner' || workspace()?.environment === 'developer';
    },
    close() { if (dialog.open) dialog.close(); },
  };
}

export function renderRelayComposer(thread, note, busy) {
  const relay = note ? null : thread?.channelRelay;
  const until = $('#relay-window');
  until.hidden = !relay;
  until.textContent = !relay ? '' : !relay.active ? (relay.direct ? `This ${relayLabels[thread.channel]} account is turned off or disconnected in Settings → Facebook & Instagram.` :
    'This relay is disabled.') : relay.freeform ? 'Reply via ' + relayLabels[thread.channel] + '.' :
    thread.channel === 'whatsapp' ? 'The 24-hour reply window ended. Send an approved local template to continue.' :
      `The ${relay.windowHours === 24 ? '24-hour' : 'seven-day'} reply window ended. Wait for a new customer message.`;
  const templates = relay?.active && relay.templates?.length ? relay.templates : [];
  $('#relay-template-composer').hidden = !templates.length;
  const choice = $('#relay-template-choice');
  const selected = choice.dataset.thread === String(thread?.id) ? choice.value : '';
  choice.dataset.thread = thread?.id ?? '';
  choice.replaceChildren(...templates.map(row => new Option(row.name + ' · ' + row.language, row.id)));
  if (templates.some(row => row.id === selected)) choice.value = selected;
  $('#send-relay-template').disabled = busy;
  return Boolean(relay && !relay.freeform);
}
