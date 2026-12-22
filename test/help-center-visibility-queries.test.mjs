import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

// Each query is a round trip to the database on Postgres (about 2.6 ms in production), so a Help Center page checks
// who may read its articles with one query for every article's audience, not one per article.
test('the Help Center home and search check article audiences with one query, whatever the number of articles', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { knowledge } = store;
  const workspace = await store.accounts.workspaceById(1);
  const center = (await knowledge.catalog(1)).centers[0];
  const group = await knowledge.saveGroup(1, undefined, { centerId: center.id, name: 'Guides' });
  const segment = await store.contactSearch.save({ id: 1, role: 'owner' }, 1, undefined, {
    name: 'Premium subscribers', filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'premium@example.test' }] },
  });
  const add = (title, audience) => knowledge.saveArticle(1, 1, undefined, { kind: 'public', title, locale: 'en',
    body: `${title}: shipping guide.`, placements: [{ centerId: center.id, collectionId: group.id }], action: 'publish',
    ...(audience && { audience }) });
  const open = [];
  for (let n = 1; n <= 20; n++) open.push(await add(`Guide ${n}`));
  const members = await add('Members guide', 'signed-in');
  const premiumOnly = await add('Premium guide', segment.id);

  const { key } = await store.events.changeKey(1, false, true);
  const credential = await store.events.authenticateMessenger(key);
  const signed = async email => ({ contactId: await (await store.events.issueMessenger(credential, { user_id: email, email })).contact_id });
  const premium = await signed('premium@example.test');
  const basic = await signed('basic@example.test');

  const ids = articles => articles.map(article => article.id).sort((a, b) => a - b);
  const everyone = ids(open);
  const queries = async read => {
    const before = store.statementsRun();
    const result = await read();
    return { result, count: store.statementsRun() - before };
  };
  const home = viewer => queries(() => knowledge.helpSpace(workspace, center.slug, { language: 'en', viewer }));
  const search = viewer => queries(() => knowledge.helpSpace(workspace, center.slug, { query: 'shipping guide', language: 'en', viewer }));

  const anonymous = await search(null);
  assert.deepEqual(ids(anonymous.result.articles), everyone);
  assert.deepEqual(ids((await search(basic)).result.articles), [...everyone, members.id].sort((a, b) => a - b));
  const premiumSearch = await search(premium);
  assert.deepEqual(ids(premiumSearch.result.articles), [...everyone, members.id, premiumOnly.id].sort((a, b) => a - b));

  // Ten more open articles add no queries for their audiences (the old code made one each).
  const homeBefore = (await home(null)).count;
  const searchBefore = anonymous.count;
  for (let n = 21; n <= 30; n++) await add(`Guide ${n}`);
  const homeAfter = await home(null);
  const searchAfter = await search(null);
  assert.equal(searchAfter.result.articles.length, 30);
  assert.ok(homeAfter.count - homeBefore <= 1, `home: ${homeBefore} queries, then ${homeAfter.count}`);
  assert.ok(searchAfter.count - searchBefore <= 1, `search: ${searchBefore} queries, then ${searchAfter.count}`);
  assert.ok(searchAfter.count < 20, `search made ${searchAfter.count} queries`);

  // Article pages, Messenger cards and shared links keep the same rules.
  await assert.rejects(knowledge.publicContent(workspace, center.slug, { id: premiumOnly.id, viewer: basic }), { status: 404 });
  assert.equal((await knowledge.publicContent(workspace, center.slug, { id: premiumOnly.id, viewer: premium })).article.id, premiumOnly.id);
  assert.deepEqual(ids(await knowledge.visibleAmong(1, [premiumOnly, members, open[0]], null)), [open[0].id]);
  assert.deepEqual((await knowledge.share(workspace, 'guide', true)).map(card => card.id).includes(members.id), false);
});
