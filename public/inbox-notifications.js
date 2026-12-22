import { showSettingsEditor } from './workspace-settings.js';
const messages = {
  assigned: 'New activity in a conversation assigned to you.',
  following: 'New activity in a conversation you follow.',
  mentions: 'You were mentioned in an Inbox note.',
  team: 'New activity in one of your team inboxes.',
  revisit: 'A lead you own returned to your website.',
};

const categories = Object.keys(messages);
const $ = selector => document.querySelector(selector);

function previousCursor(key) {
  try { return Number(localStorage.getItem(key)) || 0; }
  catch { return 0; }
}

function recordCursor(key, cursor) {
  try { localStorage.setItem(key, String(cursor)); }
  catch { /* In this tab, keep using its in-memory cursor. */ }
}

export function initInboxNotifications({ api, openConversation, isReading }) {
  const dialog = $('#notification-settings-dialog');
  const form = $('#notification-settings-form');
  const permissionButton = $('#enable-browser-notifications');
  const permissionStatus = $('#browser-notification-status');
  const feedback = $('#notification-settings-result');
  const error = $('#notification-settings-error');
  const accountMenu = $('#account');
  let active;

  function permission() {
    const state = globalThis.Notification?.permission;
    permissionButton.hidden = state !== 'default';
    permissionStatus.textContent = {
      granted: 'Desktop notifications are allowed on this browser.',
      denied: 'Desktop notifications are blocked. Allow notifications in your browser settings to receive them.',
      default: 'Allow notifications on this browser to receive desktop alerts.',
    }[state] ?? 'This browser does not provide desktop notifications.';
  }

  function showPreferences(preferences) {
    for (const key of [...categories, 'sound']) form.elements[key].checked = preferences[key];
  }

  function setError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  async function settings(resetCursor = false) {
    const scope = active;
    if (!scope) return null;
    const response = await api(scope.path);
    if (scope !== active) return null;
    scope.preferences = response.preferences;
    if (scope.cursor === null || resetCursor) scope.cursor = response.cursor;
    return response;
  }

  function display(scope, event) {
    if (event.category !== 'revisit' && isReading(event.conversationId)) return;
    try {
      const notice = new Notification('PlentyChat Inbox', {
        body: event.activity === 'assigned' && event.category === 'assigned'
          ? 'A conversation was assigned to you.' : messages[event.category],
        tag: 'bettercom:' + scope.workspace + ':' + event.conversationId + (event.category === 'revisit' ? ':revisit' : ''),
        silent: !scope.preferences.sound,
      });
      notice.onclick = () => {
        window.focus();
        if (active === scope) openConversation(event.conversationId);
        notice.close();
      };
    } catch { /* Some browsers do not support desktop notifications in every tab mode. */ }
  }

  async function process(scope) {
    if (active !== scope || globalThis.Notification?.permission !== 'granted') return;
    if (scope.cursor === null) await settings();
    if (active !== scope || !categories.some(key => scope.preferences?.[key])) return;
    let more;
    do {
      const after = Math.max(scope.cursor, previousCursor(scope.key));
      const generation = scope.preferenceGeneration;
      const response = await api(`${scope.path}?after=${after}`);
      if (active !== scope || generation !== scope.preferenceGeneration) return;
      scope.cursor = response.cursor;
      scope.preferences = response.preferences;
      recordCursor(scope.key, scope.cursor);
      response.events.forEach(event => display(scope, event));
      more = response.more;
    } while (more);
  }

  function applyPreferences(scope, response) {
    scope.preferenceGeneration++;
    scope.preferences = response.preferences;
    scope.cursor = Math.max(scope.cursor ?? 0, response.cursor);
  }

  function onActivity() {
    const scope = active;
    if (!scope || globalThis.Notification?.permission !== 'granted') return;
    if (scope.busy) {
      scope.queued = true;
      return;
    }
    const processNotice = () => process(scope);
    scope.busy = true;
    const work = navigator.locks
      ? navigator.locks.request(scope.key, processNotice)
      : processNotice();
    work.catch(() => {})
      .finally(() => {
        scope.busy = false;
        if (active === scope && scope.queued) {
          scope.queued = false;
          onActivity();
        }
      });
  }

  $('#open-notification-settings').addEventListener('click', async () => {
    accountMenu.open = false;
    feedback.textContent = 'Loading preferences…';
    setError();
    form.hidden = true;
    permission();
    showSettingsEditor(dialog);
    try {
      const response = await settings();
      if (!response || !dialog.open) return;
      showPreferences(response.preferences);
      form.hidden = false;
      feedback.textContent = '';
    } catch (cause) {
      if (dialog.open) {
        setError(cause.message);
        feedback.textContent = '';
      }
    }
  });

  permissionButton.addEventListener('click', async () => {
    try {
      await Notification.requestPermission();
      permission();
      if (Notification.permission === 'granted') await settings(true);
    } catch { setError('Browser notification permission is unavailable.'); }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const scope = active;
    const button = event.submitter;
    button.disabled = true;
    setError();
    try {
      const changes = Object.fromEntries([...categories, 'sound'].map(key => [key, form.elements[key].checked]));
      const response = await api(scope.path, 'PATCH', changes);
      if (active !== scope || !dialog.open) return;
      applyPreferences(scope, response);
      feedback.textContent = 'Saved desktop notification preferences.';
    } catch (cause) {
      if (active === scope && dialog.open) setError(cause.message);
    } finally { button.disabled = false; }
  });

  return {
    onActivity,
    settingsChanged(response) { if (active) applyPreferences(active, response); },
    selectWorkspace(workspace, user) {
      if (dialog.open) dialog.close();
      active = workspace && user ? {
        workspace: workspace.id, path: `/api/workspaces/${workspace.id}/inbox-notifications`,
        key: `bettercom-desktop-alert-cursor:${workspace.id}:${user.id}`, cursor: null, preferenceGeneration: 0,
      } : null;
      if (active) settings().catch(() => {});
    },
  };
}
