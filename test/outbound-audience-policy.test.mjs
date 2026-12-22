import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('SEC-004 enforces the member’s region on explicit and saved audiences through delivery', async () => {
  const store = await openStore(':memory:', { username: 'owner' }, false, { emailMode: 'demo', from: 'desk@example.test' });
  const owner = await store.accounts.workspaceFor(1, 1);
  const invite = await store.accounts.invite(1, 'campaign-author@example.com', 'Campaign author');
  const { id: author } = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  const member = await store.accounts.workspaceFor(1, author);
  const now = Date.now();
  const person = (name, region) => store.contacts.createContact(1, { name, email: `${name}@example.test`, externalId: name,
    metadata: { role: 'User', ...(region && { region }) } });
  const west = await person('west', 'West');
  const east = await person('east', 'East');
  const unknown = await person('unknown');
  const selected = [west, east, unknown];
  const preview = { channel: 'in-app', recipientIds: selected };
  const rule = { field: 'region', values: ['west'] };
  assert.deepEqual(await store.outboundAudiencePolicy.save(1, 1, rule), rule);
  for (const target of [preview, { channel: 'in-app', segmentId: 'all-users' }]) {
    const result = await store.outbound.preview(member, author, target, now);
    assert.equal(result.matched, 3);
    assert.equal(result.eligible, 1);
    assert.deepEqual(result.sample.map(item => item.name), ['west']);
    assert.deepEqual(result.excluded.map(item => item.reason), ['Outside the allowed member region audience', 'Outside the allowed member region audience']);
    assert.equal((await store.outbound.preview(owner, 1, target, now)).eligible, 3);
  }
  const save = async (caption, audience, runtime = null) => (await store.outbound.save(member, author, undefined, {
    name: caption, body: caption, subject: caption, ...audience, ...(runtime && { runtime }),
  })).message;
  const draft = await save('Regional offer', preview);
  assert.equal((await store.outbound.preview(owner, 1, { ...preview, campaignId: draft.id }, now)).eligible, 1);
  await assert.rejects(() => store.outbound.send(member, author, draft.id, { revision: draft.revision, eligible: 3 }, now), { status: 409 });
  await store.outbound.send(owner, 1, draft.id, { revision: draft.revision, eligible: 1 }, now);
  await store.outbound.deliverInApp(now);
  assert.deepEqual((await store.list(1, 1)).filter(row => row.subject === draft.name).map(row => row.contactId), [west]);
  assert.equal((await store.outbound.read(member, author, draft.id)).message.sent, 1);
  assert.equal((await store.outbound.read(member, author, draft.id)).message.skipped, 2);

  const scheduled = await save('Scheduled mail', { channel: 'email', recipientIds: selected }, { startAt: now + 2000 });
  await store.outbound.send(member, author, scheduled.id, { revision: scheduled.revision, eligible: 1 }, now);
  await store.contacts.saveProfile(1, west, {}, { region: 'East' }, {});
  const denied = await store.outbound.claimEmail(now + 3000);
  assert.equal(denied.contact, west);
  assert.equal(denied.token, undefined);
  assert.equal(((await store.outbound.read(member, author, scheduled.id)).issues)[0].reason, 'Outside the allowed member region audience');

  const ongoing = await save('Ongoing regional offer', { channel: 'in-app', segmentId: 'all-users' }, { mode: 'ongoing' });
  await store.outbound.send(member, author, ongoing.id, { revision: ongoing.revision, eligible: 0 }, now + 3000);
  const lateWest = await person('late-west', 'West');
  await person('late-east', 'East');
  await store.outbound.deliverInApp(now + 4000);
  assert.deepEqual((await store.list(1, 1)).filter(row => row.subject === ongoing.name).map(row => row.contactId), [lateWest]);
});
