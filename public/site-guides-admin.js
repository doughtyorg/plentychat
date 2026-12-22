const types = { tour: 'Product tour', tooltip: 'Tooltip' };
const reasonLabels = { 'element-missing': 'Element not found', 'element-hidden': 'Element is hidden', 'selector-invalid': 'Invalid CSS selector' };
const placement = [['top', 'Above'], ['right', 'Right'], ['bottom', 'Below'], ['left', 'Left']];
const stepTypes = { pointer: 'Element pointer', message: 'Standalone message', video: 'Video pointer' };
const audiences = { everyone: 'Everyone', visitors: 'Visitors', identified: 'Signed-in customers' };
const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const glyph = name => `<span class="icon i-${name}" aria-hidden="true"></span>`;
const kindIcons = { tour: 'panel', tooltip: 'chat' };
const stateOf = item => item?.active ? 'live' : item?.version ? 'paused' : 'draft';
const stateLabels = { live: 'Live', paused: 'Paused', draft: 'Draft' };

function step(page) {
  return { id: 'step-' + crypto.randomUUID().slice(0, 12), type: 'pointer', page, placement: 'bottom',
    selector: '', title: '', body: '', advance: 'continue', link: '', linkLabel: '' };
}

export function initSiteGuides({ api, escape, notice, getWorkspace }) {
  const root = document.querySelector('#site-guides-view');
  const section = document.querySelector('#site-guides-content');
  const error = document.querySelector('#site-guides-error');
  const dialog = document.querySelector('#site-guide-launch-dialog');
  const launch = document.querySelector('#site-guide-launch-link');
  const launchTitle = document.querySelector('#site-guide-launch-title');
  const launchStatus = document.querySelector('#site-guide-launch-status');
  const newMenu = document.querySelector('#site-guides-new-menu');
  let catalog;
  let draft;
  let selected;
  let report;
  let screening;
  let pending;
  let sequence = 0;
  let poll;
  const path = sub => '/api/workspaces/' + getWorkspace().id + '/site-guides' + (sub || '');
  const button = (label, action, attributes = '') =>
    `<button class="button${action === 'publish' ? ' primary' : ''}" type="button" data-guide-action="${action}" ${attributes}>${label}</button>`;
  const input = (label, field, value, extras = '') =>
    `<label>${label}<input data-guide-field="${field}" value="${escape(value ?? '')}" ${extras}></label>`;
  const area = (label, field, value) =>
    `<label>${label}<textarea data-guide-field="${field}" maxlength="1500" rows="3">${escape(value ?? '')}</textarea></label>`;
  const select = (label, field, value, options) => `<label>${label}<select data-guide-field="${field}">${options.map(([id, label]) =>
    `<option value="${escape(id)}"${String(id) === String(value) ? ' selected' : ''}>${escape(label)}</option>`).join('')}</select></label>`;

  function callout(message = '') {
    error.hidden = !message;
    error.textContent = message;
  }

  const typeWell = kind => `<span class="outbound-row-icon" data-kind="${kind}" aria-hidden="true">${glyph(kindIcons[kind])}</span>`;
  const audienceName = value => audiences[value] ?? catalog.segments.find(segment => String(segment.id) === String(value))?.name ?? 'Saved segment';

  function library() {
    if (!catalog.guides.length) return `<div class="engagement-start">
      <div class="desk-empty"><span class="desk-empty-icon" aria-hidden="true">${glyph('panel')}</span>
        <h3>No tours or tooltips yet.</h3><p>Point customers to the right place on your website, step by step.</p></div>
      <div class="engagement-type-grid site-guide-type-grid">
        <button type="button" class="engagement-type-card" data-guide-action="new-tour">${typeWell('tour')}<strong>Product tour</strong><small>A multi-step walkthrough of your website.</small></button>
        <button type="button" class="engagement-type-card" data-guide-action="new-tooltip">${typeWell('tooltip')}<strong>Tooltip</strong><small>A hint attached to one element on a page.</small></button>
      </div></div>`;
    return `<div class="desk-table-wrap engagement-table-wrap"><table class="site-guide-table outbound-list-table">
      <thead><tr><th scope="col">Name</th><th scope="col">Type</th><th scope="col">Status</th><th scope="col">Audience</th><th scope="col">Last updated</th><th scope="col" class="outbound-row-open"><span class="visually-hidden">Open</span></th></tr></thead>
      <tbody>${catalog.guides.map(item => `<tr>
        <th scope="row"><button class="site-guide-list-item outbound-row-link" type="button" data-guide-action="edit" data-id="${item.id}">
          ${typeWell(item.kind)}<span class="outbound-row-text"><span class="outbound-row-name">${escape(item.draft.title || 'Untitled ' + types[item.kind].toLowerCase())}</span>
          <small class="outbound-row-meta">${escape(item.draft.origin + item.draft.startPath)}</small></span></button></th>
        <td>${types[item.kind]}${item.kind === 'tour' ? ` <span class="outbound-row-count">· ${item.draft.steps.length} ${item.draft.steps.length === 1 ? 'step' : 'steps'}</span>` : ''}</td>
        <td><span class="sequence-badge" data-state="${stateOf(item)}">${stateLabels[stateOf(item)]}</span></td>
        <td>${escape(audienceName(item.draft.audience))}</td>
        <td>${item.updatedAt ? `<time>${escape(day.format(item.updatedAt))}</time>` : '—'}</td>
        <td class="outbound-row-open" aria-hidden="true">${glyph('right')}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  function stepForm(part, index) {
    const pointer = part.type !== 'message';
    const video = part.type === 'video';
    return `<fieldset class="site-guide-step engagement-step" data-guide-step="${index}">
      <legend><span class="engagement-step-handle" aria-hidden="true"></span><span class="engagement-step-name">${draft.kind === 'tour' ? 'Step ' + (index + 1) : 'Tooltip target'}</span>${draft.kind === 'tour' ? `<span class="badge">${stepTypes[part.type] || 'Element pointer'}</span>` : ''}</legend>
      <div class="site-guide-fields">
        ${draft.kind === 'tour' ? select('Step type', 'type', part.type, [['pointer', 'Element pointer'], ['message', 'Standalone message'],
          ['video', 'Video pointer']]) : ''}
        ${input('Page path', 'page', part.page, 'maxlength="350" placeholder="/account"')}
        ${pointer ? input('CSS selector', 'selector', part.selector, 'maxlength="350" placeholder="#start"') : ''}
        ${pointer ? select('Placement', 'placement', part.placement, placement) : ''}
        ${pointer && draft.kind === 'tour' ? select('Advance when', 'advance', part.advance,
          [['continue', 'Customer selects Next'], video ? ['ended', 'Video finishes'] : ['target', 'Customer clicks the target']]) : ''}
      </div>
      ${pointer ? button('Select element on website', 'pick', 'data-position="' + index + '"') : ''}
      ${input('Heading', 'title', part.title, 'maxlength="120"')}
      ${area('Instructions', 'body', part.body)}
      ${video ? `<div class="site-guide-fields">
        ${input('Video file on this website', 'video', part.video, 'maxlength="1024" placeholder="/guide/welcome.mp4"')}
        ${input('WebVTT captions on this website', 'captions', part.captions, 'maxlength="1024" placeholder="/guide/welcome-en.vtt"')}
        ${input('Caption language', 'captionLanguage', part.captionLanguage ?? 'en', 'maxlength="25" placeholder="en"')}
      </div>` : ''}
      <div class="site-guide-fields">${input('Optional help link', 'link', part.link, 'maxlength="1024" placeholder="https://help.example.com/article"')}
        ${input('Link label', 'linkLabel', part.linkLabel, 'maxlength="80"')}</div>
      ${draft.kind === 'tour' ? `<div class="site-guide-actions site-guide-step-actions">
        ${button('Move up', 'move-up', 'data-position="' + index + '" ' + (index === 0 ? 'disabled' : '') + ' aria-label="Move step ' + (index + 1) + ' up"')}
        ${button('Move down', 'move-down', 'data-position="' + index + '" ' + (index === draft.steps.length - 1 ? 'disabled' : '') + ' aria-label="Move step ' + (index + 1) + ' down"')}
        ${draft.steps.length > 1 ? button('Remove step', 'remove-step', 'data-position="' + index + '"') : ''}
      </div>` : ''}
    </fieldset>`;
  }

  function previewMarkup() {
    const total = draft.steps.length;
    return draft.steps.map((part, index) => `<div class="site-guide-preview-step">
      <div class="site-guide-preview-meta"><span>${draft.kind === 'tour' ? 'Step ' + (index + 1) : 'Tooltip'}</span>
        ${part.type !== 'message' ? `<code>${escape(part.selector || 'No target yet')}</code>` : '<span>Centered message</span>'}</div>
      <div class="site-guide-preview-card" data-placement="${part.type === 'message' ? 'center' : escape(part.placement || 'bottom')}">
        <strong>${escape(part.title || 'Heading')}</strong>
        <p>${escape(part.body || 'Instructions for this step appear here.')}</p>
        ${part.type === 'video' ? `<div class="site-guide-preview-video">${glyph('right')}<span>${escape(part.video || 'Video')}</span></div>` : ''}
        <div class="site-guide-preview-footer">${part.link ? `<span class="site-guide-preview-link">${escape(part.linkLabel || 'Learn more')}</span>` : '<span></span>'}
          ${draft.kind === 'tour' ? `<span class="site-guide-preview-progress">${index + 1} of ${total}</span><span class="site-guide-preview-next">${index === total - 1 ? 'Done' : 'Next'}</span>` : ''}</div>
      </div></div>`).join('');
  }

  function renderLivePreview() {
    const frame = section.querySelector('[data-live-preview]');
    if (frame && draft) frame.innerHTML = previewMarkup();
  }

  const backButton = (label, action) => `<button class="button icon-button engagement-back" type="button" data-guide-action="${action}" aria-label="${label}" title="${label}">${glyph('left')}</button>`;

  function editor() {
    const state = stateOf(selected);
    return `<div class="desk-content-editor site-guide-editor"><header class="desk-content-editor-header">
        <div class="site-guide-heading">${backButton('Back to list', 'library')}${typeWell(draft.kind)}<h3>${escape(draft.title || 'New ' + types[draft.kind].toLowerCase())}</h3>
          <span class="sequence-badge" data-state="${state}">${stateLabels[state]}</span></div>
        <div class="site-guide-actions">
          ${selected?.version ? button('Results', 'report') + button('Issues', 'issues') : ''}
          ${selected?.active ? button('Pause', 'pause') : ''}
          ${button('Preview on website', 'preview')}${button('Save draft', 'save')}${button('Publish', 'publish')}</div>
      </header><div class="desk-content-editor-grid engagement-editor-grid"><div class="engagement-editor-column">
      <section class="desk-content-editor-settings site-guide-fields" aria-label="Guide settings">
        <h4>Settings</h4>
        ${input('Name', 'title', draft.title, 'maxlength="120"')}
        ${input('Website origin', 'origin', draft.origin, 'maxlength="250" placeholder="https://shop.example.com"')}
        ${input('Start path', 'startPath', draft.startPath, 'maxlength="350" placeholder="/account"')}
        ${select('Audience', 'audience', draft.audience, [['everyone', 'Everyone'], ['visitors', 'Visitors'],
          ['identified', 'Signed-in customers'], ...catalog.segments.map(({ id, name }) => [id, name])])}
        ${draft.kind === 'tour' ? select('Delivery', 'delivery', draft.delivery, [['automatic', 'Automatically on the start page'], ['link', 'Link only']]) : ''}
        ${draft.kind === 'tour' ? select('Who can use the link?', 'sharing', draft.sharing,
          [['audience', 'People in the audience'], ['anyone', 'Anyone with the link']]) : ''}
      </section>
      <section class="desk-content-editor-main" aria-label="Guide steps"><div class="site-guide-steps">${draft.steps.map(stepForm).join('')}</div>
      ${draft.kind === 'tour' && draft.steps.length < 25 ? `<div class="site-guide-actions">${button('Add step', 'add-step')}</div>` : ''}
      ${selected?.shareUrl ? `<div class="site-guide-share"><label>Live tour link<input id="site-guide-share" value="${escape(selected.shareUrl)}" readonly></label>
        ${button('Copy link', 'copy')}<a class="button" href="${escape(selected.shareUrl)}" target="_blank" rel="noopener noreferrer">Open live tour</a></div>` : ''}</section></div>
      <aside class="engagement-live-preview" aria-label="Live preview">
        <div class="engagement-live-preview-head"><span>${draft.kind === 'tour' ? 'Tour preview' : 'Tooltip preview'}</span><small>Updates as you edit</small></div>
        <div class="engagement-live-preview-frame site-guide-preview-frame" data-live-preview inert>${previewMarkup()}</div>
      </aside></div></div>`;
  }

  function results() {
    const viewingIssues = screening === 'issues';
    const issues = report.steps.flatMap(step => step.issues.map(issue => ({ ...issue, step })));
    return `<div class="desk-content-editor engagement-report"><header class="desk-content-editor-header">
        <div class="site-guide-heading">${backButton('Back to editor', 'editor')}${typeWell(draft.kind)}<h3>${escape(draft.title)} ${viewingIssues ? 'issues' : 'results'}</h3></div>
        <nav class="site-guide-actions desk-chips site-guide-report-tabs" aria-label="Report">${button('Results', 'report', viewingIssues ? '' : 'aria-current="page"')}
          ${button('Issues', 'issues', viewingIssues ? 'aria-current="page"' : '')}</nav></header>
      <p class="site-guide-metadata">Published version ${report.version}</p>
      ${viewingIssues ? issues.length ? `<div class="desk-table-wrap"><table class="engagement-results"><thead><tr><th>Step</th><th>Target</th><th>Issue</th><th>Visitors</th></tr></thead><tbody>
        ${issues.map(issue => `<tr><th scope="row">${issue.step.index + 1}. ${escape(issue.step.title)}</th>
          <td><code>${escape(issue.step.selector)}</code><small>${escape(issue.step.page)}</small></td>
          <td>${reasonLabels[issue.reason]}</td><td>${issue.count}</td></tr>`).join('')}</tbody></table></div>`
        : '<div class="desk-table-wrap"><p class="list-empty">No missing targets found for this version.</p></div>' :
        `<dl class="engagement-report-stats"><div><dt>${draft.kind === 'tour' ? 'Started' : 'Revealed'}</dt><dd>${report.starts}</dd></div>
          ${draft.kind === 'tour' ? `<div><dt>Finished</dt><dd>${report.finished}</dd></div>` : ''}</dl>
        <p class="visually-hidden">${report.starts} ${draft.kind === 'tour' ? 'started' : 'revealed'}${draft.kind === 'tour' ? ' · ' + report.finished + ' finished' : ''}</p>
        <div class="desk-table-wrap"><table class="engagement-results"><thead><tr><th>Step</th><th>Views</th><th>Of starting audience</th><th>Link clicks</th></tr></thead>
          <tbody>${report.steps.map(part => `<tr><th scope="row">${part.index + 1}. ${escape(part.title)}</th>
            <td>${part.views}</td><td>${part.percentage}%</td><td>${part.clicks}</td></tr>`).join('')}</tbody></table></div>`}</div>`;
  }

  function draw() {
    section.innerHTML = report ? results() : draft ? editor() : library();
    newMenu.hidden = Boolean(report || draft);
  }

  async function reload() {
    if (getWorkspace()?.role !== 'owner' || root.hidden) return;
    const current = ++sequence;
    pending = false;
    callout();
    newMenu.hidden = true;
    section.innerHTML = '<p class="engagement-loading">Loading tours and tooltips…</p>';
    try {
      const data = await api(path());
      if (current !== sequence || root.hidden) return;
      catalog = data;
      draft = selected = report = screening = null;
      draw();
    } catch (failure) { if (current === sequence) callout(failure.message); }
  }

  function payload() {
    return { ...draft, revision: selected?.revision };
  }

  async function save(action) {
    const current = sequence;
    pending = true;
    try {
      if (action !== 'pause') {
        const old = selected;
        const saved = await api(path(old ? '/' + old.id : ''), old ? 'PATCH' : 'POST', payload());
        if (current !== sequence) return;
        selected = saved;
      }
      if (action !== 'save') {
        const published = await api(path('/' + selected.id + '/publish'), 'POST', {
          active: action === 'publish', revision: selected.revision,
        });
        if (current !== sequence) return;
        selected = published;
      }
      catalog.guides = [selected, ...catalog.guides.filter(guide => guide.id !== selected.id)];
      draft = { kind: selected.kind, ...structuredClone(selected.draft) };
      draw();
      notice(action === 'publish' ? 'Published to the website.' : action === 'pause' ? 'Guide paused.' : 'Guide draft saved.');
    } catch (failure) { if (current === sequence) callout(failure.message); }
    finally { if (current === sequence) pending = false; }
  }

  async function readReport(view) {
    const current = sequence;
    pending = true;
    try {
      const data = await api(path('/' + selected.id + '/report'));
      if (current !== sequence) return;
      report = data;
      screening = view;
      draw();
    } catch (failure) { if (current === sequence) callout(failure.message); }
    finally { if (current === sequence) pending = false; }
  }

  async function startPreview(position) {
    const current = sequence;
    const target = draft.steps[position];
    const data = target ? { mode: 'pick', origin: draft.origin, page: target.page } : { ...payload(), mode: 'preview' };
    pending = true;
    try {
      const result = await api(path('/previews'), 'POST', data);
      if (current !== sequence) return;
      launchTitle.textContent = target ? 'Select an element on your website' : 'Preview the guide on your website';
      launch.textContent = target ? 'Open website picker' : 'Open website preview';
      launchStatus.textContent = target ? 'The selected CSS selector will appear here.' : 'This preview starts at the beginning and ignores audience targeting.';
      launch.href = result.url;
      dialog.showModal();
      if (!target) return;
      const check = async () => {
        if (current !== sequence || !dialog.open) return;
        try {
          const status = await api(path('/previews/' + result.id));
          if (current !== sequence || !dialog.open) return;
          if (status.selector) {
            target.selector = status.selector;
            dialog.close();
            draw();
            section.querySelector(`[data-guide-step="${position}"] [data-guide-field="selector"]`)?.focus();
            notice('Website target selected.');
          } else poll = setTimeout(check, 650);
        } catch (failure) { if (current === sequence && dialog.open) launchStatus.textContent = failure.message; }
      };
      void check();
    } catch (failure) { if (current === sequence) callout(failure.message); }
    finally { if (current === sequence) pending = false; }
  }

  section.addEventListener('input', event => {
    const control = event.target;
    const field = control.dataset.guideField;
    if (!field || !draft) return;
    const position = control.closest('[data-guide-step]')?.dataset.guideStep;
    const data = position === undefined ? draft : draft.steps[Number(position)];
    const value = control.value;
    if (field === 'startPath' && draft.steps[0].page === draft.startPath) {
      draft.steps[0].page = value;
      section.querySelector('[data-guide-step="0"] [data-guide-field="page"]').value = value;
    }
    data[field] = value;
    renderLivePreview();
  });
  section.addEventListener('change', event => {
    if (event.target.dataset.guideField !== 'type') return;
    const index = Number(event.target.closest('[data-guide-step]').dataset.guideStep);
    draft.steps[index].advance = draft.steps[index].type === 'video' ? 'ended' : 'continue';
    draw();
    section.querySelector(`[data-guide-step="${index}"] [data-guide-field="type"]`)?.focus();
  });
  root.addEventListener('click', event => {
    const target = event.target.closest('[data-guide-action]');
    if (!target || pending) return;
    callout();
    const { guideAction: action, position, id } = target.dataset;
    if (action === 'library') { draft = selected = report = null; draw(); }
    if (action.startsWith('new-')) {
      draft = { kind: action.slice(4), title: '', origin: '', startPath: '/', audience: 'everyone', delivery: 'automatic', sharing: 'audience', steps: [step('/')] };
      selected = report = null;
      draw();
      section.querySelector('[data-guide-field="title"]')?.focus();
    }
    if (action === 'edit') {
      selected = catalog.guides.find(guide => guide.id === Number(id));
      if (!selected) return;
      draft = { kind: selected.kind, ...structuredClone(selected.draft) };
      report = null;
      draw();
    }
    if (action === 'add-step') {
      draft.steps.push(step(draft.steps.at(-1).page));
      draw();
      section.querySelector('.site-guide-step:last-child input')?.focus();
    }
    const index = Number(position);
    if (action === 'remove-step') {
      draft.steps.splice(index, 1);
      draw();
    }
    if (action === 'move-up' || action === 'move-down') {
      const destination = index + (action === 'move-up' ? -1 : 1);
      [draft.steps[index], draft.steps[destination]] = [draft.steps[destination], draft.steps[index]];
      draw();
      section.querySelector(`[data-guide-step="${destination}"] input`)?.focus();
    }
    if (action === 'editor') { report = null; draw(); }
    if (action === 'report' || action === 'issues') void readReport(action);
    if (['save', 'publish', 'pause'].includes(action)) void save(action);
    if (action === 'pick' || action === 'preview') void startPreview(index);
    if (action === 'copy') {
      const input = section.querySelector('#site-guide-share');
      void navigator.clipboard.writeText(input.value).then(() => notice('Tour link copied.'), () => input.select());
    }
  });
  dialog.addEventListener('close', () => clearTimeout(poll));
  return { reload, reset() {
    sequence++;
    pending = false;
    clearTimeout(poll);
    if (dialog.open) dialog.close();
    catalog = draft = report = selected = null;
    newMenu.hidden = true;
    section.replaceChildren();
  } };
}
