import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { configureAiProviders } from '../ai-providers.mjs';
import { openStore } from '../store.mjs';

async function startServer(database) {
  const env = {
    ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
    SUPPORT_USER: 'test', SUPPORT_PASSWORD: 'test-password', SUPPORT_ORIGIN: '', WIDGET_ALLOWED_ORIGINS: '',
    SUPPORT_SERVICE_NAME: '', SUPPORT_WORKSPACE_NAME: '',
  };
  const child = spawn(process.execPath, ['server.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', data => { output += data; });
    child.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data.toString());
      if (url) resolve(url[0]);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(output)));
  });
  return {
    base,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    },
  };
}

const auth = `Basic ${Buffer.from('test:test-password').toString('base64')}`;

async function call(base, path, { status = 200, method = 'GET', payload, authorization } = {}) {
  const headers = {};
  if (authorization) headers.Authorization = authorization;
  if (method !== 'GET') headers.Origin = base;
  if (payload) headers['Content-Type'] = 'application/json';
  const response = await fetch(base + path, { method, headers, body: payload && JSON.stringify(payload) });
  const content = await response.text();
  const body = content ? JSON.parse(content) : null;
  assert.equal(response.status, status, JSON.stringify(body));
  return body;
}

test('a signed-in site keeps its users\' store, sign-up date and custom fields current, as with Intercom', { timeout: 20000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-identity-fields-'));
  const server = await startServer(join(dir, 'support.sqlite'));
  t.after(async () => { await server.stop(); await rm(dir, { recursive: true, force: true }); });
  const staff = (path, payload, method = payload ? 'POST' : 'GET', status = method === 'POST' ? 201 : 200) =>
    call(server.base, '/api/workspaces/1' + path, { authorization: auth, payload, method, status });
  const instance = await staff('/contact-attributes', { label: 'instance_id', type: 'text' });
  const orders = await staff('/contact-attributes', { label: 'orders', type: 'number' });
  const retired = await staff('/contact-attributes', { label: 'old_field', type: 'text' });
  await staff('/contact-attributes/' + retired.id, { label: 'old_field', archived: true }, 'PATCH', 200);
  const eventKey = await staff('/event-key', {});
  const messengerKey = await staff('/messenger-key', {});
  const identify = (path, key, payload, status = 201) =>
    call(server.base, path, { method: 'POST', status, authorization: 'Bearer ' + key, payload });
  const values = profile => Object.fromEntries(profile.attributes.filter(row => row.value !== null).map(row => [row.label, row.value]));

  // A server identity creates the contact with everything Dripshipper sends Intercom.
  const signedUp = 1765000000;
  const first = await identify('/events/identity', eventKey.key, {
    user_id: '813', name: 'Dan', email: 'dan@example.com', store: 'Northwind Roasting', signed_up_at: signedUp,
    custom_attributes: { instance_id: 'northwind.myshopify.com', orders: 3093, platform: 'SHOPIFY', has_logo: true, old_field: 'x' },
  });
  assert.deepEqual(first.ignored_attributes, ['old_field']);
  let profile = await staff('/contacts/' + first.contact_id);
  assert.equal(profile.store, 'Northwind Roasting');
  assert.equal(profile.metadata.signedUpAt, new Date(signedUp * 1000).toISOString());
  assert.deepEqual(values(profile), { has_logo: true, instance_id: 'northwind.myshopify.com', orders: 3093, platform: 'SHOPIFY' });
  const made = (await staff('/contact-attributes')).attributes;
  assert.equal(made.find(row => row.label === 'platform').type, 'text');
  assert.equal(made.find(row => row.label === 'has_logo').type, 'boolean');
  assert.equal(made.filter(row => row.label === 'instance_id').length, 1, 'an existing field is reused, not duplicated');

  // Sending the same values again writes nothing.
  const updatedAt = profile.updatedAt;
  await new Promise(resolve => setTimeout(resolve, 20));
  await identify('/events/identity', eventKey.key, { user_id: '813', store: 'Northwind Roasting', custom_attributes: { orders: 3093, platform: 'SHOPIFY' } });
  assert.equal((await staff('/contacts/' + first.contact_id)).updatedAt, updatedAt);

  // The Messenger sign-in updates them too: a new name, a changed value, a cleared value, and a value that doesn't
  // fit its field, which is skipped without failing the sign-in.
  const messenger = await identify('/messenger/identity', messengerKey.key, {
    user_id: '813', name: 'Dan Rivera', custom_attributes: { orders: 'lots', has_logo: null, instance_id: 'northwind-2.myshopify.com', subscribed: true },
  });
  assert.ok(messenger.messenger_token.startsWith('msgid.'));
  assert.equal(messenger.contact_id, first.contact_id);
  assert.deepEqual(messenger.ignored_attributes, ['orders']);
  profile = await staff('/contacts/' + first.contact_id);
  assert.equal(profile.name, 'Dan Rivera');
  assert.equal(profile.email, 'dan@example.com');
  assert.deepEqual(values(profile), { instance_id: 'northwind-2.myshopify.com', orders: 3093, platform: 'SHOPIFY', subscribed: true });
  assert.equal(orders.type, 'number');
  assert.equal(instance.label, 'instance_id');

  // Malformed requests fail; nothing is written.
  await identify('/events/identity', eventKey.key, { user_id: '813', custom_attributes: ['instance_id'] }, 400);
  await identify('/events/identity', eventKey.key,
    { user_id: '813', custom_attributes: Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['field_' + i, i])) }, 400);
  await identify('/events/identity', eventKey.key, { user_id: '813', custom_attributes: { notes: { nested: true } } }, 400);
  await identify('/events/identity', eventKey.key, { user_id: '813', signed_up_at: '2026-01-01' }, 400);
  await identify('/events/identity', eventKey.key, { user_id: '813', store: 'x'.repeat(121) }, 400);
  assert.deepEqual(values(await staff('/contacts/' + first.contact_id)), values(profile));
});

test('Identity fields match labels loosely, convert values strictly, clear with empty text, and stop adding fields at 250', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, true, {}, undefined, undefined, null, null, [], undefined, {}, configureAiProviders({}, true));
  const { contacts } = store;
  const add = async (label, type, options = []) => (await contacts.addDefinition(1, { label, type, options })).id;
  await add('Card Added', 'boolean');
  await add('Trial End', 'date');
  await add('plan', 'select', ['Starter', 'Pro']);
  await add('orders', 'number');
  await add('note', 'text');
  await contacts.changeDefinition(1, await add('trial_end', 'date'), { archived: 1 });
  const id = await contacts.createContact(1, { name: 'Sam Lee', externalId: '42', metadata: { role: 'User' } });
  const values = async () => Object.fromEntries((await contacts.profile(1, id)).attributes.filter(a => a.value !== null).map(a => [a.label, a.value]));
  const labels = async () => (await contacts.definitions(1)).map(d => d.label);

  // Any case, underscores for spaces, and a live field over an archived one with the same key.
  let result = await contacts.applyIdentity(1, id, { attributes: { card_added: 'TRUE', trial_end: 1767225600, PLAN: 'Pro', orders: '12', note: 'first' } });
  assert.deepEqual(result, { changed: true, ignored: [] });
  assert.deepEqual(await values(), { 'Card Added': true, orders: 12, note: 'first', plan: 'Pro', 'Trial End': '2026-01-01' });
  assert.equal((await contacts.profile(1, id)).name, 'Sam Lee', 'a call without a name keeps it');

  // Impossible dates, non-decimal numbers and unknown options are skipped; empty text and null clear;
  // a new key with nothing to store adds no field.
  result = await contacts.applyIdentity(1, id, { attributes: { trial_end: '2026-02-31', orders: '0x10', plan: 'Gold', note: '  ', card_added: null, brand_new: '' } });
  assert.deepEqual(result.ignored.sort(), ['orders', 'plan', 'trial_end']);
  assert.deepEqual(await values(), { orders: 12, plan: 'Pro', 'Trial End': '2026-01-01' });
  assert.equal((await labels()).includes('brand_new'), false);
  assert.equal((await contacts.applyIdentity(1, id, { attributes: { trial_end: '2026-03-01' } })).changed, true);
  assert.equal((await values())['Trial End'], '2026-03-01');

  // Unix seconds under a *_at key make a date field, as in Intercom.
  await contacts.applyIdentity(1, id, { attributes: { renewal_at: 1767225600, seats: 3 } });
  assert.equal((await contacts.definitions(1)).find(d => d.label === 'renewal_at').type, 'date');
  assert.equal((await contacts.definitions(1)).find(d => d.label === 'seats').type, 'number');
  assert.equal((await values()).renewal_at, '2026-01-01');

  // Mixed underscores and spaces still find the field.
  const mixed = await add('trial_end date', 'text');
  await contacts.applyIdentity(1, id, { attributes: { 'Trial End_Date': 'soon' } });
  assert.equal((await values())['trial_end date'], 'soon');
  assert.equal((await labels()).filter(label => /trial.end.date/i.test(label)).length, 1);

  const live = async () => (await contacts.definitions(1)).filter(d => !d.archived).length;
  for (let i = await live(); i < 250; i++) await add(`filler ${i}`, 'text');
  result = await contacts.applyIdentity(1, id, { attributes: { one_too_many: 'x', orders: 13 } });
  assert.deepEqual(result.ignored, ['one_too_many']);
  assert.equal(await live(), 250);
  assert.equal((await values()).orders, 13);
  // Archiving a field makes room for one more.
  await contacts.changeDefinition(1, mixed, { archived: 1 });
  assert.deepEqual((await contacts.applyIdentity(1, id, { attributes: { one_too_many: 'x' } })).ignored, []);
  assert.equal((await values()).one_too_many, 'x');
});
