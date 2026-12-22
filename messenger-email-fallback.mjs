import { newMessageId } from './mail-identifiers.mjs';
import { emailPattern } from './outbound.mjs';

export function migrateMessengerEmailFallback(db) {
  db.exec(`
    CREATE TABLE messenger_email_settings (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      minutes INTEGER NOT NULL CHECK(minutes BETWEEN 0 AND 120)
    );
    CREATE TABLE messenger_email_reads (
      workspace_id INTEGER NOT NULL, conversation_id INTEGER NOT NULL, seen_through INTEGER NOT NULL,
      PRIMARY KEY(workspace_id, conversation_id),
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE TABLE messenger_email_fallbacks (
      message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      workspace_id INTEGER NOT NULL, conversation_id INTEGER NOT NULL,
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX messenger_email_fallback_thread ON messenger_email_fallbacks(workspace_id, conversation_id, message_id);
    CREATE TABLE messenger_email_continuations (
      conversation_id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL,
      FOREIGN KEY(workspace_id, conversation_id) REFERENCES conversations(workspace_id, id) ON DELETE CASCADE
    );
  `);
}

// When the customer last moved their read cursor, so the Inbox can say a reply was seen and when.
export function migrateMessengerReadTimes(db) {
  if (!db.prepare('PRAGMA table_info(messenger_email_reads)').all().some(column => column.name === 'seen_at'))
    db.exec('ALTER TABLE messenger_email_reads ADD COLUMN seen_at INTEGER');
}

export function migrateMessengerHistoricalRead(db) {
  if (!db.prepare('PRAGMA table_info(messenger_email_reads)').all().some(column => column.name === 'historical_reply_id'))
    db.exec('ALTER TABLE messenger_email_reads ADD COLUMN historical_reply_id INTEGER REFERENCES messages(id) ON DELETE SET NULL');
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openMessengerEmailFallback(db, transaction, delivery, audit) {
  const policy = db.prepare('SELECT minutes FROM messenger_email_settings WHERE workspace_id = ?');
  const set = db.prepare(`INSERT INTO messenger_email_settings(workspace_id, minutes) VALUES (?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET minutes = excluded.minutes`);
  const target = db.prepare(`SELECT p.email, p.archived_at AS archivedAt, p.external_id AS principal,
    w.slug, w.name FROM conversations c JOIN contacts p ON p.workspace_id = c.workspace_id AND p.id = c.contact_id
    JOIN workspaces w ON w.id = c.workspace_id WHERE c.workspace_id = ? AND c.id = ? AND c.channel = 'chat' AND c.relay_channel IS NULL
    AND NOT EXISTS (SELECT 1 FROM company_portal_requests r WHERE r.workspace_id = c.workspace_id AND r.conversation_id = c.id)`);
  const read = db.prepare(`INSERT INTO messenger_email_reads(workspace_id, conversation_id, seen_through, seen_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, conversation_id) DO UPDATE SET seen_through = excluded.seen_through, seen_at = excluded.seen_at
    WHERE excluded.seen_through > messenger_email_reads.seen_through`);
  const cancel = db.prepare(`DELETE FROM email_items WHERE state = 'queued' AND message_id IN (
    SELECT message_id FROM messenger_email_fallbacks WHERE workspace_id = ? AND conversation_id = ? AND message_id <= ?)`);
  const cancelAll = db.prepare(`DELETE FROM email_items WHERE state = 'queued' AND message_id IN (
    SELECT message_id FROM messenger_email_fallbacks WHERE workspace_id = ?)`);
  const ensureHistoricalRead = db.prepare(`INSERT INTO messenger_email_reads(workspace_id, conversation_id, seen_through)
    VALUES (?, ?, 0) ON CONFLICT DO NOTHING`);
  const findCursor = db.prepare(`SELECT m.sender,
    EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id) AS historical
    FROM messages m WHERE m.conversation_id = ? AND m.id = ? AND m.sender <> 'note'`);
  const lastRead = db.prepare(`SELECT seen_through AS through, seen_at AS at, historical_reply_id AS historicalReply,
    historical_seen_at AS historicalAt FROM messenger_email_reads WHERE workspace_id = ? AND conversation_id = ?`);
  const readHistorical = db.prepare(`UPDATE messenger_email_reads AS read SET historical_reply_id = reply.id, historical_seen_at = $now
    FROM messages reply
    WHERE read.workspace_id = $workspace AND read.conversation_id = $conversation
      AND reply.id = $reply AND reply.conversation_id = read.conversation_id AND reply.sender = 'agent'
      AND EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = reply.id)
      AND (read.historical_reply_id IS NULL OR (reply.created_at, reply.id) >
        (SELECT previous.created_at, previous.id FROM messages previous WHERE previous.id = read.historical_reply_id))`);
  const link = db.prepare(`INSERT INTO email_threads(conversation_id, workspace_id, address, mailbox) VALUES (?, ?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET address = excluded.address, mailbox = excluded.mailbox`);
  const mark = db.prepare('INSERT INTO messenger_email_fallbacks(workspace_id, conversation_id, message_id) VALUES (?, ?, ?)');
  const enqueue = db.prepare(`INSERT INTO email_items(message_id, workspace_id, address, wire_id, state, due_at) VALUES (?, ?, ?, ?, 'queued', ?)`);
  const state = db.prepare(`SELECT p.email, p.external_id AS principal, p.archived_at AS archivedAt, c.channel FROM conversations c
    JOIN contacts p ON p.workspace_id = c.workspace_id AND p.id = c.contact_id WHERE c.workspace_id = ? AND c.id = ?`);
  const continued = db.prepare(`INSERT INTO messenger_email_continuations(workspace_id, conversation_id) VALUES (?, ?) ON CONFLICT DO NOTHING`);
  const convert = db.prepare("UPDATE conversations SET channel = 'email' WHERE workspace_id = ? AND id = ? AND channel = 'chat' AND relay_channel IS NULL");
  /** @type {(workspace: number) => Promise<string | null | undefined> | string | null | undefined} */
  let mailboxFor = () => delivery.replyTo || delivery.from;

  const minutes = async workspace => (await policy.get(workspace))?.minutes ?? 0;
  const validTarget = (contact, address) => Boolean(contact?.principal && !contact.archivedAt &&
    contact.email?.length <= 254 && emailPattern.test(contact.email) && (!address || contact.email.toLowerCase() === address.toLowerCase()));

  return {
    settings: async workspace => ({ minutes: await minutes(workspace) }),
    setMailboxReader: callback => { mailboxFor = callback; },
    // The address a chat continues from once it moves to email.
    mailbox: async workspace => (await mailboxFor(workspace)) || null,
    async save(workspace, actor, delay) {
      if (!Number.isSafeInteger(delay) || delay < 0 || delay > 120)
        throw Object.assign(new Error('Choose a delay between 1 and 120 minutes, or 0 to turn email fallback off.'), { status: 400 });
      return transaction(async () => {
        await set.run(workspace, delay);
        if (!delay) await cancelAll.run(workspace);
        await audit(workspace, actor, 'Changed unread Messenger email fallback', 'Email', delay ? `${delay} minutes` : 'Off');
        return { minutes: delay };
      });
    },
    async schedule(workspace, conversation, message, now) { return transaction(async () => {
      const delay = await minutes(workspace);
      const mailbox = await mailboxFor(workspace);
      if (!delay || !mailbox || !delivery.from) return;
      const contact = await target.get(workspace, conversation);
      if (!validTarget(contact) || contact.email.toLowerCase() === mailbox.toLowerCase()) return;
      await cancel.run(workspace, conversation, message);
      await link.run(conversation, workspace, contact.email, mailbox);
      await mark.run(workspace, conversation, message);
      await enqueue.run(message, workspace, contact.email, newMessageId(delivery.from), Date.parse(now) + delay * 60_000);
    }); },
    // Records that the customer saw the conversation up to a message. Returns whether that moved their cursor.
    async seen(workspace, conversation, through, now = Date.now(), historicalReply) { return transaction(async () => {
      let moved = false;
      if (through !== undefined) {
        const cursor = await findCursor.get(conversation, through);
        if (!cursor) throw Object.assign(new Error('The message is not in this conversation.'), { status: 404 });
        if (cursor.historical) {
          // Older embeds can include a recovered reply as their single cursor.
          if (cursor.sender === 'agent') historicalReply ??= through;
        } else {
          moved = (await read.run(workspace, conversation, through, now)).changes > 0;
          await cancel.run(workspace, conversation, through);
        }
      }
      if (historicalReply) await ensureHistoricalRead.run(workspace, conversation);
      const historicalMoved = historicalReply &&
        (await readHistorical.run({ workspace, conversation, reply: historicalReply, now })).changes > 0;
      return moved || Boolean(historicalMoved);
    }); },
    // The last message the customer saw in the Messenger, and when (null for reads recorded before times were kept).
    async lastSeen(workspace, conversation) {
      const row = await lastRead.get(workspace, conversation);
      return row ? { through: row.through, at: row.at === null ? null : new Date(row.at).toISOString(),
        ...(row.historicalReply && { historicalReply: row.historicalReply,
          historicalAt: row.historicalAt === null ? null : new Date(row.historicalAt).toISOString() }) } : null;
    },
    async canDeliver(workspace, conversation, address, message) {
      const current = await state.get(workspace, conversation);
      return (await minutes(workspace)) > 0 && current?.channel === 'chat' && validTarget(current, address) &&
        ((await lastRead.get(workspace, conversation))?.through ?? 0) < message;
    },
    async acceptReply(workspace, conversation, address) { return transaction(async () => {
      const current = await state.get(workspace, conversation);
      if (!validTarget(current, address)) return false;
      if (current.channel === 'chat') {
        await convert.run(workspace, conversation);
        await continued.run(workspace, conversation);
        await cancel.run(workspace, conversation, Number.MAX_SAFE_INTEGER);
      }
      return true;
    }); },
  };
}
