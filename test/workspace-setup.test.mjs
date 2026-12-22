import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { configureAiProviders } from '../ai-providers.mjs';
import { openSqliteDatabase } from '../db.mjs';
import { migrate } from '../schema.mjs';
import { openStore } from '../store.mjs';
import { openWorkspaceSetup, setupSteps } from '../workspace-setup.mjs';
import { selfHosted } from '../edition.mjs';

test('the Get started guide detects finished steps and remembers what the owner marks', { timeout: 15_000 }, async t => {
  const app = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: 'fixture-owner-password' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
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
  const authorization = 'Basic ' + Buffer.from('owner:fixture-owner-password').toString('base64');
  async function desk(path, method = 'GET', data, expected = 200) {
    const headers = { Authorization: authorization, Origin: base };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: data && JSON.stringify(data) });
    const body = await response.json();
    assert.equal(response.status, expected, JSON.stringify(body));
    return body;
  }
  async function launcher(origin, body = { path: '/' }, expected = 200) {
    const response = await fetch(base + '/api/widget/launcher', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    await response.text();
    assert.equal(response.status, expected);
  }
  const step = (status, id) => status.steps.find(item => item.id === id);

  const fresh = await desk('/api/workspaces/1/setup');
  assert.deepEqual(fresh.steps.map(item => item.id), setupSteps);
  assert.equal(fresh.hidden, false);
  assert.equal(fresh.total, setupSteps.length);
  for (const id of ['messenger-install', 'ai-agent', 'email', 'teammates', 'office-hours'])
    assert.equal(step(fresh, id).done, false, id);
  assert.equal(fresh.pro, false);

  await launcher(base);
  await launcher('https://shop.example.test', {}, 400);
  await launcher('https://probe.example.com');
  assert.equal(step(await desk('/api/workspaces/1/setup'), 'messenger-install').done, false);
  await launcher('https://shop.example.test');
  const installed = await desk('/api/workspaces/1/setup');
  assert.equal(step(installed, 'messenger-install').detected, true);
  assert.equal(installed.site.origin, 'https://shop.example.test');

  await desk('/api/workspaces/1/invitations', 'POST', { email: 'teammate@example.com', name: 'Team Mate' }, 201);
  await desk('/api/workspaces/1/office-hours', 'PATCH', { schedule: { timezone: 'America/Los_Angeles', expectedMinutes: 60,
    days: Array.from({ length: 7 }, (_, day) => day > 0 && day < 6 ? ['09:00', '17:00'] : null) } });
  const progressed = await desk('/api/workspaces/1/setup');
  assert.equal(step(progressed, 'teammates').detected, true);
  assert.equal(step(progressed, 'office-hours').detected, true);

  const marked = await desk('/api/workspaces/1/setup', 'PATCH', { step: 'email', choice: 'done' });
  assert.deepEqual(step(marked, 'email'), { id: 'email', detected: false, choice: 'done', done: true, skipped: false });
  assert.equal(marked.completed, progressed.completed + 1);
  const skipped = await desk('/api/workspaces/1/setup', 'PATCH', { step: 'email', choice: 'skipped' });
  assert.equal(step(skipped, 'email').skipped, true);
  assert.equal(step(await desk('/api/workspaces/1/setup', 'PATCH', { step: 'email', choice: null }), 'email').choice, null);
  assert.equal((await desk('/api/workspaces/1/setup', 'PATCH', { hidden: true })).hidden, true);
  await desk('/api/workspaces/1/setup', 'PATCH', { step: 'launch-rocket', choice: 'done' }, 400);
  await desk('/api/workspaces/1/setup', 'PATCH', { step: 'email', choice: 'maybe' }, 400);
  await desk('/api/workspaces/1/setup', 'PATCH', { hidden: 'yes' }, 400);
});

test('the AI agent step is done once the agent has a trained source and answers customers on Pro', { skip: selfHosted() && 'needs Pro without a license' }, async () => {
  // Sample replies, so the agent may go live with no AI key.
  const aiConfig = configureAiProviders({ SUPPORT_AI_SECRET_KEY: randomBytes(32).toString('base64url') }, true);
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, {}, undefined, undefined,
    null, null, [], undefined, {}, aiConfig);
  const agentStep = async () => {
    const status = await store.workspaceSetup.status(1, { pro: await store.workspacePlans.isPro(1) });
    return status.steps.find(step => step.id === 'ai-agent');
  };
  const goLive = async status => store.aiAgents.saveAgent(1, 1, { ...await store.aiAgents.getAgent(1), status });

  // Reading the guide creates no agent and takes no write lock.
  const before = store.writeTransactions();
  assert.deepEqual(await agentStep(), { id: 'ai-agent', detected: false, choice: null, done: false, skipped: false });
  assert.equal(store.writeTransactions(), before);

  const { source } = await store.aiKnowledge.createQaSource(1, 1, { question: 'Do you ship to Canada?', answer: 'Yes, in 5 to 8 days.' });
  assert.equal((await agentStep()).done, false, 'trained but still a draft');
  await assert.rejects(() => goLive('live'), { status: 402 });
  await store.workspacePlans.setComplimentary(1, true);
  await goLive('live');
  assert.equal((await agentStep()).detected, true);

  await store.aiKnowledge.toggleSource(1, 1, source.id, false);
  assert.equal((await agentStep()).detected, false, 'its only source is turned off');
  await store.aiKnowledge.toggleSource(1, 1, source.id, true);
  assert.equal((await agentStep()).detected, true);

  await store.workspacePlans.setComplimentary(1, false);
  assert.equal((await agentStep()).detected, false, 'Live, but off the Messenger on Free');
  await store.workspacePlans.setComplimentary(1, true);
  await goLive('paused');
  assert.equal((await agentStep()).detected, false, 'paused');

  // Another workspace's live, trained agent counts only for that workspace.
  const other = (await store.accounts.createWorkspace('Second store', 1)).id;
  await goLive('live');
  assert.equal((await agentStep()).detected, true);
  assert.equal((await store.workspaceSetup.status(other, { pro: true })).steps.find(step => step.id === 'ai-agent').detected, false);
});

test('Messenger site checks write at most hourly and keep a bounded list per workspace', async () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner', workspaceName: 'Support' });
  const database = openSqliteDatabase(db);
  let clock = 1_000_000;
  const setup = openWorkspaceSetup(database, () => clock);
  const seen = () => db.prepare('SELECT origin, last_seen_at AS at FROM workspace_messenger_sites ORDER BY origin').all();

  await setup.recordSite(1, 'not an origin');
  await setup.recordSite(1, 'https://shop.example.test');
  clock += 60_000;
  await setup.recordSite(1, 'https://shop.example.test');
  assert.deepEqual(seen().map(row => ({ ...row })), [{ origin: 'https://shop.example.test', at: 1_000_000 }]);
  clock += 60 * 60 * 1000;
  await setup.recordSite(1, 'https://shop.example.test');
  assert.equal(seen()[0].at, clock);

  for (let index = 0; index < 15; index++) await setup.recordSite(1, `https://store-${index}.example.test`);
  assert.equal(seen().length, 10);
  assert.equal((await setup.status(1)).site.origin, 'https://shop.example.test');

  // Placeholder names are never a real website, including rows saved before they were filtered.
  const fresh = openWorkspaceSetup(database, () => clock);
  for (const origin of ['https://probe.invalid', 'http://example.com', 'https://a.example:8443']) await fresh.recordSite(2, origin);
  assert.equal(seen().filter(row => !row.origin.endsWith('.test')).length, 0);
  clock += 1;
  db.prepare('INSERT INTO workspace_messenger_sites VALUES (1, ?, ?, ?)').run('https://example.invalid', clock, clock);
  assert.equal((await setup.status(1)).site.origin, 'https://shop.example.test');
  db.close();
});
