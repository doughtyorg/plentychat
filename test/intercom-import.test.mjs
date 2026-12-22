import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { crc32, gzipSync } from 'node:zlib';
import { openStore } from '../store.mjs';
import { migrate } from '../schema.mjs';
import { createIntercomClient, extractExportCsvFiles, isAllowedIntercomAssetUrl, resolveIntercomBaseUrl } from '../intercom-client.mjs';
import {
  convertIntercomPlaceholders,
  htmlToPlainText,
  normalizeIntercomBundle,
  parseIntercomCsvToBundle,
  recordJournal,
} from '../intercom-import.mjs';
import { openSqliteDatabase } from '../db.mjs';
import { mapInOrder } from '../in-order.mjs';
import { selfHosted } from '../edition.mjs';

// Minimal valid 1x1 PNG (67 bytes) for attachment & article image mirroring tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('Intercom image queuing upgrades an existing database without replacing its workspace', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const owner = { username: 'owner', workspaceName: 'Existing workspace' };
    migrate(db, owner);
    const latest = db.prepare('PRAGMA user_version').get().user_version;
    const before = db.prepare('SELECT id, name FROM workspaces').all();
    db.exec('DROP TABLE intercom_import_attachment_scopes; DROP TABLE intercom_import_attachments; PRAGMA user_version = 147');
    migrate(db, owner);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
    assert.deepEqual(db.prepare('SELECT id, name FROM workspaces').all(), before);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intercom_import_attachments').get().n, 0);
  } finally {
    db.close();
  }
});

test('Intercom catch-up adds the chronology and contact-merge indexes to schema 171', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const owner = { username: 'owner', workspaceName: 'Existing workspace' };
    migrate(db, owner);
    db.exec('DROP INDEX messages_conversation_created; DROP INDEX messages_conversation_human_reply; DROP INDEX contacts_workspace_merged_into; PRAGMA user_version = 171');
    migrate(db, owner);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 195);
    const index = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = ?");
    assert.ok(index.get('messages_conversation_created'));
    assert.ok(index.get('messages_conversation_human_reply'));
    assert.ok(index.get('contacts_workspace_merged_into'));
  } finally {
    db.close();
  }
});

test('Imported Intercom event history upgrades a database from the previous release', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const owner = { username: 'owner', workspaceName: 'Existing workspace' };
    migrate(db, owner);
    const latest = db.prepare('PRAGMA user_version').get().user_version;
    db.exec('DROP TABLE contact_event_unlisted; ALTER TABLE contact_events DROP COLUMN imported; PRAGMA user_version = 151');
    migrate(db, owner);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, latest);
    assert.ok(db.prepare("SELECT 1 FROM pragma_table_info('contact_events') WHERE name = 'imported'").get());
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM contact_event_unlisted').get().n, 0);
  } finally {
    db.close();
  }
});

test('Intercom helper conversions handle placeholders, HTML, URLs, and region validation', () => {
  assert.equal(
    convertIntercomPlaceholders('Hi <attribute key="user.first_name" default="there"/> from {{ app.name | fallback: "us" }} ({{ admin.name }})!'),
    'Hi {{first_name}} from {{workspace_name}} ({{agent_name}})!',
  );
  assert.equal(
    convertIntercomPlaceholders('Hello {{ user.name }}, welcome!'),
    'Hello {{customer_name}}, welcome!',
  );

  const plain = htmlToPlainText('<p>Hello <b>world</b></p><p>Line two</p>', 4000);
  assert.equal(plain.truncated, false);
  assert.match(plain.text, /Hello world/);
  assert.match(plain.text, /Line two/);

  const cut = htmlToPlainText('<p>' + 'a'.repeat(200) + '</p>', 40);
  assert.equal(cut.truncated, true);
  assert.ok(cut.text.length <= 40);

  assert.equal(resolveIntercomBaseUrl('us'), 'https://api.intercom.io');
  assert.equal(resolveIntercomBaseUrl('eu'), 'https://api.eu.intercom.io');
  assert.equal(resolveIntercomBaseUrl('au'), 'https://api.au.intercom.io');
  assert.throws(() => resolveIntercomBaseUrl('mars'), { status: 400 });
  assert.throws(() => resolveIntercomBaseUrl('us', 'https://evil.example.com'), { status: 400 });
  assert.throws(() => resolveIntercomBaseUrl('us', 'http://169.254.169.254/latest'), { status: 400 });

  // Asset URL allowlist checks
  assert.ok(isAllowedIntercomAssetUrl('https://downloads.intercomcdn.com/i/o/123/photo.png'));
  assert.equal(isAllowedIntercomAssetUrl('https://evil.example.com/photo.png'), null);
  assert.equal(isAllowedIntercomAssetUrl('http://169.254.169.254/latest/meta-data'), null);

  // GZIP & plain CSV extraction for /export/content/data
  const gz = gzipSync(Buffer.from('series_id,series_title\ns1,"Test Series"\n', 'utf8'));
  const extracted = extractExportCsvFiles(gz);
  assert.equal(extracted.length, 1);
  assert.match(extracted[0].text, /Test Series/);
});

test('Intercom CSV parser detects Macros CSV and Series Content CSV', () => {
  const macrosCsv = [
    'macro_id,macro_name,body_text',
    'm1,"Shipping update","Hi {{user.first_name}}, your order shipped!"',
    'm2,"Refund policy","Contact {{app.name}} within 30 days."',
  ].join('\n');
  const macrosBundle = parseIntercomCsvToBundle(macrosCsv, 'auto');
  assert.equal(macrosBundle.macros.length, 2);
  assert.equal(macrosBundle.macros[0].name, 'Shipping update');

  const seriesCsv = [
    'series_id,series_title,content_id,content_title,content_type,subject,body_text',
    's10,"Welcome Series",c1,"Day 1 email",email,"Welcome aboard!","Hi {{user.first_name}}, glad you joined."',
    's10,"Welcome Series",c2,"In-app check-in",post,"","Need help getting started?"',
  ].join('\n');
  const seriesBundle = parseIntercomCsvToBundle(seriesCsv, 'auto');
  assert.equal(seriesBundle.sequences.length, 1);
  assert.equal(seriesBundle.sequences[0].name, 'Welcome Series');
  assert.equal(seriesBundle.sequences[0].steps.length, 2);
  assert.equal(seriesBundle.sequences[0].steps[0].kind, 'email');
  assert.equal(seriesBundle.sequences[0].steps[1].kind, 'message');

  const rawList = normalizeIntercomBundle({
    type: 'conversation.list',
    conversations: [{ id: '42', state: 'closed' }],
  });
  assert.equal(rawList.conversations.length, 1);
  assert.equal(rawList.conversations[0].id, '42');
});

test('Intercom macro CSV imports personal replies for matched teammates and reports missing or unmatched owners', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Workspace Owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const morgan = (await store.accounts.acceptInvitation((await store.accounts.invite(1, 'morgan@old.example', 'Morgan Rivera')).token, null, null)).user;
  const riley = (await store.accounts.acceptInvitation((await store.accounts.invite(1, 'riley@old.example', 'Riley Singh')).token, null, null)).user;
  const csv = [
    'id,name,body_plain_text,body_markdown,body_html,visibility,owner,owner_email',
    'm1,Tracking,The shared reply,,,Everyone,Morgan Rivera,',
    'm2,Tracking,Hi {{user.first_name}} from Morgan.,,,Personal,Morgan Rivera,',
    'm3,Tracking,,**From Riley**,,Myself only,,RILEY@old.example',
    'm4,Missing owner,A missing owner reply,,,personal,,',
    'm5,Unknown owner,An unmatched reply,,,personal,Ghost Teammate,',
    'm6,Blank visibility,A reply with no visibility,,,,Morgan Rivera,',
  ].join('\n');
  const imported = await store.intercomImport.runBundleImport(workspace, 1, { csv });
  assert.deepEqual(imported.summary.savedReplies, { created: 3, updated: 0, skipped: 3, failed: 0, unmatchedOwners: 2 });
  assert.match(imported.warnings[0], /Missing owner.*m4.*personal owner/);
  assert.match(imported.warnings[1], /Unknown owner.*m5.*personal owner/);
  assert.match(imported.warnings[2], /Blank visibility.*m6.*visibility/);
  assert.deepEqual((await store.savedReplies.list(1, 1)).map(reply => [reply.ownerId, reply.body]), [[null, 'The shared reply']]);
  assert.deepEqual((await store.savedReplies.list(1, morgan.id)).map(reply => [reply.ownerId, reply.body]), [
    [null, 'The shared reply'], [morgan.id, 'Hi {{first_name}} from Morgan.'],
  ]);
  assert.deepEqual((await store.savedReplies.list(1, riley.id)).map(reply => [reply.ownerId, reply.body]), [
    [null, 'The shared reply'], [riley.id, '**From Riley**'],
  ]);
});

test('paired Intercom macro CSVs match missing owners by ID or unique title and creation date', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Workspace Owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const morgan = (await store.accounts.acceptInvitation((await store.accounts.invite(1, 'morgan@old.example', 'Morgan Rivera')).token, null, null)).user;
  const riley = (await store.accounts.acceptInvitation((await store.accounts.invite(1, 'riley@old.example', 'Riley Singh')).token, null, null)).user;
  assert.ok(await store.accounts.setEmail(riley.id, 'receipts@support.example'));
  const csv = [
    'id,name,body_plain_text,visibility,created_at,owner_username',
    'id-match,Renamed macro,Original content,personal,2026-11-01T12:00:00Z,',
    'a,Tracking,Morgan’s tracking reply,personal,2026-11-04T15:00:00Z,',
    'b,Tracking,Riley’s tracking reply,personal,2026-11-04T18:00:00Z,',
    'c,Date-only report,Owner matched by date,personal,2026-11-05T15:00:00Z,',
    'd,Unique title,Owner matched by title,personal,,',
    'e,Existing owner,Keep the content owner,personal,,morgan',
    'f,Tracking,Shared tracking reply,Everyone,,',
  ].join('\n');
  const usageCsv = [
    'Macro ID,Title,Usage,Content,Owner,Date created,Visibility,Teams,Available in,Last used',
    'id-match,Old macro title,2,Usage copy,Riley Singh,2026-11-01,Personal,,Inbox,',
    ',Tracking,8,Usage copy,Morgan Rivera,2026-11-04T15:00:00Z,Personal,,Inbox,',
    ',TRACKING,4,Usage copy,Riley Singh,2026-11-04T18:00:00Z,Personal,,Inbox,',
    ',Date-only report,1,Usage copy,RECEIPTS@SUPPORT.EXAMPLE,2026-11-05,Personal,,Inbox,',
    ',Unique title,1,Usage copy,@morgan,,Personal,,Inbox,',
    ',Existing owner,1,Usage copy,Riley Singh,,Personal,,Inbox,',
    ',Tracking,100,Other usage copy,Workspace Owner,,Everyone,,Inbox,',
    ',Only in usage export,1,Usage copy,Workspace Owner,,Personal,,Inbox,',
  ].join('\n');
  const imported = await store.intercomImport.runBundleImport(workspace, 1, { csv, usageCsv });
  assert.deepEqual(imported.summary.savedReplies, { created: 7, updated: 0, skipped: 0, failed: 0, unmatchedOwners: 0 });
  assert.deepEqual((await store.savedReplies.list(1, 1)).map(reply => [reply.title, reply.body]), [['Tracking', 'Shared tracking reply']]);
  assert.deepEqual((await store.savedReplies.listPersonal(1)).map(reply => [reply.ownerId, reply.body]), [
    [riley.id, 'Owner matched by date'], [morgan.id, 'Keep the content owner'], [riley.id, 'Original content'],
    [morgan.id, 'Morgan’s tracking reply'], [riley.id, 'Riley’s tracking reply'], [morgan.id, 'Owner matched by title'],
  ]);
  const repeated = await store.intercomImport.runBundleImport(workspace, 1, { csv, usageCsv });
  assert.equal(repeated.summary.savedReplies.created, 0);
  assert.equal(repeated.summary.savedReplies.updated, 7);
});

test('paired Intercom macro CSVs report ambiguous rows, missing usage data and unmatched teammates', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Workspace Owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const other = await store.accounts.createWorkspace('Other workspace', 1);
  const join = async (workspaceId, username, name) =>
    (await store.accounts.acceptInvitation((await store.accounts.invite(workspaceId, `${username}@old.example`, name)).token, null, null)).user;
  await join(1, 'morgan', 'Morgan Rivera');
  const otherMorgan = await join(1, 'morgan-2', 'Morgan Rivera');
  assert.ok(await store.accounts.setEmail(otherMorgan.id, 'morgan-2@support.example'));
  await join(other.id, 'outside', 'Outside Agent');
  const csv = [
    'id,name,body_plain_text,visibility,created_at',
    'a,Duplicate title,Body A,personal,2026-11-04T01:30:00Z',
    'b,Duplicate title,Body B,personal,2026-11-04T03:30:00Z',
    'c,Missing usage row,Body C,personal,',
    'd,Unmatched workspace owner,Body D,personal,',
    'e,Duplicate teammate name,Body E,personal,',
    'f,Conflicting creation date,Body F,personal,2026-11-04T01:30:00Z',
    'g,Blank usage owner,Body G,personal,',
    'h,Conflicting usage ID,Body H,personal,',
    'email,Conflicting account email,Body email,personal,',
    'i,Usage row is shared,Body I,personal,',
    'j,Duplicate usage ID,Body J,personal,',
    'k,First duplicate content ID,Body K,personal,',
    'k,Second duplicate content ID,Body L,personal,',
    ',Unlinked duplicate usage ID,Body M,personal,',
  ].join('\n');
  const usageCsv = [
    'ID,Name,Visibility,Created at,Owner',
    ',Duplicate title,Personal,2026-11-04,@morgan',
    ',Unmatched workspace owner,Personal,,Outside Agent',
    ',Duplicate teammate name,Personal,,Morgan Rivera',
    ',Conflicting creation date,Personal,2026-11-05,@morgan',
    ',Blank usage owner,Personal,,',
    'other,Conflicting usage ID,Personal,,@morgan',
    ',Conflicting account email,Personal,,morgan-2@unrelated.example',
    'i,Usage row is shared,Everyone,,@morgan',
    'j,Duplicate usage ID,Personal,,@morgan',
    'j,Duplicate usage ID,Personal,,@morgan-2',
    ',First duplicate content ID,Personal,,@morgan',
    ',Second duplicate content ID,Personal,,@morgan-2',
    'not-in-content,Unlinked duplicate usage ID,Personal,,@morgan',
    'not-in-content,Another usage title,Personal,,@morgan-2',
  ].join('\n');
  const imported = await store.intercomImport.runBundleImport(workspace, 1, { csv, usageCsv });
  assert.deepEqual(imported.summary.savedReplies, { created: 0, updated: 0, skipped: 14, failed: 0, unmatchedOwners: 14 });
  for (const warning of [/Duplicate title.*\(a\).*multiple rows/, /Duplicate title.*\(b\).*multiple rows/,
    /Missing usage row.*no matching personal macro/, /Unmatched workspace owner.*unique active teammate/,
    /Duplicate teammate name.*unique active teammate/, /Conflicting creation date.*no matching personal macro/,
    /Blank usage owner.*has no owner/, /Conflicting usage ID.*no matching personal macro/, /Conflicting account email.*unique active teammate/,
    /Usage row is shared.*no matching personal macro/, /Duplicate usage ID.*multiple rows/,
    /First duplicate content ID.*multiple rows/, /Second duplicate content ID.*multiple rows/, /Unlinked duplicate usage ID.*multiple rows/]) {
    assert.ok(imported.warnings.some(note => warning.test(note)), String(warning));
  }
  assert.deepEqual(await store.savedReplies.list(1, 1), []);
  assert.deepEqual(await store.savedReplies.listPersonal(1), []);
  assert.deepEqual(await store.savedReplies.listPersonal(other.id), []);
});

test('macro usage CSV validation rejects unrelated or incomplete file pairs before starting a job', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Workspace Owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const csv = 'id,name,body_plain_text,visibility\n1,Shipping,A reply,Personal';
  const usageCsv = 'Title,Visibility,Owner\nShipping,Personal,Workspace Owner';
  const run = input => store.intercomImport.runBundleImport(workspace, 1, input);
  await assert.rejects(() => run({ csv, usageCsv: csv }), /needs Title \(or Name\), Owner, and Visibility/);
  await assert.rejects(() => run({ csv: 'id,name,body_plain_text\n1,Shipping,A reply', usageCsv }), /content CSV needs a visibility/);
  await assert.rejects(() => run({ csv: 'series_title,content_title\nWelcome,Day 1', usageCsv }), /alongside a macro content CSV/);
  await assert.rejects(() => run({ bundle: { macros: [] }, usageCsv }), /alongside a macro content CSV/);
  assert.deepEqual(await store.intercomImport.list(1), []);
});

test('Intercom JSON macro ownership is workspace-scoped and reimport preserves reply visibility', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Workspace Owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const otherWorkspace = await store.accounts.createWorkspace('Separate workspace', 1);
  const teammate = async (workspaceId, username, name) =>
    (await store.accounts.acceptInvitation((await store.accounts.invite(workspaceId, `${username}@old.example`, name)).token, null, null)).user;
  const morgan = await teammate(1, 'morgan', 'Morgan Rivera');
  await teammate(1, 'other-morgan', 'Morgan Rivera');
  const riley = await teammate(1, 'riley', 'Riley Singh');
  const former = await teammate(1, 'former', 'Former Teammate');
  const foreign = await teammate(otherWorkspace.id, 'foreign', 'Foreign Teammate');
  await store.workspaceTeammates.manage(1, 1, former.id, true);
  const existing = await store.savedReplies.create(1, riley.id, 'Existing Riley reply', 'Keep the original.');
  const admins = [{ id: 'adm-42', email: 'morgan@old.example', name: 'Morgan Rivera' }];
  const run = macros => store.intercomImport.runBundleImport(workspace, 1, { bundle: { admins, macros } });
  const macro = (id, metadata) => ({ id, name: id, body_text: 'Original macro body', visible_to: 'personal', ...metadata });
  const matched = macro('Named teammate via source admin ID', { owner_id: 'adm-42' });
  const elsewhere = macro('Owner belongs to another workspace', { owner_email: 'foreign@old.example' });
  const collision = macro('Existing Riley reply', { owner: { username: 'riley' } });
  const priorShared = { id: 'previously-shared', name: 'Previously shared', body_text: 'Shared copy' };
  const job = await run([matched, collision, priorShared, elsewhere,
    macro('Ambiguous display name', { owner: 'Morgan Rivera' }),
    macro('Conflicting owner data', { owner: { username: 'morgan', name: 'Riley Singh' } }),
    macro('Email prefix with a different name', { owner: { email: 'morgan@another.example', name: 'Alyssa Baker' } }),
    macro('Former teammate', { owner_username: 'former' }),
    macro('Unmapped numeric owner ID', { owner_id: morgan.id }),
  ]);
  assert.deepEqual(job.summary.savedReplies, { created: 2, updated: 0, skipped: 7, failed: 0, unmatchedOwners: 6 });
  assert.equal(job.warnings.length, 7);
  assert.deepEqual((await store.savedReplies.list(1, 1)).map(reply => reply.title), [priorShared.name]);
  const imported = (await store.savedReplies.listPersonal(1)).find(reply => reply.title === matched.name);
  assert.equal(imported.ownerId, morgan.id);
  assert.deepEqual(await store.savedReplies.listPersonal(otherWorkspace.id), []);

  const invite = await store.accounts.invite(1, foreign.email, foreign.name);
  assert.ok(await store.accounts.acceptInvitation(invite.token, foreign.id, null));
  const repeated = await run([{ ...matched, body_text: 'Updated private text' }, elsewhere, collision,
    { ...priorShared, visible_to: 'personal', owner_username: 'morgan', body_text: 'Private text for the previously shared macro' },
  ]);
  assert.deepEqual(repeated.summary.savedReplies, { created: 1, updated: 1, skipped: 2, failed: 0, unmatchedOwners: 0 });
  assert.ok(repeated.warnings.some(note => note.includes('Previously shared') && note.includes('different owner or visibility')));
  assert.equal((await store.savedReplies.read(1, imported.id, morgan.id)).body, 'Updated private text');
  assert.equal((await store.savedReplies.read(1, existing.id, riley.id)).body, 'Keep the original.');
  assert.equal((await store.savedReplies.listPersonal(1)).find(reply => reply.title === elsewhere.name).ownerId, foreign.id);

  const withoutOwner = await run([{ id: matched.id, name: matched.name, body_text: 'Do not publish this' }]);
  assert.equal(withoutOwner.summary.savedReplies.skipped, 1);
  assert.match(withoutOwner.warnings[0], /different owner or visibility/);
  assert.deepEqual((await store.savedReplies.list(1, 1)).map(reply => [reply.title, reply.body]), [[priorShared.name, priorShared.body_text]]);
  assert.equal((await store.savedReplies.read(1, imported.id, morgan.id)).body, 'Updated private text');
});

test('Full Intercom bundle import migrates every entity cleanly and is idempotent on re-run', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, { emailMode: 'demo', from: 'support@acme.example' });
  const workspace = await store.accounts.workspaceFor(1, 1);

  const bundle = {
    source: 'intercom-prod',
    admins: [{ id: 'adm_1', name: 'Alex Owner', email: 'owner@acme.test' }, { id: 'adm_2', name: 'Jordan Agent', email: 'jordan@acme.test' }],
    teams: [{ id: 'team_1', name: 'VIP Support', admin_ids: ['adm_1'] }],
    tags: [{ id: 'tag_1', name: 'VIP' }, { id: 'tag_2', name: 'Billing' }],
    data_attributes: [
      { id: 'da_1', model: 'contact', name: 'plan_tier', label: 'Plan tier', data_type: 'string', custom: true, options: ['Starter', 'Pro', 'Enterprise'] },
      { id: 'da_2', model: 'conversation', name: 'issue_area', label: 'Issue area', data_type: 'string', custom: true },
    ],
    companies: [
      {
        id: 'co_1',
        company_id: 'acme-corp',
        name: 'Acme Corp',
        plan: { name: 'Enterprise' },
        website: 'acme.example',
        industry: 'Software',
        size: 120,
        monthly_spend: 499.5,
        session_count: 85,
        remote_created_at: 1735689600,
      },
    ],
    contacts: [
      {
        id: 'cnt_1',
        external_id: 'usr_900',
        role: 'user',
        name: 'Taylor Customer',
        email: 'taylor@acme.example',
        phone: '+14155550101',
        browser: 'Chrome',
        os: 'macOS',
        location: { country: 'United States', region: 'California', city: 'San Francisco' },
        unsubscribed_from_emails: false,
        signed_up_at: 1735689600,
        last_seen_at: 1762000000,
        companies: { data: [{ id: 'co_1' }] },
        tags: { data: [{ id: 'tag_1' }] },
        custom_attributes: { plan_tier: 'Enterprise', seats_used: 14 },
        notes: [{ id: 'note_1', body: '<p>Key renewal in Q4</p>', created_at: 1762000100, author: { id: 'adm_2', name: 'Jordan Agent' } }],
      },
      {
        id: 'cnt_2',
        role: 'lead',
        name: 'Morgan Lead',
        email: 'morgan@prospect.example',
      },
    ],
    events: [
      { event_name: 'first_order', created_at: 1762100200, user_id: 'usr_900', metadata: { plan: 'Enterprise', amount: 499 } },
    ],
    segments: [{ id: 'seg_vip', name: 'VIP Accounts', tag: 'VIP' }],
    conversations: [
      {
        id: 'conv_101',
        state: 'closed',
        priority: 'priority',
        team_assignee_id: 'team_1',
        admin_assignee_id: 'adm_1',
        created_at: 1762100000,
        updated_at: 1762100900,
        contacts: { contacts: [{ id: 'cnt_1' }] },
        tags: { tags: [{ id: 'tag_2', name: 'Billing' }] },
        custom_attributes: { issue_area: 'Invoices' },
        conversation_rating: { rating: 5, remark: 'Fast and helpful!', created_at: 1762101000 },
        source: {
          id: 'src_1',
          subject: 'Need Q4 invoice',
          body: '<p>Hi! Could you send our Q4 invoice?</p>',
          author: { type: 'user', id: 'cnt_1', name: 'Taylor Customer' },
          attachments: [{ name: 'po.pdf', url: 'https://downloads.intercomcdn.com/po.pdf' }],
        },
        conversation_parts: {
          conversation_parts: [
            { id: 'p_1', part_type: 'note', body: '<p>Verified account in billing</p>', created_at: 1762100300, author: { type: 'admin', id: 'adm_2', name: 'Jordan Agent' } },
            { id: 'p_2', part_type: 'comment', body: '<p>Sent the invoice right over!</p>', created_at: 1762100600, author: { type: 'admin', id: 'adm_1', name: 'Alex Owner' } },
          ],
        },
      },
    ],
    help_centers: [
      { id: 'hc_1', identifier: 'main', display_name: 'Main Help' },
      { id: 'hc_2', identifier: 'developers', display_name: 'Developer Docs' },
    ],
    collections: [
      {
        id: 'col_root',
        help_center_id: 'hc_1',
        name: 'Getting Started',
        description: 'Start here',
        order: 0,
        translated_content: { es: { name: 'Primeros pasos', description: 'Empieza aquí' } },
      },
      {
        id: 'col_child',
        help_center_id: 'hc_1',
        parent_id: 'col_root',
        name: 'Billing Guides',
        description: 'Invoices and plans',
        url: 'https://help.acme.example/en/collections/987-billing-guides',
        order: 1,
      },
    ],
    articles: [
      {
        id: 'art_1',
        parent_id: 'col_child',
        default_locale: 'en',
        state: 'published',
        author_id: 'adm_1',
        url: 'https://help.acme.example/en/articles/12345-download-invoices',
        translated_content: {
          en: {
            title: 'Download your invoices',
            description: 'Where to find billing PDFs',
            body: '<h2>Invoices</h2><p>Open Settings and click Billing. See <a href="https://help.acme.example/en/collections/987-billing-guides">all billing guides</a>.</p>',
            state: 'published',
            url: 'https://help.acme.example/en/articles/12345-download-invoices',
          },
          es: {
            title: 'Descargar facturas',
            description: 'Dónde encontrar tus facturas',
            body: '<p>Abre Configuración y elige Facturación.</p>',
            state: 'published',
          },
        },
      },
      {
        id: 'art_draft',
        parent_id: 'col_child',
        default_locale: 'en',
        state: 'draft',
        title: 'Upcoming billing changes',
        body: '<p>See <a href="https://help.acme.example/en/articles/12345-download-invoices">Download your invoices</a>.</p>',
        url: 'https://help.acme.example/en/articles/99999-upcoming-changes',
      },
    ],
    internal_articles: [
      { id: 'iart_1', title: 'Refund escalation playbook', body: '<p>Escalate refunds over $500.</p>' },
    ],
    macros: [
      { id: 'mac_1', name: 'Invoice follow-up', body_text: 'Hi {{user.first_name}}, here is your invoice from {{app.name}}.' },
    ],
    sequences: [
      {
        id: 'ser_onboard',
        name: 'VIP Onboarding Series',
        trigger: { kind: 'segment', target: 'VIP Accounts' },
        stopOnReply: true,
        goal: { event: 'first_order', days: 14 },
        steps: [
          { id: 'st_1', kind: 'email', subject: 'Welcome {{user.first_name}}', body: '<p>Thanks for joining {{app.name}}!</p>', trackOpen: true },
          { id: 'st_2', kind: 'delay', amount: 2, unit: 'days' },
          { id: 'st_3', kind: 'branch', segment: 'VIP Accounts', match: 'st_4', otherwise: 'st_5' },
          { id: 'st_4', kind: 'message', body: 'Your VIP onboarding call is ready.' },
          { id: 'st_5', kind: 'tag', action: 'add', tag: 'VIP' },
        ],
      },
    ],
    outbound: [
      { id: 'out_1', name: 'Q4 Announcement', channel: 'email', segment: 'all-users', subject: 'What is new in Q4', body: '<p>Big release today!</p>' },
    ],
    workflows: [
      {
        id: 'wf_billing',
        title: 'Route billing chats',
        trigger: { event: 'first', channels: ['chat'] },
        entry: 'start',
        nodes: [
          {
            id: 'start',
            label: 'Tag and route',
            type: 'actions',
            actions: [{ kind: 'tag', tag: 'Billing' }, { kind: 'team', team: 'VIP Support' }],
            next: null,
          },
        ],
      },
    ],
    ticket_types: [
      {
        id: 'tt_1',
        name: 'Billing Request',
        category: 'customer',
        ticket_type_attributes: [
          { id: 'a1', name: 'Invoice Number', data_type: 'string', visible_on_create: true },
        ],
      },
    ],
    tickets: [
      {
        id: 'tkt_1',
        ticket_id: '501',
        ticket_type: { id: 'tt_1' },
        ticket_state: 'in_progress',
        team_assignee_id: 'team_1',
        contacts: { contacts: [{ id: 'cnt_1' }] },
        linked_objects: { data: [{ type: 'conversation', id: 'conv_101' }] },
        ticket_attributes: { _default_title_: 'Update billing entity', 'Invoice Number': 'INV-99' },
        created_at: 1762100500,
        updated_at: 1762100800,
      },
    ],
  };

  const job = await store.intercomImport.runBundleImport(workspace, 1, {
    bundle,
    options: { publishArticles: true, createRedirects: true },
  });

  assert.equal(job.state, 'completed');
  assert.equal(job.summary.teams.created, 1);
  assert.equal(job.summary.tags.created, 2);
  assert.equal(job.summary.companies.created, 1);
  assert.equal(job.summary.contacts.created, 2);
  assert.equal(job.summary.contactNotes.created, 1);
  assert.equal(job.summary.events.created, 1);
  assert.equal(job.summary.conversations.created, 1);
  assert.equal(job.summary.messages.created, 3);
  assert.equal(job.summary.helpCenters.created, 1); // 1 extra Help Center mirrored
  assert.equal(job.summary.collections.created, 2);
  assert.equal(job.summary.articles.created, 2);
  assert.equal(job.summary.internalArticles.created, 1);
  assert.equal(job.summary.redirects.created, 3); // 1 collection + 2 articles (including draft!)
  assert.equal(job.summary.savedReplies.created, 1);
  assert.equal(job.summary.sequences.created, 1);
  assert.equal(job.summary.outbound.created, 1);
  assert.equal(job.summary.workflows.created, 1);
  assert.equal(job.summary.ticketTypes.created, 1);
  assert.equal(job.summary.tickets.created, 1);

  // Verify Contact details, custom attributes, companies, tags, notes, and custom events
  const taylorId = await store.contacts.findExternal(1, 'usr_900');
  assert.ok(taylorId);
  const taylor = await store.contactProfile(1, taylorId);
  assert.equal(taylor.email, 'taylor@acme.example');
  assert.equal(taylor.store, 'Acme Corp');
  assert.equal(taylor.metadata.city, 'San Francisco');
  assert.deepEqual(taylor.metadata.tags, ['VIP']);
  assert.equal(taylor.attributes.find(a => a.label === 'Plan tier')?.value, 'Enterprise');
  assert.equal(taylor.attributes.find(a => a.label === 'seats used')?.value, 14);
  assert.equal((await taylor.notes).length, 1);
  assert.match((await taylor.notes)[0].body, /Key renewal in Q4/);
  assert.equal(taylor.events.length, 1);
  assert.equal(taylor.events[0].name, 'first_order');

  // Verify Conversation messages, internal notes, team, tags, rating, custom field, and historical case badge
  const convList = await store.list(1, 1);
  assert.equal(convList.length, 1);
  const thread = await store.conversation(1, convList[0].id, 1);
  assert.equal(thread.status, 'resolved');
  assert.equal(thread.priority, 'high');
  assert.deepEqual(thread.conversationTags.map(t => t.name), ['Billing']);
  assert.equal(thread.conversationFields.find(f => f.label === 'Issue area')?.value, 'Invoices');
  assert.deepEqual(thread.importedCases.map(({ source, id }) => [source, id]), [['intercom', 'conv_101']]);
  assert.equal(thread.messages.length, 3);
  assert.equal(thread.messages[0].sender, 'customer');
  assert.match(thread.messages[0].body, /po\.pdf/);
  assert.equal(thread.messages[1].sender, 'note');
  assert.match(thread.messages[1].body, /\[Jordan Agent\] Verified account in billing/);
  assert.equal(thread.messages[2].sender, 'agent');
  // Verify CSAT rating was imported into reports dataset
  const dataset = await store.reports.datasetConversations(
    workspace,
    Date.parse('2025-10-01T00:00:00Z'),
    Date.parse('2025-12-31T23:59:59Z'),
    {},
  );
  assert.equal(dataset.length, 1);
  assert.equal(dataset[0].rating, 5);

  // Verify Knowledge Base (collections, translations, published status, redirects, link rewriting, internal article)
  const kb = await store.knowledge.catalog(1);
  assert.equal(kb.centers.length, 2);
  const primaryCenter = await kb.centers[0];
  assert.ok(primaryCenter.languages.includes('en') && primaryCenter.languages.includes('es'));
  const pubArticle = kb.articles.find(a => a.kind === 'public' && a.title === 'Download your invoices');
  const draftArticle = kb.articles.find(a => a.kind === 'public' && a.title === 'Upcoming billing changes');
  assert.ok(pubArticle && draftArticle);
  const fullArt = await store.knowledge.article(1, pubArticle.id);
  assert.equal(fullArt.translations.length, 2);
  assert.ok(fullArt.translations.every(tr => tr.publishedAt !== null));
  // Internal link to collection was rewritten to PlentyChat collection URL
  assert.match(fullArt.translations.find(tr => tr.locale === 'en').body, /\/help\/support-workspace\/support\/collection\/\d+/);
  // Internal link inside draft article to published Intercom article was rewritten
  const fullDraft = await store.knowledge.article(1, draftArticle.id);
  assert.match(fullDraft.translations[0].body, new RegExp(`/help/support-workspace/support/article/${pubArticle.id}`));
  // Published article 301 redirect resolves
  const redirectTarget = await store.knowledge.legacyArticleRedirect(workspace, primaryCenter.slug, `/help/${workspace.slug}/${primaryCenter.slug}/en/articles/12345-download-invoices`, 'en');
  assert.match(redirectTarget, new RegExp(`/article/${pubArticle.id}`));
  // Collection 301 redirect resolves
  const colRedirectTarget = await store.knowledge.legacyArticleRedirect(workspace, primaryCenter.slug, `/help/${workspace.slug}/${primaryCenter.slug}/en/collections/987-billing-guides`, 'en');
  assert.match(colRedirectTarget, /\/collection\/\d+/);
  // Draft article redirect stays dormant until published, then activates automatically
  assert.equal(await store.knowledge.legacyArticleRedirect(workspace, primaryCenter.slug, `/help/${workspace.slug}/${primaryCenter.slug}/en/articles/99999-upcoming-changes`, 'en'), null);
  await store.knowledge.saveArticle(1, 1, draftArticle.id, {
    kind: 'public', action: 'publish', locale: 'en', title: fullDraft.translations[0].title,
    description: '', body: fullDraft.translations[0].body, placements: await fullDraft.placements, revision: fullDraft.revision,
  });
  assert.match(
    await store.knowledge.legacyArticleRedirect(workspace, primaryCenter.slug, `/help/${workspace.slug}/${primaryCenter.slug}/en/articles/99999-upcoming-changes`, 'en'),
    new RegExp(`/article/${draftArticle.id}`),
  );
  assert.equal(kb.articles.filter(a => a.kind === 'internal').length, 1);

  // Verify draft Workflow imported with resolved tag and team IDs
  const wfList = (await store.workflows.list(1)).workflows;
  assert.equal(wfList.length, 1);
  assert.equal(wfList[0].title, 'Route billing chats');
  assert.equal(wfList[0].active, 0);
  const wfDetail = await store.workflows.detail(1, wfList[0].id);
  assert.equal(typeof wfDetail.graph.nodes[0].actions[0].value, 'number');
  assert.equal(typeof wfDetail.graph.nodes[0].actions[1].value, 'number');

  // Verify Saved Replies (converted placeholders)
  const replies = await store.savedReplies.list(1, 1);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].body, 'Hi {{first_name}}, here is your invoice from {{workspace_name}}.');

  // Verify Sequences (draft state, branch indices resolved, goal & stopOnReply preserved)
  const seqs = await store.sequences.list(workspace, 1);
  assert.equal(seqs.length, 1);
  assert.equal(seqs[0].state, 'draft');
  assert.equal(seqs[0].name, 'VIP Onboarding Series');
  assert.equal(seqs[0].stopOnReply, true);
  assert.deepEqual(seqs[0].goal, { event: 'first_order', days: 14 });
  assert.equal(seqs[0].steps.length, 5);
  assert.equal(seqs[0].steps[2].kind, 'branch');
  assert.equal(seqs[0].steps[2].match, 3);
  assert.equal(seqs[0].steps[2].otherwise, 4);

  // Verify Outbound & Tickets
  assert.equal((await store.outbound.list(workspace, 1)).length, 1);
  const ticketList = await store.tickets.list(1);
  assert.equal(ticketList.length, 1);
  assert.equal(ticketList[0].title, 'Update billing entity');
  assert.equal(ticketList[0].state, 'in_progress');
  assert.equal(ticketList[0].conversationId, thread.id);

  // Re-run with 1 new message added -> verify idempotency (no duplicates, only 1 new message appended)
  bundle.conversations[0].conversation_parts.conversation_parts.push({
    id: 'p_3',
    part_type: 'comment',
    body: '<p>Got it, thank you!</p>',
    created_at: 1762101200,
    author: { type: 'user', id: 'cnt_1', name: 'Taylor Customer' },
  });
  const second = await store.intercomImport.runBundleImport(workspace, 1, {
    bundle,
    options: { publishArticles: true, createRedirects: true },
  });
  assert.equal(second.state, 'completed');
  assert.equal(second.summary.contacts.created, 0);
  assert.equal(second.summary.conversations.created, 0);
  assert.equal(second.summary.messages.created, 1);
  assert.equal(second.summary.messages.skipped, 3);
  assert.equal(second.summary.savedReplies.created, 0);
  assert.equal(second.summary.sequences.created, 0);
  assert.equal(second.summary.tickets.created, 0);
  assert.equal((await store.conversation(1, thread.id, 1)).messages.length, 4);

  // Verify live sequences are never overwritten by re-import
  await store.sequences.setState(workspace, 1, seqs[0].id, { state: 'live', revision: seqs[0].revision });
  const third = await store.intercomImport.runBundleImport(workspace, 1, {
    bundle: { source: 'intercom-prod', sequences: bundle.sequences },
  });
  assert.equal(third.summary.sequences.skipped, 1);
  assert.ok(third.warnings.some(w => w.includes('already live')));

  // Verify content redaction applies to imported Intercom conversation messages and workspace removal cleans up
  const secondary = await store.accounts.createWorkspace('Migration Sandbox', 1);
  await store.conversationRedaction.save(secondary.id, 1, {
    cards: false,
    socialSecurity: false,
    rules: [{ name: 'Secret code', type: 'prefix', value: 'SECRET-', enabled: true }],
  });
  await store.intercomImport.runBundleImport(secondary, 1, {
    bundle: {
      conversations: [{
        id: 'redacted-1',
        state: 'open',
        source: { id: 's1', body: '<p>My code is SECRET-1234</p>', author: { type: 'user', id: 'u-red', name: 'Pat' } },
      }],
    },
  });
  const secConv = (await store.list(secondary.id, 1))[0];
  const secThread = await store.conversation(secondary.id, secConv.id, 1);
  assert.ok(!secThread.messages[0].body.includes('SECRET-1234'));
  assert.match(secThread.messages[0].body, /\[REDACTED\]/);
  await store.workspaceRemoval.deleteWorkspace(secondary.id, 1, secondary.slug);
});

test('Live Intercom REST API importer handles pagination, 429 retries, missing scopes, auth, and HTTP routes', { timeout: 20_000 }, async t => {
  let convListCalls = 0;
  let oldImageAttempts = 0;
  const oldConversationCreatedAt = Math.floor(Date.now() / 1000) - 120 * 86_400;
  let firstConversationReads = 0;
  let refreshedImageDownloads = 0;
  let omitLastConversationPage = false;
  const paddedChunk = Buffer.alloc(3 * 1024 * 1024 + 12);
  paddedChunk.writeUInt32BE(paddedChunk.length - 12);
  paddedChunk.write('npAd', 4, 'ascii');
  paddedChunk.writeUInt32BE(crc32(paddedChunk.subarray(4, -4)), paddedChunk.length - 4);
  const largeScreenshot = Buffer.concat([TINY_PNG.subarray(0, -12), paddedChunk, TINY_PNG.subarray(-12)]);
  let releaseScreenshot;
  const slowScreenshot = new Promise(resolve => { releaseScreenshot = resolve; });
  const nowSeconds = Math.floor(Date.now() / 1000);
  const recentSignIn = nowSeconds - 5 * 86_400;
  const earlierSignIn = nowSeconds - 8 * 86_400;
  const firstSignIn = nowSeconds - 400 * 86_400;
  const oldUpgrade = nowSeconds - 200 * 86_400;
  const iso = seconds => new Date(seconds * 1000).toISOString();
  const eventCalls = [];
  let trialsShrunk = false;
  const mockApi = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/cdn/older.png') {
      oldImageAttempts++;
      return res.writeHead(503).end();
    }
    if (url.pathname === '/cdn/screenshot.png') {
      await slowScreenshot;
      return res.writeHead(403).end();
    }
    if (url.pathname === '/cdn/refreshed-screenshot.png') {
      refreshedImageDownloads++;
      return res.writeHead(200, { 'Content-Type': 'image/png' }).end(largeScreenshot);
    }
    if (url.pathname === '/cdn/article-img.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(TINY_PNG);
    }
    const auth = req.headers.authorization;
    if (auth !== 'Bearer valid-intercom-test-token') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error.list', errors: [{ code: 'token_unauthorized', message: 'Unauthorized' }] }));
    }
    assert.equal(req.headers['intercom-version'], '2.11');
    const json = (status, body, extraHeaders = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'X-RateLimit-Remaining': '50', ...extraHeaders });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/me') {
      return json(200, { type: 'admin', id: '1', name: 'Owner', email: 'owner@demo.test', app: { id_code: 'abc123', name: 'Demo Intercom', region: 'us' } });
    }
    if (url.pathname === '/admins') return json(200, { type: 'admin.list', admins: [{ id: '1', name: 'Owner', email: 'owner@demo.test' }] });
    if (url.pathname === '/teams') return json(200, { type: 'team.list', teams: [{ id: 't1', name: 'Tier 1', admin_ids: ['1'] }] });
    if (url.pathname === '/tags') return json(200, { type: 'list', data: [{ id: 'tg1', name: 'Priority' }] });
    if (url.pathname === '/data_attributes') {
      const model = url.searchParams.get('model');
      return json(200, {
        type: 'list',
        data: model === 'contact' ? [{ id: 'd1', model: 'contact', name: 'mrr', label: 'MRR', data_type: 'integer', custom: true }] : [],
      });
    }
    if (url.pathname === '/companies') {
      return json(200, { type: 'list', total_count: 1, data: [{ id: 'comp1', company_id: 'c-1', name: 'Northwind', plan: { name: 'Scale' } }] });
    }
    if (url.pathname === '/companies/scroll') {
      const more = !url.searchParams.get('scroll_param');
      return json(200, { type: 'list', pages: null, total_count: null, scroll_param: 'scroll-1',
        data: more ? [{ id: 'comp1', company_id: 'c-1', name: 'Northwind', plan: { name: 'Scale' } }] : [] });
    }
    if (url.pathname === '/contacts') {
      const after = url.searchParams.get('starting_after');
      if (!after) {
        return json(200, {
          type: 'list',
          total_count: 2,
          data: [{ id: 'u1', external_id: 'ext-u1', role: 'user', name: 'Page One', email: 'one@northwind.test', companies: { data: [{ id: 'comp1' }] }, custom_attributes: { mrr: 250 } }],
          pages: { next: { starting_after: 'cursor-page-2' } },
        });
      }
      return json(200, {
        type: 'list',
        total_count: 2,
        data: [{ id: 'u2', role: 'lead', name: 'Page Two', email: 'two@northwind.test' }],
        pages: {},
      });
    }
    if (url.pathname === '/conversations/search') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { query } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const [{ value: from }, { value: to }] = query.value;
      const conversations = [
        { id: 'cv1', created_at: 1762200000 },
        { id: 'cv2', created_at: oldConversationCreatedAt },
      ].filter(row => row.created_at >= from && row.created_at < to);
      return json(200, { type: 'conversation.list', total_count: conversations.length, conversations, pages: {} });
    }
    if (url.pathname === '/conversations') {
      const after = url.searchParams.get('starting_after');
      convListCalls++;
      if (convListCalls === 2) {
        // Trigger one 429 retry during the actual import run (call 1 is probe)
        return json(429, { message: 'Rate limit' }, { 'Retry-After': '1' });
      }
      if (!after) {
        return json(200, {
          type: 'conversation.list',
          total_count: 2,
          conversations: [{ id: 'cv1', state: 'open' }],
          pages: { next: { starting_after: 'conv-cursor-2' } },
        });
      }
      if (omitLastConversationPage) {
        return json(200, { type: 'conversation.list', total_count: 2, conversations: [], pages: {} });
      }
      return json(200, {
        type: 'conversation.list',
        total_count: 2,
        conversations: [{ id: 'cv2', state: 'closed' }],
        pages: {},
      });
    }
    if (url.pathname === '/conversations/cv1') {
      const screenshot = ++firstConversationReads === 1 ? 'screenshot.png' : 'refreshed-screenshot.png';
      return json(200, {
        type: 'conversation',
        id: 'cv1',
        state: 'open',
        team_assignee_id: 't1',
        created_at: 1762200000,
        updated_at: 1762200100,
        contacts: { contacts: [{ id: 'u1' }] },
        tags: { tags: [{ id: 'tg1', name: 'Priority' }] },
        source: {
          id: 's1',
          subject: 'API migration question',
          body: url.searchParams.get('display_as') === 'plaintext' ? 'How do we migrate?' : '<p>How do we migrate?</p>',
          author: { type: 'user', id: 'u1' },
          attachments: [{ name: 'screenshot.png', url: `http://127.0.0.1:${mockApi.address().port}/cdn/${screenshot}` }],
        },
        conversation_parts: { conversation_parts: [{ id: 'cp1', part_type: 'comment', body: url.searchParams.get('display_as') === 'plaintext' ? 'We have a built-in importer!' : '<p>We have a built-in importer!</p>', created_at: 1762200060, author: { type: 'admin', id: '1', name: 'Owner' } }] },
      });
    }
    if (url.pathname === '/conversations/cv2') {
      return json(200, {
        type: 'conversation',
        id: 'cv2',
        state: 'closed',
        created_at: oldConversationCreatedAt,
        updated_at: oldConversationCreatedAt + 100,
        contacts: { contacts: [{ id: 'u2' }] },
        source: {
          id: 's2', subject: 'Second page thread',
          body: url.searchParams.get('display_as') === 'plaintext' ? 'Older history preserved!' : '<p>Older history preserved!</p>',
          author: { type: 'lead', id: 'u2' },
          attachments: [{ name: 'older.png', url: `http://127.0.0.1:${mockApi.address().port}/cdn/older.png` }],
        },
        conversation_parts: { conversation_parts: [] },
      });
    }
    if (url.pathname === '/events') {
      const contact = url.searchParams.get('intercom_user_id');
      const type = url.searchParams.get('type');
      const summary = url.searchParams.get('summary') === 'true';
      eventCalls.push(`${contact}:${type}:${summary ? 'summary' : url.searchParams.get('before') ?? 'list'}`);
      if (contact === 'u2' && type === 'user') return json(404, { errors: [{ code: 'not_found', message: 'User Not Found' }] });
      if (summary) {
        return json(200, {
          type: 'event.summary',
          events: contact === 'u1' ? [
            { name: 'signed_in', first: iso(firstSignIn), last: iso(recentSignIn), count: 9 },
            { name: 'Upgraded.Plan', first: iso(oldUpgrade), last: iso(oldUpgrade), count: 1 },
          ] : [],
        });
      }
      if (contact !== 'u1') return json(200, { type: 'event.list', events: [], pages: {} });
      if (!url.searchParams.get('before')) {
        return json(200, {
          type: 'event.list',
          events: [{ event_name: 'signed_in', created_at: recentSignIn, intercom_user_id: 'u1', metadata: { source: 'web' } }],
          pages: { next: `https://api.intercom.io/events?type=user&intercom_user_id=u1&before=${recentSignIn * 1000}` },
        });
      }
      assert.equal(url.searchParams.get('before'), String(recentSignIn * 1000));
      return json(200, {
        type: 'event.list',
        events: [{ event_name: 'signed_in', created_at: earlierSignIn, intercom_user_id: 'u1', metadata: { source: 'ios' } }],
        pages: {},
      });
    }
    if (url.pathname === '/segments') {
      return json(200, { type: 'segment.list', segments: [
        { type: 'segment', id: 'seg_trials', name: 'Trials &amp; pilots', person_type: 'user' },
        { type: 'segment', id: 'seg_all', name: 'All users', person_type: 'user' },
      ] });
    }
    if (url.pathname === '/contacts/search' && req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { query, pagination } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.deepEqual(query, { field: 'segment_id', operator: '=', value: 'seg_trials' });
      if (trialsShrunk) return json(200, { type: 'list', total_count: 1, data: [{ type: 'contact', id: 'u1' }], pages: {} });
      if (!pagination?.starting_after) {
        return json(200, { type: 'list', total_count: 3, data: [{ type: 'contact', id: 'u1' }],
          pages: { type: 'pages', next: { page: 2, starting_after: 'trials-page-2' } } });
      }
      assert.equal(pagination.starting_after, 'trials-page-2');
      return json(200, { type: 'list', total_count: 3, data: [{ type: 'contact', id: 'u2' }, { type: 'contact', id: 'u-not-imported' }], pages: {} });
    }
    if (url.pathname === '/help_center/help_centers') return json(200, { type: 'list', total_count: 1, data: [{ id: 'hc1', identifier: 'help', display_name: 'Help' }] });
    if (url.pathname === '/help_center/collections') {
      return json(200, { type: 'list', total_count: 1, data: [{ id: 'col1', help_center_id: 'hc1', name: 'FAQ', url: 'https://help.northwind.test/en/collections/55-faq' }] });
    }
    if (url.pathname === '/articles') {
      return json(200, {
        type: 'list',
        total_count: 1,
        data: [{
          id: 'a1',
          parent_id: 'col1',
          title: 'Switching to PlentyChat',
          body: `<p>Easy migration.</p><img src="http://127.0.0.1:${mockApi.address().port}/cdn/article-img.png" alt="Diagram">`,
          state: 'published',
          default_locale: 'en',
          url: 'https://help.northwind.test/en/articles/777-switching-to-bettercom',
        }],
      });
    }
    if (url.pathname === '/export/content/data' && req.method === 'POST') {
      return json(200, { job_identifier: 'exp-1', status: 'pending' });
    }
    if (url.pathname === '/export/content/data/exp-1') {
      return json(200, { job_identifier: 'exp-1', status: 'complete' });
    }
    if (url.pathname === '/download/content/data/exp-1') {
      const csv = 'series_id,series_title,content_id,content_title,content_type,subject\nser9,"API Welcome Series",c9,"Day 1",email,"Welcome"\n';
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(gzipSync(Buffer.from(csv, 'utf8')));
    }
    if (url.pathname === '/internal_articles') {
      return json(403, { errors: [{ code: 'forbidden', message: 'Missing internal_articles scope' }] });
    }
    if (url.pathname === '/macros') {
      const data = [
        { id: 'm1', name: 'Welcome', body_text: 'Welcome {{user.first_name}}!' },
        { id: 'm2', name: 'Owner private macro', body_text: 'Personal reply', visible_to: 'personal', owner_id: '1' },
        { id: 'm3', name: 'Unmapped private macro', body_text: 'Skip this reply', visible_to: 'personal', owner_id: 'unknown' },
      ];
      return json(200, { type: 'list', total_count: data.length, data });
    }
    if (url.pathname === '/ticket_types') return json(200, { type: 'list', data: [] });
    if (url.pathname === '/tickets/search') return json(200, { type: 'ticket.list', total_count: 0, tickets: [] });
    return json(404, { message: 'Not found' });
  });

  await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve));
  const mockBase = `http://127.0.0.1:${mockApi.address().port}`;
  t.after(() => new Promise(resolve => {
    mockApi.closeAllConnections?.();
    mockApi.close(resolve);
  }));

  const proxyKey = 'intercom-test-help-proxy-key-0123456789abcdef';
  const app = spawn(process.execPath, ['server.mjs'], {
    env: {
      PATH: process.env.PATH,
      HOST: '127.0.0.1',
      PORT: '0',
      SUPPORT_DB: ':memory:',
      SUPPORT_USER: 'owner',
      SUPPORT_AGENT_NAME: 'Owner',
      SUPPORT_PASSWORD: 'test-owner-password',
      SUPPORT_ORIGIN: 'https://desk.example.test',
      SUPPORT_HELP_PROXY_KEY: proxyKey,
      SUPPORT_HELP_DOMAINS: JSON.stringify([{ hostname: 'help.northwind.test', workspace: 'support-workspace', center: 'support' }]),
      SUPPORT_INTERCOM_API_BASE: mockBase,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) {
      const stopped = once(app, 'exit');
      app.kill();
      await stopped;
    }
  });

  const base = await new Promise((resolve, reject) => {
    let stderr = '';
    app.stderr.on('data', d => { stderr += d; });
    app.stdout.on('data', d => {
      const m = /http:\/\/127\.0\.0\.1:\d+/.exec(d);
      if (m) resolve(m[0]);
    });
    app.once('error', reject);
    app.once('exit', () => reject(new Error(stderr)));
  });

  const baseUrl = new URL(base);
  const auth = 'Basic ' + Buffer.from('owner:test-owner-password').toString('base64');
  function rawHttp(path, { method = 'GET', headers = {}, body = undefined } = {}) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : (typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
      const req = http.request({
        hostname: '127.0.0.1',
        port: Number(baseUrl.port),
        path,
        method,
        headers: {
          Host: 'desk.example.test',
          Origin: 'https://desk.example.test',
          ...(payload !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
          ...headers,
        },
      }, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString('utf8') });
        });
      });
      req.once('error', reject);
      req.end(payload);
    });
  }
  async function desk(path, method = 'GET', data, expected = 200) {
    const res = await rawHttp(path, { method, headers: { Authorization: auth }, body: data });
    const body = JSON.parse(res.text);
    assert.equal(res.status, expected, res.text);
    return body;
  }

  // Invalid Intercom token returns 401
  await desk('/api/workspaces/1/intercom-import/probe', 'POST', { token: 'wrong-token', region: 'us' }, 401);

  // Valid token probe succeeds and reports counts + missing scope for internalArticles
  const probe = await desk('/api/workspaces/1/intercom-import/probe', 'POST', { token: 'valid-intercom-test-token', region: 'us' }, 200);
  assert.equal(probe.workspace.appName, 'Demo Intercom');
  assert.equal(probe.resources.contacts.count, 2);
  assert.equal(probe.resources.segments.count, 2);
  assert.equal(probe.resources.conversations.count, 2);
  assert.equal(probe.resources.internalArticles.available, false);
  assert.ok(probe.apiLimitations.length >= 1);

  // Start live API import with batch limit 1 conversation to verify resumable cursor + attachments + image mirroring + events + content export
  // Contact events and segments are part of the default selection.
  const started = await desk('/api/workspaces/1/intercom-import/api', 'POST', {
    token: 'valid-intercom-test-token',
    region: 'us',
    options: { publishArticles: true, maxConversations: 1 },
  }, 202);
  assert.equal(started.job.selected.contactEvents, true);
  assert.equal(started.job.selected.segments, true);
  assert.ok(started.job.id);

  let checkpointed = started.job;
  try {
    for (let i = 0; i < 60 && checkpointed.state === 'running' && !checkpointed.summary.conversations.created; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      checkpointed = (await desk(`/api/workspaces/1/intercom-import/jobs/${started.job.id}`)).job;
    }
    assert.equal(checkpointed.state, 'running');
    assert.equal(checkpointed.summary.conversations.created, 1);
    assert.equal(checkpointed.summary.attachments.created, 0);
    const { cursors } = await desk('/api/workspaces/1/intercom-import');
    assert.equal(cursors.find(cursor => cursor.resource === 'conversations')?.processed, 1);
  } finally {
    releaseScreenshot();
  }

  // Poll until completed
  let finished = started.job;
  for (let i = 0; i < 60 && finished.state === 'running'; i++) {
    await new Promise(r => setTimeout(r, 100));
    finished = (await desk(`/api/workspaces/1/intercom-import/jobs/${started.job.id}`)).job;
  }
  assert.equal(finished.state, 'completed', JSON.stringify(finished));
  assert.equal(finished.summary.contacts.created, 2); // Verified 2-page cursor pagination!
  // Two detailed sign-ins from the last 90 days, plus the first sign-in and the upgrade from Intercom's all-time summary.
  // The summary's last sign-in is the detailed one, so it isn't added twice.
  assert.deepEqual(finished.summary.events, { created: 4, updated: 0, skipped: 1, failed: 0 });
  assert.deepEqual(eventCalls.toSorted(), [
    'u1:user:list', 'u1:user:summary', `u1:user:${recentSignIn * 1000}`, 'u2:lead:summary', 'u2:user:summary',
  ].toSorted());
  assert.deepEqual(finished.summary.segments, { created: 1, updated: 0, skipped: 1, failed: 0 });
  assert.deepEqual(finished.summary.segmentMembers, { created: 2, updated: 0, skipped: 0, failed: 1, removed: 0 });
  assert.ok(finished.warnings.some(w => w.includes('Segment "Trials & pilots": 1 member isn’t in PlentyChat yet')));
  assert.ok(finished.warnings.some(w => w.includes('Intercom’s API doesn’t include segment rules')));
  const segmentCatalog = await desk('/api/workspaces/1/contact-segments');
  assert.ok(!segmentCatalog.segments.some(segment => segment.name === 'All users'));
  const trials = segmentCatalog.segments.find(segment => segment.name === 'Trials & pilots');
  assert.deepEqual(trials.filter, { match: 'all', rules: [{ field: 'contact:tags', operator: 'has', value: 'Intercom segment: Trials & pilots' }] });
  const inTrials = async () => (await desk('/api/workspaces/1/contacts/search', 'POST', {
    filter: { match: 'all', rules: [{ field: 'segment', operator: 'in', value: trials.id }] },
  })).contacts.map(contact => contact.name).toSorted();
  assert.deepEqual(await inTrials(), ['Page One', 'Page Two']);
  const pageOne = (await desk('/api/workspaces/1/contacts/search', 'POST', { query: 'one@northwind.test' })).contacts[0];
  const signIns = await desk('/api/workspaces/1/contacts/search', 'POST', {
    filter: { match: 'all', rules: [{ field: 'event:signed_in', operator: 'count_at_least', value: 3 }] },
  });
  assert.deepEqual(signIns.contacts.map(contact => contact.id), [pageOne.id]);
  // Intercom counted 9 sign-ins but listed 3, so the 6 it didn't list still count.
  const signedIn = async (operator, value) => (await desk('/api/workspaces/1/contacts/search', 'POST', {
    filter: { match: 'all', rules: [{ field: 'event:signed_in', operator, value }] },
  })).contacts.map(contact => contact.id);
  assert.deepEqual(await signedIn('count_is', 9), [pageOne.id]);
  assert.deepEqual(await signedIn('count_more', 9), []);
  const upgraded = await desk('/api/workspaces/1/contacts/search', 'POST', {
    filter: { match: 'all', rules: [{ field: 'event:upgraded-plan', operator: 'occurred' }] },
  });
  assert.deepEqual(upgraded.contacts.map(contact => contact.id), [pageOne.id]);
  assert.equal(finished.summary.companies.created, 1);
  assert.equal(finished.summary.conversations.created, 1);
  assert.equal(finished.summary.messages.created, 2);
  assert.equal(finished.summary.attachments.created, 1);
  assert.equal(finished.summary.attachments.failed, 0);
  assert.equal(refreshedImageDownloads, 2);
  assert.equal(firstConversationReads, 2);
  const { conversations } = await desk('/api/workspaces/1/inbox');
  const importedThreadId = conversations.find(thread => thread.subject === 'API migration question').id;
  const importedThread = await desk(`/api/workspaces/1/inbox/${importedThreadId}`);
  const [upload] = importedThread.messages.flatMap(message => message.uploads ?? []);
  const downloaded = await rawHttp(`/api/workspaces/1/inbox/${importedThreadId}/chat-attachments/${upload.id}`,
    { headers: { Authorization: auth } });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers['content-type'], 'image/png');
  assert.ok(downloaded.bytes.equals(largeScreenshot));
  assert.equal(finished.summary.collections.created, 1);
  assert.equal(finished.summary.articles.created, 1);
  assert.equal(finished.summary.articleImages.created, 1); // Mirrored article image into kb_images!
  assert.equal(finished.summary.redirects.created, 2); // Article + collection 301 redirects!
  assert.deepEqual(finished.summary.savedReplies, { created: 2, updated: 0, skipped: 1, failed: 0, unmatchedOwners: 1 });
  assert.ok(finished.warnings.some(w => w.includes('Unmapped private macro')));
  const { replies } = await desk('/api/workspaces/1/saved-replies/personal');
  assert.deepEqual(replies.map(reply => [reply.title, reply.ownerUsername]), [['Owner private macro', 'owner']]);
  assert.equal(finished.summary.sequences.created, 1); // Pulled from /export/content/data!
  assert.ok(finished.warnings.some(w => w.includes('internal articles')));
  // Verify token is never leaked in job responses
  assert.ok(!JSON.stringify(finished).includes('valid-intercom-test-token'));

  // Verify saved incomplete conversation cursor and resume run picks up page 2!
  const midState = await desk('/api/workspaces/1/intercom-import');
  const convCursor = midState.cursors.find(c => c.resource === 'conversations');
  assert.ok(convCursor && !convCursor.completed && convCursor.cursor);

  omitLastConversationPage = true;
  trialsShrunk = true; // Page Two has left the Intercom segment since the first import.
  const resumed = await desk('/api/workspaces/1/intercom-import/api', 'POST', {
    token: 'valid-intercom-test-token',
    region: 'us',
    selected: { teams: false, tags: false, attributes: false, companies: false, contacts: false, conversations: true, knowledgeBase: false, internalArticles: false, macros: false, sequences: false, outbound: false, tickets: false },
    options: { maxConversations: 0 },
  }, 202);
  let resumedDone = resumed.job;
  for (let i = 0; i < 60 && resumedDone.state === 'running'; i++) {
    await new Promise(r => setTimeout(r, 100));
    resumedDone = (await desk(`/api/workspaces/1/intercom-import/jobs/${resumed.job.id}`)).job;
  }
  assert.equal(resumedDone.state, 'completed');
  assert.equal(resumedDone.summary.conversations.created, 1);
  assert.deepEqual(resumedDone.summary.segments, { created: 0, updated: 0, skipped: 2, failed: 0 });
  assert.deepEqual(resumedDone.summary.segmentMembers, { created: 0, updated: 0, skipped: 1, failed: 0, removed: 1 });
  assert.deepEqual(await inTrials(), ['Page One']);
  assert.equal(resumedDone.summary.conversationReconciliation.scanned, 2);
  assert.equal(resumedDone.summary.conversationReconciliation.recovered, 1);
  assert.equal(resumedDone.summary.conversationReconciliation.unresolved, 0);
  const finalState = await desk('/api/workspaces/1/intercom-import');
  assert.equal(finalState.cursors.find(c => c.resource === 'conversations')?.completed, true);
  // The import page asks without the counts, which can take most of a minute on a large workspace.
  const pageState = await desk('/api/workspaces/1/intercom-import?counts=0');
  assert.deepEqual(pageState.cursors, finalState.cursors);
  assert.deepEqual(pageState.jobs.map(job => job.id), finalState.jobs.map(job => job.id));
  assert.equal(pageState.conversationCounts, undefined);
  assert.equal(pageState.attachmentQueues, undefined);
  assert.deepEqual(
    finalState.conversationCounts.map(({ sourceConversations, destinationConversations }) =>
      [sourceConversations, destinationConversations]),
    [[2, 2]],
  );
  assert.equal(finalState.attachmentQueues[0].queued, 1);
  assert.equal(oldImageAttempts, 1);
  const scoped = await desk('/api/workspaces/1/intercom-import/api', 'POST', {
    token: 'valid-intercom-test-token',
    region: 'us',
    selected: resumedDone.selected,
    options: { attachmentLookbackDays: 90 },
  }, 202);
  let scopedDone = scoped.job;
  for (let i = 0; i < 60 && scopedDone.state === 'running'; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    scopedDone = (await desk(`/api/workspaces/1/intercom-import/jobs/${scoped.job.id}`)).job;
  }
  assert.equal(scopedDone.state, 'completed');
  assert.equal(scopedDone.summary.conversations.created, 0);
  assert.equal(oldImageAttempts, 1);
  const afterCutoff = await desk('/api/workspaces/1/intercom-import');
  assert.equal(afterCutoff.attachmentQueues[0].queued, 0);
  assert.equal(afterCutoff.attachmentQueues[0].deferred, 1);

  const recoveryPath = '/api/workspaces/1/intercom-import/recovered-attachments';
  const recoverySource = 'api:abc123';
  async function recover(key, kind, filename, body, expected = 201) {
    const metadata = { sourceKey: recoverySource, key, kind, filename, size: body.length,
      sha256: createHash('sha256').update(body).digest('hex') };
    const response = await rawHttp(recoveryPath, {
      method: 'POST', body, headers: {
        Authorization: auth, 'Content-Type': 'application/octet-stream',
        'X-Bettercom-Attachment': encodeURIComponent(JSON.stringify(metadata)),
      },
    });
    assert.equal(response.status, expected, response.text);
    return metadata;
  }
  const movie = Buffer.alloc(39 * 1024 * 1024);
  movie.write('ftypqt  ', 4, 'ascii');
  const file = await recover('cv1:source:s1:att:1', 'private', 'sample.mov', movie);
  await recover('cv1:source:s1:att:1', 'private', 'sample.mov', movie); // safe retry
  await recover('cv1:source:s1:att:2', 'image', 'converted.png', TINY_PNG);
  await recover('cv1:missing:att:0', 'image', 'converted.png', TINY_PNG, 404);
  await recover('cv1:source:s1:att:3', 'private', 'bad.pdf', TINY_PNG, 415);
  const { files } = await desk(recoveryPath);
  assert.equal(files.length, 2);
  assert.equal(files.find(row => row.kind === 'private')?.sha256, file.sha256);
  const { messages: recoveredMessages } = await desk(`/api/workspaces/1/inbox/${importedThreadId}`);
  const recoveredFiles = recoveredMessages.flatMap(message => message.privateDownloads ?? []);
  assert.equal(recoveredFiles.length, 1);
  assert.equal(recoveredFiles[0].filename, 'sample.mov');
  assert.ok(recoveredMessages.some(message => message.uploads?.some(item => item.filename === 'converted.png')));
  const downloadPath = `/api/workspaces/1/inbox/${importedThreadId}/private-downloads/${recoveredFiles[0].id}`;
  const privateDownload = await rawHttp(downloadPath, { headers: { Authorization: auth } });
  assert.equal(privateDownload.status, 200);
  assert.equal(privateDownload.headers['content-type'].split(';')[0], 'application/octet-stream');
  assert.match(privateDownload.headers['content-disposition'], /^attachment;.*sample\.mov$/);
  assert.equal(privateDownload.headers['cache-control'], 'private, no-store');
  assert.equal(privateDownload.headers['x-content-type-options'], 'nosniff');
  assert.ok(privateDownload.bytes.equals(movie));
  assert.equal((await rawHttp(downloadPath)).status, 401);
  assert.equal((await rawHttp(downloadPath.replace('/workspaces/1/', '/workspaces/2/'), { headers: { Authorization: auth } })).status, 404);

  // Verify custom Help Center domain 301 redirects work for both Intercom article and collection URLs!
  const domainRedirect = await rawHttp('/en/articles/777-switching-to-bettercom', {
    headers: { Host: 'help.northwind.test', 'X-Bettercom-Help-Proxy': proxyKey },
  });
  assert.equal(domainRedirect.status, 301);
  assert.match(domainRedirect.headers.location, /^\/article\/\d+\?lang=en$/);

  const colDomainRedirect = await rawHttp('/en/collections/55-faq', {
    headers: { Host: 'help.northwind.test', 'X-Bettercom-Help-Proxy': proxyKey },
  });
  assert.equal(colDomainRedirect.status, 301);
  assert.match(colDomainRedirect.headers.location, /^\/collection\/\d+\?lang=en$/);

  // Verify the Intercom Importer help article is served cleanly
  if (!selfHosted()) {
    const guideRes = await rawHttp('/intercom-importer-guide');
    assert.equal(guideRes.status, 200);
    assert.match(guideRes.text, /Intercom Importer/i);
    assert.match(guideRes.text, /301 redirects/i);
  }

  // Import a Series CSV through the bundle HTTP endpoint
  const csvResult = await desk('/api/workspaces/1/intercom-import/bundle', 'POST', {
    sourceLabel: 'intercom-series.csv',
    csvKind: 'series',
    csv: 'series_id,series_title,content_id,content_title,content_type,subject,body_text\ns1,"Trial Drip",c1,"Welcome",email,"Start your trial","Hi {{user.first_name}}!"\n',
  }, 201);
  assert.equal(csvResult.job.state, 'completed');
  assert.equal(csvResult.job.summary.sequences.created, 1);

  const paired = await desk('/api/workspaces/1/intercom-import/bundle', 'POST', {
    sourceLabel: 'macro-content.csv',
    csv: 'id,name,body_plain_text,visibility\npaired-macro,Paired macro,Content export body,Personal',
    usageCsv: 'Title,Usage,Owner,Visibility\nPaired macro,12,Owner,Personal',
  }, 201);
  assert.equal(paired.job.summary.savedReplies.created, 1);
  const personal = await desk('/api/workspaces/1/saved-replies/personal');
  assert.ok(personal.replies.some(reply => reply.title === 'Paired macro' && reply.ownerUsername === 'owner' && reply.body === 'Content export body'));

  // Verify GET /intercom-import lists the jobs and Help Centers
  const state = await desk('/api/workspaces/1/intercom-import');
  assert.deepEqual(state.jobs.map(job => job.id), [
    paired.job.id, csvResult.job.id, scoped.job.id, resumed.job.id, started.job.id,
  ]);
  assert.ok(state.helpCenters.length >= 1);

  // Verify non-owner teammates cannot access Intercom import routes
  const invite = await desk('/api/workspaces/1/invitations', 'POST', { email: 'agent1@example.test', name: 'Agent One', role: 'member' }, 201);
  const acceptRes = await rawHttp('/api/invitations/accept', {
    method: 'POST',
    body: { token: invite.token, password: 'agent-password-1234' },
  });
  assert.equal(acceptRes.status, 200);
  const setCookie = Array.isArray(acceptRes.headers['set-cookie']) ? acceptRes.headers['set-cookie'][0] : acceptRes.headers['set-cookie'];
  const cookie = setCookie.split(';')[0];
  const memberRes = await rawHttp('/api/workspaces/1/intercom-import', {
    headers: { Cookie: cookie },
  });
  assert.equal(memberRes.status, 403);
});

test('Intercom bundle segments keep their members as tagged snapshots and follow later imports', async () => {
  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, { emailMode: 'demo', from: 'support@acme.example' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const own = await store.contactSearch.save(workspace, 1, undefined, {
    name: 'Churn risk', filter: { match: 'all', rules: [{ field: 'contact:role', operator: 'is', value: 'Lead' }] },
  });
  const longName = 'Customers who signed up during the 2025 spring launch campaign and stayed';
  const people = [
    { id: 'c1', role: 'user', name: 'Ada', email: 'ada@acme.example', segments: { type: 'list', data: [{ id: 'seg_long', name: longName }] } },
    { id: 'c2', role: 'user', name: 'Bo', email: 'bo@acme.example' },
    { id: 'c3', role: 'lead', name: 'Cy', email: 'cy@acme.example', segments: [{ id: 'seg_churn', name: 'Churn risk' }] },
  ];
  const segments = [
    { id: 'seg_beta', name: 'Beta &amp; early access', contact_ids: ['c1', 'c2', 'missing'] },
    { id: 'seg_leads', name: 'All leads', contact_ids: ['c3'] },
    { id: 'seg_churn', name: 'Churn risk' },
    { id: 'seg_rules', name: 'Rules only', person_type: 'user' },
    { id: 'seg_active', name: 'Active', person_type: 'user' },
  ];
  const segmentId = async name => (await store.contactSearch.catalog(workspace, 1)).segments.find(segment => segment.name === name)?.id;
  const members = async name => (await store.contactSearch.search(workspace, 1, {
    filter: { match: 'all', rules: [{ field: 'segment', operator: 'in', value: await segmentId(name) }] },
  })).contacts.map(contact => contact.name).toSorted();

  const first = await store.intercomImport.runBundleImport(workspace, 1, { bundle: { source: 'segments', contacts: people, segments } });
  assert.deepEqual(first.summary.segments, { created: 2, updated: 0, skipped: 4, failed: 0 });
  assert.deepEqual(first.summary.segmentMembers, { created: 3, updated: 0, skipped: 0, failed: 1, removed: 0 });
  assert.deepEqual(await members('Beta & early access'), ['Ada', 'Bo']);
  assert.deepEqual(await members(longName.slice(0, 70).trim()), ['Ada']);
  assert.ok(first.warnings.some(warning => warning.includes('Segment "Rules only": Intercom exports don’t include segment rules')));
  assert.ok(first.warnings.some(warning => warning.includes('1 member isn’t in PlentyChat yet')));
  // Intercom lets teams change Active's rules, so the importer says which PlentyChat segment it used.
  assert.ok(first.warnings.some(warning => warning.startsWith('Segment "Active" now uses PlentyChat’s built-in Active segment')));
  assert.ok(!first.warnings.some(warning => warning.startsWith('Segment "All leads" now uses')));
  // Intercom's All leads matches PlentyChat's built-in segment, and a teammate's own "Churn risk" keeps its rules and tags.
  assert.equal(await segmentId('All leads'), undefined);
  assert.equal(await segmentId('Churn risk'), own.id);
  const cy = await store.contactProfile(1, (await store.contacts.matchingEmail(1, 'cy@acme.example'))[0]);
  assert.equal(cy.metadata.tags, undefined);

  const second = await store.intercomImport.runBundleImport(workspace, 1, {
    bundle: { source: 'segments', contacts: people, segments: [{ id: 'seg_beta', name: 'Beta & early access', contact_ids: ['c2'] }] },
  });
  // Beta from the file, plus the two segments named in the contacts' own lists.
  assert.deepEqual(second.summary.segments, { created: 0, updated: 0, skipped: 3, failed: 0 });
  assert.deepEqual(second.summary.segmentMembers, { created: 0, updated: 0, skipped: 2, failed: 0, removed: 1 });
  assert.deepEqual(await members('Beta & early access'), ['Bo']);
  // A contact's own segments list doesn't name everyone in the segment, so nobody leaves it.
  assert.deepEqual(await members(longName.slice(0, 70).trim()), ['Ada']);

  const skipped = await store.intercomImport.runBundleImport(workspace, 1, {
    selected: { segments: false },
    bundle: { source: 'segments', contacts: people, segments: [{ id: 'seg_new', name: 'New in bundle', contact_ids: ['c1'] }] },
  });
  assert.deepEqual(skipped.summary.segments, { created: 0, updated: 0, skipped: 0, failed: 0 });
  assert.equal(await segmentId('New in bundle'), undefined);
});

// Intercom refuses a resource the token's app has no permission for with 403, or (for events, at least) with 401.
for (const status of [403, 401]) test(`A live Intercom import without event or segment access (HTTP ${status}) warns once and imports the contacts`, async t => {
  const eventRequests = [];
  const mockApi = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const denied = () => json(status, { type: 'error.list', errors: [{ code: status === 401 ? 'unauthorized' : 'forbidden', message: 'Missing scope' }] });
    if (url.pathname === '/me') return json(200, { type: 'admin', id: '1', name: 'Owner', app: { id_code: 'noscope', name: 'No scope' } });
    if (url.pathname === '/admins') return json(200, { type: 'admin.list', admins: [] });
    if (url.pathname === '/contacts') {
      const second = url.searchParams.get('starting_after') === 'next';
      const ids = second ? ['p3', 'p4'] : ['p1', 'p2'];
      return json(200, { type: 'list', data: ids.map(id => ({ id, role: 'user', name: id, email: `${id}@scope.test` })),
        pages: second ? {} : { next: { starting_after: 'next' } } });
    }
    if (url.pathname === '/events') {
      eventRequests.push(url.searchParams.get('intercom_user_id'));
      return denied();
    }
    if (url.pathname === '/segments') return denied();
    return json(404, { message: 'Not found' });
  });
  await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockApi.close(resolve)));
  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, { emailMode: 'demo', from: 'support@acme.example' },
    undefined, undefined, null, null, [], undefined, { apiBaseOverride: `http://127.0.0.1:${mockApi.address().port}` });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const none = { teams: false, tags: false, attributes: false, companies: false, conversations: false, knowledgeBase: false,
    internalArticles: false, macros: false, sequences: false, outbound: false, tickets: false };
  const started = await store.intercomImport.startApiImport(workspace, 1, { token: 'scope-test-token', selected: none });
  await store.intercomImport.waitForJob(started.id);
  const job = await store.intercomImport.read(1, started.id);
  assert.equal(job.state, 'completed', JSON.stringify(job));
  assert.equal(job.summary.contacts.created, 4);
  assert.equal(job.summary.events.created, 0);
  // After the first refusal, the rest of the contacts don't ask Intercom for events at all.
  assert.ok(eventRequests.length <= 2 && eventRequests.every(id => ['p1', 'p2'].includes(id)), eventRequests.join());
  assert.equal(job.warnings.filter(warning => warning.includes('permission to read events')).length, 1);
  assert.ok(job.warnings.some(warning => warning.includes('Skipped contact segments')));
});

test('A live Intercom import stops when Intercom stops accepting the token itself', async t => {
  let meRequests = 0;
  const mockApi = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const rejected = () => json(401, { type: 'error.list', errors: [{ code: 'unauthorized', message: 'Access Token Invalid' }] });
    // The token works when the import starts, then is revoked.
    if (url.pathname === '/me') return ++meRequests === 1 ? json(200, { type: 'admin', id: '1', name: 'Owner', app: { id_code: 'revoked', name: 'Revoked' } }) : rejected();
    if (url.pathname === '/admins') return json(200, { type: 'admin.list', admins: [] });
    return rejected();
  });
  await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockApi.close(resolve)));
  const store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, { emailMode: 'demo', from: 'support@acme.example' },
    undefined, undefined, null, null, [], undefined, { apiBaseOverride: `http://127.0.0.1:${mockApi.address().port}` });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const none = { teams: false, tags: false, attributes: false, companies: false, conversations: false, knowledgeBase: false,
    internalArticles: false, macros: false, sequences: false, outbound: false, tickets: false };
  const started = await store.intercomImport.startApiImport(workspace, 1, { token: 'revoked-token', selected: none });
  await store.intercomImport.waitForJob(started.id);
  const job = await store.intercomImport.read(1, started.id);
  assert.equal(job.state, 'failed', JSON.stringify(job));
  assert.match(JSON.stringify(job), /Intercom rejected this access token/);
  assert.ok(meRequests >= 2);
});

test('Intercom contacts that share an email stay separate, and a re-import splits contacts an earlier import combined', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bettercom-intercom-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'desk.db');
  const store = await openStore(file, { username: 'owner', name: 'Alex Owner' }, false, { emailMode: 'demo', from: 'support@acme.example' });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const email = 'owner@shops.test';
  const storeOne = { id: 'ic_one', role: 'user', external_id: 'store-1', name: 'Store One', email, created_at: 1_600_000_000, session_count: 12 };
  const first = await store.intercomImport.runBundleImport(workspace, 1, { bundle: { source: 'shops', contacts: [storeOne] } });
  assert.equal(first.summary.contacts.created, 1);
  const [one] = await store.contacts.matchingEmail(1, email);
  // Intercom shows created_at as First seen.
  assert.equal((await store.contacts.profile(1, one)).metadata.firstSeenAt, '2020-09-13T12:26:40.000Z');
  assert.equal((await store.contacts.profile(1, one)).metadata.webSessions, 12);

  // Earlier imports saved a second store with the same email into the first store's contact.
  const db = new DatabaseSync(file);
  db.prepare(`INSERT INTO intercom_import_records (workspace_id, source_key, entity_type, external_id, local_id, updated_at)
    VALUES (1, 'bundle:shops', 'contact', 'ic_two', ?, ?)`).run(String(one), new Date().toISOString());
  db.close();

  const storeTwo = { id: 'ic_two', role: 'user', external_id: 'store-2', name: 'Store Two', email, created_at: 1_650_000_000 };
  const lead = { id: 'ic_lead', role: 'lead', name: 'Shop lead', email, created_at: 1_550_000_000 };
  const contacts = [storeTwo, { ...storeOne, created_at: 1_700_000_000 }, lead];
  const second = await store.intercomImport.runBundleImport(workspace, 1, { bundle: { source: 'shops', contacts } });
  assert.deepEqual([second.summary.contacts.created, second.summary.contacts.updated], [2, 1]);
  const people = () => {
    const reader = new DatabaseSync(file);
    try {
      return reader.prepare('SELECT name, external_id AS externalId FROM contacts WHERE email = ? ORDER BY name').all(email)
        .map(person => [person.name, person.externalId]);
    } finally {
      reader.close();
    }
  };
  assert.deepEqual(people(), [['Shop lead', null], ['Store One', 'store-1'], ['Store Two', 'store-2']]);
  // The first store keeps its contact and its earliest First seen.
  assert.equal((await store.contacts.profile(1, one)).name, 'Store One');
  assert.equal((await store.contacts.profile(1, one)).metadata.firstSeenAt, '2020-09-13T12:26:40.000Z');

  const third = await store.intercomImport.runBundleImport(workspace, 1, { bundle: { source: 'shops', contacts } });
  assert.deepEqual([third.summary.contacts.created, third.summary.contacts.updated], [0, 3]);
  assert.deepEqual(people(), [['Shop lead', null], ['Store One', 'store-1'], ['Store Two', 'store-2']]);
});

test('Imported Intercom events are history: they start no event journeys, and their full counts survive merges', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bettercom-intercom-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'desk.db');
  const store = await openStore(file, { username: 'owner' }, false, {});
  const workspace = await store.accounts.workspaceFor(1, 1);
  const journey = (await store.sequences.save(workspace, 1, undefined, {
    name: 'Renewal thanks', trigger: { kind: 'event', target: 'renewal' }, steps: [{ kind: 'message', body: 'Thanks for renewing' }],
  })).sequence;
  await store.sequences.setState(workspace, 1, journey.id, { state: 'live', revision: journey.revision }, Date.now());
  const entered = async () => (await store.sequences.read(workspace, 1, journey.id)).sequence.entered;

  const anHourAgo = Math.floor(Date.now() / 1000) - 3600;
  const imported = await store.intercomImport.runBundleImport(workspace, 1, { bundle: {
    source: 'history',
    contacts: [{ id: 'h1', role: 'user', external_id: 'renewer', name: 'Rene Wal', email: 'rene@history.test' }],
    events: [{ event_name: 'renewal', created_at: anHourAgo, intercom_user_id: 'h1' }],
  } });
  assert.equal(imported.summary.events.created, 1);
  await store.sequences.tick(Date.now());
  assert.equal(await entered(), 0);
  const [rene] = await store.contacts.matchingEmail(1, 'rene@history.test');
  await store.events.record(1, rene, 'server', { name: 'renewal', occurredAt: Math.floor(Date.now() / 1000), metadata: '{}' });
  await store.sequences.tick(Date.now());
  assert.equal(await entered(), 1);

  // Occurrences Intercom counted without listing them add to the rows here, follow a merge and go with an erasure.
  const duplicate = await store.contacts.createContact(1, { name: 'Rene W', email: 'rene@history.test', metadata: { role: 'Lead' } });
  const db = new DatabaseSync(file);
  db.prepare('INSERT INTO contact_event_unlisted (workspace_id, contact_id, event_name, occurrences) VALUES (1, ?, ?, ?)').run(rene, 'renewal', 5);
  db.prepare('INSERT INTO contact_event_unlisted (workspace_id, contact_id, event_name, occurrences) VALUES (1, ?, ?, ?)').run(duplicate, 'renewal', 2);
  const renewals = async count => (await store.contactSearch.search(workspace, 1, {
    filter: { match: 'all', rules: [{ field: 'event:renewal', operator: 'count_is', value: count }] },
  })).contacts.map(contact => contact.id);
  assert.deepEqual(await renewals(7), [rene]);
  assert.deepEqual(await renewals(2), [duplicate]);
  await store.contactLifecycle.merge(1, duplicate, rene, (await store.contactLifecycle.preview(1, duplicate, rene)).revision);
  assert.deepEqual(await renewals(9), [rene]);
  await store.contactLifecycle.erase(1, rene, (await store.contactLifecycle.erasePreview(1, rene)).revision, String(rene));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM contact_event_unlisted').get().n, 0);
  db.close();
});

test('A live Intercom import scrolls past 10,000 companies, keeps same-name stores apart and finishes after an interruption', { timeout: 90_000 }, async t => {
  const pageSize = 150;
  const total = 10_050;
  const stores = { 1: 'store-a', 5_000: 'store-b', [total]: 'store-c' };
  const company = n => stores[n]
    ? { type: 'company', id: `ic-${n}`, company_id: stores[n], name: 'My Store', plan: { name: 'Dripshipper' }, session_count: 3 }
    : { type: 'company', id: `ic-${n}`, company_id: String(100_000 + n), name: n === 2 ? 'Bean &amp; Leaf' : `Store ${n}` };
  const people = [['ada', 1], ['bo', 5_000], ['cy', total], ['di', 2]];
  let run = 1;
  let scrollPage = 0;
  let busy = false;
  let expired = false;
  let store;
  const mockApi = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    const error = (status, code, message) => json(status, { type: 'error.list', errors: [{ code, message }] });
    if (url.pathname === '/me') return json(200, { type: 'admin', id: '1', name: 'Owner', app: { id_code: 'stores', name: 'Stores' } });
    if (url.pathname === '/admins') return json(200, { type: 'admin.list', admins: [] });
    if (url.pathname === '/companies/scroll') {
      const param = url.searchParams.get('scroll_param');
      if (!param) {
        // Another scroll is still open when the second run starts.
        if (run === 2 && !busy) { busy = true; return error(400, 'scroll_exists', 'scroll already exists for this workspace'); }
        scrollPage = 0;
      } else {
        assert.equal(param, 'scroll-1');
        if (run === 2 && scrollPage === 3 && !expired) { expired = true; return error(404, 'not_found', 'scroll parameter not found'); }
      }
      scrollPage++;
      if (run === 1 && scrollPage === 30) {
        const running = (await store.intercomImport.list(1)).find(job => job.state === 'running');
        await store.intercomImport.cancelJob(1, running.id);
      }
      const first = (scrollPage - 1) * pageSize + 1;
      const data = Array.from({ length: Math.max(0, Math.min(pageSize, total - first + 1)) }, (_, index) => company(first + index));
      return json(200, { type: 'list', data, pages: null, total_count: null, scroll_param: 'scroll-1' });
    }
    if (url.pathname === '/contacts') {
      return json(200, { type: 'list', pages: {}, data: people.map(([name, n]) => ({
        id: `p-${name}`, role: 'user', external_id: `user-${name}`, name, email: `${name}@stores.test`,
        companies: { type: 'list', data: [{ type: 'company', id: `ic-${n}` }], has_more: false },
      })) });
    }
    return json(404, { type: 'error.list', errors: [{ code: 'not_found', message: 'Not found' }] });
  });
  await new Promise(resolve => mockApi.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => mockApi.close(resolve)));
  store = await openStore(':memory:', { username: 'owner', name: 'Alex Owner' }, false, { emailMode: 'demo', from: 'support@acme.example' },
    undefined, undefined, null, null, [], undefined, { apiBaseOverride: `http://127.0.0.1:${mockApi.address().port}`, scrollBusyWaitMs: 10 });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const selected = Object.fromEntries(['teams', 'tags', 'attributes', 'contactNotes', 'contactEvents', 'segments', 'conversations',
    'knowledgeBase', 'internalArticles', 'macros', 'sequences', 'outbound', 'workflows', 'tickets', 'branding'].map(key => [key, false]));
  const runImport = async () => {
    const started = await store.intercomImport.startApiImport(workspace, 1, { token: 'stores-token', selected });
    await store.intercomImport.waitForJob(started.id);
    return store.intercomImport.read(1, started.id);
  };

  // The first run stops partway through the companies; the pages it read are kept.
  const first = await runImport();
  assert.equal(first.state, 'canceled', JSON.stringify(first));
  assert.ok(first.summary.companies.created >= 29 * pageSize && first.summary.companies.created < total, String(first.summary.companies.created));
  assert.equal((await store.companies.directory(1)).length, first.summary.companies.created);

  // The next run waits out the open scroll, starts again when Intercom drops it, and reads past 10,000.
  run = 2;
  const second = await runImport();
  assert.equal(second.state, 'completed', JSON.stringify(second));
  assert.equal(first.summary.companies.created + second.summary.companies.created, total);
  assert.ok(second.warnings.some(warning => warning.includes('company list restarted partway through')));
  const names = new Set((await store.companies.directory(1)).map(row => row.name));
  assert.equal(names.size, total);
  for (const name of ['My Store', 'My Store (store-b)', 'My Store (store-c)', 'Bean & Leaf', `Store ${total - 1}`]) assert.ok(names.has(name), name);
  const linked = async () => Object.fromEntries((await mapInOrder(people, async ([name]) => {
    const [id] = await store.contacts.matchingEmail(1, `${name}@stores.test`);
    return [name, (await store.contacts.profile(1, id)).metadata.companies];
  })));
  const expected = { ada: ['My Store'], bo: ['My Store (store-b)'], cy: ['My Store (store-c)'], di: ['Bean & Leaf'] };
  assert.deepEqual(await linked(), expected);
  assert.equal((await store.companies.read(1, 'My Store (store-c)')).externalId, 'store-c');

  // A later run finds every company where it is.
  run = 3;
  const third = await runImport();
  assert.equal(third.state, 'completed', JSON.stringify(third));
  assert.deepEqual(third.summary.companies, { created: 0, updated: total, skipped: 0, failed: 0 });
  assert.equal((await store.companies.directory(1)).length, total);
  assert.deepEqual(await linked(), expected);
});

test('import status still lists jobs and resume points when its counts run out of time', async () => {
  const store = await openStore(':memory:', { username: 'owner' }, false, {});
  let batches = 0;
  const reads = {
    batch: async (steps, options) => {
      if (++batches === 2) throw Object.assign(new Error('This took longer than 30 seconds, so PlentyChat stopped it.'), { status: 503 });
      return store.reads.batch(steps, options);
    },
  };
  const status = await store.intercomImport.status(1, reads, {});
  assert.deepEqual(status.jobs, []);
  assert.deepEqual(status.cursors, []);
  assert.equal(status.conversationCounts, null);
  assert.equal(status.attachmentQueues, null);
  assert.match(status.countsError, /longer than 30 seconds/);
  const failing = { batch: async () => { throw Object.assign(new Error('Broken'), { status: 500 }); } };
  await assert.rejects(store.intercomImport.status(1, failing, {}), /Broken/);
});

test('Intercom event catch-up discards older metadata and fails when a contact exceeds its history budget', async t => {
  const cutoff = 1_797_000_000;
  const recent = { event_name: 'opened', created_at: cutoff, metadata: { product: 'Original' } };
  const older = { event_name: 'opened', created_at: cutoff - 1, metadata: { product: 'Historical' } };
  const api = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ events: [recent, older] }));
  });
  await once(api.listen(0, '127.0.0.1'), 'listening');
  t.after(() => new Promise(resolve => api.close(resolve)));
  const client = createIntercomClient({ token: 'test-token', apiBaseOverride: 'http://127.0.0.1:' + api.address().port });
  const options = { compactBefore: cutoff, since: cutoff - 10 };
  const verified = [];
  assert.deepEqual(await client.listContactEvents('contact', {
    ...options, maxEvents: 1, onHistoricalEvents: rows => verified.push(...rows),
  }), [recent]);
  assert.deepEqual(verified, [{ event_name: older.event_name, created_at: older.created_at }]);
  await assert.rejects(client.listContactEvents('contact', { ...options, maxEvents: 1 }), /too many in-window event rows/);
  assert.deepEqual(await client.listContactEvents('contact', { ...options, since: cutoff, maxEvents: 1 }), [recent]);
});

test('Intercom cutover catches events on unchanged contacts and keeps newer local conversation state', async t => {
  const now = Math.floor(Date.now() / 1000);
  const start = now - 7200;
  const changed = { id: 'c1', external_id: '1', name: 'Changed', updated_at: start + 5 };
  const unchanged = { id: 'c2', external_id: '2', name: 'Baseline', updated_at: start - 60, custom_attributes: { plan: 'gold' } };
  const longOriginal = 'Long original message. '.repeat(510).trim();
  const signed = { id: 'c3', external_id: 'merchant-3', email: 'merchant@example.test', updated_at: start + 15 };
  let upstreamReply = false;
  let attachmentVersion = 'original';
  let sourceIdentityMismatch = false;
  let includeDeferred = false;
  let contactLookupAvailable = false;
  let clearPlan = false;
  let searches = 0;
  const api = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (url.pathname === '/me') return send(200, { app: { id_code: 'delta', name: 'Delta' } });
    if (url.pathname === '/admins') return send(200, { admins: [] });
    if (url.pathname === '/contacts') {
      const second = clearPlan ? { ...unchanged, updated_at: start + 20, custom_attributes: { plan: null } } : unchanged;
      return send(200, { data: upstreamReply ? [changed, second, signed] : [changed, second] });
    }
    if (url.pathname === '/contacts/c4') return contactLookupAvailable
      ? send(200, { id: 'c4', external_id: 'merchant-4', email: 'other-merchant@example.test' })
      : send(404, { message: 'Not found' });
    if (url.pathname === '/contacts/c3/notes') return send(200, { data: [] });
    if (url.pathname === '/contacts/c1/notes') return send(200, { data: [] });
    if (url.pathname === '/contacts/c2/notes') {
      if (!upstreamReply) return send(200, { data: [] });
      if (url.searchParams.get('page') === '2') {
        return send(200, { data: [{ id: 'n2', body: 'A late contact note', created_at: start + 15 }] });
      }
      return send(200, {
        data: [{ id: 'n1', body: 'After the cutoff', created_at: now + 600 }],
        pages: { page: 1, total_pages: 2, next: { page: 2 } },
      });
    }
    if (url.pathname === '/events') {
      if (url.searchParams.get('intercom_user_id') !== 'c2') return send(200, { events: [] });
      if (url.searchParams.get('summary') === 'true') {
        return send(200, { events: [{ name: 'cutover-check', count: 42, last: new Date((start + 60) * 1000).toISOString() }] });
      }
      const page = Number(url.searchParams.get('before') || 0);
      return send(200, {
        events: [{ event_name: 'cutover-check', created_at: start + 60 - page }],
        ...(page < 41 && { pages: { next: '/events?before=' + (page + 1) } }),
      });
    }
    if (url.pathname === '/conversations') return send(200, { conversations: [{ id: '1' }], total_count: 1 });
    if (url.pathname === '/conversations/search') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const query = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(query.query.value[0].field, 'updated_at');
      searches++;
      const lower = query.query.value[0].value;
      const upper = query.query.value[1].value;
      const candidates = [{ id: '1', updated_at: start + 10 }, { id: '2', updated_at: start + 15 }];
      if (includeDeferred) candidates.push({ id: '3', updated_at: start + 17 });
      const conversations = candidates.filter(row => row.updated_at > lower && row.updated_at < upper);
      const incomplete = includeDeferred && lower === start - 1 && upper >= now;
      return send(200, { conversations, total_count: conversations.length + Number(incomplete) });
    }
    if (url.pathname === '/conversations/3') return send(200, {
      id: '3', state: 'open', created_at: start + 14, updated_at: start + 17,
      contacts: { contacts: [{ id: 'c4' }] },
      source: { id: 'unverified-owner', body: 'Private merchant history', author: { type: 'user', id: 'c4' } },
    });
    if (url.pathname === '/conversations/2') return send(200, {
      id: '2', state: 'open', created_at: start + 13, updated_at: start + 15,
      contacts: { contacts: [signed] },
      source: { id: 'new', body: 'Signed-in merchant history', author: { type: 'user', id: signed.id } },
    });
    if (url.pathname === '/conversations/1') return send(200, {
      id: '1', state: upstreamReply ? 'open' : 'closed', created_at: start - 60,
      updated_at: upstreamReply ? start + 10 : start + 30,
      contacts: { contacts: [sourceIdentityMismatch ? { ...changed, external_id: 'another-merchant' } : changed] },
      tags: { tags: [{ id: 'upstream-tag', name: 'Imported tag' }] },
      source: { id: 'initial', body: longOriginal, author: { type: 'user', id: 'c1' }, attachments: [
        { name: 'record.txt', url: 'https://example.test/record.txt?version=' + attachmentVersion },
      ] },
      conversation_parts: { conversation_parts: upstreamReply ? [
        { id: 'new-reply', part_type: 'comment', body: 'A late reply', created_at: start + 10, author: { type: 'user', id: 'c1' } },
        ...(sourceIdentityMismatch ? [{ id: 'unverified-reply', part_type: 'comment', body: 'Other account reply',
          created_at: start + 11, author: { type: 'user', id: 'c1' } }] : []),
      ] : [] },
    });
    return send(404, { message: 'not supported' });
  });
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => api.close(resolve)));
  const store = await openStore(':memory:', { username: 'owner', name: 'Workspace Owner' }, false, {},
    undefined, undefined, null, null, [], undefined, { apiBaseOverride: 'http://127.0.0.1:' + api.address().port });
  const workspace = await store.accounts.workspaceFor(1, 1);
  const selected = {
    contacts: true, contactEvents: true, conversations: true, contactNotes: true,
    teams: false, tags: false, attributes: false, companies: false, segments: false,
    knowledgeBase: false, internalArticles: false, macros: false, sequences: false,
    outbound: false, tickets: false, branding: false, teammateAvatars: false,
  };
  async function run(options) {
    const job = await store.intercomImport.startApiImport(workspace, 1, { token: 'test-token', selected, options });
    await store.intercomImport.waitForJob(job.id);
    const completed = await store.intercomImport.read(1, job.id);
    assert.equal(completed.state, 'completed', JSON.stringify(completed));
    return completed.summary;
  }
  const initial = await run({});
  assert.equal(initial.events.created, 40);
  const baseline = await store.conversation(1, (await store.list(1, 1))[0].id, 1);
  assert.equal(baseline.conversationTags.length, 1);
  assert.ok(baseline.messages.some(message => message.body.includes('[truncated]')));
  await store.setConversationTag(1, baseline.id, baseline.conversationTags[0].id, false);
  const contactId = await store.contacts.findExternal(1, '1');
  await store.contacts.saveProfile(1, contactId, { name: 'PlentyChat edited name' }, {}, {});
  const guest = await store.startChat(1, { name: 'Guest', email: signed.email, message: 'Guest conversation' });
  upstreamReply = true;
  attachmentVersion = 'renewed';
  const first = await run({ updatedSince: start });
  assert.equal(first.updateWindow.contactsScanned, 3);
  assert.equal(first.updateWindow.conversationsScanned, 2);
  assert.equal(first.conversations.localMetadataPreserved, 1);
  assert.equal(first.messages.created, 2);
  assert.equal(first.messages.updated, 1);
  assert.ok((await store.conversation(1, baseline.id, 1)).messages.some(message => message.body.startsWith(longOriginal + '\n[Attachment:') && message.body.includes('version=renewed')));
  assert.equal(first.events.created, 2);
  assert.equal(first.contactNotes.created, 1);
  const signedId = await store.contacts.findExternal(1, signed.external_id);
  assert.ok(signedId);
  assert.notEqual(signedId, guest.conversation.contactId);
  const signedThread = (await store.list(1, 1)).find(thread => thread.contactId === signedId);
  assert.ok(signedThread);
  await assert.rejects(() => store.widgetSession(1, guest.token, signedThread.id), { status: 404 });
  const unchangedId = await store.contacts.findExternal(1, '2');
  assert.equal((await store.contacts.profile(1, unchangedId)).attributes.find(attribute => attribute.label.toLowerCase() === 'plan').value, 'gold');
  assert.deepEqual((await (await store.contacts.profile(1, unchangedId)).notes).map(note => note.body), ['A late contact note']);
  const exactCount = await store.contactSearch.search(workspace, 1, {
    filter: { match: 'all', rules: [{ field: 'event:cutover-check', operator: 'count_is', value: 42 }] },
  });
  assert.deepEqual(exactCount.contacts.map(row => row.id), [unchangedId]);
  assert.equal((await store.contacts.profile(1, contactId)).name, 'PlentyChat edited name');
  const again = await run({ updatedSince: start });
  assert.equal(again.messages.created, 0);
  assert.equal(again.events.created, 0);
  const thread = await store.conversation(1, baseline.id, 1);
  assert.equal(thread.status, 'resolved');
  assert.equal(thread.conversationTags.length, 0);
  assert.equal(thread.messages.filter(message => message.body === 'A late reply').length, 1);

  sourceIdentityMismatch = true;
  const mismatched = await run({ updatedSince: start });
  assert.equal(mismatched.conversations.failed, 1);
  assert.equal(mismatched.updateWindow.nextStart, start);
  assert.equal(mismatched.messages.created, 0);
  assert.ok(!(await store.conversation(1, baseline.id, 1)).messages.some(message => message.body === 'Other account reply'));

  sourceIdentityMismatch = false;
  includeDeferred = true;
  const beforeSearches = searches;
  const deferred = await run({ updatedSince: start });
  assert.equal(deferred.updateWindow.conversationsScanned, 3);
  assert.equal(searches - beforeSearches, 3);
  assert.equal(deferred.conversations.failed, 1);
  assert.equal(deferred.conversations.created, 0);
  assert.equal(deferred.updateWindow.nextStart, start);

  contactLookupAvailable = true;
  clearPlan = true;
  const recovered = await run({ updatedSince: start });
  assert.equal(recovered.conversations.failed, 0);
  assert.equal(recovered.conversations.created, 1);
  assert.equal((await store.contacts.profile(1, unchangedId)).attributes.find(attribute => attribute.label.toLowerCase() === 'plan').value, null);
  const recoveredOwner = await store.contacts.findExternal(1, 'merchant-4');
  assert.ok(recoveredOwner);
  assert.ok((await store.list(1, 1)).some(conversation => conversation.contactId === recoveredOwner));
});

test('a record the database undoes takes its map entries and counts with it, and leaves records beside it alone', async () => {
  const setup = strict => {
    const connection = new DatabaseSync(':memory:');
    connection.exec('CREATE TABLE contacts (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE)');
    const db = openSqliteDatabase(connection, { strict });
    const records = recordJournal(db, { contacts: { created: 0, failed: 0 }, conflicts: [] });
    const { summary } = records;
    const contactMap = records.map();
    contactMap.set('known', 7);
    const importOne = (extId, email, { thenFail = false } = {}) => records.attempt(async () => {
      const { lastInsertRowid } = await db.run('INSERT INTO contacts (email) VALUES (?)', email);
      contactMap.set(extId, Number(lastInsertRowid));
      contactMap.delete('known');
      summary.contacts.created++;
      summary.contacts.pending = (summary.contacts.pending || 0) + 1;
      summary.conflicts.push(extId);
      if (thenFail) await db.run('INSERT INTO contacts (email) VALUES (?)', email);
    });
    const run = () => db.transaction(async () => {
      await importOne('c1', 'a@example.test');
      await importOne('c2', 'b@example.test', { thenFail: true }).catch(() => { summary.contacts.failed++; });
      // A record inside another: undone when the outer one is.
      await records.attempt(async () => {
        await importOne('c3', 'c@example.test');
        await db.run('INSERT INTO contacts (email) VALUES (?)', 'a@example.test');
      }).catch(() => { summary.contacts.failed++; });
    });
    return { db, summary, contactMap, run, records };
  };
  // Under tests (and on Postgres) the failed records' rows are undone, and so are their entries and counts.
  const tested = setup(true);
  await tested.run();
  assert.deepEqual([...tested.contactMap], [['c1', 1]]);
  assert.deepEqual(JSON.parse(JSON.stringify(tested.summary)), { contacts: { created: 1, failed: 2, pending: 1 }, conflicts: ['c1'] });
  assert.deepEqual((await tested.db.all('SELECT email FROM contacts')).map(row => row.email), ['a@example.test']);
  // Production SQLite keeps a failed record's rows, and so the map keeps their ids.
  const production = setup(false);
  await production.run();
  assert.deepEqual([...production.contactMap], [['c1', 1], ['c2', 2], ['c3', 3]]);
  assert.equal((await production.db.all('SELECT email FROM contacts')).length, 3);

  // Work beside a record (another conversation read at the same time) isn't undone with it.
  const beside = setup(true);
  let release;
  const failing = beside.db.transaction(() => beside.records.attempt(async () => {
    beside.summary.contacts.created++;
    beside.contactMap.set('mine', 1);
    await new Promise(resolve => { release = resolve; });
    throw new Error('record failed');
  })).catch(error => error.message);
  await new Promise(resolve => setImmediate(resolve));
  beside.summary.contacts.created += 5;
  beside.contactMap.set('theirs', 2);
  release();
  assert.equal(await failing, 'record failed');
  assert.equal(beside.summary.contacts.created, 5);
  assert.deepEqual([...beside.contactMap], [['known', 7], ['theirs', 2]]);
});
