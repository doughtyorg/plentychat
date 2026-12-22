import { createHash } from 'node:crypto';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openConversationMerge(db, transaction) {
  const inhibited = `EXISTS (SELECT 1 FROM conversation_sla WHERE conversation_id = c.id)
    OR EXISTS (SELECT 1 FROM whatsapp_handoff_links h WHERE h.workspace_id=c.workspace_id AND h.source_id=c.id)
    OR EXISTS (SELECT 1 FROM company_portal_requests WHERE conversation_id = c.id)
    OR EXISTS (SELECT 1 FROM chat_email_participants WHERE workspace_id = c.workspace_id AND conversation_id = c.id)
    OR EXISTS (SELECT 1 FROM messenger_email_fallbacks f JOIN email_items e ON e.message_id = f.message_id
      WHERE f.workspace_id = c.workspace_id AND f.conversation_id = c.id)
    OR EXISTS (SELECT 1 FROM workflow_choices WHERE conversation_id = c.id)
    OR EXISTS (SELECT 1 FROM chat_reply_queue WHERE conversation_id = c.id AND state = 'pending')`;
  const fields = `c.id, c.contact_id AS contactId, COALESCE(c.relay_channel,c.channel) AS channel, c.subject, c.status, c.updated_at AS updatedAt,
    (${inhibited}) AS inhibited,
    (SELECT COUNT(*) FROM messages WHERE conversation_id = c.id) AS messages`;
  const find = db.prepare(`SELECT ${fields} FROM conversations c WHERE c.workspace_id = ? AND c.id = ?`);
  const options = db.prepare(`SELECT ${fields} FROM conversations c WHERE c.workspace_id = ? AND c.contact_id = ?
    AND c.channel = 'chat' AND c.relay_channel IS NULL AND c.id <> ? AND NOT (${inhibited}) ORDER BY c.updated_at DESC, c.id DESC LIMIT 100`);
  const alias = db.prepare('SELECT survivor_id AS id FROM conversation_merges WHERE workspace_id = ? AND previous_id = ?');
  const refreshAlias = db.prepare('UPDATE conversation_merges SET survivor_id = ? WHERE workspace_id = ? AND survivor_id = ?');
  const assignAlias = db.prepare(`INSERT INTO conversation_merges(workspace_id, previous_id, survivor_id, actor_id, occurred_at)
    VALUES (?, ?, ?, ?, ?)`);
  const copyReads = db.prepare(`UPDATE conversation_reads SET through_id = min(through_id, coalesce((
    SELECT from_other.through_id FROM conversation_reads from_other WHERE from_other.conversation_id = ?
    AND from_other.user_id = conversation_reads.user_id), 0)) WHERE conversation_id = ?`);
  const deleteReads = db.prepare('DELETE FROM conversation_reads WHERE conversation_id = ?');
  const updateTime = db.prepare('UPDATE conversations SET updated_at = ? WHERE workspace_id = ? AND id = ?');
  const eraseSource = db.prepare('DELETE FROM conversations WHERE workspace_id = ? AND id = ?');
  const moveSideLinks = db.prepare('UPDATE email_side_conversations SET parent_id = ? WHERE workspace_id = ? AND parent_id = ?');
  const removeUnusedMailbox = db.prepare('DELETE FROM email_threads WHERE workspace_id = ? AND conversation_id = ?');
  const moveScoped = ['message_tags', 'chat_attachments', 'historical_cases', 'conversation_tags', 'conversation_followers', 'conversation_field_values', 'kb_search_conversations',
    'workflow_ratings', 'ticket_forms', 'tickets', 'inbox_notification_events', 'inbox_routing_decisions', 'chat_reply_queue',
    'conversation_ownership_events', 'crm_linked_cases'].map(table => db.prepare(
    `UPDATE OR IGNORE ${table} SET conversation_id = ? WHERE workspace_id = ? AND conversation_id = ?`));
  const moveThreadRows = ['messages', 'conversation_status_history', 'conversation_team_history', 'conversation_assignment_history',
    'conversation_ratings', 'workflow_runs'].map(table => db.prepare(
    `UPDATE OR IGNORE ${table} SET conversation_id = ? WHERE conversation_id = ?`));

  async function requireThread(workspace, id) {
    const found = await find.get(workspace, id);
    if (!found) fail(404, 'Conversation not found.');
    return found;
  }

  async function preview(workspace, destination, source) {
    if (!Number.isSafeInteger(destination) || !Number.isSafeInteger(source) || destination < 1 || source < 1 || destination === source)
      fail(400, 'Choose two different conversations.');
    const into = await requireThread(workspace, destination);
    const from = await requireThread(workspace, source);
    if (into.contactId !== from.contactId || into.channel !== 'chat' || from.channel !== 'chat')
      fail(422, 'Merge two Messenger conversations belonging to the same contact.');
    if (into.inhibited || from.inhibited)
      fail(409, 'The conversation has a separate audience, pending replies, workflow steps, or an active SLA and cannot be merged.');
    const revision = createHash('sha256').update(JSON.stringify([workspace, from, into])).digest('base64url');
    return { from, into, revision };
  }

  return {
    alias: async (workspace, id) => (await alias.get(workspace, id))?.id ?? id,
    async candidates(workspace, destination) {
      const thread = await requireThread(workspace, destination);
      return thread.channel === 'chat' && !thread.inhibited ? options.all(workspace, thread.contactId, destination) : [];
    },
    preview,
    async merge(workspace, destination, source, actor, revision) {
      return transaction(async () => {
        if ((await preview(workspace, destination, source)).revision !== revision)
          fail(409, 'The conversation changed. Review it again before merging.');
        // Tags and attachments reference both the conversation and the message.
        await db.exec('PRAGMA defer_foreign_keys = ON');
        const occurredAt = new Date().toISOString();
        await copyReads.run(source, destination);
        await deleteReads.run(source);
        for (const update of moveScoped) await update.run(destination, workspace, source);
        for (const update of moveThreadRows) await update.run(destination, source);
        await moveSideLinks.run(destination, workspace, source);
        await removeUnusedMailbox.run(workspace, source);
        await refreshAlias.run(destination, workspace, source);
        await assignAlias.run(workspace, source, destination, actor, occurredAt);
        await updateTime.run(occurredAt, workspace, destination);
        await eraseSource.run(workspace, source);
        return { id: destination, merged: source };
      });
    },
  };
}
