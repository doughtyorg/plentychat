import { randomBytes } from 'node:crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';

export function migrateSmsPreferences(db) {
  db.exec(`
    CREATE TABLE workspace_sms_topics (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      UNIQUE(workspace_id,id),
      UNIQUE(workspace_id,name)
    );
    CREATE TABLE workspace_sms_consents (
      workspace_id INTEGER NOT NULL,
      topic_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      subscribed INTEGER NOT NULL CHECK(subscribed IN (0,1)),
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id,topic_id,contact_id),
      FOREIGN KEY(workspace_id,topic_id) REFERENCES workspace_sms_topics(workspace_id,id) ON DELETE CASCADE,
      FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
    CREATE TABLE workspace_sms_preference_links (
      digest TEXT PRIMARY KEY,
      workspace_id INTEGER NOT NULL,
      contact_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id) ON DELETE CASCADE
    );
    CREATE INDEX workspace_sms_preference_links_expiry ON workspace_sms_preference_links(expires_at);
  `);
}

export function smsPhone(value) {
  if (typeof value !== 'string' || value.length > 64) return null;
  const normalized = value.normalize('NFKC').trim().replace(/[\s().-]/g, '').replace(/^00/, '+');
  return /^\+[1-9][0-9]{7,14}$/.test(normalized) ? normalized : null;
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openSmsPreferences(db, transaction, audit) {
  db.function('sms_phone', { deterministic: true }, smsPhone);
  const topics = db.prepare('SELECT id,name FROM workspace_sms_topics WHERE workspace_id=? ORDER BY name,id');
  const saveTopic = db.prepare(`INSERT INTO workspace_sms_topics(workspace_id,name) VALUES (?,?)
    ON CONFLICT(workspace_id,name) DO NOTHING RETURNING id,name`);
  const topic = db.prepare('SELECT id,name FROM workspace_sms_topics WHERE workspace_id=? AND id=?');
  const contact = db.prepare(`SELECT id, name, phone FROM contacts WHERE workspace_id=? AND id=?
    AND archived_at IS NULL AND merged_into IS NULL`);
  const countAddresses = db.prepare(`SELECT COUNT(*) AS count FROM contacts WHERE workspace_id=? AND sms_phone(phone)=?
    AND archived_at IS NULL AND merged_into IS NULL`);
  const storeLink = db.prepare('INSERT INTO workspace_sms_preference_links VALUES (?,?,?,?,?)');
  const removeOld = db.prepare('DELETE FROM workspace_sms_preference_links WHERE expires_at<=?');
  const blockedNumber = db.prepare('SELECT 1 FROM sms_relay_blocks WHERE workspace_id=? AND phone=?');
  const link = db.prepare(`SELECT workspace_id AS workspace,contact_id AS contactId,phone FROM workspace_sms_preference_links
    WHERE digest=? AND expires_at>?`);
  const readChoices = db.prepare(`SELECT t.id,t.name,COALESCE(s.subscribed,0) AS subscribed FROM workspace_sms_topics AS t
    LEFT JOIN workspace_sms_consents s ON s.workspace_id=t.workspace_id AND s.topic_id=t.id AND s.contact_id=? AND s.phone=?
    WHERE t.workspace_id=? ORDER BY t.name,t.id`);
  const saveChoice = db.prepare(`INSERT INTO workspace_sms_consents VALUES (?,?,?,?,?,?)
    ON CONFLICT(workspace_id,topic_id,contact_id) DO UPDATE SET phone=excluded.phone,subscribed=excluded.subscribed,updated_at=excluded.updated_at`);
  const audience = db.prepare(`SELECT c.id,c.name FROM workspace_sms_consents s JOIN contacts c
    ON c.workspace_id=s.workspace_id AND c.id=s.contact_id AND sms_phone(c.phone)=s.phone
    WHERE s.workspace_id=? AND s.topic_id=? AND s.subscribed=1 AND c.archived_at IS NULL AND c.merged_into IS NULL
      AND NOT EXISTS(SELECT 1 FROM sms_relay_blocks b WHERE b.workspace_id=s.workspace_id AND b.phone=s.phone)
      AND (SELECT count(*) FROM contacts other WHERE other.workspace_id=s.workspace_id AND sms_phone(other.phone)=s.phone
        AND other.archived_at IS NULL AND other.merged_into IS NULL)=1
    ORDER BY c.name,c.id LIMIT 101`);
  const countEligible = db.prepare(`SELECT COUNT(*) AS count FROM workspace_sms_consents s JOIN contacts p
    ON p.workspace_id=s.workspace_id AND p.id=s.contact_id AND sms_phone(p.phone)=s.phone
    WHERE s.workspace_id=? AND s.topic_id=? AND s.subscribed=1 AND p.archived_at IS NULL AND p.merged_into IS NULL
      AND NOT EXISTS(SELECT 1 FROM sms_relay_blocks b WHERE b.workspace_id=s.workspace_id AND b.phone=s.phone) AND
      (SELECT COUNT(*) FROM contacts c WHERE c.workspace_id=s.workspace_id AND sms_phone(c.phone)=s.phone
        AND c.archived_at IS NULL AND c.merged_into IS NULL)=1`);
  const searchable = db.prepare(`SELECT id,name FROM contacts WHERE workspace_id=? AND sms_phone(phone) IS NOT NULL
    AND archived_at IS NULL AND merged_into IS NULL AND (?='' OR instr(lower(name),lower(?))>0) ORDER BY name,id LIMIT 30`);

  async function add(workspace, actor, input) {
    const name = typeof input?.name === 'string' && input.name.trim();
    if (!name || name.length > 60) fail(400, 'Enter a topic name of up to 60 characters.');
    return transaction(async () => {
      if ((await topics.all(workspace)).length >= 30) fail(409, 'This workspace already has 30 SMS topics.');
      const row = await saveTopic.get(workspace, name);
      if (!row) fail(409, 'This workspace already has a topic with that name.');
      await audit(workspace, actor, 'Added SMS preference topic', name, '');
      return row;
    });
  }

  async function issue(workspace, actor, contactId, now = Date.now()) {
    if (!Number.isSafeInteger(contactId) || contactId < 1) fail(400, 'Choose a contact with an international phone number.');
    return transaction(async () => {
      await removeOld.run(now);
      const person = await contact.get(workspace, contactId);
      const phone = smsPhone(person?.phone);
      if (!phone || (await countAddresses.get(workspace, phone)).count !== 1)
        fail(409, 'The contact needs a unique international phone number.');
      const token = randomBytes(32).toString('base64url');
      const expiresAt = now + 30 * 60_000;
      await storeLink.run(tokenHash(token), workspace, contactId, phone, expiresAt);
      await audit(workspace, actor, 'Created SMS preference link', person.name, '');
      return { path: '/sms-preferences/' + token, expiresAt };
    });
  }

  async function resolve(token, now) {
    const record = tokenPattern.test(token) && (await link.get(tokenHash(token), now));
    if (!record || smsPhone((await contact.get(record.workspace, record.contactId))?.phone) !== record.phone ||
        (await countAddresses.get(record.workspace, record.phone)).count !== 1)
      fail(404, 'This preference link is unavailable.');
    return record;
  }

  async function read(token, now = Date.now()) {
    const record = await resolve(token, now);
    return { suffix: record.phone.slice(-4), topics: await readChoices.all(record.contactId, record.phone, record.workspace) };
  }

  async function update(token, subscribed, now = Date.now()) {
    return transaction(async () => {
      const record = await resolve(token, now);
      const current = await readChoices.all(record.contactId, record.phone, record.workspace);
      if (!Array.isArray(subscribed) || subscribed.length > current.length ||
          subscribed.some(id => !current.some(row => row.id === id)))
        fail(400, 'Choose valid preferences.');
      const selections = new Set(subscribed);
      if (selections.size && (await blockedNumber.get(record.workspace, record.phone)))
        fail(409, 'Text START to the SMS number before subscribing again.');
      for (const item of current) await saveChoice.run(record.workspace, item.id, record.contactId, record.phone, Number(selections.has(item.id)), now);
      return read(token, now);
    });
  }

  return {
    add, issue, read, update, topics: workspace => topics.all(workspace),
    async search(workspace, query) {
      if (query.length > 120) fail(400, 'Use a shorter contact name.');
      return searchable.all(workspace, query, query);
    },
    async eligibility(workspace, id) {
      if (!(await topic.get(workspace, id))) fail(404, 'This SMS topic does not exist.');
      return { count: (await countEligible.get(workspace, id)).count, contacts: (await audience.all(workspace, id)).slice(0, 100) };
    },
  };
}
