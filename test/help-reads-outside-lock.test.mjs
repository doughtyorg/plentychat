import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

// On Postgres a write transaction holds the database's write lock, which every process's writes wait for. A Help
// Center search reads every visible article, so public pages read in a snapshot and write their counts after it.
test('Help Center searches, article pages and Messenger articles read outside a write transaction and still count', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { knowledge } = store;
  const workspace = await store.accounts.workspaceById(1);
  const center = (await knowledge.catalog(1)).centers[0];
  const group = await knowledge.saveGroup(1, undefined, { centerId: center.id, name: 'Guides' });
  const article = await knowledge.saveArticle(1, 1, undefined, { kind: 'public', title: 'Track shipments', locale: 'en',
    body: 'Open your order page for shipment progress.', placements: [{ centerId: center.id, collectionId: group.id }], action: 'publish' });

  const resolve = knowledge.tools.resolve;
  const writing = [];
  knowledge.tools.resolve = async (...args) => {
    writing.push(store.inWriteTransaction());
    return resolve(...args);
  };
  const found = await knowledge.helpSpace(workspace, center.slug, { query: 'shipment progress', language: 'en' });
  assert.deepEqual(found.articles.map(row => row.id), [article.id]);
  assert.deepEqual((await knowledge.helpSpace(workspace, center.slug, { query: 'carrier exceptions', language: 'en' })).articles, []);
  assert.equal((await knowledge.publicContent(workspace, center.slug, { id: article.id })).article.id, article.id);
  const shared = await knowledge.sharedArticle(workspace, { id: article.id, center: center.slug, locale: 'en' }, { read: true });
  assert.match(shared.body, /shipment progress/);
  knowledge.tools.resolve = resolve;
  assert.ok(writing.length >= 3);
  assert.deepEqual(writing.filter(Boolean), []);

  const stats = await knowledge.stats(1);
  assert.ok(stats.searches.some(row => row.term === 'carrier exceptions'));
  assert.equal(stats.views, 2);
});
