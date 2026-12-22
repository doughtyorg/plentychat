const kinds = new Set(['text', 'number', 'date', 'checkbox']);
const keyPattern = /^[a-z][a-z0-9_]{0,49}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function label(value, max, field) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    fail(400, `Enter ${field} of up to ${max} characters.`);
  return value.trim();
}

function identifier(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail(404, 'Custom object record not found.');
  return value;
}

function defineFields(fields) {
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 12) fail(400, 'Add between one and twelve fields.');
  const keys = new Set();
  return fields.map(field => {
    const name = label(field?.label, 60, 'a field label');
    const key = field?.key ?? name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/(^_|_$)/g, '');
    if (!keyPattern.test(key) || keys.has(key) || !kinds.has(field.kind) || (field.required != null && typeof field.required !== 'boolean'))
      fail(400, 'Use distinct field keys that begin with a letter, and choose a supported type for each field.');
    keys.add(key);
    return { key, label: name, kind: field.kind, required: field.required === true };
  });
}

function cleanValues(fields, input) {
  const known = new Set(fields.map(field => field.key));
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !known.has(key)))
    fail(400, 'Enter values using the fields of this custom object.');
  const values = [];
  for (const field of fields) {
    const value = Object.hasOwn(input, field.key) ? input[field.key] : null;
    if (value == null || value === '') {
      if (field.required) fail(400, `Enter ${field.label}.`);
      continue;
    }
    if (field.kind === 'text') values.push([field.key, label(value, 1000, field.label)]);
    if (field.kind === 'number') {
      if (!Number.isFinite(value) || Math.abs(value) > 1e12) fail(400, `Enter a number for ${field.label}.`);
      values.push([field.key, value]);
    }
    if (field.kind === 'date') {
      const stamp = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value) : NaN;
      if (!Number.isFinite(stamp) || !new Date(stamp).toISOString().startsWith(value + 'T'))
        fail(400, `Enter a valid date for ${field.label}.`);
      values.push([field.key, value]);
    }
    if (field.kind === 'checkbox') {
      if (typeof value !== 'boolean') fail(400, `Choose Yes or No for ${field.label}.`);
      values.push([field.key, value]);
    }
  }
  return Object.fromEntries(values);
}

export function migrateCustomObjects(db) {
  db.exec(`CREATE TABLE custom_object_types (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    fields TEXT NOT NULL CHECK(json_type(fields)='array'),
    UNIQUE(workspace_id, id), UNIQUE(workspace_id, name_key)
  );
  CREATE TABLE custom_object_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL,
    type_id INTEGER NOT NULL,
    contact_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    field_values TEXT NOT NULL CHECK(json_type(field_values)='object'),
    revision INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    FOREIGN KEY(workspace_id, type_id) REFERENCES custom_object_types(workspace_id, id) ON DELETE CASCADE,
    FOREIGN KEY(workspace_id, contact_id) REFERENCES contacts(workspace_id, id) ON DELETE CASCADE
  );
  CREATE INDEX custom_object_contact_records ON custom_object_records(workspace_id,contact_id,id DESC);`);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openCustomObjects(db, transaction) {
  const findContact = db.prepare(`SELECT id, name, archived_at AS archivedAt FROM contacts
    WHERE workspace_id=? AND id=? AND merged_into IS NULL`);
  const list = db.prepare('SELECT id,name,fields FROM custom_object_types WHERE workspace_id=? ORDER BY name_key,id');
  const available = db.prepare('SELECT 1 FROM custom_object_types WHERE workspace_id=? LIMIT 1');
  const type = db.prepare('SELECT id,name,fields FROM custom_object_types WHERE workspace_id=? AND id=?');
  const addType = db.prepare(`INSERT INTO custom_object_types(workspace_id,name,name_key,fields) VALUES (?,?,?,?)
    ON CONFLICT(workspace_id,name_key) DO NOTHING RETURNING id,name,fields`);
  const projection = `SELECT r.id, r.type_id AS typeId, r.title, r.field_values AS fieldValues,
    r.revision, r.updated_at AS updatedAt, t.name AS typeName, t.fields FROM custom_object_records r
    JOIN custom_object_types t ON t.workspace_id=r.workspace_id AND t.id=r.type_id
    WHERE r.workspace_id=? AND r.contact_id=?`;
  const related = db.prepare(`${projection} ORDER BY r.id DESC LIMIT ? OFFSET ?`);
  const find = db.prepare(`${projection} AND r.id=?`);
  const addRecord = db.prepare(`INSERT INTO custom_object_records(workspace_id,type_id,contact_id,title,field_values,updated_at)
    VALUES (?,?,?,?,?,?) RETURNING id`);
  const update = db.prepare(`UPDATE custom_object_records SET title=?, field_values=?, updated_at=?, revision=revision+1
    WHERE workspace_id=? AND contact_id=? AND id=? AND revision=?`);
  const parseType = row => ({ ...row, fields: JSON.parse(row.fields) });
  const parseRecord = row => ({ ...row, fields: JSON.parse(row.fields), fieldValues: JSON.parse(row.fieldValues) });

  async function contactFor(workspace, contactId) {
    const contact = await findContact.get(workspace, identifier(contactId));
    if (!contact) fail(404, 'Contact not found.');
    return contact;
  }

  async function createType(workspace, input) {
    const name = label(input?.name, 70, 'an object name');
    const fields = defineFields(input?.fields);
    return transaction(async () => {
      if ((await list.all(workspace)).length >= 50) fail(409, 'This workspace already has fifty custom object types.');
      const result = await addType.get(workspace, name, name.normalize('NFKC').toLowerCase(), JSON.stringify(fields));
      if (!result) fail(409, 'An object with that name already exists.');
      return parseType(result);
    });
  }

  async function forContact(workspace, contactId, offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) fail(400, 'Invalid record page.');
    const contact = await contactFor(workspace, contactId);
    const records = await related.all(workspace, contact.id, 26, offset);
    return { contact, records: records.slice(0, 25).map(parseRecord), next: records.length === 26 ? offset + 25 : null };
  }

  async function save(workspace, contactId, recordId, input) {
    const title = label(input?.title, 140, 'a record title');
    return transaction(async () => {
      if ((await contactFor(workspace, contactId)).archivedAt) fail(409, 'Restore this contact before changing linked records.');
      const previous = recordId === null ? null : (await find.get(workspace, contactId, identifier(recordId)));
      if (recordId !== null && !previous) fail(404, 'Custom object record not found.');
      const definition = await type.get(workspace, previous?.typeId ?? identifier(input?.typeId));
      if (!definition) fail(404, 'Custom object type not found.');
      if (previous && input.typeId != null && input.typeId !== previous.typeId) fail(400, 'A record keeps its original object type.');
      const fieldValues = JSON.stringify(cleanValues(JSON.parse(definition.fields), input.fieldValues));
      const now = new Date().toISOString();
      if (!previous) recordId = (await addRecord.get(workspace, definition.id, contactId, title, fieldValues, now)).id;
      else if ((await update.run(title, fieldValues, now, workspace, contactId, recordId, input.revision ?? -1)).changes !== 1)
        fail(412, 'This record changed. Reopen it before saving.');
      return parseRecord(await find.get(workspace, contactId, recordId));
    });
  }

  return { types: async workspace => (await list.all(workspace)).map(parseType), createType, forContact, save,
    async inInbox(workspace, contactId) {
      if (!(await available.get(workspace))) return null;
      const records = await related.all(workspace, contactId, 6, 0);
      return { records: records.slice(0, 5).map(parseRecord), more: records.length > 5 };
    } };
}
