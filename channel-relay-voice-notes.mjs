export const relayVoiceLimit = 6 * 1024 * 1024;

/**
 * @param {import('./db.mjs').Database} db
 */
export function openChannelRelayVoiceNotes(db) {
  const add = db.prepare(`INSERT INTO channel_relay_voice_notes
    (message_id, workspace_id, connection, conversation_id, audio, transcript) VALUES (?, ?, ?, ?, ?, ?)`);
  const list = db.prepare(`SELECT message_id AS message, transcript FROM channel_relay_voice_notes
    WHERE workspace_id = ? AND conversation_id = ?`);
  const desk = db.prepare(`SELECT audio FROM channel_relay_voice_notes
    WHERE workspace_id = ? AND conversation_id = ? AND message_id = ?`);
  const pending = db.prepare(`SELECT n.audio, n.conversation_id AS conversation
    FROM channel_relay_voice_notes n JOIN channel_relay_replies r
      ON r.message_id = n.message_id AND r.workspace_id = n.workspace_id AND r.connection = n.connection
        AND r.conversation_id = n.conversation_id
    JOIN conversations t ON t.workspace_id = n.workspace_id AND t.id = n.conversation_id
    JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
    WHERE r.workspace_id = ? AND r.connection = ? AND r.id = ? AND r.ack_at IS NULL AND r.canceled_at IS NULL
      AND t.relay_channel = 'whatsapp' AND c.archived_at IS NULL AND c.merged_into IS NULL`);

  return {
    add: (workspace, connection, conversation, message, audio, transcript) =>
      add.run(message, workspace, connection, conversation, audio, transcript),
    list: async (workspace, conversation) => new Map((await list.all(workspace, conversation)).map(({ message, transcript }) => [message, { transcript }])),
    async desk(workspace, conversation, message) {
      const record = await desk.get(workspace, conversation, message);
      return record ? Buffer.from(record.audio) : null;
    },
    async pending(workspace, connection, job) {
      const record = await pending.get(workspace, connection, job);
      return record ? { conversation: record.conversation, bytes: Buffer.from(record.audio) } : null;
    },
  };
}
