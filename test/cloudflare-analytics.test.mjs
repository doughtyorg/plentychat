import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

async function start(t, extra = {}) {
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });
  return new Promise((resolve, reject) => {
    let stderr = '';
    app.stderr.on('data', data => { stderr += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(stderr)));
  });
}

const policy = async (base, path) => (await fetch(base + path)).headers.get('Content-Security-Policy');

test('Cloudflare Web Analytics is allowed only when turned on', { timeout: 15_000 }, async t => {
  const [plain, analytics] = await Promise.all([start(t), start(t, { SUPPORT_CLOUDFLARE_WEB_ANALYTICS: '1' })]);

  for (const path of ['/desk', '/chat']) {
    const locked = await policy(plain, path);
    assert.match(locked, /script-src 'self';/, path);
    assert.match(locked, /connect-src 'self';/, path);
    assert.doesNotMatch(locked, /cloudflareinsights/, path);

    const allowed = await policy(analytics, path);
    assert.match(allowed, /script-src 'self' https:\/\/static\.cloudflareinsights\.com;/, path);
    assert.match(allowed, /connect-src 'self' https:\/\/cloudflareinsights\.com;/, path);
    assert.match(allowed, /default-src 'none';/, path);
  }
});
