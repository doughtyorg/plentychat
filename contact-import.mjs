const maxBytes = 512_000;
const maxRows = 2_000;
const maxColumns = 50;
const fixedFields = new Set(['contactId', 'externalId', 'email', 'name', 'phone', 'signedUpAt']);

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function readCsv(source, rowLabel = 'contact') {
  if (typeof source !== 'string' || Buffer.byteLength(source) > maxBytes) invalid('Choose a CSV file of up to 512 KB.');
  const csv = source.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let closed = false;

  function finishCell() {
    row.push(cell);
    if (row.length > maxColumns) invalid('Use up to 50 columns.');
    cell = '';
    closed = false;
  }

  function finishRow() {
    finishCell();
    rows.push(row);
    if (rows.length > maxRows + 1) invalid('Use up to 2,000 data rows per file.');
    row = [];
  }

  for (let index = 0; index < csv.length; ++index) {
    const char = csv[index];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (csv[index + 1] === '"') {
        cell += '"';
        ++index;
      } else {
        closed = true;
        quoted = false;
      }
    } else if (char === ',') finishCell();
    else if (char === '\n' || char === '\r') {
      finishRow();
      if (char === '\r' && csv[index + 1] === '\n') ++index;
    } else if (!closed && char === '"' && !cell.length) quoted = true;
    else if (char === '"' || closed) invalid('A CSV field has invalid quotation marks at row ' + (rows.length + 1) + '.');
    else cell += char;
  }
  if (quoted) invalid('A CSV field is missing its closing quote.');
  if (row.length || cell || closed) finishRow();

  const headers = rows.shift()?.map(column => column.trim());
  if (!headers?.some(Boolean) || !rows.some(values => values.some(value => value.trim())))
    invalid(`Include a header row and at least one ${rowLabel}.`);
  return { headers, rows };
}

function signedUpAt(value) {
  if (/^\d{10}$/.test(value)) value = new Date(Number(value) * 1_000).toISOString();
  const parts = /^(\d\d)\/(\d\d)\/(\d{4})$/.exec(value);
  if (parts) value = [parts[3], parts[2], parts[1]].join('-');
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || !/^\d{4}-\d\d-\d\d/.test(value) ||
    (value.length === 10 && date.toISOString().slice(0, 10) !== value)) invalid('Enter a valid signup date.');
  return date.toISOString();
}

function attributeValue(definition, value) {
  if (definition.type === 'number') return Number(value);
  if (definition.type === 'boolean') {
    if (/^(true|yes|1)$/i.test(value)) return true;
    if (/^(false|no|0)$/i.test(value)) return false;
    invalid('Enter Yes or No for ' + definition.label + '.');
  }
  return value;
}

export async function importPeople(contacts, workspace, data, contactDetails) {
  const { headers, rows } = readCsv(data.csv);
  const attributes = (await contacts.definitions(workspace)).filter(attribute => !attribute.archived);
  if (data.mode === 'preview') {
    return { headers, sample: rows.filter(row => row.some(value => value.trim())).slice(0, 3), attributes };
  }
  const { mapping, role } = data;
  if (data.mode !== 'import' || !Array.isArray(mapping) || mapping.length !== headers.length ||
    !['User', 'Lead'].includes(role)) invalid('Choose a contact type and map the CSV columns.');
  const customFields = new Map(attributes.map(attribute => ['attribute:' + attribute.id, attribute]));
  const destinations = mapping.filter(Boolean);
  if (destinations.some(field => !fixedFields.has(field) && !customFields.has(field)) ||
    new Set(destinations).size !== destinations.length) invalid('Map each field to one column and use active attributes.');
  if (!destinations.some(field => ['contactId', 'externalId', 'email'].includes(field)))
    invalid('Map a Contact ID, User ID, or Email column to identify contacts.');

  let created = 0;
  let updated = 0;
  const errors = [];
  for (const [index, row] of rows.entries()) {
    if (!row.some(value => value.trim())) continue;
    try {
      if (row.length !== headers.length) invalid('This row has a different number of columns than the header.');
      const values = {};
      const custom = {};
      const metadata = { role };
      for (const [column, key] of mapping.entries()) {
        const value = row[column].trim();
        if (!key || !value) continue;
        const attribute = customFields.get(key);
        if (attribute) custom[attribute.id] = attributeValue(attribute, value);
        else if (key === 'signedUpAt') metadata.signedUpAt = signedUpAt(value);
        else values[key] = value;
      }
      const details = contactDetails(values, false);
      let id;
      if (values.contactId) {
        id = Number(values.contactId);
        if (!/^[1-9]\d*$/.test(values.contactId) || !Number.isSafeInteger(id) || !(await contacts.profile(workspace, id)))
          invalid('Contact ID was not found in this workspace.');
      } else {
        if (!details.externalId && !details.email) invalid('Enter a User ID or Email.');
        if (details.externalId) id = await contacts.findExternal(workspace, details.externalId);
        if (id === undefined && details.email) {
          const matches = await contacts.matchingEmail(workspace, details.email.toLowerCase());
          if (matches.length > 1) invalid('Multiple contacts match this email. Use Contact ID or User ID.');
          const match = matches.length ? await contacts.profile(workspace, matches[0]) : null;
          if (match && details.externalId && match.externalId && details.externalId !== match.externalId)
            invalid('This email already belongs to a contact with a different User ID.');
          id = match?.id;
        }
      }
      const existing = id !== undefined;
      if (!existing && !details.name) details.name = (details.email || details.externalId).slice(0, 80);
      await contacts.saveProfile(workspace, id, details, metadata, custom);
      if (existing) ++updated;
      else ++created;
    } catch (error) {
      if (error.status !== 400 && error.status !== 409) throw error;
      errors.push({ row: index + 2, message: error.message });
    }
  }
  return { created, updated, errors };
}
