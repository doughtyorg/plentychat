export function initInboxLayout(grid) {
  const handles = [...grid.querySelectorAll('[data-resize-pane]')];
  const panes = Object.fromEntries(handles.map(handle => [handle.dataset.resizePane, document.getElementById(handle.getAttribute('aria-controls'))]));
  const thread = grid.querySelector('#inbox-thread');
  let userId;
  let preferences = {};
  let drag;

  function applyPreferences() {
    for (const key of Object.keys(panes)) {
      const property = `--preferred-${key}-width`;
      if (preferences[key] === undefined) grid.style.removeProperty(property);
      else grid.style.setProperty(property, `${preferences[key]}px`);
    }
  }

  function persist() {
    if (userId == null) return;
    try {
      const key = `dripshipper-inbox-widths:${userId}`;
      if (Object.keys(preferences).length) localStorage.setItem(key, JSON.stringify(preferences));
      else localStorage.removeItem(key);
    } catch { /* Resizing still works if browser storage is disabled. */ }
  }

  function rangeFor(handle) {
    if (!handle.getClientRects().length) return null;
    const pane = handle.dataset.resizePane;
    const settings = getComputedStyle(grid);
    const limit = (type, key) => parseFloat(settings.getPropertyValue(`--${type}-${key}-width`));
    const width = panes[pane].getBoundingClientRect().width;
    const total = width + thread.getBoundingClientRect().width;
    const min = limit('min', pane);
    const max = Math.max(min, Math.floor(Math.min(limit('max', pane), total - limit('min', 'thread'))));
    return { pane, width, direction: pane === 'details' ? -1 : 1, min, max };
  }

  function syncValues() {
    for (const handle of handles) {
      const range = rangeFor(handle);
      if (!range) continue;
      const width = Math.round(range.width);
      handle.setAttribute('aria-valuemin', range.min);
      handle.setAttribute('aria-valuemax', range.max);
      handle.setAttribute('aria-valuenow', Math.min(range.max, Math.max(range.min, width)));
      handle.setAttribute('aria-valuetext', `${width} pixels`);
    }
  }

  function resize(range, requested) {
    const next = Math.min(range.max, Math.max(range.min, Math.round(requested)));
    if (next === Math.round(range.width) && preferences[range.pane] === undefined) return;
    preferences[range.pane] = next;
    applyPreferences();
  }

  function finishDrag(save) {
    if (!drag) return;
    const { handle, pointer, before } = drag;
    drag = null;
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
    handle.removeAttribute('data-dragging');
    grid.removeAttribute('data-resizing');
    if (save) persist();
    else {
      preferences = before;
      applyPreferences();
    }
  }

  for (const handle of handles) {
    handle.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || drag) return;
      const range = rangeFor(handle);
      if (!range) return;
      event.preventDefault();
      handle.focus({ preventScroll: true });
      handle.setPointerCapture(event.pointerId);
      drag = { handle, range, pointer: event.pointerId, start: event.clientX, before: { ...preferences } };
      handle.setAttribute('data-dragging', '');
      grid.setAttribute('data-resizing', '');
    });
    handle.addEventListener('pointermove', event => {
      if (drag?.pointer !== event.pointerId) return;
      const { range, start } = drag;
      resize(range, range.width + (event.clientX - start) * range.direction);
    });
    handle.addEventListener('pointerup', event => {
      if (drag?.pointer === event.pointerId) finishDrag(true);
    });
    handle.addEventListener('lostpointercapture', () => {
      if (drag?.handle === handle) finishDrag(true);
    });
    handle.addEventListener('pointercancel', () => {
      if (drag?.handle === handle) finishDrag(false);
    });
    handle.addEventListener('dblclick', () => {
      delete preferences[handle.dataset.resizePane];
      applyPreferences();
      persist();
    });
    handle.addEventListener('keydown', event => {
      if (event.key === 'Escape' && drag) {
        event.stopPropagation();
        finishDrag(false);
        return;
      }
      if (drag || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const range = rangeFor(handle);
      if (!range) return;
      event.preventDefault();
      const step = event.shiftKey ? 48 : 16;
      let width;
      if (event.key === 'Home') width = range.min;
      else if (event.key === 'End') width = range.max;
      else width = range.width + (event.key === 'ArrowLeft' ? -step : step) * range.direction;
      resize(range, width);
      persist();
    });
  }

  const observer = new ResizeObserver(syncValues);
  for (const pane of [thread, ...Object.values(panes)]) observer.observe(pane);

  return {
    selectUser(id) {
      if (userId === id) return;
      finishDrag(false);
      userId = id;
      preferences = {};
      if (id != null) {
        try {
          const saved = JSON.parse(localStorage.getItem(`dripshipper-inbox-widths:${id}`)) || {};
          for (const key of Object.keys(panes)) if (Number.isFinite(saved[key]) && saved[key] > 0) preferences[key] = saved[key];
        } catch { /* Start with the default widths. */ }
      }
      applyPreferences();
    },
  };
}
