import { initChatPost } from './chat-post.js';

const $ = selector => document.querySelector(selector);
const labels = { survey: 'Surveys', checklist: 'Tasks', news: 'News' };

function node(tag, label, className) {
  const element = document.createElement(tag);
  if (label !== undefined) element.textContent = label;
  if (className) element.className = className;
  return element;
}
function button(label, action, className = 'button') {
  const element = node('button', label, className);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}
function link(label, href) {
  const element = node('a', label);
  element.href = href;
  element.target = '_blank';
  element.rel = 'noopener noreferrer';
  return element;
}

export function initChatEngagement({ request, dismiss, getPage, shared, onUnavailable }) {
  const card = $('.chat-card');
  const pane = $('#chat-engagement');
  const heading = $('#chat-engagement-heading');
  const content = $('#chat-engagement-content');
  const feedback = $('#chat-engagement-feedback');
  const tabs = Object.fromEntries(Object.keys(labels).map(kind => [kind, $('#choose-engagement-' + kind)]));
  let items = [];
  let kind;
  let selected;
  let newsItem;
  let snapshot;
  let activeShare = shared;
  let pendingShare = shared;
  let notifyMissing = false;
  let session = 0;
  let polling = false;
  let saving = false;
  let refreshNeeded = false;
  const post = initChatPost(act);

  function hide() {
    pane.hidden = true;
    for (const tab of Object.values(tabs)) tab.setAttribute('aria-pressed', 'false');
  }

  function replace(item) {
    items = items.map(current => current.id === item.id ? item : current);
  }

  async function act(item, data, onError) {
    if (saving) return false;
    saving = true;
    const generation = session;
    feedback.textContent = '';
    try {
      const result = await request('engagement', { id: item.id, version: item.version, shared: activeShare, ...data }, { page: getPage() });
      const body = await result.json();
      if (generation !== session) return false;
      if (!result.ok) throw new Error(body.error || 'Could not save your progress.');
      replace(body);
      if (body.kind === 'post') post.sync(items.filter(item => item.kind === 'post'));
      render();
      return body;
    } catch (failure) {
      if (generation === session) {
        feedback.textContent = failure.message;
        onError?.(failure.message);
      }
      return false;
    } finally {
      if (generation === session) {
        saving = false;
        if (refreshNeeded) refresh();
      }
    }
  }

  function survey(item) {
    if (item.complete) return node('p', 'Thanks for your feedback.', 'interactive-widget-empty');
    const question = item.question;
    const form = node('form', undefined, 'widget-survey');
    form.dataset.size = item.size;
    const label = node('label', question.label);
    label.id = 'widget-survey-question';
    let control;
    if (question.type === 'text') {
      control = node('textarea');
      control.maxLength = 1500;
      control.rows = 3;
    } else if (question.type === 'choice' || question.type === 'rating') {
      control = node('select');
      control.append(new Option('Choose an answer', ''));
      const choices = question.type === 'rating' ? ['1', '2', '3', '4', '5'] : question.options;
      control.append(...choices.map(item => new Option(item, item)));
    } else {
      control = node('input');
      control.type = question.type === 'number' ? 'number' : 'text';
      if (question.type === 'number') control.step = 'any';
      else control.maxLength = 200;
    }
    control.name = 'answer';
    control.required = true;
    label.append(control);
    const submit = node('button', 'Continue', 'action-button');
    submit.type = 'submit';
    form.append(label, submit);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      let answer = control.value;
      if (question.type === 'rating' || question.type === 'number') answer = Number(answer);
      const ok = await act(item, { action: 'answer', questionId: question.id, answer });
      submit.disabled = false;
      if (ok && !pane.hidden) content.querySelector('input, select, textarea, p')?.focus();
    });
    return form;
  }

  function checklist(item) {
    const taskList = node('ul', undefined, 'widget-task-list');
    for (const task of item.tasks) {
      const row = node('li');
      const label = node('strong', task.label);
      row.append(label);
      if (task.complete) row.append(node('span', 'Completed', 'widget-task-state'));
      else if (task.mode === 'event') row.append(node('span', 'Completes automatically', 'widget-task-state'));
      else row.append(button('Mark complete', async () => {
        await act(item, { action: 'complete', stepId: task.id });
      }));
      if (task.link) row.append(link('Open task', task.link));
      taskList.append(row);
    }
    return taskList;
  }

  function feed(item) {
    const section = node('section', undefined, 'widget-news-feed');
    if (!newsItem) {
      for (const post of item.items) section.append(button(post.title, async () => {
        if (await act(item, { action: 'open', stepId: post.id })) {
          newsItem = post.id;
          render();
          content.querySelector('h3')?.focus();
        }
      }));
      return section;
    }
    const post = item.items.find(post => post.id === newsItem);
    if (!post) return section;
    const title = node('h3', post.title);
    title.tabIndex = -1;
    section.append(button('Back to News', () => { newsItem = null; render(); }), title,
      node('p', post.body, 'widget-news-body'));
    if (post.link) {
      const open = link(post.linkLabel, post.link);
      open.addEventListener('click', () => { void act(item, { action: 'click', stepId: post.id }); });
      section.append(open);
    }
    const reactions = node('div', undefined, 'widget-news-reactions');
    reactions.setAttribute('aria-label', 'News reactions');
    for (const [reaction, label] of [['like', 'Like'], ['love', 'Love'], ['celebrate', 'Celebrate']]) {
      const choice = button(label, () => { void act(item, { action: 'react', stepId: post.id, reaction }); });
      choice.setAttribute('aria-pressed', String(post.reaction === reaction));
      reactions.append(choice);
    }
    section.append(reactions);
    if (item.publicCenter) section.append(link('Open in News Center', '/news/' + item.slug + '#' + post.id));
    return section;
  }

  function render() {
    if (pane.hidden) return;
    const visible = items.filter(item => item.kind === kind);
    const current = visible.find(item => item.id === selected);
    const key = JSON.stringify([kind, newsItem, current || visible]);
    if (key === snapshot) return;
    snapshot = key;
    content.replaceChildren();
    heading.textContent = current?.title || labels[kind];
    if (current) {
      if (visible.length > 1) content.append(button('Back to ' + labels[kind], () => {
        selected = null;
        newsItem = null;
        render();
      }));
      if (current.description) content.append(node('p', current.description));
      content.append(kind === 'survey' ? survey(current) : kind === 'checklist' ? checklist(current) : feed(current));
      return;
    }
    for (const item of visible) {
      const row = node('article', undefined, 'widget-engagement-card');
      row.append(button(item.title, () => open(kind, item.id)), node('p', item.description));
      if (item.complete) row.append(node('span', 'Completed'));
      content.append(row);
    }
    if (!visible.length) content.append(node('p', 'No ' + labels[kind].toLowerCase() + ' are available.'));
  }

  function open(type, id) {
    dismiss();
    kind = type;
    const group = items.filter(item => item.kind === kind);
    selected = id ?? (group.length === 1 ? group[0].id : null);
    newsItem = null;
    snapshot = null;
    feedback.textContent = '';
    card.dataset.space = 'engagement';
    for (const tab of document.querySelectorAll('.chat-spaces [aria-pressed]')) tab.setAttribute('aria-pressed', String(tab === tabs[kind]));
    pane.hidden = false;
    render();
    heading.focus();
    if (kind === 'checklist' && selected) void act(group.find(item => item.id === selected), { action: 'view' });
  }

  for (const [type, tab] of Object.entries(tabs)) tab.addEventListener('click', () => open(type));

  function openShare(slug) {
    activeShare = pendingShare = slug;
    notifyMissing = true;
    void refresh();
  }

  async function refresh() {
    if (saving || polling) { refreshNeeded = true; return; }
    refreshNeeded = false;
    polling = true;
    const generation = session;
    const share = activeShare;
    try {
      const response = await request('engagement', undefined, { share, page: getPage() });
      const result = await response.json();
      if (generation !== session || share !== activeShare || !response.ok) return;
      items = result.items;
      for (const [type, tab] of Object.entries(tabs)) tab.hidden = !items.some(item => item.kind === type);
      if (!pendingShare) {
        post.sync(items.filter(item => item.kind === 'post'));
        render();
        return;
      }
      const entry = items.find(item => item.slug === pendingShare);
      if (entry) {
        pendingShare = null;
        open(entry.kind, entry.id);
      } else if (notifyMissing) {
        pendingShare = null;
        activeShare = shared;
        onUnavailable();
      }
    } catch { /* Chat, Help, and Tickets remain available when the content request fails. */ }
    finally {
      if (generation === session) {
        polling = false;
        if (refreshNeeded) void refresh();
      }
    }
  }

  return { hide, refresh, openShare, reset() {
    session++;
    post.reset();
    polling = saving = false;
    items = [];
    selected = newsItem = snapshot = null;
    for (const tab of Object.values(tabs)) tab.hidden = true;
    if (!pane.hidden) dismiss();
    activeShare = pendingShare = shared;
    notifyMissing = false;
    refresh();
  } };
}
