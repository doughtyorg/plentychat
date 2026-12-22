import { tokenHash, tokenPattern } from './accounts.mjs';

const valid = token => typeof token === 'string' && tokenPattern.test(token);
const sessionLength = 20 * 60 * 1_000;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openWidgetHelpPolicy(db) {
  const read = db.prepare(`SELECT require_visitor_search AS requireVisitorSearch,
    EXISTS(SELECT 1 FROM kb_centers WHERE workspace_id = workspaces.id AND enabled = 1) AS hasHelp
    FROM workspaces WHERE id = ?`);
  const update = db.prepare('UPDATE workspaces SET require_visitor_search = ? WHERE id = ?');
  const grant = db.prepare(`INSERT INTO messenger_help_searches (workspace_id, visitor_key, expires_at) VALUES (?, ?, ?)
    ON CONFLICT (workspace_id, visitor_key) DO UPDATE SET expires_at = excluded.expires_at`);
  const consume = db.prepare('DELETE FROM messenger_help_searches WHERE workspace_id = ? AND visitor_key = ? AND expires_at > ?');
  const removeExpired = db.prepare('DELETE FROM messenger_help_searches WHERE expires_at <= ?');

  async function settings(workspace) {
    const row = await read.get(workspace);
    return { requireVisitorSearch: Boolean(row?.requireVisitorSearch), hasHelp: Boolean(row?.hasHelp) };
  }

  async function enforced(workspace) {
    const config = await settings(workspace);
    return config.requireVisitorSearch && config.hasHelp;
  }

  return {
    settings, enforced,
    async configure(workspace, requireSearch) {
      if (typeof requireSearch !== 'boolean') fail(400, 'Choose whether visitors must search first.');
      if (requireSearch && !(await settings(workspace)).hasHelp) fail(409, 'Enable a Help Center to require a search.');
      await update.run(Number(requireSearch), workspace);
      return settings(workspace);
    },
    async searched(workspace, visitorToken, now = Date.now()) { return db.transaction(async () => {
      if (!valid(visitorToken) || !(await enforced(workspace))) return false;
      await removeExpired.run(now);
      await grant.run(workspace, tokenHash(visitorToken), now + sessionLength);
      return true;
    }); },
    async allowGuestStart(workspace, visitorToken, now = Date.now()) {
      if ((await enforced(workspace)) && (!valid(visitorToken) || !(await consume.run(workspace, tokenHash(visitorToken), now)).changes))
        fail(428, 'Search help articles before starting a chat.');
    },
  };
}
