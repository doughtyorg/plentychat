import { showSettingsEditor } from './workspace-settings.js';
export function initDataConnectors({ api, workspace }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#data-connectors-dialog');
  const builder = $('#data-connector-builder');
  const tester = $('#data-connector-test');
  const result = $('#data-connector-test-fields');
  const status = $('#data-connectors-status');
  const error = $('#data-connectors-error');
  const authorize = dialog.querySelector('[data-connector-authorize]');
  let scope;
  let catalog;
  let selected;

  const current = key => key === scope && workspace() === key && dialog.open;
  const path = (key, id, action) => `/api/workspaces/${key.id}/data-connectors` + (id ? '/' + id : '') + (action ? '/' + action : '');
  function feedback(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  function endpoint() {
    const name = builder.elements.credential.value;
    return catalog.credentials.find(credential => credential.name === name)?.endpoint ?? '';
  }

  function updateEndpoint() {
    $('#data-connector-endpoint').textContent = endpoint();
  }

  function show(id) {
    builder.reset();
    tester.reset();
    result.replaceChildren();
    selected = catalog.connectors.find(connector => connector.id === id);
    builder.elements.connector.replaceChildren(new Option('New connector', ''), ...catalog.connectors.map(connector => new Option(connector.name, connector.id)));
    builder.elements.connector.value = selected?.id ?? '';
    builder.elements.name.value = selected?.name ?? '';
    builder.elements.inputKey.value = selected?.inputKey ?? 'reference';
    builder.elements.credential.replaceChildren(new Option('Choose credential', ''), ...catalog.credentials.map(credential => new Option(credential.name, credential.name)));
    builder.elements.credential.value = selected?.credential ?? '';
    builder.elements.mapping.value = selected?.mapping.map(({ field, path }) => `${field} = ${path}`).join('\n') ?? '';
    updateEndpoint();
    authorize.hidden = !selected;
    authorize.textContent = selected?.authorizedAt ? 'Revoke authorization' : 'Authorize test lookup';
    tester.hidden = !selected?.authorizedAt;
    builder.hidden = !catalog.credentials.length;
    $('#data-connectors-empty').hidden = !builder.hidden;
    status.textContent = !catalog.credentials.length ? 'Waiting for an approved credential. Follow step 1 below.' :
      !selected ? '' : selected.authorizedAt ? 'Authorized. Run a test lookup below.' : 'Saved. Choose Authorize test lookup to test it.';
    if (selected) status.dataset.state = selected.authorizedAt ? 'active' : 'pending';
    else delete status.dataset.state;
  }

  function replace(connector) {
    catalog.connectors = [...catalog.connectors.filter(row => row.id !== connector.id), connector]
      .sort((left, right) => left.name.localeCompare(right.name));
    show(connector.id);
  }

  async function open() {
    const key = scope = workspace();
    if (key?.role !== 'owner' || dialog.open) return;
    result.replaceChildren();
    feedback();
    status.textContent = 'Loading connectors…';
    delete status.dataset.state;
    builder.hidden = tester.hidden = true;
    $('#data-connectors-empty').hidden = true;
    $('#data-connectors-workspace-slug').textContent = key.slug;
    showSettingsEditor(dialog);
    try {
      const data = await api(path(key));
      if (!current(key)) return;
      catalog = data;
      show(catalog.connectors[0]?.id);
    } catch (problem) { if (current(key)) feedback(problem.message); }
  }

  builder.elements.connector.addEventListener('change', () => {
    feedback();
    show(Number(builder.elements.connector.value));
  });
  builder.elements.credential.addEventListener('change', updateEndpoint);
  builder.addEventListener('submit', async event => {
    event.preventDefault();
    const key = scope;
    if (!current(key)) return;
    const fields = builder.elements;
    const lines = fields.mapping.value.split('\n').map(line => line.trim()).filter(Boolean);
    const mappings = lines.map(line => line.split('=').map(part => part.trim()));
    if (!mappings.length || mappings.some(parts => parts.length !== 2 || parts.some(part => !part))) {
      feedback('Use an output name and JSON path separated by = on each line.');
      return;
    }
    const connector = selected;
    event.submitter.disabled = true;
    feedback();
    try {
      const saved = await api(path(key, connector?.id), connector ? 'PATCH' : 'POST', {
        name: fields.name.value, credential: fields.credential.value, endpoint: endpoint(), inputKey: fields.inputKey.value,
        mapping: mappings.map(([field, path]) => ({ field, path })), revision: connector?.revision,
      });
      if (current(key)) replace(saved);
    } catch (problem) { if (current(key)) feedback(problem.message); }
    finally { event.submitter.disabled = false; }
  });

  authorize.addEventListener('click', async () => {
    const key = scope;
    const connector = selected;
    if (!current(key) || !connector) return;
    feedback();
    authorize.disabled = true;
    try {
      const saved = await api(path(key, connector.id, 'authorization'), 'POST', { authorized: !connector.authorizedAt, revision: connector.revision });
      if (current(key)) replace(saved);
    } catch (problem) { if (current(key)) feedback(problem.message); }
    finally { authorize.disabled = false; }
  });

  tester.addEventListener('submit', async event => {
    event.preventDefault();
    const key = scope;
    const connector = selected;
    if (!current(key) || !connector?.authorizedAt) return;
    feedback();
    result.textContent = 'Running lookup…';
    event.submitter.disabled = true;
    try {
      const data = await api(path(key, connector.id, 'test'), 'POST', { value: tester.elements.value.value, revision: connector.revision });
      if (!current(key) || selected !== connector) return;
      const fields = document.createElement('dl');
      for (const row of data.fields) {
        const field = document.createElement('dt');
        const value = document.createElement('dd');
        field.textContent = row.field;
        value.textContent = row.value === null ? 'Unavailable' : String(row.value);
        fields.append(field, value);
      }
      result.replaceChildren(fields);
    } catch (problem) {
      if (!current(key) || selected !== connector) return;
      result.replaceChildren();
      feedback(problem.message);
    } finally { event.submitter.disabled = false; }
  });

  dialog.addEventListener('close', () => { if (!dialog.open) { scope = catalog = selected = null; result.replaceChildren(); } });
  return { open, close() { if (dialog.open) dialog.close(); } };
}
