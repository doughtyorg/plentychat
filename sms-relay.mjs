import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { smsPhone } from './sms-preferences.mjs';

const key = /^[A-Za-z0-9_.:@-]{1,100}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/;
const hash = value => createHash('sha256').update(value).digest();
const digest = value => hash(JSON.stringify(value)).toString('hex');

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateSmsRelay(db) {
  db.exec(`
    ALTER TABLE conversations ADD COLUMN relay_channel TEXT;
    CREATE TABLE sms_relay_threads (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      sender TEXT NOT NULL, phone TEXT NOT NULL, conversation_id INTEGER NOT NULL UNIQUE,
      PRIMARY KEY (workspace_id, sender, phone),
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE sms_relay_events (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      sender TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY (workspace_id, sender, event_id)
    );
    CREATE TABLE sms_relay_blocks (
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      phone TEXT NOT NULL,
      PRIMARY KEY (workspace_id, phone)
    );
    CREATE TABLE sms_relay_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      sender TEXT NOT NULL, phone TEXT NOT NULL, topic_id INTEGER, request_key TEXT NOT NULL, digest TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','claimed','delivered','failed','canceled')),
      lease TEXT, lease_end INTEGER NOT NULL DEFAULT 0,
      UNIQUE (workspace_id, request_key),
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX sms_relay_claim ON sms_relay_outbox(workspace_id,sender,state,id);
  `);
}

export function migrateSequenceSms(db) {
  const previousId = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='sms_relay_outbox'").get()?.seq ?? 0;
  db.exec(`
    ALTER TABLE sms_relay_outbox RENAME TO sms_relay_outbox_legacy;
    CREATE TABLE sms_relay_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      conversation_id INTEGER,
      message_id INTEGER UNIQUE REFERENCES messages(id),
      sender TEXT, phone TEXT, topic_id INTEGER, request_key TEXT, digest TEXT,
      state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','claimed','delivered','failed','canceled')),
      lease TEXT, lease_end INTEGER NOT NULL DEFAULT 0,
      run_id INTEGER, step_index INTEGER, contact_id INTEGER, body TEXT,
      UNIQUE (workspace_id, request_key),
      UNIQUE (run_id, step_index),
      FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id),
      FOREIGN KEY (workspace_id, run_id, contact_id) REFERENCES sequence_runs(workspace_id, id, contact_id) ON DELETE CASCADE,
      CHECK((run_id IS NULL AND step_index IS NULL AND contact_id IS NULL AND body IS NULL AND
        message_id IS NOT NULL AND conversation_id IS NOT NULL AND request_key IS NOT NULL AND digest IS NOT NULL)
        OR (run_id IS NOT NULL AND step_index IS NOT NULL AND contact_id IS NOT NULL AND topic_id IS NOT NULL
        AND request_key IS NULL AND digest IS NULL)),
      CHECK(state NOT IN ('queued','claimed') OR (sender IS NOT NULL AND phone IS NOT NULL)),
      CHECK(run_id IS NULL OR state NOT IN ('queued','claimed') OR body IS NOT NULL)
    );
    INSERT INTO sms_relay_outbox(id,workspace_id,conversation_id,message_id,sender,phone,topic_id,request_key,digest,state,lease,lease_end)
    SELECT id,workspace_id,conversation_id,message_id,sender,phone,topic_id,request_key,digest,state,lease,lease_end
    FROM sms_relay_outbox_legacy;
    DROP TABLE sms_relay_outbox_legacy;
    CREATE INDEX sms_relay_claim ON sms_relay_outbox(workspace_id,sender,state,id);
    CREATE INDEX sms_relay_job_thread ON sms_relay_outbox(conversation_id) WHERE conversation_id IS NOT NULL;
    CREATE TRIGGER sms_relay_forget_message BEFORE DELETE ON messages BEGIN
      DELETE FROM sms_relay_outbox WHERE message_id=OLD.id AND run_id IS NULL;
      UPDATE sms_relay_outbox SET message_id=NULL WHERE message_id=OLD.id;
    END;
    CREATE TRIGGER sms_relay_forget_thread BEFORE DELETE ON conversations BEGIN
      DELETE FROM sms_relay_outbox WHERE conversation_id=OLD.id AND run_id IS NULL;
      UPDATE sms_relay_outbox SET conversation_id=NULL,message_id=NULL,phone=NULL,body=NULL,lease=NULL,lease_end=0,
        state=CASE WHEN state IN ('queued','claimed') THEN 'canceled' ELSE state END WHERE conversation_id=OLD.id;
    END;
  `);
  const currentId = db.prepare("SELECT seq FROM sqlite_sequence WHERE name='sms_relay_outbox'").get();
  if (!currentId) db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES ('sms_relay_outbox',?)").run(previousId);
  else if (currentId.seq < previousId) db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='sms_relay_outbox'").run(previousId);
}

export function configureSmsRelays(input) {
  const entries = JSON.parse(input || '[]');
  if (!Array.isArray(entries) || entries.length > 100) throw new Error('Configure up to 100 SMS relays.');
  const bindings = new Map();
  const tokens = new Set();
  const numbers = new Set();
  for (const { workspace, number, token } of entries) {
    const sender = smsPhone(number);
    if (typeof workspace !== 'string' || !/^[a-z0-9][a-z0-9-]{0,69}$/.test(workspace) ||
        !sender || typeof token !== 'string' || !tokenPattern.test(token) ||
        bindings.has(workspace) || tokens.has(token) || numbers.has(sender))
      throw new Error('Each SMS relay needs a unique workspace slug, international sender number, and credential.');
    bindings.set(workspace, { sender, proof: hash(token) });
    tokens.add(token);
    numbers.add(sender);
  }
  return {
    sender: workspace => bindings.get(workspace)?.sender ?? null,
    authenticate(workspace, token) {
      const binding = bindings.get(workspace);
      return binding && tokenPattern.test(token) && timingSafeEqual(binding.proof, hash(token)) ? binding.sender : null;
    },
  };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ mask: (...args: any[]) => Promise<any>, checkSequence: (...args: any[]) => Promise<any>, contact: (...args: any[]) => Promise<any>, thread: (...args: any[]) => Promise<any>, customer: (...args: any[]) => Promise<any>, agent: (...args: any[]) => Promise<any> }} callbacks
 */
export function openSmsRelay(db, transaction, callbacks) {
  let config = configureSmsRelays();
  const senderFor = db.prepare("SELECT slug FROM workspaces WHERE id=? AND environment='live'");
  const contact = db.prepare('SELECT id FROM contacts WHERE workspace_id=? AND sms_phone(phone)=? AND archived_at IS NULL AND merged_into IS NULL LIMIT 2');
  const number = db.prepare('SELECT sms_phone(phone) AS phone FROM contacts WHERE workspace_id=? AND id=? AND archived_at IS NULL AND merged_into IS NULL');
  const thread = db.prepare(`SELECT t.conversation_id AS id, c.contact_id AS contact, t.sender, t.phone FROM sms_relay_threads t
    JOIN conversations c ON c.id=t.conversation_id WHERE t.workspace_id=? AND t.sender=? AND t.phone=?`);
  const route = db.prepare(`SELECT t.sender,t.phone,c.contact_id AS contact FROM sms_relay_threads t
    JOIN conversations c ON c.id=t.conversation_id WHERE t.workspace_id=? AND t.conversation_id=?`);
  const createThread = db.prepare('INSERT INTO sms_relay_threads VALUES (?,?,?,?)');
  const priorEvent = db.prepare('SELECT digest,result FROM sms_relay_events WHERE workspace_id=? AND sender=? AND event_id=?');
  const saveEvent = db.prepare('INSERT INTO sms_relay_events VALUES (?,?,?,?,?)');
  const blocked = db.prepare('SELECT 1 FROM sms_relay_blocks WHERE workspace_id=? AND phone=?');
  const stop = db.prepare('INSERT OR IGNORE INTO sms_relay_blocks VALUES (?,?)');
  const start = db.prepare('DELETE FROM sms_relay_blocks WHERE workspace_id=? AND phone=?');
  const unsubscribe = db.prepare('UPDATE workspace_sms_consents SET subscribed=0,updated_at=? WHERE workspace_id=? AND phone=? AND subscribed=1');
  const consent = db.prepare(`SELECT 1 FROM workspace_sms_consents WHERE workspace_id=? AND topic_id=? AND contact_id=? AND phone=? AND subscribed=1`);
  const existingTopic = db.prepare('SELECT 1 FROM workspace_sms_topics WHERE workspace_id=? AND id=?');
  const enroll = db.prepare(`INSERT INTO sms_relay_outbox(workspace_id,conversation_id,message_id,sender,phone,topic_id,request_key,digest)
    VALUES (?,?,?,?,?,?,?,?)`);
  const stageSequence = db.prepare(`INSERT INTO sms_relay_outbox(workspace_id,sender,phone,topic_id,state,run_id,step_index,contact_id,body)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const sequenceStatus = db.prepare('SELECT state FROM sms_relay_outbox WHERE workspace_id=? AND run_id=? AND step_index=?');
  const cancelUnreachable = db.prepare(`UPDATE sms_relay_outbox AS job SET state='canceled',body=CASE WHEN lease IS NOT NULL THEN body END
    WHERE workspace_id=? AND run_id IS NOT NULL AND state IN ('queued','claimed') AND (sender IS NOT ?
      OR EXISTS(SELECT 1 FROM sequence_runs r WHERE r.id=job.run_id AND r.state<>'running'))`);
  const priorReply = db.prepare('SELECT conversation_id AS id,digest FROM sms_relay_outbox WHERE workspace_id=? AND request_key=?');
  const cancelPhone = db.prepare(`UPDATE sms_relay_outbox SET state='canceled',body=CASE WHEN lease IS NOT NULL THEN body END
    WHERE workspace_id=? AND phone=? AND state IN ('queued','claimed')`);
  const cancelJob = db.prepare("UPDATE sms_relay_outbox SET state='canceled',body=CASE WHEN lease IS NOT NULL THEN body END WHERE id=?");
  const candidates = db.prepare(`SELECT o.id,o.conversation_id AS threadId,o.topic_id AS topic,o.phone,
    COALESCE(o.contact_id,c.contact_id) AS contact,COALESCE(o.body,m.body) AS body,o.run_id AS run,o.step_index AS step
    FROM sms_relay_outbox o LEFT JOIN conversations c ON c.workspace_id=o.workspace_id AND c.id=o.conversation_id
    LEFT JOIN messages m ON m.id=o.message_id LEFT JOIN sequence_runs r ON r.id=o.run_id
    LEFT JOIN sequences s ON s.workspace_id=r.workspace_id AND s.id=r.sequence_id
    WHERE o.workspace_id=? AND o.sender=? AND (o.state='queued' OR (o.state='claimed' AND o.lease_end<=?))
    AND (o.run_id IS NULL OR (r.state='running' AND s.state='live' AND s.exit_error IS NULL)) ORDER BY o.id LIMIT 50`);
  const leaseJob = db.prepare("UPDATE sms_relay_outbox SET state='claimed',lease=?,lease_end=?,conversation_id=? WHERE id=?");
  const finish = db.prepare(`UPDATE sms_relay_outbox SET state=? WHERE id=? AND workspace_id=? AND sender=? AND lease=?
    AND state IN ('claimed','canceled',?) RETURNING run_id AS run,step_index AS step,conversation_id AS threadId,message_id AS message,body`);
  const attachDelivery = db.prepare('UPDATE sms_relay_outbox SET message_id=?,body=NULL WHERE id=?');
  const addDelivery = db.prepare('INSERT INTO sequence_deliveries(run_id,step_index,message_id) VALUES (?,?,?)');

  async function sender(workspace) {
    return config.sender((await senderFor.get(workspace))?.slug);
  }

  async function findOrCreate(workspace, sender, phone, person, now) { return transaction(async () => {
    const existing = await thread.get(workspace, sender, phone);
    if (existing && existing.contact !== person) fail(409, 'The number is linked to another SMS conversation.');
    if (existing) return existing.id;
    const id = await callbacks.thread(workspace, person, now);
    await createThread.run(workspace, sender, phone, id);
    return id;
  }); }

  async function inbound(workspace, local, input, now = Date.now()) {
    const { id, from, to, text } = input ?? {};
    const phone = smsPhone(from);
    if (typeof id !== 'string' || !key.test(id) || !phone || phone === local || smsPhone(to) !== local ||
        typeof text !== 'string' || !text.trim() || text.length > 1600)
      fail(400, 'Send an event ID, both international phone numbers, and up to 1,600 characters.');
    const body = text.trim();
    const fingerprint = digest([phone, body]);
    return transaction(async () => {
      const previous = await priorEvent.get(workspace, local, id);
      if (previous) {
        if (previous.digest !== fingerprint) fail(409, 'This SMS event ID was already used.');
        return { ...JSON.parse(previous.result), repeated: true };
      }
      let result;
      const command = body.toUpperCase();
      if (['STOP','STOPALL','UNSUBSCRIBE','CANCEL','END','QUIT'].includes(command)) {
        await stop.run(workspace, phone);
        await unsubscribe.run(now, workspace, phone);
        await cancelPhone.run(workspace, phone);
        result = { status: 'opted-out' };
      } else if (command === 'START' || command === 'UNSTOP') {
        await start.run(workspace, phone);
        result = { status: 'opted-in-to-service' };
      } else if ((await blocked.get(workspace, phone))) {
        result = { status: 'suppressed' };
      } else {
        const matches = await contact.all(workspace, phone);
        if (matches.length > 1) fail(409, 'This phone number belongs to multiple active contacts.');
        const time = new Date(now).toISOString();
        const person = matches[0]?.id ?? (await callbacks.contact(workspace, phone, time));
        const threadId = await findOrCreate(workspace, local, phone, person, time);
        await callbacks.customer(workspace, threadId, body, time);
        result = { status: 'received', threadId };
      }
      await saveEvent.run(workspace, local, id, fingerprint, JSON.stringify(result));
      return result;
    });
  }

  async function verifyDestination(workspace, phone, person, topic) {
    const matches = await contact.all(workspace, phone);
    return matches.length === 1 && matches[0].id === person && !(await blocked.get(workspace, phone)) &&
      (topic === null || (await consent.get(workspace, topic, person, phone)));
  }

  async function prepareReply(workspace, actor, requestId, text, context) {
    if (!(await sender(workspace))) fail(409, 'The SMS relay is unavailable for this workspace.');
    if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{16,100}$/.test(requestId) ||
        typeof text !== 'string' || !text.trim() || text.length > 1600)
      fail(400, 'Use a reply identifier and an SMS message of up to 1,600 characters.');
    const fingerprint = digest([actor, context, text]);
    const prior = await priorReply.get(workspace, requestId);
    if (prior && prior.digest !== fingerprint) fail(409, 'This SMS request ID was already used.');
    return { fingerprint, prior };
  }

  async function queue(workspace, id, actor, local, phone, topic, requestId, fingerprint, text, now) {
    const message = await callbacks.agent(workspace, id, actor, text.trim(), now);
    await enroll.run(workspace, id, message, local, phone, topic, requestId, fingerprint);
    return id;
  }

  async function sequenceStep(run, step, topic, text) { return transaction(async () => {
    const previous = await sequenceStatus.get(run.workspace, run.id, step);
    if (previous) return previous.state;
    const phone = (await number.get(run.workspace, run.contact))?.phone;
    const local = await sender(run.workspace);
    const body = await callbacks.mask(run.workspace, text);
    const eligible = local && phone && phone !== local && body.trim() && body.length <= 1600 &&
      (await verifyDestination(run.workspace, phone, run.contact, topic));
    const state = eligible ? 'queued' : 'canceled';
    await stageSequence.run(run.workspace, eligible ? local : null, eligible ? phone : null, topic, state, run.id, step,
      run.contact, eligible ? body : null);
    return state;
  }); }

  return {
    install(options) { config = options; },
    sender,
    inbound,
    sequenceStep,
    topic: async (workspace, id) => Boolean((await existingTopic.get(workspace, id))),
    refreshSequences: async workspace => (await cancelUnreachable.run(workspace, await sender(workspace))).changes,
    async reply(workspace, id, actor, requestId, text, now) {
      const { prior, fingerprint } = await prepareReply(workspace, actor, requestId, text, ['reply', id]);
      if (prior) return prior.id;
      const target = await route.get(workspace, id);
      if (!target || target.sender !== (await sender(workspace)) || !(await verifyDestination(workspace, target.phone, target.contact, null)))
        fail(409, 'The recipient or relay is unavailable for an SMS reply.');
      return queue(workspace, id, actor, target.sender, target.phone, null, requestId, fingerprint, text, now);
    },
    async start(workspace, actor, input, now = new Date().toISOString()) {
      const { contactId, topicId, requestId, text } = input ?? {};
      if (!Number.isSafeInteger(contactId) || contactId < 1 || !Number.isSafeInteger(topicId) || topicId < 1)
        fail(400, 'Choose a contact and a consent topic.');
      return transaction(async () => {
        const { prior, fingerprint } = await prepareReply(workspace, actor, requestId, text, ['start', contactId, topicId]);
        if (prior) return prior.id;
        const phone = (await number.get(workspace, contactId))?.phone;
        const local = await sender(workspace);
        if (!phone || phone === local || !(await verifyDestination(workspace, phone, contactId, topicId)))
          fail(409, 'This contact needs a unique number and active consent for the chosen SMS topic.');
        const id = await findOrCreate(workspace, local, phone, contactId, now);
        return queue(workspace, id, actor, local, phone, topicId, requestId, fingerprint, text, now);
      });
    },
    async claim(workspace, local, now = Date.now()) {
      return transaction(async () => {
        await cancelUnreachable.run(workspace, local);
        for (const job of (await candidates.all(workspace, local, now))) {
          const existing = job.run === null ? null : (await thread.get(workspace, local, job.phone));
          if (!(await verifyDestination(workspace, job.phone, job.contact, job.topic)) ||
              (job.run !== null && ((existing && existing.contact !== job.contact) || !(await callbacks.checkSequence(job.run, job.step, now))))) {
            await cancelJob.run(job.id);
            continue;
          }
          const id = job.threadId ?? (await findOrCreate(workspace, local, job.phone, job.contact, new Date(now).toISOString()));
          const lease = randomUUID();
          await leaseJob.run(lease, now + 60_000, id, job.id);
          return { id: job.id, lease, from: local, to: job.phone, text: job.body };
        }
        return null;
      });
    },
    async acknowledge(workspace, local, input, now = Date.now()) {
      const { id, lease, state } = input ?? {};
      if (!Number.isSafeInteger(id) || id < 1 || typeof lease !== 'string' || !/^[0-9a-f-]{36}$/.test(lease) ||
          !['delivered','failed'].includes(state)) fail(400, 'Supply the SMS claim and its terminal delivery result.');
      return transaction(async () => {
        const outcome = await finish.get(state, id, workspace, local, lease, state);
        if (!outcome) fail(404, 'This SMS claim is unavailable.');
        if (outcome.run === null || outcome.message !== null || outcome.body === null) return;
        if (state === 'failed') {
          await attachDelivery.run(null, id);
          return;
        }
        const message = await callbacks.agent(workspace, outcome.threadId, null, outcome.body, new Date(now).toISOString());
        await addDelivery.run(outcome.run, outcome.step, message);
        await attachDelivery.run(message, id);
      });
    },
  };
}
