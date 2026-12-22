import { randomUUID } from 'node:crypto';

const retryGaps = [1_000, 3_000, 7_000];
const contactFields = ['contact_id', 'name', 'email', 'user_id', 'company_name', 'company_id'];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function webhookStep(step) {
  const { title, endpoint, fields } = step;
  if (typeof title !== 'string' || title.trim().length > 80 || typeof endpoint !== 'string' || endpoint.trim().length > 500 ||
      !Array.isArray(fields) || fields.length > 12) fail(400, 'Enter a webhook title, destination, and up to twelve fields.');
  const keys = new Set();
  const mappings = fields.map(mapping => {
    const { key, field } = mapping ?? {};
    if (typeof key !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,59}$/.test(key) || keys.has(key) || !contactFields.includes(field))
      fail(400, 'Give each webhook field a distinct JSON key and choose which contact detail to include.');
    keys.add(key);
    return { key, field };
  });
  return { kind: 'webhook', title: title.trim(), endpoint: endpoint.trim(), fields: mappings };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./webhook-delivery.mjs').configureWebhookDelivery>} delivery
 * @param {(...args: any[]) => Promise<any>} checkRun
 */
export function openSequenceWebhooks(db, transaction, delivery, checkRun) {
  const contact = db.prepare(`SELECT id AS contact_id, name, email, external_id AS user_id, store AS company_name
    FROM contacts WHERE workspace_id = ? AND id = ? AND archived_at IS NULL`);
  const byStep = db.prepare('SELECT state FROM sequence_webhook_jobs WHERE run_id = ? AND step_index = ?');
  const insert = db.prepare(`INSERT INTO sequence_webhook_jobs(workspace_id, run_id, step_index, delivery_key, endpoint, payload, due_at)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(run_id, step_index) DO NOTHING`);
  const due = db.prepare(`SELECT j.id, j.workspace_id AS workspace, j.run_id AS run, j.delivery_key AS key, j.endpoint, j.payload, j.attempts
    FROM sequence_webhook_jobs j JOIN sequence_runs r ON r.id=j.run_id AND r.workspace_id=j.workspace_id
    JOIN sequences s ON s.workspace_id=r.workspace_id AND s.id=r.sequence_id
    JOIN workspaces w ON w.id=j.workspace_id AND w.environment='live'
    WHERE j.state='queued' AND j.due_at<=? AND r.state='running' AND s.state='live' AND s.exit_error IS NULL
    ORDER BY j.due_at,j.id LIMIT 1`);
  const cancel = db.prepare(`UPDATE sequence_webhook_jobs AS job SET state='canceled', payload=NULL, finished_at=?
    WHERE state='queued' AND EXISTS (SELECT 1 FROM sequence_runs r WHERE r.id=job.run_id AND r.state<>'running')`);
  const lease = db.prepare("UPDATE sequence_webhook_jobs SET state='sending',claimed_at=?,attempts=attempts+1 WHERE id=?");
  const recover = db.prepare(`UPDATE sequence_webhook_jobs SET state=CASE WHEN attempts>=4 THEN 'failed' ELSE 'queued' END,
    finished_at=CASE WHEN attempts>=4 THEN CAST(? AS INTEGER) ELSE NULL END,
    payload=CASE WHEN attempts>=4 THEN NULL ELSE payload END,due_at=? WHERE state='sending' AND claimed_at < ?`);
  const finish = db.prepare(`UPDATE sequence_webhook_jobs SET state=$state,status=$status,due_at=$due,finished_at=$finished,
    payload=CASE WHEN $state='queued' THEN payload ELSE NULL END WHERE id=$id AND state='sending' AND claimed_at=$claimed`);
  const results = db.prepare(`SELECT j.id, j.step_index AS stepIndex, j.state, j.attempts, j.status, j.finished_at AS finishedAt, p.name
    FROM sequence_webhook_jobs j JOIN sequence_runs r ON r.id=j.run_id AND r.workspace_id=j.workspace_id
    JOIN contacts p ON p.workspace_id=j.workspace_id AND p.id=r.contact_id
    WHERE j.workspace_id=? AND r.sequence_id=? ORDER BY j.id DESC LIMIT 40`);

  function validate(step, ready) {
    if (ready && (!step.title || !step.endpoint || !step.fields.length)) fail(422, 'Complete the webhook title, destination and mapped fields.');
    if (step.endpoint && !delivery.accept(step.endpoint)) fail(400, 'Choose an approved HTTPS webhook destination.');
  }

  async function stepStatus(run, index, step, company, now) { return transaction(async () => {
    const existing = await byStep.get(run.id, index);
    if (existing) return existing.state;
    const person = await contact.get(run.workspace, run.contact);
    if (!person) return 'canceled';
    if (company) person.company_name = company.name;
    person.company_id = company?.externalId ?? null;
    const payload = Object.fromEntries(step.fields.map(({ key, field }) => [key, person[field] ?? null]));
    await insert.run(run.workspace, run.id, index, randomUUID(), step.endpoint, JSON.stringify(payload), now);
    return 'queued';
  }); }

  async function claim(now) {
    return transaction(async () => {
      await recover.run(now, now, now - 45_000);
      await cancel.run(now);
      const job = await due.get(now);
      if (!job || !(await checkRun(job.run, now))) return null;
      await lease.run(now, job.id);
      return { ...job, attempts: job.attempts + 1 };
    });
  }

  async function process(now = Date.now()) {
    const job = await claim(now);
    if (!job) return null;
    let status = null;
    try {
      status = await delivery.deliver(job.endpoint, job.payload, { 'X-Bettercom-Delivery': job.key, 'Idempotency-Key': job.key });
    } catch { /* Timeout or unreachable destination will be retried. */ }
    const sent = status >= 200 && status < 300;
    const gap = (status === null || status === 429 || status >= 500) && retryGaps[job.attempts - 1];
    await finish.run({ id: job.id, claimed: now, status, state: sent ? 'sent' : gap ? 'queued' : 'failed',
      due: now + (gap || 0), finished: gap ? null : now });
    return job.workspace;
  }

  return { validate, stepStatus, process, results: (workspace, sequence) => results.all(workspace, sequence) };
}
