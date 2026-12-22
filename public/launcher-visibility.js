const $ = selector => document.querySelector(selector);
const matchOptions = [['exact', 'Is exactly'], ['prefix', 'Starts with path']];

export function initLauncherVisibility({ api, currentWorkspace }) {
  const section = $('#launcher-visibility-settings');
  const form = $('#launcher-visibility-form');
  const rows = $('#launcher-display-conditions');
  const save = form.querySelector('[type=submit]');
  const add = $('#new-launcher-condition');
  const result = $('#launcher-visibility-status');
  const error = $('#launcher-visibility-error');
  const dialog = $('#setup-dialog');
  let fields = [];

  const endpoint = workspace => '/api/workspaces/' + workspace.id + '/widget-launcher';
  const option = ([key, label], value) => new Option(label, key, false, key === value);

  function showError(text = '') {
    error.textContent = text;
    error.hidden = !text;
  }

  function control(label, element) {
    const wrapper = document.createElement('label');
    element.setAttribute('aria-label', label);
    wrapper.append(label, element);
    return wrapper;
  }

  function conditionRow(condition = { field: 'page', operator: 'exact', value: '' }) {
    const row = document.createElement('fieldset');
    row.className = 'ch-condition-row';
    const legend = document.createElement('legend');
    legend.textContent = 'Display condition';
    const field = document.createElement('select');
    field.name = 'field';
    field.required = true;
    const alternatives = fields.map(item => [item.key, item.label]);
    if (!fields.some(item => item.key === condition.field)) alternatives.unshift(['', 'Choose a current field']);
    field.append(...alternatives.map(item => option(item, condition.field)));
    const operator = document.createElement('select');
    operator.name = 'operator';
    const valueSlot = document.createElement('div');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'button icon-button ch-row-remove';
    remove.setAttribute('aria-label', 'Remove condition');
    remove.title = 'Remove condition';
    remove.innerHTML = '<svg class="ch-icon" aria-hidden="true"><use href="#ch-icon-trash"/></svg>';

    function renderValue(operatorValue, value) {
      const definition = fields.find(item => item.key === field.value);
      operator.replaceChildren(...matchOptions.slice(0, field.value === 'page' ? 2 : 1).map(item => option(item, operatorValue)));
      const choices = definition?.type === 'boolean' ? [['true', 'Yes'], ['false', 'No']] : definition?.type === 'select' ?
        definition.options.map(choice => [choice, choice]) : null;
      const input = document.createElement(choices ? 'select' : 'input');
      input.name = 'comparison';
      input.required = true;
      if (choices) input.append(...[['', 'Choose a value'], ...choices].map(item => option(item, value)));
      else {
        input.type = ['date', 'number'].includes(definition?.type) ? definition.type : 'text';
        if (input.type === 'number') input.step = 'any';
        input.maxLength = 1000;
        input.value = value;
        if (field.value === 'page') input.placeholder = '/pricing';
      }
      valueSlot.replaceChildren(control('Value', input));
    }
    field.addEventListener('change', () => renderValue('exact', ''));
    remove.addEventListener('click', () => {
      row.remove();
      add.disabled = false;
      add.focus();
    });
    row.append(legend, control('Field', field), control('Operator', operator), valueSlot, remove);
    renderValue(condition.operator, condition.value);
    return row;
  }

  function render(data) {
    fields = data.fields;
    form.elements.visitors.checked = data.visitors;
    form.elements.users.checked = data.users;
    form.elements.match.value = data.match;
    rows.replaceChildren(...data.conditions.map(conditionRow));
    add.disabled = data.conditions.length >= 12;
  }

  add.addEventListener('click', () => {
    const row = conditionRow();
    rows.append(row);
    add.disabled = rows.children.length >= 12;
    row.querySelector('select').focus();
  });

  async function load(workspace) {
    section.hidden = workspace.role !== 'owner';
    if (section.hidden) return;
    form.hidden = true;
    result.textContent = '';
    showError();
    try {
      const data = await api(endpoint(workspace));
      if (workspace !== currentWorkspace() || !dialog.open) return;
      render(data);
      form.hidden = false;
    } catch (failure) {
      if (workspace === currentWorkspace() && dialog.open) showError(failure.message);
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const workspace = currentWorkspace();
    if (!workspace || save.disabled) return;
    const { visitors, users, match } = form.elements;
    const conditions = [...rows.children].map(row => ({
      field: row.querySelector('[name=field]').value, operator: row.querySelector('[name=operator]').value,
      value: row.querySelector('[name=comparison]').value,
    }));
    save.disabled = true;
    showError();
    result.textContent = '';
    try {
      await api(endpoint(workspace), 'PATCH', { visitors: visitors.checked, users: users.checked, match: match.value, conditions });
      if (workspace === currentWorkspace() && dialog.open) result.textContent = 'Launcher visibility saved.';
    } catch (failure) {
      if (workspace === currentWorkspace() && dialog.open) showError(failure.message);
    } finally {
      save.disabled = false;
    }
  });

  return { load };
}
