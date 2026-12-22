const pageSize = 25;
const formatStep = { message: 'In-app message', email: 'Email', sms: 'SMS' };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openSequenceReports(db) {
  const sequence = db.prepare('SELECT name, steps, goal_event AS goalEvent FROM sequences WHERE workspace_id = ? AND id = ?');
  const goalMet = `r.goal_event IS NOT NULL AND (
    EXISTS (SELECT 1 FROM sequence_deliveries d WHERE d.run_id = r.id) OR
    EXISTS (SELECT 1 FROM outbound_deliveries d WHERE d.run_id = r.id AND d.state = 'sent')
  ) AND EXISTS (
    SELECT 1 FROM contact_events e WHERE e.workspace_id = r.workspace_id AND e.contact_id = r.contact_id
    AND e.event_name = r.goal_event AND e.id > r.goal_event_cursor
    AND e.occurred_at >= r.started_at / 1000
    AND e.occurred_at <= (r.started_at + r.goal_days * 86400000) / 1000
  )`;
  const summary = db.prepare(`SELECT
    SUM(CASE r.state WHEN 'completed' THEN 1 ELSE 0 END) AS finished,
    SUM(CASE r.state WHEN 'stopped' THEN 1 ELSE 0 END) AS exited,
    COUNT(CASE WHEN r.goal_event IS NOT NULL THEN 1 END) AS goalEnabled,
    COUNT(CASE WHEN ${goalMet} THEN 1 END) AS converted
    FROM sequence_runs r WHERE r.workspace_id = ? AND r.sequence_id = ?`);
  // Existing runs keep their original steps. Compare the snapshot at this
  // position so an edited message doesn't inherit the old message's results.
  const snapshot = `r.workspace_id = ? AND r.sequence_id = ? AND json_extract(r.steps, ?) = json(?)`;
  const arms = db.prepare(`SELECT p.arm,COUNT(*) AS assigned,COUNT(CASE WHEN ${goalMet} THEN 1 END) AS converted
    FROM sequence_experiment_paths p JOIN sequence_runs r ON r.id=p.run_id
    WHERE p.step_index=? AND ${snapshot} GROUP BY p.arm`);
  const processed = 'r.next_step > ?';
  const pending = "r.next_step = ? AND r.state = 'running'";
  const counts = db.prepare(`SELECT
    COUNT(CASE WHEN ${pending} THEN 1 END) AS pending,
    COUNT(CASE WHEN ${processed} AND (a.message_id IS NOT NULL OR e.state IN ('sent', 'failed', 'skipped') OR
      s.state IN ('failed', 'canceled')) THEN 1 END) AS completed,
    COUNT(CASE WHEN a.message_id IS NOT NULL OR e.state = 'sent' THEN 1 END) AS sent
    FROM sequence_runs r
    LEFT JOIN sequence_deliveries a ON a.run_id = r.id AND a.step_index = ?
    LEFT JOIN outbound_deliveries e ON e.run_id = r.id AND e.step_index = ?
    LEFT JOIN sms_relay_outbox s ON s.run_id = r.id AND s.step_index = ?
    WHERE ${snapshot}`);
  const people = `SELECT r.id AS runId, p.id AS contactId, p.name, r.state, r.entry_label AS entryName, r.exit_reason AS exitReason, r.started_at AS startedAt,
    r.finished_at AS finishedAt
    FROM sequence_runs r JOIN contacts p ON p.workspace_id = r.workspace_id AND p.id = r.contact_id`;
  const stepCohort = new Map([
    ['pending', db.prepare(`${people} WHERE ${snapshot} AND ${pending} ORDER BY r.id LIMIT ? OFFSET ?`)],
    ['completed', db.prepare(`${people} WHERE ${snapshot} AND ${processed} AND (
      EXISTS (SELECT 1 FROM sequence_deliveries a WHERE a.run_id = r.id AND a.step_index = ?) OR
      EXISTS (SELECT 1 FROM outbound_deliveries e WHERE e.run_id = r.id AND e.step_index = ? AND e.state IN ('sent', 'failed', 'skipped')) OR
      EXISTS (SELECT 1 FROM sms_relay_outbox s WHERE s.run_id = r.id AND s.step_index = ? AND s.state IN ('failed', 'canceled'))
    ) ORDER BY r.id LIMIT ? OFFSET ?`)],
  ]);
  const outcomeCohort = db.prepare(`${people} WHERE r.workspace_id = ? AND r.sequence_id = ?
    AND r.state = ? ORDER BY r.id LIMIT ? OFFSET ?`);
  const goalCohort = db.prepare(`${people} WHERE r.workspace_id = ? AND r.sequence_id = ?
    AND ${goalMet} ORDER BY r.id LIMIT ? OFFSET ?`);

  return async function report(workspace, id, query = new URLSearchParams()) {
    const row = await sequence.get(workspace, id);
    if (!row) fail(404, 'Sequence not found.');
    const plan = JSON.parse(row.steps);
    const blocks = [];
    const experiments = [];
    const args = index => [workspace, id, '$[' + index + ']', JSON.stringify(plan[index])];
    for (const [index, step] of plan.entries()) {
      if (step.kind === 'experiment') {
        const groups=new Map((await arms.all(index,...args(index))).map(group=>[group.arm,group]));
        experiments.push({index,paths:step.paths.map((path,arm)=>({percent:path.percent,
          assigned:groups.get(arm)?.assigned||0,converted:groups.get(arm)?.converted||0}))});
      }
      if (!formatStep[step.kind]) continue;
      blocks.push({ index, type: formatStep[step.kind], description: step.subject || step.body.slice(0, 90),
        ...await counts.get(index, index, index, index, index, ...args(index)) });
    }
    const outcomes = await summary.get(workspace, id);
    const result = { name: row.name, blocks, experiments, finished: outcomes.finished || 0, exited: outcomes.exited || 0,
      goal: row.goalEvent || outcomes.goalEnabled ? { converted: outcomes.converted, eligible: outcomes.goalEnabled } : null };
    if (!query.has('cohort')) return result;
    const cohort = query.get('cohort');
    const page = Number(query.get('page') ?? '1');
    if (!Number.isSafeInteger(page) || page < 1 || page > Math.floor(Number.MAX_SAFE_INTEGER / pageSize))
      fail(400, 'Choose a valid page.');
    const paging = [pageSize, (page - 1) * pageSize];
    let records, total, label;
    if (stepCohort.has(cohort)) {
      const index = Number(query.get('step') ?? '-1');
      const block = blocks.find(item => item.index === index);
      if (!block) fail(400, 'Choose a message step.');
      const indexes = cohort === 'completed' ? [index, index, index, index] : [index];
      records = await stepCohort.get(cohort).all(...args(index), ...indexes, ...paging);
      total = block[cohort];
      label = 'Step ' + (index + 1) + ' · ' + (cohort === 'pending' ? 'Waiting' : 'Completed step');
    } else if (cohort === 'converted') {
      records = await goalCohort.all(workspace, id, ...paging);
      total = outcomes.converted;
      label = 'Reached conversion goal';
    } else {
      if (!['finished', 'exited'].includes(cohort)) fail(400, 'Choose a cohort.');
      records = await outcomeCohort.all(workspace, id, cohort === 'finished' ? 'completed' : 'stopped', ...paging);
      total = result[cohort];
      label = cohort === 'finished' ? 'Finished sequence' : 'Exited sequence';
    }
    return { ...result, people: { page, pageSize, total, label, records } };
  };
}
