function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openConversationTags(db) {
  const catalog = db.prepare('SELECT id, name, archived FROM contact_tags WHERE workspace_id = ? ORDER BY archived, name COLLATE NOCASE, id');
  const exists = db.prepare('SELECT 1 FROM conversations WHERE workspace_id = ? AND id = ?');
  const read = db.prepare(`SELECT t.id, t.name, t.archived FROM conversation_tags ct
    JOIN contact_tags t ON t.workspace_id = ct.workspace_id AND t.id = ct.tag_id
    WHERE ct.workspace_id = ? AND ct.conversation_id = ? ORDER BY t.name COLLATE NOCASE, t.id`);
  const tag = db.prepare('SELECT archived FROM contact_tags WHERE workspace_id = ? AND id = ?');
  const add = db.prepare(`INSERT INTO conversation_tags(workspace_id, conversation_id, tag_id)
    VALUES (?, ?, ?) ON CONFLICT DO NOTHING`);
  const remove = db.prepare('DELETE FROM conversation_tags WHERE workspace_id = ? AND conversation_id = ? AND tag_id = ?');
  const messageExists = db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id = ?');
  const messageRows = db.prepare(`SELECT mt.message_id AS messageId, t.id, t.name, t.archived FROM message_tags mt
    JOIN contact_tags t ON t.workspace_id = mt.workspace_id AND t.id = mt.tag_id
    WHERE mt.workspace_id = ? AND mt.conversation_id = ? ORDER BY t.name COLLATE NOCASE, t.id`);
  const addToMessage = db.prepare(`INSERT INTO message_tags(workspace_id, conversation_id, tag_id, message_id)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`);
  const removeFromMessage = db.prepare('DELETE FROM message_tags WHERE workspace_id = ? AND conversation_id = ? AND tag_id = ? AND message_id = ?');

  async function apply(workspaceId, conversationId, tagId, enabled, messageId) { return db.transaction(async () => {
    if (!Number.isSafeInteger(tagId) || tagId < 1 || typeof enabled !== 'boolean') fail(400, 'Choose a tag and action.');
    if (!(await exists.get(workspaceId, conversationId))) fail(404, 'Conversation not found.');
    if (messageId !== undefined && (!Number.isSafeInteger(messageId) || !(await messageExists.get(conversationId, messageId))))
      fail(404, 'Message not found.');
    const current = await tag.get(workspaceId, tagId);
    if (!current) fail(404, 'Tag not found.');
    if (enabled && current.archived) fail(409, 'Archived tags cannot be attached.');
    if (messageId !== undefined) {
      await (enabled ? addToMessage : removeFromMessage).run(workspaceId, conversationId, tagId, messageId);
      return (await messageRows.all(workspaceId, conversationId)).filter(row => row.messageId === messageId);
    }
    await (enabled ? add : remove).run(workspaceId, conversationId, tagId);
    return read.all(workspaceId, conversationId);
  }); }

  return { catalog: workspaceId => catalog.all(workspaceId), read: (workspaceId, id) => read.all(workspaceId, id),
    forMessages: async (workspaceId, id) => Map.groupBy(await messageRows.all(workspaceId, id), row => row.messageId), apply };
}
