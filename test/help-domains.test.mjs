import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes } from 'node:crypto';
import { configureHelpDomains, helpDomainLinks, helpDomainRequest } from '../help-domains.mjs';
import { renderLinkedArticle } from '../article-html.mjs';
import { openStore } from '../store.mjs';

test('KNW-040 serves only explicitly mapped Help hostnames through the approved proxy', async () => {
  const key = randomBytes(32).toString('base64url');
  const binding = { hostname: 'help.example.test', workspace: 'example', center: 'support' };
  const instructions = { appOrigin: 'https://desk.example.test', localBackend: true, demo: false, isLoopback: value => value === '127.0.0.1' };
  const configure = (value, options = {}) => configureHelpDomains(JSON.stringify(value), key, { ...instructions, ...options });
  assert.throws(() => configure([binding], { localBackend: false }), /loopback backend/);
  assert.throws(() => configure([binding, { ...binding, hostname: 'other.example.test' }]), /only once/);
  assert.throws(() => configure([{ ...binding, hostname: 'desk.example.test' }]), /lowercase hostname/);
  assert.throws(() => configure([{ ...binding, hostname: 'help.example.test:8080' }]), /lowercase hostname/);
  const domains = configure([binding]);
  const req = (authority, proof, options = {}) => ({
    url: '/article/15', socket: { remoteAddress: '127.0.0.1' },
    headersDistinct: { host: Array.isArray(authority) ? authority : [authority],
      ...(proof && { 'x-bettercom-help-proxy': [proof] }), 'x-forwarded-host': ['help.example.test'] },
    ...options,
  });
  assert.equal(domains.approved('example', 'support'), 'help.example.test');
  assert.equal(domains.approved('other', 'support'), '');
  assert.deepEqual(await domains.route(req(binding.hostname, key)), binding);
  assert.equal(await domains.route(req('desk.example.test', key)), null);
  await assert.rejects(() => domains.route(req('unconfigured.example.test', key)), { status: 421 });
  await assert.rejects(() => domains.route(req(binding.hostname)), { status: 421 });
  await assert.rejects(() => domains.route(req([binding.hostname, 'desk.example.test'], key)), { status: 421 });
  await assert.rejects(() => domains.route(req(binding.hostname, key, { socket: { remoteAddress: '192.0.2.10' } })), { status: 421 });
  await assert.rejects(() => domains.route(req('desk.example.test', key, { url: 'https://help.example.test/desk' })), { status: 400 });
});

test('KNW-040 alias routes and authored links preserve only safe published Help destinations', () => {
  assert.deepEqual(helpDomainRequest('/article/42?lang=es'), { path: '/article/42', id: 42, language: 'es', query: '' });
  assert.deepEqual(helpDomainRequest('/?lang=en&q=shipping+times'), { path: '/', language: 'en', query: 'shipping times' });
  assert.deepEqual(helpDomainRequest('/help/colors/632b02.css'), { path: '/help/colors/632b02.css', color: '632b02' });
  for (const url of ['/desk', '/help/session', '/article/042', '/article/42?proof=example', '/article/42?lang=es&lang=en',
    '/collection/../article/42', '/article/42?lang=es%00', '/help/colors/632b02.css?lang=en', '/article%2f42', '/help/site/other/article/42'])
    assert.throws(() => helpDomainRequest(url), { status: 404 });
  const media = 'z'.repeat(43);
  const links = helpDomainLinks('site', 'center', {
    appOrigin: 'https://desk.example.test', aliasOrigins: ['https://old-desk.example.test'],
    visiblePage: page => page.id === 42, visibleImage: key => key === media,
  });
  assert.equal(links.page({ locale: 'es' }), '/?lang=es');
  const rendered = renderLinkedArticle([
    '## Details', '[Local guide](/help/site/center/article/42?lang=en)',
    '[Private guide](/help/site/center/article/94)', '[Other center](/help/site/other/article/42)',
    '[External](https://example.test/article?token=sample)', '![External image](https://example.test/image.png)',
    '![Public diagram](/help/media/' + media + ')', '![Private diagram](/help/media/' + 'a'.repeat(43) + ')',
    '[Full address](https://desk.example.test/help/site/center/article/42?lang=en#section-1)',
    '[Full private address](https://desk.example.test/help/site/center/article/94?lang=en)',
  ].join('\n\n'), links);
  assert.match(rendered, /href="\/article\/42\?lang=en"/);
  assert.match(rendered, /href="\/article\/42\?lang=en#section-1" rel="noreferrer">Full address</);
  assert.match(rendered, /href="https:\/\/example\.test\/article\?token=sample" rel="noreferrer">External</);
  assert.match(rendered, /src="\/media\/z{43}"/);
  assert.doesNotMatch(rendered, /image\.png|\/help\/|article\/94|a{43}|desk\.example\.test/);
  // Outside addresses are kept as written; anything that isn't a web address, or carries credentials, is dropped.
  assert.equal(links.href('https://desk.example.test/help/site'), 'https://desk.example.test/help/site');
  assert.equal(links.href('https://desk.example.test/help/site/center?lang=en'), '/?lang=en');
  assert.equal(links.href('https://desk.example.test/help/site/center-two/article/42'), 'https://desk.example.test/help/site/center-two/article/42');
  assert.equal(links.href('https://desk.example.test/help/site/center/article/42?token=x'), null);
  assert.equal(links.href('https://help.example.test/article/42'), 'https://help.example.test/article/42');
  // Links saved with the installation's earlier address are this Help Center's too.
  assert.equal(links.href('https://old-desk.example.test/help/site/center/article/42?lang=en'), '/article/42?lang=en');
  for (const unsafe of ['javascript:alert(1)', 'data:text/html,hi', 'mailto:help@example.test', '//example.test/article',
    'https://user:secret@example.test/', '/help/site/other/article/42', 'article/42'])
    assert.equal(links.href(unsafe), null, unsafe);
  const withoutOrigin = helpDomainLinks('site', 'center', { visiblePage: () => true, visibleImage: () => false });
  assert.equal(withoutOrigin.href('https://desk.example.test/help/site/center/article/42'),
    'https://desk.example.test/help/site/center/article/42');
});

test('KNW-040 scope checks prevent drafts and restricted or other-center media from public hosts', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' });
  const { knowledge } = store;
  const workspace = await store.accounts.workspaceById(1);
  const home = await (await knowledge.catalog(1)).centers[0];
  const secondary = await knowledge.saveCenter(1, undefined, { ...home, slug: 'secondary', name: 'Secondary' });
  const publicGroup = await knowledge.saveGroup(1, undefined, { centerId: home.id, name: 'Public collection' });
  const unlisted = await knowledge.saveGroup(1, undefined, { centerId: home.id, name: 'Draft collection' });
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l5cAAAAASUVORK5CYII=';
  const image = async (title, centerId, collectionId, audience = 'everyone') => {
    const placements = [{ centerId, collectionId }];
    const common = { kind: 'public', title, body: 'Image pending', placements, audience };
    const draft = await knowledge.saveArticle(1, 1, undefined, common);
    const media = await knowledge.addImage(1, draft.id, { type: 'image/png', encoded: png });
    await knowledge.saveArticle(1, 1, draft.id, { ...common, revision: draft.revision, action: 'publish', body: '![Diagram](' + media.url + ')' });
    return media.url.split('/').at(-1);
  };
  const publicImage = await image('Published in home', home.id, publicGroup.id);
  const restrictedImage = await image('Private in home', home.id, publicGroup.id, 'signed-in');
  const otherImage = await image('Published in other center', secondary.id, null);
  assert.equal((await knowledge.mappedImage(workspace, home.slug, publicImage, true)).type, 'image/png');
  assert.equal(await knowledge.mappedImage(workspace, home.slug, restrictedImage, true), null);
  assert.equal(await knowledge.mappedImage(workspace, home.slug, otherImage, true), null);
  assert.equal((await knowledge.image(otherImage)).public, 1);
  assert.equal((await knowledge.publicContent(workspace, home.slug, { collection: publicGroup.id, publishedCollectionsOnly: true })).articles.length, 1);
  await assert.rejects(() => knowledge.publicContent(workspace, home.slug, { collection: unlisted.id, publishedCollectionsOnly: true }), { status: 404 });
});

test('links whose visibility is looked up asynchronously show once the lookups settle', async () => {
  const media = 'y'.repeat(43);
  const asked = [];
  const links = helpDomainLinks('site', 'center', {
    visiblePage: async page => { asked.push(page.id); return page.id === 42; },
    visibleImage: async key => key === media,
  });
  const body = ['[Guide](/help/site/center/article/42)', '[Hidden](/help/site/center/article/94)', `![Image](/help/media/${media})`].join('\n\n');
  assert.doesNotMatch(renderLinkedArticle(body, links), /href="\/article\/42"/);
  assert.equal(await links.settle(), true);
  const rendered = renderLinkedArticle(body, links);
  assert.match(rendered, /href="\/article\/42"/);
  assert.doesNotMatch(rendered, /href="\/article\/94"/);
  assert.match(rendered, new RegExp(`src="/media/${media}"`));
  assert.equal(await links.settle(), false);
  assert.deepEqual(asked.sort(), [42, 94]);
});
