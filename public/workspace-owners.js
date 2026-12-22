import { showSettingsEditor } from './workspace-settings.js';
const $ = selector => document.querySelector(selector);

function button(label, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'button small';
  element.textContent = label;
  element.addEventListener('click', action);
  return element;
}

export function initWorkspaceOwners({ api, workspaceMenu }) {
  const trigger = $('#open-workspace-owners');
  const dialog = $('#workspace-owners-dialog');
  const view = $('#workspace-owners-results');
  const rows = view.querySelector('tbody');
  const form = $('#workspace-owner-form');
  const { userId, email } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const cancel = $('#cancel-workspace-owner-edit');
  const status = $('#workspace-owner-status');
  const errorBox = $('#workspace-owner-error');
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  let workspace, generation = 0, data, editing, busy;

  function path(id) {
    return `/api/workspaces/${workspace.id}/workspace-owners` + (id === undefined ? '' : '/' + id);
  }

  function error(message = '') {
    errorBox.hidden = !message;
    errorBox.textContent = message;
  }

  function chooser(owner) {
    form.reset();
    editing = owner?.id;
    form.hidden = !owner && !data.eligible.length;
    userId.closest('label').hidden = userId.disabled = Boolean(owner);
    email.value = owner?.email ?? '';
    submit.textContent = owner ? 'Save email' : 'Nominate';
    cancel.hidden = !owner;
    if (owner) email.focus();
  }

  function draw(next) {
    data = next;
    rows.replaceChildren(...next.owners.map(owner => {
      const row = document.createElement('tr');
      const name = document.createElement('th');
      name.scope = 'row';
      name.textContent = owner.name;
      row.append(name);
      row.insertCell().textContent = owner.email ?? '—';
      row.insertCell().textContent = date.format(new Date(owner.nominatedAt));
      const actions = row.insertCell();
      const edit = button('Edit email', () => chooser(owner));
      edit.setAttribute('aria-label', `Edit email for ${owner.name}`);
      const remove = button('Remove', () => write('DELETE', owner.id, undefined, 'Removed workspace owner.'));
      remove.setAttribute('aria-label', `Remove ${owner.name} from workspace owners`);
      remove.disabled = next.owners.length < 2;
      if (remove.disabled) remove.title = 'Nominate another workspace owner before removing this one.';
      actions.className = 'settings-row-actions';
      actions.append(edit, remove);
      return row;
    }));
    const placeholder = new Option('Choose a teammate', '', true, true);
    placeholder.disabled = true;
    userId.replaceChildren(placeholder, ...next.eligible.map(member => new Option(`${member.name} (@${member.username})`, member.id)));
    view.hidden = false;
    chooser();
  }

  async function write(method, id, payload, feedback) {
    if (busy) return;
    const scope = generation;
    busy = true;
    submit.disabled = true;
    error();
    try {
      const result = await api(path(id), method, payload);
      if (scope === generation && dialog.open) {
        draw(result);
        status.textContent = feedback;
      }
    } catch (cause) {
      if (scope === generation && dialog.open) error(cause.message);
    } finally {
      if (scope === generation) busy = submit.disabled = false;
    }
  }

  trigger.addEventListener('click', async () => {
    workspaceMenu.open = false;
    error();
    view.hidden = form.hidden = true;
    status.textContent = 'Loading workspace owners…';
    busy = submit.disabled = false;
    const scope = ++generation;
    showSettingsEditor(dialog);
    try {
      const result = await api(path());
      if (scope === generation && dialog.open) {
        draw(result);
        status.textContent = '';
      }
    } catch (cause) {
      if (scope === generation && dialog.open) {
        status.textContent = '';
        error(cause.message);
      }
    }
  });
  cancel.addEventListener('click', () => chooser());
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (editing === undefined) write('POST', undefined, { userId: Number(userId.value), email: email.value }, 'Nominated workspace owner.');
    else write('PATCH', editing, { email: email.value }, 'Saved notice email.');
  });

  return {
    render(next) {
      if (dialog.open && next?.id !== workspace?.id) {
        generation++;
        dialog.close();
      }
      workspace = next;
      trigger.hidden = workspace?.role !== 'owner';
    },
  };
}
