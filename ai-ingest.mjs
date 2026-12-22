import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { parseDocument, DomUtils } from 'htmlparser2';
import { convert as htmlToText } from 'html-to-text';
import { renderArticle } from './public/article-content.js';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_INFLATED_BYTES = 10 * 1024 * 1024;
const STRIPPED_HTML_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'aside', 'iframe', 'form', 'template']);
const PDF_DELIMITERS = new Set(['\0', '\t', '\n', '\f', '\r', ' ', '(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function sha256(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

// Where a link in saved knowledge goes: a web address, an email address, or (in articles) a Help Center
// path, which the runtime shows as a full address. Page anchors and other schemes are dropped.
function knowledgeHref(raw, { baseUrl = null, helpPaths = false } = {}) {
  const value = String(raw || '').trim();
  if (!value || value.startsWith('#')) return null;
  const mail = /^mailto:([^?\s]+)/i.exec(value);
  if (mail) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail[1]) ? 'mailto:' + mail[1] : null;
  if (helpPaths && /^\/help\/[^\s]*$/.test(value)) return value;
  const url = URL.parse(value, baseUrl || undefined);
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  return url.href;
}

// Keep each link as [text](address), so the agent can give customers the page an article or site
// points to. Without it the agent saw "Order a sample pack" but not where to order one.
function linkFormatter(options) {
  return (elem, walk, builder) => {
    const href = knowledgeHref(elem.attribs?.href, options);
    const label = DomUtils.textContent(elem).replace(/\s+/g, ' ').trim();
    if (!href || !label) {
      walk(elem.children, builder);
      return;
    }
    if (href.startsWith('mailto:')) {
      const address = href.slice(7);
      builder.addInline(label.includes(address) ? label : `${label} (${address})`);
      return;
    }
    const target = href.replace(/[()\s]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
    const plain = target.replace(/^https?:\/\//i, '').replace(/\/$/, '');
    if (label === target || label === plain) builder.addInline(target, { noWordTransform: true });
    else builder.addInline(`[${label.replace(/[[\]]/g, ch => (ch === '[' ? '(' : ')'))}](${target})`, { noWordTransform: true });
  };
}

function normalizeText(raw) {
  return String(raw || '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]+/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractHtmlPage(html, baseUrl = null) {
  const doc = parseDocument(String(html || ''));
  const titleNode = DomUtils.findOne(node => node.type === 'tag' && node.name === 'title', doc.children, true);
  const title = titleNode ? DomUtils.textContent(titleNode).replace(/\s+/g, ' ').trim().slice(0, 180) : '';
  const metaDesc = DomUtils.findOne(
    node => node.type === 'tag' && node.name === 'meta' && node.attribs?.name?.toLowerCase() === 'description',
    doc.children,
    true,
  );
  const description = metaDesc?.attribs?.content ? metaDesc.attribs.content.replace(/\s+/g, ' ').trim().slice(0, 500) : '';

  const mainNode = DomUtils.findOne(node => node.type === 'tag' && node.name === 'main', doc.children, true)
    || DomUtils.findOne(node => node.type === 'tag' && node.name === 'article', doc.children, true)
    || DomUtils.findOne(node => node.type === 'tag' && node.name === 'body', doc.children, true)
    || doc;

  const stripBoilerplate = nodes => {
    for (const node of [...(nodes || [])]) {
      if (node.type === 'tag' && STRIPPED_HTML_TAGS.has(node.name)) {
        DomUtils.removeElement(node);
      } else if (node.children?.length) {
        stripBoilerplate(node.children);
      }
    }
  };
  stripBoilerplate(mainNode.children);

  const cleanedHtml = DomUtils.getInnerHTML(mainNode);
  const text = normalizeText(htmlToText(cleanedHtml, {
    wordwrap: false,
    formatters: { knowledgeLink: linkFormatter({ baseUrl }) },
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', format: 'knowledgeLink' },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
    ],
  }));

  return { title, description, text };
}

export function extractArticleText(body) {
  const renderedHtml = renderArticle(String(body || ''));
  if (!renderedHtml.trim()) return '';
  return normalizeText(htmlToText(renderedHtml, {
    wordwrap: false,
    formatters: {
      knowledgeLink: linkFormatter({ helpPaths: true }),
      mdHeading(elem, walk, builder) {
        const level = Math.max(1, Math.min(6, Number(elem.name?.slice(1)) || 1));
        builder.openBlock({ leadingLineBreaks: 2 });
        builder.addInline(`${'#'.repeat(level)} `);
        walk(elem.children, builder);
        builder.closeBlock({ trailingLineBreaks: 2 });
      },
    },
    selectors: [
      { selector: 'img', format: 'skip' },
      { selector: 'a', format: 'knowledgeLink' },
      { selector: 'h1', format: 'mdHeading' },
      { selector: 'h2', format: 'mdHeading' },
      { selector: 'h3', format: 'mdHeading' },
      { selector: 'h4', format: 'mdHeading' },
      { selector: 'h5', format: 'mdHeading' },
      { selector: 'h6', format: 'mdHeading' },
    ],
  }));
}

export function extractCsvText(raw) {
  const input = String(raw || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"' && !cell.trim()) {
      quoted = true;
    } else if (ch === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  if (!rows.length) return '';
  if (rows.length === 1) return rows[0].join(' | ');

  const headers = rows[0];
  return rows.slice(1).map(cols =>
    headers.map((h, idx) => `${h || `col_${idx + 1}`}: ${cols[idx] ?? ''}`).filter(Boolean).join(' | ')
  ).join('\n');
}

function readZipEntry(buffer, targetName) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && buffer.readUInt16LE(i + 20) === buffer.length - i - 22) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) fail(400, 'Invalid DOCX archive.');

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  let pos = cdOffset;

  for (let i = 0; i < totalEntries && pos + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > buffer.length) break;
    const entryName = buffer.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    if (entryName !== targetName) continue;
    if (uncompressedSize > MAX_INFLATED_BYTES || compressedSize > MAX_INFLATED_BYTES) {
      fail(400, 'DOCX document content exceeds the 10 MB limit.');
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      fail(400, 'Corrupt DOCX entry header.');
    }
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart < 0 || dataStart + compressedSize > buffer.length) {
      fail(400, 'Corrupt DOCX entry bounds.');
    }
    const dataSlice = buffer.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) return dataSlice;
    if (method === 8) {
      try {
        return inflateRawSync(dataSlice, { maxOutputLength: MAX_INFLATED_BYTES });
      } catch {
        fail(400, 'Could not decompress DOCX archive.');
      }
    }
    fail(400, 'Unsupported DOCX compression method.');
  }
  return null;
}

export function extractDocxText(buffer) {
  const xmlBuf = readZipEntry(buffer, 'word/document.xml');
  if (!xmlBuf) fail(400, 'Could not find document text inside DOCX file.');
  const doc = parseDocument(xmlBuf.toString('utf8'), { xmlMode: true });
  const paragraphs = [];

  const collectParagraphText = node => {
    if (!node) return '';
    if (node.type === 'text') return node.data;
    if (node.type !== 'tag') return '';
    if (node.name === 'w:del' || node.name === 'w:delText') return '';
    if (node.name === 'w:t') return DomUtils.textContent(node);
    if (node.name === 'w:tab') return '\t';
    if (node.name === 'w:br' || node.name === 'w:cr') return '\n';
    return (node.children || []).map(collectParagraphText).join('');
  };

  for (const p of DomUtils.findAll(node => node.type === 'tag' && node.name === 'w:p', doc.children)) {
    const line = collectParagraphText(p).trim();
    if (line) paragraphs.push(line);
  }
  const text = normalizeText(paragraphs.join('\n\n'));
  if (!text) fail(400, 'The DOCX file did not contain readable text.');
  return text;
}

function decodeUtf16BeHex(hex) {
  const codeUnits = [];
  for (let i = 0; i + 4 <= hex.length; i += 4) {
    const unit = parseInt(hex.slice(i, i + 4), 16);
    if (!Number.isNaN(unit)) codeUnits.push(unit);
  }
  return codeUnits.length ? String.fromCharCode(...codeUnits) : '';
}

function parseCMap(text) {
  const map = new Map();
  if (!text.includes('begincmap') && !text.includes('beginbfchar') && !text.includes('beginbfrange')) return map;
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      const src = pair[1].toLowerCase();
      const decoded = decodeUtf16BeHex(pair[2]);
      if (decoded) map.set(src, decoded);
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const range of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      const start = parseInt(range[1], 16);
      const end = parseInt(range[2], 16);
      const width = range[1].length;
      if (end < start || end - start > 512) continue;
      if (range[3].length > 4) {
        if (start === end) {
          const decoded = decodeUtf16BeHex(range[3]);
          if (decoded) map.set(start.toString(16).padStart(width, '0'), decoded);
        }
        continue;
      }
      let dst = parseInt(range[3], 16);
      for (let code = start; code <= end; code++, dst++) {
        if (dst >= 0 && dst <= 0x10ffff && (dst < 0xd800 || dst > 0xdfff)) {
          map.set(code.toString(16).padStart(width, '0'), String.fromCodePoint(dst));
        }
      }
    }
  }
  return map;
}

function decodePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (next === '\r' || next === '\n') {
      if (next === '\r' && raw[i + 1] === '\n') i++;
    } else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(raw[i + 1] || '')) oct += raw[++i];
      if (/[0-7]/.test(raw[i + 1] || '')) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodePdfHex(hex, cmap) {
  const clean = hex.replace(/\s+/g, '').toLowerCase();
  if (!clean) return '';
  if (cmap.size) {
    let step = 2;
    if (clean.length >= 4 && clean.length % 4 === 0) {
      let hasFour = false;
      let hasTwo = false;
      for (let i = 0; i + 4 <= clean.length; i += 4) {
        if (cmap.has(clean.slice(i, i + 4))) {
          hasFour = true;
          break;
        }
      }
      if (!hasFour) {
        for (let i = 0; i + 2 <= clean.length; i += 2) {
          if (cmap.has(clean.slice(i, i + 2))) {
            hasTwo = true;
            break;
          }
        }
      }
      if (hasFour || (!hasTwo && [...cmap.keys()].some(k => k.length === 4))) step = 4;
    }
    let out = '';
    for (let i = 0; i + step <= clean.length; i += step) {
      const token = clean.slice(i, i + step);
      if (cmap.has(token)) {
        out += cmap.get(token);
      } else {
        const code = parseInt(token, 16);
        if (code >= 9 && (step === 2 || code >= 32)) out += String.fromCharCode(code);
      }
    }
    return out;
  }
  if (clean.startsWith('feff') && clean.length % 4 === 0) {
    let out = '';
    for (let i = 4; i < clean.length; i += 4) {
      const code = parseInt(clean.slice(i, i + 4), 16);
      if (code >= 9) out += String.fromCharCode(code);
    }
    return out;
  }
  let out = '';
  for (let i = 0; i + 2 <= clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 9) out += String.fromCharCode(code);
  }
  return out;
}

function isPdfDelimiter(ch) {
  return !ch || PDF_DELIMITERS.has(ch);
}

function extractPdfOperators(content, cmap) {
  const parts = [];
  let inTextObject = false;
  let dictDepth = 0;
  let lineTokens = [];
  let i = 0;
  const len = content.length;

  while (i < len) {
    const ch = content[i];
    if (ch === '(') {
      let depth = 1;
      let raw = '';
      i++;
      while (i < len && depth > 0) {
        const c = content[i];
        if (c === '\\') {
          raw += c + (content[i + 1] ?? '');
          i += 2;
        } else if (c === '(') {
          depth++;
          raw += c;
          i++;
        } else if (c === ')') {
          depth--;
          if (depth > 0) raw += c;
          i++;
        } else {
          raw += c;
          i++;
        }
      }
      if (inTextObject && dictDepth === 0) lineTokens.push(decodePdfLiteral(raw));
    } else if (ch === '%') {
      while (i < len && content[i] !== '\n' && content[i] !== '\r') i++;
    } else if (ch === '/') {
      i++;
      while (i < len && !PDF_DELIMITERS.has(content[i])) i++;
    } else if (ch === '<' && content[i + 1] === '<') {
      dictDepth++;
      i += 2;
    } else if (ch === '>' && content[i + 1] === '>') {
      dictDepth = Math.max(0, dictDepth - 1);
      i += 2;
    } else if (ch === '<') {
      const end = content.indexOf('>', i + 1);
      if (end !== -1) {
        const hex = content.slice(i + 1, end);
        if (inTextObject && dictDepth === 0 && /^[0-9a-fA-F\s]*$/.test(hex)) {
          lineTokens.push(decodePdfHex(hex, cmap));
        }
        i = end + 1;
      } else {
        i++;
      }
    } else if (dictDepth === 0 && ch === 'B' && content[i + 1] === 'T' && isPdfDelimiter(content[i - 1]) && isPdfDelimiter(content[i + 2])) {
      inTextObject = true;
      dictDepth = 0;
      lineTokens = [];
      i += 2;
    } else if (inTextObject && dictDepth === 0 && ch === 'E' && content[i + 1] === 'T' && isPdfDelimiter(content[i - 1]) && isPdfDelimiter(content[i + 2])) {
      inTextObject = false;
      dictDepth = 0;
      const text = lineTokens.join('').trim();
      if (text) parts.push(text);
      lineTokens = [];
      i += 2;
    } else if (inTextObject && dictDepth === 0 && ((ch === 'T' && (content[i + 1] === 'd' || content[i + 1] === 'D' || content[i + 1] === '*') && isPdfDelimiter(content[i - 1]) && isPdfDelimiter(content[i + 2]))
        || ((ch === '\'' || ch === '"') && isPdfDelimiter(content[i - 1]) && isPdfDelimiter(content[i + 1])))) {
      if (lineTokens.length) lineTokens.push('\n');
      i += ch === 'T' ? 2 : 1;
    } else {
      i++;
    }
  }
  return parts.join('\n\n');
}

export function extractPdfText(buffer) {
  const header = buffer.subarray(0, 16).toString('latin1');
  if (!header.includes('%PDF-')) fail(400, 'Invalid PDF file.');

  const rawLatin = buffer.toString('latin1');
  const decodedStreams = [];
  const cmap = new Map();
  let totalDecodedBytes = 0;

  const streamRegex = /<<([\s\S]{0,4000}?)>>\s*stream\r?\n/g;
  for (const match of rawLatin.matchAll(streamRegex)) {
    const dict = match[1];
    if (/\/Subtype\s*\/Image\b/.test(dict)) continue;
    const start = match.index + match[0].length;
    const end = rawLatin.indexOf('endstream', start);
    if (end === -1) continue;
    let slice = buffer.subarray(start, end);
    while (slice.length && (slice[slice.length - 1] === 0x0a || slice[slice.length - 1] === 0x0d)) {
      slice = slice.subarray(0, slice.length - 1);
    }

    let decodedBuf = null;
    if (/\/FlateDecode\b/.test(dict)) {
      const remaining = MAX_INFLATED_BYTES - totalDecodedBytes;
      if (remaining <= 0) fail(400, 'PDF text content exceeds the 10 MB extraction limit.');
      try {
        decodedBuf = inflateSync(slice, { maxOutputLength: remaining });
      } catch (err) {
        if (err?.code === 'ERR_BUFFER_TOO_LARGE') fail(400, 'PDF text content exceeds the 10 MB extraction limit.');
        continue;
      }
    } else if (!/\/Filter\b/.test(dict)) {
      if (totalDecodedBytes + slice.length > MAX_INFLATED_BYTES) {
        fail(400, 'PDF text content exceeds the 10 MB extraction limit.');
      }
      decodedBuf = slice;
    }
    if (!decodedBuf) continue;
    totalDecodedBytes += decodedBuf.length;
    const decoded = decodedBuf.toString('latin1');
    for (const [k, v] of parseCMap(decoded)) cmap.set(k, v);
    decodedStreams.push(decoded);
  }

  if (!decodedStreams.length) decodedStreams.push(rawLatin);

  const chunks = decodedStreams.map(s => extractPdfOperators(s, cmap)).filter(Boolean);
  const text = normalizeText(chunks.join('\n\n'));
  if (!text) fail(400, 'Could not extract readable text from this PDF (scanned or image-only PDFs are not supported).');
  return text;
}

export function extractFileText({ filename, mimeType = '', buffer }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) fail(400, 'Upload a non-empty file.');
  if (buffer.length > MAX_FILE_BYTES) fail(400, 'Files must be at most 5 MB.');

  const ext = extname(String(filename || '')).toLowerCase();
  const mime = String(mimeType || '').toLowerCase();

  if (ext === '.pdf' || mime === 'application/pdf') {
    return { text: extractPdfText(buffer), title: filename };
  }
  if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return { text: extractDocxText(buffer), title: filename };
  }
  if (ext === '.html' || ext === '.htm' || mime === 'text/html') {
    const page = extractHtmlPage(buffer.toString('utf8'));
    if (!page.text) fail(400, 'The HTML file did not contain readable text.');
    return { text: page.text, title: page.title || filename };
  }
  if (ext === '.csv' || mime === 'text/csv') {
    const text = normalizeText(extractCsvText(buffer.toString('utf8')));
    if (!text) fail(400, 'The CSV file is empty.');
    return { text, title: filename };
  }
  if (['.txt', '.md', '.markdown'].includes(ext) || mime.startsWith('text/plain') || mime === 'text/markdown') {
    const text = normalizeText(buffer.toString('utf8'));
    if (!text) fail(400, 'The text file is empty.');
    return { text, title: filename };
  }
  fail(400, 'Supported file types: .pdf, .docx, .txt, .md, .csv, and .html.');
}

function splitLongParagraph(paragraph, targetChars) {
  if (paragraph.length <= targetChars) return [paragraph];
  const sentences = paragraph.match(/[^.!?\n]+[.!?]*\s*/g) || [paragraph];
  const out = [];
  let current = '';
  for (const sentence of sentences) {
    if (sentence.length > targetChars) {
      if (current.trim()) {
        out.push(current.trim());
        current = '';
      }
      for (let i = 0; i < sentence.length; i += targetChars) {
        out.push(sentence.slice(i, i + targetChars).trim());
      }
      continue;
    }
    if ((current + sentence).length > targetChars && current.trim()) {
      out.push(current.trim());
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

export function chunkDocument({ title = '', content = '', targetChars = 2000, overlapChars = 280 }) {
  const clean = normalizeText(content);
  if (!clean) return [];

  const lines = clean.split('\n');
  const sections = [];
  let activeHeading = title || '';
  let buffer = [];

  for (const line of lines) {
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      if (buffer.length) {
        sections.push({ heading: activeHeading, body: normalizeText(buffer.join('\n')) });
        buffer = [];
      }
      activeHeading = headingMatch[2].trim();
    } else {
      buffer.push(line);
    }
  }
  if (buffer.length) {
    sections.push({ heading: activeHeading, body: normalizeText(buffer.join('\n')) });
  }

  const chunks = [];
  let chunkIndex = 0;

  for (const section of sections) {
    if (!section.body) continue;
    const paragraphs = section.body
      .split(/\n{2,}/)
      .flatMap(p => splitLongParagraph(p.trim(), targetChars))
      .filter(Boolean);

    let current = '';
    for (const para of paragraphs) {
      const candidate = current ? `${current}\n\n${para}` : para;
      if (candidate.length > targetChars && current) {
        chunks.push({
          chunkIndex: chunkIndex++,
          heading: section.heading,
          content: current,
          tokenCount: estimateTokens(current),
        });
        const overlap = overlapChars > 0 ? current.slice(-overlapChars).trimStart() : '';
        const merged = overlap ? `${overlap}\n\n${para}` : para;
        current = merged.length <= targetChars ? merged : para;
      } else {
        current = candidate;
      }
    }
    if (current) {
      chunks.push({
        chunkIndex: chunkIndex++,
        heading: section.heading,
        content: current,
        tokenCount: estimateTokens(current),
      });
    }
  }

  return chunks;
}
