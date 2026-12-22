import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail, supportMailOptions } from '../email.mjs';
import { openStore } from '../store.mjs';

const day = 86_400_000;
const now = Date.parse('2026-12-02T12:00:00Z');
const origin = 'http://localhost';
const transport = configureEmail({}, true, origin);
const transactional = { emailPurpose: 'transactional', includeOptedOut: true };
const oldActivity = 'Last seen outside the 90-day transactional window';

async function fixture() {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false, transport);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const contact = (name, age, preferences) => store.contacts.createContact(1, {
    name, email: name.toLowerCase().replaceAll(' ', '-') + '@example.test',
    metadata: { role: 'User', ...(age !== null && { lastSeenAt: new Date(now - age * day).toISOString() }), ...preferences },
  });
  const campaign = async (recipientIds, runtime) => (await store.outbound.save(workspace, 1, undefined, {
    name: 'Shipping notice', channel: 'email', subject: 'Shipment update', body: 'Your order was shipped.',
    recipientIds, runtime,
  })).message;
  const queue = draft => store.outbound.send(workspace, 1, draft.id, { revision: draft.revision, eligible: 1 }, now);
  return { store, workspace, contact, campaign, queue };
}

test('OUT-036 explicitly includes only recent opt-outs and retains bounce and spam exclusions', async () => {
  const { store, workspace, contact, campaign, queue } = await fixture();
  const optedOut = { unsubscribedFromEmails: true };
  const recent = await contact('Recent opt-out', 5, optedOut);
  const inactive = await contact('Inactive opt-out', 120, optedOut);
  const boundary = await contact('Ninety days ago', 90, optedOut);
  const unknown = await contact('Unknown activity', null, optedOut);
  const bounced = await contact('Bounced contact', 2, { ...optedOut, hasHardBounced: true });
  const complained = await contact('Spam complaint', 1, { ...optedOut, markedEmailAsSpam: true });
  const recipientIds = [recent, inactive, boundary, unknown, bounced, complained];
  const audience = { recipientIds, channel: 'email' };
  const preview = policy => store.outbound.preview(workspace, 1, { ...audience, ...policy }, now);
  assert.equal((await preview()).eligible, 0);
  assert.equal((await preview({ emailPurpose: 'transactional' })).eligible, 0);
  const result = await preview(transactional);
  assert.deepEqual(result.sample.map(row => row.name), ['Recent opt-out']);
  assert.deepEqual(Object.fromEntries(result.excluded.map(row => [row.name, row.reason])), {
    'Inactive opt-out': oldActivity, 'Ninety days ago': oldActivity, 'Unknown activity': oldActivity,
    'Bounced contact': 'Previous hard bounce', 'Spam complaint': 'Marked as spam',
  });
  const segment = await store.outbound.preview(workspace, 1, { channel: 'email', segmentId: 'all-users', ...transactional }, now);
  assert.deepEqual(segment.sample, result.sample);
  assert.equal((await store.outbound.diagnose(workspace, 1, { ...audience, ...transactional, reference: String(inactive) }, now)).eligibility, oldActivity);
  await assert.rejects(() => preview({ includeOptedOut: true }), { status: 400 });
  await assert.rejects(() => campaign(recipientIds, { ...transactional, mode: 'ongoing' }), { status: 400 });

  const draft = await campaign(recipientIds, transactional);
  assert.equal(draft.runtime.includeOptedOut, true);
  await queue(draft);
  const job = await store.outbound.claimEmail(now);
  assert.equal(job.ready, true);
  assert.equal(job.contact, recent);
  assert.equal(job.token, null);
  const mime = await simpleParser((await transport.deliver(job)).message);
  assert.equal(mime.headerLines.some(({ key }) => key === 'list-unsubscribe'), false);
  assert.doesNotMatch(mime.text, /unsubscribe/i);
  const options = supportMailOptions(job, { from: transport.from, origin, footer: 'Customer Support' });
  assert.match(options.text, /Customer Support/);
  await store.outbound.finishEmail(job, null, now);
  const totals = (await store.outbound.read(workspace, 1, draft.id)).message;
  assert.deepEqual([totals.sent, totals.skipped], [1, 5]);

  const marketing = await campaign([await contact('Subscriber', 120, {})], {});
  await queue(marketing);
  const promotion = await store.outbound.claimEmail(now);
  const marketingMime = await simpleParser((await transport.deliver(promotion)).message);
  assert.equal(marketingMime.headerLines.some(({ key }) => key === 'list-unsubscribe'), true);
  assert.match(marketingMime.text, /Unsubscribe:/);
});

test('OUT-036 rechecks recency after a scheduled transactional email is queued', async () => {
  const { store, workspace, contact, campaign, queue } = await fixture();
  const recent = await contact('Soon inactive', 89, { unsubscribedFromEmails: true });
  const startAt = now + 2 * day;
  const draft = await campaign([recent], { ...transactional, startAt });
  await queue(draft);
  assert.equal(await store.outbound.claimEmail(now), null);
  assert.equal((await store.outbound.claimEmail(startAt)).ready, undefined);
  const result = await store.outbound.read(workspace, 1, draft.id);
  assert.equal(result.message.skipped, 1);
  assert.equal((result.excluded)[0].reason, oldActivity);
});
