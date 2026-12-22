import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('SEC-008 masks customer messages, subjects, notes and pending replies before storage and export', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-redaction-'));
  const database = join(directory, 'support.sqlite');
  const password = 'test-redaction-owner';
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
      SUPPORT_USER: 'owner', SUPPORT_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'],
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
    let stderr = '';
    server.stderr.on('data', data => { stderr += data; });
    server.stdout.on('data', data => { const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data); if (match) resolve(match[0]); });
    server.once('exit', () => reject(new Error(stderr)));
  });
  const authorization = 'Basic ' + Buffer.from(`owner:${password}`).toString('base64');
  const workspace = '/api/workspaces/1';
  async function request(path, { method = 'GET', body, status = 200, agent = true, text = false } = {}) {
    const headers = { Origin: base, ...(agent && { Authorization: authorization }) };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const value = text ? await response.text() : await response.json();
    assert.equal(response.status, status, `${path} ${JSON.stringify(value)}`);
    return value;
  }
  const preferences = { cards: true, socialSecurity: true,
    rules: [{ name: 'Account identifiers', type: 'prefix', value: 'account-id=', enabled: true }] };
  const settings = workspace + '/workspace-security/redaction';
  await request(settings, { method: 'PATCH', body: preferences });
  const original = 'FOO-a.b_42';
  const ssn = '999-23-4567';
  const card = '4111 1111 1111 1111';
  const started = await request('/api/widget/start', { agent: false, method: 'POST', status: 201, body: {
    name: 'Synthetic Guest', email: 'guest@example.test', message: `account-id=${original} ssn ${ssn} card ${card}`,
  } });
  const { id, messages } = started.thread;
  const replacement = 'account-id=[REDACTED] ssn [REDACTED] card [CARD •••• 1111]';
  assert.equal(messages[0].body, replacement);
  const inbox = `${workspace}/inbox/${id}`;
  assert.equal((await request(inbox)).messages[0].body, replacement);
  await request(inbox + '/messages', { method: 'POST', status: 201, body: { kind: 'note', message: 'Note account-id=NOTE-secret' } });
  await request(workspace + '/inbox/undo-send', { method: 'PATCH', body: { seconds: 60 } });
  await request(inbox + '/messages', { method: 'POST', status: 202, body: { message: 'Reply account-id=QUEUED-secret', requestId: 'redaction-test' } });
  const standalone = await openStore(database, { username: 'owner' }, false, {});
  const email = await standalone.emailInbox.ingest(1, 'inbox@example.test', {
    address: 'sender@example.test', name: 'Sender', subject: 'account-id=SUBJECT-secret', body: 'Body account-id=EMAIL-secret',
    references: [], attachments: [], wireId: '<redaction@example.test>', ingestKey: 'redaction-email',
  });
  assert.ok(email);
  const db = new DatabaseSync(database);
  try {
    const stored = db.prepare('SELECT subject FROM conversations WHERE id IN (?, ?) ORDER BY id').all(id, email);
    const storedMessages = db.prepare('SELECT body FROM messages WHERE conversation_id IN (?, ?) ORDER BY id').all(id, email);
    const queued = db.prepare('SELECT payload FROM chat_reply_queue WHERE conversation_id = ?').get(id);
    assert.equal(stored[0].subject, replacement);
    assert.equal(stored[1].subject, 'account-id=[REDACTED]');
    assert.deepEqual(storedMessages.map(row => row.body), [replacement, 'Note account-id=[REDACTED]', 'Body account-id=[REDACTED]']);
    assert.equal(JSON.parse(queued.payload).body, 'Reply account-id=[REDACTED]');
    const originalData = JSON.stringify({ stored, storedMessages, queued });
    for (const value of [original, ssn, card, 'NOTE-secret', 'QUEUED-secret', 'SUBJECT-secret', 'EMAIL-secret'])
      assert.equal(originalData.includes(value), false);
  } finally { db.close(); }
  await request(settings, { method: 'PATCH', body: { cards: false, socialSecurity: false, rules: [] } });
  const transcript = await request(workspace + '/inbox/export', { method: 'POST', text: true, body: { ids: [id, email], includeNotes: true } });
  assert.ok(transcript.includes(replacement));
  assert.ok(transcript.includes('Body account-id=[REDACTED]'));
  assert.ok(transcript.includes('Note account-id=[REDACTED]'));
  for (const value of [original, ssn, card, 'NOTE-secret', 'SUBJECT-secret', 'EMAIL-secret'])
    assert.equal(transcript.includes(value), false);
  const next = await request('/api/widget/start', { agent: false, method: 'POST', status: 201, body: {
    name: 'New Guest', email: 'another@example.test', message: 'account-id=unmasked-after-disable',
  } });
  assert.equal(next.thread.messages[0].body, 'account-id=unmasked-after-disable');
});
