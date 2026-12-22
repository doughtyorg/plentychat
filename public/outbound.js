import { messageParts } from './message-links.js';
import { initOutboundSmartLinks } from './outbound-smart-links.js';
import { initOutboundEngagement } from './outbound-engagement.js';

const $ = selector => document.querySelector(selector);
const channels = { 'in-app': 'In-app message', email: 'Email' };
const states = { draft: 'Draft', live: 'Live', scheduled: 'Scheduled', paused: 'Paused', sending: 'Sending', sent: 'Finished', completed_with_errors: 'Finished with errors' };
const headings = { status: 'Status', channel: 'Channel', audience: 'Audience', sender: 'Sender', source: 'Source', labels: 'Tags', sent: 'Sent', updated: 'Updated' };
// Channel and source already show in each row's type icon and subtitle; saved views can add them back.
const defaultColumns = ['status', 'audience', 'sender', 'labels', 'sent', 'updated'];
const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const formatDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const formatCount = new Intl.NumberFormat();
const cohortsByName = { control:'Version A', variant:'Version B', holdout:'Holdout' };

export function initOutbound({ api, escape, icon, notice, openSequence }) {
  const view = $('#outbound-view');
  const library = $('#outbound-library');
  const results = $('#outbound-results');
  const resultCount = $('#outbound-result-count');
  const newMessage = $('#new-outbound-message');
  const filterToggle = $('#toggle-outbound-filters');
  const filterFields = $('#outbound-filter-fields');
  const activeFilters = $('#outbound-active-filters');
  const resetFilters = $('#reset-outbound-filters');
  const statusButtons = [...library.querySelectorAll('[data-outbound-filter]')];
  const editor = $('#outbound-editor');
  const form = $('#outbound-form');
  const studio = $('#outbound-content-section');
  const canvasModes = $('#outbound-canvas-modes');
  const canvasSize = $('#outbound-email-viewport');
  const segment = form.elements.segmentId;
  const formatDialog = $('#outbound-format-dialog');
  const confirm = $('#outbound-confirm');
  const cancel = confirm.querySelector('button[type="submit"]');
  const send = $('#send-outbound');
  const review = $('#review-outbound');
  const save = $('#save-outbound');
  const back = $('#back-outbound');
  const libraryDialog = $('#outbound-library-dialog');
  const libraryForm = $('#outbound-library-form');
  const debugDialog = $('#outbound-debug-dialog');
  const debugForm = $('#outbound-debug-form');
  const libraryFields = { query: $('#outbound-search'), channel: $('#outbound-channel-filter'), source: $('#outbound-source-filter'),
    sender: $('#outbound-sender-filter'), label: $('#outbound-label-filter') };
  const savedView = $('#outbound-saved-view');
  const template = $('#outbound-template');
  const selected = new Set();
  let workspace;
  let catalog;
  let catalogReady = false;
  let resultMarkup;
  let returnFocusSelector;
  let formatFromEmpty = false;
  let libraryScrollTop = 0;
  let current;
  let filter = 'all';
  let selection = 0;
  let listRequest = 0;
  let audienceRequest = 0;
  let eligible;
  let busy = false;
  let timer;
  let dialogMode;
  let columns = [...defaultColumns];
  let recipientIds = [];
  const testDialog=$('#outbound-test-dialog');
  const testForm=$('#outbound-test-form');
  const testDownload=$('#outbound-test-download');
  const testFeedback=$('#outbound-test-feedback');
  const emailImage=$('#outbound-email-image');
  let testUrl;
  const timeField = value => value == null ? '' : new Date(value - new Date(value).getTimezoneOffset()*60_000).toISOString().slice(0,16);
  const readTime = field => field.value ? Date.parse(field.value) : null;

  const path = suffix => '/api/workspaces/' + workspace.id + '/outbound' + suffix;
  const isEmail = () => form.elements.channel.value === 'email';
  const isTransactional = () => isEmail() && form.elements.emailPurpose.value === 'transactional';
  const canSendEmail = () => catalog.email?.mode && catalog.email.mode !== 'unavailable';
  const assetPath = id => '/api/workspaces/'+workspace.id+'/outbound-images'+(id ? '/'+id : '');

  const transferDialog=$('#transfer-dialog');
  const transferFile=$('#transfer-file');
  const transferStatus=$('#transfer-status');
  const transferCheck=$('#transfer-check');
  const transferPaused=$('#transfer-paused');
  const transferLaunch=$('#transfer-launch');
  let reviewed=null;
  function clearReview() {
    reviewed=null;
    transferCheck.hidden=transferLaunch.hidden=transferLaunch.disabled=true;
    transferPaused.checked=false;
  }
  $('#open-transfer').addEventListener('click',()=>{
    clearReview();
    transferStatus.textContent='';
    transferFile.value='';
    transferDialog.showModal();
  });
  transferFile.addEventListener('change',async()=>{
    clearReview();
    const file=transferFile.files[0], scope=workspace;
    if (!file) return;
    transferFile.disabled=true;
    transferStatus.textContent='Checking drafts and delivery history…';
    try {
      if (file.size>11000000) throw Error('Choose a file under 11 MB.');
      const data=JSON.parse(await file.text());
      if (workspace!==scope) return;
      const {results}=await api(path('/transfer'),'POST',{...data,action:'review'});
      if (workspace!==scope || !transferDialog.open) return;
      reviewed={...data,review:Object.fromEntries(results.map(r=>[r.source,r.hash]))};
      transferStatus.textContent=results.length+' drafts verified. No immediate sends.\n'+results.map(r=>
        r.name+' · '+r.receipts+' receipts · '+r.baseline+' current matches excluded').join('\n');
      transferCheck.hidden=transferLaunch.hidden=false;
    } catch(e) { transferStatus.textContent=e.message; }
    finally { transferFile.disabled=false; }
  });
  transferPaused.addEventListener('change',()=>{transferLaunch.disabled=!reviewed||!transferPaused.checked;});
  transferLaunch.addEventListener('click',async()=>{
    if (!reviewed||!transferPaused.checked) return;
    const scope=workspace;
    transferLaunch.disabled=transferFile.disabled=transferPaused.disabled=true;
    const input=reviewed;
    reviewed=null;
    try {
      const {results}=await api(path('/transfer'),'POST',{...input,action:'activate',sourcePaused:true});
      if (scope!==workspace) return;
      transferStatus.textContent=results.length+' ongoing campaigns activated. No immediate sends.\n'+
        results.map(r=>r.name+' · '+r.keys+' identity exclusions').join('\n');
      reload();
    } catch(e) { transferStatus.textContent=e.message; }
    finally {
      clearReview();
      transferFile.disabled=transferPaused.disabled=false;
      transferFile.value='';
    }
  });
  transferDialog.addEventListener('close',clearReview);

  function emailDesign() {
    const {emailImageId,emailImageAlt,emailActionLabel,emailActionUrl}=form.elements;
    if (!isEmail() || !(emailImageId.value || emailActionLabel.value.trim() || emailActionUrl.value.trim())) return null;
    return { imageId:Number(emailImageId.value)||null, imageAlt:emailImageAlt.value.trim(),
      actionLabel:emailActionLabel.value.trim(),actionUrl:emailActionUrl.value.trim() };
  }

  function emailPolicy() {
    if (!isEmail()) return {};
    if (isTransactional()) return { emailPurpose: 'transactional', includeOptedOut: form.elements.includeOptedOut.checked };
    return { emailCategory: form.elements.emailCategory.value };
  }

  const smartLinks = initOutboundSmartLinks({ api, workspace: () => workspace, body: form.elements.body,
    isEditable: () => current?.canEdit && !busy && !isEmail(), updatePreview: renderPreview });
  const engagement=initOutboundEngagement({api,escape,workspace:()=>workspace,campaign:()=>current});

  function errorAt(selector, message = '') {
    const node = $(selector);
    node.textContent = message;
    node.hidden = !message;
  }

  function libraryEmpty(mark, title, description = '', action = '', label = '') {
    return `<div class="outbound-empty desk-empty"><span class="outbound-empty-mark desk-empty-icon" aria-hidden="true">${icon(mark)}</span>
      <h3>${title}</h3>${description ? `<p>${description}</p>` : ''}
      ${action ? `<button class="button${action === 'new' ? ' primary' : ''}" type="button" data-library-action="${action}">${label}</button>` : ''}</div>`;
  }

  const inState = (row, state) => state === 'all' || (state === 'finished' ? ['sent','completed_with_errors'].includes(row.state) :
    state === 'live' ? ['live','sending'].includes(row.state) : row.state === state);
  const rowKind = row => row.seriesId ? 'series' : row.channel === 'email' ? 'email' : row.runtime?.banner ? 'banner' : 'chat';
  const kindIcons = { series: 'sequence', email: 'mail', banner: 'banner', chat: 'chat' };
  const kindLabels = { series: 'Sequence email', email: 'Email', banner: 'Website banner', chat: 'In-app message' };
  const snippet = value => String(value || '').replace(/\{\{[^}]*\}\}/g, '…').replace(/\s+/g, ' ').trim().slice(0, 90);
  function rowSubtitle(row) {
    if (row.seriesId) return [row.seriesName, row.subject].filter(Boolean).join(' · ');
    return [kindLabels[rowKind(row)], snippet(row.channel === 'email' ? row.subject : row.body)].filter(Boolean).join(' · ');
  }

  function renderLibrary() {
    const { query, channel, source, sender, label } = librarySettings();
    const advancedCount = [channel, source, sender, label].filter(Boolean).length;
    const isFiltered = Boolean(advancedCount || query || filter !== 'all');
    const allRows = [...catalog.messages, ...catalog.series];
    const matching = allRows.filter(row => (!channel || row.channel === channel) && (!source || row.source === source) &&
      row.sender.toLowerCase().includes(sender.toLowerCase()) &&
      (!label || row.labels.some(tag => tag.toLowerCase().includes(label.toLowerCase()))) &&
      [row.name, channels[row.channel], row.segmentName, row.seriesName].some(value => value?.toLowerCase().includes(query.toLowerCase())));
    const rows = matching.filter(row => inState(row, filter));
    for (const button of statusButtons) {
      const total = matching.filter(row => inState(row, button.dataset.outboundFilter)).length;
      const output = button.querySelector('[data-outbound-count]');
      const text = catalogReady && total ? formatCount.format(total) : '';
      if (output && output.textContent !== text) output.textContent = text;
    }
    const visibleIds = new Set(rows.filter(row => row.canManage).map(row => row.id));
    for (const id of selected) if (!visibleIds.has(id)) selected.delete(id);
    activeFilters.hidden = !advancedCount;
    activeFilters.textContent = advancedCount;
    filterToggle.setAttribute('aria-label', advancedCount ? `Filters, ${advancedCount} active` : 'Filters');
    resetFilters.hidden = !isFiltered || !rows.length;
    const count = catalogReady ? `${formatCount.format(rows.length)} ${rows.length === 1 ? 'message' : 'messages'}` : '';
    if (resultCount.textContent !== count) resultCount.textContent = count;
    let markup;
    if (!catalogReady) {
      markup = $('#outbound-library-error').hidden ? libraryEmpty('clock', 'Loading messages…') :
        libraryEmpty('reopen', 'Couldn’t load messages', '', 'retry', 'Try again');
    } else if (!rows.length) {
      markup = isFiltered ? libraryEmpty('search', 'No messages match', 'Change your search or filters and try again.', 'clear', 'Clear filters') :
        libraryEmpty('send', 'Create your first message', 'Start with an email or in-app message. You can save a draft and send it later.', 'new', 'New message');
    } else {
      markup = `<table class="outbound-table"><thead><tr><th class="outbound-row-select" scope="col"><span class="visually-hidden">Select</span></th><th scope="col">Message</th>
      ${columns.map(key => `<th scope="col" data-column="${key}">${headings[key]}</th>`).join('')}<th class="outbound-row-open" scope="col"><span class="visually-hidden">Open</span></th></tr></thead><tbody>${rows.map(row => {
      const cells = { channel: channels[row.channel], audience: row.segmentName || '—', sender: row.sender,
        source: row.seriesName || 'Standalone', labels: row.labels.join(', ') || '—',
        status: `<span class="sequence-badge" data-state="${escape(row.state)}">${escape(states[row.state] || row.state)}</span>`,
        sent: row.queuedAt == null ? '—' : formatCount.format(row.sent), updated: formatDate.format(row.updatedAt) };
      const kind = rowKind(row);
      const subtitle = rowSubtitle(row);
      return `<tr>
        <td class="outbound-row-select">${row.canManage ? `<input type="checkbox" data-select-campaign="${row.id}" aria-label="Select ${escape(row.name)}">` : ''}</td>
        <th scope="row"><button class="contact-link outbound-row-link" type="button" ${row.seriesId ? `data-series="${row.seriesId}"` : `data-outbound-id="${row.id}"`}>
          <span class="outbound-row-icon" data-kind="${kind}" title="${kindLabels[kind]}">${icon(kindIcons[kind])}</span><span class="outbound-row-text"><span class="outbound-row-name">${escape(row.name)}</span>${subtitle ? `<small class="outbound-row-meta">${escape(subtitle)}</small>` : ''}</span></button></th>
        ${columns.map(key => `<td data-column="${key}">${key === 'status' ? cells[key] : key === 'sender' ?
          `<span class="outbound-cell-clip" title="${escape(cells.sender)}">${escape(cells.sender)}</span>` : key === 'updated' ?
          `<time title="${escape(cells.updated)}">${escape(formatDay.format(row.updatedAt))}</time>` : escape(cells[key])}</td>`).join('')}
        <td class="outbound-row-open" aria-hidden="true">${icon('right')}</td>
      </tr>`; }).join('')}</tbody></table>`;
    }
    if (resultMarkup !== markup) {
      results.innerHTML = markup;
      resultMarkup = markup;
    }
    for (const checkbox of results.querySelectorAll('[data-select-campaign]')) {
      checkbox.checked = selected.has(Number(checkbox.dataset.selectCampaign));
    }
    results.tabIndex = rows.length ? 0 : -1;
    renderSelection();
  }

  function setStatus(value) {
    filter = value;
    for (const button of statusButtons) button.setAttribute('aria-pressed', String(button.dataset.outboundFilter === value));
    renderLibrary();
  }

  function setFiltersOpen(open) {
    filterFields.hidden = !open;
    filterToggle.setAttribute('aria-expanded', String(open));
  }

  function clearLibraryFilters() {
    savedView.value = '';
    for (const input of Object.values(libraryFields)) input.value = '';
    setStatus('all');
  }

  function renderSelection() {
    $('#outbound-selection').hidden = selected.size === 0;
    $('#outbound-selection-count').textContent = `${selected.size} selected`;
  }

  function librarySettings() {
    return { state: filter, columns, ...Object.fromEntries(Object.entries(libraryFields).map(([key,input]) => [key,input.value.trim()])) };
  }

  function renderLibraryOptions() {
    const id = savedView.value;
    savedView.replaceChildren(new Option('Saved views', ''), ...catalog.views.map(row => new Option(row.name,row.id)));
    if (catalog.views.some(row => String(row.id) === id)) savedView.value = id;
    template.replaceChildren(new Option('Choose a template', ''), ...catalog.templates.map(row => new Option(row.name,row.id)));
    const conditionField = $('#outbound-condition-field');
    const fieldId = conditionField.value;
    conditionField.replaceChildren(new Option('Contact type','role'),
      ...catalog.attributes.map(row=>new Option(row.label,'attribute:'+row.id)));
    if ([...conditionField.options].some(option=>option.value===fieldId)) conditionField.value = fieldId;
    const reminders=form.elements.reminderField;
    const reminder=reminders.value;
    reminders.replaceChildren(new Option('No date reminder',''),...catalog.attributes.filter(row=>row.type==='date').map(row=>new Option(row.label,row.id)));
    if ([...reminders.options].some(option=>option.value===reminder)) reminders.value=reminder;
  }

  function renderSegments(value) {
    const entries = catalog.segments.slice();
    if (value && !entries.some(entry => entry.id === value))
      entries.push({ id: value, name: current?.segmentName || 'Unavailable segment' });
    segment.innerHTML = '<option value="">Choose a saved segment</option>' + entries.map(entry =>
      `<option value="${escape(entry.id)}">${escape(entry.name)}</option>`).join('');
    segment.value = value;
  }

  function renderPreview() {
    const previewing = studio.dataset.canvasMode === 'preview';
    $('#outbound-heading').textContent = form.elements.name.value.trim() || 'New message';
    $('#outbound-email-purpose').hidden = !isEmail();
    $('#outbound-email-category').hidden = !isEmail() || isTransactional();
    $('#outbound-email-include-opted-out').hidden = !isTransactional();
    $('#outbound-email-transactional-rules').hidden = !isTransactional();
    $('#outbound-email-building').hidden = !isEmail();
    const design = emailDesign();
    $('#outbound-email-clear-image').hidden = !design?.imageId;
    $('#outbound-send-test').hidden = !isEmail() || workspace.role !== 'owner';
    $('#outbound-send-test').disabled = !canSendEmail() || busy;
    renderCanvas(previewing, design);
    const emailStatus = $('#outbound-email-status');
    $('#outbound-template-controls').hidden = !isEmail() || !current?.canEdit;
    $('#outbound-presentation-label').hidden = isEmail();
    $('#outbound-reply-routing').hidden = !usesReplyRouting();
    $('#outbound-sender-fallback').hidden = form.elements.senderMode.value !== 'owner';
    form.elements.mode.querySelector('[value="event"]').disabled = isEmail();
    form.elements.mode.querySelector('[value="ongoing"]').disabled = isTransactional();
    for (const input of form.querySelectorAll('.campaign-recurrence')) input.hidden = form.elements.mode.value !== 'event';
    $('#open-outbound-smart-links').hidden = isEmail() || !current?.canEdit;
    const hasVariant = Number(form.elements.variantPercent.value) > 0;
    $('#outbound-reminder-days').hidden = !form.elements.reminderField.value;
    $('#outbound-variant-subject').hidden = !hasVariant || !isEmail();
    $('#outbound-variant-body').hidden = !hasVariant;
    for (const range of form.querySelectorAll('.campaign-hours')) range.hidden = form.elements.timing.value !== 'recipient';
    emailStatus.hidden = !isEmail() || catalog.email?.mode === 'smtp';
    emailStatus.textContent = catalog.email?.mode === 'demo' ? 'Demo mode records sends locally.' :
      'Connect a workspace email sender through SMTP to send.';
    renderSummaries();
  }

  const optionText = control => control.selectedOptions[0]?.textContent.trim() || '';
  function renderSummaries() {
    const controls = form.elements;
    const summary = (key, text) => {
      const node = form.querySelector(`[data-outbound-summary="${key}"]`);
      if (node && node.textContent !== text) node.textContent = text;
    };
    summary('content', isEmail() ? (controls.subject.value.trim() ? snippet(controls.subject.value) : 'No subject yet') :
      controls.body.value.trim() ? snippet(controls.body.value) : 'No message yet');
    summary('audience', recipientIds.length ? `${formatCount.format(recipientIds.length)} selected ${recipientIds.length === 1 ? 'contact' : 'contacts'}` :
      segment.value ? optionText(segment) : 'No audience selected');
    const start = readTime(controls.startAt);
    summary('delivery', [optionText(controls.mode), optionText(controls.timing),
      start ? 'Starts ' + formatDate.format(start) : ''].filter(Boolean).join(' · '));
    const percent = Number(controls.variantPercent.value);
    const holdout = Number(controls.holdoutPercent.value);
    summary('goal', [controls.goalEvent.value.trim() ? `Goal: ${controls.goalEvent.value.trim()} within ${controls.goalDays.value} days` : 'No conversion goal',
      percent ? `Version B ${percent}%` : '', holdout ? `${holdout}% holdout` : ''].filter(Boolean).join(' · '));
  }

  function renderCanvas(previewing, design) {
    const presentation = isEmail() ? 'email' : form.elements.presentation.value;
    const banner = presentation === 'banner';
    const scene = $('#outbound-canvas-scene');
    scene.dataset.presentation = presentation;
    scene.dataset.previewWidth = canvasSize.value;
    const kind = isEmail() ? 'email' : banner ? 'banner' : 'chat';
    const kindIcon = $('#outbound-kind-icon');
    if (kindIcon.dataset.kind !== kind) {
      kindIcon.dataset.kind = kind;
      kindIcon.innerHTML = icon(kindIcons[kind]);
    }
    $('#outbound-preview-format').textContent = { email: 'Email', message: 'Messenger', teaser: 'Messenger with launcher preview', banner: 'Website banner' }[presentation];
    canvasModes.hidden = !current.canEdit;
    for (const button of canvasModes.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.outboundCanvasMode === studio.dataset.canvasMode));
    }
    const sender = usesReplyRouting() && form.elements.senderMode.value === 'owner' ? 'Contact owner' : workspace.name;
    $('#outbound-canvas-sender').hidden = banner;
    $('#outbound-canvas-avatar').textContent = sender.split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
    $('#outbound-canvas-sender-name').textContent = sender;
    const address = $('#outbound-canvas-sender-email');
    address.hidden = !isEmail();
    address.textContent = isEmail() ? catalog.email?.from || 'Workspace email sender' : '';
    $('#outbound-subject-label').hidden = !isEmail() || previewing;
    const subject = $('#outbound-preview-subject');
    subject.hidden = !isEmail() || !previewing;
    subject.textContent = form.elements.subject.value.trim() || 'Email subject';
    $('#outbound-write-message').hidden = previewing;
    $('#outbound-message-inserts').hidden = previewing;
    $('#outbound-canvas-reply').hidden = isEmail() || banner;
    const copy = $('#outbound-preview-copy');
    copy.hidden = !previewing;
    if (previewing) {
      const body = form.elements.body.value.trim() || 'Your message will appear here.';
      if (isEmail() || banner) copy.textContent = body;
      else copy.innerHTML = messageParts(body).map(part => part.checklist || part.article || part.tour ?
        `<strong>${escape(part.text)}</strong>` : escape(part.text)).join('');
    }
    const image = $('#outbound-canvas-image');
    image.hidden = !design?.imageId;
    if (design?.imageId) {
      const source = assetPath(design.imageId);
      if (image.getAttribute('src') !== source) image.src = source;
      image.alt = design.imageAlt;
    } else image.removeAttribute('src');
    const action = $('#outbound-canvas-action');
    action.hidden = !design?.actionLabel;
    action.firstElementChild.textContent = design?.actionLabel || '';
  }

  function setCanvasMode(mode) {
    studio.dataset.canvasMode = mode;
    renderPreview();
  }

  function renderControls() {
    if (!current) return;
    const editable = current.canEdit;
    save.hidden = review.hidden = !editable;
    $('#outbound-heading').classList.toggle('visually-hidden', editable);
    form.elements.name.hidden = !editable;
    save.disabled = busy;
    review.disabled = busy || current.state === 'paused' || (isEmail() && !canSendEmail());
    back.disabled = busy;
    $('#outbound-versions').hidden = !current.id || (!current.queuedAt && current.versionNumber===1);
    $('#outbound-new-version').hidden = !current.queuedAt || !current.canManage;
    $('#outbound-new-version').disabled = busy;
    $('#outbound-audience-debug').disabled = !segment.value && !recipientIds.length;
    $('#outbound-preview-recipients').disabled = busy || (!segment.value && !recipientIds.length);
    for (const input of form.elements) {
      if (!input.closest('.outbound-canvas-toolbar')) input.disabled = !editable || busy;
    }
  }

  function exclusionList(excluded, total) {
    if (!excluded.length) return '';
    const open = $('#outbound-audience-summary .outbound-exclusions')?.open ? ' open' : '';
    const note = total > excluded.length ? `<p>Showing ${excluded.length} of ${formatCount.format(total)} exclusions.</p>` : '';
    return `<details class="outbound-exclusions"${open}>
      <summary>View excluded recipients</summary>${note}
      <ul class="outbound-sample">${excluded.map(row =>
        `<li><span>${escape(row.name)}<small>${escape(row.email || '')}</small></span><small>${escape(row.reason)}</small></li>`).join('')}</ul>
    </details>`;
  }

  function showAudience({ matched, sample, eligible: total, excluded = [] }) {
    const personalized = sample.some(row => row.copy !== undefined);
    const recipients = sample.length ? `<details class="outbound-audience-sample"${personalized ? ' open' : ''}>
      <summary>${personalized ? 'Personalized copies' : 'Sample recipients'}</summary><ul class="outbound-sample">${sample.map(row =>
      `<li><span>${escape(row.name)}${row.copy !== undefined ? '<br><small>' + escape(row.copy) + '</small>' : ''}</span>${row.email ? '<small>' + escape(row.email) + '</small>' : ''}</li>`).join('')}</ul></details>` : '';
    const excludedCount = matched - total;
    const note = excludedCount ? `${formatCount.format(excludedCount)} excluded.` :
      form.elements.mode.value === 'ongoing' ? 'Contacts enter as they qualify.' : 'The audience is fixed when you send.';
    $('#outbound-audience-summary').innerHTML = `<strong class="outbound-recipient-count">${formatCount.format(total)} eligible</strong>
      <p class="sequence-trigger-note">${formatCount.format(matched)} matched. ${note}</p>${recipients}${exclusionList(excluded, excludedCount)}`;
  }

  function showDelivery(row, issues, excluded) {
    const stats = [['Matched', row.matched], ['Pending', row.pending], ['Sent', row.sent], ['Skipped', row.skipped], ['Failed', row.failed]];
    if (row.runtime?.goal) stats.push(['Converted', row.converted]);
    $('#outbound-audience-summary').innerHTML = `<dl class="sequence-totals outbound-totals">${stats.map(([label, value]) =>
      `<div><dt>${label}</dt><dd>${formatCount.format(value)}</dd></div>`).join('')}</dl>
      <p class="sequence-trigger-note">Queued ${formatDate.format(row.queuedAt)}. ${row.channel === 'email' && catalog.email?.mode === 'demo' ? 'Demo sends are recorded locally.' : ''}</p>
      ${issues.length ? '<ul class="outbound-issues">' + issues.map(issue => `<li>${formatCount.format(issue.total)} · ${escape(issue.reason)}</li>`).join('') + '</ul>' : ''}
      ${exclusionList(excluded, row.skipped)}`;
  }

  function showExperiment(row, cohorts = []) {
    const output = $('#outbound-experiment-results');
    const available = row.queuedAt !== null && row.runtime?.experiment;
    output.hidden = !available;
    if (!available) { output.innerHTML=''; return; }
    const table = cohorts.map(({cohort,enrolled,sent,converted})=>`<tr><th scope="row">${cohortsByName[cohort]}</th><td>${enrolled}</td><td>${sent}</td><td>${converted}</td></tr>`).join('');
    const winner = row.runtime.experiment.winner;
    output.innerHTML = `<h4>Experiment results</h4><table><thead><tr><th>Group</th><th>Enrolled</th><th>Sent</th><th>Converted</th></tr></thead><tbody>${table}</tbody></table>
      ${winner ? `<p>${cohortsByName[winner]} won. Newly eligible contacts outside the holdout receive this version.</p>` : ''}
      ${row.canManage && !winner && row.runtime.experiment.percent ? '<div class="campaign-library-controls"><button class="button" type="button" data-campaign-winner="control">Choose A</button><button class="button" type="button" data-campaign-winner="variant">Choose B</button></div>' : ''}`;
  }

  async function previewAudience(data) {
    return api(path('/audience'), 'POST', { segmentId: data.segmentId, recipientIds: data.recipientIds,
      channel: data.channel, sampleBody: data.sampleBody, campaignId: current?.id,
      mode: form.elements.mode.value, ...emailPolicy() });
  }

  async function loadAudience(personalize = false) {
    const request = ++audienceRequest;
    const summary = $('#outbound-audience-summary');
    if (!segment.value && !recipientIds.length) {
      summary.innerHTML = '<p class="sequence-trigger-note">Choose a segment to see who can receive this message.</p>';
      return;
    }
    summary.innerHTML = '<p class="sequence-trigger-note">Checking audience…</p>';
    try {
      const audience = await previewAudience({ segmentId: segment.value, recipientIds, channel: form.elements.channel.value,
        sampleBody: personalize === true ? form.elements.body.value : undefined });
      if (request === audienceRequest && current?.queuedAt === null) showAudience(audience);
    } catch (error) {
      if (request === audienceRequest) summary.textContent = error.message;
    }
  }

  function show(row, issues = [], excluded = [], cohorts = []) {
    const entering = editor.hidden;
    if (entering) {
      libraryScrollTop = view.scrollTop;
      for (const disclosure of form.querySelectorAll('details.outbound-disclosure[open]')) disclosure.open = false;
      for (const step of form.querySelectorAll('[data-outbound-step]')) step.open = ['content', 'audience'].includes(step.dataset.outboundStep);
      $('#outbound-message-options').open = row.channel === 'email';
      canvasSize.value = 'desktop';
    }
    if (entering || !row.canEdit || !current?.canEdit) studio.dataset.canvasMode = row.canEdit ? 'compose' : 'preview';
    current = row;
    engagement.render(row);
    recipientIds = row.recipientIds || [];
    showRecipientSelection();
    audienceRequest++;
    library.hidden = true;
    editor.hidden = false;
    if (entering) view.scrollTop = 0;
    form.elements.name.value = row.name;
    form.elements.channel.value = row.channel;
    form.elements.subject.value = row.subject || '';
    form.elements.body.value = row.body || '';
    const runtime = row.runtime || {};
    form.elements.senderMode.value = runtime.senderMode || 'workspace';
    renderReplyTeams(runtime.replyTeamId);
    emailImage.value='';
    form.elements.emailImageId.value=runtime.emailDesign?.imageId || '';
    form.elements.emailImageAlt.value=runtime.emailDesign?.imageAlt || '';
    form.elements.emailActionLabel.value=runtime.emailDesign?.actionLabel || '';
    form.elements.emailActionUrl.value=runtime.emailDesign?.actionUrl || '';
    form.elements.trackEngagement.checked=Boolean(runtime.trackEngagement);
    form.elements.emailCategory.value = runtime.emailCategory || '';
    form.elements.emailPurpose.value = runtime.emailPurpose || 'marketing';
    form.elements.includeOptedOut.checked = Boolean(runtime.includeOptedOut);
    form.elements.presentation.value = runtime.banner ? 'banner' : runtime.teaser ? 'teaser' : 'message';
    form.elements.mode.value = runtime.mode || 'one-off';
    form.elements.recurrenceEvent.value = runtime.recurrence?.event || '';
    form.elements.recurrenceSpacing.value = runtime.recurrence?.spacingHours || 24;
    form.elements.startAt.value = timeField(runtime.startAt);
    form.elements.stopAt.value = timeField(runtime.stopAt);
    form.elements.timing.value = runtime.timing || '';
    form.elements.opens.value = runtime.opens || '09:00';
    form.elements.closes.value = runtime.closes || '17:00';
    form.elements.goalEvent.value = runtime.goal?.event || '';
    form.elements.goalDays.value = runtime.goal?.days || 3;
    form.elements.variantPercent.value = runtime.experiment?.percent || 0;
    form.elements.holdoutPercent.value = runtime.experiment?.holdout || 0;
    form.elements.variantSubject.value = runtime.experiment?.subject || '';
    form.elements.variantBody.value = runtime.experiment?.body || '';
    form.elements.reminderField.value=runtime.anniversary?.attributeId||'';
    form.elements.reminderDays.value=runtime.anniversary?.daysBefore??7;
    showExperiment(row,cohorts);
    renderSegments(row.segmentId);
    const download = $('#outbound-download-results');
    download.hidden = row.queuedAt === null;
    $('#outbound-preview-recipients').hidden = row.queuedAt !== null;
    if (row.id) download.href = path('/' + row.id + '/results.csv');
    const badge = $('#outbound-state');
    badge.textContent = states[row.state];
    badge.dataset.state = row.state;
    renderControls();
    renderPreview();
    errorAt('#outbound-error');
    if (row.queuedAt === null) loadAudience();
    else showDelivery(row, issues, excluded);
  }

  function begin(segmentId = '', segmentName = '', contactIds = [], format = 'message') {
    selection++;
    returnFocusSelector = '';
    show({ name: '', channel: format === 'email' ? 'email' : 'in-app', runtime: { banner: format === 'banner' },
      segmentId, segmentName: contactIds.length ? 'Selected contacts' : segmentName,
      recipientIds: contactIds, queuedAt: null, canEdit: true, state: 'draft' });
    form.elements.name.focus();
  }

  function openLibrary(restoreFocus = false) {
    selection++;
    audienceRequest++;
    current = null;
    editor.hidden = true;
    library.hidden = false;
    renderLibrary();
    view.scrollTop = restoreFocus ? libraryScrollTop : 0;
    if (restoreFocus) ((returnFocusSelector && results.querySelector(returnFocusSelector)) || newMessage).focus();
    returnFocusSelector = '';
  }

  async function load() {
    if (!workspace || view.hidden) return;
    const request = ++listRequest;
    if (!catalogReady) {
      errorAt('#outbound-library-error');
      renderLibrary();
    }
    try {
      const data = await api(path(''));
      if (request !== listRequest || view.hidden) return;
      catalog = data;
      catalogReady = true;
      renderLibraryOptions();
      errorAt('#outbound-library-error');
      renderLibrary();
      if (!current) return;
      renderSegments(segment.value);
      renderReplyTeams(form.elements.replyTeamId.value);
      renderControls();
      renderPreview();
      if (current.queuedAt !== null && !busy) {
        const selected = current;
        const result = await api(path('/' + selected.id));
        if (request === listRequest && current === selected && !view.hidden) show(result.message, result.issues, result.excluded,result.cohorts);
      }
    } catch (error) {
      if (request !== listRequest || view.hidden) return;
      if (!editor.hidden) errorAt('#outbound-error', error.message);
      if (editor.hidden || !catalogReady) errorAt('#outbound-library-error', error.message);
      if (!catalogReady) renderLibrary();
    }
  }

  function reload() {
    clearTimeout(timer);
    timer = setTimeout(load, 100);
  }

  function fields() {
    const controls = form.elements;
    const timing = controls.timing.value;
    const percent = Number(controls.variantPercent.value);
    const holdout = Number(controls.holdoutPercent.value);
    const runtime = { mode:controls.mode.value, startAt:readTime(controls.startAt), stopAt:readTime(controls.stopAt), timing,
      ...(usesReplyRouting() && controls.senderMode.value === 'owner' && { senderMode: 'owner' }),
      ...(usesReplyRouting() && controls.replyTeamId.value && { replyTeamId: Number(controls.replyTeamId.value) }),
      emailDesign:emailDesign(),
      trackEngagement:isEmail() && controls.trackEngagement.checked,
      ...emailPolicy(),
      teaser: !isEmail() && controls.presentation.value === 'teaser', banner: !isEmail() && controls.presentation.value === 'banner',
      recurrence: controls.mode.value === 'event' ? {event:controls.recurrenceEvent.value.trim(),spacingHours:Number(controls.recurrenceSpacing.value)} : null,
      opens:timing === 'recipient' ? controls.opens.value : null, closes:timing === 'recipient' ? controls.closes.value : null,
      goal:controls.goalEvent.value.trim() ? { event:controls.goalEvent.value.trim(), days:Number(controls.goalDays.value) } : null,
      experiment: percent || holdout ? { percent, holdout, subject:isEmail()?controls.variantSubject.value.trim():'',
        body:controls.variantBody.value.trim(), winner:null } : null,
      anniversary:controls.reminderField.value ? {attributeId:Number(controls.reminderField.value),daysBefore:Number(controls.reminderDays.value)} : null };
    return { name: form.elements.name.value.trim(), channel: form.elements.channel.value,
      subject: isEmail() ? form.elements.subject.value.trim() : '', body: form.elements.body.value.trim(),
      segmentId: segment.value, recipientIds, runtime, revision: current.revision };
  }

  function usesReplyRouting() {
    return !isEmail() && form.elements.mode.value !== 'event' && form.elements.presentation.value !== 'banner';
  }

  function renderReplyTeams(selected) {
    const control = form.elements.replyTeamId;
    control.replaceChildren(new Option('Use Inbox routing', ''), ...(catalog.replyTeams || []).map(team => new Option(team.name, team.id)));
    control.value = selected == null ? '' : String(selected);
  }

  function unchanged(data) {
    return current.id && Object.entries(data).every(([key, value]) => current[key] === value || JSON.stringify(current[key]) === JSON.stringify(value));
  }

  async function saveOrReview(openReview) {
    if (busy || !current?.canEdit || !form.reportValidity()) return;
    const data = fields();
    if (openReview && ((!data.segmentId && !data.recipientIds.length) || !data.body || (isEmail() && !data.subject))) {
      errorAt('#outbound-error', 'Choose recipients and complete the message before sending.');
      if (!data.body || (isEmail() && !data.subject)) {
        setCanvasMode('compose');
        (isEmail() && !data.subject ? form.elements.subject : form.elements.body).focus();
      } else reveal(segment);
      return;
    }
    const scope = workspace;
    busy = true;
    renderControls();
    errorAt('#outbound-error');
    try {
      if (!unchanged(data)) {
        const id = current.id;
        const result = await api(path(id ? '/' + id : ''), id ? 'PATCH' : 'POST', data);
        if (scope !== workspace) return;
        show(result.message);
        reload();
      }
      if (!openReview) {
        notice('Draft saved');
        openLibrary(true);
        return;
      }
      const audience = await previewAudience(data);
      if (scope !== workspace) return;
      showAudience(audience);
      if (!audience.eligible && data.runtime.mode === 'one-off') {
        errorAt('#outbound-error', 'This segment has no eligible recipients.');
        return;
      }
      eligible = audience.eligible;
      $('#outbound-confirm-summary').textContent = data.runtime.mode === 'event' ?
        `Start listening for ${data.runtime.recurrence.event} from eligible contacts in ${current.segmentName}?` : data.runtime.mode === 'ongoing' ?
        `Start this campaign for contacts who qualify for ${current.segmentName}?` :
        `Send this ${channels[data.channel].toLowerCase()} to ${formatCount.format(eligible)} ${eligible === 1 ? 'recipient' : 'recipients'} in ${current.segmentName}?`;
      send.textContent = data.runtime.mode !== 'one-off' ? 'Launch campaign' : data.runtime.startAt ? 'Schedule send' : 'Send now';
      errorAt('#outbound-confirm-error');
      if (!view.hidden) confirm.showModal();
    } catch (error) {
      if (scope === workspace) errorAt('#outbound-error', error.message);
    } finally {
      if (scope === workspace) {
        busy = false;
        renderControls();
      }
    }
  }

  function chooseFormat(fromEmpty = false) {
    formatFromEmpty = fromEmpty;
    formatDialog.showModal();
  }

  newMessage.addEventListener('click', () => chooseFormat());
  canvasModes.addEventListener('click', event => {
    const button = event.target.closest('[data-outbound-canvas-mode]');
    if (button && current?.canEdit) setCanvasMode(button.dataset.outboundCanvasMode);
  });
  formatDialog.addEventListener('click', event => {
    const button = event.target.closest('[data-outbound-format]');
    if (!button) return;
    formatDialog.close();
    begin('', '', [], button.dataset.outboundFormat);
    if (formatFromEmpty) returnFocusSelector = '[data-library-action="new"]';
  });
  function reveal(control) {
    for (let disclosure = control.closest('details'); disclosure; disclosure = disclosure.parentElement.closest('details')) disclosure.open = true;
    control.focus();
  }
  function showRecipientSelection() {
    $('#outbound-recipient-selection').hidden = !recipientIds.length;
    $('#outbound-segment-control').hidden = Boolean(recipientIds.length);
    $('#outbound-recipient-count').textContent = `${recipientIds.length} selected ${recipientIds.length === 1 ? 'contact' : 'contacts'}`;
    $('#change-outbound-audience').hidden = !current.canEdit;
    renderSummaries();
  }
  $('#change-outbound-audience').addEventListener('click', () => {
    recipientIds = [];
    showRecipientSelection();
    renderControls();
    loadAudience();
  });
  back.addEventListener('click', () => openLibrary(true));
  save.addEventListener('click', () => saveOrReview(false));
  review.addEventListener('click', () => saveOrReview(true));
  form.addEventListener('submit', event => event.preventDefault());
  form.addEventListener('invalid', event => {
    for (let disclosure = event.target.closest('details'); disclosure; disclosure = disclosure.parentElement.closest('details')) {
      disclosure.open = true;
    }
  }, true);
  editor.addEventListener('input', event => {
    if (['channel', 'emailPurpose'].includes(event.target.name) &&
      (isTransactional() || isEmail() && form.elements.mode.value === 'event')) form.elements.mode.value = 'one-off';
    renderControls();
    renderPreview();
    if (['channel','mode','emailCategory','emailPurpose','includeOptedOut'].includes(event.target.name)) loadAudience();
  });
  $('#outbound-variable').addEventListener('change', event => {
    const key = event.target.value;
    if (!key) return;
    const body = form.elements.body;
    body.setRangeText('{{' + key + (key === 'workspace_name' ? '' : '|there') + '}}',body.selectionStart,body.selectionEnd,'end');
    event.target.value = '';
    body.focus();
    renderPreview();
  });
  $('#insert-outbound-condition').addEventListener('click', () => {
    const key = $('#outbound-condition-field').value;
    const value = $('#outbound-condition-value').value.trim();
    if (!value || /[{}]/.test(value)) { errorAt('#outbound-error','Enter a value for this condition.'); return; }
    const body = form.elements.body;
    body.setRangeText('{{#if ' + key + '=' + value + '}}Text for matching contacts{{else}}Text for other contacts{{/if}}',
      body.selectionStart,body.selectionEnd,'end');
    errorAt('#outbound-error');
    setCanvasMode('compose');
    body.focus();
  });
  $('#outbound-preview-recipients').addEventListener('click',()=>loadAudience(true));
  $('#outbound-email-clear-image').addEventListener('click',()=>{
    form.elements.emailImageId.value='';
    form.elements.emailImageAlt.value='';
    emailImage.value='';
    renderPreview();
  });
  emailImage.addEventListener('change',async()=>{
    const file=emailImage.files[0];
    const scope=workspace;
    const campaign=current;
    if (!file) return;
    if (file.size>500_000) { errorAt('#outbound-error','Choose an email image smaller than 500 KB.'); return; }
    try {
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result).split(',')[1]);
        reader.onerror=()=>reject(new Error('The email image could not be read.'));
        reader.readAsDataURL(file);
      });
      if (scope!==workspace || campaign!==current) return;
      const asset=await api(assetPath(),'POST',{filename:file.name,mime:file.type,data});
      if (scope!==workspace || campaign!==current) return;
      form.elements.emailImageId.value=asset.id;
      errorAt('#outbound-error');
      form.elements.emailImageAlt.focus();
      renderPreview();
    } catch(error) { if (scope===workspace && campaign===current) errorAt('#outbound-error',error.message); }
  });
  function clearTest() {
    if (testUrl) URL.revokeObjectURL(testUrl);
    testUrl=undefined;
    testDownload.hidden=true;
    testDownload.removeAttribute('href');
  }
  $('#outbound-send-test').addEventListener('click',()=>{
    clearTest();
    testFeedback.textContent='';
    testForm.reset();
    testDialog.showModal();
  });
  testDialog.addEventListener('close',clearTest);
  testForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const submit=testForm.querySelector('[type=submit]');
    if (submit.disabled || !isEmail()) return;
    const scope=workspace;
    const campaign=current;
    submit.disabled=true;
    clearTest();
    testFeedback.textContent='Sending test email…';
    try {
      const data=await api(path('/test-email'),'POST',{address:testForm.elements.address.value,
        subject:form.elements.subject.value,body:form.elements.body.value,emailDesign:emailDesign()});
      if (scope!==workspace || campaign!==current || !testDialog.open) return;
      if (data.messageBase64) {
        const blob=new Blob([Uint8Array.from(atob(data.messageBase64),char=>char.charCodeAt(0))],{type:'message/rfc822'});
        testUrl=URL.createObjectURL(blob);
        testDownload.href=testUrl;
        testDownload.hidden=false;
      }
      testFeedback.textContent=data.mode==='demo' ? 'Test email generated locally.' : 'Test email submitted.';
    } catch(error) {
      if (scope===workspace && campaign===current && testDialog.open) testFeedback.textContent=error.message;
    } finally { submit.disabled=false; }
  });
  const versionsDialog=$('#outbound-versions-dialog');
  const versionResults=$('#outbound-versions-results');
  $('#outbound-versions').addEventListener('click', async ()=>{
    if (!current?.id || versionsDialog.open) return;
    const scope=workspace;
    versionResults.textContent='Loading versions…';
    versionsDialog.showModal();
    try {
      const {versions}=await api(path('/'+current.id+'/versions'));
      if (scope!==workspace || !versionsDialog.open) return;
      versionResults.innerHTML=`<ol class="outbound-version-timeline">${versions.map(row=>`<li${row.id===current?.id ? ' aria-current="true"' : ''}>
        <span class="outbound-version-dot" aria-hidden="true"></span>
        <div class="outbound-version-entry">
          <div class="outbound-version-head"><strong>Version ${row.versionNumber}</strong>
            <span class="sequence-badge" data-state="${escape(row.state)}">${escape(states[row.state] || row.state)}</span>
            ${row.id===current?.id ? '<span class="outbound-version-current">Viewing</span>' : ''}
            <small>${row.queuedAt ? 'Sent ' + formatDate.format(row.queuedAt) : 'Not sent yet'}</small></div>
          <p>${escape(row.name)} · ${escape(row.audience)}${row.selected ? ' ('+row.selected+')' : ''}</p>
          <dl class="outbound-version-stats">${[['Matched',row.matched],['Sent',row.sent],['Skipped',row.skipped],['Failed',row.failed]].map(([label,value])=>
            `<div><dt>${label}</dt><dd>${formatCount.format(value)}</dd></div>`).join('')}</dl>
        </div></li>`).join('')}</ol>`;
    } catch(error) { if (scope===workspace && versionsDialog.open) versionResults.textContent=error.message; }
  });
  $('#outbound-new-version').addEventListener('click',async()=>{
    if (!current?.id || busy) return;
    const scope=workspace;
    busy=true;
    renderControls();
    try {
      const result=await api(path('/'+current.id+'/versions'),'POST',{revision:current.revision});
      if (scope!==workspace) return;
      show(result.message);
      reload();
      notice('New version saved as draft');
    } catch(error) { if (scope===workspace) errorAt('#outbound-error',error.message); }
    finally { if (scope===workspace) { busy=false; renderControls(); } }
  });
  segment.addEventListener('change', () => { renderControls(); loadAudience(); });
  $('#outbound-audience-debug').addEventListener('click', () => {
    debugForm.reset();
    $('#outbound-debug-result').replaceChildren();
    debugDialog.showModal();
  });
  debugForm.addEventListener('submit',async event=>{
    event.preventDefault();
    const selectedCampaign=current;
    const scope=workspace;
    const output=$('#outbound-debug-result');
    output.textContent='Checking eligibility…';
    try {
      const data=await api(path('/diagnose'),'POST',{reference:debugForm.elements.reference.value,
        segmentId:segment.value,recipientIds,channel:form.elements.channel.value,campaignId:current.id,
        mode:form.elements.mode.value, ...emailPolicy()});
      if (scope!==workspace || current!==selectedCampaign || !debugDialog.open) return;
      const renderRule = rule => rule.rules ?
        `<li>${rule.match==='any'?'Any':'All'} conditions · ${rule.matched?'Matched':'Did not match'}<ul>${rule.rules.map(renderRule).join('')}</ul></li>` :
        `<li>${escape(rule.label)} ${escape(rule.operator.replaceAll('_',' '))} ${escape(rule.value ?? '')} · ${rule.matched?'Matched':'Did not match'}</li>`;
      output.innerHTML=`<p><strong>${escape(data.name)}</strong> ${data.matched?'matches':'does not match'} ${escape(data.audienceName)}.</p>
        ${data.eligibility?`<p>${escape(data.eligibility)}</p>`:''}${data.rules.length?`<ul>${renderRule(data)}</ul>`:''}
        ${data.previous?`<p>Earlier campaign result · ${escape(data.previous.state)} · ${formatDate.format(data.previous.matchedAt)}
          ${data.previous.reason?` · ${escape(data.previous.reason)}`:''}</p>`:''}`;
    } catch(error) { if(scope===workspace && debugDialog.open) output.textContent=error.message; }
  });
  filterToggle.addEventListener('click', () => setFiltersOpen(filterFields.hidden));
  const resetAndFocusSearch = () => { clearLibraryFilters(); libraryFields.query.focus(); };
  resetFilters.addEventListener('click', resetAndFocusSearch);
  for (const input of Object.values(libraryFields)) input.addEventListener('input', () => { savedView.value = ''; renderLibrary(); });
  for (const button of statusButtons) {
    button.addEventListener('click', () => {
      if (filter !== button.dataset.outboundFilter) savedView.value = '';
      setStatus(button.dataset.outboundFilter);
    });
  }
  results.addEventListener('click', async event => {
    const action = event.target.closest('[data-library-action]')?.dataset.libraryAction;
    if (action === 'new') { chooseFormat(true); return; }
    if (action === 'clear') { resetAndFocusSearch(); return; }
    if (action === 'retry') { results.focus(); load(); return; }
    const series = event.target.closest('[data-series]');
    if (series) { openSequence(Number(series.dataset.series)); return; }
    const button = event.target.closest('[data-outbound-id]');
    if (!button || !workspace) return;
    const id = Number(button.dataset.outboundId);
    const request = ++selection;
    try {
      const result = await api(path('/' + id));
      if (selection === request && !view.hidden) {
        returnFocusSelector = `[data-outbound-id="${id}"]`;
        show(result.message, result.issues, result.excluded,result.cohorts);
        (result.message.canEdit ? form.elements.name : $('#outbound-heading')).focus();
      }
    } catch (error) {
      if (selection === request) errorAt('#outbound-library-error', error.message);
    }
  });
  results.addEventListener('change', event => {
    const checkbox = event.target.closest('[data-select-campaign]');
    if (!checkbox) return;
    const id = Number(checkbox.dataset.selectCampaign);
    if (checkbox.checked) {
      if (selected.size >= 250) { checkbox.checked = false; notice('Select up to 250 campaigns.'); return; }
      selected.add(id);
    } else selected.delete(id);
    renderSelection();
  });
  $('#clear-outbound-selection').addEventListener('click', () => {
    const first = results.querySelector('[data-select-campaign]:checked');
    selected.clear();
    renderLibrary();
    first?.focus();
  });
  $('#outbound-experiment-results').addEventListener('click', async event => {
    const button = event.target.closest('[data-campaign-winner]');
    if (!button || !current?.canManage) return;
    const scope=workspace;
    const id=current.id;
    button.disabled=true;
    try {
      const result=await api(path('/'+id+'/winner'),'POST',{winner:button.dataset.campaignWinner,revision:current.revision});
      if (scope===workspace && id===current?.id) show(result.message,result.issues,result.excluded,result.cohorts);
      reload();
    } catch(error) {
      if (scope===workspace && id===current?.id) errorAt('#outbound-error',error.message);
    } finally { button.disabled=false; }
  });
  savedView.addEventListener('change', () => {
    const saved = catalog.views.find(item => String(item.id) === savedView.value);
    if (!saved) {
      columns = [...defaultColumns];
      clearLibraryFilters();
      return;
    }
    columns = saved.settings.columns;
    for (const [key, input] of Object.entries(libraryFields)) input.value = saved.settings[key];
    setStatus(saved.settings.state);
  });
  template.addEventListener('change', () => {
    const row = catalog.templates.find(item => String(item.id) === template.value);
    if (!row || !current?.canEdit) return;
    form.elements.subject.value = row.subject;
    form.elements.body.value = row.body;
    renderPreview();
  });

  const updateDialogAction = () => {
    const tagging = dialogMode === 'bulk' && libraryForm.elements.action.value === 'tag';
    $('#outbound-library-tag').hidden = !tagging;
    libraryForm.elements.label.required = tagging;
    const deleting = dialogMode === 'bulk' && libraryForm.elements.action.value === 'delete';
    $('#outbound-delete-warning').hidden = !deleting;
    $('#outbound-library-submit').classList.toggle('danger', deleting);
  };
  libraryForm.elements.action.addEventListener('change', updateDialogAction);
  function showLibraryDialog(mode) {
    dialogMode = mode;
    libraryForm.reset();
    $('#outbound-library-dialog-title').textContent = { views: 'Save campaign view', templates: 'Save email template', bulk: 'Manage selected campaigns' }[mode];
    const naming = mode !== 'bulk';
    $('#outbound-library-name').hidden = !naming;
    libraryForm.elements.name.required = naming;
    $('#outbound-library-action').hidden = naming;
    $('#outbound-library-columns').hidden = mode !== 'views';
    $('#outbound-library-columns > div').innerHTML = mode === 'views' ? Object.entries(headings).map(([key,label]) =>
      `<label><input type="checkbox" name="column" value="${key}" ${columns.includes(key) ? 'checked' : ''}>${label}</label>`).join('') : '';
    $('#outbound-library-submit').textContent = naming ? 'Save' : 'Apply';
    updateDialogAction();
    errorAt('#outbound-library-dialog-error');
    libraryDialog.showModal();
  }
  $('#save-outbound-view').addEventListener('click', () => showLibraryDialog('views'));
  $('#save-outbound-template').addEventListener('click', () => showLibraryDialog('templates'));
  $('#manage-outbound-selection').addEventListener('click', () => showLibraryDialog('bulk'));
  libraryForm.addEventListener('submit', async event => {
    event.preventDefault();
    const owner = workspace;
    const data = new FormData(libraryForm);
    const name = data.get('name');
    const payload = dialogMode === 'views' ? { name, settings: { ...librarySettings(), columns: data.getAll('column') } } :
      dialogMode === 'templates' ? { name, subject: form.elements.subject.value, body: form.elements.body.value } :
        { ids: [...selected], action: data.get('action'), label: data.get('label') };
    const button = $('#outbound-library-submit');
    button.disabled = true;
    try {
      const mode = dialogMode;
      const result = await api(path('/' + mode), 'POST', payload);
      if (workspace !== owner) return;
      if (mode === 'views') {
        catalog.views.push(result);
        columns = result.settings.columns;
        renderLibraryOptions();
        savedView.value = result.id;
      }
      if (mode === 'templates') { catalog.templates.push(result); renderLibraryOptions(); }
      if (mode === 'bulk') selected.clear();
      libraryDialog.close();
      renderLibrary();
      reload();
    } catch (error) {
      if (workspace === owner) errorAt('#outbound-library-dialog-error', error.message);
    } finally { button.disabled = false; }
  });
  send.addEventListener('click', async () => {
    if (busy || !current?.id) return;
    const scope = workspace;
    busy = send.disabled = cancel.disabled = true;
    errorAt('#outbound-confirm-error');
    try {
      const result = await api(path('/' + current.id + '/send'), 'POST', { revision: current.revision, eligible });
      if (scope !== workspace) return;
      confirm.close();
      show(result.message, result.issues, result.excluded,result.cohorts);
      notice('Message queued');
      reload();
    } catch (error) {
      if (scope === workspace) {
        if (error.status === 409) {
          confirm.close();
          errorAt('#outbound-error', error.message);
          loadAudience();
        } else errorAt('#outbound-confirm-error', error.message);
      }
    } finally {
      if (scope === workspace) {
        busy = send.disabled = cancel.disabled = false;
        renderControls();
      }
    }
  });
  confirm.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  return {
    begin, reload,
    closeEditor() {
      if (!editor.hidden && !busy) openLibrary();
    },
    selectWorkspace(value) {
      workspace = value;
      if (transferDialog.open) transferDialog.close();
      $('#open-transfer').hidden=value?.role!=='owner'||value?.environment!=='live';
      catalogReady = false;
      catalog = { messages: [], segments: [], series: [], views: [], templates: [], attributes: [], email: null };
      listRequest++;
      clearTimeout(timer);
      busy = send.disabled = cancel.disabled = false;
      if (confirm.open) confirm.close();
      if (formatDialog.open) formatDialog.close();
      if (testDialog.open) testDialog.close();
      engagement.close();
      if (versionsDialog.open) versionsDialog.close();
      if (libraryDialog.open) libraryDialog.close();
      if (debugDialog.open) debugDialog.close();
      smartLinks.close();
      selected.clear();
      columns = [...defaultColumns];
      setFiltersOpen(false);
      errorAt('#outbound-library-error');
      renderLibraryOptions();
      clearLibraryFilters();
      openLibrary();
    },
  };
}
