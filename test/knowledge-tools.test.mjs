import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { renderArticle } from '../public/article-content.js';

async function fixture() {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { knowledge } = store;
  const workspace = await store.accounts.workspaceById(1);
  const center = await (await knowledge.catalog(1)).centers[0];
  const group = await knowledge.saveGroup(1, undefined, { centerId: center.id, name: 'Workspace guides' });
  const placement = { centerId: center.id, collectionId: group.id };
  const add = (title, body, extra = {}) => knowledge.saveArticle(1, 1, undefined, {
    kind: 'public', title, locale: 'en', body, placements: [placement], action: 'publish', ...extra,
  });
  const read = article => knowledge.publicContent(workspace, center.slug, { id: article.id });
  return { store, knowledge, workspace, center, placement, add, read };
}

test('KNW-007 updating reusable support hours changes two published articles without republishing', async () => {
  const { knowledge, workspace, center, add, read } = await fixture();
  const value = await knowledge.tools.save(1, undefined, { key: 'support-hours', label: 'Support hours', value: '09:00 to 16:00' });
  const first = await add('Contact responses', 'Support hours: {{content:support-hours}}.');
  const second = await add('Where to chat', 'Someone is available {{content:support-hours}}.');
  assert.match(renderArticle((await (await read(first)).article).body), /09:00 to 16:00/);
  assert.match(renderArticle((await (await read(second)).article).body), /09:00 to 16:00/);
  const revised = await knowledge.tools.save(1, value.key, { ...value, value: '10:00 to 19:00',
    overrides: [{ locale: 'en', centerId: center.id, value: '10:00 to 18:00 <updated>' }] });
  assert.equal(revised.revision, value.revision + 1);
  for (const saved of [first, second]) {
    const html = renderArticle((await (await read(saved)).article).body);
    assert.match(html, /10:00 to 18:00 &lt;updated&gt;/);
    assert.doesNotMatch(html, /09:00|<updated>|\{\{content/);
    assert.equal((await knowledge.article(1, saved.id)).revision, saved.revision);
  }
  const card = await knowledge.sharedArticle(workspace, { id: first.id, center: center.slug, locale: 'en' }, { read: true });
  assert.match(renderArticle(card.body), /10:00 to 18:00/);
  assert.equal((await knowledge.publicContent(workspace, center.slug, { query: '18:00' })).articles.length, 2);
});

test('KNW-038 identifies unanswered searches, three reaction types and scoped conversation evidence', async () => {
  const { store, knowledge, workspace, center, add } = await fixture();
  const article = await add('Track shipments', 'Open your order page for shipment progress.');
  const term = 'carrier route exceptions';
  const search = await knowledge.helpSpace(workspace, center.slug, { query: term, language: 'en' });
  assert.deepEqual(search.articles, []);
  const visitor = randomBytes(32).toString('base64url');
  await knowledge.tools.searchMiss(1, center.slug, term, visitor);
  const chat = await store.startChat(1, { name: 'Guest', email: 'guest@example.test', message: 'My carrier will not deliver' });
  await knowledge.tools.linkSearch(1, chat.conversation.id, visitor);
  await store.addReply(1, chat.conversation.id, 1, 'agent', 'The following article explains shipment tracking.', undefined,
    [{ id: article.id, center: center.slug, locale: 'en' }]);
  for (const reaction of ['positive', 'neutral', 'negative']) {
    await knowledge.vote(workspace, center.slug, article.id, { locale: 'en', voter: randomBytes(32).toString('base64url'), reaction });
  }
  const unanswered = (await knowledge.stats(1)).searches.find(row => row.term === term);
  assert.equal(unanswered.misses, 1);
  assert.equal(unanswered.conversations[0].id, chat.conversation.id);
  const stats = await knowledge.stats(1, article.id);
  assert.deepEqual([stats.helpful, stats.neutral, stats.negative], [1,1,1]);
  assert.equal((await stats.conversations)[0].subject, 'My carrier will not deliver');
  const other = await store.accounts.createWorkspace('Separate customers', 1);
  assert.deepEqual((await knowledge.stats(other.id)).searches, []);
  await assert.rejects(() => knowledge.stats(other.id, article.id), { status: 404 });
});

test('KNW-030 scoped article search, direct reads, votes, and historical article cards honor a contact segment', async () => {
  const { store, knowledge, workspace, center, placement, add } = await fixture();
  const scope = { id: 1, role: 'owner' };
  const segment = await store.contactSearch.save(scope, 1, undefined, {
    name: 'Premium subscribers', filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'premium@example.test' }] },
  });
  const article = await add('Premium onboarding playbook', 'Premium onboarding instructions.', { audience: segment.id });
  const { key } = await store.events.changeKey(1, false, true);
  const credential = await store.events.authenticateMessenger(key);
  const signed = email => store.events.issueMessenger(credential, { user_id: email, email });
  const premium = await signed('premium@example.test');
  const basic = await signed('basic@example.test');
  const premiumViewer = { contactId: await premium.contact_id };
  const basicViewer = { contactId: await basic.contact_id };
  assert.equal((await (await knowledge.publicContent(workspace, center.slug, { id: article.id, viewer: premiumViewer })).article).id, article.id);
  await assert.rejects(() => knowledge.publicContent(workspace, center.slug, { id: article.id, viewer: basicViewer }), { status: 404 });
  await assert.rejects(() => knowledge.publicContent(workspace, center.slug, { id: article.id }), { status: 404 });
  assert.equal((await knowledge.helpSpace(workspace, center.slug, { query: 'playbook', viewer: premiumViewer })).articles.length, 1);
  assert.equal((await knowledge.helpSpace(workspace, center.slug, { query: 'playbook', viewer: basicViewer })).articles.length, 0);
  const chat = await store.startChat(1, { name: 'Basic', email: 'basic@example.test', message: 'Help', messengerToken: basic.messenger_token });
  const reply = await store.addReply(1, chat.conversation.id, 1, 'agent', '', undefined, [{ id: article.id, center: center.slug, locale: 'en' }]);
  await store.addReply(1, chat.conversation.id, 1, 'agent', 'Earlier, we shared an article.', undefined, [], reply.messages.at(-1).id);
  const messages = (await (await store.widgetSession(1, basic.messenger_token)).thread).messages;
  assert.deepEqual(messages[1].articles, []);
  assert.equal(messages[2].quote, undefined);
  await assert.rejects(() => knowledge.vote(workspace, center.slug, article.id,
    { voter: randomBytes(32).toString('base64url'), locale: 'en', reaction: 'positive' }, basicViewer), { status: 404 });
  const opened = await knowledge.saveArticle(1, 1, article.id, { revision: article.revision, kind: 'public',
    title: 'Premium onboarding playbook', body: 'Premium onboarding instructions.', locale: 'en', audience: 'everyone',
    placements: [placement], action: 'save' });
  assert.equal(opened.audience, 'everyone');
  assert.equal((await (await knowledge.publicContent(workspace, center.slug, { id: article.id })).article).id, article.id);
});
