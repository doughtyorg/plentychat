import { openDashboardMetrics } from './inbox-dashboard-metrics.mjs';
import { filterInOrder } from './in-order.mjs';

const algorithms = ['manual', 'round_robin', 'balanced'];
const ticketModes = ['excluded', 'shared', 'separate'];
const defaultSettings = { chatTeamId: null, emailTeamId: null, chatWrapSeconds: 0, emailWrapSeconds: 0, idleAfterMinutes: 0, ticketMode: 'excluded' };
const defaultAgent = { manualAvailability: 'active', capacity: null, ticketCapacity: null, skills: [], reason: '', lastActivityAt: null };

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function skillName(value) {
  if (typeof value !== 'string' || value.length > 80) fail('Enter a skill of up to 80 characters.');
  return value.normalize('NFKC').trim();
}

const skillKey = value => value.toLowerCase();

function wholeNumber(value, max, message) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) fail(message);
  return value;
}

function capacity(value) {
  return value === null ? null : wholeNumber(value, 10000, 'Enter a capacity from 0 to 10000 or leave it unlimited.');
}

function availability(value) {
  if (!['active', 'away'].includes(value)) fail('Choose Active or Away.');
  return value;
}

function awayReason(status, input) {
  if (typeof input !== 'string' || input.length > 120) fail('Enter an Away reason of up to 120 characters.');
  return status === 'away' ? input.trim() : '';
}

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>} inboxTeams
 * @param {ReturnType<typeof import('./office-hours.mjs').openOfficeHours>} officeHours
 * @param {ReturnType<typeof import('./workforce.mjs').openWorkforce>['recordStatus']} recordStatus
 * @param {ReturnType<typeof import('./report-assignment.mjs').openAssignmentTimeline>['record']} recordOwnership
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openInboxRouting(db, transaction, accounts, inboxTeams, officeHours, recordStatus, recordOwnership, audit) {
  const dashboardMetrics = openDashboardMetrics(db, officeHours);
  const defaults = db.prepare(`SELECT chat_team_id AS chatTeamId, email_team_id AS emailTeamId,
    chat_wrap_seconds AS chatWrapSeconds, email_wrap_seconds AS emailWrapSeconds, idle_after_minutes AS idleAfterMinutes,
    ticket_mode AS ticketMode
    FROM inbox_routing_settings WHERE workspace_id = ?`);
  const saveDefaults = db.prepare(`INSERT INTO inbox_routing_settings
    (workspace_id, chat_team_id, email_team_id, chat_wrap_seconds, email_wrap_seconds, idle_after_minutes, idle_started_at, ticket_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id) DO UPDATE SET chat_team_id = excluded.chat_team_id, email_team_id = excluded.email_team_id,
      chat_wrap_seconds = excluded.chat_wrap_seconds, email_wrap_seconds = excluded.email_wrap_seconds,
      idle_after_minutes = excluded.idle_after_minutes, ticket_mode = excluded.ticket_mode,
      idle_started_at = CASE WHEN excluded.idle_after_minutes > 0
        THEN COALESCE(inbox_routing_settings.idle_started_at, excluded.idle_started_at) END`);
  const policies = db.prepare(`SELECT team_id AS teamId, algorithm, reassign_away AS reassignAway, required_skill AS requiredSkill,
    show_queue_position AS showQueuePosition
    FROM inbox_routing_policies WHERE workspace_id = ? ORDER BY team_id`);
  const policyFor = db.prepare(`SELECT p.algorithm, p.reassign_away AS reassignAway, p.required_skill AS requiredSkill,
    p.cursor_user_id AS cursor, p.show_queue_position AS showQueuePosition, t.name FROM inbox_routing_policies p
    JOIN inbox_teams t ON t.id = p.team_id WHERE p.workspace_id = ? AND p.team_id = ?`);
  const savePolicy = db.prepare(`INSERT INTO inbox_routing_policies
    (workspace_id, team_id, algorithm, reassign_away, required_skill, show_queue_position)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, team_id) DO UPDATE SET algorithm = excluded.algorithm,
      reassign_away = excluded.reassign_away, required_skill = excluded.required_skill,
      show_queue_position = excluded.show_queue_position`);
  const setCursor = db.prepare('UPDATE inbox_routing_policies SET cursor_user_id = ? WHERE workspace_id = ? AND team_id = ?');
  const agents = db.prepare(`SELECT user_id AS id, availability AS manualAvailability, capacity, ticket_capacity AS ticketCapacity, skills,
    away_reason AS reason, last_activity_at AS lastActivityAt FROM inbox_agent_routing
    WHERE workspace_id = ? ORDER BY user_id`);
  const canTakeWork = `COALESCE(a.availability, 'active') = 'active' AND (
    COALESCE(s.idle_after_minutes, 0) = 0 OR
    MAX(COALESCE(a.last_activity_at, 0), s.idle_started_at) > UNIXEPOCH($now) - s.idle_after_minutes * 60
  )`;
  const statusSelect = `SELECT m.user_id AS userId, COALESCE(a.availability, 'active') AS manualAvailability,
    CASE WHEN ${canTakeWork} THEN 'active' ELSE 'away' END AS availability,
    CASE WHEN a.availability = 'away' THEN a.away_reason WHEN NOT (${canTakeWork}) THEN 'Inactive' ELSE '' END AS reason,
    a.last_activity_at AS lastActivityAt
    FROM active_memberships m LEFT JOIN inbox_agent_routing a ON a.workspace_id = m.workspace_id AND a.user_id = m.user_id
      LEFT JOIN inbox_routing_settings s ON s.workspace_id = m.workspace_id WHERE m.workspace_id = $workspace`;
  const memberStatus = db.prepare(statusSelect);
  const oneStatus = db.prepare(statusSelect + ' AND m.user_id = $user');
  const existingAgent = db.prepare(`SELECT availability, capacity, ticket_capacity AS ticketCapacity, skills, away_reason AS reason
    FROM inbox_agent_routing WHERE workspace_id = ? AND user_id = ?`);
  const saveAgent = db.prepare(`INSERT INTO inbox_agent_routing (workspace_id, user_id, availability, capacity, skills, away_reason, ticket_capacity)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, user_id) DO UPDATE SET
      availability = excluded.availability, capacity = excluded.capacity, skills = excluded.skills, away_reason = excluded.away_reason,
      ticket_capacity = excluded.ticket_capacity,
      last_activity_at = CASE WHEN inbox_agent_routing.availability <> excluded.availability AND excluded.availability = 'active'
        THEN UNIXEPOCH() ELSE inbox_agent_routing.last_activity_at END`);
  const saveAvailability = db.prepare(`INSERT INTO inbox_agent_routing (workspace_id, user_id, availability, away_reason, last_activity_at)
    VALUES (?, ?, ?, ?, UNIXEPOCH()) ON CONFLICT (workspace_id, user_id) DO UPDATE SET
      availability = excluded.availability, away_reason = excluded.away_reason, last_activity_at = excluded.last_activity_at`);
  const updateActivity = db.prepare(`INSERT INTO inbox_agent_routing (workspace_id, user_id, last_activity_at) VALUES (?, ?, ?)
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET last_activity_at = excluded.last_activity_at
    WHERE inbox_agent_routing.last_activity_at IS NULL OR excluded.last_activity_at >= inbox_agent_routing.last_activity_at + 20`);
  const limits = db.prepare(`SELECT team_id AS teamId, user_id AS userId, capacity FROM inbox_agent_team_limits
    WHERE workspace_id = ? ORDER BY team_id, user_id`);
  const saveLimit = db.prepare(`INSERT INTO inbox_agent_team_limits (workspace_id, team_id, user_id, capacity)
    VALUES (?, ?, ?, ?) ON CONFLICT (workspace_id, team_id, user_id) DO UPDATE SET capacity = excluded.capacity`);
  const currentLimit = db.prepare('SELECT capacity FROM inbox_agent_team_limits WHERE workspace_id = ? AND team_id = ? AND user_id = ?');
  const clearLimit = db.prepare('DELETE FROM inbox_agent_team_limits WHERE workspace_id = ? AND team_id = ? AND user_id = ?');
  const candidateList = db.prepare(`
    SELECT u.id, u.name, a.capacity, a.skills, l.capacity AS teamCapacity, s.ticket_mode AS ticketMode,
      a.ticket_capacity AS ticketCapacity,
      CASE WHEN s.ticket_mode <> 'excluded' THEN (SELECT COUNT(*) FROM unfinished_tickets t WHERE t.workspace_id = m.workspace_id
        AND t.assignee_id = u.id) ELSE 0 END AS ticketWorkload,
      CASE WHEN s.ticket_mode = 'shared' THEN (SELECT COUNT(*) FROM unfinished_tickets t WHERE t.workspace_id = m.workspace_id
        AND t.assignee_id = u.id AND t.team_id = m.team_id) ELSE 0 END AS teamTicketWorkload,
      (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = m.workspace_id
        AND c.assignee_id = u.id AND c.status <> 'resolved')
        + (SELECT COUNT(*) FROM inbox_channel_wrapup w WHERE w.workspace_id = m.workspace_id
          AND w.user_id = u.id AND w.until_at > $now) AS workload,
      (SELECT COUNT(*) FROM conversations c WHERE c.workspace_id = m.workspace_id
        AND c.assignee_id = u.id AND c.status <> 'resolved' AND c.team_id = m.team_id)
        + (SELECT COUNT(*) FROM inbox_channel_wrapup w WHERE w.workspace_id = m.workspace_id
          AND w.user_id = u.id AND w.team_id = m.team_id AND w.until_at > $now) AS teamWorkload
    FROM inbox_team_members m JOIN users u ON u.id = m.user_id
    LEFT JOIN inbox_agent_routing a ON a.workspace_id = m.workspace_id AND a.user_id = m.user_id
    LEFT JOIN inbox_routing_settings s ON s.workspace_id = m.workspace_id
    LEFT JOIN inbox_agent_team_limits l ON l.workspace_id = m.workspace_id AND l.team_id = m.team_id AND l.user_id = m.user_id
    WHERE m.workspace_id = $workspace AND m.team_id = $team
      AND ${canTakeWork}
    ORDER BY u.id`);
  const workloadTotals = db.prepare(`SELECT assignee_id AS userId, team_id AS teamId, COUNT(*) AS count
    FROM conversations WHERE workspace_id = ? AND status <> 'resolved' AND assignee_id IS NOT NULL
    GROUP BY assignee_id, team_id`);
  const ticketTotals = db.prepare(`SELECT assignee_id AS userId, team_id AS teamId, COUNT(*) AS count
    FROM unfinished_tickets WHERE workspace_id = ? AND assignee_id IS NOT NULL GROUP BY assignee_id, team_id`);
  const wrapTotals = db.prepare(`SELECT user_id AS userId, team_id AS teamId, COUNT(*) AS reserved
    FROM inbox_channel_wrapup WHERE workspace_id = ? AND until_at > ?
    GROUP BY user_id, team_id`);
  const find = db.prepare(`SELECT status, assignee_id AS assignee, team_id AS teamId, channel FROM conversations
    WHERE workspace_id = ? AND id = ?`);
  const customerMessages = db.prepare(`SELECT id FROM messages WHERE conversation_id = ? AND sender = 'customer'
    ORDER BY id LIMIT 2`);
  const setTeam = db.prepare('UPDATE conversations SET team_id = ? WHERE workspace_id = ? AND id = ?');
  const assign = db.prepare('UPDATE conversations SET assignee_id = ? WHERE workspace_id = ? AND id = ?');
  const addDecision = db.prepare(`INSERT INTO inbox_routing_decisions
    (workspace_id, conversation_id, assignee_name, reason, occurred_at) VALUES (?, ?, ?, ?, ?)`);
  const beginWrap = db.prepare(`INSERT INTO inbox_channel_wrapup (workspace_id, user_id, team_id, channel, until_at)
    VALUES (?, ?, ?, ?, ?)`);
  const pruneWrap = db.prepare('DELETE FROM inbox_channel_wrapup WHERE until_at <= ?');
  const expiredWrap = db.prepare('SELECT 1 FROM inbox_channel_wrapup WHERE until_at <= ? LIMIT 1');
  const enqueue = db.prepare('INSERT INTO inbox_routing_queue (conversation_id, enqueued_at) VALUES (?, ?) ON CONFLICT DO NOTHING');
  const clearQueue = db.prepare('DELETE FROM inbox_routing_queue WHERE conversation_id = ?');
  const queueSources = db.prepare(`SELECT DISTINCT c.workspace_id AS workspace, c.team_id AS team
    FROM inbox_routing_queue q JOIN conversations c ON c.id = q.conversation_id
    JOIN inbox_routing_policies p ON p.workspace_id = c.workspace_id AND p.team_id = c.team_id
    WHERE c.status = 'open' AND c.assignee_id IS NULL AND p.algorithm <> 'manual'`);
  const nextInQueue = db.prepare(`SELECT c.id FROM inbox_routing_queue q JOIN conversations c ON c.id = q.conversation_id
    WHERE c.workspace_id = ? AND c.team_id = ? AND c.status = 'open' AND c.assignee_id IS NULL
    ORDER BY q.enqueued_at, q.conversation_id LIMIT 1`);
  const position = db.prepare(`SELECT 1 + (SELECT COUNT(*) FROM inbox_routing_queue older
      JOIN conversations pending ON pending.id = older.conversation_id AND pending.workspace_id = c.workspace_id
      WHERE pending.team_id = c.team_id AND pending.status = 'open' AND pending.assignee_id IS NULL
        AND (older.enqueued_at, older.conversation_id) < (q.enqueued_at, q.conversation_id)) AS number
    FROM inbox_routing_queue q JOIN conversations c ON c.id = q.conversation_id
    JOIN inbox_routing_policies p ON p.workspace_id = c.workspace_id AND p.team_id = c.team_id
    WHERE c.workspace_id = ? AND c.id = ? AND c.channel = 'chat' AND c.status = 'open' AND c.assignee_id IS NULL
      AND p.algorithm = 'balanced' AND p.show_queue_position = 1`);
  const workByTeam = db.prepare(`SELECT c.team_id AS teamId, COUNT(*) FILTER (WHERE c.status = 'open') AS open,
      COUNT(*) FILTER (WHERE c.status = 'open' AND c.assignee_id IS NULL) AS unassigned,
      COUNT(*) FILTER (WHERE c.status = 'waiting' AND c.snoozed_until IS NOT NULL) AS snoozed,
      COUNT(*) FILTER (WHERE c.status = 'waiting' AND c.snoozed_until IS NULL) AS waiting,
      COUNT(*) FILTER (WHERE c.status = 'open' AND EXISTS (
        SELECT 1 FROM messages customer WHERE customer.conversation_id = c.id AND customer.sender = 'customer'
          AND NOT EXISTS (SELECT 1 FROM historical_messages h JOIN intercom_import_records source
          ON source.workspace_id = c.workspace_id AND source.entity_type = 'message' AND source.local_id = CAST(customer.id AS TEXT)
          WHERE h.message_id = customer.id)
          AND (customer.created_at, customer.id) > (
            SELECT COALESCE(last.created_at, ''), COALESCE(last.id, 0)
            FROM (SELECT 1) LEFT JOIN messages last ON last.id = (
              SELECT agent.id FROM messages agent WHERE agent.conversation_id = c.id
                AND agent.sender = 'agent' AND agent.author_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM historical_messages h JOIN intercom_import_records source
          ON source.workspace_id = c.workspace_id AND source.entity_type = 'message' AND source.local_id = CAST(agent.id AS TEXT)
          WHERE h.message_id = agent.id)
              ORDER BY agent.created_at DESC, agent.id DESC LIMIT 1
            )
          )
      )) AS awaitingReply
    FROM conversations c WHERE c.workspace_id = ? AND c.team_id IS NOT NULL AND c.status <> 'resolved'
    GROUP BY c.team_id`);

  async function dashboard(workspace, user) {
    const { agents, limits, policies, workload, wrapUp, ticketWorkload, defaults: { ticketMode } } = await configuration(workspace, user, true);
    const metrics = await dashboardMetrics.read(workspace);
    const stats = new Map((await workByTeam.all(workspace)).map(row => [row.teamId, row]));
    const slots = (userId, teamId) => {
      const byAssignee = row => row.userId === userId && (teamId === undefined || row.teamId === teamId);
      return {
        assigned: workload.filter(byAssignee).reduce((total, row) => total + row.count, 0)
          + (ticketMode === 'shared' ? ticketWorkload.filter(byAssignee).reduce((total, row) => total + row.count, 0) : 0),
        ticketAssigned: ticketWorkload.filter(byAssignee).reduce((total, row) => total + row.count, 0),
        reserved: wrapUp.filter(byAssignee).reduce((total, row) => total + row.reserved, 0),
      };
    };
    const teammates = agents.map(({ id, name, availability, capacity, ticketCapacity, reason, lastActivityAt }) => {
      const { assigned, reserved, ticketAssigned } = slots(id);
      return { id, name, availability, capacity, ticketCapacity, reason, lastActivityAt, assigned, reserved, ticketAssigned,
        atCapacity: capacity !== null && assigned + reserved >= capacity, ...metrics.teammate(id) };
    });
    const teams = (await inboxTeams.list(workspace)).map(({ id, name, members }) => {
      const algorithm = policies.find(item => item.teamId === id)?.algorithm ?? 'manual';
      const roster = teammates.filter(agent => members.includes(agent.id)).map(agent => {
        const { assigned, reserved } = slots(agent.id, id);
        const inboxLimit = limits.find(item => item.teamId === id && item.userId === agent.id)?.capacity ?? null;
        return { ...agent, inboxLimit, inboxAssigned: assigned, inboxReserved: reserved,
          inboxAtCapacity: inboxLimit !== null && assigned + reserved >= inboxLimit };
      });
      return {
        id, name, algorithm, open: 0, unassigned: 0, awaitingReply: 0, waiting: 0, snoozed: 0, ...stats.get(id),
        active: roster.filter(agent => agent.availability === 'active').length,
        atCapacity: roster.filter(agent => agent.availability === 'active' && (agent.atCapacity || agent.inboxAtCapacity)).length,
        members: roster, ...metrics.team(id),
      };
    });
    return { teams, teammates, ticketMode, settings: await metrics.settings };
  }

  async function configuration(workspace, user, owner) {
    const now = new Date().toISOString();
    if (!owner) return oneStatus.get({ workspace, user, now });
    const statuses = new Map((await memberStatus.all({ workspace, now })).map(row => [row.userId, row]));
    const result = statuses.get(user);
    const existing = new Map((await agents.all(workspace)).map(row => [row.id, { ...row, skills: JSON.parse(row.skills) }]));
    return {
      ...result,
      defaults: (await defaults.get(workspace)) ?? defaultSettings,
      policies: (await policies.all(workspace)).map(row => ({
        ...row, reassignAway: Boolean(row.reassignAway), showQueuePosition: Boolean(row.showQueuePosition),
      })),
      agents: (await accounts.members(workspace)).filter(member => member.seat === 'full').map(member => ({
        ...member, ...defaultAgent, ...existing.get(member.id), ...statuses.get(member.id),
      })),
      limits: await limits.all(workspace),
      workload: await workloadTotals.all(workspace),
      ticketWorkload: await ticketTotals.all(workspace),
      wrapUp: await wrapTotals.all(workspace, new Date().toISOString()),
    };
  }

  async function save(workspace, user, input) {
    const [section, ...additional] = Object.keys(input ?? {});
    if (additional.length || !['defaults', 'policy', 'agent', 'limit'].includes(section)
      || typeof input[section] !== 'object' || !input[section] || Array.isArray(input[section]))
      fail('Choose one routing settings section to update.');
    const values = input[section];
    return transaction(async () => {
      if (section === 'defaults') {
        const { chatTeamId, emailTeamId, chatWrapSeconds, emailWrapSeconds,
          idleAfterMinutes = (await defaults.get(workspace))?.idleAfterMinutes ?? 0,
          ticketMode = (await defaults.get(workspace))?.ticketMode ?? 'excluded' } = values;
        for (const team of [chatTeamId, emailTeamId])
          if (team !== null && (!Number.isSafeInteger(team) || !(await inboxTeams.name(workspace, team))))
            fail('Choose a team inbox in this workspace.');
        const time = value => wholeNumber(value, 3600, 'Enter a wrap-up time from 0 to 3600 seconds.');
        const idle = wholeNumber(idleAfterMinutes, 1440, 'Enter an inactivity threshold from 0 to 1440 minutes.');
        if (!ticketModes.includes(ticketMode)) fail('Choose a ticket workload mode.');
        await saveDefaults.run(workspace, chatTeamId, emailTeamId, time(chatWrapSeconds), time(emailWrapSeconds),
          idle, idle ? Math.floor(Date.now() / 1000) : null, ticketMode);
      }
      if (section === 'policy') {
        const { teamId, algorithm, reassignAway, requiredSkill } = values;
        if (!Number.isSafeInteger(teamId) || !(await inboxTeams.name(workspace, teamId))) fail('Choose a team inbox in this workspace.');
        const { showQueuePosition = Boolean((await policyFor.get(workspace, teamId))?.showQueuePosition) } = values;
        if (!algorithms.includes(algorithm) || typeof reassignAway !== 'boolean' || typeof showQueuePosition !== 'boolean')
          fail('Choose a valid routing method.');
        await savePolicy.run(workspace, teamId, algorithm, Number(reassignAway), skillName(requiredSkill),
          Number(algorithm === 'balanced' && showQueuePosition));
      }
      if (section === 'agent') {
        const { userId, skills, reason = '' } = values;
        if (!Number.isSafeInteger(userId) || !(await accounts.assignable(workspace, userId))) fail('Choose a teammate with a full seat in this workspace.');
        if (!Array.isArray(skills) || skills.length > 30) fail('Enter up to 30 skills.');
        const names = [...new Map(skills.map(skillName).filter(Boolean).map(name => [skillKey(name), name])).values()];
        const status = availability(values.availability);
        const previous = (await existingAgent.get(workspace, userId)) ?? { availability: 'active', capacity: null, ticketCapacity: null, skills: '[]', reason: '' };
        const { ticketCapacity = previous.ticketCapacity } = values;
        const note = awayReason(status, reason);
        const conversationLimit = capacity(values.capacity);
        const ticketLimit = capacity(ticketCapacity);
        const savedSkills = JSON.stringify(names);
        await saveAgent.run(workspace, userId, status, conversationLimit, savedSkills, note, ticketLimit);
        await recordStatus(workspace, userId, status, note);
        const changes = [];
        if (previous.availability !== status) changes.push(`Availability changed to ${status}`);
        if (previous.reason !== note) changes.push('Away reason updated');
        if (previous.capacity !== conversationLimit) changes.push(`Conversation capacity changed to ${conversationLimit ?? 'default'}`);
        if (previous.ticketCapacity !== ticketLimit) changes.push(`Ticket capacity changed to ${ticketLimit ?? 'default'}`);
        if (previous.skills !== savedSkills) changes.push('Routing skills updated');
        if (changes.length) await audit(workspace, user, 'Changed teammate routing settings', (await accounts.user(userId)).name, changes.join(' · '));
      }
      if (section === 'limit') {
        const { teamId, userId } = values;
        if (!Number.isSafeInteger(teamId) || !Number.isSafeInteger(userId) || !(await inboxTeams.member(workspace, teamId, userId)))
          fail('Choose a teammate in this inbox.');
        const limit = capacity(values.capacity);
        const previous = (await currentLimit.get(workspace, teamId, userId))?.capacity ?? null;
        if (limit === null) await clearLimit.run(workspace, teamId, userId);
        else await saveLimit.run(workspace, teamId, userId, limit);
        if (previous !== limit) await audit(workspace, user, 'Changed teammate inbox capacity', (await accounts.user(userId)).name,
          `${await inboxTeams.name(workspace, teamId)} capacity changed to ${limit ?? 'default'}`);
      }
      return configuration(workspace, user, true);
    });
  }

  async function setAvailability(workspace, user, value, reason = '') {
    const next = availability(value);
    const note = awayReason(next, reason);
    return transaction(async () => {
      await saveAvailability.run(workspace, user, next, note);
      await recordStatus(workspace, user, next, note);
      return configuration(workspace, user, false);
    });
  }

  async function activity(workspace, user, now) { return transaction(async () => {
    if ((await defaults.get(workspace))?.idleAfterMinutes)
      await updateActivity.run(workspace, user, Math.floor(now / 1000));
  }); }

  async function holdSlot(workspace, thread, now) { return transaction(async () => {
    if (thread.assignee === null || !(await accounts.member(workspace, thread.assignee))) return;
    const seconds = (await defaults.get(workspace))?.[thread.channel === 'email' ? 'emailWrapSeconds' : 'chatWrapSeconds'];
    if (seconds) await beginWrap.run(workspace, thread.assignee, thread.teamId, thread.channel,
      new Date(Date.parse(now) + seconds * 1000).toISOString());
  }); }

  async function eligibleTeammates(workspace, team, now, policy, kind = 'conversation') {
    const skill = skillKey(policy?.requiredSkill ?? '');
    const balanced = policy?.algorithm === 'balanced';
    const candidates = (await candidateList.all({ workspace, team, now })).map(member => {
      if (kind === 'ticket' && member.ticketMode === 'separate')
        return { ...member, workload: member.ticketWorkload, capacity: member.ticketCapacity, teamCapacity: null };
      if (member.ticketMode === 'shared')
        return { ...member, workload: member.workload + member.ticketWorkload, teamWorkload: member.teamWorkload + member.teamTicketWorkload };
      return member;
    });
    return candidates.filter(member =>
      (!balanced || ((member.capacity === null || member.workload < member.capacity)
        && (member.teamCapacity === null || member.teamWorkload < member.teamCapacity)))
      && (!skill || JSON.parse(member.skills ?? '[]').some(value => skillKey(value) === skill)));
  }

  function nextTeammate(eligible, policy) {
    const cursorIndex = eligible.findIndex(member => member.id > (policy.cursor ?? 0));
    const ordered = cursorIndex < 0 ? eligible : [...eligible.slice(cursorIndex), ...eligible.slice(0, cursorIndex)];
    if (policy.algorithm === 'balanced') ordered.sort((a, b) => a.workload - b.workload);
    return ordered[0];
  }

  async function canRouteTicket(workspace, team) {
    const settings = await defaults.get(workspace);
    return Boolean(team && settings && settings.ticketMode !== 'excluded' && (await policyFor.get(workspace, team))?.algorithm === 'balanced');
  }

  async function ticketTeam(workspace, team, channel = 'chat') {
    const settings = await defaults.get(workspace);
    const candidate = team ?? settings?.[channel === 'email' ? 'emailTeamId' : 'chatTeamId'];
    return (await canRouteTicket(workspace, candidate)) ? candidate : null;
  }

  async function ticketAssignee(workspace, team, now) { return transaction(async () => {
    if (!(await canRouteTicket(workspace, team))) return undefined;
    const policy = await policyFor.get(workspace, team);
    const next = nextTeammate(await eligibleTeammates(workspace, team, now, policy, 'ticket'), policy);
    if (next) await setCursor.run(next.id, workspace, team);
    return next?.id;
  }); }

  async function canAssignTeam(workspace, team, now) {
    const policy = await policyFor.get(workspace, team);
    return (await eligibleTeammates(workspace, team, now, policy?.algorithm === 'manual' ? undefined : policy)).length > 0;
  }

  async function routeThread(workspace, id, now, trigger) { return transaction(async () => {
    const thread = await find.get(workspace, id);
    if (thread?.status !== 'open') return false;
    const first = trigger === 'inbound' && (await customerMessages.all(id)).length === 1;
    const fallback = first && thread.assignee === null
      ? (await defaults.get(workspace))?.[thread.channel === 'email' ? 'emailTeamId' : 'chatTeamId']
      : null;
    const team = thread.teamId ?? fallback;
    if (!team) return false;
    if (thread.teamId !== team) {
      await setTeam.run(team, workspace, id);
      await recordOwnership(workspace, id, now);
    }
    const policy = await policyFor.get(workspace, team);
    if (!policy || policy.algorithm === 'manual') return Boolean(fallback);
    const returning = thread.assignee !== null && trigger === 'inbound' && policy.reassignAway
      && (await oneStatus.get({ workspace, user: thread.assignee, now }))?.availability === 'away';
    if (thread.assignee !== null && !returning) return false;
    const skill = skillKey(policy.requiredSkill);
    const balanced = policy.algorithm === 'balanced';
    const prior = trigger === 'queue' ? null : (await nextInQueue.get(workspace, team));
    const eligible = prior && prior.id !== id ? [] : (await eligibleTeammates(workspace, team, now, policy));
    const next = nextTeammate(eligible, policy);
    if (!next) {
      await enqueue.run(id, now);
      if (!returning) return Boolean(fallback);
      await holdSlot(workspace, thread, now);
      await assign.run(null, workspace, id);
      await recordOwnership(workspace, id, now);
      await addDecision.run(workspace, id, null, `Queued in ${policy.name} after the customer replied while their assignee was Away.`, now);
      return true;
    }
    const method = balanced
      ? `Balanced selected the lowest workload (${next.workload} slots in use before assignment)`
      : 'Round robin selected the next eligible teammate';
    const context = returning ? ' after the customer replied while their assignee was Away' : '';
    const requirement = skill ? ` with the required skill ${policy.requiredSkill}` : '';
    if (returning) await holdSlot(workspace, thread, now);
    await assign.run(next.id, workspace, id);
    await recordOwnership(workspace, id, now);
    await setCursor.run(next.id, workspace, team);
    await clearQueue.run(id);
    await addDecision.run(workspace, id, next.name, `${method} in ${policy.name}${requirement}${context}.`, now);
    return true;
  }); }

  async function conversationChanged(record, changes, now) { return transaction(async () => {
    if (changes.teamId !== undefined || Object.hasOwn(changes, 'assignee')) await clearQueue.run(record.id);
    if (changes.status === 'resolved') await clearQueue.run(record.id);
    if (record.status !== 'resolved' &&
      (changes.status === 'resolved' || (Object.hasOwn(changes, 'assignee') && changes.assignee !== record.assignee))) {
      await clearQueue.run(record.id);
      await holdSlot(record.workspaceId, record, now);
    }
    if (changes.teamId && changes.teamId !== record.teamId && !Object.hasOwn(changes, 'assignee'))
      await routeThread(record.workspaceId, record.id, now, 'team');
  }); }

  async function drain(now) {
    if (!(await queueSources.get()) && !(await expiredWrap.get(now))) return [];
    return transaction(async () => {
      if ((await expiredWrap.get(now))) await pruneWrap.run(now);
      const changed = new Set();
      for (const { workspace, team } of (await queueSources.all())) {
        for (let dispatched = 0; dispatched < 50; dispatched++) {
          const thread = await nextInQueue.get(workspace, team);
          if (!thread || !(await routeThread(workspace, thread.id, now, 'queue'))) break;
          changed.add(workspace);
        }
      }
      return [...changed];
    });
  }

  return { configuration, save, setAvailability, activity, routeThread, conversationChanged, drain, dashboard, canAssignTeam,
    canRouteTicket, ticketTeam, ticketAssignee,
    async browserLineTeammates(workspace, team, time) {
      const now = new Date(time).toISOString();
      const policy = { ...await policyFor.get(workspace, team), algorithm: 'balanced' };
      return (await filterInOrder((await eligibleTeammates(workspace, team, now, policy)), member => accounts.assignable(workspace, member.id)))
        .sort((left, right) => left.workload - right.workload || left.id - right.id)
        .map(member => member.id);
    },
    saveDashboardSettings: dashboardMetrics.save,
    queuePosition: async (workspace, id) => (await position.get(workspace, id))?.number };
}
