import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail, demoEmailAddress } from '../email.mjs';
import { parseInbound } from '../email-inbox.mjs';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../schema.mjs';
import { openStore } from '../store.mjs';

test('CHN-027 suppresses a read notification and converts only an authenticated recipient’s email reply on the original ID', async () => {
  const delivery = configureEmail({}, true, 'https://support.example.test');
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, delivery);
  const key = await store.events.authenticateMessenger((await store.events.changeKey(1, false, true)).key);
  const email = 'customer@example.test';
  const identity = await store.events.issueMessenger(key, { user_id: 'customer', name: 'Customer', email });
  const unrelated = await store.events.issueMessenger(key, { user_id: 'unrelated', name: 'Other', email: 'other@example.test' });
  const create = async message => (await store.startChat(1, { name: 'Customer', email, message,
    messengerToken: identity.messenger_token, newConversation: true })).conversation.id;
  const first = await create('First issue');
  const second = await create('Second issue');
  const unopenedGuest = (await store.startChat(1, { name: 'Unverified visitor', email: 'unverified@example.test', message: 'Guest issue' })).conversation.id;
  assert.deepEqual(await store.messengerFallback.settings(1), { minutes: 0 });
  await store.messengerFallback.save(1, 1, 5);
  const read = (await store.addReply(1, first, 1, 'agent', 'This reply was read.')).messages.at(-1).id;
  const unread = (await store.addReply(1, second, 1, 'agent', 'A sensitive reply stays in Messenger.')).messages.at(-1).id;
  await store.addReply(1, unopenedGuest, 1, 'agent', 'Do not email the unverified address.');
  assert.equal(await store.emailInbox.claimReply(Date.now()), null);
  await assert.rejects(() => store.widgetSeen(1, unrelated.messenger_token, first, read), { status: 404 });
  await assert.rejects(() => store.widgetSeen(1, identity.messenger_token, first, unread), { status: 404 });
  assert.deepEqual(await store.widgetSeen(1, identity.messenger_token, first, read), { conversation: first, moved: true });

  const due = Date.now() + 301_000;
  const queued = await store.emailInbox.claimReply(due, 'https://support.example.test');
  assert.equal(queued.fallback, 1);
  assert.equal(queued.conversationId, second);
  assert.equal(queued.id, unread);
  assert.equal(await store.emailInbox.claimReply(due), null);
  const sent = await simpleParser((await delivery.deliver(queued)).message);
  assert.equal(sent.to.value[0].address, email);
  assert.match(sent.text, new RegExp('/messenger-email/' + second));
  assert.doesNotMatch(sent.text, /sensitive reply|First issue|msgid\./);
  assert.equal(await store.messengerEmailView(1, await unrelated.contact_id, second), null);
  assert.equal((await store.messengerEmailView(1, await identity.contact_id, second)).id, second);
  await store.emailInbox.finishReply(queued, null, due, null);

  const reply = async (from, id, body) => {
    const source = Buffer.from(['From: ' + from, 'To: ' + demoEmailAddress, 'Subject: Re: Support',
      'Message-ID: <' + id + '@example.test>', 'In-Reply-To: ' + queued.wireId, 'References: ' + queued.wireId, '', body].join('\r\n'));
    return store.emailInbox.ingest(1, demoEmailAddress, await parseInbound(source, demoEmailAddress));
  };
  assert.notEqual(await reply('other@example.test', 'outside', 'An unrelated email.'), second);
  assert.equal((await store.conversation(1, second, 1)).channel, 'chat');
  assert.equal(await reply(email, 'continue', 'I want to continue by email.'), second);
  assert.equal((await store.conversation(1, second, 1)).channel, 'email');
  assert.equal((await store.conversation(1, first, 1)).channel, 'chat');
  assert.equal((await store.conversation(1, second, 1)).messages.at(-1).body, 'I want to continue by email.');
  assert.equal((await (await store.widgetSession(1, identity.messenger_token, second)).thread).movedToEmail, true);
  await assert.rejects(() => store.replyInWidget(1, identity.messenger_token, 'Another Messenger reply', undefined, undefined, second), { status: 409 });
});

test('the Inbox shows which reply a Messenger guest has seen, and only the visitor can move that cursor', async t => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, configureEmail({}, true, 'https://support.example.test'));
  const guest = await store.startChat(1, { name: 'Guest', email: 'guest@example.test', message: 'Is my order late?' });
  const id = guest.conversation.id;
  assert.equal((await (await store.widgetSession(1, guest.token, id)).thread).reportRead, true, 'guests report reads even with email fallback off');
  assert.equal((await store.conversation(1, id, 1)).customerSeen, undefined);
  const first = (await store.addReply(1, id, 1, 'agent', 'It ships today.')).messages.at(-1).id;
  await store.addReply(1, id, 1, 'note', 'Checked the warehouse.');
  const second = (await store.addReply(1, id, 1, 'agent', 'Here is the tracking link.')).messages.at(-1).id;

  const before = Date.now();
  assert.deepEqual(await store.widgetSeen(1, guest.token, id, first), { conversation: id, moved: true });
  const seen = (await store.conversation(1, id, 1)).customerSeen;
  assert.equal(seen.through, first);
  assert.ok(Date.parse(seen.at) >= before && Date.parse(seen.at) <= Date.now());
  assert.deepEqual(await store.widgetSeen(1, guest.token, id, first), { conversation: id, moved: false }, 'the same cursor changes nothing');
  assert.deepEqual(await store.widgetSeen(1, guest.token, id, second), { conversation: id, moved: true });
  assert.deepEqual(await store.widgetSeen(1, guest.token, id, first), { conversation: id, moved: false }, 'an older cursor never moves it back');
  assert.equal((await store.conversation(1, id, 1)).customerSeen.through, second);

  const other = await store.startChat(1, { name: 'Other', email: 'other@example.test', message: 'Different question' });
  await assert.rejects(() => store.widgetSeen(1, other.token, id, second), { status: 404 });
  const note = (await store.conversation(1, id, 1)).messages.find(message => message.sender === 'note').id;
  await assert.rejects(() => store.widgetSeen(1, guest.token, id, note), { status: 404 }, 'an internal note is not a read cursor');
  await assert.rejects(() => store.widgetSeen(1, guest.token, id, other.conversation.messages[0].id), { status: 404 });
});

test('the migration adds a seen time to read cursors saved before it was kept', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db, { username: 'owner' });
  db.exec(`ALTER TABLE messenger_email_reads DROP COLUMN seen_at; PRAGMA user_version = 167;`);
  migrate(db, { username: 'owner' });
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
  const columns = db.prepare('PRAGMA table_info(messenger_email_reads)').all().map(column => column.name);
  assert.ok(columns.includes('seen_at'));
  assert.ok(columns.includes('historical_reply_id'));
  db.close();
});

test('the email fallback waits for the server’s async mailbox reader before it queues a reply', async () => {
  const delivery = configureEmail({}, true, 'https://support.example.test');
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, delivery);
  const key = await store.events.authenticateMessenger((await store.events.changeKey(1, false, true)).key);
  const email = 'customer@example.test';
  const identity = await store.events.issueMessenger(key, { user_id: 'customer', name: 'Customer', email });
  const start = async message => (await store.startChat(1, { name: 'Customer', email, message,
    messengerToken: identity.messenger_token, newConversation: true })).conversation.id;
  await store.messengerFallback.save(1, 1, 5);
  const due = Date.now() + 301_000;

  store.messengerFallback.setMailboxReader(async () => null);
  assert.equal(await store.messengerFallback.mailbox(1), null);
  await store.addReply(1, await start('No mailbox yet'), 1, 'agent', 'Stays in Messenger.');
  assert.equal(await store.emailInbox.claimReply(due), null);

  store.messengerFallback.setMailboxReader(async () => email.toUpperCase());
  await store.addReply(1, await start('Mailbox is the customer'), 1, 'agent', 'Never emailed to the mailbox itself.');
  assert.equal(await store.emailInbox.claimReply(due), null);

  store.messengerFallback.setMailboxReader(async () => 'support@example.test');
  assert.equal(await store.messengerFallback.mailbox(1), 'support@example.test');
  const conversation = await start('Mailbox is ready');
  await store.addReply(1, conversation, 1, 'agent', 'This one goes by email.');
  assert.equal((await store.emailInbox.claimReply(due, 'https://support.example.test')).conversationId, conversation);
});
