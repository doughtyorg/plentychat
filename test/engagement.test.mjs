import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { renderNewsCenter } from '../engagement.mjs';
import { messageParts } from '../public/message-links.js';

async function fixture() {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { engagement } = store;
  const workspace = 1;
  const token = () => randomBytes(32).toString('base64url');
  const now = Date.now();
  const visitor = (id = token(), page = '/') => store.widgetEngagementViewer(workspace, '', id, page);
  const contact = async name => {
    const started = await store.startChat(workspace, { name, email: name.toLowerCase() + '@example.test', message: 'Hello' });
    return store.widgetEngagementViewer(workspace, started.token, token(), '/');
  };
  const publish = async (kind, input) => {
    const draft = await engagement.save(workspace, kind, undefined, input, now);
    return engagement.publish(workspace, draft.id, draft.revision, true, now);
  };
  const act = (document, viewer, data) => engagement.act(workspace, viewer, { id: document.id, version: document.version, ...data }, now + 1000);
  return { store, engagement, workspace, now, publish, visitor, contact, act };
}

test('OUT-038 a message retains an actionable workspace checklist link and rechecks the linked audience', async () => {
  const { store, engagement, workspace, now, publish, visitor, contact } = await fixture();
  const eligible = await contact('Casey');
  const audience = await store.contactSearch.save({ id: workspace, role: 'owner' }, 1, undefined, {
    name: 'Eligible onboarding customers', filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'casey@example.test' }] },
  });
  const item = await publish('checklist', { title: 'Your onboarding', description: 'Start here', delivery: 'link', audience: audience.id,
    tasks: [{ id: 'review', label: 'Review details', mode: 'manual' }],
  });
  await engagement.save(workspace, 'checklist', undefined, { title: 'Your onboarding draft', tasks: [{ id: 'draft', label: 'Draft item', mode: 'manual' }] }, now);
  assert.deepEqual(await engagement.checklistLinks(workspace, 'onboarding start'), [{ slug: item.slug, title: 'Your onboarding', description: 'Start here' }]);
  const url = '/chat?engagement=' + item.slug;
  const body = `A quick reminder. [Your onboarding](${url}) after setup.`;
  assert.deepEqual(messageParts(body), [{ text: 'A quick reminder. ' }, { text: 'Your onboarding', href: url, checklist: item.slug }, { text: ' after setup.' }]);
  assert.deepEqual(messageParts('[Remote](//example.test) [Invalid](/chat?engagement=other)'), [{ text: '[Remote](//example.test) [Invalid](/chat?engagement=other)' }]);
  const help = '/help/support/workspace/article/7?lang=en';
  assert.deepEqual(messageParts(`[Article](${help})`), [{ text: 'Article', href: help, article: { id: 7, center: 'workspace', locale: 'en' } }]);
  assert.deepEqual(messageParts(`[Article]( ${help} )`), messageParts(`[Article](${help})`));
  assert.deepEqual(await engagement.widget(workspace, eligible), []);
  assert.deepEqual((await engagement.widget(workspace, eligible, item.slug)).map(row => row.id), [item.id]);
  assert.deepEqual(await engagement.widget(workspace, await visitor(), item.slug), []);
});

test('OUT-029 delivers an audience- and device-targeted announcement and records emoji reactions without a reply', async () => {
  const { store, engagement, workspace, now, publish, visitor, contact, act } = await fixture();
  const member = { ...await contact('Casey'), device: 'desktop' };
  const audience = await store.contactSearch.save({ id: workspace, role: 'owner' }, 1, undefined, {
    name: 'Eligible announcement customers', filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'casey@example.test' }] },
  });
  const base = { title: 'A new launch', page: '/', device: 'desktop', size: 'large', audience: audience.id,
    items: [{ body: '## Ready to go\n\nThe new **portal** is here.' }] };
  const document = await publish('post', { ...base, replyMode: 'reactions' });
  assert.equal(document.kind, 'post');
  const legacyFeed = await publish('news', { title: 'The updates feed', publicCenter: true, items: [{ id: 'welcome', title: 'Welcome', body: 'News' }] });
  assert.deepEqual((await engagement.widget(workspace, member)).map(row => row.kind), ['post', 'news']);
  assert.deepEqual((await engagement.widget(workspace, { ...member, device: 'mobile' })).map(row => row.kind), ['news']);
  assert.deepEqual((await engagement.widget(workspace, { ...await visitor(), device: 'desktop' })).map(row => row.kind), ['news']);
  assert.ok(await engagement.newsCenter(legacyFeed.slug));
  assert.equal(await engagement.newsCenter(document.slug), null);
  const use = (item, viewer, data) => act(item, viewer, { stepId: 'post', ...data });
  await assert.rejects(() => use(document, { ...member, device: 'mobile' }, { action: 'open' }), { status: 404 });
  await assert.rejects(() => use(document, member, { action: 'react', reaction: 'celebrate' }), { status: 400 });
  assert.equal((await use(document, member, { action: 'open' })).size, 'large');
  await assert.rejects(() => use(document, member, { action: 'reply', reply: 'Text' }), { status: 400 });
  assert.equal((await use(document, member, { action: 'react', reaction: 'celebrate' })).reaction, 'celebrate');
  assert.equal((await use(document, member, { action: 'dismiss' })).dismissed, true);
  const reopened = await (await engagement.widget(workspace, { ...member, visitorToken: (await visitor()).visitorToken }))[0];
  assert.equal(reopened.dismissed, true);
  assert.equal(reopened.reaction, 'celebrate');
  const report = await engagement.report(workspace, document.id, document.version, now, now + 1000);
  assert.deepEqual(report.stats[0], { id: 'post', label: base.title, opened: 1, replied: 0,
    reactions: { like: 0, love: 0, celebrate: 1 }, clicked: 0, reacted: 1 });

  const written = await publish('post', { ...base, title: 'Tell us about the update', replyMode: 'written' });
  await use(written, member, { action: 'open' });
  await assert.rejects(() => use(written, member, { action: 'react', reaction: 'like' }), { status: 400 });
  assert.equal((await use(written, member, { action: 'reply', reply: 'I’m ready.' })).replied, true);
  assert.deepEqual((await engagement.report(workspace, written.id)).written, [{ respondent: 'Casey', reply: 'I’m ready.' }]);
  const disabled = await publish('post', { ...base, title: 'For information', replyMode: 'disabled' });
  await use(disabled, member, { action: 'open' });
  await assert.rejects(() => use(disabled, member, { action: 'reply', reply: 'Text' }), { status: 400 });
  await assert.rejects(() => use(disabled, member, { action: 'react', reaction: 'like' }), { status: 400 });
});

test('OUT-050, OUT-051, OUT-052 and OUT-054 publish ratings and text, branch in order, map a number and export actual answers', async () => {
  const { store, engagement, workspace, publish, contact, act } = await fixture();
  const attr = await store.contacts.addDefinition(workspace, { label: 'Monthly hours', type: 'number', options: [] });
  const a = await contact('Casey');
  const b = await contact('Drew');
  const document = await publish('survey', { title: 'Onboarding feedback', size: 'large', questions: [
    { id: 'score', label: 'Rate setup', type: 'rating', next: 'high', rules: [
      { operator: 'lte', value: 3, target: 'low' },
      { operator: 'lte', value: 4, target: 'high' },
    ] },
    { id: 'low', label: 'What got in your way?', type: 'text', next: 'hours' },
    { id: 'high', label: 'What worked well?', type: 'text' },
    { id: 'hours', label: 'How many hours?', type: 'number', attributeId: attr.id },
  ] });
  const answer = (who, questionId, answer) => act(document, who, { action: 'answer', questionId, answer });
  assert.equal((await (await engagement.widget(workspace, a))[0]).size, 'large');
  assert.equal((await answer(a, 'score', 2)).question.id, 'low');
  assert.equal((await answer(a, 'low', 'Instructions were unclear.')).question.id, 'hours');
  await assert.rejects(() => answer(a, 'high', 'Wrong step'), { status: 409 });
  assert.equal((await answer(a, 'hours', 31)).complete, true);
  assert.equal((await answer(b, 'score', 5)).question.id, 'high');
  assert.equal((await answer(b, 'high', 'The initial checklist worked.')).question.id, 'hours');
  assert.equal((await answer(b, 'hours', 7)).complete, true);

  const profile = await store.contactProfile(workspace, a.contactId);
  assert.equal(profile.attributes.find(item => item.id === attr.id).value, 31);
  const matches = await store.contactSearch.search({ id: workspace, role: 'owner' }, 1, {
    filter: { match: 'all', rules: [{ field: 'attribute:' + attr.id, operator: 'is', value: 31 }] },
  });
  assert.equal(matches.total, 1);
  const report = await engagement.report(workspace, document.id);
  assert.equal(report.completed, 2);
  const byName = Object.fromEntries(report.responses.map(row => [row.respondent, row.progress.answers]));
  assert.deepEqual(byName.Casey, { score: 2, low: 'Instructions were unclear.', hours: 31 });
  assert.deepEqual(byName.Drew, { score: 5, high: 'The initial checklist worked.', hours: 7 });
  const csv = await engagement.csv(workspace, document.id);
  assert.match(csv, /"Casey","casey@example.test","Complete",[^\r\n]+"2","Instructions were unclear\.","","31"/);
  assert.match(csv, /"Drew","drew@example.test","Complete",[^\r\n]+"5","","The initial checklist worked\.","7"/);
  const wrongWorkspace = await store.accounts.createWorkspace('Separate workspace', 1);
  await assert.rejects(() => engagement.report(wrongWorkspace.id, document.id), { status: 404 });
});

test('OUT-047, OUT-048, OUT-049 and MSG-013 share a checklist without auto-targeting and persist manual and event-backed steps', async () => {
  const { store, engagement, workspace, now, publish, visitor, contact, act } = await fixture();
  const a = await contact('Casey');
  const b = await contact('Drew');
  const document = await publish('checklist', { title: 'Welcome checklist', delivery: 'link', tasks: [
    { id: 'guide', label: 'Review the guide', mode: 'manual', link: '/help' },
    { id: 'first-project', label: 'Create a project', mode: 'event', event: 'project-created' },
  ] });
  assert.deepEqual(await engagement.widget(workspace, a), []);
  assert.deepEqual(await engagement.widget(workspace, await visitor()), []);
  assert.deepEqual((await (await engagement.widget(workspace, a, document.slug))[0]).tasks.map(task => task.complete), [false, false]);
  const action = (who, data) => act(document, who, { ...data, shared: document.slug });
  await action(a, { action: 'view' });
  await action(b, { action: 'view' });
  await assert.rejects(() => action(a, { action: 'complete', stepId: 'first-project' }), { status: 400 });
  await action(a, { action: 'complete', stepId: 'guide' });
  await store.events.record(workspace, a.contactId, 'server', {
    name: 'project-created', occurredAt: Math.floor(now / 1000), metadata: '{}',
  });
  const reopened = { ...a, visitorToken: (await visitor()).visitorToken };
  assert.deepEqual((await (await engagement.widget(workspace, reopened, document.slug))[0]).tasks.map(task => task.complete), [true, true]);
  const report = await engagement.report(workspace, document.id);
  assert.equal(report.participants, 2);
  assert.equal(report.stats[1].completed, 1);
  assert.equal(report.completed, 1);
});

test('OUT-055, OUT-056, OUT-057 and MSG-012 select one matching Newsfeed, retain it after reopening, and count opens separately', async () => {
  const { engagement, workspace, publish, visitor, act } = await fixture();
  const anonymous = await visitor();
  const lower = await publish('news', { title: 'General news', priority: 3, items: [
    { id: 'intro', title: 'General announcement', body: 'General update' },
  ] });
  const upper = await publish('news', { title: 'Release notes', audience: 'visitors', priority: 1, publicCenter: true, items: [
    { id: 'one', title: 'First release', body: 'First release body', link: '/help' },
    { id: 'two', title: 'Second release', body: 'Second release body <visible as text>' },
  ] });
  assert.deepEqual((await engagement.widget(workspace, anonymous)).map(feed => feed.title), ['Release notes']);
  assert.deepEqual((await engagement.widget(workspace, { ...anonymous, signedIn: true })).map(feed => feed.title), ['General news']);
  assert.equal(await engagement.newsCenter(lower.slug), null);
  const page = renderNewsCenter(await engagement.newsCenter(upper.slug));
  assert.match(page, /id="two"/);
  assert.match(page, /&lt;visible as text&gt;/);
  assert.doesNotMatch(page, /<visible as text>/);
  assert.equal((await engagement.report(workspace, upper.id)).stats[0].opened, 0);
  await act(upper, anonymous, { action: 'open', stepId: 'one' });
  await act(upper, anonymous, { action: 'open', stepId: 'two' });
  await act(upper, anonymous, { action: 'react', stepId: 'two', reaction: 'celebrate' });
  const reopened = await (await engagement.widget(workspace, { ...anonymous }))[0];
  assert.equal(reopened.items[1].reaction, 'celebrate');
  assert.deepEqual((await engagement.report(workspace, upper.id)).stats.map(({ opened, clicked, reacted }) => [opened, clicked, reacted]), [[1, 0, 0], [1, 0, 1]]);
});
