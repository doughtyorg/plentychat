import { randomUUID } from 'node:crypto';

const firstFields = [
  { key: 'name', label: 'Name', type: 'text' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone', label: 'Phone', type: 'tel' },
  { key: 'companyName', label: 'Qualification company', type: 'text' },
  { key: 'companySize', label: 'Company size', type: 'number' },
  { key: 'companyWebsite', label: 'Company website', type: 'url' },
  { key: 'companyIndustry', label: 'Company industry', type: 'text' },
];
const companyKeys = ['companyName', 'companySize', 'companyWebsite', 'companyIndustry'];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, maximum, label) {
  if (value == null) return null;
  if (typeof value !== 'string' || value.trim().length > maximum) fail(400, 'Enter ' + label + ' of up to ' + maximum + ' characters.');
  return value.trim() || null;
}

/**
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>} contacts
 * @param {import('./db.mjs').Database} db
 */
export function openLeadQualification(db, contacts) {
  const load = db.prepare('SELECT fields FROM lead_qualification_settings WHERE workspace_id = ?');
  const update = db.prepare(`INSERT INTO lead_qualification_settings(workspace_id, fields) VALUES (?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET fields = excluded.fields`);
  const columnList = 'id, name, size, website, industry';
  const company = db.prepare(`SELECT c.id, c.name, c.size, c.website, c.industry
    FROM lead_qualification_links l JOIN lead_qualification_companies c
    ON c.workspace_id = l.workspace_id AND c.id = l.company_id WHERE l.workspace_id = ? AND l.contact_id = ?`);
  const byName = db.prepare(`SELECT ${columnList} FROM lead_qualification_companies WHERE workspace_id = ? AND name_key = ?`);
  const addCompany = db.prepare(`INSERT INTO lead_qualification_companies(workspace_id, id, name_key, name, size, website, industry)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING ${columnList}`);
  const updateCompany = db.prepare(`UPDATE lead_qualification_companies SET name_key = ?, name = ?, size = ?, website = ?, industry = ?
    WHERE workspace_id = ? AND id = ? RETURNING ${columnList}`);
  const attach = db.prepare(`INSERT INTO lead_qualification_links(workspace_id, contact_id, company_id) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, contact_id) DO UPDATE SET company_id = excluded.company_id`);
  const detach = db.prepare('DELETE FROM lead_qualification_links WHERE workspace_id = ? AND contact_id = ?');

  async function settings(workspace) {
    const stored = await load.get(workspace);
    const available = [...firstFields, ...(await contacts.definitions(workspace)).filter(field => !field.archived)
      .map(field => ({ key: 'attribute:' + field.id, label: field.label, type: field.type, options: field.options }))];
    const enabled = stored ? JSON.parse(stored.fields) : firstFields.map(field => field.key);
    return { available, enabled: enabled.filter(key => available.some(field => field.key === key)) };
  }

  async function dataFor(workspace, profile) {
    const association = (await company.get(workspace, profile.id)) || null;
    const sameSettings = await settings(workspace);
    const allowed = sameSettings.enabled.map(key => sameSettings.available.find(item => item.key === key));
    const values = {
      name: profile.name, email: profile.email, phone: profile.phone,
      companyName: association?.name, companySize: association?.size,
      companyWebsite: association?.website, companyIndustry: association?.industry,
    };
    for (const attr of profile.attributes) values['attribute:' + attr.id] = attr.value;
    return { fields: allowed.map(field => ({ ...field, value: values[field.key] ?? null })), company: association,
      productCompanies: [...new Set([profile.store, ...(profile.metadata.companies || [])].filter(Boolean))] };
  }

  async function requireLead(workspace, contactId) {
    const profile = await contacts.profile(workspace, contactId);
    if (!profile) fail(404, 'Contact not found.');
    if (profile.metadata.role !== 'Lead') fail(409, 'Qualification can be edited while the contact is a lead.');
    return profile;
  }

  async function linkCompany(workspace, contactId, input) { return db.transaction(async () => {
    const current = await company.get(workspace, contactId);
    const value = (key, fallback) => Object.hasOwn(input, key) ? input[key] : fallback;
    const name = text(value('companyName', current?.name), 160, 'a company name');
    const nameKey = name?.normalize('NFKC').toLowerCase() ?? null;
    const existing = (nameKey ? (await byName.get(workspace, nameKey)) : null) || (current && !current.name ? current : null);
    const retained = existing || (current?.name === name ? current : null);
    const size = value('companySize', retained?.size) ?? null;
    if (size !== null && (!Number.isSafeInteger(size) || size < 0)) fail(400, 'Enter a valid company size.');
    const website = text(value('companyWebsite', retained?.website), 2048, 'a website');
    const url = website ? URL.parse(website) : null;
    if (website && (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)) fail(400, 'Enter an HTTP or HTTPS company website.');
    const industry = text(value('companyIndustry', retained?.industry), 160, 'a company industry');
    if (name === null && size === null && website === null && industry === null) {
      await detach.run(workspace, contactId);
      return;
    }
    const properties = [nameKey, name, size, url?.href ?? null, industry];
    const record = retained ? (await updateCompany.get(...properties, workspace, retained.id))
      : (await addCompany.get(workspace, randomUUID() + '-qualification-company', ...properties));
    await attach.run(workspace, contactId, record.id);
  }); }

  return {
    settings,
    async configure(workspace, fields) {
      const allowed = (await settings(workspace)).available.map(field => field.key);
      if (!Array.isArray(fields) || fields.length > 30 || new Set(fields).size !== fields.length ||
        fields.some(key => !allowed.includes(key))) fail(400, 'Choose up to 30 available qualification fields.');
      await update.run(workspace, JSON.stringify(fields));
      return settings(workspace);
    },
    company: async (workspace, contact) => (await company.get(workspace, contact)) || null,
    async read(workspace, contact) {
      return dataFor(workspace, await requireLead(workspace, contact));
    },
    async save(workspace, contact, input, contactDetails) {
      const profile = await requireLead(workspace, contact);
      const { enabled } = await settings(workspace);
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !enabled.includes(key)))
        fail(400, 'Use the enabled qualification fields.');
      const attributes = Object.fromEntries(Object.entries(input).filter(([key]) => key.startsWith('attribute:'))
        .map(([key, value]) => [key.slice('attribute:'.length), value]));
      const details = contactDetails(input, false);
      const saved = await contacts.saveProfile(workspace, profile.id, details, {}, attributes, async id => {
        await requireLead(workspace, id);
        if (companyKeys.some(key => Object.hasOwn(input, key))) await linkCompany(workspace, id, input);
      });
      if (!saved) fail(404, 'Contact not found.');
      return dataFor(workspace, saved);
    },
  };
}
