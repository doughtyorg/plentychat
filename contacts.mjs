import { randomBytes } from 'node:crypto';
import { contactGroups } from './public/contact-fields.js';
import { openContactTags } from './contact-tags.mjs';
import { mapInOrder } from './in-order.mjs';

export const attributeTypes = new Set(['text', 'number', 'date', 'boolean', 'select']);
const publicDefinition = row => ({ ...row, options: JSON.parse(row.options) });
const standardFields = new Map(contactGroups.flatMap(group => group.fields.map(field => [field.key, field])));

export const contactColumns = `p.id, p.name, p.email, p.store, p.phone, p.external_id AS externalId, p.color,
  json_extract(p.profile_data, '$.avatarUrl') AS avatarUrl,
  p.created_at AS customerSince, p.updated_at AS updatedAt, p.archived_at AS archivedAt, p.workspace_id AS workspaceId, c.id AS conversationId`;
export const contactJoin = `FROM contacts p LEFT JOIN conversations c ON c.id = (SELECT id FROM conversations
  WHERE workspace_id = p.workspace_id AND contact_id = p.id ORDER BY updated_at DESC, id DESC LIMIT 1)`;
export const contactNameParts = name => name.trim().split(/\s+/);
export const contactEmailDomain = email => email.split('@').at(1)?.toLowerCase() || null;
export const latestContactTime = (manual, chat) => !manual || (chat && Date.parse(chat) > Date.parse(manual)) ? chat : manual;

function inputError(status, message) {
  throw Object.assign(new Error(message), { status });
}

function validValue({ type, options, label }, value) {
  if (value === null) return null;
  if (type === 'text' && typeof value === 'string' && value.trim().length <= 1000) return value.trim() || null;
  if (type === 'tel' && typeof value === 'string' && value.trim().length <= 64) return value.trim() || null;
  if (type === 'number' && Number.isFinite(value)) return value;
  if (type === 'count' && Number.isSafeInteger(value) && value >= 0) return value;
  if (type === 'boolean' && typeof value === 'boolean') return value;
  if (type === 'select' && options.includes(value)) return value;
  if (type === 'list' && Array.isArray(value) && value.length <= 40 &&
      value.every(item => typeof item === 'string' && item.trim().length <= 300)) {
    return [...new Set(value.map(item => item.trim()).filter(Boolean))];
  }
  if (type === 'url' && typeof value === 'string' && value.length <= 2048) {
    const url = URL.parse(value);
    if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  }
  if (type === 'datetime' && typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.valueOf()) && parsed.toISOString() === value) return value;
  }
  if (type === 'date' && typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value) return value;
  }
  inputError(400, `Enter a valid value for ${label}.`);
}

export { validValue as validAttributeValue };

export const contactPhoneKey = value => typeof value === 'string' && /^[+()\d.\s-]+$/.test(value) ? value.replace(/\D/g, '') : '';

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openContacts(db, transaction) {
  const tags = openContactTags(db, transaction);
  const phoneKey = contactPhoneKey;
  db.function('contact_phone_key', { deterministic: true }, phoneKey);
  const list = db.prepare(`SELECT ${contactColumns} ${contactJoin} WHERE p.workspace_id = ? AND p.archived_at IS NULL ORDER BY p.name COLLATE NOCASE, p.id`);
  const find = db.prepare(`SELECT ${contactColumns}, p.profile_data AS profileData ${contactJoin}
    WHERE p.workspace_id = ? AND p.id = ? AND p.merged_into IS NULL`);
  const findExternal = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND external_id = ?');
  const previewMatches = db.prepare(`SELECT id, name, email, store FROM contacts
    WHERE workspace_id = ? AND archived_at IS NULL AND merged_into IS NULL AND external_id IS NOT NULL
      AND (email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\' OR store LIKE ? ESCAPE '\\')
    ORDER BY lower(coalesce(email, '')) = lower(?) DESC, updated_at DESC, id DESC LIMIT 8`);
  const active = db.prepare('SELECT 1 FROM contacts WHERE workspace_id = ? AND id = ? AND archived_at IS NULL');
  const returning = db.prepare(`UPDATE contacts SET archived_at = NULL, updated_at = ? WHERE workspace_id = ? AND id = ?
    AND external_id IS NOT NULL AND archived_at IS NOT NULL AND merged_into IS NULL`);
  const findEmail = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND email = ? COLLATE NOCASE AND merged_into IS NULL LIMIT 2');
  // Leaves out a contact a Messenger visitor started without signing in: they typed its address, so it may not be theirs.
  const findOwnedEmail = db.prepare(`SELECT id, external_id AS externalId FROM contacts WHERE workspace_id = ? AND email = ? COLLATE NOCASE AND merged_into IS NULL
    AND (token_hash IS NULL OR external_id IS NOT NULL)
    ORDER BY external_id IS NULL, id LIMIT 2`);
  const normalizedPhoneSql = "replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(phone, ' ', ''), char(9), ''), char(10), ''), char(13), ''), char(160), ''), char(8239), ''), '-', ''), '(', ''), ')', ''), '+', ''), '.', '')";
  const matchingEmail = db.prepare(`SELECT id, name FROM contacts WHERE workspace_id = ? AND id <> ?
    AND archived_at IS NULL AND lower(trim(email)) = ? ORDER BY +name COLLATE NOCASE, id LIMIT 50`);
  const matchingPhone = db.prepare(`SELECT id, name FROM contacts WHERE workspace_id = ? AND id <> ?
    AND archived_at IS NULL AND phone IS NOT NULL
    AND ${normalizedPhoneSql} = ?
    AND contact_phone_key(phone) = ? ORDER BY +name COLLATE NOCASE, id LIMIT 50`);
  const create = db.prepare(`INSERT INTO contacts (id, workspace_id, name, email, store, phone, external_id, color, created_at, updated_at, token_hash, profile_data)
    VALUES ((SELECT latest + 1 FROM stable_record_ids WHERE kind = 'contact'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const update = db.prepare(`UPDATE OR IGNORE contacts SET name = ?, email = ?, store = ?, phone = ?, external_id = ?, profile_data = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ? RETURNING id`);
  const claimVisitor = db.prepare(`UPDATE contacts SET name = ?, email = ?, token_hash = ?,
    profile_data = json_patch(profile_data, ?), updated_at = ?
    WHERE workspace_id = ? AND id = ? AND token_hash IS NULL AND external_id IS NULL AND archived_at IS NULL
    AND json_extract(profile_data, '$.role') = 'Visitor'
    AND (NOT EXISTS (SELECT 1 FROM conversations WHERE contact_id = contacts.id AND channel = 'chat' AND relay_channel IS NULL)
      OR EXISTS (SELECT 1 FROM conversations c JOIN messages m ON m.conversation_id = c.id WHERE c.contact_id = contacts.id
        AND c.channel = 'chat' AND c.relay_channel IS NULL AND (EXISTS(SELECT 1 FROM sequence_deliveries d WHERE d.message_id = m.id)
          OR EXISTS(SELECT 1 FROM outbound_deliveries d WHERE d.message_id = m.id)))) RETURNING id`);
  const promoteVisitor = db.prepare(`UPDATE contacts SET
    name = CASE WHEN COALESCE(NULLIF(?, ''), '') <> '' THEN ? ELSE name END,
    email = CASE WHEN email = '' AND COALESCE(NULLIF(?, ''), '') <> '' THEN ? ELSE email END,
    profile_data = CASE WHEN email = '' AND COALESCE(NULLIF(?, ''), '') <> ''
      THEN json_remove(json_set(profile_data, '$.role', 'Lead'), '$.emailVerified')
      ELSE profile_data END,
    updated_at = ?
    WHERE workspace_id = ? AND id = ? AND token_hash IS NOT NULL AND archived_at IS NULL`);
  const definitionColumns = 'id, label, type, options, archived';
  const definitions = db.prepare(`SELECT ${definitionColumns} FROM contact_attributes WHERE workspace_id = ? ORDER BY archived, label, id`);
  const oneDefinition = db.prepare(`SELECT ${definitionColumns} FROM contact_attributes WHERE workspace_id = ? AND id = ?`);
  const createDefinition = db.prepare(`INSERT INTO contact_attributes (workspace_id, label, type, options)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING ${definitionColumns}`);
  const changeDefinition = db.prepare(`UPDATE OR IGNORE contact_attributes SET label = ?, archived = ?
    WHERE workspace_id = ? AND id = ? RETURNING ${definitionColumns}`);
  const customData = db.prepare(`SELECT a.id, a.label, a.type, a.options, v.value FROM contact_attributes a
    LEFT JOIN contact_attribute_values v ON v.attribute_id = a.id AND v.workspace_id = a.workspace_id AND v.contact_id = ?
    WHERE a.workspace_id = ? AND a.archived = 0 ORDER BY a.label, a.id`);
  const upsertValue = db.prepare(`INSERT INTO contact_attribute_values (workspace_id, contact_id, attribute_id, value)
    VALUES (?, ?, ?, ?) ON CONFLICT (contact_id, attribute_id) DO UPDATE SET value = excluded.value`);
  const clearValue = db.prepare('DELETE FROM contact_attribute_values WHERE workspace_id = ? AND contact_id = ? AND attribute_id = ?');
  const findMember = db.prepare(`SELECT u.name FROM active_memberships m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ? AND m.user_id = ? AND m.seat = 'full'`);
  const chatActivity = db.prepare(`SELECT MIN(CASE WHEN sender = 'customer' THEN created_at END) AS firstMessage,
    MAX(CASE WHEN sender = 'customer' THEN created_at END) AS lastRepliedAt,
    MAX(CASE WHEN sender = 'agent' THEN created_at END) AS lastContactedAt
    FROM conversations c JOIN messages m ON m.conversation_id = c.id WHERE c.workspace_id = ? AND c.contact_id = ?`);
  const getNotes = db.prepare(`SELECT n.id, n.body, n.created_at AS createdAt, n.author_id AS authorId, u.name AS authorName
    FROM contact_notes n JOIN users u ON u.id = n.author_id WHERE n.workspace_id = ? AND n.contact_id = ? ORDER BY n.id DESC`);
  const insertNote = db.prepare('INSERT INTO contact_notes (workspace_id, contact_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)');
  const getNoteAuthor = db.prepare('SELECT author_id AS authorId FROM contact_notes WHERE workspace_id = ? AND contact_id = ? AND id = ?');
  const deleteNote = db.prepare('DELETE FROM contact_notes WHERE workspace_id = ? AND contact_id = ? AND id = ?');
  const saveAttribution = db.prepare(`UPDATE contacts SET profile_data = json_patch(profile_data, ?), updated_at = ?
    WHERE workspace_id = ? AND id = ? AND COALESCE(json_extract(profile_data, '$.utmCapturedAt'), 0) < ?`);

  async function createContact(workspace, { name, email = '', store = null, phone = null, externalId = null, color, customerSince, token = null, metadata = {} }) {
    const created = customerSince || new Date().toISOString();
    const inserted = await create.get(workspace, name, email, store, phone, externalId, color ?? randomBytes(1)[0] % 6,
      created, created, token, JSON.stringify(metadata));
    if (!inserted) inputError(409, 'A contact with this external ID already exists.');
    return inserted.id;
  }

  async function profile(workspace, id) {
    const record = await find.get(workspace, id);
    if (!record) return null;
    const { profileData, ...contact } = record;
    const metadata = JSON.parse(profileData);
    const [firstName, ...lastName] = contactNameParts(contact.name);
    const activity = await chatActivity.get(workspace, id);
    return {
      ...contact, metadata,
      observed: {
        firstName,
        lastName: lastName.join(' '),
        ownerName: metadata.ownerId ? (await findMember.get(workspace, metadata.ownerId))?.name || null : null,
        emailDomain: contactEmailDomain(contact.email),
        firstSeenAt: metadata.firstSeenAt || activity.firstMessage,
        lastSeenAt: latestContactTime(metadata.lastSeenAt, activity.lastRepliedAt),
        lastRepliedAt: latestContactTime(metadata.lastRepliedAt, activity.lastRepliedAt),
        lastContactedAt: latestContactTime(metadata.lastContactedAt, activity.lastContactedAt),
      },
      attributes: (await customData.all(id, workspace)).map(row => ({ ...publicDefinition(row), value: JSON.parse(row.value ?? 'null') })),
      notes: await getNotes.all(workspace, id),
    };
  }

  async function possibleDuplicates(workspace, contact) {
    const email = contact.email.trim().toLowerCase();
    const phone = phoneKey(contact.phone);
    const candidates = new Map();
    if (email) for (const result of (await matchingEmail.all(workspace, contact.id, email))) candidates.set(result.id, { ...result, matched: ['email'] });
    if (phone) for (const result of (await matchingPhone.all(workspace, contact.id, phone, phone))) {
      const detected = candidates.get(result.id);
      if (detected) detected.matched.push('phone');
      else candidates.set(result.id, { ...result, matched: ['phone'] });
    }
    return [...candidates.values()]
      .sort((a, b) => {
        const left = a.name.toLowerCase();
        const right = b.name.toLowerCase();
        return left < right ? -1 : left > right ? 1 : a.id - b.id;
      })
      .slice(0, 25);
  }

  async function saveProfile(workspace, id, fields, metadataChanges, values, afterSave) {
    return transaction(async () => {
      const existing = id === undefined ? null : (await find.get(workspace, id));
      if (id !== undefined && !existing) return null;
      const custom = (await mapInOrder(Object.entries(values), async ([key, value]) => {
        const attributeId = Number(key);
        const definition = Number.isSafeInteger(attributeId) && String(attributeId) === key && (await oneDefinition.get(workspace, attributeId));
        if (!definition || definition.archived) inputError(400, 'This attribute is unavailable in this workspace.');
        return [attributeId, validValue(publicDefinition(definition), value)];
      }));
      const metadata = JSON.parse(existing?.profileData || '{}');
      if (existing && Object.hasOwn(fields, 'email') && fields.email !== existing.email) delete metadata.emailVerified;
      for (const [key, value] of Object.entries(metadataChanges)) {
        const field = standardFields.get(key);
        if (!field || ['readonly', 'timestamp'].includes(field.type)) inputError(400, 'This standard field cannot be edited.');
        if (value === null) delete metadata[key];
        else if (field.type === 'member') {
          if (!Number.isSafeInteger(value) || !(await findMember.get(workspace, value))) inputError(400, 'Choose an owner from this workspace.');
          metadata[key] = value;
        } else if (key === 'tags') metadata.tags = await tags.normalize(workspace, validValue(field, value), metadata.tags);
        else metadata[key] = validValue(field, value);
      }
      const details = { ...existing, ...fields };
      let contactId = id;
      if (!existing) contactId = await createContact(workspace, { ...details, metadata });
      else if (Object.keys(fields).length || Object.keys(metadataChanges).length || custom.length) {
        const saved = await update.get(details.name, details.email, details.store, details.phone, details.externalId,
          JSON.stringify(metadata), new Date().toISOString(), workspace, id);
        if (!saved) inputError(409, 'A contact with this external ID already exists.');
      }
      for (const [attributeId, value] of custom) {
        if (value === null) await clearValue.run(workspace, contactId, attributeId);
        else await upsertValue.run(workspace, contactId, attributeId, JSON.stringify(value));
      }
      await afterSave?.(contactId);
      return profile(workspace, contactId);
    });
  }

  // A site that signs its users in (Messenger or server events) can keep their profile current, the way Intercom's
  // boot and update calls do. Fields are matched by name, and a name not seen before makes a field. A value that
  // doesn't fit its field is skipped rather than failing the sign-in. Only real changes are written.
  const definitionByLabel = db.prepare(`SELECT ${definitionColumns} FROM contact_attributes WHERE workspace_id = ? AND label = ?`);
  const definitionCount = db.prepare('SELECT COUNT(*) AS count FROM contact_attributes WHERE workspace_id = ? AND archived = 0');
  const definitionsForKey = db.prepare(`SELECT ${definitionColumns} FROM contact_attributes
    WHERE workspace_id = ? AND replace(label, '_', ' ') = replace(?, '_', ' ') COLLATE NOCASE ORDER BY archived, id`);
  // Intercom's limit on custom attributes. Sign-in calls create no fields past it (archived fields don't count).
  const MAX_IDENTITY_FIELDS = 250;
  const isoDate = text => {
    const date = new Date(`${text}T00:00:00Z`);
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === text;
  };
  const contactValues = db.prepare('SELECT attribute_id AS id, value FROM contact_attribute_values WHERE workspace_id = ? AND contact_id = ?');
  // null, or text that is empty or only spaces, clears the value, as saving a profile does.
  const blank = raw => raw === null || (typeof raw === 'string' && !raw.trim());
  function identifiedValue(definition, raw) {
    if (blank(raw)) return null;
    if (definition.type === 'text') {
      const text = typeof raw === 'string' ? raw.trim() : String(raw);
      return text.length <= 1000 ? text : undefined;
    }
    if (definition.type === 'number') {
      const number = typeof raw === 'string' && /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : raw;
      return typeof number === 'number' && Number.isFinite(number) ? number : undefined;
    }
    if (definition.type === 'boolean') {
      if (typeof raw === 'boolean') return raw;
      if (/^(true|false)$/i.test(String(raw))) return /^true$/i.test(String(raw));
      return undefined;
    }
    if (definition.type === 'date') {
      // Unix seconds, as Intercom takes dates (the UTC day), or a YYYY-MM-DD date that exists.
      if (Number.isSafeInteger(raw) && raw > 0 && raw < 1e11) return new Date(raw * 1000).toISOString().slice(0, 10);
      const text = typeof raw === 'string' ? raw.trim() : '';
      return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(text) && isoDate(text) ? text : undefined;
    }
    if (definition.type === 'select') {
      const options = JSON.parse(definition.options || '[]');
      return typeof raw === 'string' && options.includes(raw.trim()) ? raw.trim() : undefined;
    }
    return undefined;
  }
  // The field a key names: its label in any case, with underscores and spaces read alike, preferring a live field.
  // An unknown key with a value adds a field, as Intercom does, typed from the value (Unix seconds under *_at: a date).
  // Returns null for an archived field or a key with nothing to store, undefined when no field can be added.
  async function fieldFor(workspace, key, raw) {
    const found = await definitionsForKey.all(workspace, key);
    const live = found.find(definition => !definition.archived);
    if (live) return live;
    if (found.length || blank(raw)) return null;
    if ((await definitionCount.get(workspace)).count >= MAX_IDENTITY_FIELDS) return undefined;
    const type = typeof raw === 'boolean' ? 'boolean'
      : typeof raw === 'number' ? (/_at$/i.test(key) && Number.isSafeInteger(raw) && raw > 0 && raw < 1e11 ? 'date' : 'number')
        : 'text';
    return (await createDefinition.get(workspace, key, type, '[]')) ?? (await definitionByLabel.get(workspace, key));
  }
  async function applyIdentity(workspace, id, { name, store, signedUpAt, attributes = {} }) {
    return transaction(async () => {
      const existing = await find.get(workspace, id);
      if (!existing) return { changed: false, ignored: [] };
      const ignored = [];
      const current = new Map((await contactValues.all(workspace, id)).map(row => [row.id, row.value]));
      const writes = [];
      for (const [key, raw] of Object.entries(attributes)) {
        const definition = await fieldFor(workspace, key, raw);
        const value = definition ? identifiedValue(definition, raw) : undefined;
        if (!definition || value === undefined) {
          if (!blank(raw)) ignored.push(key);
          continue;
        }
        const stored = value === null ? undefined : JSON.stringify(value);
        if (current.get(definition.id) !== stored) writes.push([definition.id, stored]);
      }
      const metadata = JSON.parse(existing.profileData || '{}');
      const details = { name: existing.name, store: existing.store };
      let profileChanged = false;
      if (name !== undefined && name !== existing.name) { details.name = name; profileChanged = true; }
      if (store !== undefined && store !== existing.store) { details.store = store; profileChanged = true; }
      if (signedUpAt !== undefined && signedUpAt !== metadata.signedUpAt) { metadata.signedUpAt = signedUpAt; profileChanged = true; }
      if (!profileChanged && !writes.length) return { changed: false, ignored };
      await update.get(details.name, existing.email, details.store, existing.phone, existing.externalId,
        JSON.stringify(metadata), new Date().toISOString(), workspace, id);
      for (const [attributeId, stored] of writes) {
        if (stored === undefined) await clearValue.run(workspace, id, attributeId);
        else await upsertValue.run(workspace, id, attributeId, stored);
      }
      return { changed: true, ignored };
    });
  }

  return {
    createContact, profile, saveProfile, tags, applyIdentity,
    isActive: async (workspace, id) => Boolean((await active.get(workspace, id))),
    restoreIdentified: async (workspace, id) => Boolean((await returning.run(new Date().toISOString(), workspace, id)).changes),
    async captureCampaign(workspace, id, campaign) {
      return (await saveAttribution.run(JSON.stringify(campaign), new Date().toISOString(), workspace, id, campaign.utmCapturedAt)).changes > 0;
    },
    findExternal: async (workspace, externalId) => (await findExternal.get(workspace, externalId))?.id,
    // Signed-in customers an owner can test the AI Agent as. Only those have an identity for account actions.
    async signedInMatches(workspace, query) {
      const text = String(query || '').trim().slice(0, 120);
      if (text.length < 2) return [];
      const pattern = '%' + text.replace(/[\\%_]/g, char => '\\' + char) + '%';
      return previewMatches.all(workspace, pattern, pattern, pattern, text);
    },
    // The contacts that own an email address, at most two. One with a User ID wins over ones without. A contact whose
    // address a Messenger visitor only typed never counts: what is filed under it can reach that visitor, so mail, events
    // and imported records for the address belong on a contact of their own.
    async matchingEmail(workspace, email) {
      const found = await findOwnedEmail.all(workspace, email);
      if (found.length === 2 && found[0].externalId && !found[1].externalId) found.pop();
      return found.map(record => record.id);
    },
    // Contacts with the address, a visitor's typed one included.
    withEmail: async (workspace, email) => (await findEmail.all(workspace, email)).map(record => record.id),
    async claimVisitor(workspace, id, { name, email, token, metadata }) {
      return (await claimVisitor.get(name, email, token, JSON.stringify(metadata), new Date().toISOString(), workspace, id))?.id;
    },
    async promoteVisitor(workspace, id, { name = '', email = '' }) {
      return (await promoteVisitor.run(name, name, email, email, email, new Date().toISOString(), workspace, id)).changes > 0;
    },
    async addNote(workspace, id, user, body) {
      return transaction(async () => {
        if (!(await find.get(workspace, id))) return null;
        await insertNote.run(workspace, id, user, body, new Date().toISOString());
        return profile(workspace, id);
      });
    },
    async removeNote(workspace, id, noteId, user) {
      return transaction(async () => {
        const note = await getNoteAuthor.get(workspace.id, id, noteId);
        if (!note) inputError(404, 'Contact note not found.');
        if (note.authorId !== user && workspace.role !== 'owner')
          inputError(403, 'Only the note author or a workspace owner can delete this note.');
        await deleteNote.run(workspace.id, id, noteId);
        return profile(workspace.id, id);
      });
    },
    list: workspace => list.all(workspace), possibleDuplicates,
    definitions: async workspace => (await definitions.all(workspace)).map(publicDefinition),
    async addDefinition(workspace, { label, type, options }) {
      const row = await createDefinition.get(workspace, label, type, JSON.stringify(options));
      if (!row) inputError(409, 'An attribute with this name already exists.');
      return publicDefinition(row);
    },
    async changeDefinition(workspace, id, changes) {
      const previous = await oneDefinition.get(workspace, id);
      if (!previous) return null;
      const row = await changeDefinition.get(changes.label ?? previous.label, changes.archived ?? previous.archived, workspace, id);
      if (!row) inputError(409, 'An attribute with this name already exists.');
      return publicDefinition(row);
    },
  };
}
