import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { configureDataConnectors } from '../data-connectors.mjs';
import { openStore } from '../store.mjs';

test('API-005 authorizes a private lookup, sends a bound credential, and maps only approved fields', async t => {
  const token = 'synthetic-lookup-bearer';
  const requests = [];
  const receiver = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    if (req.url === '/redirect') return res.writeHead(302, { Location: '/different' }).end();
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/oversize' ? { detail: 'Z'.repeat(48_001) } : {
      order: { status: '<ready>', quantity: 3 }, roles: ['buyer'], hidden: 'response-only-secret', bearer: req.headers.authorization,
    }));
  }).listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => new Promise(resolve => receiver.close(resolve)));
  const base = `http://127.0.0.1:${receiver.address().port}`;
  const binding = endpoint => ({ workspace: 'support-workspace', endpoint: base + endpoint, token });
  const delivery = configureDataConnectors({ SUPPORT_DATA_CONNECTOR_CREDENTIALS: JSON.stringify({
    orders: binding('/orders'), redirect: binding('/redirect'), oversize: binding('/oversize'),
  }) }, true);
  const store = await openStore(':memory:', { username: 'owner' }, false, {}, undefined, delivery);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const other = await store.accounts.createWorkspace('Separate workspace', 1);
  const developer = await store.accounts.createWorkspace('Developer fixture', 1, 'developer');
  const { dataConnectors } = store;
  const draft = { name: 'Order lookup', endpoint: base + '/orders', credential: 'orders', inputKey: 'reference', mapping: [
    { field: 'status', path: 'order.status' }, { field: 'quantity', path: 'order.quantity' }, { field: 'role', path: 'roles.0' },
    { field: 'missing', path: 'order.absent' }, { field: 'auth', path: 'bearer' },
  ] };
  assert.deepEqual((await dataConnectors.list(other)).credentials, []);
  assert.deepEqual((await dataConnectors.list(developer)).credentials, []);
  await assert.rejects(() => dataConnectors.save(other, 1, undefined, draft), { status: 409 });
  await assert.rejects(() => dataConnectors.save(workspace, 1, undefined, { ...draft, endpoint: base + '/different' }), { status: 409 });
  await assert.rejects(() => dataConnectors.save(workspace, 1, undefined, { ...draft, mapping: [{ field: 'unsafe', path: 'constructor.prototype' }] }), { status: 400 });
  const saved = await dataConnectors.save(workspace, 1, undefined, draft);
  assert.equal(saved.authorizedAt, null);
  await assert.rejects(dataConnectors.test(workspace, saved.id, { value: 'TEST-42', revision: saved.revision }), { status: 409 });
  assert.equal(requests.length, 0);

  const authorized = await dataConnectors.authorize(workspace, 1, saved.id, { authorized: true, revision: saved.revision });
  assert.ok(authorized.authorizedAt);
  const tested = await dataConnectors.test(workspace, saved.id, { value: 'TEST-42', revision: authorized.revision });
  assert.deepEqual(requests, [{ path: '/orders', authorization: 'Bearer ' + token, body: { reference: 'TEST-42' } }]);
  assert.deepEqual(tested.fields, [{ field: 'status', value: '<ready>' }, { field: 'quantity', value: 3 }, { field: 'role', value: 'buyer' },
    { field: 'missing', value: null }, { field: 'auth', value: null }]);
  assert.ok(!JSON.stringify(await dataConnectors.list(workspace)).includes(token));
  assert.ok(!JSON.stringify(await store.workspaceSecurity.findAudit(1, '', Number.MAX_SAFE_INTEGER)).includes(token));
  await assert.rejects(dataConnectors.test(other, saved.id, { value: 'TEST-42', revision: authorized.revision }), { status: 404 });

  for (const credential of ['redirect', 'oversize']) {
    const edited = await dataConnectors.save(workspace, 1, saved.id, { ...draft, endpoint: base + '/' + credential,
      credential, revision: (await dataConnectors.list(workspace)).connectors[0].revision });
    assert.equal(edited.authorizedAt, null);
    const approved = await dataConnectors.authorize(workspace, 1, saved.id, { authorized: true, revision: edited.revision });
    await assert.rejects(dataConnectors.test(workspace, saved.id, { value: 'TEST-42', revision: approved.revision }), { status: 502 });
  }
  assert.deepEqual(requests.map(request => request.path), ['/orders', '/redirect', '/oversize']);
});

test('API-005 requires approved HTTPS in live mode and a loopback-only fixture in demo', () => {
  const token = 'synthetic-lookup-bearer';
  const source = endpoint => ({
    SUPPORT_DATA_CONNECTOR_HOSTS: 'lookup.example.test',
    SUPPORT_DATA_CONNECTOR_CREDENTIALS: JSON.stringify({ orders: { workspace: 'desk', endpoint, token } }),
  });
  assert.doesNotThrow(() => configureDataConnectors(source('https://lookup.example.test/approved'), false));
  for (const endpoint of ['https://different.example.test/approved', 'http://127.0.0.1:4000/approved',
    'https://lookup.example.test/approved?destination=other', 'https://lookup.example.test:444/approved'])
    assert.throws(() => configureDataConnectors(source(endpoint), false), /approved endpoint/);
  assert.throws(() => configureDataConnectors(source('https://lookup.example.test/approved'), true), /approved endpoint/);
});
