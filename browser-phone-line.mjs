import { mapInOrder } from './in-order.mjs';
const kinds = new Set(['team', 'callback', 'chat']);
const defaults = { enabled: false, name: 'Support line', greeting: 'Choose how you would like to reach support.', options: [] };

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

function label(value, limit, hint) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) reject(400, hint);
  return value.trim();
}

/**
 * @param {ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>} inboxTeams
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 */
export function openBrowserPhoneLine(db, inboxTeams, accounts) {
  const config = db.prepare('SELECT enabled, name, greeting, options FROM browser_phone_line_settings WHERE workspace_id = ?');
  const write = db.prepare(`INSERT INTO browser_phone_line_settings(workspace_id, enabled, name, greeting, options) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET enabled = excluded.enabled, name = excluded.name,
      greeting = excluded.greeting, options = excluded.options`);
  const store = db.prepare(`INSERT INTO browser_phone_line_intakes
    (conversation_id, workspace_id, team_id, line, choice, option_key, kind, created_at, callback_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const find = db.prepare(`SELECT conversation_id AS thread, team_id AS team, line, choice, option_key AS optionKey,
    kind, callback_state AS callbackState FROM browser_phone_line_intakes WHERE workspace_id = ? AND conversation_id = ?`);
  const callbacks = db.prepare(`SELECT i.conversation_id AS thread, i.line, i.choice, i.callback_state AS state, p.name AS customer
    FROM browser_phone_line_intakes i
    JOIN conversations c ON c.workspace_id = i.workspace_id AND c.id = i.conversation_id AND c.status <> 'resolved'
    JOIN contacts p ON p.id = c.contact_id
    WHERE i.workspace_id = ? AND i.callback_state IN ('pending', 'missed')
      AND (? OR EXISTS (SELECT 1 FROM inbox_team_members m WHERE m.workspace_id = i.workspace_id
        AND m.team_id = i.team_id AND m.user_id = ?))
    ORDER BY i.created_at LIMIT 80`);
  const attempt = db.prepare(`UPDATE browser_phone_line_intakes SET callback_state = 'attempting'
    WHERE workspace_id = ? AND conversation_id = ? AND kind = 'callback' AND callback_state IN ('pending', 'missed')`);
  const finish = db.prepare(`UPDATE browser_phone_line_intakes SET callback_state = ?
    WHERE workspace_id = ? AND conversation_id = ? AND callback_state = 'attempting'`);
  const recover = db.prepare(`UPDATE browser_phone_line_intakes SET callback_state = 'missed' WHERE callback_state = 'attempting'`);

  async function read(workspace) {
    const row = await config.get(workspace);
    return row ? { ...row, enabled: Boolean(row.enabled), options: JSON.parse(row.options) } : defaults;
  }

  async function save(workspace, data) {
    const name = label(data.name, 70, 'Enter a line name of up to 70 characters.');
    const greeting = label(data.greeting, 300, 'Enter a greeting of up to 300 characters.');
    if (typeof data.enabled !== 'boolean' || !Array.isArray(data.options) || data.options.length > 9 ||
        (data.enabled && !data.options.length)) reject(400, 'Choose one to nine menu options for an enabled line.');
    const used = new Set();
    const options = (await mapInOrder(data.options, async option => {
      if (!option || !Number.isSafeInteger(option.key) || option.key < 1 || option.key > 9 || used.has(option.key) ||
          !kinds.has(option.kind) || !Number.isSafeInteger(option.team) || !(await inboxTeams.name(workspace, option.team)))
        reject(400, 'Give each menu option a unique key, a valid action, and a team in this workspace.');
      used.add(option.key);
      return { key: option.key, title: label(option.title, 80, 'Enter a menu label of up to 80 characters.'),
        kind: option.kind, team: option.team };
    })).sort((left, right) => left.key - right.key);
    await write.run(workspace, Number(data.enabled), name, greeting, JSON.stringify(options));
    return read(workspace);
  }

  async function enabled(workspace) {
    const current = await read(workspace);
    if (!current.enabled) reject(404, 'This browser support line is unavailable.');
    return current;
  }

  return {
    read, save,
    async menu(workspace) {
      const { name, greeting, options } = await enabled(workspace);
      return { name, greeting, options: options.map(({ key, title, kind }) => ({ key, title, kind })) };
    },
    async route(workspace, optionKey) {
      const current = await enabled(workspace);
      const choice = current.options.find(option => option.key === optionKey);
      if (!choice || !(await inboxTeams.name(workspace, choice.team))) reject(400, 'Choose an available menu option.');
      return { ...choice, line: current.name };
    },
    async capture(workspace, thread, route, time) {
      const { key, title, team, line, kind } = route;
      await store.run(thread, workspace, team, line, title, key, kind, time, kind === 'callback' ? 'pending' : null);
    },
    async context(workspace, thread) { return find.get(workspace, thread); },
    async callbacks(workspace, user) {
      return callbacks.all(workspace, Number((await accounts.member(workspace, user))?.role === 'owner'), user);
    },
    async attempt(workspace, thread) { await attempt.run(workspace, thread); },
    async finish(room, outcome) {
      if (room.direction !== 'outgoing') return;
      await finish.run(outcome === 'answered' ? 'answered' : 'missed', room.workspace, room.thread);
    },
    async recover() { await recover.run(); },
  };
}
