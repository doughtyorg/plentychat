// The drafts of suggested replies (reply-suggestions.mjs), one per conversation: which conversations wait for one,
// who is writing it, and what came out. Every process reads and writes them here, so a draft the jobs process wrote
// when the customer's message arrived is ready for whichever web process a teammate's browser asks.

// Later messages from the same customer put the draft off a little, so a question sent in three parts gets one draft.
const settleMs = 4_000;
// A draft answers with what was true when it was written, so an old one is written again.
const keptForMs = 24 * 60 * 60_000;
// A little longer than a draft may take. A process that stopped halfway loses its turn after this.
const leaseMs = 60_000;
const retryMs = 30_000;
const attempts = 3;

export function migrateReplySuggestions(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reply_suggestions (
      workspace_id INTEGER NOT NULL,
      conversation_id INTEGER NOT NULL,
      draft_key TEXT,
      body TEXT,
      written_at INTEGER,
      writing_until INTEGER,
      due_at INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, conversation_id),
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS reply_suggestions_due ON reply_suggestions(due_at) WHERE due_at IS NOT NULL;
  `);
}

/** @param {import('./db.mjs').Database} db */
export function openReplySuggestionStore(db) {
  // Only where an AI agent is switched on: the rest of its conditions (the plan, a key) are checked when it is due.
  const queue = db.prepare(`INSERT INTO reply_suggestions(conversation_id, workspace_id, due_at, updated_at)
    SELECT c.id, c.workspace_id, ?, ? FROM conversations c WHERE c.workspace_id = ? AND c.id = ?
      AND EXISTS (SELECT 1 FROM ai_agents a WHERE a.workspace_id = c.workspace_id AND a.status = 'live')
    ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET due_at = excluded.due_at, attempts = 0, updated_at = excluded.updated_at`);
  // A few for each workspace, so a long queue in one hides no other's.
  const due = db.prepare(`SELECT conversation, workspace, due FROM (
      SELECT conversation_id AS conversation, workspace_id AS workspace, due_at AS due,
        ROW_NUMBER() OVER (PARTITION BY workspace_id ORDER BY due_at, conversation_id) AS place
      FROM reply_suggestions WHERE due_at <= ? AND attempts < ${attempts}) waiting
    WHERE place <= 10 ORDER BY due, conversation LIMIT 100`);
  const settle = db.prepare('UPDATE reply_suggestions SET due_at = NULL WHERE workspace_id = ? AND conversation_id = ? AND due_at = ?');
  const postpone = db.prepare(`UPDATE reply_suggestions SET due_at = ?, attempts = attempts + ?
    WHERE workspace_id = ? AND conversation_id = ? AND due_at = ?`);
  const read = db.prepare(`SELECT draft_key AS key, body, written_at AS writtenAt, writing_until AS writingUntil FROM reply_suggestions
    WHERE workspace_id = ? AND conversation_id = ?`);
  // Until the draft is saved it stays due at the end of its turn, so one that was cut off is written after all. A
  // message that arrived meanwhile has a later time of its own, which stays.
  const claim = db.prepare(`INSERT INTO reply_suggestions AS s
      (conversation_id, workspace_id, draft_key, writing_until, due_at, attempts, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET draft_key = excluded.draft_key, body = NULL, written_at = NULL,
      writing_until = excluded.writing_until, updated_at = excluded.updated_at,
      due_at = CASE WHEN s.due_at > excluded.updated_at THEN s.due_at ELSE excluded.due_at END,
      attempts = CASE WHEN s.draft_key = excluded.draft_key THEN s.attempts + 1 ELSE 1 END
    WHERE s.draft_key IS NULL OR s.draft_key <> excluded.draft_key
      OR ((s.written_at IS NULL OR s.written_at <= ?) AND (s.writing_until IS NULL OR s.writing_until <= excluded.updated_at))`);
  const save = db.prepare(`UPDATE reply_suggestions SET body = ?, written_at = ?, updated_at = ?, writing_until = NULL,
      due_at = CASE WHEN due_at = writing_until THEN NULL ELSE due_at END
    WHERE workspace_id = ? AND conversation_id = ? AND draft_key = ?`);
  const release = db.prepare(`UPDATE reply_suggestions SET writing_until = ?, attempts = attempts - ?,
      due_at = CASE WHEN due_at = writing_until THEN ? ELSE due_at END
    WHERE workspace_id = ? AND conversation_id = ? AND draft_key = ? AND writing_until = ?`);
  const purge = db.prepare('DELETE FROM reply_suggestions WHERE updated_at < ?');

  return {
    /** The customer wrote, or the AI agent handed them to the team: a draft is due once they pause. */
    queue: (workspace, conversation, now = Date.now()) => queue.run(now + settleMs, now, workspace, conversation),
    /** @returns {Promise<{ conversation: number, workspace: number, due: number }[]>} */
    due: (now = Date.now()) => due.all(now),
    /** Done with a due conversation, unless the customer wrote again since. */
    settle: (workspace, conversation, dueAt) => settle.run(workspace, conversation, dueAt),
    /** It couldn't even start: later, a few times. */
    postpone: (workspace, conversation, dueAt, now = Date.now()) => postpone.run(now + retryMs, 1, workspace, conversation, dueAt),
    /** Another process is writing it: look again when its turn ends, in case it stopped halfway. */
    waitFor: (workspace, conversation, dueAt, until) => postpone.run(until, 0, workspace, conversation, dueAt),
    /**
     * How far the conversation's draft is: `done` has its text (null: nothing to suggest), `writing` until when someone
     * may be writing it, `failed` that the last one to try gave up. `free` means anyone may claim it.
     * @returns {Promise<{ key: string | null, state: 'done' | 'writing' | 'failed' | 'free', body: string | null, until: number }>}
     */
    async read(workspace, conversation, now = Date.now()) {
      const row = await read.get(workspace, conversation);
      const state = !row?.key ? 'free' : row.writtenAt ? (row.writtenAt > now - keptForMs ? 'done' : 'free')
        : row.writingUntil === null ? 'failed' : row.writingUntil > now ? 'writing' : 'free';
      return { key: row?.key ?? null, state, body: row?.body ?? null, until: row?.writingUntil ?? 0 };
    },
    /** @returns {Promise<number | null>} Until when this caller may write the draft; null while another writes it, or once it is written. */
    async claim(workspace, conversation, key, now = Date.now()) {
      const until = now + leaseMs;
      return (await claim.run(conversation, workspace, key, until, until, now, now - keptForMs)).changes ? until : null;
    },
    save: (workspace, conversation, key, text, now = Date.now()) => save.run(text, now, now, workspace, conversation, key),
    /** Gives the turn back. A failed draft is tried again later; one that was only interrupted, at once. */
    release: (workspace, conversation, key, until, { interrupted = false, now = Date.now() } = {}) =>
      release.run(interrupted ? now : null, interrupted ? 1 : 0, interrupted ? now : now + retryMs, workspace, conversation, key, until),
    purge: (now = Date.now()) => purge.run(now - keptForMs),
  };
}
