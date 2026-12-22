import { isIP } from 'node:net';

// What a per-visitor rate limit counts: an IPv4 address as it is, an IPv6 address as its /64 network. Anyone given an
// IPv6 network (every home and phone gets a /64) can send each request from a different address in it. An IPv4 address
// written as IPv6 (::ffff:192.0.2.1) counts as the IPv4 address.
export function rateLimitAddress(address) {
  const plain = typeof address === 'string' ? address.replace(/%.*$/, '') : '';
  if (isIP(plain) !== 6) return String(address);
  const groups = part => (part ? part.split(':').flatMap(group => {
    if (!group.includes('.')) return [parseInt(group, 16)];
    const [a, b, c, d] = group.split('.').map(Number);
    return [a * 256 + b, c * 256 + d];
  }) : []);
  const [head, tail] = plain.split('::');
  const left = groups(head);
  const right = groups(tail);
  const full = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  if (full.slice(0, 5).every(group => group === 0) && full[5] === 0xffff)
    return [full[6] >> 8, full[6] & 255, full[7] >> 8, full[7] & 255].join('.');
  return full.slice(0, 4).map(group => group.toString(16)).join(':') + '::/64';
}

// Counts per key in fixed windows, for limits on visitors, addresses and workspaces. The table holds `capacity` counts.
// When full, it makes room by forgetting its oldest short count (one visitor's 10 minutes), never by refusing every
// newcomer, which anyone with many addresses could make happen. Longer counts (a workspace's daily allowance) go only
// when no short one is left. Each kind is kept in the order its windows began, so the oldest is always first.
export function createRateLimits({ capacity = 20_000, shortWindowMs = 600_000 } = {}) {
  const short = new Map();
  const long = new Map();
  const tableFor = windowMs => (windowMs <= shortWindowMs ? short : long);
  return {
    // Counts one more for `key` and says whether it is still within `max` in this window.
    hit(key, max, windowMs, now = Date.now()) {
      let rate = short.get(key) ?? long.get(key);
      if (!rate || rate.until <= now) {
        if (!rate && short.size + long.size >= capacity) {
          const oldest = short.size ? short : long;
          oldest.delete(oldest.keys().next().value);
        }
        rate = { until: now + windowMs, count: 0 };
        short.delete(key);
        long.delete(key);
        tableFor(windowMs).set(key, rate);
      }
      return ++rate.count <= max;
    },
    sweep(now = Date.now()) {
      for (const table of [short, long]) for (const [key, rate] of table) if (rate.until <= now) table.delete(key);
    },
    get size() { return short.size + long.size; },
  };
}
