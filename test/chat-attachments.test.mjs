import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { rasterMimeType, readChatAttachments } from '../chat-attachments.mjs';
import { migrate } from '../schema.mjs';
import { openStore } from '../store.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=';
const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
// A 2x2 JPEG, and the trailer Samsung Galaxy phones add after a photo or screenshot's end marker.
const jpeg = '/9j/4AAQSkZJRgABAQAASABIAAD/wAALCAACAAIBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9sAQwAbGxsbGxsvGxsvQi8vL0JZQkJCQllwWVlZWVlwiHBwcHBwcIiIiIiIiIiIo6Ojo6Ojvr6+vr7V1dXV1dXV1dXV/90ABAAB/9oACAEBAAA/AOlr/9k=';
const samsungTrailer = Buffer.concat([Buffer.from('\0\0\x01\x0a\x0e\0\0\0Image_UTC_Data1765889597123', 'latin1'),
  Buffer.from('SEFH'), Buffer.alloc(16), Buffer.from([40, 0, 0, 0]), Buffer.from('SEFT')]);
const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
const pdf = pdfBytes.toString('base64');
const letter = { filename: 'Cease and Desist.pdf', mime: 'application/pdf', data: pdf };
const first = { filename: 'question.png', mime: 'image/png', data: png, caption: '<b>Current settings</b>' };
const second = { filename: 'shipping.gif', mime: 'image/gif', data: gif };

test('SEC-007 limits uploads to a saved audience and retains quarantine metadata without bytes', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  const identity = await store.events.authenticateMessenger((await store.events.changeKey(1, false, true)).key);
  const eligible = await store.events.issueMessenger(identity, { user_id:'eligible', name:'Eligible', email:'eligible@example.test' });
  const excluded = await store.events.issueMessenger(identity, { user_id:'outside', name:'Outside', email:'outside@example.test' });
  const segment = await store.contactSearch.save(workspace, 1, undefined, { name:'Upload testers', filter:{ match:'all', rules:[
    {field:'contact:email',operator:'is',value:'eligible@example.test'},
  ] } });
  await store.chatAttachmentPolicy.save(workspace, 1, {segment:segment.id,allowed:['image/png'],revision:0});
  const input = { name:'Eligible', email:'eligible@example.test', message:'My files', uploads:readChatAttachments([first,second]) };
  await assert.rejects(() => store.startChat(1, input), { status:403 });
  await assert.rejects(() => store.startChat(1, { ...input,messengerToken:excluded.messenger_token }), { status:403 });
  assert.equal((await store.list(1,1)).length,0);
  const { conversation } = await store.startChat(1, { ...input,messengerToken:eligible.messenger_token });
  const [permitted,blocked] = (await store.conversation(1,conversation.id,1)).messages[0].uploads;
  assert.deepEqual([permitted.safety,blocked.safety],['permitted','quarantined']);
  assert.equal(await store.chatAttachments.read(1,conversation.id,blocked.id),undefined);
  assert.equal(Buffer.from((await store.chatAttachments.read(1,conversation.id,permitted.id)).content).toString('base64'),png);
  const revised=await store.chatAttachmentPolicy.save(workspace,1,{segment:segment.id,allowed:['image/gif'],revision:1});
  assert.equal(revised.revision,2);
  assert.equal(await store.chatAttachments.read(1,conversation.id,permitted.id),undefined);
  assert.equal(await store.chatAttachments.read(1,conversation.id,blocked.id),undefined);
  const text = await store.startChat(1,{...input,messengerToken:excluded.messenger_token,uploads:[]});
  assert.equal(text.conversation.messages.length,1);
  await assert.rejects(() => store.replyInWidget(1,excluded.messenger_token,'New files',undefined,undefined,text.conversation.id,input.uploads), {status:403});
});

test('MSG-017 validates uploaded image bytes, declared MIME, captions, and selection size', () => {
  const files = readChatAttachments([first, second]);
  assert.deepEqual(files.map(({ filename, mime, caption }) => ({ filename, mime, caption })), [
    { filename: first.filename, mime: first.mime, caption: first.caption },
    { filename: second.filename, mime: second.mime, caption: '' },
  ]);
  assert.throws(() => readChatAttachments([{ ...first, data: Buffer.from('<svg/>').toString('base64') }]), { status: 400 });
  assert.throws(() => readChatAttachments([{ ...first, mime: 'image/gif' }]), { status: 400 });
  assert.throws(() => readChatAttachments([{ ...first, caption: 'a'.repeat(501) }]), { status: 400 });
  assert.throws(() => readChatAttachments([first, first, second]), { status: 400 });
});

test('MSG-017 preserves images and their plain captions in the owning thread across merges', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Agent' }, false);
  const identity = { name: 'Image Sender', email: 'image-sender@example.test' };
  const lead = await store.startChat(1, { ...identity, message: '', uploads: readChatAttachments([first]) });
  const leadId = lead.conversation.id;
  const leadMessage = (await (await store.widgetSession(1, lead.token, leadId)).thread).messages[0];
  const firstFileId = leadMessage.uploads[0].id;
  assert.equal(leadMessage.body, '');
  assert.equal(leadMessage.uploads[0].caption, first.caption);
  assert.equal(leadMessage.uploads[0].content, undefined);

  const followUp = await store.startChat(1, { ...identity, message: 'Additional details', guestToken: lead.token, newConversation: true });
  const followUpId = followUp.conversation.id;
  const replied = await store.replyInWidget(1, lead.token, 'See both frames', undefined, undefined, followUpId, readChatAttachments([first, second]));
  const staff = await store.conversation(1, followUpId, 1);
  assert.deepEqual(replied.messages[1].uploads, staff.messages[1].uploads);
  const secondFileId = staff.messages[1].uploads[1].id;
  assert.equal(await store.widgetChatAttachment(1, lead.token, followUpId, firstFileId), undefined);
  const outsider = await store.startChat(1, { name: 'Other Guest', email: 'other@example.test', message: 'Other chat' });
  await assert.rejects(() => store.widgetChatAttachment(1, outsider.token, followUpId, secondFileId), { status: 404 });
  assert.equal(await store.widgetChatAttachment(2, lead.token, followUpId, secondFileId), undefined);
  assert.equal(await store.chatAttachments.read(2, followUpId, secondFileId), undefined);

  const preview = await store.conversationMerge.preview(1, leadId, followUpId);
  await store.conversationMerge.merge(1, leadId, followUpId, 1, preview.revision);
  const merged = await (await store.widgetSession(1, lead.token, followUpId)).thread;
  assert.deepEqual(merged.messages.flatMap(message => message.uploads || []).map(file => file.filename),
    ['question.png', 'question.png', 'shipping.gif']);
  assert.equal(Buffer.from((await store.widgetChatAttachment(1, lead.token, followUpId, secondFileId)).content).toString('base64'), gif);
  assert.equal(await store.chatAttachments.read(1, followUpId, secondFileId), undefined);
});

test('MSG-017 accepts images that phones store extra data after, and still rejects incomplete ones', () => {
  const photo = Buffer.from(jpeg, 'base64');
  const screenshot = Buffer.concat([photo, samsungTrailer]);
  assert.equal(rasterMimeType(photo), 'image/jpeg');
  assert.equal(rasterMimeType(screenshot), 'image/jpeg');
  assert.equal(rasterMimeType(Buffer.concat([Buffer.from(png, 'base64'), samsungTrailer])), 'image/png');
  assert.equal(rasterMimeType(photo.subarray(0, -2)), null);
  assert.equal(rasterMimeType(Buffer.from(png, 'base64').subarray(0, -12)), null);
  assert.equal(rasterMimeType(Buffer.concat([photo.subarray(0, 20), samsungTrailer])), null);
  const [upload] = readChatAttachments([{ filename: 'Screenshot_20261216_125317_Email.jpg', data: screenshot.toString('base64') }]);
  assert.equal(upload.mime, 'image/jpeg');
  assert.ok(upload.content.equals(screenshot));
});

test('MSG-017 accepts PDFs up to 10 MB in all, and every file name ends in an extension of its kind', () => {
  const [document, image] = readChatAttachments([letter, first]);
  assert.deepEqual([document.filename, document.mime], ['Cease and Desist.pdf', 'application/pdf']);
  assert.ok(document.content.equals(pdfBytes));
  assert.equal(image.mime, 'image/png');
  // A PDF downloads, and a download opens by its name: one named as a program or a page gets .pdf added.
  const named = name => readChatAttachments([{ ...letter, filename: name }])[0].filename;
  assert.equal(named('Registration.PDF'), 'Registration.PDF');
  assert.equal(named('letter'), 'letter.pdf');
  assert.equal(named('letter.hta'), 'letter.hta.pdf');
  assert.equal(named('invoice.pdf.exe'), 'invoice.pdf.exe.pdf');
  // An image keeps any image extension, since phones save one format under another's name.
  assert.equal(readChatAttachments([{ ...second, filename: 'shipping.png' }])[0].filename, 'shipping.png');
  assert.equal(readChatAttachments([{ ...second, filename: 'shipping.bat' }])[0].filename, 'shipping.bat.gif');
  // The browser may not know a PDF's type; the bytes decide, and a declared type must agree with them.
  assert.equal(readChatAttachments([{ ...letter, mime: undefined }])[0].mime, 'application/pdf');
  assert.throws(() => readChatAttachments([{ ...letter, mime: 'image/png' }]), { status: 400 });
  assert.throws(() => readChatAttachments([{ ...first, mime: 'application/pdf' }]), { status: 400 });
  assert.throws(() => readChatAttachments([{ ...letter, data: Buffer.from('%PDF').toString('base64') }]), { status: 400 });
  assert.throws(() => readChatAttachments([{ ...letter, data: Buffer.from('PK\x03\x04 a zip').toString('base64') }]), { status: 400 });
  const sized = bytes => Buffer.concat([pdfBytes, Buffer.alloc(bytes - pdfBytes.length, 32)]).toString('base64');
  assert.equal(readChatAttachments([{ ...letter, data: sized(9 * 1024 * 1024) }])[0].content.length, 9 * 1024 * 1024);
  assert.throws(() => readChatAttachments([{ ...letter, data: sized(6 * 1024 * 1024) }, { ...letter, data: sized(5 * 1024 * 1024) }]),
    { status: 413, message: /10 MB in all/ });
  assert.throws(() => readChatAttachments([{ ...letter, data: sized(11 * 1024 * 1024) }]), { status: 400, message: /10 MB in all/ });
  // Images stay at 3 MB each.
  const bigImage = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(3 * 1024 * 1024)]).toString('base64');
  assert.throws(() => readChatAttachments([{ ...first, data: bigImage }]), { status: 400, message: /images up to 3 MB/ });
});

test('MSG-017 a visitor’s PDF reaches the Inbox by default and is quarantined by a policy that leaves PDFs out', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1, 1);
  assert.ok((await store.chatAttachmentPolicy.view(workspace, 1)).allowed.includes('application/pdf'));
  const started = await store.startChat(1, { name: 'Tyler', email: 'tyler@example.test', message: 'The letter they sent',
    uploads: readChatAttachments([letter]) });
  const [upload] = (await store.conversation(1, started.conversation.id, 1)).messages[0].uploads;
  assert.deepEqual([upload.filename, upload.mime, upload.size, upload.safety], ['Cease and Desist.pdf', 'application/pdf', pdfBytes.length, 'permitted']);
  assert.ok(Buffer.from((await store.chatAttachments.read(1, started.conversation.id, upload.id)).content).equals(pdfBytes));
  assert.ok(Buffer.from((await store.widgetChatAttachment(1, started.token, started.conversation.id, upload.id)).content).equals(pdfBytes));
  // The AI agent hands a conversation with a file to the team.
  const conversation = await store.conversation(1, started.conversation.id, 1);
  assert.equal(conversation.messages[0].sender, 'customer');

  await store.chatAttachmentPolicy.save(workspace, 1, { segment: '', allowed: ['image/png'], revision: 0 });
  assert.equal(await store.chatAttachments.read(1, started.conversation.id, upload.id), undefined);
  const later = await store.replyInWidget(1, started.token, 'Here it is again', undefined, undefined, started.conversation.id,
    readChatAttachments([letter]));
  assert.equal(later.messages.at(-1).uploads[0].safety, 'quarantined');
  await assert.rejects(() => store.chatAttachmentPolicy.save(workspace, 1, { segment: '', allowed: ['application/zip'], revision: 1 }),
    { status: 400 });
});

test('schema 189 widens chat_attachments to PDFs and keeps its rows, ids, moved files and triggers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-documents-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'support.sqlite');
  const insert = db => db.prepare(`INSERT INTO chat_attachments(workspace_id, conversation_id, message_id, filename, mime, content)
    VALUES (1, 40, 90, ?, ?, x'25504446')`);
  // A database at schema 188, with chat_attachments as it was then: images only.
  const old = new DatabaseSync(file);
  migrate(old, { username: 'owner' }, false);
  const dependents = old.prepare(`SELECT sql FROM sqlite_schema
    WHERE tbl_name = 'chat_attachments' AND type IN ('index', 'trigger') AND sql IS NOT NULL`).all();
  const table = old.prepare("SELECT sql FROM sqlite_schema WHERE name = 'chat_attachments'").get().sql;
  old.exec(`${table.replace(/^CREATE TABLE "?chat_attachments"?(?=[\s(])/, 'CREATE TABLE chat_attachments_old').replace(",'application/pdf'", '')};
    DROP TABLE chat_attachments; ALTER TABLE chat_attachments_old RENAME TO chat_attachments;
    ${dependents.map(row => row.sql).join(';\n')}; PRAGMA user_version = 188;`);
  old.close();
  const before = new DatabaseSync(file);
  before.exec(`INSERT INTO contacts(id, workspace_id, name, email, created_at) VALUES (7, 1, 'Tyler', 'tyler@example.test', '2026-12-19');
    INSERT INTO conversations(id, workspace_id, contact_id, subject, updated_at) VALUES (40, 1, 7, 'Files', '2026-12-19');
    INSERT INTO messages(id, conversation_id, sender, body, created_at) VALUES (90, 40, 'customer', '', '2026-12-19');
    INSERT INTO chat_attachments(id, workspace_id, conversation_id, message_id, filename, mime, content, content_key, content_size)
    VALUES (12, 1, 40, 90, 'moved.png', 'image/png', x'', 'chat-images/12', 68),
           (15, 1, 40, 90, 'kept.png', 'image/png', x'89504e47', NULL, NULL);`);
  assert.throws(() => insert(before).run('letter.pdf', 'application/pdf'), /CHECK constraint failed/);
  before.close();

  const db = new DatabaseSync(file);
  t.after(() => db.close());
  migrate(db, { username: 'owner' }, false);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
  assert.deepEqual(db.prepare('SELECT id, filename, content_key AS key FROM chat_attachments ORDER BY id').all().map(row => ({ ...row })),
    [{ id: 12, filename: 'moved.png', key: 'chat-images/12' }, { id: 15, filename: 'kept.png', key: null }]);
  assert.equal(db.prepare('SELECT count(*) AS queued FROM stored_file_deletions').get().queued, 0, 'no moved file is queued for deletion');
  assert.equal(Number(insert(db).run('letter.pdf', 'application/pdf').lastInsertRowid), 16, 'ids go on from where they were');
  assert.throws(() => insert(db).run('page.html', 'text/html'), /CHECK constraint failed/);
  assert.deepEqual(db.prepare(`SELECT name FROM sqlite_schema WHERE tbl_name = 'chat_attachments' AND type IN ('index', 'trigger')
    ORDER BY name`).all().map(row => row.name), ['chat_attachments_file_deleted', 'chat_attachments_file_replaced',
    'chat_attachments_file_rewritten', 'chat_attachments_thread', 'chat_attachments_unstored']);
  db.exec('DELETE FROM chat_attachments WHERE id = 12');
  assert.deepEqual(db.prepare('SELECT key FROM stored_file_deletions').all().map(row => row.key), ['chat-images/12']);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  // Opening it again changes nothing.
  migrate(db, { username: 'owner' }, false);
  assert.equal(db.prepare('SELECT count(*) AS files FROM chat_attachments').get().files, 2);
});

test('MSG-017 the Inbox and the Messenger serve a PDF only as a sandboxed download', { timeout: 15000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'chat-pdf-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: join(dir, 'support.sqlite'), SUPPORT_USER: 'test',
      SUPPORT_PASSWORD: 'test-password', SUPPORT_ORIGIN: '', WIDGET_ALLOWED_ORIGINS: '', SUPPORT_SERVICE_NAME: '', SUPPORT_WORKSPACE_NAME: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', data => { output += data; });
    child.stdout.on('data', data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data.toString());
      if (url) resolve(url[0]);
    });
    child.once('exit', () => reject(new Error(output)));
  });
  const started = await fetch(base + '/api/widget/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ name: 'Tyler', email: 'tyler@example.test', message: '', uploads: [letter, first] }) });
  const chat = await started.json();
  assert.equal(started.status, 201, JSON.stringify(chat));
  const [document, image] = chat.thread.messages[0].uploads;
  assert.deepEqual([document.mime, image.mime], ['application/pdf', 'image/png']);
  const agent = { Authorization: 'Basic ' + Buffer.from('test:test-password').toString('base64') };
  for (const [path, headers] of [[`/api/workspaces/1/inbox/${chat.thread.id}/chat-attachments/`, agent],
    [`/api/widget/chat-attachments/`, { Authorization: 'Bearer ' + chat.token }]]) {
    const query = path.startsWith('/api/widget') ? `?id=${chat.thread.id}` : '';
    const response = await fetch(base + path + document.id + query, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('content-disposition'), "attachment; filename=document.pdf; filename*=UTF-8''Cease%20and%20Desist.pdf");
    assert.equal(response.headers.get('content-security-policy'), 'sandbox');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(pdfBytes));
    const picture = await fetch(base + path + image.id + query, { headers });
    assert.equal(picture.headers.get('content-type'), 'image/png');
    assert.equal(picture.status, 200);
    assert.equal(picture.headers.get('content-disposition'), "inline; filename=image; filename*=UTF-8''question.png");
    assert.equal(picture.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(picture.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.notEqual(picture.headers.get('content-security-policy'), 'sandbox');
    assert.equal(Buffer.from(await picture.arrayBuffer()).toString('base64'), png);
    const sep = query ? '&' : '?';
    const pictureDownload = await fetch(base + path + image.id + query + sep + 'download=1', { headers });
    assert.equal(pictureDownload.status, 200);
    assert.equal(pictureDownload.headers.get('content-type'), 'image/png');
    assert.equal(pictureDownload.headers.get('content-disposition'), "attachment; filename=image; filename*=UTF-8''question.png");
    assert.equal(pictureDownload.headers.get('cache-control'), 'private, no-store');
  }
  const tooMany = await fetch(base + '/api/widget/start', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ name: 'Tyler', email: 'tyler@example.test', message: '', uploads: [letter, letter, first] }) });
  assert.equal(tooMany.status, 400);
});

test('the email image library takes images only, not the PDFs the Messenger accepts', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Owner' }, false);
  await assert.rejects(() => store.outboundEmailAssets.save(1, letter), { status: 400, message: /image for the email/ });
  assert.equal((await store.outboundEmailAssets.save(1, first)).filename, 'question.png');
});
