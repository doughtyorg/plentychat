import { showSettingsEditor } from './workspace-settings.js';
const idOrNull = value => value ? Number(value) : null;

export function initInboxRouting({ escape, api, notice }) {
  const dialog = document.querySelector('#inbox-routing-dialog');
  const errorBox = document.querySelector('#inbox-routing-error');
  const personal = document.querySelector('#routing-availability-form');
  const currentAvailability = document.querySelector('#routing-current-availability');
  const configuration = document.querySelector('#routing-configuration-form');
  const fields = document.querySelector('#routing-configuration-fields');
  const section = configuration.elements.section;
  let workspace, teams, data, generation = 0, lastActivity = 0;

  const alert = error => {
    errorBox.hidden = !error;
    errorBox.textContent = error ?? '';
  };

  const options = (rows, current, empty) => (empty ? `<option value="">${escape(empty)}</option>` : '')
    + rows.map(row => `<option value="${row.id}" ${row.id === current ? 'selected' : ''}>${escape(row.name)}</option>`).join('');
  const teamList = (current, empty) => options(teams, current, empty);
  const numberField = (label, name, value, max, required = false) => `
    <label>${label}<input type="number" name="${name}" min="0" max="${max}" step="1"
      ${required ? 'required' : 'placeholder="Unlimited"'} value="${value ?? ''}"></label>`;
  const statusOptions = value => `<option value="active" ${value === 'active' ? 'selected' : ''}>Active</option>
    <option value="away" ${value === 'away' ? 'selected' : ''}>Away</option>`;
  const usedSlots = (userId, teamId) => {
    const matches = row => row.userId === userId && (teamId === undefined || row.teamId === teamId);
    const assigned = data.workload.filter(matches).reduce((total, row) => total + row.count, 0);
    const reserved = data.wrapUp.filter(matches).reduce((total, row) => total + row.reserved, 0);
    const tickets = data.ticketWorkload.filter(matches).reduce((total, row) => total + row.count, 0);
    return `<p>${assigned} conversations assigned · ${reserved} reserved for wrap-up
      ${data.defaults.ticketMode !== 'excluded' ? ' · ' + tickets + ' tickets assigned' : ''}</p>`;
  };

  function draw({ teamId, userId } = {}) {
    if (section.value === 'defaults') {
      const { chatTeamId, emailTeamId, chatWrapSeconds, emailWrapSeconds, idleAfterMinutes, ticketMode } = data.defaults;
      fields.innerHTML = `
        <label>New chats<select name="chatTeamId">${teamList(chatTeamId, 'No default inbox')}</select></label>
        <label>New email conversations<select name="emailTeamId">${teamList(emailTeamId, 'No default inbox')}</select></label>
        ${numberField('Chat wrap-up (seconds)', 'chatWrapSeconds', chatWrapSeconds, 3600, true)}
        ${numberField('Email wrap-up (seconds)', 'emailWrapSeconds', emailWrapSeconds, 3600, true)}
        ${numberField('Mark inactive teammates Away after (minutes, 0 turns off)', 'idleAfterMinutes', idleAfterMinutes, 1440, true)}
        <label><span id="ticket-workload-mode-label">Ticket workload</span><select name="ticketMode" aria-labelledby="ticket-workload-mode-label">
          <option value="excluded">Exclude tickets from automatic routing</option>
          <option value="shared" ${ticketMode === 'shared' ? 'selected' : ''}>Share ticket and conversation capacity</option>
          <option value="separate" ${ticketMode === 'separate' ? 'selected' : ''}>Set separate ticket and conversation limits</option>
        </select></label>`;
    }
    if (section.value === 'policy') {
      teamId ??= teams[0]?.id;
      const policy = data.policies.find(row => row.teamId === teamId) ?? {};
      fields.innerHTML = teams.length ? `
        <label>Team inbox<select name="teamId">${teamList(teamId)}</select></label>
        <label>Routing method<select name="algorithm">
          <option value="manual">Manual</option>
          <option value="round_robin" ${policy.algorithm === 'round_robin' ? 'selected' : ''}>Round robin</option>
          <option value="balanced" ${policy.algorithm === 'balanced' ? 'selected' : ''}>Balanced</option>
        </select></label>
        <label class="routing-checkbox"><input name="reassignAway" type="checkbox" ${policy.reassignAway ? 'checked' : ''}>
          Reassign when a customer replies to an Away teammate</label>
        <label class="routing-checkbox" ${policy.algorithm === 'balanced' ? '' : 'hidden'}>
          <input name="showQueuePosition" type="checkbox" ${policy.showQueuePosition ? 'checked' : ''}>Show queue position in Messenger
        </label>
        <label>Required skill<input name="requiredSkill" maxlength="80" value="${escape(policy.requiredSkill ?? '')}" placeholder="Any skill"></label>`
        : '<p>Create a team inbox to configure its routing.</p>';
    }
    if (section.value === 'agent') {
      const agent = data.agents.find(row => row.id === userId) ?? data.agents[0];
      fields.innerHTML = `
        <label>Teammate<select name="userId">${options(data.agents, agent.id)}</select></label>
        <label>Availability<select name="availability">${statusOptions(agent.manualAvailability)}</select></label>
        <label ${agent.manualAvailability === 'away' ? '' : 'hidden'}>Away reason (optional)
          <input name="reason" maxlength="120" value="${escape(agent.manualAvailability === 'away' ? agent.reason : '')}"></label>
        ${numberField(data.defaults.ticketMode === 'separate' ? 'Conversation capacity across all inboxes' : 'Capacity across all inboxes',
          'capacity', agent.capacity, 10000)}
        ${data.defaults.ticketMode === 'separate' ? numberField('Ticket capacity', 'ticketCapacity', agent.ticketCapacity, 10000) : ''}
        ${usedSlots(agent.id)}
        <label>Skills (comma-separated)<input name="skills" value="${escape(agent.skills.join(', '))}"></label>`;
    }
    if (section.value === 'limit') {
      const team = teams.find(row => row.id === teamId) ?? teams[0];
      const agents = data.agents.filter(agent => team?.members.includes(agent.id));
      const agent = agents.find(row => row.id === userId) ?? agents[0];
      const limit = data.limits.find(row => row.teamId === team?.id && row.userId === agent?.id);
      fields.innerHTML = teams.length ? `
        <label>Team inbox<select name="teamId">${teamList(team.id)}</select></label>
        ${agents.length ? `<label>Teammate<select name="userId">${options(agents, agent.id)}</select></label>
          ${numberField('Capacity in this inbox', 'capacity', limit?.capacity, 10000)}
          ${usedSlots(agent.id, team.id)}` : '<p>Add a teammate to this inbox to set their capacity.</p>'}`
        : '<p>Create a team inbox to configure inbox capacity.</p>';
    }
    configuration.querySelector('[type="submit"]').disabled = !fields.querySelector('input');
  }

  function path() {
    return `/api/workspaces/${workspace.id}/inbox-routing`;
  }

  function recordActivity() {
    if (!workspace || document.hidden || Date.now() - lastActivity < 30_000) return;
    lastActivity = Date.now();
    api(path() + '/activity', 'POST').catch(() => {});
  }

  function syncAvailability() {
    personal.elements.availability.value = data.manualAvailability;
    personal.elements.reason.value = data.manualAvailability === 'away' ? data.reason : '';
    personal.elements.reason.closest('label').hidden = data.manualAvailability !== 'away';
    currentAvailability.hidden = data.availability === data.manualAvailability;
    currentAvailability.textContent = 'Currently Away due to inactivity.';
  }

  async function open() {
    if (!workspace || dialog.open) return;
    const request = ++generation;
    personal.hidden = configuration.hidden = true;
    alert();
    showSettingsEditor(dialog);
    try {
      const response = await api(path());
      if (request !== generation || !dialog.open) return;
      data = response;
      syncAvailability();
      personal.hidden = false;
      if (data.defaults) {
        section.value = 'defaults';
        draw();
        configuration.hidden = false;
      }
    } catch (error) {
      if (request === generation && dialog.open) alert(error.message);
    }
  }

  async function save(form, update, onSaved) {
    const request = generation;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    alert();
    try {
      const result = await update();
      if (request !== generation || !dialog.open) return;
      onSaved(result);
      notice('Saved routing settings.');
    } catch (error) {
      if (request === generation && dialog.open) alert(error.message);
    } finally { button.disabled = false; }
  }

  section.addEventListener('change', () => draw());
  fields.addEventListener('change', ({ target }) => {
    if (target.name === 'algorithm') configuration.elements.showQueuePosition.closest('label').hidden = target.value !== 'balanced';
    if (target.name === 'teamId' && section.value !== 'defaults') draw({ teamId: Number(target.value) });
    if (target.name === 'userId') draw({ teamId: Number(configuration.elements.teamId?.value), userId: Number(target.value) });
    if (target.name === 'availability') configuration.elements.reason.closest('label').hidden = target.value !== 'away';
  });

  personal.elements.availability.addEventListener('change', ({ target }) => {
    personal.elements.reason.closest('label').hidden = target.value !== 'away';
  });
  personal.addEventListener('submit', event => {
    event.preventDefault();
    const availability = personal.elements.availability.value;
    const reason = personal.elements.reason.value;
    save(personal, () => api(path() + '/availability', 'PATCH', { availability, reason }), result => {
      Object.assign(data, result);
      if (data.agents) {
        data.agents = data.agents.map(agent => agent.id === result.userId ? { ...agent, ...result } : agent);
      }
      syncAvailability();
    });
  });
  configuration.addEventListener('submit', event => {
    event.preventDefault();
    const form = new FormData(configuration);
    const name = section.value;
    const teamId = idOrNull(form.get('teamId'));
    const userId = idOrNull(form.get('userId'));
    const values = {
      defaults: () => ({
        chatTeamId: idOrNull(form.get('chatTeamId')), emailTeamId: idOrNull(form.get('emailTeamId')),
        chatWrapSeconds: Number(form.get('chatWrapSeconds')), emailWrapSeconds: Number(form.get('emailWrapSeconds')),
        idleAfterMinutes: Number(form.get('idleAfterMinutes')),
        ticketMode: form.get('ticketMode'),
      }),
      policy: () => ({
        teamId, algorithm: form.get('algorithm'), reassignAway: form.has('reassignAway'),
        requiredSkill: form.get('requiredSkill'), showQueuePosition: form.has('showQueuePosition'),
      }),
      agent: () => ({
        userId, availability: form.get('availability'), reason: form.get('reason'),
        capacity: idOrNull(form.get('capacity')), skills: form.get('skills').split(','),
        ...(form.has('ticketCapacity') && { ticketCapacity: idOrNull(form.get('ticketCapacity')) }),
      }),
      limit: () => ({ teamId, userId, capacity: idOrNull(form.get('capacity')) }),
    };
    save(configuration, () => api(path(), 'PATCH', { [name]: values[name]() }), result => {
      data = result;
      syncAvailability();
    });
  });

  document.querySelector('#open-inbox-routing').addEventListener('click', open);
  document.querySelector('#edit-inbox-routing').addEventListener('click', open);
  for (const event of ['pointerdown', 'keydown', 'wheel']) document.addEventListener(event, recordActivity, { passive: true });
  window.addEventListener('focus', recordActivity);
  return {
    render(nextWorkspace, nextTeams) {
      if (nextWorkspace?.id !== workspace?.id) lastActivity = 0;
      if (nextWorkspace?.id !== workspace?.id && dialog.open) {
        generation++;
        dialog.close();
      }
      workspace = nextWorkspace;
      teams = nextTeams;
      if (!lastActivity) recordActivity();
      document.querySelector('#open-inbox-routing').hidden = !workspace;
      document.querySelector('#edit-inbox-routing').hidden = !workspace;
    },
  };
}
