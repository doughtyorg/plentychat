import { workingTimeBetween } from './office-hours.mjs';

const aggregations = ['min', 'max', 'average', 'median'];
const settingsDefaults = { responseAggregation: 'median', idleSeconds: 1800, includeAutomatedTime: false };
const lookback = 8 * 60 * 60 * 1000;

function duration(values, aggregation) {
  if (!values?.length) return null;
  const ordered = values.toSorted((a, b) => a - b);
  if (aggregation === 'min') return ordered[0];
  if (aggregation === 'max') return ordered.at(-1);
  if (aggregation === 'average') return ordered.reduce((total, value) => total + value, 0) / ordered.length;
  return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2;
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {ReturnType<typeof import('./office-hours.mjs').openOfficeHours>} officeHours
 */
export function openDashboardMetrics(db, officeHours) {
  const stored = db.prepare(`SELECT response_aggregation AS responseAggregation, idle_seconds AS idleSeconds,
    include_automated_time AS includeAutomatedTime FROM inbox_dashboard_settings WHERE workspace_id = ?`);
  const persist = db.prepare(`INSERT INTO inbox_dashboard_settings
    (workspace_id, response_aggregation, idle_seconds, include_automated_time) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET response_aggregation = excluded.response_aggregation,
      idle_seconds = excluded.idle_seconds, include_automated_time = excluded.include_automated_time`);
  const idle = db.prepare(`
    SELECT c.team_id AS teamId, c.assignee_id AS userId, COUNT(*) AS count FROM conversations c
    WHERE c.workspace_id = ? AND c.status = 'open'
      AND EXISTS (SELECT 1 FROM messages reply WHERE reply.conversation_id = c.id AND reply.sender = 'agent'
        AND reply.author_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = reply.id))
      AND NOT EXISTS (SELECT 1 FROM messages recent WHERE recent.conversation_id = c.id
        AND recent.sender IN ('customer', 'agent') AND recent.created_at > ?
        AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = recent.id))
    GROUP BY c.team_id, c.assignee_id`);
  const replies = db.prepare(`
    SELECT c.team_id AS teamId, reply.author_id AS userId, first.created_at AS customerAt, reply.created_at AS replyAt,
      (SELECT a.created_at FROM messages a WHERE a.conversation_id = c.id AND a.sender = 'agent' AND a.author_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = a.id)
        AND (a.created_at, a.id) > (first.created_at, first.id) AND (a.created_at, a.id) < (reply.created_at, reply.id)
        ORDER BY a.created_at DESC, a.id DESC LIMIT 1) AS automatedAt
    FROM conversations c
    JOIN messages first ON first.id = (
      SELECT id FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'customer'
        AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id)
      ORDER BY m.created_at, m.id LIMIT 1)
    JOIN messages reply ON reply.id = (
      SELECT id FROM messages m WHERE m.conversation_id = c.id AND (m.created_at, m.id) > (first.created_at, first.id)
        AND m.sender = 'agent' AND m.author_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id)
      ORDER BY m.created_at, m.id LIMIT 1)
    WHERE c.workspace_id = ? AND c.updated_at >= ? AND reply.created_at >= ? AND reply.created_at <= ?`);

  async function settings(workspace) {
    const row = await stored.get(workspace);
    return row ? { ...row, includeAutomatedTime: Boolean(row.includeAutomatedTime) } : settingsDefaults;
  }

  async function save(workspace, input) {
    const { responseAggregation, idleSeconds, includeAutomatedTime } = input ?? {};
    if (!aggregations.includes(responseAggregation) || !Number.isSafeInteger(idleSeconds) || idleSeconds < 1 ||
      idleSeconds > 86_400 || typeof includeAutomatedTime !== 'boolean') {
      throw Object.assign(new Error('Choose a response aggregation and an idle threshold from 1 to 86400 seconds.'), { status: 400 });
    }
    await persist.run(workspace, responseAggregation, idleSeconds, Number(includeAutomatedTime));
    return settings(workspace);
  }

  async function read(workspace, now = Date.now()) {
    const definition = await settings(workspace);
    const iso = new Date(now).toISOString();
    const earliest = new Date(now - lookback).toISOString();
    const cutoff = new Date(now - definition.idleSeconds * 1000).toISOString();
    const schedule = await officeHours.effective(workspace, 0);
    const teamTimes = new Map(), teammateTimes = new Map();
    const teamIdle = new Map(), teammateIdle = new Map();

    function addValue(map, id, value) {
      if (id === null) return;
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(value);
    }

    for (const row of (await replies.all(workspace, earliest, earliest, iso))) {
      const startedAt = definition.includeAutomatedTime ? row.customerAt : row.automatedAt ?? row.customerAt;
      const seconds = workingTimeBetween(schedule, Date.parse(startedAt), Date.parse(row.replyAt)) / 1000;
      addValue(teamTimes, row.teamId, seconds);
      addValue(teammateTimes, row.userId, seconds);
    }
    for (const row of (await idle.all(workspace, cutoff))) {
      if (row.teamId !== null) teamIdle.set(row.teamId, (teamIdle.get(row.teamId) ?? 0) + row.count);
      if (row.userId !== null) teammateIdle.set(row.userId, (teammateIdle.get(row.userId) ?? 0) + row.count);
    }
    const summarize = (times, idleCounts, id) => ({
      firstResponseSeconds: duration(times.get(id), definition.responseAggregation), idle: idleCounts.get(id) ?? 0,
    });
    return {
      settings: definition,
      team: id => summarize(teamTimes, teamIdle, id), teammate: id => summarize(teammateTimes, teammateIdle, id),
    };
  }
  return { read, save };
}
