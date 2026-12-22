import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('Workforce schedule, coverage and adherence through the desk API', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-workforce-'));
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: join(directory, 'support.sqlite'),
      SUPPORT_USER: 'owner', SUPPORT_AGENT_NAME: 'Casey Manager', SUPPORT_PASSWORD: 'test-workforce-owner' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let stderr = '';
    server.stdout.on('data', chunk => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk);
      if (match) resolve(match[0]);
    });
    server.stderr.on('data', chunk => { stderr += chunk; });
    server.once('error', reject);
    server.once('exit', () => reject(new Error(stderr)));
  });
  const auth = 'Basic ' + Buffer.from('owner:test-workforce-owner').toString('base64');
  const path = '/api/workspaces/1/workforce';
  async function request(route, { method = 'GET', body, cookie, anonymous = false, status = 200, text = false } = {}) {
    const headers = { Origin: base };
    if (!cookie && !anonymous) headers.Authorization = auth;
    if (cookie) headers.Cookie = cookie;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + route, { method, headers, body: body && JSON.stringify(body) });
    const value = text ? await response.text() : await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const post = async (resource, body) => (await request(path + resource, { method: 'POST', status: 201, body })).value;
  const patch = async (resource, body) => (await request(path + resource, { method: 'PATCH', body })).value;
  const get = async resource => (await request(path + resource)).value;
  const date = '2026-11-16';
  const time = (clock, activeDate = date) => activeDate + 'T' + clock + ':00Z';
  const invite = await request('/api/workspaces/1/invitations', { method: 'POST', status: 201,
    body: { email: 'teammate@example.com', name: 'Robin Agent' } });
  const accepted = await request('/api/invitations/accept', { method: 'POST', anonymous: true,
    body: { token: invite.value.token, password: 'test-workforce-member' } });
  const sameHour = async (stream, hour) => (await get(`/forecast/${stream.id}?date=${date}`)).intervals[hour];
  let billing, shipping, productive, pause;

  await t.test('WFM-001 workstream coverage only counts the productive half-hour', async () => {
    billing = await post('/streams', { name: 'Billing', expected: 4, productivity: 8 });
    shipping = await post('/streams', { name: 'Shipping', expected: 1, productivity: 10 });
    productive = await post('/activities', { name: 'Billing Inbox', streamId: billing.id, productive: true });
    pause = await post('/activities', { name: 'Break', streamId: billing.id, productive: false });
    for (const [activityId, start, end] of [[productive.id, '09:00', '09:30'], [pause.id, '09:30', '10:00']]) {
      await post('/shifts', { userId: 1, activityId, startsAt: time(start), endsAt: time(end) });
    }
    assert.equal((await sameHour(billing, 9)).scheduled, 0.5);
    assert.equal((await sameHour(billing, 9)).difference, 0);
    assert.equal((await sameHour(shipping, 9)).scheduled, 0);
  });

  await t.test('WFM-002 increasing expected demand exposes a shortfall with the schedule unchanged', async () => {
    await patch(`/streams/${billing.id}`, { name: 'Billing', expected: 8, productivity: 8 });
    const { scheduled, needed, difference } = await sameHour(billing, 9);
    assert.deepEqual({ scheduled, needed, difference }, { scheduled: 0.5, needed: 1, difference: -0.5 });
  });

  await t.test('WFM-003 imports a localized demand override and rejects an invalid file atomically', async () => {
    const csv = `workstream,hour_utc,expected\nBilling,${time('10:00')},24\n`;
    assert.deepEqual(await post('/forecast-import', { csv }), { imported: 1 });
    assert.equal((await sameHour(billing, 10)).expected, 24);
    assert.equal((await sameHour(billing, 10)).override, true);
    assert.equal((await sameHour(billing, 9)).expected, 8);
    assert.equal((await sameHour(billing, 11)).expected, 8);
    assert.equal((await sameHour(shipping, 10)).expected, 1);
    await request(path + '/forecast-import', { method: 'POST', status: 400, body: {
      csv: `workstream,hour_utc,expected\nBilling,${time('11:00')},99\nBilling,${time('11:30')},199\n`,
    } });
    assert.equal((await sameHour(billing, 11)).expected, 8);
  });

  await t.test('WFM-004 applies a weekly template to two people and edits only one copy', async () => {
    const { id } = await post('/templates', { name: 'Monday coverage', pattern: [
      { weekday: 0, start: '13:00', end: '15:00', activityId: productive.id },
    ] });
    const application = { templateId: id, userIds: [1, accepted.value.user.id], weekOf: date, weeks: 1 };
    assert.deepEqual(await post('/template-apply', application), { added: 2 });
    assert.deepEqual(await post('/template-apply', application), { added: 0 });
    const initial = (await get('/schedule?date=' + date)).rows.filter(row => row.source === 'template');
    assert.equal(initial.length, 2);
    const editable = initial.find(row => row.userId === accepted.value.user.id);
    const unchanged = initial.find(row => row.userId === 1);
    await patch(`/shifts/${editable.id}`, { userId: editable.userId, activityId: productive.id,
      startsAt: time('13:30'), endsAt: time('15:00') });
    const { rows } = await get('/schedule?date=' + date);
    assert.equal(rows.find(row => row.id === editable.id).startsAt, Date.parse(time('13:30')));
    assert.deepEqual(rows.find(row => row.id === unchanged.id), unchanged);
    await request(path + '/template-apply', { method: 'POST', status: 409, body: application });
    const exportFile = await request(path + '/schedule-export?date=' + date, { text: true });
    assert.deepEqual(await post('/schedule-import', { csv: exportFile.value }), { added: 0 });
  });

  await t.test('WFM-005 member access is limited to their read-only schedule', async () => {
    const cookie = accepted.cookie;
    const { value } = await request(path + '/my-schedule?date=' + date + '&user=1', { cookie });
    assert.equal(value.rows.length, 1);
    assert.equal(value.rows[0].teammate, 'Robin Agent');
    assert.equal(value.rows[0].startsAt, Date.parse(time('13:30')));
    for (const resource of ['', '/schedule?date=' + date, '/performance/1?date=' + date])
      await request(path + resource, { cookie, status: 403 });
    await request(path + '/shifts/' + value.rows[0].id, { method: 'DELETE', cookie, status: 403 });
    assert.equal((await get('/schedule?date=' + date)).rows.length, 4);
  });

  await t.test('WFM-006 late start, planned break, and time worked reconcile in the teammate day', async () => {
    const Tuesday = '2026-11-17';
    const userId = accepted.value.user.id;
    for (const [activityId, start, end] of [[productive.id, '09:00', '10:00'],
      [pause.id, '10:00', '10:15'], [productive.id, '10:15', '11:00']]) {
      await post('/shifts', { userId, activityId, startsAt: time(start, Tuesday), endsAt: time(end, Tuesday) });
    }
    for (const [status, start, end] of [['away', '09:00', '09:15'], ['active', '09:15', '10:00'],
      ['away', '10:00', '10:15'], ['call', '10:15', '11:00']]) {
      await post('/status', { userId, startsAt: time(start, Tuesday), endsAt: time(end, Tuesday), status });
    }
    const measures = await get(`/performance/${userId}?date=${Tuesday}`);
    assert.equal(measures.productiveMinutes, 105);
    assert.equal(measures.nonproductiveMinutes, 15);
    assert.equal(measures.actualMinutes, 90);
    assert.equal(measures.adherence, 85.71);
    assert.equal(measures.conformance, 85.71);
    assert.equal(measures.shrinkage, 12.5);
    const at = clock => measures.intervals.find(row => row.startsAt === Date.parse(time(clock, Tuesday)));
    assert.equal(at('09:00').status, 'away');
    assert.equal(at('09:15').status, 'active');
    assert.equal(at('10:00').productive, false);
    assert.equal(at('10:15').status, 'call');
  });
});

test('Inbox availability changes contribute measured work time to Workforce', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-01T09:00:00Z') });
  const { workforce, routing } = await openStore(':memory:', { username: 'owner' }, false, {});
  const stream = await workforce.saveStream(1, null, { name: 'Inbox', expected: 10, productivity: 10 });
  const activity = await workforce.saveActivity(1, null, { name: 'Inbox team', streamId: stream.id, productive: true });
  await workforce.saveShift(1, null, { userId: 1, activityId: activity.id, startsAt: '2026-12-01T09:00', endsAt: '2026-12-01T10:00' });
  await routing.setAvailability(1, 1, 'away', 'Meeting');
  t.mock.timers.tick(15 * 60_000);
  await routing.setAvailability(1, 1, 'active');
  t.mock.timers.tick(15 * 60_000);
  await routing.setAvailability(1, 1, 'away', 'On a call');
  t.mock.timers.tick(5 * 60_000);
  const measured = await workforce.performance(1, 1, '2026-12-01');
  assert.equal(measured.eligibleMinutes, 35);
  assert.equal(measured.actualMinutes, 20);
  assert.equal(measured.adherentMinutes, 20);
  assert.equal(measured.adherence, 57.14);
  assert.equal(measured.conformance, 33.33);
});
