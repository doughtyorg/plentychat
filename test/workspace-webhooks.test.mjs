import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { configureWebhookDelivery } from '../webhook-delivery.mjs';
import { openStore } from '../store.mjs';

test('API-004 signs a workspace-scoped contact event and retries a temporary delivery failure', async t=>{
  const received=[];
  const receiver=createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    received.push({headers:req.headers,body:Buffer.concat(chunks).toString(),url:req.url});
    res.writeHead(received.length===1 ? 503 : 204).end();
  }).listen(0,'127.0.0.1');
  t.after(()=>new Promise(resolve=>receiver.close(resolve)));
  await once(receiver,'listening');
  const endpoint=`http://127.0.0.1:${receiver.address().port}/events`;
  const store=await openStore(':memory:',{username:'owner',name:'Owner'},false,undefined,configureWebhookDelivery(null,true));
  const now=Date.now();
  const unrelated=await store.accounts.createWorkspace('Another workspace',1);
  const hook=await store.workspaceWebhooks.add(1,1,{topic:'contact.created',endpoint},now);
  const other=await store.contacts.createContact(unrelated.id,{name:'Unrelated',email:'outside@example.test'});
  const contact=await store.contacts.createContact(1,{name:'Dana',email:'listener@example.test'});
  assert.ok(other!==contact);
  assert.equal(((await store.workspaceWebhooks.catalog(1)).subscriptions)[0].secret,undefined);
  await assert.rejects(()=>store.workspaceWebhooks.deliveries(unrelated.id,hook.id),{status:404});
  await store.workspaceWebhooks.process(now);
  assert.equal((await store.workspaceWebhooks.deliveries(1,hook.id))[0].state,'queued');
  assert.equal(await store.workspaceWebhooks.process(now+4999),null);
  await store.workspaceWebhooks.process(now+5000);
  assert.deepEqual((await store.workspaceWebhooks.deliveries(1,hook.id)).map(row=>[row.contactId,row.state,row.attempts,row.status]),[[contact,'sent',2,204]]);
  assert.equal(received.length,2);
  for(const {headers,body,url} of received){
    const json=JSON.parse(body);
    assert.equal(url,'/events');
    assert.equal(json.type,'contact.created');
    assert.equal(json.workspaceId,1);
    assert.deepEqual(json.contact,{id:contact,name:'Dana',email:'listener@example.test'});
    assert.equal(headers['x-bettercom-event'],json.id);
    const expected=createHmac('sha256',hook.secret).update(headers['x-bettercom-timestamp']+'.'+body).digest('hex');
    assert.equal(headers['x-bettercom-signature'],'v1='+expected);
  }
  await store.workspaceWebhooks.setActive(1,1,hook.id,false,now+7000);
  await store.contacts.createContact(1,{name:'Disabled event fixture',email:'disabled@example.test'});
  assert.equal(await store.workspaceWebhooks.process(now+8000),null);
});

test('API-004 accepts deployed HTTPS allowlist destinations and confines demo HTTP to local fixtures',()=>{
  const production=configureWebhookDelivery('events.example.test',false);
  assert.ok(production.accept('https://events.example.test/bettercom'));
  assert.equal(production.accept('https://other.example.test/bettercom'),null);
  assert.equal(production.accept('http://127.0.0.1:8080/test'),null);
  const demo=configureWebhookDelivery(null,true);
  assert.ok(demo.accept('http://127.0.0.1:8080/test'));
  assert.equal(demo.accept('http://events.example.test:8080/test'),null);
});
