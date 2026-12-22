import { readCsv } from './contact-import.mjs';
import { csvRows } from './csv.mjs';
import { forEachInOrder, mapInOrder } from './in-order.mjs';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;
const clockFormat = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const dateTimeFormat = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?Z?$/;
const statusValues = new Set(['active', 'away', 'call', 'wrap']);
const adherentAwayReasons = new Map([['on a call', 'call'], ['call wrap up', 'wrap'], ['call wrap-up', 'wrap']]);
const forecastColumns = ['workstream', 'hour_utc', 'expected'];
const scheduleColumns = ['teammate', 'activity', 'start_utc', 'end_utc'];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function nameOf(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80) fail(400, 'Enter a name from 1 to 80 characters.');
  return name;
}

function validId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function numeric(value, minimum, maximum, label) {
  if (!Number.isFinite(value) || value < minimum || value > maximum)
    fail(400, `Enter ${label} from ${minimum} to ${maximum}.`);
  return value;
}

function dateOnly(value) {
  const instant = dateFormat.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value)
    fail(400, 'Choose a valid UTC date.');
  return instant;
}

function dateTime(value) {
  const instant = typeof value === 'string' && dateTimeFormat.test(value)
    ? Date.parse(value.endsWith('Z') ? value : value + 'Z') : NaN;
  if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0, 10) !== value.slice(0, 10))
    fail(400, 'Enter a valid UTC date and time.');
  return instant;
}

function clockTime(value, allowMidnight = false) {
  if (allowMidnight && value === '24:00') return day;
  if (!clockFormat.test(value)) fail(400, 'Enter valid shift start and end times.');
  const [hours, minutes] = value.split(':').map(Number);
  return hours * hour + minutes * minute;
}

function span(start, end) {
  if (end <= start || end - start > day) fail(400, 'Enter an end time after the start and within 24 hours.');
  return [start, end];
}

function readImport(csv, required) {
  const { headers, rows } = readCsv(csv, 'data row');
  const keys = headers.map(header => header.toLowerCase());
  if (keys.length !== required.length || !required.every(key => keys.includes(key)))
    fail(400, 'Expected CSV columns ' + required.join(', ') + '.');
  return rows.flatMap((row, index) => {
    if (row.every(value => !value.trim())) return [];
    if (row.length !== keys.length) fail(400, `CSV row ${index + 2} has the wrong number of columns.`);
    return [{ index: index + 2, values: Object.fromEntries(keys.map((key, column) => [key, row[column].trim()])) }];
  });
}

/**
 * @param {(...args: any[]) => Promise<any>} read
 */
async function atRow(index, read) {
  try { return await read(); }
  catch (error) {
    if (error.status) error.message = `CSV row ${index}: ` + error.message;
    throw error;
  }
}

/**
 * @param {import('./db.mjs').Database} db
 */
function namedRows(db, table, fields) {
  const projection = ['id', 'name', ...fields].join(', ');
  const params = Array(fields.length + 2).fill('?').join(', ');
  const values = fields.map(field => field + ' = ?').join(', ');
  const list = db.prepare(`SELECT ${projection} FROM ${table} WHERE workspace_id = ? ORDER BY name, id`);
  const find = db.prepare(`SELECT ${projection} FROM ${table} WHERE workspace_id = ? AND id = ?`);
  const create = db.prepare(`INSERT OR IGNORE INTO ${table} (workspace_id, name, ${fields.join(', ')}) VALUES (${params})`);
  const update = db.prepare(`UPDATE OR IGNORE ${table} SET name = ?, ${values} WHERE workspace_id = ? AND id = ?`);
  async function save(workspace, id, name, data) {
    if (id === null) {
      const result = await create.run(workspace, name, ...data);
      if (!result.changes) fail(409, 'That name is already in use.');
      id = result.lastInsertRowid;
    } else {
      if (!(await find.get(workspace, id))) fail(404, 'This Workforce record is unavailable.');
      if (!(await update.run(name, ...data, workspace, id)).changes) fail(409, 'That name is already in use.');
    }
    return find.get(workspace, id);
  }
  return { list, find, save };
}

const minutesOf = (start, end) => (end - start) / minute;
const rounded = value => Math.round(value * 100) / 100;
const percentage = (part, total) => total ? rounded(100 * part / total) : null;
const iso = timestamp => new Date(timestamp).toISOString();

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkforce(db, transaction, accounts) {
  const streams = namedRows(db, 'workforce_streams', ['expected', 'productivity']);
  const activities = namedRows(db, 'workforce_activities', ['stream_id', 'productive']);
  const templates = namedRows(db, 'workforce_templates', ['pattern']);
  const shiftDetails = `SELECT s.id, s.user_id AS userId, s.activity_id AS activityId, s.starts_at AS startsAt,
    s.ends_at AS endsAt, s.source, u.name AS teammate, u.username, a.name AS activity, a.productive, a.stream_id AS streamId, w.name AS workstream
    FROM workforce_shifts s JOIN users u ON u.id = s.user_id
    JOIN workforce_activities a ON a.workspace_id = s.workspace_id AND a.id = s.activity_id
    LEFT JOIN workforce_streams w ON w.workspace_id = a.workspace_id AND w.id = a.stream_id`;
  const findShift = db.prepare(shiftDetails + ' WHERE s.workspace_id = ? AND s.id = ?');
  const teamShifts = db.prepare(shiftDetails + ' WHERE s.workspace_id = ? AND s.starts_at < ? AND s.ends_at > ? ORDER BY s.starts_at, u.name, s.id');
  const myShifts = db.prepare(shiftDetails + ' WHERE s.workspace_id = ? AND s.user_id = ? AND s.starts_at < ? AND s.ends_at > ? ORDER BY s.starts_at, s.id');
  const overlappingShift = db.prepare(`SELECT id, activity_id AS activityId, starts_at AS startsAt, ends_at AS endsAt
    FROM workforce_shifts WHERE workspace_id = ? AND user_id = ? AND starts_at < ? AND ends_at > ? AND id <> ? LIMIT 1`);
  const insertShift = db.prepare(`INSERT INTO workforce_shifts (workspace_id, user_id, activity_id, starts_at, ends_at, source)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const updateShift = db.prepare(`UPDATE workforce_shifts SET user_id = ?, activity_id = ?, starts_at = ?, ends_at = ?, source = 'manual'
    WHERE workspace_id = ? AND id = ?`);
  const deleteShift = db.prepare('DELETE FROM workforce_shifts WHERE workspace_id = ? AND id = ?');
  const hourOverrides = db.prepare('SELECT starts_at AS startsAt, expected FROM workforce_forecast_overrides WHERE workspace_id = ? AND stream_id = ? AND starts_at >= ? AND starts_at < ?');
  const setOverride = db.prepare(`INSERT INTO workforce_forecast_overrides (workspace_id, stream_id, starts_at, expected)
    VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, stream_id, starts_at) DO UPDATE SET expected = excluded.expected`);
  const removeOverride = db.prepare('DELETE FROM workforce_forecast_overrides WHERE workspace_id = ? AND stream_id = ? AND starts_at = ?');
  const latestStatus = db.prepare('SELECT status FROM workforce_status_events WHERE workspace_id = ? AND user_id = ? AND starts_at <= ? ORDER BY starts_at DESC LIMIT 1');
  const dayStatuses = db.prepare(`SELECT status, starts_at AS startsAt FROM workforce_status_events
    WHERE workspace_id = ? AND user_id = ? AND starts_at > ? AND starts_at < ? ORDER BY starts_at`);
  const logStatus = db.prepare(`INSERT INTO workforce_status_events (workspace_id, user_id, starts_at, status)
    VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, user_id, starts_at) DO UPDATE SET status = excluded.status`);
  const statusEntries = db.prepare(`SELECT id, starts_at AS startsAt, ends_at AS endsAt, status FROM workforce_status_entries
    WHERE workspace_id = ? AND user_id = ? AND starts_at < ? AND ends_at > ? ORDER BY starts_at`);
  const logStatusEntry = db.prepare('INSERT INTO workforce_status_entries (workspace_id, user_id, starts_at, ends_at, status) VALUES (?, ?, ?, ?, ?)');
  const deleteStatusEntry = db.prepare('DELETE FROM workforce_status_entries WHERE workspace_id = ? AND id = ?');

  async function requireMember(workspace, id) {
    if (!validId(id) || !(await accounts.member(workspace, id))) fail(400, 'Choose a teammate in this workspace.');
  }

  async function getActivity(workspace, id) {
    const activity = validId(id) && (await activities.find.get(workspace, id));
    if (!activity) fail(400, 'Choose an activity in this workspace.');
    return activity;
  }

  async function getStream(workspace, id) {
    const stream = validId(id) && (await streams.find.get(workspace, id));
    if (!stream) fail(400, 'Choose a workstream in this workspace.');
    return stream;
  }

  async function catalog(workspace) {
    return {
      members: (await accounts.members(workspace)).map(({ id, name, username }) => ({ id, name, username })),
      streams: await streams.list.all(workspace), activities: await activities.list.all(workspace),
      templates: (await templates.list.all(workspace)).map(({ pattern, ...template }) => ({ ...template, pattern: JSON.parse(pattern) })),
    };
  }

  async function saveStream(workspace, id, { name, expected, productivity }) {
    return streams.save(workspace, id, nameOf(name), [
      numeric(expected, 0, 10000, 'expected conversations per hour'),
      numeric(productivity, 0.01, 10000, 'conversations per teammate per hour'),
    ]);
  }

  async function saveActivity(workspace, id, { name, productive, streamId }) {
    if (typeof productive !== 'boolean') fail(400, 'Choose whether this activity contributes to coverage.');
    if (streamId !== null || productive) await getStream(workspace, streamId);
    return activities.save(workspace, id, nameOf(name), [streamId, Number(productive)]);
  }

  async function saveTemplate(workspace, id, { name, pattern }) {
    if (!Array.isArray(pattern) || !pattern.length || pattern.length > 70) fail(400, 'Enter between 1 and 70 weekly activities.');
    const slots = (await mapInOrder(pattern, async row => {
      if (!row || !Number.isInteger(row.weekday) || row.weekday < 0 || row.weekday > 6)
        fail(400, 'Choose a weekday for every activity.');
      await getActivity(workspace, row.activityId);
      const [start, end] = span(clockTime(row.start), clockTime(row.end, true));
      return { ...row, from: row.weekday * day + start, to: row.weekday * day + end };
    })).sort((left, right) => left.from - right.from);
    if (slots.some((slot, index) => index > 0 && slots[index - 1].to > slot.from))
      fail(400, 'Activities in a weekly template cannot overlap.');
    const template = slots.map(({ weekday, start, end, activityId }) => ({ weekday, start, end, activityId }));
    return templates.save(workspace, id, nameOf(name), [JSON.stringify(template)]);
  }

  async function putShift(workspace, id, user, activity, start, end, source) { return transaction(async () => {
    const clash = await overlappingShift.get(workspace, user, end, start, id ?? 0);
    if (clash && id === null && clash.activityId === activity && clash.startsAt === start && clash.endsAt === end)
      return false;
    if (clash) fail(409, 'This activity overlaps another shift. Move or shorten one of the activities.');
    if (id === null) await insertShift.run(workspace, user, activity, start, end, source);
    else await updateShift.run(user, activity, start, end, workspace, id);
    return true;
  }); }

  async function saveShift(workspace, id, { userId, activityId, startsAt, endsAt }) {
    await requireMember(workspace, userId);
    await getActivity(workspace, activityId);
    const [start, end] = span(dateTime(startsAt), dateTime(endsAt));
    return transaction(async () => {
      if (id !== null && !(await findShift.get(workspace, id))) fail(404, 'Shift not found.');
      const created = await putShift(workspace, id, userId, activityId, start, end, 'manual');
      return { created };
    });
  }

  async function schedule(workspace, user, startDate, days) {
    const start = dateOnly(startDate);
    if (!Number.isInteger(days) || days < 1 || days > 31) fail(400, 'Choose a schedule from 1 to 31 days.');
    const end = start + days * day;
    const rows = user === null ? (await teamShifts.all(workspace, end, start)) : (await myShifts.all(workspace, user, end, start));
    return { rows };
  }

  async function applyTemplate(workspace, { templateId, userIds, weekOf, weeks }) {
    const template = validId(templateId) && (await templates.find.get(workspace, templateId));
    if (!template) fail(400, 'Choose a shift template in this workspace.');
    if (!Array.isArray(userIds) || !userIds.length || userIds.length > 100)
      fail(400, 'Choose between 1 and 100 teammates.');
    const people = [...new Set(userIds)];
    (await forEachInOrder(people, id => requireMember(workspace, id)));
    if (!Number.isInteger(weeks) || weeks < 1 || weeks > 12) fail(400, 'Choose between 1 and 12 weeks.');
    const first = dateOnly(weekOf);
    if (new Date(first).getUTCDay() !== 1) fail(400, 'Choose a Monday for the first week.');
    const pattern = JSON.parse(template.pattern);
    if (people.length * weeks * pattern.length > 10000) fail(400, 'Apply up to 10,000 shifts at a time.');
    return transaction(async () => {
      let added = 0;
      for (let week = 0; week < weeks; week++) {
        for (const slot of pattern) {
          const date = first + (week * 7 + slot.weekday) * day;
          for (const person of people)
            added += Number(await putShift(workspace, null, person, slot.activityId,
              date + clockTime(slot.start), date + clockTime(slot.end, true), 'template'));
        }
      }
      return { added };
    });
  }

  async function scheduleImport(workspace, csv) {
    const activityIds = new Map((await activities.list.all(workspace)).map(row => [row.name.toLowerCase(), row.id]));
    const teammateIds = new Map((await accounts.members(workspace)).map(row => [row.username.toLowerCase(), row.id]));
    const rows = readImport(csv, scheduleColumns);
    return transaction(async () => {
      let added = 0;
      for (const { index, values } of rows) await atRow(index, async () => {
        const user = teammateIds.get(values.teammate.toLowerCase());
        const activity = activityIds.get(values.activity.toLowerCase());
        if (!user || !activity) fail(400, 'Choose a known teammate username and activity.');
        const [start, end] = span(dateTime(values.start_utc), dateTime(values.end_utc));
        added += Number(await putShift(workspace, null, user, activity, start, end, 'import'));
      });
      return { added };
    });
  }

  async function forecast(workspace, streamId, date) {
    const stream = await getStream(workspace, streamId);
    const start = dateOnly(date);
    const roster = (await teamShifts.all(workspace, start + day, start)).filter(shift => shift.productive && shift.streamId === streamId);
    const overrides = new Map((await hourOverrides.all(workspace, streamId, start, start + day)).map(item => [item.startsAt, item.expected]));
    return { stream, intervals: Array.from({ length: 24 }, (_, index) => {
      const startsAt = start + index * hour;
      const scheduled = roster.reduce((total, shift) => total +
        Math.max(0, Math.min(shift.endsAt, startsAt + hour) - Math.max(shift.startsAt, startsAt)), 0) / hour;
      const expected = overrides.get(startsAt) ?? stream.expected;
      const needed = expected / stream.productivity;
      return { startsAt, expected, needed: rounded(needed), scheduled: rounded(scheduled),
        difference: rounded(scheduled - needed), override: overrides.has(startsAt) };
    }) };
  }

  async function forecastImport(workspace, csv) {
    const streamIds = new Map((await streams.list.all(workspace)).map(row => [row.name.toLowerCase(), row.id]));
    const rows = readImport(csv, forecastColumns);
    const imported = new Set();
    return transaction(async () => {
      for (const { index, values } of rows) await atRow(index, async () => {
        const stream = streamIds.get(values.workstream.toLowerCase());
        if (!stream) fail(400, 'Choose a workstream in this workspace.');
        const startsAt = dateTime(values.hour_utc);
        if (startsAt % hour !== 0) fail(400, 'Override times must start on a UTC hour.');
        const key = stream + ':' + startsAt;
        if (imported.has(key)) fail(400, 'Only one override per workstream and hour is allowed in a file.');
        imported.add(key);
        const expected = values.expected === '' ? NaN : Number(values.expected);
        await setOverride.run(workspace, stream, startsAt, numeric(expected, 0, 10000, 'expected conversations'));
      });
      return { imported: imported.size };
    });
  }

  async function clearForecastOverride(workspace, streamId, hourValue) {
    await getStream(workspace, streamId);
    const startsAt = dateTime(hourValue);
    return { removed: Boolean((await removeOverride.run(workspace, streamId, startsAt)).changes) };
  }

  async function recordStatus(workspace, userId, availability, reason, now = Date.now()) { return transaction(async () => {
    const status = availability === 'active' ? 'active' : adherentAwayReasons.get(reason.toLowerCase()) ?? 'away';
    if ((await latestStatus.get(workspace, userId, now))?.status !== status) await logStatus.run(workspace, userId, now, status);
  }); }

  async function saveStatus(workspace, { userId, startsAt, endsAt, status }, now = Date.now()) {
    await requireMember(workspace, userId);
    if (!statusValues.has(status)) fail(400, 'Choose a recorded availability status.');
    const [start, end] = span(dateTime(startsAt), dateTime(endsAt));
    if (end > now) fail(400, 'Record activity that has already taken place.');
    return transaction(async () => {
      if ((await statusEntries.get(workspace, userId, end, start))) fail(409, 'This record overlaps another manual status entry.');
      await logStatusEntry.run(workspace, userId, start, end, status);
      return { added: true };
    });
  }

  async function performance(workspace, userId, date, now = Date.now()) {
    await requireMember(workspace, userId);
    const start = dateOnly(date);
    const end = start + day;
    const past = Math.max(start, Math.min(end, now));
    const planned = await myShifts.all(workspace, userId, end, start);
    const manual = await statusEntries.all(workspace, userId, end, start);
    const changes = [{ status: (await latestStatus.get(workspace, userId, start))?.status ?? null, startsAt: start },
      ...await dayStatuses.all(workspace, userId, start, past)];
    const boundaries = new Set([start, end, past]);
    for (const row of [...planned, ...manual]) {
      boundaries.add(Math.max(start, row.startsAt));
      boundaries.add(Math.min(end, row.endsAt));
    }
    changes.forEach(row => boundaries.add(row.startsAt));
    const ordered = [...boundaries].sort((left, right) => left - right);
    let plannedMinutes = 0, productiveMinutes = 0, accruedMinutes = 0, actualMinutes = 0, adherentMinutes = 0;
    const intervals = [];
    for (let index = 0; index < ordered.length - 1; index++) {
      const from = ordered[index];
      const to = ordered[index + 1];
      const amount = minutesOf(from, to);
      const shift = planned.find(row => row.startsAt <= from && row.endsAt >= to);
      const status = from < past ? manual.find(row => row.startsAt <= from && row.endsAt >= to)?.status ??
        changes.findLast(row => row.startsAt <= from)?.status : null;
      const productive = Boolean(shift?.productive);
      const adherent = status === 'active' || status === 'call' || status === 'wrap';
      if (shift) plannedMinutes += amount;
      if (productive) {
        productiveMinutes += amount;
        if (from < past) accruedMinutes += amount;
        if (adherent) adherentMinutes += amount;
      }
      if (adherent) actualMinutes += amount;
      if (shift || status) intervals.push({ startsAt: from, endsAt: to, activity: shift?.activity ?? null,
        status, productive, past: from < past });
    }
    const nonproductiveMinutes = plannedMinutes - productiveMinutes;
    return { manual, intervals, plannedMinutes: rounded(plannedMinutes), productiveMinutes: rounded(productiveMinutes),
      nonproductiveMinutes: rounded(nonproductiveMinutes), actualMinutes: rounded(actualMinutes), eligibleMinutes: rounded(accruedMinutes),
      adherentMinutes: rounded(adherentMinutes), adherence: percentage(adherentMinutes, accruedMinutes),
      conformance: percentage(actualMinutes, productiveMinutes), shrinkage: percentage(nonproductiveMinutes, plannedMinutes) };
  }

  return {
    catalog, saveStream, saveActivity, saveTemplate, saveShift, schedule, applyTemplate, scheduleImport,
    deleteShift: async (workspace, id) => ({ removed: Boolean((await deleteShift.run(workspace, id)).changes) }),
    scheduleCsv: async (workspace, date, days) => csvRows(scheduleColumns, ((await schedule(workspace, null, date, days)).rows)
      .map(row => [row.username, row.activity, iso(row.startsAt), iso(row.endsAt)])),
    forecast, forecastImport, clearForecastOverride, performance, saveStatus, recordStatus,
    deleteStatus: async (workspace, id) => ({ removed: Boolean((await deleteStatusEntry.run(workspace, id)).changes) }),
  };
}
