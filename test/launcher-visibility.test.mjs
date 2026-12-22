import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('MSG-005 evaluates launcher rules against the audience, page and verified contact', async () => {
  const store = await openStore(':memory:', { username: 'admin' });
  const origin = 'https://shop.example.test';
  const path = (page, credential = '', site = origin) => store.widgetLauncher(1, site, page, credential);
  const definition = store.launcherVisibility;
  assert.equal(await path('/checkout'), true);
  const visitors = { visitors: true, users: false, match: 'all', conditions: [
    { field: 'page', operator: 'prefix', value: '/pricing' },
    { field: 'role', operator: 'exact', value: 'Visitor' },
  ] };
  await definition.save(1, visitors);
  assert.equal(await path('/pricing'), true);
  assert.equal(await path('/pricing/details'), true);
  assert.equal(await path('/pricing-plus'), false);
  assert.equal(await path('/checkout'), false);
  assert.equal(await path('/pricing', 'unverified-identity'), true);

  const key = await store.events.changeKey(1, false, true);
  const identity = await store.events.issueMessenger(await store.events.authenticateMessenger(key.key), { user_id: 'customer-a', email: 'a@example.test' });
  assert.equal(await path('/pricing', identity.messenger_token), false);
  await store.contacts.saveProfile(1, await identity.contact_id, {}, { country: 'France' }, {});
  await store.launcherVisibility.save(1, {
    visitors: false, users: true, match: 'all', conditions: [
      { field: 'page', operator: 'exact', value: origin + '/pricing' },
      { field: 'country', operator: 'exact', value: 'France' },
    ],
  });
  assert.equal(await path('/pricing'), false);
  assert.equal(await path('/pricing', identity.messenger_token), true);
  assert.equal(await path('/checkout', identity.messenger_token), false);
  assert.equal(await path('/pricing', identity.messenger_token, 'https://other.example.test'), false);
  assert.equal(await path('/pricing', 'unverified-identity'), false);
  await store.launcherVisibility.save(1, { ...visitors, match: 'any' });
  assert.equal(await path('/checkout'), true);

  const other = await store.accounts.createWorkspace('Separate desk', 1);
  assert.equal(await store.widgetLauncher(other.id, origin, '/checkout', identity.messenger_token), true);
  await assert.rejects(() => definition.save(1, { ...visitors, conditions: [{ field: 'page', operator: 'regex', value: '/pricing' }] }),
    error => error.status === 400);
});
