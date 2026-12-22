const dayMs = 86_400_000;
const minuteMs = 60_000;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const defaults = { timezone: 'UTC', expectedMinutes: 60,
  days: [null, ['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00'], null] };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function formatter(timezone) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function localMinute(format, instant) {
  const parts = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

function actualMinute(format, civilMinute, end) {
  const candidates = [-dayMs, dayMs].map(delta => {
    const sample = civilMinute + delta;
    const instant = civilMinute - (localMinute(format, sample) - sample);
    return { instant, local: localMinute(format, instant) };
  });
  const matches = candidates.filter(candidate => candidate.local === civilMinute).map(candidate => candidate.instant);
  if (matches.length) return end ? Math.max(...matches) : Math.min(...matches);
  return candidates.filter(candidate => candidate.local > civilMinute).sort((a, b) => a.local - b.local)[0]?.instant;
}

function* intervals(schedule, now) {
  const format = formatter(schedule.timezone);
  const local = new Date(localMinute(format, now));
  local.setUTCHours(0, 0, 0, 0);
  for (let offset = 0; ; offset++) {
    const calendarDay = new Date(local.getTime() + offset * dayMs);
    const range = schedule.days[calendarDay.getUTCDay()];
    if (!range) continue;
    const [start, finish] = range.map(time => {
      const [hours, minutes] = time.split(':').map(Number);
      return calendarDay.getTime() + (hours * 60 + minutes) * minuteMs;
    });
    const open = actualMinute(format, start, false);
    const close = actualMinute(format, finish, true);
    if (open < close) yield [open, close];
  }
}

export function addWorkingTime(schedule, now, duration) {
  if (!schedule) return now + duration;
  for (const [open, close] of intervals(schedule, now)) {
    const start = Math.max(open, now);
    if (start >= close) continue;
    const available = close - start;
    if (duration <= available) return start + duration;
    duration -= available;
  }
}

export function workingTimeBetween(schedule, from, to) {
  if (to <= from) return 0;
  if (!schedule) return to - from;
  let total = 0;
  for (const [open, close] of intervals(schedule, from)) {
    if (open >= to) break;
    total += Math.max(0, Math.min(close, to) - Math.max(open, from));
    if (close >= to) break;
  }
  return total;
}

/**
 * @param {ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>} inboxTeams
 * @param {import('./db.mjs').Database} db
 */
export function openOfficeHours(db, inboxTeams) {
  const lookup = db.prepare('SELECT schedule FROM office_hours WHERE workspace_id = ? AND team_scope = ?');
  const update = db.prepare(`INSERT INTO office_hours(workspace_id, team_scope, schedule) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, team_scope) DO UPDATE SET schedule = excluded.schedule`);
  const erase = db.prepare('DELETE FROM office_hours WHERE workspace_id = ? AND team_scope = ?');
  const specific = async (workspace, scope) => JSON.parse((await lookup.get(workspace, scope))?.schedule || 'null');

  async function validateScope(workspace, team) {
    if (team !== 0 && (!Number.isSafeInteger(team) || !(await inboxTeams.name(workspace, team))))
      fail(404, 'Team inbox not found.');
  }

  async function read(workspace, team) {
    await validateScope(workspace, team);
    const inherited = team ? (await specific(workspace, 0)) : null;
    return { own: await specific(workspace, team), defaults: inherited || defaults, hasWorkspaceSchedule: Boolean(inherited) };
  }

  async function save(workspace, team, schedule) {
    await validateScope(workspace, team);
    if (schedule === null) {
      await erase.run(workspace, team);
      return read(workspace, team);
    }
    const { timezone, days, expectedMinutes } = schedule ?? {};
    if (typeof timezone !== 'string' || !/^(?:[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+|UTC)$/.test(timezone) || timezone.length > 100)
      fail(400, 'Enter an IANA timezone, such as America/Los_Angeles.');
    try { formatter(timezone); } catch { fail(400, 'Choose a valid timezone.'); }
    if (!Number.isSafeInteger(expectedMinutes) || expectedMinutes < 1 || expectedMinutes > 10080)
      fail(400, 'Enter an expected reply time from 1 to 10,080 minutes.');
    if (!Array.isArray(days) || days.length !== 7 || days.every(range => range === null) || days.some(range =>
      range !== null && (!Array.isArray(range) || range.length !== 2 ||
        range.some(time => typeof time !== 'string' || !clockPattern.test(time)) || range[0] >= range[1])))
      fail(400, 'Set at least one day with a start time before its end time.');
    const message = schedule.outOfOfficeMessage === undefined
      ? (await specific(workspace, team))?.outOfOfficeMessage ?? '' : schedule.outOfOfficeMessage;
    if (typeof message !== 'string' || message.trim().length > 600)
      fail(400, 'Enter an out-of-office message of up to 600 characters.');
    const outOfOfficeMessage = message.trim();
    await update.run(workspace, team, JSON.stringify({ timezone, days, expectedMinutes, ...(outOfOfficeMessage && { outOfOfficeMessage }) }));
    return read(workspace, team);
  }

  const effective = async (workspace, team) => (team && (await specific(workspace, team))) || specific(workspace, 0);

  async function expectation(workspace, team, now = Date.now()) {
    const schedule = await effective(workspace, team);
    if (!schedule) return null;
    const availableAt = addWorkingTime(schedule, now, 0);
    const { expectedMinutes, outOfOfficeMessage } = schedule;
    if (!(availableAt > now)) return { expectedMinutes };
    return { expectedMinutes, nextOpening: new Date(availableAt).toISOString(), ...(outOfOfficeMessage && { outOfOfficeMessage }) };
  }

  return { read, save, effective, expectation };
}
