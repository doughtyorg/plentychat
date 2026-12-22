import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l5cAAAAASUVORK5CYII=';

test('workspace storefronts select their own colors, placement, logos and fallback identity', async () => {
  const { messengerBrands: brands, accounts, knowledge } = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const workspace = await accounts.workspaceById(1);
  const other = await accounts.createWorkspace('Different support workspace', 1);
  const base = { name: 'Workspace support', origin: '' };
  const cafeHelp = await knowledge.saveCenter(workspace.id, undefined, {
    name: 'Cafe customer guides', slug: 'cafe-guides', heading: 'Cafe customer guides',
    languages: ['en'], enabled: true, chatLink: true,
  });
  await brands.save(workspace.id, undefined, base);
  const roaster = await brands.save(workspace.id, undefined, {
    name: 'Roaster support', origin: 'https://roaster.example.test/', theme: 'system',
    side: 'left', horizontal: 32, vertical: 24,
    palettes: { light: { action: '#A0292A' }, dark: { action: '#ef986b', surface: '#20212a' } },
    logo: { type: 'image/png', encoded: png },
  });
  await brands.save(workspace.id, undefined, { name: 'Cafe support', origin: 'https://cafe.example.test', theme: 'dark', helpCenter: cafeHelp.slug });
  await brands.save(other.id, undefined, { name: 'Different support', origin: 'https://roaster.example.test' });
  const selected = await brands.select(workspace, 'https://roaster.example.test');
  assert.deepEqual([selected.name, selected.theme, selected.side, selected.horizontal, selected.vertical],
    ['Roaster support', 'system', 'left', 32, 24]);
  assert.deepEqual(
    [selected.palettes.light.action, selected.palettes.light.actionText, selected.palettes.dark.action, selected.palettes.dark.actionText],
    ['#a0292a', '#ffffff', '#ef986b', '#000000']);
  assert.equal(selected.logo, `/api/widget/brand-logo?workspace=${workspace.slug}&id=${roaster.id}`);
  assert.equal(Buffer.from((await brands.logo(workspace.id, roaster.id)).content).toString('base64'), png);
  assert.equal(await brands.logo(other.id, roaster.id), undefined);
  assert.equal((await brands.select(workspace, 'https://cafe.example.test')).name, 'Cafe support');
  assert.equal((await brands.select(workspace, 'https://cafe.example.test')).helpCenter, cafeHelp.slug);
  await assert.rejects(() => brands.save(other.id, undefined, { ...base, helpCenter: cafeHelp.slug }), { status: 400 });
  assert.equal((await brands.select(workspace, 'https://wrong.roaster.example.test')).name, base.name);
  assert.equal((await brands.select(other, 'https://roaster.example.test')).name, 'Different support');
  assert.equal(await brands.select(other, 'https://cafe.example.test'), null);
  assert.equal((await brands.list(workspace.id)).brands.length, 3);
});

test('Messenger branding rejects ambiguous storefronts, unsupported logos and stale revisions', async () => {
  const { messengerBrands: brands } = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const brand = { name: 'Cafe support', origin: 'https://cafe.example.test' };
  await assert.rejects(() => brands.save(1, undefined, { ...brand, origin: 'https://cafe.example.test/path' }), { status: 400 });
  await assert.rejects(() => brands.save(1, undefined, { ...brand, origin: 'https://cafe.example.test/#' }), { status: 400 });
  await assert.rejects(() => brands.save(1, undefined, { ...brand, horizontal: -1 }), { status: 400 });
  await assert.rejects(() => brands.save(1, undefined, { ...brand, palettes: { light: { text: 'red' } } }), { status: 400 });
  await assert.rejects(() => brands.save(1, undefined, { ...brand, logo: { type: 'image/svg+xml', encoded: png } }), { status: 400 });
  const first = await brands.save(1, undefined, { ...brand, logo: { type: 'image/png', encoded: png } });
  await assert.rejects(() => brands.save(1, undefined, { ...brand, origin: brand.origin + '/' }), { status: 409 });
  const changed = await brands.save(1, first.id, { ...first, name: 'Cafe customer support' });
  assert.equal(changed.hasLogo, true);
  await assert.rejects(() => brands.save(1, first.id, first), { status: 412 });
  const cleared = await brands.save(1, first.id, { ...changed, logo: null });
  assert.equal(cleared.hasLogo, false);
});
