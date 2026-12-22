import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openStore } from '../store.mjs';

test('ADM-004 invites a limited Inbox teammate, enforces the seat, and revokes their workspace access', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'bettercom-teammates-'));
  const database = join(directory, 'support.sqlite');
  const owner = { username: 'owner', name: 'Manager' };
  const password = 'test-teammates-owner';
  const memberPassword = 'test-teammates-member';
  const store = await openStore(database, owner, false, {});
  const another = await store.accounts.createWorkspace('Second workspace', 1);
  const customer = async (label, message) => (await store.startChat(1, { name: label, email: `${label}@example.test`, message })).conversation.id;
  const mentioned = await customer('Alpha', 'Shared inquiry');
  const privateThread = await customer('Beta', 'Unmentioned inquiry');
  const server = spawn(process.execPath, ['server.mjs'], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOST: '127.0.0.1', PORT: '0', SUPPORT_DB: database,
      SUPPORT_USER: owner.username, SUPPORT_AGENT_NAME: owner.name, SUPPORT_PASSWORD: password } });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit');
      server.kill();
      await exit;
    }
    await rm(directory, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    let stderr = '';
    server.stderr.on('data', data => { stderr += data; });
    server.stdout.on('data', data => { const match = /http:\/\/127\.0\.0\.1:\d+/.exec(data); if (match) resolve(match[0]); });
    server.once('exit', () => reject(new Error(stderr)));
  });
  const authorization = 'Basic ' + Buffer.from(`${owner.username}:${password}`).toString('base64');
  async function request(path, { method = 'GET', body, status = 200, ownerAccess = true, cookie } = {}) {
    const headers = { Origin: base };
    if (cookie) headers.Cookie = cookie;
    else if (ownerAccess) headers.Authorization = authorization;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const result = await response.json();
    assert.equal(response.status, status, `${method} ${path} ${JSON.stringify(result)}`);
    return { result, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const main = '/api/workspaces/1';
  const second = `/api/workspaces/${another.id}`;
  const email = 'limited-teammate@example.test';
  // Teammates @mention the handle PlentyChat makes from the invited address.
  const username = 'limited-teammate';
  const name = 'Limited teammate';
  async function invite(workspace, seat) {
    return (await request(workspace + '/invitations', { method: 'POST', status: 201, body: { email, name, seat } })).result.token;
  }
  async function accept(token) {
    return request('/api/invitations/accept', { method: 'POST', ownerAccess: false, body: { token, password: memberPassword } });
  }
  const entry = await invite(main, 'limited');
  const check = await request('/api/invitations/check', { method: 'POST', ownerAccess: false, body: { token: entry } });
  assert.equal(check.result.seat, 'limited');
  const accepted = await accept(entry);
  const { id } = accepted.result.user;
  assert.equal(accepted.result.user.username, username);
  assert.equal(accepted.result.workspaces[0].seat, 'limited');
  const full = await accept(await invite(second, 'full'));
  let cookie = full.cookie;
  await request(`${main}/inbox/${mentioned}/messages`, { method: 'POST', status: 201,
    body: { kind: 'note', message: `@${username} please review` } });
  const list = await request(main + '/limited-inbox', { cookie });
  assert.deepEqual(list.result.conversations.map(row => row.id), [mentioned]);
  const opened = await request(`${main}/limited-inbox/${mentioned}`, { cookie });
  assert.equal(opened.result.messages[0].body, 'Shared inquiry');
  await request(`${main}/limited-inbox/${privateThread}`, { cookie, status: 404 });
  await request(`${main}/inbox/${mentioned}/messages`, { cookie, method: 'POST', status: 403, body: { message: 'No public reply' } });
  for (const resource of ['/contacts', '/outbound', '/reports', '/inbox']) await request(main + resource, { cookie, status: 403 });
  await request(`${main}/inbox/${mentioned}`, { method: 'PATCH', status: 400, body: { assignee: id } });
  const limitedNote = await request(`${main}/limited-inbox/${mentioned}`, { cookie, method: 'POST', status: 201, body: { note: 'Collaboration note' } });
  assert.equal(limitedNote.result.messages.at(-1).sender, 'note');
  await request(second + '/inbox', { cookie });

  const shipping = await store.inboxTeams.save(1,null,{name:'Shipping',members:[1]});
  const billing = await store.inboxTeams.save(1,null,{name:'Billing',members:[1]});
  const foreign = await store.inboxTeams.save(another.id,null,{name:'Foreign team',members:[1]});
  await store.changeConversation(1,mentioned,1,{teamId:billing.id});
  await store.changeConversation(1,privateThread,1,{teamId:shipping.id});
  const scope = `${main}/teammates/${id}/inbox-scope`;
  await request(scope,{ method:'PUT',status:400,body:{teamId:foreign.id} });
  await request(scope,{ method:'PUT',status:403,cookie,body:{teamId:shipping.id} });
  await request(scope,{ method:'PUT',body:{teamId:shipping.id} });
  assert.deepEqual((await request(main+'/limited-inbox',{cookie})).result.conversations.map(row=>row.id),[privateThread]);
  assert.deepEqual((await request(main+'/limited-inbox?q=Shared',{cookie})).result.conversations,[]);
  assert.deepEqual((await request(main+'/limited-inbox?q=Unmentioned',{cookie})).result.conversations.map(row=>row.id),[privateThread]);
  await request(`${main}/limited-inbox/${mentioned}`,{cookie,status:404});
  await request(`${main}/limited-inbox/${privateThread}`,{cookie});
  await request(main+'/limited-inbox/export',{cookie,method:'POST',status:404,body:{ids:[privateThread,mentioned]}});
  const transcript = await fetch(base+main+'/limited-inbox/export',{method:'POST',headers:{Cookie:cookie,Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({ids:[privateThread]})});
  assert.equal(transcript.status,200);
  const exported = await transcript.text();
  assert.match(exported,/Unmentioned inquiry/);
  assert.doesNotMatch(exported,/Shared inquiry|Collaboration note/);
  await request(main+'/reports/export',{cookie,method:'POST',status:403,body:{}});
  await store.changeConversation(1,privateThread,1,{teamId:billing.id});
  assert.deepEqual((await request(main+'/limited-inbox',{cookie})).result.conversations,[]);
  await request(`${main}/limited-inbox/${privateThread}`,{cookie,status:404});
  await request(scope,{method:'PUT',body:{teamId:null}});
  assert.deepEqual((await request(main+'/limited-inbox',{cookie})).result.conversations.map(row=>row.id),[mentioned]);

  await request(`${main}/teammates/${id}/revoke-sessions`, { method: 'POST', body: {} });
  await request(main + '/limited-inbox', { cookie, status: 404 });
  await request(second + '/inbox', { cookie });
  cookie = (await request('/api/login', { method: 'POST', ownerAccess: false, body: { email, password: memberPassword } })).cookie;
  await request(main + '/limited-inbox', { cookie });
  await request(`${main}/teammates/1`, { method: 'DELETE', status: 409, body: {} });
  await request(`${main}/teammates/${id}`, { method: 'DELETE', body: {} });
  await request(main + '/limited-inbox', { cookie, status: 404 });
  const stillSignedIn = await request('/api/session', { cookie });
  assert.deepEqual(stillSignedIn.result.workspaces.map(workspace => workspace.id), [another.id]);
  await request(second + '/inbox', { cookie });
  const history = await request(`${main}/inbox/${mentioned}`);
  assert.equal(history.result.messages.at(-1).body, 'Collaboration note');
  assert.equal(history.result.messages.at(-1).authorName, name);
  const audit = await request(main + '/workspace-security/audit?q=Removed+teammate+access');
  assert.equal(audit.result.rows[0].subject, name);
  assert.equal(audit.result.rows[0].actor, owner.name);
  await accept(await invite(main, 'limited'));
  await request(main + '/limited-inbox', { cookie, status: 404 });
});

test('ADM-004 offboarding clears a full teammate’s active Inbox and ticket assignments with history', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Manager' }, false, {});
  const invitation = await store.accounts.invite(1, 'departing@example.com', 'Departing agent');
  const { id: user } = (await store.accounts.acceptInvitation(invitation.token, null, null)).user;
  const team = await store.inboxTeams.save(1, null, { name: 'Support', members: [1, user] });
  const conversation = (await store.startChat(1, { name: 'Synthetic visitor', email: 'guest@example.test', message: 'Help' })).conversation.id;
  await store.changeConversation(1, conversation, 1, { teamId: team.id, assignee: user });
  const type = await store.tickets.saveType(1, { name: 'Investigation', category: 'back_office' });
  const ticket = (await store.tickets.create(1, 1, { typeId: type.id, teamId: team.id, title: 'Check the report', assigneeId: user })).ticket;
  await store.workspaceTeammates.manage(1, 1, user, true);
  const thread = await store.conversation(1, conversation, 1);
  assert.equal(thread.assignee, null);
  assert.equal(thread.events.filter(row => row.kind === 'assignment').at(-1).actorName, 'Manager');
  assert.deepEqual((await store.inboxTeams.find(1, team.id)).members, [1]);
  assert.equal((await store.tickets.detail(1, ticket.id)).ticket.assigneeId, null);
  assert.deepEqual((await store.tickets.lifecycle(1, ticket.id)).intervals.map(row => row.assignee), ['Departing agent', null]);
});
