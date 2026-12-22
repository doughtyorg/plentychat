import { workspaceSlug } from './accounts.mjs';
import { passesForService } from './mail-allowance.mjs';

// A workspace's name, and the email names it sends from on the forwarding domain (acme@bettercom-mail.com).
// Renaming a workspace gives it a new email name; its earlier ones keep receiving mail, so replies to old emails still arrive.

// Role and system addresses no workspace may use.
const reserved = new Set(['abuse', 'admin', 'administrator', 'hostmaster', 'inbox', 'mailer-daemon', 'no-reply', 'noreply',
  'postmaster', 'root', 'security', 'webmaster']);
// Addresses on the shared domain that would read as the service writing about its customers' accounts. A workspace with
// such a name sends from "workspace-<id>"; the first workspace is the service's own and may use them.
const official = new Set(['account', 'accounts', 'billing', 'help', 'invoice', 'invoices', 'legal', 'notifications', 'payment',
  'payments', 'privacy', 'support', 'team', 'verify']);
export const maxWorkspaceName = 70;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function migrateWorkspaceNames(db, now = Date.now()) {
  // Workspaces made at sign-up are called "<person>’s workspace" until the owner gives the company name.
  // The email names table has no workspace_id column on purpose: deleting a workspace removes every table row with one,
  // and these names must stay taken so another workspace can never receive replies meant for the deleted one.
  db.exec(`
    ALTER TABLE workspaces ADD COLUMN named INTEGER NOT NULL DEFAULT 1 CHECK(named IN (0, 1));
    UPDATE workspaces SET named = 0 WHERE name LIKE '%’s workspace';
    CREATE TABLE workspace_email_names (
      name TEXT PRIMARY KEY,
      workspace INTEGER NOT NULL,
      current INTEGER NOT NULL DEFAULT 0 CHECK(current IN (0, 1)),
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX workspace_email_names_current ON workspace_email_names(workspace) WHERE current = 1;
  `);
  // Keep the addresses live workspaces already send from: their URL name, or "<name>.<id>" for a reserved one.
  const insert = db.prepare('INSERT INTO workspace_email_names(name, workspace, current, created_at) VALUES (?, ?, 1, ?)');
  for (const { id, slug } of db.prepare("SELECT id, slug FROM workspaces WHERE environment = 'live' ORDER BY id").all())
    insert.run(reserved.has(slug) ? slug + '.' + id : slug, id, now);
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openWorkspaceNames(db, transaction, audit) {
  const workspace = db.prepare('SELECT id, name, environment, named FROM workspaces WHERE id = ?');
  const current = db.prepare('SELECT name FROM workspace_email_names WHERE workspace = ? AND current = 1');
  const holder = db.prepare('SELECT workspace FROM workspace_email_names WHERE name = ?');
  const earlier = db.prepare('SELECT name FROM workspace_email_names WHERE workspace = ? AND current = 0 ORDER BY created_at DESC, name');
  const retire = db.prepare('UPDATE workspace_email_names SET current = 0 WHERE workspace = ? AND current = 1');
  const reuse = db.prepare('UPDATE workspace_email_names SET current = 1 WHERE name = ? AND workspace = ?');
  const add = db.prepare('INSERT INTO workspace_email_names(name, workspace, current, created_at) VALUES (?, ?, 1, ?)');
  const saveName = db.prepare('UPDATE workspaces SET name = ?, named = 1 WHERE id = ?');
  const renameCenter = db.prepare('UPDATE kb_centers SET name = ? WHERE workspace_id = ? AND name = ?');

  // The workspace's own email name for a company name: "acme", or "acme-2" when another workspace has "acme".
  async function available(id, name) {
    const slug = workspaceSlug(name);
    // An address the workspace already has stays its own.
    const base = id !== 1 && (slug.split('-').every(word => official.has(word) || /^\d+$/.test(word)) && /[a-z]/.test(slug) || passesForService(slug)) && (await holder.get(slug))?.workspace !== id
      ? 'workspace-' + id : slug;
    for (let suffix = reserved.has(base) ? 2 : 1; ; suffix++) {
      const candidate = suffix === 1 ? base : base + '-' + suffix;
      const owner = (await holder.get(candidate))?.workspace;
      if (owner === undefined || owner === id) return candidate;
    }
  }

  async function assign(id, name) { return transaction(async () => {
    const next = await available(id, name);
    if ((await current.get(id))?.name === next) return;
    await retire.run(id);
    if ((await holder.get(next))) await reuse.run(next, id);
    else await add.run(next, id, Date.now());
  }); }

  // The current email name of a live workspace, created the first time it's needed.
  // Reads without a transaction when already assigned so pure-read routes never take the Postgres write lock.
  async function emailName(id) {
    const record = await workspace.get(id);
    if (record?.environment !== 'live') return null;
    const existing = (await current.get(id))?.name;
    if (existing) return existing;
    return transaction(async () => {
      const fresh = await workspace.get(id);
      if (fresh?.environment !== 'live') return null;
      const found = (await current.get(id))?.name;
      if (found) return found;
      await add.run(await available(id, fresh.name), id, Date.now());
      return (await current.get(id)).name;
    });
  }

  return {
    emailName,
    earlierEmailNames: async id => (await workspace.get(id))?.environment === 'live' ? (await earlier.all(id)).map(row => row.name) : [],
    // Which live workspace owns an email name, current or earlier.
    async workspaceFor(name) {
      const owner = (await holder.get(name))?.workspace;
      return owner !== undefined && (await workspace.get(owner))?.environment === 'live' ? owner : null;
    },
    named: async id => Boolean((await workspace.get(id))?.named),
    async rename(id, actor, input) {
      const name = typeof input === 'string' ? input.trim() : '';
      if (!name || name.length > maxWorkspaceName || /[\x00-\x1f\x7f]/.test(name))
        fail(400, `Enter a name of up to ${maxWorkspaceName} characters.`);
      return transaction(async () => {
        const record = await workspace.get(id);
        if (!record) fail(404, 'Workspace not found.');
        await saveName.run(name, id);
        await renameCenter.run(name + ' Help Center', id, record.name + ' Help Center');
        if (record.environment === 'live') await assign(id, name);
        if (name !== record.name) await audit(id, actor, 'Renamed workspace', name, 'Previously ' + record.name);
      });
    },
  };
}
