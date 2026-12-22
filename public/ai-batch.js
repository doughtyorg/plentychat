const limit = 20;

export function reviewSummary(results) {
  if (!results.some(item => item.result)) return '';
  const reviewed = results.filter(item => item.rating);
  const accurate = reviewed.filter(item => item.rating === 'accurate').length;
  if (!reviewed.length) return 'Rate each answer to measure accuracy.';
  const missed = reviewed.length - accurate;
  return `${reviewed.length} reviewed · ${accurate} accurate (${Math.round(100 * accurate / reviewed.length)}%) · ${missed} ${missed === 1 ? 'needs' : 'need'} work`;
}

// One request per question keeps the chat history empty and lets Stop cancel the current turn.
export async function runBatch(results, ask, signal, update) {
  for (const item of results) {
    if (signal.aborted) break;
    item.status = 'Running…';
    update(item);
    try {
      const response = await ask(item.question, signal);
      if (signal.aborted) break;
      item.result = response;
      item.status = 'To review';
    } catch (error) {
      if (signal.aborted) break;
      item.error = error.message || 'Could not test this question.';
      item.status = 'Error';
      // A settings, permission or rate limit error applies to the entire batch.
      if ([400, 401, 403, 404, 409, 412, 429].includes(error.status)) break;
    }
    update(item);
  }
  for (const item of results) {
    if (!item.result && !item.error) item.status = 'Stopped';
  }
}

export function initBatchTest({ panel, api, escape, settings, safeCitationUrl }) {
  const el = name => panel.querySelector('#ai-batch-' + name);
  const questions = el('questions');
  const selectAll = el('all');
  const list = el('list');
  const answer = el('answer');
  let loaded = false;
  let loading = null;
  let running = null;
  let results = [];
  let active = 0;
  let runLabel = '';

  function reset() {
    loading?.abort();
    running?.abort();
    loading = running = null;
    loaded = false;
    results = [];
    runLabel = '';
    questions.inert = false;
    questions.replaceChildren();
    answer.replaceChildren();
    list.replaceChildren();
    for (const name of ['model', 'score', 'progress', 'count']) el(name).textContent = '';
    el('setup').hidden = false;
    el('results').hidden = el('return').hidden = true;
    el('run').disabled = true;
  }

  function selected() {
    return [...questions.querySelectorAll('input:checked')].map(input => {
      const row = input.closest('.ai-batch-row');
      return { question: row.querySelector('textarea').value.trim(), source: row.querySelector('span').textContent };
    });
  }

  function modelLabel(config) {
    return [
      config.demo ? 'Demo · Sample replies only' : '',
      Object.keys(config.overrides).length ? 'Unsaved settings active' : '',
      !config.configured ? 'AI isn’t set up on this server yet.'
        : !config.valid ? 'Shorten the draft in Instructions before testing.' : '',
    ].filter(Boolean).join(' · ');
  }

  function updateSetup() {
    const config = settings();
    const items = selected();
    const count = items.length;
    const total = questions.querySelectorAll('textarea').length;
    selectAll.checked = count > 0 && count === total;
    selectAll.indeterminate = count > 0 && count < total;
    selectAll.disabled = !total || Boolean(loading);
    el('count').textContent = loading ? 'Loading questions…' : `${count} of ${total} selected`;
    el('model').textContent = config ? modelLabel(config) : '';
    el('add').disabled = Boolean(loading) || total >= limit;
    el('refresh').disabled = Boolean(loading);
    el('run').textContent = count ? `Run ${count} test${count === 1 ? '' : 's'}` : 'Run tests';
    const ready = config?.configured && config.valid;
    el('run').disabled = Boolean(loading) || !ready || !count || items.some(item => !item.question);
    el('rerun').disabled = !ready;
    el('return').hidden = !results.length;
  }

  function addRow({ question = '', source = 'Custom' } = {}) {
    const row = document.createElement('div');
    row.className = 'ai-batch-row';
    row.innerHTML = `<input type="checkbox" checked>
      <textarea rows="1" maxlength="1000" aria-label="Test question" placeholder="Enter a customer question…" required></textarea>
      <span class="ai-kind-badge">${escape(source)}</span>
      <button type="button" class="button icon-button" aria-label="Remove question" title="Remove question"><i class="icon i-close" aria-hidden="true"></i></button>`;
    const field = row.querySelector('textarea');
    const checkbox = row.querySelector('input');
    field.value = question;
    checkbox.setAttribute('aria-label', 'Select ' + (question || 'custom question'));
    field.addEventListener('input', () => {
      row.querySelector('span').textContent = field.value.trim() === question ? source : 'Custom';
      checkbox.setAttribute('aria-label', 'Select ' + (field.value.trim() || 'custom question'));
      checkbox.checked = true;
      updateSetup();
    });
    row.querySelector('button').addEventListener('click', () => {
      row.remove();
      updateSetup();
    });
    questions.append(row);
    return field;
  }

  async function loadQuestions() {
    const config = settings();
    if (!config || loading || running) return;
    const controller = new AbortController();
    loading = controller;
    updateSetup();
    questions.inert = true;
    try {
      const data = await api(`/api/workspaces/${config.workspaceId}/ai-agent/test-questions`, 'GET', null, 'json', { signal: controller.signal });
      if (controller.signal.aborted) return;
      questions.replaceChildren();
      data.questions.forEach(addRow);
      loaded = true;
    } catch (error) {
      if (!controller.signal.aborted) {
        const message = document.createElement('p');
        message.className = 'form-error';
        message.textContent = error.message;
        questions.querySelector('.form-error')?.remove();
        questions.prepend(message);
      }
    } finally {
      if (loading === controller) {
        loading = null;
        questions.inert = false;
        updateSetup();
      }
    }
  }

  function showAnswer() {
    answer.scrollTop = 0;
    const item = results[active];
    const result = item.result;
    const title = `<h4>${escape(item.question)}</h4>`;
    if (!result) {
      answer.innerHTML = title + `<p class="${item.error ? 'form-error' : 'ai-muted-hint'}">${escape(item.error || item.status)}</p>`;
      return;
    }
    const sources = result.sources.map(source => {
      const href = safeCitationUrl(source.url);
      const link = href ? `<a class="ai-citation-link" href="${escape(href)}" target="_blank" rel="noopener noreferrer">Open source ↗</a>` : '';
      return `<details><summary>${escape(source.title || source.url || 'Source')}</summary><p>${escape(source.excerpt)}</p>${link}</details>`;
    }).join('');
    answer.innerHTML = `${title}
      <p class="ai-batch-reply">${escape(result.answer)}</p>
      <div class="ai-panel-actions">
        <button type="button" class="button" data-rate="accurate" aria-pressed="${item.rating === 'accurate'}">Accurate</button>
        <button type="button" class="button" data-rate="needs-work" aria-pressed="${item.rating === 'needs-work'}">Needs work</button>
        <button type="button" class="button" data-next ${active + 1 === results.length ? 'disabled' : ''}>Next →</button>
      </div>
      <h5>Retrieved sources</h5>
      ${sources || '<p class="ai-muted-hint">No sources matched this question.</p>'}`;
  }

  function updateResults(changed) {
    const answered = results.filter(item => item.result).length;
    const errors = results.filter(item => item.error).length;
    const stopped = results.filter(item => item.status === 'Stopped').length;
    el('progress').textContent = [
      `${answered} of ${results.length} answered`, errors && `${errors} failed`, stopped && `${stopped} stopped`, runLabel,
    ].filter(Boolean).join(' · ');
    el('score').textContent = reviewSummary(results);
    el('stop').hidden = !running;
    el('back').hidden = el('rerun').hidden = Boolean(running);
    results.forEach((item, index) => {
      const row = list.children[index];
      row.setAttribute('aria-current', String(index === active));
      row.dataset.state = item.rating || (item.error ? 'error' : '');
      row.querySelector('strong').textContent = item.rating === 'accurate' ? 'Accurate'
        : item.rating === 'needs-work' ? 'Needs work' : item.status;
    });
    if (changed === results[active]) showAnswer();
  }

  function showResults() {
    el('setup').hidden = true;
    el('results').hidden = false;
    list.innerHTML = results.map((item, index) => `
      <button type="button" data-index="${index}">
        <span>${index + 1} · ${escape(item.source)} <strong></strong></span>${escape(item.question)}
      </button>`).join('');
    updateResults(results[active]);
    list.children[active].scrollIntoView({ block: 'nearest' });
    el('results').querySelector('h3').focus();
  }

  async function run(items) {
    const config = settings();
    if (!config?.configured || !config.valid || running || !items.length) return;
    if (results.some(item => item.rating) && !window.confirm('Start a new test and replace the current answers and ratings?')) return;
    const controller = new AbortController();
    running = controller;
    runLabel = modelLabel(config);
    results = items.map(({ question, source }) => ({ question, source, status: 'Queued' }));
    active = 0;
    showResults();
    const ask = (question, signal) => api(`/api/workspaces/${config.workspaceId}/ai-agent/test-answer`, 'POST', {
      question, revision: config.revision, overrides: config.overrides,
    }, 'json', { signal });
    await runBatch(results, ask, controller.signal, item => updateResults(item));
    if (running !== controller) return;
    running = null;
    updateResults(results[active].result ? null : results[active]);
  }

  selectAll.addEventListener('change', () => {
    for (const checkbox of questions.querySelectorAll('input')) checkbox.checked = selectAll.checked;
    updateSetup();
  });
  questions.addEventListener('change', updateSetup);
  el('add').addEventListener('click', () => {
    addRow().focus();
    updateSetup();
  });
  el('refresh').addEventListener('click', () => {
    if (!loaded || window.confirm('Replace this list and your edits with fresh suggestions?')) void loadQuestions();
  });
  el('run').addEventListener('click', () => void run(selected()));
  el('rerun').addEventListener('click', () => void run(results));
  el('stop').addEventListener('click', () => running?.abort());
  el('return').addEventListener('click', showResults);
  el('back').addEventListener('click', () => {
    el('setup').hidden = false;
    el('results').hidden = true;
    updateSetup();
    el('run').focus();
  });
  function choose(index) {
    active = index;
    updateResults(results[active]);
    list.children[active].scrollIntoView({ block: 'nearest' });
  }
  list.addEventListener('click', event => {
    const button = event.target.closest('[data-index]');
    if (button) choose(Number(button.dataset.index));
  });
  answer.addEventListener('click', event => {
    if (event.target.closest('[data-next]')) {
      choose(active + 1);
      answer.querySelector('[data-rate]')?.focus();
    }
    const button = event.target.closest('[data-rate]');
    if (!button) return;
    const item = results[active];
    item.rating = item.rating === button.dataset.rate ? null : button.dataset.rate;
    for (const control of answer.querySelectorAll('[data-rate]')) {
      control.setAttribute('aria-pressed', String(item.rating === control.dataset.rate));
    }
    updateResults();
  });

  return {
    reset,
    open() {
      updateSetup();
      if (!loaded) void loadQuestions();
    },
  };
}
