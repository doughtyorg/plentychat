import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { mapInOrder } from '../in-order.mjs';

const origin = 'https://shop.example.test';
const token = () => randomBytes(32).toString('base64url');
const viewer = data => ({ visitorToken: token(), ...data });
const step = (id, page, overrides = {}) => ({
  id, page, type: 'pointer', selector: '#' + id, title: id, body: 'Choose the control',
  placement: 'bottom', advance: 'continue', ...overrides,
});
async function fixture() {
  const store = await openStore(':memory:', { username: 'owner', name: 'Support Owner' });
  const { siteGuides: guides } = store;
  const workspace = 1;
  const input = (kind = 'tour', changes = {}) => ({ kind, title: 'Inventory setup', origin, startPath: '/start',
    audience: 'everyone', delivery: 'automatic', sharing: 'audience',
    steps: [step('continue', '/start', { advance: 'target' }), step('finish', '/finish')], ...changes });
  const publish = async data => {
    const draft = await guides.save(workspace, undefined, data);
    return guides.publish(workspace, draft.id, { active: true, revision: draft.revision });
  };
  const open = (who, path, share) => guides.widget(workspace, origin, who, { path, share });
  const send = (who, card, action, more = {}) => guides.act(workspace, origin, who, {
    id: card.id, version: card.version, index: card.index, path: card.step.page, scope: card.scope, action, ...more,
  });
  return { store, guides, workspace, input, publish, open, send };
}

test('OUT-039 scopes the owner’s website picker and preview to its specific origin and workspace', async () => {
  const { guides, workspace, input } = await fixture();
  const picker = await guides.createPreview(workspace, 1, { origin, page: '/start', mode: 'pick' });
  const code = new URLSearchParams(new URL(picker.url).hash.slice(1)).get('bc-guide-preview');
  const read = { preview: code, path: '/start', action: 'load' };
  assert.deepEqual(await guides.widgetPreview(workspace, origin, read), { mode: 'pick' });
  await assert.rejects(() => guides.widgetPreview(workspace, 'https://outside.example.test', read), { status: 404 });
  await assert.rejects(() => guides.widgetPreview(workspace, origin, { ...read, path: '/finish' }), { status: 404 });
  await assert.rejects(() => guides.pollPreview(workspace, 2, picker.id), { status: 404 });
  await guides.widgetPreview(workspace, origin, { ...read, action: 'select', selector: '#go-to-settings' });
  assert.equal((await guides.pollPreview(workspace, 1, picker.id)).selector, '#go-to-settings');
  const preview = await guides.createPreview(workspace, 1, { ...input(), mode: 'preview' });
  const active = new URLSearchParams(new URL(preview.url).hash.slice(1)).get('bc-guide-preview');
  assert.equal((await guides.widgetPreview(workspace, origin, { preview: active, path: '/finish', action: 'load' })).guide.steps[0].page, '/start');
  assert.deepEqual(await guides.list(workspace), []);
});

test('OUT-040 to OUT-043 scope automatic/linked tours, preserve progression and report distinct views and missing element evidence', async () => {
  const { store, guides, workspace, input, publish, open, send } = await fixture();
  const contact = await store.startChat(workspace, { name: 'Casey', email: 'tester@example.test', message: 'Hello' });
  const tester = viewer({ contactId: contact.conversation.contactId, signedIn: true });
  const guest = viewer();
  const audience = await store.contactSearch.save({ id: workspace, role: 'owner' }, 1, undefined, {
    name: 'Only Casey', filter: { match: 'all', rules: [{ field: 'contact:email', operator: 'is', value: 'tester@example.test' }] },
  });
  const doc = await publish(input('tour', { audience: audience.id, sharing: 'anyone' }));
  assert.equal(doc.shareUrl, origin + '/start#bc-guide=' + doc.slug);
  assert.equal((await open(guest, '/start')).tour, null);
  assert.equal((await open(guest, '/finish', doc.slug)).tour, null);
  const initial = (await open(tester, '/start')).tour;
  assert.equal(initial.nextPage, '/finish');
  await send(tester, initial, 'view');
  await send(tester, initial, 'view');
  await send(tester, initial, 'advance');
  await send(tester, initial, 'advance');
  assert.equal((await open(tester, '/start')).tour, null);
  const final = (await open(tester, '/finish')).tour;
  assert.equal(final.index, 1);
  await assert.rejects(() => send(tester, final, 'view', { path: '/start' }), { status: 404 });
  await assert.rejects(() => send(guest, final, 'advance'), { status: 404 });
  await send(tester, final, 'view');
  await send(tester, final, 'advance');
  const linked = (await open(guest, '/start', doc.slug)).tour;
  await send(guest, linked, 'view', { share: doc.slug });
  const current = await guides.report(workspace, doc.id);
  assert.deepEqual(current.steps.map(({ views, percentage }) => [views, percentage]), [[2,100],[1,50]]);
  assert.deepEqual([current.starts, current.finished], [2,1]);

  const second = await publish(input('tour', { title: 'Broken target', sharing: 'anyone', delivery: 'link',
    steps: [step('no-field','/start', { selector: '#missing-field' })],
  }));
  const device = viewer();
  const missing = (await open(device, '/start', second.slug)).tour;
  await send(device, missing, 'missing', { share: second.slug, reason: 'element-missing' });
  await send(device, missing, 'missing', { reason: 'element-missing' });
  const report = await guides.report(workspace, second.id);
  assert.equal(report.starts, 0);
  assert.equal(report.steps[0].selector, '#missing-field');
  assert.equal(report.steps[0].issues[0].count, 1);
  assert.equal(report.steps[0].issues[0].reason, 'element-missing');
});

test('OUT-044 and OUT-045 distinguish guide reveals from Help link clicks', async () => {
  const { guides, workspace, input, publish, open, send } = await fixture();
  const first = await publish(input('tooltip', { title: 'Email help', steps: [step('email', '/start', { link: 'https://support.example.test/help/email' })] }));
  const second = await publish(input('tooltip', { title: 'Delivery help', steps: [step('delivery', '/start', { link: 'https://support.example.test/help/delivery' })] }));
  const customer = viewer();
  const { tooltips } = await open(customer, '/start');
  assert.equal(tooltips.length, 2);
  const find = id => tooltips.find(item => item.id === id);
  await assert.rejects(() => send(customer, find(first.id), 'click'), { status: 400 });
  await send(customer, find(first.id), 'view');
  await send(customer, find(second.id), 'view');
  await send(customer, find(first.id), 'click');
  assert.deepEqual((await mapInOrder([first, second], async guide => {
    const { views, clicks } = (await guides.report(workspace, guide.id)).steps[0];
    return [views, clicks];
  })), [[1,1],[1,0]]);
});

test('OUT-046 publishes an anchored video and captions from the configured site only', async () => {
  const { guides, workspace, input, publish, open, send } = await fixture();
  const video = step('explanation', '/start', {
    type: 'video', advance: 'ended', video: origin + '/assets/intro.webm',
    captions: '/assets/intro.vtt', captionLanguage: 'en-US',
  });
  await assert.rejects(() => guides.save(workspace, undefined, input('tour', {
    steps: [{ ...video, captions: 'https://unrelated.example.test/intro.vtt' }],
  })), { status: 400 });
  await assert.rejects(() => guides.save(workspace, undefined, input('tour', {
    steps: [{ ...video, video: 'javascript:alert(1)' }],
  })), { status: 400 });
  await publish(input('tour', { steps: [video, step('after', '/finish')] }));
  const customer = viewer();
  const initial = (await open(customer, '/start')).tour;
  assert.deepEqual([initial.step.video, initial.step.captions, initial.step.captionLanguage, initial.step.advance],
    ['/assets/intro.webm', '/assets/intro.vtt', 'en-US', 'ended']);
  await assert.rejects(() => send(customer, initial, 'advance'), { status: 400 });
  await send(customer, initial, 'view');
  await send(customer, initial, 'advance');
  assert.equal((await open(customer, '/finish')).tour.step.title, 'after');
});
