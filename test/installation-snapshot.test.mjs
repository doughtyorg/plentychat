import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { hashPassword } from '../accounts.mjs';
import { openStore } from '../store.mjs';

test('SEC-010 verifies and rehearses a whole installation in an empty location without exposing other workspaces', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-installation-snapshot-'));
  const database = join(directory, 'source.sqlite');
  const archive = join(directory, 'archive.sqlite');
  const copy = join(directory, 'rehearsal.sqlite');
  const owner = { username: 'owner', name: 'Synthetic fixture owner' };
  const password = 'temporary-rehearsal-fixture-password';
  const memberPassword = 'temporary-rehearsal-member-password';
  const memberEmail = 'workspace-fixture@example.test';
  const store = await openStore(database, owner, false, {});
  const invite = await store.accounts.invite(1, memberEmail, 'Synthetic teammate');
  const { user: member } = await store.accounts.acceptInvitation(invite.token, null, await hashPassword(memberPassword));
  const unrelated = await store.accounts.createWorkspace('Separate synthetic workspace', member.id);
  const local = (await store.startChat(1, { name: 'First synthetic customer', email: 'first@example.test', message: 'Captured source conversation' })).conversation.id;
  const privateThread = (await store.startChat(unrelated.id, { name: 'Other synthetic customer', email: 'other@example.test', message: 'Separate workspace conversation' })).conversation.id;
  await store.addReply(1, local, 1, 'note', 'Preserved private note');
  const servers = [];
  t.after(async () => {
    for (const server of servers) if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(directory, { recursive: true, force: true });
  });

  const env = (file, region) => ({ PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: file,
    SUPPORT_DEPLOYMENT_REGION: region, SUPPORT_USER: owner.username, SUPPORT_PASSWORD: password });
  const run = promisify(execFile);
  async function server(file, region, rehearsal = false) {
    const child = spawn(process.execPath, ['server.mjs', ...(rehearsal ? ['--rehearsal'] : [])], {
      env: env(file, region), stdio: ['ignore', 'pipe', 'pipe'],
    });
    servers.push(child);
    return await new Promise((resolve, reject) => {
      let errors = '';
      child.stderr.on('data', chunk => { errors += chunk; });
      child.stdout.on('data', chunk => { const match = /http:\/\/127\.0\.0\.1:\d+/.exec(chunk); if (match) resolve(match[0]); });
      child.once('error', reject);
      child.once('exit', () => reject(new Error(errors)));
    });
  }

  const original = await server(database, 'Source region fixture');
  const request = (base, path, { cookie, data } = {}) => fetch(base + path, {
    method: data === undefined ? 'GET' : 'POST', headers: { Origin: base, ...(cookie && { Cookie: cookie }),
      ...(data !== undefined && { 'Content-Type': 'application/json' }) }, body: data === undefined ? undefined : JSON.stringify(data),
  });
  const login = async (base, account = { username: owner.username }, secret = password) => {
    const response = await request(base, '/api/login', { data: { ...account, password: secret } });
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const originalCookie = await login(original);
  const api = '/api/workspaces/1';
  const location = (base, cookie) => request(base, api + '/deployment-location', { cookie });
  assert.deepEqual(await (await location(original, originalCookie)).json(), { region: 'Source region fixture', provenance: 'operator', rehearsal: false });

  const cli = async (...args) => JSON.parse((await run(process.execPath, ['installation-snapshot.mjs', ...args], { timeout: 15_000 })).stdout);
  const captured = await cli('backup', database, archive);
  assert.equal(captured.workspaces, 2);
  assert.match(captured.sha256, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(captured), /customer|@example|private note/i);
  assert.equal((await stat(archive)).mode & 0o777, 0o600);
  assert.deepEqual(await cli('verify', archive, captured.sha256), captured);
  await assert.rejects(cli('verify', archive, '0'.repeat(64)), /checksum/i);
  await assert.rejects(cli('rehearse', archive, database, captured.sha256), /fresh output path/i);
  const blocked = join(directory, 'stale.sqlite');
  await writeFile(blocked + '-wal', 'fixture');
  await assert.rejects(cli('rehearse', archive, blocked, captured.sha256), /sidecars/i);
  const restored = await cli('rehearse', archive, copy, captured.sha256);
  assert.equal(restored.rehearsal, true);
  assert.equal(restored.sourceSha256, captured.sha256);
  assert.equal(restored.workspaces, 2);
  assert.equal((await stat(copy)).mode & 0o777, 0o600);
  await assert.rejects(run(process.execPath, ['server.mjs'], { env: env(copy, 'Second region fixture'), timeout: 5_000 }), /Start Bettercom with --rehearsal/);
  await assert.rejects(run(process.execPath, ['server.mjs', '--rehearsal'], {
    env: { ...env(copy, 'Second region fixture'), SUPPORT_SMTP_HOST: 'fixture.invalid' }, timeout: 5_000,
  }), /without integration settings/);

  const subjectAfterCapture = (await store.startChat(1, { name: 'New synthetic contact', email: 'new@example.test', message: 'Created after capture' })).conversation.id;
  const rehearse = await server(copy, 'Second region fixture', true);
  assert.equal((await request(rehearse, api + '/inbox', { cookie: originalCookie })).status, 401);
  const freshCookie = await login(rehearse);
  assert.deepEqual(await (await location(rehearse, freshCookie)).json(), { region: 'Second region fixture', provenance: 'operator', rehearsal: true });
  const thread = await (await request(rehearse, api + '/inbox/' + local, { cookie: freshCookie })).json();
  assert.deepEqual(thread.messages.map(message => [message.sender, message.body]), [['customer', 'Captured source conversation'], ['note', 'Preserved private note']]);
  assert.equal((await request(rehearse, api + '/inbox/' + subjectAfterCapture, { cookie: freshCookie })).status, 404);
  assert.equal((await request(original, api + '/inbox/' + subjectAfterCapture, { cookie: originalCookie })).status, 200);
  assert.equal((await request(rehearse, `/api/workspaces/${unrelated.id}/inbox/${privateThread}`, { cookie: freshCookie })).status, 404);
  const memberCookie = await login(rehearse, { email: memberEmail }, memberPassword);
  assert.equal((await location(rehearse, memberCookie)).status, 403);
  assert.equal((await request(rehearse, `/api/workspaces/${unrelated.id}/inbox/${privateThread}`, { cookie: memberCookie })).status, 200);
  assert.equal((await request(rehearse, api + '/inbox/' + local + '/messages', { cookie: freshCookie, data: { kind: 'note', message: 'Blocked mutation' } })).status, 409);
  assert.equal((await request(rehearse, '/chat')).status, 404);
});
