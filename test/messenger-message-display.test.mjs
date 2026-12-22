import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messageParts } from '../public/message-links.js';
import { colorsFromFragment } from '../public/chat-brand.js';

test('Messenger replies show [label](https://…) as a link named by its label', () => {
  const body = 'It was a direct order. [View the order](https://app.example.com/orders/353030).';
  const href = 'https://app.example.com/orders/353030';
  assert.deepEqual(messageParts(body, { labelledWebLinks: true }),
    [{ text: 'It was a direct order. ' }, { text: 'View the order', href }, { text: '.' }]);
  // Elsewhere (the desk, customers' own messages) the address stays visible and is still linked.
  assert.deepEqual(messageParts(body),
    [{ text: 'It was a direct order. [View the order](' }, { text: href, href }, { text: ').' }]);
});

test('a link label that names another site shows the real address instead', () => {
  assert.deepEqual(messageParts('[paypal.com](https://evil.example/login)', { labelledWebLinks: true }),
    [{ text: '[paypal.com](' }, { text: 'https://evil.example/login', href: 'https://evil.example/login' }, { text: ')' }]);
  assert.deepEqual(messageParts('[example.com](https://app.example.com/orders)', { labelledWebLinks: true }),
    [{ text: 'example.com', href: 'https://app.example.com/orders' }]);
  assert.deepEqual(messageParts('[Sign in](https://user:pass@evil.example/)', { labelledWebLinks: true }),
    [{ text: '[Sign in](https://user:pass@evil.example/)' }]);
});

test('the Messenger takes only valid brand colors from its frame URL', () => {
  const light = { action: '#7a4e2d', actionText: '#ffffff', surface: '#ffffff', background: '#f8f7f4', text: '#202233' };
  const dark = { action: '#c08a5b', actionText: '#000000', surface: '#191b29', background: '#121420', text: '#f1f3ff' };
  const hash = brand => '#brand=' + encodeURIComponent(JSON.stringify(brand));
  assert.deepEqual(colorsFromFragment(hash({ theme: 'light', palettes: { light, dark } })), { theme: 'light', palettes: { light } });
  assert.deepEqual(colorsFromFragment(hash({ theme: 'system', palettes: { light: { ...light, extra: 'x' }, dark } })),
    { theme: 'system', palettes: { light, dark } });
  assert.equal(colorsFromFragment(hash({ theme: 'system', palettes: { light } })), null);
  assert.equal(colorsFromFragment(hash({ theme: 'light', palettes: { light: { ...light, action: 'red; color: blue' } } })), null);
  assert.equal(colorsFromFragment(hash({ theme: 'neon', palettes: { light } })), null);
  assert.equal(colorsFromFragment('#brand=%7Bnot-json'), null);
  assert.equal(colorsFromFragment(''), null);
});
