import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.mjs';

test('ADM-009 imports a closed case and idempotent later delta with original source keys and times', async () => {
  const store=await openStore(':memory:',{username:'admin',name:'Owner'},false);
  const initial={id:'case-42',subject:'Earlier support case',status:'resolved',contact:{id:'contact-1',name:'Pat'},
    messages:[{id:'M2',sender:'agent',at:'2026-11-02T17:00:00Z',body:'Refund complete'},
      {id:'M1',sender:'customer',at:'2026-11-02T16:00:00Z',body:'Please refund'}]};
  const input=entry=>({source:'legacy',cases:[entry]});
  const first=(await store.historicalImport.run(1,input(initial))).results[0];
  assert.deepEqual([first.caseId,first.created,first.added],['case-42',true,2]);
  const later={...initial,messages:[initial.messages[1],{id:'M3',sender:'customer',at:'2026-11-03T17:00:00.000Z',body:'Thank you'}]};
  const delta=(await store.historicalImport.run(1,input(later))).results[0];
  assert.deepEqual([delta.conversationId,delta.created,delta.added,delta.skipped],[first.conversationId,false,1,1]);
  assert.equal((await store.historicalImport.run(1,input(later))).results[0].added,0);
  const thread=await store.conversation(1,first.conversationId,1);
  assert.equal(thread.status,'resolved');
  assert.deepEqual(thread.messages.map(({body,createdAt})=>[body,createdAt]),[
    ['Please refund','2026-11-02T16:00:00.000Z'],['Refund complete','2026-11-02T17:00:00.000Z'],['Thank you','2026-11-03T17:00:00.000Z'],
  ]);
  assert.deepEqual(thread.importedCases.map(({source,id})=>[source,id]),[['legacy','case-42']]);
  await assert.rejects(()=>store.historicalImport.run(1,input({...initial,messages:[{...initial.messages[0],body:'Changed content'}]})),{status:409});
  const other=await store.accounts.createWorkspace('Different organization',1);
  assert.notEqual((await store.historicalImport.run(other.id,input(initial))).results[0].conversationId,first.conversationId);
});
