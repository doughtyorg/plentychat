const actions = {
  'open-saved-picker': 'Saved replies',
  'open-kb-share': 'Articles',
  'quote-latest-customer': 'Quote latest customer message',
};
const defaultActions = ['open-saved-picker', 'open-kb-share'];
const queueIcons = { all: 'inbox', mine: 'user', unassigned: 'unassigned', following: 'check', email: 'mail', ai: 'am-bolt' };
const pinIcon = id => id === 'mentions' ? '<span class="at-icon" aria-hidden="true">@</span>'
  : `<span class="icon i-${queueIcons[id] || (id.startsWith('team:') ? 'people' : 'user')}" aria-hidden="true"></span>`;

export function initInboxPreferences({ queues, escape, onQueuesChanged }) {
  const pinnedSection = document.querySelector('#pinned-inboxes');
  const pinnedQueues = document.querySelector('#pinned-queues');
  const queueOptions = document.querySelector('#queue-pin-options');
  const actionOptions = document.querySelector('#composer-pin-options');
  const customization = document.querySelector('#inbox-preferences');
  const pinnedActions = document.querySelector('#pinned-composer-actions');
  const remainingActions = document.querySelector('#remaining-composer-actions');
  const more = document.querySelector('#composer-more');
  let key, queueChoices = {}, lastQueueMarkup;
  let settings = { queues: [], actions: defaultActions };

  function remember() {
    if (!key) return;
    try { localStorage.setItem(key, JSON.stringify(settings)); } catch { /* Preferences remain available in this session. */ }
  }

  function renderActions() {
    more.open = false;
    for (const id of Object.keys(actions)) {
      const pinned = settings.actions.includes(id);
      (pinned ? pinnedActions : remainingActions).append(document.getElementById(id));
      actionOptions.querySelector(`[data-pin-action="${id}"]`).checked = pinned;
    }
    more.hidden = !remainingActions.childElementCount;
  }

  function renderQueues(members, teams = []) {
    queueChoices = { ...queues, ...Object.fromEntries(members.map(member => [member.id, member.name])),
      ...Object.fromEntries(teams.map(team => ['team:' + team.id, team.name])) };
    const active = settings.queues.filter(id => Object.hasOwn(queueChoices, id));
    const markup = active.map(id => `<button type="button" class="queue-link" data-filter="${id}" aria-pressed="false"
      aria-label="Pinned: ${escape(queueChoices[id])}">${pinIcon(id)}<span>${escape(queueChoices[id])}</span><span class="queue-count"></span></button>`).join('');
    if (lastQueueMarkup !== markup) {
      pinnedQueues.innerHTML = markup;
      lastQueueMarkup = markup;
    }
    pinnedSection.hidden = !active.length;
    const optionMarkup = Object.entries(queueChoices).map(([id, name]) =>
      `<label><input type="checkbox" data-pin-queue="${id}">${escape(name)}</label>`).join('');
    if (queueOptions.dataset.markup !== optionMarkup) {
      queueOptions.dataset.markup = optionMarkup;
      queueOptions.innerHTML = optionMarkup;
    }
    for (const input of queueOptions.querySelectorAll('input')) input.checked = settings.queues.includes(input.dataset.pinQueue);
  }

  function selectWorkspace(workspace, user) {
    key = workspace && user ? `bettercom-inbox-pins:${workspace.id}:${user.id}` : null;
    settings = { queues: [], actions: defaultActions };
    if (key) try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(saved?.queues)) settings.queues = saved.queues.filter(id => typeof id === 'string');
      if (Array.isArray(saved?.actions)) settings.actions = saved.actions.filter(id => Object.hasOwn(actions, id));
    } catch { /* Start with the default pins if the saved preferences cannot load. */ }
    customization.open = false;
    renderActions();
    renderQueues([]);
  }

  actionOptions.innerHTML = Object.entries(actions).map(([id, name]) =>
    `<label><input type="checkbox" data-pin-action="${id}">${name}</label>`).join('');
  queueOptions.addEventListener('change', () => {
    settings.queues = [...queueOptions.querySelectorAll('input:checked')].map(input => input.dataset.pinQueue);
    remember();
    onQueuesChanged();
  });
  actionOptions.addEventListener('change', () => {
    settings.actions = [...actionOptions.querySelectorAll('input:checked')].map(input => input.dataset.pinAction);
    remember();
    renderActions();
  });
  remainingActions.addEventListener('click', event => {
    if (event.target.closest('button')) more.open = false;
  });
  return { selectWorkspace, renderQueues };
}
