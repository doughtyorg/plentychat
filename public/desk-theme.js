(() => {
  const key = 'dripshipper-desk-theme';
  const root = document.documentElement;
  const choices = new Set(['light','dark','system']);
  const media = matchMedia('(prefers-color-scheme: dark)');
  let theme = 'light';
  try {
    const saved = localStorage.getItem(key);
    if (choices.has(saved)) theme = saved;
  } catch { /* A theme can still be selected for this tab. */ }
  const sync = () => { root.dataset.deskTheme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme; };
  sync();
  media.addEventListener('change', sync);
  document.addEventListener('DOMContentLoaded', () => {
    const controls = [...document.querySelectorAll('[data-desk-theme-control]')];
    const synchronizeControls = () => { for (const input of controls) input.value = theme; };
    synchronizeControls();
    for (const control of controls) control.addEventListener('change', () => {
      if (!choices.has(control.value)) return;
      theme = control.value;
      try { localStorage.setItem(key, theme); } catch { /* The current tab keeps its theme. */ }
      sync();
      synchronizeControls();
    });
  });
})();
