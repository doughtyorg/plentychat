import { isPdf, rasterMimeType } from './chat-attachments.mjs';

const allowedTypes = Object.freeze({
  'application/pdf': 'PDF (.pdf)',
  'text/plain': 'Plain text (.txt)',
  'image/png': 'PNG (.png)',
  'image/jpeg': 'JPEG (.jpg, .jpeg)',
  'image/gif': 'GIF (.gif)',
  'image/webp': 'WebP (.webp)',
});
const extensions = new Map([['.pdf', 'application/pdf'], ['.txt', 'text/plain'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'], ['.jpe', 'image/jpeg'], ['.jfif', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp']]);
const decoder = new TextDecoder('utf-8', { fatal: true });
const extensionOf = name => /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase();

// Only a file named as one of these types can be permitted and keep its bytes; any other file is quarantined when it
// arrives and keeps only its name and size.
export const mayKeepBytes = name => extensions.has(extensionOf(name));

export function migrateInboundAttachmentSafety(db) {
  db.exec(`
    ALTER TABLE email_attachments ADD COLUMN safety_state TEXT NOT NULL DEFAULT 'unchecked'
      CHECK(safety_state IN ('unchecked', 'permitted', 'quarantined'));
    ALTER TABLE email_attachments ADD COLUMN detected_type TEXT;
    ALTER TABLE email_attachments ADD COLUMN received_size INTEGER;
    CREATE TABLE workspace_attachment_policies (
      workspace_id INTEGER PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
      allowed TEXT NOT NULL CHECK(json_valid(allowed)),
      revision INTEGER NOT NULL DEFAULT 1
    );
  `);
}

function detectType(name, content) {
  const expected = extensions.get(extensionOf(name));
  if (!expected || !content.length) return null;
  if (expected === 'application/pdf') return isPdf(content) ? expected : null;
  if (expected !== 'text/plain') return rasterMimeType(content) === expected ? expected : null;
  try {
    const text = decoder.decode(content);
    return /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) ? null : expected;
  } catch { return null; }
}

/**
 * @param {ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit']} audit
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openInboundAttachmentSafety(db, transaction, audit) {
  const getPolicy = db.prepare('SELECT allowed, revision FROM workspace_attachment_policies WHERE workspace_id = ?');
  const savePolicy = db.prepare(`INSERT INTO workspace_attachment_policies(workspace_id, allowed) VALUES (?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET allowed = excluded.allowed, revision = workspace_attachment_policies.revision + 1
    WHERE workspace_attachment_policies.revision = ? RETURNING revision`);
  const insert = db.prepare(`INSERT INTO email_attachments(message_id, name, content, safety_state, detected_type, received_size)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const unchecked = db.prepare(`SELECT a.id, a.name, a.content FROM email_attachments a JOIN email_items e ON e.message_id = a.message_id
    JOIN messages m ON m.id = e.message_id WHERE e.workspace_id = ? AND m.conversation_id = ? AND a.safety_state = 'unchecked'`);
  const inspect = db.prepare(`UPDATE email_attachments SET content = ?, safety_state = ?, detected_type = ?, received_size = ?
    WHERE id = ? AND safety_state = 'unchecked'`);
  // A moved file comes back with its file store key instead of its bytes (file-store.mjs).
  const readFile = db.prepare(`SELECT a.name, a.content, a.content_key AS contentKey, a.content_size AS contentSize,
    a.safety_state AS safety, a.detected_type AS mime, m.sender
    FROM email_attachments a JOIN email_items e ON e.message_id = a.message_id
    JOIN messages m ON m.id = e.message_id WHERE e.workspace_id = ? AND m.conversation_id = ? AND a.id = ?`);

  async function policy(workspace) {
    const current = await getPolicy.get(workspace);
    return { allowed: current ? JSON.parse(current.allowed) : Object.keys(allowedTypes), revision: current?.revision ?? 0 };
  }

  function validate(name, bytes, allowed) {
    // A large email's files are held once: a Buffer is used as it is, not copied.
    const content = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const type = detectType(name, content);
    const permitted = Boolean(type && allowed.includes(type));
    return [permitted ? content : Buffer.alloc(0), permitted ? 'permitted' : 'quarantined', type, content.length];
  }

  async function inspectThread(workspace, thread) {
    const unknown = await unchecked.all(workspace, thread);
    if (!unknown.length) return;
    const { allowed } = await policy(workspace);
    await transaction(async () => {
      for (const entry of unknown) await inspect.run(...validate(entry.name, entry.content, allowed), entry.id);
    });
  }

  const view = (allowed, revision) => ({ allowed, revision, types: allowedTypes });

  return {
    async read(workspace) {
      const { allowed, revision } = await policy(workspace);
      return view(allowed, revision);
    },
    async save(workspace, actor, { allowed, revision }) {
      if (!Array.isArray(allowed) || allowed.length > Object.keys(allowedTypes).length ||
          allowed.some(type => typeof type !== 'string' || !Object.hasOwn(allowedTypes, type)))
        throw Object.assign(new Error('Choose valid attachment file types.'), { status: 400 });
      const clean = [...new Set(allowed)];
      return transaction(async () => {
        if ((await policy(workspace)).revision !== revision)
          throw Object.assign(new Error('Attachment settings changed. Reopen them to review the current policy.'), { status: 412 });
        const result = await savePolicy.get(workspace, JSON.stringify(clean), revision);
        await audit(workspace, actor, 'Changed inbound attachment policy', 'Attachments', clean.map(type => allowedTypes[type]).join(', ') || 'All attachments quarantined');
        return view(clean, result.revision);
      });
    },
    async ingest(workspace, message, files) {
      if (!files.length) return;
      const { allowed } = await policy(workspace);
      for (const file of files) await insert.run(message, file.name, ...validate(file.name, file.content, allowed));
    },
    inspectThread,
    async attachment(workspace, thread, id) {
      await inspectThread(workspace, thread);
      const file = await readFile.get(workspace, thread, id);
      // The policy screens mail customers send; files a teammate attached to a reply are always available.
      return file?.safety === 'permitted' && (file.sender === 'agent' || (await policy(workspace)).allowed.includes(file.mime)) ? file : undefined;
    },
  };
}
