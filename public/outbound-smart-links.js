const linkTypes = { article: ['Help article', 'Read article'], checklist: ['Checklist', 'Open checklist'],
  tour: ['Product tour', 'Start tour'] };

export function initOutboundSmartLinks({ api, workspace, body, isEditable, updatePreview }) {
  const dialog = document.querySelector('#outbound-smart-links');
  const search = document.querySelector('#outbound-smart-links-query');
  const results = document.querySelector('#outbound-smart-links-results');
  const open = document.querySelector('#open-outbound-smart-links');
  const status = document.querySelector('#outbound-smart-links-status');
  let selection;
  let queryTimer;
  let generation = 0;

  function insert(link) {
    if (!isEditable() || !dialog.open) return;
    const label = link.title.replace(/[\[\]{}\r\n]/g, ' ').trim() || linkTypes[link.type][1];
    const [start, end] = selection;
    const before = start && !/\s/.test(body.value[start - 1]) ? ' ' : '';
    const after = end < body.value.length && !/\s/.test(body.value[end]) ? ' ' : '';
    const token = before + `[${label}](${link.path})` + after;
    if (body.value.length - (end - start) + token.length > body.maxLength) {
      status.textContent = 'Shorten the message before adding this link.';
      return;
    }
    body.setRangeText(token, start, end, 'end');
    dialog.close();
    body.focus();
    updatePreview();
  }

  function result(link) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'button';
    const name = document.createElement('strong');
    name.textContent = link.title;
    const type = document.createElement('span');
    type.textContent = linkTypes[link.type][0];
    row.append(name, type);
    if (link.description) {
      const description = document.createElement('small');
      description.textContent = link.description;
      row.append(description);
    }
    row.addEventListener('click', () => insert(link));
    return row;
  }

  async function load(current) {
    const active = workspace();
    if (!active || generation !== current || !dialog.open) return;
    try {
      const data = await api(`/api/workspaces/${active.id}/outbound-smart-links?q=${encodeURIComponent(search.value.trim())}`);
      if (generation !== current || !dialog.open) return;
      results.replaceChildren(...data.links.map(result));
      status.textContent = data.links.length ? '' : 'No published content matches your search.';
    } catch (failure) {
      if (generation === current && dialog.open) status.textContent = failure.message;
    }
  }

  function query(delay) {
    const current = ++generation;
    clearTimeout(queryTimer);
    results.replaceChildren();
    status.textContent = 'Searching published content…';
    queryTimer = setTimeout(() => load(current), delay);
  }

  open.addEventListener('click', () => {
    if (!isEditable() || !workspace()) return;
    selection = [body.selectionStart, body.selectionEnd];
    search.value = '';
    dialog.showModal();
    search.focus();
    query(0);
  });
  search.addEventListener('input', () => query(180));
  dialog.addEventListener('close', () => {
    generation++;
    clearTimeout(queryTimer);
  });
  return { close: () => { if (dialog.open) dialog.close(); } };
}
