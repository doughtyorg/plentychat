const categories = [
  {
    id: 'workspace', label: 'Workspace', icon: 'people', description: 'Name, teammates, ownership, office hours, and billing.',
    settings: [
      ['Setup guide', 'Follow simple step-by-step instructions to finish setting up your workspace.', 'setup-guide', 'get started onboarding checklist wizard install', true],
      ['Workspace name', 'Change your company name. Customers see it on your emails and in Messenger.', '#open-workspace-name', 'rename company brand title email address', true],
      ['Teammates and seats', 'Invite teammates and manage roles, seats, and access.', 'team-members', 'users permissions invitations', true],
      ['Workspace owners', 'Manage ownership and who receives workspace notices.', '#open-workspace-owners', 'admins nominees', true],
      ['Office hours', 'Set working hours, reply estimates, and an out-of-office message.', '#edit-office-hours', 'schedule timezone availability away messenger', true],
      ['Billing and usage', 'View usage, invoices, and budget alerts.', 'billing', 'subscription renewal charges', true],
      ['Deployment location', 'Check where your workspace is hosted.', 'deployment', 'region residency migration backup rehearsal', true],
      ['Create workspace', 'Create a live or developer workspace.', '#new-workspace', 'workspaces environment sandbox'],
      ['Delete workspace', 'Review how to permanently delete this workspace.', '#open-workspace-removal', 'remove deletion', true],
    ],
  },
  {
    id: 'channels', label: 'Channels', icon: 'chat', description: 'Email, Messenger, SMS, and mobile.',
    settings: [
      ['Email setup', 'Connect your support email and check incoming and outgoing mail.', 'email', 'smtp imap support address signature forward reply reminders fallback'],
      ['Install Messenger', 'Get the chat widget snippet and control who sees the launcher.', '#widget-setup', 'widget setup embed launcher visibility help search'],
      ['Messenger brands', 'Manage the appearance and branding of the chat widget.', 'brands', 'theme color logo storefront powered by bettercom hide branding', true],
      ['Messenger Home', 'Set up the welcome screen and its cards.', 'messenger-home', 'visitor welcome appearance app cards', true],
      ['Messenger languages', 'Choose the languages customers can use in Messenger.', 'messenger-languages', 'translation localization locale override', true],
      ['Closed chat replies', 'Set how long customers can reopen a closed Messenger chat.', '#open-messenger-reply-window', 'reply window limit reopen follow-up visitors', true],
      ['Messenger calls', 'Let customers request calls, and set up the browser phone line and call recording.', 'calls', 'phone voice audio call consent menu request button icon browser support line recordings', true],
      ['SMS preferences', 'Manage text message topics and consent.', 'sms', 'subscriptions opt-in audience', true],
      ['Facebook & Instagram', 'Answer Facebook Messenger and Instagram messages in your Inbox.', 'meta-channels', 'meta facebook messenger instagram dm direct messages social page story', true],
      ['Channel relays', 'Connect messaging services to Inbox.', 'relays', 'slack teams telegram discord facebook instagram whatsapp', true],
      ['Mobile onboarding', 'Customize the welcome screens and permissions for mobile.', 'mobile-onboarding', 'native ios carousel', true],
      ['Native push test', 'Test a mobile push notification.', 'mobile-push', 'ios campaign simulator destination', true],
    ],
  },
  {
    id: 'inbox', label: 'Inbox', icon: 'inbox', description: 'Team queues, assignments, and conversation controls.',
    settings: [
      ['Team inboxes', 'Manage shared inboxes and team membership.', 'team-inboxes', 'queues groups', true],
      ['Automatic routing', 'Control how work is assigned to teammates.', '#edit-inbox-routing', 'assignments balanced round robin capacity skills', true],
      ['SLA policies', 'Set response and resolution targets.', '#edit-sla-policies', 'deadline response service level pause', true],
      ['Conversation fields', 'Add custom fields to capture details about conversations.', '#open-conversation-fields', 'attributes issue type', true],
      ['Undo send', 'Choose how long teammates can cancel a sent reply.', '#open-undo-send', 'delay hold replies', true],
      ['Ticket types', 'Manage the types of tickets available to teammates.', 'ticket-types', 'helpdesk case types', true],
      ['Workload dashboard', 'Review team workload and adjust its metrics.', '#open-inbox-workload', 'volume dashboard thresholds queues', true],
    ],
  },
  {
    id: 'people-data', label: 'People & data', icon: 'user', description: 'Contact fields, tracking, imports, and exports.',
    settings: [
      ['Import from Intercom', 'Bring over conversations, contacts, companies, knowledge base, saved replies, tickets, and sequences from Intercom.', 'intercom-import', 'intercom migrate import conversations sequences series knowledge articles macros contacts companies tickets', true],
      ['People attributes', 'Manage the custom fields on contact profiles.', 'people-attributes', 'people contacts user profile custom data fields'],
      ['Contact tags', 'Manage tags on contacts.', '#open-contact-tags', 'taxonomy archives labels', true],
      ['Qualification fields', 'Choose what information to capture about leads.', '#open-qualification-settings', 'prospect company attributes', true],
      ['Custom objects', 'Define records you can link to contacts.', 'custom-objects', 'shipment order relationship data', true],
      ['Event tracking', 'Find the event setup instructions and manage the event key.', '#show-event-setup', 'tracking web sdk server events api'],
      ['Historical import', 'Bring in past conversations and cases.', '#open-historical-import', 'migrate archive json', true],
      ['Contact exports', 'Review previous contact export jobs.', '#contact-export-history', 'csv download'],
      ['Report archive', 'Configure archives for conversations and teammate activity.', 'report-archive', 'export bucket data', true],
    ],
  },
  {
    id: 'knowledge', label: 'Knowledge', icon: 'book', description: 'Help Centers, knowledge sources, and the Articles API.',
    settings: [
      ['Help Centers', 'Manage Help Center appearance, publishing, and domains.', 'help-centers', 'branding collections public help custom hostname'],
      ['Knowledge sources', 'Bring articles in from other knowledge bases.', 'knowledge-sources', 'import wiki zendesk mirror sync', true],
      ['Dynamic content', 'Manage reusable content for articles.', '#kb-open-dynamic-content', 'snippets overrides languages', true],
      ['Articles API', 'Manage credentials for article integrations.', 'articles-api', 'export content credentials html', true],
    ],
  },
  {
    id: 'integrations', label: 'Integrations', icon: 'code', description: 'Messenger apps and connections to other tools.',
    settings: [
      ['Claude connector', 'Connect Claude to set up new websites, ecommerce stores, iOS apps, Getting Started steps, and full Intercom migrations.', 'claude-connector', 'claude mcp connector ai onboarding setup migrate intercom shopify ios website', true],
      ['Messenger apps', 'Manage apps available in Messenger.', 'messenger-apps', 'catalog install scheduling appointments bookings', true],
      ['Data connectors', 'Connect workflows and support tools to external data.', 'data-connectors', 'credential authorization json request lookup map fields', true],
      ['Event webhooks', 'Subscribe external systems to workspace events.', 'webhooks', 'integration endpoints deliveries signing', true],
      ['Test app access', 'Review and revoke test app installations.', 'demo-oauth', 'demo oauth application permissions', true],
    ],
  },
  {
    id: 'security', label: 'Security', icon: 'check', description: 'Sign-in, access controls, attachments, and audit history.',
    settings: [
      ['Security health check', 'Review workspace protection settings.', 'security-review', 'recommendations authentication', true],
      ['Access controls', 'Set session lifetime and network or API restrictions.', 'security-policy', 'ip address allowlist timeouts', true],
      ['SCIM provisioning', 'Manage directory provisioning, group mappings, and seats.', 'scim', 'identity provider tenant bearer group roles', true],
      ['SAML single sign-on', 'Configure your identity provider and SSO.', 'saml', 'authentication enterprise certificate', true],
      ['Content redaction', 'Control how sensitive values are masked.', 'security-redaction', 'data privacy redact numbers patterns', true],
      ['Campaign audience restrictions', 'Control who can send campaigns and who can receive them.', 'security-audience', 'outbound roles members country allowlist', true],
      ['Email attachments', 'Choose which files Inbox accepts with incoming email.', 'security-attachments', 'policy files documents quarantine', true],
      ['Messenger uploads', 'Manage chat attachment access and file types.', 'security-chat-uploads', 'attachments file permission quarantine images pdf', true],
      ['Teammate activity log', 'See who changed workspace settings and when.', 'security-audit', 'audit history actions', true],
    ],
  },
  {
    id: 'personal', label: 'Personal', icon: 'user', description: 'Your appearance, Inbox preferences, and sign-in.',
    settings: [
      ['Account', 'See your name and sign-in email, and change your password.', '#open-account-settings', 'profile email address password login username handle'],
      ['Profile picture', 'Upload your photo for Inbox, Messenger, and Help Center articles.', '#open-profile-picture', 'avatar photo picture image portrait'],
      ['Notifications', 'Choose which Inbox events trigger desktop alerts.', '#open-notification-settings', 'desktop sounds preferences alerts'],
      ['Availability', 'Set whether you’re available to receive new conversations.', '#open-inbox-routing', 'away online status routing'],
      ['Personalize Inbox', 'Pin the queues and composer shortcuts you use most.', 'inbox-preferences', 'layout shortcuts customize saved views'],
      ['Messenger display name', 'Set the name customers see beside your Messenger replies.', '#open-messenger-agent-profile', 'alias sender author identity teammate'],
      ['Two-factor sign-in', 'Manage your authenticator app and recovery codes.', '#open-account-totp', '2fa mfa security'],
      ['Connect Google account', 'Link Google to your PlentyChat sign-in.', '#open-account-google', 'oauth profile login'],
    ],
  },
];

const settingDialogs = {
  billing: 'workspace-billing-dialog', deployment: 'deployment-location-dialog',
  'messenger-home': 'messenger-home-dialog', 'messenger-languages': 'messenger-language-dialog',
  calls: 'call-operations', sms: 'sms-preferences-dialog', relays: 'channel-relays-dialog', 'meta-channels': 'meta-channels-dialog',
  'mobile-onboarding': 'mobile-onboarding-dialog', 'mobile-push': 'mobile-notification-dialog',
  'people-attributes': 'attributes-manager', 'custom-objects': 'custom-object-settings', 'report-archive': 'report-archive-dialog',
  'intercom-import': 'intercom-import-dialog',
  'knowledge-sources': 'kb-sources-dialog', 'articles-api': 'articles-api-dialog',
  'claude-connector': 'claude-connector-dialog', 'messenger-apps': 'messenger-apps-dialog', 'data-connectors': 'data-connectors-dialog', webhooks: 'event-webhooks-dialog',
  'demo-oauth': 'demo-oauth-dialog', scim: 'workspace-scim-dialog', saml: 'workspace-saml-dialog',
  '#open-workspace-owners': 'workspace-owners-dialog',
  '#open-workspace-name': 'workspace-name-dialog', '#new-workspace': 'create-workspace-dialog', '#open-workspace-removal': 'workspace-removal-dialog',
  '#widget-setup': 'setup-dialog', '#open-messenger-reply-window': 'messenger-reply-window',
  '#edit-inbox-routing': 'inbox-routing-dialog', '#open-inbox-routing': 'inbox-routing-dialog',
  '#edit-sla-policies': 'sla-policies-dialog', '#open-conversation-fields': 'conversation-fields-dialog',
  '#open-undo-send': 'undo-send-dialog', '#open-inbox-workload': 'inbox-workload-dialog',
  '#open-contact-tags': 'contact-tags-dialog', '#open-qualification-settings': 'qualification-settings-dialog',
  '#show-event-setup': 'event-setup-dialog', '#open-historical-import': 'historical-import-dialog',
  '#contact-export-history': 'contact-export-dialog', '#kb-open-dynamic-content': 'kb-dynamic-content-dialog',
  '#open-notification-settings': 'notification-settings-dialog', '#open-messenger-agent-profile': 'messenger-agent-dialog',
  '#open-account-settings': 'account-settings-dialog',
  '#open-profile-picture': 'profile-picture-dialog',
  '#open-account-totp': 'account-totp-dialog', '#open-account-google': 'account-google-dialog',
};
const settingId = target => target.replace(/^#(?:(?:open|edit|show)-)?/, '');

export function showSettingsEditor(dialog) {
  if (dialog.parentElement.id === 'workspace-settings-editor') dialog.show();
  else dialog.showModal();
}

export function initWorkspaceSettings({ path, emailPath, escape, workspace, restore, actions }) {
  const $ = selector => document.querySelector(selector);
  const page = $('#settings-view');
  const navigation = $('#settings-navigation');
  const breadcrumbs = $('#settings-breadcrumbs');
  const categoryCrumb = $('#settings-parent-crumb');
  const categoryLink = categoryCrumb.querySelector('a');
  const currentCrumb = $('#settings-current-crumb');
  const destinationBreadcrumbs = $('#settings-destination-breadcrumbs');
  const destinationCategory = $('#settings-destination-category');
  const destinationLabel = $('#settings-destination-label');
  const search = $('#workspace-settings-search');
  const results = $('#workspace-settings-results');
  const editor = $('#workspace-settings-editor');
  const editorError = editor.querySelector('.form-error');
  const brandPage = $('#messenger-brands-page');
  const heading = $('#settings-page-heading');
  const description = $('#settings-page-description');
  const status = $('#settings-search-status');
  const preferences = $('#settings-preferences');
  const rows = [...preferences.querySelectorAll('[data-setting-preference]')];
  let visibleSettings = [];
  let activeSetting = null;

  function allowed([, , target, , ownerOnly], record) {
    if (ownerOnly && record.role !== 'owner') return false;
    if (target === 'calls') return Boolean(record.calls);
    if (target === 'webhooks') return Boolean(record.eventWebhooks);
    if (target === 'data-connectors') return Boolean(record.dataConnectors);
    if (target === '#open-workspace-removal') return record.id !== 1;
    if (target === 'demo-oauth') return record.environment === 'developer';
    if (target === 'relays') return record.environment !== 'developer';
    if (target === 'meta-channels') return Boolean(record.metaChannels) && record.environment !== 'developer';
    if (target === '#open-account-google' || target === '#open-account-totp') return !$(target).hidden;
    return true;
  }

  function categoryPath(id) {
    return id ? `${path}?section=${id}` : path;
  }

  function settingPath(category, target) {
    if (target === 'email') return emailPath;
    if (target === 'setup-guide') return '/desk?view=get-started';
    return `${categoryPath(category)}&setting=${settingId(target)}`;
  }

  function sectionLink(id, label, icon, current) {
    return `<a href="${categoryPath(id)}" data-settings-section="${id}"${current ? ' aria-current="page"' : ''}>
      <span class="icon i-${icon}" aria-hidden="true"></span><span>${escape(label)}</span></a>`;
  }

  function settingList(category, settings) {
    return `<div class="settings-list">${settings.map(entry => {
      const [label, detail, target] = entry;
      const index = visibleSettings.push({ category, entry }) - 1;
      return `<a class="settings-row" href="${escape(settingPath(category, target))}" data-workspace-setting="${index}">
        <span><strong>${escape(label)}</strong><small>${escape(detail)}</small></span><span class="icon i-right" aria-hidden="true"></span></a>`;
    }).join('')}</div>`;
  }

  function settingsOverview(available) {
    return available.map(category => `<section class="settings-overview-group" data-category="${category.id}">
      <header><h3>${escape(category.label)}</h3><a href="${categoryPath(category.id)}" data-settings-section="${category.id}">View all <span class="icon i-right" aria-hidden="true"></span></a></header>
      <div class="settings-overview">${category.settings.slice(0, 3).map(entry => {
        const [label, detail, target] = entry;
        const index = visibleSettings.push({ category: category.id, entry }) - 1;
        return `<a class="settings-card" href="${escape(settingPath(category.id, target))}" data-workspace-setting="${index}">
          <span class="settings-card-icon" aria-hidden="true"><span class="icon i-${category.icon}"></span></span>
          <span><strong>${escape(label)}</strong><small>${escape(detail)}</small></span>
        </a>`;
      }).join('')}</div>
    </section>`).join('');
  }

  function render(entry) {
    const record = workspace();
    if (!record) return;
    const available = categories.map(category => ({
      ...category, settings: category.settings.filter(entry => allowed(entry, record)),
    })).filter(category => category.settings.length);
    const selected = new URLSearchParams(location.search).get('section');
    const category = available.find(item => item.id === selected);
    const terms = search.value.normalize('NFKC').toLowerCase().trim().split(/\s+/).filter(Boolean);
    const searching = terms.length > 0;
    const matches = text => terms.every(term => text.toLowerCase().includes(term));
    visibleSettings = [];

    const nav = sectionLink('', 'Overview', 'panel', !category && !searching) +
      available.map(item => sectionLink(item.id, item.label, item.icon, !searching && category?.id === item.id)).join('');
    if (navigation.innerHTML !== nav) navigation.innerHTML = nav;
    const title = entry?.[0] ?? (searching ? 'Search results' : category?.label);
    breadcrumbs.hidden = !title;
    categoryCrumb.hidden = !entry;
    if (entry && category) {
      categoryLink.href = categoryPath(category.id);
      categoryLink.textContent = category.label;
    }
    currentCrumb.textContent = title || '';
    heading.textContent = title || 'Settings overview';
    document.title = `${heading.textContent} · ${document.documentElement.dataset.serviceName}`;
    description.textContent = entry?.[1] ?? category?.description ?? '';
    description.hidden = searching || !category;
    results.hidden = Boolean(entry);
    if (entry) {
      preferences.hidden = status.hidden = true;
      return;
    }
    for (const row of rows) row.hidden = searching ? !matches(row.dataset.settingPreference) : category?.id !== 'personal';
    const matchingPreferences = rows.filter(row => !row.hidden).length;
    preferences.hidden = !matchingPreferences;

    if (searching) {
      results.innerHTML = available.map(item => {
        const settings = item.settings.filter(([label, detail, , keywords]) => matches(`${item.label} ${label} ${detail} ${keywords}`));
        return settings.length ? `<section><h3>${escape(item.label)}</h3>${settingList(item.id, settings)}</section>` : '';
      }).join('');
      const count = matchingPreferences + visibleSettings.length;
      status.textContent = count ? `${count} ${count === 1 ? 'setting matches' : 'settings match'} your search.` : 'No settings match your search.';
    } else if (category) {
      results.innerHTML = settingList(category.id, category.settings);
    } else {
      results.innerHTML = settingsOverview(available);
    }
    status.hidden = !searching;
  }

  function show(index) {
    const setting = visibleSettings[index];
    const record = workspace();
    if (!record || !setting || !allowed(setting.entry, record)) return;
    navigate(setting.category, setting.entry[2]);
  }

  function navigate(category, target, state) {
    if (target === 'email' || target === 'setup-guide') { actions[target](); return; }
    const destination = settingPath(category, target);
    if (location.pathname + location.search === destination) return;
    if (search.value) history.replaceState({ ...history.state, settingsSearch: search.value }, '');
    history.pushState({ openedSetting: destination, ...state }, '', destination);
    open();
  }

  function showSetting(category, target) {
    const dialogId = target.startsWith('security-') ? 'workspace-security-dialog' : settingDialogs[target];
    const dialog = dialogId && document.getElementById(dialogId);
    const opening = { category, target, dialog, url: location.pathname + location.search };
    activeSetting = opening;
    if (dialog) {
      if (dialog.open) dialog.close();
      const home = document.createComment('Settings editor');
      dialog.before(home);
      opening.home = home;
      opening.label = dialog.getAttribute('aria-labelledby');
      opening.description = dialog.getAttribute('aria-describedby');
      dialog.removeAttribute('aria-labelledby');
      dialog.removeAttribute('aria-describedby');
      dialog.setAttribute('role', 'presentation');
      if (opening.description) editor.setAttribute('aria-describedby', opening.description);
      editor.dataset.category = category;
      editor.hidden = false;
      editorError.hidden = true;
      editor.append(dialog);
    }
    if (actions[target]) {
      const isCurrent = () => activeSetting === opening;
      const result = actions[target]({ isCurrent, securityField: history.state?.securityField });
      if (dialog) Promise.resolve(result).catch(error => {
        if (!isCurrent()) return;
        editorError.textContent = error.message;
        editorError.hidden = false;
      });
    }
    else $(target).click();
  }

  function close() {
    const { dialog, home, label, description } = activeSetting ?? {};
    activeSetting = null;
    destinationBreadcrumbs.hidden = true;
    editor.hidden = true;
    if (dialog?.open) dialog.close();
    if (home) {
      dialog.removeAttribute('role');
      if (label) dialog.setAttribute('aria-labelledby', label);
      if (description) dialog.setAttribute('aria-describedby', description);
      editor.removeAttribute('aria-describedby');
      home.replaceWith(dialog);
    }
    if (!brandPage.hidden) actions.closeBrands();
  }

  function showDestination(emailFromSettings) {
    const target = emailFromSettings ? 'email' : activeSetting?.target;
    const categoryId = emailFromSettings ? 'channels' : activeSetting?.category;
    const category = categories.find(item => item.id === categoryId);
    const entry = category?.settings.find(item => item[2] === target);
    destinationBreadcrumbs.hidden = !entry;
    if (!entry) return;
    destinationCategory.href = categoryPath(category.id);
    destinationCategory.textContent = category.label;
    destinationLabel.textContent = entry[0];
  }

  document.addEventListener('close', event => {
    if (event.target !== activeSetting?.dialog || event.target.open) return;
    const { category, url } = activeSetting;
    close();
    if (location.pathname + location.search !== url) return;
    if (history.state?.openedSetting === url) history.back();
    else {
      history.replaceState(null, '', categoryPath(category));
      restore();
    }
  }, true);

  function followLink(event) {
    const section = event.target.closest('[data-settings-section]');
    const setting = event.target.closest('[data-workspace-setting]');
    if (event.defaultPrevented || (!section && !setting) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (section) {
      const destination = section.getAttribute('href');
      if (location.pathname + location.search !== destination) history.pushState(null, '', destination);
      else if (history.state?.settingsSearch) history.replaceState(null, '');
      if (event.currentTarget === destinationBreadcrumbs) restore();
      else open();
    } else show(Number(setting.dataset.workspaceSetting));
  }
  page.addEventListener('click', followLink);
  editor.addEventListener('click', event => {
    const control = event.target.closest('[data-security-tab], [data-security-setting]');
    if (!control || activeSetting?.category !== 'security') return;
    const target = 'security-' + (control.dataset.securityTab ?? 'policy');
    event.preventDefault();
    event.stopPropagation();
    navigate('security', target, { securityField: control.dataset.securitySetting });
  }, true);
  destinationBreadcrumbs.addEventListener('click', followLink);
  $('#workspace-settings-search-form').addEventListener('submit', event => {
    event.preventDefault();
    const match = results.querySelector('[data-workspace-setting]');
    if (match) show(Number(match.dataset.workspaceSetting));
    else preferences.querySelector('[data-setting-preference]:not([hidden]) select')?.focus();
  });
  search.addEventListener('input', () => {
    if (!activeSetting) { render(); return; }
    history.pushState({ settingsSearch: search.value }, '', categoryPath(activeSetting.category));
    open();
    search.focus();
  });

  function open() {
    close();
    const record = workspace();
    const query = new URLSearchParams(location.search);
    const selected = categories.find(item => item.id === query.get('section'));
    const id = query.get('setting');
    const entry = record && id && selected?.settings.find(candidate => !['email', 'setup-guide'].includes(candidate[2]) &&
      settingId(candidate[2]) === id && allowed(candidate, record));
    if (id && !entry) history.replaceState(null, '', categoryPath(selected?.id));
    search.value = history.state?.settingsSearch || '';
    render(entry);
    page.scrollTop = 0;
    $('.settings-content').scrollTop = 0;
    navigation.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (entry) showSetting(selected.id, entry[2]);
    if (!page.hidden) heading.focus({ preventScroll: true });
  }

  return { open, close, showDestination, focusSearch: () => search.focus() };
}
