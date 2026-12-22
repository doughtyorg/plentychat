import { matchesWebsite, readWebsiteSignal, validateWebsiteTrigger } from './workflow-website.mjs';

const defaults = { visitors: true, users: true, match: 'all', conditions: [] };
const profileFields = {
  role: 'Contact type', country: 'Country', countryCode: 'Country code',
  browserLanguage: 'Browser language', languageOverride: 'Language override', emailDomain: 'Email domain',
};

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

export function migrateLauncherVisibility(db) {
  db.exec(`ALTER TABLE workspaces ADD COLUMN launcher_visibility TEXT CHECK (launcher_visibility IS NULL OR json_valid(launcher_visibility))`);
}

/**
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>} contacts
 * @param {import('./db.mjs').Database} db
 */
export function openLauncherVisibility(db, contacts) {
  const read = db.prepare('SELECT launcher_visibility AS config FROM workspaces WHERE id = ?');
  const write = db.prepare('UPDATE workspaces SET launcher_visibility = ? WHERE id = ?');

  const config = async workspace => JSON.parse((await read.get(workspace))?.config ?? 'null') ?? defaults;
  const fields = async workspace => [
    { key: 'page', label: 'Page URL' },
    ...Object.entries(profileFields).map(([key, label]) => ({ key, label })),
    ...(await contacts.definitions(workspace)).filter(field => !field.archived).map(field => ({
      key: 'custom:' + field.id, label: field.label, type: field.type, options: field.options,
    })),
  ];

  async function settings(workspace) {
    return { ...await config(workspace), fields: await fields(workspace) };
  }

  function target(value) {
    if (value.startsWith('/') && !value.startsWith('//')) return 'https://bettercom.invalid' + value;
    return value;
  }

  async function save(workspace, input) {
    const { visitors, users, match, conditions } = input || {};
    if (typeof visitors !== 'boolean' || typeof users !== 'boolean' || !['all', 'any'].includes(match) ||
        !Array.isArray(conditions) || conditions.length > 12) fail('Set audience options and up to 12 display conditions.');
    const allowed = new Map((await fields(workspace)).map(field => [field.key, field]));
    const checked = conditions.map(condition => {
      const { field, operator, value: raw } = condition || {};
      const definition = allowed.get(field);
      if (!definition || typeof raw !== 'string' || !raw.trim() || raw.length > 1000) fail('Choose a field and enter its comparison value.');
      const value = raw.trim();
      if (field === 'page') {
        if (!['exact', 'prefix'].includes(operator)) fail('Choose an exact URL or path prefix.');
        validateWebsiteTrigger({ event: 'page', channels: ['chat'], url: target(value), match: operator });
      }
      if (field !== 'page' && operator !== 'exact') fail('Choose an exact match for a contact field.');
      if (definition.type === 'boolean' && !['true', 'false'].includes(value)) fail('Enter true or false for a yes or no field.');
      if (definition.type === 'number' && !Number.isFinite(Number(value))) fail('Enter a number for this field.');
      if (definition.type === 'select' && !definition.options.includes(value)) fail('Choose an option defined for this field.');
      return { field, operator, value: definition.type === 'number' ? String(Number(value)) : value };
    });
    const next = { visitors, users, match, conditions: checked };
    await write.run(JSON.stringify(next), workspace);
    return { ...next, fields: [...allowed.values()] };
  }

  async function visible(workspace, source, path, session) {
    const signal = readWebsiteSignal(source, { event: 'page', path });
    const { visitors, users, match, conditions } = await config(workspace);
    if (!(session?.signedIn ? users : visitors)) return false;
    if (!conditions.length) return true;
    const profile = session?.contactId && conditions.some(condition => condition.field !== 'page') ?
      (await contacts.profile(workspace, session.contactId)) : null;
    const compare = ({ field, value, operator }) => {
      if (field === 'page') return matchesWebsite({
        event: 'page', url: value.startsWith('/') ? source + value : value, match: operator,
      }, signal);
      if (field === 'role' && !profile) return value.toLowerCase() === 'visitor';
      const actual = field.startsWith('custom:') ?
        profile?.attributes.find(item => 'custom:' + item.id === field)?.value : profile?.observed[field] ?? profile?.metadata[field];
      return actual != null && String(actual).toLowerCase() === value.toLowerCase();
    };
    return match === 'all' ? conditions.every(compare) : conditions.some(compare);
  }

  return { settings, save, visible };
}
