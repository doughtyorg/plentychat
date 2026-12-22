export function initWorkspaceTeammates({ api, escape, notify, refresh }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#teammate-access-dialog');
  const dialogError = $('#teammate-access-error');
  const limited = $('#limited-inbox');
  const results = $('#limited-inbox-results');
  const timeline = $('#limited-inbox-thread');
  const limitedError = $('#limited-inbox-error');
  const search = $('#limited-inbox-search');
  const scopeForm = $('#teammate-inbox-scope');
  const scopeSelect = scopeForm.elements.teamId;
  let workspace;
  let teammate;
  let selected;
  let teamScope;
  let query = '';
  let loadVersion = 0;

  function error(output, message = '') {
    output.textContent = message;
    output.hidden = !message;
  }

  async function loadInbox() {
    const scoped = workspace;
    if (scoped?.seat !== 'limited') return;
    const request = ++loadVersion;
    try {
      const { conversations,scope } = await api(`/api/workspaces/${scoped.id}/limited-inbox?q=${encodeURIComponent(query)}`);
      if (scoped !== workspace || request !== loadVersion) return;
      const accessChanged = (teamScope?.teamId ?? null) !== (scope?.teamId ?? null);
      teamScope = scope;
      search.hidden = !scope?.team;
      $('#limited-inbox-heading').textContent = scope ? scope.team || 'Team Inbox' : 'Conversation mentions';
      $('#limited-inbox-description').textContent = scope
        ? scope.team ? 'Search conversations in this team, add internal notes, or download a transcript.' : 'This team is unavailable.'
        : 'Open a conversation where a teammate mentioned you and add an internal note.';
      if (selected && !conversations.some(row => row.id === selected)) {
        selected = null;
        timeline.replaceChildren();
      }
      results.innerHTML = conversations.map(row => `<button type="button" class="button" data-limited-thread="${row.id}" aria-current="${row.id === selected}">
        <strong>${escape(row.subject)}</strong><span>${escape(row.customer)}</span></button>`).join('') ||
        (scope ? '<p>No matching conversations.</p>' : '<p>No conversation mentions yet.</p>');
      if (selected && accessChanged) void requestThread(selected);
    } catch (failure) { if (scoped === workspace && request === loadVersion) error(limitedError, failure.message); }
  }

  function renderThread(thread) {
    timeline.innerHTML = `<h3>${escape(thread.subject)}</h3>
      ${teamScope?.team ? '<button class="button" type="button" data-limited-export>Download transcript</button>' : ''}
      <div class="limited-note-list">${thread.messages.map(message => `<article class="limited-note">
      <strong>${escape(message.authorName || (message.sender === 'customer' ? 'Customer' : 'Teammate'))}</strong>
      ${message.sender === 'note' ? '<span>Internal note</span>' : ''}<p>${escape(message.body)}</p></article>`).join('')}</div>
      <form id="limited-note-form" class="desk-form"><label>Internal note<textarea name="note" required maxlength="20000" rows="4"></textarea></label>
      <button class="button primary" type="submit">Add note</button></form>`;
  }

  async function requestThread(id, note) {
    const scoped = workspace;
    try {
      const thread = await api(`/api/workspaces/${scoped.id}/limited-inbox/${id}`, note === undefined ? 'GET' : 'POST', note === undefined ? undefined : { note });
      if (scoped === workspace && id === selected) renderThread(thread);
    } catch (failure) {
      if (scoped !== workspace || id !== selected) return;
      if (failure.status===404) timeline.replaceChildren();
      error(limitedError, failure.message);
    }
  }

  search.addEventListener('submit', event => {
    event.preventDefault();
    query = search.elements.query.value.trim();
    error(limitedError);
    void loadInbox();
  });
  results.addEventListener('click', event => {
    const choice = event.target.closest('[data-limited-thread]');
    if (!choice) return;
    selected = Number(choice.dataset.limitedThread);
    for (const item of results.querySelectorAll('[data-limited-thread]')) item.setAttribute('aria-current', item === choice ? 'true' : 'false');
    error(limitedError);
    requestThread(selected);
  });

  timeline.addEventListener('click', async event => {
    const button=event.target.closest('[data-limited-export]');
    if (!button || !selected) return;
    const current = workspace;
    const id = selected;
    button.disabled=true;
    error(limitedError);
    try {
      const content=await api(`/api/workspaces/${current.id}/limited-inbox/export`,'POST',{ids:[id]},'text');
      if (current!==workspace || id!==selected) return;
      const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
      const link=document.createElement('a');
      link.href=url;
      link.download='bettercom-conversation-'+id+'.txt';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch (failure) { if (current===workspace) error(limitedError,failure.message); }
    finally { button.disabled=false; }
  });

  timeline.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected) return;
    const submit = event.submitter;
    const note = event.target.elements.note.value.trim();
    if (!note) return;
    submit.disabled = true;
    error(limitedError);
    try { await requestThread(selected, note); }
    finally { submit.disabled = false; }
  });

  async function manage(offboard) {
    const scoped = workspace;
    const person = teammate;
    if (!scoped || !person) return;
    const buttons = [$('#revoke-teammate-sessions'), $('#remove-teammate-access')];
    buttons.forEach(button => { button.disabled = true; });
    error(dialogError);
    try {
      const base = `/api/workspaces/${scoped.id}/teammates/${person.id}`;
      await api(offboard ? base : base + '/revoke-sessions', offboard ? 'DELETE' : 'POST', {});
      if (scoped !== workspace) return;
      dialog.close();
      notify(offboard ? `${person.name} was removed from the workspace.` : `Sessions were revoked for ${person.name}.`);
      refresh();
    } catch (failure) { if (scoped === workspace) error(dialogError, failure.message); }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  }

  $('#revoke-teammate-sessions').addEventListener('click', () => manage(false));
  $('#remove-teammate-access').addEventListener('click', () => manage(true));

  async function loadScope(person, scoped) {
    try {
      const {scope,teams}=await api(`/api/workspaces/${scoped.id}/teammates/${person.id}/inbox-scope`);
      if (scoped!==workspace || teammate!==person || !dialog.open) return;
      const options=[new Option('Conversation mentions',''),...teams.map(team=>new Option(team.name,String(team.id)))];
      if (scope && !scope.team) options.push(new Option('Team unavailable','unavailable'));
      scopeSelect.replaceChildren(...options);
      scopeSelect.value=scope ? String(scope.teamId ?? 'unavailable') : '';
      scopeForm.hidden=false;
    } catch (failure) {
      if (scoped===workspace && person===teammate) error(dialogError,failure.message);
    }
  }

  scopeForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const scoped=workspace;
    const person=teammate;
    const submit=event.submitter;
    if (!scoped || !person || scopeSelect.value==='unavailable') return;
    submit.disabled=true;
    error(dialogError);
    try {
      const teamId=scopeSelect.value ? Number(scopeSelect.value) : null;
      await api(`/api/workspaces/${scoped.id}/teammates/${person.id}/inbox-scope`,'PUT',{teamId});
      if (scoped===workspace && person===teammate) notify('Conversation access saved.');
    } catch (failure) {
      if (scoped===workspace && person===teammate) error(dialogError,failure.message);
    } finally { submit.disabled=false; }
  });

  return {
    manage(person) {
      teammate = person;
      $('#teammate-access-name').textContent = `${person.name} · @${person.username}`;
      error(dialogError);
      scopeForm.hidden=true;
      dialog.showModal();
      if (person.seat==='limited') void loadScope(person,workspace);
    },
    selectWorkspace(value) {
      workspace = value;
      teammate = selected = null;
      teamScope=null;
      query='';
      search.reset();
      search.hidden=true;
      results.replaceChildren();
      timeline.replaceChildren();
      if (dialog.open) dialog.close();
      limited.hidden = value?.seat !== 'limited';
      error(limitedError);
    },
    refresh: loadInbox,
  };
}
