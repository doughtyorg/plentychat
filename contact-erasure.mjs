const ids = 'SELECT CAST(value AS INTEGER) FROM json_each($ids)';
const messages = `SELECT id FROM messages WHERE conversation_id IN (${ids})`;

/**
 * @param {import('./db.mjs').Database} db
 */
export function openConversationErasure(db) {
  const statements = [
    `DELETE FROM email_attachments WHERE message_id IN (${messages})`,
    `DELETE FROM email_items WHERE workspace_id = $workspace AND message_id IN (${messages})`,
    `DELETE FROM email_threads WHERE workspace_id = $workspace AND conversation_id IN (${ids})`,
    `DELETE FROM outbound_deliveries WHERE workspace_id = $workspace AND message_id IN (${messages})`,
    `DELETE FROM sequence_deliveries WHERE message_id IN (${messages})`,
    `DELETE FROM mentions WHERE message_id IN (${messages})`,
    `DELETE FROM conversation_reads WHERE conversation_id IN (${ids})`,
    `DELETE FROM messages WHERE conversation_id IN (${ids})`,
    `DELETE FROM conversations WHERE workspace_id = $workspace AND id IN (${ids})`,
  ].map(sql => {
    const statement = db.prepare(sql);
    return sql.includes('$workspace') ? (workspace, encoded) => statement.run({ workspace, ids: encoded })
      : (_, encoded) => statement.run({ ids: encoded });
  });
  const resolved = db.prepare(`SELECT id FROM conversations WHERE workspace_id = $workspace AND id IN (${ids})
    UNION SELECT side_id AS id FROM email_side_conversations WHERE workspace_id = $workspace AND parent_id IN (${ids})`);

  return async (workspace, list) => {
    const owned = (await resolved.all({ workspace, ids: JSON.stringify(list) })).map(row => row.id);
    const encoded = JSON.stringify(owned);
    for (const statement of statements) await statement(workspace, encoded);
    return owned.length;
  };
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openContactErasure(db) {
  const conversationErasure = openConversationErasure(db);
  const retired = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND merged_into = ?');
  const ownedConversations = `SELECT id FROM conversations WHERE workspace_id = $workspace AND contact_id IN (${ids})`;
  const conversationIds = db.prepare(ownedConversations + ` UNION SELECT side_id AS id FROM email_side_conversations
    WHERE workspace_id = $workspace AND parent_id IN (${ownedConversations})`);
  const ticketScope = `SELECT id FROM tickets WHERE workspace_id = $workspace AND (
    contact_id IN (${ids}) OR conversation_id IN (SELECT CAST(value AS INTEGER) FROM json_each($threads)))`;
  // A tracker that still links other customers' cases remains available for those cases.
  const removeTickets = db.prepare(`DELETE FROM tickets WHERE id IN (${ticketScope}) AND id NOT IN (
    SELECT tracker_id FROM tickets WHERE workspace_id = $workspace AND tracker_id IS NOT NULL AND id NOT IN (${ticketScope}))`);
  const detachTickets = db.prepare(`UPDATE tickets SET contact_id = NULL WHERE workspace_id = $workspace AND contact_id IN (${ids})`);
  const excludeExports = db.prepare(`DELETE FROM contact_export_jobs WHERE workspace_id = $workspace AND state = 'done' AND (
    EXISTS (SELECT 1 FROM contact_export_members m WHERE m.job_id = contact_export_jobs.id AND m.contact_id IN (${ids}))
    OR (row_count > 0 AND NOT EXISTS (SELECT 1 FROM contact_export_members m WHERE m.job_id = contact_export_jobs.id)))`);
  const removeExposure = db.prepare(`DELETE FROM workflow_website_exposures
    WHERE workflow_id IN (SELECT id FROM workflow_definitions WHERE workspace_id = $workspace)
    AND (participant IN (SELECT 'contact:' || value FROM json_each($ids)) OR participant IN (
      SELECT 'visitor:' || token_hash FROM event_visitors WHERE workspace_id = $workspace AND contact_id IN (${ids})))`);
  const removeEngagement = db.prepare(`DELETE FROM engagement_activity WHERE document_id IN (
    SELECT id FROM engagement_documents WHERE workspace_id = $workspace) AND (contact_id IN (${ids}) OR
    participant IN (SELECT 'contact:' || value FROM json_each($ids)))`);
  const removeSequenceDeliveries = db.prepare(`DELETE FROM sequence_deliveries WHERE run_id IN (
    SELECT id FROM sequence_runs WHERE workspace_id = $workspace AND contact_id IN (${ids}))`);
  const deleteData = ['outbound_deliveries', 'sequence_runs', 'contact_events', 'contact_event_unlisted', 'event_visitors',
    'contact_attribute_values', 'contact_notes'].map(table => db.prepare(
    `DELETE FROM ${table} WHERE workspace_id = $workspace AND contact_id IN (${ids})`));
  const destroyContacts = db.prepare(`DELETE FROM contacts WHERE workspace_id = $workspace AND id IN (${ids})`);
  const eraseParticipantAddresses = db.prepare(`DELETE FROM chat_email_participants WHERE workspace_id = $workspace AND address IN (
    SELECT lower(email) FROM contacts WHERE workspace_id = $workspace AND id IN (${ids}) AND email <> '')`);
  // Emails in other people's conversations keep who they were addressed to. An address the workspace receives mail at
  // stays, even when a teammate's test chat made a contact of it.
  const erasedAddresses = db.prepare(`SELECT email FROM contacts WHERE workspace_id = $workspace AND id IN (${ids}) AND email <> ''
    AND NOT EXISTS (SELECT 1 FROM email_threads t WHERE t.workspace_id = $workspace AND lower(t.mailbox) = lower(contacts.email))`);
  const addressedTo = db.prepare(`SELECT message_id AS id, recipients_json AS recipients FROM email_items
    WHERE workspace_id = ? AND recipients_json IS NOT NULL AND instr(lower(recipients_json), ?) > 0`);
  const setRecipients = db.prepare('UPDATE email_items SET recipients_json = ? WHERE message_id = ?');
  const eraseRecipient = async (workspace, address) => {
    const others = list => list.filter(person => person.address.toLowerCase() !== address);
    for (const { id, recipients } of await addressedTo.all(workspace, '"address":' + JSON.stringify(address))) {
      const { to, cc } = JSON.parse(recipients);
      await setRecipients.run(JSON.stringify({ to: others(to), cc: others(cc) }), id);
    }
  };
  // Suggested replies in other people's conversations may quote those replies.
  const eraseSuggestions = db.prepare(`DELETE FROM reply_suggestions WHERE workspace_id = $workspace AND conversation_id IN (
    SELECT m.conversation_id FROM company_portal_reply_authors a JOIN messages m ON m.id = a.message_id
    WHERE a.workspace_id = $workspace AND a.contact_id IN (${ids}))`);
  const erasePortalReplies = db.prepare(`DELETE FROM messages WHERE id IN (
    SELECT message_id FROM company_portal_reply_authors WHERE workspace_id = $workspace AND contact_id IN (${ids}))`);

  return async (workspace, contact) => {
    const target = { workspace, ids: JSON.stringify([contact, ...(await retired.all(workspace, contact)).map(row => row.id)]) };
    const threads = (await conversationIds.all(target)).map(row => row.id);
    await excludeExports.run(target);
    await removeExposure.run(target);
    await removeEngagement.run(target);
    await removeSequenceDeliveries.run(target);
    for (const statement of deleteData) await statement.run(target);
    await removeTickets.run({ ...target, threads: JSON.stringify(threads) });
    await detachTickets.run(target);
    const removed = await conversationErasure(workspace, threads);
    await eraseSuggestions.run(target);
    await erasePortalReplies.run(target);
    await eraseParticipantAddresses.run(target);
    for (const { email } of await erasedAddresses.all(target)) await eraseRecipient(workspace, email.toLowerCase());
    await destroyContacts.run(target);
    return removed;
  };
}
