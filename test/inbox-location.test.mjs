import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { inboxConversationAt, inboxRoute } from '../public/inbox-location.js';

const at = (path) => {
  const url = new URL(path, 'https://desk.example.test');
  return inboxConversationAt({ pathname: url.pathname, search: url.search });
};
const address = params => '/desk' + (Object.keys(params).length ? '?' + new URLSearchParams(params) : '');

test('an inbox address names the open conversation and its workspace', () => {
  assert.deepEqual(at('/desk?workspace=2&conversation=53'), { workspace: 2, conversation: 53 });
  assert.deepEqual(at('/desk?workspace=2&queue=email&status=waiting&conversation=26'), { workspace: 2, conversation: 26 });
  assert.deepEqual(at('/desk?view=inbox&conversation=7&workspace=3'), { workspace: 3, conversation: 7 });
  // Addresses from before the workspace was included still open the conversation in the current workspace.
  assert.deepEqual(at('/desk?conversation=53'), { workspace: null, conversation: 53 });
  assert.deepEqual(at('/desk?workspace=two&conversation=53'), { workspace: null, conversation: 53 });
});

test('addresses that name no conversation in the inbox name nothing', () => {
  const none = { workspace: null, conversation: null };
  for (const path of ['/desk', '/desk?workspace=2', '/desk?queue=email', '/desk?view=contacts&conversation=5',
    '/desk/settings?conversation=5', '/chat?conversation=5', '/desk?conversation=0', '/desk?conversation=-4',
    '/desk?conversation=05', '/desk?conversation=1e3', '/desk?conversation=abc', '/desk?conversation=',
    '/desk?conversation=9007199254740993']) assert.deepEqual(at(path), none, path);
});

test('the inbox address keeps only what differs from the defaults and ties a conversation to its workspace', () => {
  assert.equal(address(inboxRoute()), '/desk');
  assert.equal(address(inboxRoute({ queue: 'all', status: 'open', workspace: 2 })), '/desk');
  assert.equal(address(inboxRoute({ queue: 'email', status: 'waiting', workspace: 2 })), '/desk?queue=email&status=waiting');
  assert.equal(address(inboxRoute({ workspace: 2, conversation: 53 })), '/desk?workspace=2&conversation=53');
  assert.equal(address(inboxRoute({ queue: 'team:4', status: 'resolved', workspace: 2, conversation: 26 })),
    '/desk?workspace=2&queue=team%3A4&status=resolved&conversation=26');
  assert.equal(address(inboxRoute({ queue: 'mine', workspace: null, conversation: 9 })), '/desk?queue=mine&conversation=9');
});

test('a conversation address reads back as the conversation it was written for', () => {
  for (const route of [{ workspace: 1, conversation: 1 }, { queue: 'unassigned', workspace: 12, conversation: 340 },
    { queue: '17', status: 'waiting', workspace: 3, conversation: Number.MAX_SAFE_INTEGER }]) {
    assert.deepEqual(at(address(inboxRoute(route))), { workspace: route.workspace, conversation: route.conversation });
  }
});

test('the server serves the desk for a conversation address', { timeout: 15_000 }, async t => {
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode !== null || app.signalCode !== null) return;
    const stopped = once(app, 'exit');
    app.kill();
    await stopped;
  });
  const base = await new Promise((resolve, reject) => {
    let stderr = '';
    app.stderr.on('data', data => { stderr += data; });
    app.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(stderr)));
  });

  const desk = await fetch(base + '/desk?workspace=1&queue=email&conversation=53');
  assert.equal(desk.status, 200);
  assert.match(desk.headers.get('Content-Type'), /^text\/html/);
  assert.equal(desk.headers.get('X-Robots-Tag'), 'noindex');
  const page = await desk.text();
  assert.match(page, /<script src="\/desk\.js" type="module">/);
  // A loading screen stands in until desk.js shows a screen, so a file that fails to load can't leave the page blank.
  const bootAt = page.indexOf('<script src="/desk-boot.js"></script>');
  assert.ok(bootAt > 0 && bootAt < page.indexOf('<script src="/desk.js"'));
  assert.match(page, /<section id="desk-loading" class="desk-loading" role="status">/);
  const boot = await fetch(base + '/desk-boot.js');
  assert.equal(boot.status, 200);
  assert.match(boot.headers.get('Content-Type'), /^text\/javascript/);
  assert.match(await boot.text(), /location\.reload\(\)/);

  const script = await fetch(base + '/inbox-location.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('Content-Type'), /^text\/javascript/);
  assert.match(await script.text(), /export function inboxConversationAt/);
});
