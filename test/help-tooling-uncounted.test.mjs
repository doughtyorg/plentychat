import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

// PlentyChat's own tooling (a deploy's load test) reads customers' Help Centers like a visitor, but must not add to
// their views and searches. The Cloudflare Worker marks such a request x-bettercom-tooling (see
// test/cloudflare-worker-nodes.test.mjs); the app serves it in full and records nothing.

async function publishedCenter(store) {
  const { knowledge } = store;
  const center = (await knowledge.catalog(1)).centers[0];
  await knowledge.saveCenter(1, center.id, { ...center, relatedArticles: true });
  const group = await knowledge.saveGroup(1, undefined, { centerId: center.id, name: 'Shipping' });
  const publish = (title, body) => knowledge.saveArticle(1, 1, undefined, { kind: 'public', title, locale: 'en', body,
    placements: [{ centerId: center.id, collectionId: group.id }], action: 'publish' });
  const article = await publish('Track a shipment', 'Open your order page to follow the shipment.');
  await publish('Shipment delays', 'A shipment can wait at customs for a few days.');
  return { center, article };
}

test('a page served with record false is the same page, and adds no view or search', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { knowledge } = store;
  const workspace = await store.accounts.workspaceById(1);
  const { center, article } = await publishedCenter(store);
  const page = options => knowledge.publicContent(workspace, center.slug, { language: 'en', ...options });
  const totals = async () => {
    const stats = await knowledge.stats(1);
    return { views: stats.views, searches: stats.searches.reduce((sum, row) => sum + row.searches, 0) };
  };

  const quiet = await page({ id: article.id, record: false });
  assert.equal(quiet.related.length, 1);
  assert.deepEqual(quiet, await page({ id: article.id }));
  assert.deepEqual(await page({ query: 'shipment', record: false }), await page({ query: 'shipment' }));
  const space = { language: 'en', query: 'customs' };
  assert.deepEqual(await knowledge.helpSpace(workspace, center.slug, { ...space, record: false }),
    await knowledge.helpSpace(workspace, center.slug, space));
  const reference = { id: article.id, center: center.slug, locale: 'en' };
  assert.deepEqual(await knowledge.sharedArticle(workspace, reference, { read: true, record: false }),
    await knowledge.sharedArticle(workspace, reference, { read: true }));
  // Each call without record: false counted once.
  assert.deepEqual(await totals(), { views: 2, searches: 2 });

  for (let round = 0; round < 3; round++) {
    await page({ id: article.id, record: false });
    await page({ query: 'delays', record: false });
    await knowledge.helpSpace(workspace, center.slug, { language: 'en', query: 'order page', record: false });
    await knowledge.sharedArticle(workspace, reference, { read: true, record: false });
  }
  assert.deepEqual(await totals(), { views: 2, searches: 2 });
  assert.equal((await knowledge.stats(1)).searches.some(row => ['delays', 'order page'].includes(row.term)), false);
});

async function startServer(t, env) {
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:', SUPPORT_USER: 'owner',
      SUPPORT_PASSWORD: 'tooling-test-password', SUPPORT_ORIGIN: '', SUPPORT_SERVICE_NAME: '', SUPPORT_WORKSPACE_NAME: '',
      SUPPORT_BEHIND_WORKER: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill();
    await exited;
  });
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
  const authorization = 'Basic ' + Buffer.from('owner:tooling-test-password').toString('base64');
  const desk = async (path, method = 'GET', payload) => {
    const response = await fetch(base + '/api/workspaces/1/knowledge' + path, { method, body: payload && JSON.stringify(payload),
      headers: { Authorization: authorization, ...(payload && { 'Content-Type': 'application/json', Origin: base }) } });
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    return body;
  };
  const { centers: [center] } = await desk('');
  const group = await desk('/groups', 'POST', { centerId: center.id, name: 'Shipping' });
  const content = { kind: 'public', locale: 'en', title: 'Track a shipment', body: 'Open your order page to follow the shipment.',
    placements: [{ centerId: center.id, collectionId: group.id }] };
  const draft = await desk('/articles', 'POST', content);
  await desk('/articles/' + draft.id, 'PATCH', { ...content, revision: draft.revision, action: 'publish' });
  const root = (await fetch(base + '/help', { redirect: 'manual' })).headers.get('location');
  assert.match(root, new RegExp('^/help/[a-z0-9-]+/' + center.slug + '$'));
  const read = async (path, headers = {}) => {
    const response = await fetch(base + path, { headers });
    const text = await response.text();
    assert.equal(response.status, 200, path + ' ' + text);
    // The load script stops sending Help Center reads that lack this answer.
    const unrecorded = env.SUPPORT_BEHIND_WORKER === '1' && headers['x-bettercom-tooling'] === '1';
    assert.equal(response.headers.get('x-bettercom-tooling'), unrecorded ? 'unrecorded' : null, path);
    return text;
  };
  // One of each counted read: the article page, a Help Center search, a Messenger search and a Messenger article.
  const visit = async (headers = {}) => {
    assert.match(await read(root + '/article/' + draft.id + '?lang=en', headers), /follow the shipment/);
    assert.match(await read(root + '?lang=en&q=shipment', headers), /Track a shipment/);
    assert.match(await read('/api/widget/help?q=order+page', headers), /Track a shipment/);
    assert.match(await read('/api/widget/articles/' + draft.id + '?center=' + center.slug + '&lang=en', headers), /follow the shipment/);
  };
  const totals = async () => {
    const stats = await desk('/stats');
    return { views: stats.views, searches: stats.searches.reduce((sum, row) => sum + row.searches, 0) };
  };
  return { visit, totals };
}

test('behind the Worker, a request it marked as tooling is served in full and counted nowhere', { timeout: 30_000 }, async t => {
  const server = await startServer(t, { SUPPORT_BEHIND_WORKER: '1' });
  await server.visit({ 'x-bettercom-tooling': '1' });
  await server.visit({ 'x-bettercom-tooling': '1' });
  assert.deepEqual(await server.totals(), { views: 0, searches: 0 });
  await server.visit();
  assert.deepEqual(await server.totals(), { views: 2, searches: 2 });
  await server.visit({ 'x-bettercom-tooling': 'yes' });
  assert.deepEqual(await server.totals(), { views: 4, searches: 4 });
});

test('without the Worker in front, the tooling mark is anyone\'s and counts as a visit', { timeout: 30_000 }, async t => {
  const server = await startServer(t, {});
  await server.visit({ 'x-bettercom-tooling': '1' });
  assert.deepEqual(await server.totals(), { views: 2, searches: 2 });
});
