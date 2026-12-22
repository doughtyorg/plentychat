import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('RPT-018 shares a frozen local snapshot and delivers the updated saved report on a schedule', async t => {
  const initial = Date.parse('2026-12-01T09:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(initial) });
  const store = await openStore(':memory:', { username: 'owner', name: 'Report Manager' }, false, {});
  const { accounts, reports, reportSnapshots } = store;
  const workspace = await accounts.workspaceFor(1, 1);
  const invite = await accounts.invite(1, 'recipient@example.com', 'Recipient');
  const { user } = await accounts.acceptInvitation(invite.token, null, 'test-hash');
  const inactive = await accounts.invite(1, 'another@example.com', 'Another Member');
  const stranger = (await accounts.acceptInvitation(inactive.token, null, 'test-hash')).user;
  const config = { period: '7', charts: [{ metric: 'started', type: 'number', breakdown: 'none' }] };
  await store.startChat(1, { name: 'A', email: 'a@example.test', message: 'First case' });
  const report = await reports.save(workspace, 1, null, { name: 'First report', visibility: 'private', config });
  const { id } = await reportSnapshots.share(workspace, 1, { title: 'Frozen copy', recipients: [user.id], config });
  const original = await reportSnapshots.lookup(workspace, user.id, id);
  assert.equal(original.view.charts[0].total.value, 1);
  assert.equal(original.view.charts[0].label, 'New conversations');
  await assert.rejects(() => reportSnapshots.lookup(workspace, stranger.id, id), { status: 404 });
  const other = await accounts.createWorkspace('Other workspace', 1);
  await assert.rejects(() => reportSnapshots.lookup(other, 1, id), { status: 404 });

  const { id: schedule } = await reportSnapshots.schedule(workspace, 1, {
    reportId: report.id, firstAt: '2026-12-01T10:00', cadence: 'daily', recipients: [user.id],
  });
  await assert.rejects(() => reportSnapshots.schedule(workspace, user.id, {
    reportId: report.id, firstAt: '2026-12-01T10:00', cadence: 'daily', recipients: [user.id],
  }), { status: 404 });
  await store.startChat(1, { name: 'B', email: 'b@example.test', message: 'Second case' });
  await reports.save(workspace, 1, report.id, { name: 'Updated report', visibility: 'private', revision: report.revision,
    config: { ...config, charts: [{ metric: 'started', type: 'table', breakdown: 'day' }] } });
  assert.deepEqual(await reportSnapshots.deliverDue(initial + 3_599_999), []);
  t.mock.timers.tick(3_600_000);
  const [fresh] = await reportSnapshots.deliverDue();
  assert.equal((await reportSnapshots.lookup(workspace, user.id, fresh)).title, 'Updated report');
  assert.equal((await reportSnapshots.lookup(workspace, user.id, fresh)).view.charts[0].series[0].value, 2);
  assert.deepEqual(await reportSnapshots.lookup(workspace, user.id, id), original);
  assert.deepEqual((await reportSnapshots.list(workspace, user.id)).map(item => item.id), [fresh, id]);
  assert.deepEqual(await reportSnapshots.deliverDue(), []);
  assert.equal((await reportSnapshots.schedules(workspace, 1))[0].nextAt, Date.parse('2026-12-02T10:00:00Z'));
  await assert.rejects(() => reportSnapshots.removeSchedule(workspace, user.id, schedule), { status: 404 });
  await reportSnapshots.removeSchedule(workspace, 1, schedule);
  assert.equal((await reportSnapshots.lookup(workspace, user.id, fresh)).view.charts[0].series[0].value, 2);
});
