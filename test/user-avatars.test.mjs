import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from '../store.mjs';
import { helpPage } from '../help-page.mjs';
import { helpDomainLinks, helpDomainRequest } from '../help-domains.mjs';
import { isAllowedIntercomAssetUrl, isAllowedIntercomAvatarUrl } from '../intercom-client.mjs';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const TINY_PNG_2 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('user avatars support account-wide defaults, workspace overrides, validation, and propagate across Desk, Messenger, Help Center, and contacts', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner', email: 'alex@shop.example' }, false, {});
  const invite = await store.accounts.invite(1, 'sam@shop.example', 'Sam Agent');
  const sam = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  const secondWs = await store.accounts.createWorkspace('Second Brand', 1);
  const ws1 = await store.accounts.workspaceById(1);

  // Validation rejects invalid payloads
  await assert.rejects(() => store.userAvatars.saveAccount(1, { type: 'image/png', encoded: Buffer.from('not a png').toString('base64') }), { status: 400 });
  await assert.rejects(() => store.userAvatars.saveAccount(1, { type: 'image/jpeg', encoded: TINY_PNG.toString('base64') }), { status: 400 });

  // Account-wide avatar appears in both workspaces
  const savedGlobal = await store.userAvatars.saveAccount(1, { type: 'image/png', encoded: TINY_PNG.toString('base64') });
  assert.match(savedGlobal.avatarUrl, /^\/api\/account\/avatar\?v=g1$/);
  assert.equal((await store.accounts.members(1)).find(m => m.id === 1).avatarUrl, '/api/workspaces/1/avatars/1?v=g1');
  assert.equal((await store.accounts.members(secondWs.id)).find(m => m.id === 1).avatarUrl, `/api/workspaces/${secondWs.id}/avatars/1?v=g1`);
  assert.equal((await store.accounts.members(1)).find(m => m.id === sam.id).avatarUrl, undefined);

  // Workspace-specific override applies only in workspace 2
  const wsInfo = await store.userAvatars.saveWorkspace(secondWs.id, 1, 1, { type: 'image/png', encoded: TINY_PNG_2.toString('base64') });
  assert.equal(wsInfo.hasGlobal, true);
  assert.equal(wsInfo.hasWorkspace, true);
  assert.equal(wsInfo.avatarUrl, `/api/workspaces/${secondWs.id}/avatars/1?v=w1`);
  assert.equal((await store.accounts.members(1)).find(m => m.id === 1).avatarUrl, '/api/workspaces/1/avatars/1?v=g1');
  assert.equal((await store.accounts.members(secondWs.id)).find(m => m.id === 1).avatarUrl, `/api/workspaces/${secondWs.id}/avatars/1?v=w1`);
  assert.ok((await store.userAvatars.readImage(secondWs.id, 1, 'effective')).content.equals(TINY_PNG_2));
  assert.ok((await store.userAvatars.readImage(1, 1, 'effective')).content.equals(TINY_PNG));

  // Removing workspace override falls back to global avatar
  const afterRemoveWs = await store.userAvatars.removeWorkspace(secondWs.id, 1, 1);
  assert.equal(afterRemoveWs.hasWorkspace, false);
  assert.equal(afterRemoveWs.hasGlobal, true);
  assert.equal(afterRemoveWs.avatarUrl, `/api/workspaces/${secondWs.id}/avatars/1?v=g1`);

  // Conversation messages, widget session, widget team avatars, tickets, and contact avatarUrl
  const { conversation, token } = await store.startChat(1, {
    name: 'Jamie Customer', email: 'jamie@shop.example', message: 'Need help',
  });
  await store.contacts.saveProfile(1, conversation.contactId, {}, { avatarUrl: 'https://cdn.example.com/jamie.png' }, {});
  await store.addReply(1, conversation.id, 1, 'agent', 'On it!');

  const listRow = (await store.list(1, 1)).find(row => row.id === conversation.id);
  assert.equal(listRow.avatarUrl, 'https://cdn.example.com/jamie.png');
  const thread = await store.conversation(1, conversation.id, 1);
  assert.equal(thread.avatarUrl, 'https://cdn.example.com/jamie.png');
  const agentMsg = thread.messages.find(m => m.sender === 'agent');
  assert.equal(agentMsg.authorAvatarUrl, '/api/workspaces/1/avatars/1?v=g1');

  const widget = await store.widgetSession(1, token);
  const publicAgentMsg = (await widget.thread).messages.find(m => m.sender === 'agent');
  assert.equal(publicAgentMsg.authorAvatar, `/api/widget/agent-avatar?workspace=${encodeURIComponent(ws1.slug)}&id=1&v=g1`);

  const teamAvatars = await store.userAvatars.widgetTeamAvatars(ws1);
  assert.equal(teamAvatars.length, 1);
  assert.equal(teamAvatars[0].name, 'Alex Owner');
  assert.equal(teamAvatars[0].avatarUrl, `/api/widget/agent-avatar?workspace=${encodeURIComponent(ws1.slug)}&id=1&v=g1`);

  // Tickets config includes avatarUrl
  const ticketTeammate = (await store.tickets.config(1)).teammates.find(t => t.id === 1);
  assert.equal(ticketTeammate.avatarUrl, '/api/workspaces/1/avatars/1?v=g1');

  // Knowledge Base & Help Center author byline avatar (standard + custom domain)
  const center = await (await store.knowledge.catalog(1)).centers[0];
  await store.knowledge.saveCenter(1, center.id, { ...center, showAuthor: true, enabled: true });
  const group = await store.knowledge.saveGroup(1, undefined, { centerId: center.id, name: 'Basics', description: '' });
  const created = await store.knowledge.saveArticle(1, 1, undefined, {
    action: 'publish',
    kind: 'public',
    locale: 'en',
    title: 'Getting started',
    description: 'Intro',
    body: 'Hello world',
    placements: [{ centerId: center.id, collectionId: group.id }],
  });

  const kbArticle = (await store.knowledge.catalog(1)).articles.find(a => a.id === created.id);
  assert.equal(kbArticle.authorAvatarUrl, '/api/workspaces/1/avatars/1?v=g1');

  const publicData = await store.knowledge.publicContent(ws1, center.slug, { id: created.id, language: 'en' });
  const standardHtml = helpPage(ws1, publicData);
  assert.match(standardHtml, new RegExp(`src="/help/${ws1.slug}/${center.slug}/author-avatar/1\\?v=g1"`));

  const domainLinks = helpDomainLinks(ws1.slug, center.slug, { visiblePage: () => true, visibleImage: () => true });
  const mappedHtml = helpPage(ws1, { ...publicData, domainLinks });
  assert.match(mappedHtml, /src="\/author-avatar\/1-g1"/);
  assert.deepEqual(helpDomainRequest('/author-avatar/1-g1'), { path: '/author-avatar/1-g1', media: undefined, authorAvatar: 1 });
});

test('Messenger team avatars list this workspace\'s recent chat repliers first', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bettercom-team-avatars-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'desk.sqlite');
  const store = await openStore(path, { username: 'owner', name: 'Alex Owner' }, false, {});
  const db = new DatabaseSync(path);
  t.after(() => db.close());
  const workspace = await store.accounts.workspaceById(1);
  const other = await store.accounts.createWorkspace('Other Brand', 1);
  const people = {};
  for (const name of ['Blake', 'Casey', 'Drew', 'Emery', 'Finley']) {
    const invite = await store.accounts.invite(1, `${name.toLowerCase()}@shop.example`, name);
    people[name] = (await store.accounts.acceptInvitation(invite.token, null, null)).user.id;
  }
  for (const id of [1, ...Object.values(people)])
    await store.userAvatars.saveAccount(id, { type: 'image/png', encoded: TINY_PNG.toString('base64') });

  const ago = days => new Date(Date.now() - days * 86_400_000).toISOString();
  const chat = async (ws, email) => (await store.startChat(ws, { name: 'Customer', email, message: 'Hello' })).conversation.id;
  /** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>['conversation']} conversation */
  async function reply(ws, conversation, user, sender, at) {
    await store.addReply(ws, conversation, user, sender, 'Reply');
    db.prepare('UPDATE messages SET created_at = ? WHERE conversation_id = ? AND author_id = ?').run(at, conversation, user);
  }

  // Blake replied 40 days ago in a chat the customer wrote in again today.
  const stale = await chat(1, 'stale@shop.example');
  await reply(1, stale, people.Blake, 'agent', ago(40));
  await reply(1, await chat(1, 'casey@shop.example'), people.Casey, 'agent', ago(2));
  await reply(1, await chat(1, 'drew@shop.example'), people.Drew, 'agent', ago(1 / 24));
  await reply(1, await chat(1, 'emery@shop.example'), people.Emery, 'note', ago(0));
  const email = await chat(1, 'finley@shop.example');
  await reply(1, email, people.Finley, 'agent', ago(0));
  db.prepare("UPDATE conversations SET channel = 'email' WHERE id = ?").run(email);
  // The owner's only recent chat reply is in another workspace.
  await reply(other.id, await chat(other.id, 'other@shop.example'), 1, 'agent', ago(0));
  // An old conversation nobody has touched since: its reply can't be recent.
  const old = await chat(1, 'old@shop.example');
  await reply(1, old, people.Blake, 'agent', ago(90));
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(ago(90), old);

  assert.deepEqual((await store.userAvatars.widgetTeamAvatars(workspace)).map(member => member.name), ['Drew', 'Casey', 'Alex Owner']);
  assert.deepEqual((await store.userAvatars.widgetTeamAvatars(other)).map(member => member.name), ['Alex Owner']);
});

test('Intercom asset/avatar allowlist and bundle teammate avatar import match by email and are idempotent', async () => {
  assert.ok(isAllowedIntercomAssetUrl('https://static.intercomassets.com/avatars/12345/square_128/pic.png'));
  assert.ok(isAllowedIntercomAvatarUrl('https://lh3.googleusercontent.com/a/photo'));
  assert.ok(isAllowedIntercomAvatarUrl('https://secure.gravatar.com/avatar/abc'));
  assert.equal(isAllowedIntercomAvatarUrl('https://evil.example.com/avatar.png'), null);
  assert.equal(isAllowedIntercomAvatarUrl('http://127.0.0.1/avatar.png'), null);

  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Rivera', email: 'alex@example.com' }, false, {});
  // Display name differs from Intercom admin name, but email matches!
  const invite = await store.accounts.invite(1, 'morgan@example.com', 'M. Lee');
  const morgan = (await store.accounts.acceptInvitation(invite.token, null, null)).user;
  const workspace = await store.accounts.workspaceFor(1, 1);

  const bundle = {
    source: 'intercom-test',
    admins: [
      { id: 'a1', name: 'Alex R.', email: 'alex@example.com', avatarData: { type: 'image/png', encoded: TINY_PNG.toString('base64') } },
      { id: 'a2', name: 'Morgan Lee', email: 'morgan@example.com', avatarData: { type: 'image/png', encoded: TINY_PNG_2.toString('base64') } },
      { id: 'a3', name: 'Unmatched Person', email: 'ghost@example.com', avatarData: { type: 'image/png', encoded: TINY_PNG.toString('base64') } },
    ],
  };

  const first = await store.intercomImport.runBundleImport(workspace, 1, { bundle });
  assert.equal(first.state, 'completed');
  assert.deepEqual(first.summary.teammateAvatars, { created: 2, updated: 0, skipped: 1, failed: 0 });
  assert.ok((await store.userAvatars.readImage(1, 1, 'effective')).content.equals(TINY_PNG));
  assert.ok((await store.userAvatars.readImage(1, morgan.id, 'effective')).content.equals(TINY_PNG_2));

  // Idempotent re-run skips unchanged photos
  const second = await store.intercomImport.runBundleImport(workspace, 1, { bundle });
  assert.deepEqual(second.summary.teammateAvatars, { created: 0, updated: 0, skipped: 3, failed: 0 });
});

test('HTTP avatar API, permissions, widget endpoint, Help Center endpoint, Desk bundle, and Intercom API avatar import work end-to-end', async () => {
  let mockOrigin;
  const mockIntercom = http.createServer((req, res) => {
    const url = new URL(req.url, mockOrigin);
    if (url.pathname === '/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'adm_1', name: 'Alex Rivera', app: { id_code: 'shop123', name: 'Example', region: 'us' } }));
      return;
    }
    if (url.pathname === '/admins') {
      // Matches Intercom v2.11: GET /admins omits `avatar`, while GET /admins/:id returns `avatar.image_url`.
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        type: 'admin.list',
        admins: [
          { type: 'admin', id: 'adm_1', name: 'Alex', email: 'alex@example.com' },
          { type: 'admin', id: 'adm_2', name: 'Taylor Support', email: 'taylor@example.com' },
        ],
      }));
      return;
    }
    if (url.pathname === '/admins/adm_1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        type: 'admin', id: 'adm_1', name: 'Alex', email: 'alex@example.com',
        avatar: { image_url: `${mockOrigin}/avatars/dan.png` },
      }));
      return;
    }
    if (url.pathname === '/admins/adm_2') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        type: 'admin', id: 'adm_2', name: 'Taylor Support', email: 'taylor@example.com',
        avatar: { image_url: `${mockOrigin}/assets/default-avatars/admins/128.png` },
      }));
      return;
    }
    if (url.pathname === '/avatars/dan.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(TINY_PNG);
      return;
    }
    res.writeHead(404).end();
  });
  mockIntercom.listen(0, '127.0.0.1');
  await once(mockIntercom, 'listening');
  mockOrigin = `http://127.0.0.1:${mockIntercom.address().port}`;

  const child = spawn(process.execPath, ['server.mjs'], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner',
      SUPPORT_USER_EMAIL: 'alex@example.com',
      SUPPORT_AGENT_NAME: 'Alex Rivera',
      SUPPORT_PASSWORD: 'test-owner-password-1234567890',
      SUPPORT_INTERCOM_API_BASE: mockOrigin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const origin = await new Promise((resolve, reject) => {
    let stdout = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
      const match = /at (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout);
      if (match) resolve(match[1]);
    });
    child.once('exit', code => reject(new Error(`Server exited early (${code}): ${stderr}`)));
  });

  async function req(path, { method = 'GET', cookie = '', body } = {}) {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const setCookie = res.headers.get('set-cookie')?.split(';', 1)[0] || '';
    const ct = res.headers.get('content-type') || '';
    const data = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, cookie: setCookie, headers: res.headers };
  }

  try {
    // Sign in as owner using email
    const login = await req('/api/login', { method: 'POST', body: { email: 'alex@example.com', password: 'test-owner-password-1234567890' } });
    assert.equal(login.status, 200);
    const ownerCookie = login.cookie;

    // Invite a second teammate (non-owner) using email
    const invited = await req('/api/workspaces/1/invitations', {
      method: 'POST', cookie: ownerCookie,
      body: { email: 'taylor@example.com', name: 'Taylor Support', role: 'member', seat: 'full' },
    });
    assert.equal(invited.status, 201);
    const accepted = await req('/api/invitations/accept', {
      method: 'POST',
      body: { token: invited.data.token, password: 'member-password-1234567890' },
    });
    assert.equal(accepted.status, 200);
    const memberCookie = accepted.cookie;
    const memberId = accepted.data.user.id;

    // Non-owner cannot modify owner's avatar
    const forbidden = await req('/api/workspaces/1/avatars/1', {
      method: 'PUT', cookie: memberCookie,
      body: { image: { type: 'image/png', encoded: TINY_PNG.toString('base64') }, scope: 'workspace' },
    });
    assert.equal(forbidden.status, 403);

    // Owner imports teammate avatars from mock Intercom API (skips default placeholder for Taylor!)
    const started = await req('/api/workspaces/1/intercom-import/api', {
      method: 'POST', cookie: ownerCookie,
      body: {
        token: 'dG9rOm1vY2t0b2tlbg==',
        region: 'us',
        selected: {
          teammateAvatars: true, teams: false, tags: false, attributes: false, companies: false,
          contacts: false, contactNotes: false, contactEvents: false, segments: false, conversations: false,
          knowledgeBase: false, internalArticles: false, macros: false, sequences: false,
          outbound: false, workflows: false, tickets: false, branding: false,
        },
      },
    });
    assert.equal(started.status, 202);
    const jobId = started.data.job.id;
    let job = started.data.job;
    for (let i = 0; i < 40 && job.state === 'running'; i++) {
      await new Promise(r => setTimeout(r, 50));
      job = (await req(`/api/workspaces/1/intercom-import/jobs/${jobId}`, { cookie: ownerCookie })).data.job;
    }
    assert.equal(job.state, 'completed');
    assert.deepEqual(job.summary.teammateAvatars, { created: 1, updated: 0, skipped: 0, failed: 0 });

    // Session & account profile expose owner's avatar URL, and image bytes match TINY_PNG
    const session = await req('/api/session', { cookie: ownerCookie });
    assert.equal(session.data.user.avatarUrl, '/api/account/avatar?v=g1');
    assert.equal(session.data.workspaces[0].userAvatarUrl, '/api/workspaces/1/avatars/1?v=g1');
    const accountProfile = await req('/api/account/profile', { cookie: ownerCookie });
    assert.equal(accountProfile.status, 200);
    assert.equal(accountProfile.data.avatarUrl, '/api/account/avatar?v=g1');

    const fetchedImg = await req(session.data.workspaces[0].userAvatarUrl, { cookie: memberCookie });
    assert.equal(fetchedImg.status, 200);
    assert.equal(fetchedImg.headers.get('content-type'), 'image/png');
    assert.ok(fetchedImg.data.equals(TINY_PNG));

    // Owner uploads a workspace photo for Taylor
    const ownerSetMember = await req(`/api/workspaces/1/avatars/${memberId}`, {
      method: 'PUT', cookie: ownerCookie,
      body: { image: { type: 'image/png', encoded: TINY_PNG_2.toString('base64') }, scope: 'workspace' },
    });
    assert.equal(ownerSetMember.status, 200);
    assert.equal(ownerSetMember.data.hasWorkspace, true);
    assert.equal(ownerSetMember.data.avatarUrl, `/api/workspaces/1/avatars/${memberId}?v=w1`);

    // Public widget config includes teamAvatars and serves agent avatar publicly
    const widgetConfig = await req('/api/widget/config?workspace=support-workspace');
    assert.equal(widgetConfig.status, 200);
    assert.equal(widgetConfig.data.teamAvatars.length, 2);
    const publicAvatar = await req(widgetConfig.data.teamAvatars[0].avatarUrl);
    assert.equal(publicAvatar.status, 200);
    assert.equal(publicAvatar.headers.get('content-type'), 'image/png');

    // Non-existent user avatar on widget returns 404
    const missingWidgetAvatar = await req('/api/widget/agent-avatar?workspace=support-workspace&id=9999');
    assert.equal(missingWidgetAvatar.status, 404);

    // Help Center author avatar route respects show_author setting
    const kbCatalog = await req('/api/workspaces/1/knowledge', { cookie: ownerCookie });
    const center = kbCatalog.data.centers[0];
    const hiddenAuthorAvatar = await req(`/help/support-workspace/${center.slug}/author-avatar/1`);
    assert.equal(hiddenAuthorAvatar.status, 404);
    await req(`/api/workspaces/1/knowledge/centers/${center.id}`, {
      method: 'PATCH', cookie: ownerCookie,
      body: { ...center, showAuthor: true, enabled: true },
    });
    const publicAuthorAvatar = await req(`/help/support-workspace/${center.slug}/author-avatar/1?v=g1`);
    assert.equal(publicAuthorAvatar.status, 200);
    assert.equal(publicAuthorAvatar.headers.get('content-type'), 'image/png');
    assert.ok(publicAuthorAvatar.data.equals(TINY_PNG));

    // Owner removes Taylor's workspace photo
    const removed = await req(`/api/workspaces/1/avatars/${memberId}?scope=workspace`, { method: 'DELETE', cookie: ownerCookie });
    assert.equal(removed.status, 200);
    assert.equal(removed.data.avatarUrl, null);

    // Desk JS asset (and /user-avatar.js) serves cleanly
    const deskJs = await req('/desk.js');
    assert.equal(deskJs.status, 200);
    const userAvatarJs = await req('/user-avatar.js');
    assert.equal(userAvatarJs.status, 200);
  } finally {
    child.kill();
    mockIntercom.close();
  }
});
