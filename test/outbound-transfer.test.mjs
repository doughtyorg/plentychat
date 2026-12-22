import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {openStore} from '../store.mjs';
import {transferPassMs} from '../outbound.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const now=Date.now(),day=86400000;
const iso=t=>new Date(t).toISOString();
const rule=(field,operator,value)=>({field,operator,value});
const user=rule('contact:role','is','User');
async function fixture() {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false,{emailMode:'smtp',from:'hello@example.test'});
  const w=await store.accounts.workspaceFor(1,1);
  const person=(externalId,region,days=3,email=externalId+'@example.test')=>
    store.contacts.createContact(1,{externalId,name:externalId,email,metadata:{role:'User',region,signedUpAt:iso(now-days*day),firstSeenAt:iso(now-days*day)}});
  const draft=async (name,channel='email',runtime={})=>(await store.outbound.save(w,1,undefined,{name,channel,runtime,body:'Hello',subject:'Hi'})).message;
  const item=(name,source='1')=>({name,channel:'email',source,segment:'Imported '+name,subject:'Hi',days:31,receipts:1,
    keys:[hash('external:sent'),hash('email:previous@example.test')],filter:{match:'all',rules:[user,rule('contact:region','is','West')]}});
  const bundle=(...campaigns)=>({workspace:w.slug,historyStart:now-80*day,campaigns});
  const run=(b,commit=false)=>store.outbound.transfers.prepare(w,1,b,commit,now);
  async function review(b) {const rows=await run(b);b.review=Object.fromEntries(rows.map(r=>[r.source,r.hash]));return rows;}
  return {store,w,person,draft,item,bundle,run,review};
}
test('transfer skips existing matches, earlier addresses and IDs, ambiguous data and opt-outs, even on re-entry',async ()=>{
 const {store,w,person,draft,item,bundle,run,review}=await fixture();
 const a=await draft('A');const b=await draft('B');
 const current=await person('current','West');
 const blocked=[await person('sent','East'),await person('renamed','East',2,'PREVIOUS@example.test'),await person('old','East',32),
   await person('duplicate','East',5,'shared@example.test'),await person('other','East',4,'shared@example.test')];
 const allowed=await person('next','East'), opt=await person('opt','East');
 const payload=bundle(item('A'),{...item('B','2'),keys:[hash('external:next'),hash('external:renamed')]});
 const rows=await review(payload);
 assert.equal(rows[0].baseline,1);
 assert.equal((await store.outbound.read(w,1,a.id)).message.state,'draft');
 assert.equal((await store.contactSearch.catalog(w,1)).segments.some(s=>s.name==='Imported A'),false);
 await run(payload,true);
 await assert.rejects(()=>run(payload,true));
 const region=(id,value)=>store.contacts.saveProfile(1,id,{},{region:value},{});
 await region(current,'East');await store.outbound.deliverInApp(now+1000);
 for(const id of [...blocked,current,allowed,opt])await region(id,'West');
 await store.contacts.saveProfile(1,opt,{},{unsubscribedFromEmails:true},{});
 // With two campaigns, one is scanned every half pass: A, B, A, B, A.
 for(let i=1;i<=4;i++)await store.outbound.deliverInApp(now+1000+transferPassMs/2*i);
 const later=now+1000+transferPassMs*3;
 const jobs=[await store.outbound.claimEmail(later),await store.outbound.claimEmail(later)];
 assert.deepEqual(jobs.map(j=>[j.campaign,j.contact]).sort(),[[a.id,allowed],[b.id,await blocked[0]]]);
 assert.equal(await store.outbound.claimEmail(later),null);
 // Scans that find nobody new only read: they take no write lock.
 const before=store.writeTransactions();
 for(let i=5;i<=6;i++)await store.outbound.deliverInApp(now+1000+transferPassMs/2*i);
 assert.equal(store.writeTransactions()-before,0);
});
test('review hashes bind content and reject changed, cross-workspace and partial imports',async ()=>{
 const {store,w,draft,item,bundle,run,review}=await fixture();
 const a=await draft('A');await draft('B');
 const payload=bundle(item('A'),item('B','2'));
 await review(payload);
 payload.campaigns[1].keys=[];
 await assert.rejects(()=>run(payload,true));
 assert.equal((await store.outbound.read(w,1,a.id)).message.state,'draft');
 await assert.rejects(()=>run({...payload,workspace:'different'}));
 payload.campaigns.pop();await review(payload);
 await store.outbound.save(w,1,a.id,{...a,body:'changed'});
 await assert.rejects(()=>run(payload,true),/revision/);
});
test('page campaigns require the correct host, route and fresh match, and support repeat banners',async ()=>{
 const {store,w,person,draft,item,bundle,run,review}=await fixture();
 const c=await draft('Page','in-app',{banner:true});
 const page={origin:'https://example.test',prefix:'/products',except:['/products/login'],action:{label:'See',url:'https://example.test/view'}};
 const payload=bundle({...item('Page'),channel:'in-app',days:0,page});
 await review(payload);await run(payload,true);
 const id=await person('visitor','West',-0.00001);
 const hit=(origin,path)=>store.outbound.pageVisit(1,id,origin,path,now+2000);
 assert.equal(await hit('https://other.test','/products'),false);
 assert.equal(await hit(page.origin,'/products/login'),false);
 assert.equal(await hit(page.origin,'/products'),true);
 // Later page views of the same visit, by a visitor already enrolled, only read: no write lock.
 const before=store.writeTransactions();
 assert.equal(await hit(page.origin,'/products'),false);
 assert.equal(await hit(page.origin,'/products/other'),false);
 assert.equal(store.writeTransactions()-before,0);
 await store.outbound.deliverInApp(now+2500);
 const banner=path=>store.outbound.banner(1,id,now+3000,page.origin,path);
 assert.equal((await banner('/products')).action.label,'See');
 assert.equal(await banner('/products/login'),null);
 assert.equal(await hit(page.origin,'/products'),false);
 assert.equal((await store.outbound.read(w,1,c.id)).message.sent,1);
});
