import { contactColumns, contactJoin, contactNameParts, contactEmailDomain, latestContactTime } from './contacts.mjs';
import { csvRow, csvRows } from './csv.mjs';
import { associatedCompanies, companyFieldSQL } from './companies.mjs';
import { companyFilterFields } from './public/company-fields.js';
import { contactFilterGroups, segmentFilter, filterDepth, filterLimit, filterOperators } from './public/contact-filters.js';
import { tagKey } from './contact-tags.mjs';

// Contacts who signed up since a time, for continued Intercom campaigns (transferMembers). Postgres indexes this
// expression (signedUpIndex in scripts/postgres-schema.mjs), so a change here needs the index changed with it.
export const signedUpSince = "json_extract(p.profile_data,'$.signedUpAt')>=?";

const standard = contactFilterGroups.flatMap(group => group.fields);
const day = 86_400_000;
const pageSize = 50;
const leaf = (field, operator, value) => ({ field, operator, value });
const defaults = [
  { id: 'new', name: 'New', filter: { match: 'all', rules: [leaf('contact:signedUpAt', 'days_exact', 0)] } },
  { id: 'active', name: 'Active', filter: { match: 'all', rules: [
    leaf('contact:lastSeenAt', 'days_less', 30), leaf('contact:lastSeenAt', 'days_more', 0),
  ] } },
  { id: 'all-users', name: 'All Users', filter: { match: 'all', rules: [leaf('contact:role', 'is', 'User')] } },
  { id: 'all-leads', name: 'All Leads', filter: { match: 'all', rules: [leaf('contact:role', 'is', 'Lead')] } },
];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const known = value => value != null && value !== '' && (!Array.isArray(value) || value.length > 0);
const lower = value => String(value).toLowerCase();
const word = /[\p{L}\p{N}\p{M}_]/u;
const metadata = key => 'json_extract(p.profile_data, \'$.' + key + '\')';
const sameEmail = "e.workspace_id = p.workspace_id AND lower(trim(e.email)) = lower(trim(p.email))";
const chatTime = (sender, aggregate = 'MAX') => '(SELECT ' + aggregate +
  "(m.created_at) FROM conversations t JOIN messages m ON m.conversation_id = t.id WHERE t.workspace_id = p.workspace_id" +
  " AND t.contact_id = p.id AND m.sender = '" + sender + "')";
const latest = (key, sender) => 'contact_latest(' + metadata(key) + ', ' + chatTime(sender) + ')';
const lastSeen = latest('lastSeenAt', 'customer');
export const deliveryAddressColumns = `p.id, p.name, trim(p.email) AS email, lower(trim(p.email)) AS normalizedEmail,
  ${lastSeen} AS lastSeenAt,
  json_extract(p.profile_data, '$.country') AS country, json_extract(p.profile_data, '$.region') AS region,
  COALESCE((
    SELECT CASE WHEN MAX(json_extract(e.profile_data, '$.hasHardBounced') = 1) THEN 'Previous hard bounce'
      WHEN MAX(json_extract(e.profile_data, '$.markedEmailAsSpam') = 1) THEN 'Marked as spam'
      WHEN MAX(json_extract(e.profile_data, '$.unsubscribedFromEmails') = 1) THEN 'Unsubscribed' END
    FROM contacts e WHERE ${sameEmail}
  ), (SELECT 'Unsubscribed' FROM email_suppressions x
    WHERE x.workspace_id = p.workspace_id AND x.address = lower(trim(p.email)))) AS emailExclusion,
  (p.external_id IS NOT NULL OR p.token_hash IS NOT NULL OR (json_extract(p.profile_data, '$.role') = 'Visitor' AND EXISTS
    (SELECT 1 FROM event_visitors v WHERE v.workspace_id = p.workspace_id AND v.contact_id = p.id))) AS messengerAllowed`;
const standardSQL = new Map(Object.entries({
  id: 'p.id', workspaceId: 'p.workspace_id', name: 'p.name', email: 'p.email',
  phone: 'p.phone', store: 'p.store', externalId: 'p.external_id', customerSince: 'p.created_at', updatedAt: 'p.updated_at',
  firstName: 'contact_given_name(p.name)', lastName: 'contact_family_name(p.name)', emailDomain: 'contact_domain(p.email)',
  ownerName: '(SELECT u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = p.workspace_id AND m.user_id = ' + metadata('ownerId') + ')',
  firstSeenAt: 'COALESCE(' + metadata('firstSeenAt') + ', ' + chatTime('customer', 'MIN') + ')',
  lastSeenAt: lastSeen, lastContactedAt: latest('lastContactedAt', 'agent'), lastRepliedAt: latest('lastRepliedAt', 'customer'),
}));
const sorts = new Map([
  ['name', 'p.name COLLATE NOCASE, p.id'], ['created', 'p.created_at DESC, p.id DESC'],
  ['updated', 'p.updated_at DESC, p.id DESC'], ['lastSeen', 'lastSeenAt DESC, p.id DESC'],
]);

function containsWord(value, expected) {
  let offset = value.indexOf(expected);
  while (offset >= 0) {
    const end = offset + expected.length;
    if (!word.test(Array.from(value.slice(0, offset)).at(-1) || '') && !word.test(value.slice(end).match(/^./u)?.[0] || '')) return true;
    offset = value.indexOf(expected, offset + expected.length);
  }
  return false;
}

// The contact list's typed search: one field of a contact contains the text, ignoring case. This is matches()'s
// 'contains' on a single text value. On Postgres, contact_contains (postgres-functions.mjs) is a plain SQL expression
// that the planner inlines: 32 ms to test five fields of 64,000 contacts on PGlite, where contact_matches, a PL/pgSQL
// function, took 3.5 s. A search tests every contact twice, for the count and for the page.
export const containsText = (value, needle) => known(value) && lower(value).includes(lower(needle));

export function matches(actualJSON, operator, expected, now) {
  const actual = JSON.parse(actualJSON);
  if (operator === 'unknown') return !known(actual);
  if (operator === 'known') return known(actual);
  if (operator === 'is_not') return !known(actual) || actual !== expected;
  if (operator === 'lacks') return !Array.isArray(actual) || !actual.some(value => lower(value) === lower(expected));
  if (operator === 'not_contains') return !known(actual) || !(Array.isArray(actual) ? actual : [actual]).some(value => lower(value).includes(lower(expected)));
  if (!known(actual)) return false;
  if (operator === 'is') return actual === expected;
  if (operator === 'company_is') return lower(actual).normalize('NFKC') === lower(expected).normalize('NFKC');
  if (operator === 'true' || operator === 'false') return actual === Number(operator === 'true');
  if (operator === 'more') return actual > expected;
  if (operator === 'less') return actual < expected;
  if (operator === 'at_least') return actual >= expected;
  if (operator === 'at_most') return actual <= expected;
  if (operator === 'has') return Array.isArray(actual) && actual.some(value => lower(value) === lower(expected));
  if (operator.startsWith('days_') || ['before', 'on', 'after'].includes(operator)) {
    const stamp = typeof actual === 'number' ? actual : Date.parse(actual);
    if (!Number.isFinite(stamp)) return false;
    const age = (now - stamp) / day;
    if (operator === 'days_exact') return Math.floor(age) === expected;
    if (operator === 'days_less') return age < expected;
    if (operator === 'days_more') return age > expected;
    const date = new Date(stamp).toISOString().slice(0, 10);
    if (operator === 'on') return date === expected;
    if (operator === 'before') return date < expected;
    return date > expected;
  }
  const needle = lower(expected);
  return (Array.isArray(actual) ? actual : [actual]).some(value => {
    const text = lower(value);
    if (operator === 'starts') return text.startsWith(needle);
    if (operator === 'ends') return text.endsWith(needle);
    if (operator === 'contains_word') return containsWord(text, needle);
    return text.includes(needle);
  });
}

function inputValid(input, value, field, data) {
  switch (input) {
    case 'text': return typeof value === 'string' && value.trim().length > 0 && value.length <= 2048;
    case 'number': return Number.isFinite(value);
    case 'count': return Number.isSafeInteger(value) && value >= 0;
    case 'days': return Number.isSafeInteger(value) && Math.abs(value) <= 365_000;
    case 'duration': return Number.isSafeInteger(value) && value > 0 && value <= 365_000;
    case 'date': return typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
    case 'option': return field.options.includes(value);
    case 'member': return data.members.some(member => member.id === value);
    case 'segment': return typeof value === 'string' && data.segments.has(value);
    default: return true;
  }
}

export function normalize(tree, data, allowEmpty = false) {
  let count = 0;
  function group(node, depth) {
    if (!record(node) || depth > filterDepth || !['all', 'any'].includes(node.match) ||
        !Array.isArray(node.rules) || (!node.rules.length && !(allowEmpty && depth === 0))) fail(400, 'Add a filter to each group.');
    return { match: node.match, rules: node.rules.map(rule => {
      if (++count > filterLimit || !record(rule)) fail(400, 'Use up to 30 filters and groups.');
      if (Object.hasOwn(rule, 'rules')) return group(rule, depth + 1);
      const field = data.fields.get(rule.field);
      if (!field || field.archived) fail(422, field?.archived ? field.label + ' is archived. Remove or restore that attribute.' : 'A filter field is unavailable.');
      const op = filterOperators[field.type].find(item => item.id === rule.operator);
      if (!op || !inputValid(op.input, rule.value, field, data)) fail(400, 'Enter a valid filter for ' + field.label + '.');
      const value = op.input === 'text' ? rule.value.trim() : op.input ? rule.value : undefined;
      return leaf(field.id, op.id, field.id === 'contact:tags' && ['has', 'lacks'].includes(op.id)
        ? data.tagAliases?.get(tagKey(value)) ?? value
        : value);
    }) };
  }
  return group(tree, 0);
}

function references(filter) {
  return filter.rules.flatMap(rule => rule.rules ? references(rule) : rule.field === 'segment' ? [rule.value] : []);
}

function compile(filter, workspace, data, now) {
  const ctes = new Map();
  const visiting = new Set();
  const params = [];
  const condition = (source, operator, value) => {
    params.push(operator, value ?? null, now);
    return 'contact_matches(json_quote(' + source + '), ?, ?, ?)';
  };

  function eventCondition(name, { operator, value }) {
    params.push(name);
    const eventData = 'FROM contact_events e WHERE e.workspace_id = p.workspace_id AND e.contact_id = p.id AND e.event_name = ?';
    if (operator === 'occurred' || operator === 'never') return (operator === 'never' ? 'NOT ' : '') + 'EXISTS(SELECT 1 ' + eventData + ')';
    if (operator === 'within' || operator === 'not_within') {
      params.push(Math.ceil((now - value * day) / 1000), Math.floor(now / 1000));
      return (operator === 'not_within' ? 'NOT ' : '') + 'EXISTS(SELECT 1 ' + eventData + ' AND e.occurred_at BETWEEN ? AND ?)';
    }
    if (operator.startsWith('count_')) {
      // Add the occurrences Intercom counted before the 90 days it lists, kept when the history was imported.
      params.push(name, value);
      const comparison = { count_is: '=', count_more: '>', count_less: '<', count_at_least: '>=' }[operator];
      return '((SELECT COUNT(*) ' + eventData + ') + COALESCE((SELECT u.occurrences FROM contact_event_unlisted u' +
        ' WHERE u.workspace_id = p.workspace_id AND u.contact_id = p.id AND u.event_name = ?), 0)) ' + comparison + ' ?';
    }
    const metric = operator.startsWith('first_') ? 'MIN' : 'MAX';
    return condition('(SELECT ' + metric + '(e.occurred_at) * 1000 ' + eventData + ')', operator.slice(operator.indexOf('_') + 1), value);
  }

  function segmentCondition(id, operator) {
    if (visiting.has(id)) fail(422, 'Segments cannot refer to themselves or form a loop.');
    if (!ctes.has(id)) {
      if (ctes.size + visiting.size >= 30) fail(422, 'This filter refers to too many segments.');
      const saved = data.segments.get(id);
      if (!saved) fail(422, 'A referenced segment is unavailable.');
      visiting.add(id);
      const start = params.length;
      params.push(workspace);
      const where = group(normalize(saved.filter, data));
      const localParams = params.splice(start);
      visiting.delete(id);
      ctes.set(id, { name: 'segment_' + ctes.size, where, params: localParams });
    }
    return (operator === 'not_in' ? 'p.id NOT IN' : 'p.id IN') + ' (SELECT id FROM ' + ctes.get(id).name + ')';
  }

  function group(node) {
    const clauses = node.rules.map(rule => {
      if (rule.rules) return group(rule);
      if (rule.field === 'segment') return segmentCondition(rule.value, rule.operator);
      const field = data.fields.get(rule.field);
      if (field.type === 'event') return eventCondition(field.name, rule);
      if (field.company) {
        const source = companyFieldSQL.get(field.key);
        const inverted = ['unknown', 'is_not', 'not_contains'].includes(rule.operator);
        const raw = { unknown: 'known', is_not: 'is', not_contains: 'contains' }[rule.operator] ?? rule.operator;
        const operator = field.key === 'name' && raw === 'is' ? 'company_is' : raw;
        return (inverted ? 'NOT ' : '') + 'EXISTS (SELECT 1 FROM (' + associatedCompanies +
          ') company LEFT JOIN contact_companies co ON co.workspace_id = p.workspace_id AND co.company_key = company_key(company.name) WHERE ' +
          condition(source, operator, rule.value) + ')';
      }
      let source;
      if (field.custom) {
        source = "json_extract((SELECT v.value FROM contact_attribute_values v WHERE v.contact_id = p.id AND v.workspace_id = p.workspace_id AND v.attribute_id = ?), '$')";
        params.push(field.custom);
      } else source = standardSQL.get(field.key) || metadata(field.key);
      return condition(source, rule.operator, rule.value);
    });
    return '(' + (clauses.join(node.match === 'any' ? ' OR ' : ' AND ') || '1') + ')';
  }

  const where = group(filter);
  const dependencies = [...ctes.values()];
  const withClause = dependencies.length ? 'WITH ' + dependencies.map(node =>
    node.name + ' AS MATERIALIZED (SELECT p.id ' + contactJoin + ' WHERE p.workspace_id = ? AND ' + node.where + ')').join(', ') + ' ' : '';
  return { where, withClause, args: [...dependencies.flatMap(node => node.params), workspace, ...params] };
}

/**
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>} contacts
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openContactSearch(db, transaction, contacts, accounts) {
  db.function('contact_given_name', { deterministic: true }, name => contactNameParts(name)[0]);
  db.function('contact_family_name', { deterministic: true }, name => contactNameParts(name).slice(1).join(' '));
  db.function('contact_domain', { deterministic: true }, contactEmailDomain);
  db.function('contact_latest', { deterministic: true }, latestContactTime);
  db.function('contact_matches', { deterministic: true }, (actual, op, expected, now) => Number(matches(actual, op, expected, now)));
  db.function('contact_contains', { deterministic: true }, (value, needle) => Number(containsText(value, needle)));
  const list = db.prepare('SELECT id, name, filter, revision, author_id AS authorId FROM contact_segments WHERE workspace_id = ? ORDER BY name COLLATE NOCASE, id');
  // Each event name once, found by jumping from one name to the next in the index: a workspace has a few dozen names
  // over millions of events, and DISTINCT read every one (1 s for 2 million on Postgres, now 1 ms).
  const eventNames = db.prepare(`WITH RECURSIVE names(name) AS (
      SELECT MIN(event_name) FROM contact_events WHERE workspace_id = ?1
      UNION ALL
      SELECT (SELECT MIN(e.event_name) FROM contact_events e WHERE e.workspace_id = ?1 AND e.event_name > names.name)
      FROM names WHERE names.name IS NOT NULL)
    SELECT name FROM names WHERE name IS NOT NULL ORDER BY name`);
  const insert = db.prepare('INSERT INTO contact_segments (workspace_id, author_id, name, filter) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id, revision');
  const update = db.prepare('UPDATE OR IGNORE contact_segments SET name = ?, filter = ?, revision = revision + 1 WHERE workspace_id = ? AND id = ? RETURNING id, revision');
  const remove = db.prepare('DELETE FROM contact_segments WHERE workspace_id = ? AND id = ?');
  const workspaceCount = db.prepare(`SELECT COUNT(*) AS total FROM contacts WHERE workspace_id = ?
    AND merged_into IS NULL AND (archived_at IS NOT NULL) = ?`);
  const dependentSequence = db.prepare(`SELECT name FROM sequences WHERE workspace_id = ?
    AND ((trigger_kind = 'segment' AND trigger_target = ?) OR entry_segment = ? OR exit_segment = ?
      OR EXISTS (SELECT 1 FROM json_each(steps) WHERE json_extract(value, '$.kind') = 'branch' AND json_extract(value, '$.segment') = ?)
      OR EXISTS (SELECT 1 FROM sequence_runs r CROSS JOIN json_each(r.steps)
        WHERE r.sequence_id = sequences.id AND r.state = 'running'
        AND json_extract(value, '$.kind') = 'branch' AND json_extract(value, '$.segment') = ?)) LIMIT 1`);

  async function catalog(workspace, user, events) {
    if (events === undefined) events = (await eventNames.all(workspace.id)).map(row => row.name);
    const attributes = await contacts.definitions(workspace.id);
    const members = (await accounts.members(workspace.id)).map(({ id, name }) => ({ id, name }));
    const segments = [...defaults, ...(await list.all(workspace.id)).map(row => ({
      id: String(row.id), name: row.name, filter: JSON.parse(row.filter), revision: row.revision,
      canEdit: workspace.role === 'owner' || row.authorId === user,
    }))];
    return { attributes, events, members, segments };
  }

  async function context(info, workspaceId) {
    const fields = [...standard, ...companyFilterFields, segmentFilter, ...info.attributes.map(field => ({
      ...field, id: 'attribute:' + field.id, custom: field.id,
    })), ...info.events.map(name => ({ id: 'event:' + name, name, label: name, type: 'event' }))];
    return { fields: new Map(fields.map(field => [field.id, field])), segments: new Map(info.segments.map(item => [item.id, item])),
      members: info.members, tagAliases: await contacts.tags.aliases(workspaceId) };
  }

  async function matching(workspace, user, payload, events) {
    const data = await context(await catalog(workspace, user, events), workspace.id);
    const filter = normalize(payload.filter ?? { match: 'all', rules: [] }, data, true);
    const query = payload.query ?? '';
    if (typeof query !== 'string' || query.length > 200) fail(400, 'Use up to 200 characters to search.');
    if (payload.archived !== undefined && typeof payload.archived !== 'boolean') fail(400, 'Choose a valid archive filter.');
    const compiled = compile(filter, workspace.id, data, Date.now());
    const args = compiled.args;
    let conditions = ' WHERE p.workspace_id = ? AND ' + compiled.where;
    conditions += ' AND p.merged_into IS NULL AND (p.archived_at IS NOT NULL) = ?';
    args.push(Number(payload.archived ?? false));
    if (query.trim()) {
      const columns = ['p.name', 'p.email', 'p.store', 'p.phone', 'p.external_id'];
      conditions += ' AND (' + columns.map(column => 'contact_contains(' + column + ', ?)').join(' OR ') + ')';
      args.push(...columns.map(() => query.trim()));
    }
    return { data, compiled, args, from: contactJoin + conditions };
  }

  async function search(workspace, user, payload, exportCSV = false) {
    const sort = sorts.get(payload.sort ?? 'name');
    if (!sort) fail(400, 'Choose a contact sort order.');
    const requestedPage = payload.page ?? 1;
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) fail(400, 'Select a valid page.');
    const { data, compiled, args, from } = await matching(workspace, user, payload);
    const { total } = await db.prepare(compiled.withClause + 'SELECT COUNT(*) AS total ' + from).get(...args);
    if (exportCSV === 'displayed' || exportCSV === 'all') {
      if (total > 25000) fail(422, 'Narrow your filters to export up to 25,000 contacts.');
      const isColumn = field => field && !field.archived && (field.custom || field.key && field.id === 'contact:' + field.key);
      const ids = exportCSV === 'all' ? [...data.fields.values()].filter(isColumn).map(field => field.id) : payload.columns;
      if (!Array.isArray(ids) || (exportCSV === 'displayed' && ids.length > 12)) fail(400, 'Select up to 12 displayed columns.');
      const fields = ['contact:name', ...new Set(ids.filter(id => id !== 'contact:name'))].map(id => {
        const field = data.fields.get(id);
        if (!isColumn(field)) fail(400, 'An export column is unavailable.');
        return field;
      });
      const columns = fields.map(({ label }) => label);
      const selected = fields.filter(field => !field.custom).map(field =>
        (standardSQL.get(field.key) || metadata(field.key)) + ' AS "' + field.id + '"');
      selected.push('p.id AS exportId');
      if (fields.some(field => field.custom)) selected.push(`(SELECT json_group_object(v.attribute_id, json(v.value))
        FROM contact_attribute_values v WHERE v.contact_id = p.id AND v.workspace_id = p.workspace_id) AS customData`);
      let size = Buffer.byteLength(csvRow(columns));
      const records = [csvRow(columns)];
      const contactIds = [];
      for (const row of await db.prepare(compiled.withClause + 'SELECT ' + selected.join(', ') + ' ' + from + ' ORDER BY ' + sort).all(...args)) {
        const custom = row.customData ? JSON.parse(row.customData) : {};
        const line = csvRow(fields.map(field => {
          const value = field.custom ? custom[field.custom] : row[field.id];
          if (field.type === 'boolean' && value != null) return Boolean(value);
          return value;
        }));
        size += 2 + Buffer.byteLength(line);
        if (size > 16 * 1024 * 1024) fail(422, 'Narrow your filters or choose fewer columns to export a smaller file.');
        records.push(line);
        contactIds.push(row.exportId);
      }
      return { csv: records.join('\r\n'), columns, total, contactIds };
    }
    if (exportCSV) {
      if (total > 25000) fail(422, 'Narrow your filters to export up to 25,000 contacts.');
      const rows = await db.prepare(compiled.withClause + 'SELECT ' + contactColumns + ', ' + metadata('role') +
        ' AS role, ' + lastSeen + ' AS lastSeenAt ' + from + ' ORDER BY ' + sort).all(...args);
      return { csv: csvRows(['Contact ID', 'Name', 'Email', 'Phone', 'Company', 'User ID', 'Type', 'Contact created', 'Last seen'],
        rows.map(row => [row.id, row.name, row.email, row.phone, row.store, row.externalId, row.role, row.customerSince, row.lastSeenAt])) };
    }
    const pageSQL = pageQuery(data, payload, compiled, from, sort);
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    const rows = await db.prepare(pageSQL).all(...args, pageSize, (page - 1) * pageSize);
    return pageResult(rows, total, (await workspaceCount.get(workspace.id, Number(payload.archived ?? false))).total, page);
  }

  function pageQuery(data, payload, compiled, from, sort) {
    const columns = payload.columns ?? [];
    if (!Array.isArray(columns) || columns.length > 12) fail(400, 'Choose up to 12 contact columns.');
    const selected = [...new Set(columns)].map(id => {
      const field = data.fields.get(id);
      if (!field || field.archived || !(field.custom || field.key && id === 'contact:' + field.key))
        fail(400, 'A contact column is unavailable.');
      const expression = field.custom
        ? "json_extract((SELECT v.value FROM contact_attribute_values v WHERE v.contact_id = p.id AND v.workspace_id = p.workspace_id AND v.attribute_id = " + field.custom + "), '$')"
        : standardSQL.get(field.key) || metadata(field.key);
      return "'" + id + "', " + expression;
    });
    const projection = selected.length ? ', json_object(' + selected.join(', ') + ') AS columnData' : '';
    return compiled.withClause + 'SELECT ' + contactColumns + ', ' + metadata('role') + ' AS role, ' +
      lastSeen + ' AS lastSeenAt' + projection + ' ' + from + ' ORDER BY ' + sort + ' LIMIT ? OFFSET ?';
  }

  const pageResult = (rows, total, workspaceTotal, page) => ({
    contacts: rows.map(({ columnData, ...row }) => columnData ? { ...row, values: JSON.parse(columnData) } : row),
    total, workspaceTotal, page, pageSize,
  });

  // One page of the contact list, with its heavy queries run through `reads` (read-pool.mjs) so they don't hold
  // up the server: counting and sorting a filtered list reads every contact's conversations. `payload.background`
  // marks a screen refreshing itself, which waits behind searches someone typed.
  async function searchPage(workspace, user, payload, reads, options = {}) {
    const sort = sorts.get(payload.sort ?? 'name');
    if (!sort) fail(400, 'Choose a contact sort order.');
    const requestedPage = payload.page ?? 1;
    if (!Number.isSafeInteger(requestedPage) || requestedPage < 1) fail(400, 'Select a valid page.');
    const readOptions = { ...options, background: payload.background === true };
    const events = (await reads.all(eventNames, [workspace.id], readOptions)).map(row => row.name);
    const { data, compiled, args, from } = await matching(workspace, user, payload, events);
    const pageSQL = pageQuery(data, payload, compiled, from, sort);
    const archived = Number(payload.archived ?? false);
    // The counts and the page come from one snapshot, so they agree.
    const read = page => reads.batch([
      ['get', compiled.withClause + 'SELECT COUNT(*) AS total ' + from, args],
      ['get', workspaceCount, [workspace.id, archived]],
      ['all', pageSQL, [...args, pageSize, (page - 1) * pageSize]],
    ], readOptions);
    let [{ total }, { total: workspaceTotal }, rows] = await read(requestedPage);
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
    // Past the last page (the list shrank): the last page instead.
    if (page !== requestedPage) [{ total }, { total: workspaceTotal }, rows] = await read(page);
    return pageResult(rows, total, workspaceTotal, page);
  }

  async function matchingIds(workspace, user, payload, limit = 25001) {
    const { compiled, args, from } = await matching(workspace, user, payload);
    return (await db.prepare(compiled.withClause + 'SELECT p.id ' + from + ' ORDER BY p.id LIMIT ?').all(...args, limit)).map(row => row.id);
  }

  function editableSegment(data, id, revision) {
    const current = data.segments.get(id);
    if (!current) fail(404, 'Segment not found.');
    if (!current.canEdit) fail(403, 'Only the segment creator or a workspace owner can change this segment.');
    if (current.revision !== revision) fail(412, 'This segment changed. Reopen it to edit the latest version.');
    return current;
  }

  async function save(workspace, user, id, payload) {
    return transaction(async () => {
      const data = await context(await catalog(workspace, user), workspace.id);
      if (id) editableSegment(data, id, payload.revision);
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      if (!name || name.length > 70) fail(400, 'Enter a segment name of up to 70 characters.');
      const filter = normalize(payload.filter, data);
      if (id) data.segments.set(id, { id, name, filter });
      compile(filter, workspace.id, data, Date.now());
      if (defaults.some(item => lower(item.name) === lower(name))) fail(409, 'A segment with this name already exists.');
      const encoded = JSON.stringify(filter);
      const result = id ? (await update.get(name, encoded, workspace.id, Number(id))) : (await insert.get(workspace.id, user, name, encoded));
      if (!result) fail(409, 'A segment with this name already exists.');
      return { ...result, id: String(result.id), name, filter, canEdit: true };
    });
  }

  async function deleteSegment(workspace, user, id, revision) {
    return transaction(async () => {
      const data = await context(await catalog(workspace, user), workspace.id);
      editableSegment(data, id, revision);
      const dependent = [...data.segments.values()].find(item => references(item.filter).includes(id));
      if (dependent) fail(409, 'Remove this segment from the filters in ' + dependent.name + ' before deleting it.');
      const sequence = await dependentSequence.get(workspace.id, id, id, id, id, id);
      if (sequence) fail(409, 'Remove this segment from ' + sequence.name + ' before deleting it.');
      await remove.run(workspace.id, Number(id));
      return { deleted: id };
    });
  }

  async function segmentFilterFor(workspace, id, now, events) {
    const data = await context(await catalog({ id: workspace }, null, events), workspace);
    const segment = data.segments.get(id);
    if (!segment) fail(422, 'Choose a saved segment from this workspace.');
    return compile(normalize(segment.filter, data), workspace, data, now);
  }

  async function newSequenceMembers(workspace, id, sequence, now, limit, exclusions, afterSequence, entry = { key: 'main' }) {
    const filter = await segmentFilterFor(workspace, id, now);
    const window = entry.fixed ? { condition: ' AND r.entry_slot = ?', args: [entry.slot] } :
      entry.minimum === undefined ? { condition: '', args: [] } : { condition: ' AND r.started_at > ?', args: [entry.minimum] };
    const query = filter.withClause + 'SELECT p.id ' + contactJoin + ' WHERE p.workspace_id = ? AND p.archived_at IS NULL AND ' + filter.where +
      ' AND NOT EXISTS (SELECT 1 FROM sequence_runs r WHERE r.sequence_id = ? AND r.contact_id = p.id AND r.entry_key = ?' + window.condition + ')' +
      (exclusions ? ' AND p.id NOT IN (' + exclusions.sql + ')' : '') +
      (afterSequence ? " AND EXISTS (SELECT 1 FROM sequence_runs r WHERE r.sequence_id = ? AND r.contact_id = p.id AND r.state = 'completed')" : '') +
      ' AND p.id > ? ORDER BY p.id LIMIT ?';
    return db.prepare(query).all(...filter.args, sequence, entry.key, ...window.args, ...(exclusions?.args || []),
      ...(afterSequence ? [afterSequence] : []), entry.after ?? 0, limit);
  }

  async function segmentMembers(workspace, id, now) {
    const { withClause, where, args } = await segmentFilterFor(workspace, id, now);
    return { sql: withClause + 'SELECT p.id ' + contactJoin + ' WHERE p.workspace_id = ? AND p.archived_at IS NULL AND ' + where, args };
  }

  async function matchesSegmentContact(workspace, id, contact, now) {
    const filter = await segmentFilterFor(workspace, id, now);
    const query = filter.withClause + 'SELECT p.id ' + contactJoin + ' WHERE p.workspace_id = ? AND p.archived_at IS NULL AND ' + filter.where + ' AND p.id = ?';
    return Boolean((await db.prepare(query).get(...filter.args, contact)));
  }

  async function explainSegmentContact(workspace, id, contact, now) {
    const data = await context(await catalog({id:workspace},null),workspace);
    const segment = data.segments.get(id);
    if (!segment) fail(422, 'Choose a saved segment from this workspace.');
    async function evaluate(node) {
      if (node.rules) {
        const rules=[];
        for (const rule of node.rules) rules.push(await evaluate(rule));
        return { match:node.match, rules, matched:node.match==='any' ? rules.some(rule=>rule.matched) : rules.every(rule=>rule.matched) };
      }
      const {withClause,where,args}=compile({match:'all',rules:[node]},workspace,data,now);
      const query=withClause+'SELECT p.id '+contactJoin+' WHERE p.workspace_id=? AND p.archived_at IS NULL AND '+where+' AND p.id=?';
      return { label:data.fields.get(node.field)?.label || 'Saved segment', operator:node.operator,
        value:node.field==='segment' ? data.segments.get(node.value)?.name || node.value : node.value,
        matched:Boolean((await db.prepare(query).get(...args,contact))) };
    }
    return { name:segment.name,...(await evaluate(normalize(segment.filter,data))) };
  }

  // Restrict the scan to the verified cohort before running event and attribute filters.
  async function transferMembers(workspace,id,now,since,events) {
    const f=await segmentFilterFor(workspace,id,now,events);
    const sql=f.withClause+"SELECT p.id FROM contacts p WHERE p.workspace_id=? AND p.archived_at IS NULL "+
      "AND "+signedUpSince+" AND "+f.where;
    const args=[...f.args];
    // These manifests only use direct fields and events, never a nested segment.
    if (f.withClause) fail(422,'Use direct filters for transferred campaigns.');
    return db.prepare(sql).all(workspace,new Date(since).toISOString(),...args.slice(1));
  }

  async function segmentAudience(workspace, id, now) {
    const filter = await segmentFilterFor(workspace, id, now);
    const query = filter.withClause + 'SELECT ' + deliveryAddressColumns + ' ' + contactJoin +
      ' WHERE p.workspace_id = ? AND p.archived_at IS NULL AND ' + filter.where + ' ORDER BY p.id';
    return db.prepare(query).all(...filter.args);
  }

  return { catalog, search, searchPage, matchingIds, save, deleteSegment, newSequenceMembers, segmentFilterFor, matchesSegmentContact, explainSegmentContact,
    segmentAudience, segmentMembers, transferMembers };
}
