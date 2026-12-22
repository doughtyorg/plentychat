import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mapInOrder } from './in-order.mjs';
import { replyLength } from './public/reply-limits.js';

export const socialRelayLabels = { slack: 'Slack relay', teams: 'Teams relay', facebook: 'Facebook relay', instagram: 'Instagram relay',
  discord: 'Discord relay', telegram: 'Telegram relay', whatsapp: 'WhatsApp relay' };
const personal = new Set(['facebook', 'instagram', 'telegram', 'whatsapp']);
// Meta allows free replies for 24 hours after a person's last Facebook or Instagram message, and a teammate's reply
// (Meta's human agent tag) for seven days. WhatsApp allows 24 hours, then only approved templates.
const meta = new Set(['facebook', 'instagram']);
const channelLimit = { facebook: 'Facebook messages can be up to 2,000 characters. Shorten the reply or send it in parts.',
  instagram: 'Instagram messages can be up to 1,000 bytes (about 1,000 letters, fewer with emoji). Shorten the reply or send it in parts.' };
// Connections PlentyChat runs itself (meta-channels.mjs) use IDs that start with this; approved relays can't.
export const directRelayPrefix = 'meta-';
const directLabels = { facebook: 'Facebook Messenger', instagram: 'Instagram' };
const key = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,119}$/;
const slug = /^[a-z0-9][a-z0-9-]{0,69}$/;
const tokenKey = /^[A-Za-z0-9_-]{43,128}$/;
const replyKey = /^[A-Za-z0-9_-]{16,80}$/;
const validEvents = new Set(['message', 'edit', 'story_reply', 'story_mention', 'comment']);
const day = 86_400_000;
const hash = value => createHash('sha256').update(value).digest();
const signature = value => hash(JSON.stringify(value)).toString('base64url');
const configured = { active: false, trigger: 'all', mention: '', storyReplies: false, storyMentions: false, workflowId: null, templates: [], revision: 0 };

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function validKey(value) { return typeof value === 'string' && key.test(value); }
// How long after a person's last message a teammate may answer on Facebook or Instagram. A connection PlentyChat runs
// itself without Meta's Human Agent feature gets 24 hours.
const metaWindow = binding => (binding?.humanAgent === false ? day : 7 * day);

// The longest start of `text` that `fits`, ending in an ellipsis, cut between whole characters.
function fit(text, fits) {
  const characters = [...text];
  let low = 0;
  let high = characters.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(characters.slice(0, middle).join('').trimEnd() + '…')) low = middle;
    else high = middle - 1;
  }
  return characters.slice(0, low).join('').trimEnd() + '…';
}

export function configureChannelRelays(input) {
  const rows = JSON.parse(input || '[]');
  if (!Array.isArray(rows) || rows.length > 100) throw new Error('Configure up to 100 approved channel relays.');
  const map = new Map();
  const tokens = new Set();
  for (const entry of rows) {
    const { id, workspace, kind, token } = entry ?? {};
    if (typeof id === 'string' && id.startsWith(directRelayPrefix))
      throw new Error(`Channel relay ids can't start with "${directRelayPrefix}": PlentyChat uses those for Facebook and Instagram connections. Rename relay "${id}".`);
    if (typeof id !== 'string' || !slug.test(id) || typeof workspace !== 'string' || !slug.test(workspace) ||
      !Object.hasOwn(socialRelayLabels, kind) || typeof token !== 'string' || !tokenKey.test(token) || map.has(id) || tokens.has(token))
      throw new Error('Each channel relay needs a unique id and credential, workspace slug, and supported channel.');
    map.set(id, { id, workspace, kind, proof: hash(token) });
    tokens.add(token);
  }
  return {
    bindings: [...map.values()].map(({ proof, ...binding }) => binding),
    authenticate(id, token) {
      const binding = map.get(id);
      if (!binding || typeof token !== 'string' || !tokenKey.test(token) || !timingSafeEqual(hash(token), binding.proof)) return null;
      const { proof, ...safe } = binding;
      return safe;
    },
  };
}

function policy(input, kind) {
  const { active, trigger = 'all', mention = '', storyReplies = false, storyMentions = false, workflowId = null, templates = [] } = input ?? {};
  if (typeof active !== 'boolean' || typeof storyReplies !== 'boolean' || typeof storyMentions !== 'boolean' ||
    !['all', 'mention'].includes(trigger) || (trigger === 'mention' && (personal.has(kind) || !validKey(mention))) ||
    (workflowId !== null && (!Number.isSafeInteger(workflowId) || workflowId < 1)) || !Array.isArray(templates) || templates.length > 20)
    fail(400, 'Check relay status, intake rules, and reply templates.');
  if (kind !== 'whatsapp' && templates.length) fail(400, 'Local reply templates are available for WhatsApp relays.');
  const keys = new Set();
  const approved = templates.map(entry => {
    const { name, language, body } = entry ?? {};
    if (typeof name !== 'string' || !slug.test(name) || typeof language !== 'string' || !/^[a-z]{2}(?:-[a-z]{2})?$/.test(language) ||
      typeof body !== 'string' || !body.trim() || body.length > 1000)
      fail(400, 'Each template needs a lowercase name, language code, and message up to 1,000 characters.');
    const id = name + ':' + language;
    if (keys.has(id)) fail(400, 'Choose distinct template names and languages.');
    keys.add(id);
    return { id, name, language, body: body.trim() };
  });
  return { active, trigger, mention: trigger === 'mention' ? mention : '', storyReplies, storyMentions, workflowId, templates: approved };
}

function event(input, now) {
  const { id, thread, contact, kind = 'message', name = '', body = '', mentions = [], occurredAt = now, original = null } = input ?? {};
  if (![id, thread, contact].every(validKey) || !validEvents.has(kind) || typeof name !== 'string' || name.length > 100 ||
    typeof body !== 'string' || body.length > 4000 || !Array.isArray(mentions) || mentions.length > 30 || !mentions.every(validKey) ||
    !Number.isSafeInteger(occurredAt) || occurredAt < now - 365 * day || occurredAt > now ||
    (kind === 'edit' && (!validKey(original) || !body.trim())) || (kind !== 'comment' && !body.trim()))
    fail(400, 'Send a valid relay event, participant, thread, content, and timestamp.');
  return { id, thread, contact, kind, name: name.trim(), body: body.trim(), mentions, occurredAt, original };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ contact: (...args: any[]) => Promise<any>, thread: (...args: any[]) => Promise<any>, message: (...args: any[]) => Promise<any>, note: (...args: any[]) => Promise<any>, handoff: ReturnType<typeof import('./whatsapp-handoff.mjs').openWhatsappHandoff>['redeem'], connectHandoff: (...args: any[]) => Promise<any>, workflowOptions: (...args: any[]) => Promise<any>, runWorkflow: (...args: any[]) => Promise<any>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'], author: (...args: any[]) => Promise<any>, teams: (...args: any[]) => Promise<any>, assignTeam: (...args: any[]) => Promise<any>, writeOutbound: (...args: any[]) => Promise<any> }} callbacks
 */
export function openChannelRelay(db, transaction, callbacks) {
  let approved = [];
  let direct = [];
  const bindings = () => approved.length ? (direct.length ? [...approved, ...direct] : approved) : direct;
  const settings = db.prepare('SELECT policy,actor_id AS actorId FROM channel_relay_settings WHERE workspace_id=? AND connection=?');
  const save = db.prepare(`INSERT INTO channel_relay_settings(workspace_id,connection,policy,actor_id) VALUES(?,?,?,?)
    ON CONFLICT(workspace_id,connection) DO UPDATE SET policy=excluded.policy,actor_id=excluded.actor_id`);
  const remoteContact = db.prepare('SELECT contact_id AS id FROM channel_relay_contacts WHERE workspace_id=? AND connection=? AND remote_contact=?');
  const createContact = db.prepare('INSERT INTO channel_relay_contacts VALUES(?,?,?,?)');
  const remoteThread = db.prepare('SELECT conversation_id AS id,remote_contact AS contact FROM channel_relay_threads WHERE workspace_id=? AND connection=? AND remote_thread=?');
  const byThread = db.prepare(`SELECT r.connection,r.remote_thread AS remoteThread,r.remote_contact AS remoteContact,
    r.last_inbound_at AS lastInbound,w.slug FROM channel_relay_threads r JOIN workspaces w ON w.id=r.workspace_id
    WHERE r.workspace_id=? AND r.conversation_id=?`);
  const createThread = db.prepare('INSERT INTO channel_relay_threads VALUES(?,?,?,?,?,?)');
  const updateInbound = db.prepare('UPDATE channel_relay_threads SET last_inbound_at=max(last_inbound_at,?) WHERE conversation_id=?');
  const seen = db.prepare(`SELECT signature,remote_thread AS remoteThread,remote_contact AS remoteContact,conversation_id AS threadId,
    original_message_id AS messageId,kind FROM channel_relay_events WHERE workspace_id=? AND connection=? AND event_key=?`);
  const remember = db.prepare('INSERT INTO channel_relay_events VALUES(?,?,?,?,?,?,?,?,?)');
  const withdraw = db.prepare(`UPDATE channel_relay_events SET kind='unsent',signature='',remote_thread='',remote_contact='',
    original_message_id=NULL WHERE workspace_id=? AND connection=? AND event_key=?`);
  const replaceBody = db.prepare(`UPDATE messages SET body='Message unsent on Instagram.'
    WHERE conversation_id=? AND id=? AND sender='customer' AND EXISTS
    (SELECT 1 FROM conversations WHERE id=? AND workspace_id=? AND relay_channel='instagram')`);
  // A suggested reply may quote what was unsent.
  const clearSuggestion = db.prepare('DELETE FROM reply_suggestions WHERE workspace_id=? AND conversation_id=?');
  const clearPhoto = db.prepare('DELETE FROM chat_attachments WHERE workspace_id=? AND conversation_id=? AND message_id=?');
  const clearSubject = db.prepare(`UPDATE conversations SET subject='Instagram conversation'
    WHERE workspace_id=? AND id=? AND ?=(SELECT min(id) FROM messages WHERE conversation_id=? AND sender='customer')`);
  const externalReplyTo = db.prepare(`SELECT event_key AS event FROM channel_relay_events WHERE workspace_id=? AND connection=?
    AND original_message_id=? AND conversation_id=? AND kind<>'edit'`);
  const priorReply = db.prepare('SELECT signature FROM channel_relay_replies WHERE conversation_id=? AND request_key=?');
  const enqueue = db.prepare(`INSERT INTO channel_relay_replies
    (workspace_id,connection,conversation_id,message_id,request_key,signature,payload,consent_contact,dispatch_mode)
    VALUES(?,?,?,?,?,?,?,?,?)`);
  const eligible = `FROM channel_relay_contacts r JOIN channel_relay_optins o
    ON o.workspace_id=r.workspace_id AND o.connection=r.connection AND o.remote_contact=r.remote_contact
    JOIN contacts c ON c.workspace_id=r.workspace_id AND c.id=r.contact_id
    WHERE r.workspace_id=? AND r.connection=? AND o.opted_in=1 AND c.archived_at IS NULL AND c.merged_into IS NULL`;
  const optedIn = db.prepare('SELECT r.remote_contact AS key,c.id,c.name ' + eligible + ' ORDER BY c.name,c.id LIMIT 250');
  const eligibleContact = db.prepare('SELECT c.id,c.name ' + eligible + ' AND r.remote_contact=?');
  const consent = db.prepare(`SELECT opted_in AS optedIn,revision FROM channel_relay_optins
    WHERE workspace_id=? AND connection=? AND remote_contact=?`);
  const saveConsent = db.prepare(`INSERT INTO channel_relay_optins (workspace_id,connection,remote_contact,opted_in,changed_at,revision)
    VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,connection,remote_contact) DO UPDATE SET
      opted_in=excluded.opted_in,changed_at=excluded.changed_at,revision=excluded.revision`);
  const cancelConsent = db.prepare(`UPDATE channel_relay_replies SET canceled_at=?
    WHERE workspace_id=? AND connection=? AND consent_contact=? AND ack_at IS NULL AND canceled_at IS NULL`);
  const findLaunch = db.prepare(`SELECT signature,conversation_id AS conversationId FROM channel_relay_launches
    WHERE workspace_id=? AND connection=? AND request_key=?`);
  const addLaunch = db.prepare('INSERT INTO channel_relay_launches VALUES(?,?,?,?,?)');
  const outbox = db.prepare(`SELECT q.id,q.payload,q.dispatch_mode AS dispatchMode,q.attempts,r.last_inbound_at AS lastInbound
    FROM channel_relay_replies q
    JOIN channel_relay_settings s ON s.workspace_id=q.workspace_id AND s.connection=q.connection
    JOIN channel_relay_threads r ON r.workspace_id=q.workspace_id AND r.connection=q.connection AND r.conversation_id=q.conversation_id
    JOIN channel_relay_contacts p ON p.workspace_id=r.workspace_id AND p.connection=r.connection AND p.remote_contact=r.remote_contact
    JOIN conversations t ON t.workspace_id=r.workspace_id AND t.id=r.conversation_id AND t.contact_id=p.contact_id
    JOIN contacts c ON c.workspace_id=p.workspace_id AND c.id=p.contact_id
    WHERE q.workspace_id=$workspace AND q.connection=$connection AND q.ack_at IS NULL AND q.canceled_at IS NULL
      AND q.failed_at IS NULL AND (q.retry_at IS NULL OR q.retry_at<=$now)
      AND json_extract(s.policy,'$.active')=1 AND json_extract(s.policy,'$.kind')=$kind
      AND c.archived_at IS NULL AND c.merged_into IS NULL
      AND (q.consent_contact IS NULL OR EXISTS (SELECT 1 FROM channel_relay_optins o
        WHERE o.workspace_id=q.workspace_id AND o.connection=q.connection AND o.remote_contact=q.consent_contact AND o.opted_in=1))
      AND CASE WHEN q.dispatch_mode='template' THEN EXISTS (SELECT 1 FROM json_each(s.policy,'$.templates') approved
        WHERE json_extract(approved.value,'$.name')=json_extract(q.payload,'$.template.name')
          AND json_extract(approved.value,'$.language')=json_extract(q.payload,'$.template.language'))
        WHEN $kind='whatsapp' OR ($kind IN ('instagram','facebook') AND q.dispatch_mode='automatic') THEN r.last_inbound_at>$day
        WHEN $kind IN ('instagram','facebook') THEN r.last_inbound_at>$week
        ELSE 1 END
    ORDER BY q.id LIMIT 50`);
  const ack = db.prepare(`UPDATE channel_relay_replies SET ack_at=coalesce(ack_at,?) WHERE workspace_id=? AND connection=? AND id=? AND canceled_at IS NULL RETURNING id`);
  const failed = db.prepare(`UPDATE channel_relay_replies SET failed_at=?,failure=?,attempts=attempts+1,retry_at=NULL
    WHERE workspace_id=? AND connection=? AND id=? AND ack_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL RETURNING id`);
  const abandonAll = db.prepare(`UPDATE channel_relay_replies SET failed_at=?,failure=?
    WHERE workspace_id=? AND connection=? AND ack_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL`);
  const postpone = db.prepare(`UPDATE channel_relay_replies SET retry_at=?,attempts=attempts+1
    WHERE workspace_id=? AND connection=? AND id=? AND ack_at IS NULL AND canceled_at IS NULL AND failed_at IS NULL RETURNING attempts`);
  const deliveries = db.prepare(`SELECT message_id AS id,connection,ack_at AS acknowledged,canceled_at AS canceled,failure FROM channel_relay_replies
    WHERE workspace_id=? AND conversation_id=?`);
  const knownEvent = db.prepare('SELECT 1 FROM channel_relay_events WHERE workspace_id=? AND connection=? AND event_key=?');
  const echoed = db.prepare(`INSERT INTO channel_relay_events VALUES(?,?,?,?,?,?,'echo',?,NULL)
    ON CONFLICT(workspace_id,connection,event_key) DO NOTHING`);
  const config = async (workspace, connection) => {
    const row = await settings.get(workspace, connection);
    return { ...configured, ...(row && JSON.parse(row.policy)), actorId: row?.actorId };
  };

  async function catalog(workspace) {
    return (await mapInOrder(bindings().filter(binding => binding.workspace === workspace.slug), async ({ id, kind, direct }) => {
      const { actorId, ...options } = await config(workspace.id, id);
      return { id, kind, label: socialRelayLabels[kind], ...(direct && { direct: true }), ...options };
    }));
  }

  async function configure(workspace, actor, id, input) {
    const binding = bindings().find(row => row.workspace === workspace.slug && row.id === id);
    if (!binding) fail(404, 'This relay is unavailable.');
    const revision = input?.revision ?? 0;
    if (!Number.isSafeInteger(revision) || revision < 0) fail(400, 'Provide a valid relay settings revision.');
    const value = { ...policy(input, binding.kind), kind: binding.kind, revision: revision + 1 };
    if (value.workflowId && !(await callbacks.workflowOptions(workspace.id)).some(item => item.id === value.workflowId))
      fail(400, 'Choose a live workflow available from Inbox.');
    return transaction(async () => {
      const prior = await config(workspace.id, id);
      if (prior.kind && prior.kind !== binding.kind) fail(409, 'Use a new connection ID when changing a relay channel.');
      if (prior.revision !== revision) fail(409, 'Relay settings changed. Reopen settings before saving again.');
      await save.run(workspace.id, id, JSON.stringify(value), actor);
      await callbacks.audit(workspace.id, actor, binding.direct ? 'Changed ' + directLabels[binding.kind] + ' settings' : 'Configured channel relay', id,
        (binding.direct ? directLabels[binding.kind] : socialRelayLabels[binding.kind]) + (value.active ? ' enabled' : ' disabled'));
      return catalog(workspace);
    });
  }

  // uploads: images that came with the message (chat-attachments.mjs shape); they aren't part of the event's identity.
  async function receive(workspace, binding, input, now = Date.now(), uploads = []) {
    const data = event(input, now);
    const digest = signature({ ...data, occurredAt: input?.occurredAt ?? null });
    return transaction(async () => {
      const settings = await config(workspace, binding.id);
      if (!settings.active || settings.kind !== binding.kind) fail(409, 'This channel relay is disabled.');
      const previous = await seen.get(workspace, binding.id, data.id);
      if (previous) {
        if (previous.signature !== digest) fail(409, 'This event identifier was already used.');
        return { threadId: previous.threadId, ignored: !previous.threadId, repeated: true };
      }
      const thread = await remoteThread.get(workspace, binding.id, data.thread);
      if (thread && thread.contact !== data.contact) fail(409, 'This relay thread belongs to a different participant.');
      let id = null;
      let message = null;
      const ignored = data.kind === 'comment' ||
        (data.kind === 'story_reply' && (binding.kind !== 'instagram' || !settings.storyReplies)) ||
        (data.kind === 'story_mention' && (binding.kind !== 'instagram' || !settings.storyMentions)) ||
        (data.kind === 'edit' && binding.kind !== 'telegram') ||
        (!thread && settings.trigger === 'mention' && !data.mentions.includes(settings.mention));
      if (!ignored) {
        const time = new Date(data.occurredAt).toISOString();
        if (data.kind === 'edit') {
          const original = await seen.get(workspace, binding.id, data.original);
          if (!thread || original?.remoteThread !== data.thread || original?.remoteContact !== data.contact ||
            !original.messageId || original.kind !== 'message')
            fail(404, 'The original message is unavailable for this relay edit.');
          id = thread.id;
          await callbacks.note(id, 'Relay message edited\n\n' + data.body, new Date(now).toISOString());
        } else {
          id = thread?.id;
          let contact = (await remoteContact.get(workspace, binding.id, data.contact))?.id;
          const handoff = binding.kind === 'whatsapp' && data.kind === 'message' &&
            (await callbacks.handoff?.(workspace, binding.id, data.body, now));
          if (handoff && contact && contact !== handoff.contact)
            fail(409, 'This WhatsApp participant already belongs to another contact.');
          if (!id) {
            if (!contact) {
              contact = handoff?.contact ?? (await callbacks.contact(workspace, data.name || 'Relay customer', time));
              await createContact.run(workspace, binding.id, data.contact, contact);
            }
            id = await callbacks.thread(workspace, contact, handoff ? 'WhatsApp continuation' : data.body, time, binding.kind);
            await createThread.run(workspace, binding.id, data.thread, data.contact, id, data.occurredAt);
          }
          if (handoff) await callbacks.connectHandoff(workspace, handoff, id, settings.actorId, new Date(now).toISOString());
          await updateInbound.run(data.occurredAt, id);
          message = await callbacks.message(workspace, id, handoff ? 'Customer continued from Messenger.' : data.body, time, handoff ? [] : uploads);
          if (!thread && !handoff && settings.workflowId)
            await callbacks.runWorkflow(workspace, id, settings.workflowId, settings.actorId, new Date(now).toISOString());
        }
      }
      await remember.run(workspace, binding.id, data.id, digest, data.thread, data.contact, data.kind, id, message);
      return { threadId: id, ignored: !id, repeated: false };
    });
  }

  // Meta can deliver the unsend before the message or after the channel is paused. Retain the event key
  // to prevent retries from bringing back the original content. The first message also supplied the subject.
  async function unsendInstagram(workspace, connection, id, sender) {
    if (!connection.startsWith(directRelayPrefix)) return false;
    return transaction(async () => {
      const prior = await seen.get(workspace, connection, id);
      if (!prior) {
        await remember.run(workspace, connection, id, '', '', '', 'unsent', null, null);
        return false;
      }
      const { threadId, messageId } = prior;
      if (!messageId || prior.remoteThread !== sender || prior.remoteContact !== sender ||
          !['message', 'story_reply', 'story_mention'].includes(prior.kind)) return false;
      if (!(await replaceBody.run(threadId, messageId, threadId, workspace)).changes) return false;
      await clearSuggestion.run(workspace, threadId);
      await clearPhoto.run(workspace, threadId, messageId);
      await clearSubject.run(workspace, threadId, messageId, threadId);
      await withdraw.run(workspace, connection, id);
      return true;
    });
  }

  async function thread(workspace, id, now = Date.now()) {
    const row = await byThread.get(workspace, id);
    if (!row) return null;
    const binding = bindings().find(item => item.workspace === row.slug && item.id === row.connection);
    const settings = await config(workspace, row.connection);
    const kind = binding?.kind;
    const active = Boolean(binding && settings.active && settings.kind === kind);
    const freeform = active && (meta.has(kind) ? now - row.lastInbound < metaWindow(binding) : kind !== 'whatsapp' || now - row.lastInbound < day);
    return { kind, active, freeform, automated: freeform && (!meta.has(kind) || now - row.lastInbound < day),
      ...(row.connection.startsWith(directRelayPrefix) && { direct: true }), ...(meta.has(kind) && { windowHours: metaWindow(binding) / 3_600_000 }),
      ...(active && kind === 'whatsapp' && { templates: settings.templates }), remoteThread: row.remoteThread, connection: row.connection };
  }

  async function replyPlan(workspace, id, actor, body, requestKey, replyTo, templateId, now = Date.now()) {
    const route = await thread(workspace, id, now);
    if (!route) return null;
    if (typeof requestKey !== 'string' || !replyKey.test(requestKey)) fail(400, 'Open the relay conversation again to send a reply.');
    const digest = signature([actor, body, replyTo ?? null, templateId ?? null]);
    const previous = await priorReply.get(id, requestKey);
    if (previous) {
      if (previous.signature !== digest) fail(409, 'This reply identifier was already used.');
      return { repeated: true };
    }
    const template = templateId && route.templates?.find(item => item.id === templateId);
    if (!route.active) fail(409, 'This relay has been disabled.');
    if (templateId && !template) fail(409, 'Choose an approved local template.');
    if (!template && !(actor === null ? route.automated : route.freeform))
      fail(409, route.kind === 'whatsapp' ? 'The 24-hour window ended. Choose an approved local template.' :
        `The ${route.windowHours === 24 ? '24-hour' : 'seven-day'} reply window ended. Wait for the next customer message.`);
    const fits = text => { const { used, max } = replyLength(text, route.kind); return used <= max; };
    if (!fits(body)) {
      // A teammate shortens their own reply. An automatic one (a workflow's) is cut to fit instead of failing.
      if (actor !== null) fail(400, channelLimit[route.kind] ??
        `${socialRelayLabels[route.kind]} messages can be up to 4,000 characters. Shorten the reply or send it in parts.`);
      body = fit(body, fits);
    }
    const replyToEvent = replyTo && (await externalReplyTo.get(workspace, route.connection, replyTo, id))?.event;
    const payload = { thread: route.remoteThread, body, author: await callbacks.author(actor), ...(replyToEvent && { replyToEvent }),
      ...(template && { template: { name: template.name, language: template.language } }) };
    return { connection: route.connection, requestKey, digest, payload, dispatchMode: template ? 'template' : actor === null ? 'automatic' : 'human' };
  }

  async function voicePlan(workspace, id, actor, voice, requestKey, now = Date.now()) {
    const route = await thread(workspace, id, now);
    if (route?.kind !== 'whatsapp') fail(404, 'Choose a WhatsApp relay conversation.');
    if (typeof requestKey !== 'string' || !replyKey.test(requestKey)) fail(400, 'Record the voice note again before sending.');
    const digest = signature([actor, 'voice_note', hash(voice.audio).toString('base64url'), voice.transcript]);
    const previous = await priorReply.get(id, requestKey);
    if (previous) {
      if (previous.signature !== digest) fail(409, 'This reply identifier was already used.');
      return { repeated: true };
    }
    if (!route.active || !route.freeform) fail(409, 'Voice notes require an active WhatsApp relay and an open 24-hour reply window.');
    return { connection: route.connection, requestKey, digest, dispatchMode: 'human', payload: { thread: route.remoteThread, kind: 'voice_note',
      author: await callbacks.author(actor), media: { type: 'audio/webm', size: voice.audio.length } } };
  }

  // A message the business sent to this person from somewhere other than PlentyChat (Meta Business Suite, another
  // inbox app) becomes a note in their conversation, so the team sees it was answered. Messages PlentyChat sent are
  // left out by the caller.
  async function echo(workspace, binding, { id, thread: remote, body, occurredAt }, now = Date.now()) {
    if (![id, remote].every(validKey) || typeof body !== 'string' || !body.trim()) fail(400, 'Send a valid echo.');
    return transaction(async () => {
      const settings = await config(workspace, binding.id);
      if (!settings.active || settings.kind !== binding.kind) return null;
      const thread = await remoteThread.get(workspace, binding.id, remote);
      if (!thread || (await knownEvent.get(workspace, binding.id, id))) return null;
      const at = new Date(Math.min(Number.isSafeInteger(occurredAt) ? occurredAt : now, now)).toISOString();
      await callbacks.note(thread.id, 'Sent to the customer from outside PlentyChat\n\n' + body.trim().slice(0, 4000), at);
      await echoed.run(workspace, binding.id, id, signature({ id, remote }), remote, remote, thread.id);
      return thread.id;
    });
  }

  async function markConsent(workspace, binding, input, now = Date.now()) {
    const { contact, optedIn, revision } = input ?? {};
    if (!validKey(contact) || typeof optedIn !== 'boolean' || !Number.isSafeInteger(revision) || revision < 1)
      fail(400, 'Send a known relay contact, explicit opt-in choice, and positive consent revision.');
    return transaction(async () => {
      const settings = await config(workspace, binding.id);
      if (binding.kind !== 'whatsapp' || settings.kind !== 'whatsapp' || !settings.active)
        fail(409, 'Configure this WhatsApp relay before accepting opt-ins.');
      if (!(await remoteContact.get(workspace, binding.id, contact))) fail(404, 'This relay contact is unavailable.');
      const prior = await consent.get(workspace, binding.id, contact);
      if (prior && revision <= prior.revision) {
        if (revision === prior.revision && optedIn !== Boolean(prior.optedIn)) fail(409, 'This consent revision was already used.');
        return { optedIn: Boolean(prior.optedIn), revision: prior.revision,
          ...(revision === prior.revision ? { repeated: true } : { stale: true }) };
      }
      await saveConsent.run(workspace, binding.id, contact, Number(optedIn), now, revision);
      if (!optedIn) await cancelConsent.run(now, workspace, binding.id, contact);
      return { optedIn, revision, repeated: false };
    });
  }

  async function outboundConfiguration(workspace, id) {
    const binding = bindings().find(row => row.workspace === workspace.slug && row.id === id && row.kind === 'whatsapp');
    const settings = binding && (await config(workspace.id, binding.id));
    if (!settings?.active || settings.kind !== 'whatsapp') fail(409, 'Enable this WhatsApp relay before sending templates.');
    return settings;
  }

  async function outboundOptions(workspace, id) {
    const settings = await outboundConfiguration(workspace, id);
    return { contacts: await optedIn.all(workspace.id, id), templates: settings.templates, teams: await callbacks.teams(workspace.id) };
  }

  async function launch(workspace, actor, connection, input, now = Date.now()) {
    const { contact, requestId, teamId, templateId } = input ?? {};
    if (!validKey(contact) || typeof requestId !== 'string' || !replyKey.test(requestId) ||
      !Number.isSafeInteger(teamId) || teamId < 1 || typeof templateId !== 'string')
      fail(400, 'Choose an opted-in contact, local template, and reply team.');
    const digest = signature([actor, contact, teamId, templateId]);
    return transaction(async () => {
      const existing = await findLaunch.get(workspace.id, connection, requestId);
      if (existing) {
        if (existing.signature !== digest) fail(409, 'This send request identifier was already used.');
        return { conversationId: existing.conversationId, repeated: true };
      }
      const settings = await outboundConfiguration(workspace, connection);
      const template = settings.templates.find(item => item.id === templateId);
      const target = await eligibleContact.get(workspace.id, connection, contact);
      if (!template || !target || !(await callbacks.teams(workspace.id)).some(team => team.id === teamId))
        fail(409, 'Choose an opted-in contact, approved template, and team from this workspace.');
      const remoteThread = 'outbound-' + randomUUID();
      const at = new Date(now).toISOString();
      const id = await callbacks.thread(workspace.id, target.id, template.name + ' · ' + template.language, at, 'whatsapp');
      await createThread.run(workspace.id, connection, remoteThread, contact, id, 0);
      await callbacks.assignTeam(workspace.id, id, actor, teamId, at);
      const message = await callbacks.writeOutbound(workspace.id, id, actor, template.body, at);
      const plan = await replyPlan(workspace.id, id, actor, message.body, requestId, undefined, templateId, now);
      await enqueue.run(workspace.id, connection, id, message.id, requestId, plan.digest,
        JSON.stringify({ ...plan.payload, contact, initiated: true }), contact, plan.dispatchMode);
      await addLaunch.run(workspace.id, connection, requestId, digest, id);
      await callbacks.audit(workspace.id, actor, 'Launched local WhatsApp template', 'Conversation #' + id, template.name + ' · ' + template.language);
      return { conversationId: id, repeated: false };
    });
  }

  // Replies waiting for this relay that may go now: within the channel's reply window and not waiting for a retry.
  async function pending(workspace, binding, now = Date.now()) {
    const settings = await config(workspace, binding.id);
    if (!settings.active || settings.kind !== binding.kind) fail(409, 'This channel relay is disabled.');
    return (await outbox.all({ workspace, connection: binding.id, kind: binding.kind, now,
      day: now - day, week: now - metaWindow(binding) })).map(row => ({ id: row.id, payload: JSON.parse(row.payload),
      dispatchMode: row.dispatchMode, attempts: row.attempts, lastInbound: row.lastInbound }));
  }

  return {
    // Approved relays come from SUPPORT_CHANNEL_RELAYS; direct ones are connections PlentyChat delivers itself.
    install(rows) { approved = rows; },
    installDirect(rows) { direct = rows.map(row => ({ ...row, direct: true })); },
    catalog, configure, receive, unsendInstagram, thread, replyPlan, voicePlan, markConsent, outboundOptions, launch, echo,
    known: async (workspace, connection, event) => Boolean((await knownEvent.get(workspace, connection, event))),
    hasContact: async (workspace, connection, contact) => Boolean((await remoteContact.get(workspace, connection, contact))),
    async queued(workspace, id, message, plan) {
      await enqueue.run(workspace, plan.connection, id, message, plan.requestKey, plan.digest, JSON.stringify(plan.payload), null, plan.dispatchMode);
      callbacks.queued?.(workspace, plan.connection);
    },
    list: async (workspace, binding, now = Date.now()) => (await pending(workspace, binding, now)).map(({ id, payload }) => {
      if (payload.kind === 'voice_note') {
        payload.media.path = '/channel-relay/' + binding.id + '/replies/' + id + '/media';
      }
      return { id, ...payload };
    }),
    pending,
    acknowledge: async (workspace, binding, id, at = Date.now()) => {
      const settings = await config(workspace, binding.id);
      if (settings.kind !== binding.kind || !(await ack.get(at, workspace, binding.id, id))) fail(404, 'This relay reply is unavailable.');
    },
    // A reply the service refused for good; the Inbox shows the reason under it.
    fail: async (workspace, binding, id, reason, at = Date.now()) =>
      Boolean((await failed.get(at, String(reason).slice(0, 300), workspace, binding.id, id))),
    // Every reply still waiting for this connection, refused for good (the connection was turned off or removed).
    abandon: async (workspace, connection, reason, at = Date.now()) => (await abandonAll.run(at, String(reason).slice(0, 300), workspace, connection)).changes,
    // Whether a message of this kind would be brought in now (the connection is on and takes it).
    async accepts(workspace, binding, kind) {
      const settings = await config(workspace, binding.id);
      return Boolean(settings.active && settings.kind === binding.kind &&
        (kind !== 'story_reply' || settings.storyReplies) && (kind !== 'story_mention' || settings.storyMentions));
    },
    // A reply to try again at `retryAt`; returns how many times it has been tried.
    postpone: async (workspace, binding, id, retryAt) => (await postpone.get(retryAt, workspace, binding.id, id))?.attempts ?? null,
    delivery: async (workspace, id) => new Map((await deliveries.all(workspace, id)).map(row =>
      [row.id, row.canceled ? 'Canceled after opt-out' : row.acknowledged ? 'Delivered' : row.failure ? 'Not delivered: ' + row.failure :
        row.connection.startsWith(directRelayPrefix) ? 'Sending…' : 'Queued for relay'])),
  };
}
