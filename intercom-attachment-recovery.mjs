import { createHash } from 'node:crypto';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import { rasterMimeType } from './chat-attachments.mjs';

const maximumImageBytes = 3 * 1024 * 1024;
export const maximumRecoveredFileBytes = 48 * 1024 * 1024;
const chunkBytes = 2 * 1024 * 1024;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function downloadable(filename, content) {
  const extension = filename.split('.').at(-1).toLowerCase();
  if (extension === 'pdf') return content.subarray(0, 5).toString('ascii') === '%PDF-';
  if (extension === 'zip') return content.length >= 4 && [0x504b0304, 0x504b0506].includes(content.readUInt32BE(0));
  if (extension === 'mov' || extension === 'mp4') {
    return ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(content.subarray(4, 8).toString('ascii'));
  }
  return false;
}

export function migrateIntercomAttachmentRecovery(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS intercom_recovered_attachments (
      id INTEGER PRIMARY KEY,
      workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      source_key TEXT NOT NULL,
      attachment_key TEXT NOT NULL,
      filename TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('image','private')),
      byte_size INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      image_id INTEGER REFERENCES chat_attachments(id) ON DELETE CASCADE,
      ready INTEGER NOT NULL DEFAULT 0 CHECK(ready IN (0,1)),
      UNIQUE(workspace_id, source_key, attachment_key)
    );
    CREATE INDEX IF NOT EXISTS intercom_recovered_by_message ON intercom_recovered_attachments(message_id);
    CREATE TABLE IF NOT EXISTS intercom_recovered_file_chunks (
      file_id INTEGER NOT NULL REFERENCES intercom_recovered_attachments(id) ON DELETE CASCADE,
      part INTEGER NOT NULL,
      content BLOB NOT NULL,
      PRIMARY KEY(file_id, part)
    );
  `);
}

/**
 * @param {ReturnType<typeof import('./chat-attachments.mjs').openChatAttachments>} chatAttachments
 * @param {ReturnType<typeof import('./file-store.mjs').openStoredFiles>} storedFiles
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openIntercomAttachmentRecovery(db, transaction, chatAttachments, storedFiles) {
  const lookupMessage = db.prepare(`SELECT m.id AS messageId, c.id AS conversationId
    FROM intercom_import_records r
    JOIN messages m ON m.id=CAST(r.local_id AS INTEGER)
    JOIN conversations c ON c.id=m.conversation_id AND c.workspace_id=r.workspace_id
    WHERE r.workspace_id=? AND r.source_key=? AND r.entity_type='message' AND r.external_id=?`);
  const receipt = db.prepare(`SELECT id, kind, filename, byte_size AS size, sha256, ready
    FROM intercom_recovered_attachments WHERE workspace_id=? AND source_key=? AND attachment_key=?`);
  const existingMapping = db.prepare(`SELECT 1 FROM intercom_import_records
    WHERE workspace_id=? AND source_key=? AND entity_type='attachment' AND external_id=?`);
  const stage = db.prepare(`INSERT INTO intercom_recovered_attachments
    (workspace_id,message_id,source_key,attachment_key,filename,kind,byte_size,sha256)
    VALUES (?,?,?,?,?,?,?,?)`);
  const addChunk = db.prepare(`INSERT INTO intercom_recovered_file_chunks(file_id,part,content) VALUES (?,?,?)
    ON CONFLICT(file_id,part) DO UPDATE SET content=excluded.content, content_key=NULL, content_size=NULL`);
  const finish = db.prepare('UPDATE intercom_recovered_attachments SET ready=1,image_id=? WHERE id=?');
  const mapAttachment = db.prepare(`INSERT INTO intercom_import_records(workspace_id,source_key,entity_type,external_id,local_id,updated_at)
    VALUES (?,?,'attachment',?,?,?)`);
  const clearPending = db.prepare(`DELETE FROM intercom_import_attachments WHERE workspace_id=? AND source_key=? AND attachment_key=?`);
  const receipts = db.prepare(`SELECT source_key AS sourceKey, attachment_key AS key, kind, byte_size AS size, sha256
    FROM intercom_recovered_attachments WHERE workspace_id=? AND ready=1 ORDER BY id DESC LIMIT 500`);
  const listDownloads = db.prepare(`SELECT f.id, f.filename, f.byte_size AS size, f.message_id AS messageId
    FROM messages m JOIN intercom_recovered_attachments f ON f.message_id=m.id
    WHERE m.conversation_id=? AND f.workspace_id=? AND f.kind='private' AND f.ready=1 ORDER BY f.id`);
  const lookupDownload = db.prepare(`SELECT f.filename, f.byte_size AS size, f.sha256 FROM intercom_recovered_attachments f
    JOIN messages m ON m.id=f.message_id
    WHERE f.workspace_id=? AND m.conversation_id=? AND f.id=? AND f.kind='private' AND f.ready=1`);
  const readChunks = db.prepare(`SELECT content, content_key AS contentKey, content_size AS contentSize
    FROM intercom_recovered_file_chunks WHERE file_id=? ORDER BY part`);
  const inFlight = new Set();

  async function recover(workspace, input, content) {
    const { sourceKey, key, filename, kind, size, sha256 } = input ?? {};
    const reference = typeof key === 'string' && /^([A-Za-z0-9_-]{1,100}:(?:source:)?[A-Za-z0-9_-]{1,100}):att:\d{1,6}$/.exec(key);
    if (!reference || typeof sourceKey !== 'string' || !/^api:[a-z0-9][a-z0-9-]{0,63}$/.test(sourceKey) ||
        typeof filename !== 'string' || !filename.trim() || filename.length > 160 || /[\/\\\"\u0000-\u001f\u007f]/.test(filename) ||
        !['image','private'].includes(kind) || size !== content.length || !size || size > maximumRecoveredFileBytes ||
        createHash('sha256').update(content).digest('hex') !== sha256)
      fail(400, 'The recovery file or its manifest is invalid.');
    const mime = kind === 'image' && content.length <= maximumImageBytes ? rasterMimeType(content) : null;
    if (kind === 'image' ? !mime : !downloadable(filename, content))
      fail(415, 'Choose a supported converted image, PDF, MP4, MOV or ZIP file.');
    const target = await lookupMessage.get(workspace, sourceKey, reference[1]);
    if (!target) fail(404, 'The original imported message was not found.');
    const lock = JSON.stringify([workspace, sourceKey, key]);
    if (inFlight.has(lock)) fail(409, 'This attachment is already being recovered.');
    inFlight.add(lock);
    try {
      const current = await receipt.get(workspace, sourceKey, key);
      if (current && (current.sha256 !== sha256 || current.kind !== kind || current.filename !== filename))
        fail(409, 'A different file is already registered for this attachment.');
      const result = { key, kind, size, sha256 };
      if (current?.ready) return result;
      if ((await existingMapping.get(workspace, sourceKey, key))) fail(409, 'This attachment was already imported.');

      async function publish(id, imageId) {
        await finish.run(imageId, id);
        await mapAttachment.run(workspace, sourceKey, key, `${target.messageId}:${filename}`, new Date().toISOString());
        await clearPending.run(workspace, sourceKey, key);
      }

      if (kind === 'image') {
        await transaction(async () => {
          const id = (await stage.run(workspace, target.messageId, sourceKey, key, filename, kind, size, sha256)).lastInsertRowid;
          const [imageId] = await chatAttachments.attach(workspace, target.conversationId, target.messageId, [{ filename, mime, caption: '', content }]);
          await publish(id, imageId);
        });
      } else {
        const id = current?.id ?? (await stage.run(workspace, target.messageId, sourceKey, key, filename, kind, size, sha256)).lastInsertRowid;
        for (let offset = 0; offset < size; offset += chunkBytes) {
          await addChunk.run(id, offset / chunkBytes, content.subarray(offset, offset + chunkBytes));
          await yieldToServer();
        }
        await transaction(async () => publish(id, null));
      }
      return result;
    } finally {
      inFlight.delete(lock);
    }
  }

  return {
    recover,
    receipts: workspace => receipts.all(workspace),
    listDownloads: async (workspace, conversation) => Map.groupBy(await listDownloads.all(conversation, workspace), file => file.messageId),
    async download(workspace, conversation, id) {
      const file = await lookupDownload.get(workspace, conversation, id);
      if (!file) return undefined;
      const chunks = [];
      // Moved parts are read from the file store (file-store.mjs) one at a time, so a large file isn't fetched at once.
      for (const chunk of (await readChunks.all(id))) chunks.push((await storedFiles.load(chunk)).content);
      const content = Buffer.concat(chunks);
      if (content.length !== file.size || createHash('sha256').update(content).digest('hex') !== file.sha256)
        fail(500, 'The stored download did not pass its integrity check.');
      return { filename: file.filename, mime: 'application/octet-stream', content };
    },
  };
}
