import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { readChatAttachments } from '../chat-attachments.mjs';
import { openConversationErasure } from '../contact-erasure.mjs';
import { parseInbound } from '../email-inbox.mjs';
import { configureFileStore } from '../file-store.mjs';
import { openStore } from '../store.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=';
const pngBytes = Buffer.from(png, 'base64');
const mailbox = 'support@example.test';
const key = 'chat-images/01234567-89ab-cdef-0123-456789abcdef';

async function scratch(t, label) {
  const directory = await mkdtemp(join(tmpdir(), `bettercom-${label}-`));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

// A store whose database is a file, so a second connection can look at the rows, with files kept in a directory.
async function fileBackedStore(t, label, files = null) {
  const directory = await scratch(t, label);
  const database = join(directory, 'support.sqlite');
  const fileStore = files ?? configureFileStore(join(directory, 'files'));
  const store = await openStore(database, { username: 'owner', name: 'Owner' }, false, { emailMode: 'demo', from: mailbox },
    undefined, undefined, null, null, [], undefined, {}, undefined, { processes: 0 }, {}, fileStore);
  t.after(() => store.stopReads());
  const db = new DatabaseSync(database);
  t.after(() => db.close());
  return { store, db, directory, filesDirectory: join(directory, 'files') };
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function chatWithImage(store) {
  const { conversation } = await store.startChat(1, { name: 'Image Sender', email: 'sender@example.test', message: 'My screenshot',
    uploads: readChatAttachments([{ filename: 'screenshot.png', mime: 'image/png', data: png }]) });
  const [upload] = (await store.conversation(1, conversation.id, 1)).messages[0].uploads;
  return { conversation: conversation.id, upload };
}

/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function inboundEmailWithFile(store, text = 'Order number 42') {
  const raw = Buffer.from(['From: Morgan <morgan@example.test>', 'To: ' + mailbox, 'Subject: Order', 'Message-ID: <order-file@example.test>',
    'Content-Type: multipart/mixed; boundary=part', '', '--part', 'Content-Type: text/plain', '', 'See attached.', '--part',
    'Content-Type: text/plain', 'Content-Disposition: attachment; filename=order.txt', '', text, '--part--'].join('\r\n'));
  const id = await store.emailInbox.ingest(1, mailbox, await parseInbound(raw, mailbox));
  const [file] = (await store.conversation(1, id, 1)).messages[0].attachments;
  return { conversation: id, file };
}

test('a file store is a directory or a file bridge address, and anything else is refused', async t => {
  assert.equal(configureFileStore(undefined), null);
  assert.equal(configureFileStore('  '), null);
  assert.throws(() => configureFileStore('relative/files'), /SUPPORT_FILE_STORE/);
  assert.throws(() => configureFileStore('s3://bucket'), /SUPPORT_FILE_STORE/);
  const directory = await scratch(t, 'file-store-disk');
  for (const store of [configureFileStore(directory), configureFileStore('file://' + directory)]) {
    await store.put(key, pngBytes);
    assert.ok((await store.get(key)).equals(pngBytes));
    await store.delete(key);
    assert.equal(await store.get(key), null);
    await store.delete(key);
  }
  const disk = configureFileStore(directory);
  for (const name of ['../escape/01234567-89ab-cdef-0123-456789abcdef', 'chat-images/not-a-uuid', 'Chat/01234567-89ab-cdef-0123-456789abcdef'])
    await assert.rejects(disk.put(name, pngBytes), /invalid/);
  assert.deepEqual(await readdir(join(directory, 'chat-images')), [], 'a saved file leaves no partial copy behind');
});

test('the file bridge store sends a checksum with each file and treats a missing file as absent', async t => {
  const saved = new Map();
  const requests = [];
  let failing = false;
  const bridge = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, sha256: req.headers['x-bettercom-sha256'], length: req.headers['content-length'] });
    if (failing) return res.writeHead(502).end();
    const name = req.url.slice(1);
    if (req.method === 'PUT') { saved.set(name, Buffer.concat(chunks)); return res.writeHead(201).end(); }
    if (req.method === 'DELETE') { saved.delete(name); return res.writeHead(204).end(); }
    if (!saved.has(name)) return res.writeHead(404).end();
    res.writeHead(200).end(saved.get(name));
  });
  bridge.listen(0, '127.0.0.1');
  await once(bridge, 'listening');
  t.after(() => bridge.close());
  const store = configureFileStore(`http://127.0.0.1:${bridge.address().port}`);
  // The server wraps fetch after the store is configured (durable commits), and the store must go through the wrapper.
  const direct = globalThis.fetch;
  let wrapped = 0;
  globalThis.fetch = async (...args) => { wrapped++; return direct(...args); };
  t.after(() => { globalThis.fetch = direct; });
  await store.put(key, pngBytes);
  assert.equal(wrapped, 1);
  assert.equal(requests[0].url, '/' + key);
  assert.equal(requests[0].sha256, createHash('sha256').update(pngBytes).digest('hex'));
  assert.equal(requests[0].length, String(pngBytes.length), 'the bridge needs each file\'s length to stream it to R2');
  assert.ok((await store.get(key)).equals(pngBytes));
  await store.delete(key);
  assert.equal(await store.get(key), null);
  failing = true;
  await assert.rejects(store.get(key), /answered 502/);
  await assert.rejects(store.put(key, pngBytes), /answered 502/);
});

test('chat images and email files move to the file store and are read back from it', async t => {
  const { store, db, filesDirectory } = await fileBackedStore(t, 'file-store-move');
  const chat = await chatWithImage(store);
  const email = await inboundEmailWithFile(store);
  assert.equal((await store.storedFiles.remaining()).count, 2);
  const result = await store.storedFiles.drain();
  assert.equal(result.moved, 2);
  assert.equal((await store.storedFiles.remaining()).count, 0);

  const image = db.prepare('SELECT length(content) AS kept, content_key AS key, content_size AS size FROM chat_attachments WHERE id = ?')
    .get(chat.upload.id);
  assert.equal(image.kept, 0, 'the database no longer holds the image');
  assert.match(image.key, /^chat-images\//);
  assert.equal(image.size, pngBytes.length);
  assert.ok(existsSync(join(filesDirectory, image.key)));
  // The thread still shows each file's size.
  assert.equal((await store.conversation(1, chat.conversation, 1)).messages[0].uploads[0].size, pngBytes.length);
  assert.equal((await store.conversation(1, email.conversation, 1)).messages[0].attachments[0].size, 'Order number 42'.length);

  const found = await store.chatAttachments.read(1, chat.conversation, chat.upload.id);
  assert.equal(found.contentKey, image.key);
  const loaded = await store.storedFiles.load(found);
  assert.ok(Buffer.from(loaded.content).equals(pngBytes));
  assert.deepEqual(Object.keys(loaded).sort(), ['content', 'filename', 'mime']);
  const attachment = await store.storedFiles.load(await store.emailInbox.attachment(1, email.conversation, email.file.id));
  assert.equal(Buffer.from(attachment.content).toString(), 'Order number 42');

  // A file the store lost, or one that comes back with the wrong size, is a temporary error, never empty bytes.
  await rm(join(filesDirectory, image.key));
  await assert.rejects(store.storedFiles.load(found), { status: 503 });
});

test('erasing conversations removes their files from the file store', async t => {
  const { store, db, filesDirectory } = await fileBackedStore(t, 'file-store-delete');
  const chat = await chatWithImage(store);
  const email = await inboundEmailWithFile(store);
  await store.storedFiles.drain();
  const imageKey = db.prepare('SELECT content_key AS key FROM chat_attachments WHERE id = ?').get(chat.upload.id).key;
  const emailKey = db.prepare('SELECT content_key AS key FROM email_attachments WHERE id = ?').get(email.file.id).key;
  db.exec('PRAGMA foreign_keys = ON');
  // The same erasure contact deletion and retention use; the chat image goes with its message.
  assert.equal(await openConversationErasure(db)(1, [chat.conversation, email.conversation]), 2);
  assert.deepEqual(db.prepare('SELECT key FROM stored_file_deletions ORDER BY key').all().map(row => row.key), [imageKey, emailKey].sort());
  const result = await store.storedFiles.drain();
  assert.equal(result.deleted, 2);
  assert.equal(existsSync(join(filesDirectory, imageKey)), false);
  assert.equal(existsSync(join(filesDirectory, emailKey)), false);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stored_file_deletions').get().count, 0);
});

test('a file changed or deleted while it uploads keeps its database copy, and the upload is removed', async t => {
  const hooks = new Map();
  const kept = new Map();
  const deleted = [];
  const files = {
    async put(name, bytes) {
      kept.set(name, bytes);
      const prefix = name.split('/')[0];
      const hook = hooks.get(prefix);
      hooks.delete(prefix);
      hook?.();
    },
    async get(name) { return kept.get(name) ?? null; },
    async delete(name) { deleted.push(name); kept.delete(name); },
  };
  const { store, db } = await fileBackedStore(t, 'file-store-race', files);
  const chat = await chatWithImage(store);
  const email = await inboundEmailWithFile(store);
  hooks.set('chat-images', () => db.prepare('DELETE FROM chat_attachments WHERE id = ?').run(chat.upload.id));
  hooks.set('email-files', () =>
    db.prepare("UPDATE email_attachments SET content = CAST('Order number 43' AS BLOB) WHERE id = ?").run(email.file.id));
  await store.storedFiles.drain();
  const row = db.prepare('SELECT CAST(content AS TEXT) AS text, content_key AS key FROM email_attachments WHERE id = ?').get(email.file.id);
  assert.equal(row.text, '', 'the changed file was moved on the next pass');
  assert.ok(row.key);
  assert.equal(kept.size, 1, 'only the current copy of the file remains');
  assert.equal(Buffer.from(await files.get(row.key)).toString(), 'Order number 43');
  assert.equal(deleted.length, 2);
});

test('while the file store is down, files stay in the database and can still be read', async t => {
  const files = { put: async () => { throw new Error('store offline'); }, get: async () => null, delete: async () => {} };
  const { store, db } = await fileBackedStore(t, 'file-store-down', files);
  const chat = await chatWithImage(store);
  await assert.rejects(store.storedFiles.drain(), /store offline/);
  assert.equal(db.prepare('SELECT content_key AS key FROM chat_attachments WHERE id = ?').get(chat.upload.id).key, null);
  const found = await store.storedFiles.load(await store.chatAttachments.read(1, chat.conversation, chat.upload.id));
  assert.ok(Buffer.from(found.content).equals(pngBytes));
});

test('the background mover keeps going after the file store fails', async t => {
  let fail = true;
  const kept = new Map();
  const files = {
    async put(name, bytes) { if (fail) throw new Error('store offline'); kept.set(name, bytes); },
    async get(name) { return kept.get(name) ?? null; },
    async delete(name) { kept.delete(name); },
  };
  const { store } = await fileBackedStore(t, 'file-store-loop', files);
  await chatWithImage(store);
  store.storedFiles.start({ pauseMs: 1, idleMs: 5, retryMs: 20, reportMs: 0 });
  t.after(() => store.storedFiles.stop());
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(kept.size, 0);
  fail = false;
  for (let attempt = 0; attempt < 100 && (await store.storedFiles.remaining()).count; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await store.storedFiles.remaining()).count, 0);
  assert.equal(kept.size, 1);
});

test('files waiting for the safety check or an unsent reply stay in the database until then', async t => {
  const { store, db } = await fileBackedStore(t, 'file-store-kinds');
  const email = await inboundEmailWithFile(store);
  db.prepare("UPDATE email_attachments SET safety_state = 'unchecked' WHERE id = ?").run(email.file.id);
  const reply = await store.emailInbox.reply(1, email.conversation, 1, 'Here is the label.', 'reply-with-file', undefined,
    [{ filename: 'label.txt', mime: 'text/plain', content: Buffer.from('Label 7') }]);
  assert.ok(reply);
  const replyFile = () => db.prepare('SELECT content_key AS key, length(content) AS kept FROM email_attachments WHERE message_id = ?').get(reply);
  assert.equal((await store.storedFiles.drain()).moved, 0, 'neither the unchecked file nor the queued reply file moves');
  assert.equal(db.prepare('SELECT content_key AS key FROM email_attachments WHERE id = ?').get(email.file.id).key, null);
  const job = await store.emailInbox.claimReply(Date.now() + 24 * 60 * 60 * 1000);
  assert.deepEqual(job.files.map(file => [file.name, Buffer.from(file.content).toString(), file.contentKey]), [['label.txt', 'Label 7', null]]);
  assert.equal((await store.storedFiles.drain()).moved, 0, 'a reply being sent keeps its file too');
  await store.emailInbox.finishReply(job, null, Date.now(), 'provider-1');
  assert.equal((await store.storedFiles.drain()).moved, 1);
  assert.ok(replyFile().key && replyFile().kept === 0);
  // A reply that was already moved (sent before) still loads for the sender.
  const loaded = await store.storedFiles.load(db.prepare(`SELECT name, content, content_key AS contentKey, content_size AS contentSize
    FROM email_attachments WHERE message_id = ?`).get(reply));
  assert.equal(Buffer.from(loaded.content).toString(), 'Label 7');
});

test('stopping the mover while it uploads lets that batch finish and schedules nothing more', async t => {
  let release;
  const kept = new Map();
  let puts = 0;
  const files = {
    async put(name, bytes) { puts++; kept.set(name, bytes); await new Promise(resolve => { release = resolve; }); },
    async get(name) { return kept.get(name) ?? null; },
    async delete(name) { kept.delete(name); },
  };
  const { store } = await fileBackedStore(t, 'file-store-stop', files);
  await chatWithImage(store);
  store.storedFiles.start({ pauseMs: 1, idleMs: 1, retryMs: 1, reportMs: 0 });
  for (let attempt = 0; attempt < 100 && !release; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  store.storedFiles.stop();
  await chatWithImage(store);
  release();
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(puts, 1, 'no new pass started after stop()');
  assert.equal((await store.storedFiles.remaining()).count, 1);
});

// The server moves files in the background and serves them from the file store.
test('the server moves stored files to SUPPORT_FILE_STORE and keeps serving them', async t => {
  const { store, db, directory, filesDirectory } = await fileBackedStore(t, 'file-store-server', null);
  const chat = await chatWithImage(store);
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: join(directory, 'support.sqlite'),
      SUPPORT_USER: 'owner', SUPPORT_AGENT_NAME: 'Owner', SUPPORT_PASSWORD: 'file-store-owner-password',
      SUPPORT_FILE_STORE: filesDirectory, SUPPORT_READ_PROCESSES: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
  });
  let output = '';
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', data => { errors += data; });
    server.stdout.on('data', data => {
      output += data;
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    server.once('exit', () => reject(new Error(errors)));
  });
  const moved = () => db.prepare('SELECT content_key AS key FROM chat_attachments WHERE id = ?').get(chat.upload.id).key;
  for (let attempt = 0; attempt < 200 && !moved(); attempt++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(moved(), 'the server moved the image');
  assert.match(output, /Moving 1 file \(0\.0 MB\) from the database to the file store\./);
  const auth = 'Basic ' + Buffer.from('owner:file-store-owner-password').toString('base64');
  const response = await fetch(`${base}/api/workspaces/1/inbox/${chat.conversation}/chat-attachments/${chat.upload.id}`,
    { headers: { Authorization: auth } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await response.arrayBuffer()).equals(pngBytes));
  assert.ok(existsSync(join(filesDirectory, moved())));
});

test('recovered Intercom files move part by part and still pass their integrity check, also when staged again', async t => {
  const { store, db } = await fileBackedStore(t, 'file-store-intercom');
  const chat = await chatWithImage(store);
  const message = (await store.conversation(1, chat.conversation, 1)).messages[0].id;
  db.prepare(`INSERT INTO intercom_import_records(workspace_id, source_key, entity_type, external_id, local_id, updated_at)
    VALUES (1, 'api:intercom', 'message', 'conversation:7', ?, '2026-12-18T00:00:00Z')`).run(String(message));
  const content = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2.5 * 1024 * 1024, 'a')]);
  const input = { sourceKey: 'api:intercom', key: 'conversation:7:att:1', filename: 'invoice.pdf', kind: 'private',
    size: content.length, sha256: createHash('sha256').update(content).digest('hex') };
  await store.intercomRecovery.recover(1, input, content);
  await store.storedFiles.drain();
  const parts = () => db.prepare('SELECT content_key AS key, length(content) AS kept FROM intercom_recovered_file_chunks ORDER BY part').all();
  const first = parts();
  assert.equal(first.length, 2);
  assert.ok(first.every(part => part.key && part.kept === 0));
  const id = db.prepare('SELECT id FROM intercom_recovered_attachments').get().id;
  assert.ok((await store.intercomRecovery.download(1, chat.conversation, id)).content.equals(content));

  // An interrupted recovery is staged again: each part takes the new bytes, and the old copies are removed.
  db.prepare('UPDATE intercom_recovered_attachments SET ready = 0').run();
  db.prepare("DELETE FROM intercom_import_records WHERE entity_type = 'attachment'").run();
  await store.intercomRecovery.recover(1, input, content);
  assert.ok(parts().every(part => part.key === null && part.kept > 0));
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stored_file_deletions').get().count, 2);
  await store.storedFiles.drain();
  const second = parts();
  assert.ok(second.every(part => part.key && !first.some(old => old.key === part.key)));
  assert.ok((await store.intercomRecovery.download(1, chat.conversation, id)).content.equals(content));
});

test('Help Center images move to the file store and are served from it', async t => {
  const { store } = await fileBackedStore(t, 'file-store-help');
  const { knowledge } = store;
  const home = await (await knowledge.catalog(1)).centers[0];
  const common = { kind: 'public', title: 'Diagram', body: 'Image pending', placements: [{ centerId: home.id, collectionId: null }],
    audience: 'everyone' };
  const draft = await knowledge.saveArticle(1, 1, undefined, common);
  const media = await knowledge.addImage(1, draft.id, { type: 'image/png', encoded: png });
  await knowledge.saveArticle(1, 1, draft.id, { ...common, revision: draft.revision, action: 'publish', body: '![Diagram](' + media.url + ')' });
  const token = media.url.split('/').at(-1);
  assert.equal((await store.storedFiles.drain()).moved, 1);
  const image = await knowledge.image(token);
  assert.ok(image.contentKey);
  assert.ok(Buffer.from((await store.storedFiles.load(image)).content).equals(pngBytes));
  const mapped = await knowledge.mappedImage(await store.accounts.workspaceById(1), home.slug, token, true);
  assert.ok(Buffer.from((await store.storedFiles.load(mapped)).content).equals(pngBytes));
});

const otherPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const otherPngBytes = Buffer.from(otherPng, 'base64');
const storedNames = async directory => (await readdir(directory, { recursive: true })).filter(name => name.includes('/')).sort();

test('profile pictures, logos and email images move to the file store, and saving over one removes the old file', async t => {
  const { store, db, filesDirectory } = await fileBackedStore(t, 'file-store-images');
  const { userAvatars, knowledge, messengerBrands, outboundEmailAssets, storedFiles } = store;
  const image = { type: 'image/png', encoded: png };
  await userAvatars.saveAccount(1, image);
  await userAvatars.saveWorkspace(1, 1, 1, image);
  const home = await (await knowledge.catalog(1)).centers[0];
  const center = { name: home.name, heading: home.heading || home.name, languages: home.languages, enabled: true, chatLink: true };
  const branded = await knowledge.saveCenter(1, home.id, { ...center, revision: home.revision, logo: image });
  const brand = await messengerBrands.save(1, undefined, { name: 'Workspace support', origin: '', logo: image });
  const asset = await outboundEmailAssets.save(1, { filename: 'hero.png', mime: 'image/png', data: png });
  assert.equal((await storedFiles.drain()).moved, 5);
  assert.equal((await storedNames(filesDirectory)).length, 5);

  const bytes = async file => Buffer.from((await storedFiles.load(file)).content);
  const files = () => Promise.all([userAvatars.readImage(null, 1, 'account'), userAvatars.readImage(1, 1, 'workspace'),
    knowledge.logo(1, home.slug, true), messengerBrands.logo(1, brand.id), messengerBrands.workspaceLogo(1), outboundEmailAssets.read(1, asset.id)]);
  for (const file of await files()) {
    assert.ok(file.contentKey && file.contentSize === pngBytes.length);
    assert.ok((await bytes(file)).equals(pngBytes));
  }
  for (const [table, column] of [['user_avatars', 'content'], ['workspace_user_avatars', 'content'], ['kb_centers', 'logo_content'],
    ['messenger_brands', 'logo'], ['outbound_email_assets', 'content']])
    assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE length(${column}) > 0`).get().count, 0, table);
  // A moved logo is still a logo.
  assert.equal((await (await knowledge.catalog(1)).centers[0]).hasLogo, true);
  assert.equal((await messengerBrands.list(1)).brands[0].hasLogo, true);
  assert.ok(await messengerBrands.workspaceLogoUrl(1));

  // An import that brings the same picture again skips it without reading the file store; a different one replaces it.
  assert.equal((await userAvatars.saveFromBuffer(1, 1, pngBytes)).status, 'skipped');
  const oldKey = (await userAvatars.readImage(1, 1, 'workspace')).contentKey;
  assert.equal((await userAvatars.saveFromBuffer(1, 1, otherPngBytes)).status, 'updated');
  const replaced = await userAvatars.readImage(1, 1, 'workspace');
  assert.equal(replaced.contentKey, undefined);
  assert.ok(replaced.content.equals(otherPngBytes));
  assert.deepEqual(db.prepare('SELECT key FROM stored_file_deletions').all().map(row => row.key), [oldKey]);
  assert.deepEqual(await storedFiles.drain(), { moved: 1, deleted: 1 });
  assert.ok(!existsSync(join(filesDirectory, oldKey)));
  assert.ok((await bytes(await userAvatars.readImage(1, 1, 'workspace'))).equals(otherPngBytes));
  assert.equal((await userAvatars.saveFromBuffer(1, 1, otherPngBytes)).status, 'skipped');

  // Removing a picture or a logo removes its file.
  await userAvatars.removeWorkspace(1, 1, 1);
  await knowledge.saveCenter(1, home.id, { ...center, revision: branded.revision, logo: null });
  await messengerBrands.save(1, brand.id, { name: 'Workspace support', origin: '', revision: brand.revision, logo: null });
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM stored_file_deletions').get().count, 3);
  assert.deepEqual(await storedFiles.drain(), { moved: 0, deleted: 3 });
  assert.equal(await knowledge.logo(1, home.slug, true), null);
  assert.equal(await messengerBrands.workspaceLogo(1), undefined);
  assert.equal((await storedNames(filesDirectory)).length, 2, 'the account picture and the email image are left');
});

test('a reply keeps its signature logo until it is sent, and a moved one is read back for sending', async t => {
  const { store, db } = await fileBackedStore(t, 'file-store-signature');
  await store.emailSettings.saveSignature(1, 1, '', { brand: 'Acme', body: 'Thanks, Acme', logo: png });
  const email = await inboundEmailWithFile(store);
  await store.storedFiles.drain();
  const reply = await store.emailInbox.reply(1, email.conversation, 1, 'Here is the label.', 'reply-with-logo');
  const logo = () => db.prepare('SELECT signature_logo_key AS key, length(signature_logo) AS kept FROM email_items WHERE message_id = ?').get(reply);
  assert.equal((await store.storedFiles.drain()).moved, 0, 'a queued reply keeps its logo');
  const job = await store.emailInbox.claimReply(Date.now() + 24 * 60 * 60 * 1000);
  assert.ok(Buffer.from(job.signatureLogo).equals(pngBytes));
  assert.equal(job.signatureLogoKey, null);
  assert.equal((await store.storedFiles.drain()).moved, 0, 'so does one being sent');
  await store.emailInbox.finishReply(job, null, Date.now(), 'provider-1');
  assert.equal((await store.storedFiles.drain()).moved, 1);
  assert.ok(logo().key && logo().kept === 0);
  assert.equal(db.prepare('SELECT length(logo) AS size FROM email_signatures').get().size, pngBytes.length,
    'the signature setting keeps its logo, since each reply copies it when written');

  // A reply sent again reads its moved logo back (server.mjs does this for every email it sends).
  db.prepare("UPDATE email_items SET state = 'queued', due_at = 0, attempts = 0 WHERE message_id = ?").run(reply);
  const again = await store.emailInbox.claimReply(Date.now());
  assert.equal(again.signatureLogoKey, logo().key);
  const loaded = await store.storedFiles.load({ content: again.signatureLogo, contentKey: again.signatureLogoKey,
    contentSize: again.signatureLogoSize });
  assert.ok(Buffer.from(loaded.content).equals(pngBytes));
});

test('small files read with keep are kept in memory after the first read', async t => {
  let reads = 0;
  const kept = new Map();
  const files = {
    async put(name, bytes) { kept.set(name, Buffer.from(bytes)); },
    async get(name) { reads++; return kept.get(name) ?? null; },
    async delete(name) { kept.delete(name); },
  };
  const { store } = await fileBackedStore(t, 'file-store-kept', files);
  await store.userAvatars.saveAccount(1, { type: 'image/png', encoded: png });
  const chat = await chatWithImage(store);
  await store.storedFiles.drain();
  const picture = () => store.userAvatars.readImage(null, 1, 'account');
  // Two requests that miss at the same moment both read it, and it is kept once.
  const [first, second] = [await picture(), await picture()];
  await Promise.all([store.storedFiles.load(first, { keep: true }), store.storedFiles.load(second, { keep: true })]);
  for (let read = 0; read < 3; read++)
    assert.ok((await store.storedFiles.load(await picture(), { keep: true })).content.equals(pngBytes));
  assert.equal(reads, 2);
  const upload = () => store.chatAttachments.read(1, chat.conversation, chat.upload.id);
  await store.storedFiles.load(await upload());
  await store.storedFiles.load(await upload());
  assert.equal(reads, 4, 'files read without keep are read each time');
});

// Stands in for the Cloudflare email relay and keeps every message sent through it.
async function mailRelay(t) {
  const messages = [];
  const relay = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    messages.push({ to: req.headers['x-bettercom-mail-to'], parsed: await simpleParser(body) });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ messageId: `relay-${messages.length}@mail.example.test` }));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  t.after(() => relay.close());
  return { url: `http://127.0.0.1:${relay.address().port}/send`, messages };
}

test('the server serves moved pictures and logos, and sends moved email images and signature logos', { timeout: 20_000 }, async t => {
  const { store, db, directory, filesDirectory } = await fileBackedStore(t, 'file-store-server-images', null);
  const image = { type: 'image/png', encoded: png };
  await store.userAvatars.saveAccount(1, image);
  const home = await (await store.knowledge.catalog(1)).centers[0];
  await store.knowledge.saveCenter(1, home.id, { name: home.name, heading: home.heading || home.name, languages: home.languages,
    enabled: true, chatLink: true, revision: home.revision, logo: image });
  await store.messengerBrands.save(1, undefined, { name: 'Workspace support', origin: '', logo: image });
  const asset = await store.outboundEmailAssets.save(1, { filename: 'hero.png', mime: 'image/png', data: png });
  await store.emailSettings.saveSignature(1, 1, '', { brand: 'Acme', body: 'Thanks, Acme', logo: png });
  const email = await inboundEmailWithFile(store);
  const reply = await store.emailInbox.reply(1, email.conversation, 1, 'Here is the label.', 'reply-from-store');
  await store.emailInbox.finishReply(await store.emailInbox.claimReply(Date.now() + 86_400_000), null, Date.now(), 'provider-1');
  await store.storedFiles.drain();
  assert.equal((await store.storedFiles.remaining()).count, 0);
  assert.ok(db.prepare('SELECT signature_logo_key AS key FROM email_items WHERE message_id = ?').get(reply).key);
  // Sent again, the reply's logo has to come back from the file store.
  db.prepare("UPDATE email_items SET state = 'queued', due_at = 0, attempts = 0 WHERE message_id = ?").run(reply);

  const relay = await mailRelay(t);
  const origin = 'https://desk.example.test';
  const server = spawn(process.execPath, ['server.mjs'], {
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: join(directory, 'support.sqlite'),
      SUPPORT_USER: 'owner', SUPPORT_AGENT_NAME: 'Owner', SUPPORT_PASSWORD: 'file-store-owner-password',
      SUPPORT_FILE_STORE: filesDirectory, SUPPORT_READ_PROCESSES: '0', SUPPORT_ORIGIN: origin,
      SUPPORT_EMAIL_FROM: mailbox, SUPPORT_EMAIL_RELAY: relay.url },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
  });
  const base = await new Promise((resolve, reject) => {
    let errors = '';
    server.stderr.on('data', data => { errors += data; });
    server.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) resolve(url[0]);
    });
    server.once('exit', () => reject(new Error(errors)));
  });
  const headers = { Authorization: 'Basic ' + Buffer.from('owner:file-store-owner-password').toString('base64'), Origin: origin };
  const slug = (await store.accounts.workspaceById(1)).slug;
  for (const path of ['/api/workspaces/1/avatars/1', '/api/workspaces/1/logo', `/api/workspaces/1/outbound-images/${asset.id}`,
    `/help/${slug}/${home.slug}/logo`]) {
    const response = await fetch(base + path, { headers });
    assert.equal(response.status, 200, path);
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(pngBytes), path);
  }

  const sent = await fetch(base + '/api/workspaces/1/outbound/test-email', { method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'X-Desk-User': '1' },
    body: JSON.stringify({ address: 'reader@example.test', subject: 'Spring roast', body: 'It is here.',
      emailDesign: { imageId: asset.id, imageAlt: 'The spring roast' } }) });
  assert.equal(sent.status, 201, await sent.clone().text());
  const attached = (to, cid) => relay.messages.find(message => message.to === to)?.parsed.attachments.find(file => file.cid === cid);
  assert.ok(attached('reader@example.test', 'bettercom-campaign-image').content.equals(pngBytes));
  for (let attempt = 0; attempt < 200 && !attached('morgan@example.test', 'bettercom-support-logo'); attempt++)
    await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(attached('morgan@example.test', 'bettercom-support-logo').content.equals(pngBytes), 'the reply was sent with its logo');
});

test('an outbound email waits out a file store that does not answer without using up its attempts', async t => {
  let answering = true;
  const kept = new Map();
  const files = {
    async put(name, bytes) { kept.set(name, Buffer.from(bytes)); },
    async get(name) { if (!answering) throw new Error('store offline'); return kept.get(name) ?? null; },
    async delete(name) { kept.delete(name); },
  };
  const { store } = await fileBackedStore(t, 'file-store-outbound', files);
  const asset = await store.outboundEmailAssets.save(1, { filename: 'hero.png', mime: 'image/png', data: png });
  await store.storedFiles.drain();
  answering = false;
  await assert.rejects(store.storedFiles.load(await store.outboundEmailAssets.read(1, asset.id)), error => error.storeUnavailable === true);
  answering = true;
  kept.clear();
  await assert.rejects(store.storedFiles.load(await store.outboundEmailAssets.read(1, asset.id)),
    error => error.status === 503 && !error.storeUnavailable, 'a missing file is not an outage');

  const workspace = await store.accounts.workspaceFor(1, 1);
  await store.contacts.createContact(1, { name: 'Merchant', email: 'merchant@example.test', externalId: 'merchant' });
  const draft = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Welcome', trigger: { kind: 'event', target: 'store-connected' }, steps: [{ kind: 'email', subject: 'Welcome', body: 'Hello' }],
  })).sequence;
  const start = Date.now();
  await store.sequences.setState(workspace, 1, draft.id, { revision: draft.revision, state: 'live' }, start);
  await store.events.record(1, (await store.contacts.matchingEmail(1, 'merchant@example.test'))[0], 'server',
    { name: 'store-connected', occurredAt: Math.floor(start / 1000), metadata: '{}' });
  await store.sequences.tick(start);
  let at = start + 1000;
  for (let round = 0; round < 4; round++) {
    const job = await store.outbound.claimEmail(at);
    assert.equal(job.attempts, 1, `round ${round}`);
    await store.outbound.finishEmail(job, { responseCode: 451, fileStoreUnavailable: true }, at);
    assert.equal(await store.outbound.claimEmail(at + 59_999), null, 'it waits a minute');
    at += 60_000;
  }
  const job = await store.outbound.claimEmail(at);
  await store.outbound.finishEmail(job, null, at);
  assert.equal((await store.sequences.read(workspace, 1, draft.id)).sequence.sent, 1);
});

test('call recordings move to the file store, play from it, and deleting one removes its file', async t => {
  const { store, db, filesDirectory } = await fileBackedStore(t, 'file-store-recordings');
  const { conversation } = await chatWithImage(store);
  const callId = '0123abcd-0000-4000-8000-000000000001';
  const audio = Buffer.from('a stand-in for Opus WebM audio');
  db.prepare(`INSERT INTO messenger_call_sessions (id, workspace_id, conversation_id, teammate_id, mode, direction, phase, started_at,
    ended_at, outcome) VALUES (?, 1, ?, 1, 'voice', 'incoming', 'ended', 1000, 5000, 'answered')`).run(callId, conversation);
  db.prepare(`INSERT INTO messenger_call_recordings (call_id, owner_id, agent_consent_at, customer_consent_at, started_at, ended_at, audio)
    VALUES (?, 1, 1000, 1000, 1000, 5000, ?)`).run(callId, audio);
  const { messengerCallRecordings: recordings, storedFiles } = store;
  assert.ok(Buffer.from((await recordings.audio(1, conversation, 1, true, callId)).content).equals(audio));
  assert.equal((await storedFiles.drain()).moved, 2, 'the chat image and the recording');
  const moved = await recordings.audio(1, conversation, 1, true, callId);
  assert.ok(moved.contentKey.startsWith('call-recordings/'));
  assert.equal(moved.contentSize, audio.length);
  assert.ok(Buffer.from((await storedFiles.load(moved)).content).equals(audio));
  assert.equal(db.prepare('SELECT length(audio) AS size FROM messenger_call_recordings').get().size, 0);
  db.prepare('DELETE FROM messenger_call_recordings WHERE call_id = ?').run(callId);
  assert.deepEqual(db.prepare('SELECT key FROM stored_file_deletions').all().map(row => row.key), [moved.contentKey]);
  assert.deepEqual(await storedFiles.drain(), { moved: 0, deleted: 1 });
  assert.ok(!existsSync(join(filesDirectory, moved.contentKey)));
});
