import { createHash } from 'node:crypto';

const elementKey = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const stepKey = /^[A-Za-z0-9_-]{1,40}$/;
const events = new Set(['page', 'element']);
const urlModes = new Set(['exact', 'prefix']);

export const websiteTrigger = event => events.has(event);

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function parseTarget(value) {
  if (typeof value !== 'string' || value.length > 1_000) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  return url;
}

export function readWebsiteTrigger(trigger) {
  if (!websiteTrigger(trigger.event)) return {};
  if (trigger.url != null && typeof trigger.url !== 'string' || (trigger.url?.length ?? 0) > 1_000)
    fail('Enter a website URL of up to 1,000 characters.');
  if (trigger.element != null && (typeof trigger.element !== 'string' || trigger.element.length > 60))
    fail('Enter a label for the website control.');
  const match = trigger.match ?? 'exact';
  if (!urlModes.has(match)) fail('Choose an exact URL or a path prefix.');
  const settings = { url: trigger.url?.trim() ?? '', match };
  if (trigger.event === 'element') return { ...settings, element: trigger.element?.trim() ?? '' };
  const dwellSeconds = trigger.dwellSeconds ?? 0;
  if (!Number.isSafeInteger(dwellSeconds) || dwellSeconds < 0 || dwellSeconds > 300)
    fail('Enter a page wait from 0 to 300 seconds.');
  if (dwellSeconds) settings.dwellSeconds = dwellSeconds;
  if (trigger.experiment == null) return settings;
  const { percent, holdout, entry } = trigger.experiment;
  if (!Number.isSafeInteger(percent) || percent < 1 || percent > 99 || typeof holdout !== 'boolean')
    fail('Choose a test allocation from 1 to 99 percent and a test type.');
  if (entry != null && (typeof entry !== 'string' || !stepKey.test(entry))) fail('Choose a starting step for the alternate path.');
  return { ...settings, experiment: { percent, holdout, entry: holdout ? null : entry ?? null } };
}

export function validateWebsiteTrigger(trigger) {
  if (!websiteTrigger(trigger.event)) return;
  if (trigger.channels.length !== 1 || trigger.channels[0] !== 'chat') fail('Website workflows need the Messenger channel.');
  if (!parseTarget(trigger.url)) fail('Enter a complete website URL without query parameters or a fragment.');
  if (trigger.event === 'element' && !elementKey.test(trigger.element)) fail('Use a control label with lower-case letters, numbers, hyphens or underscores.');
}

export function readWebsiteSignal(source, input) {
  const { event, path, element, route_id: routeId } = input ?? {};
  if (!websiteTrigger(event) || typeof path !== 'string' || !path.startsWith('/') || path.length > 1_000)
    fail('Send a valid website page.');
  if (event === 'element' && (typeof element !== 'string' || !elementKey.test(element))) fail('Send a valid website control label.');
  if (routeId != null && (typeof routeId !== 'string' || !/^[a-f0-9]{32}$/.test(routeId))) fail('Send a valid page visit identifier.');
  return { event, origin: source, path, element, routeId };
}

/**
 * @param {ReturnType<typeof import('./workflow-website.mjs').readWebsiteSignal>} signal
 */
export function matchesWebsite(trigger, signal) {
  if (trigger.event !== signal.event || (trigger.event === 'element' && trigger.element !== signal.element)) return false;
  const target = parseTarget(trigger.url);
  if (!target || target.origin !== signal.origin) return false;
  if (trigger.match === 'exact') return target.pathname === signal.path;
  const prefix = target.pathname.endsWith('/') ? target.pathname : target.pathname + '/';
  return target.pathname === signal.path || signal.path.startsWith(prefix);
}

export function websiteCohort(workflow, visitor, experiment) {
  if (!experiment) return 'original';
  const hash = createHash('sha256').update(workflow + ':' + visitor).digest();
  if (hash.readUInt32BE() % 100 >= experiment.percent) return 'original';
  return experiment.holdout ? 'holdout' : 'variant';
}

export function migrateWorkflowWebsite(db) {
  db.exec(`
    CREATE TABLE workflow_website_exposures (
      workflow_id INTEGER NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      participant TEXT NOT NULL,
      cohort TEXT NOT NULL CHECK (cohort IN ('original', 'variant', 'holdout')),
      workflow_run_id INTEGER REFERENCES workflow_runs(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (workflow_id, revision, participant)
    );
  `);
}

export function migrateWorkflowPageDwell(db) {
  db.exec(`CREATE TABLE workflow_page_waits (
    workflow_id INTEGER NOT NULL REFERENCES workflow_definitions(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    participant TEXT NOT NULL,
    route_key TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    PRIMARY KEY (workflow_id,revision,participant)
  );
  CREATE INDEX workflow_page_waits_age ON workflow_page_waits(started_at);`);
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openWorkflowWebsite(db) {
  const seen = db.prepare('SELECT 1 FROM workflow_website_exposures WHERE workflow_id=? AND revision=? AND participant=?');
  const record = db.prepare(`INSERT INTO workflow_website_exposures(workflow_id,revision,participant,cohort,workflow_run_id,created_at)
    VALUES (?,?,?,?,?,?)`);
  const counts = db.prepare(`SELECT cohort, count(*) AS visitors, count(workflow_run_id) AS started FROM workflow_website_exposures
    WHERE workflow_id=? AND revision=? GROUP BY cohort ORDER BY cohort`);
  const beginWait = db.prepare(`INSERT INTO workflow_page_waits(workflow_id,revision,participant,route_key,started_at)
    VALUES (?,?,?,?,?) ON CONFLICT(workflow_id,revision,participant) DO UPDATE SET route_key=excluded.route_key,
    started_at=CASE WHEN route_key=excluded.route_key THEN started_at ELSE excluded.started_at END RETURNING started_at AS startedAt`);
  const deleteWait = db.prepare('DELETE FROM workflow_page_waits WHERE workflow_id=? AND revision=? AND participant=?');
  const clearOldWaits = db.prepare('DELETE FROM workflow_page_waits WHERE started_at < ?');
  async function waitTime(id, revision, participant, signal, seconds, now) { return db.transaction(async () => {
    const routeKey = createHash('sha256').update(JSON.stringify([signal.origin,signal.path,signal.routeId])).digest('hex');
    const time = Date.parse(now);
    await clearOldWaits.run(time - 3_600_000);
    const { startedAt } = await beginWait.get(id, revision, participant, routeKey, time);
    const remaining = Math.max(0, startedAt + seconds * 1000 - time);
    if (!remaining) await deleteWait.run(id, revision, participant);
    return remaining;
  }); }
  return { seen: async (...args) => Boolean((await seen.get(...args))), record: (...args) => record.run(...args),
    counts: (id, revision) => counts.all(id, revision), waitTime };
}
