const cards = new Set(['live', 'daily', 'weekly']);
const outcomes = ['answered', 'missed', 'abandoned', 'declined', 'canceled', 'interrupted'];

function reject(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ accounts: ReturnType<typeof import('./accounts.mjs').openAccounts>, inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, onStart: (...args: any[]) => Promise<any>, onWorkflow: (...args: any[]) => Promise<any>, onGuest: (...args: any[]) => Promise<any> }} options2
 */
export function openMessengerCallOperations(db, transaction, { accounts, inboxTeams, onWorkflow, onGuest, onStart }) {
  const insert = db.prepare(`INSERT INTO messenger_call_sessions
    (id, workspace_id, conversation_id, team_id, teammate_id, mode, direction, phase, started_at)
    VALUES ($id, $workspace, $thread, $team, $teammate, $mode, $direction, $phase, $time)`);
  const update = db.prepare(`UPDATE messenger_call_sessions SET phase = ?, teammate_id = ?
    WHERE id = ? AND workspace_id = ? AND ended_at IS NULL`);
  const joined = db.prepare(`INSERT INTO messenger_call_participants(call_id, role, user_id, joined_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(call_id, role) DO NOTHING`);
  const ready = db.prepare(`UPDATE messenger_call_participants SET connected_at = COALESCE(connected_at, ?)
    WHERE call_id = ? AND role = ? AND left_at IS NULL`);
  const left = db.prepare(`UPDATE messenger_call_participants SET left_at = COALESCE(left_at, ?)
    WHERE call_id = ? AND (? IS NULL OR role = ?)`);
  const joinGuest = db.prepare(`INSERT INTO messenger_call_guest_participants(call_id, user_id, joined_at)
    SELECT id, ?, ? FROM messenger_call_sessions WHERE id = ? AND workspace_id = ? AND phase = 'live'
    ON CONFLICT(call_id) DO NOTHING`);
  const leaveGuest = db.prepare(`UPDATE messenger_call_guest_participants SET left_at = COALESCE(left_at, ?)
    WHERE call_id = ?`);
  const answered = db.prepare(`UPDATE messenger_call_sessions SET answered_at = ?, phase = 'live'
    WHERE workspace_id = ? AND id = ? AND answered_at IS NULL AND ended_at IS NULL`);
  const ended = db.prepare(`UPDATE messenger_call_sessions SET ended_at = ?, outcome = ?, phase = 'ended'
    WHERE workspace_id = ? AND id = ? AND ended_at IS NULL`);
  const interrupted = db.prepare(`SELECT id, workspace_id AS workspace, conversation_id AS thread, direction, answered_at AS answeredAt
    FROM messenger_call_sessions WHERE ended_at IS NULL`);
  const live = db.prepare(`SELECT c.id, c.conversation_id AS conversationId, c.phase, c.direction, c.mode, c.team_id AS teamId,
      t.name AS team, c.teammate_id AS teammateId, u.name AS teammate, p.name AS customer, c.started_at AS startedAt
    FROM messenger_call_sessions c JOIN conversations th ON th.id = c.conversation_id AND th.workspace_id = c.workspace_id
    JOIN contacts p ON p.id = th.contact_id
    LEFT JOIN inbox_teams t ON t.id = c.team_id AND t.workspace_id = c.workspace_id
    LEFT JOIN users u ON u.id = c.teammate_id
    WHERE c.workspace_id = ? AND c.ended_at IS NULL AND (? IS NULL OR c.team_id = ?)
    ORDER BY c.started_at, c.id LIMIT 500`);
  const counts = db.prepare(`SELECT c.teammate_id AS id, u.name, c.outcome, COUNT(*) AS count
    FROM messenger_call_sessions c LEFT JOIN users u ON u.id = c.teammate_id
    WHERE c.workspace_id = ? AND c.ended_at >= ? AND (? IS NULL OR c.team_id = ?)
    GROUP BY c.teammate_id, c.outcome, u.id ORDER BY u.name COLLATE NOCASE, c.teammate_id`);
  const list = db.prepare(`SELECT id, name, team_id AS teamId, cards FROM messenger_call_dashboards
    WHERE workspace_id = ? AND user_id = ? ORDER BY name COLLATE NOCASE`);
  const save = db.prepare(`INSERT INTO messenger_call_dashboards(workspace_id, user_id, name, name_key, team_id, cards)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id, user_id, name_key)
    DO UPDATE SET name = excluded.name, team_id = excluded.team_id, cards = excluded.cards
    RETURNING id, name, team_id AS teamId, cards`);
  const readTab = row => ({ ...row, cards: JSON.parse(row.cards) });

  async function finish(room, outcome, time) {
    return transaction(async () => {
      if (!(await ended.run(time, outcome, room.workspace, room.id)).changes) return false;
      await left.run(time, room.id, null, null);
      await leaveGuest.run(time, room.id);
      await onWorkflow(room.workspace, room.thread, 'call_ended', room.direction, outcome, time);
      return true;
    });
  }

  async function totals(workspace, team, cutoff) {
    const empty = () => Object.fromEntries(outcomes.map(key => [key, 0]));
    const aggregate = empty();
    const agents = new Map();
    for (const record of (await counts.all(workspace, cutoff, team, team))) {
      if (!agents.has(record.id)) agents.set(record.id, { id: record.id, name: record.name ?? 'Unassigned', ...empty() });
      agents.get(record.id)[record.outcome] = record.count;
      aggregate[record.outcome] += record.count;
    }
    return { totals: aggregate, agents: [...agents.values()] };
  }

  return {
    async joinGuest(room, guest, time) {
      await transaction(async () => {
        if ((await joinGuest.run(guest, time, room.id, room.workspace)).changes)
          await onGuest(room.workspace, room.thread, room.teammate, guest, room.mode, time);
      });
    },
    async leaveGuest(room, time) { await leaveGuest.run(time, room.id); },
    async add(room, time) {
      await transaction(async () => {
        const { id, workspace, thread, team, teammate, mode, direction, phase } = room;
        await insert.run({ id, workspace, thread, team, teammate, mode, direction, phase, time });
        const guest = phase === 'waiting';
        await joined.run(id, guest ? 'customer' : 'agent', guest ? null : teammate, time);
        await onStart?.(room);
      });
    },
    async phase(room, role, time) {
      await transaction(async () => {
        await update.run(room.phase, room.teammate, room.id, room.workspace);
        if (role) await joined.run(room.id, role, role === 'agent' ? room.teammate : null, time);
      });
    },
    async ready(room, role, allReady, time) {
      await transaction(async () => {
        await ready.run(time, room.id, role);
        if (allReady && (await answered.run(time, room.workspace, room.id)).changes)
          await onWorkflow(room.workspace, room.thread, 'call_connected', room.direction, 'answered', time);
      });
    },
    async left(room, role, time) {
      await transaction(async () => {
        await left.run(time, room.id, role, role);
        await update.run(room.phase, room.teammate, room.id, room.workspace);
      });
    },
    finish,
    async recover(time) {
      for (const row of (await interrupted.all())) await finish(row, row.answeredAt !== null ? 'answered' : 'interrupted', time);
    },
    async pin(room, teammate) {
      if (!Number.isSafeInteger(teammate) || !(await accounts.assignable(room.workspace, teammate)) ||
        (room.team !== null && !(await inboxTeams.member(room.workspace, room.team, teammate))))
        reject(400, 'Choose a full teammate in the caller’s team.');
      await update.run('waiting', teammate, room.id, room.workspace);
    },
    async data(workspace, user, team, time = Date.now()) {
      if (team !== null && !(await inboxTeams.name(workspace, team))) reject(404, 'Team not found.');
      return { teams: await inboxTeams.list(workspace), teammates: (await accounts.members(workspace)).filter(member => member.seat === 'full'), queue: await live.all(workspace, team, team),
        daily: await totals(workspace, team, time - 24 * 60 * 60_000),
        weekly: await totals(workspace, team, time - 7 * 24 * 60 * 60_000),
        tabs: (await list.all(workspace, user)).map(readTab) };
    },
    async save(workspace, user, input) {
      const name = typeof input.name === 'string' && input.name.trim();
      if (!name || name.length > 60) reject(400, 'Enter a tab name of up to 60 characters.');
      const selected = input.cards;
      if (!Array.isArray(selected) || selected.length < 1 || selected.length > cards.size ||
        selected.some(card => !cards.has(card)) || new Set(selected).size !== selected.length) reject(400, 'Choose the cards for this tab.');
      const team = input.teamId ?? null;
      if (team !== null && !(await inboxTeams.name(workspace, team))) reject(404, 'Team not found.');
      return readTab(await save.get(workspace, user, name, name.normalize('NFKC').toLowerCase(), team, JSON.stringify(selected)));
    },
  };
}
