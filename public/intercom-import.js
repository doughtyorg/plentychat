import { showSettingsEditor } from './workspace-settings.js';

const RESOURCE_LABELS = [
  ['teammateAvatars', 'Teammate profile pictures'],
  ['teams', 'Team inboxes'],
  ['tags', 'Tags'],
  ['attributes', 'Custom attributes'],
  ['companies', 'Companies'],
  ['contacts', 'Contacts'],
  ['contactNotes', 'Contact notes'],
  ['events', 'Contact events'],
  ['segments', 'Contact segments'],
  ['segmentMembers', 'Segment members'],
  ['conversations', 'Conversations'],
  ['messages', 'Messages'],
  ['attachments', 'Image attachments'],
  ['helpCenters', 'Help Centers'],
  ['collections', 'Collections'],
  ['articles', 'Help articles'],
  ['articleImages', 'Article images'],
  ['internalArticles', 'Internal articles'],
  ['redirects', '301 URL redirects'],
  ['savedReplies', 'Saved replies'],
  ['sequences', 'Sequences (drafts)'],
  ['outbound', 'Outbound messages'],
  ['workflows', 'Workflows (drafts)'],
  ['ticketTypes', 'Ticket types'],
  ['tickets', 'Tickets'],
  ['helpCenterBranding', 'Help Center branding'],
  ['messengerBranding', 'Messenger branding'],
];

const PROBE_LABELS = [
  ['admins', 'Teammates'],
  ['teams', 'Teams'],
  ['tags', 'Tags'],
  ['attributes', 'Custom attributes'],
  ['companies', 'Companies'],
  ['contacts', 'Contacts'],
  ['segments', 'Contact segments'],
  ['conversations', 'Conversations'],
  ['helpCenters', 'Help Centers'],
  ['collections', 'Collections'],
  ['articles', 'Help articles'],
  ['internalArticles', 'Internal articles'],
  ['macros', 'Macros (saved replies)'],
  ['ticketTypes', 'Ticket types'],
  ['tickets', 'Tickets'],
];

const PHASE_LABELS = {
  starting: 'Connecting to Intercom…',
  admins: 'Reading Intercom teammates…',
  'teammate-avatars': 'Importing teammate profile pictures…',
  teams: 'Importing team inboxes…',
  tags: 'Importing tags…',
  attributes: 'Importing custom attributes…',
  companies: 'Importing companies…',
  contacts: 'Importing contacts…',
  segments: 'Importing contact segments…',
  'historical-events': 'Importing historical contact events…',
  'event-timestamp-repair': 'Correcting historical event timestamps…',
  conversations: 'Importing conversations and messages…',
  'conversation-reconciliation': 'Verifying and backfilling conversations…',
  'conversation-images': 'Finishing conversation image downloads…',
  knowledge: 'Importing Help Centers, collections, and articles…',
  branding: 'Importing Help Center and Messenger branding…',
  macros: 'Importing macros as saved replies…',
  tickets: 'Importing ticket types and tickets…',
  'content-export': 'Exporting Series & Outbound from Intercom…',
  done: 'Import complete',
  canceled: 'Import canceled',
  failed: 'Import failed',
  interrupted: 'Import interrupted',
};

const STATE_BADGES = {
  running: ['Running', 'badge'],
  completed: ['Completed', 'badge badge-success'],
  canceled: ['Canceled', 'badge'],
  failed: ['Failed', 'badge badge-danger'],
};

export function initIntercomImport({ api, escape, getWorkspace, onDone, notice }) {
  const $ = selector => document.querySelector(selector);
  const dialog = $('#intercom-import-dialog');
  const tabs = [...dialog.querySelectorAll('[data-intercom-tab]')];
  const apiPanel = $('#intercom-panel-api');
  const bundlePanel = $('#intercom-panel-bundle');
  const apiForm = $('#intercom-api-form');
  const bundleForm = $('#intercom-bundle-form');
  const recoveryForm = $('#intercom-recovery-form');
  const recoveryStatus = $('#intercom-recovery-status');
  const probeButton = $('#intercom-probe-button');
  const startApiButton = $('#intercom-start-api');
  const startBundleButton = $('#intercom-start-bundle');
  const previewBox = $('#intercom-api-preview');
  const apiError = $('#intercom-api-error');
  const bundleError = $('#intercom-bundle-error');
  const activeJobBox = $('#intercom-active-job');
  const historyList = $('#intercom-job-history');
  const resumeBanner = $('#intercom-resume-banner');
  const statusError = $('#intercom-status-error');
  const csvKindRow = $('#intercom-csv-kind-row');
  const macroUsageRow = $('#intercom-macro-usage-row');
  const { file: bundleFile, csvKind, usageFile } = bundleForm.elements;
  const apiCenterSelect = apiForm.elements.helpCenterId;
  const bundleCenterSelect = bundleForm.elements.helpCenterId;
  const syncForm = $('#intercom-reply-sync-form');
  const syncStatus = $('#intercom-reply-sync-status');
  const syncFields = $('#intercom-reply-sync-fields');
  const syncHint = $('#intercom-reply-sync-hint');
  const syncError = $('#intercom-reply-sync-error');
  const syncOn = $('#intercom-reply-sync-on');
  const syncOff = $('#intercom-reply-sync-off');
  const syncCheck = $('#intercom-reply-sync-check');
  const syncEmail = $('#intercom-reply-sync-email');

  let generation = 0;
  let pollTimer = null;
  let stateTimer = null;
  let activeMode = 'api';
  let jobs = [];
  let cursors = [];
  let helpCenters = [];
  let busy = false;
  let replySync = null;
  let syncBusy = false;
  let syncTimer = null;

  const basePath = () => `/api/workspaces/${getWorkspace().id}/intercom-import`;

  function showError(node, text = '') {
    node.textContent = text;
    node.hidden = !text;
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    clearTimeout(stateTimer);
    stateTimer = null;
    clearTimeout(syncTimer);
    syncTimer = null;
  }

  function setTab(tab) {
    activeMode = tab === 'bundle' ? 'bundle' : 'api';
    for (const btn of tabs) {
      const selected = btn.dataset.intercomTab === activeMode;
      btn.setAttribute('aria-selected', String(selected));
      btn.classList.toggle('active', selected);
    }
    apiPanel.hidden = activeMode !== 'api';
    bundlePanel.hidden = activeMode !== 'bundle';
  }

  function populateHelpCenters() {
    const fill = select => {
      const previous = select.value;
      select.replaceChildren(
        new Option('Auto (use primary or mirror Intercom centers)', ''),
        ...helpCenters.map(c => new Option(`${c.name} (/help/…/${c.slug})`, String(c.id))),
      );
      if ([...select.options].some(opt => opt.value === previous)) select.value = previous;
    };
    fill(apiCenterSelect);
    fill(bundleCenterSelect);
  }

  function summaryRows(summary) {
    if (!summary || typeof summary !== 'object') return [];
    return RESOURCE_LABELS.flatMap(([key, label]) => {
      const entry = summary[key];
      if (!entry) return [];
      const total = (entry.created || 0) + (entry.updated || 0) + (entry.skipped || 0) + (entry.failed || 0);
      if (total === 0) return [];
      return [{ label, ...entry }];
    });
  }

  function renderSummaryTable(summary) {
    const rows = summaryRows(summary);
    if (!rows.length) return '<p class="desk-field-hint">Waiting for imported items…</p>';
    const unmatchedOwners = summary.savedReplies?.unmatchedOwners || 0;
    const leftSegments = summary.segmentMembers?.removed || 0;
    return `<table class="intercom-summary-table">
      <thead><tr><th>Data</th><th>Created</th><th>Updated</th><th>Skipped</th><th>Failed</th></tr></thead>
      <tbody>${rows.map(r => `<tr>
        <td>${escape(r.label)}</td>
        <td>${r.created || 0}</td>
        <td>${r.updated || 0}</td>
        <td>${r.skipped || 0}</td>
        <td>${r.failed || 0}</td>
      </tr>`).join('')}</tbody>
    </table>${unmatchedOwners ? `<p class="desk-field-hint">Skipped ${unmatchedOwners} ${unmatchedOwners === 1 ? 'personal macro' : 'personal macros'} with no unique owner match in this workspace.</p>` : ''}${leftSegments ? `<p class="desk-field-hint">Removed ${leftSegments} ${leftSegments === 1 ? 'contact' : 'contacts'} from segments they have left in Intercom since the last import.</p>` : ''}`;
  }

  function renderWarnings(warnings) {
    if (!Array.isArray(warnings) || !warnings.length) return '';
    return `<details class="intercom-warnings"><summary>${warnings.length} ${warnings.length === 1 ? 'note' : 'notes'} from import</summary>
      <ul>${warnings.map(msg => `<li>${escape(msg)}</li>`).join('')}</ul>
    </details>`;
  }

  function formatTime(iso) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.valueOf())) return '';
    return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function renderJobs() {
    const running = jobs.find(j => j.state === 'running');
    const latest = jobs[0];
    const featured = running || latest;

    if (featured) {
      const [stateLabel, badgeClass] = STATE_BADGES[featured.state] || [featured.state, 'badge'];
      const phaseText = PHASE_LABELS[featured.phase] || featured.phase;
      activeJobBox.hidden = false;
      activeJobBox.innerHTML = `<div class="intercom-job-card" data-state="${escape(featured.state)}">
        <div class="intercom-job-head">
          <div>
            <strong>${escape(featured.sourceLabel)}</strong>
            <span class="${badgeClass}">${escape(stateLabel)}</span>
            <small class="intercom-job-meta">${featured.mode === 'api' ? `Intercom API${featured.region ? ' · ' + featured.region.toUpperCase() : ''}` : 'File / Bundle'} · ${escape(formatTime(featured.startedAt))}</small>
          </div>
          ${featured.state === 'running' ? `<button type="button" class="button small" data-cancel-intercom-job="${featured.id}">Cancel import</button>` : ''}
        </div>
        <p class="intercom-job-phase">${escape(phaseText)}</p>
        ${featured.error ? `<p class="form-error" role="alert">${escape(featured.error)}</p>` : ''}
        ${featured.summary.updateWindow ? `<p class="desk-field-hint">Catch-up from ${new Date(featured.summary.updateWindow.from * 1000).toISOString()} through ${new Date(featured.summary.updateWindow.before * 1000).toISOString()} (exclusive). ${featured.summary.updateWindow.conversationsDeferred || 0} conversations changed again during import and need another pass from the same start time. ${featured.summary.updateWindow.nextStart && featured.state === 'completed'
          ? featured.summary.updateWindow.retryRequired
            ? 'Start again from the original time to cover pending changes or unresolved records.'
            : 'Start the next window no later than ' + new Date(featured.summary.updateWindow.nextStart * 1000).toISOString() +
              ' to catch changes that were still being indexed.'
          : featured.state === 'running' ? '' : 'Retry this import from its original start time.'}</p>` : ''}
        ${featured.summary.updateWindow?.contactsScanned ? `<p class="desk-field-hint">${featured.summary.updateWindow.contactsScanned.toLocaleString()} Intercom contacts scanned.</p>` : ''}
        ${featured.summary.openConversationConflicts?.length ? '<details class="intercom-warnings"><summary>' + featured.summary.openConversationConflicts.length +
          ' open Intercom conversations need review in PlentyChat</summary><ul>' + featured.summary.openConversationConflicts.map(row =>
            '<li>Intercom #' + escape(row.intercomId) + ' · PlentyChat #' + escape(row.bettercomId) + '</li>').join('') + '</ul></details>' : ''}
        ${featured.summary.ownershipConflicts?.length ? '<details class="intercom-warnings"><summary>' + featured.summary.ownershipConflicts.length +
          ' conversations need an ownership check</summary><ul>' + featured.summary.ownershipConflicts.map(row =>
            '<li>Intercom #' + escape(row.intercomId) + ' · PlentyChat #' + escape(row.bettercomId) + '</li>').join('') + '</ul></details>' : ''}
        ${featured.summary.contacts?.unverifiedBaseline ? '<p class="desk-field-hint">Preserved ' + featured.summary.contacts.unverifiedBaseline +
          ' profiles whose previous import did not record a profile write. Compare these source attributes before replacing existing values.</p>' : ''}
        ${renderSummaryTable(featured.summary)}
        ${renderWarnings(featured.warnings)}
      </div>`;
    } else {
      activeJobBox.hidden = true;
      activeJobBox.replaceChildren();
    }

    const older = featured ? jobs.slice(1) : jobs;
    if (!older.length) {
      historyList.hidden = true;
      historyList.replaceChildren();
    } else {
      historyList.hidden = false;
      historyList.innerHTML = `<h3>Previous imports</h3><div class="intercom-history-list">${older.map(job => {
        const [stateLabel, badgeClass] = STATE_BADGES[job.state] || [job.state, 'badge'];
        const totals = summaryRows(job.summary).reduce((acc, row) => acc + (row.created || 0) + (row.updated || 0), 0);
        return `<details class="intercom-history-item">
          <summary>
            <span><strong>${escape(job.sourceLabel)}</strong> <small>${job.mode === 'api' ? 'API' : 'File'} · ${escape(formatTime(job.startedAt))}</small></span>
            <span class="intercom-history-right"><small>${totals} imported</small><span class="${badgeClass}">${escape(stateLabel)}</span></span>
          </summary>
          <div class="intercom-history-body">
            ${job.error ? `<p class="form-error">${escape(job.error)}</p>` : ''}
            ${renderSummaryTable(job.summary)}
            ${renderWarnings(job.warnings)}
          </div>
        </details>`;
      }).join('')}</div>`;
    }

    const hasRunning = Boolean(running);
    startApiButton.disabled = busy || hasRunning;
    probeButton.disabled = busy || hasRunning;
    startBundleButton.disabled = busy;
  }

  function schedulePoll(jobId, requestGen) {
    stopPolling();
    pollTimer = setTimeout(async () => {
      if (requestGen !== generation || !dialog.open) return;
      try {
        const { job } = await api(`${basePath()}/jobs/${jobId}`);
        if (requestGen !== generation || !dialog.open) return;
        jobs = [job, ...jobs.filter(item => item.id !== job.id)];
        renderJobs();
        if (job.state === 'running') {
          schedulePoll(job.id, requestGen);
        } else {
          loadState().catch(() => {});
          onDone?.();
          if (job.state === 'completed') notice?.('Intercom import completed.');
        }
      } catch {
        if (requestGen === generation && dialog.open) schedulePoll(jobId, requestGen);
      }
    }, 1_200);
  }

  function renderResumeBanner() {
    const pending = cursors.filter(c => !c.completed && c.cursor);
    if (!pending.length) {
      resumeBanner.hidden = true;
      resumeBanner.replaceChildren();
      return;
    }
    const parts = pending.map(c => `${c.resource} (${c.processed} imported so far)`);
    resumeBanner.hidden = false;
    resumeBanner.innerHTML = `<strong>Saved resume point:</strong> Your next API import will automatically continue ${escape(parts.join(' and '))} where the previous run paused. Check <em>Start from page 1</em> below to start over.`;
  }

  // Loads the jobs and resume points. When the server is too busy to answer, the dialog says so and tries again,
  // and an import that's running keeps running either way.
  async function loadState() {
    const workspace = getWorkspace();
    if (workspace?.role !== 'owner') return;
    const requestGen = generation;
    clearTimeout(stateTimer);
    stateTimer = null;
    let data;
    try {
      data = await api(`${basePath()}?counts=0`);
    } catch (error) {
      if (requestGen !== generation || !dialog.open) return;
      const reason = error.status === 503 || error.transient ? 'PlentyChat is busy right now'
        : (error.message || 'Something went wrong').replace(/\.$/, '');
      showError(statusError, `${reason}, so your imports didn’t load. Trying again in 10 seconds…`);
      stateTimer = setTimeout(() => {
        if (requestGen === generation && dialog.open) loadState().catch(() => {});
      }, 10_000);
      return;
    }
    if (requestGen !== generation || !dialog.open) return;
    showError(statusError);
    jobs = data.jobs || [];
    cursors = data.cursors || [];
    helpCenters = data.helpCenters || [];
    populateHelpCenters();
    renderResumeBanner();
    renderJobs();
    renderReplySync(data.replySync);
    const running = jobs.find(j => j.state === 'running');
    if (running) schedulePoll(running.id, requestGen);
  }

  // "Bring in replies sent to Intercom": the turn-on form while it's off, what it has brought in while it's on.
  function renderReplySync(next) {
    replySync = next || { enabled: false, available: true };
    const on = replySync.enabled;
    syncFields.hidden = on;
    syncHint.hidden = on;
    syncOn.hidden = on;
    syncOff.hidden = !on;
    syncCheck.hidden = !on;
    syncEmail.hidden = !on;
    syncEmail.disabled = syncBusy || Boolean(replySync.emailSwitch?.running);
    syncOn.disabled = syncBusy || !replySync.available;
    syncOff.disabled = syncBusy;
    syncCheck.disabled = syncBusy || replySync.running;
    syncCheck.textContent = replySync.running ? 'Checking…' : 'Check now';
    syncForm.elements.token.required = !on;
    syncForm.elements.since.required = !on;
    if (!on) {
      syncStatus.hidden = replySync.available;
      syncStatus.innerHTML = replySync.available ? ''
        : '<p>PlentyChat can’t save an Intercom token on this server yet: whoever runs PlentyChat needs to set SUPPORT_AI_SECRET_KEY first.</p>';
      if (!syncForm.elements.since.value) syncForm.elements.since.value = localInput(Date.now() - 3 * 86_400_000);
      return;
    }
    const checked = replySync.running ? 'Checking Intercom now…'
      : replySync.lastRunAt ? `Last checked ${escape(formatTime(replySync.lastRunAt))}.` : 'The first check starts in a moment.';
    const brought = replySync.replies
      ? `${replySync.replies} customer ${replySync.replies === 1 ? 'reply' : 'replies'} brought in so far, the latest at ${escape(formatTime(replySync.lastReplyAt))}.`
      : 'No customer replies brought in yet.';
    const failed = replySync.failed || [];
    syncStatus.hidden = false;
    syncStatus.innerHTML = `
      <p><span class="badge badge-success">On</span> Checking ${escape(replySync.source || 'Intercom')} every ${escape(String(replySync.intervalMinutes || 2))} minutes. ${checked}</p>
      <p class="intercom-job-meta">${brought}</p>
      ${replySync.lastError ? `<p class="form-error">The last check failed: ${escape(replySync.lastError)}</p>` : ''}
      ${failed.length ? `<p>${failed.length} Intercom ${failed.length === 1 ? 'conversation' : 'conversations'} couldn’t be brought in. PlentyChat tries again on every check:</p>
        <ul>${failed.map(item => `<li>${escape(item.reason)}</li>`).join('')}</ul>` : ''}
      ${emailSwitchSummary(replySync.emailSwitch)}`;
  }

  // Conversations that started as an email in Intercom and were imported as chats (before the importer brought them in
  // as email, or while the workspace had no address to reply from); the switch makes them email conversations.
  function emailSwitchSummary(run) {
    if (!run || run.dryRun) return '';
    const plural = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
    if (run.running) {
      return `<p class="intercom-job-meta">Switching conversations that started as an email in Intercom… ${escape(run.checked.toLocaleString())}${run.total == null ? '' : ` of ${escape(run.total.toLocaleString())}`} checked.</p>`;
    }
    if (run.error) {
      return `<p class="form-error">Switching email conversations stopped: ${escape(run.error)}${run.switched ? ` ${escape(plural(run.switched, 'conversation was', 'conversations were'))} switched before it stopped; run it again to go on.` : ''}</p>`;
    }
    const unseen = run.unseen || [];
    const link = item => `<a href="/desk?workspace=${encodeURIComponent(getWorkspace().id)}&amp;conversation=${encodeURIComponent(item.id)}" target="_blank" rel="noopener">${escape(item.subject || `Conversation ${item.id}`)}</a>`;
    return `<p class="intercom-job-meta">${escape(plural(run.switched, 'conversation', 'conversations'))} that started as an email in Intercom ${run.switched === 1 ? 'is' : 'are'} now ${run.switched === 1 ? 'an email conversation' : 'email conversations'}: your team’s replies go to the customer’s inbox.</p>
      ${run.incomplete ? `<p class="form-error">Intercom listed only ${escape(run.checked.toLocaleString())} of its ${escape(run.total.toLocaleString())} email conversations. Run it again to go on.</p>` : ''}
      ${run.inMessenger ? `<p class="intercom-job-meta">${escape(plural(run.inMessenger, 'stayed a chat because the customer wrote in it', 'stayed chats because the customer wrote in them'))} from the Messenger.</p>` : ''}
      ${run.unseenReplies ? `<p>${escape(plural(run.unseenReplies, 'of them has', 'of them have'))} a reply your team sent here as a chat, which the customer hasn’t seen. Send it again in the conversation so it goes by email:</p>
        <ul>${unseen.map(item => `<li>${link(item)}</li>`).join('')}</ul>
        ${run.unseenReplies > unseen.length ? `<p class="intercom-job-meta">And ${escape((run.unseenReplies - unseen.length).toLocaleString())} more.</p>` : ''}` : ''}`;
  }

  // datetime-local wants local time without a zone.
  function localInput(time) {
    const date = new Date(time);
    date.setMinutes(date.getMinutes() - date.getTimezoneOffset(), 0, 0);
    return date.toISOString().slice(0, 16);
  }

  // After "Check now", reads the status again until that check finishes.
  function followReplySync(requestGen, rounds = 0) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      if (requestGen !== generation || !dialog.open) return;
      try {
        const { replySync: next } = await api(`${basePath()}/reply-sync`);
        if (requestGen !== generation || !dialog.open) return;
        const before = replySync?.messages;
        renderReplySync(next);
        if (next.emailSwitch?.running || (next.running && rounds < 60)) followReplySync(requestGen, rounds + 1);
        else if (next.messages !== before) onDone?.();
      } catch {
        if (rounds < 60) followReplySync(requestGen, rounds + 1);
      }
    }, 3_000);
  }

  async function changeReplySync(request) {
    if (syncBusy) return;
    const requestGen = generation;
    syncBusy = true;
    showError(syncError);
    renderReplySync(replySync);
    try {
      const { replySync: next } = await request();
      if (requestGen !== generation || !dialog.open) return;
      syncForm.elements.token.value = '';
      syncBusy = false;
      renderReplySync(next);
      if (next.enabled) followReplySync(requestGen);
    } catch (error) {
      if (requestGen === generation && dialog.open) showError(syncError, error.message);
    } finally {
      if (requestGen === generation) {
        syncBusy = false;
        renderReplySync(replySync);
      }
    }
  }

  syncForm.addEventListener('submit', event => {
    event.preventDefault();
    const token = syncForm.elements.token.value.trim();
    const since = Date.parse(syncForm.elements.since.value);
    if (!token) {
      showError(syncError, 'Paste your Intercom access token.');
      syncForm.elements.token.focus();
      return;
    }
    if (!Number.isFinite(since)) {
      showError(syncError, 'Choose when to bring in replies from.');
      syncForm.elements.since.focus();
      return;
    }
    changeReplySync(() => api(`${basePath()}/reply-sync`, 'POST', {
      token, region: syncForm.elements.region.value, since: Math.floor(since / 1000),
    }));
  });

  syncOff.addEventListener('click', () => {
    if (!window.confirm('Turn off bringing in Intercom replies? PlentyChat deletes the saved Intercom token. Replies already brought in stay.')) return;
    changeReplySync(() => api(`${basePath()}/reply-sync`, 'DELETE'));
  });

  syncCheck.addEventListener('click', () => changeReplySync(() => api(`${basePath()}/reply-sync/check`, 'POST', {})));

  syncEmail.addEventListener('click', () => {
    if (!window.confirm('Switch the conversations that started as an email in Intercom to email conversations? Your team’s replies to them will then go to the customer’s inbox instead of the Messenger.')) return;
    changeReplySync(() => api(`${basePath()}/reply-sync/email-conversations`, 'POST', {}));
  });

  function readSelection(form) {
    const selected = {};
    for (const input of form.querySelectorAll('input[data-intercom-scope]')) {
      selected[input.dataset.intercomScope] = input.checked;
    }
    return selected;
  }

  function readOptions(form) {
    const centerVal = form.elements.helpCenterId?.value;
    const maxConvRaw = form.elements.maxConversations?.value?.trim();
    const attachmentLookback = form.elements.attachmentLookbackDays?.value?.trim();
    const since = form.elements.updatedSince?.value?.trim();
    const date = new Date(since || '');
    const validSince = Number.isFinite(date.getTime()) && date.getUTCMilliseconds() === 0 &&
      [date.toISOString(), date.toISOString().replace('.000Z', 'Z')].includes(since);
    return {
      ...(since && { updatedSince: validSince ? date.getTime() / 1000 : 'invalid' }),
      helpCenterId: centerVal ? Number(centerVal) : null,
      publishArticles: form.elements.publishArticles?.value === 'keep',
      createRedirects: Boolean(form.elements.createRedirects?.checked),
      downloadAttachments: form.elements.downloadAttachments ? Boolean(form.elements.downloadAttachments.checked) : true,
      mirrorArticleImages: form.elements.mirrorArticleImages ? Boolean(form.elements.mirrorArticleImages.checked) : true,
      resetCursors: Boolean(form.elements.resetCursors?.checked),
      reconcileConversations: Boolean(form.elements.reconcileConversations?.checked),
      ...(attachmentLookback && { attachmentLookbackDays: Number(attachmentLookback) }),
      ...(maxConvRaw && Number.isFinite(Number(maxConvRaw)) && Number(maxConvRaw) > 0 ? { maxConversations: Number(maxConvRaw) } : { maxConversations: 0 }),
    };
  }

  function renderPreview(preview) {
    const rows = PROBE_LABELS.map(([key, label]) => {
      const info = preview.resources?.[key];
      if (!info) return '';
      const countText = info.available
        ? (info.count === null ? 'Available' : String(info.count))
        : (info.reason || 'Unavailable');
      return `<li data-available="${info.available ? 'true' : 'false'}">
        <span>${escape(label)}</span>
        <strong>${escape(countText)}</strong>
      </li>`;
    }).join('');
    previewBox.hidden = false;
    previewBox.innerHTML = `<div class="intercom-preview-card">
      <div class="intercom-preview-head">
        <strong>Connected to ${escape(preview.workspace.appName)}</strong>
        <span class="badge badge-success">${escape(String(preview.workspace.region || 'us').toUpperCase())}</span>
      </div>
      <ul class="intercom-preview-grid">${rows}</ul>
      ${(preview.apiLimitations || []).map(note => `<p class="desk-field-hint">${escape(note)}
        <button type="button" class="intercom-inline-link" data-jump-bundle>Open File / Bundle tab</button></p>`).join('')}
    </div>`;
  }

  for (const btn of tabs) {
    btn.addEventListener('click', () => setTab(btn.dataset.intercomTab));
  }

  previewBox.addEventListener('click', event => {
    if (event.target.closest('[data-jump-bundle]')) setTab('bundle');
  });

  activeJobBox.addEventListener('click', async event => {
    const cancelBtn = event.target.closest('[data-cancel-intercom-job]');
    if (!cancelBtn) return;
    const jobId = Number(cancelBtn.dataset.cancelIntercomJob);
    cancelBtn.disabled = true;
    try {
      const { job } = await api(`${basePath()}/jobs/${jobId}/cancel`, 'POST', {});
      jobs = [job, ...jobs.filter(item => item.id !== job.id)];
      renderJobs();
      notice?.('Canceling Intercom import…');
    } catch (error) {
      showError(apiError, error.message);
      cancelBtn.disabled = false;
    }
  });

  probeButton.addEventListener('click', async () => {
    const token = apiForm.elements.token.value.trim();
    const region = apiForm.elements.region.value;
    showError(apiError);
    if (!token) {
      showError(apiError, 'Paste your Intercom access token first.');
      apiForm.elements.token.focus();
      return;
    }
    const requestGen = generation;
    busy = true;
    renderJobs();
    probeButton.textContent = 'Checking…';
    try {
      const preview = await api(`${basePath()}/probe`, 'POST', { token, region });
      if (requestGen !== generation || !dialog.open) return;
      renderPreview(preview);
    } catch (error) {
      if (requestGen === generation && dialog.open) {
        previewBox.hidden = true;
        showError(apiError, error.message);
      }
    } finally {
      if (requestGen === generation) {
        busy = false;
        probeButton.textContent = 'Check connection';
        renderJobs();
      }
    }
  });

  apiForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const token = apiForm.elements.token.value.trim();
    const region = apiForm.elements.region.value;
    showError(apiError);
    if (!token) {
      showError(apiError, 'Paste your Intercom access token.');
      apiForm.elements.token.focus();
      return;
    }
    const requestGen = generation;
    busy = true;
    renderJobs();
    try {
      const { job } = await api(`${basePath()}/api`, 'POST', {
        token,
        region,
        selected: readSelection(apiForm),
        options: readOptions(apiForm),
      });
      if (requestGen !== generation || !dialog.open) return;
      apiForm.elements.token.value = '';
      jobs = [job, ...jobs.filter(item => item.id !== job.id)];
      renderJobs();
      if (job.state === 'running') schedulePoll(job.id, requestGen);
      else onDone?.();
    } catch (error) {
      if (requestGen === generation && dialog.open) showError(apiError, error.message);
    } finally {
      if (requestGen === generation) {
        busy = false;
        renderJobs();
      }
    }
  });

  const isCsv = file => Boolean(file && (/\.csv$/i.test(file.name) || file.type === 'text/csv'));
  function showBundleFileOptions() {
    csvKindRow.hidden = !isCsv(bundleFile.files[0]);
    macroUsageRow.hidden = csvKindRow.hidden || csvKind.value === 'series';
    if (macroUsageRow.hidden) usageFile.value = '';
    showError(bundleError);
  }
  bundleFile.addEventListener('change', showBundleFileOptions);
  csvKind.addEventListener('change', showBundleFileOptions);
  usageFile.addEventListener('change', () => showError(bundleError));

  bundleForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const file = bundleFile.files[0];
    const usage = usageFile.files[0];
    showError(bundleError);
    if (!file) {
      showError(bundleError, 'Choose a JSON or CSV export file first.');
      return;
    }
    if (usage && !isCsv(usage)) {
      showError(bundleError, 'Choose a macro usage CSV file.');
      return;
    }
    if (file.size + (usage?.size ?? 0) > 10_000_000) {
      showError(bundleError, usage ? 'Choose two files that total 10 MB or less.' : 'Choose a file smaller than 10 MB.');
      return;
    }
    const kind = csvKind.value || 'auto';
    const requestGen = generation;
    busy = true;
    renderJobs();
    startBundleButton.textContent = 'Importing…';
    try {
      const [text, usageCsv] = await Promise.all([file.text(), usage?.text()]);
      if (requestGen !== generation || !dialog.open) return;
      let payload;
      if (isCsv(file)) {
        payload = {
          csv: text,
          csvKind: kind,
          ...(usage && { usageCsv }),
          sourceLabel: file.name,
          options: readOptions(bundleForm),
        };
      } else {
        let parsed;
        try { parsed = JSON.parse(text); }
        catch { throw new Error('This file is not valid JSON.'); }
        payload = {
          bundle: parsed,
          sourceLabel: file.name,
          options: readOptions(bundleForm),
        };
      }
      if (usage && new Blob([JSON.stringify(payload)]).size > 10_500_000)
        throw new Error('This pair of exports is too large to upload together.');
      const { job } = await api(`${basePath()}/bundle`, 'POST', payload);
      if (requestGen !== generation || !dialog.open) return;
      bundleFile.value = '';
      showBundleFileOptions();
      jobs = [job, ...jobs.filter(item => item.id !== job.id)];
      renderJobs();
      onDone?.();
      notice?.('Intercom file imported.');
    } catch (error) {
      if (requestGen === generation && dialog.open) showError(bundleError, error.message);
    } finally {
      if (requestGen === generation) {
        busy = false;
        startBundleButton.textContent = 'Import file';
        renderJobs();
      }
    }
  });

  dialog.addEventListener('close', () => {
    generation++;
    stopPolling();
  });

  recoveryForm.addEventListener('submit', async event => {
    event.preventDefault();
    const button = recoveryForm.querySelector('button[type=submit]');
    if (button.disabled) return;
    button.disabled = true;
    const path = `${basePath()}/recovered-attachments`;
    const workspaceId = getWorkspace().id;
    try {
      const selected = [...recoveryForm.elements.files.files];
      const files = new Map(selected.map(file => [file.name, file]));
      const manifest = files.get('bettercom-recovery.json');
      if (!manifest || manifest.size > 128_000) throw new Error('Select bettercom-recovery.json and all its attachment files.');
      const { sourceKey, files: entries } = JSON.parse(await manifest.text());
      if (!Array.isArray(entries) || !entries.length || entries.length > 100 ||
          new Set(entries.map(entry => entry?.key)).size !== entries.length ||
          new Set(entries.map(entry => entry?.file)).size !== entries.length ||
          entries.some(entry => !entry || !files.has(entry.file) || files.get(entry.file).size !== entry.size))
        throw new Error('The selected files do not match the recovery manifest.');

      for (const [index, entry] of entries.entries()) {
        if (getWorkspace()?.id !== workspaceId) throw new Error('The workspace changed. Reopen the importer to resume.');
        recoveryStatus.textContent = `Saving attachment ${index + 1} of ${entries.length}…`;
        const { file, ...metadata } = entry;
        await api(path, 'POST', files.get(file), 'json', {
          headers: { 'X-Bettercom-Attachment': encodeURIComponent(JSON.stringify({ ...metadata, sourceKey })) },
        });
      }
      const { files: verified } = await api(path);
      const receipts = new Map(verified.filter(file => file.sourceKey === sourceKey).map(file => [file.key, file]));
      if (entries.some(entry => {
        const receipt = receipts.get(entry.key);
        return !receipt || receipt.sha256 !== entry.sha256 || receipt.kind !== entry.kind || receipt.size !== entry.size;
      })) throw new Error('Some recovery files could not be verified. Submit the same files to retry.');
      const images = entries.filter(entry => entry.kind === 'image').length;
      recoveryStatus.textContent = `Verified ${images} images and ${entries.length - images} private downloads.`;
      onDone?.();
    } catch (error) {
      recoveryStatus.textContent = error.message || 'Attachment recovery failed. Submit the same files to retry.';
    } finally {
      button.disabled = false;
    }
  });

  return {
    open() {
      if (getWorkspace()?.role !== 'owner') return;
      generation++;
      stopPolling();
      // A request from before this opening no longer owns the buttons.
      busy = false;
      syncBusy = false;
      apiForm.reset();
      bundleForm.reset();
      syncForm.reset();
      showError(syncError);
      showBundleFileOptions();
      previewBox.hidden = true;
      previewBox.replaceChildren();
      showError(apiError);
      setTab('api');
      showSettingsEditor(dialog);
      return loadState();
    },
    close() {
      generation++;
      stopPolling();
      if (dialog.open) dialog.close();
    },
  };
}
