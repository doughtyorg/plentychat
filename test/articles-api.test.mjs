import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { renderArticle } from '../public/article-content.js';

test('KNW-044 scoped API credentials export public articles and retain formatted draft and published versions', async () => {
  const { accounts, articlesApi, knowledge } = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const workspace = await accounts.workspaceById(1);
  const other = await accounts.createWorkspace('Separate support', 1);
  const center = (await articlesApi.placements(workspace.id)).centers[0];
  const { key } = await articlesApi.changeKey(workspace.id, 1, { rotate: false, scope: 'write' });
  const auth = await articlesApi.authenticate(key);
  assert.deepEqual({ ...auth }, { workspaceId: 1, actor: 1, scope: 'write' });
  assert.notEqual((await articlesApi.keyStatus(workspace.id)).lastFour, key);
  const internal = await knowledge.saveArticle(workspace.id, 1, undefined, {
    kind: 'internal', title: 'Team-only notes', body: 'Team-only body',
  });
  const another = await knowledge.saveArticle(other.id, 1, undefined, {
    kind: 'public', title: 'Another workspace', body: 'Another workspace draft',
  });
  for (const id of [internal.id, another.id]) {
    await assert.rejects(() => articlesApi.article(workspace.id, id), { status: 404 });
    await assert.rejects(() => articlesApi.save(auth, id, { revision: 1, title: 'New title' }), { status: 404 });
  }
  const published = await articlesApi.save(auth, undefined, {
    title: 'Troubleshoot delivery', description: 'Public support', action: 'publish',
    format: 'html', body: '<p><strong>Original</strong> guidance.</p>',
    placements: [{ centerId: center.id }],
  });
  const changed = await articlesApi.save(auth, published.id, { revision: published.revision,
    body: '<h2>New instructions</h2><p><em>Keep order details handy.</em></p>' });
  const note = changed.translations[0];
  assert.equal(note.title, 'Troubleshoot delivery');
  assert.equal(note.format, 'html');
  assert.match(note.body, /<em>Keep order details handy\.<\/em>/);
  assert.match(note.published.body, /Original/);
  await assert.rejects(() => articlesApi.save(auth, published.id, { revision: 1, title: 'Stale change' }), { status: 412 });
  const live = await articlesApi.save(auth, published.id, { revision: changed.revision, action: 'publish' });
  assert.equal(live.translations[0].published.body, note.body);
  const { article } = await knowledge.publicContent(workspace, center.slug, { id: published.id });
  assert.match(renderArticle(article.body), /<h2>New instructions<\/h2>/);
  const page = await articlesApi.list(workspace.id, 0, 1);
  assert.deepEqual(page.articles.map(row => row.id), [published.id]);
  assert.equal(page.next, null);

  const readKey = (await articlesApi.changeKey(workspace.id, 1, { rotate: true, scope: 'read' })).key;
  assert.equal(await articlesApi.authenticate(key), undefined);
  await assert.rejects(async () => articlesApi.save(await articlesApi.authenticate(readKey), published.id, {}), { status: 403 });
  await articlesApi.revoke(workspace.id);
  assert.equal(await articlesApi.authenticate(readKey), undefined);
});
