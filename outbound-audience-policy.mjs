import { everyInOrder } from './in-order.mjs';
const defaultPolicy = { field: 'region', values: [] };
const fields = { country: 'country', region: 'region' };
const canonical = value => value.normalize('NFKC').trim().toLowerCase();

/**
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openOutboundAudiencePolicy(db, transaction, accounts, audit) {
  const get = db.prepare('SELECT field, allowed_values AS valuesJson FROM workspace_outbound_audience_policies WHERE workspace_id = ?');
  const put = db.prepare(`INSERT INTO workspace_outbound_audience_policies(workspace_id, field, allowed_values) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET field = excluded.field, allowed_values = excluded.allowed_values`);

  async function read(workspace) {
    const row = await get.get(workspace);
    return row ? { field: row.field, values: JSON.parse(row.valuesJson) } : defaultPolicy;
  }

  async function save(workspace, actor, { field, values }) {
    if (!Object.hasOwn(fields, field) || !Array.isArray(values) || values.length > 40 ||
        values.some(value => typeof value !== 'string' || !value.trim() || value.length > 100))
      throw Object.assign(new Error('Choose a location field and up to 40 allowed values.'), { status: 400 });
    const unique = [...new Map(values.map(value => [canonical(value), value.trim()])).values()];
    return transaction(async () => {
      const previous = await read(workspace);
      if (previous.field !== field || JSON.stringify(previous.values) !== JSON.stringify(unique)) {
        await put.run(workspace, field, JSON.stringify(unique));
        await audit(workspace, actor, 'Changed member campaign audience rules', 'Workspace security',
          unique.length ? `Limited Members to ${unique.length} approved ${field} values` : 'Member location restriction turned off');
      }
      return { field, values: unique };
    });
  }

  async function guard(workspace, authors) {
    const { field, values } = await read(workspace);
    if (!values.length || (await everyInOrder(authors, async author => (await accounts.member(workspace, author))?.role === 'owner'))) return () => null;
    const allowed = new Set(values.map(canonical));
    return contact => typeof contact?.[field] === 'string' && allowed.has(canonical(contact[field]))
      ? null : `Outside the allowed member ${field} audience`;
  }

  return { read, save, guard };
}
