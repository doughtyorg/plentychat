import { initInboxRouting } from './inbox-routing.js';
import { initInboxWorkload } from './inbox-workload.js';

export function initInboxTeams({ escape, api, notice, refresh, openQueue, openWorkloadQueue }) {
  const routing = initInboxRouting({ escape, api, notice });
  const workload = initInboxWorkload({ escape, api, openQueue: openWorkloadQueue });
  const results = document.querySelector('#inbox-teams-results');
  const newTeam = document.querySelector('#new-inbox-team');
  const dialog = document.querySelector('#inbox-team-dialog');
  const form = document.querySelector('#inbox-team-form');
  const fieldset = document.querySelector('#inbox-team-members');
  const errorBox = document.querySelector('#inbox-team-error');
  const tabs = [...document.querySelectorAll('[data-team-tab]')];
  let scope, editing, markup;

  const initials = name => name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? '').join('').toUpperCase();
  const memberAvatar = (person, extra = '') => {
    const label = initials(person.name);
    return person.avatarUrl
      ? `<span class="avatar tone-${person.id % 6} has-avatar-img" data-initials="${escape(label)}"${extra}><img class="avatar-img" src="${escape(person.avatarUrl)}" alt=""></span>`
      : `<span class="avatar tone-${person.id % 6}"${extra}>${escape(label)}</span>`;
  };
  const avatarStack = people => people.length ? `<span class="team-avatar-stack" aria-hidden="true">${people.slice(0, 4).map(person =>
    memberAvatar(person, ` title="${escape(person.name)}"`)).join('')}${people.length > 4
    ? `<span class="avatar team-avatar-more">+${people.length - 4}</span>` : ''}</span>` : '';
  const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

  function showTab(name) {
    for (const tab of tabs) {
      const selected = tab.dataset.teamTab === name;
      tab.setAttribute('aria-pressed', String(selected));
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !selected;
    }
  }

  function render(workspace, teams, members) {
    routing.render(workspace, teams);
    workload.render(workspace);
    if (dialog.open && workspace?.id !== scope?.workspace?.id) dialog.close();
    scope = { workspace, teams, members };
    const owner = workspace?.role === 'owner';
    newTeam.hidden = !owner;
    document.querySelector('#team-inboxes-total').textContent = teams.length || '';
    document.querySelector('#team-inbox-count').textContent = `${teams.length} ${teams.length === 1 ? 'team inbox' : 'team inboxes'}`;
    const people = new Map(members.map(member => [member.id, member]));
    const content = teams.length ? `<table class="team-inbox-table"><thead><tr><th scope="col">Team inbox</th><th scope="col">Eligible teammates</th>
      ${owner ? '<th scope="col"><span class="visually-hidden">Settings</span></th>' : ''}</tr></thead><tbody>${teams.map(team => {
        const eligible = team.members.map(id => people.get(id)).filter(Boolean);
        return `
      <tr><td><button class="contact-link team-inbox-link" type="button" data-open-team="${team.id}"><span class="team-inbox-icon" aria-hidden="true"><span class="icon i-people"></span></span>
        <span class="team-cell-text"><strong>${escape(team.name)}</strong><small>${plural(eligible.length, 'teammate')}</small></span></button></td>
      <td><span class="team-inbox-members">${avatarStack(eligible)}<span>${escape(eligible.map(person => person.name).join(', ') || 'No teammates yet')}</span></span></td>
      ${owner ? `<td class="team-row-actions"><button class="button small" type="button" data-edit-team="${team.id}" aria-label="Edit ${escape(team.name)} team inbox">Edit</button></td>` : ''}</tr>
    `;
      }).join('')}</tbody></table>` : `<div class="desk-empty team-empty"><span class="desk-empty-icon" aria-hidden="true"><span class="icon i-people"></span></span>
      <h3>No team inboxes yet</h3><p>Team inboxes group teammates so conversations can be routed, assigned, and reported on together.</p>
      ${owner ? '<button class="button primary" type="button" data-new-team>New team inbox</button>' : ''}</div>`;
    if (content !== markup) {
      results.innerHTML = content;
      markup = content;
    }
  }

  function show(team) {
    if (scope.workspace?.role !== 'owner') return;
    editing = team?.id ?? null;
    document.querySelector('#inbox-team-dialog-title').textContent = team ? 'Edit team inbox' : 'New team inbox';
    form.elements.name.value = team?.name ?? '';
    errorBox.hidden = true;
    fieldset.innerHTML = '<legend>Eligible teammates</legend>' + scope.members.map(member => `
      <label><input type="checkbox" name="members" value="${member.id}" ${team?.members.includes(member.id) ? 'checked' : ''}>
      ${memberAvatar(member, ' aria-hidden="true"')}<span>${escape(member.name)}</span></label>`).join('');
    dialog.showModal();
    form.elements.name.focus();
  }

  newTeam.addEventListener('click', () => show());
  results.addEventListener('click', event => {
    const open = event.target.closest('[data-open-team]');
    const edit = event.target.closest('[data-edit-team]');
    if (open) openQueue('team:' + open.dataset.openTeam);
    if (edit) show(scope.teams.find(team => team.id === Number(edit.dataset.editTeam)));
    if (event.target.closest('[data-new-team]')) show();
  });
  for (const tab of tabs) {
    tab.addEventListener('click', () => showTab(tab.dataset.teamTab));
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const workspace = scope.workspace;
    const data = new FormData(form);
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = true;
    errorBox.hidden = true;
    try {
      const path = `/api/workspaces/${workspace.id}/inbox-teams`;
      await api(editing === null ? path : path + '/' + editing, editing === null ? 'POST' : 'PATCH',
        { name: data.get('name'), members: data.getAll('members').map(Number) });
      if (workspace.id !== scope.workspace?.id) return;
      dialog.close();
      notice('Saved team inbox.');
      refresh();
    } catch (error) {
      if (workspace.id === scope.workspace?.id) {
        errorBox.textContent = error.message;
        errorBox.hidden = false;
      }
    } finally { submit.disabled = false; }
  });
  return { render, showTab };
}
