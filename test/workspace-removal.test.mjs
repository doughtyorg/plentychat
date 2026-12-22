import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { hashPassword, tokenHash } from '../accounts.mjs';
import { openStore } from '../store.mjs';

test('SEC-011 requires exact confirmation and deletes only the chosen secondary workspace', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-workspace-removal-'));
  const database = join(directory, 'support.sqlite');
  const password = 'test-removal-owner';
  const owner = { username: 'owner', name: 'Manager' };
  const store = await openStore(database, owner, false, {});
  const secondary = await store.accounts.createWorkspace('Isolated Workspace', 1);
  const { id, slug } = secondary;
  const memberEmail = 'member@example.test';
  const invite = await store.accounts.invite(id, memberEmail, 'Member');
  const memberPassword = 'test-removal-member';
  const member = (await store.accounts.acceptInvitation(invite.token, null, await hashPassword(memberPassword))).user;
  const name = 'Synthetic customer';
  const email = 'synthetic@example.test';
  const keep = (await store.startChat(1, { name, email, message: 'Keep primary thread' })).conversation.id;
  const discard = (await store.startChat(id, { name, email, message: 'Secondary transcript' })).conversation.id;
  await store.addReply(id, discard, 1, 'note', '@member Internal workspace note');
  const { key } = await store.events.changeKey(id, false);
  const db = new DatabaseSync(database);
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  db.prepare(`INSERT INTO kb_searches(center_id, locale, day, term, searches, misses)
    SELECT id, 'en', '2026-12-01', 'Synthetic query', 1, 1 FROM kb_centers WHERE workspace_id = ?`).run(id);
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database, SUPPORT_USER: owner.username,
      SUPPORT_AGENT_NAME: owner.name, SUPPORT_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', data => { errors += data; });
    server.stdout.on('data', data => { const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data); if (url) resolve(url[0]); });
    server.once('error', reject);
    server.once('exit', () => reject(new Error(errors)));
  });
  const basic = 'Basic ' + Buffer.from(`${owner.username}:${password}`).toString('base64');
  async function request(path, { status = 200, method = 'GET', body, authorization = basic, cookie } = {}) {
    const headers = { Origin: base };
    if (cookie) headers.Cookie = cookie;
    else if (authorization) headers.Authorization = authorization;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(data)}`);
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const { cookie } = await request('/api/login', { method: 'POST', authorization: null, body: { email: memberEmail, password: memberPassword } });
  const erase = (workspace, confirmation, status, cookie) => request(`/api/workspaces/${workspace}/workspace-removal`,
    { method: 'DELETE', body: { confirmation }, status, cookie });
  await request(`/api/workspaces/${id}/inbox/${discard}`);
  await erase(id, 'incorrect-confirmation', 400);
  await erase(id, slug, 403, cookie);
  await erase(1, (await store.accounts.workspaceById(1)).slug, 409);
  await request(`/api/workspaces/${id}/inbox/${discard}`);
  const { data: session } = await erase(id, slug, 200);
  assert.deepEqual(session.workspaces.map(workspace => workspace.id), [1]);
  assert.deepEqual((await request('/api/session', { cookie })).data.workspaces, []);
  assert.equal((await store.accounts.user(member.id)).name, member.name);
  await request(`/api/workspaces/${id}/inbox/${discard}`, { status: 404 });
  await request(`/api/widget/config?workspace=${slug}`, { status: 404, authorization: null });
  await request('/events/identity', { status: 401, method: 'POST', authorization: `Bearer ${key}`, body: { user_id: 'discarded' } });
  const primary = await request(`/api/workspaces/1/inbox/${keep}`);
  assert.equal(primary.data.messages[0].body, 'Keep primary thread');
  assert.equal(db.prepare('SELECT 1 FROM messages WHERE conversation_id = ?').get(discard), undefined);
  assert.equal(db.prepare("SELECT 1 FROM kb_searches WHERE term = 'Synthetic query'").get(), undefined);
  const scoped = db.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table'
    AND name IN (SELECT s.name FROM sqlite_schema s JOIN pragma_table_info(s.name) p WHERE p.name = 'workspace_id')`).all();
  for (const { name: table } of scoped)
    assert.equal(db.prepare(`SELECT 1 FROM "${table.replaceAll('"', '""')}" WHERE workspace_id = ? LIMIT 1`).get(id), undefined, table);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const removed = db.prepare('SELECT id, slug_hash AS hash FROM removed_workspaces WHERE id = ?').get(id);
  assert.equal(removed.hash, tokenHash(slug));
  const { data: replacement } = await request('/api/workspaces', { method: 'POST', status: 201, body: { name: secondary.name } });
  assert.ok(replacement.id > id);
  assert.notEqual(replacement.slug, slug);
  await request(`/api/widget/config?workspace=${slug}`, { status: 404, authorization: null });
});
