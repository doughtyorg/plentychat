import { matches, normalize } from './contact-search.mjs';
import { companyFilterFields } from './public/company-fields.js';

const fields = new Map(companyFilterFields.map(field => [field.id, field]));

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function describe(row, workspace, user) {
  return { id: row.id, name: row.name, revision: row.revision, filter: JSON.parse(row.filter),
    canEdit: workspace.role === 'owner' || row.authorId === user };
}

function member(company, node, now) {
  const evaluate = rule => matches(JSON.stringify(company[fields.get(rule.field).key] ?? null), rule.operator, rule.value, now);
  return node.match === 'all' ? node.rules.every(evaluate) : node.rules.some(evaluate);
}

function companyFilter(filter, allowEmpty = false) {
  const normalized = normalize(filter, { fields }, allowEmpty);
  if (normalized.rules.some(rule => rule.rules)) fail(400, 'Add company conditions directly to the segment.');
  return normalized;
}

/**
 * @param {ReturnType<typeof import('./companies.mjs').openCompanies>} companies
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openCompanySegments(db, transaction, companies) {
  const columns = 'id, name, filter, revision, author_id AS authorId';
  const list = db.prepare(`SELECT ${columns} FROM company_segments WHERE workspace_id = ? ORDER BY name, id`);
  const read = db.prepare(`SELECT ${columns} FROM company_segments WHERE workspace_id = ? AND id = ?`);
  const insert = db.prepare(`INSERT OR IGNORE INTO company_segments(workspace_id, author_id, name, filter)
    VALUES (?, ?, ?, ?) RETURNING ${columns}`);
  const update = db.prepare(`UPDATE OR IGNORE company_segments SET name = ?, filter = ?, revision = revision + 1
    WHERE workspace_id = ? AND id = ? RETURNING ${columns}`);
  const remove = db.prepare('DELETE FROM company_segments WHERE workspace_id = ? AND id = ?');

  async function get(workspace, id) {
    const row = await read.get(workspace.id, id);
    if (!row) fail(404, 'Company segment not found.');
    return row;
  }

  async function editable(workspace, user, id, revision) {
    const row = await get(workspace, id);
    if (!describe(row, workspace, user).canEdit) fail(403, 'Only the segment creator or a workspace owner can make changes.');
    if (row.revision !== revision) fail(412, 'This segment changed. Reopen it to edit the latest version.');
  }

  async function matcher(workspace, id, now) {
    if (id === null) return () => true;
    const row = await read.get(workspace, id);
    if (!row) fail(422, 'Choose a saved company segment from this workspace.');
    const filter = companyFilter(JSON.parse(row.filter));
    return company => member(company, filter, now);
  }

  return {
    matcher,
    list: async (workspace, user) => (await list.all(workspace.id)).map(row => describe(row, workspace, user)),
    async search(workspace, input) {
      const filter = input.segmentId === undefined ? companyFilter(input.filter, true)
        : companyFilter(JSON.parse((await get(workspace, input.segmentId)).filter));
      const now = Date.now();
      return (await companies.directory(workspace.id)).filter(company => member(company, filter, now));
    },
    async save(workspace, user, id, input) {
      return transaction(async () => {
        if (id !== undefined) await editable(workspace, user, id, input.revision);
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        if (!name || name.length > 70) fail(400, 'Enter a segment name of up to 70 characters.');
        const filter = JSON.stringify(companyFilter(input.filter));
        const row = id === undefined ? (await insert.get(workspace.id, user, name, filter)) : (await update.get(name, filter, workspace.id, id));
        if (!row) fail(409, 'A company segment with this name already exists.');
        return describe(row, workspace, user);
      });
    },
    async remove(workspace, user, id, revision) {
      return transaction(async () => {
        await editable(workspace, user, id, revision);
        await remove.run(workspace.id, id);
        return { deleted: id };
      });
    },
  };
}
