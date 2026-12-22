import { mapInOrder } from './in-order.mjs';
// Messenger visitors can send images, which show in the conversation, and PDFs, which download.
const imageBytes = 3 * 1024 * 1024;
const totalBytes = 10 * 1024 * 1024;
const maximumFiles = 2;
const maximumPixels = 24_000_000;
export const chatAttachmentRequestLimit = Math.ceil(totalBytes * 4 / 3) + 256 * 1024;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngEnd = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68]);
const jpegEnd = Buffer.from([255, 217]);

// The dimensions from a JPEG's frame header, and where that header ends.
function jpegFrame(bytes) {
  for (let start = 2; start + 8 < bytes.length && bytes[start] === 255;) {
    const marker = bytes[start + 1];
    if (marker === 255) { start++; continue; }
    const length = bytes.readUInt16BE(start + 2);
    if (length < 2 || start + 2 + length > bytes.length || marker === 218) return null;
    if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 8)
      return { dimensions: [bytes.readUInt16BE(start + 7), bytes.readUInt16BE(start + 5)], end: start + 2 + length };
    start += 2 + length;
  }
  return null;
}

// Phones store more data after an image's end: Samsung Galaxy photos and screenshots end with a "SEFT" trailer,
// and motion photos with a video. So an image must contain its end marker, but other bytes may follow it.
function imageType(bytes) {
  const part = (start, end) => bytes.toString('ascii', start, end);
  if (bytes.length >= 45 && bytes.subarray(0, 8).equals(pngSignature) && bytes.readUInt32BE(8) === 13 && part(12, 16) === 'IHDR') {
    const end = bytes.indexOf(pngEnd, 33);
    return { mime: 'image/png', dimensions: end !== -1 && end + 12 <= bytes.length ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : null };
  }
  if (bytes.length > 12 && bytes[0] === 255 && bytes[1] === 216) {
    const frame = jpegFrame(bytes);
    return { mime: 'image/jpeg', dimensions: frame && bytes.indexOf(jpegEnd, frame.end) !== -1 ? frame.dimensions : null };
  }
  if (bytes.length >= 14 && ['GIF87a', 'GIF89a'].includes(part(0, 6)) && bytes.at(-1) === 59)
    return { mime: 'image/gif', dimensions: [bytes.readUInt16LE(6), bytes.readUInt16LE(8)] };
  if (bytes.length >= 30 && part(0, 4) === 'RIFF' && part(8, 12) === 'WEBP' && bytes.readUInt32LE(4) + 8 <= bytes.length) {
    const chunk = part(12, 16);
    if (chunk === 'VP8X') return { mime: 'image/webp', dimensions: [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)] };
    if (chunk === 'VP8L' && bytes[20] === 47) {
      const packed = bytes.readUInt32LE(21);
      return { mime: 'image/webp', dimensions: [1 + (packed & 16383), 1 + ((packed >>> 14) & 16383)] };
    }
    if (chunk === 'VP8 ' && bytes[23] === 157 && bytes[24] === 1 && bytes[25] === 42)
      return { mime: 'image/webp', dimensions: [bytes.readUInt16LE(26) & 16383, bytes.readUInt16LE(28) & 16383] };
  }
  return null;
}

export function rasterMimeType(bytes) {
  const type = imageType(bytes);
  const [width, height] = type?.dimensions ?? [];
  return width && height && width * height <= maximumPixels ? type.mime : null;
}

const pdfSignature = Buffer.from('%PDF-');
export const isPdf = bytes => bytes.length > pdfSignature.length && bytes.subarray(0, pdfSignature.length).equals(pdfSignature);

const extensions = {
  'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg', 'jpe', 'jfif'], 'image/gif': ['gif'], 'image/webp': ['webp'], 'application/pdf': ['pdf'],
};
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'webp']);

// A downloaded file opens by its name's extension, so a PDF named "letter.hta" would run as a program. Each name ends in
// an extension of its kind: an image keeps any image extension (phones save one format under another's), a PDF ends in
// .pdf.
export function chatFileName(name, mime) {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  const fits = mime === 'application/pdf' ? extension === 'pdf' : imageExtensions.has(extension);
  return fits ? name : `${name}.${extensions[mime][0]}`;
}

/**
 * @param {ReturnType<typeof import('./campaign-attribution.mjs').contactAttribution>['uploads']} uploads
 */
export function readChatAttachments(uploads) {
  if (uploads === undefined) return [];
  if (!Array.isArray(uploads) || uploads.length > maximumFiles) fail(400, 'Attach up to two files.');
  let total = 0;
  return uploads.map(upload => {
    const { filename, mime, caption = '', data } = upload ?? {};
    if (typeof filename !== 'string' || !filename.trim() || filename.length > 160 ||
        typeof caption !== 'string' || caption.length > 500 || caption.includes('\0'))
      fail(400, 'Use a valid file name and a caption of up to 500 characters.');
    if (typeof data !== 'string' || !data.length || data.length % 4 !== 0 ||
        data.length > Math.ceil(totalBytes * 4 / 3) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) fail(400, 'Attach files up to 10 MB in all.');
    const content = Buffer.from(data, 'base64');
    total += content.length;
    if (total > totalBytes) fail(413, 'Attach files up to 10 MB in all.');
    const detected = rasterMimeType(content) ?? (isPdf(content) ? 'application/pdf' : null);
    if (!detected || (mime && mime !== detected))
      fail(400, 'Choose a PDF, or a PNG, JPEG, GIF or WebP image of at most 24 megapixels.');
    if (detected !== 'application/pdf' && content.length > imageBytes) fail(400, 'Choose images up to 3 MB.');
    const name = filename.trim().replace(/[\/\\\"\u0000-\u001f\u007f]/g, '_');
    return { filename: chatFileName(name, detected), mime: detected, caption: caption.trim(), content };
  });
}

/**
 * @param {ReturnType<typeof import('./chat-attachment-policy.mjs').openChatAttachmentPolicy>['allowed']} allowed
 * @param {import('./db.mjs').Database} db
 */
export function openChatAttachments(db, allowed) {
  const attach = db.prepare(`INSERT INTO chat_attachments(workspace_id, conversation_id, message_id, filename, mime, caption, content, safety_state, received_size)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  // The workspace's upload policy screens what visitors send. Images a teammate attached to a reply are always shown.
  const list = db.prepare(`SELECT a.id, a.filename, a.mime, a.caption, COALESCE(a.received_size,a.content_size,length(a.content)) AS size,
    a.safety_state AS safety, a.message_id AS messageId, CASE WHEN m.sender = 'agent' THEN 1 ELSE 0 END AS outgoing
    FROM chat_attachments a LEFT JOIN messages m ON m.id = a.message_id
    WHERE a.workspace_id = ? AND a.conversation_id = ? ORDER BY a.message_id, a.id`);
  // A moved image comes back with its file store key instead of its bytes (file-store.mjs).
  const lookup = db.prepare(`SELECT a.filename, a.mime, a.content, a.content_key AS contentKey, a.content_size AS contentSize,
    CASE WHEN m.sender = 'agent' THEN 1 ELSE 0 END AS outgoing
    FROM chat_attachments a LEFT JOIN messages m ON m.id = a.message_id
    WHERE a.workspace_id = ? AND a.conversation_id = ? AND a.id = ? AND a.safety_state='permitted'`);

  return {
    async attach(workspace, conversation, message, uploads) {
      return (await mapInOrder(uploads, async ({ filename, mime, caption, content, safety = 'permitted', receivedSize = null }) =>
        (await attach.run(workspace, conversation, message, filename, mime, caption, content, safety, receivedSize)).lastInsertRowid));
    },
    async list(workspace, conversation) {
      const rows = await list.all(workspace, conversation);
      const eligible = rows.length ? new Set(await allowed(workspace)) : null;
      return Map.groupBy(rows.map(({ outgoing, ...row }) =>
        ({ ...row, safety: outgoing || eligible.has(row.mime) ? row.safety : 'quarantined' })), row => row.messageId);
    },
    async read(workspace, conversation, attachment) {
      const file = await lookup.get(workspace, conversation, attachment);
      if (!file || !(file.outgoing || (await allowed(workspace)).includes(file.mime))) return undefined;
      const { outgoing, contentKey, contentSize, ...rest } = file;
      return contentKey ? { ...rest, contentKey, contentSize } : rest;
    },
  };
}
