// The Get started guide: a short, ordered checklist that walks a new workspace owner through setup.
// Steps check themselves off from workspace data; owners can also mark a step done or skip it.
const returnKey = 'bettercom-setup-return';
const seenKey = workspace => `bettercom-setup-seen:${workspace}`;
const snippetStep = Symbol('install code');

const steps = [
  {
    id: 'company-name', minutes: 1, title: 'Add your company name',
    why: 'Customers see it on your emails and in Messenger, so they know who they’re talking to.',
    form: true,
    auto: 'This step checks itself off when you save your company name.',
    detected: (site, workspace) => `Your company name is <strong>${workspace.name}</strong>.` +
      (workspace.emailAddress ? ` Your emails come from <strong>${workspace.emailAddress}</strong>.` : ''),
    actions: [{ label: 'Change name', go: 'workspace-name' }],
    manual: 'Keep the current name',
  },
  {
    id: 'messenger-look', minutes: 3, title: 'Make Messenger look like your brand',
    why: 'Messenger is the chat window customers open on your website. A friendly welcome in your own words makes people more likely to say hello.',
    how: [
      ['Click <strong>Customize Messenger</strong>', 'Your Messenger Home settings open, with a live preview on the right.'],
      ['Write a welcome heading', 'Keep it short and friendly, like “Hi there 👋 How can we help?”'],
      ['Click <strong>Save Messenger Home</strong>', 'Want your logo and colors too? Use <strong>Add your logo and colors</strong> below.'],
    ],
    auto: 'This step checks itself off when you save Messenger Home or add your logo and colors.',
    detected: () => 'You’ve personalized Messenger.',
    actions: [{ label: 'Customize Messenger', go: 'messenger-home', primary: true }, { label: 'Add your logo and colors', go: 'brands' }],
  },
  {
    id: 'messenger-install', minutes: 5, title: 'Add Messenger to your website',
    why: 'This adds a chat button to your website, so customers can message you from any page.',
    how: [
      ['Copy your install code', snippetStep],
      ['Paste it into your website, just above <code>&lt;/body&gt;</code>', 'Use a site builder like Shopify, WordPress, Webflow, or Squarespace? Paste it in the setting for <strong>custom code</strong> or <strong>footer scripts</strong> instead. <strong>Show me how</strong> below has steps for each one.'],
      ['Publish your website, then open it', 'You should see a round chat button in the bottom-right corner. Click it to make sure it opens.'],
    ],
    auto: 'This step checks itself off a few seconds after Messenger loads on your website.',
    detected: site => site ? `Messenger is live on <strong>${site}</strong>.` : 'Messenger is live on your website.',
    actions: [{ label: 'Show me how', go: 'widget-setup', primary: true }, { label: 'Preview Messenger', preview: true }],
    manual: 'I’ve added it',
  },
  {
    // The agent answers customers only on Pro, so the last instruction and button depend on the plan.
    id: 'ai-agent', minutes: 10, title: 'Train your AI agent',
    why: 'Your AI agent answers customers in Messenger right away, day or night, using what you teach it. When it can’t help, it hands the chat to your team.',
    how: status => [
      ['Click <strong>Add sources</strong>', 'Add your website’s address, upload a file, or write a few questions and answers. Your published help articles are included too, unless you turn that off in <strong>Settings</strong>.'],
      ['Ask it a few test questions', 'Click the <strong>Playground</strong> tab and ask what customers ask most. If an answer is missing, add a source that covers it.'],
      status.pro
        ? ['Turn it on', 'Click <strong>Turn on AI agent</strong>, set <strong>Status</strong> to <strong>Live in Messenger</strong>, then click <strong>Save settings</strong>.']
        : status.selfHosted ? ['Upgrade to Pro to try it and turn it on', 'The AI chatbot and its Playground need the Pro plan ($49/month per workspace). You can add its sources first.']
        : ['Upgrade to Pro to turn it on', 'Your AI agent answers customers on the Pro plan ($49/month). On Free, you can train it and try it in the Playground.'],
    ],
    auto: 'This step checks itself off when your AI agent has at least one source and is live in Messenger.',
    detected: () => 'Your AI agent is live and answering customers in Messenger.',
    actions: status => [{ label: 'Add sources', go: 'ai-sources', primary: true },
      status.pro ? { label: 'Turn on AI agent', go: 'ai-settings' } : { label: 'Upgrade to Pro', go: 'billing' }],
  },
  {
    id: 'email', minutes: 5, title: 'Connect your support email',
    why: 'Emails to your support address show up in Inbox next to your chats. Your replies are sent by email, so customers can just reply as usual.',
    how: [
      ['Click <strong>Set up email</strong>', ''],
      ['Enter the address customers already email', 'For example, support@yourcompany.com.'],
      ['Follow the steps on that page', 'You’ll forward your email to PlentyChat, then send yourself a test email to make sure it works.'],
    ],
    auto: 'This step checks itself off when your support email is connected.',
    detected: () => 'Your support email is connected.',
    actions: [{ label: 'Set up email', go: 'email', primary: true }],
  },
  {
    id: 'teammates', minutes: 2, title: 'Invite your team',
    why: 'Everyone answers customers from the same Inbox, so nothing gets missed and no one replies twice.',
    how: [
      ['Click <strong>Invite a teammate</strong>', ''],
      ['Enter their name and email address, then click <strong>Send invite</strong>', 'Choose <strong>Owner</strong> only for people who should manage settings and billing.'],
      ['They open the email and join', 'Each link works once and expires after 7 days. If the button says <strong>Create invite link</strong> instead, your server can’t send email: copy the link and share it with them yourself.'],
    ],
    auto: 'This step checks itself off when you create an invite.',
    detected: () => 'You’ve invited a teammate.',
    actions: [{ label: 'Invite a teammate', go: 'invite', primary: true }],
    manual: 'I work alone',
  },
  {
    id: 'office-hours', minutes: 2, title: 'Set your office hours',
    why: 'Customers see when to expect a reply. Outside your hours, Messenger tells them when you’ll be back.',
    how: [
      ['Click <strong>Set office hours</strong>', ''],
      ['Choose your time zone and the hours you work each day', 'Tip: set Monday, then use <strong>Copy Monday to weekdays</strong>.'],
      ['Click <strong>Save office hours</strong>', 'You can also write the message customers see when you’re away.'],
    ],
    auto: 'This step checks itself off when you save your office hours.',
    detected: () => 'Your office hours are set.',
    actions: [{ label: 'Set office hours', go: 'office-hours', primary: true }],
  },
  {
    id: 'help-article', minutes: 10, title: 'Write your first help article',
    why: 'Help articles answer common questions for you, in your Help Center and right inside Messenger, even when your team is offline.',
    how: [
      ['Click <strong>Write an article</strong>', 'This opens Knowledge. Then click <strong>New article</strong>.'],
      ['Answer a question customers ask often', 'Like “How do I track my order?” or “How do I reset my password?” Short and clear is best.'],
      ['Click <strong>Publish article</strong>', 'Customers can find it right away.'],
    ],
    auto: 'This step checks itself off when you publish a public article.',
    detected: () => 'You’ve published a help article.',
    actions: [{ label: 'Write an article', go: 'knowledge', primary: true }],
  },
  {
    id: 'first-reply', minutes: 2, title: 'Try a test conversation',
    why: 'Send yourself a message to see exactly what customers see, and how fast your replies reach them.',
    how: [
      ['Click <strong>Open Messenger</strong>', 'It opens in a new tab.'],
      ['Send a message, as if you were a customer', 'Use any name and an email address you can check.'],
      ['Come back and reply from Inbox', 'Your reply appears in the Messenger tab within seconds.'],
    ],
    auto: 'This step checks itself off when anyone on your team replies to a conversation.',
    detected: () => 'Your team has replied to a customer.',
    actions: [{ label: 'Open Messenger', preview: true, primary: true }, { label: 'Go to Inbox', go: 'inbox' }],
  },
];

export function initSetupGuide({ api, escape, workspace, setView, openSetting, openAiAgent, notice, renameWorkspace }) {
  const $ = selector => document.querySelector(selector);
  const page = $('#get-started-view');
  const list = $('#get-started-steps');
  const error = $('#get-started-error');
  const count = $('#get-started-count');
  const next = $('#get-started-next');
  const bar = $('#get-started-bar');
  const finished = $('#get-started-finished');
  const hiddenNote = $('#get-started-hidden-note');
  const railGroup = $('#get-started-group');
  const railCount = $('#get-started-remaining');
  const reminder = $('#setup-return');
  let status = null;
  let scope = 0;
  let expanded = null;
  let pending = false;
  let autoOpened = false;

  const current = () => workspace();
  const service = document.documentElement.dataset.serviceName || 'PlentyChat';
  const named = text => text.replaceAll('PlentyChat', service);
  const isOwner = () => current()?.role === 'owner' && current()?.seat !== 'limited';
  const stepStatus = id => status?.steps.find(step => step.id === id);
  const remaining = () => status ? status.steps.filter(step => !step.done && !step.skipped) : [];
  // A step's instructions and buttons can depend on the workspace (the AI agent step on its plan).
  const resolve = value => typeof value === 'function' ? value(status) : value;

  function snippet() {
    const record = current();
    return `<script async src="${location.origin}/embed.js" data-workspace="${record.slug}"></script>`;
  }

  function previewHref() {
    return `/chat?workspace=${encodeURIComponent(current()?.slug ?? '')}`;
  }

  function snippetMarkup() {
    if (current()?.environment === 'developer')
      return '<small>Developer workspaces can’t go on a live website. Use <strong>Preview Messenger</strong> to try it instead.</small>';
    const local = location.protocol !== 'https:'
      ? `<small class="get-started-warning">You’re on a local address. Before you add this to your live website, open ${escape(service)} at its public https:// address and copy the code from there.</small>` : '';
    return `<div class="desk-copy-value"><code id="get-started-snippet">${escape(snippet())}</code>
      <button class="button small" type="button" data-copy-target="get-started-snippet" data-copy-notice="Install code copied."><span class="icon i-copy" aria-hidden="true"></span>Copy code</button></div>${local}`;
  }

  function marker(step, index) {
    if (step.done) return '<span class="get-started-marker" data-state="done" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M4 8.5l2.5 2.5L12 5.5"/></svg></span>';
    if (step.skipped) return '<span class="get-started-marker" data-state="skipped" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M5 8h6"/></svg></span>';
    return `<span class="get-started-marker" aria-hidden="true">${index + 1}</span>`;
  }

  // The company name step asks for the name right here instead of sending the owner to Settings.
  function nameForm() {
    const address = status.workspace?.emailAddress;
    const name = status.workspace?.name;
    const hint = [name && `Right now it’s called <strong>${escape(name)}</strong>.`, address && 'This also sets the address your emails come from.']
      .filter(Boolean).join(' ');
    return `<form class="get-started-name-form" data-setup-name>
      <label>Company name<input name="name" maxlength="70" autocomplete="organization" placeholder="Acme Inc." required></label>
      ${hint ? `<p class="desk-field-hint">${hint}</p>` : ''}
      <p class="form-error" role="alert" hidden></p>
      <button class="button primary" type="submit">Save company name</button>
    </form>`;
  }

  function actionButtons(definition, step) {
    const actions = definition.form && !step.done ? [] : resolve(definition.actions);
    const buttons = actions.map(action => action.preview
      ? `<a class="button${action.primary ? ' primary' : ''}" href="${escape(previewHref())}" target="_blank" rel="noopener">${escape(action.label)}<span class="icon i-external" aria-hidden="true"></span></a>`
      : `<button class="button${action.primary && !step.done ? ' primary' : ''}" type="button" data-setup-go="${definition.id}" data-setup-target="${escape(action.go)}">${escape(action.label)}</button>`);
    const extra = step.detected ? [] : step.choice === 'done'
      ? [`<button class="button ghost" type="button" data-setup-choice="clear" data-setup-step="${definition.id}">Mark as not done</button>`]
      : step.choice === 'skipped'
        ? [`<button class="button ghost" type="button" data-setup-choice="clear" data-setup-step="${definition.id}">Undo skip</button>`]
        : [`<button class="button" type="button" data-setup-choice="done" data-setup-step="${definition.id}">${escape(definition.manual ?? 'Mark as done')}</button>`,
          // Keeping the current name already covers skipping the company name.
          ...definition.form ? [] : [`<button class="button ghost" type="button" data-setup-choice="skipped" data-setup-step="${definition.id}">Skip for now</button>`]];
    return `<div class="get-started-actions">${buttons.join('')}${extra.join('')}</div>`;
  }

  function stepMarkup(definition, index) {
    const step = stepStatus(definition.id);
    const open = expanded === definition.id;
    const label = step.done ? 'Done' : step.skipped ? 'Skipped' : `${definition.minutes} min`;
    const state = step.done ? 'done' : step.skipped ? 'skipped' : 'todo';
    const how = (resolve(definition.how) ?? []).map(([title, detail], position) => `<li><span class="desk-step-marker" aria-hidden="true">${position + 1}</span>
      <div><strong>${title}</strong>${detail === snippetStep ? snippetMarkup() : detail ? `<p>${named(detail)}</p>` : ''}</div></li>`).join('');
    const site = definition.id === 'messenger-install' && status.site ? escape(new URL(status.site.origin).host) : '';
    const naming = { name: escape(status.workspace?.name ?? ''), emailAddress: escape(status.workspace?.emailAddress ?? '') };
    const result = step.detected ? `<p class="desk-setup-check"><strong>Done:</strong> ${definition.detected(site, naming)}</p>`
      : step.choice === 'done' ? '<p class="desk-setup-check"><strong>Done:</strong> You marked this step as done.</p>' : '';
    return `<li class="get-started-step" data-step="${definition.id}" data-state="${state}"${open ? ' data-open' : ''}>
      <h3 class="get-started-step-heading">
        <button type="button" class="get-started-toggle" aria-expanded="${open}" aria-controls="get-started-panel-${definition.id}" data-setup-toggle="${definition.id}">
          ${marker(step, index)}
          <span class="get-started-step-title">${escape(definition.title)}<span class="visually-hidden">, ${escape(label.toLowerCase())}</span></span>
          <span class="get-started-step-meta${step.done ? ' badge badge-success' : step.skipped ? ' badge' : ''}" aria-hidden="true">${escape(label)}</span>
          <span class="icon i-right get-started-chevron" aria-hidden="true"></span>
        </button>
      </h3>
      <div class="get-started-panel" id="get-started-panel-${definition.id}"${open ? '' : ' hidden'}>
        <p class="get-started-why">${escape(named(definition.why))}</p>
        ${result}
        ${step.detected ? '' : definition.form ? (step.done ? '' : nameForm())
          : `<ol class="desk-steps">${how}</ol><p class="get-started-auto">${escape(definition.auto)}</p>`}
        ${actionButtons(definition, step)}
      </div>
    </li>`;
  }

  function renderRail() {
    const show = Boolean(status && isOwner() && !status.hidden);
    railGroup.hidden = !show;
    if (!status) return;
    const left = status.total - status.completed;
    railCount.textContent = left > 0 ? String(left) : '';
    railCount.hidden = left === 0;
    const link = railGroup.querySelector('.nav-link');
    const label = left ? `Get started, ${status.completed} of ${status.total} steps done` : 'Get started, setup complete';
    link.setAttribute('aria-label', label);
    link.title = label;
    railGroup.style.setProperty('--setup-progress', String(Math.round(status.completed / status.total * 100)));
  }

  function renderReminder(view) {
    const saved = readReturn();
    const definition = steps.find(step => step.id === saved?.step);
    const show = Boolean(status && isOwner() && definition && saved.workspace === current()?.id && view !== 'get-started');
    reminder.hidden = !show;
    if (!show) return;
    const index = steps.indexOf(definition);
    const done = stepStatus(definition.id)?.done;
    reminder.querySelector('[data-setup-return-step]').textContent = done
      ? `Step ${index + 1} of ${steps.length} is done. Nice work!`
      : `Step ${index + 1} of ${steps.length}: ${definition.title}`;
    reminder.dataset.state = done ? 'done' : 'todo';
  }

  function render() {
    renderRail();
    if (!status || page.hidden) return;
    const left = remaining();
    count.textContent = `${status.completed} of ${status.total} steps done`;
    bar.setAttribute('aria-valuenow', String(status.completed));
    bar.setAttribute('aria-valuemax', String(status.total));
    bar.style.setProperty('--setup-progress', `${status.completed / status.total * 100}%`);
    const upNext = steps.find(step => step.id === left[0]?.id);
    next.textContent = upNext ? `Up next: ${upNext.title}` : status.completed === status.total ? 'Everything’s set up.' : 'Only skipped steps are left.';
    finished.hidden = status.completed !== status.total;
    hiddenNote.hidden = !status.hidden;
    list.innerHTML = steps.map(stepMarkup).join('');
  }

  function readReturn() {
    try { return JSON.parse(sessionStorage.getItem(returnKey) ?? 'null'); } catch { return null; }
  }

  async function load({ quiet = false } = {}) {
    const record = current();
    if (!record || !isOwner()) { status = null; renderRail(); reminder.hidden = true; return; }
    const requested = ++scope;
    try {
      const previous = status;
      const loaded = await api(`/api/workspaces/${record.id}/setup`);
      if (requested !== scope) return;
      status = loaded;
      const wasDone = id => previous?.steps.find(step => step.id === id)?.done;
      const newlyDone = previous && status.steps.find(step => step.done && !wasDone(step.id));
      if (!expanded || (newlyDone && newlyDone.id === expanded)) expanded = remaining()[0]?.id ?? null;
      error.hidden = true;
      render();
      renderReminder(page.hidden ? null : 'get-started');
    } catch (failure) {
      if (requested !== scope || quiet) return;
      error.textContent = `We couldn’t load your setup steps. ${failure.message}`;
      error.hidden = false;
    }
  }

  async function choose(input) {
    const record = current();
    if (!record || pending) return;
    pending = true;
    try {
      status = await api(`/api/workspaces/${record.id}/setup`, 'PATCH', input);
      if (input.step && input.choice) expanded = remaining()[0]?.id ?? null;
      error.hidden = true;
      render();
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally { pending = false; }
  }

  function go(stepId, target) {
    sessionStorage.setItem(returnKey, JSON.stringify({ workspace: current()?.id, step: stepId }));
    if (target === 'email') setView('email-setup');
    else if (target === 'inbox') setView('inbox');
    else if (target === 'knowledge') setView('knowledge');
    else if (target === 'invite') { setView('team'); document.querySelector('#show-invite')?.click(); }
    else if (target === 'office-hours') openSetting('workspace', 'office-hours');
    else if (target === 'workspace-name') openSetting('workspace', 'workspace-name');
    else if (target === 'billing') openSetting('workspace', 'billing');
    else if (target === 'ai-sources') openAiAgent('sources');
    else if (target === 'ai-settings') openAiAgent('settings');
    else openSetting('channels', target);
  }

  list.addEventListener('submit', async event => {
    const form = event.target.closest('[data-setup-name]');
    if (!form) return;
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    const problem = form.querySelector('.form-error');
    const requested = current();
    button.disabled = true;
    problem.hidden = true;
    try {
      await renameWorkspace(form.elements.name.value);
      if (requested === current()) await load();
    } catch (failure) {
      problem.textContent = failure.message;
      problem.hidden = false;
    } finally { button.disabled = false; }
  });

  list.addEventListener('click', event => {
    const toggle = event.target.closest('[data-setup-toggle]');
    if (toggle) {
      expanded = expanded === toggle.dataset.setupToggle ? null : toggle.dataset.setupToggle;
      render();
      list.querySelector(`[data-setup-toggle="${expanded ?? toggle.dataset.setupToggle}"]`)?.focus();
      return;
    }
    const action = event.target.closest('[data-setup-go]');
    if (action) {
      go(action.dataset.setupGo, action.dataset.setupTarget);
      return;
    }
    const choice = event.target.closest('[data-setup-choice]');
    if (choice) choose({ step: choice.dataset.setupStep, choice: choice.dataset.setupChoice === 'clear' ? null : choice.dataset.setupChoice });
  });

  async function hide() {
    await choose({ hidden: true });
    if (!status?.hidden) return;
    sessionStorage.removeItem(returnKey);
    setView('inbox');
    notice('Setup guide hidden. You can open it again from Settings → Workspace → Setup guide.');
  }
  $('#get-started-hide').addEventListener('click', hide);
  $('#get-started-finish').addEventListener('click', hide);
  $('#get-started-unhide').addEventListener('click', () => choose({ hidden: false }));
  $('#setup-return-open').addEventListener('click', () => setView('get-started'));
  $('#setup-return-close').addEventListener('click', () => {
    sessionStorage.removeItem(returnKey);
    reminder.hidden = true;
  });

  return {
    selectWorkspace() {
      status = null;
      expanded = null;
      autoOpened = false;
      railGroup.hidden = true;
      reminder.hidden = true;
      return load({ quiet: true });
    },
    clear() {
      scope++;
      status = null;
      railGroup.hidden = true;
      reminder.hidden = true;
    },
    // Owners see the guide once per workspace, the first time they land on the Inbox with setup unfinished.
    async firstRun(onInbox) {
      if (autoOpened || !isOwner()) return;
      const record = current();
      if (!status) await load({ quiet: true });
      autoOpened = true;
      if (!status || record !== current() || status.hidden || status.completed === status.total) return;
      if (localStorage.getItem(seenKey(record.id)) || !onInbox()) return;
      setView('get-started');
    },
    open() {
      if (current()) localStorage.setItem(seenKey(current().id), '1');
      sessionStorage.removeItem(returnKey);
      reminder.hidden = true;
      render();
      load();
      page.querySelector('#get-started-title').focus({ preventScroll: true });
    },
    viewChanged(view) {
      if (view === 'get-started' || !isOwner()) return;
      renderReminder(view);
      void load({ quiet: true }).then(() => renderReminder(view));
    },
    refresh() { if (!page.hidden) void load({ quiet: true }); },
  };
}
