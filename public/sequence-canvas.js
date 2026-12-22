const hardLimit = 20;
const isBranch = step => step.kind === 'branch' || step.kind === 'email-open';
const implicitNext = step => !isBranch(step) && !['end', 'experiment'].includes(step.kind);

function destinations(step, index, count) {
  if (isBranch(step)) return [step.match, step.otherwise];
  if (step.kind === 'experiment') return step.paths.map(path => path.destination);
  return implicitNext(step) && index + 1 < count ? [index + 1] : [];
}

function remap(step, index) {
  const copy = structuredClone(step);
  if (isBranch(copy)) {
    copy.match = index(copy.match);
    copy.otherwise = index(copy.otherwise);
  }
  if (copy.kind === 'email-open') copy.source = index(copy.source);
  if (copy.kind === 'experiment') copy.paths.forEach(path => { path.destination = index(path.destination); });
  return copy;
}

export function copySequenceBlocks(steps, selected) {
  const chosen = [...selected].sort((a, b) => a - b);
  if (!chosen.length || chosen.some((old, i) => !steps[old] ||
      (i < chosen.length - 1 && implicitNext(steps[old]) && chosen[i + 1] !== old + 1))) return null;
  const local = new Map(chosen.map((old, index) => [old, index]));
  return chosen.map(index => remap(steps[index], old => local.get(old) ?? null));
}

export function appendSequenceBlocks(steps, copied) {
  if (!copied?.length || steps.length + copied.length > hardLimit) return null;
  return [...steps, ...copied.map(step => remap(step, local => local === null ? null : steps.length + local))];
}

export function moveSequenceBlocks(steps, selected, direction) {
  const order = steps.map((_, i) => i);
  for (let i = direction < 0 ? 1 : order.length - 2; i >= 0 && i < order.length; i -= direction) {
    const adjacent = i + direction;
    if (selected.has(order[i]) && !selected.has(order[adjacent]))
      [order[i], order[adjacent]] = [order[adjacent], order[i]];
  }
  const positions = new Map(order.map((previous, current) => [previous, current]));
  if (order.some((old, i) => !implicitNext(steps[old]) && destinations(steps[old], old, steps.length)
      .some(target => target !== null && positions.get(target) <= i))) return null;
  if (order.some((old, i) => steps[old].kind === 'email-open' && steps[old].source !== null && positions.get(steps[old].source) >= i)) return null;
  return { steps: order.map(old => remap(steps[old], target => positions.get(target) ?? null)), positions };
}

const nodeWidth = 216;
const nodeHeight = 76;
const columnWidth = 328;
const rowHeight = 132;
export const sequenceBlockMime = 'application/x-sequence-block';
const routeMime = 'application/x-sequence-route';

export function insertSequenceBlock(draft, step, location = {}) {
  if (draft.steps.length >= hardLimit) return null;
  const { after, from, route, arm, entry } = location;
  if (after !== undefined && (route || entry)) return null;
  const last = draft.steps.at(-1);
  // A separate path starts after the previous path's implicit finish.
  const needsEnd = Boolean((route || entry) && last && implicitNext(last));
  if (needsEnd && draft.steps.length + 2 > hardLimit) return null;
  const index = after === undefined ? draft.steps.length + Number(needsEnd) : after + 1;
  if (index < 0 || index > draft.steps.length + Number(needsEnd)) return null;
  const source = draft.steps[from];
  const path = draft.entryPaths.find(path => path.key === entry);
  if (route && (!source || (route === 'destination' ? source.kind !== 'experiment' || !source.paths[arm] :
    !['match', 'otherwise'].includes(route) || !isBranch(source))))
    return null;
  if (entry && !path) return null;
  const shifted = value => Number.isInteger(value) && value >= index ? value + 1 : value;
  draft.steps = draft.steps.map(block => remap(block, shifted));
  if (needsEnd) draft.steps.push({ kind: 'end' });
  draft.steps.splice(index, 0, step);
  for (const path of draft.entryPaths) path.start = shifted(path.start);
  if (path) path.start = index;
  if (route === 'destination') draft.steps[from].paths[arm].destination = index;
  else if (route) draft.steps[from][route] = index;
  return index;
}

function routesFor(step, index, total) {
  if (isBranch(step)) {
    const email = step.kind === 'email-open';
    return [
      { to: step.match, route: 'match', label: email ? 'Opened' : 'Matches' },
      { to: step.otherwise, route: 'otherwise', label: email ? 'No open' : 'Does not match' },
    ];
  }
  if (step.kind === 'experiment') return step.paths.map(({ destination, percent }, arm) =>
    ({ to: destination, arm, route: 'destination', label: `${['A', 'B', 'C'][arm]} · ${percent}%` }));
  if (!implicitNext(step)) return [];
  return [{ to: index + 1 < total ? index + 1 : null, after: index }];
}

function layout({ steps, trigger, primaryName, entryPaths }) {
  const entries = [{ id: 'entry', name: primaryName, trigger, start: steps.length ? 0 : null },
    ...entryPaths.map(path => ({ ...path, id: 'entry:' + path.key }))];
  const nodes = new Map();
  const edges = [];
  const columns = steps.map(() => 1);
  const incoming = steps.map(() => []);
  const occupied = new Map();
  const place = (id, column, preferred) => {
    const used = occupied.get(column) || new Set();
    let row = preferred;
    while (used.has(row)) row++;
    used.add(row);
    occupied.set(column, used);
    nodes.set(id, { x: 36 + column * columnWidth, y: 32 + row * rowHeight, row, column });
  };
  const connect = (from, routes) => {
    for (const [port, route] of routes.entries()) {
      const to = Number.isInteger(route.to) && route.to < steps.length && route.to >= 0 ? route.to : null;
      const edge = { ...route, from, to, port, ports: routes.length };
      edges.push(edge);
      if (to !== null) {
        columns[to] = Math.max(columns[to], nodes.get(from).column + 1);
        incoming[to].push(edge);
      }
    }
  };
  for (const [row, entry] of entries.entries()) {
    place(entry.id, 0, row);
    connect(entry.id, [{ to: entry.start, label: 'Enters', ...(entry.key ? { entry: entry.key } : { after: -1 }) }]);
  }
  for (const [index, step] of steps.entries()) {
    const first = incoming[index][0];
    place(index, columns[index], first ? nodes.get(first.from).row + first.port : 0);
    connect(index, routesFor(step, index, steps.length));
  }
  return {
    nodes, edges, entries,
    width: Math.max(...[...nodes.values()].map(node => node.x)) + nodeWidth + 142,
    height: Math.max(...[...nodes.values()].map(node => node.y)) + nodeHeight + 36,
  };
}

export function initSequenceCanvas({ draft, editable, describe, update, open, pick, drop, connect }) {
  const shell = document.querySelector('#sequence-canvas');
  const toggle = document.querySelector('#toggle-sequence-canvas');
  const viewport = document.querySelector('#sequence-canvas-viewport');
  const stage = document.querySelector('#sequence-canvas-stage');
  const surface = document.querySelector('#sequence-canvas-surface');
  const status = document.querySelector('#sequence-canvas-status');
  const zoomLabel = document.querySelector('#sequence-canvas-zoom');
  const selection = new Set();
  let copied;
  let zoom = 1;
  let pan;
  let bounds;
  let routeDrag;
  let dropTarget;

  function controls() {
    if (shell.hidden || !draft()) return;
    const size = draft().steps.length;
    const picked = [...selection];
    const earlier = picked.some(index => index > 0 && !selection.has(index - 1));
    const later = picked.some(index => index < size - 1 && !selection.has(index + 1));
    for (const button of shell.querySelectorAll('[data-canvas-action]')) {
      const { canvasAction: action } = button.dataset;
      button.disabled = (action === 'copy' && !selection.size) ||
        (action === 'paste' && (!editable() || !copied?.length || copied.length + size > hardLimit)) ||
        (action === 'earlier' && (!editable() || !earlier)) || (action === 'later' && (!editable() || !later)) ||
        (action === 'zoom-in' && zoom >= 1.5) || (action === 'zoom-out' && zoom <= 0.25);
    }
  }

  function scale() {
    if (!bounds) return;
    const width = bounds.width * zoom;
    const height = bounds.height * zoom;
    stage.style.width = `${width}px`;
    stage.style.height = `${height}px`;
    surface.style.left = `${Math.max(0, (viewport.clientWidth - width) / 2)}px`;
    surface.style.top = `${Math.max(0, Math.min(100, (viewport.clientHeight - height) / 4))}px`;
    surface.style.transform = `scale(${zoom})`;
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    controls();
  }

  function locate(element, x, y) {
    element.style.left = `${x}px`;
    element.style.top = `${y}px`;
    return element;
  }

  function routeLocation(edge) {
    if (edge.entry) return { entry: edge.entry };
    if (edge.route) return { from: edge.from, route: edge.route, arm: edge.arm };
    return { after: edge.after };
  }

  function render(active) {
    if (shell.hidden || !draft()) return;
    const current = draft();
    bounds = layout(current);
    const focusKey = document.activeElement.dataset.canvasBlock || document.activeElement.dataset.canvasConnector;
    const elements = [];
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.classList.add('sequence-canvas-lines');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('width', bounds.width);
    svg.setAttribute('height', bounds.height);
    elements.push(svg);

    function button(text, className, x, y) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = className;
      el.textContent = text;
      elements.push(locate(el, x, y));
      return el;
    }

    for (const edge of bounds.edges) {
      const { from, to, label, route, port, ports } = edge;
      const a = bounds.nodes.get(from);
      const b = bounds.nodes.get(to);
      const x = a.x + nodeWidth;
      const y = a.y + nodeHeight / 2 + (port - (ports - 1) / 2) * 26;
      const endX = b ? b.x : x + (label ? 106 : 56);
      const endY = b ? b.y + nodeHeight / 2 : y;
      const bend = x + Math.min(124, (endX - x) * 0.79);
      const line = document.createElementNS(svg.namespaceURI, 'path');
      line.setAttribute('d', `M ${x} ${y} H ${bend} V ${endY} H ${endX - 3}` +
        (b ? ` M ${endX - 10} ${endY - 4} L ${endX - 3} ${endY} L ${endX - 10} ${endY + 4}` : ''));
      line.classList.add('sequence-canvas-edge');
      line.dataset.from = from;
      line.dataset.to = to ?? '';
      if (route === 'otherwise') line.dataset.fallback = 'true';
      svg.append(line);
      if (label) {
        const caption = button(label, 'sequence-canvas-route', x + 8, y - 12);
        if (route === 'otherwise') caption.dataset.fallback = 'true';
        caption.addEventListener('click', () => open(String(from), routeLocation(edge)));
        if (editable() && (route || edge.entry)) {
          caption.draggable = true;
          caption.title = 'Drag to connect to a step';
          caption.addEventListener('dragstart', event => {
            routeDrag = routeLocation(edge);
            event.dataTransfer.effectAllowed = 'link';
            event.dataTransfer.setData(routeMime, label);
          });
        }
      }
      const canInsert = !route && !edge.entry;
      if (editable() && current.steps.length < hardLimit && (to === null || canInsert)) {
        const add = button('+', 'sequence-canvas-add', to === null ? endX : x + (endX - x) * 0.68, endY);
        const location = routeLocation(edge);
        add.dataset.canvasConnector = `${from}/${port}`;
        add.dataset.insert = JSON.stringify(location);
        add.classList.toggle('sequence-canvas-add-inline', to !== null);
        add.setAttribute('aria-label', label ? `Add step · ${label}` : to === null ? 'Add next step' : `Insert after step ${Number(from) + 1}`);
        add.addEventListener('click', () => pick(location, label));
      }
    }

    for (const [id, at] of bounds.nodes) {
      const entry = typeof id === 'string' ? bounds.entries.find(entry => entry.id === id) : null;
      const { title, detail, tone, icon, missing } = describe(entry || current.steps[id], id);
      const node = button('', 'button sequence-canvas-node', at.x, at.y);
      node.dataset.canvasBlock = String(id);
      if (!entry) node.dataset.canvasStep = id;
      node.dataset.tone = tone;
      node.setAttribute('aria-pressed', String(entry ? active === id : active === String(id) || selection.has(id)));
      node.title = [title, detail].filter(Boolean).join(' · ');
      const head = document.createElement('span');
      head.className = 'sequence-canvas-node-title';
      head.innerHTML = icon;
      const label = document.createElement('strong');
      label.textContent = title;
      head.append(label);
      const preview = document.createElement('small');
      preview.textContent = detail;
      if (missing) preview.dataset.missing = 'true';
      node.append(head, preview);
    }
    surface.replaceChildren(...elements);
    scale();
    if (focusKey) [...surface.querySelectorAll('button')].find(button =>
      button.dataset.canvasBlock === focusKey || button.dataset.canvasConnector === focusKey)?.focus({ preventScroll: true });
  }

  // `minimum` keeps a long journey readable when it opens; the Fit control still fits everything.
  function fit({ minimum = 0.25 } = {}) {
    if (!bounds || !viewport.clientWidth) return;
    zoom = Math.max(minimum, 0.25, Math.min(1, Math.floor(100 * Math.min(viewport.clientWidth / bounds.width,
      viewport.clientHeight / bounds.height)) / 100));
    scale();
    viewport.scrollTo(0, 0);
  }

  function reveal(key, { fitShortJourney = false } = {}) {
    if (shell.hidden || !bounds || !viewport.clientWidth) return;
    const node = bounds.nodes.get(bounds.nodes.has(key) ? key : Number(key));
    if (!node) return;
    if (fitShortJourney && draft().steps.length === 1 && viewport.clientWidth >= 350) {
      fit();
      return;
    }
    zoom = Math.max(zoom, 0.68);
    scale();
    viewport.scrollTo(
      surface.offsetLeft + (node.x + nodeWidth / 2) * zoom - viewport.clientWidth / 2,
      surface.offsetTop + (node.y + nodeHeight / 2) * zoom - viewport.clientHeight / 2,
    );
  }

  function action(name) {
    if (shell.hidden || !draft()) return;
    const current = draft();
    if (name === 'fit') {
      fit();
    } else if (name === 'copy') {
      const blocks = copySequenceBlocks(current.steps, selection);
      if (!blocks) {
        copied = null;
        status.textContent = 'Select connected blocks that keep their order when copied.';
      } else {
        copied = blocks;
        status.textContent = `Copied ${blocks.length} ${blocks.length === 1 ? 'block' : 'blocks'}.`;
      }
    } else if (name === 'paste' && editable()) {
      const appended = appendSequenceBlocks(current.steps, copied);
      if (!appended) return;
      selection.clear();
      for (let index = current.steps.length; index < appended.length; index++) selection.add(index);
      current.steps = appended;
      update();
      status.textContent = `Pasted ${selection.size} ${selection.size === 1 ? 'block' : 'blocks'}.`;
    } else if (['earlier', 'later'].includes(name) && selection.size && editable()) {
      const moved = moveSequenceBlocks(current.steps, selection, name === 'earlier' ? -1 : 1);
      if (!moved) status.textContent = 'That move would send an existing branch backward.';
      else {
        const newSelection = [...selection].map(index => moved.positions.get(index));
        selection.clear();
        newSelection.forEach(index => selection.add(index));
        current.steps = moved.steps;
        for (const path of current.entryPaths) if (path.start !== null) path.start = moved.positions.get(path.start);
        update(moved.positions);
        status.textContent = `Moved ${selection.size} ${selection.size === 1 ? 'block' : 'blocks'}.`;
      }
    } else if (name.startsWith('zoom-')) {
      const next = Math.min(1.5, Math.max(0.25, Math.round((zoom + (name === 'zoom-in' ? 0.1 : -0.1)) * 100) / 100));
      const left = (viewport.scrollLeft + viewport.clientWidth / 2) * next / zoom - viewport.clientWidth / 2;
      const top = (viewport.scrollTop + viewport.clientHeight / 2) * next / zoom - viewport.clientHeight / 2;
      zoom = next;
      scale();
      viewport.scrollTo(left, top);
    }
    controls();
  }

  toggle.addEventListener('click', () => {
    shell.hidden = !shell.hidden;
    toggle.setAttribute('aria-expanded', String(!shell.hidden));
  });
  shell.addEventListener('click', event => {
    const block = event.target.closest('[data-canvas-block]');
    if (block) {
      const { canvasBlock, canvasStep } = block.dataset;
      if (canvasStep !== undefined) {
        const index = Number(canvasStep);
        if (event.shiftKey || event.metaKey || event.ctrlKey) {
          if (selection.has(index)) selection.delete(index);
          else selection.add(index);
          for (const node of surface.querySelectorAll('[data-canvas-step]'))
            node.setAttribute('aria-pressed', String(selection.has(Number(node.dataset.canvasStep))));
        } else {
          selection.clear();
          selection.add(index);
          open(canvasBlock);
        }
      } else {
        selection.clear();
        open(canvasBlock);
      }
      status.textContent = selection.size > 1 ? `${selection.size} blocks selected` : '';
      controls();
    }
    const button = event.target.closest('[data-canvas-action]');
    if (button) action(button.dataset.canvasAction);
  });
  viewport.addEventListener('dragover', event => {
    if (!editable()) return;
    if (routeDrag && event.dataTransfer.types.includes(routeMime)) {
      const block = event.target.closest('[data-canvas-step]');
      if (dropTarget !== block) {
        dropTarget?.removeAttribute('data-drop-target');
        dropTarget = block;
        dropTarget?.setAttribute('data-drop-target', 'true');
      }
      if (block) {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'link';
      }
      return;
    }
    if (!event.dataTransfer.types.includes(sequenceBlockMime)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  viewport.addEventListener('drop', event => {
    if (!editable()) return;
    if (routeDrag && event.dataTransfer.types.includes(routeMime)) {
      event.preventDefault();
      const block = event.target.closest('[data-canvas-step]');
      const location = routeDrag;
      clearRouteDrag();
      if (block) connect(location, Number(block.dataset.canvasStep));
      return;
    }
    if (!event.dataTransfer.types.includes(sequenceBlockMime)) return;
    event.preventDefault();
    const connector = event.target.closest('[data-insert]');
    drop(event.dataTransfer.getData(sequenceBlockMime), connector ? JSON.parse(connector.dataset.insert) : {});
  });
  function clearRouteDrag() {
    dropTarget?.removeAttribute('data-drop-target');
    dropTarget = routeDrag = null;
  }
  viewport.addEventListener('dragend', clearRouteDrag);
  new ResizeObserver(() => { if (!shell.hidden && !shell.closest('[hidden]')) scale(); }).observe(viewport);
  viewport.addEventListener('keydown', event => {
    const key = event.key.toLowerCase();
    const shortcut = (event.ctrlKey || event.metaKey) && { c: 'copy', v: 'paste', '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out' }[key];
    const direction = { arrowleft: [-80, 0], arrowright: [80, 0], arrowup: [0, -80], arrowdown: [0, 80] }[key];
    if (shortcut) { event.preventDefault(); action(shortcut); }
    else if (direction) { event.preventDefault(); viewport.scrollBy(...direction); }
  });
  viewport.addEventListener('pointerdown', event => {
    if (event.button !== 0 || event.target.closest('button')) return;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
    viewport.setPointerCapture(event.pointerId);
    viewport.dataset.panning = 'true';
  });
  viewport.addEventListener('pointermove', event => {
    if (pan?.id === event.pointerId) viewport.scrollTo(pan.left + pan.x - event.clientX, pan.top + pan.y - event.clientY);
  });
  viewport.addEventListener('lostpointercapture', () => { pan = null; delete viewport.dataset.panning; });

  return {
    render, controls, fit, reveal,
    reset(clearClipboard = false, resetView = false) {
      clearRouteDrag();
      selection.clear();
      status.textContent = '';
      if (clearClipboard) copied = null;
      if (clearClipboard || resetView) {
        zoom = 1;
        shell.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        viewport.scrollTo(0, 0);
      }
    },
  };
}
