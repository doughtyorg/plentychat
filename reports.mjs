import { metrics, chartTypes, dimensions, slaTargetLabels } from './public/report-fields.js';
import { csvRows } from './csv.mjs';
import { assignmentDefinitions, isAssignmentMetric } from './report-assignment.mjs';

const day = 86_400_000;
const periods = new Map([['7', 7], ['30', 30], ['90', 90], ['365', 365]]);
const statusLabels = { open: 'Open', waiting: 'Waiting', resolved: 'Closed' };
const reportChannels = new Set(['', 'chat', 'email']);
const dateString = stamp => new Date(stamp).toISOString().slice(0, 10);
const isDate = value => typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
  Number.isFinite(Date.parse(value)) && dateString(Date.parse(value)) === value;
const point = (value, author, date) => ({ value, author, date });

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const teammateAllowed = (value, members) => value === '' || value === 'unassigned' || members.some(member => String(member.id) === value);
const subset = (entries, filter) => entries.filter(row =>
  (!filter.channel || row.channel === filter.channel) &&
  (!filter.team || String(row.team ?? '') === filter.team) &&
  (!filter.status || row.status === filter.status) &&
  (!filter.teammate || filter.teammate === (row.assignee === null ? 'unassigned' : String(row.assignee))) &&
  (!filter.tag || row.tags.some(tag => tag.toLowerCase() === filter.tag.toLowerCase())) &&
  (!filter.conversationTag || row.conversationTags.some(tag => String(tag.id) === filter.conversationTag)));

function reportFilters(input, members, teams, conversationTags) {
  const { teammate = '', status = '', channel = '', team = '', tag = '', conversationTag = '' } = input;
  if (!teammateAllowed(teammate, members)) fail(400, 'Choose a teammate from this workspace.');
  if (status && !Object.hasOwn(statusLabels, status)) fail(400, 'Choose a valid conversation status.');
  if (!reportChannels.has(channel)) fail(400, 'Choose a valid conversation channel.');
  if (team !== '' && !teams.some(item => String(item.id) === team)) fail(400, 'Choose a team from this workspace.');
  if (typeof tag !== 'string' || tag.length > 300) fail(400, 'Choose a valid tag.');
  if (conversationTag !== '' && !conversationTags.some(item => String(item.id) === conversationTag))
    fail(400, 'Choose a conversation tag from this workspace.');
  return { teammate, status, channel, team, tag, conversationTag };
}

function configFor(input, members, teams, customMetrics, conversationTags) {
  if (!input || typeof input !== 'object') fail(400, 'Enter report settings.');
  const { charts, period = '30', from, to, target = 60, compare = false } = input;
  if (!Array.isArray(charts) || charts.length < 1 || charts.length > 12) fail(400, 'Use between one and 12 charts.');
  const normalized = charts.map(item => {
    if (!item || !(Object.hasOwn(metrics, item.metric) || customMetrics.has(item.metric)) || !Object.hasOwn(dimensions, item.breakdown) ||
        !Object.hasOwn(chartTypes, item.type)) fail(400, 'Choose a metric, breakdown, and display for each chart.');
    const { teammate = '', status = '' } = item;
    if (!teammateAllowed(teammate, members) || (status && !Object.hasOwn(statusLabels, status)))
      fail(400, 'Choose a valid assignee and status for each chart.');
    return { metric: item.metric, breakdown: item.type === 'number' ? 'none' : item.breakdown, type: item.type, teammate, status };
  });
  if (!(periods.has(period) || period === 'custom')) fail(400, 'Choose a reporting period.');
  if (period === 'custom' && (!isDate(from) || !isDate(to) || from > to || Date.parse(to) - Date.parse(from) >= day * 366))
    fail(400, 'Choose a date range up to 366 days.');
  if (!Number.isSafeInteger(target) || target < 1 || target > 10080) fail(400, 'Enter a first-response target from 1 to 10,080 minutes.');
  if (typeof compare !== 'boolean') fail(400, 'Choose whether to compare with the previous period.');
  return { charts: normalized, period, compare, from: period === 'custom' ? from : '', to: period === 'custom' ? to : '',
    ...reportFilters(input, members, teams, conversationTags), target };
}

function dateRange(config, now) {
  if (config.period === 'custom') return [Date.parse(config.from), Date.parse(config.to) + day];
  const today = Date.parse(dateString(now));
  return [today - (periods.get(config.period) - 1) * day, today + day];
}

function summarize(values, unit) {
  if (unit === 'count' || unit === 'sumDuration') return values.reduce((total, value) => total + value, 0);
  if (!values.length) return null;
  if (unit === 'duration') {
    const sorted = values.toSorted((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  }
  const average = values.reduce((total, value) => total + value, 0) / values.length;
  return unit === 'percent' ? average * 100 : average;
}

function samples(conversation, metric, target, asOf) {
  if (isAssignmentMetric(metric)) return conversation.assignmentMetrics?.[metric] ?? [];
  const { assignee, startedAt, firstResponse, replies, followups, rating, notes, closure, reopens } = conversation;
  switch (metric) {
    case 'started': return [point(1, assignee, startedAt)];
    case 'answered': return firstResponse ? [point(1, firstResponse.author, startedAt)] : [];
    case 'responseRate': return [point(Number(Boolean(firstResponse)), firstResponse?.author ?? assignee, startedAt)];
    case 'firstReply': return firstResponse ? [firstResponse] : [];
    case 'replies': return replies;
    case 'replyTime': return followups;
    case 'notes': return notes;
    case 'closed': return closure ? [point(1, closure.author, closure.date)] : [];
    case 'closeRate': return [point(Number(Boolean(closure)), closure?.author ?? assignee, startedAt)];
    case 'resolveTime': return closure ? [closure] : [];
    case 'reopens': return reopens;
    case 'ratings': return rating ? [point(1, closure?.author ?? assignee, rating.date)] : [];
    case 'csat': return rating ? [point(Number(rating.value >= 4), closure?.author ?? assignee, rating.date)] : [];
    case 'averageRating': return rating ? [rating] : [];
    case 'slaBreaches':
    case 'slaMet': {
      const results = conversation.sla?.performance ?? [];
      return results.filter(result => metric === 'slaMet' || result.state === 'breached').map(result => ({
        ...point(metric === 'slaMet' ? Number(result.state === 'met') : 1, result.author ?? assignee,
          new Date(result.finishedAt ?? result.deadline).toISOString()),
        slaTarget: result.kind,
      }));
    }
    case 'sla': {
      const limit = target * 60;
      const age = (asOf - Date.parse(startedAt)) / 1000;
      if (!firstResponse && age < limit) return [];
      return [point(Number(Boolean(firstResponse && firstResponse.value <= limit)), firstResponse?.author ?? assignee, startedAt)];
    }
  }
  return [];
}

function addMessages(conversation, messages) {
  let pendingAt = conversation.startedAt;
  for (const { sender, author, createdAt } of messages) {
    if (sender === 'customer') {
      pendingAt ||= createdAt;
      continue;
    }
    if (sender === 'note') {
      conversation.notes.push(point(1, author, createdAt));
      continue;
    }
    conversation.replies.push(point(1, author, createdAt));
    if (!pendingAt) continue;
    const duration = (Date.parse(createdAt) - Date.parse(pendingAt)) / 1000;
    const response = point(Math.max(0, duration), author, createdAt);
    if (!conversation.firstResponse) conversation.firstResponse = response;
    else conversation.followups.push(response);
    pendingAt = null;
  }
}

function seriesKeys(breakdown, conversation, sample, members, teams) {
  if (breakdown === 'slaPolicy') return conversation.sla ? [[String(conversation.sla.policyId), conversation.sla.name]] : [];
  if (breakdown === 'slaTarget') return sample.slaTarget ? [[sample.slaTarget, slaTargetLabels[sample.slaTarget]]] : [];
  if (breakdown === 'status') return [[conversation.status, statusLabels[conversation.status]]];
  if (breakdown === 'tag') return conversation.tags.length ? conversation.tags.map(tag => ['tag:' + tag, tag]) : [['untagged', 'Untagged']];
  if (breakdown === 'conversationTag') return conversation.conversationTags.length
    ? conversation.conversationTags.map(tag => [`conversation-tag:${tag.id}`, tag.name]) : [['untagged', 'Untagged']];
  if (breakdown === 'teammate') return [[String(sample.author ?? ''), members.get(sample.author) ?? 'Unassigned']];
  if (breakdown === 'team') {
    const team = Object.hasOwn(sample, 'team') ? sample.team : conversation.team;
    return [[String(team ?? ''), team === null ? 'No team' : teams.get(team) ?? 'Former team']];
  }
  if (breakdown === 'none') return [['', 'All']];
  if (breakdown === 'day') return [[sample.date.slice(0, 10), sample.date.slice(0, 10)]];
  if (breakdown === 'month') return [[sample.date.slice(0, 7), sample.date.slice(0, 7)]];
  const date = new Date(sample.date);
  const monday = dateString(date.getTime() - ((date.getUTCDay() + 6) % 7) * day);
  return [[monday, monday]];
}

function measure(records, chart, context) {
  const { members, teams, target, asOf, customMetrics, filters } = context;
  const custom = customMetrics.get(chart.metric);
  if (custom) {
    const numerator = measure(records, { ...chart, metric: custom.numerator }, context);
    const denominator = measure(records, { ...chart, metric: custom.denominator }, context);
    function combine(a, b) {
      const ids = new Set([...(a?.ids ?? []), ...(b?.ids ?? [])]);
      const count = b?.values.reduce((sum, value) => sum + value, 0);
      return { key: (a || b).key, label: (a || b).label, ids, support: ids.size,
        value: count ? (a?.values.reduce((sum, value) => sum + value, 0) || 0) / count * 100 : null };
    }
    const overall = combine(numerator.overall, denominator.overall);
    const groups = new Map([...new Set([...numerator.groups.keys(), ...denominator.groups.keys()])]
      .map(key => [key, combine(numerator.groups.get(key), denominator.groups.get(key))]));
    const summary = ({ key, label, value, support }) => ({ key, label, value, support });
    return { total: summary(overall), series: [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)).map(summary), groups, overall };
  }
  const unit = metrics[chart.metric].unit;
  const historical = isAssignmentMetric(chart.metric);
  const scoped = historical ? subset(records, { status: chart.status }) : subset(subset(records, filters), chart);
  const overall = { key: null, label: 'All', values: [], ids: new Set() };
  const groups = new Map();
  for (const conversation of scoped) {
    for (const sample of samples(conversation, chart.metric, target, asOf)) {
      if (historical && (
        (filters.team && String(sample.team ?? '') !== filters.team) ||
        (filters.teammate && String(sample.author ?? 'unassigned') !== filters.teammate) ||
        (chart.teammate && String(sample.author ?? 'unassigned') !== chart.teammate))) continue;
      overall.values.push(sample.value);
      overall.ids.add(conversation.id);
      if (chart.breakdown === 'none') continue;
      for (const [key, label] of seriesKeys(chart.breakdown, conversation, sample, members, teams)) {
        if (!groups.has(key)) groups.set(key, { key, label, values: [], ids: new Set() });
        const group = groups.get(key);
        group.values.push(sample.value);
        group.ids.add(conversation.id);
      }
    }
  }
  const sorted = [...groups.values()].sort((a, b) => a.label.localeCompare(b.label));
  const describe = ({ key, label, values, ids }) => ({ key, label, value: summarize(values, unit), support: ids.size });
  return { total: describe(overall), series: sorted.map(describe), groups, overall };
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./conversation-tags.mjs').openConversationTags>} conversationTags
 * @param {ReturnType<typeof import('./sla.mjs').openSla>} sla
 * @param {ReturnType<typeof import('./report-assignment.mjs').openAssignmentTimeline>} ownership
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openReports(db, transaction, accounts, conversationTags, sla, ownership, retention) {
  const tags = db.prepare("SELECT DISTINCT j.value AS name FROM contacts p, json_each(p.profile_data, '$.tags') j WHERE p.workspace_id = ? ORDER BY j.value");
  const teams = db.prepare('SELECT id, name FROM inbox_teams WHERE workspace_id = ? ORDER BY name_key, id');
  const customRows = db.prepare('SELECT id, name AS label, numerator, denominator FROM report_custom_metrics WHERE workspace_id = ? ORDER BY name, id');
  const addMetric = db.prepare(`INSERT INTO report_custom_metrics(workspace_id, name, numerator, denominator)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const customFor = async workspace => new Map((await customRows.all(workspace)).map(row => ['rate:' + row.id, { ...row, unit: 'percent' }]));
  const filterPresets = db.prepare('SELECT id, name, filters, author_id AS author FROM report_filter_presets WHERE workspace_id = ? ORDER BY id DESC');
  const addFilterPreset = db.prepare(`INSERT INTO report_filter_presets(workspace_id, author_id, name, filters)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const findFilterPreset = db.prepare('SELECT author_id AS author FROM report_filter_presets WHERE workspace_id = ? AND id = ?');
  const deleteFilterPreset = db.prepare('DELETE FROM report_filter_presets WHERE workspace_id = ? AND id = ?');
  const list = db.prepare("SELECT id, name, visibility, config, revision, author_id AS author FROM workspace_reports WHERE workspace_id = ? AND (author_id = ? OR visibility = 'workspace') ORDER BY name COLLATE NOCASE, id");
  const find = db.prepare('SELECT id, name, visibility, config, revision, author_id AS author FROM workspace_reports WHERE workspace_id = ? AND id = ?');
  const duplicate = db.prepare('SELECT id FROM workspace_reports WHERE workspace_id = ? AND author_id = ? AND name = ? AND id <> ?');
  const insert = db.prepare('INSERT INTO workspace_reports (workspace_id, author_id, name, visibility, config) VALUES (?, ?, ?, ?, ?) RETURNING id');
  const update = db.prepare('UPDATE workspace_reports SET name = ?, visibility = ?, config = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ?');
  const remove = db.prepare('DELETE FROM workspace_reports WHERE workspace_id = ? AND id = ?');
  const cohort = `WITH first_message AS MATERIALIZED (
    SELECT c.id, (SELECT MIN(m.created_at) FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'customer') AS startedAt
    FROM conversations c WHERE c.workspace_id = ? AND c.id BETWEEN ? AND ?
  ), cohort AS MATERIALIZED (SELECT id, startedAt FROM first_message WHERE startedAt >= ? AND startedAt < ?)`;
  const lookup = db.prepare(cohort + ` SELECT c.id, q.startedAt, c.subject, c.status, c.channel, c.team_id AS team, c.assignee_id AS assignee,
    p.name AS contact, COALESCE(json_extract(p.profile_data, '$.tags'), '[]') AS tags,
    (SELECT json_group_array(DISTINCT json_object('id', t.id, 'name', t.name))
      FROM effective_conversation_tags ct JOIN contact_tags t ON t.workspace_id = ct.workspace_id AND t.id = ct.tag_id
      WHERE ct.workspace_id = c.workspace_id AND ct.conversation_id = c.id) AS conversationTags
    FROM cohort q JOIN conversations c ON c.id = q.id JOIN contacts p ON p.id = c.contact_id
    ORDER BY q.startedAt DESC, c.id DESC LIMIT 25001`);
  const messages = db.prepare(cohort + ` SELECT q.id, m.sender, m.author_id AS author, m.created_at AS createdAt,
    a.message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id) AS captured,
    a.team_id AS capturedTeam
    FROM cohort q JOIN messages m ON m.conversation_id = q.id
    LEFT JOIN conversation_activity_attribution a ON a.message_id = m.id WHERE m.created_at < ?
    AND NOT EXISTS (SELECT 1 FROM sequence_deliveries d WHERE d.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.message_id = m.id)
    AND NOT EXISTS (SELECT 1 FROM email_items e WHERE e.message_id = m.id AND e.state IN ('queued', 'sending', 'failed')
      AND NOT EXISTS (SELECT 1 FROM messenger_email_fallbacks f WHERE f.message_id = e.message_id)) ORDER BY q.id, m.created_at, m.id`);
  const transitions = db.prepare(cohort + ` SELECT q.id, t.actor_id AS author, t.status, t.occurred_at AS occurredAt
    FROM cohort q JOIN conversation_status_history t ON t.conversation_id = q.id WHERE t.occurred_at < ? ORDER BY q.id, t.occurred_at, t.id`);
  const ownershipEvents = db.prepare(cohort + ` SELECT q.id, e.team_id AS team, e.assignee_id AS assignee, e.occurred_at AS occurredAt
    FROM cohort q JOIN conversation_ownership_events e ON e.conversation_id = q.id WHERE e.occurred_at < ?
    ORDER BY q.id, e.occurred_at, e.id`);
  const ratings = db.prepare(cohort + ` SELECT q.id, r.score, r.rated_at AS ratedAt
    FROM cohort q JOIN conversation_ratings r ON r.conversation_id = q.id WHERE r.rated_at < ?`);

  const visible = (row, workspace, user) => ({
    id: row.id, name: row.name, visibility: row.visibility, config: JSON.parse(row.config), revision: row.revision,
    canEdit: row.author === user || (workspace.role === 'owner' && row.visibility === 'workspace'),
  });

  async function catalog(workspace, user) {
    return { reports: (await list.all(workspace.id, user)).map(row => visible(row, workspace, user)),
      members: await accounts.members(workspace.id), teams: await teams.all(workspace.id), tags: (await tags.all(workspace.id)).map(row => row.name),
      conversationTags: await conversationTags.catalog(workspace.id),
      customMetrics: Object.fromEntries(await customFor(workspace.id)) };
  }

  async function saveMetric(workspace, input) {
    const label = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!label || label.length > 80) fail(400, 'Enter a name of up to 80 characters.');
    const { numerator, denominator } = input;
    const countMetric = key => Object.hasOwn(metrics, key) && metrics[key].unit === 'count';
    if (!countMetric(numerator) || !countMetric(denominator)) fail(400, 'Choose two count metrics.');
    const row = await addMetric.get(workspace.id, label, numerator, denominator);
    if (!row) fail(409, 'A custom metric already uses this name.');
    return { key: 'rate:' + row.id, label, numerator, denominator, unit: 'percent' };
  }

  async function listFilters(workspace, user) {
    return (await filterPresets.all(workspace.id)).map(row => ({ id: row.id, name: row.name, filters: JSON.parse(row.filters),
      canDelete: row.author === user || workspace.role === 'owner' }));
  }

  async function saveFilter(workspace, user, input) {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > 80) fail(400, 'Enter a filter name of up to 80 characters.');
    if (!input.filters || typeof input.filters !== 'object') fail(400, 'Choose report filters.');
    const filters = reportFilters(input.filters, await accounts.members(workspace.id), await teams.all(workspace.id), await conversationTags.catalog(workspace.id));
    if (!Object.values(filters).some(Boolean)) fail(400, 'Add a filter first.');
    const result = await addFilterPreset.get(workspace.id, user, name, JSON.stringify(filters));
    if (!result) fail(409, 'A report filter already uses this name.');
    return { ...result, name, filters, canDelete: true };
  }

  async function deleteFilter(workspace, user, id) {
    return transaction(async () => {
      const item = await findFilterPreset.get(workspace.id, id);
      if (!item) fail(404, 'Saved report filter not found.');
      if (item.author !== user && workspace.role !== 'owner') fail(403, 'Only the creator or an owner can remove this filter.');
      await deleteFilterPreset.run(workspace.id, id);
      return { deleted: id };
    });
  }

  async function editable(workspace, user, id, revision) {
    const row = await find.get(workspace.id, id);
    if (!row || (row.visibility === 'private' && row.author !== user)) fail(404, 'Report not found.');
    if (!visible(row, workspace, user).canEdit) fail(403, 'Only the report creator or a workspace owner can change this report.');
    if (row.revision !== revision) fail(412, 'This report changed. Reopen it to load the latest version.');
    return row;
  }

  async function save(workspace, user, id, input) {
    const config = configFor(input.config, await accounts.members(workspace.id), await teams.all(workspace.id), await customFor(workspace.id), await conversationTags.catalog(workspace.id));
    const name = typeof input.name === 'string' && input.name.trim();
    if (!name || name.length > 80) fail(400, 'Enter a report name of up to 80 characters.');
    if (!['private', 'workspace'].includes(input.visibility)) fail(400, 'Choose who can see this report.');
    return transaction(async () => {
      const current = id ? (await editable(workspace, user, id, input.revision)) : null;
      if (current && current.author !== user && input.visibility === 'private') fail(403, 'Only the report creator can make a report private.');
      if ((await duplicate.get(workspace.id, current?.author ?? user, name, id ?? 0))) fail(409, 'You already have a report with this name.');
      if (id) await update.run(name, input.visibility, JSON.stringify(config), workspace.id, id);
      else id = (await insert.get(workspace.id, user, name, input.visibility, JSON.stringify(config))).id;
      return visible(await find.get(workspace.id, id), workspace, user);
    });
  }

  async function deleteReport(workspace, user, id, revision) {
    return transaction(async () => {
      await editable(workspace, user, id, revision);
      await remove.run(workspace.id, id);
      return { deleted: id };
    });
  }

  async function loadCohort(workspace, config, start, finish, asOf, includeSla, includeAssignment = false, { id, retained = false } = {}) {
    const args = [workspace.id, id ?? 1, id ?? Number.MAX_SAFE_INTEGER, new Date(start).toISOString(), new Date(finish).toISOString()];
    const selected = await lookup.all(...args);
    const deleted = retained ? await retention.cohort(workspace.id, args[3], args[4], asOf) : [];
    if (selected.length + deleted.length > 25000) fail(422, 'This report has more than 25,000 conversations. Select a shorter date range.');
    const baseFilters = includeAssignment ? { ...config, team: '', teammate: '' } : config;
    const entries = subset(selected.map(row => ({ ...row, tags: JSON.parse(row.tags), conversationTags: JSON.parse(row.conversationTags) })), baseFilters);
    const byId = new Map(entries.map(row => [row.id, { ...row, replies: [], followups: [], notes: [], reopens: [], stateBefore: 'open' }]));
    if (includeSla) for (const record of byId.values()) record.sla = await sla.performance(workspace.id, record.id, asOf);

    const readArgs = [...args, new Date(asOf).toISOString()];
    const perConversation = Map.groupBy(await messages.all(...readArgs), row => row.id);
    for (const [id, row] of byId) addMessages(row, perConversation.get(id) || []);
    const statusChanges = await transitions.all(...readArgs);
    for (const { id, status, author, occurredAt } of statusChanges) {
      const record = byId.get(id);
      if (!record) continue;
      if (status === 'resolved' && !record.closure) record.closure = point((Date.parse(occurredAt) - Date.parse(record.startedAt)) / 1000, author, occurredAt);
      if (status !== 'resolved' && record.stateBefore === 'resolved') record.reopens.push(point(1, author ?? record.assignee, occurredAt));
      record.stateBefore = status;
    }
    for (const { id, score, ratedAt } of (await ratings.all(...readArgs))) {
      const record = byId.get(id);
      if (record) record.rating = point(score, record.assignee, ratedAt);
    }
    if (includeAssignment) await ownership.attach(workspace.id, byId, await ownershipEvents.all(...readArgs), perConversation, statusChanges, asOf);

    return [...byId.values(), ...subset(deleted, baseFilters)].sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id - a.id);
  }

  async function captureDeletion(workspace, id) {
    const asOf = Date.now() + 1;
    const [row] = await loadCohort({ id: workspace }, {}, Date.parse('1000-01-01'), asOf, asOf, true, true, { id });
    return retention.capture(workspace, row);
  }

  async function analyze(workspace, payload, format) {
    const members = await accounts.members(workspace.id);
    const names = new Map(members.map(({ id, name }) => [id, name]));
    const workspaceTeams = await teams.all(workspace.id);
    const teamNames = new Map(workspaceTeams.map(({ id, name }) => [id, name]));
    const custom = await customFor(workspace.id);
    const config = configFor(payload, members, workspaceTeams, custom, await conversationTags.catalog(workspace.id));
    const now = Date.now();
    const [start, finish] = dateRange(config, now);
    const asOf = Math.min(now + 1, finish);
    const slaMetrics = new Set(['slaMet', 'slaBreaches']);
    const includeSla = config.charts.some(({ metric, breakdown }) => breakdown === 'slaPolicy' ||
      slaMetrics.has(metric) || slaMetrics.has(custom.get(metric)?.numerator) || slaMetrics.has(custom.get(metric)?.denominator));
    const includeAssignment = format !== 'csv' && config.charts.some(({ metric }) =>
      isAssignmentMetric(metric) || isAssignmentMetric(custom.get(metric)?.numerator) || isAssignmentMetric(custom.get(metric)?.denominator));
    const entries = await loadCohort(workspace, config, start, finish, asOf, includeSla, includeAssignment, { retained: true });
    const publicRow = row => ({
      id: row.deleted ? null : row.id, subject: row.deleted ? 'Deleted conversation' : row.subject,
      contact: row.deleted ? null : row.contact, startedAt: row.startedAt, status: row.status,
      assignee: names.get(row.assignee) || null, firstReply: row.firstResponse?.value ?? null,
      resolveTime: row.closure?.value ?? null, rating: row.rating?.value ?? null,
    });

    if (format === 'csv') {
      const header = ['Conversation ID', 'Subject', 'Contact', 'Started (UTC)', 'Status', 'Assignee', 'First reply (seconds)', 'Time to close (seconds)', 'Rating'];
      const rows = entries.map(row => Object.values(publicRow(row)));
      return { csv: csvRows(header, rows) };
    }

    const context = { members: names, teams: teamNames, target: config.target, asOf, customMetrics: custom, filters: config };
    const measured = config.charts.map(chart => measure(entries, chart, context));
    const previous = config.compare && payload.drill === undefined
      ? (await loadCohort(workspace, config, start - (finish - start), start, Math.min(start, asOf), includeSla, includeAssignment, { retained: true })) : null;
    const totalRecords = includeAssignment && (config.team || config.teammate)
      ? new Set(measured.flatMap(result => [...result.overall.ids])).size : entries.length;
    const data = { from: dateString(start), to: dateString(finish - day), total: totalRecords,
      charts: measured.map(({ series, total }, index) => {
        const chart = config.charts[index];
        const prior = previous ? measure(previous, { ...chart, breakdown: 'none' }, { ...context, asOf: start }).total.value : undefined;
        return { series, total, prior, ...(isAssignmentMetric(chart.metric) && { definition: assignmentDefinitions[chart.metric] }) };
      }) };
    if (payload.drill !== undefined) {
      const { chart, key, page = 1 } = payload.drill || {};
      if (!Number.isSafeInteger(chart) || !measured[chart] || !(key === null || typeof key === 'string') ||
          !Number.isSafeInteger(page) || page < 1) fail(400, 'Choose a point to inspect.');
      const result = key === null ? measured[chart].overall : measured[chart].groups.get(key);
      const ids = result?.ids ?? new Set();
      const selectedPage = Math.min(page, Math.max(1, Math.ceil(ids.size / 50)));
      const offset = (selectedPage - 1) * 50;
      const selectedChart = config.charts[chart];
      const rows = entries.filter(row => ids.has(row.id)).slice(offset, offset + 50).map(row => {
        const value = publicRow(row);
        if (row.deleted) return { ...value, deleted: true };
        if (isAssignmentMetric(selectedChart.metric)) return { ...value, ownership: row.ownership.map(interval => ({
          startsAt: new Date(interval.start).toISOString(), endsAt: new Date(interval.end).toISOString(), handling: interval.handling,
          team: interval.team === null ? 'No team' : teamNames.get(interval.team) ?? 'Former team',
          assignee: interval.assignee === null ? 'Unassigned' : names.get(interval.assignee) ?? 'Former teammate',
          activity: [...interval.actors].map(([author, counts]) => ({ name: names.get(author) ?? 'Former teammate', ...counts })),
        })) };
        if (!slaMetrics.has(selectedChart.metric)) return value;
        const targets = row.sla?.performance.filter(target =>
          (selectedChart.metric !== 'slaBreaches' || target.state === 'breached') &&
          (!key || selectedChart.breakdown !== 'slaTarget' || key === target.kind)) ?? [];
        return { ...value, sla: { policy: row.sla?.name, targets } };
      });
      data.drill = { rows,
        total: ids.size, page: selectedPage, pageSize: 50 };
    }
    return data;
  }

  async function datasetConversations(workspace, start, finish, filters) {
    const members = await accounts.members(workspace.id);
    const workspaceTeams = await teams.all(workspace.id);
    const config = reportFilters(filters, members, workspaceTeams, await conversationTags.catalog(workspace.id));
    const names = new Map(members.map(({ id, name }) => [id, name]));
    const teamNames = new Map(workspaceTeams.map(({ id, name }) => [id, name]));
    return (await loadCohort(workspace, config, start, finish, Math.min(Date.now() + 1, finish), false)).map(row => ({
      id: row.id, subject: row.subject, contact: row.contact, startedAt: row.startedAt, status: statusLabels[row.status],
      channel: row.channel === 'chat' ? 'Messenger' : 'Email', team: teamNames.get(row.team), assignee: names.get(row.assignee),
      firstReply: row.firstResponse?.value, resolveTime: row.closure?.value, rating: row.rating?.value,
    }));
  }

  async function visibleSettings(workspace, user, id) {
    if (!Number.isSafeInteger(id) || id < 1) return null;
    const row = await find.get(workspace.id, id);
    return row && (row.author === user || row.visibility === 'workspace') ? visible(row, workspace, user) : null;
  }

  async function snapshot(workspace, input) {
    const data = await analyze(workspace, { ...input, drill: undefined });
    const custom = await customFor(workspace.id);
    return { ...data, charts: data.charts.map((result, index) => {
      const { metric, breakdown } = input.charts[index];
      const { label, unit } = metrics[metric] ?? custom.get(metric);
      return { ...result, label, unit, breakdown: dimensions[breakdown] };
    }) };
  }

  return { catalog, save, deleteReport, analyze, saveMetric, listFilters, saveFilter, deleteFilter, datasetConversations, captureDeletion,
    visibleSettings, snapshot };
}
