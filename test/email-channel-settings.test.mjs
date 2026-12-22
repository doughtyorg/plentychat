import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail, demoEmailAddress, supportMailOptions } from '../email.mjs';
import { parseForwardedInbound, parseInbound } from '../email-inbox.mjs';
import { openStore } from '../store.mjs';

const support = demoEmailAddress;
const billing = 'billing@supportdesk.example';
const orders = 'orders@supportdesk.example';
const logo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=';

function original(to, id) {
  return Buffer.from(['From: Morgan <morgan@example.test>', 'To: ' + to, 'Subject: Order question',
    'Message-ID: <' + id + '@example.test>', 'Content-Type: text/plain; charset=utf-8', '', 'Where is my order?'].join('\r\n'));
}

test('CHN-005 imports a trusted teammate’s attached original without promoting ordinary wrapper mail', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false);
  const source = original(support, 'original-order');
  const forwarded = Buffer.from(['From: Staff <staff@example.test>', 'To: ' + support, 'Subject: Fwd: Order question',
    'Message-ID: <wrapper@example.test>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=forward', '',
    '--forward', 'Content-Type: text/plain', '', 'Forwarding this request for you.', '--forward',
    'Content-Type: message/rfc822; name="original.eml"', 'Content-Disposition: attachment; filename="original.eml"', '',
    source.toString(), '--forward--'].join('\r\n'));
  assert.equal((await parseInbound(forwarded, support)).address, 'staff@example.test');
  const received = await parseForwardedInbound(forwarded, support);
  assert.equal(received.address, 'morgan@example.test');
  assert.equal(received.wireId, '<original-order@example.test>');
  const id = await store.emailInbox.ingest(1, support, received);
  const conversation = await store.conversation(1, id, 1);
  assert.equal(conversation.emailRecipient, 'morgan@example.test');
  assert.equal(conversation.messages[0].body, 'Where is my order?');
  assert.equal(await store.emailInbox.ingest(1, support, await parseInbound(source, support)), null);
  assert.equal(await parseForwardedInbound(source, support), null);
});

test('CHN-004 and CHN-006 produce actual MIME with each approved reply From and one frozen brand signature', async () => {
  const delivery = configureEmail({ SUPPORT_EMAIL_FROM_ALIASES: `${billing}, ${orders}` }, true, 'http://localhost');
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, delivery);
  await store.emailSettings.saveMode(1, 1, true);
  await store.emailSettings.saveSignature(1, 1, billing, { brand: 'Billing desk', body: 'Your Billing Team', logo });
  await store.emailSettings.saveSignature(1, 1, orders, { brand: 'Orders desk', body: 'Your Orders Team' });

  for (const [address, marker] of [[billing, 'Billing'], [orders, 'Orders']]) {
    const inbound = await parseInbound(original(address, marker), support, [billing, orders]);
    const id = await store.emailInbox.ingest(1, support, inbound);
    await store.addReply(1, id, 1, 'agent', `<Confirmed from ${marker}>`, `reply-${marker}`);
    await store.emailSettings.saveSignature(1, 1, address, { brand: 'Later branding', body: 'Later signature', removeLogo: true });
    const job = await store.emailInbox.claimReply(Date.now());
    const { message } = await delivery.deliver(job);
    const sent = await simpleParser(message, { skipImageLinks: true });
    assert.equal(sent.from.value[0].address, address);
    assert.equal(sent.from.value[0].name, 'Owner from ' + marker + ' desk');
    assert.equal(sent.replyTo.value[0].address, address);
    assert.equal(sent.to.value[0].address, 'morgan@example.test');
    assert.equal(sent.text.split(`Your ${marker} Team`).length, 2);
    assert.doesNotMatch(sent.text, /Later signature/);
    if (address === billing) {
      assert.equal(sent.attachments[0].cid, 'bettercom-support-logo');
      assert.equal(sent.attachments[0].content.toString('base64'), logo);
      assert.match(sent.html, /&lt;Confirmed from Billing&gt;/);
    } else assert.equal(sent.attachments.length, 0);
    await store.emailInbox.finishReply(job, null, Date.now(), null);
    assert.equal((await store.conversation(1, id, 1)).messages[1].body, `<Confirmed from ${marker}>`);
    assert.equal((await store.conversation(1, id, 1)).messages[1].emailState, 'sent');
  }
  assert.throws(() => supportMailOptions({ from: 'unapproved@example.test' }, delivery), { responseCode: 550 });
  const deniedAlias = await parseInbound(original('unapproved@example.test', 'outside-sender'), support, [orders]);
  assert.equal(deniedAlias.receivedAtAddress, support);
});
