import { isPdf, rasterMimeType } from './chat-attachments.mjs';

// Files a teammate attaches to a public reply. Messenger replies carry images, which the Messenger shows inline, and
// PDFs, which it offers as downloads; email replies also carry the other documents support teams usually send. The
// bytes must match the file's extension.
const totalBytes = 10 * 1024 * 1024;
const maximumFiles = 10;
export const replyAttachmentRequestLimit = Math.ceil(totalBytes * 4 / 3) + 64 * 1024;

const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp']);
const documents = new Map([
  ['pdf', 'application/pdf'],
  ['txt', 'text/plain'],
  ['csv', 'text/csv'],
  ['doc', 'application/msword'],
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xls', 'application/vnd.ms-excel'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['ppt', 'application/vnd.ms-powerpoint'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
]);
const signatures = {
  zip: Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  ole: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
};

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

const startsWith = (bytes, signature) => bytes.length >= signature.length && bytes.subarray(0, signature.length).equals(signature);

/**
 * @param {ReturnType<typeof import('./chat-attachments.mjs').rasterMimeType>} mime
 */
function documentMatches(mime, bytes) {
  if (mime === 'application/pdf') return isPdf(bytes);
  if (mime.startsWith('text/')) return !bytes.includes(0);
  if (mime.includes('openxmlformats')) return startsWith(bytes, signatures.zip);
  return startsWith(bytes, signatures.ole);
}

export const replyAttachmentChannels = new Set(['chat', 'email']);

// Takes the files as the desk sends them ({ filename, data } with base64 data) and returns validated bytes.
export function readReplyAttachments(uploads, channel) {
  if (uploads === undefined || uploads === null) return [];
  if (!Array.isArray(uploads)) fail(400, 'Attach files to the reply.');
  if (!uploads.length) return [];
  if (!replyAttachmentChannels.has(channel)) fail(400, 'Attachments can only be sent in Messenger and email replies.');
  if (uploads.length > maximumFiles) fail(400, 'Attach up to 10 files to a reply.');
  let total = 0;
  return uploads.map(upload => {
    const { filename, data } = upload ?? {};
    if (typeof filename !== 'string' || !filename.trim() || filename.length > 160)
      fail(400, 'Use attachment names of up to 160 characters.');
    const name = filename.trim().replace(/[\/\\"\u0000-\u001f\u007f]/g, '_');
    if (typeof data !== 'string' || !data.length || data.length % 4 !== 0 || data.length > Math.ceil(totalBytes * 4 / 3) ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) fail(400, `${name} could not be read. Attach it again.`);
    const content = Buffer.from(data, 'base64');
    total += content.length;
    if (total > totalBytes) fail(413, 'Attachments can add up to 10 MB per reply.');
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
    if (imageExtensions.has(extension)) {
      // Phones and screenshot tools often save one image format under another's extension, so the bytes decide.
      const mime = rasterMimeType(content);
      if (!mime) fail(400, `${name} isn't a PNG, JPEG, GIF or WebP image of at most 24 megapixels.`);
      return { filename: name, mime, content };
    }
    if (channel === 'chat' && extension !== 'pdf') fail(400, 'Messenger replies can include PDFs and PNG, JPEG, GIF and WebP images.');
    const mime = documents.get(extension);
    if (!mime) fail(400, `${name} can't be attached. Attach images, PDFs, text, CSV, Word, Excel or PowerPoint files.`);
    if (!documentMatches(mime, content)) fail(400, `${name} doesn't look like a valid .${extension} file.`);
    return { filename: name, mime, content };
  });
}
