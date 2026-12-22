import { installWebsiteGuides } from './site-guides.js';

(() => {
  const script = document.currentScript;
  if (!script || document.getElementById('dripshipper-chat-launcher')) return;
  const service = new URL(script.src).origin;
  let supportRequestId = null;
  const workspace = script.dataset.workspace;
  // Keep the storage keys used by installed widgets so existing sessions can resume. PlentyChat was Bettercom, on
  // bettercom.co: a website that moves its snippet to plentychat.co keeps its visitors' conversations.
  const storageWorkspace = workspace || 'dripshipper';
  const storageService = service === 'https://plentychat.co' ? 'https://bettercom.co' : service;
  const storageKey = `dripshipper-chat:${storageService}${storageWorkspace === 'dripshipper' ? '' : `:${storageWorkspace}`}`;
  const visitorKey = `dripshipper-events:${storageService}:${storageWorkspace}`;
  const campaignKey = `dripshipper-campaign:${storageService}:${storageWorkspace}`;
  const eventUrl = new URL('/api/widget/events', service);
  const workflowUrl = new URL('/api/widget/website-workflow', service);
  const launcherUrl = new URL('/api/widget/launcher', service);
  const attributionUrl = new URL('/api/widget/attribution', service);
  const frameUrl = new URL('/widget', service);
  frameUrl.searchParams.set('parentOrigin', location.origin);
  if (script.dataset.helpCenter) frameUrl.searchParams.set('helpCenter', script.dataset.helpCenter);
  if (script.hasAttribute('data-article-preview')) frameUrl.searchParams.set('articlePreview', '1');
  if (workspace !== undefined) {
    eventUrl.searchParams.set('workspace', workspace);
    workflowUrl.searchParams.set('workspace', workspace);
    launcherUrl.searchParams.set('workspace', workspace);
    attributionUrl.searchParams.set('workspace', workspace);
    frameUrl.searchParams.set('workspace', workspace);
  }
  const button = document.createElement('button');
  const frame = document.createElement('iframe');
  const teaserCard = document.createElement('aside');
  const teaserBody = document.createElement('button');
  const teaserDismiss = document.createElement('button');
  const siteBanner = document.createElement('aside');
  frame.allow = `encrypted-media; fullscreen; picture-in-picture; autoplay ${service}; camera ${service}; microphone ${service}; display-capture ${service}`;
  const common = { position: 'fixed', border: '0', zIndex: '2147483000', margin: '0', boxSizing: 'border-box' };
  const visitorPattern = /^[\w-]{43}$/;
  const newVisitId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const pageVisitId = newVisitId();
  let token;
  let eventToken;
  let messengerToken;
  let visitor;
  let websiteGuides;
  let open = false;
  let activeBrand = null;
  let activeLanguage = null;
  let frameReady = false;
  let opener;
  let pendingArticle;
  let pendingThread;
  let teaser;
  let banner;
  const dismissedTeasers = new Set();
  let campaign;
  let attributionRequest;
  let lastWebsitePage;
  let workflowRouteId;
  let workflowPageTimer;
  let launcherContext;
  let launcherVisible = script.hasAttribute('data-article-preview');
  let launcherRequest = 0;
  let storedVisitor;
  try {
    token = localStorage.getItem(storageKey);
    visitor = localStorage.getItem(visitorKey);
    storedVisitor = visitor;
    campaign = JSON.parse(localStorage.getItem(campaignKey) || 'null');
  } catch { /* Event and chat sessions can still work until the page closes. */ }

  function visitorToken(persist = true) {
    if (!visitorPattern.test(visitor)) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      visitor = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    if (persist && storedVisitor !== visitor) {
      storedVisitor = visitor;
      try { localStorage.setItem(visitorKey, visitor); } catch { /* Storage may be blocked by the browser. */ }
    }
    return visitor;
  }

  function captureCampaign() {
    const query = new URLSearchParams(location.search);
    const fields = {};
    for (const parameter of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term']) {
      const value = query.get(parameter)?.trim();
      if (value && value.length <= 300) fields[parameter] = value;
    }
    if (!Object.keys(fields).length) return;
    campaign = { ...fields, capturedAt: Date.now() };
    try { localStorage.setItem(campaignKey, JSON.stringify(campaign)); } catch { /* Keep the campaign in memory for this page. */ }
    if (frameReady) frame.contentWindow?.postMessage({ type: 'dripshipper:campaign', campaign }, service);
    sendAttribution(frameReady);
  }

  function sendAttribution(allowGuest = false) {
    const authorization = messengerToken || eventToken || (allowGuest && visitorPattern.test(token) ? token : null);
    if (!authorization || !campaign || attributionRequest?.campaign === campaign && attributionRequest.authorization === authorization) return;
    const input = { campaign, authorization };
    attributionRequest = input;
    const body = JSON.stringify(input.campaign);
    fetch(attributionUrl, { method: 'POST', credentials: 'omit', keepalive: true,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + authorization }, body })
      .then(response => {
        if (!response.ok || campaign !== input.campaign || attributionRequest !== input) return;
        campaign = null;
        try {
          if (localStorage.getItem(campaignKey) === body) localStorage.removeItem(campaignKey);
        } catch { /* The contact's attribution has already been saved. */ }
      }).catch(() => { /* A later identity update or chat launch can retry. */ })
      .finally(() => { if (attributionRequest === input) attributionRequest = null; });
  }

  async function trackEvent(eventName, metadata) {
    const data = { event_name: eventName, metadata, created_at: Math.floor(Date.now() / 1000), visitor_token: visitorToken() };
    const personalToken = eventToken;
    const send = authorization => fetch(eventUrl, {
      method: 'POST', credentials: 'omit', keepalive: true,
      headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: `Bearer ${authorization}` }) },
      body: JSON.stringify(data),
    });
    const chatToken = visitorPattern.test(token) ? token : null;
    let response = await send(personalToken || chatToken);
    if (response.status === 401 && !personalToken && chatToken) response = await send(null);
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || `Event tracking failed (${response.status}).`);
    }
  }

  async function signalWebsiteWorkflow(event, element) {
    if (script.hasAttribute('data-article-preview')) return;
    const path = location.pathname;
    const routeId = event === 'page' ? workflowRouteId : undefined;
    const authorization = messengerToken || (visitorPattern.test(token) ? token : null);
    const currentVisitor = visitorToken(false);
    try {
      const response = await fetch(workflowUrl, {
        method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: 'Bearer ' + authorization }) },
        body: JSON.stringify({ event, element, path, visitor_token: currentVisitor, visit_id: pageVisitId, route_id: routeId }),
      });
      if (!response.ok) return;
      const result = await response.json();
      if ((messengerToken || (visitorPattern.test(token) ? token : null)) !== authorization ||
        visitor !== currentVisitor || location.pathname !== path || (routeId && routeId !== workflowRouteId)) return;
      if (routeId && Number.isSafeInteger(result.retryAfter) && result.retryAfter > 0 && result.retryAfter <= 300000) {
        clearTimeout(workflowPageTimer);
        workflowPageTimer = setTimeout(() => {
          if (routeId === workflowRouteId && path === location.pathname) void signalWebsiteWorkflow('page');
        }, result.retryAfter);
      }
      if (result.assigned) visitorToken();
      if (!result.open) return;
      if (!open) toggle(true);
      if (frameReady) frame.contentWindow?.postMessage({ type: 'dripshipper:workflow' }, service);
    } catch { /* The normal Messenger launcher remains available. */ }
  }

  function checkWebsitePage() {
    const key = (messengerToken || token || '') + ':' + location.pathname;
    if (lastWebsitePage === key) return;
    lastWebsitePage = key;
    clearTimeout(workflowPageTimer);
    workflowRouteId = newVisitId();
    void signalWebsiteWorkflow('page');
  }

  async function updateLauncher(force = false) {
    if (script.hasAttribute('data-article-preview')) return;
    const authorization = messengerToken || (visitorPattern.test(token) ? token : null);
    const path = location.pathname;
    const context = JSON.stringify([authorization, path]);
    if (!force && launcherContext === context) return;
    if (frameReady) frame.contentWindow?.postMessage({ type: 'dripshipper:page', path }, service);
    if (launcherContext !== context) {
      launcherVisible = false;
      teaser = null;
      banner = null;
      renderLauncher();
    }
    launcherContext = context;
    const request = ++launcherRequest;
    try {
      const response = await fetch(launcherUrl, {
        method: 'POST', credentials: 'omit',
        headers: { 'Content-Type': 'application/json', ...(authorization && { Authorization: 'Bearer ' + authorization }) },
        body: JSON.stringify({ path }),
      });
      if (!response.ok) throw new Error('Launcher visibility is unavailable.');
      const result = await response.json();
      if (request !== launcherRequest || location.pathname !== path) return;
      launcherVisible = result.visible === true;
      activeBrand = result.brand || null;
      const nextLanguage = result.language || null;
      if (frameReady && nextLanguage?.locale !== activeLanguage?.locale)
        frame.contentWindow?.postMessage({ type: 'dripshipper:language' }, service);
      activeLanguage = nextLanguage;
      teaser = result.teaser || null;
      banner = result.banner || null;
      applyBrand();
      renderLauncher();
    } catch {
      if (request === launcherRequest) launcherContext = null;
    }
  }

  function applyIdentity(value, replace = false) {
    const previous = messengerToken;
    if (replace || Object.hasOwn(value, 'event_token')) eventToken = value.event_token || null;
    if (replace || Object.hasOwn(value, 'messenger_token')) messengerToken = value.messenger_token || null;
    if (replace || previous !== messengerToken || Object.hasOwn(value, 'support_request_id')) {
      supportRequestId = value.support_request_id ?? null;
    }
    if (previous !== messengerToken && frame.hasAttribute('src')) sendSession();
    else if (frameReady && supportRequestId != null && Object.hasOwn(value, 'support_request_id')) {
      frame.contentWindow?.postMessage({ type: 'dripshipper:identify-request', supportRequestId }, service);
    }
  }

  function command(action, value, metadata) {
    if (action === 'startTour') websiteGuides?.open(value);
    if (action === 'show' && !open) toggle(true);
    if (action === 'hide' && open) toggle(false);
    if (action === 'showArticle') {
      const { id, center, locale } = value || {};
      if (!Number.isSafeInteger(id) || id < 1 || typeof center !== 'string' || !center || typeof locale !== 'string' || !locale)
        throw new TypeError('Provide an article ID, Help Center slug and language.');
      pendingArticle = { id, center, locale };
      if (!open) toggle(true);
      sendPendingArticle();
    }
    if (action === 'boot') {
      applyIdentity(value ?? {}, true);
      sendAttribution();
      if (document.readyState !== 'loading') checkWebsitePage();
      void updateLauncher(true);
      websiteGuides?.refresh();
    }
    if (action === 'update') {
      if (value && typeof value === 'object') applyIdentity(value);
      captureCampaign();
      sendAttribution();
      checkWebsitePage();
      void updateLauncher(true);
      websiteGuides?.refresh();
    }
    if (action === 'shutdown') {
      eventToken = null;
      messengerToken = null;
      supportRequestId = null;
      token = null;
      visitor = null;
      storedVisitor = null;
      campaign = null;
      attributionRequest = null;
      lastWebsitePage = null;
      workflowRouteId = null;
      clearTimeout(workflowPageTimer);
      if (open) toggle(false);
      frameReady = false;
      frame.removeAttribute('src');
      void updateLauncher();
      websiteGuides?.refresh();
      try {
        localStorage.removeItem(storageKey);
        localStorage.removeItem(visitorKey);
        localStorage.removeItem(campaignKey);
      } catch { /* Storage may be blocked by the browser. */ }
    }
    if (action === 'trackEvent') {
      const result = trackEvent(value, metadata);
      result.catch(error => console.warn('Support Desk:', error.message));
      return result;
    }
  }

  button.type = 'button';
  button.id = 'dripshipper-chat-launcher';
  // Intercom-style round launcher: a chat bubble that turns into a down chevron while the Messenger is open.
  const defaultAction = '#1f5eff';
  const launcherSize = 56;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const glyph = document.createElement('span');
  glyph.setAttribute('aria-hidden', 'true');
  Object.assign(glyph.style, {
    position: 'relative', display: 'block', width: '28px', height: '28px', borderRadius: '8px', pointerEvents: 'none',
  });
  function launcherIcon(paths) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('focusable', 'false');
    for (const [d, fill] of paths) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      if (fill) path.setAttribute('fill', 'currentColor');
      svg.append(path);
    }
    Object.assign(svg.style, {
      position: 'absolute', inset: '0', display: 'block', width: '28px', height: '28px',
      transition: 'opacity 160ms ease, transform 200ms cubic-bezier(.2,.8,.2,1)',
    });
    glyph.append(svg);
    return svg;
  }
  const chatIcon = launcherIcon([['M20.5 11.5a8 8 0 0 1-11.8 7L4 19.8l1.3-4.4A8 8 0 1 1 20.5 11.5z', true]]);
  const closeIcon = launcherIcon([['M6.5 9.5 12 15l5.5-5.5']]);
  const label = document.createElement('span');
  label.textContent = 'Chat with us';
  label.style.display = 'none';
  button.append(glyph, label);
  button.setAttribute('aria-label', label.textContent);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'dripshipper-chat-frame');
  const edge = 'max(16px, env(safe-area-inset-right))';
  Object.assign(button.style, common, {
    right: edge, bottom: 'max(16px, env(safe-area-inset-bottom))',
    display: launcherVisible ? 'inline-flex' : 'none', alignItems: 'center', justifyContent: 'center',
    width: launcherSize + 'px', height: launcherSize + 'px', padding: '0', borderRadius: '50%',
    font: '600 14px/1.2 system-ui, sans-serif', color: '#fff', background: defaultAction,
    cursor: 'pointer', boxShadow: '0 1px 6px rgba(0,0,0,.06), 0 2px 32px rgba(0,0,0,.16)',
    transition: 'transform 160ms ease',
  });
  button.addEventListener('pointerenter', () => { if (!reduceMotion.matches) button.style.transform = 'scale(1.06)'; });
  button.addEventListener('pointerleave', () => { button.style.transform = 'none'; });

  frame.id = 'dripshipper-chat-frame';
  frame.setAttribute('data-merchant-session-ack', '');
  frame.title = 'Chat with support';
  frame.referrerPolicy = 'no-referrer';
  Object.assign(frame.style, common, {
    display: 'none', background: '#fff', boxShadow: '0 5px 40px rgba(0,0,0,.16), 0 0 0 1px rgba(0,0,0,.04)',
    transformOrigin: 'bottom right',
  });
  teaserCard.setAttribute('aria-label', 'Message from support');
  Object.assign(teaserCard.style, common, { display:'none', alignItems:'start', gap:'4px', padding:'8px',
    width:'min(320px, calc(100vw - 36px))', borderRadius:'16px', boxShadow:'0 5px 18px #17174333' });
  teaserBody.type = teaserDismiss.type = 'button';
  teaserDismiss.setAttribute('aria-label','Dismiss message preview');
  teaserDismiss.textContent = '×';
  Object.assign(teaserBody.style, { flex:'1', textAlign:'start', padding:'8px', overflowWrap:'anywhere' });
  for (const control of [teaserBody,teaserDismiss]) Object.assign(control.style, {
    background:'transparent', color:'inherit', border:'0', cursor:'pointer', font:'500 14px/1.5 system-ui, sans-serif', borderRadius:'8px',
  });
  teaserCard.append(teaserBody,teaserDismiss);
  siteBanner.setAttribute('aria-label', 'Announcement from support');
  siteBanner.setAttribute('role', 'status');
  Object.assign(siteBanner.style, common, { display:'none', top:'0', left:'0', right:'0', textAlign:'center',
    padding:'max(10px, env(safe-area-inset-top)) 18px 10px', font:'600 15px/1.4 system-ui, sans-serif',
    maxHeight:'34dvh', overflow:'auto', overflowWrap:'anywhere', whiteSpace:'pre-wrap' });
  teaserBody.addEventListener('click', () => {
    if (!teaser) return;
    dismissedTeasers.add(teaser.id);
    pendingThread = teaser.thread;
    toggle(true);
    if (frameReady) sendPendingThread();
  });
  teaserDismiss.addEventListener('click', () => {
    if (!teaser) return;
    dismissedTeasers.add(teaser.id);
    renderLauncher();
    button.focus();
  });

  const compact = window.matchMedia('(max-width: 510px), (max-height: 480px) and (pointer: coarse)');
  const darkMode = window.matchMedia('(prefers-color-scheme: dark)');
  const placement = side => `max(${side === 'bottom' ? activeBrand?.vertical ?? 16 : activeBrand?.horizontal ?? 16}px, env(safe-area-inset-${side}))`;

  function applyBrand() {
    label.textContent = activeLanguage?.open || 'Chat with us';
    button.lang = activeLanguage?.locale || 'en';
    frame.lang = button.lang;
    button.setAttribute('aria-label', open ? activeLanguage?.close || 'Close chat' : label.textContent);
    const side = activeBrand?.side || 'right';
    const mode = activeBrand?.theme === 'system' ? darkMode.matches ? 'dark' : 'light' : activeBrand?.theme;
    const palette = activeBrand?.palettes[mode];
    Object.assign(button.style, {
      left: side === 'left' ? placement('left') : 'auto',
      right: side === 'right' ? placement('right') : 'auto',
      bottom: placement('bottom'),
      background: palette?.action || defaultAction,
      color: palette?.actionText || '#fff',
    });
    // Like Intercom, the launcher is always the chat bubble in the brand color. A brand logo is
    // drawn in the panel header instead: logos are rarely square and turn to mush at 28px.
    Object.assign(chatIcon.style, {
      opacity: open ? '0' : '1', transform: open ? 'rotate(-30deg) scale(.5)' : 'none',
    });
    Object.assign(closeIcon.style, {
      opacity: open ? '1' : '0', transform: open ? 'none' : 'rotate(30deg) scale(.5)',
    });
    frame.style.background = palette?.surface || '#fff';
    frame.style.transformOrigin = `bottom ${side}`;
    Object.assign(teaserCard.style, {
      left: side === 'left' ? placement('left') : 'auto', right: side === 'right' ? placement('right') : 'auto',
      bottom: `calc(${placement('bottom')} + ${launcherSize + 16}px)`, background: palette?.surface || '#fff', color: palette?.text || '#1a1a1a',
    });
    siteBanner.style.background = palette?.action || defaultAction;
    siteBanner.style.color = palette?.actionText || '#fff';
    frame.title = activeBrand ? (activeLanguage?.prefix || 'Chat with') + ' ' + activeBrand.name
      : activeLanguage?.support || 'Chat with support';
    sizePanel();
  }
  darkMode.addEventListener('change', applyBrand);
  function renderLauncher() {
    button.style.display = launcherVisible && !(open && compact.matches && frameReady) ? 'inline-flex' : 'none';
    const showTeaser = launcherVisible && !open && teaser && !dismissedTeasers.has(teaser.id);
    teaserCard.style.display = showTeaser ? 'flex' : 'none';
    teaserBody.textContent = showTeaser ? teaser.text : '';
    const bannerText = launcherVisible && banner ? banner.text : '';
    if (bannerText && banner.action) {
      const key='bettercom-banner:'+storageWorkspace+':'+banner.id;
      try { if (localStorage.getItem(key)) { siteBanner.style.display='none'; return; } } catch {}
      if (siteBanner.dataset.campaign!==key) {
        siteBanner.textContent=bannerText+' ';
        const link=document.createElement('a');
        link.textContent=banner.action.label;
        link.href=banner.action.url;
        link.target='_blank';
        link.rel='noopener noreferrer';
        link.style.color='inherit';
        const close=document.createElement('button');
        close.type='button';
        close.textContent='×';
        close.setAttribute('aria-label','Dismiss announcement');
        close.style.cssText='color:inherit;background:transparent;border:0;cursor:pointer;margin-left:1rem;font-size:18px';
        close.addEventListener('click',()=>{
          try { localStorage.setItem(key,'1'); } catch {}
          siteBanner.style.display='none';
        });
        siteBanner.append(link,close);
        siteBanner.dataset.campaign=key;
      }
    } else if (siteBanner.textContent !== bannerText) {
      siteBanner.textContent = bannerText;
      if (siteBanner.dataset) delete siteBanner.dataset.campaign;
    }
    siteBanner.style.display = bannerText ? 'block' : 'none';
  }
  function sizePanel() {
    if (!open) return;
    const mobile = compact.matches && frameReady;
    const viewport = window.visualViewport;
    const side = activeBrand?.side || 'right';
    renderLauncher();
    Object.assign(frame.style, {
      left: mobile ? '0' : side === 'left' ? placement('left') : 'auto',
      right: mobile ? '0' : side === 'right' ? placement('right') : 'auto',
      top: mobile ? `${viewport?.offsetTop || 0}px` : 'auto',
      bottom: mobile ? 'auto' : `calc(${placement('bottom')} + ${launcherSize + 16}px)`,
      width: mobile ? '100%' : `min(420px, calc(100vw - ${placement(side)} - 16px))`,
      height: mobile ? (viewport ? viewport.height + 'px' : '100dvh') : `min(720px, calc(100dvh - ${placement('bottom')} - ${launcherSize + 36}px))`,
      borderRadius: mobile ? '0' : '16px',
    });
  }
  compact.addEventListener('change', sizePanel);
  window.visualViewport?.addEventListener('resize', sizePanel);
  window.visualViewport?.addEventListener('scroll', sizePanel);

  function toggle(show) {
    if (show === open) return;
    if (show) opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : button;
    open = show;
    button.setAttribute('aria-expanded', String(show));
    frame.style.display = show ? 'block' : 'none';
    applyBrand();
    if (show && !reduceMotion.matches && !(compact.matches && frameReady)) frame.animate?.([
      { opacity: 0, transform: 'translateY(12px) scale(.98)' }, { opacity: 1, transform: 'none' },
    ], { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' });
    if (show) {
      // The brand colors ride in the fragment (never sent to the server), so the panel paints in
      // them at once instead of in the default colors until its own config request returns.
      if (!frame.hasAttribute('src')) frame.src = frameUrl.href + (activeBrand?.palettes
        ? '#brand=' + encodeURIComponent(JSON.stringify({ theme: activeBrand.theme, palettes: activeBrand.palettes })) : '');
      frame.focus({ preventScroll: true });
    } else {
      pendingArticle = null;
      pendingThread = null;
      renderLauncher();
      if (opener?.isConnected && opener !== teaserBody) opener.focus({ preventScroll: true });
      if (document.activeElement !== opener && launcherVisible) button.focus({ preventScroll: true });
      opener = undefined;
    }
    if (frameReady) sendVisibility(show);
  }

  function sendVisibility(focus = false) {
    frame.contentWindow?.postMessage({ type: 'dripshipper:visibility', open, focus }, service);
  }

  function sendSession() {
    frame.contentWindow?.postMessage({ type: 'dripshipper:session', token, visitorToken: visitorToken(), messengerToken, supportRequestId, campaign, path: location.pathname, open }, service);
  }
  function sendPendingArticle() {
    if (!frameReady || !pendingArticle || !open) return;
    frame.contentWindow?.postMessage({ type: 'dripshipper:article', article: pendingArticle }, service);
    pendingArticle = null;
  }
  function sendPendingThread() {
    if (!open || !frameReady || !pendingThread) return;
    frame.contentWindow?.postMessage({ type:'dripshipper:open-thread', id:pendingThread }, service);
    pendingThread = null;
  }
  button.addEventListener('click', () => { if (launcherVisible) toggle(!open); });
  window.addEventListener('message', event => {
    if (event.origin !== service || event.source !== frame.contentWindow || !frame.hasAttribute('src')) return;
    const { type, token: incoming } = event.data || {};
    if (type === 'dripshipper:ready') {
      frameReady = true;
      sizePanel();
      sendSession();
      sendVisibility(open && document.activeElement === frame);
      sendPendingArticle();
      sendPendingThread();
      sendAttribution(true);
    }
    if (type === 'dripshipper:close') toggle(false);
    if (type === 'dripshipper:token' && (incoming === null || /^[\w-]{43}$/.test(incoming))) {
      token = incoming;
      try {
        if (token) localStorage.setItem(storageKey, token);
        else localStorage.removeItem(storageKey);
      } catch { /* Storage may be blocked by the browser. */ }
      sendAttribution(true);
      if (token && messengerToken) sendSession();
      void updateLauncher();
      websiteGuides?.refresh();
    }
  });
  function mount() { document.body.append(button, frame, teaserCard, siteBanner); }
  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount, { once: true });
  const queues = new Set([window.SupportDesk?.q, window.DripshipperSupport?.q]);
  window.SupportDesk = window.DripshipperSupport = command;
  if (!script.hasAttribute('data-article-preview')) websiteGuides = installWebsiteGuides({
    service, workspace, persistVisitor: () => visitorToken(),
    credentials: () => ({ authorization: messengerToken || (visitorPattern.test(token) ? token : null), visitor: visitorToken(false) }),
  });
  captureCampaign();
  window.addEventListener('popstate', captureCampaign);
  window.addEventListener('popstate', checkWebsitePage);
  window.navigation?.addEventListener('navigatesuccess', checkWebsitePage);
  window.addEventListener('popstate', () => { void updateLauncher(); });
  document.addEventListener('click', event => {
    const control = event.target instanceof Element && event.target.closest('[data-bettercom-workflow]');
    if (control) void signalWebsiteWorkflow('element', control.getAttribute('data-bettercom-workflow'));
  });
  for (const pending of queues) for (const args of pending || []) command(...args);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', checkWebsitePage, { once: true });
  else checkWebsitePage();
  void updateLauncher();
  setInterval(() => {
    if (messengerToken && document.visibilityState === 'visible') void updateLauncher(true);
  }, 30_000);
})();
