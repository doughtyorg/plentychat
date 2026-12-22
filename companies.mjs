import { contactColumns, contactJoin } from './contacts.mjs';
import { mapInOrder } from './in-order.mjs';

const keyFor = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';
export const companyKey = keyFor;
export const associatedCompanies = `SELECT p.store AS name WHERE p.store IS NOT NULL AND trim(p.store) <> ''
  UNION SELECT j.value AS name FROM json_each(p.profile_data, '$.companies') j WHERE j.type = 'text' AND trim(j.value) <> ''`;
export const companyFieldSQL = new Map(Object.entries({
  name: 'COALESCE(co.name, company.name)', externalId: 'co.external_id', plan: 'co.plan',
  website: 'co.website', industry: 'co.industry', size: 'co.size', monthlySpend: 'co.monthly_spend',
  webSessions: 'co.web_sessions', signedUpAt: 'co.signed_up_at', lastSeenAt: 'co.last_seen_at',
  createdAt: 'co.created_at', updatedAt: 'co.updated_at',
}));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function optionalText(input, label, max) {
  if (input == null || input === '') return null;
  if (typeof input !== 'string' || input.trim().length > max) fail(400, 'Enter ' + label + ' of up to ' + max + ' characters.');
  return input.trim() || null;
}

function dateValue(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
    fail(400, 'Enter a valid company date.');
  return value;
}

function numeric(value, label, integer = true) {
  if (value == null || value === '') return null;
  if (!Number.isFinite(value) || value < 0 || (integer && !Number.isSafeInteger(value)))
    fail(400, 'Enter a valid value for ' + label + '.');
  return value;
}

function cleanWebsite(input) {
  const value = optionalText(input, 'a website', 2048);
  if (value === null) return null;
  const url = URL.parse(value);
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) fail(400, 'Enter a valid HTTP or HTTPS website.');
  return url.href;
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openCompanies(db, transaction) {
  db.function('company_key', { deterministic: true }, keyFor);
  // Every company: saved profiles, plus names contacts carry that have no profile yet. Both lists meet in one
  // GROUP BY, so each key is matched by sorting. A join between them compared every profile with every linked
  // name, which took minutes once a workspace had 50,000 companies and blocked the whole server meanwhile.
  const companyQuery = single => {
    const only = column => single ? ` AND ${column} = ?` : '';
    return `WITH company_members AS (
    SELECT p.id, company_key(p.store) AS key, p.store AS name FROM contacts p WHERE p.workspace_id = ? AND trim(p.store) <> ''${only('company_key(p.store)')}
    UNION ALL
    SELECT p.id, company_key(j.value), j.value FROM contacts p, json_each(p.profile_data, '$.companies') j
    WHERE p.workspace_id = ? AND j.type = 'text' AND trim(j.value) <> ''${only('company_key(j.value)')}
  ), linked AS (
    SELECT key, MIN(name) AS name, COUNT(DISTINCT id) AS people FROM company_members GROUP BY key
  ), merged AS (
    SELECT key, MAX(profile) AS profile, MAX(linkedName) AS linkedName, MAX(people) AS people FROM (
      SELECT company_key AS key, id AS profile, NULL AS linkedName, 0 AS people FROM contact_companies
        WHERE workspace_id = ?${only('company_key')}
      UNION ALL
      SELECT key, NULL, name, people FROM linked
    ) GROUP BY key
  )
  SELECT m.key, COALESCE(co.name, m.linkedName) AS name, m.people,
    co.revision, co.external_id AS externalId, co.plan, co.website, co.industry, co.size, co.monthly_spend AS monthlySpend,
    co.web_sessions AS webSessions, co.signed_up_at AS signedUpAt, co.last_seen_at AS lastSeenAt, co.created_at AS createdAt, co.updated_at AS updatedAt
    FROM merged m LEFT JOIN contact_companies co ON co.id = m.profile` + (single ? '' : ' ORDER BY name COLLATE NOCASE, m.key');
  };
  const list = db.prepare(companyQuery(false));
  const get = db.prepare(companyQuery(true));
  const memberClause = ' WHERE p.workspace_id = ? AND EXISTS (SELECT 1 FROM (' + associatedCompanies + ') company WHERE company_key(company.name) = ?)';
  const people = db.prepare('SELECT ' + contactColumns + ' ' + contactJoin + memberClause + ' ORDER BY p.name COLLATE NOCASE, p.id');
  const rawMembers = db.prepare('SELECT p.id, p.store, p.profile_data AS profileData FROM contacts p' + memberClause);
  const updateMember = db.prepare('UPDATE contacts SET store = ?, profile_data = ?, updated_at = ? WHERE workspace_id = ? AND id = ?');
  const insert = db.prepare(`INSERT INTO contact_companies (workspace_id, company_key, name, external_id, plan, website, industry,
    size, monthly_spend, web_sessions, signed_up_at, last_seen_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const update = db.prepare(`UPDATE OR IGNORE contact_companies SET company_key = ?, name = ?, external_id = ?, plan = ?, website = ?, industry = ?,
    size = ?, monthly_spend = ?, web_sessions = ?, signed_up_at = ?, last_seen_at = ?, updated_at = ?, revision = revision + 1
    WHERE workspace_id = ? AND company_key = ? RETURNING id`);
  const linkedContact = db.prepare(`SELECT store, profile_data AS profileData FROM contacts
    WHERE workspace_id = ? AND id = ? AND archived_at IS NULL`);
  const linkedCompany = db.prepare(`SELECT company_key AS key, name, external_id AS externalId, plan, website, industry, size,
    monthly_spend AS monthlySpend, web_sessions AS webSessions, signed_up_at AS signedUpAt, last_seen_at AS lastSeenAt,
    created_at AS createdAt, updated_at AS updatedAt FROM contact_companies WHERE workspace_id = ? AND company_key = ?`);

  const importedFields = `SELECT company_key AS key, name, external_id AS externalId, plan, website, industry, size,
    monthly_spend AS monthlySpend, web_sessions AS webSessions, signed_up_at AS signedUpAt, last_seen_at AS lastSeenAt
    FROM contact_companies WHERE workspace_id = ? AND `;
  const importedByKey = db.prepare(importedFields + 'company_key = ?');
  const importedByExternal = db.prepare(importedFields + 'external_id = ?');

  const directory = workspace => list.all(workspace, workspace, workspace);
  const lookup = (workspace, key) => get.get(workspace, key, workspace, key, workspace, key);
  const read = async (workspace, key) => {
    const record = await lookup(workspace, keyFor(key));
    if (!record) fail(404, 'Company not found.');
    return { ...record, contacts: await people.all(workspace, record.key) };
  };

  async function save(workspace, payload, key) {
    return transaction(async () => {
      const current = key === undefined ? null : (await read(workspace, key));
      if (current && current.revision !== payload.revision) fail(412, 'This company changed. Open it again to load the latest version.');
      const name = optionalText(payload.name, 'a company name', 160);
      if (!name) fail(400, 'Enter a company name.');
      const cleanKey = keyFor(name);
      if (cleanKey !== current?.key && (await lookup(workspace, cleanKey))) fail(409, 'A company already uses this name.');
      const profile = [
        cleanKey, name, optionalText(payload.externalId, 'a company ID', 180), optionalText(payload.plan, 'a plan', 160),
        cleanWebsite(payload.website), optionalText(payload.industry, 'an industry', 160),
        numeric(payload.size, 'company size'), numeric(payload.monthlySpend, 'monthly spend', false),
        numeric(payload.webSessions, 'web sessions'), dateValue(payload.signedUpAt), dateValue(payload.lastSeenAt),
      ];
      const now = new Date().toISOString();
      const saved = current?.revision ? (await update.get(...profile, now, workspace, current.key)) :
        (await insert.get(workspace, ...profile, now, now));
      if (!saved) fail(409, 'A company already uses this name or company ID.');
      if (current && current.name !== name) {
        for (const row of (await rawMembers.all(workspace, current.key))) {
          const data = JSON.parse(row.profileData);
          if (Array.isArray(data.companies)) data.companies = [...new Set(data.companies.map(value => keyFor(value) === current.key ? name : value))];
          await updateMember.run(keyFor(row.store) === current.key ? name : row.store, JSON.stringify(data), now, workspace, row.id);
        }
      }
      return read(workspace, cleanKey);
    });
  }

  // Imports write thousands of companies, so this skips save()'s member lookups and revision check. It never renames
  // a company, so contacts linked by name stay linked.
  async function saveImported(workspace, payload, current = null) {
    const name = current?.name ?? optionalText(payload.name, 'a company name', 160);
    if (!name) fail(400, 'Enter a company name.');
    const profile = [
      optionalText(payload.externalId, 'a company ID', 180), optionalText(payload.plan, 'a plan', 160),
      cleanWebsite(payload.website), optionalText(payload.industry, 'an industry', 160),
      numeric(payload.size, 'company size'), numeric(payload.monthlySpend, 'monthly spend', false),
      numeric(payload.webSessions, 'web sessions'), dateValue(payload.signedUpAt), dateValue(payload.lastSeenAt),
    ];
    const now = new Date().toISOString();
    const saved = current ? (await update.get(current.key, name, ...profile, now, workspace, current.key))
      : (await insert.get(workspace, keyFor(name), name, ...profile, now, now));
    if (!saved) fail(409, 'A company already uses this name or company ID.');
    return importedByKey.get(workspace, current?.key ?? keyFor(name));
  }

  return { directory, read, save, saveImported,
    imported: {
      byKey: async (workspace, name) => (await importedByKey.get(workspace, keyFor(name))) ?? null,
      byExternal: async (workspace, externalId) => (await importedByExternal.get(workspace, externalId)) ?? null,
    },
    async linked(workspace, contact) {
      const row = await linkedContact.get(workspace, contact);
      if (!row) return [];
      const { companies = [] } = JSON.parse(row.profileData);
      const names = [row.store, ...(Array.isArray(companies) ? companies : [])];
      const links = new Map(names.filter(name => keyFor(name)).map(name => [keyFor(name), name]));
      return (await mapInOrder([...links], async ([key, name]) => (await linkedCompany.get(workspace, key)) ?? { key, name }));
    } };
}
