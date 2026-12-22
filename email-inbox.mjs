import { createHash } from 'node:crypto';
import { simpleParser } from 'mailparser';
import { compile } from 'html-to-text';
import { newMessageId, messageIds } from './mail-identifiers.mjs';
import { emailPattern } from './outbound.mjs';
import { historyLimit, replyEmail } from './email-reply-design.mjs';
import { mayKeepBytes } from './inbound-attachment-safety.mjs';
import { openRelatedEmails } from './related-emails.mjs';

// The largest email taken from a connected mailbox, a teammate's upload or the Cloudflare Worker. Amazon SES has its
// own bound (ses-inbound.mjs).
export const maxMailBytes = 12 * 1024 * 1024;
// The file bytes kept from one email. They are saved in the database, in the transaction that files the email (which
// holds the database's write lock), and moved to the file store moments later; Postgres's driver sends them as hex
// text twice their size. So the total is bounded, and the smallest files are kept first. Files the attachment policy
// can never permit keep no bytes (they are listed as quarantined) and don't count; the type is judged by the name here,
// so a file named as an image that isn't one still counts. Every file left out is named, with its size, at the end of
// the message.
export const keptAttachmentBytes = 25 * 1024 * 1024;
const keptAttachments = 20;
const sizeText = bytes => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB'
  : (bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '') + ' MB';
const fileList = files => [...files.slice(0, 10).map(file => `${file.name} (${sizeText(file.size)})`),
  ...(files.length > 10 ? [`and ${files.length - 10} more`] : [])].join(', ');
const line = (value, size) => String(value || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, size);
const digest = value => createHash('sha256').update(value).digest('hex');
const convertHtml = compile({
  wordwrap: false,
  selectors: [{ selector: 'img', format: 'skip' }],
  limits: { maxInputLength: 500_000, maxDepth: 65 },
});

// Badly nested tags take time that grows with the square of their number, and anyone can send them: text after this many
// tags is left out. Text is cut far beyond the longest message kept.
const mostTags = 15_000;
const longestText = 1_000_000;
function htmlText(html) {
  let end = -1;
  for (let count = 0; count < mostTags; count++) {
    end = html.indexOf('<', end + 1);
    if (end < 0) return convertHtml(html);
  }
  return convertHtml(html.slice(0, end));
}

const parseOptions = { skipImageLinks: true, skipTextToHtml: true, skipHtmlToText: true };

// "On Tue, Dec 1, 2026 at 9:14 AM Acme <help@acme.test> wrote:" and the same line from other mail apps and languages.
const attributionLines = [/^on\b.+\bwrote:$/i, /^le\b.+\ba écrit ?:$/i, /^am\b.+\bschrieb\b.*:$/i, /^el\b.+\bescribió:$/i,
  /^em\b.+\bescreveu:$/i, /^op\b.+\bschreef\b.*:$/i, /^il\b.+\bha scritto:$/i];
const headerField = (line, names) => new RegExp('^\\*?(?:' + names + ')\\*?:\\s*\\S', 'i').test(line.trim());

// Outlook quotes an earlier email under a From/Sent/Subject block instead of "> " lines.
function headerBlock(lines, index) {
  if (!headerField(lines[index], 'from|von|de|van|da')) return false;
  const next = lines.slice(index + 1, index + 6);
  return next.some(line => headerField(line, 'sent|date|gesendet|datum|envoyé|enviado|verzonden|inviato')) &&
    next.some(line => headerField(line, 'subject|betreff|objet|asunto|assunto|onderwerp|oggetto'));
}

// Blank lines and the rules mail apps draw above quoted text.
const separator = line => /^[ \t]*(?:_{5,}[ \t]*|-{5,}.*)?$/.test(line);
// Attribution lines are short. Longer text isn't one, and matching it would take time an email's sender controls.
const longestAttribution = 1_000;

// Removes the earlier conversation that the customer's mail app quoted under their reply. It cuts only a
// trailing block: an attribution line followed by nothing but "> " lines, or an Outlook header block.
// Anyone can send this text, so the work stays proportional to its length whatever it holds.
export function withoutQuotedHistory(text) {
  const lines = text.split('\n');
  const keep = index => {
    let end = index;
    while (end > 1 && separator(lines[end - 1])) end--;
    return lines.slice(0, end).join('\n').trim() || text;
  };
  // From this line on there are only quoted and blank lines, with a quoted one at `lastQuoted` or before.
  let quotedFrom = lines.length;
  let lastQuoted = -1;
  while (quotedFrom > 0 && /^\s*(?:>|$)/.test(lines[quotedFrom - 1])) {
    quotedFrom--;
    if (lastQuoted < 0 && lines[quotedFrom].trim()) lastQuoted = quotedFrom;
  }
  for (let index = 1; index < lines.length; index++) {
    if (lines[index].length <= longestAttribution && /^-{2,}\s*original message\s*-{2,}$/i.test(lines[index].trim())) return keep(index);
    const forwarded = /forwarded message|begin forwarded/i.test(lines.slice(Math.max(0, index - 2), index).join(' '));
    if (!forwarded && headerBlock(lines, index)) return keep(index);
    for (let span = 1; span <= 3 && index + span <= lines.length; span++) {
      if (index + span < quotedFrom || index + span > lastQuoted) continue;
      const attribution = lines.slice(index, index + span).map(part => part.trim()).join(' ');
      if (attribution.length <= longestAttribution && attributionLines.some(pattern => pattern.test(attribution))) return keep(index);
    }
  }
  return text;
}

// A header that appears twice comes as a list.
const peopleIn = field => [field].flat().flatMap(header => header?.value ?? []).flatMap(recipient => recipient.group ?? [recipient]);

function recipientsOf(email) {
  return [...peopleIn(email.to), ...peopleIn(email.cc)]
    .map(recipient => recipient.address?.toLowerCase());
}

// Who an email was addressed to, as its To and Cc say, each address once. The Desk shows them, and a suggested reply is
// told them (reply-suggestions.mjs). An email that names nobody (every recipient was in Bcc) has two empty lists.
const keptRecipients = 50;
function addressed(email) {
  const seen = new Set();
  const list = field => peopleIn(field).flatMap(recipient => {
    const address = line(recipient.address, 255);
    if (address.length > 254 || !emailPattern.test(address) || seen.has(address.toLowerCase())) return [];
    seen.add(address.toLowerCase());
    return [{ name: line(recipient.name, 100), address }];
  }).slice(0, keptRecipients);
  return { to: list(email.to), cc: list(email.cc) };
}

// When the support address is a Google Group and a sender's domain has a strict DMARC policy, Google
// rewrites From to the group itself ("'Pat Lee' via Support" <support@…>) and moves the sender to Reply-To.
function groupSender(email, addresses) {
  const from = email.from?.value?.[0];
  const original = email.replyTo?.value?.flatMap(recipient => recipient.group ?? [recipient]);
  const via = /^(.+?) via \S.*$/.exec(from?.name ?? '');
  if (!via || !addresses.has(from.address?.toLowerCase()) || original?.length !== 1) return null;
  return { address: original[0].address, name: original[0].name || via[1].replace(/^'(.*)'$/, '$1') };
}

// inMailbox: the email came from a connected mailbox, which still has all of it.
function parsedInbound(email, source, mailbox, supportAddresses, inMailbox = false) {
  const addresses = new Set([mailbox, ...supportAddresses].map(value => value.toLowerCase()));
  const sender = groupSender(email, addresses) ?? email.from?.value?.[0];
  const address = line(sender?.address, 255);
  if (!emailPattern.test(address) || address.length > 254 || addresses.has(address.toLowerCase()) ||
      /^multipart\/report\b/i.test(email.headers.get('content-type')?.value || '') ||
      (email.headers.has('auto-submitted') && !/^no(?:$|\s*;)/i.test(String(email.headers.get('auto-submitted'))))) return null;

  const wireId = messageIds(email.messageId).at(-1) ?? null;
  const references = [...new Set([...messageIds(email.inReplyTo).reverse(), ...messageIds(email.references).reverse()])];
  const files = email.attachments.map(attachment => ({ name: line(attachment.filename, 180) || 'Attachment',
    content: attachment.content, size: attachment.content.length }));
  const listed = files.slice(0, keptAttachments);
  const tooLarge = new Set();
  let remaining = keptAttachmentBytes;
  for (const file of listed.filter(file => mayKeepBytes(file.name)).sort((a, b) => a.size - b.size)) {
    if (file.size > remaining) tooLarge.add(file);
    else remaining -= file.size;
  }
  const attachments = listed.filter(file => !tooLarge.has(file)).map(({ name, content }) => ({ name, content }));
  const stillThere = inMailbox ? ' They are still in the connected mailbox.' : '';
  const fileNotes = [
    ...(tooLarge.size ? [`Not kept because this email's files add up to more than the ${sizeText(keptAttachmentBytes)} PlentyChat keeps ` +
      `from one email: ${fileList(listed.filter(file => tooLarge.has(file)))}.${stillThere}`] : []),
    ...(files.length > keptAttachments ? [`Not kept because PlentyChat keeps ${keptAttachments} files from one email: ` +
      `${fileList(files.slice(keptAttachments))}.${stillThere}`] : []),
  ];
  const text = (email.text?.slice(0, longestText).trim() || (email.html ? htmlText(email.html) : '')).replace(/\0/g, '').trim();
  const bodyOf = text => {
    const notes = [];
    if (text.length > 40_000) notes.push(inMailbox ? 'The rest of this email is available in the connected mailbox.'
      : 'The rest of this email was too long to keep.');
    notes.push(...fileNotes);
    return [text.slice(0, 40_000) || (attachments.length ? '' : 'This email has no readable text.'), ...notes].filter(Boolean).join('\n\n');
  };
  const subject = line(email.subject, 240) || '(No subject)';
  // A reply in a known thread is stored without the history its mail app quoted under it; forwards keep everything.
  const reply = references.length && !/^\s*(?:fwd?|fw|wg|tr|rv|doorst)\s*:/i.test(subject) ? withoutQuotedHistory(text) : text;
  const receivedAtAddress = recipientsOf(email).find(value => addresses.has(value)) ?? mailbox;
  return { address, name: line(sender.name, 100) || address, subject,
    wireId, references, ingestKey: digest(address.toLowerCase() + '\0' + (wireId ?? digest(source))),
    body: bodyOf(text), ...(reply !== text && { replyBody: bodyOf(reply) }), attachments, receivedAtAddress,
    recipients: addressed(email) };
}

export async function parseInbound(source, mailbox, supportAddresses = []) {
  return parsedInbound(await simpleParser(source, parseOptions), source, mailbox, supportAddresses, true);
}

export async function parseRoutedInbound(source, mailbox, destination) {
  const email = await simpleParser(source, parseOptions);
  const recipients = recipientsOf(email);
  const sender = email.from?.value?.[0]?.address?.toLowerCase();
  if (sender === 'forwarding-noreply@google.com' && recipients.includes(destination)) {
    const gmailCode = /\(#(\d{5,12})\)\s*$/.exec(email.subject || '')?.[1];
    return { gmailCode };
  }
  if (sender === destination) return {};
  const toSupport = recipients.includes(mailbox);
  return { mail: parsedInbound(email, source, mailbox, []), toSupport, ...(!toSupport && { notice: routedNotice(email) }) };
}

// A message sent straight to the forwarding address, such as a provider's confirmation email.
// Kept short and as plain text so the owner can read any code or link while setting up forwarding.
function routedNotice(email) {
  const text = (email.text?.slice(0, longestText).trim() || (email.html ? htmlText(email.html) : '')).replace(/\0/g, '').trim();
  return { from: line(email.from?.value?.[0]?.address, 254), subject: line(email.subject, 240) || '(No subject)',
    text: text.replace(/\n{3,}/g, '\n\n').slice(0, 2_000) };
}

// The caller must authenticate and authorize the teammate who submits the forward.
export async function parseForwardedInbound(source, mailbox, supportAddresses = []) {
  const wrapper = await simpleParser(source, parseOptions);
  const originals = wrapper.attachments.filter(file => file.contentType === 'message/rfc822');
  if (originals.length !== 1 || !emailPattern.test(wrapper.from?.value?.[0]?.address ?? '')) return null;
  const { content } = originals[0];
  const original = await simpleParser(content, parseOptions);
  if (original.from?.value?.length !== 1) return null;
  return parsedInbound(original, content, mailbox, supportAddresses);
}

/**
 * @param {{ db: import('./db.mjs').Database, transaction: import('./db.mjs').Database['transaction'], contacts: ReturnType<typeof import('./contacts.mjs').openContacts>, outbound: ReturnType<typeof import('./outbound.mjs').openOutbound>, isDeveloper: ReturnType<typeof import('./accounts.mjs').openAccounts>['isDeveloper'], emailSettings: ReturnType<typeof import('./email-channel-settings.mjs').openEmailChannelSettings>, messengerFallback: ReturnType<typeof import('./messenger-email-fallback.mjs').openMessengerEmailFallback>, attachmentSafety: ReturnType<typeof import('./inbound-attachment-safety.mjs').openInboundAttachmentSafety>, createThread: (...args: any[]) => Promise<any>, insertMessage: (...args: any[]) => Promise<any>, appendCustomer: (...args: any[]) => Promise<any>, onInboundMessage: (...args: any[]) => Promise<any>, touch: (...args: any[]) => Promise<any>, markRead: (...args: any[]) => Promise<any> }} options0
 */
export function openEmailInbox({ db, transaction, contacts, outbound, delivery, isDeveloper, emailSettings, messengerFallback, attachmentSafety, createThread, insertMessage, appendCustomer, onInboundMessage, touch, markRead }) {
  const thread = db.prepare(`SELECT c.id, c.workspace_id AS workspaceId, c.contact_id AS contactId, c.status, c.subject, c.assignee_id AS assignee,
    e.address, e.mailbox FROM email_threads e JOIN conversations c ON c.id = e.conversation_id
    WHERE e.workspace_id = ? AND e.conversation_id = ?`);
  const fromMessage = db.prepare('SELECT conversation_id AS id FROM messages WHERE id = ?');
  const previousContact = db.prepare(`SELECT c.contact_id AS id FROM email_threads e JOIN conversations c ON c.id = e.conversation_id
    JOIN contacts p ON p.id = c.contact_id AND (p.token_hash IS NULL OR p.external_id IS NOT NULL)
    WHERE e.workspace_id = ? AND lower(e.address) = lower(?) ORDER BY c.updated_at DESC, c.id DESC LIMIT 1`);
  const findIngested = db.prepare('SELECT 1 FROM email_items WHERE workspace_id = ? AND ingest_key = ?');
  const findParent = db.prepare(`SELECT m.conversation_id AS id, f.message_id IS NOT NULL AS fallback FROM email_items e JOIN messages m ON m.id = e.message_id
    LEFT JOIN messenger_email_fallbacks f ON f.message_id = e.message_id
    WHERE e.workspace_id = ? AND lower(e.address) = lower(?) AND (e.wire_id = ? OR e.provider_id = ?)
      AND (e.state IS NULL OR e.state IN ('sent', 'sending') OR (e.state = 'failed' AND f.message_id IS NULL)) ORDER BY e.message_id DESC LIMIT 1`);
  const linkThread = db.prepare('INSERT INTO email_threads(conversation_id, workspace_id, address, mailbox) VALUES (?, ?, ?, ?)');
  const addItem = db.prepare(`INSERT INTO email_items(message_id, workspace_id, address, wire_id, provider_id, ingest_key, send_key,
    references_json, state, due_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const addReceived = db.prepare(`INSERT INTO email_items(message_id, workspace_id, address, wire_id, ingest_key, references_json, recipients_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const related = openRelatedEmails(db);
  const storeDelivery = db.prepare(`UPDATE email_items SET delivery_from = ?, signature_brand = ?, signature_body = ?, signature_logo_mime = ?, signature_logo = ?
    WHERE message_id = ?`);
  const sourceRun = db.prepare(`SELECT d.run_id AS run FROM outbound_deliveries d JOIN messages m ON m.id = d.message_id
    WHERE d.workspace_id = ? AND d.run_id IS NOT NULL AND m.conversation_id = ? LIMIT 1`);
  const referencesFor = db.prepare(`SELECT COALESCE(e.provider_id, e.wire_id) AS id FROM email_items e JOIN messages m ON m.id = e.message_id
    WHERE m.conversation_id = ? AND (e.state IS NULL OR e.state = 'sent') AND e.wire_id IS NOT NULL ORDER BY m.id DESC LIMIT 25`);
  const targetReference = db.prepare(`SELECT COALESCE(e.provider_id, e.wire_id) AS id, e.references_json AS refs
    FROM email_items e JOIN messages m ON m.id = e.message_id
    WHERE e.workspace_id = ? AND m.conversation_id = ? AND m.id = ? AND e.wire_id IS NOT NULL
      AND (e.state IS NULL OR e.state = 'sent')`);
  const duplicateReply = db.prepare('SELECT 1 FROM email_items WHERE workspace_id = ? AND send_key = ?');
  const initialEmail = db.prepare(`SELECT t.conversation_id AS id, t.address, c.subject, m.body
    FROM email_items e JOIN messages m ON m.id = e.message_id JOIN conversations c ON c.id = m.conversation_id
    JOIN email_threads t ON t.conversation_id = c.id WHERE e.workspace_id = ? AND e.send_key = ?`);
  const nextReply = db.prepare(`SELECT e.message_id AS id, e.workspace_id AS workspace, e.address, e.wire_id AS wireId, e.references_json AS refs,
    e.attempts, e.send_key LIKE 'new:%' AS initial,
    EXISTS(SELECT 1 FROM email_items received JOIN messages rm ON rm.id = received.message_id
      WHERE rm.conversation_id = c.id AND received.ingest_key IS NOT NULL AND lower(received.address) = lower(e.address)) AS customerWrote, t.mailbox AS replyTo, c.subject, m.body, substr(q.body, 1, 600) AS quote,
    e.delivery_from AS senderAddress, e.signature_brand AS brand, e.signature_body AS signature,
    e.signature_logo_mime AS signatureLogoMime, e.signature_logo AS signatureLogo,
    e.signature_logo_key AS signatureLogoKey, e.signature_logo_size AS signatureLogoSize,
    w.name AS workspaceName, w.slug AS workspaceSlug, c.id AS conversationId, f.message_id IS NOT NULL AS fallback
    FROM email_items e JOIN messages m ON m.id = e.message_id
    JOIN conversations c ON c.id = m.conversation_id JOIN email_threads t ON t.conversation_id = c.id JOIN workspaces w ON w.id = c.workspace_id
    LEFT JOIN messages q ON q.id = m.reply_to_message_id AND q.conversation_id = m.conversation_id AND q.sender <> 'note'
    LEFT JOIN messenger_email_fallbacks f ON f.message_id = e.message_id
    WHERE e.state = 'queued' AND e.due_at <= ? ORDER BY e.due_at, e.message_id LIMIT 1`);
  const replyContext = db.prepare(`SELECT COALESCE(ap.alias, au.name) AS author,
    CASE WHEN q.sender = 'agent' THEN COALESCE(qp.alias, qu.name) ELSE p.name END AS quoteName,
    (SELECT json_extract(o.schedule, '$.timezone') FROM office_hours o WHERE o.workspace_id = c.workspace_id AND o.team_scope = 0) AS timeZone
    FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN contacts p ON p.id = c.contact_id
    LEFT JOIN users au ON au.id = m.author_id
    LEFT JOIN messenger_agent_profiles ap ON ap.workspace_id = c.workspace_id AND ap.user_id = m.author_id
    LEFT JOIN messages q ON q.id = m.reply_to_message_id AND q.conversation_id = m.conversation_id
    LEFT JOIN users qu ON qu.id = q.author_id
    LEFT JOIN messenger_agent_profiles qp ON qp.workspace_id = c.workspace_id AND qp.user_id = q.author_id
    WHERE m.id = ?`);
  // Earlier public messages the customer has seen, newest first: no notes, and no replies that never went out.
  const replyHistory = db.prepare(`SELECT m.sender, m.body, m.created_at AS at,
    CASE WHEN m.sender = 'agent' THEN COALESCE(profile.alias, u.name) ELSE p.name END AS name,
    (SELECT json_group_array(a.name) FROM email_attachments a WHERE a.message_id = m.id) AS attachments
    FROM messages m JOIN conversations c ON c.id = m.conversation_id LEFT JOIN contacts p ON p.id = c.contact_id
    LEFT JOIN users u ON u.id = m.author_id
    LEFT JOIN messenger_agent_profiles profile ON profile.workspace_id = c.workspace_id AND profile.user_id = m.author_id
    LEFT JOIN email_items e ON e.message_id = m.id
    JOIN messages reply ON reply.id = ? AND reply.conversation_id = m.conversation_id
    WHERE m.conversation_id = ? AND (m.created_at, m.id) < (reply.created_at, reply.id) AND m.sender IN ('customer', 'agent')
      AND (e.message_id IS NULL OR e.state IS NULL OR e.state = 'sent')
    ORDER BY m.created_at DESC, m.id DESC LIMIT ?`);
  const addOutgoingFile = db.prepare(`INSERT INTO email_attachments(message_id, name, content, safety_state, detected_type, received_size)
    VALUES (?, ?, ?, 'permitted', ?, ?)`);
  // Files already moved to the file store come back with their key; the sender reads them (file-store.mjs).
  const outgoingFiles = db.prepare(`SELECT name, content, content_key AS contentKey, content_size AS contentSize, detected_type AS mime
    FROM email_attachments WHERE message_id = ? ORDER BY id`);
  const markSending = db.prepare("UPDATE email_items SET state = 'sending', attempts = attempts + 1 WHERE message_id = ?");
  const cancelQueued = db.prepare("DELETE FROM email_items WHERE message_id = ? AND state = 'queued'");
  const finish = db.prepare('UPDATE email_items SET state = ?, due_at = ?, provider_id = ?, issue = ? WHERE message_id = ?');
  const recover = db.prepare(`UPDATE email_items SET state = 'failed', issue = 'Delivery was interrupted. Check your email provider.'
    WHERE state = 'sending'`);
  const getCursor = db.prepare('SELECT uid_validity AS validity, uid FROM mailbox_cursors WHERE workspace_id = ? AND mailbox_key = ?');
  const setCursor = db.prepare(`INSERT INTO mailbox_cursors(workspace_id, mailbox_key, uid_validity, uid) VALUES (?, ?, ?, ?)
    ON CONFLICT(workspace_id, mailbox_key) DO UPDATE SET uid_validity = excluded.uid_validity, uid = excluded.uid`);

  async function contactFor(workspace, mail, now) {
    const matches = await contacts.matchingEmail(workspace, mail.address);
    if (matches.length === 1) return matches[0];
    return (await previousContact.get(workspace, mail.address))?.id ||
      contacts.createContact(workspace, { name: mail.name, email: mail.address, customerSince: now, metadata: { role: 'Lead' } });
  }

  async function create(workspace, contact, address, mailbox, subject, now) {
    const id = await createThread(workspace, contact, subject, 'open', null, now, 'email');
    await linkThread.run(id, workspace, address, mailbox);
    return id;
  }

  async function match(workspace, mail, mailbox, now) { return transaction(async () => {
    for (const ref of mail.references) {
      const parent = await findParent.get(workspace, mail.address, ref, ref);
      if (parent) {
        if (parent.fallback && !(await messengerFallback.acceptReply(workspace, parent.id, mail.address))) continue;
        return thread.get(workspace, parent.id);
      }
      const prior = await outbound.emailParent(workspace, mail.address, ref);
      if (!prior) continue;
      if (prior.message !== null) return thread.get(workspace, (await fromMessage.get(prior.message)).id);
      const id = await create(workspace, prior.contact, prior.address, mailbox, prior.subject, now);
      const sentAt = prior.sentAt ? new Date(prior.sentAt).toISOString() : now;
      const message = await insertMessage(id, 'agent', null, prior.body, sentAt);
      await addItem.run(message, workspace, prior.address, prior.wireId, prior.providerId, null, null, '[]', 'sent', null);
      await outbound.linkEmail(prior.id, message);
      return thread.get(workspace, id);
    }
    return null;
  }); }

  async function ingest(workspace, mailbox, mail, received = new Date()) {
    if ((await isDeveloper(workspace))) return;
    if (!mail) return null;
    return transaction(async () => {
      if ((await findIngested.get(workspace, mail.ingestKey))) return null;
      const now = received.toISOString();
      const receivedAt = mail.receivedAtAddress ?? mailbox;
      const existing = await match(workspace, mail, receivedAt, now);
      const id = existing?.id || (await create(workspace, await contactFor(workspace, mail, now), mail.address, receivedAt, mail.subject, now));
      const sequenceRun = existing && (await sourceRun.get(workspace, id))?.run;
      const message = existing
        ? (await appendCustomer(existing, mail.replyBody ?? mail.body, now, { sequenceRun, stop: Boolean(sequenceRun), channel: 'email' }))
        : (await insertMessage(id, 'customer', null, mail.body, now));
      await addReceived.run(message, workspace, mail.address, mail.wireId, mail.ingestKey, JSON.stringify([...mail.references].reverse()),
        mail.recipients ? JSON.stringify(mail.recipients) : null);
      await related.link(workspace, id, mail.references);
      await attachmentSafety.ingest(workspace, message, mail.attachments);
      if (!existing) await onInboundMessage(workspace, id, message, mail.body, 'email', now);
      return id;
    });
  }

  async function snapshotDelivery(message, { from, brand, signature, signatureLogoMime, signatureLogo }) {
    await storeDelivery.run(from, brand, signature, signatureLogoMime, signatureLogo, message);
  }

  // Runs inside the Inbox transaction so a queued email and its timeline message are written together.
  // files are already validated by readReplyAttachments.
  async function reply(workspace, id, user, body, requestId, replyToMessageId, files = []) {
    if ((await isDeveloper(workspace))) throw Object.assign(new Error('Email delivery is disabled in developer workspaces.'), { status: 409 });
    const record = await thread.get(workspace, id);
    if (delivery.emailMode === 'unavailable' || !delivery.emailMode)
      throw Object.assign(new Error('Connect an SMTP sender before replying to email.'), { status: 409 });
    const key = requestId ? id + ':' + user + ':' + requestId : null;
    if (key && (await duplicateReply.get(workspace, key))) return;
    const now = Date.now();
    const date = new Date(now).toISOString();
    const parent = replyToMessageId === undefined ? null : (await targetReference.get(workspace, id, replyToMessageId));
    if (replyToMessageId !== undefined && !parent)
      throw Object.assign(new Error('That email has no available reply reference.'), { status: 400 });
    const refs = parent ? [...JSON.parse(parent.refs).filter(ref => ref !== parent.id), parent.id].slice(-25)
      : [...new Set((await referencesFor.all(id)).reverse().map(row => row.id))];
    const message = await insertMessage(id, 'agent', user, body, date);
    const sender = await emailSettings.snapshot(workspace, record.mailbox);
    await addItem.run(message, workspace, record.address, newMessageId(sender.from || delivery.from), null, null, key, JSON.stringify(refs), 'queued', now);
    for (const file of files) await addOutgoingFile.run(message, file.filename, file.content, file.mime, file.content.length);
    await snapshotDelivery(message, sender);
    await touch(record.status, record.assignee, date, id);
    await markRead(id, user, message);
    return message;
  }

  async function startQueued(workspace, actor, { address, name, subject, body, requestId }, mailbox) { return transaction(async () => {
    if ((await isDeveloper(workspace))) throw Object.assign(new Error('Email delivery is disabled in developer workspaces.'), { status: 409 });
    if (!mailbox || delivery.emailMode === 'unavailable' || !delivery.emailMode)
      throw Object.assign(new Error('Connect an email sender before starting an email conversation.'), { status: 409 });
    const key = 'new:' + actor + ':' + requestId;
    const previous = await initialEmail.get(workspace, key);
    if (previous) {
      if (previous.address !== address || previous.subject !== subject || previous.body !== body)
        throw Object.assign(new Error('This conversation request identifier already belongs to a different email.'), { status: 409 });
      return previous.id;
    }
    const matches = await contacts.matchingEmail(workspace, address);
    if (matches.length > 1) throw Object.assign(new Error('Multiple contacts use this address. Resolve the duplicate before sending.'), { status: 409 });
    const now = new Date().toISOString();
    const contact = matches[0] ?? (await contacts.createContact(workspace, { name: name || address, email: address, customerSince: now, metadata: { role: 'Lead' } }));
    const id = await create(workspace, contact, address, mailbox, subject, now);
    const message = await insertMessage(id, 'agent', actor, body, now);
    await addItem.run(message, workspace, address, newMessageId(delivery.from), null, null, key, '[]', 'queued', Date.parse(now));
    await snapshotDelivery(message, await emailSettings.snapshot(workspace, mailbox, { initial: true }));
    await markRead(id, actor, message);
    return id;
  }); }

  async function claimReply(now, origin = 'http://localhost') {
    // The email queue asks every second: it reads first, and takes the database's write lock only for a reply to send.
    if (!(await nextReply.get(now))) return null;
    return transaction(async () => {
      for (let checked = 0; checked < 20; checked++) {
        const job = await nextReply.get(now);
        if (!job) return null;
        if (job.fallback && !(await messengerFallback.canDeliver(job.workspace, job.conversationId, job.address, job.id))) {
          await cancelQueued.run(job.id);
          continue;
        }
        await markSending.run(job.id);
        if (job.fallback) {
          const link = new URL(`/help/${job.workspaceSlug}/messenger-email/${job.conversationId}`, origin);
          const body = `Support replied in Messenger. Open your signed-in Messenger session to view the reply:\n${link.href}\n\nYou can also reply directly to this email to continue.`;
          return { ...job, from: null, body, references: [], attempts: job.attempts + 1, subject: 'New reply from ' + job.workspaceName };
        }
        const context = await replyContext.get(job.id);
        const history = await replyHistory.all(job.id, job.conversationId, historyLimit + 1);
        const brand = job.brand || job.workspaceName;
        const { text, html } = replyEmail({
          body: job.body, signature: job.signature, author: context?.author, brand,
          quote: job.quote && { name: context?.quoteName, text: job.quote }, timeZone: context?.timeZone,
          history: history.slice(0, historyLimit).map(item => ({ ...item, attachments: JSON.parse(item.attachments) })),
          earlier: history.length > historyLimit, logo: Boolean(job.signatureLogo && job.signatureLogoMime),
        });
        // "Alex from Acme", the way Intercom names a teammate's reply; automated replies keep the brand alone.
        const fromName = context?.author && context.author !== brand ? context.author + ' from ' + brand : brand;
        const files = await outgoingFiles.all(job.id);
        return { ...job, from: job.senderAddress, fromName, body: text, html, references: JSON.parse(job.refs), attempts: job.attempts + 1,
          subject: job.initial || /^re\s*:/i.test(job.subject) ? job.subject : 'Re: ' + job.subject,
          ...(files.length && { files }) };
      }
      return null;
    });
  }

  async function finishReply(job, error, now, providerId) { return transaction(async () => {
    const code = Number(error?.responseCode);
    if (!error) await finish.run('sent', null, providerId, null, job.id);
    else if (error.mailLimit) await finish.run('failed', null, null, error.message, job.id);
    else if (code >= 400 && code < 500 && job.attempts < 3)
      await finish.run('queued', now + job.attempts * 30_000, null, null, job.id);
    else await finish.run('failed', null, null, code >= 400 && code < 600 ? 'Mail server response ' + code + '.' :
      'Mail delivery could not be confirmed.', job.id);
  }); }

  return {
    ingest, start: (...args) => transaction(async () => startQueued(...args)), startQueued, reply, claimReply, finishReply,
    thread: (workspace, id) => thread.get(workspace, id),
    attachment: attachmentSafety.attachment,
    related: related.list,
    recover: () => recover.run(),
    cursor: (workspace, key) => getCursor.get(workspace, key),
    advance: (workspace, key, validity, uid) => setCursor.run(workspace, key, validity, uid),
  };
}
