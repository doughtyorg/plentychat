import { attributeTypes, validAttributeValue } from './contacts.mjs';

const definition = row => ({ ...row, options: JSON.parse(row.options), archived: Boolean(row.archived) });
const normalized = value => value.normalize('NFKC').toLowerCase();

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function labelText(value, maximum, message) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum) fail(400, message);
  return value.trim();
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openConversationFields(db, transaction) {
  const columns = 'id, label, type, options, archived';
  const query = db.prepare(`SELECT ${columns} FROM conversation_fields WHERE workspace_id = ? ORDER BY archived, label_key, id`);
  const find = db.prepare(`SELECT ${columns} FROM conversation_fields WHERE workspace_id = ? AND id = ?`);
  const duplicate = db.prepare('SELECT id FROM conversation_fields WHERE workspace_id = ? AND label_key = ?');
  const insert = db.prepare(`INSERT INTO conversation_fields(workspace_id, label, label_key, type, options) VALUES (?, ?, ?, ?, ?)
    RETURNING ${columns}`);
  const update = db.prepare(`UPDATE conversation_fields SET label = ?, label_key = ?, archived = ?
    WHERE workspace_id = ? AND id = ? RETURNING ${columns}`);
  const thread = db.prepare('SELECT 1 FROM conversations WHERE workspace_id = ? AND id = ?');
  const values = db.prepare(`SELECT f.id, f.label, f.type, f.options, f.archived, v.value
    FROM conversation_fields f LEFT JOIN conversation_field_values v
      ON v.workspace_id = f.workspace_id AND v.field_id = f.id AND v.conversation_id = ?
    WHERE f.workspace_id = ? AND (f.archived = 0 OR v.value IS NOT NULL) ORDER BY f.archived, f.label_key, f.id`);
  const upsert = db.prepare(`INSERT INTO conversation_field_values (workspace_id, conversation_id, field_id, value)
    VALUES (?, ?, ?, ?) ON CONFLICT(conversation_id, field_id) DO UPDATE SET value = excluded.value`);
  const remove = db.prepare('DELETE FROM conversation_field_values WHERE workspace_id = ? AND conversation_id = ? AND field_id = ?');

  async function saveDefinition(workspace, id, input) {
    const { label: suppliedLabel, archived } = input ?? {};
    return transaction(async () => {
      const current = id === null ? null : (await find.get(workspace, id));
      if (id !== null && !current) fail(404, 'Conversation field not found.');
      const name = labelText(suppliedLabel ?? current?.label, 80, 'Enter a conversation field name of up to 80 characters.');
      const key = normalized(name);
      const match = await duplicate.get(workspace, key);
      if (match && match.id !== id) fail(409, 'A conversation field already uses this name.');
      if (current) {
        if (archived !== undefined && typeof archived !== 'boolean') fail(400, 'Choose a valid archive state.');
        return definition(await update.get(name, key, Number(archived ?? current.archived), workspace, id));
      }
      const { type, options } = input;
      if (!attributeTypes.has(type)) fail(400, 'Choose a valid field type.');
      let choices = [];
      if (type === 'select') {
        if (!Array.isArray(options) || options.length < 2 || options.length > 35) fail(400, 'Enter 2–35 dropdown choices.');
        choices = options.map(option => labelText(option, 100, 'Enter a dropdown choice of up to 100 characters.'));
        if (new Set(choices.map(normalized)).size !== choices.length) fail(400, 'Use a different name for each choice.');
      }
      return definition(await insert.get(workspace, name, key, type, JSON.stringify(choices)));
    });
  }

  async function read(workspace, id) {
    return (await values.all(id, workspace)).map(row => ({ ...definition(row), value: JSON.parse(row.value ?? 'null') }));
  }

  async function saveValue(workspace, id, fieldId, value) {
    return transaction(async () => {
      if (!(await thread.get(workspace, id))) fail(404, 'Conversation not found.');
      const field = await find.get(workspace, fieldId);
      if (!field) fail(404, 'Conversation field not found.');
      if (field.archived) fail(409, 'Archived conversation fields cannot be edited.');
      const typed = validAttributeValue(definition(field), value);
      if (typed === null) await remove.run(workspace, id, fieldId);
      else await upsert.run(workspace, id, fieldId, JSON.stringify(typed));
      return read(workspace, id);
    });
  }

  async function filter(workspace, fieldId, fieldValue) {
    if (!fieldId && !fieldValue) return '';
    if (!/^[1-9]\d*$/.test(fieldId) || !Number.isSafeInteger(Number(fieldId)) || !fieldValue || fieldValue.length > 6002)
      fail(400, 'Choose a conversation field and a value.');
    const field = await find.get(workspace, Number(fieldId));
    if (!field) fail(400, 'Choose a conversation field from this workspace.');
    let value;
    try { value = JSON.parse(fieldValue); }
    catch { fail(400, 'Choose a valid conversation field value.'); }
    const typed = validAttributeValue(definition(field), value);
    if (typed === null) fail(400, 'Enter a conversation field value.');
    return JSON.stringify(typed);
  }

  return { catalog: async workspace => (await query.all(workspace)).map(definition), read, saveDefinition, saveValue, filter };
}
