import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { configureEmail } from '../email.mjs';
import { parseInbound } from '../email-inbox.mjs';
import { openStore } from '../store.mjs';
import { mapInOrder } from '../in-order.mjs';

test('OUT-020 separates email sent, opened, clicked, and replied cohorts with unique contacts',async()=>{
  const delivery=configureEmail({},true,'http://127.0.0.1');
  const store=await openStore(':memory:',{username:'owner',name:'Owner'},false,delivery);
  const workspace=await store.accounts.workspaceFor(1,1);
  const contacts=(await mapInOrder(['Opened','Clicked'], name=>store.contacts.createContact(1,{name,email:name.toLowerCase()+'@example.test'})));
  const { message }=await store.outbound.save(workspace,1,undefined,{name:'Mail engagement',channel:'email',subject:'Sale',body:'See the local copy.',recipientIds:contacts,
    runtime:{trackEngagement:true,emailDesign:{actionLabel:'Open offer',actionUrl:'https://example.test/offers'}}});
  await store.outbound.send(workspace,1,message.id,{revision:message.revision,eligible:2});
  const jobs=[await store.outbound.claimEmail(Date.now()),await store.outbound.claimEmail(Date.now())];
  for(const job of jobs)await store.outbound.finishEmail(job,null,Date.now());
  const opened=await jobs.find(job=>job.address==='opened@example.test');
  const clicked=await jobs.find(job=>job.address==='clicked@example.test');
  const sample=await simpleParser((await delivery.deliver(clicked)).message);
  assert.match(String(sample.html),new RegExp(clicked.trackingToken+'/open.png'));
  assert.match(String(sample.html),new RegExp(clicked.trackingToken+'/click'));
  await store.outboundEngagement.track(opened.trackingToken,'open');
  await store.outboundEngagement.track(opened.trackingToken,'open');
  assert.equal((await store.outboundEngagement.track(clicked.trackingToken,'click')).destination,'https://example.test/offers');
  const incoming=Buffer.from([`From: Clicked <${clicked.address}>`,`To: ${delivery.from}`,'Subject: Re: Sale',
    'Message-ID: <email-engagement-response@example.test>',`In-Reply-To: ${clicked.wireId}`,'','Thanks for the offer.'].join('\r\n'));
  await store.emailInbox.ingest(1,delivery.from,await parseInbound(incoming,delivery.from));
  const report=metric=>store.outboundEngagement.report(1,message.id,metric);
  assert.deepEqual({...await (await report('sent')).totals},{sent:2,opened:1,clicked:1,replied:1});
  assert.deepEqual(((await report('opened')).contacts).map(item=>item.name),['Opened']);
  assert.deepEqual(((await report('clicked')).contacts).map(item=>item.name),['Clicked']);
  assert.deepEqual(((await report('replied')).contacts).map(item=>item.name),['Clicked']);
  await assert.rejects(()=>store.outboundEngagement.report(2,message.id,'sent'),{status:404});
});
