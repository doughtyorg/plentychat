import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simpleParser } from 'mailparser';
import { openStore } from '../store.mjs';
import { configureEmail } from '../email.mjs';

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lW0AAAAASUVORK5CYII=';

test('OUT-025 generates an independent test email with a CTA and embedded image and keeps the campaign a draft',async()=>{
  const transport=configureEmail({},true,'http://127.0.0.1');
  const store=await openStore(':memory:',{username:'owner',name:'Owner'},false,transport);
  const workspace=await store.accounts.workspaceFor(1,1);
  const asset=await store.outboundEmailAssets.save(workspace.id,{filename:'shipment.png',mime:'image/png',data:png});
  const design={imageId:asset.id,imageAlt:'Shipment photo',actionLabel:'View shipment',actionUrl:'https://example.test/orders/15'};
  const sample={address:'tester@example.test',subject:'Shipment details',body:'Hi {{first_name|there}}, see your shipment.',emailDesign:design};
  const draft=(await store.outbound.save(workspace,1,undefined,{channel:'email',name:'Shipping draft',subject:sample.subject,body:sample.body,
    runtime:{emailDesign:design}})).message;
  const message=await simpleParser((await transport.deliver(await store.outbound.testEmail(workspace,sample))).message);
  assert.equal(message.subject,'[Test] Shipment details');
  assert.equal(message.to.value[0].address,'tester@example.test');
  assert.match(message.text,/Hi Test, see your shipment/);
  assert.match(String(message.html),/https:\/\/example\.test\/orders\/15/);
  assert.match(String(message.html),/Shipment photo/);
  assert.equal(message.attachments[0].content.toString('base64'),png);
  assert.equal((await store.outbound.read(workspace,1,draft.id)).message.state,'draft');
  assert.equal(await store.outbound.claimEmail(Date.now()),null);
  await assert.rejects(()=>store.outbound.testEmail(workspace,{...sample,emailDesign:{...design,actionUrl:'http://example.test/'}}),{status:400});
  const other=await store.accounts.createWorkspace('Other workspace',1);
  await assert.rejects(()=>store.outbound.testEmail(other,sample),{status:404});
});
