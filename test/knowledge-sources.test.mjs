import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { renderArticle } from '../public/article-content.js';
import { configureKnowledgeSnapshots } from '../knowledge-snapshot-pulls.mjs';

async function fixture() {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { knowledge } = store;
  const workspace = await store.accounts.workspaceById(1);
  const center = await (await knowledge.catalog(1)).centers[0];
  return { store, knowledge, workspace, center };
}

test('KNW-014 refreshes managed wiki pages by ID while a native import remains independently editable', async () => {
  const { store, knowledge } = await fixture();
  const first = { pages: [
    { id: 'guide', title: 'Packing notes', markdown: 'Use a box.' },
    { id: 'old', title: 'Old vendor notes', html: '<p>Old stock.</p>' },
  ] };
  const save = (mode, name, exported) => knowledge.sources.save(1, 1, undefined, { mode, name, exported });
  const oneTime = await save('once', 'Native operations copy', first);
  const imported = await save('managed', 'Warehouse wiki', first);
  const byFolder = async (folder, title) => (await knowledge.catalog(1)).articles.find(row => row.folderId === folder && row.title === title);
  const managed = await byFolder(imported.folderId, 'Packing notes');
  const native = await byFolder(oneTime.folderId, 'Packing notes');
  const edit = { title: 'Packing notes', body: 'Local copy changed independently.' };
  await assert.rejects(() => knowledge.saveArticle(1, 1, managed.id, { ...edit, revision: managed.revision }), { status: 409 });
  await knowledge.saveArticle(1, 1, native.id, { ...edit, revision: native.revision });
  await assert.rejects(() => knowledge.moveToFolder(1, 1, { articles: [{ id: managed.id, revision: managed.revision }], folderId: oneTime.folderId }), { status: 409 });
  const refreshed = { pages: [{ id: 'guide', title: 'Packing notes', markdown: 'Use padded packaging.' }] };
  const refresh = (workspace, source, exported) => knowledge.sources.save(workspace, 1, source.id, { revision: source.revision, exported });
  const updated = await refresh(1, imported.source, refreshed);
  assert.deepEqual([updated.added, updated.updated, updated.archived, updated.source.articleCount], [0, 1, 1, 1]);
  const detail = id => knowledge.article(1, id);
  assert.equal((await detail(managed.id)).translations[0].body, 'Use padded packaging.');
  assert.equal((await detail(native.id)).translations[0].body, 'Local copy changed independently.');
  assert.equal((await detail((await byFolder(imported.folderId, 'Old vendor notes')).id)).archived, 1);
  const unchanged = await refresh(1, updated.source, refreshed);
  assert.equal(unchanged.updated, 0);
  await assert.rejects(() => refresh(1, imported.source, first), { status: 412 });
  const other = await store.accounts.createWorkspace('Other workspace', 1);
  await assert.rejects(() => refresh(other.id, unchanged.source, first), { status: 404 });
  assert.deepEqual(await knowledge.sources.list(other.id), []);
});

test('KNW-015 imports published Zendesk articles into nested collections as sanitized editable drafts', async () => {
  const { knowledge, workspace, center } = await fixture();
  const exported = {
    categories: [{ id: 10, name: 'Shipping' }],
    sections: [{ id: 20, category_id: 10, name: 'Shipping delays' }],
    articles: [
      { id: 30, section_id: 20, locale: 'en-us', title: 'Track a package', body: '<p>Check <strong>tracking</strong>.</p>' },
      { id: 31, section_id: 20, user_segment_id: 14, title: 'Private data', body: '<p>Confidential</p>' },
      { id: 32, section_id: 20, draft: true, title: 'New data', body: '<p>Draft</p>' },
    ],
  };
  const saved = await knowledge.sources.save(1, 1, undefined, { mode: 'zendesk', centerId: center.id, exported });
  assert.deepEqual(saved, { added: 1, skipped: 2, collections: 2 });
  const catalog = await knowledge.catalog(1);
  const group = title => catalog.groups.find(row => row.name === title);
  const article = catalog.articles.find(row => row.title === 'Track a package');
  assert.equal(group('Shipping delays').parentId, group('Shipping').id);
  assert.deepEqual(article.placements, [{ centerId: center.id, collectionId: group('Shipping delays').id, position: 0 }]);
  assert.equal(article.publishedCount, 0);
  await assert.rejects(() => knowledge.publicContent(workspace, center.slug, { id: article.id }), { status: 404 });
  const draft = (await knowledge.article(1, article.id)).translations[0];
  assert.match(renderArticle(draft.body), /<strong>tracking<\/strong>/);
  const live = await knowledge.saveArticle(1, 1, article.id, { ...draft, revision: article.revision, action: 'publish' });
  assert.equal((await (await knowledge.publicContent(workspace, center.slug, { id: live.id })).article).id, live.id);
  assert.equal((await knowledge.catalog(1)).articles.some(row => row.title === 'Private data'), false);

  const mirrored = await knowledge.sources.save(1, 1, undefined, { mode: 'zendesk-managed', name: 'Managed articles', exported }, 'zendesk-guide');
  const mirror = (await knowledge.catalog(1)).articles.find(row => row.folderId === mirrored.folderId);
  assert.equal(mirrored.source.snapshotKey, 'zendesk-guide');
  assert.equal(mirror.publishedCount, 0);
  assert.deepEqual(mirror.placements, []);
  await assert.rejects(() => knowledge.saveArticle(1, 1, mirror.id, { action: 'archive', revision: mirror.revision }), { status: 409 });
  const revised = { ...exported, articles: [{ ...exported.articles[0], body: '<p>Use the tracking number instead.</p>' }] };
  const refresh = { revision: mirrored.source.revision, exported: revised };
  await assert.rejects(() => knowledge.sources.save(1, 1, mirrored.source.id, refresh), { status: 400 });
  const result = await knowledge.sources.save(1, 1, mirrored.source.id, refresh, 'zendesk-guide');
  assert.equal(result.updated, 1);
  assert.match((await knowledge.article(1, mirror.id)).translations[0].body, /Use the tracking number instead/);
  assert.doesNotMatch((await (await knowledge.publicContent(workspace, center.slug, { id: live.id })).article).body, /Use the tracking number instead/);
});

test('KNW-014 and KNW-015 only expose snapshot labels for approved workspaces and formats', async () => {
  const row = { id: 'staff-wiki', name: 'Staff wiki', workspace: 'operations', format: 'wiki', url: 'http://127.0.0.1:8417/snapshot' };
  const env = entry => ({ SUPPORT_KNOWLEDGE_SNAPSHOTS: JSON.stringify([entry]) });
  assert.throws(() => configureKnowledgeSnapshots(env(row), false), /authorized URL/);
  assert.throws(() => configureKnowledgeSnapshots(env({ ...row, url: 'http://employee:secret@127.0.0.1:8417/snapshot' }), true), /authorized URL/);
  const pull = configureKnowledgeSnapshots(env(row), true);
  assert.deepEqual(pull.forWorkspace('operations'), [{ id: 'staff-wiki', name: 'Staff wiki', format: 'wiki' }]);
  assert.deepEqual(pull.forWorkspace('separate'), []);
  await assert.rejects(pull.read('separate', 'staff-wiki', 'wiki'), { status: 404 });
  await assert.rejects(pull.read('operations', 'staff-wiki', 'zendesk'), { status: 404 });
});

test('KNW-042 first-party engagement analytics are disabled by default and require separate center consent', async () => {
  const { knowledge, workspace, center } = await fixture();
  await assert.rejects(() => knowledge.helpAnalytics(workspace, center.slug, 'view', true), { status: 404 });
  const updated = await knowledge.saveCenter(1, center.id, { ...center, analyticsConsent: true, analyticsMessage: 'Optional views.' });
  assert.equal(updated.analyticsMessage, 'Optional views.');
  await assert.rejects(() => knowledge.helpAnalytics(workspace, center.slug, 'view', false), { status: 403 });
  await knowledge.helpAnalytics(workspace, center.slug, 'decline', false);
  await knowledge.helpAnalytics(workspace, center.slug, 'accept', false);
  assert.equal((await (await knowledge.catalog(1)).centers[0]).analyticsViews, 0);
  await knowledge.helpAnalytics(workspace, center.slug, 'view', true);
  assert.equal((await (await knowledge.catalog(1)).centers[0]).analyticsViews, 1);
  const second = await knowledge.saveCenter(1, undefined, { ...center, slug: 'secondary', analyticsConsent: true });
  assert.equal((await (await knowledge.catalog(1)).centers.find(row => row.id === second.id)).analyticsViews, 0);
});
