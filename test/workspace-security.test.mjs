import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { sessionSeconds, tokenHash } from '../accounts.mjs';

test('Workspace security through the desk and server APIs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-security-'));
  const database = join(directory, 'security.sqlite');
  const password = 'test-security-owner';
  const servers = [];
  function start(host) {
    const server = spawn(process.execPath, ['server.mjs'], {
      env: { PATH: process.env.PATH, HOST: host, PORT: '0', SUPPORT_DB: database,
        SUPPORT_USER: 'owner', SUPPORT_AGENT_NAME: 'Casey Manager', SUPPORT_PASSWORD: password },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    servers.push(server);
    return new Promise((resolve, reject) => {
      let stderr = '';
      server.stdout.on('data', data => {
        const match = /http:\/\/(?:127\.0\.0\.1|\[::1\]):\d+/.exec(data);
        if (match) resolve(match[0]);
      });
      server.stderr.on('data', data => { stderr += data; });
      server.once('error', reject);
      server.once('exit', () => reject(new Error(stderr)));
    });
  }
  t.after(async () => {
    for (const server of servers) {
      if (server.exitCode !== null || server.signalCode !== null) continue;
      const exited = once(server, 'exit');
      server.kill();
      await exited;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const ipv4Origin = await start('127.0.0.1');
  const ipv6Origin = await start('::1');
  const basic = 'Basic ' + Buffer.from(`owner:${password}`).toString('base64');
  const base = '/api/workspaces/1';
  const controls = base + '/workspace-security';
  let ownerCookie;
  async function request(path, { method = 'GET', status = 200, cookie = ownerCookie, body, ipv6 = false, authorization } = {}) {
    const origin = ipv6 ? ipv6Origin : ipv4Origin;
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (authorization) headers.Authorization = authorization;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + path, { method, headers, body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(result)}`);
    return { result, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = () => request('/api/login', { method: 'POST', cookie: null, body: { username: 'owner', password } });
  ownerCookie = (await login()).cookie;
  const audit = async query => (await request(controls + '/audit?' + new URLSearchParams({ q: query }))).result.rows;
  const setPolicy = (body, status) => request(controls, { method: 'PATCH', body, status });
  const policy = { sessionMinutes: 1, deskNetworks: ['127.0.0.0/8'], apiNetworks: ['::1'] };

  await t.test('SEC-005 enforces distinct desk and server credential network lists and session length', async () => {
    const { result: eventKey } = await request(base + '/event-key', { method: 'POST', status: 201, body: {} });
    const { result: messengerKey } = await request(base + '/messenger-key', { method: 'POST', status: 201, body: {} });
    assert.deepEqual((await setPolicy(policy)).result, policy);
    await request(base + '/inbox');
    await request(base + '/inbox', { ipv6: true, status: 403 });
    await request(base + '/inbox', { authorization: basic, cookie: null, ipv6: true });
    await request(base + '/inbox', { authorization: basic, cookie: null, status: 403 });
    for (const [path, key] of [['/events/identity', eventKey.key], ['/messenger/identity', messengerKey.key]]) {
      const options = { method: 'POST', body: { user_id: 'synthetic-security-check' }, cookie: null, authorization: `Bearer ${key}` };
      await request(path, { ...options, ipv6: true, status: 201 });
      await request(path, { ...options, status: 403 });
    }
    await setPolicy({ ...policy, deskNetworks: ['::1'] }, 400);
    await setPolicy({ ...policy, deskNetworks: ['127.0.0.1/57'] }, 400);
    assert.deepEqual((await request(controls)).result, policy);
    const db = new DatabaseSync(database);
    try {
      db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(
        Date.now() + sessionSeconds * 1000 - 61_000, tokenHash(ownerCookie.split('=')[1]));
    } finally { db.close(); }
    await request(base + '/inbox', { status: 401 });
    await request(base + '/inbox', { authorization: basic, cookie: null, ipv6: true });
    ownerCookie = (await login()).cookie;
    await request(base + '/inbox');
  });

  await t.test('SEC-006 exposes real actor and timestamp in the workspace’s searchable teammate activity', async () => {
    const { result: invite } = await request(base + '/invitations', { method: 'POST', status: 201,
      body: { email: 'teammate@example.com', name: 'Robin Agent' } });
    const { cookie: teammateCookie, result: accepted } = await request('/api/invitations/accept', { method: 'POST', cookie: null,
      body: { token: invite.token, password: 'test-security-member' } });
    const { id } = accepted.user;
    const started = Date.now();
    await request(base + '/inbox-routing', { method: 'PATCH', body: {
      agent: { userId: id, skills: ['Shipping'], availability: 'active', capacity: 7 },
    } });
    const [entry] = await audit('Robin Agent');
    assert.equal(entry.actor, 'Casey Manager');
    assert.equal(entry.actorId, 1);
    assert.equal(entry.subject, 'Robin Agent');
    assert.equal(entry.action, 'Changed teammate routing settings');
    assert.match(entry.detail, /Conversation capacity changed to 7/);
    assert.ok(entry.occurredAt >= started && entry.occurredAt <= Date.now());
    assert.equal((await audit('CASEY manager')).some(row => row.id === entry.id), true);
    assert.deepEqual(await audit('no such teammate'), []);
    await request(controls + '/audit', { cookie: teammateCookie, status: 403 });
    const { result: other } = await request('/api/workspaces', { method: 'POST', status: 201, body: { name: 'Independent Desk' } });
    const otherControls = `/api/workspaces/${other.id}/workspace-security`;
    assert.deepEqual((await request(otherControls + '/audit')).result.rows, []);
    assert.equal((await request(otherControls)).result.sessionMinutes, sessionSeconds / 60);
  });

  await t.test('SEC-009 changes the health review when a protection is disabled', async () => {
    const review = async () => (await request(controls + '/review')).result.checks;
    assert.equal((await review()).find(check => check.id === 'deskNetworks').active, true);
    await setPolicy({ ...policy, deskNetworks: [] });
    const flagged = (await review()).find(check => !check.active);
    assert.equal(flagged.id, 'deskNetworks');
    assert.match(flagged.detail, /any network/);
    assert.equal((await audit('Desk allowlist disabled')).length, 1);
    await setPolicy(policy);
    assert.equal((await review()).every(check => check.active), true);
  });
});
