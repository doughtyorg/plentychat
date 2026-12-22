import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { tokenHash, tokenPattern } from './accounts.mjs';

export const eventKeyPattern = /^evt_[\w-]{43}$/;
const identityPattern = /^evid\.([\w-]{1,256})\.([\w-]{43})$/;
const messengerPattern = /^msgid\.([\w-]{1,256})\.([\w-]{43})$/;
const maxTimestamp = 253402300799;
const pageSize = 40;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function eventName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(value))
    fail(400, 'Enter an event name of up to 120 characters.');
  return value.trim().toLowerCase().replace(/[.$]/g, '-');
}

function timestamp(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maxTimestamp;
}

function contactId(value) {
  const numeric = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(numeric) || numeric < 1) fail(400, 'Enter a valid contact ID.');
  return numeric;
}

function externalId(value) {
  if (Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200 || /[\u0000-\u001f\u007f]/.test(value))
    fail(400, 'Enter a valid user ID.');
  return value.trim();
}

function emailAddress(value) {
  if (typeof value !== 'string' || value.trim().length > 254 || /[\u0000-\u001f\u007f]/.test(value) ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()))
    fail(400, 'Enter a valid email address.');
  return value.trim();
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

// What a signed-in site may keep current on its user's contact, in Intercom's shape: name, store (Intercom's
// company name), signed_up_at (Unix seconds) and custom_attributes. A bad value for one field is skipped later,
// so it never blocks a sign-in; only a malformed request fails.
function identityProfile(data) {
  const profile = {};
  if (data.name !== undefined) profile.name = data.name.trim();
  if (data.store !== undefined) {
    if (data.store !== null && (typeof data.store !== 'string' || data.store.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(data.store)))
      fail(400, 'Enter a store name of up to 120 characters.');
    profile.store = data.store?.trim() || null;
  }
  if (data.signed_up_at !== undefined && data.signed_up_at !== null) {
    if (!timestamp(data.signed_up_at) || data.signed_up_at === 0) fail(400, 'Enter signed_up_at as Unix seconds.');
    profile.signedUpAt = new Date(data.signed_up_at * 1000).toISOString();
  }
  if (data.custom_attributes !== undefined) {
    const attributes = data.custom_attributes;
    if (!object(attributes) || Object.keys(attributes).length > 50) fail(400, 'Send custom_attributes as an object with up to 50 fields.');
    profile.attributes = {};
    for (const [rawKey, value] of Object.entries(attributes)) {
      const key = rawKey.trim();
      if (!key || key.length > 80 || /[\u0000-\u001f\u007f]/.test(key)) fail(400, 'Name each custom attribute in up to 80 characters.');
      if (!(value === null || typeof value === 'boolean' || Number.isFinite(value) || (typeof value === 'string' && value.length <= 1000)))
        fail(400, `Send ${key} as text of up to 1,000 characters, a number, true, false or null.`);
      profile.attributes[key] = value;
    }
  }
  return profile;
}

function metadataValue(value) {
  if (typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return true;
  if (!object(value) || Object.keys(value).length !== 2) return false;
  if (Number.isSafeInteger(value.amount) && typeof value.currency === 'string' && /^[A-Z]{3}$/.test(value.currency)) return true;
  if (typeof value.url !== 'string' || typeof value.value !== 'string') return false;
  const url = URL.parse(value.url);
  return url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
}

export function parseEvent(data) {
  const { event_name, created_at, metadata = {} } = data;
  if (!timestamp(created_at)) fail(400, 'Send created_at as a Unix timestamp in seconds.');
  if (!object(metadata) || Object.entries(metadata).some(([key, value]) => !key.trim() || !metadataValue(value)))
    fail(400, 'Use event metadata with text, numbers, booleans, links, or monetary amounts.');
  return { name: eventName(event_name), occurredAt: created_at, metadata: JSON.stringify(metadata) };
}

function parseContactDetails(data, userId) {
  if (!object(data)) fail(400, 'Send contact details as a JSON object.');
  const email = data.email === undefined ? '' : emailAddress(data.email);
  if (data.name !== undefined &&
      (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(data.name)))
    fail(400, 'Enter a contact name of up to 80 characters.');
  const name = data.name?.trim() || email || userId;
  return { name, email };
}

export function parseServerEventRequest(data) {
  const event = parseEvent(data);
  if (data.contact !== undefined) {
    if (data.id !== undefined || data.user_id === undefined)
      fail(400, 'Send user_id when including contact details.');
    const userId = externalId(data.user_id);
    return { event, target: { kind: 'upsert', userId, contact: parseContactDetails(data.contact, userId) } };
  }
  if (data.id !== undefined) return { event, target: { kind: 'id', id: contactId(data.id) } };
  if (data.user_id !== undefined) return { event, target: { kind: 'user_id', userId: externalId(data.user_id) } };
  if (data.email !== undefined) return { event, target: { kind: 'email', email: emailAddress(data.email) } };
  fail(400, 'Send a contact ID, user ID, or email address.');
}

const epoch = () => Math.floor(Date.now() / 1000);
const sign = (secret, claims) => createHmac('sha256', secret).update(claims).digest();
const publicEvent = row => ({ ...row, metadata: JSON.parse(row.metadata) });

/**
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>} contacts
 * @param {ReturnType<typeof import('./sequences.mjs').openSequences>['onEventRecorded']} onEventRecorded
 * @param {ReturnType<typeof import('./messenger-language.mjs').openMessengerLanguage>} messengerLanguage
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openEvents(db, transaction, contacts, onEventRecorded, messengerLanguage) {
  const continuing=db.prepare("SELECT 1 FROM outbound_messages WHERE workspace_id=? AND deleted_at IS NULL AND json_extract(runtime,'$.mode')='continuation' LIMIT 1");
  const newUser=async workspace=>(await continuing.get(workspace)) ? {role:'User',firstSeenAt:new Date().toISOString()} : {role:'User'};
  const keyFor = db.prepare(`SELECT token_hash AS secret, last_four AS lastFour, created_at AS createdAt
    FROM event_write_keys WHERE workspace_id = ?`);
  const messengerKeyFor = db.prepare('SELECT token_hash AS secret, last_four AS lastFour, created_at AS createdAt FROM messenger_identity_keys WHERE workspace_id = ?');
  const matchMessengerKey = db.prepare('SELECT workspace_id AS workspaceId, token_hash AS secret FROM messenger_identity_keys WHERE token_hash = ?');
  const saveMessengerKey = db.prepare(`INSERT INTO messenger_identity_keys (workspace_id, token_hash, last_four, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (workspace_id) DO UPDATE SET token_hash = excluded.token_hash, last_four = excluded.last_four, created_at = excluded.created_at`);
  const matchKey = db.prepare('SELECT workspace_id AS workspaceId, token_hash AS secret FROM event_write_keys WHERE token_hash = ?');
  const saveKey = db.prepare(`INSERT INTO event_write_keys (workspace_id, token_hash, last_four, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (workspace_id) DO UPDATE SET token_hash = excluded.token_hash, last_four = excluded.last_four, created_at = excluded.created_at`);
  const hasContact = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND id = ?');
  const knownUser = db.prepare('SELECT external_id AS externalId FROM contacts WHERE workspace_id = ? AND id = ?');
  const findChat = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND token_hash = ? AND external_id IS NULL AND archived_at IS NULL');
  const findVisitor = db.prepare('SELECT contact_id AS id FROM event_visitors WHERE workspace_id = ? AND token_hash = ?');
  const linkVisitor = db.prepare(`INSERT INTO event_visitors (workspace_id, token_hash, contact_id) VALUES (?, ?, ?)
    ON CONFLICT (workspace_id, token_hash) DO NOTHING`);
  const insert = db.prepare(`INSERT INTO contact_events (workspace_id, contact_id, event_name, occurred_at, source, metadata)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace_id, contact_id, event_name, occurred_at) DO NOTHING`);
  const columns = `e.id, e.contact_id AS contactId, p.name AS contactName, json_extract(p.profile_data, '$.avatarUrl') AS contactAvatarUrl,
    e.event_name AS name, e.occurred_at AS occurredAt, e.source, e.metadata`;
  const fromEvents = 'FROM contact_events e JOIN contacts p ON p.workspace_id = e.workspace_id AND p.id = e.contact_id';
  const recent = db.prepare(`SELECT ${columns} ${fromEvents} WHERE e.workspace_id = ? AND e.contact_id = ?
    ORDER BY e.occurred_at DESC, e.id DESC LIMIT 5`);
  const catalog = db.prepare(`SELECT event_name AS name, COUNT(*) AS count FROM contact_events
    WHERE workspace_id = ? GROUP BY event_name ORDER BY name`);

  async function changeKey(workspace, rotate, messenger = false) {
    return transaction(async () => {
      const current = await (messenger ? messengerKeyFor : keyFor).get(workspace);
      if (current && !rotate) fail(409, 'This workspace already has a key.');
      if (!current && rotate) fail(409, 'Create a key first.');
      const key = (messenger ? 'msg_' : 'evt_') + randomBytes(32).toString('base64url');
      const lastFour = key.slice(-4);
      const createdAt = new Date().toISOString();
      await (messenger ? saveMessengerKey : saveKey).run(workspace, tokenHash(key), lastFour, createdAt);
      return { key, lastFour, createdAt };
    });
  }

  async function contactIdentity(key, data, messenger = false) {
    const id = externalId(data.user_id);
    const email = data.email === undefined ? '' : emailAddress(data.email);
    if (data.name !== undefined && (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 80))
      fail(400, 'Enter a contact name of up to 80 characters.');
    const name = data.name?.trim() || email || id;
    const profile = identityProfile(data);
    let restored = false;
    let ignored = [];
    const subject = await transaction(async () => {
      const locale = messenger ? (await messengerLanguage.override(key.workspaceId, data.language_override)) : undefined;
      const existing = await contacts.findExternal(key.workspaceId, id);
      const contact = existing ?? (await contacts.createContact(key.workspaceId, { name, email, externalId: id, metadata: await newUser(key.workspaceId) }));
      if (messenger) {
        if (existing) restored = await contacts.restoreIdentified(key.workspaceId, existing);
        await messengerLanguage.setContact(key.workspaceId, contact, locale);
      }
      ({ ignored } = await contacts.applyIdentity(key.workspaceId, contact, profile));
      return contact;
    });
    const expires = epoch() + 3600;
    const claims = Buffer.from(JSON.stringify([key.workspaceId, subject, expires])).toString('base64url');
    return { claims, id, expires, subject, restored, ignored };
  }

  async function issueIdentity(key, data) {
    const { claims, expires, subject, ignored } = await contactIdentity(key, data);
    return { token: `evid.${claims}.${sign(key.secret, claims).toString('base64url')}`, expires_at: expires, contact_id: subject,
      ...(ignored.length ? { ignored_attributes: ignored } : {}) };
  }

  async function issueMessenger(key, data) {
    const { claims, id, expires, subject, restored, ignored } = await contactIdentity(key, data, true);
    const signature = sign(key.secret, 'messenger:' + claims + ':' + tokenHash(id)).toString('base64url');
    return { messenger_token: `msgid.${claims}.${signature}`, expires_at: expires, contact_id: subject, restored,
      ...(ignored.length ? { ignored_attributes: ignored } : {}) };
  }

  async function identifyBrowser(workspace, bearer) {
    if (tokenPattern.test(bearer)) return (await findChat.get(workspace, tokenHash(bearer)))?.id;
    const match = identityPattern.exec(bearer);
    const key = match && (await keyFor.get(workspace));
    if (!key) return null;
    const [, claims, signature] = match;
    const expected = sign(key.secret, claims).toString('base64url');
    if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    const [audience, id, expires] = JSON.parse(Buffer.from(claims, 'base64url'));
    return audience === workspace && expires > epoch() ? (await hasContact.get(workspace, id))?.id : null;
  }

  async function identifyMessenger(workspace, bearer) {
    const match = messengerPattern.exec(bearer);
    const key = match && (await messengerKeyFor.get(workspace));
    if (!key) return null;
    const [, claims, signature] = match;
    let payload;
    try { payload = JSON.parse(Buffer.from(claims, 'base64url')); } catch { return null; }
    if (!Array.isArray(payload)) return null;
    const [audience, id, expires] = payload;
    if (audience !== workspace || !Number.isSafeInteger(id) || !Number.isSafeInteger(expires) || expires <= epoch()) return null;
    const current = (await knownUser.get(workspace, id))?.externalId;
    if (!current) return null;
    const expected = sign(key.secret, 'messenger:' + claims + ':' + tokenHash(current)).toString('base64url');
    return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? id : null;
  }

  // Someone who has only chatted without signing in gets a contact of their own for events the server sends about the address.
  async function emailOwner(workspace, email) {
    const matches = await contacts.matchingEmail(workspace, email);
    if (matches.length > 1) fail(409, 'Multiple contacts share that email. Use a contact ID or user ID.');
    if (matches.length || !(await contacts.withEmail(workspace, email)).length) return matches[0];
    return contacts.createContact(workspace, { name: email.slice(0, 80), email, metadata: { role: 'Lead' } });
  }

  async function identifyServer(workspace, data) {
    if (data.id !== undefined) return (await hasContact.get(workspace, contactId(data.id)))?.id;
    if (data.user_id !== undefined) return contacts.findExternal(workspace, externalId(data.user_id));
    if (data.email === undefined) fail(400, 'Send a contact ID, user ID, or email address.');
    return emailOwner(workspace, emailAddress(data.email));
  }

  async function visitorContact(workspace, visitorToken) {
    return typeof visitorToken === 'string' && tokenPattern.test(visitorToken)
      ? (await findVisitor.get(workspace, tokenHash(visitorToken)))?.id : undefined;
  }

  async function rememberVisitor(workspace, visitorToken, id) {
    if (typeof visitorToken === 'string' && tokenPattern.test(visitorToken)) await linkVisitor.run(workspace, tokenHash(visitorToken), id);
  }

  async function insertEvent(workspace, id, source, { name, occurredAt, metadata }) {
    const recorded = (await insert.run(workspace, id, name, occurredAt, source, metadata)).changes === 1;
    if (recorded) await onEventRecorded(workspace, id, name, Date.now());
    return recorded;
  }

  async function resolveTarget(workspace, target) {
    if (target.kind === 'id') return (await hasContact.get(workspace, target.id))?.id;
    if (target.kind === 'user_id') return contacts.findExternal(workspace, target.userId);
    if (target.kind === 'upsert') {
      return (await contacts.findExternal(workspace, target.userId))
        ?? contacts.createContact(workspace, {
          name: target.contact.name,
          email: target.contact.email,
          externalId: target.userId,
          metadata: await newUser(workspace),
        });
    }
    return emailOwner(workspace, target.email);
  }

  async function record(workspace, id, source, event) {
    return transaction(async () => insertEvent(workspace, id, source, event));
  }

  async function recordServerBatch(items, authorize) {
    const outcomes = new Array(items.length);
    const changed = new Set();
    await transaction(async () => {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        try {
          if (authorize) await authorize(item);
          const id = await resolveTarget(item.workspaceId, item.target);
          if (!id) fail(404, 'Contact not found.');
          if ((await insertEvent(item.workspaceId, id, 'server', item.event))) changed.add(item.workspaceId);
          outcomes[i] = { status: 202 };
        } catch (error) {
          if (!error?.status) throw error;
          outcomes[i] = { status: error.status, error: error.message };
        }
      }
    });
    return { outcomes, changed };
  }

  async function recordBrowser(workspace, bearer, visitorToken, event, allowNewVisitor) {
    if (bearer) {
      const id = await identifyBrowser(workspace, bearer);
      if (!id) fail(401, 'This event session is no longer available.');
      return record(workspace, id, 'browser', event);
    }
    if (typeof visitorToken !== 'string' || !tokenPattern.test(visitorToken)) fail(400, 'Send a valid visitor token.');
    return transaction(async () => {
      let id = await visitorContact(workspace, visitorToken);
      if (!id) {
        allowNewVisitor();
        id = await contacts.createContact(workspace, { name: 'Anonymous visitor', metadata: { role: 'Visitor' } });
        await rememberVisitor(workspace, visitorToken, id);
      }
      return insertEvent(workspace, id, 'browser', event);
    });
  }

  async function list(workspace, query) {
    const filters = ['e.workspace_id = ?'];
    const params = [workspace];
    if (query.has('contact')) {
      const id = contactId(query.get('contact'));
      if (!(await hasContact.get(workspace, id))) fail(404, 'Contact not found.');
      filters.push('e.contact_id = ?');
      params.push(id);
    }
    if (query.has('name')) {
      filters.push('e.event_name = ?');
      params.push(eventName(query.get('name')));
    }
    if (query.has('source')) {
      const source = query.get('source');
      if (!['server', 'browser'].includes(source)) fail(400, 'Select an event source.');
      filters.push('e.source = ?');
      params.push(source);
    }
    if (query.has('before')) {
      const parts = /^(\d+):(\d+)$/.exec(query.get('before'));
      if (!parts || !timestamp(Number(parts[1]))) fail(400, 'Invalid event cursor.');
      filters.push('(e.occurred_at, e.id) < (?, ?)');
      params.push(Number(parts[1]), contactId(parts[2]));
    }
    const rows = await db.prepare(`SELECT ${columns} ${fromEvents} WHERE ${filters.join(' AND ')}
      ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`).all(...params, pageSize + 1);
    const more = rows.length > pageSize;
    if (more) rows.pop();
    const last = rows.at(-1);
    return { events: rows.map(publicEvent), catalog: await catalog.all(workspace), next: more ? `${last.occurredAt}:${last.id}` : null };
  }

  return {
    async keyStatus(workspace, messenger = false) {
      const current = await (messenger ? messengerKeyFor : keyFor).get(workspace);
      return current ? { lastFour: current.lastFour, createdAt: current.createdAt } : null;
    },
    authenticate: async key => eventKeyPattern.test(key) && (await matchKey.get(tokenHash(key))),
    authenticateMessenger: async key => /^msg_[\w-]{43}$/.test(key) && (await matchMessengerKey.get(tokenHash(key))),
    changeKey, issueIdentity, issueMessenger, identifyServer, identifyMessenger, visitorContact, rememberVisitor, record, recordServerBatch, recordBrowser, list,
    identifyAttribution: (workspace, credential) => credential.startsWith('msgid.')
      ? identifyMessenger(workspace, credential) : identifyBrowser(workspace, credential),
    recent: async (workspace, id) => (await recent.all(workspace, id)).map(publicEvent),
  };
}
