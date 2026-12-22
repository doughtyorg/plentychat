import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('MSG-007 stores independent visitor and customer Home card order and headings', async () => {
  const { messengerHome, accounts } = await openStore(':memory:', { username: 'owner', name: 'Support owner' });
  const other = await accounts.createWorkspace('Separate support', 1);
  const visitor = { enabled: true, title: 'Find the answer', cards: ['help'] };
  const customer = { enabled: true, title: 'Your support home', cards: ['tickets', 'help'] };
  assert.equal((await messengerHome.widget(1, false)).enabled, false);
  assert.deepEqual(await messengerHome.save(1, { visitor, customer, revision: 0 }), { visitor, customer, revision: 1 });
  assert.deepEqual(await messengerHome.widget(1, false), visitor);
  assert.deepEqual(await messengerHome.widget(1, true), customer);
  assert.equal((await messengerHome.widget(other.id, true)).enabled, false);
  await assert.rejects(() => messengerHome.save(1, { visitor, customer, revision: 0 }), { status: 412 });
  for (const cards of [['help','help'], ['external'], []])
    await assert.rejects(() => messengerHome.save(1, { visitor: { ...visitor, cards }, customer, revision: 1 }), { status: 400 });
  assert.deepEqual(await messengerHome.widget(1, true), customer);
  await messengerHome.save(1, { visitor: { ...visitor, enabled: false }, customer, revision: 1 });
  assert.equal((await messengerHome.widget(1, false)).enabled, false);
  assert.equal((await messengerHome.widget(1, true)).enabled, true);
});

test('MSG-008 saves navigation order and direct-to-conversation landing for visitors', async () => {
  const { messengerHome } = await openStore(':memory:', {username:'owner',name:'Support owner'});
  const initial = await messengerHome.settings(1);
  // Until Home is customized it offers a new conversation and help, as Intercom's does.
  assert.deepEqual(initial.visitor.cards, ['chat','help']);
  const change = layout => ({ ...initial, visitor:{ ...initial.visitor, layout } });
  // There is no Chat tab: Home always stays in the tab bar.
  await assert.rejects(() => messengerHome.save(1,change({spaces:['help','tickets'],landing:'chat'})), {status:400});
  await assert.rejects(() => messengerHome.save(1,change({spaces:['home','help','help'],landing:'chat'})), {status:400});
  await assert.rejects(() => messengerHome.save(1,change({spaces:['home','help'],landing:'help'})), {status:400});
  const layout = {spaces:['home','help','tickets'],landing:'chat'};
  await messengerHome.save(1,change(layout));
  assert.deepEqual((await messengerHome.widget(1,false)).layout,layout);
  assert.equal((await messengerHome.widget(1,true)).layout,undefined);
});

test('MSG-008 turns layouts saved with a Chat tab into Home layouts', async () => {
  const { messengerHome } = await openStore(':memory:', {username:'owner',name:'Support owner'});
  const initial = await messengerHome.settings(1);
  const change = async (visitor, customer) => ({ visitor:{ ...initial.visitor, layout:visitor },
    customer:{ ...initial.customer, layout:customer }, revision:(await messengerHome.settings(1)).revision });
  // An editor opened before this change still sends Chat: Home takes its place, or it is dropped beside Home.
  const saved = await messengerHome.save(1, await change({spaces:['chat','help','tickets'],landing:'chat'},
    {spaces:['messages','chat','home'],landing:'home'}));
  assert.deepEqual(saved.visitor.layout, {spaces:['home','help','tickets'],landing:'chat'});
  assert.deepEqual(saved.customer.layout, {spaces:['messages','home'],landing:'home'});
  await assert.rejects(async () => messengerHome.save(1, await change({spaces:['chat','home','home'],landing:'home'})), {status:400});
});

test('MSG-008 reads Chat-tab layouts stored before Home replaced it', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { openMessengerHome } = await import('../messenger-home.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE workspace_messenger_home (workspace_id INTEGER PRIMARY KEY, config TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)`);
  const stored = { visitor:{ enabled:false, title:'', cards:['help'], layout:{ spaces:['chat','messages','help'], landing:'chat' } },
    customer:{ enabled:true, title:'Hi', cards:['chat'], layout:{ spaces:['home','chat','help'], landing:'home' } } };
  db.prepare('INSERT INTO workspace_messenger_home(workspace_id,config) VALUES(1,?)').run(JSON.stringify(stored));
  const home = openMessengerHome(db, fn => fn());
  assert.deepEqual((await home.widget(1,false)).layout, { spaces:['home','messages','help'], landing:'chat' });
  assert.deepEqual((await home.widget(1,true)).layout, { spaces:['home','help'], landing:'home' });
  // The stored settings round-trip through the editor without the Chat tab.
  const settings = await home.settings(1);
  assert.deepEqual((await home.save(1, settings)).visitor.layout, { spaces:['home','messages','help'], landing:'chat' });
});
