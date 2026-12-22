// The desk page starts with every screen hidden until desk.js shows the sign-in screen or a workspace, and desk.js
// runs only once all of its ~100 module files have arrived. If one of them fails (production serves them through a
// single container that restarts on every deploy), nothing runs and the page would stay blank. This classic script
// keeps a loading screen up instead, tries the page once more on a failure, and otherwise offers a reload.
(() => {
  const retryKey = 'bettercom-desk-load-retry';
  const service = () => document.documentElement.dataset.serviceName || 'PlentyChat';
  let starting = true;
  let failed = false;

  const screen = () => document.getElementById('desk-loading');
  const waiting = () => !screen()?.hidden;

  // state: slow (still waiting), retrying (about to reload) or failed (waiting for the person to reload).
  function show(state, message) {
    const element = screen();
    if (!element || element.hidden) return;
    element.dataset.state = state;
    const text = element.querySelector('[data-desk-loading-message]');
    text.textContent = message;
    text.classList.remove('visually-hidden');
    element.querySelector('[data-desk-loading-reload]').hidden = state === 'retrying';
  }

  // One automatic retry a minute, so a file that keeps failing can't reload the page in a loop.
  function mayRetry() {
    try {
      if (Date.now() - Number(sessionStorage.getItem(retryKey) || 0) < 60_000) return false;
      sessionStorage.setItem(retryKey, String(Date.now()));
      return true;
    } catch {
      return false;
    }
  }

  function fail() {
    if (failed || !waiting()) return;
    failed = true;
    if (!mayRetry()) return show('failed', `${service()} couldn’t load. Check your connection, then reload.`);
    show('retrying', `${service()} didn’t finish loading. Trying again…`);
    setTimeout(() => { if (waiting()) location.reload(); }, 1500);
  }

  window.addEventListener('error', event => {
    const target = event.target;
    // A module script element reports an error when it, or any file it imports, didn't load.
    if (target instanceof HTMLScriptElement) {
      if (target.type === 'module' && target.src === location.origin + '/desk.js') fail();
      return;
    }
    // Module scripts run before DOMContentLoaded, so a desk module that throws while it starts lands here.
    if (starting && event instanceof ErrorEvent && event.filename?.startsWith(location.origin + '/')) fail();
  }, true);
  document.addEventListener('DOMContentLoaded', () => { starting = false; });
  document.addEventListener('click', event => {
    if (event.target instanceof Element && event.target.closest('[data-desk-loading-reload]')) location.reload();
  });
  // Every file arrived but the session request is still out, or a file is stuck.
  setTimeout(() => {
    if (!failed && waiting()) show('slow', 'This is taking longer than usual.');
  }, 12_000);
})();
