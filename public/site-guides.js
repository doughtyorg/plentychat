import { chooseGuideSelector, createGuideLayers, findGuideTarget, guideButton, guideNode } from './site-guide-overlay.js';

const publicKey = /^[\w-]{22}$/;
const previewKey = /^[\w-]{43}$/;
const identityOf = guide => guide.id + ':' + guide.version + ':' + guide.index;

export function installWebsiteGuides({ service, workspace, credentials, persistVisitor }) {
  const endpoint = new URL('/api/widget/site-guides', service);
  if (workspace !== undefined) endpoint.searchParams.set('workspace', workspace);
  const prefix = 'bettercom-guide:' + service + ':' + (workspace || '');
  const get = key => {
    try { return JSON.parse(sessionStorage.getItem(prefix + ':' + key)); } catch { return null; }
  };
  const set = (key, value) => {
    try {
      if (value === null) sessionStorage.removeItem(prefix + ':' + key);
      else sessionStorage.setItem(prefix + ':' + key, JSON.stringify(value));
    } catch { /* The current page can still show guidance without storage. */ }
  };
  let preview = get('preview');
  let share = get('share');
  let pending = get('advance');
  let lastContext;
  let lastAuthorization;
  let generation = 0;
  let layer;
  let pointer;
  let pointerHighlight;
  let pointerTarget;
  let pointerEvents;
  let currentTour;
  let picker;
  let dismissed = new Set();
  const tooltips = new Map();
  const layers = () => layer ??= createGuideLayers();

  function readLink() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const directPreview = fragment.get('bc-guide-preview');
    const directShare = fragment.get('bc-guide');
    if (previewKey.test(directPreview || '')) setPreview({ key: directPreview, index: 0 });
    else if (publicKey.test(directShare || '')) {
      share = { key: directShare, path: location.pathname };
      set('share', share);
    } else return;
    history.replaceState(history.state, '', location.pathname + location.search);
  }

  async function request(data, keepalive = false) {
    const { authorization, visitor } = credentials();
    try {
      const response = await fetch(endpoint, {
        method: 'POST', credentials: 'omit', keepalive,
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: 'Bearer ' + authorization }) },
        body: JSON.stringify({ visitor_token: visitor, ...data }),
      });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  }

  const liveAction = (guide, action, extra = {}) => ({
    action, id: guide.id, version: guide.version, index: guide.index, path: guide.step.page, scope: guide.scope,
    share: share?.key, ...extra,
  });

  function retireShare(result) {
    if (result && share) { share = null; set('share', null); }
  }

  function disposePointer() {
    pointerEvents?.abort();
    layer?.remove(pointer);
    layer?.remove(pointerHighlight);
    pointer = pointerHighlight = pointerTarget = null;
    currentTour = null;
  }

  function disposeTooltip(record) {
    layer?.remove(record.marker);
    layer?.remove(record.panel);
    tooltips.delete(record.key);
  }

  function setPreview(next) {
    preview = next;
    set('preview', next);
  }

  function card(title, body, kicker, close) {
    const panel = guideNode('section', undefined, 'guide-card');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', title);
    panel.toggleAttribute('data-preview', Boolean(preview));
    if (kicker) panel.append(guideNode('p', kicker, 'guide-step'));
    const heading = guideNode('h2', title);
    heading.tabIndex = -1;
    panel.append(heading);
    const dismiss = guideButton('×', close, 'guide-close');
    dismiss.setAttribute('aria-label', 'Close guide');
    panel.append(dismiss);
    if (body) panel.append(guideNode('p', body));
    const actions = guideNode('div', undefined, 'guide-actions');
    const status = guideNode('p', undefined, 'guide-status');
    status.setAttribute('role', 'status');
    panel.append(actions, status);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
    });
    return { panel, heading, actions, status };
  }

  function addLink(actions, guide, viewed) {
    if (!guide.step.link) return;
    const link = guideNode('a', guide.step.linkLabel, 'guide-link');
    link.href = guide.step.link;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    if (!preview) link.addEventListener('click', () => { void viewed.then(() => request(liveAction(guide, 'click'), true)); });
    actions.append(link);
  }

  function closeTour(guide) {
    const focused = pointerTarget?.isConnected ? pointerTarget : null;
    dismissed.add(identityOf(guide));
    disposePointer();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    if (preview) { setPreview(null); return; }
    void request(liveAction(guide, 'dismiss'), true).then(retireShare);
  }

  function checkpoint(guide) {
    const { authorization } = credentials();
    const entry = { input: liveAction(guide, 'advance'), needsIdentity: Boolean(authorization), at: Date.now() };
    pending = entry;
    set('advance', entry);
    return entry;
  }

  async function advance(guide, fromTarget) {
    if (preview) {
      disposePointer();
      if (guide.index + 1 >= guide.total) { setPreview(null); return; }
      setPreview({ ...preview, index: guide.index + 1 });
      if (!fromTarget && guide.nextPage !== location.pathname) location.assign(guide.nextPage);
      else if (guide.nextPage === location.pathname) void refresh(true);
      return;
    }
    const current = generation;
    const entry = checkpoint(guide);
    const result = await request(entry.input, true);
    if (result && pending === entry) {
      pending = null;
      set('advance', null);
      retireShare(result);
    }
    if (current !== generation) return;
    if (result) {
      disposePointer();
      if (!fromTarget && guide.nextPage && guide.nextPage !== location.pathname) location.assign(guide.nextPage);
      else void refresh(true);
    } else if (pointer) {
      pointer.querySelector('[role=status]').textContent = 'Could not continue yet. Try again.';
    }
  }

  function viewTour(guide, target) {
    const index = guide.index + 1;
    currentTour = identityOf(guide);
    pointerEvents = new AbortController();
    const hint = [preview ? 'Preview' : 'Product tour', `Step ${index} of ${guide.total}`].join(' · ');
    const { panel, heading, actions, status } = card(guide.step.title, guide.step.body, hint, () => closeTour(guide));
    pointer = panel;
    if (target) {
      pointerTarget = target;
      const rect = target.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > innerHeight) target.scrollIntoView({ block: 'nearest' });
      pointerHighlight = guideNode('div', undefined, 'guide-highlight');
      layers().add(pointerHighlight, target, guide.step.placement, true);
    } else panel.setAttribute('data-message', '');
    const isTarget = guide.step.advance === 'target';
    const afterVideo = guide.step.advance === 'ended';
    const next = guideButton(index === guide.total ? 'Finish' : 'Next', () => { void advance(guide, false); });
    if (isTarget) status.textContent = 'Select the highlighted control to continue.';
    else if (afterVideo) status.textContent = 'Play the video to continue.';
    else {
      next.disabled = !preview;
      actions.append(next);
    }
    layers().add(panel, target, guide.step.placement);
    if (!isTarget) heading.focus({ preventScroll: true });
    const viewed = preview ? Promise.resolve(true) : request(liveAction(guide, 'view'), true);
    addLink(actions, guide, viewed);
    if (guide.step.type === 'video') {
      const media = guideNode('video', undefined, 'guide-video');
      media.src = guide.step.video;
      media.controls = true;
      media.playsInline = true;
      media.preload = 'metadata';
      media.setAttribute('aria-label', guide.step.title);
      const track = guideNode('track');
      track.src = guide.step.captions;
      track.kind = 'captions';
      track.srclang = guide.step.captionLanguage;
      track.label = 'Captions (' + guide.step.captionLanguage + ')';
      track.default = true;
      media.append(track);
      panel.insertBefore(media, actions);
      media.addEventListener('error', () => { status.textContent = 'This video could not be played.'; });
      track.addEventListener('error', () => { status.textContent = 'Captions could not be loaded.'; });
      if (afterVideo) media.addEventListener('ended', () => {
        if (currentTour === identityOf(guide)) void viewed.then(() => advance(guide, false));
      }, { signal: pointerEvents.signal });
      layers().repaint();
    }
    viewed.then(result => {
      retireShare(result);
      if (currentTour === identityOf(guide) && result) next.disabled = false;
    });
    if (isTarget) document.addEventListener('click', event => {
      if (!(event.target instanceof Node) || !target.contains(event.target) || event.defaultPrevented
          || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!preview) checkpoint(guide);
      if (preview) { void advance(guide, true); return; }
      void viewed.then(() => advance(guide, true));
    }, { capture: true, signal: pointerEvents.signal, once: false });
  }

  function showMissing(guide, reason) {
    currentTour = identityOf(guide);
    if (!preview) void request(liveAction(guide, 'missing', { reason })).then(retireShare);
    const { panel, actions, heading } = card(guide.step.title, 'The highlighted control isn’t available on this page.',
      preview ? 'Preview' : `Step ${guide.index + 1} of ${guide.total}`, () => closeTour(guide));
    actions.append(guideButton('Retry', () => { disposePointer(); void refresh(true); }));
    pointer = panel;
    layers().add(panel);
    heading.focus({ preventScroll: true });
  }

  async function locate(guide, current) {
    if (guide.step.type === 'message') return { target: null, reason: null };
    let result = findGuideTarget(guide.step.selector);
    for (let attempt = 0; current === generation && result.reason && result.reason !== 'selector-invalid' && attempt < 12; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 150));
      result = findGuideTarget(guide.step.selector);
    }
    return result;
  }

  async function showTour(guide, current) {
    if (!guide) { if (currentTour) disposePointer(); return; }
    if (currentTour === identityOf(guide) || dismissed.has(identityOf(guide))) return;
    if (!preview) persistVisitor();
    disposePointer();
    const { target, reason } = await locate(guide, current);
    if (current !== generation) return;
    if (reason) showMissing(guide, reason);
    else viewTour(guide, target);
  }

  async function showTooltips(guides, current) {
    const keys = new Set(guides.map(identityOf));
    for (const record of tooltips.values()) if (!keys.has(record.key) || !record.target.isConnected) disposeTooltip(record);
    for (const guide of guides) {
      const key = identityOf(guide);
      if (tooltips.has(key)) continue;
      const { target, reason } = await locate(guide, current);
      if (current !== generation) return;
      if (reason) {
        if (!preview) void request(liveAction(guide, 'missing', { reason }));
        continue;
      }
      const record = { key, target, panel: null, marker: null };
      const close = () => { layers().remove(record.panel); record.panel = null; record.marker.setAttribute('aria-expanded', 'false'); record.marker.focus(); };
      record.marker = guideButton('?', () => {
        if (record.panel) { close(); return; }
        const { panel, heading, actions } = card(guide.step.title, guide.step.body, undefined, close);
        record.panel = panel;
        record.marker.setAttribute('aria-expanded', 'true');
        if (!preview) persistVisitor();
        const viewed = preview ? Promise.resolve(true) : request(liveAction(guide, 'view'), true);
        addLink(actions, guide, viewed);
        layers().add(panel, target, guide.step.placement);
        heading.focus({ preventScroll: true });
      }, 'guide-marker');
      record.marker.setAttribute('aria-label', guide.step.title);
      record.marker.setAttribute('aria-expanded', 'false');
      tooltips.set(key, record);
      layers().add(record.marker, target, guide.step.placement);
    }
  }

  function showPicker() {
    if (picker) return;
    const controller = new AbortController();
    const highlight = guideNode('div', undefined, 'guide-highlight');
    let priorTarget;
    function close() {
      controller.abort();
      layers().remove(panel);
      layers().remove(highlight);
      setPreview(null);
      picker = null;
    }
    function selectable(node) {
      return node instanceof Element && node !== layers().host && node !== document.body
        ? node.closest('button,a,input,select,textarea,[role=button],[data-bettercom-tour]') || node : null;
    }
    const { panel, status } = card('Select an element', 'Choose a control on this page. The selected CSS selector will appear in PlentyChat.',
      'Website picker', close);
    picker = panel;
    layers().add(panel);
    document.addEventListener('pointermove', event => {
      const target = selectable(event.target);
      if (priorTarget === target) return;
      priorTarget = target;
      layers().remove(highlight);
      if (target) layers().add(highlight, target, 'bottom', true);
    }, { signal: controller.signal });
    document.addEventListener('click', event => {
      const target = selectable(event.target);
      if (!target) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const selector = chooseGuideSelector(target);
      void request({ preview: preview.key, action: 'select', path: location.pathname, selector }).then(result => {
        if (!result) { status.textContent = 'Could not save this target. Try a different control.'; return; }
        controller.abort();
        layers().remove(highlight);
        status.textContent = 'Target selected. You can return to PlentyChat.';
        setPreview(null);
      });
    }, { capture: true, signal: controller.signal });
  }

  function sample(guide, index) {
    const step = guide.steps[index];
    if (!step || step.page !== location.pathname) return null;
    return { id: 0, version: 0, index, step, total: guide.steps.length, nextPage: guide.steps[index + 1]?.page ?? null };
  }

  async function replay() {
    const entry = pending;
    if (!entry || (entry.needsIdentity && !credentials().authorization)) return;
    if (Date.now() - entry.at > 40_000) { pending = null; set('advance', null); return; }
    await request({ ...entry.input, action: 'view' }, true);
    if (await request(entry.input, true)) {
      if (entry === pending) { pending = null; set('advance', null); }
    }
  }

  async function refresh(force = false) {
    if (!document.body || document.hidden) return;
    readLink();
    const { authorization } = credentials();
    const path = location.pathname;
    const context = JSON.stringify([path, authorization, preview?.key, preview?.index, share?.key]);
    if (!force && lastContext === context) return;
    if (!preview && authorization !== lastAuthorization) {
      lastAuthorization = authorization;
      dismissed = new Set();
      disposePointer();
      for (const record of tooltips.values()) disposeTooltip(record);
    }
    lastContext = context;
    const current = ++generation;
    if (preview) {
      const result = await request({ preview: preview.key, action: 'load', path });
      if (current !== generation) return;
      if (!result) {
        setPreview(null);
        return;
      }
      if (result.mode === 'pick') { showPicker(); return; }
      const card = sample(result.guide, preview.index || 0);
      if (result.guide.kind === 'tooltip') void showTooltips(card ? [card] : [], current);
      else void showTour(card, current);
      return;
    }
    if (pending && pending.input.path !== path) await replay();
    const result = await request({ action: 'load', path, share: share?.path === path ? share.key : undefined });
    if (current !== generation || !result) return;
    void showTour(result.tour, current);
    void showTooltips(result.tooltips, current);
  }

  function open(key) {
    if (!publicKey.test(key || '')) return;
    share = { key, path: location.pathname };
    set('share', share);
    void refresh(true);
  }

  function initialize() {
    void refresh();
    window.addEventListener('popstate', () => refresh());
    window.addEventListener('hashchange', () => refresh());
    window.navigation?.addEventListener('navigatesuccess', () => refresh());
    document.addEventListener('visibilitychange', () => refresh());
    let polls = 0;
    setInterval(() => {
      polls++;
      if (pointerTarget && !pointerTarget.isConnected) { disposePointer(); void refresh(true); }
      else void refresh(polls % 30 === 0 && !picker);
    }, 800);
  }
  if (document.body) initialize();
  else document.addEventListener('DOMContentLoaded', initialize, { once: true });
  return { open, refresh: () => refresh() };
}
