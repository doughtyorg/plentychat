import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';

test('INB-047 cancels a queued reply before delivery and publishes a surviving reply once after restart', { timeout: 12_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-chat-undo-'));
  const database = join(directory, 'support.sqlite');
  let processHandle;
  let base;
  async function stop() {
    if (!processHandle || processHandle.exitCode !== null || processHandle.signalCode !== null) return;
    const exited = once(processHandle, 'exit');
    processHandle.kill();
    await exited;
  }
  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });
  async function start() {
    processHandle = spawn(process.execPath, ['server.mjs'], { env: { ...process.env,
      HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: 'test', SUPPORT_PASSWORD: 'test-password',
      SUPPORT_ORIGIN: '', WIDGET_ALLOWED_ORIGINS: '', SUPPORT_IMAP_ACCOUNTS: '', SUPPORT_SMTP_HOST: '', SUPPORT_SES_REGION: '',
    }, stdio: ['ignore', 'pipe', 'pipe'] });
    base = await new Promise((resolve, reject) => {
      let stderr = '';
      processHandle.stderr.on('data', chunk => { stderr += chunk; });
      processHandle.stdout.on('data', chunk => {
        const url = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk);
        if (url) resolve(url[0]);
      });
      processHandle.once('error', reject);
      processHandle.once('exit', () => reject(new Error(stderr)));
    });
  }
  const owner = 'Basic ' + Buffer.from('test:test-password').toString('base64');
  async function request(path, { method = 'GET', body, auth = owner, cookie, status = 200 } = {}) {
    const headers = { Origin: base, Authorization: auth };
    if (cookie) headers.Cookie = cookie;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const content = await response.json();
    assert.equal(response.status, status, JSON.stringify(content));
    return { content, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  await start();
  const inbox = '/api/workspaces/1/inbox';
  const settings = inbox + '/undo-send';
  assert.deepEqual((await request(settings)).content, { seconds: 0 });
  await request(settings, { method: 'PATCH', status: 400, body: { seconds: 61 } });
  const { content: started } = await request('/api/widget/start', {
    method: 'POST', status: 201, auth: '', body: { name: 'Kelley Rose', email: 'kelley@example.test', message: 'Where is my order?' },
  });
  const visitor = 'Bearer ' + started.token;
  async function delivered() { return (await request('/api/widget/thread', { auth: visitor })).content.messages; }
  const conversation = (await request(inbox)).content.conversations[0];
  const path = inbox + '/' + conversation.id;
  const post = (body, status = 201) => request(path + '/messages', { method: 'POST', status, body });
  await post({ message: 'Immediate reply', requestId: 'immediate-1' });
  assert.equal((await delivered()).at(-1).body, 'Immediate reply');

  await request(settings, { method: 'PATCH', body: { seconds: 2 } });
  const candidate = { message: 'Please disregard this reply', requestId: 'cancel-this', replyToMessageId: started.thread.messages[0].id };
  const { content: scheduled } = await post(candidate, 202);
  const job = scheduled.pendingReplies[0];
  assert.equal(scheduled.queuedReply.id, job.id);
  assert.equal(job.body, candidate.message);
  assert.equal(job.state, 'pending');
  assert.ok(job.due > Date.now());
  const undo = path + '/pending-replies/' + job.id + '/undo';
  const repeated = (await post(candidate, 202)).content;
  assert.equal(repeated.pendingReplies.length, 1);
  await post({ ...candidate, message: 'Changed text' }, 409);
  assert.equal((await delivered()).some(message => message.body === candidate.message), false);
  const invited = (await request('/api/workspaces/1/invitations', {
    method: 'POST', status: 201, body: { email: 'teammate@example.com', name: 'Other teammate' },
  })).content;
  const member = await request('/api/invitations/accept', { method: 'POST', auth: '', body: { token: invited.token, password: 'fixture-password' } });
  const memberScope = { auth: '', cookie: member.cookie };
  assert.equal((await request(path, memberScope)).content.pendingReplies, undefined);
  await request(undo, { ...memberScope, method: 'POST', status: 404 });
  await request(settings, { ...memberScope, method: 'PATCH', status: 403, body: { seconds: 0 } });
  const { content: undone } = await request(undo, { method: 'POST' });
  assert.deepEqual(undone.draft, { body: candidate.message, articles: [], replyToMessageId: candidate.replyToMessageId });
  assert.equal(undone.thread.pendingReplies, undefined);
  assert.deepEqual((await request(undo, { method: 'POST' })).content.draft, { empty: true });
  assert.equal((await post(candidate, 200)).content.queuedReply.state, 'canceled');
  await post({ kind: 'note', message: 'Keep this internal' });
  assert.equal((await delivered()).some(message => message.body === 'Keep this internal'), false);

  const second = { message: 'Your order has shipped', requestId: 'after-restart', replyToMessageId: candidate.replyToMessageId };
  const pending = (await post(second, 202)).content.pendingReplies[0];
  assert.equal((await delivered()).some(message => message.body === second.message), false);
  await stop();
  await wait(Math.max(0, pending.due - Date.now()) + 10);
  await start();
  for (let tries = 0; tries < 20 && !(await delivered()).some(message => message.body === second.message); tries++) await wait(100);
  const visible = await delivered();
  assert.equal(visible.filter(message => message.body === second.message).length, 1);
  assert.equal(visible.find(message => message.body === second.message).quote.id, candidate.replyToMessageId);
  assert.equal(visible.some(message => message.body === candidate.message), false);
  assert.equal((await post(second, 200)).content.queuedReply.state, 'sent');
  await request(path + '/pending-replies/' + pending.id + '/undo', { method: 'POST', status: 409 });
  assert.equal((await delivered()).filter(message => message.body === second.message).length, 1);
  await request(settings, { method: 'PATCH', body: { seconds: 0 } });
  await post({ message: 'Immediate again', requestId: 'after-disable' });
  assert.equal((await delivered()).at(-1).body, 'Immediate again');
});
