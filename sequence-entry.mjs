import { eventName } from './events.mjs';

const day = 86_400_000;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const spacingHours = { hours: 3_600_000, days: day };

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function entryTrigger(trigger) {
  if (!['event', 'segment'].includes(trigger?.kind) || typeof trigger.target !== 'string') fail('Choose a custom event or saved segment.');
  const target = trigger.target.trim();
  const segment = trigger.segment ?? '';
  if ((trigger.kind === 'segment' && target.length > 32) || typeof segment !== 'string' || segment.length > 32 ||
      (trigger.kind !== 'event' && segment)) fail('Choose a saved segment.');
  return { kind: trigger.kind, target: trigger.kind === 'event' && target ? eventName(target) : target,
    ...(segment.trim() && { segment: segment.trim() }) };
}

/**
 * @param {ReturnType<typeof import('./sequence-entry.mjs').entryTrigger>} trigger
 */
export function entryOptions({ primaryName = 'Primary entry', entryPaths = [], repeat = null }, trigger) {
  if (typeof primaryName !== 'string' || !primaryName.trim() || primaryName.length > 70 || !Array.isArray(entryPaths) || entryPaths.length > 8)
    fail('Name the primary path and use up to eight additional entry paths.');
  const seen = new Set(['main']);
  const paths = entryPaths.map(path => {
    const { key, name, start } = path ?? {};
    if (typeof key !== 'string' || !/^[a-z0-9-]{1,45}$/.test(key) || seen.has(key) ||
        typeof name !== 'string' || !name.trim() || name.length > 70 || (start !== null && (!Number.isSafeInteger(start) || start < 0 || start >= 20)))
      fail('Name each entry path and choose its first step.');
    seen.add(key);
    return { key, name: name.trim(), start, trigger: entryTrigger(path.trigger) };
  });
  let normalizedRepeat;
  if (repeat !== null) {
    if (paths.length) fail('Repeat entry requires a single starting path.');
    if (repeat?.mode === 'spacing' && Number.isSafeInteger(repeat.amount) && repeat.amount >= 1 && repeat.amount <= 365 && Object.hasOwn(spacingHours, repeat.unit))
      normalizedRepeat = { mode: 'spacing', amount: repeat.amount, unit: repeat.unit };
    else if (repeat?.mode === 'weekly' && trigger.kind === 'segment' && Number.isInteger(repeat.day) && repeat.day >= 0 && repeat.day <= 6 &&
        typeof repeat.time === 'string' && clock.test(repeat.time)) normalizedRepeat = { mode: 'weekly', day: repeat.day, time: repeat.time };
    else fail('Choose a repeat interval or a weekly time for a saved segment.');
  }
  return { ...(primaryName.trim() !== 'Primary entry' && { primaryName: primaryName.trim() }),
    ...(paths.length && { paths }), ...(normalizedRepeat && { repeat: normalizedRepeat }) };
}

export function pathsFor(row) {
  const options = JSON.parse(row.entryOptions);
  const primary = { key: 'main', name: options.primaryName ?? 'Primary entry', start: 0,
    trigger: { kind: row.kind, target: row.target, segment: row.entrySegment } };
  return { paths: [primary, ...(options.paths ?? [])], repeat: options.repeat ?? null, companyPriority: options.companyPriority ?? null,
    advanced: Boolean(options.paths?.length || options.repeat || options.companyPriority) };
}

export function entryWindow(repeat, now, activeSince) {
  if (!repeat) return { slot: 0 };
  if (repeat.mode === 'spacing') return { slot: now, minimum: now - repeat.amount * spacingHours[repeat.unit] };
  const [hours, minutes] = repeat.time.split(':').map(Number);
  const difference = (new Date(now).getUTCDay() - repeat.day + 7) % 7;
  const slot = (Math.floor(now / day) - difference) * day + (hours * 60 + minutes) * 60_000;
  if (slot < activeSince || slot > now || now >= slot + day) return null;
  return { slot, fixed: true };
}
