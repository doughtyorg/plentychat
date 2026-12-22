import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import nodemailer from 'nodemailer';
import { supportMailOptions } from '../email.mjs';
import { parseInbound } from '../email-inbox.mjs';
import { readReplyAttachments } from '../reply-attachments.mjs';
import { openStore } from '../store.mjs';

const mailbox = 'support@example.test';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=';
const gif = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const pdf = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n').toString('base64');
const csv = Buffer.from('order,status\n1001,shipped\n').toString('base64');
const screenshot = { filename: 'pasted-image.png', data: png };
const invoice = { filename: 'invoice.pdf', data: pdf };

const storeForTest = () => openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo', from: mailbox });
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
async function emailThread(store) {
  const source = Buffer.from(['From: Morgan <morgan@example.test>', 'To: ' + mailbox, 'Subject: Invoice copy',
    'Message-ID: <invoice-request@example.test>', '', 'Can you send my invoice?'].join('\r\n'));
  return store.emailInbox.ingest(1, mailbox, await parseInbound(source, mailbox));
}
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const chatThread = store => store.startChat(1, { name: 'Riley', email: 'riley@example.test', message: 'The checkout button is grey' });

test('validates reply attachments by channel, extension and file bytes', () => {
  assert.deepEqual(readReplyAttachments(undefined, 'sms'), []);
  assert.deepEqual(readReplyAttachments([], 'sms'), []);
  const [image] = readReplyAttachments([screenshot], 'chat');
  assert.equal(image.mime, 'image/png');
  assert.equal(image.content.toString('base64'), png);
  // A GIF saved with a .png name is still a valid image; its real type is kept.
  assert.equal(readReplyAttachments([{ filename: 'photo.png', data: gif }], 'chat')[0].mime, 'image/gif');
  assert.equal(readReplyAttachments([invoice], 'chat')[0].mime, 'application/pdf');
  assert.throws(() => readReplyAttachments([{ filename: 'orders.csv', data: csv }], 'chat'), { status: 400, message: /Messenger replies can include PDFs/ });
  assert.throws(() => readReplyAttachments([screenshot], 'sms'), { status: 400 });
  assert.deepEqual(readReplyAttachments([invoice, { filename: 'orders.csv', data: csv }], 'email').map(file => file.mime),
    ['application/pdf', 'text/csv']);
  assert.throws(() => readReplyAttachments([{ filename: 'invoice.pdf', data: png }], 'email'), { status: 400, message: /valid \.pdf/ });
  assert.throws(() => readReplyAttachments([{ filename: 'setup.exe', data: pdf }], 'email'), { status: 400 });
  assert.throws(() => readReplyAttachments([{ filename: 'notes.txt', data: Buffer.from('a\0b').toString('base64') }], 'email'), { status: 400 });
  assert.throws(() => readReplyAttachments([{ filename: 'invoice.pdf', data: 'not base64!' }], 'email'), { status: 400 });
  assert.throws(() => readReplyAttachments(Array(11).fill(invoice), 'email'), { status: 400 });
  const large = { filename: 'large.txt', data: Buffer.alloc(6 * 1024 * 1024, 'a').toString('base64') };
  assert.throws(() => readReplyAttachments([large, large], 'email'), { status: 413 });
  assert.equal(readReplyAttachments([{ filename: 'a/b"c.png', data: png }], 'chat')[0].filename, 'a_b_c.png');
});

test('sends pasted images in a Messenger reply that the customer can open whatever the visitor upload policy', async () => {
  const store = await storeForTest();
  const started = await chatThread(store);
  const id = started.conversation.id;
  // Visitors may only upload GIFs here; the policy doesn't apply to images a teammate sends.
  await store.chatAttachmentPolicy.save(await store.accounts.workspaceFor(1, 1), 1, { segment: '', allowed: ['image/gif'], revision: 0 });
  const thread = await store.addReply(1, id, 1, 'agent', '', 'chat-image-1', [], undefined, undefined, [screenshot]);
  const sent = thread.messages.at(-1);
  assert.equal(sent.sender, 'agent');
  assert.equal(sent.body, '');
  assert.deepEqual(sent.uploads.map(({ filename, mime, safety }) => ({ filename, mime, safety })),
    [{ filename: 'pasted-image.png', mime: 'image/png', safety: 'permitted' }]);
  const visible = (await (await store.widgetSession(1, started.token, id)).thread).messages.at(-1);
  assert.equal(visible.uploads[0].safety, 'permitted');
  const file = await store.widgetChatAttachment(1, started.token, id, visible.uploads[0].id);
  assert.equal(Buffer.from(file.content).toString('base64'), png);
  assert.equal(file.outgoing, undefined);
  assert.equal(Buffer.from((await store.chatAttachments.read(1, id, sent.uploads[0].id)).content).toString('base64'), png);
  // A PDF goes to the customer as a download, whatever the visitor upload policy.
  const withPdf = await store.addReply(1, id, 1, 'agent', 'Here is the invoice', 'chat-pdf', [], undefined, undefined, [invoice]);
  const pdfUpload = withPdf.messages.at(-1).uploads[0];
  assert.deepEqual([pdfUpload.filename, pdfUpload.mime, pdfUpload.safety], ['invoice.pdf', 'application/pdf', 'permitted']);
  const pdfFile = await store.widgetChatAttachment(1, started.token, id, pdfUpload.id);
  assert.equal(Buffer.from(pdfFile.content).toString('base64'), pdf);
  await assert.rejects(() => store.addReply(1, id, 1, 'agent', 'Here are the orders', 'chat-csv', [], undefined, undefined,
    [{ filename: 'orders.csv', data: csv }]), { status: 400 });
  await assert.rejects(() => store.addReply(1, id, 1, 'note', 'See screenshot', undefined, [], undefined, undefined, [screenshot]),
    { status: 400 });
  assert.equal((await store.conversation(1, id, 1)).messages.length, 3);
});

test('emails attachments with a reply and keeps them downloadable in the Inbox', async () => {
  const store = await storeForTest();
  const id = await emailThread(store);
  await store.attachmentSafety.save(1, 1, { allowed: ['text/plain'], revision: 0 });
  const thread = await store.addReply(1, id, 1, 'agent', 'Your invoice is attached.', 'email-files-1', [], undefined, undefined,
    [invoice, screenshot]);
  const sent = thread.messages.at(-1);
  assert.equal(sent.emailState, 'queued');
  assert.deepEqual(sent.attachments.map(({ name, safety }) => [name, safety]),
    [['invoice.pdf', 'permitted'], ['pasted-image.png', 'permitted']]);
  assert.equal(Buffer.from((await store.emailInbox.attachment(1, id, sent.attachments[0].id)).content).toString('base64'), pdf);
  // A retried request doesn't queue a second email or store the files twice.
  await store.addReply(1, id, 1, 'agent', 'Your invoice is attached.', 'email-files-1', [], undefined, undefined, [invoice, screenshot]);
  assert.equal((await store.conversation(1, id, 1)).messages.length, 2);

  const job = await store.emailInbox.claimReply(Date.now());
  assert.deepEqual(job.files.map(file => [file.name, file.mime]), [['invoice.pdf', 'application/pdf'], ['pasted-image.png', 'image/png']]);
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const mail = await simpleParser((await composer.sendMail(supportMailOptions(job, { from: job.from || mailbox }))).message);
  assert.deepEqual(mail.attachments.map(file => [file.filename, file.contentType, file.content.toString('base64')]),
    [['invoice.pdf', 'application/pdf', pdf], ['pasted-image.png', 'image/png', png]]);
  assert.match(mail.text, /Your invoice is attached\./);
  await store.emailInbox.finishReply(job, undefined, Date.now(), null);

  const filesOnly = await store.addReply(1, id, 1, 'agent', '', 'email-files-2', [], undefined, undefined, [invoice]);
  assert.equal(filesOnly.messages.at(-1).body, '');
  assert.equal((await store.emailInbox.claimReply(Date.now())).files.length, 1);
});

test('holds images in the undo-send window and hands them back on undo', async () => {
  const store = await storeForTest();
  const id = (await chatThread(store)).conversation.id;
  await store.chatReplyQueue.setDelay(1, 10);
  const input = { body: 'Like this?', articleRefs: [], attachments: [screenshot] };
  const queued = await store.chatReplyQueue.enqueue(1, id, 1, 'undo-image', input);
  assert.equal(queued.state, 'pending');
  assert.deepEqual((await store.chatReplyQueue.available(1, id, 1)).map(({ body, files }) => ({ body, files })), [{ body: 'Like this?', files: 1 }]);
  const draft = await store.chatReplyQueue.undo(1, id, 1, queued.id);
  assert.deepEqual(draft.attachments, [screenshot]);
  assert.equal(draft.body, 'Like this?');
  await assert.rejects(() => store.chatReplyQueue.enqueue(1, id, 1, 'bad-file', { ...input, attachments: [{ filename: 'orders.csv', data: csv }] }),
    { status: 400 });

  const resent = await store.chatReplyQueue.enqueue(1, id, 1, 'undo-image-2', input);
  assert.equal((await store.chatReplyQueue.enqueue(1, id, 1, 'undo-image-2', input)).id, resent.id);
  await store.chatReplyQueue.flush(Date.now() + 11_000);
  const delivered = (await store.conversation(1, id, 1)).messages.at(-1);
  assert.equal(delivered.body, 'Like this?');
  assert.equal(delivered.uploads[0].filename, 'pasted-image.png');
});
