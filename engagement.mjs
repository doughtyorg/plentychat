import { createHash, randomBytes } from 'node:crypto';
import { csvRows } from './csv.mjs';
import { eventName } from './events.mjs';
import { isRichArticle } from './public/article-content.js';
import { mapInOrder, filterInOrder } from './in-order.mjs';

const kinds = new Set(['survey', 'checklist', 'news', 'post']);
const systemAudiences = new Set(['everyone', 'visitors', 'identified']);
const questionTypes = new Set(['rating', 'number', 'text', 'short_text', 'choice']);
const reactions = new Set(['like', 'love', 'celebrate']);
const operators = new Set(['eq', 'lt', 'lte', 'gt', 'gte']);
const key = /^[a-zA-Z0-9_-]{1,48}$/;
const shareKey = /^[a-zA-Z0-9_-]{22}$/;
const participantKey = token => 'visitor:' + createHash('sha256').update(token).digest('base64url');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function plain(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit)
    fail(400, `Enter ${label} of up to ${limit} characters.`);
  return value.trim();
}

function optional(value, limit, label) {
  return value === undefined || value === '' ? '' : plain(value, limit, label);
}

function href(input) {
  if (input === '' || input === undefined) return '';
  const value = plain(input, 1024, 'a link');
  if (/^\/(?![\/\\])/.test(value) && !/[\\\u0000-\u0020]/.test(value)) return value;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* The same validation error covers invalid URLs and disallowed protocols. */ }
  fail(400, 'Links must be relative paths or HTTP or HTTPS URLs.');
}

function items(values, limit, label, normalize) {
  if (!Array.isArray(values) || !values.length || values.length > limit) fail(400, `Add between 1 and ${limit} ${label}.`);
  const seen = new Set();
  return values.map(input => {
    if (!input || typeof input.id !== 'string' || !key.test(input.id) || input.id === '__proto__' || input.id === 'finish' || seen.has(input.id))
      fail(400, 'Use distinct content steps.');
    seen.add(input.id);
    return { id: input.id, ...normalize(input) };
  });
}

function answerValue(question, answer) {
  if (question.type === 'rating') {
    if (!Number.isInteger(answer) || answer < 1 || answer > 5) fail(400, 'Choose a rating from 1 to 5.');
    return answer;
  }
  if (question.type === 'number') {
    if (typeof answer !== 'number' || !Number.isFinite(answer)) fail(400, 'Enter a number.');
    return answer;
  }
  if (question.type === 'choice') {
    if (!question.options.includes(answer)) fail(400, 'Choose an available answer.');
    return answer;
  }
  return plain(answer, question.type === 'short_text' ? 200 : 1500, 'an answer');
}

function compares(left, operator, right) {
  if (left === undefined) return false;
  if (operator === 'eq') return left === right;
  if (operator === 'lt') return left < right;
  if (operator === 'lte') return left <= right;
  if (operator === 'gt') return left > right;
  return left >= right;
}

function mappedAttribute(question, definition) {
  if (!definition || definition.archived) return false;
  if (['rating', 'number'].includes(question.type)) return definition.type === 'number';
  if (question.type === 'short_text') return definition.type === 'text';
  if (question.type === 'choice')
    return definition.type === 'text' || (definition.type === 'select' && question.options.every(option => definition.options.includes(option)));
  return false;
}

function surveyConfig(input, attributes) {
  const questions = items(input.questions, 30, 'questions', question => {
    if (!questionTypes.has(question.type)) fail(400, 'Choose a supported question format.');
    let options = [];
    if (question.type === 'choice') {
      if (!Array.isArray(question.options) || question.options.length < 2 || question.options.length > 12)
        fail(400, 'Add between 2 and 12 choices.');
      options = question.options.map(option => plain(option, 120, 'a choice'));
      if (new Set(options).size !== options.length) fail(400, 'Choice labels must be distinct.');
    }
    const rules = question.rules ?? [];
    if (!Array.isArray(rules) || rules.length > 12) fail(400, 'Use up to 12 branching rules per question.');
    const normalized = { label: plain(question.label, 250, 'a question'), type: question.type, options, branches: rules,
      next: question.next || null, attributeId: question.attributeId || null };
    if (normalized.attributeId && !mappedAttribute(normalized, attributes.get(normalized.attributeId)))
      fail(400, 'Choose a contact attribute compatible with this question.');
    return normalized;
  });
  const positions = new Map(questions.map((question, index) => [question.id, index]));
  return {
    size: input.size === 'large' ? 'large' : 'small',
    questions: questions.map(({ branches, ...question }, index) => {
      const target = id => {
        if (id === 'finish' || (typeof id === 'string' && positions.get(id) > index)) return id;
        fail(400, 'Branch only to a later question or the end of the survey.');
      };
      return { ...question, next: question.next === null ? null : target(question.next), rules: branches.map(rule => {
        if (!rule || !operators.has(rule.operator)) fail(400, 'Choose a branch comparison.');
        const position = positions.get(rule.questionId || question.id);
        if (position === undefined || position > index) fail(400, 'Compare an answer from this or an earlier question.');
        const source = questions[position];
        if (rule.operator !== 'eq' && !['rating', 'number'].includes(source.type))
          fail(400, 'Only numeric answers support ordered comparisons.');
        return { questionId: source.id, operator: rule.operator, value: answerValue(source, rule.value), target: target(rule.target) };
      }) };
    }),
  };
}

/**
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>} contacts
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contactSearch
 * @param {ReturnType<typeof import('./messenger-apps.mjs').openMessengerApps>} messengerApps
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openEngagement(db, transaction, contacts, contactSearch, messengerApps) {
  const projection = "id, CASE WHEN presentation='post' THEN 'post' ELSE kind END AS kind, slug, draft,"
    + ' edit_revision AS revision, published_version AS version, active, updated_at AS updatedAt';
  const catalogRows = db.prepare(`SELECT ${projection} FROM engagement_documents WHERE workspace_id = ? ORDER BY updated_at DESC, id DESC`);
  const one = db.prepare(`SELECT ${projection} FROM engagement_documents WHERE workspace_id = ? AND id = ?`);
  const create = db.prepare(`INSERT INTO engagement_documents (workspace_id,kind,presentation,slug,draft,updated_at) VALUES (?,?,?,?,?,?) RETURNING id`);
  const update = db.prepare(`UPDATE engagement_documents SET draft=?, edit_revision=edit_revision+1,updated_at=? WHERE workspace_id=? AND id=?`);
  const addPublication = db.prepare('INSERT INTO engagement_publications(document_id,version,config,published_at) VALUES (?,?,?,?)');
  const status = db.prepare('UPDATE engagement_documents SET active=?,published_version=?,edit_revision=edit_revision+1,updated_at=? WHERE workspace_id=? AND id=?');
  const liveRows = db.prepare(`SELECT d.id,CASE WHEN d.presentation='post' THEN 'post' ELSE d.kind END AS kind,
      d.slug,p.version,p.config,p.published_at AS publishedAt FROM engagement_documents d
    JOIN engagement_publications p ON p.document_id=d.id AND p.version=d.published_version
    WHERE d.workspace_id=? AND d.active=1 ORDER BY d.id DESC`);
  const publicFeed = db.prepare(`SELECT d.kind,d.slug,p.config,d.workspace_id AS workspaceId FROM engagement_documents d JOIN engagement_publications p
    ON p.document_id=d.id AND p.version=d.published_version WHERE d.slug=? AND d.kind='news' AND d.presentation='standard' AND d.active=1`);
  const revisionRows = db.prepare('SELECT version,config,published_at AS publishedAt FROM engagement_publications WHERE document_id=? ORDER BY version DESC');
  const stateFor = db.prepare('SELECT progress FROM engagement_activity WHERE document_id=? AND version=? AND participant=?');
  const record = db.prepare(`INSERT INTO engagement_activity(document_id,version,participant,contact_id,progress,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(document_id,version,participant) DO UPDATE SET progress=excluded.progress,
    contact_id=COALESCE(excluded.contact_id,engagement_activity.contact_id),updated_at=excluded.updated_at`);
  const responseRows = db.prepare(`SELECT a.version,a.participant,a.contact_id AS contactId,a.progress,a.updated_at AS updatedAt,
    p.name,p.email FROM engagement_activity a LEFT JOIN contacts p ON p.id=a.contact_id
    WHERE a.document_id=? ORDER BY a.updated_at DESC,a.participant`);
  const eventOccurred = db.prepare(`SELECT 1 FROM contact_events WHERE workspace_id=? AND contact_id=? AND event_name=?
    AND occurred_at>=? LIMIT 1`);
  const writeAttribute = db.prepare(`INSERT INTO contact_attribute_values(workspace_id,contact_id,attribute_id,value)
    VALUES (?,?,?,?) ON CONFLICT(contact_id,attribute_id) DO UPDATE SET value=excluded.value`);
  const touchContact = db.prepare('UPDATE contacts SET updated_at=? WHERE workspace_id=? AND id=?');

  const parse = row => ({ ...row, config: JSON.parse(row.config) });
  const adminRow = row => ({ ...row, draft: JSON.parse(row.draft), active: Boolean(row.active) });
  const list = async workspace => (await catalogRows.all(workspace)).map(adminRow);
  async function detail(workspace, id) {
    const row = await one.get(workspace, id);
    if (!row) fail(404, 'This interactive item is unavailable.');
    return adminRow(row);
  }
  const definitionMap = async workspace => new Map((await contacts.definitions(workspace)).map(definition => [definition.id, definition]));
  const audienceOptions = async workspace => (await contactSearch.catalog({ id: workspace }, undefined)).segments;

  async function clean(workspace, kind, input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Enter the item details.');
    const audience = input.audience ?? 'everyone';
    if (!systemAudiences.has(audience) && !(await audienceOptions(workspace)).some(segment => segment.id === audience))
      fail(400, 'Choose an audience from this workspace.');
    const page = optional(input.page, 200, 'a page path');
    if (page && (!/^\/(?![\/\\])/.test(page) || /[?#\\\u0000-\u0020]/.test(page))) fail(400, 'Use a page path such as /pricing.');
    const base = { title: plain(input.title, 120, 'a title'), description: optional(input.description, 500, 'a description'),
      audience, delivery: input.delivery === 'link' && ['checklist', 'survey'].includes(kind) ? 'link' : 'automatic', page };
    if (kind === 'survey') return { ...base, ...surveyConfig(input, await definitionMap(workspace)) };
    if (kind === 'checklist') return { ...base, tasks: items(input.tasks, 30, 'tasks', task => {
      if (!['manual', 'event', 'either'].includes(task.mode)) fail(400, 'Choose a task completion rule.');
      const event = task.mode === 'manual' ? '' : eventName(task.event);
      return { label: plain(task.label, 180, 'a task label'), mode: task.mode, event, link: href(task.link) };
    }) };
    if (kind === 'post') {
      const { size = 'small', replyMode = 'reactions', device = 'any', app = '' } = input;
      if (!['small', 'large'].includes(size) || !['reactions', 'written', 'disabled'].includes(replyMode)
          || !['any', 'desktop', 'mobile'].includes(device)) fail(400, 'Choose a supported post size, device and reply mode.');
      if (app !== '' && !(await messengerApps.installed(workspace, app))) fail(400, 'Choose an app installed in this workspace.');
      if (!Array.isArray(input.items) || input.items.length !== 1) fail(400, 'Enter one announcement per post.');
      const [post] = input.items;
      const body = plain(post?.body, 8000, 'the announcement');
      if (isRichArticle(body)) fail(400, 'Enter the announcement as plain text or Markdown.');
      const link = href(post.link);
      return { ...base, size, replyMode, device, app, items: [
        { id: 'post', title: base.title, body, link, linkLabel: link ? optional(post.linkLabel, 100, 'a button label') || 'Learn more' : '' },
      ] };
    }
    const priority = Number(input.priority ?? 1);
    if (!Number.isSafeInteger(priority) || priority < 1 || priority > 10000) fail(400, 'Choose a feed priority between 1 and 10,000.');
    return { ...base, priority, publicCenter: input.publicCenter === true, items: items(input.items, 30, 'news items', item => {
      const link = href(item.link);
      return { title: plain(item.title, 120, 'an item title'), body: plain(item.body, 8000, 'news content'),
        link, linkLabel: link ? optional(item.linkLabel, 100, 'a button label') || 'Learn more' : '' };
    }) };
  }

  async function save(workspace, kind, id, input, now = Date.now()) {
    if (!kinds.has(kind)) fail(400, 'Choose an interactive content type.');
    const draft = await clean(workspace, kind, input);
    return transaction(async () => {
      if (!id) return detail(workspace, (await create.get(workspace, kind === 'post' ? 'news' : kind,
        kind === 'post' ? 'post' : 'standard', randomBytes(16).toString('base64url'), JSON.stringify(draft), now)).id);
      const old = await detail(workspace, id);
      if (old.kind !== kind) fail(409, 'This content type cannot change.');
      if (input.revision !== old.revision) fail(409, 'This draft changed. Reload it and try again.');
      await update.run(JSON.stringify(draft), now, workspace, id);
      return detail(workspace, id);
    });
  }

  async function publish(workspace, id, revision, active, now = Date.now()) {
    return transaction(async () => {
      const row = await detail(workspace, id);
      if (row.revision !== revision) fail(409, 'This draft changed. Reload it and try again.');
      let version = row.version;
      if (active) {
        const config = await clean(workspace, row.kind, row.draft);
        version = (version ?? 0) + 1;
        await addPublication.run(id, version, JSON.stringify(config), now);
      }
      await status.run(Number(active), version, now, workspace, id);
      return detail(workspace, id);
    });
  }

  async function eligible(workspace, config, viewer, now) {
    if (config.page && config.page !== viewer.page) return false;
    if (config.device && config.device !== 'any' && config.device !== viewer.device) return false;
    if (config.audience === 'everyone') return true;
    if (config.audience === 'visitors') return !viewer.signedIn;
    if (config.audience === 'identified') return Boolean(viewer.signedIn);
    if (!viewer.contactId) return false;
    try { return await contactSearch.matchesSegmentContact(workspace, config.audience, viewer.contactId, now); }
    catch (error) { if (error.status === 422) return false; throw error; }
  }

  async function available(workspace, viewer, shared, now) {
    const rows = (await filterInOrder((await liveRows.all(workspace)).map(parse), ({ config, slug }) =>
      (config.delivery === 'automatic' || (shareKey.test(shared ?? '') && slug === shared)) && eligible(workspace, config, viewer, now)));
    const news = rows.filter(row => row.kind === 'news').sort((a, b) => a.config.priority - b.config.priority || a.id - b.id)[0];
    return [...rows.filter(row => row.kind !== 'news'), ...(news ? [news] : [])];
  }
  const participant = viewer => viewer.contactId ? 'contact:' + viewer.contactId : viewer.visitorToken ? participantKey(viewer.visitorToken) : null;
  async function progress(row, viewer) {
    const id = participant(viewer);
    return id ? JSON.parse((await stateFor.get(row.id, row.version, id))?.progress ?? 'null') : null;
  }
  async function checklistStatus(workspace, row, viewer, previous, now) {
    const completed = { ...(previous?.completed ?? {}) };
    for (const task of row.config.tasks) {
      if (!Object.hasOwn(completed, task.id) && task.event && viewer.eventContactId &&
        (await eventOccurred.get(workspace, viewer.eventContactId, task.event, Math.floor(row.publishedAt / 1000)))) completed[task.id] = now;
    }
    return { viewedAt: previous?.viewedAt ?? null, completed, eventContactId: viewer.eventContactId ?? previous?.eventContactId ?? null };
  }

  async function widgetItem(workspace, row, viewer, now) {
    const { title, description } = row.config;
    const base = { id: row.id, kind: row.kind, slug: row.slug, version: row.version, title, description };
    const previous = await progress(row, viewer);
    if (row.kind === 'survey') {
      const cursor = previous?.cursor ?? row.config.questions[0].id;
      const current = row.config.questions.find(question => question.id === cursor);
      return { ...base, size: row.config.size, complete: cursor === 'finish',
        question: current ? { id: current.id, type: current.type, label: current.label, options: current.options } : null };
    }
    if (row.kind === 'checklist') {
      const state = await checklistStatus(workspace, row, viewer, previous, now);
      return { ...base, tasks: row.config.tasks.map(({ event, ...task }) => ({ ...task, complete: Object.hasOwn(state.completed, task.id) })) };
    }
    if (row.kind === 'post') {
      const { body, link, linkLabel } = row.config.items[0];
      const { openedAt, dismissedAt, reaction, written } = previous?.items?.post ?? {};
      const app = row.config.app === 'scheduling' && (await messengerApps.card(workspace, row.id, row.version, participant(viewer), now));
      return { ...base, body, link, linkLabel, size: row.config.size, replyMode: row.config.replyMode, ...(app && { app }),
        opened: openedAt != null, dismissed: dismissedAt != null, reaction: reaction ?? null, replied: written != null };
    }
    return { ...base, publicCenter: row.config.publicCenter, items: row.config.items.map(item =>
      ({ ...item, reaction: previous?.items?.[item.id]?.reaction ?? null })) };
  }

  async function widget(workspace, viewer, shared, now = Date.now()) {
    return (await mapInOrder((await available(workspace, viewer, shared, now)), row => widgetItem(workspace, row, viewer, now)));
  }

  async function emailSurvey(workspace, id, contactId, version, now = Date.now()) {
    const row = (await liveRows.all(workspace)).find(item => item.kind === 'survey' && item.id === id);
    if (!row || (version !== undefined && row.version !== version)) fail(404, 'This survey invitation is no longer available.');
    const item = parse(row);
    const viewer = { contactId, signedIn: true, page: item.config.page || '/' };
    if (!(await eligible(workspace, item.config, viewer, now))) fail(404, 'This survey is unavailable for this recipient.');
    const first = item.config.questions[0];
    const options = first.type === 'rating' ? [1, 2, 3, 4, 5] : first.type === 'choice' ? first.options : [];
    if (!options.length) fail(422, 'Use a rating or choice as the first survey question to embed its answers in an email.');
    return { state: await widgetItem(workspace, item, viewer, now), viewer, first: { id: first.id, label: first.label, options } };
  }

  async function act(workspace, viewer, input, now = Date.now()) {
    if (!input || !Number.isSafeInteger(input.id) || !Number.isSafeInteger(input.version)) fail(400, 'Choose a current interactive item.');
    const id = participant(viewer);
    if (!id) fail(401, 'Open Messenger to participate.');
    return transaction(async () => {
      const row = (await available(workspace, viewer, input.shared, now)).find(row => row.id === input.id);
      if (!row) fail(404, 'This interactive item is unavailable.');
      if (row.version !== input.version) fail(409, 'This item was republished. Reopen it before continuing.');
      const previous = await progress(row, viewer);
      let state;
      if (row.kind === 'survey') {
        if (input.action !== 'answer') fail(400, 'Choose an answer.');
        const questions = row.config.questions;
        const cursor = previous?.cursor ?? questions[0].id;
        const index = questions.findIndex(question => question.id === cursor);
        if (input.questionId !== cursor || index < 0) fail(409, 'This response changed. Reopen the current question.');
        const question = questions[index];
        const answer = answerValue(question, input.answer);
        const answers = { ...previous?.answers, [question.id]: answer };
        const branch = question.rules.find(rule => compares(answers[rule.questionId], rule.operator, rule.value));
        const next = branch?.target ?? question.next ?? questions[index + 1]?.id ?? 'finish';
        state = { answers, cursor: next };
        if (question.attributeId && viewer.contactId && mappedAttribute(question, (await definitionMap(workspace)).get(question.attributeId))) {
          await writeAttribute.run(workspace, viewer.contactId, question.attributeId, JSON.stringify(answer));
          await touchContact.run(new Date(now).toISOString(), workspace, viewer.contactId);
        }
      } else if (row.kind === 'checklist') {
        state = await checklistStatus(workspace, row, viewer, previous, now);
        state.viewedAt ??= now;
        if (input.action === 'complete') {
          const task = row.config.tasks.find(task => task.id === input.stepId);
          if (!task || task.mode === 'event') fail(400, 'This task can only be completed by its configured event.');
          if (!Object.hasOwn(state.completed, task.id)) state.completed[task.id] = now;
        } else if (input.action !== 'view') fail(400, 'Choose a checklist action.');
      } else {
        const item = row.config.items.find(item => item.id === input.stepId);
        if (!item) fail(404, 'This news item is unavailable.');
        const items = { ...previous?.items };
        const seen = { ...(Object.hasOwn(items, item.id) ? items[item.id] : null) };
        if (input.action === 'open') seen.openedAt ??= now;
        else if (row.kind === 'post' && input.action === 'book' && row.config.app === 'scheduling'
            && seen.openedAt != null && seen.dismissedAt == null) {
          await messengerApps.book(workspace, row.id, row.version, id, viewer.contactId ?? null, input.slotId, now);
        }
        else if (input.action === 'click' && item.link && seen.openedAt != null) seen.clickedAt ??= now;
        else if (input.action === 'react' && (row.kind === 'news' || row.config.replyMode === 'reactions')
            && reactions.has(input.reaction) && seen.openedAt != null && seen.dismissedAt == null) seen.reaction = input.reaction;
        else if (row.kind === 'post' && input.action === 'dismiss' && seen.openedAt != null) seen.dismissedAt ??= now;
        else if (row.kind === 'post' && input.action === 'reply' && row.config.replyMode === 'written'
            && seen.openedAt != null && seen.dismissedAt == null && seen.written == null)
          seen.written = plain(input.reply, 1500, 'a response');
        else fail(400, 'Open the item before interacting with it.');
        state = { items: { ...items, [item.id]: seen } };
      }
      await record.run(row.id, row.version, id, viewer.contactId ?? null, JSON.stringify(state), now, now);
      return widgetItem(workspace, row, viewer, now);
    });
  }

  async function report(workspace, id, version, from = 0, to = Number.MAX_SAFE_INTEGER) {
    if (from > to) fail(400, 'Choose an end date on or after the start date.');
    const document = await detail(workspace, id);
    const publications = (await revisionRows.all(id)).map(parse);
    const current = publications.find(row => row.version === (version ?? document.version));
    if (!current) fail(404, 'Publish this item before opening its report.');
    const responses = (await mapInOrder((await responseRows.all(id)).filter(row => row.version === current.version && row.updatedAt >= from && row.updatedAt <= to), async ({ participant, progress: raw, ...row }, index) => {
        let progress = JSON.parse(raw);
        if (document.kind === 'checklist') progress = await checklistStatus(workspace, current,
          { eventContactId: row.contactId ?? progress.eventContactId }, progress, row.updatedAt);
        return { ...row, respondent: row.name || `Anonymous respondent ${index + 1}`, progress };
      }));
    const steps = current.config.questions ?? current.config.tasks ?? current.config.items;
    const stats = steps.map(step => {
      if (document.kind === 'survey') return { id: step.id, label: step.label,
        answered: responses.filter(({ progress }) => Object.hasOwn(progress.answers, step.id)).length };
      if (document.kind === 'checklist') return { id: step.id, label: step.label,
        completed: responses.filter(({ progress }) => Object.hasOwn(progress.completed, step.id)).length };
      const events = responses.map(({ progress }) => Object.hasOwn(progress.items, step.id) ? progress.items[step.id] : {});
      const post = document.kind === 'post' ? {
        replied: events.filter(event => event.written != null).length,
        reactions: Object.fromEntries([...reactions].map(reaction =>
          [reaction, events.filter(event => event.reaction === reaction).length])),
      } : {};
      return { id: step.id, label: step.title, opened: events.filter(event => event.openedAt != null).length, ...post,
        clicked: events.filter(event => event.clickedAt != null).length, reacted: events.filter(event => event.reaction != null).length };
    });
    const finished = document.kind === 'survey' ? responses.filter(({ progress }) => progress.cursor === 'finish').length :
      document.kind === 'checklist' ? responses.filter(({ progress }) => steps.every(step => Object.hasOwn(progress.completed, step.id))).length : null;
    const written = document.kind === 'post' ? responses.filter(({ progress }) => progress.items.post.written != null)
      .map(({ respondent, progress }) => ({ respondent, reply: progress.items.post.written })) : [];
    return { kind: document.kind, config: current.config, version: current.version, ...(document.kind === 'post' && { written }),
      publications: publications.map(({ version, publishedAt }) => ({ version, publishedAt })),
      participants: responses.length, completed: finished, stats, responses: document.kind === 'survey' ? responses : [] };
  }
  async function csv(workspace, id, version, from, to) {
    const value = await report(workspace, id, version, from, to);
    if (value.kind !== 'survey') fail(400, 'CSV export is available for survey responses.');
    const questions = value.config.questions;
    return csvRows(['Respondent', 'Email', 'Status', 'Updated at (UTC)', ...questions.map(item => item.label)],
      value.responses.map(({ respondent, email, updatedAt, progress }) => [respondent, email, progress.cursor === 'finish' ? 'Complete' : 'In progress',
        new Date(updatedAt).toISOString(), ...questions.map(question => Object.hasOwn(progress.answers, question.id) ? progress.answers[question.id] : '')]));
  }

  async function newsCenter(slug, authorize) {
    const row = await publicFeed.get(slug);
    if (!row) return null;
    await authorize?.(row.workspaceId);
    const { config } = parse(row);
    return config.publicCenter ? { title: config.title, description: config.description, items: config.items } : null;
  }

  async function checklistLinks(workspace, query) {
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return (await liveRows.all(workspace)).filter(row => row.kind === 'checklist').map(parse)
      .filter(({ config: { title, description } }) => words.every(word => (title + ' ' + description).toLowerCase().includes(word)))
      .slice(0, 60).map(({ slug, config: { title, description } }) => ({ slug, title, description }));
  }

  return { list, detail, save, publish, report, csv, widget, act, newsCenter, checklistLinks, emailSurvey,
    options: async workspace => ({ attributes: (await contacts.definitions(workspace)).filter(item => !item.archived), apps: await messengerApps.choices(workspace),
      segments: (await audienceOptions(workspace)).map(({ id, name }) => ({ id, name })) }) };
}

const escape = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);

export function renderNewsCenter(center) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(center.title)}</title><link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/engagement.css"><link rel="stylesheet" href="/public-pages.css"></head>
<body class="public-page public-news-page"><main class="public-news"><header><p>News Center</p><h1>${escape(center.title)}</h1>
${center.description ? `<p>${escape(center.description)}</p>` : ''}</header>
${center.items.map(item => `<article id="${escape(item.id)}"><h2>${escape(item.title)}</h2><p>${escape(item.body)}</p>
${item.link ? `<a href="${escape(item.link)}">${escape(item.linkLabel)}</a>` : ''}</article>`).join('')}
${center.items.length ? '' : '<div class="public-news-empty"><h2>No updates yet</h2><p>New posts will appear here.</p></div>'}
</main></body></html>`;
}
