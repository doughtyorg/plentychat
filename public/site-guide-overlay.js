const stylesheet = `
  :host { all:initial; position:fixed; inset:0; z-index:2147482990; pointer-events:none; color:#222637; }
  *, *::before, *::after { box-sizing:border-box; }
  .guide-card { position:fixed; padding:17px 18px; width:min(320px,calc(100vw - 20px)); max-height:calc(100dvh - 20px);
    overflow:auto; overscroll-behavior:contain; border:1px solid #dddfea; border-radius:14px; background:#fff;
    box-shadow:0 12px 39px #1e214037; font:14px/1.48 system-ui,sans-serif; pointer-events:auto; }
  .guide-card[data-message] { width:min(390px,calc(100vw - 20px)); }
  .guide-card[data-preview] { border-color:#5265dc; }
  h2 { margin:0 24px 5px 0; font-size:20px; line-height:1.2; letter-spacing:-.021em; overflow-wrap:anywhere; }
  p { margin:7px 0 0; white-space:pre-wrap; overflow-wrap:anywhere; }
  .guide-step { margin:1px 16px 8px 0; color:#535d77; font-size:12px; font-weight:650; }
  .guide-actions { display:flex; flex-wrap:wrap; align-items:center; gap:7px; margin-top:12px; }
  button, a { font:inherit; }
  button { cursor:pointer; }
  .guide-primary, .guide-secondary, .guide-link { min-height:42px; padding:7px 12px; border-radius:8px; font-weight:650; }
  .guide-primary { border:1px solid #3146bf; background:#3146bf; color:#fff; }
  .guide-secondary { border:1px solid #cbd2ec; background:#f2f4ff; color:#243799; }
  .guide-link { color:#283caa; }
  .guide-close { position:absolute; top:6px; right:6px; width:38px; height:38px; border:0; border-radius:100%; background:#f6f7fc; color:#30344c; font-size:25px; }
  .guide-highlight { position:fixed; pointer-events:none; border:2px solid #455bd2; border-radius:8px; box-shadow:0 0 0 2px #fff; }
  .guide-marker { position:fixed; display:grid; place-items:center; width:44px; height:44px; border:2px solid #fff; border-radius:50%;
    background:#3146bf; color:white; font:700 17px system-ui,sans-serif; pointer-events:auto; box-shadow:0 2px 10px #26325a38; }
  :focus-visible { outline:3px solid #5972e8; outline-offset:2px; }
  .guide-status { color:#535d77; font-size:13px; }
  .guide-status:empty { display:none; }
  .guide-video { display:block; width:100%; aspect-ratio:16 / 9; margin-top:10px; border-radius:7px; background:#191d2b; }
`;

export function createGuideLayers() {
  const host = document.createElement('div');
  host.id = 'bettercom-site-guides';
  const root = host.attachShadow({ mode: 'open' });
  if ('adoptedStyleSheets' in root && typeof CSSStyleSheet.prototype.replaceSync === 'function') {
    const styles = new CSSStyleSheet();
    styles.replaceSync(stylesheet);
    root.adoptedStyleSheets = [styles];
  } else {
    const style = document.createElement('style');
    style.textContent = stylesheet;
    root.append(style);
  }
  const content = document.createElement('div');
  root.append(content);
  document.body.append(host);
  const positions = new Map();
  let frame;

  function paint(element, { target, side, outlined }) {
    const rect = target?.getBoundingClientRect();
    const gap = 11;
    if (outlined && rect) {
      Object.assign(element.style, {
        top: rect.top - 3 + 'px', left: rect.left - 3 + 'px',
        width: rect.width + 6 + 'px', height: rect.height + 6 + 'px',
      });
      return;
    }
    const { width, height } = element.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const clamp = (value, limit, length) => Math.max(8, Math.min(value, limit - length - 8));
    let top = (viewportHeight - height) / 2;
    let left = (viewportWidth - width) / 2;
    if (rect) {
      const available = { top: rect.top, bottom: viewportHeight - rect.bottom, left: rect.left, right: viewportWidth - rect.right };
      const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
      const size = side === 'top' || side === 'bottom' ? height : width;
      const actual = available[side] < size + gap && available[opposite[side]] > available[side] ? opposite[side] : side;
      top = actual === 'top' ? rect.top - height - gap : actual === 'bottom' ? rect.bottom + gap
        : rect.top + (rect.height - height) / 2;
      left = actual === 'left' ? rect.left - width - gap : actual === 'right' ? rect.right + gap
        : rect.left + (rect.width - width) / 2;
    }
    element.style.top = clamp(top, viewportHeight, height) + 'px';
    element.style.left = clamp(left, viewportWidth, width) + 'px';
  }

  function repaint() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      for (const [element, options] of positions) paint(element, options);
    });
  }
  window.addEventListener('resize', repaint);
  window.addEventListener('scroll', repaint, true);
  const add = (element, target, side = 'bottom', outlined = false) => {
    content.append(element);
    const position = { target, side, outlined };
    positions.set(element, position);
    paint(element, position);
    repaint();
  };
  const remove = element => {
    if (!element) return;
    positions.delete(element);
    element.remove();
  };
  return { host, root, add, remove, repaint };
}

export function guideNode(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function guideButton(label, handler, className = 'guide-primary') {
  const node = guideNode('button', label, className);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

function unique(target, candidate) {
  const matches = document.querySelectorAll(candidate);
  return matches.length === 1 && matches[0] === target;
}

export function chooseGuideSelector(target) {
  if (target.id) {
    const id = '#' + CSS.escape(target.id);
    if (unique(target, id)) return id;
  }
  for (const name of ['data-bettercom-tour', 'data-testid', 'data-test', 'data-cy']) {
    const value = target.getAttribute(name);
    if (!value) continue;
    const candidate = `[${name}="${CSS.escape(value)}"]`;
    if (unique(target, candidate)) return candidate;
  }
  const path = [];
  for (let node = target; node && node !== document.documentElement; node = node.parentElement) {
    if (node.id && node !== target && unique(node, '#' + CSS.escape(node.id))) {
      path.unshift('#' + CSS.escape(node.id));
      return path.join(' > ');
    }
    const index = Array.from(node.parentElement?.children || []).filter(child => child.localName === node.localName).indexOf(node) + 1;
    path.unshift(CSS.escape(node.localName) + (node === document.body ? '' : `:nth-of-type(${index})`));
  }
  return path.join(' > ');
}

export function findGuideTarget(selector) {
  let target;
  try { target = document.querySelector(selector); }
  catch { return { target: null, reason: 'selector-invalid' }; }
  if (target) {
    const rect = target.getBoundingClientRect();
    const style = getComputedStyle(target);
    if (rect.width > 0 && rect.height > 0 && style.visibility === 'visible') return { target, reason: null };
  }
  return { target: null, reason: target ? 'element-hidden' : 'element-missing' };
}
