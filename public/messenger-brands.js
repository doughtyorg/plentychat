import { brandActionText, setChatPalette } from './chat-brand.js';

const modes = ['light', 'dark'];
const colors = ['action', 'surface', 'background', 'text'];

function encodeLogo(file) {
  return new Promise((resolve, reject) => {
    if (file.size > 300_000) {
      reject(new Error('Choose a logo up to 300 KB.'));
      return;
    }
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve({ type: file.type, encoded: reader.result.split(',')[1] }));
    reader.addEventListener('error', () => reject(new Error('The logo could not be read.')));
    reader.readAsDataURL(file);
  });
}

export function initMessengerBrands({ api, workspace, notice, onWorkspaceLogo }) {
  const page = document.querySelector('#messenger-brands-page');
  const form = document.querySelector('#messenger-brand-form');
  const fields = form.elements;
  const picker = document.querySelector('#messenger-brand-list');
  const error = document.querySelector('#messenger-brand-error');
  const status = document.querySelector('#messenger-brand-status');
  const removeLogo = document.querySelector('#brand-remove-logo');
  const saveButton = page.querySelector('[type="submit"]');
  const preview = document.querySelector('#messenger-brand-preview');
  const frame = document.querySelector('#brand-preview-frame');
  const previewTheme = document.querySelector('#brand-preview-theme');
  const previewOrigin = document.querySelector('#brand-preview-origin');
  const branding = document.querySelector('#messenger-powered-by');
  const hidePowered = document.querySelector('#brand-hide-powered');
  const poweredNote = document.querySelector('#brand-powered-note');
  const upgradeTip = document.querySelector('#brand-powered-tip');
  const systemTheme = matchMedia('(prefers-color-scheme: dark)');
  const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  let catalog;
  let draftLogo;
  let generation = 0;
  let poweredBy = null;
  let savingBranding = false;
  const path = workspaceId => `/api/workspaces/${workspaceId}/messenger-brands`;
  const brandingPath = workspaceId => `/api/workspaces/${workspaceId}/messenger-branding`;

  function showError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  const selectedBrand = () => catalog?.brands.find(item => String(item.id) === picker.value);
  const paletteFor = mode => Object.fromEntries(colors.map(color => [color, fields[`${mode}-${color}`].value]));
  const previewDocument = () => frame.contentDocument?.getElementById('preview-chat') && frame.contentDocument;

  function previewSpace(document, space) {
    document.getElementById('preview-chat').dataset.space = space;
    for (const button of document.querySelectorAll('.chat-spaces [data-preview-space]')) {
      const selected = button.dataset.previewSpace === space;
      button.setAttribute('aria-pressed', selected);
      document.getElementById(`preview-${button.dataset.previewSpace}-space`).hidden = !selected;
    }
  }

  function previewOpen(document, open) {
    document.getElementById('preview-chat').hidden = !open;
    const launcher = document.getElementById('preview-launcher');
    launcher.setAttribute('aria-expanded', open);
    launcher.setAttribute('aria-label', open ? 'Close chat' : 'Chat with us');
  }

  function renderPreview() {
    if (page.hidden || form.hidden) return;
    for (const swatch of form.querySelectorAll('input[type="color"]')) {
      const hex = swatch.nextElementSibling;
      if (hex?.matches('output')) hex.textContent = swatch.value.toUpperCase();
    }
    previewOrigin.textContent = fields.origin.value.trim() || fields.origin.placeholder;
    const doc = previewDocument();
    if (!doc) return;
    const theme = previewTheme.value === 'auto' ? fields.theme.value : previewTheme.value;
    const mode = theme === 'system' ? systemTheme.matches ? 'dark' : 'light' : theme;
    const palette = paletteFor(mode);
    setChatPalette(doc.documentElement, mode, { ...palette, actionText: brandActionText(palette.action) });
    doc.getElementById('preview-title').textContent = fields.name.value.trim() || workspace().name;
    doc.getElementById('preview-help-title').textContent = fields.helpCenter.value ? fields.helpCenter.selectedOptions[0].textContent : 'Help';
    doc.body.dataset.launcherSide = fields.side.value;
    doc.getElementById('preview-chat').toggleAttribute('data-powered-by', !(poweredBy?.canHide && hidePowered.checked));
    for (const [name, variable] of [['horizontal', 'side'], ['vertical', 'bottom']]) {
      const offset = fields[name].valueAsNumber;
      doc.body.style.setProperty(`--launcher-${variable}-offset`, `${Number.isFinite(offset) ? Math.min(120, Math.max(0, offset)) : 16}px`);
    }
    const brand = selectedBrand();
    const savedLogo = brand?.hasLogo && !fields.removeLogo.checked
      ? `/api/widget/brand-logo?workspace=${encodeURIComponent(workspace().slug)}&id=${brand.id}&revision=${brand.revision}` : '';
    const logo = draftLogo || savedLogo;
    const mark = doc.querySelector('.chat-header .brand-mark');
    let image = mark.querySelector('img');
    if (logo && !image) {
      image = doc.createElement('img');
      image.alt = '';
      mark.append(image);
    }
    if (!logo) image?.remove();
    else if (image.getAttribute('src') !== logo) image.src = logo;
  }

  // Free workspaces see the switch locked (still focusable, so its upgrade tooltip can be read).
  function showBranding() {
    const locked = !poweredBy.canHide;
    hidePowered.checked = !locked && poweredBy.hidePoweredBy;
    if (locked) {
      hidePowered.setAttribute('aria-disabled', 'true');
      hidePowered.setAttribute('aria-describedby', upgradeTip.id);
    } else {
      hidePowered.removeAttribute('aria-disabled');
      hidePowered.removeAttribute('aria-describedby');
    }
    poweredNote.textContent = locked ? 'Available on Pro' : '';
    poweredNote.hidden = !locked;
    upgradeTip.hidden = !locked;
    branding.hidden = false;
    renderPreview();
  }

  function clearDraftLogo() {
    if (draftLogo) URL.revokeObjectURL(draftLogo);
    draftLogo = null;
  }

  frame.addEventListener('load', () => {
    const doc = previewDocument();
    if (!doc) return;
    const launcher = doc.getElementById('preview-launcher');
    launcher.addEventListener('click', () => previewOpen(doc, launcher.getAttribute('aria-expanded') !== 'true'));
    doc.getElementById('preview-close').addEventListener('click', () => {
      previewOpen(doc, false);
      launcher.focus();
    });
    doc.addEventListener('click', event => {
      const button = event.target.closest('[data-preview-space]');
      if (button) previewSpace(doc, button.dataset.previewSpace);
    });
    renderPreview();
  });

  function showBrand() {
    const brand = selectedBrand();
    const config = brand || catalog.defaults;
    clearDraftLogo();
    form.reset();
    fields.logo.setCustomValidity('');
    for (const field of ['name', 'origin', 'theme', 'side', 'horizontal', 'vertical']) fields[field].value = config[field] ?? '';
    fields.helpCenter.replaceChildren(new Option('Use the existing Help Center setting', ''),
      ...catalog.helpCenters.map(center => new Option(center.name, center.slug)));
    fields.helpCenter.value = catalog.helpCenters.some(center => center.slug === config.helpCenter) ? config.helpCenter : '';
    for (const mode of modes) {
      for (const color of colors) fields[`${mode}-${color}`].value = config.palettes[mode][color];
    }
    removeLogo.hidden = !brand?.hasLogo;
    showError();
    status.textContent = '';
    form.hidden = false;
    preview.hidden = false;
    previewTheme.value = 'auto';
    const doc = previewDocument();
    if (doc) {
      previewOpen(doc, true);
      previewSpace(doc, 'home');
      doc.querySelector('.chat-help-search input').value = '';
    }
    renderPreview();
  }

  function showList(selected) {
    picker.replaceChildren(new Option('New brand', ''),
      ...catalog.brands.map(brand => new Option(`${brand.name} · ${brand.origin || 'Workspace default'}`, brand.id)));
    picker.value = selected ?? '';
    picker.disabled = false;
    saveButton.disabled = false;
    showBrand();
  }

  async function open() {
    if (workspace()?.role !== 'owner' || !page.hidden) return;
    const current = ++generation;
    page.hidden = false;
    picker.replaceChildren(new Option('Loading brands…', ''));
    picker.disabled = true;
    form.hidden = preview.hidden = true;
    saveButton.disabled = true;
    showError();
    status.textContent = 'Loading brands…';
    try {
      const [data, plan] = await Promise.all([api(path(workspace().id)), api(brandingPath(workspace().id))]);
      if (current !== generation) return;
      catalog = data;
      poweredBy = plan;
      if (!frame.hasAttribute('src')) frame.src = '/messenger-brand-preview.html';
      showList(catalog.brands[0]?.id);
      showBranding();
    } catch (failure) {
      if (current === generation) {
        status.textContent = '';
        showError(failure.message);
      }
    }
  }

  picker.addEventListener('change', showBrand);
  hidePowered.addEventListener('click', event => {
    // Locked on the free plan, and ignored while a change saves (not disabled, so keyboard focus stays put).
    if (savingBranding || hidePowered.getAttribute('aria-disabled') === 'true') event.preventDefault();
  });
  hidePowered.addEventListener('change', async () => {
    if (!poweredBy?.canHide) return;
    const workspaceId = workspace().id;
    const current = generation;
    const hide = hidePowered.checked;
    savingBranding = true;
    hidePowered.setAttribute('aria-busy', 'true');
    showError();
    renderPreview();
    try {
      const saved = await api(brandingPath(workspaceId), 'PATCH', { hidePoweredBy: hide });
      if (current !== generation) return;
      poweredBy = saved;
      notice(hide ? '“Powered by PlentyChat” is hidden in Messenger.' : '“Powered by PlentyChat” shows in Messenger.');
    } catch (failure) {
      if (current !== generation) return;
      showError(failure.message);
      const fresh = await api(brandingPath(workspaceId)).catch(() => poweredBy);
      if (current === generation) poweredBy = fresh;
    } finally {
      if (current === generation) {
        savingBranding = false;
        hidePowered.removeAttribute('aria-busy');
        showBranding();
      }
    }
  });
  previewTheme.addEventListener('change', renderPreview);
  systemTheme.addEventListener('change', renderPreview);
  page.querySelector('.brand-preview-link').addEventListener('click', event => {
    event.preventDefault();
    if (!preview.hidden) preview.focus();
  });
  page.querySelector('.brand-editor-link').addEventListener('click', event => {
    event.preventDefault();
    picker.focus();
  });
  form.addEventListener('input', event => {
    const field = event.target;
    if (field === fields.logo) {
      clearDraftLogo();
      const file = fields.logo.files[0];
      fields.logo.setCustomValidity(file && (file.size > 300_000 || !imageTypes.has(file.type)) ?
        'Choose a PNG, JPG, GIF, or WebP logo up to 300 KB.' : '');
      if (file && fields.logo.validity.valid) draftLogo = URL.createObjectURL(file);
      if (!fields.logo.validity.valid) fields.logo.reportValidity();
    }
    const doc = previewDocument();
    if (doc && field === fields.helpCenter) previewSpace(doc, 'help');
    status.textContent = 'Unsaved changes';
    renderPreview();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saveButton.disabled || !catalog) return;
    const id = picker.value;
    const workspaceId = workspace().id;
    const endpoint = path(workspaceId);
    const current = generation;
    const payload = {
      name: fields.name.value,
      origin: fields.origin.value.trim(),
      theme: fields.theme.value,
      helpCenter: fields.helpCenter.value,
      side: fields.side.value,
      horizontal: fields.horizontal.valueAsNumber,
      vertical: fields.vertical.valueAsNumber,
      palettes: Object.fromEntries(modes.map(mode => [mode, paletteFor(mode)])),
      revision: selectedBrand()?.revision,
    };
    const file = fields.logo.files[0];
    picker.disabled = true;
    saveButton.disabled = true;
    form.inert = true;
    showError();
    try {
      if (file) payload.logo = await encodeLogo(file);
      else if (fields.removeLogo.checked) payload.logo = null;
      if (current !== generation) return;
      const { workspaceLogoUrl, ...brand } = await api(endpoint + (id ? '/' + id : ''), id ? 'PATCH' : 'POST', payload);
      onWorkspaceLogo(workspaceId, workspaceLogoUrl);
      if (current !== generation) return;
      catalog.brands = [...catalog.brands.filter(item => item.id !== brand.id), brand]
        .sort((first, second) => first.name.localeCompare(second.name));
      showList(brand.id);
      notice('Messenger brand saved.');
    } catch (failure) {
      if (current === generation) showError(failure.message);
    } finally {
      if (current === generation) {
        picker.disabled = false;
        saveButton.disabled = false;
        form.inert = false;
      }
    }
  });
  return { open, close() {
    generation++;
    page.hidden = true;
    form.inert = false;
    catalog = null;
    poweredBy = null;
    savingBranding = false;
    hidePowered.removeAttribute('aria-busy');
    branding.hidden = true;
    clearDraftLogo();
  } };
}

