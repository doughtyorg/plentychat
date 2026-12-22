import { initInstructions } from './ai-instructions.js';
import { initBatchTest } from './ai-batch.js';
import { initActionEditor, previewOnly } from './ai-action-editor.js';
import { initActivity, timeAgo } from './ai-activity.js';

function safeCitationUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return '';
  const trimmed = url.trim();
  if (/^\/(?![/\\])/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') return parsed.href;
    if (parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && location.hostname === '127.0.0.1') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

export function initAiAgent({ api, escape, notice, getWorkspace, getUser, openConversation, openReviseAnswer }) {
  const root = document.querySelector('#ai-agent-view');
  if (!root) {
    return { selectWorkspace() {}, reload() {} };
  }

  const tabs = [...root.querySelectorAll('.ai-tab-button[data-ai-tab]')];
  const panels = {
    playground: root.querySelector('#ai-panel-playground'),
    activity: root.querySelector('#ai-panel-activity'),
    batch: root.querySelector('#ai-panel-batch'),
    instructions: root.querySelector('#ai-panel-instructions'),
    settings: root.querySelector('#ai-panel-settings'),
    sources: root.querySelector('#ai-panel-sources'),
    actions: root.querySelector('#ai-panel-actions'),
    analytics: root.querySelector('#ai-panel-analytics'),
  };
  const statusPill = root.querySelector('#ai-agent-status-pill');
  const titleEl = root.querySelector('#ai-agent-heading');
  const proNotice = root.querySelector('#ai-pro-notice');

  // Playground elements
  const logEl = root.querySelector('#ai-playground-log');
  const starterEl = root.querySelector('#ai-starter-chips');
  const composeForm = root.querySelector('#ai-playground-form');
  const composeInput = root.querySelector('#ai-playground-input');
  const sendBtn = root.querySelector('#ai-playground-send');
  const clearBtn = root.querySelector('#ai-playground-clear');
  const identityRow = root.querySelector('#ai-playground-identity');
  const customerInput = root.querySelector('#ai-playground-customer');
  const customerList = root.querySelector('#ai-playground-customers');
  const identityNote = root.querySelector('#ai-playground-identity-note');
  const overrideBadge = root.querySelector('#ai-override-badge');
  const inspectorMeta = root.querySelector('#ai-inspector-meta');
  const inspectorTools = root.querySelector('#ai-inspector-tools');
  const inspectorChunks = root.querySelector('#ai-inspector-chunks');
  const recentRunsEl = root.querySelector('#ai-recent-runs');

  // Settings elements
  const settingsForm = root.querySelector('#ai-settings-form');
  const instructionsActions = root.querySelector('#ai-instructions-actions');
  const instructionsError = root.querySelector('#ai-instructions-error');
  const saveInstructions = root.querySelector('#ai-instructions-save');
  const testInstructions = root.querySelector('#ai-test-instructions');
  const instructions = initInstructions(panels.instructions, () => {
    instructionsError.hidden = true;
    syncOverrideBadge();
  });
  const saveBtn = root.querySelector('#ai-settings-save');
  const settingsError = root.querySelector('#ai-settings-error');
  const handoffTeamSelect = settingsForm.elements.handoffTeamId;
  const helpCenterSelect = settingsForm.elements.helpCenterId;
  const contactFieldList = document.querySelector('#ai-context-field-list');
  const savedKeysCard = root.querySelector('#ai-saved-keys');
  const savedKeysText = root.querySelector('#ai-saved-keys-text');
  const savedKeysError = root.querySelector('#ai-saved-keys-error');
  const savedKeysRemove = root.querySelector('#ai-saved-keys-remove');

  // Sources elements
  const sourcesStatsEl = root.querySelector('#ai-sources-stats');
  const budgetFillEl = root.querySelector('#ai-budget-fill');
  const reindexNoteEl = root.querySelector('#ai-sources-reindex-note');
  const syncHelpBtn = root.querySelector('#ai-sync-help-center');
  const retrainBtn = root.querySelector('#ai-retrain-sources');
  const sourceCreatorBtns = [...root.querySelectorAll('[data-ai-source-form]')];
  const sourceForms = {
    website: root.querySelector('#ai-source-website-form'),
    file: root.querySelector('#ai-source-file-form'),
    text: root.querySelector('#ai-source-text-form'),
    qa: root.querySelector('#ai-source-qa-form'),
  };
  const sourcesListEl = root.querySelector('#ai-sources-list');
  const qaListEl = root.querySelector('#ai-qa-list');
  const distillRunBtn = root.querySelector('#ai-distill-run');
  const distillSummaryEl = root.querySelector('#ai-distill-summary');
  const distillCandidatesEl = root.querySelector('#ai-distill-candidates');
  const voiceForm = root.querySelector('#ai-voice-form');
  const voiceSaveBtn = root.querySelector('#ai-voice-save');

  // Actions elements
  const procedureForm = root.querySelector('#ai-procedure-form');
  const procedureFormTitle = root.querySelector('#ai-procedure-form-title');
  const procedureTeamSelect = root.querySelector('#ai-procedure-team');
  const procedureCancelEditBtn = root.querySelector('#ai-procedure-cancel-edit');
  const procedureSaveBtn = root.querySelector('#ai-procedure-save');
  const proceduresListEl = root.querySelector('#ai-procedures-list');
  const builtinActionsEl = root.querySelector('#ai-builtin-actions');
  const httpActionsEl = root.querySelector('#ai-http-actions');
  const actionLogsEl = root.querySelector('#ai-action-logs');

  // Chatbase importer & Analytics elements
  const chatbaseForm = root.querySelector('#ai-chatbase-import-form');
  const chatbaseFile = root.querySelector('#ai-chatbase-file');
  const chatbaseJson = root.querySelector('#ai-chatbase-json');
  const chatbaseStatus = root.querySelector('#ai-chatbase-status');
  const chatbaseBtn = root.querySelector('#ai-chatbase-import-btn');
  const analyticsDaysSelect = root.querySelector('#ai-analytics-days');
  const analyticsKpisEl = root.querySelector('#ai-analytics-kpis');
  const analyticsCitationsEl = root.querySelector('#ai-analytics-citations');
  const analyticsActionsEl = root.querySelector('#ai-analytics-actions');
  const analyticsReviewEl = root.querySelector('#ai-analytics-review');
  const gapsListEl = root.querySelector('#ai-gaps-list');
  const evalRunBtn = root.querySelector('#ai-eval-run');
  const evalSummaryEl = root.querySelector('#ai-eval-summary');
  const evalCasesEl = root.querySelector('#ai-eval-cases');

  const activity = initActivity({
    panel: panels.activity, api, escape, notice, getWorkspace, openConversation, openRevise: openReviseAnswer,
  });
  let activeTab = 'playground';
  let currentWorkspace = null;
  let data = null;
  let sourcesData = null;
  let distillData = null;
  let actionsData = null;
  const openWhenToUse = new Set();
  const whenToUseDrafts = new Map(); // unsaved edits survive re-renders
  let proceduresData = null;
  let analyticsData = null;
  let gapsData = null;
  let evalData = null;
  let editingProcedureId = null;
  let settingsDirty = false;
  let saving = false;
  let formRevision = null;
  const actionEditor = initActionEditor({
    root,
    panel: panels.actions,
    api,
    escape,
    notice,
    getWorkspace: () => currentWorkspace,
    onChange: () => void reloadActions(),
    onClose: () => root.querySelector('#ai-custom-actions-card').scrollIntoView({ block: 'start' }),
  });
  let chatHistory = [];
  // Owner-only: a signed-in customer the Playground runs as, so account lookups and action reviews can be tested.
  let testCustomer = null;
  let customerMatches = new Map();
  let customerSeq = 0;
  let customerTimer = null;
  const customerLabel = c => [c.name, c.email, c.store].filter(Boolean).join(' · ');
  function setTestCustomer(customer) {
    testCustomer = customer;
    identityNote.textContent = customer
      ? `Testing as ${customer.name || customer.email || 'this customer'}. Lookups use their real account. Changes stop at the review and are never made.`
      : 'Account actions need a signed-in customer.';
  }
  customerInput?.addEventListener('input', () => {
    const value = customerInput.value.trim();
    const picked = customerMatches.get(value);
    if (picked) return setTestCustomer(picked);
    if (testCustomer) setTestCustomer(null);
    clearTimeout(customerTimer);
    if (value.length < 2) return customerList.replaceChildren();
    const ws = currentWorkspace;
    const seq = ++customerSeq;
    customerTimer = setTimeout(async () => {
      try {
        const res = await api(`/api/workspaces/${ws.id}/ai-agent/test-customers?q=${encodeURIComponent(value)}`);
        if (seq !== customerSeq || currentWorkspace !== ws) return;
        customerMatches = new Map(res.customers.map(c => [customerLabel(c), c]));
        customerList.replaceChildren(...[...customerMatches.keys()].map(label => {
          const option = document.createElement('option');
          option.value = label;
          return option;
        }));
      } catch (error) {
        if (seq === customerSeq) notice(error.message);
      }
    }, 250);
  });
  let streaming = false;
  let streamController = null;
  let loadSeq = 0;
  let sourcesSeq = 0;
  let actionsSeq = 0;
  let analyticsSeq = 0;

  const batch = initBatchTest({
    panel: panels.batch, api, escape, safeCitationUrl,
    settings() {
      if (!currentWorkspace || !data?.agent) return null;
      const overrides = currentWorkspace.role === 'owner' ? currentFormOverrides() : {};
      return {
        workspaceId: currentWorkspace.id, revision: data.agent.revision, overrides,
        demo: Boolean(data.demo), configured: Boolean(data.aiAvailable),
        valid: instructions.valid,
      };
    },
  });

  function setTab(tab) {
    activeTab = tab;
    renderHeader();
    for (const button of tabs) {
      button.setAttribute('aria-selected', String(button.dataset.aiTab === tab));
    }
    for (const [key, panel] of Object.entries(panels)) {
      if (panel) panel.hidden = key !== tab;
    }
    root.querySelector('.ai-agent-body').scrollTop = 0;
    actionEditor.tabChanged(tab);
    if (tab === 'batch') batch.open();
    if (tab === 'activity' && currentWorkspace) activity.open();
    if (tab === 'sources' && currentWorkspace) void reloadSources();
    if (tab === 'actions' && currentWorkspace) void reloadActions();
    if (tab === 'analytics' && currentWorkspace) void reloadAnalytics();
  }

  for (const button of tabs) {
    button.addEventListener('click', () => {
      if (!button.disabled) setTab(button.dataset.aiTab);
    });
    button.addEventListener('keydown', event => {
      const enabled = tabs.filter(t => !t.disabled);
      const idx = enabled.indexOf(button);
      if (idx === -1) return;
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        event.preventDefault();
        const next = enabled[(idx + (event.key === 'ArrowRight' ? 1 : -1) + enabled.length) % enabled.length];
        next.focus();
        setTab(next.dataset.aiTab);
      }
    });
  }

  for (const btn of sourceCreatorBtns) {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.aiSourceForm;
      for (const b of sourceCreatorBtns) b.setAttribute('aria-pressed', String(b === btn));
      for (const [key, form] of Object.entries(sourceForms)) form.hidden = key !== kind;
    });
  }

  function formatOptionList(items, placeholder) {
    return (placeholder ? [`<option value="">${escape(placeholder)}</option>`] : [])
      .concat(items.map(item => `<option value="${escape(String(item.value))}">${escape(item.label)}</option>`))
      .join('');
  }

  function currentFormOverrides() {
    if (!data?.agent || currentWorkspace?.role !== 'owner') return {};
    const overrides = instructions.changes();
    const systemPrompt = settingsForm.elements.systemPrompt.value.trim();
    const handoffEnabled = settingsForm.elements.handoffEnabled.checked;
    const handoffMode = settingsForm.elements.handoffMode.value;
    const fallbackMessage = settingsForm.elements.fallbackMessage.value.trim();

    if (systemPrompt !== data.agent.systemPrompt) overrides.systemPrompt = systemPrompt;
    if (handoffEnabled !== data.agent.handoffEnabled) overrides.handoffEnabled = handoffEnabled;
    if (handoffMode && handoffMode !== data.agent.handoffMode) overrides.handoffMode = handoffMode;
    if (fallbackMessage && fallbackMessage !== data.agent.fallbackMessage) overrides.fallbackMessage = fallbackMessage;
    return overrides;
  }

  function syncOverrideBadge() {
    overrideBadge.hidden = Object.keys(currentFormOverrides()).length === 0;
    overrideBadge.textContent = instructions.valid ? 'Unsaved settings active' : 'Shorten the draft in Instructions before testing.';
    saveInstructions.disabled = saving || !instructions.dirty || !instructions.valid;
    testInstructions.disabled = !instructions.valid;
    root.querySelector('#ai-instruction-status').textContent = !data ? '' :
      data.demo ? 'The demo returns sample replies, so it can’t show how the wording changes answers.' :
      settingsDirty ? 'Playground also uses your unsaved settings. Save those separately in Settings.' :
      data.agent.status === 'live' ? 'Published instructions apply to the next Messenger reply, including ongoing chats.' :
      'Saving instructions keeps this agent ' + (data.agent.status === 'draft' ? 'in draft.' : 'paused.');
  }

  // On Free the agent can be built and tried in the Playground, but it answers customers only on Pro. A self-hosted
  // server gets the AI engine with Pro, so its Playground needs Pro too.
  function renderProNotice() {
    proNotice.hidden = !data || data.pro;
    if (proNotice.hidden) return;
    proNotice.replaceChildren(data.agent?.status === 'live'
      ? 'This agent is set to Live but isn’t answering customers: the AI chatbot needs Pro ($49/month).'
      : data.selfHosted ? 'The AI chatbot and its Playground need Pro ($49/month per workspace). You can add its sources and instructions now.'
      : 'The AI chatbot answers customers on Pro ($49/month), with unlimited use. On Free, set it up and try it in the Playground.');
    if (currentWorkspace?.role === 'owner') {
      const link = Object.assign(document.createElement('a'), { textContent: 'Upgrade to Pro',
        href: `/desk/settings?section=workspace&setting=billing&workspace=${currentWorkspace.id}` });
      proNotice.append(link);
    } else proNotice.append(' Ask a workspace owner to upgrade.');
  }

  // Keys saved before PlentyChat ran the AI for everyone: used only while PlentyChat has none of its own.
  function renderSavedKeys() {
    const { count = 0, inUse = false } = data?.savedKeys || {};
    savedKeysCard.hidden = !count || currentWorkspace?.role !== 'owner';
    if (savedKeysCard.hidden) return;
    const keys = count === 1 ? 'an AI key' : `${count} AI keys`;
    const them = count === 1 ? 'it' : 'them';
    savedKeysText.textContent = inUse
      ? `This workspace has ${keys} saved from before PlentyChat ran the AI for you, and the AI agent answers with ${count === 1 ? 'it' : 'one of them'} until PlentyChat adds its own. Removing ${them} stops the agent answering until then.`
      : `This workspace still has ${keys} saved from before PlentyChat ran the AI for you. PlentyChat doesn’t use ${them}. Remove ${them} to delete ${them} from PlentyChat.`;
  }

  function renderHeader() {
    renderSavedKeys();
    renderProNotice();
    const agent = data?.agent;
    instructionsActions.hidden = !agent || activeTab !== 'instructions' || currentWorkspace?.role !== 'owner';
    saveInstructions.textContent = agent?.status === 'live' ? 'Publish instructions' : 'Save instructions';
    if (!agent) {
      titleEl.textContent = 'AI Assistant';
      statusPill.textContent = 'draft';
      statusPill.dataset.status = 'draft';
      return;
    }
    titleEl.textContent = agent.name;
    statusPill.textContent = agent.status;
    statusPill.dataset.status = agent.status;
  }

  function renderStarters() {
    const starters = data?.agent?.starterQuestions || [];
    if (!starters.length || chatHistory.length > 0) {
      starterEl.hidden = true;
      starterEl.replaceChildren();
      return;
    }
    starterEl.hidden = false;
    starterEl.innerHTML = starters.map(q =>
      `<button class="ai-chip" type="button" data-starter="${escape(q)}">${escape(q)}</button>`
    ).join('');
  }

  function renderChatLog() {
    if (!chatHistory.length) {
      const welcome = data?.agent?.welcomeMessage || 'Hi! Ask me a question to test the AI Agent.';
      logEl.innerHTML = `<div class="ai-msg" data-role="assistant"><span class="ai-msg-role">${escape(data?.agent?.name || 'AI Assistant')}</span>${escape(welcome)}</div>`;
    } else {
      logEl.innerHTML = chatHistory.map(item => {
        const label = item.role === 'user' ? 'Visitor' : item.role === 'error' ? 'Error' : (data?.agent?.name || 'AI Assistant');
        const toolBadges = item.tools?.length
          ? item.tools.map(t => `<span class="ai-tool-badge">${escape(t)}</span>`).join(' ')
          : '';
        const answeredBy = item.answeredBy ? `<span class="ai-msg-model">${escape(item.answeredBy)}</span>` : '';
        return `<div class="ai-msg" data-role="${escape(item.role)}"><span class="ai-msg-role">${escape(label)}</span>${escape(item.content)}${toolBadges ? `<div>${toolBadges}</div>` : ''}${answeredBy}</div>`;
      }).join('');
    }
    logEl.scrollTop = logEl.scrollHeight;
    renderStarters();
  }

  const cacheMoney = value => Number.isFinite(value)
    ? value.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 6, maximumFractionDigits: 8 })
    : '—';
  const cachePercent = value => Number.isFinite(value) ? `${value.toFixed(1)}%` : '—';
  function cacheCards(items) {
    return items.map(([label, value]) => `<div class="ai-kv"><span>${escape(label)}</span><strong>${escape(String(value ?? '—'))}</strong></div>`).join('');
  }

  // -5 (furious) to 5 (delighted). At -3 or lower the agent asks whether the customer wants a person.
  function temperamentText(score) {
    const label = score <= -2 ? 'Negative' : score >= 2 ? 'Positive' : 'Neutral';
    return `${label} (${score > 0 ? '+' : score < 0 ? '−' : ''}${Math.abs(score)})${score <= -3 ? ' · asks about a person' : ''}`;
  }

  function renderInspector(meta = null) {
    const latest = meta || data?.recentRuns?.[0] || null;
    if (!latest) {
      inspectorMeta.innerHTML = '<p class="ai-inspector-empty">Send a message in Playground to inspect latency and token usage.</p>';
      inspectorTools.innerHTML = '<p class="ai-inspector-empty">Tool executions and custom HTTP action results appear here.</p>';
      inspectorChunks.innerHTML = '<p class="ai-inspector-empty">Send a message in Playground to inspect retrieved knowledge chunks and citations.</p>';
    } else {
      inspectorMeta.innerHTML = `<div class="ai-kv-grid">
        <div class="ai-kv"><span>Reply source</span><strong>${latest.cache?.instantReply ? 'Instant Q&amp;A' : 'AI agent'}</strong></div>
        <div class="ai-kv"><span>Latency</span><strong>${escape(String(latest.latencyMs ?? 0))} ms</strong></div>
        ${Number.isInteger(latest.temperament) ? `<div class="ai-kv"><span>Customer temperament</span><strong>${escape(temperamentText(latest.temperament))}</strong></div>` : ''}
        <div class="ai-kv"><span>Prompt tokens</span><strong>${escape(String(latest.promptTokens ?? 0))}</strong></div>
        <div class="ai-kv"><span>Completion tokens</span><strong>${escape(String(latest.completionTokens ?? 0))}</strong></div>
        ${latest.cache ? cacheCards([
          ['Cached input tokens', latest.cache.cachedTokens],
          ['Cache write tokens', latest.cache.cacheWriteTokens],
          ['Search cache', latest.cache.searches ? `${latest.cache.searchHits} of ${latest.cache.searches} hits` : 'No search'],
          ['Est. chat cost', cacheMoney(latest.cache.estimatedUsd)],
          ['Net prompt savings', cacheMoney(latest.cache.savingsUsd)],
        ]) : ''}
      </div>${latest.errorMessage ? `<p class="form-error">${escape(latest.errorMessage)}</p>` : ''}`;
      const tools = latest.toolCalls || [];
      inspectorTools.innerHTML = tools.length
        ? tools.map(t => `<div class="ai-run-item" data-error="${!t.ok && !t.pendingConfirmation}">
            <span><strong>${escape(t.name)}</strong>${t.outputPreview ? `<br><small class="ai-muted-hint">${escape(t.outputPreview.slice(0, 140))}</small>` : ''}</span>
            <small>${t.pendingConfirmation ? 'Review requested' : t.ok ? 'OK' : 'ERR'} · ${escape(String(t.latencyMs ?? 0))} ms</small>
          </div>`).join('')
        : '<p class="ai-inspector-empty">No actions executed for this reply.</p>';
      const chunks = latest.retrievedChunks || [];
      const citations = latest.citations || [];
      inspectorChunks.innerHTML = chunks.length
        ? chunks.map(c => `<div class="ai-run-item"><span>${escape(c.title || c.url || 'Chunk')}</span><small>${escape(String(c.score ?? ''))}</small></div>`).join('')
          + (citations.length ? `<div class="ai-source-meta">Citations: ${citations.map(ct => {
            const label = ct.title || ct.url || 'Source';
            const href = safeCitationUrl(ct.url);
            return href
              ? `<a class="ai-citation-link" href="${escape(href)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>`
              : escape(label);
          }).join(' · ')}</div>` : '')
        : (sourcesData && sourcesData.totals?.chunkCount === 0
          ? '<p class="ai-inspector-empty">No knowledge chunks are indexed yet. Sync Help Center or add sources in the Sources tab.</p>'
          : '<p class="ai-inspector-empty">No knowledge chunks matched this query.</p>');
    }

    const runs = data?.recentRuns || [];
    recentRunsEl.innerHTML = runs.length
      ? runs.slice(0, 8).map(run => {
        const totalTokens = (run.promptTokens ?? 0) + (run.completionTokens ?? 0);
        const latency = run.latencyMs ?? 0;
        const summaryText = run.errorMessage ? 'Error' : run.cache?.instantReply ? `Instant · ${latency} ms` : `${totalTokens} tok · ${latency} ms`;
        const when = run.createdAt ? timeAgo(run.createdAt) : '';
        return `
        <div class="ai-run-item" data-error="${Boolean(run.errorMessage)}"${run.errorMessage ? ` title="${escape(run.errorMessage)}"` : ''}>
          <span>${escape(run.source)}${run.cache?.instantReply ? ' · Q&amp;A' : ''}${run.errorMessage ? `<br><small class="ai-muted-hint">${escape(run.errorMessage.slice(0, 80))}</small>` : ''}</span>
          <small>${escape(summaryText)}${when ? `<br>${escape(when)}` : ''}</small>
        </div>`;
      }).join('')
      : '<p class="ai-inspector-empty">No runs recorded yet.</p>';
  }

  function renderSettingsForm() {
    if (!data?.agent) return;
    const { agent, teams, helpCenters } = data;
    const isOwner = currentWorkspace?.role === 'owner';

    handoffTeamSelect.innerHTML = formatOptionList(teams.map(t => ({ value: t.id, label: t.name })), 'Default / unassigned');
    helpCenterSelect.innerHTML = formatOptionList(helpCenters.map(c => ({ value: c.id, label: c.name })), 'All Help Centers');
    const chosenFields = new Set(agent.customerContextFields || []);
    contactFieldList.replaceChildren(...(data.contactFields || []).map(field => {
      const row = document.createElement('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', name: 'customerContextField', value: String(field.id) });
      box.checked = chosenFields.has(field.id);
      row.append(box, ' ' + field.label);
      return row;
    }));
    if (!data.contactFields?.length) contactFieldList.textContent = 'This workspace has no custom contact fields yet.';

    settingsForm.elements.name.value = agent.name;
    const liveOption = settingsForm.elements.status.querySelector('option[value="live"]');
    liveOption.disabled = !data.pro && agent.status !== 'live';
    liveOption.textContent = liveOption.disabled ? 'Live in Messenger (Pro plan)' : 'Live in Messenger';
    settingsForm.elements.status.value = agent.status;
    settingsForm.elements.systemPrompt.value = agent.systemPrompt;
    settingsForm.elements.welcomeMessage.value = agent.welcomeMessage;
    settingsForm.elements.starterQuestions.value = agent.starterQuestions.join('\n');
    settingsForm.elements.fallbackMessage.value = agent.fallbackMessage;
    settingsForm.elements.handoffEnabled.checked = agent.handoffEnabled;
    settingsForm.elements.handoffMode.value = agent.handoffMode || 'ask';
    handoffTeamSelect.value = agent.handoffTeamId ? String(agent.handoffTeamId) : '';
    settingsForm.elements.leadCaptureMode.value = agent.leadCaptureMode;
    settingsForm.elements.includeHelpCenter.checked = agent.includeHelpCenter;
    settingsForm.elements.includeSavedReplies.checked = agent.includeSavedReplies;
    settingsForm.elements.includeInternalArticles.checked = agent.includeInternalArticles;
    settingsForm.elements.enableCustomerContext.checked = agent.enableCustomerContext;
    settingsForm.elements.enableDataConnectors.checked = agent.enableDataConnectors;
    settingsForm.elements.enableDataConnectors.closest('label').hidden = !currentWorkspace?.dataConnectors;
    helpCenterSelect.value = agent.helpCenterId ? String(agent.helpCenterId) : '';
    settingsForm.elements.rateLimitMax.value = String(agent.rateLimitMax);
    settingsForm.elements.rateLimitWindowSeconds.value = String(agent.rateLimitWindowSeconds);

    for (const control of settingsForm.elements) {
      if (control.tagName === 'BUTTON' || control.name) control.disabled = !isOwner;
    }
    saveBtn.hidden = !isOwner;
    settingsError.hidden = true;
    settingsDirty = false;
    formRevision = agent.revision;
    syncOverrideBadge();
  }

  function renderSources() {
    if (!sourcesData) {
      sourcesStatsEl.textContent = '0 characters · 0 chunks';
      budgetFillEl.style.setProperty('--ai-budget', '0%');
      reindexNoteEl.hidden = true;
      sourcesListEl.replaceChildren();
      qaListEl.replaceChildren();
      return;
    }
    const isOwner = currentWorkspace?.role === 'owner';
    const { sources, qaEntries, totals, needsReindex, embeddingStatus } = sourcesData;
    const pct = Math.min(100, Math.round((totals.charCount / Math.max(1, totals.maxChars)) * 100));
    const embedDesc = embeddingStatus.keyError
      ? 'Keyword search (saved AI key can’t be read)'
      : embeddingStatus.configured ? 'Semantic search' : 'Keyword search';
    sourcesStatsEl.textContent = `${totals.charCount.toLocaleString()} / ${totals.maxChars.toLocaleString()} characters · ${totals.chunkCount} chunks · ${embedDesc}`;
    budgetFillEl.style.setProperty('--ai-budget', `${pct}%`);

    if (needsReindex > 0) {
      reindexNoteEl.textContent = `${needsReindex} chunk(s) need re-indexing for search. Click Retrain all.`;
      reindexNoteEl.hidden = false;
    } else {
      reindexNoteEl.hidden = true;
    }

    syncHelpBtn.disabled = !isOwner;
    retrainBtn.disabled = !isOwner;
    for (const form of Object.values(sourceForms)) {
      for (const el of form.elements) el.disabled = !isOwner;
    }

    sourcesListEl.innerHTML = sources.length ? sources.map(src => {
      const canSync = ['website', 'sitemap', 'help_center', 'saved_replies', 'internal_articles'].includes(src.kind);
      const syncAction = src.kind === 'help_center' ? 'data-sync-help'
        : src.kind === 'saved_replies' ? 'data-sync-saved-replies'
        : src.kind === 'internal_articles' ? 'data-sync-internal-articles'
        : `data-sync-source="${src.id}"`;
      return `<div class="ai-source-row">
        <div class="ai-source-info">
          <div class="ai-source-title-row">
            <span class="ai-kind-badge">${escape(src.kind.replace('_', ' '))}</span>
            <strong>${escape(src.title)}</strong>
            <span class="ai-status-pill" data-status="${src.status === 'ready' ? 'live' : src.status === 'error' ? 'paused' : 'draft'}">${escape(src.status)}</span>
          </div>
          <div class="ai-source-meta">
            ${src.url ? `${escape(src.url)} · ` : ''}${src.charCount.toLocaleString()} chars · ${src.chunkCount} chunks${src.errorMessage ? ` · ${escape(src.errorMessage)}` : ''}
          </div>
        </div>
        <div class="ai-source-controls">
          <label class="ai-checkbox-row"><input type="checkbox" data-toggle-source="${src.id}" ${src.enabled ? 'checked' : ''} ${!isOwner ? 'disabled' : ''}> Active</label>
          ${src.kind !== 'help_center' ? `<select aria-label="Ranking for ${escape(src.title)}" title="Ranking" data-source-priority="${src.id}" ${!isOwner ? 'disabled' : ''}>
            <option value="normal" ${src.config?.priority === 'low' ? '' : 'selected'}>Normal ranking</option>
            <option value="low" ${src.config?.priority === 'low' ? 'selected' : ''}>Below Help Center</option>
          </select>` : ''}
          ${canSync && isOwner ? `<button class="button small" type="button" ${syncAction}>Sync</button>` : ''}
          ${isOwner ? `<button class="button small" type="button" data-delete-source="${src.id}">Delete</button>` : ''}
        </div>
      </div>`;
    }).join('') : '<p class="ai-inspector-empty">No knowledge sources added yet. Sync Help Center, crawl a site, upload a file, or add Q&amp;A pairs above.</p>';

    qaListEl.innerHTML = qaEntries.length ? qaEntries.map(qa => `
      <div class="ai-source-row">
        <div class="ai-source-info">
          <strong>${escape(qa.title || qa.question)}</strong>
          ${qa.title && qa.title !== qa.question.slice(0, 180) ? `<div class="ai-source-meta">Q: ${escape(qa.question.length > 240 ? qa.question.slice(0, 240) + '…' : qa.question)}</div>` : ''}
          <div class="ai-source-meta">${escape(qa.answer)}</div>
        </div>
        ${isOwner ? `<div class="ai-source-controls"><button class="button small" type="button" data-instant-qa="${qa.id}" aria-pressed="${Boolean(qa.instantReply)}">${qa.instantReply ? 'Disable instant reply' : 'Approve instant reply'}</button><button class="button small" type="button" data-delete-qa="${qa.id}">Delete</button></div>` : ''}
      </div>
    `).join('') : '<p class="ai-inspector-empty">No Q&amp;A entries added yet.</p>';
    renderDistill();
  }

  function renderDistill() {
    if (!distillCandidatesEl) return;
    const isOwner = currentWorkspace?.role === 'owner';
    if (distillRunBtn) distillRunBtn.disabled = !isOwner;
    if (voiceForm) {
      for (const el of voiceForm.elements) el.disabled = !isOwner;
    }
    if (voiceSaveBtn) {
      voiceSaveBtn.disabled = !isOwner;
      voiceSaveBtn.hidden = !isOwner;
    }
    if (!distillData) {
      distillCandidatesEl.replaceChildren();
      return;
    }
    const latestJob = distillData.jobs?.[0];
    if (distillSummaryEl) {
      distillSummaryEl.textContent = latestJob
        ? `Last scan (${latestJob.state}): ${latestJob.conversationsScanned} conversations · ${latestJob.candidatesCreated} candidates · ${latestJob.conflictsFound} conflict alert(s).`
        : 'Scan historical resolved chats to extract reusable Q&As, playbooks, and tone guidelines (PII & internal notes scrubbed automatically).';
    }
    const candidates = distillData.candidates || [];
    distillCandidatesEl.innerHTML = candidates.length ? candidates.map(cand => `
      <div class="ai-source-row">
        <div class="ai-source-info">
          <div class="ai-source-title-row">
            <strong>${escape(cand.topic || cand.question)}</strong>
            <span class="ai-kind-badge">${escape(cand.kind)}</span>
            <span class="ai-status-pill" data-state="${escape(cand.status === 'approved' ? 'ready' : cand.status === 'rejected' ? 'error' : 'idle')}">${escape(cand.status)}</span>
            ${cand.conflictStatus === 'potential_conflict' ? '<span class="ai-status-pill" data-state="error">Conflict risk</span>' : ''}
          </div>
          <div class="ai-source-meta">Q: ${escape(cand.question)}<br>A: ${escape(cand.answer.slice(0, 220))}${cand.answer.length > 220 ? '…' : ''}</div>
          ${cand.conflictDetail ? `<div class="ai-source-error">${escape(cand.conflictDetail)}</div>` : ''}
          <div class="ai-source-meta">${escape(String(cand.evidenceCount))} resolved chat(s) · ${Math.round((cand.confidence || 0) * 100)}% confidence</div>
        </div>
        ${isOwner ? `<div class="ai-source-controls">
          ${cand.status !== 'approved' ? `<button type="button" class="button small primary" data-approve-distill="${cand.id}">Approve</button>` : ''}
          ${cand.status !== 'rejected' ? `<button type="button" class="button small" data-reject-distill="${cand.id}">Reject</button>` : ''}
        </div>` : ''}
      </div>
    `).join('') : '<p class="ai-inspector-empty">No distilled conversation candidates yet. Click Scan resolved conversations to mine past chats.</p>';

    const vp = distillData.voiceProfile;
    if (voiceForm) {
      if (vp) {
        voiceForm.elements.toneSummary.value = vp.toneSummary || '';
        voiceForm.elements.dos.value = (vp.dos || []).join('\n');
        voiceForm.elements.donts.value = (vp.donts || []).join('\n');
        voiceForm.elements.escalationGuide.value = vp.escalationGuide || '';
      } else {
        voiceForm.reset();
      }
    }
  }

  function resetProcedureForm() {
    editingProcedureId = null;
    if (!procedureForm) return;
    procedureForm.reset();
    procedureForm.elements.enabled.checked = true;
    if (procedureFormTitle) procedureFormTitle.textContent = 'Workflow Procedures & Routing';
    if (procedureCancelEditBtn) procedureCancelEditBtn.hidden = true;
  }

  function renderProcedures() {
    if (!proceduresListEl) return;
    const isOwner = currentWorkspace?.role === 'owner';
    if (procedureForm) {
      for (const el of procedureForm.elements) el.disabled = !isOwner;
    }
    if (procedureSaveBtn) {
      procedureSaveBtn.disabled = !isOwner;
      procedureSaveBtn.hidden = !isOwner;
    }
    if (!proceduresData) {
      proceduresListEl.replaceChildren();
      return;
    }
    const teams = proceduresData.teams || [];
    if (procedureTeamSelect) {
      const selected = procedureTeamSelect.value;
      procedureTeamSelect.innerHTML = formatOptionList(
        teams.map(t => ({ value: t.id, label: t.name })),
        'Use default AI handoff team',
      );
      procedureTeamSelect.value = selected;
    }
    const procs = proceduresData.procedures || [];
    proceduresListEl.innerHTML = procs.length ? procs.map(proc => `
      <div class="ai-source-row">
        <div class="ai-source-info">
          <div class="ai-source-title-row">
            <strong>${escape(proc.name)}</strong>
            ${proc.targetTeamName ? `<span class="ai-kind-badge">Route: ${escape(proc.targetTeamName)}</span>` : ''}
            <span class="ai-status-pill" data-status="${proc.enabled ? 'live' : 'paused'}">${proc.enabled ? 'active' : 'disabled'}</span>
          </div>
          <div class="ai-source-meta">When: ${escape(proc.triggerDescription)}${proc.triggerKeywords?.length ? ` · Keywords: ${escape(proc.triggerKeywords.join(', '))}` : ''}</div>
          <div class="ai-source-meta">${escape(proc.stepsText.slice(0, 200))}${proc.stepsText.length > 200 ? '…' : ''}</div>
        </div>
        ${isOwner ? `<div class="ai-source-controls">
          <button class="button small" type="button" data-edit-procedure="${proc.id}">Edit</button>
          <button class="button small danger" type="button" data-delete-procedure="${proc.id}">Delete</button>
        </div>` : ''}
      </div>
    `).join('') : '<p class="ai-inspector-empty">No workflow procedures configured yet.</p>';
  }

  root.querySelector('#ai-action-editor-link').addEventListener('click', () => actionEditor.open(null));
  root.querySelector('#ai-action-import-link').addEventListener('click', () => {
    setTab('sources');
    chatbaseForm.scrollIntoView({ block: 'center' });
    chatbaseJson.focus({ preventScroll: true });
  });

  function procedureOptions(id) {
    return '<option value="">All conversations</option>' + (proceduresData?.procedures || []).map(p =>
      '<option value="' + p.id + '"' + (Number(id) === p.id ? ' selected' : '') + '>' +
        escape(p.name) + (p.enabled ? '' : ' (disabled)') + '</option>').join('');
  }

  function renderActions() {
    renderProcedures();
    if (!actionsData) {
      builtinActionsEl.replaceChildren();
      httpActionsEl.replaceChildren();
      actionLogsEl.replaceChildren();
      return;
    }
    const isOwner = currentWorkspace?.role === 'owner';
    const { actions, logs, byokEnabled } = actionsData;
    actionEditor.render({ actions, procedures: proceduresData?.procedures, isOwner, byokEnabled });

    const builtins = actions.filter(a => a.kind === 'builtin');
    const custom = actions.filter(a => a.kind === 'http');

    builtinActionsEl.innerHTML = builtins.map(act => `
      <div class="ai-source-row">
        <div class="ai-source-info">
          <div class="ai-source-title-row">
            <span class="ai-kind-badge">Built-in</span>
            <strong>${escape(act.label || act.name)}</strong>
            <code>${escape(act.name)}</code>
          </div>
          <div class="ai-source-meta">${escape(act.description)}</div>
          ${act.builtinKey === 'lookup_orders' ? '<div class="ai-source-meta">Offered only when this workspace has orders in PlentyChat.</div>' : ''}
          <select aria-label="Availability for ${escape(act.name)}" data-procedure-action="${act.id}" ${!isOwner ? 'disabled' : ''}>${procedureOptions(act.procedureId)}</select>
          <details class="ai-action-when" ${openWhenToUse.has(act.id) ? 'open' : ''} data-when-action="${act.id}">
            <summary>When to use${act.whenToUse ? '' : ' <span class="ai-muted-hint">· not set</span>'}</summary>
            <form class="ai-action-when-form" data-when-form="${act.id}">
              <textarea name="whenToUse" rows="4" maxlength="4000" aria-label="When to use ${escape(act.name)}" placeholder="Describe when the agent should call this action, what to check first and what to say after." ${!isOwner ? 'disabled' : ''}>${escape(whenToUseDrafts.get(act.id) ?? act.whenToUse ?? '')}</textarea>
              ${isOwner ? '<div class="ai-source-controls"><button class="button small" type="submit">Save</button></div>' : ''}
            </form>
          </details>
        </div>
        <div class="ai-source-controls">
          <label class="ai-checkbox-row"><input type="checkbox" data-toggle-action="${act.id}" ${act.enabled ? 'checked' : ''} ${!isOwner ? 'disabled' : ''}> Active</label>
        </div>
      </div>
    `).join('');

    httpActionsEl.innerHTML = custom.length ? custom.map(act => `
      <div class="ai-source-row">
        <div class="ai-source-info">
          <div class="ai-source-title-row">
            <span class="ai-kind-badge">${escape(act.httpMethod)}</span>
            <strong>${escape(act.label || act.name)}</strong>
            <code>${escape(act.name)}</code>
            <span class="ai-status-pill" data-status="${act.enabled ? 'live' : 'paused'}">${act.enabled ? 'active' : 'disabled'}</span>
          </div>
          <div class="ai-source-meta">${escape(act.urlTemplate)}${act.authType !== 'none' ? ` · Auth: ${escape(act.authType)}${act.authHint ? ` (${escape(act.authHint)})` : ''}` : ''}</div>
          <div class="ai-source-meta">${escape(act.description)}</div>
          <div class="ai-source-meta">${escape([
              act.identityMode === 'verified' && 'Verified user',
              act.identityMode === 'signed' && (act.hasSigningSecret ? 'Signed identity' : 'Needs signing secret'),
              act.authType !== 'none' && !act.hasAuthSecret && 'Needs authentication secret',
              act.requireConfirmation && 'Customer approval',
              act.resultBindings?.length && 'Requires lookup',
              act.procedureId && proceduresData?.procedures?.find(p => p.id === act.procedureId)?.name,
            ].filter(Boolean).join(' · '))}</div>
        </div>
        <div class="ai-source-controls">
          <label class="ai-checkbox-row"><input type="checkbox" data-toggle-action="${act.id}" ${act.enabled ? 'checked' : ''} ${!isOwner ? 'disabled' : ''}> Active</label>
          ${isOwner ? `<button class="button small" type="button" data-test-action="${act.id}">${previewOnly(act) ? 'Preview' : 'Test'}</button>` : ''}
          ${isOwner ? `<button class="button small" type="button" data-edit-action="${act.id}">Edit</button>` : ''}
          ${isOwner ? `<button class="button small" type="button" data-delete-action="${act.id}">Delete</button>` : ''}
        </div>
      </div>
    `).join('') : '<p class="ai-inspector-empty">No custom actions yet. Create an action or import a JSON file to get started.</p>';

    actionLogsEl.innerHTML = logs.length ? logs.slice(0, 15).map(log => `
      <div class="ai-run-item" data-error="${log.status !== 'ok'}">
        <span><strong>${escape(log.toolName)}</strong> · ${escape(log.status)}${log.httpStatus ? ` (HTTP ${escape(String(log.httpStatus))})` : ''}${log.errorMessage ? ` — ${escape(log.errorMessage.slice(0, 100))}` : ''}</span>
        <small>${escape(String(log.latencyMs ?? 0))} ms</small>
      </div>
    `).join('') : '<p class="ai-inspector-empty">No action executions recorded yet.</p>';
  }

  async function reloadActions() {
    const ws = getWorkspace();
    if (!ws || ws.seat === 'limited') return;
    const seq = ++actionsSeq;
    const targetId = ws.id;
    try {
      const [payload, procPayload] = await Promise.all([
        api(`/api/workspaces/${targetId}/ai-agent/actions`),
        api(`/api/workspaces/${targetId}/ai-agent/procedures`),
      ]);
      if (seq !== actionsSeq || currentWorkspace?.id !== targetId) return;
      actionsData = payload;
      proceduresData = procPayload;
      renderActions();
    } catch (error) {
      if (seq === actionsSeq && currentWorkspace?.id === targetId) notice(error.message);
    }
  }

  async function reloadSources() {
    const ws = getWorkspace();
    if (!ws || ws.seat === 'limited') return;
    const seq = ++sourcesSeq;
    const targetId = ws.id;
    try {
      const [payload, distillPayload] = await Promise.all([
        api(`/api/workspaces/${targetId}/ai-agent/sources`),
        api(`/api/workspaces/${targetId}/ai-agent/distill`),
      ]);
      if (seq !== sourcesSeq || currentWorkspace?.id !== targetId) return;
      sourcesData = payload;
      distillData = distillPayload;
      renderSources();
    } catch (error) {
      if (seq === sourcesSeq && currentWorkspace?.id === targetId) notice(error.message);
    }
  }

  async function reload({ background = false } = {}) {
    const ws = getWorkspace();
    if (!ws || ws.seat === 'limited') return;
    const seq = ++loadSeq;
    const srcSeq = ++sourcesSeq;
    const actSeq = ++actionsSeq;
    const targetId = ws.id;
    try {
      const [payload, sourcesPayload, actionsPayload, distillPayload, procPayload] = await Promise.all([
        api(`/api/workspaces/${targetId}/ai-agent`),
        api(`/api/workspaces/${targetId}/ai-agent/sources`),
        api(`/api/workspaces/${targetId}/ai-agent/actions`),
        api(`/api/workspaces/${targetId}/ai-agent/distill`),
        api(`/api/workspaces/${targetId}/ai-agent/procedures`),
      ]);
      if (seq !== loadSeq || currentWorkspace?.id !== targetId) return;
      const previousRevision = data?.agent?.revision;
      data = payload;
      if (srcSeq === sourcesSeq) {
        sourcesData = sourcesPayload;
        distillData = distillPayload;
      }
      if (actSeq === actionsSeq) {
        actionsData = actionsPayload;
        proceduresData = procPayload;
      }

      renderHeader();
      if ((settingsDirty || instructions.dirty || saving) && currentWorkspace.role === 'owner') {
        syncOverrideBadge();
        if (!saving && previousRevision !== undefined && payload.agent.revision !== previousRevision) {
          notice('AI Agent settings were updated elsewhere. Save or reload to sync.');
        }
      } else {
        instructions.load(data, currentWorkspace.role === 'owner');
        renderSettingsForm();
      }
      renderSources();
      renderActions();
      renderChatLog();
      renderInspector();
      if (activeTab === 'batch') batch.open();
      if (activeTab === 'activity') activity.refresh();
      if (activeTab === 'analytics') void reloadAnalytics();
    } catch (error) {
      if (!background && seq === loadSeq && currentWorkspace?.id === targetId) notice(error.message);
    }
  }

  function syncOwnerControls() {
    const isOwner = currentWorkspace?.role === 'owner';
    saveBtn.disabled = !isOwner;
    saveBtn.hidden = !isOwner;
    for (const el of settingsForm.elements) el.disabled = !isOwner;
    syncHelpBtn.disabled = !isOwner;
    retrainBtn.disabled = !isOwner;
    for (const form of Object.values(sourceForms)) {
      for (const el of form.elements) el.disabled = !isOwner;
    }
    if (chatbaseForm) {
      for (const el of chatbaseForm.elements) el.disabled = !isOwner;
    }
    if (distillRunBtn) distillRunBtn.disabled = !isOwner;
    if (voiceForm) {
      for (const el of voiceForm.elements) el.disabled = !isOwner;
    }
    if (voiceSaveBtn) {
      voiceSaveBtn.disabled = !isOwner;
      voiceSaveBtn.hidden = !isOwner;
    }
    if (procedureForm) {
      for (const el of procedureForm.elements) el.disabled = !isOwner;
    }
    if (procedureSaveBtn) {
      procedureSaveBtn.disabled = !isOwner;
      procedureSaveBtn.hidden = !isOwner;
    }
    if (evalRunBtn) evalRunBtn.disabled = !isOwner;
    root.querySelector('#ai-action-shortcuts').hidden = !isOwner;
  }

  function selectWorkspace(ws) {
    batch.reset();
    activity.selectWorkspace();
    loadSeq++;
    sourcesSeq++;
    actionsSeq++;
    analyticsSeq++;
    if (streamController) {
      streamController.abort();
      streamController = null;
    }
    streaming = false;
    sendBtn.disabled = false;
    currentWorkspace = ws;
    identityRow.hidden = ws?.role !== 'owner';
    customerInput.value = '';
    customerMatches = new Map();
    customerList.replaceChildren();
    setTestCustomer(null);
    data = null;
    sourcesData = null;
    distillData = null;
    actionsData = null;
    openWhenToUse.clear();
    whenToUseDrafts.clear();
    proceduresData = null;
    analyticsData = null;
    gapsData = null;
    evalData = null;
    settingsDirty = false;
    formRevision = null;
    chatHistory = [];
    settingsForm.reset();
    saving = false;
    instructions.load(null);
    instructionsError.hidden = true;
    settingsError.hidden = true;
    for (const form of Object.values(sourceForms)) form.reset();
    chatbaseForm?.reset();
    if (chatbaseStatus) chatbaseStatus.textContent = '';
    resetProcedureForm();
    actionEditor.close();
    syncOwnerControls();
    renderHeader();
    renderSources();
    renderActions();
    renderAnalytics();
    renderChatLog();
    renderInspector(null);
    syncOverrideBadge();
  }

  root.querySelector('#ai-open-instructions').addEventListener('click', () => {
    setTab('instructions');
    root.querySelector('#ai-general-instructions').focus();
  });
  root.querySelector('#ai-open-settings').addEventListener('click', () => {
    setTab('settings');
    settingsForm.elements.name.focus();
  });
  savedKeysRemove.addEventListener('click', async () => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const warning = data?.savedKeys?.inUse
      ? 'The AI agent answers with these keys right now, so it will stop answering until PlentyChat adds its own. Delete them anyway? This can’t be undone.'
      : 'Delete this workspace’s saved AI keys from PlentyChat? This can’t be undone.';
    if (!window.confirm(warning)) return;
    savedKeysRemove.disabled = true;
    savedKeysError.hidden = true;
    try {
      await api(`/api/workspaces/${ws.id}/ai-agent/saved-keys`, 'DELETE');
      if (currentWorkspace?.id !== ws.id) return;
      if (data) data.savedKeys = { count: 0, inUse: false };
      renderSavedKeys();
      notice('Saved AI keys removed');
      void reload({ background: true });
    } catch (error) {
      if (currentWorkspace?.id === ws.id) {
        savedKeysError.textContent = error.message;
        savedKeysError.hidden = false;
      }
    } finally {
      savedKeysRemove.disabled = false;
    }
  });
  testInstructions.addEventListener('click', () => {
    setTab('playground');
    composeInput.focus();
  });
  settingsForm.addEventListener('input', () => {
    settingsDirty = true;
    syncOverrideBadge();
  });
  settingsForm.addEventListener('change', () => {
    settingsDirty = true;
    syncOverrideBadge();
  });

  for (const presetBtn of root.querySelectorAll('[data-prompt-preset]')) {
    presetBtn.addEventListener('click', () => {
      if (currentWorkspace?.role !== 'owner') return;
      settingsDirty = true;
      settingsForm.elements.systemPrompt.value = data.promptPresets[presetBtn.dataset.promptPreset] || '';
      syncOverrideBadge();
    });
  }

  settingsForm.addEventListener('submit', event => {
    event.preventDefault();
    void saveAgent(false);
  });
  saveInstructions.addEventListener('click', () => {
    if (instructions.dirty && instructions.valid) void saveAgent(true);
  });

  async function saveAgent(instructionsOnly) {
    const ws = currentWorkspace;
    if (saving || !ws || ws.role !== 'owner' || !data?.agent) return;
    const targetId = ws.id;
    const previous = data.agent;
    const saveError = instructionsOnly ? instructionsError : settingsError;
    saveError.hidden = true;
    saving = saveBtn.disabled = saveInstructions.disabled = true;
    try {
      // Publishing instructions must never apply an unsaved change to Live status or provider.
      // Settings saves omit both instruction fields so drafts remain private until published.
      const payload = instructionsOnly ? { ...previous, ...instructions.changes() } : {
        name: settingsForm.elements.name.value,
        status: settingsForm.elements.status.value,
        systemPrompt: settingsForm.elements.systemPrompt.value,
        welcomeMessage: settingsForm.elements.welcomeMessage.value,
        starterQuestions: settingsForm.elements.starterQuestions.value.split('\n').map(line => line.trim()).filter(Boolean),
        fallbackMessage: settingsForm.elements.fallbackMessage.value,
        handoffEnabled: settingsForm.elements.handoffEnabled.checked,
        handoffMode: settingsForm.elements.handoffMode.value,
        handoffTeamId: handoffTeamSelect.value ? Number(handoffTeamSelect.value) : null,
        leadCaptureMode: settingsForm.elements.leadCaptureMode.value,
        includeHelpCenter: settingsForm.elements.includeHelpCenter.checked,
        includeSavedReplies: settingsForm.elements.includeSavedReplies.checked,
        includeInternalArticles: settingsForm.elements.includeInternalArticles.checked,
        enableCustomerContext: settingsForm.elements.enableCustomerContext.checked,
        enableDataConnectors: settingsForm.elements.enableDataConnectors.checked,
        customerContextFields: [...contactFieldList.querySelectorAll('input:checked')].map(box => Number(box.value)),
        helpCenterId: helpCenterSelect.value ? Number(helpCenterSelect.value) : null,
        rateLimitMax: Number(settingsForm.elements.rateLimitMax.value),
        rateLimitWindowSeconds: Number(settingsForm.elements.rateLimitWindowSeconds.value),
      };
      payload.revision = formRevision ?? previous.revision;
      const result = await api(`/api/workspaces/${targetId}/ai-agent`, 'PUT', payload);
      if (currentWorkspace !== ws || !data) return;
      loadSeq++;
      data.agent = result.agent;
      formRevision = result.agent.revision;
      renderHeader();
      if (instructionsOnly) {
        instructions.load(data, true, payload);
        notice(result.agent.status === 'live' ? 'Instructions published' : 'Instructions saved');
        return;
      }
      renderSettingsForm();
      renderChatLog();
      if (previous.includeHelpCenter !== result.agent.includeHelpCenter
          || previous.includeSavedReplies !== result.agent.includeSavedReplies
          || previous.includeInternalArticles !== result.agent.includeInternalArticles
          || previous.helpCenterId !== result.agent.helpCenterId) {
        void reloadSources();
      }
      notice('AI Agent settings saved');
    } catch (error) {
      if (currentWorkspace === ws) {
        saveError.textContent = error.message;
        saveError.hidden = false;
      }
    } finally {
      if (currentWorkspace === ws) {
        saving = false;
        saveBtn.disabled = false;
        syncOverrideBadge();
      }
    }
  }

  function buildHistoryPayload(newUserText) {
    const valid = chatHistory
      .filter(m => !m.failed && (m.role === 'user' || m.role === 'assistant') && m.content.trim())
      .map(m => ({ role: m.role, content: m.content.trim().slice(0, 8000) }));
    const bounded = valid.slice(-19);
    while (bounded.length && bounded[0].role !== 'user') bounded.shift();
    bounded.push({ role: 'user', content: newUserText.slice(0, 8000) });
    return bounded;
  }

  async function sendPlaygroundMessage(text) {
    const ws = getWorkspace();
    const user = getUser();
    if (!ws || !user || streaming) return;
    if (!instructions.valid) {
      setTab('instructions');
      panels.instructions.querySelector('textarea:invalid')?.focus();
      return;
    }
    const clean = text.trim();
    if (!clean) return;
    const targetId = ws.id;

    const historyPayload = buildHistoryPayload(clean);
    const userEntry = { role: 'user', content: clean };
    const assistantEntry = { role: 'assistant', content: '' };
    chatHistory.push(userEntry, assistantEntry);
    composeInput.value = '';
    renderChatLog();

    streaming = true;
    sendBtn.disabled = true;
    const controller = new AbortController();
    streamController = controller;
    let reader = null;

    try {
      const response = await fetch(`/api/workspaces/${targetId}/ai-agent/playground`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Desk-User': String(user.id),
        },
        body: JSON.stringify({
          messages: historyPayload,
          ...(ws.role === 'owner' ? { overrides: currentFormOverrides() } : {}),
          ...(ws.role === 'owner' && testCustomer ? { contactId: testCustomer.id } : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const err = await response.json().catch(() => ({ error: `Request failed (${response.status}).` }));
        throw new Error(err.error || `Request failed (${response.status}).`);
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let eventName = 'message';
      let dataLines = [];

      const dispatchSse = () => {
        if (!dataLines.length) {
          eventName = 'message';
          return;
        }
        const type = eventName || 'message';
        const raw = dataLines.join('\n');
        eventName = 'message';
        dataLines = [];
        let payload;
        try {
          payload = JSON.parse(raw);
        } catch {
          throw new Error('Received malformed AI Playground stream data.');
        }
        if (type === 'delta' && payload.text) {
          assistantEntry.content += payload.text;
          renderChatLog();
        } else if (type === 'tool_call' && payload.name) {
          assistantEntry.tools = [...(assistantEntry.tools || []), `${payload.name}…`];
          renderChatLog();
        } else if (type === 'tool_result' && payload.name) {
          const idx = (assistantEntry.tools || []).findIndex(t => t === `${payload.name}…`);
          const label = `${payload.name} (${payload.ok ? 'ok' : 'err'})`;
          if (idx >= 0) assistantEntry.tools[idx] = label;
          else assistantEntry.tools = [...(assistantEntry.tools || []), label];
          renderChatLog();
        } else if (type === 'meta') {
          const seconds = Number.isFinite(payload.latencyMs) ? ` · ${(payload.latencyMs / 1000).toFixed(1)} s` : '';
          assistantEntry.answeredBy = `${payload.cache?.instantReply ? 'Instant Q&A' : 'AI agent'}${seconds}`;
          renderChatLog();
          if (data && currentWorkspace?.id === targetId) {
            data.recentRuns = [{ ...payload, source: 'playground', createdAt: new Date().toISOString() }, ...(data.recentRuns || [])].slice(0, 25);
          }
          renderInspector(payload);
          if (sourcesData?.totals?.chunkCount === 0 && payload.retrievedChunks?.length > 0) {
            void reloadSources();
          }
        } else if (type === 'error') {
          throw new Error(payload.error || 'AI Playground failed.');
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, idx).replace(/\r$/, '');
          buffer = buffer.slice(idx + 1);
          if (line === '') {
            dispatchSse();
          } else if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trimStart());
          }
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) {
        for (const rawLine of buffer.split('\n')) {
          const line = rawLine.replace(/\r$/, '');
          if (line.startsWith('event:')) eventName = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
        }
      }
      dispatchSse();

      if (!assistantEntry.content.trim()) {
        assistantEntry.role = 'error';
        assistantEntry.content = 'The AI model returned an empty response.';
        userEntry.failed = true;
        renderChatLog();
      }
    } catch (error) {
      if (error.name !== 'AbortError' && currentWorkspace?.id === targetId) {
        userEntry.failed = true;
        if (assistantEntry.content.trim()) {
          chatHistory.push({ role: 'error', content: error.message || 'Stream interrupted.' });
        } else {
          assistantEntry.role = 'error';
          assistantEntry.content = error.message || 'Could not reach AI Playground.';
        }
        renderChatLog();
      }
    } finally {
      reader?.releaseLock();
      if (streamController === controller) {
        streaming = false;
        streamController = null;
        sendBtn.disabled = false;
        composeInput.focus();
      }
    }
  }

  starterEl.addEventListener('click', event => {
    const chip = event.target.closest('[data-starter]');
    if (chip) void sendPlaygroundMessage(chip.dataset.starter);
  });

  composeForm.addEventListener('submit', event => {
    event.preventDefault();
    void sendPlaygroundMessage(composeInput.value);
  });

  composeInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void sendPlaygroundMessage(composeInput.value);
    }
  });

  clearBtn.addEventListener('click', () => {
    if (streamController) {
      streamController.abort();
      streamController = null;
    }
    streaming = false;
    sendBtn.disabled = false;
    chatHistory = [];
    renderChatLog();
  });

  syncHelpBtn.addEventListener('click', async () => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    syncHelpBtn.disabled = true;
    try {
      const res = await api(`/api/workspaces/${targetId}/ai-agent/sources/help-center/sync`, 'POST', {});
      if (currentWorkspace?.id !== targetId) return;
      await reloadSources();
      notice(`Synced ${res.synced} Help Center article(s)`);
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) syncHelpBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  retrainBtn.addEventListener('click', async () => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    retrainBtn.disabled = true;
    try {
      const res = await api(`/api/workspaces/${targetId}/ai-agent/sources/retrain`, 'POST', {});
      if (currentWorkspace?.id !== targetId) return;
      sourcesData = res;
      renderSources();
      notice(`Retrained ${res.reindexed} chunk(s)`);
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) retrainBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  sourceForms.website.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const btn = sourceForms.website.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const f = sourceForms.website.elements;
      await api(`/api/workspaces/${targetId}/ai-agent/sources/website`, 'POST', {
        mode: f.mode.value,
        title: f.title.value,
        url: f.url.value,
        maxPages: Number(f.maxPages.value),
        maxDepth: Number(f.maxDepth.value),
        includePatterns: f.includePatterns.value,
        excludePatterns: f.excludePatterns.value,
      });
      if (currentWorkspace?.id !== targetId) return;
      sourceForms.website.reset();
      f.maxPages.value = '25';
      f.maxDepth.value = '2';
      await reloadSources();
      notice('Website source crawled and indexed');
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) btn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  sourceForms.file.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const fileInput = sourceForms.file.elements.file;
    const file = fileInput.files?.[0];
    if (!file) return notice('Choose a file to upload.');
    if (file.size > 5 * 1024 * 1024) return notice('Files must be at most 5 MB.');
    const btn = sourceForms.file.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      await api(`/api/workspaces/${targetId}/ai-agent/sources/file`, 'POST', {
        filename: file.name,
        mimeType: file.type,
        title: sourceForms.file.elements.title.value,
        contentBase64: btoa(binary),
      });
      if (currentWorkspace?.id !== targetId) return;
      sourceForms.file.reset();
      await reloadSources();
      notice('File extracted and indexed');
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) btn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  sourceForms.text.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const btn = sourceForms.text.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const f = sourceForms.text.elements;
      await api(`/api/workspaces/${targetId}/ai-agent/sources/text`, 'POST', {
        title: f.title.value,
        content: f.content.value,
      });
      if (currentWorkspace?.id !== targetId) return;
      sourceForms.text.reset();
      await reloadSources();
      notice('Text snippet indexed');
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) btn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  sourceForms.qa.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const btn = sourceForms.qa.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      const f = sourceForms.qa.elements;
      await api(`/api/workspaces/${targetId}/ai-agent/sources/qa`, 'POST', {
        question: f.question.value,
        answer: f.answer.value,
        instantReply: f.instantReply.checked,
      });
      if (currentWorkspace?.id !== targetId) return;
      sourceForms.qa.reset();
      await reloadSources();
      notice('Q&A pair added');
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) btn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  sourcesListEl.addEventListener('change', async event => {
    const prioritySelect = event.target.closest('[data-source-priority]');
    if (prioritySelect) {
      const ws = currentWorkspace;
      if (!ws || ws.role !== 'owner') return;
      const targetId = ws.id;
      const previous = prioritySelect.value === 'low' ? 'normal' : 'low';
      try {
        await api(`/api/workspaces/${targetId}/ai-agent/sources/${prioritySelect.dataset.sourcePriority}`, 'PATCH', {
          priority: prioritySelect.value,
        });
        if (currentWorkspace?.id === targetId) await reloadSources();
      } catch (error) {
        if (currentWorkspace?.id === targetId) {
          prioritySelect.value = previous;
          notice(error.message);
        }
      }
      return;
    }
    const toggle = event.target.closest('[data-toggle-source]');
    const ws = currentWorkspace;
    if (!toggle || !ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    try {
      await api(`/api/workspaces/${targetId}/ai-agent/sources/${toggle.dataset.toggleSource}`, 'PATCH', {
        enabled: toggle.checked,
      });
      if (currentWorkspace?.id === targetId) await reloadSources();
    } catch (error) {
      if (currentWorkspace?.id === targetId) {
        toggle.checked = !toggle.checked;
        notice(error.message);
      }
    }
  });

  sourcesListEl.addEventListener('click', async event => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const syncHelp = event.target.closest('[data-sync-help]');
    const syncSavedRepliesBtn = event.target.closest('[data-sync-saved-replies]');
    const syncInternalBtn = event.target.closest('[data-sync-internal-articles]');
    const syncSrc = event.target.closest('[data-sync-source]');
    const delSrc = event.target.closest('[data-delete-source]');
    if (syncHelp) {
      syncHelpBtn.click();
    } else if (syncSavedRepliesBtn || syncInternalBtn) {
      const btn = syncSavedRepliesBtn || syncInternalBtn;
      const endpoint = syncSavedRepliesBtn ? 'saved-replies/sync' : 'internal-articles/sync';
      btn.disabled = true;
      try {
        const res = await api(`/api/workspaces/${targetId}/ai-agent/sources/${endpoint}`, 'POST', {});
        if (currentWorkspace?.id !== targetId) return;
        await reloadSources();
        notice(`Synced ${res.synced} ${syncSavedRepliesBtn ? 'Saved Reply(s)' : 'internal article(s)'}`);
      } catch (error) {
        if (currentWorkspace?.id === targetId) notice(error.message);
      } finally {
        if (currentWorkspace?.id === targetId && btn.isConnected) btn.disabled = currentWorkspace.role !== 'owner';
      }
    } else if (syncSrc) {
      syncSrc.disabled = true;
      try {
        await api(`/api/workspaces/${targetId}/ai-agent/sources/${syncSrc.dataset.syncSource}/sync`, 'POST', {});
        if (currentWorkspace?.id !== targetId) return;
        await reloadSources();
        notice('Source re-synced');
      } catch (error) {
        if (currentWorkspace?.id === targetId) notice(error.message);
      } finally {
        if (currentWorkspace?.id === targetId && syncSrc.isConnected) syncSrc.disabled = false;
      }
    } else if (delSrc) {
      delSrc.disabled = true;
      try {
        await api(`/api/workspaces/${targetId}/ai-agent/sources/${delSrc.dataset.deleteSource}`, 'DELETE');
        if (currentWorkspace?.id !== targetId) return;
        await reloadSources();
        notice('Source deleted');
      } catch (error) {
        if (currentWorkspace?.id === targetId) {
          notice(error.message);
          if (delSrc.isConnected) delSrc.disabled = false;
        }
      }
    }
  });

  qaListEl.addEventListener('click', async event => {
    const toggle = event.target.closest('[data-instant-qa]');
    if (toggle && currentWorkspace?.role === 'owner') {
      const qa = sourcesData?.qaEntries.find(item => item.id === Number(toggle.dataset.instantQa));
      if (!qa) return;
      const targetId = currentWorkspace.id;
      toggle.disabled = true;
      try {
        await api(`/api/workspaces/${targetId}/ai-agent/sources/qa/${qa.id}`, 'PATCH', {
          instantReply: !qa.instantReply, updatedAt: qa.updatedAt,
        });
        if (currentWorkspace?.id !== targetId) return;
        await reloadSources();
        notice(qa.instantReply ? 'Instant reply disabled' : 'Instant reply approved');
      } catch (error) {
        if (currentWorkspace?.id === targetId) notice(error.message);
      } finally {
        if (toggle.isConnected) toggle.disabled = false;
      }
      return;
    }
    const delQa = event.target.closest('[data-delete-qa]');
    const ws = currentWorkspace;
    if (!delQa || !ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    delQa.disabled = true;
    try {
      await api(`/api/workspaces/${targetId}/ai-agent/sources/qa/${delQa.dataset.deleteQa}`, 'DELETE');
      if (currentWorkspace?.id !== targetId) return;
      await reloadSources();
      notice('Q&A entry deleted');
    } catch (error) {
      if (currentWorkspace?.id === targetId) {
        notice(error.message);
        if (delQa.isConnected) delQa.disabled = false;
      }
    }
  });

  distillRunBtn?.addEventListener('click', async () => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    distillRunBtn.disabled = true;
    try {
      const res = await api(`/api/workspaces/${targetId}/ai-agent/distill/run`, 'POST', {});
      if (currentWorkspace?.id !== targetId) return;
      distillData = { jobs: res.jobs || [], candidates: res.candidates || [], voiceProfile: res.voiceProfile };
      renderDistill();
      notice(`Scanned ${res.job?.conversationsScanned ?? 0} conversation(s)`);
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) distillRunBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  distillCandidatesEl?.addEventListener('click', async event => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const approveBtn = event.target.closest('[data-approve-distill]');
    const rejectBtn = event.target.closest('[data-reject-distill]');
    const btn = approveBtn || rejectBtn;
    if (!btn) return;
    btn.disabled = true;
    const candId = approveBtn ? approveBtn.dataset.approveDistill : rejectBtn.dataset.rejectDistill;
    const action = approveBtn ? 'approve' : 'reject';
    try {
      await api(`/api/workspaces/${targetId}/ai-agent/distill/candidates/${candId}/${action}`, 'POST', {});
      if (currentWorkspace?.id !== targetId) return;
      await reloadSources();
      notice(approveBtn ? 'Approved & synced to AI knowledge' : 'Candidate rejected');
    } catch (error) {
      if (currentWorkspace?.id === targetId) {
        notice(error.message);
        if (btn.isConnected) btn.disabled = false;
      }
    }
  });

  voiceForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    voiceSaveBtn.disabled = true;
    try {
      const lines = text => String(text || '').split('\n').map(l => l.trim()).filter(Boolean);
      const res = await api(`/api/workspaces/${targetId}/ai-agent/voice`, 'PUT', {
        toneSummary: voiceForm.elements.toneSummary.value,
        dos: lines(voiceForm.elements.dos.value),
        donts: lines(voiceForm.elements.donts.value),
        escalationGuide: voiceForm.elements.escalationGuide.value,
      });
      if (currentWorkspace?.id !== targetId) return;
      if (distillData) distillData.voiceProfile = res.voiceProfile;
      renderDistill();
      notice('Brand voice profile saved');
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) voiceSaveBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  procedureCancelEditBtn?.addEventListener('click', () => {
    resetProcedureForm();
  });

  procedureForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    procedureSaveBtn.disabled = true;
    try {
      const f = procedureForm.elements;
      const payload = {
        name: f.name.value,
        targetTeamId: f.targetTeamId.value ? Number(f.targetTeamId.value) : null,
        triggerDescription: f.triggerDescription.value,
        triggerKeywords: f.triggerKeywords.value,
        stepsText: f.stepsText.value,
        enabled: f.enabled.checked,
      };
      if (editingProcedureId) {
        await api(`/api/workspaces/${targetId}/ai-agent/procedures/${editingProcedureId}`, 'PUT', payload);
      } else {
        await api(`/api/workspaces/${targetId}/ai-agent/procedures`, 'POST', payload);
      }
      if (currentWorkspace?.id !== targetId) return;
      resetProcedureForm();
      await reloadActions();
      notice('Procedure saved');
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) procedureSaveBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  proceduresListEl?.addEventListener('click', async event => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const editBtn = event.target.closest('[data-edit-procedure]');
    const delBtn = event.target.closest('[data-delete-procedure]');
    if (editBtn && procedureForm) {
      const proc = proceduresData?.procedures?.find(p => p.id === Number(editBtn.dataset.editProcedure));
      if (!proc) return;
      editingProcedureId = proc.id;
      procedureForm.elements.name.value = proc.name;
      procedureForm.elements.targetTeamId.value = proc.targetTeamId ? String(proc.targetTeamId) : '';
      procedureForm.elements.triggerDescription.value = proc.triggerDescription;
      procedureForm.elements.triggerKeywords.value = (proc.triggerKeywords || []).join(', ');
      procedureForm.elements.stepsText.value = proc.stepsText;
      procedureForm.elements.enabled.checked = Boolean(proc.enabled);
      if (procedureFormTitle) procedureFormTitle.textContent = `Edit Procedure: ${proc.name}`;
      if (procedureCancelEditBtn) procedureCancelEditBtn.hidden = false;
    } else if (delBtn) {
      delBtn.disabled = true;
      try {
        await api(`/api/workspaces/${targetId}/ai-agent/procedures/${delBtn.dataset.deleteProcedure}`, 'DELETE');
        if (currentWorkspace?.id !== targetId) return;
        if (editingProcedureId === Number(delBtn.dataset.deleteProcedure)) resetProcedureForm();
        await reloadActions();
        notice('Procedure deleted');
      } catch (error) {
        if (currentWorkspace?.id === targetId) {
          notice(error.message);
          if (delBtn.isConnected) delBtn.disabled = false;
        }
      }
    }
  });

  async function handleActionToggle(event) {
    const toggle = event.target.closest('[data-toggle-action], [data-procedure-action]');
    const ws = currentWorkspace;
    if (!toggle || !ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    try {
      await api(`/api/workspaces/${targetId}/ai-agent/actions/${toggle.dataset.toggleAction || toggle.dataset.procedureAction}`, 'PUT',
        toggle.dataset.procedureAction ? { procedureId: Number(toggle.value) || null } : { enabled: toggle.checked });
      if (currentWorkspace?.id === targetId) await reloadActions();
    } catch (error) {
      if (currentWorkspace?.id === targetId) {
        renderActions();
        notice(error.message);
      }
    }
  }
  builtinActionsEl.addEventListener('change', handleActionToggle);
  builtinActionsEl.addEventListener('toggle', event => {
    const details = event.target.closest?.('[data-when-action]');
    if (!details) return;
    const id = Number(details.dataset.whenAction);
    if (details.open) openWhenToUse.add(id); else openWhenToUse.delete(id);
  }, true);
  builtinActionsEl.addEventListener('input', event => {
    const form = event.target.closest('[data-when-form]');
    if (form) whenToUseDrafts.set(Number(form.dataset.whenForm), form.elements.whenToUse.value);
  });
  builtinActionsEl.addEventListener('submit', async event => {
    const form = event.target.closest('[data-when-form]');
    const ws = currentWorkspace;
    if (!form) return;
    event.preventDefault();
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api(`/api/workspaces/${targetId}/ai-agent/actions/${form.dataset.whenForm}`, 'PUT', { whenToUse: form.elements.whenToUse.value });
      if (currentWorkspace?.id !== targetId) return;
      whenToUseDrafts.delete(Number(form.dataset.whenForm));
      notice('When to use saved');
      await reloadActions();
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      button.disabled = false;
    }
  });
  httpActionsEl.addEventListener('change', handleActionToggle);

  httpActionsEl.addEventListener('click', async event => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    const editBtn = event.target.closest('[data-edit-action]');
    const testBtn = event.target.closest('[data-test-action]');
    const delBtn = event.target.closest('[data-delete-action]');
    if (editBtn || testBtn) {
      const id = Number((editBtn || testBtn).dataset[editBtn ? 'editAction' : 'testAction']);
      const action = actionsData?.actions?.find(a => a.id === id);
      if (action) actionEditor.open(action, testBtn ? 'test' : 'general');
    } else if (delBtn) {
      delBtn.disabled = true;
      try {
        await api(`/api/workspaces/${targetId}/ai-agent/actions/${delBtn.dataset.deleteAction}`, 'DELETE');
        if (currentWorkspace?.id !== targetId) return;
        await reloadActions();
        notice('Action deleted');
      } catch (error) {
        if (currentWorkspace?.id === targetId) {
          notice(error.message);
          if (delBtn.isConnected) delBtn.disabled = false;
        }
      }
    }
  });

  chatbaseFile?.addEventListener('change', async () => {
    const ws = currentWorkspace;
    const file = chatbaseFile.files?.[0];
    if (!file) return;
    if (file.size > 1_900_000) {
      notice('Chatbase JSON file must be under 1.9 MB.');
      chatbaseFile.value = '';
      return;
    }
    try {
      const text = await file.text();
      if (currentWorkspace?.id === ws?.id) chatbaseJson.value = text;
    } catch {
      notice('Could not read the selected JSON file.');
    }
  });

  root.querySelector('#ai-import-key').addEventListener('click', async event => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const response = await api('/api/workspaces/' + ws.id + '/ai-agent/action-import-key', 'POST', {});
      if (currentWorkspace?.id === ws.id) root.querySelector('#ai-import-public').value = response.publicKey;
    } catch (error) {
      if (currentWorkspace?.id === ws.id) chatbaseStatus.textContent = error.message;
    } finally {
      if (currentWorkspace?.id === ws.id) btn.disabled = false;
    }
  });

  chatbaseForm?.addEventListener('submit', async event => {
    event.preventDefault();
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    let parsed;
    try {
      parsed = JSON.parse(chatbaseJson.value);
    } catch {
      chatbaseStatus.textContent = 'Invalid JSON export. Paste a valid Chatbase JSON object.';
      return;
    }
    const targetId = ws.id;
    chatbaseBtn.disabled = true;
    chatbaseStatus.textContent = 'Importing…';
    try {
      const res = await api(`/api/workspaces/${targetId}/ai-agent/import-chatbase`, 'POST', parsed);
      if (currentWorkspace?.id !== targetId) return;
      const { imported = {}, warnings = [] } = res;
      chatbaseStatus.textContent = `Imported: ${imported.qaAdded || 0} Q&A, ${imported.textsAdded || 0} texts, ${imported.actionsAdded || 0} actions and ${imported.proceduresAdded || 0} procedures. Review and enable imported actions and procedures.` +
        (warnings.length ? ' ' + warnings.join(' ') : '');
      notice('Import complete');
      chatbaseForm.reset();
      await Promise.all([reload({ background: true }), reloadSources(), reloadActions()]);
    } catch (error) {
      if (currentWorkspace?.id === targetId) chatbaseStatus.textContent = error.message;
    } finally {
      if (currentWorkspace?.id === targetId) chatbaseBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  async function reloadAnalytics() {
    if (!currentWorkspace || !analyticsKpisEl) return;
    const targetId = currentWorkspace.id;
    const seq = ++analyticsSeq;
    const days = Number(analyticsDaysSelect?.value || 30);
    try {
      const [payload, gapsPayload, evalsPayload] = await Promise.all([
        api(`/api/workspaces/${targetId}/ai-agent/analytics?days=${days}`),
        api(`/api/workspaces/${targetId}/ai-agent/gaps`),
        api(`/api/workspaces/${targetId}/ai-agent/evals`),
      ]);
      if (seq !== analyticsSeq || currentWorkspace?.id !== targetId) return;
      analyticsData = payload;
      gapsData = gapsPayload;
      const latestRun = evalsPayload?.runs?.[0];
      if (latestRun) {
        evalData = await api(`/api/workspaces/${targetId}/ai-agent/evals/${latestRun.id}`);
        if (seq !== analyticsSeq || currentWorkspace?.id !== targetId) return;
      } else {
        evalData = null;
      }
      renderAnalytics();
    } catch (error) {
      if (seq === analyticsSeq && currentWorkspace?.id === targetId) notice(error.message);
    }
  }

  function renderAnalytics() {
    if (!analyticsKpisEl) return;
    const isOwner = currentWorkspace?.role === 'owner';
    if (evalRunBtn) evalRunBtn.disabled = !isOwner;
    if (!analyticsData) {
      analyticsKpisEl.replaceChildren();
      root.querySelector('#ai-cache-kpis')?.replaceChildren();
      analyticsCitationsEl?.replaceChildren();
      analyticsActionsEl?.replaceChildren();
      analyticsReviewEl?.replaceChildren();
      gapsListEl?.replaceChildren();
      evalCasesEl?.replaceChildren();
      return;
    }
    const c = analyticsData.conversations || {};
    const r = analyticsData.runs || {};
    const cards = [
      ['AI Conversations', String(c.total ?? 0)],
      ['Deflection Rate', `${c.deflectionRate ?? 0}%`],
      ['AI Resolution Rate', `${c.resolutionRate ?? 0}%`],
      ['Handed Off to Humans', String(c.handedOff ?? 0)],
      ['Messenger AI Replies', String(r.widgetTotal ?? 0)],
      ['Avg Response Latency', `${r.avgLatencyMs ?? 0} ms`],
      ['CSAT 👍 Rating', r.csatRate === null || r.csatRate === undefined ? '—' : `${r.csatRate}%`],
      ['Token Usage', `${(r.promptTokens || 0) + (r.completionTokens || 0)}`],
    ];
    analyticsKpisEl.innerHTML = cards.map(([label, val]) => `
      <div class="ai-kv"><span>${escape(label)}</span><strong>${escape(val)}</strong></div>`).join('');

    const cache = r.cache || {};
    const cacheEl = root.querySelector('#ai-cache-kpis');
    if (cacheEl) cacheEl.innerHTML = cache.measuredRuns ? cacheCards([
      ['Cached input tokens', cache.cachedTokens], ['Input reused', cachePercent(cache.promptHitRate)],
      ['Cache write tokens', cache.cacheWriteTokens], ['Instant replies', cache.instantReplies],
      ['Search hit rate', cachePercent(cache.searchHitRate)], ['Search hits', `${cache.searchHits} / ${cache.searches}`],
      ['Est. AI cost', cacheMoney(cache.estimatedUsd)], ['Net prompt savings', cacheMoney(cache.savingsUsd)],
    ]) : '<p class="ai-inspector-empty">No measured runs in this period.</p>';
    analyticsCitationsEl.innerHTML = (analyticsData.topCitations || []).length
      ? analyticsData.topCitations.map(item => `
          <div class="ai-source-row">
            <div class="ai-source-info"><strong>${escape(item.title)}</strong>${item.url ? `<div class="ai-source-meta">${escape(item.url)}</div>` : ''}</div>
            <span class="ai-kind-badge">${escape(String(item.count))}×</span>
          </div>`).join('')
      : '<p class="ai-inspector-empty">No source citations recorded yet.</p>';

    analyticsActionsEl.innerHTML = (analyticsData.topActions || []).length
      ? analyticsData.topActions.map(item => `
          <div class="ai-source-row">
            <div class="ai-source-info"><strong>${escape(item.name)}</strong><div class="ai-source-meta">${escape(String(item.avgLatencyMs))} ms avg${item.errorCount ? ` · ${escape(String(item.errorCount))} errors` : ''}</div></div>
            <span class="ai-kind-badge">${escape(String(item.count))}×</span>
          </div>`).join('')
      : '<p class="ai-inspector-empty">No AI actions executed yet.</p>';

    analyticsReviewEl.innerHTML = (analyticsData.needsReview || []).length
      ? analyticsData.needsReview.map(item => `
          <div class="ai-source-row">
            <div class="ai-source-info">
              <div class="ai-source-title-row">
                <strong>${escape(item.customerQuestion || item.subject || `Conversation #${item.conversationId}`)}</strong>
                <span class="ai-kind-badge">${item.feedback === 'down' ? '👎 Downvoted' : 'Escalated'}</span>
              </div>
              <div class="ai-source-meta">${escape((item.aiAnswer || item.escalationReason || '').slice(0, 180))}</div>
            </div>
            <div class="ai-source-controls">
              ${currentWorkspace?.role === 'owner' ? `<button type="button" class="button small" data-analytics-revise="${item.runId}">Revise answer</button>` : ''}
              <button type="button" class="button small" data-analytics-open="${item.conversationId}">Open in Inbox</button>
            </div>
          </div>`).join('')
      : '<p class="ai-inspector-empty">No escalated or downvoted replies in this window.</p>';

    if (gapsListEl) {
      const gaps = gapsData?.gaps || [];
      gapsListEl.innerHTML = gaps.length
        ? gaps.map((gap, idx) => `
            <div class="ai-source-row">
              <div class="ai-source-info">
                <div class="ai-source-title-row">
                  <strong>${escape(gap.question || gap.topic)}</strong>
                  <span class="ai-kind-badge">${escape(gap.source)}</span>
                </div>
                <div class="ai-source-meta">${escape(gap.detail || '')}</div>
              </div>
              <div class="ai-source-controls">
                ${isOwner ? `<button type="button" class="button small" data-gap-to-qa="${idx}">Turn into Q&amp;A</button>` : ''}
              </div>
            </div>`).join('')
        : '<p class="ai-inspector-empty">No knowledge gaps detected right now.</p>';
    }

    if (evalCasesEl) {
      const run = evalData?.run;
      if (evalSummaryEl) {
        evalSummaryEl.textContent = run
          ? `Latest eval (${run.state}): ${run.totalCases} case(s) · ${run.passRate}% pass rate · avg score ${Math.round((run.avgScore || 0) * 100)}%`
          : 'Replay resolved customer inquiries against your current AI settings in strict read-only mode (no customer impact or ticket mutations).';
      }
      const cases = evalData?.cases || [];
      evalCasesEl.innerHTML = cases.length
        ? cases.map(item => `
            <div class="ai-source-row">
              <div class="ai-source-info">
                <div class="ai-source-title-row">
                  <strong>${escape(item.question.slice(0, 120))}</strong>
                  <span class="ai-status-pill" data-state="${item.passed ? 'ready' : 'error'}">${item.passed ? 'PASS' : 'NEEDS WORK'} (${Math.round(((item.groundedScore + item.completenessScore) / 2) * 100)}%)</span>
                </div>
                <div class="ai-source-meta">AI: ${escape((item.aiReply || '').slice(0, 180))}${(item.aiReply || '').length > 180 ? '…' : ''}<br>${escape(item.judgeReason || '')}</div>
              </div>
            </div>`).join('')
        : '<p class="ai-inspector-empty">No shadow evaluation runs yet. Click Run Shadow Eval to benchmark.</p>';
    }
  }

  analyticsDaysSelect?.addEventListener('change', () => { void reloadAnalytics(); });
  analyticsReviewEl?.addEventListener('click', event => {
    const openBtn = event.target.closest('[data-analytics-open]');
    if (openBtn) {
      openConversation?.(Number(openBtn.dataset.analyticsOpen));
      return;
    }
    const reviseBtn = event.target.closest('[data-analytics-revise]');
    if (reviseBtn) {
      const item = analyticsData?.needsReview?.find(r => r.runId === Number(reviseBtn.dataset.analyticsRevise));
      if (item) openReviseAnswer?.({ runId: item.runId, question: item.customerQuestion || item.subject || '', answer: item.aiAnswer || '' });
    }
  });

  gapsListEl?.addEventListener('click', event => {
    const btn = event.target.closest('[data-gap-to-qa]');
    if (!btn) return;
    const gap = gapsData?.gaps?.[Number(btn.dataset.gapToQa)];
    if (gap) openReviseAnswer?.({ question: gap.question || gap.topic || '', expected: gap.suggestedAnswer || '' });
  });

  evalRunBtn?.addEventListener('click', async () => {
    const ws = currentWorkspace;
    if (!ws || ws.role !== 'owner') return;
    const targetId = ws.id;
    evalRunBtn.disabled = true;
    try {
      const res = await api(`/api/workspaces/${targetId}/ai-agent/evals/run`, 'POST', {});
      if (currentWorkspace?.id !== targetId) return;
      evalData = res;
      renderAnalytics();
      notice(`Shadow eval finished: ${res.run?.passRate ?? 0}% pass rate`);
    } catch (error) {
      if (currentWorkspace?.id === targetId) notice(error.message);
    } finally {
      if (currentWorkspace?.id === targetId) evalRunBtn.disabled = currentWorkspace.role !== 'owner';
    }
  });

  // After Improve answer saves a Q&A: show the revision in Activity and the new entry in Sources.
  function revised() {
    activity.revised();
    if (activeTab === 'sources' && currentWorkspace) void reloadSources();
  }

  // The Get started guide opens the page on Sources or Settings.
  function showTab(tab) {
    if (panels[tab]) setTab(tab);
  }

  return { selectWorkspace, reload, revised, showTab };
}
