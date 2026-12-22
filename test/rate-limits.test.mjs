import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRateLimits, rateLimitAddress } from '../rate-limits.mjs';

test('a rate limit counts an IPv4 address alone and an IPv6 address by its /64 network', () => {
  assert.equal(rateLimitAddress('203.0.113.9'), '203.0.113.9');
  for (const address of ['2001:db8::7', '2001:DB8:0:0:1::7', '2001:db8:0:0:ffff:ffff:ffff:ffff', '2001:db8::1%eth0'])
    assert.equal(rateLimitAddress(address), '2001:db8:0:0::/64', address);
  assert.equal(rateLimitAddress('2001:db8:0:1::7'), '2001:db8:0:1::/64');
  assert.equal(rateLimitAddress('2601:444:700:8bd:dcae:ba51:5869:9339'), '2601:444:700:8bd::/64');
  assert.equal(rateLimitAddress('::1'), '0:0:0:0::/64');
  // An IPv4 address written as IPv6 is that IPv4 address.
  assert.equal(rateLimitAddress('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(rateLimitAddress('::ffff:c000:201'), '192.0.2.1');
  assert.equal(rateLimitAddress('64:ff9b::192.0.2.1'), '64:ff9b:0:0::/64');
  assert.equal(rateLimitAddress(undefined), 'undefined');
});

test('a count allows max hits per window, then refuses until a new window', () => {
  const limits = createRateLimits();
  for (let n = 0; n < 3; n++) assert.equal(limits.hit('login:203.0.113.9', 3, 1000, 0), true);
  assert.equal(limits.hit('login:203.0.113.9', 3, 1000, 999), false);
  assert.equal(limits.hit('login:203.0.113.10', 3, 1000, 999), true);
  assert.equal(limits.hit('login:203.0.113.9', 3, 1000, 1000), true);
  limits.sweep(1999);
  assert.equal(limits.size, 1);
  limits.sweep(2000);
  assert.equal(limits.size, 0);
});

test('a full table forgets its oldest short count instead of refusing newcomers', () => {
  const limits = createRateLimits({ capacity: 3 });
  assert.equal(limits.hit('ai-free-test:3', 1, 86_400_000, 0), true);
  assert.equal(limits.hit('help:a', 1, 600_000, 1), true);
  assert.equal(limits.hit('help:b', 1, 600_000, 2), true);
  // Full: a new visitor is still served, and the first visitor's count is the one forgotten, not the daily allowance.
  assert.equal(limits.hit('help:c', 1, 600_000, 3), true);
  assert.equal(limits.size, 3);
  assert.equal(limits.hit('ai-free-test:3', 1, 86_400_000, 4), false);
  assert.equal(limits.hit('help:b', 1, 600_000, 5), false);
  assert.equal(limits.hit('help:a', 1, 600_000, 6), true);
  // A count whose window starts again moves last, behind counts that began since.
  const renewed = createRateLimits({ capacity: 2 });
  renewed.hit('help:a', 1, 10, 0);
  renewed.hit('help:b', 1, 600_000, 5);
  renewed.hit('help:a', 1, 10, 20);
  renewed.hit('help:c', 1, 600_000, 21);
  assert.equal(renewed.hit('help:a', 1, 10, 22), false);
  assert.equal(renewed.hit('help:b', 1, 600_000, 23), true);
  // With only long counts left, the oldest of them goes.
  const long = createRateLimits({ capacity: 2 });
  long.hit('ai-free-test:1', 1, 86_400_000, 0);
  long.hit('ai-free-test:2', 1, 86_400_000, 1);
  long.hit('ai-free-test:3', 1, 86_400_000, 2);
  assert.equal(long.size, 2);
  assert.equal(long.hit('ai-free-test:1', 1, 86_400_000, 3), true);
});
