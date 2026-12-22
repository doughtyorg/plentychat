import { showSettingsEditor } from './workspace-settings.js';
import { homeCard, homeCards } from './messenger-home-cards.js';

// As in Intercom's Messenger there is no Chat tab: Home is always in the tab bar, and conversations open from it.
const spaces = { home:'Home', messages:'Messages', tickets:'Tickets', help:'Help', survey:'Surveys', checklist:'Tasks', news:'News' };
const defaultCards = ['chat', 'help'];

export function initMessengerHome({ api, workspace, notice }) {
  const dialog = document.querySelector('#messenger-home-dialog');
  const form = document.querySelector('#messenger-home-form');
  const audience = form.elements.audience;
  const title = form.elements.welcome;
  const enabled = form.elements.enabled;
  const add = form.elements.card;
  const addButton = document.querySelector('#messenger-home-add');
  const list = document.querySelector('#messenger-home-order');
  const spaceList = document.querySelector('#messenger-space-order');
  const landing = form.elements.landing;
  const preview = document.querySelector('#messenger-home-preview');
  const error = document.querySelector('#messenger-home-error');
  const save = form.querySelector('[type="submit"]');
  let settings;
  let generation = 0;
  const path = () => `/api/workspaces/${workspace().id}/messenger-home`;
  const selected = () => settings[audience.value];

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  function button(label, action, disabled = false, glyph = '') {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = glyph ? 'button icon-button ch-row-action' : 'button';
    if (glyph) {
      control.title = label;
      control.innerHTML = `<svg class="ch-icon" aria-hidden="true"><use href="#ch-icon-${glyph}"/></svg>`;
    } else control.textContent = label;
    control.addEventListener('click', action);
    control.disabled = disabled;
    return control;
  }

  function grip() {
    const handle = document.createElement('span');
    handle.className = 'ch-grip';
    handle.setAttribute('aria-hidden', 'true');
    handle.innerHTML = '<svg class="ch-icon"><use href="#ch-icon-grip"/></svg>';
    return handle;
  }

  function renderPreview() {
    const config = selected();
    const heading = document.createElement('h3');
    heading.textContent = config.enabled ? config.title : 'How can we help?';
    const cards = (config.enabled ? config.cards : defaultCards).map(id => {
      const card = homeCard(homeCards[id]);
      card.disabled = true;
      return card;
    });
    preview.replaceChildren(heading, ...cards);
  }

  function drawNavigation() {
    const layout = selected().layout || { spaces:Object.keys(spaces), landing:'home' };
    const ordered = [...layout.spaces, ...Object.keys(spaces).filter(id => !layout.spaces.includes(id))];
    landing.value = layout.landing;
    spaceList.replaceChildren(...ordered.map(id => {
      const index = layout.spaces.indexOf(id);
      const row = document.createElement('li');
      const label = document.createElement('label');
      const include = document.createElement('input');
      include.type = 'checkbox';
      include.className = 'ch-switch';
      include.setAttribute('role', 'switch');
      label.className = 'ch-switch-row';
      include.checked = index >= 0;
      include.disabled = id === 'home';
      label.append(include, ' ' + spaces[id]);
      include.addEventListener('change', () => {
        if (include.checked) layout.spaces.push(id);
        else layout.spaces.splice(index,1);
        selected().layout = layout;
        drawNavigation();
        spaceList.querySelector('[data-space="'+id+'"] input')?.focus();
      });
      const move = direction => {
        const next = index + direction;
        [layout.spaces[index],layout.spaces[next]] = [layout.spaces[next],layout.spaces[index]];
        selected().layout = layout;
        drawNavigation();
        spaceList.querySelector('[data-space="'+id+'"] button:not(:disabled)')?.focus();
      };
      row.dataset.space = id;
      const up = button('Move up', () => move(-1), index <= 0, 'up');
      const down = button('Move down', () => move(1), index < 0 || index === layout.spaces.length-1, 'down');
      up.setAttribute('aria-label','Move '+spaces[id]+' space up');
      down.setAttribute('aria-label','Move '+spaces[id]+' space down');
      row.append(grip(),label,up,down);
      return row;
    }));
  }

  function draw(focusId, focusAction) {
    const config = selected();
    enabled.checked = config.enabled;
    title.value = config.title;
    const options = Object.entries(homeCards).filter(([id]) => !config.cards.includes(id));
    const existingChoice = add.value;
    add.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
    if (options.some(([id]) => id === existingChoice)) add.value = existingChoice;
    addButton.disabled = add.disabled = !options.length;
    list.replaceChildren(...config.cards.map((id, index) => {
      const row = document.createElement('li');
      row.dataset.card = id;
      const label = document.createElement('span');
      label.textContent = homeCards[id];
      const move = step => {
        const to = index + step;
        [config.cards[index], config.cards[to]] = [config.cards[to], config.cards[index]];
        draw(id, 'move-' + step);
      };
      const up = button('Move up', () => move(-1), index === 0, 'up');
      up.dataset.action = 'move--1';
      up.setAttribute('aria-label', 'Move ' + label.textContent + ' up');
      const down = button('Move down', () => move(1), index === config.cards.length - 1, 'down');
      down.dataset.action = 'move-1';
      down.setAttribute('aria-label', 'Move ' + label.textContent + ' down');
      const remove = button('Remove', () => {
        config.cards.splice(index, 1);
        draw();
        if (!add.disabled) add.focus();
      }, false, 'trash');
      remove.classList.add('ch-row-remove');
      remove.setAttribute('aria-label', 'Remove ' + label.textContent);
      label.className = 'ch-row-label';
      row.append(grip(), label, up, down, remove);
      return row;
    }));
    renderPreview();
    drawNavigation();
    if (focusId) {
      const row = Array.from(list.children).find(element => element.dataset.card === focusId);
      const action = Array.from(row.children).find(element => element.dataset.action === focusAction);
      (action.disabled ? row.querySelector('button:not(:disabled)') : action)?.focus();
    }
  }

  async function open() {
    if (workspace()?.role !== 'owner' || dialog.open) return;
    const current = ++generation;
    showError();
    form.hidden = true;
    form.inert = false;
    showSettingsEditor(dialog);
    try {
      const data = await api(path());
      if (current !== generation || !dialog.open) return;
      settings = data;
      audience.value = 'visitor';
      draw();
      form.hidden = false;
      save.disabled = false;
      audience.focus();
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    }
  }

  audience.addEventListener('change', () => draw());
  enabled.addEventListener('change', () => {
    selected().enabled = enabled.checked;
    renderPreview();
  });
  title.addEventListener('input', () => {
    selected().title = title.value;
    renderPreview();
  });
  landing.addEventListener('change', () => {
    selected().layout = { spaces: selected().layout?.spaces || Object.keys(spaces), landing: landing.value };
    drawNavigation();
  });
  addButton.addEventListener('click', () => {
    selected().cards.push(add.value);
    draw();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const current = generation;
    const endpoint = path();
    save.disabled = true;
    form.inert = true;
    showError();
    try {
      const actual = await api(endpoint, 'PATCH', settings);
      if (current !== generation || !dialog.open) return;
      settings = actual;
      draw();
      notice('Messenger Home saved.');
    } catch (failure) {
      if (current === generation && dialog.open) showError(failure.message);
    } finally {
      if (current === generation) {
        save.disabled = false;
        form.inert = false;
        if (dialog.open) save.focus();
      }
    }
  });
  return { open, close: () => { if (dialog.open) dialog.close(); } };
}
