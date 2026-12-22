import { addWorkingTime, workingTimeBetween } from './office-hours.mjs';

const minute = 60_000;
const clockState = ({ status, snoozedUntil }) => status === 'waiting' && snoozedUntil ? 'snoozed' : status;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./office-hours.mjs').openOfficeHours>} officeHours
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openSla(db, transaction, officeHours) {
  const policies = db.prepare('SELECT id, name, policy FROM sla_policies WHERE workspace_id = ? ORDER BY name, id');
  const findPolicy = db.prepare('SELECT id, name, policy FROM sla_policies WHERE workspace_id = ? AND id = ?');
  const findByName = db.prepare('SELECT id FROM sla_policies WHERE workspace_id = ? AND name = ?');
  const createPolicy = db.prepare('INSERT INTO sla_policies(workspace_id, name, policy) VALUES (?, ?, ?)');
  const updatePolicy = db.prepare('UPDATE sla_policies SET name = ?, policy = ? WHERE workspace_id = ? AND id = ?');
  const current = db.prepare(`SELECT policy_id AS policyId, snapshot, schedule, applied_at AS appliedAt
    FROM conversation_sla WHERE workspace_id = ? AND conversation_id = ?`);
  const attach = db.prepare(`INSERT INTO conversation_sla(workspace_id, conversation_id, policy_id, snapshot, schedule, applied_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const detach = db.prepare('DELETE FROM conversation_sla WHERE workspace_id = ? AND conversation_id = ?');
  const states = db.prepare('SELECT state, occurred_at AS at FROM sla_states WHERE conversation_id = ? ORDER BY id');
  const lastState = db.prepare('SELECT state FROM sla_states WHERE conversation_id = ? ORDER BY id DESC LIMIT 1');
  const insertState = db.prepare('INSERT INTO sla_states(conversation_id, state, occurred_at) VALUES (?, ?, ?)');
  const messages = db.prepare(`SELECT m.id, sender, author_id AS author, created_at AS at FROM messages m
    WHERE m.conversation_id = ? AND m.created_at <= ?
    AND NOT EXISTS (SELECT 1 FROM historical_messages h
      JOIN historical_cases history ON history.id = h.case_id JOIN intercom_import_records source
        ON source.workspace_id = history.workspace_id AND source.entity_type = 'message' AND source.local_id = CAST(m.id AS TEXT)
      WHERE h.message_id = m.id)
    AND (m.sender = 'customer' OR (m.sender = 'agent' AND m.author_id IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM email_items e WHERE e.message_id = m.id AND e.state <> 'sent'))) ORDER BY m.created_at, m.id`);
  const view = row => row && { id: row.id, name: row.name, ...JSON.parse(row.policy) };

  async function writePolicy(workspace, id, input) {
    const { name: rawName, first, next, close, officeHours: useHours, pauseWaiting, pauseSnoozed } = input ?? {};
    const name = typeof rawName === 'string' && rawName.trim();
    if (!name || name.length > 70) fail(400, 'Enter a policy name of up to 70 characters.');
    if ([first, next, close].some((value, index) => !(index === 2 && value === null) &&
      (!Number.isSafeInteger(value) || value < 1 || value > 10080))) fail(400, 'Set targets from 1 to 10,080 minutes.');
    if ([useHours, pauseWaiting, pauseSnoozed].some(value => typeof value !== 'boolean')) fail(400, 'Choose the policy’s pause rules.');
    const rules = JSON.stringify({ first, next, close, officeHours: useHours, pauseWaiting, pauseSnoozed });
    return transaction(async () => {
      if (id !== null && !(await findPolicy.get(workspace, id))) fail(404, 'SLA policy not found.');
      const duplicate = await findByName.get(workspace, name);
      if (duplicate && duplicate.id !== id) fail(409, 'Another SLA policy uses this name.');
      if (id !== null) await updatePolicy.run(name, rules, workspace, id);
      else id = (await createPolicy.run(workspace, name, rules)).lastInsertRowid;
      return view(await findPolicy.get(workspace, id));
    });
  }

  async function assign(record, policyId, now) { return transaction(async () => {
    const { workspaceId: workspace, id, teamId } = record;
    if (policyId === null) {
      await detach.run(workspace, id);
      return;
    }
    if (!Number.isSafeInteger(policyId) || policyId < 1) fail(400, 'Choose a policy from this workspace.');
    const policy = view(await findPolicy.get(workspace, policyId));
    if (!policy) fail(404, 'SLA policy not found.');
    if ((await current.get(workspace, id))?.policyId === policyId) return;
    const schedule = policy.officeHours && (await officeHours.effective(workspace, teamId));
    await detach.run(workspace, id);
    await attach.run(workspace, id, policyId, JSON.stringify(policy), schedule ? JSON.stringify(schedule) : null, now);
    await insertState.run(id, clockState(record), now);
  }); }

  async function recordState(workspace, id, state, now) { return transaction(async () => {
    if ((await current.get(workspace, id)) && (await lastState.get(id))?.state !== state) await insertState.run(id, state, now);
  }); }

  async function inspect(record, now, withPerformance) {
    const attached = await current.get(record.workspaceId, record.id);
    if (!attached) return null;
    const policy = JSON.parse(attached.snapshot);
    const schedule = JSON.parse(attached.schedule);
    const applied = Date.parse(attached.appliedAt);
    if (applied > now) return null;
    const timeline = (await states.all(record.id)).map(({ state, at }) => ({ state, at: Date.parse(at) })).filter(({ at }) => at <= now);
    const isPaused = state => state === 'resolved' ||
      (state === 'waiting' && policy.pauseWaiting) || (state === 'snoozed' && policy.pauseSnoozed);
    function target(kind, from, minutes, finishedAt) {
      const beginning = Math.max(from, applied);
      const end = finishedAt ?? now;
      let running = !isPaused(timeline[0]?.state);
      let segment = beginning;
      let remaining = minutes * minute;
      let deadline;
      const consume = to => {
        if (running) {
          const elapsed = workingTimeBetween(schedule, segment, to);
          if (remaining <= elapsed && deadline === undefined) deadline = addWorkingTime(schedule, segment, remaining);
          remaining -= elapsed;
        }
        segment = to;
      };
      for (const { state, at } of timeline) {
        if (at > end) break;
        if (at >= beginning) consume(at);
        running = !isPaused(state);
      }
      consume(end);
      if (deadline === undefined && running) deadline = addWorkingTime(schedule, end, Math.max(0, remaining));
      if (finishedAt !== undefined)
        return { kind, targetMinutes: minutes, state: remaining >= 0 ? 'met' : 'breached', finishedAt, deadline };
      return { kind, targetMinutes: minutes, state: remaining <= 0 ? 'breached' : running ? 'running' : 'paused',
        ...(deadline !== undefined && { deadline }), remaining: Math.max(0, remaining) };
    }

    const performance = [];
    let pending, firstPending;
    let replied = false;
    for (const { id, sender, author, at } of (await messages.all(record.id, new Date(now).toISOString()))) {
      const moment = Date.parse(at);
      if (sender === 'customer') {
        pending ??= { moment, id };
        firstPending ??= pending;
      } else if (pending) {
        if (withPerformance && moment >= applied) {
          const closed = target(replied ? 'next' : 'first', pending.moment, replied ? policy.next : policy.first, moment);
          performance.push({ ...closed, messageId: id, customerMessageId: pending.id, author });
        }
        replied = true;
        pending = undefined;
      }
    }

    const last = timeline.at(-1);
    const closure = last?.state === 'resolved' ? last.at : undefined;
    const targets = [];
    if (pending && closure === undefined)
      targets.push({ ...target(replied ? 'next' : 'first', pending.moment, replied ? policy.next : policy.first), customerMessageId: pending.id });
    if (policy.close !== null && firstPending !== undefined) {
      targets.push({ ...target('close', firstPending.moment, policy.close, closure), customerMessageId: firstPending.id });
    }
    if (withPerformance) performance.push(...targets.filter(target => ['met', 'breached'].includes(target.state)));
    return { policyId: policy.id, name: policy.name, targets, ...(withPerformance && { performance }) };
  }

  return {
    catalog: async workspace => (await policies.all(workspace)).map(view), writePolicy, assign, recordState, clockState,
    status: (record, now = Date.now()) => inspect(record, now, false),
    performance: (workspace, id, now) => inspect({ workspaceId: workspace, id }, now, true),
  };
}
