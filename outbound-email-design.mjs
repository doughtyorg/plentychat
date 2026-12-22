import { readChatAttachments } from './chat-attachments.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, limit, field) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || value.trim().length > limit || /[\u0000-\u001f\u007f]/.test(value))
    fail(400, `Enter ${field} of up to ${limit} characters.`);
  return value.trim();
}

export function readOutboundEmailDesign(input) {
  if (input == null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) fail(400, 'Choose a valid email design.');
  const { imageId = null } = input;
  const imageAlt = text(input.imageAlt, 140, 'image description');
  const actionLabel = text(input.actionLabel, 65, 'a button label');
  const actionUrl = text(input.actionUrl, 500, 'a button destination');
  let target;
  if (actionUrl) {
    try { target = new URL(actionUrl); } catch { /* Show the same validation message for invalid addresses. */ }
    if (!target || target.protocol !== 'https:' || target.username || target.password) fail(400, 'Use an HTTPS address for the email button.');
  }
  if (Boolean(actionLabel) !== Boolean(actionUrl)) fail(400,'Enter both a button label and its destination.');
  if (imageId !== null && (!Number.isSafeInteger(imageId) || imageId < 1 || !imageAlt))
    fail(400, 'Upload an image and enter its description.');
  return imageId || actionLabel ? {imageId, imageAlt:imageId ? imageAlt : '', actionLabel, actionUrl:target?.href ?? ''} : null;
}

export function migrateOutboundEmailAssets(db) {
  db.exec(`CREATE TABLE outbound_email_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    workspace_id INTEGER NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    content BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX outbound_email_assets_workspace ON outbound_email_assets(workspace_id,id);`);
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openOutboundEmailAssets(db, transaction) {
  const add = db.prepare(`INSERT INTO outbound_email_assets(workspace_id,filename,mime,content,created_at) VALUES(?,?,?,?,?) RETURNING id,filename`);
  // An image moved to the file store has an empty content and its key and size: callers read it with storedFiles.load.
  const find = db.prepare(`SELECT id,filename,mime,content,content_key AS contentKey,content_size AS contentSize
    FROM outbound_email_assets WHERE workspace_id=? AND id=?`);
  const usage = db.prepare('SELECT COALESCE(SUM(COALESCE(content_size,length(content))),0) AS size FROM outbound_email_assets WHERE workspace_id=?');
  return {
    async save(workspace, input) {
      const [image] = readChatAttachments([input]);
      // Messenger files can be PDFs too; an email image can't.
      if (!image.mime.startsWith('image/')) fail(400, 'Choose a PNG, JPEG, GIF or WebP image for the email.');
      if (image.content.length > 500_000) fail(400, 'Choose an email image smaller than 500 KB.');
      return transaction(async () => {
        if ((await usage.get(workspace)).size + image.content.length > 30_000_000) fail(409, 'The workspace email image library has reached 30 MB.');
        return add.get(workspace, image.filename, image.mime, image.content, Date.now());
      });
    },
    read: (workspace,id) => find.get(workspace,id),
  };
}
