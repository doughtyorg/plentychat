import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail, demoEmailAddress } from '../email.mjs';
import { parseInbound, withoutQuotedHistory } from '../email-inbox.mjs';
import { replyEmail } from '../email-reply-design.mjs';
import { openStore } from '../store.mjs';

const mailbox = demoEmailAddress;
const weekdays = [null, ['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00'], null];

function mime({ id, references, subject = 'Shipment update', body, html }) {
  const content = html ? ['Content-Type: text/html; charset=utf-8', '', html] : ['Content-Type: text/plain; charset=utf-8', '', body];
  return Buffer.from(['From: Morgan Lee <morgan@example.test>', 'To: ' + mailbox, 'Subject: ' + subject, 'Message-ID: ' + id,
    ...(references ? ['In-Reply-To: ' + references, 'References: ' + references] : []), ...content].join('\r\n'));
}

test('an email reply carries the conversation history under the new reply, newest first', async () => {
  const delivery = configureEmail({}, true, 'http://localhost');
  const store = await openStore(':memory:', { username: 'alex', name: 'Alex Rivera' }, false, delivery);
  await store.messengerAgentProfiles.save(1, 1, 'Alex');
  await store.officeHours.save(1, 0, { timezone: 'America/Los_Angeles', expectedMinutes: 60, days: weekdays });
  const ingest = async options => store.emailInbox.ingest(1, mailbox, await parseInbound(mime(options), mailbox));

  const id = await ingest({ id: '<first@example.test>', body: 'Where is my shipment?\nOrder 42.' });
  await store.addReply(1, id, 1, 'note', 'Check the warehouse first.', 'note-1');
  await store.addReply(1, id, 1, 'agent', 'It left the warehouse today.', 'reply-1');
  const first = await store.emailInbox.claimReply(Date.now());
  assert.match(first.body, /^It left the warehouse today\.\n\n---------- Conversation history ----------\n\nMorgan Lee · .+ (?:PST|PDT)\nWhere is my shipment\?\nOrder 42\.$/);
  await store.emailInbox.finishReply(first, null, Date.now(), null);

  await store.addReply(1, id, 1, 'agent', 'This one never sends.', 'reply-failed');
  await store.emailInbox.finishReply(await store.emailInbox.claimReply(Date.now()), { responseCode: 550 }, Date.now(), null);
  assert.equal(await ingest({ id: '<second@example.test>', references: first.wireId,
    body: 'Thanks! Can it arrive by Friday?\n\nOn Thu, Dec 3, 2026 at 10:42 AM Acme <support@supportdesk.example>\nwrote:\n\n> It left the warehouse today.\n>\n> ---------- Conversation history ----------\n> Where is my shipment?' }), id);
  await store.addReply(1, id, 1, 'agent', 'Yes, see https://track.example.test/42?ref=a&b=1.', 'reply-2');

  const job = await store.emailInbox.claimReply(Date.now());
  const [reply, history] = job.body.split('\n\n---------- Conversation history ----------\n\n');
  assert.equal(reply, 'Yes, see https://track.example.test/42?ref=a&b=1.');
  const entries = history.split('\n\n');
  assert.deepEqual(entries.map(entry => entry.split(' · ')[0]), ['Morgan Lee', 'Alex', 'Morgan Lee']);
  assert.equal(entries[0].split('\n')[1], 'Thanks! Can it arrive by Friday?');
  assert.doesNotMatch(job.body, /warehouse first|never sends/);

  const sent = await simpleParser((await delivery.deliver(job)).message);
  assert.equal(sent.from.value[0].name, 'Alex from ' + job.workspaceName);
  assert.equal(sent.text.trim(), job.body);
  assert.match(sent.html, /<strong>Alex<\/strong><br><span[^>]*>[^<]+<\/span>/);
  assert.match(sent.html, />Conversation history</);
  assert.ok(sent.html.indexOf('Can it arrive by Friday?') < sent.html.indexOf('It left the warehouse today.'));
  assert.ok(sent.html.indexOf('It left the warehouse today.') < sent.html.indexOf('Where is my shipment?<br>Order 42.'));
  assert.match(sent.html, /<a href="https:\/\/track\.example\.test\/42\?ref=a&amp;b=1"[^>]*>https:\/\/track\.example\.test\/42\?ref=a&amp;b=1<\/a>\./);
  assert.doesNotMatch(sent.html, /warehouse first|never sends/);
  assert.equal(sent.attachments.length, 0);
});

test('the reply design escapes content, limits history, and falls back to UTC for an unknown time zone', () => {
  const history = Array.from({ length: 3 }, (_, index) => ({ sender: index % 2 ? 'agent' : 'customer', name: index % 2 ? '' : '<Pat>',
    at: '2026-12-03T18:42:00.000Z', body: 'x'.repeat(2_100), attachments: index ? [] : ['receipt.pdf'] }));
  const { text, html } = replyEmail({ body: 'Hi <there>', signature: 'The <Desk> team', author: null, brand: 'Acme & Co',
    quote: { name: 'Pat', text: 'First line\nSecond line' }, history, earlier: true, timeZone: 'Not/AZone' });
  assert.match(text, /^Hi <there>\n\nThe <Desk> team\n\n> First line\n> Second line\n\n---------- Conversation history ----------/);
  assert.match(text, /<Pat> · Dec 3, 2026, 6:42 PM UTC\nx{2000}…\nAttachments: receipt\.pdf/);
  assert.match(text, /\n\nAcme & Co · Dec 3, 2026/);
  assert.match(text, /Earlier messages are not shown\.$/);
  assert.doesNotMatch(html, /<there>|<Desk>|<Pat>/);
  assert.match(html, /Hi &lt;there&gt;/);
  assert.match(html, /&lt;Pat&gt;/);
  assert.match(html, /Pat wrote:/);
  assert.match(html, /<strong>Acme &amp; Co<\/strong><\/td>/);
  assert.equal(replyEmail({ body: 'Welcome', brand: 'Acme' }).text, 'Welcome');
  assert.doesNotMatch(replyEmail({ body: 'Welcome', brand: 'Acme' }).html, /Conversation history/);
});

test('inbound replies drop the history their mail app quoted, and nothing else', async () => {
  assert.equal(withoutQuotedHistory('Sounds good.\n\nOn Thu, Dec 3, 2026 at 10:42 AM Acme <help@acme.test> wrote:\n\n> Earlier\n> text'), 'Sounds good.');
  assert.equal(withoutQuotedHistory('Merci !\n\nLe jeu. 3 déc. 2026 à 10:42, Acme <help@acme.test> a écrit :\n> Bonjour'), 'Merci !');
  assert.equal(withoutQuotedHistory('Got it.\n\n________________________________\nFrom: Acme <help@acme.test>\nSent: Thursday, December 3, 2026 10:42 AM\nTo: Morgan\nSubject: Re: Order\n\nEarlier text'), 'Got it.');
  assert.equal(withoutQuotedHistory('Got it.\n\n-----Original Message-----\nFrom: Acme\nEarlier text'), 'Got it.');
  const inline = 'See below.\n\nOn Thu, Dec 3, 2026, Acme wrote:\n> Which size?\nMedium, please.';
  assert.equal(withoutQuotedHistory(inline), inline);
  const forward = 'Please look at this.\n\n---------- Forwarded message ---------\nFrom: Shop <shop@example.test>\nDate: Thu, Dec 3, 2026\nSubject: Invoice\n\nInvoice 42';
  assert.equal(withoutQuotedHistory(forward), forward);
  const onlyQuote = 'On Thu, Dec 3, 2026 at 10:42 AM Acme wrote:\n> Earlier';
  assert.equal(withoutQuotedHistory(onlyQuote), onlyQuote);

  const html = '<div dir="ltr">Thanks, that works.</div><br><div class="gmail_quote"><div class="gmail_attr">On Thu, Dec 3, 2026 at 10:42 AM Acme &lt;help@acme.test&gt; wrote:<br></div><blockquote class="gmail_quote"><p>It left the warehouse today.</p><p>Conversation history</p></blockquote></div>';
  const reply = await parseInbound(mime({ id: '<html-reply@example.test>', references: '<earlier@example.test>', html }), mailbox);
  assert.equal(reply.replyBody, 'Thanks, that works.');
  assert.match(reply.body, /It left the warehouse today/);
  const fresh = await parseInbound(mime({ id: '<new@example.test>', body: 'Hello\n\nOn Monday, Pat wrote:\n> a note' }), mailbox);
  assert.equal(fresh.replyBody, undefined);
  const forwarded = await parseInbound(mime({ id: '<fwd@example.test>', references: '<earlier@example.test>', subject: 'Fwd: Invoice',
    body: 'See this.\n\nOn Monday, Shop wrote:\n> Invoice 42' }), mailbox);
  assert.equal(forwarded.replyBody, undefined);
});
