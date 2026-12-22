import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { parseInbound, withoutQuotedHistory } from '../email-inbox.mjs';
import { smtpProviderId } from '../mail-identifiers.mjs';

const mailbox = 'support@example.test';
const storeForTest = () => openStore(':memory:', { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo', from: mailbox });
function mime({ id, to = mailbox, from = 'Morgan <morgan@example.test>', references, body = 'Where is my shipment?', extra = [] }) {
  return Buffer.from(['From: ' + from, 'To: ' + to, 'Subject: Shipment update', 'Message-ID: ' + id,
    ...(references ? ['In-Reply-To: ' + references, 'References: ' + references] : []), ...extra, '', body].join('\r\n'));
}
/** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>} store */
const ingest = async (store, workspace, options) => store.emailInbox.ingest(workspace, mailbox, await parseInbound(mime(options), mailbox));

test('INB-019 starts a one-to-one queued email as a manageable Inbox thread before the recipient replies', async () => {
  const store = await storeForTest();
  const email = { address: 'new-contact@example.test', name: 'Maria', subject: 'Confirming your pickup',
    body: 'Your pickup is ready.', requestId: 'outreach-1' };
  const id = await store.emailInbox.start(1, 1, email, mailbox);
  const thread = await store.conversation(1, id, 1);
  assert.equal(thread.status, 'open');
  assert.equal(thread.channel, 'email');
  assert.equal(thread.emailRecipient, email.address);
  assert.equal(thread.messages[0].emailState, 'queued');
  assert.ok((await store.list(1, 1)).some(row => row.id === id));
  assert.equal(await store.emailInbox.start(1, 1, email, mailbox), id);
  assert.equal((await store.contactProfile(1, thread.contactId)).name, 'Maria');
  await assert.rejects(() => store.emailInbox.start(1, 1, { ...email, body: 'Different email' }, mailbox), { status: 409 });
  await store.changeConversation(1, id, 1, { assignee: 1 });
  assert.equal((await store.conversation(1, id, 1)).assignee, 1);
  const outgoing = await store.emailInbox.claimReply(Date.now());
  assert.equal(outgoing.subject, email.subject);
  assert.equal(outgoing.address, email.address);
  assert.deepEqual(outgoing.references, []);
  await store.emailInbox.finishReply(outgoing, undefined, Date.now(), '<provider@example.test>');
  assert.equal(await ingest(store, 1, { id: '<pickup-answer@example.test>', from: 'Maria <' + email.address + '>',
    references: '<provider@example.test>', body: 'Thanks, I will pick it up today.' }), id);
  assert.equal((await store.conversation(1, id, 1)).messages[1].body, 'Thanks, I will pick it up today.');
});

test('CHN-007 inspects inbound documents, rejects unsupported bytes, and enforces workspace attachment policy', async () => {
  const store = await storeForTest();
  const id = await ingest(store, 1, { id: '<attachment-safety@example.test>', extra: ['Content-Type: multipart/mixed; boundary=check'],
    body: ['--check', 'Content-Type: text/plain', '', 'Attached supporting documents.', '--check', 'Content-Type: text/plain',
      'Content-Disposition: attachment; filename=order-reference.txt', '', 'Order number 42', '--check', 'Content-Type: image/png',
      'Content-Disposition: attachment; filename=invalid-image.png', '', 'This fixture is not PNG image data.', '--check--'].join('\r\n') });
  const [permitted, blocked] = (await store.conversation(1, id, 1)).messages[0].attachments;
  assert.deepEqual([permitted.name, permitted.safety, blocked.name, blocked.safety],
    ['order-reference.txt', 'permitted', 'invalid-image.png', 'quarantined']);
  assert.equal(Buffer.from((await store.emailInbox.attachment(1, id, permitted.id)).content).toString(), 'Order number 42');
  assert.equal(await store.emailInbox.attachment(1, id, blocked.id), undefined);
  const alternate = await store.accounts.createWorkspace('Attachment isolation', 1);
  assert.equal(await store.emailInbox.attachment(alternate.id, id, permitted.id), undefined);
  const { revision } = await store.attachmentSafety.read(1);
  const saved = await store.attachmentSafety.save(1, 1, { allowed: ['image/png'], revision });
  assert.deepEqual(saved.allowed, ['image/png']);
  await assert.rejects(() => store.attachmentSafety.save(1, 1, { allowed: [], revision }), { status: 412 });
  assert.equal((await store.conversation(1, id, 1)).messages[0].attachments[0].safety, 'quarantined');
  assert.equal(await store.emailInbox.attachment(1, id, permitted.id), undefined);
  assert.ok((await store.attachmentSafety.read(alternate.id)).allowed.includes('text/plain'));
});

test('CHN-007 keeps a PDF whose bytes are a PDF and quarantines one that is not', async () => {
  const store = await storeForTest();
  const letter = Buffer.from('%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
  const part = (name, type, bytes) => ['--letters', `Content-Type: ${type}`, 'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${name}"`, '', bytes.toString('base64')];
  const id = await ingest(store, 1, { id: '<cease-and-desist@example.test>', extra: ['Content-Type: multipart/mixed; boundary=letters'],
    body: ['--letters', 'Content-Type: text/plain', '', 'The letters they sent me.', ...part('Cease and Desist.pdf', 'application/pdf', letter),
      ...part('scan.pdf', 'application/octet-stream', letter), ...part('fake.pdf', 'application/pdf', Buffer.from('<html>not a pdf</html>')),
      ...part('letter.hta', 'application/pdf', letter), '--letters--'].join('\r\n') });
  const files = (await store.conversation(1, id, 1)).messages[0].attachments;
  assert.deepEqual(files.map(file => [file.name, file.safety]), [['Cease and Desist.pdf', 'permitted'], ['scan.pdf', 'permitted'],
    ['fake.pdf', 'quarantined'], ['letter.hta', 'quarantined']]);
  assert.ok(Buffer.from((await store.emailInbox.attachment(1, id, files[0].id)).content).equals(letter));
  assert.equal(await store.emailInbox.attachment(1, id, files[2].id), undefined);
  // A workspace that saved its own list before PDFs were offered keeps quarantining them.
  const { revision } = await store.attachmentSafety.read(1);
  await store.attachmentSafety.save(1, 1, { allowed: ['text/plain', 'image/png'], revision });
  assert.equal(await store.emailInbox.attachment(1, id, files[0].id), undefined);
});

test('CHN-007 permits phone photos and screenshots that carry data after the image', async () => {
  const store = await storeForTest();
  const photo = Buffer.from('/9j/4AAQSkZJRgABAQAASABIAAD/wAALCAACAAIBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9sAQwAbGxsbGxsvGxsvQi8vL0JZQkJCQllwWVlZWVlwiHBwcHBwcIiIiIiIiIiIo6Ojo6Ojvr6+vr7V1dXV1dXV1dXV/90ABAAB/9oACAEBAAA/AOlr/9k=', 'base64');
  // Samsung Galaxy phones end every photo and screenshot with a "SEFT" trailer after the JPEG end marker.
  const screenshot = Buffer.concat([photo, Buffer.from('\0\0\x01\x0a\x0e\0\0\0Image_UTC_Data1765889597123', 'latin1'),
    Buffer.from('SEFH'), Buffer.alloc(16), Buffer.from([40, 0, 0, 0]), Buffer.from('SEFT')]);
  const part = (name, bytes) => ['--galaxy', 'Content-Type: image/jpeg', 'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename=${name}`, '', bytes.toString('base64')];
  const id = await ingest(store, 1, { id: '<galaxy-screenshots@example.test>', extra: ['Content-Type: multipart/mixed; boundary=galaxy'],
    body: ['--galaxy', 'Content-Type: text/plain', '', 'Sent from my Galaxy', ...part('Screenshot_20261216_125317_Email.jpg', screenshot),
      ...part('photo.jfif', photo), ...part('cut-off.jpg', photo.subarray(0, -2)), '--galaxy--'].join('\r\n') });
  const files = (await store.conversation(1, id, 1)).messages[0].attachments;
  assert.deepEqual(files.map(file => [file.name, file.safety]), [['Screenshot_20261216_125317_Email.jpg', 'permitted'],
    ['photo.jfif', 'permitted'], ['cut-off.jpg', 'quarantined']]);
  assert.ok(Buffer.from((await store.emailInbox.attachment(1, id, files[0].id)).content).equals(screenshot));
  assert.ok(Buffer.from((await store.emailInbox.attachment(1, id, files[1].id)).content).equals(photo));
  assert.equal(await store.emailInbox.attachment(1, id, files[2].id), undefined);
});

test('an email keeps 20 files and names the rest; from a connected mailbox, it says the mailbox still has them', async () => {
  const store = await storeForTest();
  const parts = Array.from({ length: 23 }, (_, index) => ['--many', 'Content-Type: text/plain',
    `Content-Disposition: attachment; filename=part-${index + 1}.txt`, '', 'x'.repeat(2048)].join('\r\n'));
  const id = await ingest(store, 1, { id: '<many-files@example.test>', extra: ['Content-Type: multipart/mixed; boundary=many'],
    body: ['--many', 'Content-Type: text/plain', '', 'Scans attached.', ...parts, '--many--'].join('\r\n') });
  const [message] = (await store.conversation(1, id, 1)).messages;
  assert.equal(message.attachments.length, 20);
  assert.equal(message.attachments.at(-1).name, 'part-20.txt');
  assert.equal(message.body, 'Scans attached.\n\nNot kept because PlentyChat keeps 20 files from one email: part-21.txt (2 KB), ' +
    'part-22.txt (2 KB), part-23.txt (2 KB). They are still in the connected mailbox.');
});

test('INB-017 email reply quotes the selected earlier email and threads on its Message-ID', async () => {
  const store = await storeForTest();
  const id = await ingest(store, 1, { id: '<one@example.test>', body: 'Does my order ship Tuesday?' });
  assert.equal(await ingest(store, 1, { id: '<two@example.test>', references: '<one@example.test>', body: 'Do you sell mug gift sets?' }), id);
  const { messages } = await store.conversation(1, id, 1);
  const thread = await store.addReply(1, id, 1, 'agent', 'Your order ships Tuesday.', 'targeted-reply', [], messages[0].id);
  assert.deepEqual(thread.messages.at(-1).quote, { id: messages[0].id, name: 'Morgan', text: 'Does my order ship Tuesday?' });
  const job = await store.emailInbox.claimReply(Date.now());
  assert.equal(job.references.at(-1), '<one@example.test>');
  assert.ok(!job.references.includes('<two@example.test>'));
  assert.ok(job.body.startsWith('Your order ships Tuesday.\n\n> Does my order ship Tuesday?\n\n---------- Conversation history ----------\n\n'));
  assert.match(job.html, /Morgan wrote:/);
  assert.equal(job.address, 'morgan@example.test');
});

test('inbound email deduplicates, threads by sender and references, and keeps chat private', async () => {
  const store = await storeForTest();
  const chat = await store.startChat(1, { name: 'Morgan', email: 'morgan@example.test', message: 'Separate widget message' });
  const id = await ingest(store, 1, { id: '<first@example.test>', extra: ['Content-Type: multipart/mixed; boundary=example'],
    body: ['--example', 'Content-Type: text/html; charset=utf-8', '', '<p>Did my sample ship?</p>', '--example',
      'Content-Type: text/plain', 'Content-Disposition: attachment; filename=order.txt', '', 'DS-1048', '--example--'].join('\r\n') });
  const thread = await store.conversation(1, id, 1);
  assert.equal(thread.channel, 'email');
  // The chat's visitor only typed this address, so mail from its owner goes on a contact of their own.
  assert.notEqual(thread.contactId, chat.conversation.contactId);
  assert.equal(thread.emailRecipient, 'morgan@example.test');
  assert.equal(thread.messages[0].body, 'Did my sample ship?');
  const file = thread.messages[0].attachments[0];
  assert.equal(file.name, 'order.txt');
  assert.equal(Buffer.from((await store.emailInbox.attachment(1, id, file.id)).content).toString(), 'DS-1048');

  assert.equal(await ingest(store, 1, { id: '<first@example.test>' }), null);
  assert.notEqual(await ingest(store, 1, { id: '<second@example.test>' }), id);
  assert.notEqual(await ingest(store, 1, { id: '<third@example.test>', references: '<first@example.test>', from: 'other@example.test' }), id);
  assert.equal(await ingest(store, 1, { id: '<away@example.test>', extra: ['Auto-Submitted: auto-replied'] }), null);
  const other = await store.accounts.createWorkspace('Different workspace', 1);
  assert.notEqual(await ingest(store, other.id, { id: '<outside@example.test>', references: '<first@example.test>' }), id);
  assert.equal(await store.emailInbox.attachment(other.id, id, file.id), undefined);
  await store.changeConversation(1, id, 1, { status: 'resolved' });
  assert.equal(await ingest(store, 1, { id: '<fourth@example.test>', references: '<first@example.test>' }), id);
  const queued = await store.addReply(1, id, 1, 'agent', 'Your order ships tomorrow.', 'email-reply-one');
  assert.equal(queued.status, 'open');
  assert.equal(queued.messages.at(-1).emailState, 'queued');
  assert.equal((await store.addReply(1, id, 1, 'agent', 'Your order ships tomorrow.', 'email-reply-one')).messages.length, 3);
  const job = await store.emailInbox.claimReply(Date.now());
  assert.deepEqual(job.references, ['<first@example.test>', '<fourth@example.test>']);
  assert.equal(job.subject, 'Re: Shipment update');
  assert.equal(job.address, 'morgan@example.test');
  assert.equal(job.replyTo, mailbox);
  await store.emailInbox.finishReply(job, null, Date.now(), '<agent-provider@email.amazonses.com>');
  assert.equal(await ingest(store, 1, { id: '<customer-again@example.test>', references: '<agent-provider@email.amazonses.com>' }), id);
  assert.deepEqual((await (await store.widgetSession(1, chat.token)).thread).messages.map(m => m.body), ['Separate widget message']);
  assert.equal((await store.contactSearch.search(await store.accounts.workspaceFor(1, 1), 1, { query: 'morgan@example.test' })).total, 2);
});

test('outbound email replies restore the original context without filling the Inbox with bulk sends', async () => {
  const store = await storeForTest();
  const workspace = await store.accounts.workspaceFor(1, 1);
  await store.contacts.createContact(1, { name: 'Morgan', email: 'morgan@example.test' });
  const segment = await store.contactSearch.save(workspace, 1, undefined, { name: 'Morgan', filter: { match: 'all',
    rules: [{ field: 'contact:email', operator: 'is', value: 'morgan@example.test' }] } });
  const { message } = await store.outbound.save(workspace, 1, undefined, { channel: 'email', segmentId: segment.id,
    name: 'Sample announcement', subject: 'Your sample is arriving', body: 'Your tracking number is 123.' });
  await store.outbound.send(workspace, 1, message.id, { revision: message.revision, eligible: 1 });
  const time = Date.now();
  const outgoing = await store.outbound.claimEmail(time);
  const alias = smtpProviderId('email-smtp.us-west-2.amazonaws.com', '250 Ok 01020191-b2c3-4039-8a85-000000');
  assert.equal(alias, '<01020191-b2c3-4039-8a85-000000@email.amazonses.com>');
  await store.outbound.finishEmail(outgoing, null, time, alias);
  assert.deepEqual(await store.list(1, 1), []);
  const id = await ingest(store, 1, { id: '<customer-reply@example.test>', references: alias });
  assert.equal(await ingest(store, 1, { id: '<customer-follow-up@example.test>', references: outgoing.wireId }), id);
  const thread = await store.conversation(1, id, 1);
  assert.equal(thread.subject, 'Your sample is arriving');
  assert.equal(thread.messages[0].outboundName, 'Sample announcement');
  assert.equal(thread.messages[0].body, 'Your tracking number is 123.');
  assert.equal(thread.messages.length, 3);
});

test('email image attachments expose safe MIME and serve inline while text and download requests attach', { timeout: 15000 }, async t => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=';
  const store = await storeForTest();
  const storeId = await ingest(store, 1, {
    id: '<email-screenshot-store@example.test>',
    extra: ['Content-Type: multipart/mixed; boundary=imgmeta'],
    body: [
      '--imgmeta', 'Content-Type: text/plain', '', 'Attached my screenshot and log.',
      '--imgmeta', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename=billing.png', '', png,
      '--imgmeta', 'Content-Type: text/plain',
      'Content-Disposition: attachment; filename=notes.txt', '', 'Receipt 100',
      '--imgmeta--',
    ].join('\r\n'),
  });
  const [metaImg, metaTxt] = (await store.conversation(1, storeId, 1)).messages[0].attachments;
  assert.equal(metaImg.mime, 'image/png');
  assert.equal(metaImg.safety, 'permitted');
  assert.equal(metaTxt.mime, 'text/plain');
  assert.equal(metaTxt.safety, 'permitted');

  const dir = await mkdtemp(join(tmpdir(), 'plentychat-email-image-'));
  let seeded;
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    seeded?.stopReads();
    await rm(dir, { recursive: true, force: true });
  });
  const dbPath = join(dir, 'support.sqlite');
  seeded = await openStore(dbPath, { username: 'test', name: 'Test Agent' }, false, { emailMode: 'demo', from: mailbox });
  const id = await ingest(seeded, 1, {
    id: '<email-screenshot-http@example.test>',
    extra: ['Content-Type: multipart/mixed; boundary=imgcheck'],
    body: [
      '--imgcheck', 'Content-Type: text/plain', '', 'Attached my screenshot and log.',
      '--imgcheck', 'Content-Type: image/png', 'Content-Transfer-Encoding: base64',
      'Content-Disposition: attachment; filename=billing.png', '', png,
      '--imgcheck', 'Content-Type: text/plain',
      'Content-Disposition: attachment; filename=notes.txt', '', 'Receipt 100',
      '--imgcheck--',
    ].join('\r\n'),
  });
  const [imageFile, textFile] = (await seeded.conversation(1, id, 1)).messages[0].attachments;
  seeded.stopReads();

  child = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: dbPath, SUPPORT_USER: 'test', SUPPORT_PASSWORD: 'test-password', SUPPORT_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = await new Promise((resolve, reject) => {
    let output = '';
    child.stderr.on('data', data => { output += data; });
    child.stdout.on('data', data => {
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data.toString());
      if (match) resolve(match[0]);
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error(output)));
  });

  const headers = { Authorization: 'Basic ' + Buffer.from('test:test-password').toString('base64') };
  const inlineImg = await fetch(`${base}/api/workspaces/1/inbox/${id}/attachments/${imageFile.id}`, { headers });
  assert.equal(inlineImg.status, 200);
  assert.equal(inlineImg.headers.get('content-type'), 'image/png');
  assert.match(inlineImg.headers.get('content-disposition'), /^inline;.*billing\.png$/);
  assert.equal(inlineImg.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(Buffer.from(await inlineImg.arrayBuffer()).toString('base64'), png);

  const downloadImg = await fetch(`${base}/api/workspaces/1/inbox/${id}/attachments/${imageFile.id}?download=1`, { headers });
  assert.equal(downloadImg.status, 200);
  assert.equal(downloadImg.headers.get('content-type'), 'application/octet-stream');
  assert.match(downloadImg.headers.get('content-disposition'), /^attachment;.*billing\.png$/);
  assert.equal(downloadImg.headers.get('content-security-policy'), 'sandbox');

  const textDownload = await fetch(`${base}/api/workspaces/1/inbox/${id}/attachments/${textFile.id}`, { headers });
  assert.equal(textDownload.status, 200);
  assert.equal(textDownload.headers.get('content-type'), 'application/octet-stream');
  assert.match(textDownload.headers.get('content-disposition'), /^attachment;.*notes\.txt$/);
  assert.equal(textDownload.headers.get('content-security-policy'), 'sandbox');
});

test('trimming quoted text stays quick for text written to be slow', () => {
  const quote = '\nOn Mon, Eve wrote:\n> hi';
  for (const text of [
    'hello' + '\n      '.repeat(200_000) + '\nx' + quote, 'a\n'.repeat(300_000), 'x\n' + 'On a wrote:\n'.repeat(100_000) + '> x',
    'x\nam ' + 'schrieb '.repeat(100_000) + '\n> x', 'x\n--' + ' '.repeat(300_000) + 'x', 'x\nfrom:' + ' '.repeat(300_000),
    'x' + ('\n' + '_'.repeat(30) + ' ').repeat(20_000) + 'x' + quote,
  ]) {
    const started = performance.now();
    withoutQuotedHistory(text);
    assert.ok(performance.now() - started < 2_000, text.slice(0, 20));
  }
  assert.equal(withoutQuotedHistory('Thanks\n\n_____\n' + quote), 'Thanks');
  assert.equal(withoutQuotedHistory('Thanks' + quote + '\nand more'), 'Thanks' + quote + '\nand more');
});

test('someone who only typed an address in the Messenger cannot reach what is filed under it', async () => {
  const store = await storeForTest();
  const chat = await store.startChat(1, { name: 'Eve', email: 'morgan@example.test', message: 'First chat' });
  const { contactId } = chat.conversation;
  const emailed = await ingest(store, 1, { id: '<private@example.test>', body: 'My card was declined for order 4417.' });
  const owner = (await store.conversation(1, emailed, 1)).contactId;
  assert.notEqual(owner, contactId);
  assert.equal((await store.conversation(1, await ingest(store, 1, { id: '<later@example.test>' }), 1)).contactId, owner);
  const started = await store.emailInbox.start(1, 1, { address: 'morgan@example.test', name: 'Morgan', subject: 'About your order',
    body: 'We fixed it.', requestId: 'separate-1' }, mailbox);
  assert.equal((await store.conversation(1, started, 1)).contactId, owner);

  // A ticket made from an email shows to a signed-in customer, not to a visitor who isn't.
  const { id: typeId } = await store.tickets.saveType(1, { name: 'Refund', category: 'customer' });
  await store.tickets.create(1, 1, { typeId, title: 'Declined card', conversationId: emailed });
  const titles = async guest => (await store.tickets.messengerSpace(1, owner, guest)).tickets.map(({ title }) => title);
  assert.deepEqual([await titles(false), await titles(true)], [['Declined card'], []]);

  // Emails can still share a contact with a visitor's chats, from before that was so or after a teammate merges them.
  const mixed = async guest => store.aiContext.buildContextBrief(1, { contactId: owner, conversationId: null, guest });
  assert.match(await mixed(false), /Shipment update/);
  assert.doesNotMatch(await mixed(true), /Shipment update|4417/);
  const ask = async (name, guest) => JSON.stringify(await store.aiActions.executeTool(1, { name, arguments: {}, contactId: owner,
    conversationId: null, allowDisabled: true, turn: { workspaceId: 1, contactId: owner, conversationId: null, guest, privateTools: new Set(), results: [], userId: async () => null } }));
  assert.match(await ask('lookup_previous_conversations', false), /4417|Shipment update/);
  assert.doesNotMatch(await ask('lookup_previous_conversations', true), /4417|Shipment update/);
  assert.match(await ask('lookup_orders', true), /signed in/);
  assert.match(await ask('lookup_contact', true), /"signedIn":false/);
});

test('a visitor’s own token stops working once their contact becomes a signed-in customer', async () => {
  const store = await storeForTest();
  const chat = await store.startChat(1, { name: 'Eve', email: 'morgan@example.test', message: 'Hello' });
  const { contactId } = chat.conversation;
  assert.equal((await store.widgetHistory(1, chat.token)).threads.length, 1);
  // Importing the address's owner makes a contact of their own.
  assert.deepEqual(await store.contacts.matchingEmail(1, 'morgan@example.test'), []);
  const own = await store.contacts.createContact(1, { name: 'Morgan', email: 'morgan@example.test', externalId: 'user-7' });
  const lead = await store.contacts.createContact(1, { name: 'Morgan', email: 'morgan@example.test' });
  assert.notEqual(own, lead);
  assert.deepEqual(await store.contacts.matchingEmail(1, 'morgan@example.test'), [own]);
  // A User ID put on the visitor's contact, as an earlier import could, ends the visitor's way in.
  await store.contacts.saveProfile(1, contactId, { name: 'Eve', email: 'morgan@example.test', externalId: 'user-8' }, {}, []);
  assert.deepEqual((await store.widgetHistory(1, chat.token)).threads, []);
  assert.equal((await store.widgetTickets(1, chat.token)).identified, false);
});

test('an HTML email made of badly nested tags is read quickly', async () => {
  const body = '<b>'.repeat(45_000) + '</i>'.repeat(45_000);
  const started = performance.now();
  await parseInbound(mime({ id: '<nested@example.test>', extra: ['Content-Type: text/html'], body: '<p>Hello</p>' + body }), mailbox);
  assert.ok(performance.now() - started < 2_500);
});

test('a supplier’s answer to a customer shows who it was sent to and links the customer’s conversation', async () => {
  const store = await storeForTest();
  const customer = await ingest(store, 1, { id: '<question@example.test>', to: 'coffee@supplier.test', from: 'Keith <keith@example.test>',
    extra: ['Cc: Support <' + mailbox + '>'], body: 'Which address may I use?' });
  const supplier = await ingest(store, 1, { id: '<answer@supplier.test>', from: 'Coffee Supplier <coffee@supplier.test>',
    to: 'Keith Thomas <Keith@example.test>, keith@example.test', references: '<question@example.test>',
    extra: ['Cc: ' + mailbox + ', Team: "Lee, Pat" <pat@supplier.test>;'], body: 'Good morning Keith, here it is.' });
  assert.notEqual(supplier, customer, 'a reply to the supplier must not reach the customer');
  const thread = await store.conversation(1, supplier, 1);
  assert.deepEqual(thread.messages[0].recipients, { to: [{ name: 'Keith Thomas', address: 'Keith@example.test' }],
    cc: [{ name: '', address: mailbox }, { name: 'Lee, Pat', address: 'pat@supplier.test' }] });
  assert.equal(thread.emailRecipient, 'coffee@supplier.test');
  assert.deepEqual(thread.relatedEmails.map(entry => ({ ...entry })), [{ id: customer, subject: 'Shipment update', status: 'open', name: 'Keith', address: 'keith@example.test' }]);
  assert.deepEqual((await store.conversation(1, customer, 1)).relatedEmails.map(({ id }) => id), [supplier]);

  // The same people again add no second link, and another workspace's email with that id is not related.
  assert.equal(await ingest(store, 1, { id: '<more@supplier.test>', from: 'coffee@supplier.test', references: '<answer@supplier.test> <question@example.test>' }), supplier);
  assert.equal((await store.conversation(1, supplier, 1)).relatedEmails.length, 1);
  const other = await store.accounts.createWorkspace('Elsewhere', 1);
  const elsewhere = await ingest(store, other.id, { id: '<else@example.test>', from: 'else@example.test', references: '<question@example.test>' });
  assert.equal((await store.conversation(other.id, elsewhere, 1)).relatedEmails, undefined);

  // Cc can appear twice, and an id that can't be stored is dropped instead of stopping the email.
  const odd = await ingest(store, 1, { id: '<odd@example.test>', from: 'odd@example.test',
    references: '=?utf-16le?B?PABhAADYQAB4AC4AdAA+AA==?= <=?utf-8?Q?a=00b?=@x.test> <question@example.test>',
    extra: ['Cc: one@x.test', 'Cc: two@x.test'] });
  const oddThread = await store.conversation(1, odd, 1);
  assert.deepEqual(oddThread.messages[0].recipients.cc.map(({ address }) => address), ['one@x.test', 'two@x.test']);
  assert.ok(oddThread.relatedEmails.some(({ id }) => id === customer));

  // Many senders of one message id don't link to each other without end.
  // Each links to the 20 before it, so the first is linked from the next 20 and not from the last two.
  const senders = [];
  for (let sender = 0; sender < 23; sender++) senders.push(await ingest(store, 1, { id: '<same@x.test>', from: `s${sender}@x.test`, references: '<same@x.test>' }));
  assert.deepEqual((await store.conversation(1, senders[0], 1)).relatedEmails.map(({ id }) => id), senders.slice(16, 21).reverse());

  // Someone tested the chat with the support address: deleting that contact leaves it on the emails it received.
  const tester = await store.contacts.createContact(1, { name: 'Tester', email: mailbox });
  await store.contactLifecycle.erase(1, tester, (await store.contactLifecycle.erasePreview(1, tester)).revision, String(tester));
  // Deleting a contact takes their address out of emails in other people's conversations.
  const contact = (await store.conversation(1, customer, 1)).contactId;
  await store.contactLifecycle.erase(1, contact, (await store.contactLifecycle.erasePreview(1, contact)).revision, String(contact));
  assert.deepEqual((await store.conversation(1, supplier, 1)).messages[0].recipients.to, []);
  assert.equal((await store.conversation(1, supplier, 1)).messages[0].recipients.cc.length, 2);

  // An email with every recipient in Bcc names nobody.
  const hidden = await ingest(store, 1, { id: '<bcc@example.test>', from: 'bo@example.test', to: 'undisclosed-recipients:;' });
  assert.deepEqual((await store.conversation(1, hidden, 1)).messages[0].recipients, { to: [], cc: [] });
});

// The supplier's answer (20) refers to the customer's email (10) and to a reply by its provider's id (30). A reply in
// its own conversation, an outgoing email and another workspace add nothing.
// Two emails refer to ids Postgres can't read, and 21 conversations in a third workspace share one id.
const many = 'WITH RECURSIVE n(value) AS (SELECT 1 UNION ALL SELECT value + 1 FROM n WHERE value < 21) SELECT value FROM n';
const earlierEmails = `
  INSERT INTO conversations VALUES (1, 10), (1, 20), (1, 30), (2, 40);
  INSERT INTO messages VALUES (1, 10), (2, 20), (3, 30), (4, 40), (5, 10), (6, 20), (7, 20);
  INSERT INTO email_items VALUES (1, 1, '<a>', NULL, 'k1', '[]'), (2, 1, '<b>', NULL, 'k2', '["<a>","<p>","<a>"]'),
    (3, 1, '<c>', '<p>', NULL, '["<b>"]'), (4, 2, '<d>', NULL, 'k4', '["<a>"]'), (5, 1, '<e>', NULL, 'k5', '["<a>"]'),
    (6, 1, NULL, NULL, 'k6', '["<\\ud800@x>","<a>"]'), (7, 1, NULL, NULL, 'k7', '["<\\u0000@x>"]');
  INSERT INTO conversations SELECT 3, 100 + value FROM (${many});
  INSERT INTO messages SELECT 100 + value, 100 + value FROM (${many});
  INSERT INTO email_items SELECT 100 + value, 3, '<same>', NULL, 'm' || value, '["<same>"]' FROM (${many});`;

test('the upgrade links the emails already in a workspace', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { migrateRelatedEmails } = await import('../related-emails.mjs');
  const database = new DatabaseSync(':memory:');
  database.exec(`CREATE TABLE conversations(workspace_id INTEGER, id INTEGER, UNIQUE(workspace_id, id));
    CREATE TABLE messages(id INTEGER PRIMARY KEY, conversation_id INTEGER);
    CREATE TABLE email_items(message_id INTEGER, workspace_id INTEGER, wire_id TEXT, provider_id TEXT, ingest_key TEXT, references_json TEXT);` + earlierEmails);
  migrateRelatedEmails(database);
  assert.deepEqual(database.prepare('SELECT workspace_id AS w, conversation_id AS c, related_id AS r FROM related_email_conversations ORDER BY c, r')
    .all().map(row => ({ ...row })), [{ w: 1, c: 20, r: 10 }, { w: 1, c: 20, r: 30 }]);

  const { PGlite } = await import('@electric-sql/pglite');
  const { migrations } = await import('../postgres-migrations.mjs');
  const pglite = await PGlite.create();
  try {
    await pglite.exec(`CREATE FUNCTION json_valid(value text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT value IS JSON $$;
      CREATE TABLE conversations(workspace_id bigint, id bigint, UNIQUE(workspace_id, id));
      CREATE TABLE messages(id bigint PRIMARY KEY, conversation_id bigint);
      CREATE TABLE email_items(message_id bigint, workspace_id bigint, wire_id text COLLATE "C", provider_id text COLLATE "C", ingest_key text, references_json text COLLATE "C");` + earlierEmails);
    for (const sql of migrations[194]) await pglite.exec(sql);
    assert.deepEqual((await pglite.query('SELECT conversation_id::int AS c, related_id::int AS r FROM related_email_conversations ORDER BY c, r')).rows,
      [{ c: 20, r: 10 }, { c: 20, r: 30 }]);
  } finally { await pglite.close(); }
});
