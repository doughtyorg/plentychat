const article = document.querySelector('.help-article');
const sectionStatus = document.querySelector('#help-section-status');
let copyNotice;
article?.addEventListener('click', async event => {
  const link = event.target.closest('.help-section-link');
  if (!link || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || !navigator.clipboard?.writeText) return;
  event.preventDefault();
  try {
    await navigator.clipboard.writeText(link.href);
    clearTimeout(copyNotice);
    sectionStatus.textContent = 'Section link copied.';
    copyNotice = setTimeout(() => { sectionStatus.textContent = ''; }, 2500);
  } catch {
    location.hash = link.hash;
  }
});

const consent = document.querySelector('#help-consent');
if (consent) {
  const settings = document.querySelector('#help-privacy-settings');
  const error = document.querySelector('#help-consent-error');
  const choices = [...consent.querySelectorAll('[data-analytics-choice]')];
  let counted = false;
  async function submit(choice) {
    const response = await fetch(consent.dataset.path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ choice }),
    });
    if (!response.ok) throw new Error('Could not save analytics data.');
  }
  function view() {
    if (counted) return;
    counted = true;
    submit('view').catch(() => { counted = false; });
  }
  if (consent.dataset.preference === 'accept') view();
  function show(open) {
    consent.hidden = !open;
    settings.setAttribute('aria-expanded', String(open));
  }
  settings.addEventListener('click', () => {
    show(consent.hidden);
    if (!consent.hidden) choices[0].focus();
  });
  for (const choice of choices) choice.addEventListener('click', async () => {
    for (const button of choices) button.disabled = true;
    error.hidden = true;
    try {
      const value = choice.dataset.analyticsChoice;
      await submit(value);
      consent.dataset.preference = value;
      if (value === 'accept') view();
      show(false);
      settings.focus({ preventScroll: true });
    } catch { error.hidden = false; }
    finally { for (const button of choices) button.disabled = false; }
  });
}

const section = document.querySelector('#article-feedback');
if (section) {
  const key = 'dripshipper-help-feedback';
  let voter;
  try { voter = localStorage.getItem(key); } catch { /* Voting works for this page without storage. */ }
  if (!/^[\w-]{43}$/.test(voter)) {
    voter = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
      .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    try { localStorage.setItem(key, voter); } catch { /* Voting works for this page without storage. */ }
  }

  section.addEventListener('click', async event => {
    const clicked = event.target.closest('[data-vote]');
    if (!clicked) return;
    const buttons = [...section.querySelectorAll('button')];
    const result = document.querySelector('#help-feedback-result');
    for (const button of buttons) button.disabled = true;
    try {
      const response = await fetch(section.dataset.votePath, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voter, reaction: clicked.dataset.vote, locale: section.dataset.locale }),
      });
      if (!response.ok) throw new Error('Could not save your feedback.');
      for (const button of buttons) button.setAttribute('aria-pressed', String(button === clicked));
      result.textContent = 'Thanks for your feedback.';
    } catch { result.textContent = 'Could not save your feedback. Try again.'; }
    finally { for (const button of buttons) button.disabled = false; }
  });
}
