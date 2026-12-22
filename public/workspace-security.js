import { showSettingsEditor } from './workspace-settings.js';
export function initWorkspaceSecurity({ api, escape, notice }) {
  const dialog = document.querySelector('#workspace-security-dialog');
  const content = document.querySelector('#workspace-security-content');
  const error = document.querySelector('#workspace-security-error');
  const opener = document.querySelector('#open-workspace-security');
  const tabs = [...dialog.querySelectorAll('[data-security-tab]')];
  let workspace;
  let revision = 0;
  let mode = 'review';
  let auditQuery = '';
  const path = () => `/api/workspaces/${workspace.id}/workspace-security`;
  const utc = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });

  function setError(message = '') {
    error.textContent = message;
    error.hidden = !message;
  }

  const footer = label => `<footer class="settings-section-footer"><button class="button primary" type="submit">${label}</button></footer>`;
  const header = (title, detail) => `<header class="settings-section-header"><div><h3>${title}</h3>${detail ? `<p>${detail}</p>` : ''}</div></header>`;
  const typeOptions = (types, allowed) => `<div class="security-type-grid">${Object.entries(types).map(([type, label]) => `<label class="security-type-option">
        <input type="checkbox" name="type" value="${escape(type)}" ${allowed.includes(type) ? 'checked' : ''}><span>${escape(label)}</span></label>`).join('')}</div>`;

  function showReview({ checks }) {
    const enabled = checks.filter(check => check.active).length;
    content.innerHTML = `<section class="settings-section security-review">
      <header class="settings-section-header"><div><h3>${enabled} of ${checks.length} protections enabled</h3>
        <p>Review each recommendation and configure the protections that are still off.</p></div>
        <progress class="security-review-progress" max="${checks.length}" value="${enabled}" aria-label="Protections enabled"></progress></header>
      <ul class="security-checklist">${checks.map(check => `<li class="security-check" data-active="${check.active}">
        <span class="security-check-icon" aria-hidden="true"></span>
        <div><h4>${escape(check.title)}</h4><p>${escape(check.detail)}</p></div>
        <span class="security-check-status badge ${check.active ? 'green' : 'yellow'}" data-active="${check.active}">${check.active ? 'Enabled' : 'Review'}</span>
        <button class="button small" type="button" data-security-setting="${escape(check.id)}" aria-label="Configure ${escape(check.title.toLowerCase())}">Configure</button>
      </li>`).join('')}</ul>
    </section>`;
  }

  function showPolicy(policy, focus) {
    content.innerHTML = `<form class="desk-form settings-section" id="access-policy-form">
      ${header('Sessions', 'Limit how long a desk sign-in lasts.')}
      <label class="security-narrow-field">Maximum desk session (minutes)<input name="sessionMinutes" type="number" min="1" max="20160" value="${escape(policy.sessionMinutes)}" required></label>
      <p class="security-guidance">This limit is measured from sign-in. Teammates can sign in again when their session expires.</p>
      <div class="settings-subheading"><h4>Network allowlists</h4></div>
      <div class="settings-form-grid">
        <label><span id="desk-networks-label">Desk network allowlist</span><textarea name="deskNetworks" aria-labelledby="desk-networks-label" rows="4" spellcheck="false" placeholder="203.0.113.0/24">${escape(policy.deskNetworks.join('\n'))}</textarea></label>
        <label><span id="api-networks-label">Server API network allowlist</span><textarea name="apiNetworks" aria-labelledby="api-networks-label" rows="4" spellcheck="false" placeholder="2001:db8::/32">${escape(policy.apiNetworks.join('\n'))}</textarea></label>
      </div>
      <p class="security-guidance">Enter one IPv4 or IPv6 address or CIDR network per line. An empty list allows access from any network. PlentyChat uses the source address on the server connection.</p>
      ${footer('Save access controls')}
    </form>`;
    if (['sessionMinutes', 'deskNetworks', 'apiNetworks'].includes(focus))
      content.querySelector('#access-policy-form').elements.namedItem(focus).focus();
  }

  function showAudit({ rows, next }) {
    content.innerHTML = `<section class="settings-section security-audit">
      <form id="teammate-audit-search" class="security-audit-search">
      <label class="search-field"><span class="icon i-search" aria-hidden="true"></span><input type="search" name="q" aria-label="Search teammate activity" placeholder="Search teammate activity" maxlength="160" value="${escape(auditQuery)}"></label>
      <button class="button" type="submit">Search</button>
    </form>${rows.length ? `<div class="security-audit-table desk-table-wrap"><table><thead><tr><th scope="col">When (UTC)</th><th scope="col">Actor</th><th scope="col">Action</th><th scope="col">Teammate or setting</th><th scope="col">Details</th></tr></thead><tbody>
      ${rows.map(row => `<tr><td><time datetime="${new Date(row.occurredAt).toISOString()}">${escape(utc.format(row.occurredAt))}</time></td>
        <td class="security-audit-actor">${escape(row.actor)}</td><td><span class="badge">${escape(row.action)}</span></td><td>${escape(row.subject)}</td><td class="security-audit-detail">${escape(row.detail)}</td></tr>`).join('')}
    </tbody></table></div>` : `<div class="desk-empty security-audit-empty"><span class="desk-empty-icon" aria-hidden="true"><span class="icon i-clock"></span></span>
      <h3>No matching teammate activity</h3><p>${auditQuery ? 'Try a different search term.' : 'Changes teammates make to workspace settings appear here.'}</p></div>`}
    ${next ? `<div class="security-audit-more"><button class="button" type="button" data-audit-before="${next}">Older activity</button></div>` : ''}</section>`;
  }

  function readRedaction(form) {
    return { cards: form.elements.cards.checked, socialSecurity: form.elements.socialSecurity.checked,
      rules: [...form.querySelectorAll('[data-redaction-rule]')].map(field => ({
        name: field.querySelector('[name="ruleName"]').value,
        type: field.querySelector('[name="type"]').value,
        value: field.querySelector('[name="match"]').value,
        enabled: field.querySelector('[name="enabled"]').checked,
      })) };
  }

  function showRedaction(policy, focus) {
    content.innerHTML = `<form class="desk-form settings-section" id="content-redaction-form">
      ${header('Built-in patterns', 'Enabled rules mask matches in new conversation text before it is saved. Previously saved messages and files are outside these rules.')}
      <div class="settings-toggle-list">
        <label class="settings-toggle-row"><span>Payment card numbers<small>Keep the last four digits visible.</small></span><input name="cards" type="checkbox" class="settings-switch" ${policy.cards ? 'checked' : ''}></label>
        <label class="settings-toggle-row"><span>US Social Security numbers<small>Mask the whole number.</small></span><input name="socialSecurity" type="checkbox" class="settings-switch" ${policy.socialSecurity ? 'checked' : ''}></label>
      </div>
      <div class="settings-subheading"><h4>Custom rules</h4><span class="badge">${policy.rules.length} / 10</span></div>
      ${policy.rules.length ? '' : '<p class="settings-inline-empty">No custom rules yet. Add one to mask your own identifiers.</p>'}
      ${policy.rules.map((rule, index) => `<fieldset class="security-redaction-rule" data-redaction-rule>
        <legend>Custom rule ${index + 1}</legend>
        <label>Name<input name="ruleName" value="${escape(rule.name)}" maxlength="100" required></label>
        <label>Rule type<select name="type">
          <option value="prefix" ${rule.type === 'prefix' ? 'selected' : ''}>Identifier after prefix</option>
          <option value="literal" ${rule.type === 'literal' ? 'selected' : ''}>Exact text</option>
        </select></label>
        <label>Match text<input name="match" value="${escape(rule.value)}" maxlength="120" autocomplete="off" required></label>
        <div class="security-redaction-rule-footer">
          <label class="security-inline-switch"><input name="enabled" type="checkbox" class="settings-switch" ${rule.enabled ? 'checked' : ''}><span>Enabled</span></label>
          <button class="button small danger-button" type="button" data-remove-redaction="${index}">Remove rule</button>
        </div>
      </fieldset>`).join('')}
      <p class="security-guidance">For an identifier after a prefix, enter a label such as <code>account-id=</code>. The rule masks the following letters, numbers, dots, underscores, and hyphens. Use a prefix to protect variable values without adding them to Settings.</p>
      <footer class="settings-section-footer">
        <button class="button" type="button" data-add-redaction ${policy.rules.length >= 10 ? 'disabled' : ''}>Add custom rule</button>
        <button class="button primary" type="submit">Save redaction rules</button>
      </footer>
    </form>`;
    if (focus !== undefined) content.querySelectorAll('[name="ruleName"]')[focus]?.focus();
  }

  function showAudiencePolicy(policy) {
    content.innerHTML = `<form class="desk-form settings-section" id="campaign-audience-policy">
      ${header('Member campaign audiences', 'Campaigns written by workspace Members can reach only contacts with an allowed location. The restriction applies when previewing and when delivering the campaign.')}
      <label class="security-narrow-field">Contact location field<select name="field">
        <option value="region" ${policy.field === 'region' ? 'selected' : ''}>Region</option>
        <option value="country" ${policy.field === 'country' ? 'selected' : ''}>Country</option>
      </select></label>
      <label><span id="audience-values-label">Allowed locations</span><textarea name="values" aria-labelledby="audience-values-label" rows="5" spellcheck="false">${escape(policy.values.join('\n'))}</textarea></label>
      <p class="security-guidance">Enter a contact location per line. An empty list removes the restriction.</p>
      ${footer('Save audience restrictions')}
    </form>`;
  }

  function showAttachmentPolicy(policy) {
    content.innerHTML = `<form class="desk-form settings-section" id="inbound-attachment-policy">
      <input type="hidden" name="revision" value="${policy.revision}">
      ${header('Allowed inbound email file types', 'Files of other types are quarantined when they arrive with incoming email.')}
      <fieldset class="security-type-fieldset"><legend class="visually-hidden">Allowed inbound email file types</legend>
      ${typeOptions(policy.types, policy.allowed)}
      </fieldset><p class="security-guidance">PlentyChat checks the file type and its contents. Quarantined files cannot be downloaded from the Inbox.</p>
      ${footer('Save attachment policy')}
    </form>`;
  }

  function showChatUploads(policy) {
    const segments = [...policy.segments];
    if (policy.segment && !segments.some(segment => segment.id === policy.segment))
      segments.push({ id:policy.segment, name:'Unavailable segment' });
    content.innerHTML = `<form class="desk-form settings-section" id="chat-upload-policy"><input type="hidden" name="revision" value="${policy.revision}">
      ${header('Who can upload', 'Choose which Messenger visitors can attach images and PDFs.')}
      <label class="security-narrow-field">Upload audience<select name="segment"><option value="">All Messenger visitors</option>${segments.map(segment =>
        `<option value="${escape(segment.id)}" ${segment.id===policy.segment ? 'selected' : ''}>${escape(segment.name)}</option>`).join('')}</select></label>
      <p class="security-guidance">A saved segment limits new uploads to signed-in customers who match it. Everyone can still send text.</p>
      <div class="settings-subheading"><h4>Allowed Messenger file types</h4></div>
      <fieldset class="security-type-fieldset"><legend class="visually-hidden">Allowed Messenger file types</legend>${typeOptions(policy.types, policy.allowed)}
      </fieldset><p class="security-guidance">Inbox shows the status of each file. Quarantined files cannot be downloaded.</p>
      ${footer('Save Messenger upload policy')}</form>`;
  }

  async function open(panel = 'review', focus, before) {
    if (workspace?.role !== 'owner') return;
    const current = ++revision;
    mode = panel;
    tabs.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.securityTab === mode)));
    if (!dialog.open) showSettingsEditor(dialog);
    setError();
    content.innerHTML = '<p class="settings-loading">Loading workspace security…</p>';
    const suffix = { review: '/review', policy: '', redaction: '/redaction', audience: '/audiences', attachments: '/attachments', 'chat-uploads': '/chat-uploads',
      audit: `/audit?${new URLSearchParams({ q: auditQuery, ...(before && { before }) })}` }[mode];
    try {
      const result = await api(path() + suffix);
      if (current !== revision || !dialog.open) return;
      if (panel === 'review') showReview(result);
      else if (panel === 'policy') showPolicy(result, focus);
      else if (panel === 'redaction') showRedaction(result);
      else if (panel === 'audience') showAudiencePolicy(result);
      else if (panel === 'attachments') showAttachmentPolicy(result);
      else if (panel === 'chat-uploads') showChatUploads(result);
      else showAudit(result);
    } catch (problem) {
      if (current !== revision) return;
      content.innerHTML = '';
      setError(problem.message);
    }
  }

  opener.addEventListener('click', () => open());
  dialog.addEventListener('close', () => { if (!dialog.open) revision++; });
  tabs.forEach(button => button.addEventListener('click', () => open(button.dataset.securityTab)));
  content.addEventListener('click', event => {
    const setting = event.target.closest('[data-security-setting]');
    if (setting) open('policy', setting.dataset.securitySetting);
    const older = event.target.closest('[data-audit-before]');
    if (older) open('audit', undefined, older.dataset.auditBefore);
    const addRule = event.target.closest('[data-add-redaction]');
    const removeRule = event.target.closest('[data-remove-redaction]');
    if (addRule || removeRule) {
      const policy = readRedaction(event.target.closest('form'));
      if (addRule) {
        policy.rules.push({ name: '', type: 'prefix', value: '', enabled: true });
        showRedaction(policy, policy.rules.length - 1);
      } else {
        policy.rules.splice(Number(removeRule.dataset.removeRedaction), 1);
        showRedaction(policy);
        content.querySelector('[data-add-redaction]').focus();
      }
    }
  });
  content.addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.target;
    if (mode === 'audit') {
      auditQuery = form.elements.q.value.trim();
      return open('audit');
    }
    if (!['policy', 'redaction', 'audience', 'attachments', 'chat-uploads'].includes(mode)) return;
    const current = revision;
    const panel = mode;
    const submit = form.querySelector('button[type="submit"]');
    const lines = field => form.elements[field].value.split('\n').map(line => line.trim()).filter(Boolean);
    submit.disabled = true;
    setError();
    try {
      if (panel === 'redaction') await api(path() + '/redaction', 'PATCH', readRedaction(form));
      else if (panel === 'audience') await api(path() + '/audiences', 'PATCH', { field: form.elements.field.value, values: lines('values') });
      else if (panel === 'attachments') {
        const policy = await api(path() + '/attachments', 'PATCH', { allowed: new FormData(form).getAll('type'), revision: Number(form.elements.revision.value) });
        if (current === revision) showAttachmentPolicy(policy);
      }
      else if (panel === 'chat-uploads') {
        const policy = await api(path() + '/chat-uploads', 'PATCH', { segment: form.elements.segment.value,
          allowed: new FormData(form).getAll('type'), revision: Number(form.elements.revision.value) });
        if (current === revision) showChatUploads(policy);
      }
      else await api(path(), 'PATCH', { sessionMinutes: form.elements.sessionMinutes.valueAsNumber,
        deskNetworks: lines('deskNetworks'), apiNetworks: lines('apiNetworks') });
      if (current === revision) notice({ redaction: 'Conversation redaction rules saved.', audience: 'Campaign audience restrictions saved.',
        policy: 'Workspace access controls saved.', attachments: 'Attachment policy saved.', 'chat-uploads': 'Messenger upload policy saved.' }[panel]);
    } catch (problem) {
      if (current === revision) setError(problem.message);
    } finally { submit.disabled = false; }
  });

  return {
    open,
    selectWorkspace(next) {
      revision++;
      workspace = next;
      auditQuery = '';
      opener.hidden = workspace?.role !== 'owner';
      if (dialog.open) dialog.close();
    },
  };
}
