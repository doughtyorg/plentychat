import { escapeHTML } from './public/article-content.js';

// How much of each earlier message an email reply repeats under the new reply.
export const historyLimit = 20;
const historyBodyLimit = 2_000;
const quoteLimit = 600;

const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
const ink = '#1f2433';
const muted = '#6b7185';
const faint = '#8a90a3';
const rule = '#e4e6ee';
const accent = '#2438bd';

function dateFormat(timeZone) {
  const options = { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: timeZone || 'UTC' });
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  }
}

const clip = (text, size) => text.length > size ? text.slice(0, size).trimEnd() + '…' : text;
const initial = name => (String(name ?? '').trim().match(/\p{L}|\p{N}/u)?.[0] ?? '?').toUpperCase();

// Links bare web addresses after escaping, leaving trailing punctuation outside the link.
function linked(escaped) {
  return escaped.replace(/\bhttps?:\/\/(?:(?!&(?:quot|#39|lt|gt);)[^\s<>"'])+/g, match => {
    const url = match.replace(/[.,;:!?)\]]+$/, '');
    return `<a href="${url}" style="color:${accent};text-decoration:underline">${url}</a>${match.slice(url.length)}`;
  });
}

function paragraphs(text, style) {
  return text.trim().split(/\n\s*\n/).map(block =>
    `<p style="margin:0 0 12px;${style}">${linked(escapeHTML(block.trim())).replaceAll('\n', '<br>')}</p>`).join('');
}

function avatar(name, size, agent) {
  const colors = agent ? `background:${accent};color:#ffffff` : `background:#eceef4;color:#4b5165`;
  return `<td width="${size}" valign="top" style="width:${size}px"><div style="width:${size}px;height:${size}px;` +
    `border-radius:${size / 2}px;${colors};font:700 ${Math.round(size * 0.42)}px/${size}px ${font};text-align:center">` +
    `${escapeHTML(initial(name))}</div></td>`;
}

const attachmentLine = names => names?.length ? 'Attachments: ' + names.join(', ') : '';

/**
 * Builds a support reply the way Intercom-style help desks send one: the new reply first, then the
 * earlier messages of the conversation, newest first. Returns the plain-text and HTML parts.
 *
 * history: [{ sender: 'customer' | 'agent', name, at, body, attachments }], newest first.
 */
export function replyEmail({ body, signature, quote, author, brand, history = [], earlier = false, timeZone, logo = false }) {
  const from = author || brand;
  const when = dateFormat(timeZone);
  const stamp = at => {
    const date = new Date(at);
    return Number.isNaN(date.getTime()) ? '' : when.format(date).replace(/[  ]/g, ' ');
  };
  const items = history.map(item => ({
    ...item, name: item.name || (item.sender === 'agent' ? brand : 'Customer'),
    text: clip(String(item.body ?? '').trim(), historyBodyLimit), time: stamp(item.at),
  }));
  const quoted = quote?.text && clip(String(quote.text).trim(), quoteLimit);

  const text = [
    body.trim(), signature?.trim(),
    quoted && quoted.split(/\r?\n/).map(line => '> ' + line).join('\n'),
    items.length && [
      '---------- Conversation history ----------',
      ...items.map(item => [[item.name, item.time].filter(Boolean).join(' · '), item.text, attachmentLine(item.attachments)]
        .filter(Boolean).join('\n')),
      earlier && 'Earlier messages are not shown.',
    ].filter(Boolean).join('\n\n'),
  ].filter(Boolean).join('\n\n');

  const sender = `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${avatar(from, 36, true)}` +
    `<td style="padding-left:12px;font:14px/1.35 ${font};color:${ink}"><strong>${escapeHTML(from)}</strong>` +
    (author && brand && author !== brand ? `<br><span style="color:${muted}">${escapeHTML(brand)}</span>` : '') +
    '</td></tr></table>';
  const signatureHtml = signature?.trim() || logo
    ? `<tr><td style="padding-top:4px">${signature?.trim() ? paragraphs(signature, `font:14px/1.55 ${font};color:${muted}`) : ''}` +
      (logo ? `<img src="cid:bettercom-support-logo" width="120" alt="${escapeHTML(brand)}" style="display:block;width:120px;max-width:120px;height:auto;border:0">` : '') +
      '</td></tr>'
    : '';
  const quoteHtml = quoted
    ? `<tr><td style="padding-top:12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
      `<td style="border-left:3px solid ${rule};padding:2px 0 2px 12px;font:14px/1.5 ${font};color:${muted}">` +
      (quote.name ? `<div style="font-size:12px;color:${faint};margin-bottom:4px">${escapeHTML(quote.name)} wrote:</div>` : '') +
      `${linked(escapeHTML(quoted)).replaceAll('\n', '<br>')}</td></tr></table></td></tr>`
    : '';
  const historyHtml = items.length
    ? `<tr><td style="padding-top:28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
      `<tr><td style="border-top:1px solid ${rule};padding-top:18px;font:600 12px/1.4 ${font};letter-spacing:0.04em;text-transform:uppercase;color:${faint}">Conversation history</td></tr>` +
      items.map(item => `<tr><td style="padding-top:16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
        avatar(item.name, 28, item.sender === 'agent') +
        `<td valign="top" style="padding-left:10px;font:13px/1.4 ${font};color:${ink}"><strong>${escapeHTML(item.name)}</strong>` +
        (item.time ? `<span style="color:${faint}"> · ${escapeHTML(item.time)}</span>` : '') +
        (item.text ? `<div style="margin-top:4px">${paragraphs(item.text, `font:14px/1.55 ${font};color:#3d4356`)}</div>` : '') +
        (item.attachments?.length ? `<div style="margin:2px 0 0;font:13px/1.5 ${font};color:${muted}">${escapeHTML(attachmentLine(item.attachments))}</div>` : '') +
        '</td></tr></table></td></tr>').join('') +
      (earlier ? `<tr><td style="padding-top:16px;font:13px/1.5 ${font};color:${faint}">Earlier messages are not shown.</td></tr>` : '') +
      '</table></td></tr>'
    : '';

  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"></head>' +
    `<body style="margin:0;padding:0;background:#ffffff">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:24px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">` +
    `<tr><td style="padding-bottom:18px">${sender}</td></tr>` +
    `<tr><td>${paragraphs(body, `font:15px/1.6 ${font};color:${ink}`)}</td></tr>` +
    signatureHtml + quoteHtml + historyHtml +
    '</table></td></tr></table></body></html>';

  return { text, html };
}
