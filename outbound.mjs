import { openTransfers, pageMatches } from './outbound-transfer.mjs';
import { randomBytes } from 'node:crypto';
import { companyCopy } from './sequence-company.mjs';
import { tokenHash } from './accounts.mjs';
import { deliveryAddressColumns } from './contact-search.mjs';
import { newMessageId } from './mail-identifiers.mjs';
import { campaignCohort, campaignConditions, campaignCopy, campaignEmailPolicy, campaignSettings, emailCategories, matchesReminder, scheduledDelivery } from './outbound-runtime.mjs';
import { openOutboundEventCampaigns } from './outbound-event-campaign.mjs';
import { readOutboundEmailDesign } from './outbound-email-design.mjs';
import { filterInOrder, mapInOrder } from './in-order.mjs';

export const emailPattern = /^[^\s@,;<>()[\]"\\]+@[^\s@,;<>()[\]"\\]+\.[^\s@.,;<>()[\]"\\]+$/u;

const validSegment = /^(?:new|active|all-users|all-leads|[1-9]\d{0,15})$/;
const transactionalWindow = 90 * 86_400_000;
// One round of scans of every continued campaign's audience takes this long (or 3 s a campaign, if that is longer).
export const transferPassMs = 5 * 60_000;
function emailExclusion(contact) {
  if (!contact?.email || contact.email.length > 254 || !emailPattern.test(contact.email)) return 'Missing or invalid email';
  return contact.emailExclusion;
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function clean(value, length, field) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > length) fail(400, field + ' must be at most ' + length + ' characters.');
  return text;
}

/**
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contacts
 * @param {ReturnType<typeof import('./office-hours.mjs').openOfficeHours>} officeHours
 * @param {ReturnType<typeof import('./outbound-audience-policy.mjs').openOutboundAudiencePolicy>} audiencePolicy
 * @param {ReturnType<typeof import('./outbound-email-design.mjs').openOutboundEmailAssets>} emailAssets
 * @param {ReturnType<typeof import('./outbound-engagement.mjs').openOutboundEngagement>} engagement
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {ReturnType<typeof import('./email.mjs').configureEmail>} options4
 * @param {(...args: any[]) => Promise<any>} deliverChat
 * @param {(...args: any[]) => Promise<any>} checkSequenceRun
 */
export function openOutbound(db, transaction, contacts, deliverChat, { emailMode = 'unavailable', from, provider } = {}, checkSequenceRun, officeHours, audiencePolicy, emailAssets, engagement, audit) {
  const email = { mode: emailMode, from, provider };
  const transfers=openTransfers(db,transaction,contacts,email,audit);
  const select = `SELECT m.id, m.name, m.channel, m.subject, m.body, m.author_id AS author, m.segment_id AS segmentId,
    m.segment_name AS segmentName, m.revision, m.queued_at AS queuedAt, m.updated_at AS updatedAt, m.matched,
    m.recipient_ids AS recipientIds, m.labels, m.paused_at AS pausedAt, m.runtime,
    COALESCE(m.version_group,m.id) AS versionGroup,m.version_number AS versionNumber,
    (SELECT COUNT(*) FROM outbound_deliveries d WHERE d.campaign_id=m.id AND d.state='sent' AND d.sent_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM contact_events e WHERE e.workspace_id=d.workspace_id AND e.contact_id=d.contact_id
        AND e.event_name=json_extract(m.runtime,'$.goal.event') AND e.id>COALESCE(d.goal_cursor,0)
        AND e.occurred_at BETWEEN d.sent_at/1000.0 AND (d.sent_at+json_extract(m.runtime,'$.goal.days')*86400000)/1000.0)) AS converted,
    (SELECT count(*) FROM outbound_deliveries WHERE campaign_id = m.id AND state IN ('queued', 'sending')) AS pending,
    ((SELECT count(*) FROM outbound_deliveries WHERE campaign_id = m.id AND state = 'sent') +
     (SELECT count(*) FROM outbound_event_deliveries WHERE campaign_id = m.id)) AS sent,
    (SELECT count(*) FROM outbound_deliveries WHERE campaign_id = m.id AND state = 'failed') AS failed
    FROM outbound_messages m WHERE m.workspace_id = ? AND m.deleted_at IS NULL`;
  const find = db.prepare(select + ' AND m.id = ?');
  const list = db.prepare(select + ' ORDER BY m.updated_at DESC, m.id DESC');
  const versions = db.prepare(select + ' AND (m.id=? OR m.version_group=?) ORDER BY m.version_number DESC');
  const nextVersionNumber = db.prepare('SELECT COALESCE(MAX(version_number),1)+1 AS number FROM outbound_messages WHERE workspace_id=? AND version_group=?');
  const cloneVersion = db.prepare(`INSERT INTO outbound_messages(workspace_id,author_id,name,channel,segment_id,segment_name,subject,body,updated_at,
    recipient_ids,runtime,labels,version_group,version_number) SELECT workspace_id,author_id,name,channel,segment_id,segment_name,subject,body,?,
    recipient_ids,?,labels,?,? FROM outbound_messages WHERE workspace_id=? AND id=? RETURNING id`);
  const errors = db.prepare(`SELECT reason, count(*) AS total FROM outbound_deliveries
    WHERE campaign_id = ? AND state IN ('failed', 'skipped') GROUP BY reason ORDER BY total DESC, reason`);
  const skippedRecipients = db.prepare(`SELECT p.name, d.address AS email, d.reason FROM outbound_deliveries d
    JOIN contacts p ON p.workspace_id = d.workspace_id AND p.id = d.contact_id
    WHERE d.workspace_id = ? AND d.campaign_id = ? AND d.state = 'skipped' ORDER BY d.id LIMIT 25`);
  const insert = db.prepare(`INSERT INTO outbound_messages(workspace_id, author_id, name, channel, segment_id, segment_name, subject,
    body, updated_at, recipient_ids, runtime) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const update = db.prepare(`UPDATE outbound_messages SET name = ?, channel = ?, segment_id = ?, segment_name = ?, subject = ?, body = ?,
    updated_at = ?, recipient_ids = ?, runtime = ?, revision = revision + 1 WHERE id = ?`);
  const launch = db.prepare(`UPDATE outbound_messages SET queued_at = ?, matched = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`);
  const recipient = db.prepare('SELECT ' + deliveryAddressColumns + ",json_extract(p.profile_data,'$.timezone') AS timezone," +
    "json_extract(p.profile_data,'$.role') AS role," +
    "(SELECT json_group_object(v.attribute_id,json(v.value)) FROM contact_attribute_values v WHERE v.workspace_id=p.workspace_id AND v.contact_id=p.id) AS attributes" +
    ' FROM contacts p WHERE p.workspace_id = ? AND p.id = ? AND p.archived_at IS NULL');
  const attribute = db.prepare('SELECT type,archived FROM contact_attributes WHERE workspace_id=? AND id=?');
  const workspaceName = db.prepare('SELECT name FROM workspaces WHERE id=?');
  const replyTeam = db.prepare('SELECT 1 FROM inbox_teams WHERE workspace_id = ? AND id = ?');
  const locateContact = db.prepare('SELECT id FROM contacts WHERE workspace_id=? AND archived_at IS NULL AND lower(trim(email))=lower(?) ORDER BY id LIMIT 2');
  const historicalMatch = db.prepare(`SELECT state,reason,COALESCE(assigned_at,started_at,due_at) AS matchedAt
    FROM outbound_deliveries WHERE workspace_id=? AND campaign_id=? AND contact_id=?`);
  const campaignJob = db.prepare(`INSERT INTO outbound_deliveries(workspace_id, contact_id, campaign_id, channel, address, due_at,cohort,assigned_at,state,reason,goal_cursor)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(campaign_id,contact_id) DO NOTHING`);
  const setWinner = db.prepare(`UPDATE outbound_messages SET runtime=json_set(runtime,'$.experiment.winner',?),
    revision=revision+1, updated_at=? WHERE workspace_id=? AND id=?`);
  const experimentStats = db.prepare(`SELECT d.cohort,COUNT(*) AS enrolled,SUM(d.state='sent') AS sent,SUM(
    CASE WHEN d.cohort='holdout' OR d.state='sent' THEN EXISTS (SELECT 1 FROM contact_events e
        WHERE e.workspace_id=d.workspace_id AND e.contact_id=d.contact_id AND e.event_name=json_extract(m.runtime,'$.goal.event')
        AND e.id>COALESCE(d.goal_cursor,0) AND e.occurred_at BETWEEN COALESCE(d.sent_at,d.assigned_at)/1000.0
        AND (COALESCE(d.sent_at,d.assigned_at)+json_extract(m.runtime,'$.goal.days')*86400000)/1000.0)
      ELSE 0 END) AS converted
    FROM outbound_deliveries d JOIN outbound_messages m ON m.id=d.campaign_id WHERE d.workspace_id=? AND d.campaign_id=?
      AND d.cohort IS NOT NULL GROUP BY d.cohort`);
  const existingCampaignContacts = db.prepare('SELECT contact_id AS id FROM outbound_deliveries WHERE campaign_id=?');
  const addMatched = db.prepare('UPDATE outbound_messages SET matched=matched+?,updated_at=? WHERE id=?');
  const ongoing = db.prepare(`SELECT id,workspace_id AS workspace,author_id AS author,segment_id AS segmentId,channel,runtime FROM outbound_messages
    WHERE queued_at IS NOT NULL AND deleted_at IS NULL AND paused_at IS NULL AND json_extract(runtime,'$.mode')='ongoing'
      AND COALESCE(json_extract(runtime,'$.startAt'),0)<=?
      AND COALESCE(json_extract(runtime,'$.stopAt'),9223372036854775807)>? ORDER BY id`);
  const endExpired = db.prepare(`UPDATE outbound_deliveries AS d SET state='skipped',reason='Campaign ended.'
    WHERE state='queued' AND EXISTS (SELECT 1 FROM outbound_messages m WHERE m.id=d.campaign_id
      AND json_extract(m.runtime,'$.stopAt')<=?) RETURNING workspace_id AS workspace`);
  const anyExpired = db.prepare(`SELECT 1 FROM outbound_deliveries AS d WHERE state='queued' AND EXISTS (SELECT 1 FROM
    outbound_messages m WHERE m.id=d.campaign_id AND json_extract(m.runtime,'$.stopAt')<=?) LIMIT 1`);
  const newestEvent = db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM contact_events');
  const skipCampaignContact = db.prepare(`INSERT INTO outbound_deliveries(workspace_id, contact_id, campaign_id, channel, address, due_at, state, reason)
    VALUES (?, ?, ?, ?, ?, ?, 'skipped', ?)`);
  const sequenceJob = db.prepare(`INSERT INTO outbound_deliveries(workspace_id, contact_id, run_id, step_index, channel, address, due_at, state, reason)
    VALUES (?, ?, ?, ?, 'email', ?, ?, ?, ?)`);
  const stepJob = db.prepare('SELECT state FROM outbound_deliveries WHERE run_id = ? AND step_index = ?');
  const skipStep = db.prepare("UPDATE outbound_deliveries SET state='skipped',reason='Message audience no longer matches.' WHERE run_id=? AND step_index=? AND state='queued'");
  const chatJobs = db.prepare(`SELECT d.id, d.workspace_id AS workspace, d.contact_id AS contact, d.campaign_id AS campaign, m.author_id AS author, m.name,
    CASE WHEN d.cohort='variant' THEN json_extract(m.runtime,'$.experiment.body') ELSE m.body END AS body, w.name AS workspaceName,
    json_extract(m.runtime,'$.transfer') AS transfer, m.segment_id AS transferSegment,
    json_extract(m.runtime,'$.banner') AS banner, json_extract(m.runtime,'$.senderMode') AS senderMode
    FROM outbound_deliveries d JOIN outbound_messages m ON m.id = d.campaign_id JOIN workspaces w ON w.id=d.workspace_id
    WHERE d.channel = 'in-app' AND d.state = 'queued' AND d.due_at <= ?
      AND m.paused_at IS NULL AND m.deleted_at IS NULL ORDER BY d.due_at, d.id LIMIT 100`);
  const teaser = db.prepare(`SELECT d.id, c.id AS thread, p.body FROM outbound_deliveries d
    JOIN outbound_messages m ON m.id=d.campaign_id AND m.workspace_id=d.workspace_id
    JOIN messages p ON p.id=d.message_id JOIN conversations c ON c.id=p.conversation_id AND c.workspace_id=d.workspace_id
    WHERE d.workspace_id=? AND d.contact_id=? AND c.contact_id=d.contact_id AND c.status!='resolved'
      AND d.channel='in-app' AND d.state='sent' AND d.sent_at>=? AND json_extract(m.runtime,'$.teaser')=1
      AND m.deleted_at IS NULL AND m.paused_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM messages reply WHERE reply.conversation_id=c.id AND reply.sender='customer' AND reply.id>p.id)
    ORDER BY d.sent_at DESC,d.id DESC LIMIT 1`);
  const banners = db.prepare(`SELECT m.id, json_extract(m.runtime,'$.transfer') AS transfer, m.segment_id AS segmentId, w.name AS workspaceName, m.author_id AS author,
    CASE WHEN d.cohort='variant' THEN json_extract(m.runtime,'$.experiment.body') ELSE m.body END AS body
    FROM outbound_deliveries d JOIN outbound_messages m ON m.id=d.campaign_id AND m.workspace_id=d.workspace_id
    JOIN workspaces w ON w.id=d.workspace_id
    WHERE d.workspace_id=? AND d.contact_id=? AND d.state='sent' AND d.channel='in-app' AND json_extract(m.runtime,'$.banner')=1
      AND m.deleted_at IS NULL AND m.paused_at IS NULL AND COALESCE(json_extract(m.runtime,'$.stopAt'),9223372036854775807)>?
    ORDER BY d.sent_at DESC,d.id DESC`);
  const mailPayload = `SELECT d.id, d.workspace_id AS workspace, d.contact_id AS contact, d.campaign_id AS campaign, m.author_id AS author, d.run_id AS run,
    json_extract(m.runtime,'$.transfer') AS transfer, m.segment_id AS transferSegment,
    r.company_snapshot AS companySnapshot,
    d.address, d.attempts, d.smtp_message_id AS wireId, d.smtp_provider_id AS providerId, COALESCE(d.sent_at, d.started_at) AS sentAt,
    d.message_id AS message, w.name AS workspaceName,
    d.email_subject_snapshot IS NOT NULL AS copyFrozen,
    json_extract(r.steps, '$[' || d.step_index || '].audienceSegment') AS sequenceAudience,
    json_extract(m.runtime,'$.emailCategory') AS emailCategory,
    json_extract(m.runtime,'$.emailPurpose') AS emailPurpose,
    json_extract(m.runtime,'$.includeOptedOut') AS includeOptedOut,
    json_extract(m.runtime,'$.emailDesign') AS emailDesign,
    COALESCE(json_extract(m.runtime,'$.trackEngagement'), json_extract(r.steps,'$[' || d.step_index || '].trackOpen'), 0) AS trackEngagement,
    COALESCE(d.email_subject_snapshot,CASE WHEN d.cohort='variant' THEN json_extract(m.runtime,'$.experiment.subject')
      ELSE COALESCE(m.subject,json_extract(r.steps, '$[' || d.step_index || '].subject')) END) AS subject,
    COALESCE(d.email_body_snapshot,CASE WHEN d.cohort='variant' THEN json_extract(m.runtime,'$.experiment.body')
      ELSE COALESCE(m.body,json_extract(r.steps, '$[' || d.step_index || '].body')) END) AS body
    FROM outbound_deliveries d JOIN workspaces w ON w.id = d.workspace_id
    LEFT JOIN outbound_messages m ON m.id = d.campaign_id
    LEFT JOIN sequence_runs r ON r.id = d.run_id`;
  const mailJob = db.prepare(mailPayload + ` LEFT JOIN sequences s ON s.id = r.sequence_id
    WHERE d.channel = 'email' AND d.state = 'queued' AND d.due_at <= ?
      AND ((d.campaign_id IS NOT NULL AND m.paused_at IS NULL AND m.deleted_at IS NULL
           AND COALESCE(json_extract(m.runtime,'$.stopAt'),9223372036854775807)>?)
        OR (r.state = 'running' AND s.state = 'live' AND s.exit_error IS NULL))
    ORDER BY d.due_at, d.id LIMIT 1`);
  const mailParent = db.prepare(mailPayload + ` WHERE d.workspace_id = ? AND lower(d.address) = lower(?) AND d.channel = 'email'
    AND d.state IN ('sending', 'sent', 'failed') AND (d.smtp_message_id = ? OR d.smtp_provider_id = ?) LIMIT 1`);
  const claim = db.prepare(`UPDATE outbound_deliveries SET state = 'sending', attempts = attempts + 1, started_at = ?, unsubscribe_hash = ?,
    smtp_message_id = ?, email_subject_snapshot=?, email_body_snapshot=?
    WHERE id = ?`);
  const finish = db.prepare('UPDATE outbound_deliveries SET state = ?, reason = ?, message_id = ? WHERE id = ?');
  const finishChat = db.prepare("UPDATE outbound_deliveries SET state='sent', message_id=?, sent_at=?,goal_cursor=? WHERE id=?");
  const finishMail = db.prepare('UPDATE outbound_deliveries SET state = ?, reason = ?, sent_at = ?, smtp_provider_id = ?,goal_cursor=? WHERE id = ?');
  const linkMail = db.prepare('UPDATE outbound_deliveries SET message_id = ? WHERE id = ?');
  const retry = db.prepare("UPDATE outbound_deliveries SET state = 'queued', due_at = ?, started_at = NULL, reason = NULL WHERE id = ?");
  const retryUncounted = db.prepare(`UPDATE outbound_deliveries SET state = 'queued', due_at = ?, started_at = NULL, reason = NULL,
    attempts = attempts - 1 WHERE id = ?`);
  const postpone = db.prepare(`UPDATE outbound_deliveries SET due_at = ? WHERE workspace_id = ? AND channel = 'email' AND state = 'queued'
    AND due_at <= ?`);
  const interrupt = db.prepare(`UPDATE outbound_deliveries SET state = 'failed', reason = 'Delivery was interrupted. Check your mail provider.'
    WHERE state = 'sending'`);
  const cancel = db.prepare(`UPDATE outbound_deliveries SET state = 'skipped', reason = 'Customer replied.'
    WHERE workspace_id = ? AND contact_id = ? AND state = 'queued' AND run_id IN
      (SELECT id FROM sequence_runs WHERE workspace_id = ? AND contact_id = ? AND state = 'stopped')`);
  const unsubscribeJob = db.prepare(`SELECT d.workspace_id AS workspace, lower(d.address) AS address,json_extract(m.runtime,'$.emailCategory') AS category
    FROM outbound_deliveries d LEFT JOIN outbound_messages m ON m.id=d.campaign_id WHERE d.unsubscribe_hash=?`);
  const categoryOptOut = db.prepare('SELECT 1 FROM campaign_email_opt_outs WHERE workspace_id=? AND address_hash=? AND category=?');
  const suppressCategory = db.prepare('INSERT OR IGNORE INTO campaign_email_opt_outs(workspace_id,address_hash,category) VALUES (?,?,?)');
  const suppress = db.prepare(`INSERT INTO email_suppressions(workspace_id, address, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`);
  const updatePreference = db.prepare(`UPDATE contacts SET profile_data = json_set(profile_data, '$.unsubscribedFromEmails', json('true')),
    updated_at = ? WHERE workspace_id = ? AND lower(trim(email)) = ?`);
  const eventCampaigns = openOutboundEventCampaigns(db, {contacts,recipient:(...args)=>recipient.get(...args),policy:audiencePolicy,
    deliver:deliverChat,addMatched:(...args)=>addMatched.run(...args),transaction});

  async function raw(workspace, id) {
    const row = await find.get(workspace.id, id);
    if (!row) fail(404, 'Outbound message not found.');
    return row;
  }

  async function history(workspace, user, id) {
    const { versionGroup: root } = await raw(workspace,id);
    return (await versions.all(workspace.id,root,root)).map(record=>{
      const { id, name, state, segmentName, recipientIds, queuedAt, matched, sent, failed, skipped, versionNumber }=shape(record,workspace,user);
      return { id,name,state,audience:segmentName||'Audience not selected',selected:recipientIds.length,
        queuedAt,matched,sent,failed,skipped,versionNumber };
    });
  }

  async function createVersion(workspace,user,id,input,now=Date.now()) {
    return transaction(async ()=>{
      const row=await raw(workspace,id);
      if (workspace.role !== 'owner' && row.author !== user) fail(403, 'Only the creator or a workspace owner can create a version.');
      if (row.revision !== input?.revision) fail(412,'This version changed. Reopen it before continuing.');
      if (row.queuedAt===null) fail(409,'Publish this draft before creating another version.');
      if (JSON.parse(row.runtime).transfer) fail(409,'Use the transfer tool to preserve recipient exclusions.');
      const root=row.versionGroup;
      const [latest]=await versions.all(workspace.id,root,root);
      if (latest.queuedAt===null) return read(workspace,user,latest.id);
      if (latest.id!==id) fail(409,'Open the newest published version to create a draft.');
      const runtime=campaignSettings(JSON.parse(row.runtime));
      if (runtime.experiment) runtime.experiment.winner=null;
      if (runtime.startAt <= now) runtime.startAt=null;
      if (runtime.stopAt <= now) runtime.stopAt=null;
      const {number}=await nextVersionNumber.get(workspace.id,root);
      const result=await cloneVersion.get(now,JSON.stringify(runtime),root,number,workspace.id,id);
      return read(workspace,user,result.id);
    });
  }

  function shape(row, workspace, user) {
    const { author, recipientIds, labels, runtime, ...result } = row;
    result.recipientIds = JSON.parse(recipientIds);
    result.labels = JSON.parse(labels);
    const stored=JSON.parse(runtime);
    result.runtime=stored.mode==='continuation' ? {...campaignSettings({...stored,mode:'ongoing'}),transfer:stored.transfer}
      : campaignSettings(stored);
    result.source = 'standalone';
    result.sender = row.channel === 'email' ? email.from || workspace.name : result.runtime.senderMode === 'owner' ? 'Contact owner' : workspace.name;
    result.state = row.pausedAt != null ? 'paused' : row.queuedAt === null ? 'draft' : row.pending ? 'sending' : row.failed ? 'completed_with_errors' : 'sent';
    if (row.queuedAt !== null && row.pausedAt == null && result.runtime.mode !== 'one-off') {
      result.state = result.runtime.stopAt && result.runtime.stopAt <= Date.now() ? 'sent' :
        result.runtime.startAt > Date.now() ? 'scheduled' : 'live';
    }
    result.skipped = row.matched - row.pending - row.sent - row.failed;
    result.canEdit = row.queuedAt === null && (workspace.role === 'owner' || author === user);
    result.canManage = workspace.role === 'owner' || author === user;
    return result;
  }

  async function read(workspace, user, id) {
    const result = shape(await raw(workspace, id), workspace, user);
    return { message: result, issues: result.queuedAt === null ? [] : (await errors.all(id)),
      excluded: result.queuedAt === null ? [] : (await skippedRecipients.all(workspace.id, id)),
      cohorts: result.runtime.experiment ? (await experimentStats.all(workspace.id,id)) : [] };
  }

  async function segment(workspace, user, id) {
    if (typeof id !== 'string' || !validSegment.test(id)) fail(400, 'Choose a saved segment.');
    const match = (await contacts.catalog(workspace, user)).segments.find(item => item.id === id);
    if (!match) fail(422, 'Choose a saved segment from this workspace.');
    return match;
  }

  async function previewAuthor(workspace, user, campaignId) {
    if (campaignId === undefined) return user;
    if (!Number.isSafeInteger(campaignId) || campaignId < 1) fail(400, 'Choose a valid campaign.');
    return (await raw(workspace, campaignId)).author;
  }

  async function selectedContacts(workspace, ids) {
    if (!Array.isArray(ids) || ids.length > 250 || ids.some(id => !Number.isSafeInteger(id) || id < 1))
      fail(400, 'Select up to 250 contacts.');
    return (await mapInOrder([...new Set(ids)], async id => {
      const contact = await recipient.get(workspace.id,id);
      if (!contact) fail(422, 'Select contacts in this workspace.');
      return contact;
    }));
  }

  async function categoryReason(workspace,address,category) {
    return category && address && (await categoryOptOut.get(workspace,tokenHash(address.toLowerCase()),category))
      ? 'Unsubscribed from '+emailCategories[category] : null;
  }

  async function deliveryReason(workspace, contact, policy, now, expectedAddress) {
    const exclusion = emailExclusion(contact);
    const transactional = policy.emailPurpose === 'transactional';
    if (exclusion && !(transactional && policy.includeOptedOut && exclusion === 'Unsubscribed')) return exclusion;
    if (expectedAddress !== undefined && contact.email !== expectedAddress) return 'Email address changed';
    if (!transactional) return categoryReason(workspace, contact.normalizedEmail, policy.emailCategory);
    const lastSeen = Date.parse(contact?.lastSeenAt);
    if (!Number.isFinite(lastSeen) || lastSeen <= now - transactionalWindow || lastSeen > now)
      return 'Last seen outside the 90-day transactional window';
    return null;
  }

  async function audience(workspace, id, channel, now, ids, authors, policy) {
    if (channel !== 'email' && channel !== 'in-app') fail(400, 'Choose a delivery channel.');
    const all = ids.length ? (await selectedContacts(workspace,ids)) : (await contacts.segmentAudience(workspace.id, id, now));
    const used = new Set();
    const eligible = [];
    const excluded = [];
    const outsidePolicy = await audiencePolicy.guard(workspace.id, authors);
    for (const contact of all) {
      const issue = outsidePolicy(contact) || (channel === 'in-app' ? (contact.messengerAllowed ? null : 'Messenger identity unavailable') :
        (await deliveryReason(workspace.id, contact, policy, now)) ||
        (used.has(contact.normalizedEmail) ? 'Duplicate email address' : null));
      if (issue) {
        excluded.push({ ...contact, reason: issue });
        continue;
      }
      if (channel === 'email') used.add(contact.normalizedEmail);
      eligible.push(contact);
    }
    return { all, eligible, excluded };
  }

  async function preview(workspace, user, { segmentId, channel, recipientIds = [], sampleBody, campaignId, ...policy }, now = Date.now()) {
    if (!Array.isArray(recipientIds)) fail(400, 'Choose contacts or a saved segment.');
    if (!recipientIds.length) await segment(workspace, user, segmentId);
    else if (segmentId) fail(400, 'Choose contacts or a saved segment.');
    const author = await previewAuthor(workspace, user, campaignId);
    const { all, eligible, excluded } = await audience(workspace, segmentId, channel, now, recipientIds, [user, author], campaignEmailPolicy(policy));
    const body = sampleBody === undefined ? undefined : clean(sampleBody,4000,'Message');
    return { matched: all.length, eligible: eligible.length, sample: (await mapInOrder(eligible.slice(0, 5), async ({ id,name,email }) => ({
      name, ...(channel === 'email' && { email }), ...(body !== undefined && {
        copy:campaignCopy(body,await recipient.get(workspace.id,id),workspace.name),
      }),
    }))),
      excluded: excluded.slice(0, 25).map(({ name, email, reason }) => ({ name, ...(channel === 'email' && { email }), reason })) };
  }

  async function diagnose(workspace,user,{reference,segmentId,recipientIds=[],channel,campaignId,...policy},now=Date.now()) {
    if (typeof reference!=='string' || !reference.trim() || reference.length>254) fail(400,'Enter a contact email or numeric ID.');
    const value=reference.trim();
    const matches=/^\d+$/.test(value) ? [{id:Number(value)}] : (await locateContact.all(workspace.id,value));
    if (matches.length>1) fail(409,'More than one contact uses that email. Enter a contact ID.');
    const contactId=matches[0]?.id;
    const person=Number.isSafeInteger(contactId) && (await recipient.get(workspace.id,contactId));
    if (!person) fail(404,'Contact not found in this workspace.');
    const author = await previewAuthor(workspace, user, campaignId);
    if (!['in-app','email'].includes(channel)) fail(400,'Choose a delivery channel.');
    if (!Array.isArray(recipientIds)) fail(400,'Select up to 250 contacts.');
    const { name:audienceName,...explanation }=recipientIds.length ?
      {name:'Selected contacts',matched:(await selectedContacts(workspace,recipientIds)).some(item=>item.id===contactId),rules:[]} :
      (await contacts.explainSegmentContact(workspace.id,(await segment(workspace,user,segmentId)).id,contactId,now));
    const eligibility=explanation.matched ? (await audiencePolicy.guard(workspace.id, [user, author]))(person)
      || (channel==='in-app' ? !person.messengerAllowed && 'Messenger identity unavailable' :
        (await deliveryReason(workspace.id, person, campaignEmailPolicy(policy), now))) || null : null;
    return { name:person.name,audienceName,...explanation,eligibility,
      previous:campaignId===undefined ? null : (await historicalMatch.get(workspace.id,campaignId,contactId))||null };
  }

  async function save(workspace, user, id, payload) {
    const { channel, segmentId = '', recipientIds = [] } = payload;
    if (channel !== 'email' && channel !== 'in-app') fail(400, 'Choose a delivery channel.');
    const name = clean(payload.name, 80, 'Name');
    const subject = channel === 'email' ? clean(payload.subject, 160, 'Subject') : '';
    const body = clean(payload.body, 4000, 'Message');
    const runtime = campaignSettings(payload.runtime);
    if ((runtime.senderMode || runtime.replyTeamId) && (channel !== 'in-app' || runtime.banner || runtime.mode === 'event'))
      fail(400, 'Sender and reply routing apply to delivered Messenger campaign messages.');
    if (runtime.replyTeamId && !(await replyTeam.get(workspace.id, runtime.replyTeamId))) fail(400, 'Choose a reply team in this workspace.');
    if ((runtime.emailDesign || runtime.trackEngagement) && channel!=='email') fail(400, 'Design and engagement tracking are for email messages.');
    if (runtime.emailDesign?.imageId && !(await emailAssets.read(workspace.id,runtime.emailDesign.imageId))) fail(404,'Email image not found.');
    if (channel !== 'email' && runtime.emailCategory) fail(400,'Subscription categories are for email campaigns.');
    if (channel !== 'email' && runtime.emailPurpose) fail(400, 'Email purpose only applies to email campaigns.');
    if (channel !== 'in-app' && (runtime.banner || runtime.teaser || runtime.mode === 'event'))
      fail(400, 'Use the in-app channel for website banners, launcher previews, and repeating events.');
    if (!name) fail(400, 'Enter a message name.');
    if (/[\r\n]/.test(subject)) fail(400, 'Enter a subject on one line.');
    if (runtime.experiment?.winner) fail(400,'Choose the winner after launching the campaign.');
    for (const key of new Set([subject,body,runtime.experiment?.subject||'',runtime.experiment?.body||''].flatMap(campaignConditions))) {
      if (key.startsWith('attribute:') && !(await attribute.get(workspace.id,Number(key.slice(10))))) fail(400,'Choose a workspace contact attribute.');
    }
    return transaction(async () => {
      const row = id === undefined ? null : (await raw(workspace, id));
      if (row && !shape(row, workspace, user).canEdit) fail(403, 'This message cannot be edited.');
      if (row && row.revision !== payload.revision) fail(412, 'This message changed. Reopen it before saving.');
      const selected = await selectedContacts(workspace,recipientIds);
      if (runtime.anniversary) {
        const field=await attribute.get(workspace.id,runtime.anniversary.attributeId);
        if (field?.type!=='date' || field.archived) fail(400,'Choose an active contact date attribute.');
      }
      if (segmentId && selected.length) fail(400, 'Choose contacts or a saved segment.');
      if (runtime.mode !== 'one-off' && selected.length) fail(400, 'An ongoing or event campaign needs a saved segment.');
      const target = segmentId ? (await segment(workspace, user, segmentId)) : null;
      const values = [name, channel, target?.id ?? '', target?.name ?? (selected.length ? 'Selected contacts' : ''),
        subject, body, Date.now(), JSON.stringify(selected.map(contact => contact.id)), JSON.stringify(runtime)];
      const savedId = row ? id : (await insert.get(workspace.id, user, ...values)).id;
      if (row) await update.run(...values, id);
      return read(workspace, user, savedId);
    });
  }

  async function queueContact(workspace, campaign, channel, contact, runtime, now) { return transaction(async () => {
    const profile = await recipient.get(workspace,contact.id);
    if (!profile || !matchesReminder(runtime,profile,now)) return 0;
    const schedule = runtime.timing === 'workspace' ? (await officeHours.effective(workspace,null)) : null;
    const due = scheduledDelivery(runtime,profile,schedule,now);
    if (due === null || !matchesReminder(runtime,profile,due)) return 0;
    const cohort = campaignCohort(campaign,contact.id,runtime.experiment);
    const held = cohort === 'holdout';
    return (await campaignJob.run(workspace,contact.id,campaign,channel,channel === 'email' ? contact.email : null,due,cohort,now,
      held ? 'skipped' : 'queued',held ? 'Experiment holdout' : null,held ? (await newestEvent.get()).id : null)).changes;
  }); }

  async function send(workspace, user, id, { revision, eligible: expected }, now = Date.now()) {
    return transaction(async () => {
      const row = await raw(workspace, id);
      if (workspace.role !== 'owner' && row.author !== user) fail(403, 'Only the creator or a workspace owner can send this message.');
      if (row.pausedAt != null) fail(409, 'Resume this campaign before sending.');
      if (row.queuedAt !== null) return read(workspace, user, id);
      if (row.revision !== revision) fail(412, 'This message changed. Reopen it before sending.');
      if (!row.body || (row.channel === 'email' && !row.subject)) fail(400, 'Complete the message and its subject before sending.');
      if (row.channel === 'email' && workspace.environment === 'developer') fail(409, 'Email delivery is disabled in developer workspaces.');
      if (row.channel === 'email' && email.mode === 'unavailable') fail(409, 'Connect an email sender before sending.');
      const runtime = campaignSettings(JSON.parse(row.runtime));
      if (runtime.experiment?.percent && (!runtime.experiment.body || row.channel === 'email' && !runtime.experiment.subject))
        fail(400,'Complete the variant message and its email subject before launching.');
      if (runtime.stopAt !== null && now >= runtime.stopAt) fail(409, 'The campaign stop time has passed.');
      if (runtime.timing === 'workspace' && !(await officeHours.effective(workspace.id,null)))
        fail(422,'Configure workspace office hours before launching this campaign.');
      const { all, eligible, excluded } = await audience(workspace, row.segmentId, row.channel, now, JSON.parse(row.recipientIds), [user, row.author], runtime);
      if (!eligible.length && runtime.mode === 'one-off') fail(422, 'This segment has no eligible recipients.');
      if (eligible.length !== expected) fail(409, 'The audience changed. Review the updated recipients before sending.');
      if (runtime.mode !== 'one-off') {
        if (runtime.mode === 'event') await eventCampaigns.initialize(id,(await newestEvent.get()).id);
        await launch.run(now,0,now,id);
        return read(workspace,user,id);
      }
      for (const contact of eligible) {
        if (!(await queueContact(workspace.id,id,row.channel,contact,runtime,now)))
          await skipCampaignContact.run(workspace.id,contact.id,id,row.channel,row.channel === 'email' ? contact.email : null,now,'No delivery window before campaign ends.');
      }
      for (const contact of excluded) {
        await skipCampaignContact.run(workspace.id, contact.id, id, row.channel,
          row.channel === 'email' ? contact.email : null, now, contact.reason);
      }
      await launch.run(now, all.length, now, id);
      return read(workspace, user, id);
    });
  }

  async function chooseWinner(workspace,user,id,{ winner,revision },now=Date.now()) {
    if (!['control','variant'].includes(winner)) fail(400,'Choose version A or B.');
    return transaction(async () => {
      const row=await raw(workspace,id);
      const experiment=campaignSettings(JSON.parse(row.runtime)).experiment;
      if (workspace.role!=='owner' && row.author!==user) fail(403,'Only the creator or an owner can choose a winner.');
      if (row.revision!==revision) fail(412,'This campaign changed. Reopen it before choosing a winner.');
      if (row.queuedAt===null || !experiment?.percent) fail(409,'Launch a campaign with both versions before choosing a winner.');
      await setWinner.run(winner,now,workspace.id,id);
      return read(workspace,user,id);
    });
  }

  async function transferExclusion(job,now) {
    if (!job.transfer) return null;
    const rule=JSON.parse(job.transfer);
    const reason=await transfers.reason(job.workspace,job.campaign,job.contact,rule,now);
    if (reason) return reason;
    try {
      return (await contacts.matchesSegmentContact(job.workspace,job.transferSegment,job.contact,now)) ? null : 'Audience no longer matches';
    } catch (error) {
      if (error.status===422) return 'Audience unavailable';
      throw error;
    }
  }

  // Whether contact id may join continued campaign c now: its historical and current audience checks, which only
  // read. The recipient if it may, else null. guard is the campaign's audience policy, when the caller has it already.
  async function enrollable(c,id,now,guard=null) {
    const {workspace,id:campaign,channel,author,runtime}=c;
    if ((await historicalMatch.get(workspace,campaign,id)) || (await transfers.reason(workspace,campaign,id,runtime.transfer,now))) return null;
    const p=await recipient.get(workspace,id);
    if (!p) return null;
    const outside=guard || (await audiencePolicy.guard(workspace,[author]));
    if (outside(p) || (channel==='in-app' ? !p.messengerAllowed : (await deliveryReason(workspace,p,runtime,now)))) return null;
    return p;
  }

  // Continue an imported campaign only after both its historical and current audience checks pass.
  async function enroll(c,id,now) { return transaction(async () => {
    const p=await enrollable(c,id,now);
    if (!p || !(await queueContact(c.workspace,c.id,c.channel,p,c.runtime,now))) return false;
    await addMatched.run(1,now,c.id);
    return true;
  }); }

  const visit=db.prepare(`UPDATE contacts SET profile_data=json_set(profile_data,
      '$.webSessions',COALESCE(json_extract(profile_data,'$.webSessions'),0)+1,
      '$.firstSeenAt',COALESCE(json_extract(profile_data,'$.firstSeenAt'),created_at),
      '$.lastSeenAt',?) WHERE workspace_id=? AND id=? AND archived_at IS NULL
      AND COALESCE(json_extract(profile_data,'$.lastSeenAt'),'')<?`);
  const newVisit=db.prepare(`SELECT 1 FROM contacts WHERE workspace_id=? AND id=? AND archived_at IS NULL
      AND COALESCE(json_extract(profile_data,'$.lastSeenAt'),'')<?`);
  // Runs on every verified Messenger launcher check on a page campaign's site. Only a new visit (30 minutes after the
  // last) is written. Whether the visitor joins a page campaign is checked with reads; only one who does is enrolled,
  // in a transaction where enroll checks again.
  async function pageVisit(workspace,id,origin,path,now=Date.now()) {
    const site=(await transfers.list()).filter(c=>c.workspace===workspace && c.runtime.transfer.page?.origin===origin);
    if (!site.length) return false;
    const sessionStart=new Date(now-1800000).toISOString();
    if (await newVisit.get(workspace,id,sessionStart)) await visit.run(new Date(now).toISOString(),workspace,id,sessionStart);
    const ready=await filterInOrder(site, async c => {
      if (!pageMatches(c.runtime.transfer.page,origin,path)) return false;
      try {
        return Boolean((await contacts.matchesSegmentContact(workspace,c.segmentId,id,now)) && (await enrollable(c,id,now)));
      } catch(error) { if (error.status!==422) throw error; return false; }
    });
    let added=false;
    for (const c of ready) {
      try { if ((await enroll(c,id,now))) added=true; }
      catch(error) { if (error.status!==422) throw error; }
    }
    return added;
  }

  // A continued campaign's members are found by a scan of its audience, PlentyChat's heaviest read. One campaign is
  // scanned at a time, spread so that a round of them all takes transferPassMs: a contact who comes to match is
  // enrolled within about 5 minutes. Page campaigns only enter through a verified widget visit. Finding the members
  // only reads, so it happens before deliverInApp's transaction; enroll checks each one again inside it.
  let nextScan=0, cursor=0;
  async function transferCandidates(now) {
    if (now<nextScan) return null;
    const rows=(await transfers.list()).filter(c=>!c.runtime.transfer.page);
    nextScan=now+Math.max(3000,Math.floor(transferPassMs/Math.max(rows.length,1)));
    if (!rows.length) { nextScan=now+3000; return null; }
    const c=rows.find(item=>item.id>cursor)||rows[0];
    cursor=c.id;
    try {
      return { c, members: await contacts.transferMembers(c.workspace,c.segmentId,now,c.runtime.transfer.since) };
    } catch(error) { if(error.status!==422) throw error; return null; }
  }

  // On Postgres a write transaction holds the database's write lock, so every web process's writes wait for it. This
  // runs every second and most seconds have nothing to write, so each part reads first and opens a transaction only
  // for work it found. The slow reads (the scan's members, each ongoing campaign's audience) happen outside the
  // transactions, one campaign at a time; each campaign then queues its contacts in a short transaction of its own,
  // after checking it is still ongoing. queueContact and enroll check each contact again.
  async function deliverInApp(now) {
    const inbox = new Set();
    const changed = new Set();
    const transfer = await transferCandidates(now);
    if (await anyExpired.get(now)) await transaction(async () => {
      for (const record of (await endExpired.all(now))) changed.add(record.workspace);
    });
    await eventCampaigns.process(now,inbox,changed);
    if (transfer) {
      // Most members were enrolled or ruled out on an earlier scan: each is checked with reads alone, and only those
      // that pass are enrolled, in one transaction.
      const guard = await audiencePolicy.guard(transfer.c.workspace,[transfer.c.author]);
      const ready = await filterInOrder(transfer.members, async ({id}) => Boolean(await enrollable(transfer.c,id,now,guard)));
      if (ready.length) await transaction(async () => {
        if (!(await transfers.list()).some(c => c.id === transfer.c.id && !c.runtime.transfer.page)) return;
        for (const {id} of ready) if ((await enroll(transfer.c,id,now))) changed.add(transfer.c.workspace);
      });
    }
    for (const campaign of (await ongoing.all(now,now))) {
      const runtime = campaignSettings(JSON.parse(campaign.runtime));
      let eligible;
      try { ({ eligible } = await audience({ id:campaign.workspace },campaign.segmentId,campaign.channel,now,[],[campaign.author],runtime)); }
      catch (error) { if (error.status === 422) continue; throw error; }
      const queued = new Set((await existingCampaignContacts.all(campaign.id)).map(row => row.id));
      if (eligible.every(contact => queued.has(contact.id))) continue;
      await transaction(async () => {
        if (!(await ongoing.all(now,now)).some(row => row.id === campaign.id)) return;
        const enrolled = new Set((await existingCampaignContacts.all(campaign.id)).map(row => row.id));
        let added = 0;
        for (const contact of eligible) {
          if (!enrolled.has(contact.id)) added += await queueContact(campaign.workspace,campaign.id,campaign.channel,contact,runtime,now);
        }
        if (added) { await addMatched.run(added,now,campaign.id); changed.add(campaign.workspace); }
      });
    }
    if ((await chatJobs.all(now)).length) await transaction(async () => {
      for (const job of (await chatJobs.all(now))) {
        changed.add(job.workspace);
        const contact = await recipient.get(job.workspace, job.contact);
        const policyReason = (await transferExclusion(job,now)) || (await audiencePolicy.guard(job.workspace, [job.author]))(contact);
        if (policyReason) {
          await finish.run('skipped', policyReason, null, job.id);
          continue;
        }
        if (!contact?.messengerAllowed) {
          await finish.run('skipped', 'Messenger identity unavailable.', null, job.id);
          continue;
        }
        const body = campaignCopy(job.body,contact,job.workspaceName).slice(0,4000);
        if (!body.trim()) {
          await finish.run('skipped','Personalized message was empty.',null,job.id);
          continue;
        }
        if (job.banner) {
          await finishChat.run(null, now, (await newestEvent.get()).id, job.id);
          continue;
        }
        const id = await deliverChat(job.workspace, job.contact, job.name, body, new Date(now).toISOString(), job.senderMode);
        await finishChat.run(id, now, (await newestEvent.get()).id, job.id);
        inbox.add(job.workspace);
      }
    });
    return { inbox, changed };
  }

  async function claimEmail(now) {
    // The email queue asks every second: it reads first, and takes the database's write lock only for an email to send.
    if (!(await mailJob.get(now,now))) return null;
    return transaction(async () => {
      const job = await mailJob.get(now,now);
      if (!job) return null;
      if (job.run !== null && !(await checkSequenceRun(job.run, now))) return job;
      const contact = await recipient.get(job.workspace, job.contact);
      const policyReason = job.campaign !== null ? (await audiencePolicy.guard(job.workspace, [job.author]))(contact) : null;
      const reason = (await transferExclusion(job,now)) || policyReason || (await deliveryReason(job.workspace, contact, job, now, job.address));
      if (reason) {
        await finish.run('skipped', reason, null, job.id);
        return job;
      }
      if ((job.campaign !== null || job.sequenceAudience || job.companySnapshot) && !job.copyFrozen) {
        const company = job.companySnapshot ? JSON.parse(job.companySnapshot) : null;
        job.subject=companyCopy(campaignCopy(job.subject,contact,job.workspaceName),company).replace(/[\r\n]+/g,' ').trim().slice(0,160);
        job.body=companyCopy(campaignCopy(job.body,contact,job.workspaceName),company).slice(0,4000);
        if (!job.subject || !job.body.trim()) {
          await finish.run('skipped','Personalized message or subject was empty.',null,job.id);
          return job;
        }
      }
      const token = job.emailPurpose === 'transactional' ? null : randomBytes(32).toString('base64url');
      const wireId = job.wireId || newMessageId(from);
      const emailDesign = job.emailDesign ? JSON.parse(job.emailDesign) : null;
      const emailImage = emailDesign?.imageId ? (await emailAssets.read(job.workspace,emailDesign.imageId)) : null;
      if (emailDesign?.imageId && !emailImage) {
        await finish.run('skipped','Email design image unavailable.',null,job.id);
        return job;
      }
      await claim.run(now, token ? tokenHash(token) : null, wireId, job.subject, job.body, job.id);
      const trackingToken=job.trackEngagement ? (await engagement.mint(job.id,emailDesign?.actionUrl)) : null;
      return { ...job, emailDesign, emailImage, trackingToken, wireId, token, ready: true, attempts: job.attempts + 1 };
    });
  }

  async function finishEmail(job, error, now = Date.now(), providerId = null) { return transaction(async () => {
    const code = Number(error?.responseCode);
    if (!error) await finishMail.run('sent', null, now, providerId, (await newestEvent.get()).id, job.id);
    // Today's allowance is used up: this email and the workspace's others due by now wait together for the next one, so they don't
    // hold up other workspaces' mail one by one.
    else if (error.postponedUntil) {
      await retryUncounted.run(error.postponedUntil, job.id);
      await postpone.run(error.postponedUntil, job.workspace, now);
    }
    // The email's image is in a file store that didn't answer: it waits for the store without using up an attempt.
    else if (error.fileStoreUnavailable) await retryUncounted.run(now + 60_000, job.id);
    else if (code >= 400 && code < 500 && job.attempts < 3)
      await retry.run(now + job.attempts * 30_000, job.id);
    else await finishMail.run('failed', code >= 400 && code < 600 ? 'Mail server response ' + code + '.' : 'Mail delivery could not be confirmed.', null, null, null, job.id);
  }); }

  async function sequenceEmail(workspace, contact, run, step, now) { return transaction(async () => {
    const existing = await stepJob.get(run, step);
    if (existing) return ['queued', 'sending'].includes(existing.state);
    const target = await recipient.get(workspace, contact);
    const reason = emailExclusion(target);
    if (reason) {
      await sequenceJob.run(workspace, contact, run, step, target?.email ?? '', now, 'skipped',
        reason);
      return false;
    }
    await sequenceJob.run(workspace, contact, run, step, target.email, now, 'queued', null);
    return true;
  }); }

  async function unsubscribe(token) {
    return transaction(async () => {
      const job = await unsubscribeJob.get(tokenHash(token));
      if (!job) return null;
      if (job.category) {
        await suppressCategory.run(job.workspace,tokenHash(job.address),job.category);
        return job.workspace;
      }
      const now = Date.now();
      await suppress.run(job.workspace, job.address, now);
      await updatePreference.run(new Date(now).toISOString(), job.workspace, job.address);
      return job.workspace;
    });
  }

  async function testEmail(workspace,input) {
    if (workspace.environment === 'developer') fail(409, 'Email delivery is disabled in developer workspaces.');
    if (!['smtp','demo'].includes(emailMode)) fail(409,'Connect an email sender before sending a test.');
    const address=clean(input?.address,254,'Recipient email');
    const subject=clean(input?.subject,160,'Subject');
    const body=clean(input?.body,4000,'Message');
    if (!emailPattern.test(address) || !body || !subject || /[\r\n]/.test(subject)) fail(400,'Enter an email address, a one-line subject, and a message.');
    const emailDesign=readOutboundEmailDesign(input.emailDesign);
    const emailImage=emailDesign?.imageId ? (await emailAssets.read(workspace.id,emailDesign.imageId)) : null;
    if (emailDesign?.imageId && !emailImage) fail(404,'Email image not found.');
    const sample={name:'Test recipient',role:'User'};
    const sampleBody=campaignCopy(body,sample,workspace.name).slice(0,4000);
    const sampleSubject=campaignCopy(subject,sample,workspace.name).replace(/[\r\n]+/g,' ').trim().slice(0,153);
    if (!sampleBody.trim() || !sampleSubject) fail(400,'Write a non-empty test message and subject.');
    return {address,subject:'[Test] '+sampleSubject,body:sampleBody,emailDesign,emailImage,wireId:newMessageId(from),workspaceName:workspace.name};
  }

  return {
    email, transfers, pageVisit, preview, diagnose, save, send, read, history, createVersion, chooseWinner, deliverInApp, claimEmail, finishEmail, sequenceEmail, unsubscribe, testEmail,
    renderSequenceCopy: async (workspace, contact, body, company) =>
      companyCopy(campaignCopy(body, await recipient.get(workspace, contact), (await workspaceName.get(workspace))?.name), company).slice(0, 4000),
    async teaser(workspace, contact, now=Date.now()) {
      const row = await teaser.get(workspace, contact, now - 7 * 86_400_000);
      if (!row) return null;
      const text = row.body.replace(/\s+/g, ' ').trim();
      return { id:row.id, thread:row.thread, text:text.length>180 ? text.slice(0,177)+'…' : text };
    },
    async banner(workspace, contact, now=Date.now(),origin,path) {
      const profile=await recipient.get(workspace,contact);
      if (!profile?.messengerAllowed) return null;
      for (const row of (await banners.all(workspace,contact,now))) {
        if ((await audiencePolicy.guard(workspace,[row.author]))(profile)) continue;
        try {
          if (row.segmentId && !(await contacts.matchesSegmentContact(workspace,String(row.segmentId),contact,now))) continue;
        } catch(error) {
          if (![400,404,422].includes(error.status)) throw error;
          continue;
        }
        const transfer=row.transfer && JSON.parse(row.transfer);
        if (transfer && (!pageMatches(transfer.page,origin,path) || (await transfers.reason(workspace,row.id,contact,transfer,now)))) continue;
        const text=campaignCopy(row.body,profile,row.workspaceName).trim().slice(0,4000);
        if (text) return {id:row.id,text,...(transfer && {action:transfer.page.action})};
      }
      return null;
    },
    skipSequenceEmail: (run,step) => skipStep.run(run,step),
    emailParent: (workspace, address, id) => mailParent.get(workspace, address, id, id),
    linkEmail: (delivery, message) => linkMail.run(message, delivery),
    list: async (workspace, user) => (await list.all(workspace.id)).map(row => shape(row, workspace, user)),
    canUnsubscribe: async token => Boolean((await unsubscribeJob.get(tokenHash(token)))),
    unsubscribeCategory: async token => emailCategories[(await unsubscribeJob.get(tokenHash(token)))?.category] || '',
    recover: () => interrupt.run(),
    stopQueued: (workspace, contact) => cancel.run(workspace, contact, workspace, contact),
  };
}
