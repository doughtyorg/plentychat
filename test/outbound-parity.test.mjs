import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { campaignCohort } from '../outbound-runtime.mjs';
import { mapInOrder } from '../in-order.mjs';

test('OUT-027 a newsletter unsubscribe leaves product updates eligible and blocks mail already queued in that category', async () => {
  const store = await openStore(':memory:',{username:'admin',name:'Owner'},false,{emailMode:'demo',from:'help@example.test'});
  const workspace = await store.accounts.workspaceFor(1,1);
  const contact = await store.contacts.createContact(1,{name:'Subscriber',email:'member@example.test'});
  const input = {name:'Update',channel:'email',body:'Hello',subject:'Your update',recipientIds:[contact]};
  const draft = async category => (await store.outbound.save(workspace,1,undefined,{...input,runtime:{emailCategory:category}})).message;
  const now=Date.now();
  const queue = row => store.outbound.send(workspace,1,row.id,{revision:row.revision,eligible:1},now);
  await queue(await draft('newsletter'));
  const received=await store.outbound.claimEmail(now);
  await store.outbound.finishEmail(received,null,now);
  const followup=await draft('newsletter');
  await queue(followup);
  assert.equal(await store.outbound.unsubscribeCategory(received.token),'Newsletters');
  assert.equal(await store.outbound.unsubscribe(received.token),1);
  const excluded = await store.outbound.preview(workspace,1,{channel:'email',recipientIds:[contact],emailCategory:'newsletter'});
  assert.deepEqual([excluded.eligible,excluded.excluded[0].reason],[0,'Unsubscribed from Newsletters']);
  assert.equal((await store.outbound.claimEmail(now)).token,undefined);
  assert.equal((await store.outbound.read(workspace,1,followup.id)).message.skipped,1);
  await queue(await draft('product-updates'));
  assert.equal((await store.outbound.claimEmail(now)).address,'member@example.test');
});

test('OUT-023 publishes an independent campaign version with a different audience and retains old results', async () => {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const workspace=await store.accounts.workspaceFor(1,1);
  for (const [name,role] of [['Guest', 'Lead'], ['Member A','User'], ['Member B','User']])
    await store.contacts.createContact(1,{name,externalId:name,metadata:{role}});
  const draft=(await store.outbound.save(workspace,1,undefined,{name:'Service changes',body:'Service notice',channel:'in-app',segmentId:'all-leads'})).message;
  const publish=async (row,eligible)=>(await store.outbound.send(workspace,1,row.id,{revision:row.revision,eligible})).message;
  const first=await publish(draft,1);
  await store.outbound.deliverInApp(Date.now());
  const original=(await store.outbound.history(workspace,1,first.id))[0];
  const second=(await store.outbound.createVersion(workspace,1,first.id,{revision:first.revision})).message;
  assert.equal((await store.outbound.createVersion(workspace,1,first.id,{revision:first.revision})).message.id,second.id);
  const revised=(await store.outbound.save(workspace,1,second.id,{name:second.name,channel:'in-app',body:'Updated service notice',
    segmentId:'all-users',revision:second.revision})).message;
  const sent=await publish(revised,2);
  await store.outbound.deliverInApp(Date.now());
  const [current,previous]=await store.outbound.history(workspace,1,sent.id);
  assert.deepEqual(previous,original);
  assert.deepEqual([current.versionNumber,current.audience,current.matched,current.sent],[2,'All Users',2,2]);
});

test('OUT-028 shows a personalized signed-in Messenger preview and clears it after a reply', async () => {
  const store = await openStore(':memory:', { username:'admin', name:'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const key = await store.events.authenticateMessenger((await store.events.changeKey(1,false,true)).key);
  const identity = await store.events.issueMessenger(key,{user_id:'signed-in',email:'member@example.test',name:'Pat Customer'});
  const contact = await store.events.identifyMessenger(1,identity.messenger_token);
  const unrelated = await store.events.issueMessenger(key,{user_id:'other',email:'other@example.test',name:'Other'});
  const now = Date.now();
  const campaign = (await store.outbound.save(workspace,1,undefined,{ name:'Preview campaign', channel:'in-app',
    body:'Hi {{first_name|there}}! Can we help with your order?', recipientIds:[contact], runtime:{ teaser:true } })).message;
  await store.outbound.send(workspace,1,campaign.id,{revision:campaign.revision,eligible:1},now);
  await store.outbound.deliverInApp(now);
  const preview = await store.outbound.teaser(1,contact,now);
  assert.equal(preview.text,'Hi Pat! Can we help with your order?');
  assert.equal(await store.outbound.teaser(1,await store.events.identifyMessenger(1,unrelated.messenger_token),now),null);
  await store.replyInWidget(1,identity.messenger_token,'Yes, please',undefined,undefined,preview.thread);
  assert.equal(await store.outbound.teaser(1,contact,now),null);
  assert.deepEqual((await store.conversation(1,preview.thread,1)).messages.map(message=>message.body), [preview.text,'Yes, please']);
});

test('OUT-030 keeps a live banner on the site while the contact matches and leaves Inbox empty', async () => {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const workspace=await store.accounts.workspaceFor(1,1);
  const member=await store.contacts.createContact(1,{name:'Pat',externalId:'member',metadata:{role:'User',region:'West'}});
  const guest=await store.contacts.createContact(1,{name:'Outside',externalId:'outside',metadata:{role:'User',region:'East'}});
  const audience=await store.contactSearch.save(workspace,1,undefined,{ name:'West',filter:{match:'all',rules:[
    {field:'contact:region',operator:'is',value:'West'},
  ]}});
  const campaign=(await store.outbound.save(workspace,1,undefined,{ name:'Incident notice',channel:'in-app',segmentId:audience.id,
    body:'We are investigating delays.',runtime:{banner:true} })).message;
  const now=Date.now();
  await store.outbound.send(workspace,1,campaign.id,{revision:campaign.revision,eligible:1},now);
  await store.outbound.deliverInApp(now);
  assert.equal((await store.outbound.banner(1,member,now)).text,'We are investigating delays.');
  assert.equal(await store.outbound.banner(1,guest,now),null);
  assert.deepEqual(await store.list(1,1),[]);
  await store.contacts.saveProfile(1,member,{},{region:'East'},{});
  assert.equal(await store.outbound.banner(1,member,now),null);
});

test('OUT-009 repeats an event-driven Messenger campaign with per-contact spacing', async () => {
  const store = await openStore(':memory:', {username:'admin',name:'Owner'}, false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const contact = await store.contacts.createContact(1,{name:'Pat',externalId:'returning',metadata:{role:'User'}});
  const campaign=(await store.outbound.save(workspace,1,undefined,{name:'Purchase follow-up',body:'Thanks for your purchase!',
    channel:'in-app',segmentId:'all-users',runtime:{mode:'event',recurrence:{event:'purchase',spacingHours:24}}})).message;
  const initial = Math.floor(Date.now()/1000)*1000;
  const eventAndTick = async time => {
    await store.events.record(1,contact,'server',{name:'purchase',occurredAt:time/1000,metadata:'{}'});
    await store.outbound.deliverInApp(time);
  };
  await store.events.record(1,contact,'server',{name:'purchase',occurredAt:initial/1000-1,metadata:'{}'});
  await store.outbound.send(workspace,1,campaign.id,{revision:campaign.revision,eligible:1},initial);
  await eventAndTick(initial);
  await eventAndTick(initial+3600_000);
  assert.equal((await store.outbound.read(workspace,1,campaign.id)).message.sent,1);
  await eventAndTick(initial+24*3600_000);
  await store.outbound.deliverInApp(initial+24*3600_000+1);
  assert.equal((await store.outbound.read(workspace,1,campaign.id)).message.sent,2);
  const thread = (await store.list(1,1))[0];
  assert.equal((await store.conversation(1,thread.id,1)).messages.length,2);
  assert.equal((await store.outboundLibrary.exportResults(workspace,campaign.id)).trim().split('\n').length,3);
});

test('OUT-001 and OUT-002 catalog live Series email steps and reuse a shared view for another teammate', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Owner' }, false, { emailMode: 'demo', from: 'help@example.test' });
  const workspace = await store.accounts.workspaceFor(1,1);
  const invitation = await store.accounts.invite(1,'teammate@example.com','Teammate');
  const teammate = (await store.accounts.acceptInvitation(invitation.token,null,null)).user.id;
  const sequence = (await store.sequences.save(workspace, 1, undefined, {
    name:'Onboarding', trigger:{kind:'event',target:'signup'}, steps:[{kind:'email',subject:'Your welcome email',body:'Welcome.'}], stopOnReply:false,
  })).sequence;
  await store.sequences.setState(workspace,1,sequence.id,{ state:'live',revision:sequence.revision });
  const other = await store.accounts.createWorkspace('Separate outlet',1);
  assert.deepEqual((await store.outboundLibrary.catalog(other)).series,[]);
  const catalog = await store.outboundLibrary.catalog(workspace);
  assert.deepEqual(catalog.series.map(row => [row.name,row.state,row.channel,row.sender,row.source]),
    [['Your welcome email','live','email','help@example.test','series']]);
  const view = await store.outboundLibrary.saveView(workspace,1,{ name:'Live series emails',
    settings:{ state:'live',channel:'email',source:'series',sender:'help@example.test',columns:['channel','source'] } });
  assert.deepEqual((await store.outboundLibrary.catalog(await store.accounts.workspaceFor(1,teammate))).views,[view]);
});

test('OUT-003 and OUT-006 respect bulk pause and explicit recipient selection', async () => {
  const store = await openStore(':memory:', { username:'admin', name:'Owner' },false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const visitors = [];
  for (let index = 0; index < 10; index++) {
    const started = await store.startChat(1,{ name:'Visitor '+index,email:`visitor${index}@example.test`,message:'Hello' });
    visitors.push({ token:started.token, id:started.conversation.contactId });
  }
  const recipientIds = [visitors[2].id,visitors[6].id];
  const messages = (await mapInOrder(['First announcement','Second announcement'], async name => (await store.outbound.save(workspace,1,undefined,
    { name,body:name,channel:'in-app',recipientIds })).message));
  const launch = row => store.outbound.send(workspace,1,row.id,{ revision:row.revision,eligible:2 },1000);
  for (const row of messages) await launch(row);
  const ids = messages.map(row=>row.id);
  await store.outboundLibrary.change(workspace,1,{ids,action:'tag',label:'Billing'},1010);
  await store.outboundLibrary.change(workspace,1,{ids,action:'pause'},1020);
  assert.deepEqual((await store.outbound.list(workspace,1)).map(row=>[row.state,row.labels]),[['paused',['Billing']],['paused',['Billing']]]);
  assert.equal((await store.outbound.deliverInApp(1030)).inbox.size,0);
  await store.outboundLibrary.change(workspace,1,{ids:[ids[0]],action:'resume'},1040);
  await store.outbound.deliverInApp(1050);
  for (const [index,visitor] of visitors.entries()) {
    const thread = await (await store.widgetSession(1,visitor.token)).thread;
    assert.equal(thread.messages.some(row=>row.body==='First announcement'),[2,6].includes(index));
    assert.equal(thread.messages.some(row=>row.body==='Second announcement'),false);
  }
  await store.replyInWidget(1,(visitors[2]).token,'Reply to the campaign');
  const results = await store.outboundLibrary.exportResults(workspace,ids[0]);
  assert.match(results, /"Visitor 2","","sent","",[^\r\n]+,"Yes"/);
  assert.match(results, /"Visitor 6","","sent","",[^\r\n]+,"No"/);
  assert.equal((await store.outboundLibrary.change(workspace,1,{ids,action:'delete'},1060)).updated,2);
  assert.equal((await store.outbound.list(workspace,1)).length,0);
  assert.equal((await store.outbound.deliverInApp(1070)).inbox.size,0);
});

test('OUT-026 stores reusable draft content and keeps templates workspace scoped', async () => {
  const store = await openStore(':memory:', { username:'admin', name:'Owner' },false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const template = await store.outboundLibrary.saveTemplate(workspace,{name:'Receipt footer',subject:'Your order',
    body:'Thanks for your order.\n\nYour PlentyChat support team'});
  const other = await store.accounts.createWorkspace('Other storefront',1);
  assert.deepEqual((await store.outboundLibrary.catalog(other)).templates,[]);
  for (const name of ['Spring draft','Summer draft']) {
    const draft = (await store.outbound.save(workspace,1,undefined,{ name,channel:'email',subject:template.subject,body:template.body })).message;
    assert.equal(draft.body,template.body);
  }
  assert.deepEqual((await store.outboundLibrary.catalog(workspace)).templates,[template]);
});

test('OUT-005 and OUT-011 enroll new qualifiers only between scheduled campaign dates and send once', async () => {
  const store = await openStore(':memory:', { username:'admin',name:'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const base = Date.parse('2026-12-02T12:00:00Z');
  const startAt = base+60_000, stopAt = startAt+60_000;
  const draft = (await store.outbound.save(workspace,1,undefined,{ name:'Welcome',channel:'in-app',segmentId:'all-users',
    body:'Your welcome message',runtime:{mode:'ongoing',startAt,stopAt} })).message;
  await store.outbound.send(workspace,1,draft.id,{revision:draft.revision,eligible:0},base);
  const member = number => store.contacts.createContact(1,{name:'Member '+number,externalId:'member-'+number,metadata:{role:'User'}});
  const early = await member(1);
  await store.outbound.deliverInApp(base);
  assert.equal((await store.outbound.read(workspace,1,draft.id)).message.sent,0);
  await store.outbound.deliverInApp(startAt);
  const later = await member(2);
  await store.outbound.deliverInApp(startAt+500);
  await store.outbound.deliverInApp(startAt+1000);
  const late = await member(3);
  await store.outbound.deliverInApp(stopAt);
  const report = (await store.outbound.read(workspace,1,draft.id)).message;
  assert.deepEqual([report.sent,report.matched],[2,2]);
  assert.deepEqual((await store.list(1,1)).filter(row=>row.subject==='Welcome').map(row=>row.contactId).sort(),[early,later]);
  assert.ok(!(await store.list(1,1)).some(row=>row.contactId===late));
});

test('OUT-010, OUT-014 and OUT-017 use recipient time, personalize names with fallbacks and count only in-window conversions', async () => {
  const store = await openStore(':memory:', { username:'admin',name:'Owner' }, false);
  const workspace = await store.accounts.workspaceFor(1,1);
  const at = Date.parse('2026-12-02T15:30:00Z');
  const people = (await mapInOrder([['Sam Abbott','America/New_York'],['Ava Stone','America/Los_Angeles'],['','America/Los_Angeles']], ([name,timezone],index) =>
    store.contacts.createContact(1,{name,externalId:'recipient-'+index,metadata:{role:'User',timezone}})));
  const draft=(await store.outbound.save(workspace,1,undefined,{name:'Order reminder',channel:'in-app',recipientIds:people,
    body:'Hi {{first_name|there}}, your order is ready.',
    runtime:{ timing:'recipient',opens:'09:00',closes:'17:00',goal:{ event:'upgraded',days:3 } } })).message;
  await store.outbound.send(workspace,1,draft.id,{revision:draft.revision,eligible:3},at);
  await store.outbound.deliverInApp(at);
  const messages = async () => (await store.list(1,1)).map(row=>row.preview).sort();
  assert.deepEqual(await messages(),['Hi Sam, your order is ready.']);
  const localOpening = Date.parse('2026-12-02T17:00:00Z');
  await store.outbound.deliverInApp(localOpening-1);
  assert.equal((await messages()).length,1);
  await store.outbound.deliverInApp(localOpening);
  assert.deepEqual(await messages(),['Hi Ava, your order is ready.','Hi Sam, your order is ready.','Hi there, your order is ready.']);
  const upgrade=(id,when)=>store.events.record(1,id,'server',{name:'upgraded',occurredAt:when/1000,metadata:'{}'});
  await upgrade(await people[0],at+2*86_400_000);
  await upgrade(await people[1],localOpening+4*86_400_000);
  assert.equal((await store.outbound.read(workspace,1,draft.id)).message.converted,1);
});

test('OUT-007 and OUT-015 target paying contacts from one company and preview and send their own conditional copy', async () => {
  const store = await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const ws=await store.accounts.workspaceFor(1,1);
  const plan=await store.contacts.addDefinition(1,{label:'Plan',type:'text',options:[]});
  const role=await store.contacts.addDefinition(1,{label:'Account role',type:'select',options:['Admin','Member']});
  for(const [name, company, pay, companyRole] of [['Lee','Acme','Paid','Admin'],['Riley','Acme','Paid','Member'],
    ['Jordan','Acme','Trial','Admin'],['Harper','Other','Paid','Admin']]) {
    const id=await store.contacts.createContact(1,{name,store:company,externalId:name,metadata:{role:'User'}});
    await store.contacts.saveProfile(1,id,{}, {}, {[plan.id]:pay,[role.id]:companyRole});
  }
  const segment=await store.contactSearch.save(ws,1,undefined,{name:'Acme paid customers',filter:{match:'all',rules:[
    {field:'company:name',operator:'is',value:'Acme'}, {field:'attribute:'+plan.id,operator:'is',value:'Paid'},
  ]}});
  const body='Hi {{first_name|there}}. {{#if attribute:'+role.id+'=Admin}}Configure billing.{{else}}Invite your manager.{{/if}}';
  const audience=await store.outbound.preview(ws,1,{segmentId:segment.id,channel:'in-app',sampleBody:body});
  assert.deepEqual(audience.sample.map(({copy})=>copy),['Hi Lee. Configure billing.','Hi Riley. Invite your manager.']);
  const campaign=(await store.outbound.save(ws,1,undefined,{name:'Instructions',channel:'in-app',segmentId:segment.id,body})).message;
  await store.outbound.send(ws,1,campaign.id,{revision:campaign.revision,eligible:2},1000);
  await store.outbound.deliverInApp(1100);
  assert.deepEqual((await store.list(1,1)).map(row=>row.preview).sort(),audience.sample.map(row=>row.copy).sort());
});

test('OUT-018 and OUT-019 keep deterministic variants and a silent holdout with separate conversions', async () => {
  const store = await openStore(':memory:',{username:'admin',name:'Owner'},false,{emailMode:'demo',from:'hello@example.test'});
  const ws=await store.accounts.workspaceFor(1,1);
  const start=Date.parse('2026-12-02T14:00:00Z');
  const add=index=>store.contacts.createContact(1,{name:'Visitor '+index,email:`visitor${index}@example.test`,metadata:{role:'User'}});
  const people=[];
  for (let index=0;index<36;index++) people.push(await add(index));
  const runtime={mode:'ongoing',goal:{event:'upgrade',days:3},experiment:{
    percent:40,holdout:20,subject:'Variant subject',body:'Variant content',
  }};
  const draft=(await store.outbound.save(ws,1,undefined,{name:'Test',channel:'email',subject:'Original subject',body:'Original content',segmentId:'all-users',runtime})).message;
  await store.outbound.send(ws,1,draft.id,{revision:draft.revision,eligible:people.length},start);
  await store.outbound.deliverInApp(start);
  const claim=async now=>{
    const delivered=[];
    for(let job;(job=await store.outbound.claimEmail(now));) {
      delivered.push(job);
      await store.outbound.finishEmail(job,null,now);
    }
    return delivered;
  };
  const sent=await claim(start);
  assert.ok(sent.some(row=>row.subject==='Variant subject')&&sent.some(row=>row.subject==='Original subject'));
  const held=people.find(id=>campaignCohort(draft.id,id,runtime.experiment)==='holdout');
  assert.ok(held&&!sent.some(row=>row.contact===held));
  for (const id of [held,(await sent[0]).contact])
    await store.events.record(1,id,'server',{name:'upgrade',occurredAt:(start+60000)/1000,metadata:'{}'});
  const read=await store.outbound.read(ws,1,draft.id);
  const groups=new Map((read.cohorts).map(group=>[group.cohort,group]));
  assert.equal(groups.get('holdout').sent,0);
  assert.equal(groups.get('holdout').converted,1);
  assert.equal([...groups.values()].reduce((sum,row)=>sum+row.converted,0),2);
  await store.outbound.chooseWinner(ws,1,draft.id,{revision:read.message.revision,winner:'variant'},start+10);
  for(let index=36;index<50;index++) await add(index);
  await store.outbound.deliverInApp(start+60_000);
  const after=await claim(start+60_000);
  assert.ok(after.length>0 && after.every(row=>row.subject==='Variant subject'));
  assert.equal((await store.outbound.read(ws,1,draft.id)).message.runtime.experiment.winner,'variant');
});

test('OUT-012 sends each renewal reminder seven days before its own contact date', async () => {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const workspace=await store.accounts.workspaceFor(1,1);
  const renewal=await store.contacts.addDefinition(1,{label:'Expiry date',type:'date',options:[]});
  const ids=(await mapInOrder(['2026-12-12','2026-12-16'], async (value,index)=>{
    const id=await store.contacts.createContact(1,{name:'Member '+index,externalId:'renewal-'+index,metadata:{role:'User'}});
    await store.contacts.saveProfile(1,id,{}, {}, {[renewal.id]:value});
    return id;
  }));
  const campaign=(await store.outbound.save(workspace,1,undefined,{name:'Renewal reminder',channel:'in-app',segmentId:'all-users',
    body:'Your renewal is next week.',runtime:{mode:'ongoing',anniversary:{attributeId:renewal.id,daysBefore:7}}})).message;
  const date=value=>Date.parse(value+'T12:00:00Z');
  await store.outbound.send(workspace,1,campaign.id,{revision:campaign.revision,eligible:2},date('2026-12-01'));
  for(const day of ['2026-12-04','2026-12-05','2026-12-08','2026-12-09']) {
    await store.outbound.deliverInApp(date(day));
    const received = (await store.list(1,1)).map(row=>row.contactId).sort();
    const expected = day==='2026-12-04' ? [] : day==='2026-12-09' ? ids : ids.slice(0,1);
    assert.deepEqual(received,expected);
  }
});

test('OUT-013 identifies the failing audience rule and retains a prior recipient result', async () => {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const workspace=await store.accounts.workspaceFor(1,1);
  const id=await store.contacts.createContact(1,{name:'Pat',store:'Acme',email:'pat@example.test',externalId:'pat',metadata:{role:'User'}});
  const segment=await store.contactSearch.save(workspace,1,undefined,{name:'Acme users',filter:{match:'all',rules:[
    {field:'company:name',operator:'is',value:'Acme'}, {field:'contact:role',operator:'is',value:'User'},
  ]}});
  const campaign=(await store.outbound.save(workspace,1,undefined,{name:'Hello from Acme',channel:'in-app',segmentId:segment.id,body:'Hello.'})).message;
  await store.outbound.send(workspace,1,campaign.id,{revision:campaign.revision,eligible:1},1000);
  await store.outbound.deliverInApp(1000);
  await store.contacts.saveProfile(1,id,{store:'Other'}, {}, {});
  const report=await store.outbound.diagnose(workspace,1,{reference:'pat@example.test',segmentId:segment.id,channel:'in-app',campaignId:campaign.id},2000);
  assert.equal(report.matched,false);
  assert.deepEqual(report.rules.map(rule=>rule.matched),[false,true]);
  assert.match(report.rules[0].label,/Company name/i);
  assert.equal((await report.previous).state,'sent');
});

test('OUT-021 preserves distinct recipient exclusions in review and campaign results', async () => {
  const store = await openStore(':memory:', { username: 'admin', name: 'Test Agent' }, false, { emailMode: 'demo' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  for (const [name, email, status] of [
    ['Bounced account', 'bounce@example.test', { hasHardBounced: true }],
    ['Opted out', 'opt-out@example.test', { unsubscribedFromEmails: true }],
    ['Eligible account', 'eligible@example.test', {}],
  ]) await store.contacts.createContact(1, { name, email, metadata: { role: 'Lead', ...status } });
  const draft = (await store.outbound.save(workspace, 1, undefined, {
    name: 'Weekly news', channel: 'email', segmentId: 'all-leads', subject: 'Update', body: 'See what is new.',
  })).message;
  const preview = await store.outbound.preview(workspace, 1, draft);
  const reasons = rows => rows.map(row => [row.name, row.reason]);
  const expected = [['Bounced account', 'Previous hard bounce'], ['Opted out', 'Unsubscribed']];
  assert.deepEqual(reasons(preview.excluded), expected);
  assert.equal(preview.eligible, 1);
  const launched = await store.outbound.send(workspace, 1, draft.id, { revision: draft.revision, eligible: 1 });
  assert.equal(launched.message.skipped, 2);
  assert.deepEqual(reasons(launched.excluded), expected);
  const claim = await store.outbound.claimEmail(Date.now());
  assert.equal(claim.address, 'eligible@example.test');
  assert.equal(await store.outbound.claimEmail(Date.now()), null);
  assert.deepEqual(reasons((await store.outbound.read(workspace, 1, draft.id)).excluded), expected);
});
