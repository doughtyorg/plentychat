import { createHash } from 'node:crypto';
import { eventName } from './events.mjs';
import { openSequenceReports } from './sequence-reports.mjs';
import { entryOptions, entryTrigger, entryWindow, pathsFor } from './sequence-entry.mjs';
import { companyPriority, highestCompany } from './sequence-company.mjs';
import { webhookStep } from './sequence-webhooks.mjs';

const units = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const batch = 100;
const presenceLifetime = 35_000;
const eligibilityPoll = 5_000;
const isMessage = step => ['message', 'email', 'sms'].includes(step.kind);
const isBranch = step => step.kind === 'branch' || step.kind === 'email-open';
const stepLabels = { message: 'in-app message', email: 'email', sms: 'SMS', delay: 'delay', 'wait-until': 'calendar wait',
  tag: 'contact tag', branch: 'audience branch', 'email-open': 'email open branch', experiment: 'three-way experiment', webhook: 'webhook', end: 'end' };
const branchTarget = value => value === null || (Number.isSafeInteger(value) && value >= 0 && value < 20);
const validDelay = ({ amount, unit }) => Number.isSafeInteger(amount) && amount > 0 && amount <= 365 && Object.hasOwn(units, unit);
const delayLength = ({ amount, unit }) => amount * units[unit];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateSequenceExperiments(db) {
  db.exec(`CREATE TABLE sequence_experiment_paths (
    run_id INTEGER NOT NULL REFERENCES sequence_runs(id) ON DELETE CASCADE,
    step_index INTEGER NOT NULL,
    arm INTEGER NOT NULL CHECK(arm BETWEEN 0 AND 2),
    PRIMARY KEY (run_id,step_index)
  );`);
}

function configuration(input) {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 80) fail(400, 'Enter a sequence name of up to 80 characters.');
  const { steps, stopOnReply = false, exitSegment = '', afterSequence = null, goal = null } = input;
  if (typeof stopOnReply !== 'boolean') fail(400, 'Choose whether to stop when a contact replies.');
  const trigger = entryTrigger(input.trigger);
  const options = entryOptions(input, trigger);
  const priority = companyPriority(input.companyPriority);
  if (priority) options.companyPriority = priority;
  if (typeof exitSegment !== 'string' || exitSegment.length > 32) fail(400, 'Choose a valid exit segment.');
  if (afterSequence !== null && (!Number.isSafeInteger(afterSequence) || afterSequence < 1))
    fail(400, 'Choose a sequence that must be completed first.');
  if (goal !== null && (!goal || !Number.isSafeInteger(goal.days) || goal.days < 1 || goal.days > 365 || !goal.event))
    fail(400, 'Choose a goal event and an attribution period of 1 to 365 days.');
  if (!Array.isArray(steps) || steps.length > 20) fail(400, 'Use up to 20 steps.');
  const plan = steps.map(step => {
    const audience=step?.audienceSegment||'';
    if (typeof audience!=='string'|| audience.length>32) fail(400,'Choose a saved audience for this message.');
    const audienceField=audience ? {audienceSegment:audience} : {};
    if (step?.kind === 'message' && typeof step.body === 'string' && step.body.length <= 4000) {
      const { waitFor } = step;
      if (waitFor === undefined || waitFor === null) return { kind: 'message', body: step.body.trim(), ...audienceField };
      if (!['online', 'audience'].includes(waitFor.mode) || !validDelay(waitFor) || (waitFor.mode === 'audience' && !audience))
        fail(400, 'Choose a valid delivery wait and an audience for audience-only waits.');
      return { kind: 'message', body: step.body.trim(), ...audienceField,
        waitFor: { mode: waitFor.mode, amount: waitFor.amount, unit: waitFor.unit } };
    }
    if (step?.kind === 'email' && typeof step.body === 'string' && step.body.length <= 4000 &&
        typeof step.subject === 'string' && step.subject.length <= 160 && !/[\r\n]/.test(step.subject) &&
        (step.trackOpen === undefined || typeof step.trackOpen === 'boolean'))
      return { kind: 'email', subject: step.subject.trim(), body: step.body.trim(), ...audienceField, ...(step.trackOpen && { trackOpen: true }) };
    if (step?.kind === 'sms' && typeof step.body === 'string' && step.body.length <= 1600 &&
        (step.topicId === null || (Number.isSafeInteger(step.topicId) && step.topicId > 0)))
      return { kind: 'sms', body: step.body.trim(), topicId: step.topicId, ...audienceField };
    if (step?.kind === 'delay' && validDelay(step)) return { kind: 'delay', amount: step.amount, unit: step.unit };
    if (step?.kind === 'wait-until' && Number.isSafeInteger(step.at) && step.at > 0 && step.at < Date.UTC(10000, 0, 1))
      return { kind: 'wait-until', at: step.at };
    if (step?.kind === 'tag' && Number.isSafeInteger(step.tagId) && step.tagId > 0 && ['add', 'remove'].includes(step.action))
      return { kind: 'tag', action: step.action, tagId: step.tagId };
    if (step?.kind === 'branch' && typeof step.segment === 'string' && step.segment.length <= 32 &&
        branchTarget(step.match) && branchTarget(step.otherwise))
      return { kind: 'branch', segment: step.segment, match: step.match, otherwise: step.otherwise };
    if (step?.kind === 'email-open' && branchTarget(step.source) && branchTarget(step.match) && branchTarget(step.otherwise) && validDelay(step))
      return { kind: 'email-open', source: step.source, amount: step.amount, unit: step.unit, match: step.match, otherwise: step.otherwise };
    if (step?.kind === 'experiment') {
      if (!Array.isArray(step.paths) || step.paths.length !== 3 || step.paths.some(path =>
        !Number.isSafeInteger(path?.percent) || path.percent < 1 || path.percent > 98 || !branchTarget(path.destination)) ||
        step.paths.reduce((total,path)=>total+path.percent,0) !== 100)
        fail(400, 'Use three positive experiment percentages that add up to 100.');
      return {kind:'experiment',paths:step.paths.map(({percent,destination})=>({percent,destination}))};
    }
    if (step?.kind === 'webhook') return webhookStep(step);
    if (step?.kind === 'end') return { kind: 'end' };
    fail(400, 'Complete every message, wait, tag action, and branch.');
  });
  return { name, kind: trigger.kind, target: trigger.target, options,
    entrySegment: trigger.segment || null, exitSegment: exitSegment.trim() || null, afterSequence,
    goalEvent: goal ? eventName(goal.event) : null, goalDays: goal?.days ?? null, plan, stopOnReply };
}

function describeChanges(row, config) {
  if (!row) return ['Created sequence'];
  const changes = [];
  if (row.name !== config.name) changes.push('Renamed sequence');
  if (row.kind !== config.kind || row.target !== config.target || row.entrySegment !== config.entrySegment)
    changes.push('Changed entry trigger or audience');
  if (row.entryOptions !== JSON.stringify(config.options)) changes.push('Changed entry paths or repeat settings');
  if (Boolean(row.stopOnReply) !== config.stopOnReply) changes.push('Changed reply exit setting');
  if (row.exitSegment !== config.exitSegment) changes.push('Changed exit audience');
  if (row.afterSequence !== config.afterSequence) changes.push('Changed prerequisite sequence');
  if (row.goalEvent !== config.goalEvent || row.goalDays !== config.goalDays) changes.push('Changed conversion goal');
  const previous = JSON.parse(row.steps).map(step => JSON.stringify(step));
  if (row.steps !== JSON.stringify(config.plan)) {
    const added = [];
    for (const [index, step] of config.plan.entries()) {
      const match = previous.indexOf(JSON.stringify(step));
      if (match < 0) added.push('Step ' + (index + 1) + ' (' + stepLabels[step.kind] + ')');
      else previous.splice(match, 1);
    }
    if (added.length && !previous.length) changes.push('Added ' + added.join(', '));
    else if (!added.length && previous.length) changes.push('Removed ' + previous.length + (previous.length === 1 ? ' step' : ' steps'));
    else changes.push(added.length ? 'Updated sequence steps' : 'Reordered sequence steps');
  }
  return changes;
}

function reachableSteps(steps, paths) {
  const reachable = new Set();
  function visit(index) {
    if (index === steps.length || reachable.has(index)) return;
    reachable.add(index);
    const step = steps[index];
    if (step.kind === 'end') return;
    if (step.kind === 'experiment') {
      const destinations=step.paths.map(path=>path.destination);
      if (new Set(destinations).size !== 3 || destinations.some(target=>target===null || target<=index || target>=steps.length))
        fail(422, 'Step ' + (index + 1) + ' requires three distinct, connected paths to later steps.');
      destinations.forEach(visit);
      return;
    }
    if (!isBranch(step)) return visit(index + 1);
    const validSource = step.kind === 'branch' ? step.segment :
      step.source !== null && step.source < index && steps[step.source]?.kind === 'email' && steps[step.source].trackOpen;
    if (!validSource || step.match === step.otherwise || [step.match, step.otherwise].some(target => target === null || target <= index || target >= steps.length))
      fail(422, 'Step ' + (index + 1) + (step.kind === 'branch' ? ' requires an audience and two connected paths to later steps.' :
        ' requires an earlier email with open tracking and two connected paths to later steps.'));
    visit(step.match);
    visit(step.otherwise);
  }
  for (const path of paths) {
    if (!path.trigger.target || path.start === null || path.start >= steps.length) fail(422, 'Complete the entry trigger and first step for ' + path.name + '.');
    visit(path.start);
  }
  for (let index = 0; index < steps.length; index++) {
    if (!reachable.has(index)) fail(422, 'Step ' + (index + 1) + ' is unreachable. Connect it or remove it before going live.');
  }
}

/**
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contacts
 * @param {ReturnType<typeof import('./outbound.mjs').openOutbound>} outbound
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>['tags']} tags
 * @param {ReturnType<typeof import('./companies.mjs').openCompanies>} companies
 * @param {ReturnType<typeof import('./company-segments.mjs').openCompanySegments>} companySegments
 * @param {ReturnType<typeof import('./sequence-webhooks.mjs').openSequenceWebhooks>} webhooks
 * @param {ReturnType<typeof import('./sms-relay.mjs').openSmsRelay>} smsRelay
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {(...args: any[]) => Promise<any>} deliver
 */
export function openSequences(db, transaction, contacts, deliver, outbound, tags, companies, companySegments, webhooks, smsRelay) {
  const fields = `s.id, s.workspace_id AS workspace, s.author_id AS author, s.name, s.state, s.trigger_kind AS kind,
    s.trigger_target AS target, s.entry_segment AS entrySegment, s.exit_segment AS exitSegment, s.exit_error AS exitError,
    s.after_sequence_id AS afterSequence, s.goal_event AS goalEvent, s.goal_days AS goalDays,
    s.steps, s.stop_on_reply AS stopOnReply, s.event_cursor AS cursor, s.entry_options AS entryOptions, s.entry_started_at AS entryStartedAt,
    s.paused_at AS pausedAt, s.trigger_error AS triggerError, s.updated_at AS updatedAt, s.revision`;
  const counts = `(SELECT COUNT(*) FROM sequence_runs r WHERE r.sequence_id = s.id) AS entered,
    (SELECT COUNT(*) FROM sequence_runs r WHERE r.sequence_id = s.id AND r.state = 'running') AS running,
    (SELECT COUNT(*) FROM sequence_runs r WHERE r.sequence_id = s.id AND r.state = 'completed') AS completed,
    ((SELECT COUNT(*) FROM sequence_deliveries d JOIN sequence_runs r ON r.id = d.run_id WHERE r.sequence_id = s.id) +
      (SELECT COUNT(*) FROM outbound_deliveries d JOIN sequence_runs r ON r.id = d.run_id WHERE r.sequence_id = s.id AND d.state = 'sent')) AS sent,
    ((SELECT COUNT(*) FROM outbound_deliveries d JOIN sequence_runs r ON r.id = d.run_id WHERE r.sequence_id = s.id AND d.state = 'failed') +
      (SELECT COUNT(*) FROM sms_relay_outbox d JOIN sequence_runs r ON r.id = d.run_id WHERE r.sequence_id = s.id AND d.state = 'failed') +
      (SELECT COUNT(*) FROM sequence_webhook_jobs j JOIN sequence_runs r ON r.id = j.run_id WHERE r.sequence_id = s.id AND j.state = 'failed')) AS failed,
    ((SELECT COUNT(*) FROM outbound_deliveries d JOIN sequence_runs r ON r.id = d.run_id WHERE r.sequence_id = s.id AND d.state = 'skipped') +
      (SELECT COUNT(*) FROM sms_relay_outbox d JOIN sequence_runs r ON r.id = d.run_id WHERE r.sequence_id = s.id AND d.state = 'canceled')) AS skipped`;
  const list = db.prepare('SELECT ' + fields + ', ' + counts + ' FROM sequences s WHERE s.workspace_id = ? ORDER BY s.updated_at DESC, s.id DESC');
  const find = db.prepare('SELECT ' + fields + ', ' + counts + ' FROM sequences s WHERE s.workspace_id = ? AND s.id = ?');
  const live = db.prepare('SELECT id, workspace_id AS workspace FROM sequences WHERE state = \'live\' ORDER BY id');
  const findLive = db.prepare('SELECT ' + fields + " FROM sequences s WHERE s.id = ? AND s.state = 'live'");
  const insert = db.prepare(`INSERT INTO sequences(workspace_id, author_id, name, trigger_kind, trigger_target, entry_segment,
    exit_segment, after_sequence_id, goal_event, goal_days, steps, stop_on_reply, updated_at, entry_options)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const update = db.prepare(`UPDATE OR IGNORE sequences SET name = ?, trigger_kind = ?, trigger_target = ?, entry_segment = ?,
    exit_segment = ?, after_sequence_id = ?, goal_event = ?, goal_days = ?, steps = ?, stop_on_reply = ?, trigger_error = NULL, exit_error = NULL,
    updated_at = ?, entry_options = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ? RETURNING id`);
  const changeState = db.prepare(`UPDATE sequences SET state = ?, event_cursor = ?, paused_at = ?, trigger_error = NULL, exit_error = NULL,
    updated_at = ?, entry_started_at = COALESCE(?, entry_started_at), revision = revision + 1 WHERE workspace_id = ? AND id = ?`);
  const shiftDue = db.prepare(`UPDATE sequence_runs SET due_at = due_at + ?, eligibility_since = eligibility_since + ?
    WHERE sequence_id = ? AND state = 'running'
    AND (eligibility_since IS NOT NULL OR next_step = 0 OR json_extract(steps, '$[' || max(0, next_step - 1) || '].kind') <> 'wait-until')`);
  const replaceLivePlan = db.prepare('UPDATE sequences SET steps = ?, updated_at = ?, revision = revision + 1 WHERE id = ?');
  const replaceRunDelays = db.prepare(`UPDATE sequence_runs SET steps = ?,
    due_at = CASE WHEN next_step = ? AND due_at > ? THEN due_at + ? ELSE due_at END
    WHERE workspace_id = ? AND sequence_id = ? AND state = 'running' AND steps = ?
    AND (next_step < ? OR (next_step = ? AND due_at > ?))`);
  const newestEvent = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM contact_events');
  // Imported history never starts a sequence; only events recorded here do.
  const eventBatch = db.prepare(`SELECT id, contact_id AS contact FROM contact_events
    WHERE workspace_id = ? AND event_name = ? AND id > ? AND imported = 0 ORDER BY id LIMIT ?`);
  const eventSequences = db.prepare('SELECT ' + fields + ` FROM sequences s
    WHERE s.workspace_id = $workspace AND s.state = 'live' AND ((s.trigger_kind = 'event' AND s.trigger_target = $name)
    OR EXISTS (SELECT 1 FROM json_each(s.entry_options, '$.paths') p
      WHERE json_extract(p.value, '$.trigger.kind') = 'event' AND json_extract(p.value, '$.trigger.target') = $name))`);
  const findDependency = db.prepare('SELECT after_sequence_id AS next FROM sequences WHERE workspace_id = ? AND id = ?');
  const finishedPrerequisite = db.prepare(`SELECT 1 FROM sequence_runs
    WHERE workspace_id = ? AND sequence_id = ? AND contact_id = ? AND state = 'completed'`);
  const markEvents = db.prepare('UPDATE sequences SET event_cursor = ? WHERE id = ?');
  const markError = db.prepare('UPDATE sequences SET trigger_error = ? WHERE id = ?');
  const exitRules = db.prepare(`SELECT id, workspace_id AS workspace, exit_segment AS exitSegment, exit_error AS exitError
    FROM sequences WHERE state = 'live' AND exit_segment IS NOT NULL`);
  const runExitRule = db.prepare(`SELECT s.id, s.workspace_id AS workspace, s.exit_segment AS exitSegment,
    s.exit_error AS exitError, r.contact_id AS contact, r.steps, r.next_step AS next FROM sequence_runs r
    JOIN sequences s ON s.workspace_id = r.workspace_id AND s.id = r.sequence_id WHERE r.id = ?`);
  const markExitError = db.prepare('UPDATE sequences SET exit_error = ? WHERE id = ?');
  const cancelExited = db.prepare(`UPDATE outbound_deliveries SET state = 'skipped', reason = 'Matched sequence exit audience.'
    WHERE workspace_id = ? AND state = 'queued' AND run_id IN
      (SELECT id FROM sequence_runs WHERE workspace_id = ? AND sequence_id = ? AND exit_reason = 'segment')`);
  const enroll = db.prepare(`INSERT INTO sequence_runs(workspace_id, sequence_id, contact_id, steps, stop_on_reply,
    due_at, started_at, goal_event, goal_days, goal_event_cursor, next_step, entry_key, entry_label, entry_slot, company_snapshot)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(sequence_id, contact_id, entry_key, entry_slot) DO NOTHING`);
  const lastEntry = db.prepare(`SELECT started_at AS startedAt, entry_slot AS slot FROM sequence_runs
    WHERE workspace_id = ? AND sequence_id = ? AND contact_id = ? AND entry_key = ? ORDER BY started_at DESC, id DESC LIMIT 1`);
  const dueRuns = db.prepare(`SELECT r.id, r.workspace_id AS workspace, r.contact_id AS contact, r.sequence_id AS sequence,
    r.steps, r.next_step AS next, r.eligibility_since AS eligibilitySince, r.company_snapshot AS companySnapshot,
    s.name FROM sequence_runs r JOIN sequences s ON s.id = r.sequence_id
    WHERE r.state = 'running' AND r.due_at <= ? AND s.state = 'live' AND s.exit_error IS NULL
    AND NOT EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.run_id = r.id AND d.step_index = r.next_step
      AND d.state IN ('queued', 'sending'))
    AND NOT EXISTS (SELECT 1 FROM sequence_webhook_jobs j WHERE j.run_id = r.id AND j.step_index = r.next_step
      AND j.state IN ('queued', 'sending'))
    AND NOT EXISTS (SELECT 1 FROM sms_relay_outbox j WHERE j.run_id = r.id AND j.step_index = r.next_step
      AND j.state IN ('queued', 'claimed')) ORDER BY r.due_at, r.id LIMIT ?`);
  const progress = db.prepare('UPDATE sequence_runs SET next_step = ?, due_at = ?, state = ?, finished_at = ?, eligibility_since = NULL WHERE id = ?');
  const park = db.prepare('UPDATE sequence_runs SET next_step = ?, due_at = ?, eligibility_since = ? WHERE id = ?');
  const openedEmail = db.prepare(`SELECT a.opened_at AS openedAt FROM outbound_deliveries d JOIN outbound_email_activity a ON a.delivery_id = d.id
    WHERE d.workspace_id = ? AND d.run_id = ? AND d.step_index = ? AND d.state = 'sent' AND a.opened_at IS NOT NULL`);
  const failAction = db.prepare("UPDATE sequence_runs SET state = 'stopped', exit_reason = ?, finished_at = ?, eligibility_since = NULL WHERE id = ?");
  const seen = db.prepare('SELECT seen_at AS at FROM sequence_messenger_presence WHERE workspace_id = ? AND contact_id = ?');
  const recordPresence = db.prepare(`INSERT INTO sequence_messenger_presence(workspace_id, contact_id, seen_at) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, contact_id) DO UPDATE SET seen_at = excluded.seen_at
    WHERE excluded.seen_at >= sequence_messenger_presence.seen_at + 15_000`);
  // Each Messenger poll reports presence, and the row changes at most every 15 s. A write this process made less than
  // 15 s ago means the row is that recent already, so the poll skips the write (on Postgres, every write waits its
  // turn for the database's write lock).
  const presenceWritten = new Map();
  let presencePruned = -Infinity;
  async function messengerPresence(workspace, contact, now = Date.now()) {
    const key = workspace + ':' + contact;
    if (now - (presenceWritten.get(key) ?? -Infinity) < 15_000) return;
    // A write the SQL refused (another process wrote less than 15 s ago) isn't remembered, so the next poll tries again.
    if (!(await recordPresence.run(workspace, contact, now)).changes) return;
    // Past 10,000 contacts, entries older than 15 s go, at most once every 15 s.
    if (presenceWritten.size >= 10_000 && now - presencePruned >= 15_000) {
      presencePruned = now;
      for (const [entry, at] of presenceWritten) if (now - at >= 15_000) presenceWritten.delete(entry);
    }
    presenceWritten.set(key, now);
  }
  const addDelivery = db.prepare('INSERT INTO sequence_deliveries(run_id, step_index, message_id) VALUES (?, ?, ?)');
  const addExperiment = db.prepare('INSERT OR IGNORE INTO sequence_experiment_paths(run_id,step_index,arm) VALUES (?,?,?)');
  const stop = db.prepare(`UPDATE sequence_runs SET state = 'stopped', finished_at = ? WHERE workspace_id = ? AND contact_id = ?
    AND (? IS NULL OR id = ?)
    AND state = 'running' AND stop_on_reply = 1 AND (EXISTS (SELECT 1 FROM sequence_deliveries WHERE run_id = sequence_runs.id)
      OR EXISTS (SELECT 1 FROM outbound_deliveries WHERE run_id = sequence_runs.id AND state = 'sent'))`);
  const activity = db.prepare(`SELECT r.id, p.name, r.state, r.exit_reason AS exitReason, r.due_at AS dueAt, r.started_at AS startedAt, r.finished_at AS finishedAt,
    r.entry_label AS entryName, r.next_step AS nextStep, r.eligibility_since AS deliveryWaitSince,
    json_extract(r.steps, '$[' || r.next_step || '].kind') AS nextKind,
    json_extract(r.company_snapshot, '$.name') AS company,
    (EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.run_id = r.id AND d.state IN ('queued', 'sending'))) AS emailPending,
    (EXISTS (SELECT 1 FROM sms_relay_outbox d WHERE d.run_id = r.id AND d.state IN ('queued', 'claimed'))) AS smsPending,
    ((SELECT COUNT(*) FROM sequence_deliveries d WHERE d.run_id = r.id) +
      (SELECT COUNT(*) FROM outbound_deliveries d WHERE d.run_id = r.id AND d.state = 'sent')) AS sent,
    ((SELECT COUNT(*) FROM outbound_deliveries d WHERE d.run_id = r.id AND d.state = 'failed') +
      (SELECT COUNT(*) FROM sms_relay_outbox d WHERE d.run_id = r.id AND d.state = 'failed')) AS failed,
    ((SELECT COUNT(*) FROM outbound_deliveries d WHERE d.run_id = r.id AND d.state = 'skipped') +
      (SELECT COUNT(*) FROM sms_relay_outbox d WHERE d.run_id = r.id AND d.state = 'canceled')) AS skipped
    FROM sequence_runs r JOIN contacts p ON p.id = r.contact_id WHERE r.workspace_id = ? AND r.sequence_id = ?
    ORDER BY r.id DESC LIMIT 40`);
  const logChange = db.prepare('INSERT INTO sequence_history VALUES (?, ?, ?, ?, ?, ?)');
  const history = db.prepare(`SELECT h.revision, u.name AS editor, h.changed_at AS changedAt, h.changes
    FROM sequence_history h JOIN users u ON u.id = h.editor_id
    WHERE h.workspace_id = ? AND h.sequence_id = ? ORDER BY h.revision DESC LIMIT 50`);

  function shape(row, workspace, user) {
    const { paths: [primary, ...entryPaths], repeat, companyPriority } = pathsFor(row);
    const steps = JSON.parse(row.steps);
    const hasWebhook = steps.some(step => step.kind === 'webhook');
    return { id: row.id, name: row.name, state: row.state, revision: row.revision, updatedAt: row.updatedAt,
      trigger: { kind: row.kind, target: row.target, ...(row.entrySegment && { segment: row.entrySegment }) },
      primaryName: primary.name, entryPaths, repeat, companyPriority,
      steps: workspace.role === 'owner' ? steps : steps.map(step => step.kind === 'webhook' ? { ...step, endpoint: '' } : step),
      stopOnReply: Boolean(row.stopOnReply),
      exitSegment: row.exitSegment || '', exitError: row.exitError,
      afterSequence: row.afterSequence, goal: row.goalEvent ? { event: row.goalEvent, days: row.goalDays } : null,
      triggerError: row.triggerError, entered: row.entered, running: row.running, completed: row.completed, sent: row.sent,
      failed: row.failed, skipped: row.skipped,
      canEdit: workspace.role === 'owner' || row.author === user && !hasWebhook };
  }

  async function read(workspace, user, id) {
    const row = await find.get(workspace.id, id);
    if (!row) fail(404, 'Sequence not found.');
    return { sequence: shape(row, workspace, user), activity: await activity.all(workspace.id, id),
      webhookResults: await webhooks.results(workspace.id, id),
      history: (await history.all(workspace.id, id)).map(entry => ({ ...entry, changes: JSON.parse(entry.changes) })) };
  }

  async function editable(workspace, user, id, revision) {
    const row = await find.get(workspace.id, id);
    if (!row) fail(404, 'Sequence not found.');
    if (workspace.role !== 'owner' && row.author !== user) fail(403, 'Only the sequence creator or a workspace owner can change it.');
    if (workspace.role !== 'owner' && JSON.parse(row.steps).some(step => step.kind === 'webhook'))
      fail(403, 'Only a workspace owner can change a sequence with webhook actions.');
    if (revision !== row.revision) fail(412, 'This sequence changed. Reopen it to load the latest version.');
    return row;
  }

  async function save(workspace, user, id, input) {
    const config = configuration(input);
    return transaction(async () => {
      const row = id === undefined ? null : (await editable(workspace, user, id, input.revision));
      if (row?.state === 'live') fail(409, 'Pause this sequence before editing.');
      for (const step of config.plan.filter(step => step.kind === 'webhook')) {
        if (workspace.role !== 'owner') fail(403, 'Only workspace owners can configure webhook actions.');
        if (workspace.environment === 'developer') fail(409, 'Outbound webhooks are disabled in developer workspaces.');
        webhooks.validate(step, false);
      }
      const now = Date.now();
      const triggers = [{ kind: config.kind, target: config.target, segment: config.entrySegment },
        ...(config.options.paths ?? []).map(path => path.trigger)];
      for (const trigger of triggers) {
        const segment = trigger.kind === 'event' ? trigger.segment : trigger.target;
        if (segment) await contacts.segmentFilterFor(workspace.id, segment, now);
      }
      if (config.exitSegment) await contacts.segmentFilterFor(workspace.id, config.exitSegment, now);
      if (config.options.companyPriority) await companySegments.matcher(workspace.id, config.options.companyPriority.segmentId, now);
      for (const step of config.plan.filter(step => step.kind === 'sms' && step.topicId)) {
        if (!(await smsRelay.topic(workspace.id, step.topicId))) fail(422, 'Choose an available SMS consent topic.');
      }
      await validateDependency(workspace.id, id, config.afterSequence);
      await validateTags(workspace.id, config.plan);
      const changes = describeChanges(row, config);
      if (!changes.length) return read(workspace, user, id);
      const values = [config.name, config.kind, config.target, config.entrySegment, config.exitSegment, config.afterSequence,
        config.goalEvent, config.goalDays, JSON.stringify(config.plan), Number(config.stopOnReply), now, JSON.stringify(config.options)];
      const saved = row ? (await update.get(...values, workspace.id, id)) : (await insert.get(workspace.id, user, ...values));
      if (!saved) fail(409, 'A sequence already uses this name.');
      await logChange.run(workspace.id, saved.id, row ? row.revision + 1 : 1, user, now, JSON.stringify(changes));
      return read(workspace, user, saved.id);
    });
  }

  async function validateDependency(workspace, id, required) {
    const visited = new Set([id]);
    while (required !== null) {
      if (visited.has(required)) fail(422, 'Sequence prerequisites cannot form a loop.');
      const row = await findDependency.get(workspace, required);
      if (!row) fail(422, 'Choose a prerequisite from this workspace.');
      visited.add(required);
      required = row.next;
    }
  }

  async function validateTags(workspace, steps) {
    for (const step of steps) {
      if (step.kind !== 'tag') continue;
      const tag = await tags.read(workspace, step.tagId);
      if (!tag || (tag.archived && step.action === 'add')) fail(422, 'Choose an available tag for each tag action.');
    }
  }

  async function setState(workspace, user, id, { state, revision }, now = Date.now()) {
    if (!['live', 'paused'].includes(state)) fail(400, 'Choose Live or Paused.');
    return transaction(async () => {
      const row = await editable(workspace, user, id, revision);
      if (row.state === state) return read(workspace, user, id);
      if (state === 'paused' && row.state === 'draft') fail(409, 'This draft has not gone live.');
      const { paths, advanced, companyPriority } = pathsFor(row);
      if (state === 'live') {
        const steps = JSON.parse(row.steps);
        for (const step of steps) {
          if (step.kind === 'branch') await contacts.segmentFilterFor(workspace.id, step.segment, now);
          if (isMessage(step) && step.audienceSegment) await contacts.segmentFilterFor(workspace.id,step.audienceSegment,now);
        }
        await validateTags(workspace.id, steps);
        const messages = steps.filter(isMessage);
        const webhookSteps = steps.filter(step => step.kind === 'webhook');
        if (workspace.environment === 'developer' && (webhookSteps.length || messages.some(step => step.kind !== 'message')))
          fail(409, 'Email, SMS, and outbound webhooks are disabled in developer workspaces.');
        if (!row.target || (!messages.length && !webhookSteps.length) || messages.some(step => !step.body || (step.kind === 'email' && !step.subject)))
          fail(400, 'Choose a trigger and complete every message step.');
        for (const step of webhookSteps) webhooks.validate(step, true);
        reachableSteps(steps, paths);
        if (outbound.email.mode === 'unavailable' && messages.some(step => step.kind === 'email'))
          fail(409, 'Connect an email sender before starting this sequence.');
        const smsSteps = messages.filter(step => step.kind === 'sms');
        if (smsSteps.length && !(await smsRelay.sender(workspace.id))) fail(409, 'Connect an SMS relay before starting this sequence.');
        for (const step of smsSteps) {
          if (!(await smsRelay.topic(workspace.id, step.topicId))) fail(422, 'Choose an available SMS consent topic.');
        }
        for (const { trigger } of paths) {
          const segment = trigger.kind === 'segment' ? trigger.target : trigger.segment;
          if (segment) await contacts.segmentFilterFor(workspace.id, segment, now);
        }
        if (row.exitSegment) await contacts.segmentFilterFor(workspace.id, row.exitSegment, now);
        if (companyPriority) await companySegments.matcher(workspace.id, companyPriority.segmentId, now);
        if (row.pausedAt !== null) {
          const elapsed = Math.max(0, now - row.pausedAt);
          await shiftDue.run(elapsed, elapsed, id);
        }
      }
      // Enroll arrivals that were recorded before pausing, even if the worker has not seen them yet.
      if (state === 'paused' && !advanced && row.kind === 'event' && !row.entrySegment && !row.exitSegment && !row.afterSequence) {
        let queued;
        do {
          queued = await eventBatch.all(row.workspace, row.target, row.cursor, batch);
          await enrollContacts(row, paths[0], queued.map(event => event.contact), now, { slot: 0 });
          if (queued.length) row.cursor = queued.at(-1).id;
        } while (queued.length === batch);
      }
      const cursor = state === 'live' ? (await newestEvent.get()).id : row.cursor;
      await changeState.run(state, cursor, state === 'paused' ? now : null, now, state === 'live' ? now : null, workspace.id, id);
      const action = state === 'paused' ? 'Paused sequence' : row.state === 'draft' ? 'Set sequence live' : 'Resumed sequence';
      await logChange.run(workspace.id, id, row.revision + 1, user, now, JSON.stringify([action]));
      return read(workspace, user, id);
    });
  }

  async function changeLiveWait(workspace, user, id, input, now = Date.now()) {
    const { index, revision, amount, unit } = input;
    if (!Number.isSafeInteger(index) || index < 0 || !validDelay(input)) fail(400, 'Choose a delay from 1 to 365 units.');
    return transaction(async () => {
      const row = await editable(workspace, user, id, revision);
      if (row.state !== 'live') fail(409, 'Adjust the delay through the sequence editor.');
      const steps = JSON.parse(row.steps);
      const previous = steps[index];
      if (previous?.kind !== 'delay') fail(400, 'Choose a relative wait step.');
      if (previous.amount === amount && previous.unit === unit) return read(workspace, user, id);
      const updated = { kind: 'delay', amount, unit };
      steps[index] = updated;
      const plan = JSON.stringify(steps);
      const after = index + 1;
      await replaceLivePlan.run(plan, now, id);
      await replaceRunDelays.run(plan, after, now, delayLength(updated) - delayLength(previous),
        workspace.id, id, row.steps, after, after, now);
      await logChange.run(workspace.id, id, row.revision + 1, user, now, JSON.stringify(['Changed the wait at step ' + after]));
      return read(workspace, user, id);
    });
  }

  async function enrollMatches(id, now, scanSegments) {
    return transaction(async () => {
      const row = await findLive.get(id);
      if (!row) return false;
      const { paths, repeat, advanced, companyPriority } = pathsFor(row);
      if (!advanced && row.kind === 'event') {
        if (row.entrySegment || row.exitSegment || row.afterSequence) return false;
        const events = await eventBatch.all(row.workspace, row.target, row.cursor, batch);
        if (events.length) await markEvents.run(events.at(-1).id, row.id);
        return enrollContacts(row, paths[0], events.map(event => event.contact), now, { slot: 0 });
      }
      const segmentPaths = paths.filter(path => path.trigger.kind === 'segment');
      if (!scanSegments || !segmentPaths.length) return false;
      const window = entryWindow(repeat, now, row.entryStartedAt);
      if (!window) return false;
      const exclusions = await exitMembership(row, now);
      if (exclusions === null) return false;
      let changed = false;
      let problem = null;
      for (const path of segmentPaths) {
        try {
          let after = 0;
          while (true) {
            const candidates = (await contacts.newSequenceMembers(row.workspace, path.trigger.target, row.id, now, batch,
              exclusions, row.afterSequence, { ...window, key: path.key, after })).map(contact => contact.id);
            const added = await enrollContacts(row, path, candidates, now, window, undefined, companyPriority);
            if (added) changed = true;
            if (added || !companyPriority || candidates.length < batch) break;
            after = candidates.at(-1);
          }
        } catch (error) {
          if (![400, 422].includes(error.status)) throw error;
          problem ??= advanced ? `${path.name} · ${error.message}` : error.message;
        }
      }
      if (row.triggerError !== problem) await markError.run(problem, row.id);
      return changed || row.triggerError !== problem;
    });
  }

  async function enrollContacts(row, path, candidates, now, window, exclusions, priority) { return transaction(async () => {
    if (exclusions === null) return false;
    const excluded = exclusions && db.prepare('SELECT 1 WHERE ? IN (' + exclusions.sql + ')');
    const goalCursor = row.goalEvent ? (await newestEvent.get()).id : null;
    const eligibleCompany = priority && (await companySegments.matcher(row.workspace, priority.segmentId, now));
    let changed = false;
    for (const contact of candidates) {
      if ((await excluded?.get(contact, ...exclusions.args))) continue;
      const previous = await lastEntry.get(row.workspace, row.id, contact, path.key);
      if (previous && (window.fixed ? previous.slot === window.slot : window.minimum === undefined || previous.startedAt > window.minimum)) continue;
      const company = eligibleCompany && highestCompany((await companies.linked(row.workspace, contact)).filter(eligibleCompany), priority.rules);
      if (priority && !company) continue;
      const added = await enroll.run(row.workspace, row.id, contact, row.steps, row.stopOnReply,
        now, now, row.goalEvent, row.goalDays, goalCursor, path.start, path.key, path.name, window.slot, company ? JSON.stringify(company) : null);
      changed ||= added.changes > 0;
    }
    return changed;
  }); }

  // Evaluate entry rules in the same transaction that records a new event.
  async function onEventRecorded(workspace, contact, name, now) { return transaction(async () => {
    for (const row of (await eventSequences.all({ workspace, name }))) {
      const { paths, repeat, advanced, companyPriority } = pathsFor(row);
      if (!advanced && !row.entrySegment && !row.exitSegment && !row.afterSequence) continue;
      if (row.afterSequence && !(await finishedPrerequisite.get(workspace, row.afterSequence, contact))) continue;
      const window = entryWindow(repeat, now, row.entryStartedAt);
      const exclusions = await exitMembership(row, now);
      if (!window || exclusions === null) continue;
      let problem = null;
      for (const path of paths.filter(path => path.trigger.kind === 'event' && path.trigger.target === name)) {
        try {
          if (!path.trigger.segment || (await contacts.matchesSegmentContact(workspace, path.trigger.segment, contact, now)))
            await enrollContacts(row, path, [contact], now, window, exclusions, companyPriority);
        } catch (error) {
          if (![400, 422].includes(error.status)) throw error;
          problem ??= advanced ? `${path.name} · ${error.message}` : error.message;
        }
      }
      if (row.triggerError !== problem) await markError.run(problem, row.id);
    }
  }); }

  async function exitMembership(row, now) {
    if (!row.exitSegment) return undefined;
    let matches;
    let problem = null;
    try {
      matches = await contacts.segmentMembers(row.workspace, row.exitSegment, now);
    } catch (error) {
      if (![400, 422].includes(error.status)) throw error;
      problem = 'Exit audience: ' + error.message;
    }
    if (row.exitError !== problem) await markExitError.run(problem, row.id);
    return matches || null;
  }

  async function stopMatchingRuns(row, members, now, contact = null) { return transaction(async () => {
    const restriction = contact === null ? '' : ' AND contact_id = ?';
    const update = db.prepare(`UPDATE sequence_runs SET state = 'stopped', finished_at = ?, exit_reason = 'segment'
      WHERE workspace_id = ? AND sequence_id = ? AND state = 'running'
      AND contact_id IN (${members.sql})${restriction}`);
    const count = (await update.run(now, row.workspace, row.id, ...members.args, ...(contact === null ? [] : [contact]))).changes;
    if (count) await cancelExited.run(row.workspace, row.workspace, row.id);
    return count > 0;
  }); }

  // Runs within the same transaction as the email claim.
  async function checkEmailRun(id, now) {
    const rule = await runExitRule.get(id);
    return checkRun(rule, now);
  }

  async function checkRun(rule, now) { return transaction(async () => {
    if (!rule?.exitSegment) return Boolean(rule);
    const membership = await exitMembership(rule, now);
    return Boolean(membership && !(await stopMatchingRuns(rule, membership, now, rule.contact)));
  }); }

  async function checkSmsRun(id, index, now) { return transaction(async () => {
    const rule = await runExitRule.get(id);
    if (rule?.next !== index || !(await checkRun(rule, now))) return false;
    const { audienceSegment } = JSON.parse(rule.steps)[index];
    if (!audienceSegment) return true;
    try {
      return await contacts.matchesSegmentContact(rule.workspace, audienceSegment, rule.contact, now);
    } catch (error) {
      if (![400, 422].includes(error.status)) throw error;
      return false;
    }
  }); }

  async function tick(now = Date.now(), scanSegments = true) {
    const inbox = new Set();
    const changed = new Set();
    const enabled = await live.all();
    if (!enabled.length) return { inbox, changed };
    for (const { id, workspace } of enabled) {
      if ((await enrollMatches(id, now, scanSegments))) changed.add(workspace);
    }
    await transaction(async () => {
      for (const rule of (await exitRules.all())) {
        const members = await exitMembership(rule, now);
        if ((members && (await stopMatchingRuns(rule, members, now))) || Boolean(rule.exitError) !== !members)
          changed.add(rule.workspace);
      }
      for (const workspace of new Set(enabled.map(row => row.workspace))) {
        if ((await smsRelay.refreshSequences(workspace))) changed.add(workspace);
      }
      runs: for (const run of (await dueRuns.all(now, batch))) {
        const steps = JSON.parse(run.steps);
        const company = run.companySnapshot && JSON.parse(run.companySnapshot);
        let next = run.next;
        let dueAt = now;
        let waitingSince = run.eligibilitySince;
        while (next < steps.length) {
          const step = steps[next++];
          if (step.kind === 'delay') {
            dueAt = now + delayLength(step);
            break;
          }
          if (step.kind === 'wait-until') {
            if (step.at <= now) continue;
            dueAt = step.at;
            break;
          }
          if (step.kind === 'tag') {
            const error = await tags.applyToContact(run.workspace, run.contact, step.tagId, step.action, now);
            if (error) {
              await failAction.run(error, now, run.id);
              changed.add(run.workspace);
              continue runs;
            }
            continue;
          }
          if (step.kind === 'end') {
            next = steps.length;
            break;
          }
          if (step.kind === 'branch') {
            try {
              next = (await contacts.matchesSegmentContact(run.workspace, step.segment, run.contact, now))
                ? step.match : step.otherwise;
            } catch (error) {
              if (![400, 422].includes(error.status)) throw error;
              await failAction.run('branch_unavailable', now, run.id);
              changed.add(run.workspace);
              continue runs;
            }
            continue;
          }
          if (step.kind === 'email-open') {
            const start = waitingSince ?? now;
            const deadline = start + delayLength(step);
            const observed = (await openedEmail.get(run.workspace, run.id, step.source))?.openedAt;
            if (observed !== undefined && observed <= Math.min(now, deadline)) next = step.match;
            else if (now >= deadline) next = step.otherwise;
            else {
              await park.run(next - 1, Math.min(now + eligibilityPoll, deadline), start, run.id);
              if (waitingSince === null) changed.add(run.workspace);
              continue runs;
            }
            waitingSince = null;
            continue;
          }
          if (step.kind === 'experiment') {
            const position=next-1;
            const draw=createHash('sha256').update([run.workspace,run.sequence,run.contact,position].join(':')).digest().readUInt32BE()%100;
            const [a,b]=step.paths;
            const arm=draw<a.percent ? 0 : draw<a.percent+b.percent ? 1 : 2;
            await addExperiment.run(run.id,position,arm);
            next=step.paths[arm].destination;
            continue;
          }
          if (step.kind === 'webhook') {
            const outcome = await webhooks.stepStatus(run, next - 1, step, company, now);
            if (outcome === 'sent') continue;
            if (outcome === 'failed' || outcome === 'canceled') {
              await failAction.run('webhook_failed', now, run.id);
              changed.add(run.workspace);
              continue runs;
            }
            next--;
            break;
          }
          let matches = true;
          try {
            if (step.audienceSegment) matches = await contacts.matchesSegmentContact(run.workspace, step.audienceSegment, run.contact, now);
          } catch (error) {
            if (![400, 422].includes(error.status)) throw error;
            if (step.kind === 'email') await outbound.skipSequenceEmail(run.id, next - 1);
            await failAction.run('branch_unavailable', now, run.id);
            changed.add(run.workspace);
            continue runs;
          }
          if (step.waitFor) {
            const start = waitingSince ?? now;
            const deadline = start + delayLength(step.waitFor);
            if (now >= deadline) {
              await failAction.run('eligibility_expired', now, run.id);
              changed.add(run.workspace);
              continue runs;
            }
            const last = step.waitFor.mode === 'online' ? (await seen.get(run.workspace, run.contact))?.at : now;
            if (!matches || last === undefined || last > now || now - last > presenceLifetime) {
              await park.run(next - 1, Math.min(now + eligibilityPoll, deadline), start, run.id);
              if (waitingSince === null) changed.add(run.workspace);
              continue runs;
            }
            waitingSince = null;
          } else if (!matches) {
            if (step.kind === 'email') await outbound.skipSequenceEmail(run.id, next - 1);
            continue;
          }
          if (step.kind === 'email') {
            if ((await outbound.sequenceEmail(run.workspace, run.contact, run.id, next - 1, now))) {
              next--;
              break;
            }
            continue;
          }
          if (step.kind === 'sms') {
            const body = await outbound.renderSequenceCopy(run.workspace, run.contact, step.body, company);
            const state = await smsRelay.sequenceStep(run, next - 1, step.topicId, body);
            if (state === 'queued') {
              next--;
              break;
            }
            continue;
          }
          const body = step.audienceSegment || company ? (await outbound.renderSequenceCopy(run.workspace, run.contact, step.body, company)) : step.body;
          if (!body.trim()) continue;
          const message = await deliver(run.workspace, run.contact, run.name, body, new Date(now).toISOString());
          await addDelivery.run(run.id, next - 1, message);
          inbox.add(run.workspace);
        }
        const done = dueAt === now && next === steps.length;
        await progress.run(next, dueAt, done ? 'completed' : 'running', done ? now : null, run.id);
        changed.add(run.workspace);
      }
    });
    return { inbox, changed };
  }

  return {
    list: async (workspace, user) => (await list.all(workspace.id)).map(row => shape(row, workspace, user)),
    read, save, setState, changeLiveWait, tick, onEventRecorded, checkEmailRun, checkSmsRun, report: openSequenceReports(db),
    messengerPresence,
    stopOnReply: async (workspace, contact, now, run = null) => (await stop.run(now, workspace, contact, run, run)).changes > 0,
  };
}
