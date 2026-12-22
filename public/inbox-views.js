export function initInboxViews({ api, escape, notice, refresh, applyView, snapshot }) {
  const list = document.querySelector('#inbox-saved-view-list');
  const create = document.querySelector('#new-inbox-view');
  const dialog = document.querySelector('#inbox-view-dialog');
  const form = document.querySelector('#inbox-view-form');
  const error = document.querySelector('#inbox-view-error');
  const remove = document.querySelector('#delete-inbox-view');
  const updateFilters = document.querySelector('#update-inbox-view-filters');
  const { name, folder, visibility, replaceFilters } = form.elements;
  let workspace, views = [], editing = null, sourceFilters, selected = null, markup;

  function paint() {
    const folders = Map.groupBy(views, view => view.folder);
    const button = view => `<div class="saved-inbox-view">
      <button type="button" class="queue-link" data-open-inbox-view="${view.id}" aria-pressed="${selected === view.id}" title="${escape(view.name)}"><span>${escape(view.name)}</span></button>
      <button type="button" class="button" data-edit-inbox-view="${view.id}" aria-label="${view.canEdit ? 'Edit' : 'Duplicate'} ${escape(view.name)} view">${view.canEdit ? 'Edit' : 'Copy'}</button>
    </div>`;
    const body = [...folders].map(([name, entries]) => {
      const rows = entries.map(button).join('');
      return name ? `<details class="saved-inbox-folder" data-folder="${escape(name)}" open><summary>${escape(name)}</summary>${rows}</details>` : rows;
    }).join('');
    if (markup === body) return;
    const closed = new Set([...list.querySelectorAll('details:not([open])')].map(node => node.dataset.folder));
    markup = list.innerHTML = body;
    for (const node of list.querySelectorAll('details')) node.open = !closed.has(node.dataset.folder);
  }

  function message(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }

  function edit(view, duplicate = false) {
    editing = duplicate ? null : view;
    sourceFilters = view?.filters ?? snapshot();
    name.value = view ? view.name + (duplicate ? ' copy' : '') : '';
    folder.value = view?.folder ?? '';
    visibility.value = duplicate ? 'private' : view?.visibility ?? 'private';
    replaceFilters.checked = false;
    updateFilters.hidden = !view || duplicate;
    remove.hidden = !editing;
    document.querySelector('#inbox-view-dialog-title').textContent = duplicate ? 'Duplicate saved view' : editing ? 'Edit saved view' : 'Save Inbox view';
    document.querySelector('#inbox-view-folders').replaceChildren(...[...new Set(views.map(item => item.folder).filter(Boolean))]
      .map(item => new Option(item)));
    message();
    if (!dialog.open) dialog.showModal();
    name.focus();
  }

  function open(view) {
    selected = view.id;
    applyView(view.filters);
    paint();
  }

  create.addEventListener('click', () => { if (workspace) edit(null); });
  list.addEventListener('click', event => {
    const item = event.target.closest('[data-open-inbox-view],[data-edit-inbox-view]');
    const view = item && views.find(view => view.id === Number(item.dataset.openInboxView ?? item.dataset.editInboxView));
    if (!view) return;
    if (item.dataset.openInboxView) open(view);
    else edit(view, !view.canEdit);
  });
  document.querySelector('#duplicate-inbox-view').addEventListener('click', () => { if (editing) edit(editing, true); });
  const path = () => `/api/workspaces/${workspace.id}/inbox-views`;
  async function save(deleteView) {
    if (!workspace) return;
    const ws = workspace.id;
    const current = editing;
    const endpoint = current ? `${path()}/${current.id}` : path();
    const buttons = [...form.querySelectorAll('button')];
    for (const button of buttons) button.disabled = true;
    message();
    try {
      if (deleteView) {
        await api(endpoint, 'DELETE', { revision: current.revision });
        if (workspace?.id !== ws) return;
        views = views.filter(view => view.id !== current.id);
        if (selected === current.id) selected = null;
      } else {
        const view = await api(endpoint, current ? 'PATCH' : 'POST', {
          name: name.value, folder: folder.value, visibility: visibility.value, revision: current?.revision,
          filters: replaceFilters.checked ? snapshot() : sourceFilters,
        });
        if (workspace?.id !== ws) return;
        views = [...views.filter(item => item.id !== view.id), view];
        open(view);
      }
      dialog.close();
      paint();
      notice(deleteView ? 'Saved view removed.' : 'Inbox view saved.');
      refresh();
    } catch (err) {
      if (workspace?.id === ws && dialog.open) message(err.message);
    } finally { for (const button of buttons) button.disabled = false; }
  }
  form.addEventListener('submit', event => { event.preventDefault(); save(false); });
  remove.addEventListener('click', () => { if (editing) save(true); });

  return {
    render(active, records) {
      if (active?.id !== workspace?.id) {
        selected = null;
        if (dialog.open) dialog.close();
      }
      workspace = active;
      views = records;
      paint();
    },
    selectedName: () => views.find(view => view.id === selected)?.name,
    clearSelection() { selected = null; paint(); },
  };
}
