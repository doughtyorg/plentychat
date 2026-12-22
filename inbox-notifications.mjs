const defaults = { assigned: false, following: false, mentions: false, team: false, revisit: false, sound: false };
const priority = { mentions: 4, assigned: 3, following: 2, team: 1, revisit: 1 };
const batchSize = 250;
const revisitQuietPeriod = 30_000;

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openInboxNotifications(db, transaction) {
  const read = db.prepare('SELECT preferences FROM inbox_notification_preferences WHERE workspace_id = ? AND user_id = ?');
  const persist = db.prepare(`INSERT INTO inbox_notification_preferences (workspace_id, user_id, preferences) VALUES (?, ?, ?)
    ON CONFLICT (workspace_id, user_id) DO UPDATE SET preferences = excluded.preferences`);
  const latest = db.prepare('SELECT COALESCE(MAX(id), 0) AS cursor FROM inbox_notification_events WHERE workspace_id = ?');
  const ownedLead = db.prepare(`
    SELECT m.user_id AS recipient, (SELECT id FROM conversations WHERE workspace_id = p.workspace_id AND contact_id = p.id
      AND channel = 'chat' AND relay_channel IS NULL ORDER BY id DESC LIMIT 1) AS conversationId
    FROM contacts p JOIN active_memberships m ON m.workspace_id = p.workspace_id AND m.seat = 'full'
      AND m.user_id = CAST(json_extract(p.profile_data, '$.ownerId') AS INTEGER)
    WHERE p.workspace_id = ? AND p.id = ? AND p.archived_at IS NULL AND json_extract(p.profile_data, '$.role') = 'Lead'`);
  const recordVisit = db.prepare(`INSERT INTO lead_revisit_state(workspace_id, contact_id, visit_id, received_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, contact_id) DO UPDATE SET visit_id = excluded.visit_id, received_at = excluded.received_at
    WHERE lead_revisit_state.visit_id <> excluded.visit_id AND lead_revisit_state.received_at + ${revisitQuietPeriod} <= excluded.received_at`);
  const queueRevisit = db.prepare(`INSERT INTO inbox_notification_events(workspace_id, conversation_id, kind, assignee_id)
    VALUES (?, ?, 'revisit', ?)`);
  const candidates = db.prepare(`
    WITH pending AS (
      SELECT id, conversation_id, kind, message_id, assignee_id, team_id FROM inbox_notification_events
      WHERE workspace_id = $workspace AND id > $after ORDER BY id LIMIT ${batchSize}
    )
    SELECT e.id, e.conversation_id AS conversationId, e.kind AS activity,
      CASE
        WHEN e.kind = 'revisit' AND $revisit AND e.assignee_id = $user AND json_extract(p.profile_data, '$.ownerId') = $user
          AND p.archived_at IS NULL AND json_extract(p.profile_data, '$.role') = 'Lead' THEN 'revisit'
        WHEN e.kind = 'assigned' AND $assigned AND e.assignee_id = $user AND c.assignee_id = $user THEN 'assigned'
        WHEN e.kind = 'team' AND $team AND member.user_id IS NOT NULL AND e.team_id = c.team_id THEN 'team'
        WHEN e.kind = 'message' AND m.author_id IS NOT $user THEN
          CASE
            WHEN $mentions AND mention.seen = 0 THEN 'mentions'
            WHEN m.id > COALESCE(r.through_id, 0) THEN
              CASE
                WHEN $assigned AND c.assignee_id = $user THEN 'assigned'
                WHEN $following AND follower.followed_after < m.id THEN 'following'
                WHEN $team AND member.user_id IS NOT NULL AND m.sender = 'customer' THEN 'team'
              END
          END
      END AS category
    FROM pending e JOIN conversations c ON c.id = e.conversation_id AND c.workspace_id = $workspace
    JOIN contacts p ON p.id = c.contact_id AND p.workspace_id = c.workspace_id
    LEFT JOIN messages m ON m.id = e.message_id
    LEFT JOIN mentions mention ON mention.message_id = m.id AND mention.user_id = $user
    LEFT JOIN conversation_reads r ON r.conversation_id = c.id AND r.user_id = $user
    LEFT JOIN conversation_followers follower ON follower.conversation_id = c.id AND follower.user_id = $user
      AND follower.workspace_id = $workspace
    LEFT JOIN inbox_team_members member ON member.team_id = c.team_id AND member.user_id = $user
      AND member.workspace_id = $workspace
    ORDER BY e.id`);

  async function preferences(workspace, user) {
    return { ...defaults, ...JSON.parse((await read.get(workspace, user))?.preferences ?? '{}') };
  }

  async function snapshot(workspace, user) {
    return { preferences: await preferences(workspace, user), cursor: (await latest.get(workspace)).cursor };
  }

  async function save(workspace, user, changes) {
    const entries = Object.entries(changes ?? {});
    if (!entries.length || entries.some(([key, value]) => !Object.hasOwn(defaults, key) || typeof value !== 'boolean'))
      throw Object.assign(new Error('Choose valid desktop notification preferences.'), { status: 400 });
    return transaction(async () => {
      await persist.run(workspace, user, JSON.stringify({ ...await preferences(workspace, user), ...changes }));
      return snapshot(workspace, user);
    });
  }

  async function pending(workspace, user, after) {
    const prefs = await preferences(workspace, user);
    const { assigned, following, mentions, team, revisit } = prefs;
    const events = await candidates.all({ workspace, user, after,
      assigned: Number(assigned), following: Number(following), mentions: Number(mentions), team: Number(team), revisit: Number(revisit) });
    const filtered = new Map();
    for (const event of events) {
      if (!event.category) continue;
      const key = event.category === 'revisit' ? 'revisit:' + event.conversationId : event.conversationId;
      const previous = filtered.get(key);
      if (previous && priority[previous.category] > priority[event.category]) continue;
      filtered.set(key, event);
    }
    return {
      preferences: prefs,
      cursor: events.at(-1)?.id ?? Math.min(after, (await latest.get(workspace)).cursor),
      more: events.length === batchSize,
      events: [...filtered.values()],
    };
  }

  async function leadRevisit(workspace, contact, visit, now) {
    return transaction(async () => {
      const record = await ownedLead.get(workspace, contact);
      if (!record?.conversationId || !(await preferences(workspace, record.recipient)).revisit) return null;
      if (!(await recordVisit.run(workspace, contact, visit, now)).changes) return null;
      await queueRevisit.run(workspace, record.conversationId, record.recipient);
      return record.recipient;
    });
  }

  return { snapshot, save, pending, leadRevisit };
}
