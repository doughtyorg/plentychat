import { AsyncLocalStorage } from 'node:async_hooks';
import { setImmediate as yieldToServer } from 'node:timers/promises';
import { compile } from 'html-to-text';
import { sanitizeArticleBody } from './article-html.mjs';
import { helpCustomColor, helpLocalePattern, helpPath, isRichArticle, richArticleBody, richArticleHTML } from './public/article-content.js';
import { replyTextLimit } from './public/reply-limits.js';
import { eventName, parseEvent } from './events.mjs';
import { rasterMimeType } from './chat-attachments.mjs';
import { sha256 } from './file-store.mjs';
import { createIntercomClient } from './intercom-client.mjs';
import { emailPattern } from './outbound.mjs';
import { historicalEventBundleType, mixpanelEventRepairType, openMixpanelEventRepair, validateMixpanelEventRepair } from './mixpanel-event-repair.mjs';
import { mapInOrder, someInOrder, filterInOrder, findInOrder } from './in-order.mjs';

const MAX_WARNINGS = 200;
const MAX_CSV_BYTES = 10 * 1024 * 1024;
const MAX_CSV_ROWS = 20_000;
const CONVERSATION_DETAIL_CONCURRENCY = 32;
const CONTACT_CATCHUP_CONCURRENCY = 8;
const EVENT_CATCHUP_READ_CONCURRENCY = 3;
const EVENT_CATCHUP_MAX_CONTACT_HISTORY = 8_000;
const EVENT_CATCHUP_MAX_PAGE_HISTORY = 32_000;

const CATCHUP_MESSAGE_LIMIT = 64 * 1024;
const CONVERSATION_WRITE_BATCH_BYTES = 4 * 1024 * 1024;
const ATTACHMENT_DOWNLOAD_BATCH_SIZE = 36;
const ATTACHMENT_QUEUE_PAGE_SIZE = 144;
const ATTACHMENT_WRITE_BATCH_SIZE = 36;
const ATTACHMENT_WRITE_BATCH_BYTES = 24 * 1024 * 1024;
const ATTACHMENT_DOWNLOAD_BYTES = 3 * 1024 * 1024;
const EMAIL_RE = /^[^\s@,;<>()[\]"\\]+@[^\s@,;<>()[\]"\\]+\.[^\s@.,;<>()[\]"\\]+$/u;
const BUILTIN_SEGMENTS = new Map([
  ['new', 'new'],
  ['active', 'active'],
  ['all users', 'all-users'],
  ['all-users', 'all-users'],
  ['users', 'all-users'],
  ['all leads', 'all-leads'],
  ['all-leads', 'all-leads'],
  ['leads', 'all-leads'],
]);
const BUILTIN_SEGMENT_IDS = new Set(BUILTIN_SEGMENTS.values());
const EDITABLE_BUILTIN_SEGMENTS = new Map([
  ['active', 'Active segment (seen in the last 30 days)'],
  ['new', 'New segment (signed up today)'],
]);
const SEGMENT_TAG_PREFIX = 'Intercom segment: ';

const htmlConverter = compile({
  wordwrap: false,
  selectors: [
    { selector: 'img', format: 'skip' },
    { selector: 'a', options: { hideLinkHrefIfSameAsText: true } },
  ],
  limits: { maxInputLength: 500_000, maxDepth: 65 },
});

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

/**
 * @param {(...args: any[]) => Promise<any>} callback
 */
async function mapConcurrent(items, concurrency, callback) {
  let next = 0;
  let failed = false;
  const results = new Array(items.length);
  const outcomes = await Promise.allSettled(Array.from({ length: Math.min(items.length, concurrency) }, async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await callback(items[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  const failure = outcomes.find(outcome => outcome.status === 'rejected');
  if (failure) throw failure.reason;
  return results;
}

async function* readAhead(iterable) {
  const iterator = iterable[Symbol.asyncIterator]();
  const getNext = () => iterator.next().then(result => ({ result }), error => ({ error }));
  let next = getNext();
  try {
    while (true) {
      const { result, error } = await next;
      if (error) throw error;
      if (result.done) return;
      next = getNext();
      yield result.value;
    }
  } finally {
    await iterator.return?.();
  }
}

/**
 * @param {ReturnType<typeof import('./intercom-client.mjs').createIntercomClient>['searchUpdatedConversations']} search
 */
async function* completeUpdatedSearch(search, from, before, project) {
  const pages = [];
  const totals = new Set();
  let count = 0;
  let incomplete = false;
  try {
    for await (const { items, total } of search(from, before)) {
      if (total !== null) totals.add(total);
      count += items.length;
      pages.push({ items: project ? items.map(project) : items });
    }
  } catch (error) {
    if (!error.incompleteSearch) throw error;
    incomplete = true;
  }
  if (!incomplete && [...totals].every(total => total === count)) {
    yield* pages;
    return;
  }
  if (before - from <= 1) {
    fail(502, 'Intercom did not return all records for one second of the catch-up. Keep this window open until the missing interval has been reconciled.');
  }
  const midpoint = from + Math.floor((before - from) / 2);
  yield* completeUpdatedSearch(search, from, midpoint, project);
  yield* completeUpdatedSearch(search, midpoint, before, project);
}

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const cleanKey = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const listFrom = (value, key) => Array.isArray(value) ? value
  : Array.isArray(value?.data) ? value.data
    : Array.isArray(value?.[key]) ? value[key] : [];

// Intercom HTML-escapes segment names in API responses ("Trials &amp; pilots").
const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(text) {
  return String(text).replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (match, dec, hex, named) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    return NAMED_ENTITIES[named.toLowerCase()] ?? match;
  });
}

function segmentMemberRefs(entry) {
  for (const key of ['contact_ids', 'contactIds', 'contacts', 'members']) {
    if (Array.isArray(entry[key])) return entry[key];
    if (Array.isArray(entry[key]?.data)) return entry[key].data;
  }
  return null;
}

export function toIsoTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  let ms = NaN;
  if (typeof value === 'number' && Number.isFinite(value)) {
    ms = value > 1e11 ? value : value * 1000;
  } else if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{9,13}$/.test(trimmed)) {
      const num = Number(trimmed);
      ms = trimmed.length >= 12 ? num : num * 1000;
    } else {
      ms = Date.parse(trimmed);
    }
  }
  if (!Number.isFinite(ms) || ms < Date.UTC(1970, 0, 1) || ms > Date.UTC(9999, 0, 1)) return null;
  return new Date(ms).toISOString();
}

export function toDateString(value) {
  if (typeof value === 'string' && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value.trim())) {
    const date = new Date(value.trim() + 'T00:00:00Z');
    if (!Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value.trim()) return value.trim();
  }
  const iso = toIsoTimestamp(value);
  return iso ? iso.slice(0, 10) : null;
}

export function normalizeLocale(raw, fallback = 'en') {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  const cleaned = raw.trim().toLowerCase().replace(/_/g, '-');
  if (helpLocalePattern.test(cleaned)) return cleaned;
  const base = cleaned.split('-')[0];
  return helpLocalePattern.test(base) ? base : fallback;
}

export function sanitizeUrl(raw, allowBareDomain = false) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  const candidate = allowBareDomain && !/^https?:\/\//i.test(trimmed) && /^[a-z0-9.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(trimmed)
    ? 'https://' + trimmed
    : trimmed;
  const parsed = URL.parse(candidate);
  if (!parsed || !['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
  return parsed.href;
}

function extractIntercomAvatarUrl(value) {
  if (typeof value === 'string') return sanitizeUrl(value);
  if (isRecord(value)) {
    if (typeof value.image_url === 'string') return sanitizeUrl(value.image_url);
    if (typeof value.url === 'string') return sanitizeUrl(value.url);
    if (isRecord(value.avatar)) return extractIntercomAvatarUrl(value.avatar);
  }
  return null;
}

function isDefaultIntercomAvatarUrl(url) {
  return typeof url === 'string' && /\/assets\/default-avatars\//i.test(url);
}

export function convertIntercomPlaceholders(input) {
  if (typeof input !== 'string' || !input) return '';
  let text = input;
  // Intercom Macro API XML attribute syntax: <attribute key="user.first_name" default="there"/>
  text = text.replace(/<attribute\b[^>]*\bkey=["']([^"']+)["'][^>]*\/?>/gi, (match, rawKey) => {
    const mapped = mapPlaceholderKey(rawKey);
    return mapped ?? match;
  });
  // Intercom Liquid / mustache placeholders: {{ user.first_name | fallback: "there" }} or {{ first_name }}
  text = text.replace(/\{\{\s*([a-zA-Z0-9_.-]+)(?:\s*\|[^}]*)?\s*\}\}/g, (match, rawKey) => {
    const mapped = mapPlaceholderKey(rawKey);
    return mapped ?? match;
  });
  return text;
}

function mapPlaceholderKey(rawKey) {
  const key = String(rawKey ?? '').trim().toLowerCase();
  if (['user.first_name', 'contact.first_name', 'first_name', 'lead.first_name'].includes(key)) return '{{first_name}}';
  if (['user.name', 'contact.name', 'lead.name', 'name', 'customer.name', 'customer_name'].includes(key)) return '{{customer_name}}';
  if (['admin.name', 'admin.first_name', 'teammate.name', 'agent.name', 'agent_name'].includes(key)) return '{{agent_name}}';
  if (['app.name', 'workspace.name', 'company.app_name', 'workspace_name'].includes(key)) return '{{workspace_name}}';
  return null;
}

export function htmlToPlainText(raw, maxLength = 4000, convertPlaceholders = false) {
  if (typeof raw !== 'string') return { text: '', truncated: false };
  const prepared = convertPlaceholders ? convertIntercomPlaceholders(raw) : raw;
  const hasHtml = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i.test(prepared);
  return cleanPlainText(hasHtml ? htmlConverter(prepared) : prepared, maxLength);
}

function cleanPlainText(raw, maxLength) {
  if (typeof raw !== 'string') return { text: '', truncated: false };
  const text = raw.replace(/\0/g, '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length <= maxLength) return { text, truncated: false };
  const suffix = '… [truncated]';
  return { text: text.slice(0, Math.max(0, maxLength - suffix.length)).trimEnd() + suffix, truncated: true };
}

function slugify(value, fallback = 'intercom-help') {
  const slug = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);
  return slug || fallback;
}

function fieldKeySlug(value, fallback = 'field') {
  const clean = String(value ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const prefixed = clean && /^[a-z]/.test(clean) ? clean : `${fallback}_${clean || '1'}`;
  return prefixed.slice(0, 38);
}

function hexColor(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim().replace(/^#/, '');
  if (/^[\da-f]{6}$/i.test(raw)) return '#' + raw.toLowerCase();
  if (/^[\da-f]{3}$/i.test(raw)) return '#' + [...raw.toLowerCase()].map(digit => digit + digit).join('');
  return null;
}

const rgb = hex => hex.slice(1).match(/../g).map(pair => Number.parseInt(pair, 16));

function helpFontFor(names) {
  const text = names.filter(name => typeof name === 'string').join(' ').toLowerCase();
  if (!text.trim()) return null;
  if (/verdana|tahoma|geneva|trebuchet/.test(text)) return 'humanist';
  if (/georgia|times|merriweather|playfair|lora|garamond|baskerville|caslon|crimson/.test(text) ||
    (/serif/.test(text) && !/sans[\s-]?serif/.test(text))) return 'serif';
  if (/sans|system|inter\b|helvetica|arial|roboto|lato|segoe/.test(text)) return 'system';
  return null;
}

function themeText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\0\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  return text ? text.slice(0, maxLength) : null;
}

/**
 * @param {ReturnType<typeof import('./public/article-content.js').richArticleHTML>} html
 */
function nextData(html) {
  const match = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

// Accepts a public Intercom Help Center page, its __NEXT_DATA__ object, or the theme object a JSON bundle carries.
/**
 * @param {ReturnType<typeof import('./public/article-content.js').richArticleHTML>} source
 */
export function intercomHelpCenterTheme(source) {
  let theme = typeof source === 'string' ? nextData(source) : source;
  if (isRecord(theme?.props?.pageProps)) theme = theme.props.pageProps;
  if (isRecord(theme?.theme)) theme = theme.theme;
  if (!isRecord(theme)) return null;
  const options = isRecord(theme.customizationOptions) ? theme.customizationOptions : {};
  const font = isRecord(options.global?.font) ? options.global.font : {};
  const color = hexColor(theme.color);
  const logo = typeof theme.logo === 'string' && /^https?:\/\//i.test(theme.logo) ? theme.logo : null;
  const result = {
    color,
    headerColor: hexColor(options.header?.backgroundColor) ?? color,
    logo,
    headline: themeText(theme.headline, 110),
    subheadline: themeText(theme.subheadline, 400),
    font: helpFontFor([font.secondary, font.primary]),
  };
  return Object.values(result).some(Boolean) ? result : null;
}

// Dark Messenger surfaces need a lighter action color than a deep brand color to keep links readable.
function darkModeAction(hex) {
  const channels = rgb(hex);
  const brightness = (channels[0] * 299 + channels[1] * 587 + channels[2] * 114) / 255_000;
  if (brightness >= 0.45) return hex;
  return '#' + channels.map(value => Math.round(value + (255 - value) * 0.45).toString(16).padStart(2, '0')).join('');
}

export function parseCsvTable(source) {
  if (typeof source !== 'string' || !source.trim()) fail(400, 'Upload a non-empty CSV file.');
  if (Buffer.byteLength(source) > MAX_CSV_BYTES) fail(400, 'Choose a CSV file smaller than 10 MB.');
  const csv = source.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let closed = false;

  function finishCell() {
    row.push(cell);
    cell = '';
    closed = false;
  }
  function finishRow() {
    finishCell();
    if (row.some(value => value.trim() !== '')) rows.push(row);
    if (rows.length > MAX_CSV_ROWS + 1) fail(400, 'CSV files can contain up to 20,000 rows.');
    row = [];
  }

  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (csv[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',') {
      finishCell();
    } else if (ch === '\n' || ch === '\r') {
      finishRow();
      if (ch === '\r' && csv[i + 1] === '\n') i++;
    } else if (!closed && ch === '"' && !cell.length) {
      quoted = true;
    } else {
      cell += ch;
    }
  }
  if (quoted) fail(400, 'A CSV field is missing its closing quote.');
  if (row.length || cell || closed) finishRow();
  if (rows.length < 2) fail(400, 'Include a header row and at least one data row.');
  const headers = rows[0].map(h => h.trim());
  const normalizedHeaders = headers.map(h => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return rows.slice(1).map(values => {
    const record = {};
    for (let i = 0; i < normalizedHeaders.length; i++) {
      if (normalizedHeaders[i]) record[normalizedHeaders[i]] = (values[i] ?? '').trim();
    }
    return record;
  });
}

export function parseIntercomCsvToBundle(csvText, csvKind = 'auto', usageCsv) {
  const records = parseCsvTable(csvText);
  const sample = records[0] ?? {};
  const keys = new Set(Object.keys(sample));

  const looksLikeSeries = csvKind === 'series' || (csvKind === 'auto' && (
    keys.has('series_id') || keys.has('series_title') || keys.has('series_name') ||
    keys.has('content_id') || keys.has('content_title') || keys.has('message_type') || keys.has('content_type')
  ));

  const looksLikeMacros = csvKind === 'macros' || (csvKind === 'auto' && !looksLikeSeries && (
    keys.has('macro_name') || keys.has('macro_id') || keys.has('body_text') || keys.has('plain_text') ||
    keys.has('body_plain_text') || keys.has('body_markdown') || keys.has('body_html') || keys.has('markdown') ||
    ((keys.has('name') || keys.has('title')) && ['body', 'text', 'html', 'content'].some(key => keys.has(key)))
  ));

  if (looksLikeMacros) {
    const usageByRow = usageCsv === undefined ? null : matchMacroUsageRows(records, usageCsv);
    const macroUsage = new Map();
    const macros = records.map((row, index) => {
      const macro = {
        ...row,
        id: row.macro_id || row.id || `csv-macro-${index + 1}`,
        name: row.macro_name || row.title || row.name || `Saved reply ${index + 1}`,
        body_text: row.body_text || row.body_plain_text || row.plain_text || row.body_markdown || row.markdown || row.text || row.content || '',
        body: row.body_html || row.html || row.body || '',
      };
      if (usageByRow?.has(row)) macroUsage.set(macro, usageByRow.get(row));
      return macro;
    });
    return { source: 'intercom-csv', macros, ...(usageByRow && { macroUsage }) };
  }

  if (usageCsv !== undefined) fail(400, 'Upload the macro usage CSV alongside a macro content CSV.');
  if (looksLikeSeries) {
    const bySeries = new Map();
    const standalone = [];
    for (const [index, row] of records.entries()) {
      const seriesTitle = row.series_title || row.series_name || row.sequence_name || '';
      const seriesId = row.series_id || row.sequence_id || (seriesTitle ? slugify(seriesTitle, `series-${index + 1}`) : '');
      const contentTitle = row.content_title || row.message_name || row.title || row.name || `Message ${index + 1}`;
      const contentType = (row.content_type || row.message_type || row.channel || 'email').toLowerCase();
      const isEmail = contentType.includes('email') || Boolean(row.subject);
      const subject = row.subject || contentTitle;
      const body = row.body_text || row.body || row.message || row.content || `[Imported from Intercom: ${contentTitle} — paste message copy before going live]`;
      const contentId = row.content_id || row.message_id || row.id || `row-${index + 1}`;

      if (seriesId || seriesTitle) {
        const key = seriesId || seriesTitle;
        if (!bySeries.has(key)) {
          bySeries.set(key, {
            id: key,
            name: seriesTitle || `Intercom Series ${key}`,
            trigger: { kind: 'segment', target: row.audience || row.segment || 'all-users' },
            steps: [],
            _seenSteps: new Set(),
          });
        }
        const seq = bySeries.get(key);
        const stepKey = `${contentId}:${contentTitle}:${isEmail ? 'email' : 'message'}`;
        if (!seq._seenSteps.has(stepKey) && seq.steps.length < 20) {
          seq._seenSteps.add(stepKey);
          seq.steps.push(isEmail
            ? { kind: 'email', subject: subject.slice(0, 160), body }
            : { kind: 'message', body });
        }
      } else {
        standalone.push({
          id: contentId,
          name: contentTitle,
          channel: isEmail ? 'email' : 'in-app',
          subject: isEmail ? subject : '',
          body,
        });
      }
    }
    const sequences = [...bySeries.values()].map(({ _seenSteps, ...seq }) => seq);
    return { source: 'intercom-csv', sequences, outbound: standalone };
  }

  fail(400, 'Could not recognize this CSV format. Upload an Intercom Macros CSV export or an Intercom Series / Outbound Content CSV export.');
}

const personalMacroVisibility = new Set(['personal', 'private', 'myself', 'myself_only', 'only_me', 'only_myself', 'only_you', 'owner_only']);
const sharedMacroVisibility = new Set(['everyone', 'shared', 'all', 'all_teammates', 'specific_teams', 'team', 'teams', 'team_only']);
const identityText = value => typeof value === 'string' ? value.trim() : '';
const sourceOwnerId = value => Number.isSafeInteger(value) ? String(value) : identityText(value);

function macroOwners(macro) {
  const owners = [macro.owner, macro.created_by, macro.admin, macro.author, macro.teammate]
    .filter(value => isRecord(value) || sourceOwnerId(value));
  for (const id of [macro.owner_id, macro.owner_admin_id, macro.admin_id, macro.created_by_id, macro.author_id, macro.teammate_id]) {
    if (sourceOwnerId(id)) owners.push({ id });
  }
  const name = identityText(macro.owner_name || macro.created_by_name);
  const email = identityText(macro.owner_email || macro.created_by_email);
  const username = identityText(macro.owner_username || macro.created_by_username);
  if (name || email || username) owners.push({ name, email, username });
  return owners;
}

function macroVisibility(macro, hasOwner) {
  const values = [macro.visible_to, macro.visibility].filter(value => value != null && value !== '')
    .map(value => typeof value === 'string' ? cleanKey(value).replace(/[\s-]+/g, '_') : 'unsupported').filter(Boolean);
  if (values.some(value => personalMacroVisibility.has(value)) || [macro.is_personal, macro.is_private].some(value =>
    value === true || value === 1 || ['true', 'yes', '1'].includes(identityText(value).toLowerCase()))) return 'personal';
  if (!values.length) return hasOwner || Object.hasOwn(macro, 'visible_to') || Object.hasOwn(macro, 'visibility') ? null : 'shared';
  return values.every(value => sharedMacroVisibility.has(value)) ? 'shared' : null;
}

function macroUsageRow(row) {
  const created = row.created_at || row.date_created || '';
  const timestamp = toIsoTimestamp(created);
  return {
    row,
    id: row.macro_id || row.id || '',
    title: cleanKey(row.macro_name || row.title || row.name),
    personal: macroVisibility(row, false) === 'personal',
    created,
    day: timestamp?.slice(0, 10),
    time: timestamp && (/\d:\d|^\d{9,13}$/.test(created) ? timestamp : null),
  };
}

function matchMacroUsageRows(content, usageCsv) {
  if (!['visible_to', 'visibility', 'is_personal', 'is_private'].some(key => Object.hasOwn(content[0], key)))
    fail(400, 'The macro content CSV needs a visibility column when you also upload a usage CSV.');
  const usage = parseCsvTable(usageCsv);
  const headers = usage[0];
  if (!['title', 'name', 'macro_name'].some(key => Object.hasOwn(headers, key)) ||
      !['owner', 'owner_name', 'owner_email', 'owner_username'].some(key => Object.hasOwn(headers, key)) ||
      !['visibility', 'visible_to'].some(key => Object.hasOwn(headers, key)))
    fail(400, 'The macro usage CSV needs Title (or Name), Owner, and Visibility columns.');

  const sourceRows = content.map(macroUsageRow);
  const usageRows = usage.map(macroUsageRow);
  const contentIds = Map.groupBy(sourceRows.filter(row => row.id), row => row.id);
  const usageIds = Map.groupBy(usageRows.filter(row => row.id), row => row.id);
  const results = new Map();
  const unmatched = 'no matching personal macro was found in the usage CSV';
  const ambiguous = 'multiple rows could match in the content or usage CSV';

  function recordMatch(sources, candidates) {
    const source = sources[0];
    const candidate = candidates[0];
    let match = { reason: unmatched };
    if (candidates.length && (sources.length !== 1 || candidates.length !== 1 ||
      contentIds.get(source.id)?.length > 1 || usageIds.get(candidate.id)?.length > 1))
      match = { reason: ambiguous };
    else if (candidate?.personal && (!candidate.id || !source.id || candidate.id === source.id)) {
      const owners = macroOwners(candidate.row);
      match = owners.length ? { owners } : { reason: 'the matching row in the usage CSV has no owner' };
    }
    for (const item of sources) if (item.personal) results.set(item.row, match);
  }

  // Reserve rows with a shared ID before matching titles, including conflicts that require review.
  for (const [id, sources] of contentIds) {
    if (usageIds.has(id)) recordMatch(sources, usageIds.get(id));
  }

  const contentTitles = Map.groupBy(sourceRows.filter(row => row.personal && row.title && !usageIds.has(row.id)), row => row.title);
  const usageTitles = Map.groupBy(usageRows.filter(row => row.personal && row.title && !contentIds.has(row.id)), row => row.title);
  for (const [title, sources] of contentTitles) {
    const candidates = usageTitles.get(title) ?? [];
    if (sources.length === 1 && candidates.length === 1) {
      const [source] = sources;
      const [candidate] = candidates;
      const datesAgree = !source.created || !candidate.created || (source.day && candidate.day
        ? source.day === candidate.day && (!source.time || !candidate.time || source.time === candidate.time)
        : source.created === candidate.created);
      recordMatch(sources, datesAgree ? candidates : []);
    } else if (!candidates.length || [...sources, ...candidates].some(row => !row.day)) {
      recordMatch(sources, candidates);
    } else {
      const candidatesByDay = Map.groupBy(candidates, row => row.day);
      for (const [day, onDay] of Map.groupBy(sources, row => row.day)) {
        const usageOnDay = candidatesByDay.get(day) ?? [];
        if ([...onDay, ...usageOnDay].every(row => row.time)) {
          const candidatesByTime = Map.groupBy(usageOnDay, row => row.time);
          for (const [time, atTime] of Map.groupBy(onDay, row => row.time))
            recordMatch(atTime, candidatesByTime.get(time) ?? []);
        } else recordMatch(onDay, usageOnDay);
      }
    }
  }
  return results;
}

function matchMacroOwners(teammates, admins) {
  const usernames = new Map();
  const emails = new Map();
  const legacyEmailHandles = new Map();
  const names = new Map();
  for (const { id, name, username, email } of teammates) {
    const handle = cleanKey(username);
    usernames.set(handle, [id]);
    if (email) emails.set(cleanKey(email), [id]);
    else legacyEmailHandles.set(handle, [id]);
    const key = cleanKey(name);
    if (!names.has(key)) names.set(key, []);
    names.get(key).push(id);
  }
  return owners => {
    const matches = [];
    function matchHandle(value) {
      if (value) matches.push(usernames.get(cleanKey(value)) ?? []);
    }
    function matchIdentity({ name, email, username }) {
      matchHandle(identityText(username).replace(/^@/, ''));
      const address = identityText(email);
      if (EMAIL_RE.test(address))
        matches.push(emails.get(cleanKey(address)) ?? legacyEmailHandles.get(cleanKey(address.split('@')[0])) ?? []);
      else if (address) matches.push([]);
      if (identityText(name)) matches.push(names.get(cleanKey(name)) ?? []);
    }
    for (const owner of owners) {
      if (isRecord(owner)) matchIdentity(owner);
      const ref = sourceOwnerId(isRecord(owner) ? owner.id : owner);
      const admin = admins.get(ref);
      if (admin) matchIdentity(admin);
      else if (!isRecord(owner) && !/^\d+$/.test(ref)) {
        if (EMAIL_RE.test(ref)) matchIdentity({ email: ref });
        else if (ref.startsWith('@')) matchHandle(ref.slice(1));
        else {
          const key = cleanKey(ref);
          const users = [...new Set([...(usernames.get(key) ?? []), ...(names.get(key) ?? [])])];
          matches.push(users);
        }
      }
    }
    const agreed = matches[0]?.filter(id => matches.every(users => users.includes(id)));
    return agreed?.length === 1 ? agreed[0] : null;
  };
}

/**
 * @param {ReturnType<typeof import('./events.mjs').parseEvent>} input
 */
export function normalizeIntercomBundle(input) {
  if (!isRecord(input)) fail(400, 'Provide a valid JSON object.');
  const bundle = {
    source: typeof input.source === 'string' && input.source.trim() ? input.source.trim().slice(0, 60) : 'intercom',
    admins: [],
    teams: [],
    tags: [],
    data_attributes: [],
    companies: [],
    contacts: [],
    events: [],
    segments: [],
    conversations: [],
    help_centers: [],
    collections: [],
    sections: [],
    articles: [],
    internal_articles: [],
    macros: [],
    sequences: [],
    outbound: [],
    workflows: [],
    ticket_types: [],
    tickets: [],
  };

  // Detect raw single-resource Intercom REST API response dumps
  const listType = typeof input.type === 'string' ? input.type.toLowerCase() : '';
  if (listType === 'conversation.list' && Array.isArray(input.conversations)) {
    bundle.conversations = input.conversations;
    return bundle;
  }
  if (listType === 'conversation' && input.id) {
    bundle.conversations = [input];
    return bundle;
  }
  if (listType === 'contact.list' || (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'contact')) {
    bundle.contacts = input.data ?? input.contacts ?? [];
    return bundle;
  }
  if (listType === 'company.list' || (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'company')) {
    bundle.companies = input.data ?? input.companies ?? [];
    return bundle;
  }
  if (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'article') {
    bundle.articles = input.data;
    return bundle;
  }
  if (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'internal_article') {
    bundle.internal_articles = input.data;
    return bundle;
  }
  if (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'collection') {
    bundle.collections = input.data;
    return bundle;
  }
  if (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'macro') {
    bundle.macros = input.data;
    bundle.admins = Array.isArray(input.admins) ? input.admins : input.admins?.data ?? [];
    return bundle;
  }
  if (listType === 'tag.list' || (listType === 'list' && Array.isArray(input.data) && input.data[0]?.type === 'tag')) {
    bundle.tags = input.data ?? input.tags ?? [];
    return bundle;
  }
  if (listType === 'team.list' && Array.isArray(input.teams)) {
    bundle.teams = input.teams;
    return bundle;
  }

  const pickArray = (...keys) => {
    for (const key of keys) {
      if (Array.isArray(input[key])) return input[key];
      if (isRecord(input[key]) && Array.isArray(input[key].data)) return input[key].data;
    }
    return [];
  };

  bundle.admins = pickArray('admins');
  bundle.teams = pickArray('teams');
  bundle.tags = pickArray('tags');
  bundle.data_attributes = pickArray('data_attributes', 'dataAttributes', 'attributes');
  bundle.companies = pickArray('companies');
  bundle.contacts = pickArray('contacts', 'users', 'leads');
  bundle.events = pickArray('events', 'contact_events', 'contactEvents');
  bundle.segments = pickArray('segments');
  bundle.conversations = pickArray('conversations');
  bundle.help_centers = pickArray('help_centers', 'helpCenters');
  bundle.collections = pickArray('collections');
  bundle.sections = pickArray('sections');
  bundle.articles = pickArray('articles');
  bundle.internal_articles = pickArray('internal_articles', 'internalArticles');
  bundle.macros = pickArray('macros', 'saved_replies', 'savedReplies');
  bundle.sequences = pickArray('sequences', 'series');
  bundle.outbound = pickArray('outbound', 'campaigns', 'messages');
  bundle.workflows = pickArray('workflows');
  bundle.ticket_types = pickArray('ticket_types', 'ticketTypes');
  bundle.tickets = pickArray('tickets');

  return bundle;
}

const DEFAULT_SELECTION = Object.freeze({
  teammateAvatars: true,
  teams: true,
  tags: true,
  attributes: true,
  companies: true,
  contacts: true,
  contactNotes: false,
  contactEvents: true,
  segments: true,
  conversations: true,
  knowledgeBase: true,
  internalArticles: true,
  macros: true,
  sequences: true,
  outbound: true,
  workflows: true,
  tickets: true,
  branding: true,
});

function normalizeSelection(input) {
  const result = { ...DEFAULT_SELECTION };
  if (isRecord(input)) {
    for (const key of Object.keys(result)) {
      if (typeof input[key] === 'boolean') result[key] = input[key];
    }
  }
  return result;
}

// What the record being imported has changed outside the database (see recordJournal). It follows the async call
// chain, so records imported at the same time (the import reads conversations eight at a time) keep their own.
const recording = new AsyncLocalStorage();

// A Map whose changes the record being imported records.
class RecordedMap extends Map {
  set(key, value) {
    recording.getStore()?.push([this, key, this.has(key), super.get(key)]);
    return super.set(key, value);
  }
  delete(key) {
    if (this.has(key)) recording.getStore()?.push([this, key, true, super.get(key)]);
    return super.delete(key);
  }
}

// An import summary whose changes the record being imported records: counts as amounts added, so undoing one
// record leaves what records beside it counted; list items it added; other values as they were.
function recordedSummary(summary) {
  const proxies = new WeakMap();
  const wrap = target => {
    if (!proxies.has(target)) {
      proxies.set(target, new Proxy(target, {
        get(object, key) {
          const value = Reflect.get(object, key);
          return value && typeof value === 'object' ? wrap(value) : value;
        },
        set(object, key, value) {
          const entries = recording.getStore();
          const old = object[key];
          if (!entries || (Array.isArray(object) && key === 'length')) {
            // A list's length follows its items.
          } else if (Array.isArray(object)) entries.push([object, key, 'item', value]);
          else if (typeof old === 'number' && typeof value === 'number') entries.push([object, key, 'add', value - old]);
          else entries.push([object, key, Object.hasOwn(object, key) ? 'set' : 'delete', old]);
          return Reflect.set(object, key, value);
        },
      }));
    }
    return proxies.get(target);
  };
  return wrap(summary);
}

function undoRecorded(entries) {
  for (const [target, key, change, value] of entries.reverse()) {
    if (target instanceof RecordedMap) {
      if (change) Map.prototype.set.call(target, key, value);
      else Map.prototype.delete.call(target, key);
    } else if (change === 'add') target[key] -= value;
    else if (change === 'item') {
      const index = target.lastIndexOf(value);
      if (index >= 0) target.splice(index, 1);
    } else if (change === 'set') target[key] = value;
    else delete target[key];
  }
  entries.length = 0;
}

/**
 * Imports one record at a time through db.attempt. When a record fails and the database undoes its rows (a savepoint
 * on Postgres, and on SQLite under tests), what it changed in the maps made by `map()` and in `summary` is undone
 * too, so later records don't point at rows that are gone. Where the database keeps a failed record's rows
 * (production SQLite), the maps keep them as well.
 * @param {import('./db.mjs').Database} db
 * @param {Record<string, any>} summary
 */
export function recordJournal(db, summary) {
  return {
    /** The summary to count in: changed through it, counts are undone with a record. */
    summary: recordedSummary(summary),
    /** @returns {Map<any, any>} */
    map: () => new RecordedMap(),
    /** @template T @param {() => Promise<T>} work @returns {Promise<T>} */
    async attempt(work) {
      const outer = recording.getStore();
      const entries = [];
      try {
        return await recording.run(entries, () => db.attempt(work, () => undoRecorded(entries)));
      } finally {
        // A record inside another one is undone with it.
        outer?.push(...entries);
      }
    },
  };
}

function emptyCounts() {
  const bucket = () => ({ created: 0, updated: 0, skipped: 0, failed: 0 });
  return {
    teammateAvatars: bucket(),
    teams: bucket(),
    tags: bucket(),
    attributes: bucket(),
    companies: bucket(),
    contacts: bucket(),
    contactNotes: bucket(),
    events: bucket(),
    segments: bucket(),
    segmentMembers: { ...bucket(), removed: 0 },
    conversations: bucket(),
    messages: bucket(),
    attachments: bucket(),
    helpCenters: bucket(),
    collections: bucket(),
    articles: bucket(),
    articleImages: bucket(),
    internalArticles: bucket(),
    redirects: bucket(),
    savedReplies: { ...bucket(), unmatchedOwners: 0 },
    sequences: bucket(),
    outbound: bucket(),
    workflows: bucket(),
    ticketTypes: bucket(),
    tickets: bucket(),
    helpCenterBranding: bucket(),
    messengerBranding: bucket(),
  };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ accounts: ReturnType<typeof import('./accounts.mjs').openAccounts>, userAvatars: ReturnType<typeof import('./user-avatars.mjs').openUserAvatars>, contacts: ReturnType<typeof import('./contacts.mjs').openContacts>, contactSearch: ReturnType<typeof import('./contact-search.mjs').openContactSearch>, companies: ReturnType<typeof import('./companies.mjs').openCompanies>, inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, conversationTags: ReturnType<typeof import('./conversation-tags.mjs').openConversationTags>, conversationFields: ReturnType<typeof import('./conversation-fields.mjs').openConversationFields>, knowledge: ReturnType<typeof import('./knowledge.mjs').openKnowledge>, messengerBrands: ReturnType<typeof import('./messenger-brands.mjs').openMessengerBrands>, savedReplies: ReturnType<typeof import('./saved-replies.mjs').openSavedReplies>, sequences: ReturnType<typeof import('./sequences.mjs').openSequences>, outbound: ReturnType<typeof import('./outbound.mjs').openOutbound>, tickets: ReturnType<typeof import('./tickets.mjs').openTickets>, chatAttachments: ReturnType<typeof import('./chat-attachments.mjs').openChatAttachments>, workflows: ReturnType<typeof import('./workflows.mjs').openWorkflows>, createThread: (...args: any[]) => Promise<any>, insertMessage: (...args: any[]) => Promise<any>, mask: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction>['text'], audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'], onProgress: (...args: any[]) => Promise<any> }} deps
 */
export async function openIntercomImport(db, transaction, deps) {
  const {
    accounts,
    userAvatars = null,
    contacts,
    contactSearch,
    companies,
    inboxTeams,
    conversationTags,
    conversationFields,
    knowledge,
    messengerBrands,
    savedReplies,
    sequences,
    outbound,
    tickets,
    chatAttachments,
    workflows,
    createThread,
    insertMessage,
    mask,
    audit,
    apiBaseOverride = null,
    scrollBusyWaitMs = undefined,
    onProgress = () => {},
    // The address a workspace's team replies from by email, or null when it has none.
    mailbox: mailboxOf = () => null,
  } = deps;

  const repairMixpanelEvents = openMixpanelEventRepair(db, transaction);
  const insertJob = db.prepare(`INSERT INTO intercom_import_jobs
    (workspace_id, actor_id, mode, source_label, region, state, phase, selected, summary, warnings, started_at)
    VALUES (?, ?, ?, ?, ?, 'running', 'starting', ?, ?, '[]', ?) RETURNING id`);
  const updateJob = db.prepare(`UPDATE intercom_import_jobs
    SET state = ?, phase = ?, summary = ?, warnings = ?, error = ?, finished_at = ?
    WHERE workspace_id = ? AND id = ?`);
  const getJob = db.prepare(`SELECT j.id, j.workspace_id AS workspaceId, j.actor_id AS actorId, u.name AS actorName,
    j.mode, j.source_label AS sourceLabel, j.region, j.state, j.phase, j.selected, j.summary, j.warnings, j.error,
    j.started_at AS startedAt, j.finished_at AS finishedAt
    FROM intercom_import_jobs j LEFT JOIN users u ON u.id = j.actor_id
    WHERE j.workspace_id = ? AND j.id = ?`);
  const listJobs = db.prepare(`SELECT j.id, j.workspace_id AS workspaceId, j.actor_id AS actorId, u.name AS actorName,
    j.mode, j.source_label AS sourceLabel, j.region, j.state, j.phase, j.selected, j.summary, j.warnings, j.error,
    j.started_at AS startedAt, j.finished_at AS finishedAt
    FROM intercom_import_jobs j LEFT JOIN users u ON u.id = j.actor_id
    WHERE j.workspace_id = ? ORDER BY j.id DESC LIMIT 20`);
  const runningJobForWorkspace = db.prepare(`SELECT id FROM intercom_import_jobs WHERE workspace_id = ? AND state = 'running' LIMIT 1`);
  const failStaleJobs = db.prepare(`UPDATE intercom_import_jobs
    SET state = 'failed', phase = 'interrupted', error = 'Import was interrupted by a server restart. Run it again to resume safely.', finished_at = ?
    WHERE state = 'running'`);

  const findRecord = db.prepare(`SELECT local_id AS localId, updated_at AS updatedAt FROM intercom_import_records
    WHERE workspace_id = ? AND source_key = ? AND entity_type = ? AND external_id = ?`);
  const clearUnlistedProvisional = db.prepare(`DELETE FROM intercom_import_records
    WHERE workspace_id = ? AND source_key = ? AND entity_type = 'provisional_unlisted_events' AND external_id = ?`);
  const upsertRecord = db.prepare(`INSERT INTO intercom_import_records
    (workspace_id, source_key, entity_type, external_id, local_id, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, source_key, entity_type, external_id) DO UPDATE SET local_id = excluded.local_id, updated_at = excluded.updated_at`);

  // Direct helpers for conversation metadata, historical_cases badge, ratings, and timestamped contact notes
  const upsertHistoricalCase = db.prepare(`INSERT INTO historical_cases(workspace_id, source, external_id, conversation_id)
    VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, source, external_id) DO NOTHING`);
  const updateConvMeta = db.prepare(`UPDATE conversations SET status = ?, priority = ?, team_id = ?, assignee_id = ?, snoozed_until = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ?`);
  const findThreadAlias = db.prepare('SELECT survivor_id AS id FROM conversation_merges WHERE workspace_id = ? AND previous_id = ?');
  const findHistoricalConversation = db.prepare(`SELECT h.id AS caseId, c.id, c.contact_id AS contactId, c.status
    FROM historical_cases h JOIN conversations c ON c.workspace_id = h.workspace_id AND c.id = h.conversation_id
    WHERE h.workspace_id = ? AND h.source = 'intercom' AND h.external_id = ?`);
  const recordHistoricalMessage = db.prepare(`INSERT INTO historical_messages(case_id, external_id, message_id)
    VALUES (?, ?, ?) ON CONFLICT DO NOTHING`);
  const clearHistoricalNotification = db.prepare(`DELETE FROM inbox_notification_events
    WHERE workspace_id = ? AND conversation_id = ? AND message_id = ? AND kind = 'message'`);
  const messageBelongsTo = db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id = ?');
  const expandImportedMessage = db.prepare('UPDATE messages SET body = ? WHERE conversation_id = ? AND id = ? AND body = ?');
  const importedMessageBodyAt = db.prepare('SELECT body FROM messages WHERE conversation_id = ? AND id = ?');
  const advanceThreadActivity = db.prepare('UPDATE conversations SET updated_at = ? WHERE workspace_id = ? AND id = ? AND updated_at < ?');
  const latestTeammateReply = db.prepare(`SELECT created_at AS at FROM messages
    WHERE conversation_id = ? AND sender = 'agent' AND author_id IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 1`);
  const lastQueuedAttachment = db.prepare(`SELECT COALESCE(MAX(id), 0) AS id FROM intercom_import_attachments
    WHERE workspace_id = ? AND source_key = ?`);
  const hasImportedConversations = db.prepare(`SELECT 1 FROM intercom_import_records
    WHERE workspace_id = ? AND source_key = ? AND entity_type = 'conversation' LIMIT 1`);
  const addStatusHistory = db.prepare(`INSERT INTO conversation_status_history(conversation_id, actor_id, status, occurred_at) VALUES (?, ?, ?, ?)`);
  const hasRating = db.prepare('SELECT 1 FROM conversation_ratings WHERE conversation_id = ?');
  const upsertRating = db.prepare(`INSERT INTO conversation_ratings(conversation_id, score, feedback, rated_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(conversation_id) DO UPDATE SET score = excluded.score, feedback = excluded.feedback, rated_at = excluded.rated_at`);
  const insertContactNote = db.prepare(`INSERT INTO contact_notes(workspace_id, contact_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id`);
  const findConversationById = db.prepare(`SELECT id, contact_id AS contactId, status, priority, team_id AS teamId, assignee_id AS assigneeId, updated_at AS updatedAt
    FROM conversations WHERE workspace_id = ? AND id = ?`);
  const findSequenceRow = db.prepare(`SELECT id, name, state, revision FROM sequences WHERE workspace_id = ? AND id = ?`);
  const findSequenceByName = db.prepare(`SELECT id, name, state, revision FROM sequences WHERE workspace_id = ? AND name = ? COLLATE NOCASE`);
  const findOutboundByName = db.prepare(`SELECT id, name, revision, queued_at AS queuedAt FROM outbound_messages WHERE workspace_id = ? AND name = ? COLLATE NOCASE AND deleted_at IS NULL`);
  const findSavedReplyByTitle = db.prepare(`SELECT id FROM saved_replies WHERE workspace_id = ? AND owner_id IS ? AND title = ? COLLATE NOCASE`);
  const macroOwnerAccounts = db.prepare(`SELECT u.id, u.username, u.name, u.email, m.seat
    FROM users u JOIN active_memberships m ON m.user_id = u.id WHERE m.workspace_id = ?`);
  const findMappedSavedReply = db.prepare(`SELECT id, title, owner_id AS ownerId FROM saved_replies WHERE workspace_id = ? AND id = ?`);
  const findTicketRow = db.prepare(`SELECT id, revision, state, type_id AS typeId FROM tickets WHERE workspace_id = ? AND id = ?`);
  const updateTicketTimestamps = db.prepare(`UPDATE tickets SET created_at = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`);
  const insertTicketDirect = db.prepare(`INSERT INTO tickets
    (workspace_id, type_id, conversation_id, contact_id, tracker_id, title, state, values_json, visibility, author_id, created_at, updated_at, team_id, assignee_id)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const insertTicketHistory = db.prepare(`INSERT INTO ticket_history (workspace_id, ticket_id, actor_id, kind, detail, happened_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const insertTicketSnapshot = db.prepare(`INSERT INTO ticket_lifecycle (workspace_id, ticket_id, state, state_label, state_group, team_id, team_name, assignee_id, assignee_name, happened_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const upsertRedirect = db.prepare(`INSERT INTO kb_redirects(workspace_id, center_id, source_path, article_id)
    VALUES (?, ?, ?, ?) ON CONFLICT(center_id, source_path) DO NOTHING RETURNING id`);
  const upsertCollectionRedirect = db.prepare(`INSERT INTO kb_collection_redirects(workspace_id, center_id, source_path, collection_id)
    VALUES (?, ?, ?, ?) ON CONFLICT(center_id, source_path) DO NOTHING RETURNING id`);
  const insertContactEvent = db.prepare(`INSERT INTO contact_events (workspace_id, contact_id, event_name, occurred_at, source, metadata, imported)
    VALUES (?, ?, ?, ?, 'server', ?, 1) ON CONFLICT (workspace_id, contact_id, event_name, occurred_at) DO NOTHING`);
  const matchingEventId = db.prepare('SELECT id FROM contact_events WHERE workspace_id = ? AND contact_id = ? AND event_name = ? AND occurred_at = ?');
  const listedEvents = db.prepare(`SELECT COUNT(*) AS total FROM contact_events e
    WHERE e.workspace_id = ? AND contact_id = ? AND event_name = ? AND occurred_at <= ?
      AND (? IS NULL OR EXISTS (
        SELECT 1 FROM intercom_import_records r
        WHERE r.workspace_id = e.workspace_id AND r.source_key = ? AND r.entity_type = 'contact_event'
          AND r.external_id = CAST(e.id AS TEXT)))`);
  const hasUnverifiedEvent = db.prepare(`SELECT 1 FROM contact_events e
    WHERE e.workspace_id = ? AND e.contact_id = ? AND e.event_name = ? AND e.occurred_at <= ? AND e.imported = 1
      AND NOT EXISTS (SELECT 1 FROM intercom_import_records r
        WHERE r.workspace_id = e.workspace_id AND r.source_key = ? AND r.entity_type = 'contact_event'
          AND r.external_id = CAST(e.id AS TEXT)) LIMIT 1`);
  const latestImportedEvent = db.prepare(`SELECT MAX(e.occurred_at) AS at FROM contact_events e
    WHERE e.workspace_id = ? AND e.contact_id = ? AND e.event_name = ?
      AND (e.imported = 1 OR EXISTS (SELECT 1 FROM intercom_import_records r
        WHERE r.workspace_id = e.workspace_id AND r.source_key = ? AND r.entity_type = 'contact_event'
          AND r.external_id = CAST(e.id AS TEXT)))`);
  const saveUnlistedEvents = db.prepare(`INSERT INTO contact_event_unlisted(workspace_id, contact_id, event_name, occurrences)
    VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id, contact_id, event_name) DO UPDATE SET occurrences = excluded.occurrences`);
  const readUnlistedEvents = db.prepare('SELECT occurrences FROM contact_event_unlisted WHERE workspace_id = ? AND contact_id = ? AND event_name = ?');
  const hasUnlistedEvents = db.prepare('SELECT 1 FROM contact_event_unlisted WHERE workspace_id = ? AND contact_id = ? LIMIT 1');
  const pendingUnlistedEstimate = db.prepare(`SELECT 1 FROM intercom_import_records
    WHERE workspace_id = ? AND source_key = ? AND entity_type = 'provisional_unlisted_events'
      AND external_id LIKE ? LIMIT 1`);
  const clearUnlistedEvents = db.prepare('DELETE FROM contact_event_unlisted WHERE workspace_id = ? AND contact_id = ? AND event_name = ?');
  const contactUserId = db.prepare(`SELECT p.external_id AS externalId,
    (p.token_hash IS NOT NULL OR (p.external_id IS NULL AND EXISTS (
      SELECT 1 FROM event_visitors v WHERE v.workspace_id = p.workspace_id AND v.contact_id = p.id
    ))) AS guestAccessible
    FROM contacts p WHERE p.workspace_id = ? AND p.id = ?`);
  const contactsWithEmail = db.prepare(`SELECT id FROM contacts WHERE workspace_id = ? AND email = ? COLLATE NOCASE
    AND (token_hash IS NULL OR external_id IS NOT NULL)
    AND merged_into IS NULL ORDER BY id LIMIT 100`);
  // The Intercom contact an import first linked to a PlentyChat contact.
  const survivingContact = db.prepare(`WITH RECURSIVE chain(id, merged_into) AS (
    SELECT id, merged_into FROM contacts WHERE workspace_id = ? AND id = ?
    UNION
    SELECT p.id, p.merged_into FROM contacts p JOIN chain ON p.id = chain.merged_into WHERE p.workspace_id = ?
  ) SELECT id FROM chain WHERE merged_into IS NULL`);
  const contactOwner = db.prepare(`SELECT external_id AS externalId FROM intercom_import_records
    WHERE workspace_id = ? AND entity_type = 'contact' AND local_id = ? AND source_key = ? ORDER BY rowid LIMIT 1`);
  const companyOwner = db.prepare(`SELECT external_id AS externalId FROM intercom_import_records
    WHERE workspace_id = ? AND source_key = ? AND entity_type = 'company' AND local_id = ? ORDER BY rowid LIMIT 1`);
  const hasOtherImportedIdentity = db.prepare(`WITH RECURSIVE related(id) AS (
    SELECT id FROM contacts WHERE workspace_id = ? AND id = ?
    UNION
    SELECT c.id FROM related r CROSS JOIN contacts c INDEXED BY contacts_workspace_merged_into
    ON c.merged_into = r.id WHERE c.workspace_id = ?
  ) SELECT 1 FROM related c CROSS JOIN intercom_import_records r INDEXED BY intercom_import_records_local
    ON r.local_id = CAST(c.id AS TEXT) WHERE r.workspace_id = ? AND r.entity_type = 'contact' AND (r.source_key <> ? OR r.external_id <> ?) LIMIT 1`);
  const contactShared = db.prepare(`SELECT 1 AS shared FROM intercom_import_records
    WHERE workspace_id = ? AND entity_type = 'contact' AND local_id = ? AND source_key = ? AND external_id <> ? LIMIT 1`);
  // An event first imported from Intercom's all-time summary has no metadata; fill it in once the detailed event arrives.
  const fillContactEventMetadata = db.prepare(`UPDATE contact_events SET metadata = ?
    WHERE workspace_id = ? AND contact_id = ? AND event_name = ? AND occurred_at = ? AND metadata = '{}'`);
  const getCursorRow = db.prepare(`SELECT cursor, processed, completed, updated_at AS updatedAt FROM intercom_import_cursors
    WHERE workspace_id = ? AND source_key = ? AND resource = ?`);
  const saveCursorRow = db.prepare(`INSERT INTO intercom_import_cursors (workspace_id, source_key, resource, cursor, processed, completed, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, source_key, resource) DO UPDATE SET cursor = excluded.cursor, processed = excluded.processed, completed = excluded.completed, updated_at = excluded.updated_at`);
  const listCursorRows = db.prepare(`SELECT source_key AS sourceKey, resource, cursor, processed, completed, updated_at AS updatedAt
    FROM intercom_import_cursors WHERE workspace_id = ? ORDER BY updated_at DESC`);
  const countImportedConversations = db.prepare(`SELECT records.source_key AS sourceKey,
    COUNT(*) AS sourceConversations, COUNT(DISTINCT conversations.id) AS destinationConversations
    FROM intercom_import_records AS records
    JOIN conversations ON conversations.workspace_id = records.workspace_id
      AND conversations.id = CAST(records.local_id AS INTEGER)
    WHERE records.workspace_id = ? AND records.entity_type = 'conversation'
    GROUP BY records.source_key`);
  const clearCursorRows = db.prepare(`DELETE FROM intercom_import_cursors WHERE workspace_id = ? AND source_key = ?`);
  const queueAttachment = db.prepare(`INSERT INTO intercom_import_attachments
    (workspace_id, source_key, attachment_key, conversation_id, message_id, filename, url)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id, source_key, attachment_key) DO UPDATE SET url = excluded.url`);
  const getAttachmentScope = db.prepare(`SELECT cutoff FROM intercom_import_attachment_scopes
    WHERE workspace_id = ? AND source_key = ?`);
  const saveAttachmentScope = db.prepare(`INSERT INTO intercom_import_attachment_scopes (workspace_id, source_key, cutoff)
    VALUES (?, ?, ?) ON CONFLICT (workspace_id, source_key) DO UPDATE SET cutoff = excluded.cutoff`);
  const conversationStart = `COALESCE((SELECT MIN(m.created_at) FROM messages AS m WHERE m.conversation_id = c.id), c.updated_at)`;
  const nextAttachments = db.prepare(`SELECT a.id, a.attachment_key AS key, a.conversation_id AS conversationId,
    a.message_id AS messageId, a.filename, a.url
    FROM intercom_import_attachments AS a
    JOIN conversations AS c ON c.id = a.conversation_id AND c.workspace_id = a.workspace_id
    WHERE a.workspace_id = ? AND a.source_key = ? AND a.id > ?
      AND (? IS NULL OR ${conversationStart} >= ?) ORDER BY a.id LIMIT ?`);
  const deleteAttachment = db.prepare(`DELETE FROM intercom_import_attachments WHERE id = ?`);
  const countAttachmentCopies = db.prepare(`SELECT source_key AS sourceKey, SUM(queued) AS queued, SUM(copied) AS copied,
    SUM(deferred) AS deferred, MAX(cutoff) AS cutoff
    FROM (
      SELECT a.source_key, COUNT(*) FILTER (WHERE scope.cutoff IS NULL OR ${conversationStart} >= scope.cutoff) AS queued,
        0 AS copied, COUNT(*) - COUNT(*) FILTER (WHERE scope.cutoff IS NULL OR ${conversationStart} >= scope.cutoff) AS deferred, scope.cutoff
      FROM intercom_import_attachments AS a
      JOIN conversations AS c ON c.id = a.conversation_id AND c.workspace_id = a.workspace_id
      LEFT JOIN intercom_import_attachment_scopes AS scope
        ON scope.workspace_id = a.workspace_id AND scope.source_key = a.source_key
      WHERE a.workspace_id = ? GROUP BY a.source_key, scope.cutoff
      UNION ALL
      SELECT source_key, 0, COUNT(*), 0, NULL FROM intercom_import_records
        WHERE workspace_id = ? AND entity_type = 'attachment' GROUP BY source_key
      UNION ALL
      SELECT source_key, 0, 0, 0, cutoff FROM intercom_import_attachment_scopes WHERE workspace_id = ?
    ) GROUP BY source_key`);
  const sourceConversationForLocalId = db.prepare(`SELECT external_id AS id FROM intercom_import_records
    WHERE workspace_id = ? AND source_key = ? AND entity_type = 'conversation' AND local_id = ?`);

  // Mark any leftover running jobs from prior process crash as failed.
  await failStaleJobs.run(new Date().toISOString());

  const activeJobs = new Map();

  function formatJob(row) {
    if (!row) return null;
    return {
      ...row,
      selected: JSON.parse(row.selected),
      summary: JSON.parse(row.summary),
      warnings: JSON.parse(row.warnings),
    };
  }

  async function createContext(workspace, actorId, sourceKey, options = {}, updatedSince = null) {
    const summary = emptyCounts();
    const records = recordJournal(db, summary);
    const warnings = [];
    const allMembers = await macroOwnerAccounts.all(workspace.id);
    const buildMemberLookup = list => {
      const byEmail = new Map();
      const byUsername = new Map();
      const byName = new Map();
      for (const member of list) {
        if (member.email) byEmail.set(cleanKey(member.email), member.id);
        if (member.username) byUsername.set(cleanKey(member.username), member.id);
        if (member.name) byName.set(cleanKey(member.name), member.id);
      }
      return admin => {
        if (!admin) return null;
        const email = typeof admin.email === 'string' ? cleanKey(admin.email) : '';
        if (email && byEmail.has(email)) return byEmail.get(email);
        const handle = typeof admin.username === 'string' ? cleanKey(admin.username) : '';
        if (handle && byUsername.has(handle)) return byUsername.get(handle);
        const name = typeof admin.name === 'string' ? cleanKey(admin.name) : '';
        if (name && byName.has(name)) return byName.get(name);
        const emailUser = email.includes('@') ? email.split('@')[0] : '';
        if (emailUser) {
          if (byUsername.has(emailUser)) return byUsername.get(emailUser);
          if (byUsername.has('google-' + emailUser)) return byUsername.get('google-' + emailUser);
          const slugUser = emailUser.replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '');
          if (slugUser && byUsername.has(slugUser)) return byUsername.get(slugUser);
        }
        return null;
      };
    };
    const matchFullMember = buildMemberLookup(allMembers.filter(m => m.seat === 'full'));
    const matchAnyMember = buildMemberLookup(allMembers);

    const adminMap = records.map(); // intercom admin id -> { name, email, localUserId }
    const teamMap = records.map(); // intercom team id -> local team id
    const tagMap = records.map(); // intercom tag id -> { id, name }
    const contactAttrMap = records.map(); // intercom attr name (lowercase) -> { id, type, options, label }
    const sourceContactAttributes = records.map();
    const convFieldMap = records.map(); // intercom attr name (lowercase) -> { id, type, options, label }
    const companyMap = records.map(); // intercom company id or company_id -> company name
    const contactMap = records.map(); // intercom contact id -> local contact id
    const segmentMap = records.map(); // intercom segment id or lowercase name -> local segment id string
    const centerMap = records.map(); // intercom help_center_id -> local center id
    const collectionMap = records.map(); // intercom collection/section id -> { id, centerId }
    const ticketTypeMap = records.map(); // intercom ticket_type id -> local ticket type object

    // Pre-populate existing contact attributes, conversation fields, tags, teams, segments, ticket types
    for (const def of (await contacts.definitions(workspace.id))) {
      if (!def.archived) contactAttrMap.set(cleanKey(def.label), def);
    }
    for (const def of (await conversationFields.catalog(workspace.id))) {
      if (!def.archived) convFieldMap.set(cleanKey(def.label), def);
    }
    const segmentFilters = records.map(); // local segment id string -> saved filter
    for (const seg of (await contactSearch.catalog(workspace, actorId)).segments) {
      segmentMap.set(cleanKey(seg.name), seg.id);
      segmentMap.set(String(seg.id), seg.id);
      segmentFilters.set(String(seg.id), seg.filter);
    }

    return {
      workspace,
      workspaceId: workspace.id,
      actorId,
      sourceKey,
      options: {
        helpCenterId: Number.isSafeInteger(options.helpCenterId) ? options.helpCenterId : null,
        publishArticles: options.publishArticles === true,
        createRedirects: options.createRedirects !== false,
        downloadAttachments: options.downloadAttachments !== false,
        mirrorArticleImages: options.mirrorArticleImages !== false,
        resetCursors: options.resetCursors === true,
        updatedSince,
        exportLookbackDays: Number.isSafeInteger(options.exportLookbackDays) && options.exportLookbackDays > 0
          ? Math.min(options.exportLookbackDays, 1825)
          : 365,
      },
      urlRewriteMap: new Map(), // exact old URL or pathname -> new PlentyChat /help/... URL
      importedArticleIds: new Set(),
      summary: records.summary,
      records,
      warnings,
      warn(message) {
        if (warnings.length < MAX_WARNINGS && !warnings.includes(message)) warnings.push(message);
      },
      async findMapped(entityType, externalId) {
        if (externalId === null || externalId === undefined || externalId === '') return null;
        return (await findRecord.get(workspace.id, sourceKey, entityType, String(externalId)))?.localId ?? null;
      },
      async remember(entityType, externalId, localId) {
        if (externalId === null || externalId === undefined || externalId === '') return;
        await upsertRecord.run(workspace.id, sourceKey, entityType, String(externalId), String(localId), new Date().toISOString());
      },
      matchMember(admin) {
        return matchFullMember(admin);
      },
      matchAvatarMember(admin) {
        return matchAnyMember(admin);
      },
      adminMap,
      teamMap,
      tagMap,
      contactAttrMap,
      sourceContactAttributes,
      convFieldMap,
      companyMap,
      contactMap,
      segmentMap,
      segmentFilters,
      centerMap,
      collectionMap,
      ticketTypeMap,
    };
  }

  function registerAdmins(ctx, admins) {
    if (!Array.isArray(admins)) return;
    for (const admin of admins) {
      if (!isRecord(admin) || admin.id == null) continue;
      ctx.adminMap.set(String(admin.id), {
        id: String(admin.id),
        name: typeof admin.name === 'string' ? admin.name.trim() : '',
        email: typeof admin.email === 'string' ? admin.email.trim() : '',
        username: identityText(admin.username),
        localUserId: ctx.matchMember(admin),
      });
    }
  }

  async function importBundleAdminAvatars(ctx, admins) {
    if (!userAvatars || !Array.isArray(admins) || !admins.length) return;
    for (const admin of admins) {
      if (!isRecord(admin) || !isRecord(admin.avatarData) || typeof admin.avatarData.encoded !== 'string') continue;
      const localUserId = ctx.matchAvatarMember(admin);
      if (!localUserId) {
        ctx.summary.teammateAvatars.skipped++;
        continue;
      }
      try {
        const buffer = Buffer.from(admin.avatarData.encoded, 'base64');
        const result = await userAvatars.saveFromBuffer(ctx.workspaceId, localUserId, buffer, { scope: 'auto' });
        ctx.summary.teammateAvatars[result.status]++;
      } catch (error) {
        ctx.summary.teammateAvatars.failed++;
        ctx.warn(`Teammate photo for "${admin.name || admin.email || admin.id}": ${error.message}`);
      }
    }
  }

  async function importApiAdminAvatars(ctx, admins, client) {
    if (!userAvatars || !client || !Array.isArray(admins) || !admins.length) return;
    const matched = [];
    for (const admin of admins) {
      if (!isRecord(admin)) continue;
      const inlineUrl = extractIntercomAvatarUrl(admin.avatar ?? admin.avatar_url ?? admin.avatarUrl);
      const localUserId = ctx.matchAvatarMember(admin);
      if (!localUserId) {
        if (inlineUrl && !isDefaultIntercomAvatarUrl(inlineUrl)) ctx.summary.teammateAvatars.skipped++;
        continue;
      }
      matched.push({ admin, localUserId, inlineUrl });
    }
    if (!matched.length) return;
    // Intercom's GET /admins list omits `avatar`; fetch GET /admins/:id for matched teammates when absent.
    const downloaded = await mapConcurrent(matched, 8, async item => {
      try {
        let avatarUrl = item.inlineUrl;
        if (!avatarUrl && item.admin.id != null && typeof client.getAdmin === 'function') {
          const detail = await client.getAdmin(item.admin.id);
          avatarUrl = extractIntercomAvatarUrl(detail?.avatar ?? detail?.avatar_url ?? detail?.avatarUrl);
        }
        if (!avatarUrl || isDefaultIntercomAvatarUrl(avatarUrl)) {
          return { ...item, ignore: true };
        }
        const asset = await client.downloadIntercomAvatar(avatarUrl);
        return { ...item, asset };
      } catch (error) {
        return { ...item, error };
      }
    });
    for (const item of downloaded) {
      if (item.ignore) continue;
      const label = item.admin.name || item.admin.email || item.admin.id || 'teammate';
      if (item.error) {
        ctx.summary.teammateAvatars.failed++;
        ctx.warn(`Teammate photo for "${label}": ${item.error.message}`);
        continue;
      }
      if (!item.asset?.buffer?.length) {
        ctx.summary.teammateAvatars.skipped++;
        continue;
      }
      try {
        const result = await userAvatars.saveFromBuffer(ctx.workspaceId, item.localUserId, item.asset.buffer, { scope: 'auto' });
        ctx.summary.teammateAvatars[result.status]++;
      } catch (error) {
        ctx.summary.teammateAvatars.failed++;
        ctx.warn(`Teammate photo for "${label}": ${error.message}`);
      }
    }
  }

  async function importTeams(ctx, teams) {
    if (!Array.isArray(teams) || !teams.length) return;
    const existing = new Map((await inboxTeams.list(ctx.workspaceId)).map(team => [cleanKey(team.name), team]));
    for (const entry of teams) {
      if (!isRecord(entry)) continue;
      const extId = entry.id != null ? String(entry.id) : null;
      const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
      const name = rawName.slice(0, 70);
      if (!name) { ctx.summary.teams.skipped++; continue; }
      try {
        await ctx.records.attempt(async () => {
          const mappedId = extId ? Number((await ctx.findMapped('team', extId))) : 0;
          if (mappedId && (await inboxTeams.find(ctx.workspaceId, mappedId))) {
            ctx.teamMap.set(extId, mappedId);
            ctx.summary.teams.skipped++;
            return;
          }
          const byName = existing.get(cleanKey(name));
          if (byName) {
            if (extId) {
              await ctx.remember('team', extId, byName.id);
              ctx.teamMap.set(extId, byName.id);
            }
            ctx.summary.teams.skipped++;
            return;
          }
          const memberIds = [];
          const adminIds = Array.isArray(entry.admin_ids) ? entry.admin_ids : [];
          for (const adminId of adminIds) {
            const local = ctx.adminMap.get(String(adminId))?.localUserId;
            if (local && !memberIds.includes(local)) memberIds.push(local);
          }
          const created = await inboxTeams.save(ctx.workspaceId, null, { name, members: memberIds }, ctx.actorId);
          existing.set(cleanKey(created.name), created);
          if (extId) {
            await ctx.remember('team', extId, created.id);
            ctx.teamMap.set(extId, created.id);
          }
          ctx.summary.teams.created++;
        });
      } catch (error) {
        ctx.summary.teams.failed++;
        ctx.warn(`Team "${name}": ${error.message}`);
      }
    }
  }

  async function ensureTag(ctx, rawName, extId = null) {
    const cleanName = typeof rawName === 'string' ? rawName.trim().slice(0, 300) : '';
    if (!cleanName) return null;
    const mapped = ctx.options.updatedSince && extId != null ? Number((await ctx.findMapped('tag', extId))) : null;
    let tag = (mapped && (await contacts.tags.read(ctx.workspaceId, mapped))) || (await contacts.tags.byName(ctx.workspaceId, cleanName));
    let created = false;
    if (!tag) {
      tag = await contacts.tags.add(ctx.workspaceId, cleanName);
      created = true;
    } else if (tag.archived && !ctx.options.updatedSince) {
      tag = await contacts.tags.change(ctx.workspaceId, tag.id, { archived: false });
    }
    if (extId != null) {
      await ctx.remember('tag', extId, tag.id);
      ctx.tagMap.set(String(extId), tag);
    }
    return { tag, created };
  }

  async function importTags(ctx, tags) {
    if (!Array.isArray(tags) || !tags.length) return;
    for (const entry of tags) {
      if (!isRecord(entry)) continue;
      const extId = entry.id != null ? String(entry.id) : null;
      const name = typeof entry.name === 'string' ? entry.name.trim() : '';
      if (!name) { ctx.summary.tags.skipped++; continue; }
      try {
        const result = await ensureTag(ctx, name, extId);
        if (result?.created) ctx.summary.tags.created++;
        else ctx.summary.tags.skipped++;
      } catch (error) {
        ctx.summary.tags.failed++;
        ctx.warn(`Tag "${name}": ${error.message}`);
      }
    }
  }

  function mapDataAttributeType(entry) {
    const dt = String(entry.data_type ?? entry.type ?? 'string').toLowerCase();
    const rawOptions = Array.isArray(entry.options)
      ? entry.options.map(opt => (typeof opt === 'string' ? opt : opt?.value ?? opt?.label ?? '')).map(s => s.trim()).filter(Boolean)
      : [];
    const uniqueOptions = [...new Set(rawOptions.map(s => s.slice(0, 100)))];
    if (uniqueOptions.length >= 2 && uniqueOptions.length <= 35) return { type: 'select', options: uniqueOptions };
    if (dt === 'integer' || dt === 'float' || dt === 'number') return { type: 'number', options: [] };
    if (dt === 'boolean' || dt === 'bool') return { type: 'boolean', options: [] };
    if (dt === 'date' || dt === 'datetime') return { type: 'date', options: [] };
    return { type: 'text', options: [] };
  }

  async function importDataAttributes(ctx, attributes, { mapOnly = false } = {}) {
    if (!Array.isArray(attributes) || !attributes.length) return;
    for (const entry of attributes) {
      if (!isRecord(entry) || entry.archived) continue;
      // Only import custom attributes (skip Intercom built-ins that already map to PlentyChat standard fields)
      if (entry.custom === false) continue;
      const model = String(entry.model ?? 'contact').toLowerCase();
      const rawKey = typeof entry.name === 'string' ? entry.name.trim() : '';
      const label = (typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : rawKey).slice(0, 80);
      if (!label) continue;
      const { type, options } = mapDataAttributeType(entry);
      const mapKey = cleanKey(rawKey || label);

      try {
        if (model === 'contact') {
          const savedId = mapOnly && Number((await ctx.findMapped('contact_attribute', entry.id)));
          let def = savedId ? [...ctx.contactAttrMap.values()].find(field => field?.id === savedId)
            : ctx.contactAttrMap.get(cleanKey(label)) || ctx.contactAttrMap.get(mapKey);
          if (savedId && !def) {
            ctx.contactAttrMap.set(mapKey, null);
            continue;
          }
          if (!def && mapOnly) {
            ctx.sourceContactAttributes.set(mapKey, { label, type, options, externalId: entry.id });
            continue;
          }
          if (!def) {
            def = await contacts.addDefinition(ctx.workspaceId, { label, type, options });
            ctx.summary.attributes.created++;
          } else {
            ctx.summary.attributes.skipped++;
          }
          ctx.contactAttrMap.set(cleanKey(label), def);
          if (mapKey) ctx.contactAttrMap.set(mapKey, def);
          if (!mapOnly && entry.id != null) await ctx.remember('contact_attribute', entry.id, def.id);
        } else if (model === 'conversation') {
          const savedId = mapOnly && Number((await ctx.findMapped('conversation_field', entry.id)));
          let def = savedId ? [...ctx.convFieldMap.values()].find(field => field.id === savedId)
            : ctx.convFieldMap.get(cleanKey(label)) || ctx.convFieldMap.get(mapKey);
          if (!def && mapOnly) continue;
          if (!def) {
            def = await conversationFields.saveDefinition(ctx.workspaceId, null, { label, type, options });
            ctx.summary.attributes.created++;
          } else {
            ctx.summary.attributes.skipped++;
          }
          ctx.convFieldMap.set(cleanKey(label), def);
          if (mapKey) ctx.convFieldMap.set(mapKey, def);
          if (!mapOnly && entry.id != null) await ctx.remember('conversation_field', entry.id, def.id);
        }
      } catch (error) {
        ctx.summary.attributes.failed++;
        ctx.warn(`Attribute "${label}": ${error.message}`);
      }
    }
  }

  // A PlentyChat company belongs to the Intercom company with its company ID, or else to the first Intercom company
  // imported into it. Different Intercom companies can share a name (several stores called "My Store"), so a repeated
  // name gets the company ID added, and contacts link to companies by Intercom ID, not by name.
  async function importCompanies(ctx, list) {
    if (!Array.isArray(list) || !list.length) return;
    await transaction(async () => {
      for (const entry of list) await importCompany(ctx, entry);
    });
  }

  async function importCompany(ctx, entry) {
    if (!isRecord(entry)) return;
    const extId = entry.id != null ? String(entry.id) : entry.company_id != null ? String(entry.company_id) : null;
    const companyId = entry.company_id != null && String(entry.company_id).trim()
      ? decodeEntities(String(entry.company_id)).trim().slice(0, 180)
      : extId?.slice(0, 180) ?? null;
    const baseName = (typeof entry.name === 'string' && decodeEntities(entry.name).trim()) || companyId || (extId ? `Company ${extId}` : '');
    if (!baseName) { ctx.summary.companies.skipped++; return; }

    const website = sanitizeUrl(entry.website, true);
    if (entry.website && !website) ctx.warn(`Company "${baseName.slice(0, 160)}": skipped invalid website URL.`);
    const plan = typeof entry.plan === 'string'
      ? entry.plan.trim().slice(0, 160)
      : typeof entry.plan?.name === 'string'
        ? entry.plan.name.trim().slice(0, 160)
        : null;
    const size = Number.isSafeInteger(entry.size) && entry.size >= 0 ? entry.size : null;
    const monthlySpend = typeof entry.monthly_spend === 'number' && Number.isFinite(entry.monthly_spend) && entry.monthly_spend >= 0
      ? entry.monthly_spend : null;
    const webSessions = Number.isSafeInteger(entry.session_count) && entry.session_count >= 0 ? entry.session_count : null;
    const signedUpAt = toDateString(entry.remote_created_at ?? entry.created_at);
    const lastSeenAt = toDateString(entry.last_request_at ?? entry.updated_at);
    const industry = typeof entry.industry === 'string' ? entry.industry.trim().slice(0, 160) || null : null;

    try {
      await ctx.records.attempt(async () => {
        const ours = async row => row.externalId
          ? row.externalId === companyId
          : !extId || ((await companyOwner.get(ctx.workspaceId, ctx.sourceKey, row.name))?.externalId ?? extId) === extId;
        const mapped = extId ? await ctx.findMapped('company', extId) : null;
        let current = mapped ? (await companies.imported.byKey(ctx.workspaceId, mapped)) : null;
        if (current && !(await ours(current))) current = null;
        if (!current && companyId) current = await companies.imported.byExternal(ctx.workspaceId, companyId);
        if (!current) {
          const named = await companies.imported.byKey(ctx.workspaceId, baseName.slice(0, 160));
          if (named && (await ours(named))) current = named;
        }

        let name = current?.name ?? null;
        if (!name) {
          const withSuffix = suffix => baseName.slice(0, 160 - suffix.length).trim() + suffix;
          const options = [baseName.slice(0, 160).trim(), companyId && withSuffix(` (${companyId})`), extId && withSuffix(` (${extId})`)];
          name = (await findInOrder(options, async option => option && !(await companies.imported.byKey(ctx.workspaceId, option)))) ?? null;
          if (!name) throw new Error('another company already uses this name and ID.');
        }
        const idTaken = companyId && !current?.externalId && (await companies.imported.byExternal(ctx.workspaceId, companyId));
        const saved = await companies.saveImported(ctx.workspaceId, {
          name,
          externalId: current?.externalId ?? (idTaken ? null : companyId),
          plan: plan ?? current?.plan ?? null,
          website: website ?? current?.website ?? null,
          industry: industry ?? current?.industry ?? null,
          size: size ?? current?.size ?? null,
          monthlySpend: monthlySpend ?? current?.monthlySpend ?? null,
          webSessions: webSessions ?? current?.webSessions ?? null,
          signedUpAt: signedUpAt ?? current?.signedUpAt ?? null,
          lastSeenAt: lastSeenAt ?? current?.lastSeenAt ?? null,
        }, current);
        if (extId) {
          await ctx.remember('company', extId, saved.name);
          ctx.companyMap.set(extId, saved.name);
        }
        if (companyId && !ctx.companyMap.has(companyId)) ctx.companyMap.set(companyId, saved.name);
        if (current) ctx.summary.companies.updated++;
        else ctx.summary.companies.created++;
      });
    } catch (error) {
      ctx.summary.companies.failed++;
      ctx.warn(`Company "${baseName.slice(0, 160)}": ${error.message}`);
    }
  }

  function coerceCustomAttributeValue(def, rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '') return null;
    if (def.type === 'text') return String(rawValue).trim().slice(0, 1000) || null;
    if (def.type === 'number') {
      const num = typeof rawValue === 'number' ? rawValue : Number(rawValue);
      return Number.isFinite(num) ? num : null;
    }
    if (def.type === 'boolean') {
      if (typeof rawValue === 'boolean') return rawValue;
      if (/^(true|yes|1)$/i.test(String(rawValue))) return true;
      if (/^(false|no|0)$/i.test(String(rawValue))) return false;
      return null;
    }
    if (def.type === 'date') return toDateString(rawValue);
    if (def.type === 'select') {
      const str = String(rawValue).trim();
      return def.options.includes(str) ? str : null;
    }
    return null;
  }

  async function ensureContactCustomAttribute(ctx, key, rawValue) {
    const normalized = cleanKey(key);
    if (ctx.contactAttrMap.has(normalized)) return ctx.contactAttrMap.get(normalized);
    let def;
    const label = key.replace(/_/g, ' ').trim().slice(0, 80);
    if (!label) return null;
    def = ctx.contactAttrMap.get(cleanKey(label));
    if (def) {
      ctx.contactAttrMap.set(normalized, def);
      return def;
    }
    const definition = ctx.sourceContactAttributes.get(normalized);
    const inferredType = typeof rawValue === 'boolean' ? 'boolean'
      : typeof rawValue === 'number' && Number.isFinite(rawValue) ? 'number'
        : 'text';
    try {
      return await ctx.records.attempt(async () => {
        def = await contacts.addDefinition(ctx.workspaceId, {
          label: definition?.label || label, type: definition?.type || inferredType, options: definition?.options || [],
        });
        if (definition?.externalId != null) await ctx.remember('contact_attribute', definition.externalId, def.id);
        if (ctx.options.updatedSince) await ctx.remember('catchup_contact_attribute', def.id, def.id);
        ctx.contactAttrMap.set(normalized, def);
        ctx.contactAttrMap.set(cleanKey(def.label), def);
        ctx.summary.attributes.created++;
        return def;
      });
    } catch {
      return null;
    }
  }

  async function importSingleContact(ctx, entry, extraNotes = [], { identityOnly = false } = {}) {
    if (!isRecord(entry)) return null;
    const extId = entry.id != null ? String(entry.id) : null;
    const emailRaw = typeof entry.email === 'string' ? entry.email.trim() : '';
    const email = emailRaw && emailRaw.length <= 254 && EMAIL_RE.test(emailRaw) ? emailRaw : '';
    const principal = typeof entry.external_id === 'string' ? entry.external_id.trim() : '';
    if (ctx.options.updatedSince && principal.length > 200) fail(422, 'Intercom contact user ID exceeds 200 characters.');
    const userExternalId = (ctx.options.updatedSince ? principal : principal.slice(0, 110)) || null;
    if (ctx.options.updatedSince && principal.length > 110 && extId) {
      const mapped = Number((await ctx.findMapped('contact', extId)));
      const survivor = mapped && (await survivingContact.get(ctx.workspaceId, mapped, ctx.workspaceId))?.id;
      if (survivor && (await contactUserId.get(ctx.workspaceId, survivor))?.externalId === principal.slice(0, 110)) {
        ctx.summary.contacts.failed++;
        ctx.warn('Skipped Intercom contact #' + extId + ' because its previous import stored a truncated user ID.');
        return null;
      }
    }
    const name = (typeof entry.name === 'string' && entry.name.trim()
      ? entry.name.trim()
      : email ? email.split('@')[0] : userExternalId || (extId ? `Intercom contact ${extId.slice(-6)}` : 'Intercom contact')).slice(0, 80);
    const phone = typeof entry.phone === 'string' && entry.phone.trim() ? entry.phone.trim().slice(0, 64) : null;

    // Resolve linked companies
    const companyRefs = Array.isArray(entry.companies?.data) ? entry.companies.data
      : Array.isArray(entry.companies?.companies) ? entry.companies.companies
        : Array.isArray(entry.companies) ? entry.companies : [];
    const companyNames = [];
    for (const ref of companyRefs) {
      // Companies can share a name, so the Intercom ID decides which one a contact belongs to.
      const resolved = typeof ref === 'string'
        ? ref.trim()
        : (ref?.id != null && (ctx.companyMap.get(String(ref.id)) || (await ctx.findMapped('company', ref.id))))
          || (ref?.company_id != null && ctx.companyMap.get(String(ref.company_id)))
          || (ref?.name && decodeEntities(String(ref.name)).trim())
          || '';
      if (resolved && !companyNames.includes(resolved)) companyNames.push(resolved.slice(0, 160));
    }

    // Resolve tags
    const tagRefs = Array.isArray(entry.tags?.data) ? entry.tags.data
      : Array.isArray(entry.tags?.tags) ? entry.tags.tags
        : Array.isArray(entry.tags) ? entry.tags : [];
    const tagNames = [];
    for (const ref of tagRefs) {
      let label = '';
      if (typeof ref === 'string') label = ref.trim();
      else if (ref?.name) label = String(ref.name).trim();
      else if (ref?.id != null) {
        const mapped = ctx.tagMap.get(String(ref.id));
        if (mapped) label = mapped.name;
        else {
          const localTagId = await ctx.findMapped('tag', ref.id);
          if (localTagId) label = (await contacts.tags.read(ctx.workspaceId, Number(localTagId)))?.name || '';
        }
        label ||= ctx.tagCatalog?.get(String(ref.id)) || '';
        if (!label && ctx.options.updatedSince && !identityOnly) {
          ctx.summary.contacts.tagsPending = (ctx.summary.contacts.tagsPending || 0) + 1;
          ctx.warn('Could not verify a tag for Intercom contact #' + extId + '.');
        }
      }
      if (label) {
        const tag = await (await ensureTag(ctx, label, ref?.id ?? null))?.tag;
        if (tag && !tag.archived && !tagNames.includes(tag.name)) tagNames.push(tag.name);
      }
    }

    // Build PlentyChat standard metadata
    const roleRaw = String(entry.role ?? '').toLowerCase();
    const role = roleRaw === 'lead' ? 'Lead' : roleRaw === 'visitor' ? 'Visitor' : 'User';
    const metadata = { role };

    const ownerLocal = entry.owner_id != null ? ctx.adminMap.get(String(entry.owner_id))?.localUserId : null;
    if (ownerLocal) metadata.ownerId = ownerLocal;
    const rawAvatarUrl = extractIntercomAvatarUrl(entry.avatar);
    const avatarUrl = rawAvatarUrl && !isDefaultIntercomAvatarUrl(rawAvatarUrl) ? rawAvatarUrl : null;
    if (avatarUrl) metadata.avatarUrl = avatarUrl;

    const location = isRecord(entry.location) ? entry.location : {};
    const setStr = (targetKey, value, max = 1000) => {
      if (typeof value === 'string' && value.trim()) metadata[targetKey] = value.trim().slice(0, max);
    };
    const setDateTime = (targetKey, value) => {
      const iso = toIsoTimestamp(value);
      if (iso) metadata[targetKey] = iso;
    };
    const setBool = (targetKey, value) => {
      if (typeof value === 'boolean') metadata[targetKey] = value;
    };

    setStr('country', location.country);
    setStr('region', location.region);
    setStr('city', location.city);
    setStr('countryCode', location.country_code);
    setStr('continentCode', location.continent_code);
    setStr('browser', entry.browser);
    setStr('browserVersion', entry.browser_version);
    setStr('browserLanguage', entry.browser_language);
    setStr('languageOverride', entry.language_override);
    setStr('os', entry.os);

    setDateTime('firstSeenAt', entry.created_at); // Intercom shows a contact's created_at as "First seen".
    setDateTime('signedUpAt', entry.signed_up_at);
    setDateTime('lastSeenAt', entry.last_seen_at);
    setDateTime('lastContactedAt', entry.last_contacted_at);
    setDateTime('lastRepliedAt', entry.last_replied_at);
    setDateTime('lastEmailOpenedAt', entry.last_email_opened_at);
    setDateTime('lastEmailClickedAt', entry.last_email_clicked_at);

    setBool('unsubscribedFromEmails', entry.unsubscribed_from_emails);
    setBool('markedEmailAsSpam', entry.marked_email_as_spam);
    setBool('hasHardBounced', entry.has_hard_bounced);
    setBool('enabledPushMessaging', entry.enabled_push_messaging);
    setBool('smsConsent', entry.sms_consent);
    // Intercom's REST API doesn't return a contact's web sessions, but exports and bundles can carry them.
    const sessions = entry.session_count ?? entry.web_sessions;
    if (Number.isSafeInteger(sessions) && sessions >= 0) metadata.webSessions = sessions;

    const socials = Array.isArray(entry.social_profiles?.data) ? entry.social_profiles.data
      : Array.isArray(entry.social_profiles?.social_profiles) ? entry.social_profiles.social_profiles : [];
    const socialList = socials
      .map(s => (typeof s === 'string' ? s : s?.url || s?.name || '').trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 40);
    if (socialList.length) metadata.socialProfiles = [...new Set(socialList)];
    if (companyNames.length) metadata.companies = companyNames.slice(0, 40);
    if (tagNames.length) metadata.tags = tagNames.slice(0, 40);

    // Custom attributes
    const customValues = {};
    const customClears = {};
    if (isRecord(entry.custom_attributes)) {
      for (const [key, rawValue] of Object.entries(entry.custom_attributes)) {
        if (rawValue === null && ctx.options.updatedSince) {
          const known = ctx.contactAttrMap.get(cleanKey(key));
          if (known && !known.archived) customClears[String(known.id)] = null;
        }
        if (rawValue === null || rawValue === undefined || rawValue === '' || typeof rawValue === 'object') continue;
        const def = await ensureContactCustomAttribute(ctx, key, rawValue);
        if (!def) continue;
        const coerced = coerceCustomAttributeValue(def, rawValue);
        if (coerced !== null) customValues[String(def.id)] = coerced;
      }
    }

    // Locate existing contact (by mapping -> external_id -> unique email). Intercom keeps contacts that share an
    // email apart (a merchant's several stores, a lead and a user), so a PlentyChat contact belongs to the Intercom
    // contact with its User ID, or else to the first Intercom contact imported into it. Contacts an earlier import
    // combined that way are split apart again.
    const shared = async id => Boolean(extId && (await contactShared.get(ctx.workspaceId, String(id), ctx.sourceKey, extId)));
    const otherContact = async id => {
      const row = await contactUserId.get(ctx.workspaceId, id);
      if (!row || (ctx.options.updatedSince && (row.guestAccessible || (row.externalId && !userExternalId)))) return true;
      if (row.externalId && userExternalId) return row.externalId !== userExternalId;
      if (!extId) return false;
      // Without a User ID of its own, this contact can't own one that another Intercom contact brought.
      if (row.externalId && (await shared(id))) return true;
      const owner = (await contactOwner.get(ctx.workspaceId, String(id), ctx.sourceKey))?.externalId;
      return Boolean(owner && owner !== extId);
    };
    const importRecord = extId ? (await findRecord.get(ctx.workspaceId, ctx.sourceKey, 'contact', extId)) : null;
    const profileReceipt = extId ? (await findRecord.get(ctx.workspaceId, ctx.sourceKey, 'contact_profile', extId)) : null;
    const mappedId = Number(importRecord?.localId) || 0;
    let existingId = mappedId;
    if (ctx.options.updatedSince && mappedId) {
      existingId = (await survivingContact.get(ctx.workspaceId, mappedId, ctx.workspaceId))?.id;
      if (!existingId) {
        ctx.summary.contacts.skipped++;
        return null;
      }
    }
    const mergedMapping = mappedId && existingId !== mappedId;
    const mappedIdentity = ctx.options.updatedSince && existingId ? (await contactUserId.get(ctx.workspaceId, existingId)) : null;
    const conflictingOwner = mappedIdentity && !(await verifiedCatchupOwner(ctx.workspaceId, existingId, userExternalId,
      { allowGuest: !userExternalId }));
    if (mappedIdentity && !mappedIdentity.externalId && userExternalId &&
        !(await contacts.findExternal(ctx.workspaceId, userExternalId))) {
      ctx.summary.contacts.failed++;
      ctx.warn('Skipped Intercom contact #' + extId + ' because its previous PlentyChat profile has no verified user ID.');
      return null;
    }
    if (mergedMapping && conflictingOwner) {
      ctx.summary.contacts.failed++;
      ctx.warn('Skipped Intercom contact #' + extId + ' because its PlentyChat contact merged into a different owner.');
      return null;
    }
    if (existingId && (!(await contacts.profile(ctx.workspaceId, existingId)) || conflictingOwner ||
        (!mergedMapping && (await shared(existingId)) && (await otherContact(existingId))))) existingId = 0;
    if (!existingId && userExternalId) existingId = (await contacts.findExternal(ctx.workspaceId, userExternalId)) ?? 0;
    if (ctx.options.updatedSince && existingId && userExternalId &&
        !(await verifiedCatchupOwner(ctx.workspaceId, existingId, userExternalId))) {
      ctx.summary.contacts.failed++;
      ctx.warn('Skipped Intercom contact #' + extId + ' because its PlentyChat owner could not be verified.');
      return null;
    }
    if (!existingId && email && !ctx.options.updatedSince) {
      const emailMatches = (await filterInOrder((await contactsWithEmail.all(ctx.workspaceId, email)).map(row => row.id), async id => !(await otherContact(id))));
      if (emailMatches.length === 1) existingId = emailMatches[0];
    }

    // Prevent external_id collision with another contact
    let safeExternalId = userExternalId;
    if (safeExternalId) {
      const holder = await contacts.findExternal(ctx.workspaceId, safeExternalId);
      if (holder && holder !== existingId) safeExternalId = null;
    }

    const coreFields = {
      name,
      email,
      phone,
      store: companyNames[0] ?? null,
      ...(safeExternalId ? { externalId: safeExternalId } : {}),
    };

    let savedId;
    let profileImported = true;
    if (existingId) {
      const existingProfile = await contacts.profile(ctx.workspaceId, existingId);
      let profileChanged = false;
      // Merge tags and companies without wiping existing ones
      if (Array.isArray(existingProfile?.metadata?.tags) && metadata.tags) {
        metadata.tags = [...new Set([...existingProfile.metadata.tags, ...metadata.tags])].slice(0, 40);
      }
      const knownFirstSeen = existingProfile?.metadata?.firstSeenAt;
      if (metadata.firstSeenAt && knownFirstSeen && Date.parse(knownFirstSeen) < Date.parse(metadata.firstSeenAt)) delete metadata.firstSeenAt;
      if (Array.isArray(existingProfile?.metadata?.companies) && metadata.companies) {
        metadata.companies = [...new Set([...existingProfile.metadata.companies, ...metadata.companies])].slice(0, 40);
      }
      const updateCore = {
        ...(coreFields.name && { name: coreFields.name }),
        ...(coreFields.email && { email: coreFields.email }),
        ...(coreFields.phone && { phone: coreFields.phone }),
        ...(coreFields.store && { store: coreFields.store }),
        ...(safeExternalId && !existingProfile.externalId && { externalId: safeExternalId }),
      };
      // Legacy links may be from conversation-only imports. Only a profile-write receipt
      // confirms that a complete upstream profile was saved and has not since been edited.
      const canRefresh = Number(profileReceipt?.localId) === existingId &&
        Date.parse(existingProfile.updatedAt) <= Date.parse(profileReceipt.updatedAt);
      if (identityOnly) {
        profileImported = false;
      } else if (!ctx.options.updatedSince || (!mergedMapping && canRefresh)) {
        if (ctx.options.updatedSince) {
          Object.assign(customValues, customClears);
          for (const field of ['email', 'phone']) {
            if (!Object.hasOwn(entry, field)) continue;
            const value = entry[field];
            if (value === null || (typeof value === 'string' && !value.trim())) updateCore[field] = coreFields[field];
          }
        }
        await contacts.saveProfile(ctx.workspaceId, existingId, updateCore, metadata, customValues);
      } else {
        profileImported = false;
        if (!profileReceipt && !mergedMapping) {
          ctx.summary.contacts.unverifiedBaseline = (ctx.summary.contacts.unverifiedBaseline || 0) + 1;
        }
        const suppressions = {};
        const sameEmail = email && cleanKey(email) === cleanKey(existingProfile.email);
        if (sameEmail) {
          for (const key of ['unsubscribedFromEmails', 'markedEmailAsSpam', 'hasHardBounced']) {
            if (metadata[key] === true && existingProfile.metadata[key] !== true) suppressions[key] = true;
          }
        }
        const missingValues = {};
        const knownIdentity = sameEmail || mappedId === existingId || (userExternalId && existingProfile.externalId === userExternalId);
        if (!mergedMapping && knownIdentity) {
          for (const attribute of existingProfile.attributes) {
            if (attribute.value != null || !Object.hasOwn(customValues, attribute.id)) continue;
            const created = await findRecord.get(ctx.workspaceId, ctx.sourceKey, 'catchup_contact_attribute', String(attribute.id));
            // A profile already edited since the field was created may have explicitly cleared it.
            if (created && existingProfile.updatedAt < created.updatedAt) missingValues[attribute.id] = customValues[attribute.id];
          }
        }
        if (Object.keys(suppressions).length || Object.keys(missingValues).length) {
          await contacts.saveProfile(ctx.workspaceId, existingId, {}, suppressions, missingValues);
          profileChanged = true;
        }
        ctx.summary.contacts.localProfilePreserved = (ctx.summary.contacts.localProfilePreserved || 0) + 1;
      }
      savedId = existingId;
      ctx.summary.contacts[profileImported || profileChanged ? 'updated' : 'skipped']++;
    } else {
      const customerSince = toIsoTimestamp(entry.created_at) || new Date().toISOString();
      savedId = await contacts.createContact(ctx.workspaceId, {
        name: coreFields.name,
        email: coreFields.email,
        phone: coreFields.phone,
        store: coreFields.store,
        externalId: safeExternalId,
        customerSince,
        metadata: { role },
      });
      // Apply full metadata + custom attributes cleanly through saveProfile so tag aliases and values normalize
      await contacts.saveProfile(ctx.workspaceId, savedId, {}, metadata, customValues);
      ctx.summary.contacts.created++;
    }

    if (extId) {
      if (!importRecord || (!mergedMapping && (mappedId !== savedId || profileImported))) await ctx.remember('contact', extId, savedId);
      if (profileImported) await ctx.remember('contact_profile', extId, savedId);
      ctx.contactMap.set(extId, savedId);
    }

    // Import inline contact notes + fetched notes
    const inlineNotes = Array.isArray(entry.notes?.data) ? entry.notes.data
      : Array.isArray(entry.notes) ? entry.notes : [];
    await importContactNotes(ctx, savedId, extId, [...inlineNotes, ...extraNotes]);
    return savedId;
  }

  async function importContactIdentity(ctx, contact) {
    return transaction(async () => importSingleContact(ctx, {
      id: contact.id,
      external_id: contact.external_id,
      email: contact.email,
      name: contact.name,
      role: contact.role,
      created_at: contact.created_at,
    }, [], { identityOnly: true }));
  }

  async function catchupContactIdentity(ctx, contact) {
    try {
      return await importContactIdentity(ctx, contact);
    } catch (error) {
      if (error.status !== 400 && error.status !== 422) throw error;
      ctx.warn('Could not import the identity for Intercom contact #' + contact.id + ': ' + error.message);
      return null;
    }
  }

  function noteInWindow(note, window) {
    if (!isRecord(note)) return false;
    if (!window) return true;
    const timestamp = Date.parse(toIsoTimestamp(note.updated_at ?? note.created_at) || '') / 1000;
    return timestamp >= window.from && timestamp < window.before;
  }

  async function importContactNotes(ctx, savedId, extId, notes) {
    for (const [index, note] of notes.entries()) {
      if (!noteInWindow(note, ctx.summary.updateWindow)) continue;
      const noteExtId = note.id != null ? String(note.id) : `${extId || savedId}:note:${index}`;
      if ((await ctx.findMapped('contact_note', noteExtId))) {
        ctx.summary.contactNotes.skipped++;
        continue;
      }
      const { text } = htmlToPlainText(note.body || '', 4000);
      if (!text) { ctx.summary.contactNotes.skipped++; continue; }
      const authorName = note.author?.name || '';
      const authorId = ctx.adminMap.get(String(note.author?.id ?? ''))?.localUserId
        ?? ctx.matchMember(note.author)
        ?? ctx.actorId;
      const prefix = authorName && authorId === ctx.actorId ? `[${authorName}] ` : '';
      const createdAt = toIsoTimestamp(note.created_at) || new Date().toISOString();
      const inserted = await insertContactNote.get(ctx.workspaceId, savedId, authorId, (prefix + text).slice(0, 4000), createdAt);
      await ctx.remember('contact_note', noteExtId, inserted.id);
      ctx.summary.contactNotes.created++;
    }
  }

  async function importContacts(ctx, list, notesByContact = new Map()) {
    if (!Array.isArray(list) || !list.length) return;
    for (const entry of list) {
      try {
        await ctx.records.attempt(async () => {
          const extId = entry?.id != null ? String(entry.id) : null;
          await importSingleContact(ctx, entry, (extId && notesByContact.get(extId)) || []);
        });
      } catch (error) {
        ctx.summary.contacts.failed++;
        ctx.warn(`Contact "${entry?.email || entry?.name || entry?.id || 'unknown'}": ${error.message}`);
      }
    }
  }

  function primaryConversationContact(conv) {
    const contactRefs = Array.isArray(conv.contacts?.contacts) ? conv.contacts.contacts
      : Array.isArray(conv.contacts?.data) ? conv.contacts.data
        : Array.isArray(conv.contacts) ? conv.contacts : [];
    return contactRefs[0] ?? (conv.source?.author && ['user', 'lead', 'contact', 'visitor'].includes(String(conv.source.author.type).toLowerCase()) ? conv.source.author : null);
  }

  async function verifiedCatchupOwner(workspaceId, contactId, externalId, { allowGuest = false } = {}) {
    if (!contactId) return false;
    const owner = await contactUserId.get(workspaceId, contactId);
    const principal = typeof externalId === 'string' ? externalId.trim() : '';
    return Boolean(owner && (allowGuest || !owner.guestAccessible) && (owner.externalId ?? '') === principal);
  }

  async function resolveContactForConversation(ctx, conv) {
    const primary = primaryConversationContact(conv);
    const extId = primary?.id != null ? String(primary.id) : null;
    if (extId) {
      let cached = ctx.contactMap.get(extId) || Number((await ctx.findMapped('contact', extId)));
      if (ctx.options.updatedSince && cached) {
        cached = (await survivingContact.get(ctx.workspaceId, cached, ctx.workspaceId))?.id;
        if (!cached) return null;
      }
      if (cached && (await contacts.profile(ctx.workspaceId, cached))) {
        if (!ctx.options.updatedSince || (await verifiedCatchupOwner(ctx.workspaceId, cached, primary.external_id))) {
          ctx.contactMap.set(extId, cached);
          return cached;
        }
      }
    }
    if (ctx.options.updatedSince) {
      const author = conv.source?.author;
      const sameAuthor = extId && author?.id != null && String(author.id) === extId;
      const contactId = await importContactIdentity(ctx, {
        id: extId || 'conv-contact-' + conv.id,
        external_id: primary?.external_id,
        email: primary?.email || (sameAuthor ? author.email : ''),
        name: primary?.name || (sameAuthor ? author.name : ''),
        role: primary?.role ?? primary?.type,
        created_at: conv.created_at,
      });
      return (await verifiedCatchupOwner(ctx.workspaceId, contactId, primary?.external_id)) ? contactId : null;
    }
    if (primary?.external_id) {
      const byExt = await contacts.findExternal(ctx.workspaceId, String(primary.external_id));
      if (byExt) {
        if (extId) { await ctx.remember('contact', extId, byExt); ctx.contactMap.set(extId, byExt); }
        return byExt;
      }
    }
    const email = typeof primary?.email === 'string' && EMAIL_RE.test(primary.email.trim()) ? primary.email.trim() : '';
    if (email) {
      const matches = await contacts.matchingEmail(ctx.workspaceId, email);
      if (matches.length === 1) {
        if (extId) { await ctx.remember('contact', extId, matches[0]); ctx.contactMap.set(extId, matches[0]); }
        return matches[0];
      }
    }
    // Create contact on the fly if conversation came without prior contacts import
    const fallbackContact = {
      id: extId || `conv-contact-${conv.id}`,
      name: primary?.name || conv.source?.author?.name || email.split('@')[0] || 'Intercom customer',
      email: email || (typeof conv.source?.author?.email === 'string' ? conv.source.author.email : ''),
      external_id: primary?.external_id ?? null,
      role: primary?.type === 'lead' || primary?.role === 'lead' ? 'lead' : 'user',
      created_at: conv.created_at,
    };
    return importSingleContact(ctx, fallbackContact);
  }

  function importedMessageBody(messageText, raw, attachments, catchup) {
    const limit = catchup ? CATCHUP_MESSAGE_LIMIT : 3800;
    const { text, truncated } = messageText(raw, limit);
    const attachmentLines = attachments
      .map(att => att?.name ? `[Attachment: ${att.name}${att.url ? ` (${att.url})` : ''}]` : (att?.url ? `[Attachment: ${att.url}]` : ''))
      .filter(Boolean);
    const combined = [text, ...attachmentLines].filter(Boolean).join('\n');
    const body = combined.slice(0, catchup ? CATCHUP_MESSAGE_LIMIT : 4000);
    const legacyBody = catchup && (text.length > 3800 || combined.length > 4000)
      ? [cleanPlainText(text, 3800).text, ...attachmentLines].filter(Boolean).join('\n').slice(0, 4000)
      : null;
    return { body, legacyBody, truncated: truncated || combined.length > body.length };
  }

  function attachmentQueryIndependent(body) {
    return body.replace(/(\[Attachment: [^\r\n]*?\(https?:\/\/[^?\s()]+)\?[^)\r\n]*(?=\)\]|$)/gm, '$1');
  }

  function extractConversationMessages(conv, plainMessages = false, catchup = false) {
    const timeline = [];
    const messageText = plainMessages ? cleanPlainText : htmlToPlainText;
    const source = isRecord(conv.source) ? conv.source : null;
    if (source) {
      const bodyRaw = source.body || '';
      const attachments = Array.isArray(source.attachments) ? source.attachments : [];
      const content = importedMessageBody(messageText, bodyRaw, attachments, catchup);
      if (content.body) {
        const authorType = String(source.author?.type ?? 'user').toLowerCase();
        const sender = ['user', 'lead', 'contact', 'visitor'].includes(authorType) ? 'customer' : 'agent';
        timeline.push({
          externalId: `source:${source.id || conv.id}`,
          sender,
          author: source.author ?? null,
          ...content,
          attachments,
          at: toIsoTimestamp(conv.created_at) || new Date().toISOString(),
        });
      }
    }

    const parts = Array.isArray(conv.conversation_parts?.conversation_parts)
      ? conv.conversation_parts.conversation_parts
      : Array.isArray(conv.conversation_parts)
        ? conv.conversation_parts
        : Array.isArray(conv.messages)
          ? conv.messages
          : [];

    for (const [index, part] of parts.entries()) {
      if (!isRecord(part)) continue;
      const partType = String(part.part_type ?? part.type ?? 'comment').toLowerCase();
      const attachments = Array.isArray(part.attachments) ? part.attachments : [];
      const content = importedMessageBody(messageText, part.body || '', attachments, catchup);
      if (!content.body) continue;

      let sender = 'agent';
      if (partType === 'note' || part.sender === 'note') {
        sender = 'note';
      } else if (part.sender === 'customer' || ['user', 'lead', 'contact', 'visitor'].includes(String(part.author?.type ?? '').toLowerCase())) {
        sender = 'customer';
      } else if (part.sender === 'agent' || ['admin', 'bot', 'team'].includes(String(part.author?.type ?? '').toLowerCase())) {
        sender = 'agent';
      }

      timeline.push({
        externalId: String(part.id ?? `part:${index}`),
        sender,
        author: part.author ?? null,
        ...content,
        attachments,
        at: toIsoTimestamp(part.created_at ?? part.at ?? conv.updated_at ?? conv.created_at) || new Date().toISOString(),
      });
    }

    timeline.sort((a, b) => a.at.localeCompare(b.at));
    return timeline;
  }

  function mapConversationStatus(state) {
    const s = String(state ?? 'closed').toLowerCase();
    if (s === 'open') return 'open';
    if (s === 'snoozed' || s === 'waiting') return 'waiting';
    return 'resolved';
  }

  function mapConversationPriority(priority) {
    const p = String(priority ?? 'none').toLowerCase();
    if (p === 'priority' || p === 'high') return 'high';
    if (['low', 'medium', 'urgent'].includes(p)) return p;
    return 'none';
  }

  function prepareConversation(conv, plainMessages = false, catchup = false) {
    if (!isRecord(conv) || conv.id == null) return { conv, timeline: [], bytes: 0 };
    const timeline = extractConversationMessages(conv, plainMessages, catchup);
    const { conversation_parts, messages, source, ...fields } = conv;
    const thread = { ...fields, source: source && { type: source.type, subject: source.subject, author: source.author } };
    const bytes = Buffer.byteLength(JSON.stringify({ thread, timeline }));
    return { conv: thread, timeline, bytes };
  }

  const contactEmail = db.prepare('SELECT email FROM contacts WHERE workspace_id = ? AND id = ?');
  const linkEmailThread = db.prepare(`INSERT INTO email_threads(conversation_id, workspace_id, address, mailbox) VALUES (?, ?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET address = excluded.address, mailbox = excluded.mailbox`);

  // A usable address to email `email` (a contact's) from `mailbox`, or null.
  function emailAddress(email, mailbox) {
    const address = typeof email === 'string' ? email.trim() : '';
    if (!mailbox || address.length > 254 || !emailPattern.test(address) || address.toLowerCase() === mailbox.toLowerCase()) return null;
    return address;
  }

  // A conversation that started as an email in Intercom comes in as an email conversation, so the team's replies reach
  // the customer's inbox: { address, mailbox } to link it with, or null to bring it in as a chat (it didn't start as an
  // email, the workspace has no address to reply from, or the contact has no usable email address).
  async function importedEmailThread(ctx, conv, contactId) {
    if (conv.source?.type !== 'email') return null;
    if (ctx.mailbox === undefined) ctx.mailbox = (await mailboxOf(ctx.workspaceId)) || null;
    const address = emailAddress((await contactEmail.get(ctx.workspaceId, contactId))?.email, ctx.mailbox);
    return address ? { address, mailbox: ctx.mailbox } : null;
  }

  async function importConversations(ctx, list, { copyAttachments = false, prepared = false } = {}) {
    if (!Array.isArray(list) || !list.length) return;
    for (const entry of list) {
      const conv = prepared ? entry.conv : entry;
      if (!isRecord(conv) || conv.id == null) { ctx.summary.conversations.skipped++; continue; }
      const extId = String(conv.id);
      try {
        await ctx.records.attempt(async () => {
          const timeline = prepared ? entry.timeline : extractConversationMessages(conv);
          const historicalContactId = ctx.options.updatedSince ? null : (await resolveContactForConversation(ctx, conv));
          if (!ctx.options.updatedSince && !historicalContactId) { ctx.summary.conversations.failed++; return; }

          const status = mapConversationStatus(conv.state ?? conv.status);
          const priority = mapConversationPriority(conv.priority);
          const createdAt = timeline[0]?.at || toIsoTimestamp(conv.created_at) || new Date().toISOString();
          const lastMsgAt = timeline.at(-1)?.at || createdAt;
          const rawUpdatedAt = toIsoTimestamp(conv.updated_at);
          const updatedAt = rawUpdatedAt && rawUpdatedAt >= lastMsgAt ? rawUpdatedAt : lastMsgAt;

          const teamId = conv.team_assignee_id != null
            ? (ctx.teamMap.get(String(conv.team_assignee_id)) ?? (Number((await ctx.findMapped('team', conv.team_assignee_id))) || null))
            : null;
          const assigneeId = conv.admin_assignee_id != null
            ? (ctx.adminMap.get(String(conv.admin_assignee_id))?.localUserId ?? null)
            : null;
          const snoozedUntilRaw = conv.snoozed_until ? Date.parse(toIsoTimestamp(conv.snoozed_until) || '') : NaN;
          const snoozedUntil = status === 'waiting' && Number.isFinite(snoozedUntilRaw) ? snoozedUntilRaw : null;

          const rawSubject = conv.title || conv.source?.subject || timeline[0]?.body || `Intercom conversation #${extId}`;
          const subject = htmlToPlainText(rawSubject, 160).text.replace(/\s+/g, ' ').trim().slice(0, 160) || `Intercom conversation #${extId}`;

          const tagItems = Array.isArray(conv.tags?.tags) ? conv.tags.tags
            : Array.isArray(conv.tags?.data) ? conv.tags.data
            : Array.isArray(conv.tags) ? conv.tags : [];
          const imported = await transaction(async () => {
            let threadId = Number((await ctx.findMapped('conversation', extId))) || 0;
            let existing = ctx.options.updatedSince ? (await findHistoricalConversation.get(ctx.workspaceId, extId))
              : threadId ? (await findConversationById.get(ctx.workspaceId, threadId)) : null;
            if (ctx.options.updatedSince && existing && !threadId) {
              ctx.summary.conversations.failed++;
              ctx.warn('Skipped conversation #' + extId + ' because it was previously imported without this API source mapping.');
              return null;
            }
            if (ctx.options.updatedSince && threadId) {
              if (existing && existing.id !== threadId && ((await findConversationById.get(ctx.workspaceId, threadId)) ||
                  (await findThreadAlias.get(ctx.workspaceId, threadId))?.id !== existing.id)) {
                ctx.summary.conversations.failed++;
                ctx.warn('Skipped conversation #' + extId + ' because the API mapping and historical case disagree.');
                return null;
              }
              const primary = primaryConversationContact(conv);
              const sourceUserId = typeof primary?.external_id === 'string' ? primary.external_id.trim() : '';
              const sourceContactId = Number((await ctx.findMapped('contact', primary?.id ?? 'conv-contact-' + extId)));
              const mappedContactId = sourceContactId && (await survivingContact.get(ctx.workspaceId, sourceContactId, ctx.workspaceId))?.id;
              if (!(await verifiedCatchupOwner(ctx.workspaceId, existing?.contactId, sourceUserId)) ||
                  (!sourceUserId && mappedContactId !== existing?.contactId)) {
                ctx.summary.conversations.failed++;
                if (existing) {
                  ctx.summary.ownershipConflicts ??= [];
                  if (ctx.summary.ownershipConflicts.length < 100) {
                    ctx.summary.ownershipConflicts.push({ intercomId: extId, bettercomId: existing.id });
                  }
                }
                ctx.warn('Skipped conversation #' + extId + ' because its PlentyChat owner could not be verified.');
                return null;
              }
              threadId = existing.id;
            }
            const isNew = !existing;

            if (!existing) {
              if (ctx.options.updatedSince && conv.team_assignee_id != null && String(conv.team_assignee_id) !== '0' && !teamId) {
                ctx.summary.conversations.failed++;
                ctx.warn('Skipped conversation #' + extId + ' because its Intercom team is not mapped in PlentyChat.');
                return null;
              }
              if (ctx.options.updatedSince && conv.admin_assignee_id != null && !assigneeId && !ctx.adminCatalogAvailable) {
                ctx.summary.conversations.failed++;
                ctx.warn('Skipped conversation #' + extId + ' because Intercom could not verify its assignee.');
                return null;
              }
              if (ctx.options.updatedSince && (await someInOrder(tagItems, async tag => tag?.id != null && !tag.name &&
                  !ctx.tagCatalog?.has(String(tag.id)) && !(await ctx.findMapped('tag', tag.id))))) {
                ctx.summary.conversations.failed++;
                ctx.warn('Skipped conversation #' + extId + ' because Intercom could not verify its tags.');
                return null;
              }
              const contactId = historicalContactId ?? (await resolveContactForConversation(ctx, conv));
              if (!contactId) {
                ctx.summary.conversations.failed++;
                ctx.warn('Skipped conversation #' + extId + ' because its PlentyChat contact could not be safely verified.');
                return null;
              }
              const emailThread = await importedEmailThread(ctx, conv, contactId);
              threadId = await createThread(ctx.workspaceId, contactId, subject, status, assigneeId, createdAt,
                emailThread ? 'email' : 'chat', null, ctx.options.updatedSince ? teamId : null);
              if (emailThread) await linkEmailThread.run(threadId, ctx.workspaceId, emailThread.address, emailThread.mailbox);
              await ctx.remember('conversation', extId, threadId);
              await upsertHistoricalCase.run(ctx.workspaceId, 'intercom', extId, threadId);
              if (status !== 'open') await addStatusHistory.run(threadId, null, status, updatedAt);
              existing = await findConversationById.get(ctx.workspaceId, threadId);
              ctx.summary.conversations.created++;
            } else {
              ctx.summary.conversations.updated++;
            }

            const historicalCase = ctx.options.updatedSince ? (await findHistoricalConversation.get(ctx.workspaceId, extId)) : null;
            let addedMessages = 0;
            let latestAddedAt = null;
            // The reply sync decides after the loop which of its new messages are history and which are live replies.
            const liveAdded = [];
            for (const msg of timeline) {
              const msgKey = `${extId}:${msg.externalId}`;
              let localMsgId = Number((await ctx.findMapped('message', msgKey)));
              if (historicalCase && localMsgId && !(await messageBelongsTo.get(threadId, localMsgId))) localMsgId = 0;
              const authorId = msg.sender === 'customer'
                ? null
                : (ctx.adminMap.get(String(msg.author?.id ?? ''))?.localUserId ?? ctx.matchMember(msg.author) ?? null);
              const authorLabel = msg.sender !== 'customer' && !authorId && msg.author?.name ? `[${msg.author.name}] ` : '';
              const bodyLimit = historicalCase ? CATCHUP_MESSAGE_LIMIT : 4000;
              const finalBody = (authorLabel + msg.body).slice(0, bodyLimit);
              if (msg.truncated || finalBody.length < authorLabel.length + msg.body.length) {
                ctx.warn(`Conversation #${extId}: a message exceeded the ${bodyLimit.toLocaleString('en-US')}-character import limit.`);
              }
              if (localMsgId) {
                let expanded = 0;
                if (historicalCase && msg.legacyBody) {
                  const recovered = await mask(ctx.workspaceId, finalBody);
                  const expected = await mask(ctx.workspaceId, (authorLabel + msg.legacyBody).slice(0, 4000));
                  expanded = (await expandImportedMessage.run(recovered, threadId, localMsgId, expected)).changes;
                  if (!expanded && msg.attachments?.length) {
                    const current = (await importedMessageBodyAt.get(threadId, localMsgId))?.body;
                    if (current && attachmentQueryIndependent(current) === attachmentQueryIndependent(expected)) {
                      expanded = (await expandImportedMessage.run(recovered, threadId, localMsgId, current)).changes;
                    }
                  }
                }
                ctx.summary.messages[expanded ? 'updated' : 'skipped']++;
              } else {
                localMsgId = await insertMessage(threadId, msg.sender, authorId, finalBody, msg.at);
                await ctx.remember('message', msgKey, localMsgId);
                if (historicalCase && ctx.live) {
                  liveAdded.push({ id: localMsgId, key: msgKey, sender: msg.sender, body: finalBody, at: msg.at });
                } else if (historicalCase) {
                  await recordHistoricalMessage.run(historicalCase.caseId, msgKey, localMsgId);
                  await clearHistoricalNotification.run(ctx.workspaceId, threadId, localMsgId);
                }
                addedMessages++;
                if (!latestAddedAt || msg.at > latestAddedAt) latestAddedAt = msg.at;
                ctx.summary.messages.created++;
              }
              if (copyAttachments && Array.isArray(msg.attachments)) {
                for (const [attIdx, att] of msg.attachments.entries()) {
                  const key = `${msgKey}:att:${attIdx}`;
                  if (!att?.url || (await ctx.findMapped('attachment', key))) continue;
                  const filename = String(att.name || `attachment-${attIdx + 1}`).replace(/[\/\\"\u0000-\u001f\u007f]/g, '_').slice(0, 160);
                  await queueAttachment.run(ctx.workspaceId, ctx.sourceKey, key, threadId, localMsgId, filename, String(att.url));
                }
              }
            }

            // Fallback placeholder if Intercom conversation had zero text parts
            if (isNew && addedMessages === 0) {
              const fallbackId = await insertMessage(threadId, 'note', null, `Imported Intercom conversation #${extId} (no text messages).`, createdAt);
              await ctx.remember('message', `${extId}:placeholder`, fallbackId);
              ctx.summary.messages.created++;
            }

            // PlentyChat work is already live during catch-up. Local inbox edits do
            // not always move updated_at, so retain the destination state on existing cases.
            if (!ctx.options.updatedSince || isNew) {
              await updateConvMeta.run(status, priority, teamId, assigneeId, snoozedUntil, updatedAt, ctx.workspaceId, threadId);
            } else {
              if (latestAddedAt) await advanceThreadActivity.run(latestAddedAt, ctx.workspaceId, threadId, latestAddedAt);
              ctx.summary.conversations.localMetadataPreserved = (ctx.summary.conversations.localMetadataPreserved || 0) + 1;
              if (!ctx.live && status === 'open' && existing.status === 'resolved') {
                ctx.summary.conversations.openInIntercomResolvedInBettercom =
                  (ctx.summary.conversations.openInIntercomResolvedInBettercom || 0) + 1;
                ctx.summary.openConversationConflicts ??= [];
                ctx.summary.openConversationConflicts.push({ intercomId: extId, bettercomId: threadId });
              }
            }

            if (liveAdded.length) {
              // A customer message the sync adds is a live reply when no teammate has answered after it, in PlentyChat or
              // in Intercom. Intercom's bots (Fin, auto-replies) don't count as an answer. Everything else the sync adds
              // is history, like the rest of the import.
              const answeredAt = [(await latestTeammateReply.get(threadId))?.at,
                ...timeline.filter(msg => msg.sender === 'agent' && String(msg.author?.type ?? '').toLowerCase() === 'admin')
                  .map(msg => msg.at)].reduce((latest, at) => at && at > latest ? at : latest, '');
              const live = liveAdded.filter(msg => msg.sender === 'customer' && msg.at > answeredAt);
              for (const msg of liveAdded) {
                if (live.includes(msg)) continue;
                await recordHistoricalMessage.run(historicalCase.caseId, msg.key, msg.id);
                await clearHistoricalNotification.run(ctx.workspaceId, threadId, msg.id);
              }
              if (live.length) {
                const latest = live.at(-1);
                await ctx.live.onReply(threadId, latest.id, latest.body, latest.at);
                ctx.summary.liveReplies = (ctx.summary.liveReplies || 0) + live.length;
                ctx.summary.liveConversations = (ctx.summary.liveConversations || 0) + 1;
              }
            }

            if (!ctx.options.updatedSince || isNew) {
              const applied = new Set();
              for (const tagItem of tagItems) {
                const tagExtId = tagItem?.id != null ? String(tagItem.id) : null;
                const label = typeof tagItem === 'string' ? tagItem : tagItem?.name || ctx.tagCatalog?.get(tagExtId);
                let tag = tagExtId ? ctx.tagMap.get(tagExtId) : null;
                if (!tag && tagExtId && ctx.options.updatedSince) {
                  const localTagId = await ctx.findMapped('tag', tagExtId);
                  if (localTagId) tag = await contacts.tags.read(ctx.workspaceId, Number(localTagId));
                }
                if (!tag && label) tag = (await (await ensureTag(ctx, label, tagExtId))?.tag) ?? null;
                if (tag && !tag.archived && !applied.has(tag.id)) {
                  await conversationTags.apply(ctx.workspaceId, threadId, tag.id, true);
                  applied.add(tag.id);
                }
              }
            }

            // CSAT Rating (1-5)
            const rating = conv.conversation_rating;
            if (isRecord(rating) && Number.isSafeInteger(rating.rating) && rating.rating >= 1 && rating.rating <= 5 &&
                (!ctx.options.updatedSince || !(await hasRating.get(threadId)))) {
              const feedback = typeof rating.remark === 'string' ? rating.remark.trim().slice(0, 1000) : '';
              const ratedAt = toIsoTimestamp(rating.created_at) || updatedAt;
              await upsertRating.run(threadId, rating.rating, feedback, ratedAt);
            }

            return { id: threadId, isNew };
          });

          // Keep custom fields on existing cases under PlentyChat's ownership.
          if (imported && (!ctx.options.updatedSince || imported.isNew) && isRecord(conv.custom_attributes)) {
            for (const [key, rawVal] of Object.entries(conv.custom_attributes)) {
              if (rawVal === null || rawVal === undefined || rawVal === '' || typeof rawVal === 'object') continue;
              const field = ctx.convFieldMap.get(cleanKey(key));
              if (!field) continue;
              const coerced = coerceCustomAttributeValue(field, rawVal);
              if (coerced !== null) {
                try { await ctx.records.attempt(() => conversationFields.saveValue(ctx.workspaceId, imported.id, field.id, coerced)); }
                catch { /* ignore mismatched custom field value */ }
              }
            }
          }
        });
      } catch (error) {
        ctx.summary.conversations.failed++;
        ctx.warn(`Conversation #${extId}: ${error.message}`);
      }
    }
  }

  const centerSettings = center => ({
    name: center.name,
    heading: center.heading,
    description: center.description,
    theme: center.theme,
    languages: center.languages,
    enabled: Boolean(center.enabled),
    chatLink: Boolean(center.chatLink),
    indexable: Boolean(center.indexable),
    relatedArticles: Boolean(center.relatedArticles),
    showAuthor: Boolean(center.showAuthor),
    font: center.font,
    footerLinks: center.footerLinks,
    analyticsConsent: Boolean(center.analyticsConsent),
    analyticsMessage: center.analyticsMessage,
    revision: center.revision,
  });

  async function ensureCenterLanguages(ctx, centerId, locales) {
    if (!locales.length) return;
    const centers = (await knowledge.catalog(ctx.workspaceId)).centers;
    const center = await centers.find(c => c.id === centerId);
    if (!center) return;
    const merged = [...new Set([...center.languages, ...locales])].slice(0, 12);
    if (merged.length === center.languages.length) return;
    await knowledge.saveCenter(ctx.workspaceId, center.id, { ...centerSettings(center), languages: merged });
  }

  async function importKnowledgeBase(ctx, { helpCenters = [], collections = [], sections = [], articles = [], internalArticles = [] }) {
    const existingCatalog = await knowledge.catalog(ctx.workspaceId);
    let defaultCenter = (await existingCatalog.centers.find(c => c.id === ctx.options.helpCenterId)) || (await existingCatalog.centers[0]);
    if (!defaultCenter) fail(400, 'No Help Center is available in this workspace.');

    // 1. Help Centers (if multiple and no single target center forced, mirror extra centers; map primary to selected center)
    if (Array.isArray(helpCenters) && helpCenters.length) {
      const existingBySlug = new Map(existingCatalog.centers.map(c => [c.slug, c]));
      for (const [index, hc] of helpCenters.entries()) {
        if (!isRecord(hc) || hc.id == null) continue;
        const extId = String(hc.id);
        const mappedId = Number((await ctx.findMapped('help_center', extId)));
        if (mappedId && existingCatalog.centers.some(c => c.id === mappedId)) {
          ctx.centerMap.set(extId, mappedId);
          ctx.summary.helpCenters.skipped++;
          continue;
        }
        // If user chose a specific Help Center or this is the first Intercom Help Center, bind to defaultCenter
        if (ctx.options.helpCenterId || index === 0) {
          ctx.centerMap.set(extId, defaultCenter.id);
          await ctx.remember('help_center', extId, defaultCenter.id);
          ctx.summary.helpCenters.skipped++;
          continue;
        }
        const name = (typeof hc.display_name === 'string' && hc.display_name.trim() ? hc.display_name.trim() : hc.identifier || `Help Center ${index + 1}`).slice(0, 100);
        let slug = slugify(hc.identifier || name, `help-${index + 1}`);
        let suffix = 2;
        while (existingBySlug.has(slug)) slug = `${slug.slice(0, 42)}-${suffix++}`;
        try {
          const created = await knowledge.saveCenter(ctx.workspaceId, undefined, {
            slug,
            name,
            heading: name.slice(0, 110),
            description: '',
            theme: 'indigo',
            languages: ['en'],
            enabled: Boolean(hc.website_turned_on ?? true),
            chatLink: true,
          });
          existingBySlug.set(created.slug, created);
          ctx.centerMap.set(extId, created.id);
          await ctx.remember('help_center', extId, created.id);
          ctx.summary.helpCenters.created++;
        } catch (error) {
          ctx.centerMap.set(extId, defaultCenter.id);
          ctx.summary.helpCenters.failed++;
          ctx.warn(`Help Center "${name}": ${error.message}`);
        }
      }
    }

    const resolveCenterId = async hcId => {
      if (hcId != null && ctx.centerMap.has(String(hcId))) return ctx.centerMap.get(String(hcId));
      if (hcId != null) {
        const mapped = Number((await ctx.findMapped('help_center', hcId)));
        if (mapped && (await knowledge.catalog(ctx.workspaceId)).centers.some(c => c.id === mapped)) {
          ctx.centerMap.set(String(hcId), mapped);
          return mapped;
        }
      }
      return defaultCenter.id;
    };

    // 2. Collections & legacy Sections (topologically sorted so parents come before children, max depth 3)
    const combinedGroups = [
      ...(Array.isArray(collections) ? collections : []),
      ...(Array.isArray(sections) ? sections.map(s => ({ ...s, parent_id: s.parent_id ?? s.collection_id })) : []),
    ].filter(isRecord);

    if (combinedGroups.length) {
      const byExt = new Map(combinedGroups.filter(g => g.id != null).map(g => [String(g.id), g]));
      const depthCache = new Map();
      const getDepth = (id, stack = new Set()) => {
        if (!id || !byExt.has(id) || stack.has(id)) return 0;
        if (depthCache.has(id)) return depthCache.get(id);
        stack.add(id);
        const parent = byExt.get(id).parent_id != null ? String(byExt.get(id).parent_id) : null;
        const d = parent && byExt.has(parent) ? 1 + getDepth(parent, stack) : 0;
        depthCache.set(id, d);
        return d;
      };
      combinedGroups.sort((a, b) => getDepth(String(a.id ?? '')) - getDepth(String(b.id ?? '')) || (a.order ?? 0) - (b.order ?? 0));

      const existingGroups = (await knowledge.catalog(ctx.workspaceId)).groups;
      const centersByIdForCols = new Map((await knowledge.catalog(ctx.workspaceId)).centers.map(c => [c.id, c]));
      for (const group of combinedGroups) {
        if (group.id == null) continue;
        const extId = String(group.id);
        const centerId = await resolveCenterId(group.help_center_id);
        const name = (typeof group.name === 'string' && group.name.trim() ? group.name.trim() : `Collection ${extId}`).slice(0, 100);
        const description = typeof group.description === 'string' ? group.description.trim().slice(0, 360) : '';
        const position = Number.isSafeInteger(group.order) && group.order >= 0 ? Math.min(group.order, 10_000) : 0;

        // Extract translations
        const translations = {};
        if (isRecord(group.translated_content)) {
          for (const [loc, content] of Object.entries(group.translated_content)) {
            if (loc === 'type' || !isRecord(content) || typeof content.name !== 'string' || !content.name.trim()) continue;
            const normLoc = normalizeLocale(loc, '');
            if (normLoc && Object.keys(translations).length < 12) {
              translations[normLoc] = {
                name: content.name.trim().slice(0, 100),
                description: typeof content.description === 'string' ? content.description.trim().slice(0, 360) : '',
              };
            }
          }
        }

        // Resolve parent collection within the same Help Center (enforcing PlentyChat max depth of 3)
        let parentId = null;
        if (group.parent_id != null) {
          const parentRef = ctx.collectionMap.get(String(group.parent_id));
          if (parentRef && parentRef.centerId === centerId) {
            if (getDepth(extId) >= 3) {
              ctx.warn(`Collection "${name}": flattened nesting to 3 levels (PlentyChat maximum).`);
              parentId = parentRef.parentId ?? parentRef.id;
            } else {
              parentId = parentRef.id;
            }
          }
        }

        try {
          await ctx.records.attempt(async () => {
            const mappedId = Number((await ctx.findMapped('collection', extId)));
            const existing = mappedId ? existingGroups.find(g => g.id === mappedId && g.centerId === centerId) : null;
            const saved = await knowledge.saveGroup(ctx.workspaceId, existing ? existing.id : undefined, {
              centerId,
              parentId,
              name,
              description,
              position,
              translations,
            });
            ctx.collectionMap.set(extId, { id: saved.id, centerId, parentId });
            await ctx.remember('collection', extId, saved.id);
            // Register collection 301 redirect + internal link rewrite
            const center = await centersByIdForCols.get(centerId);
            if (center && typeof group.url === 'string' && group.url) {
              const targetUrl = helpPath(ctx.workspace.slug, center.slug, { collection: saved.id });
              const parsedUrl = URL.parse(group.url);
              const oldPath = parsedUrl?.pathname?.replace(/\/$/, '');
              ctx.urlRewriteMap.set(group.url.replace(/\/$/, ''), targetUrl);
              if (oldPath && oldPath.startsWith('/') && oldPath.length > 1) {
                ctx.urlRewriteMap.set(oldPath, targetUrl);
                if (ctx.options.createRedirects) {
                  const root = helpPath(ctx.workspace.slug, center.slug);
                  const inserted = await upsertCollectionRedirect.get(ctx.workspaceId, center.id, (root + oldPath).slice(0, 1500), saved.id);
                  if (inserted) ctx.summary.redirects.created++;
                }
              }
            }
            if (existing) ctx.summary.collections.updated++;
            else ctx.summary.collections.created++;
          });
        } catch (error) {
          ctx.summary.collections.failed++;
          ctx.warn(`Collection "${name}": ${error.message}`);
        }
      }
    }

    // 3. Public Help Center Articles (with multilingual translated_content + redirects)
    if (Array.isArray(articles) && articles.length) {
      const centerLocalesNeeded = new Map();
      const preparedArticles = [];

      for (const art of articles) {
        if (!isRecord(art) || art.id == null) { ctx.summary.articles.skipped++; continue; }
        const extId = String(art.id);
        const defaultLocale = normalizeLocale(art.default_locale || 'en', 'en');
        const localeEntries = new Map();

        const addLocale = (loc, item) => {
          const title = typeof item?.title === 'string' ? item.title.trim().slice(0, 180) : '';
          const description = typeof item?.description === 'string' ? item.description.trim().slice(0, 500) : '';
          const rawBody = typeof item?.body === 'string' ? item.body : '';
          if (!title) return;
          const isHtml = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i.test(rawBody);
          let body = rawBody.trim() ? (isHtml ? sanitizeArticleBody(richArticleBody(rawBody.slice(0, 23_000))) : rawBody.slice(0, 24_000)) : '';
          if (rawBody.length > 23_000) ctx.warn(`Article "${title}" (${loc}): content exceeded 23,000 characters and was trimmed.`);
          if (!body && rawBody.trim()) {
            const plain = htmlToPlainText(rawBody, 23_000).text;
            body = plain ? sanitizeArticleBody(richArticleBody(`<p>${plain}</p>`)) : '';
          }
          const published = String(item?.state ?? art.state ?? 'draft').toLowerCase() === 'published';
          const url = typeof item?.url === 'string' ? item.url : (typeof art.url === 'string' ? art.url : '');
          localeEntries.set(loc, { locale: loc, title, description, body, published, url });
        };

        if (isRecord(art.translated_content)) {
          for (const [loc, item] of Object.entries(art.translated_content)) {
            if (loc === 'type' || !isRecord(item)) continue;
            addLocale(normalizeLocale(loc, defaultLocale), item);
          }
        }
        if (!localeEntries.has(defaultLocale) && art.title) {
          addLocale(defaultLocale, art);
        }
        if (!localeEntries.size) {
          ctx.summary.articles.skipped++;
          continue;
        }

        // Placements from parent_ids or parent_id
        const parentIds = [
          ...(Array.isArray(art.parent_ids) ? art.parent_ids : []),
          ...(art.parent_id != null ? [art.parent_id] : []),
        ].map(String);
        const placementsByCenter = new Map();
        for (const pid of parentIds) {
          const col = ctx.collectionMap.get(pid);
          if (col && !placementsByCenter.has(col.centerId)) {
            placementsByCenter.set(col.centerId, { centerId: col.centerId, collectionId: col.id, position: 0 });
          }
        }
        if (!placementsByCenter.size) {
          const fallbackCenter = await resolveCenterId(art.help_center_id);
          placementsByCenter.set(fallbackCenter, { centerId: fallbackCenter, collectionId: null, position: 0 });
        }
        const placements = [...placementsByCenter.values()];
        for (const p of placements) {
          if (!centerLocalesNeeded.has(p.centerId)) centerLocalesNeeded.set(p.centerId, new Set());
          for (const loc of localeEntries.keys()) centerLocalesNeeded.get(p.centerId).add(loc);
        }

        preparedArticles.push({
          extId,
          defaultLocale: localeEntries.has(defaultLocale) ? defaultLocale : [...localeEntries.keys()][0],
          locales: [...localeEntries.values()].slice(0, 12),
          placements,
          bylineId: art.author_id != null ? (ctx.adminMap.get(String(art.author_id))?.localUserId ?? null) : null,
        });
      }

      // Ensure target Help Centers enable every imported article language
      for (const [centerId, locales] of centerLocalesNeeded) {
        try { await ensureCenterLanguages(ctx, centerId, [...locales]); }
        catch (error) { ctx.warn(`Help Center language setup: ${error.message}`); }
      }

      const centersById = new Map((await knowledge.catalog(ctx.workspaceId)).centers.map(c => [c.id, c]));

      for (const item of preparedArticles) {
        try {
          await ctx.records.attempt(async () => {
            let articleId = Number((await ctx.findMapped('article', item.extId))) || undefined;
            let existing = null;
            if (articleId !== undefined) {
              try { existing = await knowledge.article(ctx.workspaceId, articleId); }
              catch { articleId = undefined; existing = null; }
            }
            const ordered = [
              item.locales.find(l => l.locale === item.defaultLocale),
              ...item.locales.filter(l => l.locale !== item.defaultLocale),
            ].filter(Boolean);

            let saved = existing;
            for (const [idx, loc] of ordered.entries()) {
              const shouldPublish = ctx.options.publishArticles && loc.published && Boolean(loc.body);
              const action = shouldPublish ? 'publish' : 'save';
              saved = await knowledge.saveArticle(ctx.workspaceId, ctx.actorId, saved ? saved.id : undefined, {
                kind: 'public',
                action,
                locale: loc.locale,
                title: loc.title,
                description: loc.description,
                body: loc.body,
                placements: item.placements,
                ...(idx === 0 && item.bylineId ? { bylineId: item.bylineId } : {}),
                ...(saved && { revision: saved.revision }),
              });

              // Save 301 redirect from old Intercom article URL (even when importing as draft: legacyArticleRedirect activates it once published)
              if (loc.url) {
                const parsedUrl = URL.parse(loc.url);
                const oldPath = parsedUrl?.pathname?.replace(/\/$/, '');
                const primaryCenter = await centersById.get(item.placements[0]?.centerId);
                if (primaryCenter) {
                  const newTarget = helpPath(ctx.workspace.slug, primaryCenter.slug, { article: saved.id, locale: loc.locale });
                  ctx.urlRewriteMap.set(loc.url.replace(/\/$/, ''), newTarget);
                  if (oldPath && oldPath.startsWith('/') && oldPath.length > 1) ctx.urlRewriteMap.set(oldPath, newTarget);
                }
                if (ctx.options.createRedirects && oldPath && oldPath.startsWith('/') && oldPath.length > 1) {
                  for (const placement of item.placements) {
                    const center = await centersById.get(placement.centerId);
                    if (!center) continue;
                    const root = helpPath(ctx.workspace.slug, center.slug);
                    const sourcePath = (root + oldPath).slice(0, 1500);
                    if (!sourcePath.endsWith('/feedback')) {
                      const inserted = await upsertRedirect.get(ctx.workspaceId, center.id, sourcePath, saved.id);
                      if (inserted) ctx.summary.redirects.created++;
                    }
                  }
                }
              }
            }

            await ctx.remember('article', item.extId, saved.id);
            ctx.importedArticleIds.add(saved.id);
            if (existing) ctx.summary.articles.updated++;
            else ctx.summary.articles.created++;
          });
        } catch (error) {
          ctx.summary.articles.failed++;
          ctx.warn(`Article "${item.locales[0]?.title || item.extId}": ${error.message}`);
        }
      }
    }

    // 4. Internal Articles -> organized into an "Intercom internal articles" folder
    if (Array.isArray(internalArticles) && internalArticles.length) {
      let folderId = (await knowledge.catalog(ctx.workspaceId)).groups.find(g => g.centerId === null && cleanKey(g.name) === 'intercom internal articles')?.id ?? null;
      if (folderId === null) {
        try {
          folderId = (await knowledge.saveGroup(ctx.workspaceId, undefined, { name: 'Intercom internal articles', description: 'Imported from Intercom' })).id;
        } catch {
          folderId = null;
        }
      }
      for (const art of internalArticles) {
        if (!isRecord(art) || art.id == null) { ctx.summary.internalArticles.skipped++; continue; }
        const extId = String(art.id);
        const title = (typeof art.title === 'string' && art.title.trim() ? art.title.trim() : `Internal article ${extId}`).slice(0, 180);
        const rawBody = typeof art.body === 'string' ? art.body : '';
        const isHtml = /<\/?[a-z][a-z0-9]*(?:\s[^>]*)?>/i.test(rawBody);
        const body = rawBody.trim() ? (isHtml ? sanitizeArticleBody(richArticleBody(rawBody.slice(0, 23_000))) : rawBody.slice(0, 24_000)) : '';
        const locale = normalizeLocale(art.default_locale || 'en', 'en');
        try {
          let articleId = Number((await ctx.findMapped('internal_article', extId))) || undefined;
          let existing = null;
          if (articleId !== undefined) {
            try { existing = await knowledge.article(ctx.workspaceId, articleId); }
            catch { articleId = undefined; existing = null; }
          }
          const saved = await knowledge.saveArticle(ctx.workspaceId, ctx.actorId, existing ? existing.id : undefined, {
            kind: 'internal',
            action: 'save',
            locale: existing ? existing.primaryLocale : locale,
            title,
            description: typeof art.description === 'string' ? art.description.trim().slice(0, 500) : '',
            body,
            folderId,
            ...(existing && { revision: existing.revision }),
          });
          await ctx.remember('internal_article', extId, saved.id);
          ctx.importedArticleIds.add(saved.id);
          if (existing) ctx.summary.internalArticles.updated++;
          else ctx.summary.internalArticles.created++;
        } catch (error) {
          ctx.summary.internalArticles.failed++;
          ctx.warn(`Internal article "${title}": ${error.message}`);
        }
      }
    }

    // 5. Rewrite internal links between imported Intercom articles/collections to PlentyChat URLs
    await rewriteInternalArticleLinks(ctx);
  }

  async function rewriteInternalArticleLinks(ctx) {
    if (!ctx.urlRewriteMap.size || !ctx.importedArticleIds.size) return;
    for (const articleId of ctx.importedArticleIds) {
      let current;
      try { current = await knowledge.article(ctx.workspaceId, articleId); } catch { continue; }
      for (const tr of current.translations) {
        if (!tr.body || !isRichArticle(tr.body)) continue;
        const html = richArticleHTML(tr.body);
        let changed = false;
        const updatedHtml = html.replace(/href="([^"]+)"/g, (match, rawHref) => {
          const clean = rawHref.replace(/&amp;/g, '&').replace(/\/$/, '');
          const direct = ctx.urlRewriteMap.get(clean);
          const parsed = !direct ? URL.parse(clean) : null;
          const byPath = !direct && parsed ? ctx.urlRewriteMap.get(parsed.pathname.replace(/\/$/, '')) : null;
          const replacement = direct || byPath;
          if (!replacement) return match;
          changed = true;
          return `href="${replacement}"`;
        });
        if (!changed) continue;
        try {
          const action = tr.publishedAt ? 'publish' : 'save';
          current = await knowledge.saveArticle(ctx.workspaceId, ctx.actorId, current.id, {
            kind: current.kind,
            action,
            locale: tr.locale,
            title: tr.title,
            description: tr.description,
            body: richArticleBody(updatedHtml),
            placements: current.placements.map(({ centerId, collectionId, position }) => ({ centerId, collectionId, position })),
            revision: current.revision,
          });
        } catch { /* ignore link rewrite errors */ }
      }
    }
  }

  async function mirrorArticleImages(ctx, client) {
    if (!ctx.options.mirrorArticleImages || !ctx.importedArticleIds.size) return;
    for (const articleId of ctx.importedArticleIds) {
      let current;
      try { current = await knowledge.article(ctx.workspaceId, articleId); } catch { continue; }
      for (const tr of current.translations) {
        if (!tr.body || !isRichArticle(tr.body)) continue;
        const html = richArticleHTML(tr.body);
        const matches = [...html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi)];
        if (!matches.length) continue;
        const replacements = new Map();
        for (const match of matches) {
          const src = match[1].replace(/&amp;/g, '&');
          if (!/^https?:\/\//i.test(src) || replacements.has(src)) continue;
          const cacheKey = `${articleId}:${src}`;
          const cachedUrl = await ctx.findMapped('article_image', cacheKey);
          if (cachedUrl) {
            replacements.set(src, cachedUrl);
            ctx.summary.articleImages.skipped++;
            continue;
          }
          try {
            const downloaded = await client.downloadIntercomAsset(src, 2_000_000);
            if (!downloaded) continue;
            const detected = rasterMimeType(downloaded.buffer);
            if (!detected) continue;
            const stored = await knowledge.addImage(ctx.workspaceId, articleId, {
              type: detected,
              encoded: downloaded.buffer.toString('base64'),
            });
            await ctx.remember('article_image', cacheKey, stored.url);
            replacements.set(src, stored.url);
            ctx.summary.articleImages.created++;
          } catch (error) {
            if (error.canceled) throw error;
            ctx.summary.articleImages.failed++;
          }
        }
        if (!replacements.size) continue;
        const updatedHtml = html.replace(/(<img\b[^>]*\bsrc=")([^"]+)("[^>]*>)/gi, (full, pre, rawSrc, post) => {
          const key = rawSrc.replace(/&amp;/g, '&');
          const mapped = replacements.get(key);
          return mapped ? `${pre}${mapped}${post}` : full;
        });
        try {
          const action = tr.publishedAt ? 'publish' : 'save';
          current = await knowledge.saveArticle(ctx.workspaceId, ctx.actorId, current.id, {
            kind: current.kind,
            action,
            locale: tr.locale,
            title: tr.title,
            description: tr.description,
            body: richArticleBody(updatedHtml),
            placements: current.placements.map(({ centerId, collectionId, position }) => ({ centerId, collectionId, position })),
            revision: current.revision,
          });
        } catch (error) {
          ctx.warn(`Article #${articleId} image rewrite: ${error.message}`);
        }
      }
    }
  }

  function helpCenterPageUrl(hc) {
    for (const value of [hc.url, hc.url_prefix]) {
      const url = sanitizeUrl(value);
      if (url) return url;
    }
    const identifier = typeof hc.identifier === 'string' ? hc.identifier.trim() : '';
    return /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(identifier) ? `https://intercom.help/${identifier}/` : null;
  }

  const helpCenterLabel = hc => themeText(hc.display_name, 100) || themeText(hc.identifier, 100) || String(hc.id);

  // A missing or unreadable page skips only that Help Center's branding, never the rest of the import.
  async function fetchHelpCenterBranding(ctx, client, helpCenters) {
    const pages = new Map();
    for (const hc of helpCenters.slice(0, 20)) {
      if (!isRecord(hc) || hc.id == null) continue;
      let theme = isRecord(hc.theme) ? intercomHelpCenterTheme(hc.theme) : null;
      const url = helpCenterPageUrl(hc);
      if (!theme && hc.website_turned_on !== false && url) {
        try {
          const html = await client.fetchHelpCenterPage(url);
          theme = html ? intercomHelpCenterTheme(html) : null;
        } catch (error) {
          if (error.canceled) throw error;
        }
        if (!theme) ctx.warn(`Help Center "${helpCenterLabel(hc)}": its public page could not be read, so its branding was not imported.`);
      }
      if (!theme) continue;
      let logo = null;
      if (theme.logo) {
        try {
          const downloaded = await client.downloadIntercomAsset(theme.logo, 2_000_000);
          const type = downloaded && rasterMimeType(downloaded.buffer);
          if (type) logo = { type, encoded: downloaded.buffer.toString('base64') };
          else ctx.warn(`Help Center "${helpCenterLabel(hc)}": the logo is not a PNG, JPEG, GIF, or WebP image, so upload it in Help Center settings.`);
        } catch (error) {
          if (error.canceled) throw error;
          ctx.warn(`Help Center "${helpCenterLabel(hc)}": the logo could not be copied (${error.message}).`);
        }
      }
      pages.set(String(hc.id), { theme, logo });
    }
    return pages;
  }

  function bundleHelpCenterBranding(ctx, helpCenters) {
    const pages = new Map();
    for (const hc of helpCenters) {
      const theme = isRecord(hc) && hc.id != null && isRecord(hc.theme) ? intercomHelpCenterTheme(hc.theme) : null;
      if (!theme) continue;
      if (theme.logo) ctx.warn('File imports do not download Help Center logos. Run an API import or upload the logo in Help Center settings.');
      pages.set(String(hc.id), { theme, logo: null });
    }
    return pages;
  }

  async function importBranding(ctx, helpCenters, pages) {
    if (!pages.size) return;
    const centers = (await knowledge.catalog(ctx.workspaceId)).centers;
    const fallback = (await centers.find(c => c.id === ctx.options.helpCenterId)) || (await centers[0]);
    const branded = new Set();
    let primary = null;
    for (const [index, hc] of helpCenters.entries()) {
      const page = isRecord(hc) && hc.id != null ? pages.get(String(hc.id)) : null;
      if (!page) continue;
      const extId = String(hc.id);
      const centerId = ctx.centerMap.get(extId) ?? (Number((await ctx.findMapped('help_center', extId))) || (index === 0 ? fallback?.id : null));
      let center = await centers.find(c => c.id === centerId);
      // When several Intercom Help Centers import into one PlentyChat Help Center, the first one's branding wins.
      if (!center || branded.has(center.id)) {
        ctx.summary.helpCenterBranding.skipped++;
        continue;
      }
      branded.add(center.id);
      const { theme, logo } = page;
      const next = {
        theme: helpCustomColor(theme.headerColor) ?? center.theme,
        heading: theme.headline ?? center.heading,
        description: theme.subheadline ?? center.description,
        font: theme.font ?? center.font,
      };
      const saved = logo && (await knowledge.logo(ctx.workspaceId, center.slug, true));
      const bytes = logo && Buffer.from(logo.encoded, 'base64');
      // A logo moved to the file store is compared by its checksum (file-store.mjs).
      const logoChanged = Boolean(logo) && !(saved?.type === logo.type &&
        (saved.contentKey ? saved.contentSha256 === sha256(bytes) : Buffer.from(saved.content).equals(bytes)));
      try {
        if (logoChanged || Object.entries(next).some(([key, value]) => center[key] !== value)) {
          center = await knowledge.saveCenter(ctx.workspaceId, center.id, { ...centerSettings(center), ...next, ...(logoChanged && { logo }) });
          ctx.summary.helpCenterBranding.updated++;
        } else {
          ctx.summary.helpCenterBranding.skipped++;
        }
      } catch (error) {
        ctx.summary.helpCenterBranding.failed++;
        ctx.warn(`Help Center "${center.name}" branding: ${error.message}`);
        continue;
      }
      primary ??= { center, color: theme.color ?? theme.headerColor };
    }
    if (primary) await brandMessenger(ctx, primary);
  }

  // Intercom's API has no Messenger styling, so the Messenger borrows the Help Center brand color. It only fills
  // colors and the Help Center link that are still unset, so choices made in PlentyChat are never replaced.
  async function brandMessenger(ctx, { center, color }) {
    if (!messengerBrands) return;
    const { brands, defaults } = await messengerBrands.list(ctx.workspaceId);
    const current = brands.find(brand => brand.origin === '');
    const config = current ?? defaults;
    const palettes = structuredClone(config.palettes);
    if (color && palettes.light.action === defaults.palettes.light.action) palettes.light.action = color;
    if (color && palettes.dark.action === defaults.palettes.dark.action) palettes.dark.action = darkModeAction(color);
    const linked = config.helpCenter ?? '';
    const helpCenter = linked || (center.enabled ? center.slug : '');
    const recolored = ['light', 'dark'].some(mode => palettes[mode].action !== config.palettes[mode].action);
    if (!recolored && helpCenter === linked) {
      ctx.summary.messengerBranding.skipped++;
      return;
    }
    const { theme, side, horizontal, vertical } = config;
    try {
      await messengerBrands.save(ctx.workspaceId, current?.id, {
        name: current?.name ?? (ctx.workspace.name || 'Messenger').slice(0, 80),
        origin: '', theme, side, horizontal, vertical, palettes, helpCenter,
        ...(current && { revision: current.revision }),
      });
      ctx.summary.messengerBranding[current ? 'updated' : 'created']++;
      if (recolored) ctx.warn('Intercom’s API does not share Messenger colors, so the Messenger now uses your Intercom Help Center brand color. Review it in Settings → Messenger brands.');
    } catch (error) {
      ctx.summary.messengerBranding.failed++;
      ctx.warn(`Messenger branding: ${error.message}`);
    }
  }

  // `after` skips queued images up to that queue id: the reply sync copies only the images it queued itself.
  function createAttachmentCopy(ctx, client, cutoff, after = 0) {
    let lastId = after;
    let task = null;
    let error = null;
    let reportProgress = null;
    let batchCount = 0;
    const failures = ctx.summary.attachmentFailures = { sourceAccess: 0, network: 0, storage: 0, size: 0 };
    const read = (after, limit) => nextAttachments.all(ctx.workspaceId, ctx.sourceKey, after, cutoff, cutoff, limit);

    function refreshLinks(id) {
      return client.getConversation(id).then(conversation => {
        const links = new Map();
        for (const message of extractConversationMessages(conversation, true)) {
          for (const [index, attachment] of message.attachments.entries()) {
            if (attachment?.url) links.set(`${id}:${message.externalId}:att:${index}`, attachment.url);
          }
        }
        return links;
      });
    }

    async function loadImage(item, refreshes, maxBytes) {
      const load = url => client.downloadIntercomAsset(url, maxBytes, { retryable: true });
      try {
        return await load(item.url);
      } catch (error) {
        if (!error.refreshAttachment) throw error;
        const sourceId = /^(\d+):.+:att:\d+$/.exec(item.key)?.[1] ??
          (await sourceConversationForLocalId.get(ctx.workspaceId, ctx.sourceKey, String(item.conversationId)))?.id;
        if (!sourceId) throw error;
        if (!refreshes.has(sourceId)) refreshes.set(sourceId, refreshLinks(sourceId));
        const updated = (await refreshes.get(sourceId)).get(item.key);
        if (!updated || updated === item.url) throw error;
        item.url = updated;
        return load(updated);
      }
    }

    async function download(item, refreshes, maxBytes) {
      if ((await ctx.findMapped('attachment', item.key))) return { item };
      try {
        const file = await loadImage(item, refreshes, maxBytes);
        const mime = file && rasterMimeType(file.buffer);
        return mime ? { item, mime, content: file.buffer } : { item };
      } catch (cause) {
        if (cause.canceled) throw cause;
        if (cause.responseTooLarge && maxBytes === ATTACHMENT_DOWNLOAD_BYTES) return { item, needsLargerDownload: true };
        if (cause.responseTooLarge) failures.size++;
        else if (cause.refreshAttachment || [401, 403, 404].includes(cause.status)) failures.sourceAccess++;
        else failures.network++;
        ctx.summary.attachments.failed++;
        return null;
      }
    }

    async function storeBatch(batch) {
      for (const { item, mime, content } of batch) {
        try {
          await transaction(async () => {
            if (mime) {
              await chatAttachments.attach(ctx.workspaceId, item.conversationId, item.messageId, [{
                filename: item.filename, mime, caption: '', content,
              }]);
              await ctx.remember('attachment', item.key, `${item.messageId}:${item.filename}`);
            }
            await deleteAttachment.run(item.id);
          });
          if (mime) ctx.summary.attachments.created++;
          else ctx.summary.attachments.skipped++;
        } catch {
          failures.storage++;
          ctx.summary.attachments.failed++;
        }
      }
    }

    async function drain() {
      let batch;
      while ((batch = await read(lastId, ATTACHMENT_QUEUE_PAGE_SIZE)).length) {
        const refreshes = new Map();
        const largeImages = [];
        let pending = [];
        let bytes = 0;
        const flush = async () => {
          if (!pending.length) return;
          await transaction(async () => storeBatch(pending));
          pending = [];
          bytes = 0;
        };
        await mapConcurrent(batch, ATTACHMENT_DOWNLOAD_BATCH_SIZE, async item => {
          const outcome = await download(item, refreshes, ATTACHMENT_DOWNLOAD_BYTES);
          if (!outcome) return;
          if (outcome.needsLargerDownload) {
            largeImages.push(item);
            return;
          }
          const length = outcome.content?.length ?? 0;
          if (pending.length === ATTACHMENT_WRITE_BATCH_SIZE || bytes + length > ATTACHMENT_WRITE_BATCH_BYTES) await flush();
          pending.push(outcome);
          bytes += length;
        });
        await flush();
        // Keep larger originals out of the concurrent pool and give each its own durable write.
        for (const item of largeImages) {
          const outcome = await download(item, refreshes, ATTACHMENT_WRITE_BATCH_BYTES);
          if (outcome) await storeBatch([outcome]);
          await yieldToServer();
        }
        await yieldToServer();
        lastId = batch.at(-1).id;
        if (++batchCount % 2 === 0) reportProgress?.();
      }
    }

    function start() {
      if (!task && !error) {
        task = drain().catch(cause => { error = cause; }).finally(() => { task = null; });
      }
    }

    return {
      start,
      pending: async () => (await read(0, 1)).length > 0,
      async finish(onProgress) {
        reportProgress = onProgress;
        do {
          start();
          await task;
        } while (!error && (await read(lastId, 1)).length);
        if (error) throw error;
      },
      async wait() { await task; },
    };
  }

  async function importContactEvents(ctx, list, fallbackContactId = null) {
    if (!Array.isArray(list) || !list.length) return;
    await transaction(async () => {
      for (const raw of list) {
        if (!isRecord(raw) || !raw.event_name) { ctx.summary.events.skipped++; continue; }
        try {
          await ctx.records.attempt(async () => {
            let contactId = fallbackContactId;
            if (!contactId && raw.intercom_user_id != null) {
              contactId = ctx.contactMap.get(String(raw.intercom_user_id)) || Number((await ctx.findMapped('contact', raw.intercom_user_id))) || null;
            }
            if (!contactId && raw.contact_id != null) {
              contactId = ctx.contactMap.get(String(raw.contact_id)) || Number((await ctx.findMapped('contact', raw.contact_id))) || null;
            }
            if (!contactId && raw.user_id != null) {
              contactId = (await contacts.findExternal(ctx.workspaceId, String(raw.user_id))) || null;
            }
            if (!contactId && typeof raw.email === 'string' && raw.email.trim()) {
              const matches = await contacts.matchingEmail(ctx.workspaceId, raw.email.trim());
              if (matches.length === 1) contactId = matches[0];
            }
            if (!contactId) { ctx.summary.events.skipped++; return; }
            const rawTs = raw.created_at ?? raw.occurred_at;
            let createdAt = Number.isSafeInteger(rawTs) ? rawTs : NaN;
            if (!Number.isFinite(createdAt)) {
              const iso = toIsoTimestamp(rawTs);
              createdAt = iso ? Math.floor(Date.parse(iso) / 1000) : Math.floor(Date.now() / 1000);
            }
            const cleanMeta = {};
            if (isRecord(raw.metadata)) {
              for (const [k, v] of Object.entries(raw.metadata)) {
                if (!k.trim() || v === null || v === undefined) continue;
                if (typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)) cleanMeta[k] = v;
                else if (isRecord(v) && Number.isSafeInteger(v.amount) && typeof v.currency === 'string' && /^[A-Z]{3}$/.test(v.currency)) {
                  cleanMeta[k] = { amount: v.amount, currency: v.currency };
                } else if (isRecord(v) && typeof v.url === 'string' && typeof v.value === 'string' && sanitizeUrl(v.url)) {
                  cleanMeta[k] = { url: sanitizeUrl(v.url), value: v.value };
                }
              }
            }
            const parsed = parseEvent({ event_name: String(raw.event_name), created_at: createdAt, metadata: cleanMeta });
            const res = await insertContactEvent.run(ctx.workspaceId, contactId, parsed.name, parsed.occurredAt, parsed.metadata);
            if (res.changes > 0) {
              ctx.summary.events.created++;
            } else if (parsed.metadata !== '{}' &&
              (await fillContactEventMetadata.run(parsed.metadata, ctx.workspaceId, contactId, parsed.name, parsed.occurredAt)).changes > 0) {
              ctx.summary.events.updated++;
            } else ctx.summary.events.skipped++;
            const eventId = res.changes > 0 ? res.lastInsertRowid
              : (await matchingEventId.get(ctx.workspaceId, contactId, parsed.name, parsed.occurredAt))?.id;
            if (eventId != null && ctx.sourceKey.startsWith('api:') && (await ctx.findMapped('contact_event', eventId)) !== String(eventId)) {
              await ctx.remember('contact_event', eventId, eventId);
            }
          });
        } catch (error) {
          ctx.summary.events.failed++;
          ctx.warn(`Event "${raw.event_name || 'unknown'}": ${error.message}`);
        }
      }
    });
  }

  async function verifyEventRows(ctx, contactId, rows, upperBound) {
    const matches = [];
    for (const event of rows) {
      const timestamp = Date.parse(toIsoTimestamp(event.created_at) || '') / 1000;
      if (!Number.isSafeInteger(timestamp) || timestamp >= upperBound) continue;
      let name;
      try { name = eventName(event.event_name); } catch { continue; }
      const match = await matchingEventId.get(ctx.workspaceId, contactId, name, timestamp);
      if (match && (await ctx.findMapped('contact_event', match.id)) !== String(match.id)) matches.push(match.id);
    }
    if (matches.length) await transaction(async () => {
      for (const id of matches) await ctx.remember('contact_event', id, id);
    });
  }

  // Intercom's count for each event includes occurrences older than the 90 days it lists. Keep the difference so
  // "occurred N times" filters match Intercom; events recorded later still add to the count as rows.
  function boundedEventTotals(ctx, history, events, before) {
    const names = new Set(events.map(event => event.event_name));
    return history.totals.filter(total => names.has(total.name)).flatMap(total => {
      const last = Date.parse(toIsoTimestamp(total.last) || '') / 1000;
      if (!(last >= before)) return [total];
      const first = Date.parse(toIsoTimestamp(total.first) || '') / 1000;
      if (!(first >= ctx.summary.updateWindow.from)) {
        ctx.summary.events.totalsPending = (ctx.summary.events.totalsPending || 0) + 1;
        ctx.warn('Kept the historical event count where Intercom could not verify all events after the cutoff.');
        return [];
      }
      const excluded = new Set();
      for (const event of history.events) {
        if (event.event_name !== total.name) continue;
        const at = Date.parse(toIsoTimestamp(event.created_at) || '') / 1000;
        if (at >= before && at <= last) excluded.add(at);
      }
      return [{ ...total, count: total.count - excluded.size, last: before - 1 }];
    });
  }

  async function importEventTotals(ctx, contactId, totals, unverifiedLegacy = new Set()) {
    if (!totals?.length) return;
    await transaction(async () => {
      for (const total of totals) {
        let name;
        try { name = eventName(total.name); } catch { continue; }
        const lastSeen = toIsoTimestamp(total.last);
        if (!Number.isSafeInteger(total.count) || total.count < 0 || !lastSeen) continue;
        const last = Math.floor(Date.parse(lastSeen) / 1000);
        const window = ctx.summary.updateWindow;
        const sourceKey = window ? ctx.sourceKey : null;
        // Keep the historical remainder until the existing rows have been matched to this source.
        if (unverifiedLegacy.has(name)) continue;
        const listed = (await listedEvents.get(ctx.workspaceId, contactId, name, last, sourceKey, sourceKey)).total;
        let unlisted = total.count - listed;
        if (window) {
          if (last >= window.before) continue;
          const previous = (await readUnlistedEvents.get(ctx.workspaceId, contactId, name))?.occurrences;
          const provisionalKey = JSON.stringify([contactId, name]);
          const previousEstimate = Number((await findRecord.get(ctx.workspaceId, ctx.sourceKey,
            'provisional_unlisted_events', provisionalKey))?.localId) || 0;
          if (!previous && !previousEstimate) continue;
          unlisted = Math.min(unlisted, previousEstimate || previous);
          if (previousEstimate) await clearUnlistedProvisional.run(ctx.workspaceId, ctx.sourceKey, provisionalKey);
        }
        if (unlisted > 0) await saveUnlistedEvents.run(ctx.workspaceId, contactId, name, unlisted);
        else await clearUnlistedEvents.run(ctx.workspaceId, contactId, name);
      }
    });
  }

  // Companies arrive a page at a time and each page is saved as it comes. Intercom's scroll can't continue after a
  // restart, so the next run reads them again from the start; saving them again changes nothing.
  async function importApiCompanies(ctx, client, jobId) {
    const workspaceId = ctx.workspaceId;
    let processed = 0;
    let restarted = false;
    try {
      for await (const { items, restarts } of client.scrollCompanies()) {
        if (restarts && !restarted) {
          restarted = true;
          ctx.warn('Intercom’s company list restarted partway through, so some companies were read twice. Nothing was duplicated.');
        }
        processed += items.length;
        await persistJob(ctx, jobId, { phase: 'companies' }, async () => {
          await importCompanies(ctx, items);
          await saveCursorRow.run(workspaceId, ctx.sourceKey, 'companies', null, processed, 0, new Date().toISOString());
        });
        await yieldToServer();
      }
      await saveCursorRow.run(workspaceId, ctx.sourceKey, 'companies', null, processed, 1, new Date().toISOString());
    } catch (error) {
      if (error.canceled || error.status === 401) throw error;
      if (error.scopeDenied || error.status === 403) {
        ctx.warn('Skipped companies: your Intercom access token does not include permission for this scope.');
      } else {
        ctx.warn(`Companies stopped after ${processed.toLocaleString('en-US')} from Intercom: ${String(error.message).replace(/\.?$/, '.')} Run the import again to bring in the rest.`);
      }
    }
  }

  async function importWorkflows(ctx, list) {
    if (!workflows || !Array.isArray(list) || !list.length) return;
    const allTeams = new Map((await inboxTeams.list(ctx.workspaceId)).map(t => [cleanKey(t.name), t.id]));
    const supportedEvents = new Set(['first', 'any', 'reusable', 'page', 'element', 'sla_soon', 'sla_breached', 'call_connected', 'call_ended']);

    const mapActions = async rawActions => {
      if (!Array.isArray(rawActions)) return [];
      const out = [];
      for (const item of rawActions.slice(0, 10)) {
        if (!isRecord(item)) continue;
        const kind = String(item.kind ?? item.type ?? '').toLowerCase();
        if (kind === 'tag') {
          let tagId = Number.isSafeInteger(item.value) ? item.value : null;
          if (!tagId && item.tag_id != null) tagId = ctx.tagMap.get(String(item.tag_id))?.id ?? (Number((await ctx.findMapped('tag', item.tag_id))) || null);
          if (!tagId && (item.tag || (typeof item.value === 'string' && item.value.trim()))) {
            tagId = (await (await ensureTag(ctx, item.tag || item.value))?.tag)?.id ?? null;
          }
          out.push({ kind: 'tag', value: tagId ?? '' });
        } else if (kind === 'team') {
          let teamId = Number.isSafeInteger(item.value) ? item.value : null;
          if (!teamId && item.team_id != null) teamId = ctx.teamMap.get(String(item.team_id)) ?? (Number((await ctx.findMapped('team', item.team_id))) || null);
          if (!teamId && (item.team || (typeof item.value === 'string' && item.value.trim()))) {
            teamId = allTeams.get(cleanKey(item.team || item.value)) ?? null;
          }
          out.push({ kind: 'team', value: teamId ?? '' });
        } else if (kind === 'state' || kind === 'status') {
          out.push({ kind: 'state', value: mapConversationStatus(item.value ?? item.state) });
        } else if (kind === 'reply' || kind === 'note') {
          const text = htmlToPlainText(String(item.value ?? item.body ?? ''), 2000, true).text;
          if (text) out.push({ kind, value: text });
        }
      }
      return out;
    };

    for (const [index, raw] of list.entries()) {
      if (!isRecord(raw)) continue;
      const extId = raw.id != null ? String(raw.id) : `workflow-${index + 1}`;
      const title = (typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim()
        : typeof raw.name === 'string' && raw.name.trim()
          ? raw.name.trim()
          : `Intercom workflow ${index + 1}`).slice(0, 90);
      try {
        const mappedId = Number((await ctx.findMapped('workflow', extId))) || 0;
        let existing = null;
        if (mappedId) {
          try { existing = await workflows.detail(ctx.workspaceId, mappedId); } catch { existing = null; }
        }
        if (existing?.active) {
          ctx.summary.workflows.skipped++;
          ctx.warn(`Workflow "${existing.title}": skipped because it is already live in PlentyChat.`);
          continue;
        }

        const rawTrigger = isRecord(raw.trigger) ? raw.trigger : {};
        const ev = supportedEvents.has(String(rawTrigger.event || '').toLowerCase())
          ? String(rawTrigger.event).toLowerCase()
          : 'first';
        const rawChannels = Array.isArray(rawTrigger.channels) ? rawTrigger.channels.filter(c => c === 'chat' || c === 'email') : ['chat'];
        const trigger = {
          event: ev,
          channels: rawChannels.length ? [...new Set(rawChannels)] : ['chat'],
          ...(rawTrigger.segment && { segment: resolveSegmentReference(ctx, rawTrigger.segment, 'all-users') }),
          ...(ev === 'reusable' && rawTrigger.inbox && { inbox: true }),
        };

        const rawNodes = Array.isArray(raw.nodes) && raw.nodes.length ? raw.nodes.slice(0, 35) : [
          { id: 'start', label: 'First step', type: 'actions', actions: await mapActions(raw.actions), next: null },
        ];
        const nodes = (await mapInOrder(rawNodes, async (node, idx) => {
          const id = typeof node.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(node.id) ? node.id : `step_${idx + 1}`;
          const label = (typeof node.label === 'string' && node.label.trim() ? node.label.trim() : `Step ${idx + 1}`).slice(0, 80);
          const type = String(node.type || 'actions').toLowerCase();
          if (type === 'branch') {
            const rules = (Array.isArray(node.rules) ? node.rules : []).slice(0, 10).map(r => ({
              contains: String(r?.contains ?? '').trim().slice(0, 200),
              next: r?.next ?? null,
            }));
            return { id, label, type: 'branch', rules, otherwise: node.otherwise ?? null };
          }
          if (type === 'rules') {
            const rules = (await mapInOrder((Array.isArray(node.rules) ? node.rules : []).slice(0, 10), async r => ({
              contains: String(r?.contains ?? '').trim().slice(0, 200),
              actions: await mapActions(r?.actions),
            })));
            return { id, label, type: 'rules', rules, next: node.next ?? null };
          }
          if (type === 'choice') {
            const options = (Array.isArray(node.options) ? node.options : []).slice(0, 5).map((opt, optIdx) => ({
              label: (typeof opt?.label === 'string' && opt.label.trim() ? opt.label.trim() : `Option ${optIdx + 1}`).slice(0, 80),
              next: opt?.next ?? null,
            }));
            return {
              id, label, type: 'choice',
              prompt: htmlToPlainText(String(node.prompt || 'How can we help?'), 2000, true).text,
              options,
              timeoutMinutes: Number.isSafeInteger(node.timeoutMinutes) && node.timeoutMinutes >= 1 ? Math.min(node.timeoutMinutes, 10_080) : 15,
              timeoutNext: node.timeoutNext ?? null,
            };
          }
          return { id, label, type: 'actions', actions: await mapActions(node.actions), next: node.next ?? null };
        }));

        const entry = typeof raw.entry === 'string' && nodes.some(n => n.id === raw.entry) ? raw.entry : nodes[0].id;
        const graph = { trigger, entry, nodes };

        const target = existing ?? (await workflows.insert(ctx.workspaceId, { template: 'scratch' }));
        const saved = await workflows.update(ctx.workspaceId, target.id, { title, revision: target.revision, graph });
        await ctx.remember('workflow', extId, saved.id);
        if (existing) ctx.summary.workflows.updated++;
        else ctx.summary.workflows.created++;
      } catch (error) {
        ctx.summary.workflows.failed++;
        ctx.warn(`Workflow "${title}": ${error.message}`);
      }
    }
  }

  async function importMacros(ctx, list, macroUsage) {
    if (!Array.isArray(list) || !list.length) return;
    await transaction(async () => {
      const matchOwner = matchMacroOwners(await macroOwnerAccounts.all(ctx.workspaceId), ctx.adminMap);
      const counts = ctx.summary.savedReplies;
      for (const [index, macro] of list.entries()) {
        if (!isRecord(macro)) continue;
        const extId = macro.id != null ? String(macro.id) : `macro-${index + 1}`;
        const baseTitle = (typeof macro.name === 'string' && macro.name.trim()
          ? macro.name.trim()
          : typeof macro.title === 'string' && macro.title.trim()
            ? macro.title.trim()
            : `Intercom macro ${index + 1}`).slice(0, 80);
        const label = `Macro "${baseTitle}" (${extId.slice(0, 80)})`;
        const owners = macroOwners(macro);
        const visibility = macroVisibility(macro, owners.length > 0);
        if (!visibility) {
          counts.skipped++;
          ctx.warn(`${label}: skipped because its visibility could not be determined.`);
          continue;
        }
        const usage = owners.length ? null : macroUsage?.get(macro);
        const ownerId = visibility === 'personal' ? matchOwner(usage?.owners ?? owners) : null;
        if (visibility === 'personal' && ownerId === null) {
          counts.skipped++;
          counts.unmatchedOwners++;
          const reason = usage?.reason ?? 'its personal owner could not be matched to a unique active teammate in this workspace';
          ctx.warn(`${label}: skipped because ${reason}.`);
          continue;
        }
        const rawText = [macro.body_text, macro.body_plain_text, macro.body, macro.body_html, macro.body_markdown]
          .find(value => identityText(value)) ?? '';
        const { text: body } = htmlToPlainText(rawText, replyTextLimit, true);
        if (!body) { counts.skipped++; continue; }

        try {
          await ctx.records.attempt(async () => {
            const mappedId = Number((await ctx.findMapped('saved_reply', extId))) || 0;
            const existingMapped = mappedId ? (await findMappedSavedReply.get(ctx.workspaceId, mappedId)) : null;
            if (existingMapped) {
              if (existingMapped.ownerId !== ownerId) {
                counts.skipped++;
                ctx.warn(`${label}: skipped because the reply from an earlier import has a different owner or visibility. Review that reply before importing again.`);
                return;
              }
              await savedReplies.update(ctx.workspaceId, existingMapped.id, ownerId, existingMapped.title, body);
              counts.updated++;
              return;
            }
            const sameTitle = await findSavedReplyByTitle.get(ctx.workspaceId, ownerId, baseTitle);
            if (sameTitle) {
              if (ownerId === null) await ctx.remember('saved_reply', extId, sameTitle.id);
              else ctx.warn(`${label}: skipped because the teammate already has a personal reply with that title.`);
              counts.skipped++;
              return;
            }
            const created = await savedReplies.create(ctx.workspaceId, ownerId, baseTitle, body);
            if (!created) {
              counts.skipped++;
              return;
            }
            await ctx.remember('saved_reply', extId, created.id);
            counts.created++;
          });
        } catch (error) {
          counts.failed++;
          ctx.warn(`${label}: ${error.message}`);
        }
      }
    });
  }

  function resolveSegmentReference(ctx, rawSegment, fallback = 'all-users') {
    if (!rawSegment) return fallback;
    const key = cleanKey(rawSegment);
    if (BUILTIN_SEGMENTS.has(key)) return BUILTIN_SEGMENTS.get(key);
    if (ctx.segmentMap.has(key)) return ctx.segmentMap.get(key);
    if (ctx.segmentMap.has(String(rawSegment))) return ctx.segmentMap.get(String(rawSegment));
    return fallback;
  }

  function normalizeDelay(step) {
    const rawUnit = String(step.unit ?? step.delay_unit ?? 'days').toLowerCase();
    let amount = Number(step.amount ?? step.delay ?? step.duration ?? step.value ?? 1);
    if (!Number.isFinite(amount) || amount < 1) amount = 1;
    if (rawUnit.startsWith('sec')) return { amount: Math.min(365, Math.max(1, Math.round(amount / 60))), unit: 'minutes' };
    if (rawUnit.startsWith('min')) return { amount: Math.min(365, Math.max(1, Math.round(amount))), unit: 'minutes' };
    if (rawUnit.startsWith('hour') || rawUnit === 'hr' || rawUnit === 'hrs') return { amount: Math.min(365, Math.max(1, Math.round(amount))), unit: 'hours' };
    if (rawUnit.startsWith('week')) return { amount: Math.min(365, Math.max(1, Math.round(amount * 7))), unit: 'days' };
    return { amount: Math.min(365, Math.max(1, Math.round(amount))), unit: 'days' };
  }

  async function normalizeSequenceStep(ctx, step, stepIndexById, seqName) {
    if (!isRecord(step)) return null;
    const rawKind = String(step.kind ?? step.type ?? '').toLowerCase();
    const audienceSegment = step.audienceSegment || step.audience_segment
      ? resolveSegmentReference(ctx, step.audienceSegment || step.audience_segment, '')
      : '';
    const audienceField = audienceSegment ? { audienceSegment } : {};

    if (['email', 'outbound_email'].includes(rawKind)) {
      const subject = htmlToPlainText(step.subject || step.title || `${seqName} email`, 160, true).text.replace(/[\r\n]+/g, ' ').trim().slice(0, 160) || 'Update';
      const body = htmlToPlainText(step.body || step.html || step.text || '', 4000, true).text || `[Add email copy for ${subject}]`;
      return { kind: 'email', subject, body, ...audienceField, ...((step.trackOpen || step.track_open) && { trackOpen: true }) };
    }
    if (['message', 'in_app', 'in-app', 'chat', 'post', 'banner', 'mobile_push'].includes(rawKind)) {
      if (rawKind === 'mobile_push') ctx.warn(`Sequence "${seqName}": converted mobile push step to an in-app message step.`);
      const body = htmlToPlainText(step.body || step.html || step.text || '', 4000, true).text || `[Add message copy for ${seqName}]`;
      return { kind: 'message', body, ...audienceField };
    }
    if (['delay', 'wait', 'timer'].includes(rawKind)) {
      const { amount, unit } = normalizeDelay(step);
      return { kind: 'delay', amount, unit };
    }
    if (['wait-until', 'wait_until', 'calendar_wait'].includes(rawKind)) {
      const iso = toIsoTimestamp(step.at ?? step.date ?? step.until);
      if (iso) return { kind: 'wait-until', at: Date.parse(iso) };
      ctx.warn(`Sequence "${seqName}": skipped wait-until step with invalid date.`);
      return null;
    }
    if (rawKind === 'tag') {
      const action = String(step.action ?? 'add').toLowerCase() === 'remove' ? 'remove' : 'add';
      let tagId = Number.isSafeInteger(step.tagId) ? step.tagId : null;
      if (!tagId && step.tag_id != null) tagId = ctx.tagMap.get(String(step.tag_id))?.id ?? (Number((await ctx.findMapped('tag', step.tag_id))) || null);
      if (!tagId && (step.tag || step.tagName || step.tag_name)) {
        tagId = (await (await ensureTag(ctx, step.tag || step.tagName || step.tag_name))?.tag)?.id ?? null;
      }
      if (!tagId) {
        ctx.warn(`Sequence "${seqName}": skipped tag step without a valid tag name.`);
        return null;
      }
      return { kind: 'tag', action, tagId };
    }
    if (['branch', 'rule', 'split'].includes(rawKind)) {
      const resolveTarget = ref => {
        if (ref === null || ref === undefined) return null;
        if (Number.isSafeInteger(ref) && ref >= 0 && ref < 20) return ref;
        const mapped = stepIndexById.get(String(ref));
        return mapped !== undefined && mapped < 20 ? mapped : null;
      };
      const segment = resolveSegmentReference(ctx, step.segment ?? step.audience, 'all-users');
      return { kind: 'branch', segment, match: resolveTarget(step.match ?? step.yes), otherwise: resolveTarget(step.otherwise ?? step.no) };
    }
    if (['email-open', 'email_open'].includes(rawKind)) {
      const resolveTarget = ref => {
        if (ref === null || ref === undefined) return null;
        if (Number.isSafeInteger(ref) && ref >= 0 && ref < 20) return ref;
        const mapped = stepIndexById.get(String(ref));
        return mapped !== undefined && mapped < 20 ? mapped : null;
      };
      const { amount, unit } = normalizeDelay(step);
      return {
        kind: 'email-open',
        source: resolveTarget(step.source),
        amount,
        unit,
        match: resolveTarget(step.match ?? step.opened),
        otherwise: resolveTarget(step.otherwise ?? step.not_opened),
      };
    }
    if (rawKind === 'end') return { kind: 'end' };

    ctx.warn(`Sequence "${seqName}": skipped unsupported Intercom Series block type "${rawKind || 'unknown'}".`);
    return null;
  }

  async function localContactFor(ctx, ref) {
    const extId = typeof ref === 'string' || typeof ref === 'number' ? String(ref)
      : isRecord(ref) && ref.id != null ? String(ref.id) : '';
    if (extId) {
      const mapped = ctx.contactMap.get(extId) || Number((await ctx.findMapped('contact', extId))) || 0;
      if (mapped) return mapped;
    }
    if (!isRecord(ref)) return null;
    const externalId = ref.external_id != null ? String(ref.external_id).trim() : '';
    if (externalId) {
      const byExternal = await contacts.findExternal(ctx.workspaceId, externalId);
      if (byExternal) return byExternal;
    }
    const email = typeof ref.email === 'string' ? ref.email.trim() : '';
    if (email) {
      const matches = await contacts.matchingEmail(ctx.workspaceId, email);
      if (matches.length === 1) return matches[0];
    }
    return null;
  }

  // Saves one Intercom segment as a PlentyChat segment. Intercom's API never includes segment rules, so a
  // segment that arrives with members instead (`snapshot`) is saved as "contacts tagged Intercom segment: <name>".
  // Returns that tag, ready for addSegmentMembers, or null when the segment needs no members.
  async function importSegment(ctx, entry, index, { snapshot = false } = {}) {
    const name = decodeEntities(typeof entry.name === 'string' ? entry.name : '').trim().slice(0, 70).trim();
    if (!name) { ctx.summary.segments.skipped++; return null; }
    const extId = entry.id != null ? String(entry.id) : `segment-${index + 1}`;
    const previous = await ctx.findMapped('segment', extId);
    const existing = (previous && ctx.segmentMap.has(String(previous)) ? String(previous) : null)
      ?? ctx.segmentMap.get(cleanKey(name))
      ?? BUILTIN_SEGMENTS.get(cleanKey(name))
      ?? null;
    if (existing && BUILTIN_SEGMENT_IDS.has(existing)) {
      // Intercom's own All users, All leads, Active and New segments match PlentyChat's built-in ones.
      ctx.segmentMap.set(extId, existing);
      ctx.summary.segments.skipped++;
      if (EDITABLE_BUILTIN_SEGMENTS.has(existing)) {
        ctx.warn(`Segment "${name}" now uses PlentyChat’s built-in ${EDITABLE_BUILTIN_SEGMENTS.get(existing)}. Intercom lets you change its rules, and its API doesn’t share them, so if you changed them, add a PlentyChat segment with the same rules.`);
      }
      return null;
    }

    let filter = isRecord(entry.filter) ? entry.filter : null;
    let tagName = '';
    if (!filter && typeof entry.tag === 'string' && entry.tag.trim()) tagName = entry.tag.trim();
    else if (!filter && typeof entry.role === 'string') {
      const role = cleanKey(entry.role) === 'lead' ? 'Lead' : 'User';
      filter = { match: 'all', rules: [{ field: 'contact:role', operator: 'is', value: role }] };
    } else if (!filter && snapshot) tagName = SEGMENT_TAG_PREFIX + name;
    if (!filter && !tagName) {
      ctx.summary.segments.skipped++;
      ctx.warn(`Segment "${name}": Intercom exports don’t include segment rules. Include the segment’s members or a filter, or import it through the Intercom API.`);
      return null;
    }
    const managed = snapshot && tagName.startsWith(SEGMENT_TAG_PREFIX);

    try {
      return await ctx.records.attempt(async () => {
        if (existing) {
          ctx.segmentMap.set(extId, existing);
          // Keep a segment from an earlier import up to date, but leave a teammate's own segment of the same name alone.
          const refresh = managed && (await segmentUsesTag(ctx, existing, tagName)) ? { name, tag: await (await ensureTag(ctx, tagName)).tag } : null;
          ctx.summary.segments.skipped++;
          return refresh;
        }
        const tag = tagName ? (await (await ensureTag(ctx, tagName))?.tag) : null;
        if (tag) filter = { match: 'all', rules: [{ field: 'contact:tags', operator: 'has', value: tag.name }] };
        const saved = await contactSearch.save(ctx.workspace, ctx.actorId, undefined, { name, filter });
        ctx.segmentMap.set(cleanKey(saved.name), saved.id);
        ctx.segmentMap.set(String(saved.id), saved.id);
        ctx.segmentMap.set(extId, saved.id);
        ctx.segmentFilters.set(String(saved.id), saved.filter);
        await ctx.remember('segment', extId, saved.id);
        ctx.summary.segments.created++;
        return managed && tag ? { name, tag } : null;
      });
    } catch (error) {
      ctx.summary.segments.failed++;
      ctx.warn(`Segment "${name}": ${error.message}`);
      return null;
    }
  }

  async function segmentUsesTag(ctx, segmentId, tagName) {
    const tag = await contacts.tags.byName(ctx.workspaceId, tagName);
    const rules = ctx.segmentFilters.get(String(segmentId))?.rules;
    return Boolean(tag && Array.isArray(rules) && (await someInOrder(rules, async rule => rule?.field === 'contact:tags' && rule.operator === 'has' &&
      (await contacts.tags.byName(ctx.workspaceId, String(rule.value)))?.id === tag.id)));
  }

  async function segmentMembership(ctx, segment) {
    return {
      ...segment,
      current: new Set(await contacts.tags.tagged(ctx.workspaceId, segment.tag.id)),
      seen: new Set(),
      missing: 0,
      full: 0,
    };
  }

  async function addSegmentMembers(ctx, membership, refs) {
    const now = Date.now();
    for (const ref of refs) {
      const contactId = await localContactFor(ctx, ref);
      if (!contactId) {
        membership.missing++;
        ctx.summary.segmentMembers.failed++;
        continue;
      }
      if (membership.seen.has(contactId)) continue;
      membership.seen.add(contactId);
      if (membership.current.has(contactId)) {
        ctx.summary.segmentMembers.skipped++;
        continue;
      }
      if ((await contacts.tags.applyToContact(ctx.workspaceId, contactId, membership.tag.id, 'add', now))) {
        membership.full++;
        ctx.summary.segmentMembers.failed++;
        continue;
      }
      membership.current.add(contactId);
      ctx.summary.segmentMembers.created++;
    }
  }

  // With the segment's whole member list in hand, contacts who have left it since the last import leave its tag.
  async function finishSegmentMembers(ctx, membership, complete) {
    if (complete) {
      const now = Date.now();
      for (const contactId of membership.current) {
        if (membership.seen.has(contactId)) continue;
        await contacts.tags.applyToContact(ctx.workspaceId, contactId, membership.tag.id, 'remove', now);
        ctx.summary.segmentMembers.removed++;
      }
    }
    const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
    if (membership.missing) {
      ctx.warn(`Segment "${membership.name}": ${plural(membership.missing, 'member isn’t', 'members aren’t')} in PlentyChat yet. Import contacts, then run the import again to add them.`);
    }
    if (membership.full) {
      ctx.warn(`Segment "${membership.name}": ${plural(membership.full, 'contact already has', 'contacts already have')} 40 tags, so ${membership.full === 1 ? 'it wasn’t' : 'they weren’t'} added.`);
    }
  }

  async function importBundleSegments(ctx, bundle) {
    // Members can come with each segment (`contact_ids`), or as each contact's `segments` list.
    const items = [];
    const byKey = new Map();
    const register = item => {
      items.push(item);
      if (item.entry.id != null) byKey.set('id:' + item.entry.id, item);
      if (typeof item.entry.name === 'string') byKey.set('name:' + cleanKey(decodeEntities(item.entry.name)), item);
    };
    for (const entry of bundle.segments) {
      if (isRecord(entry)) register({ entry, members: segmentMemberRefs(entry), derived: [] });
    }
    for (const contact of bundle.contacts) {
      if (!isRecord(contact)) continue;
      for (const ref of listFrom(contact.segments, 'segments')) {
        const seg = isRecord(ref) ? ref : { id: ref };
        let item = (seg.id != null && byKey.get('id:' + seg.id))
          || (typeof seg.name === 'string' && byKey.get('name:' + cleanKey(decodeEntities(seg.name))));
        if (!item) {
          if (typeof seg.name !== 'string' || !seg.name.trim()) continue;
          item = { entry: { id: seg.id, name: seg.name }, members: null, derived: [] };
          register(item);
        }
        item.derived.push(contact);
      }
    }
    for (const [index, item] of items.entries()) {
      await transaction(async () => {
        const segment = await importSegment(ctx, item.entry, index, { snapshot: Boolean(item.members || item.derived.length) });
        if (!segment) return;
        const membership = await segmentMembership(ctx, segment);
        await addSegmentMembers(ctx, membership, [...(item.members ?? []), ...item.derived]);
        // A contact's own list says nothing about contacts left out of the file, so only a full list removes anyone.
        await finishSegmentMembers(ctx, membership, Boolean(item.members));
      });
    }
  }

  async function importApiSegments(ctx, client, jobId, list) {
    let snapshots = 0;
    for (const [index, raw] of list.entries()) {
      if (!isRecord(raw) || raw.id == null) continue;
      const segment = await transaction(async () => importSegment(ctx, raw, index, { snapshot: true }));
      if (!segment) continue;
      snapshots++;
      const membership = await segmentMembership(ctx, segment);
      let complete = false;
      try {
        for await (const page of client.listSegmentContacts(raw.id)) {
          await persistJob(ctx, jobId, { phase: 'segments' }, () => addSegmentMembers(ctx, membership, page.items));
          complete = page.complete;
          await yieldToServer();
        }
      } catch (error) {
        if (error.canceled || error.status === 401) throw error;
        complete = false;
        ctx.warn(error.scopeDenied || error.status === 403
          ? `Skipped the members of segment "${segment.name}": your Intercom access token does not include permission to search contacts.`
          : `The members of segment "${segment.name}" stopped partway (${error.message}). Run the import again to finish them.`);
      }
      await persistJob(ctx, jobId, { phase: 'segments' }, () => finishSegmentMembers(ctx, membership, complete));
    }
    if (snapshots) {
      ctx.warn('Intercom’s API doesn’t include segment rules, so each imported segment holds the contacts who were in it during the import, through an “Intercom segment: …” tag. Run the import again to refresh them, or edit a segment’s filters in PlentyChat so it updates by itself.');
    }
  }

  // Intercom lists event details for the last 90 days only. Its all-time summary still gives each event's
  // first and last time, so contacts keep events older than that, without metadata.
  async function fetchContactEvents(ctx, client, contact, access, { verifyHistorical, reconcileTotals } = {}) {
    const types = cleanKey(contact.role) === 'lead' ? ['user', 'lead'] : ['user'];
    const read = async options => {
      for (const type of types) {
        try {
          return { items: await client.listContactEvents(contact.id, { ...options, type }) };
        } catch (error) {
          if (error.canceled || error.status === 401) throw error;
          if (error.scopeDenied || error.status === 403) {
            if (!access.denied) ctx.warn('Skipped contact events: your Intercom access token does not include permission to read events.');
            access.denied = true;
            return { denied: true };
          }
          if (error.notFound || error.status === 404) continue;
          if (ctx.options.updatedSince) throw error;
          ctx.warn(`Skipped some events for contact ${contact.id}: ${error.message}`);
          return {};
        }
      }
      return { items: [], notFound: true };
    };

    const summary = await read({ summary: true });
    if (summary.denied) return { events: [], totals: [] };
    const summaries = (summary.items ?? []).filter(item => isRecord(item) && typeof item.name === 'string' && item.name.trim());
    if (summary.items && !summaries.length) return { events: [], totals: [] };
    const listedSince = ctx.options.updatedSince ? ctx.options.updatedSince * 1000 : Date.now() - 91 * 86_400_000;
    const recent = !summary.items || summaries.some(item => {
      const last = Date.parse(toIsoTimestamp(item.last) ?? '');
      return !Number.isFinite(last) || last >= listedSince;
    });
    const since = ctx.options.updatedSince;
    const detailed = recent ? await read({
      since: verifyHistorical ? Math.floor(Date.now() / 1000) - 90 * 86_400 : since,
      ...(since && {
        compactBefore: since,
        beforeExclusive: ctx.summary.updateWindow.before,
        maxEvents: EVENT_CATCHUP_MAX_CONTACT_HISTORY,
      }),
      onHistoricalEvents: verifyHistorical,
    }) : { items: [] };
    if (ctx.options.updatedSince && recent && summaries.length && detailed.notFound) {
      ctx.summary.events.detailsPending = (ctx.summary.events.detailsPending || 0) + 1;
      ctx.warn('Intercom listed recent events for contact #' + contact.id + ' but did not return its event details.');
      return { events: [], totals: [] };
    }
    const deferredNames = new Set();
    if (ctx.summary.updateWindow && recent && detailed.items) {
      const { from, before } = ctx.summary.updateWindow;
      const observed = new Map();
      for (const event of detailed.items) {
        const at = Date.parse(toIsoTimestamp(event?.created_at) || '') / 1000;
        if (at >= from && typeof event.event_name === 'string') {
          if (!observed.has(event.event_name)) observed.set(event.event_name, new Set());
          observed.get(event.event_name).add(at);
        }
      }
      for (const entry of summaries) {
        const first = Date.parse(toIsoTimestamp(entry.first) || '') / 1000;
        const last = Date.parse(toIsoTimestamp(entry.last) || '') / 1000;
        const firstInWindow = first >= from && first < before;
        const lastInWindow = last >= from && last < before;
        if (!firstInWindow && !lastInWindow) continue;
        const points = observed.get(entry.name);
        const incomplete = firstInWindow && Number.isSafeInteger(entry.count) && points &&
          entry.count > [...points].filter(at => at <= last).length;
        if (!points?.has(last) || incomplete) deferredNames.add(entry.name);
      }
      if (deferredNames.size) {
        ctx.summary.events.detailsPending = (ctx.summary.events.detailsPending || 0) + 1;
        ctx.warn('Intercom returned fewer event details than its summary reported for contact #' + contact.id + '.');
      }
    }
    if (recent && reconcileTotals && !detailed.denied) {
      const confirmed = await read({ summary: true });
      if (confirmed.denied) return { events: [], totals: [] };
      const signature = items => new Map((items ?? []).filter(item => typeof item?.name === 'string')
        .map(item => [item.name, JSON.stringify([item.count, item.first, item.last])]));
      const before = signature(summary.items);
      const after = signature(confirmed.items);
      const changedTotals = [...new Set([...before.keys(), ...after.keys()])]
        .filter(name => before.get(name) !== after.get(name));
      for (const name of changedTotals) deferredNames.add(name);
      if (changedTotals.length) {
        ctx.summary.events.totalsPending = (ctx.summary.events.totalsPending || 0) + 1;
        ctx.warn('Intercom event totals changed during catch-up. Rerun this window to verify the affected historical counts.');
      }
    }
    const events = [...(detailed.items ?? [])];
    for (const item of summaries) {
      if (deferredNames.has(item.name)) continue;
      for (const point of new Set([item.first, item.last])) {
        const iso = toIsoTimestamp(point);
        if (iso) events.push({ event_name: item.name, created_at: Math.floor(Date.parse(iso) / 1000) });
      }
    }
    if (verifyHistorical) verifyHistorical(events.filter(event =>
      Date.parse(toIsoTimestamp(event.created_at) || '') / 1000 < since));
    const unsettledTotals = new Set();
    for (const name of deferredNames) {
      try { unsettledTotals.add(eventName(name)); } catch { /* Invalid event names are rejected on import. */ }
    }
    return { events, unsettledTotals,
      totals: summaries.filter(item => !deferredNames.has(item.name)).map(({ name, count, first, last }) => ({ name, count, first, last })) };
  }

  async function importSequences(ctx, list) {
    if (!Array.isArray(list) || !list.length) return;
    for (const [index, raw] of list.entries()) {
      if (!isRecord(raw)) continue;
      const extId = raw.id != null ? String(raw.id) : `series-${index + 1}`;
      const baseName = (typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim()
          : `Intercom Series ${index + 1}`).slice(0, 80);

      try {
        await ctx.records.attempt(async () => {
          const mappedId = Number((await ctx.findMapped('sequence', extId))) || 0;
          const existingMapped = mappedId ? (await findSequenceRow.get(ctx.workspaceId, mappedId)) : null;
          if (existingMapped && existingMapped.state !== 'draft') {
            ctx.summary.sequences.skipped++;
            ctx.warn(`Sequence "${existingMapped.name}": skipped because it is already ${existingMapped.state} in PlentyChat.`);
            return;
          }

          // Resolve entry trigger
          let trigger;
          const rawTrigger = isRecord(raw.trigger) ? raw.trigger : isRecord(raw.entry_trigger) ? raw.entry_trigger : null;
          if (rawTrigger && String(rawTrigger.kind ?? rawTrigger.type).toLowerCase() === 'event' && (rawTrigger.target || rawTrigger.event)) {
            const ev = eventName(String(rawTrigger.target || rawTrigger.event));
            const seg = rawTrigger.segment ? resolveSegmentReference(ctx, rawTrigger.segment, '') : '';
            trigger = { kind: 'event', target: ev, ...(seg && { segment: seg }) };
          } else if (raw.trigger_event) {
            trigger = { kind: 'event', target: eventName(String(raw.trigger_event)) };
          } else {
            const segRef = rawTrigger?.target || rawTrigger?.segment || raw.segment || raw.audience || 'all-users';
            trigger = { kind: 'segment', target: resolveSegmentReference(ctx, segRef, 'all-users') };
          }

          // Map steps (up to PlentyChat's 20-step limit), resolving ID-based branch targets to final indices
          const rawSteps = Array.isArray(raw.steps) ? raw.steps : Array.isArray(raw.blocks) ? raw.blocks : [];
          if (rawSteps.length > 20) ctx.warn(`Sequence "${baseName}": trimmed to 20 steps (PlentyChat maximum).`);
          const limitedRawSteps = rawSteps.slice(0, 20);
          const keptPairs = [];
          const stepIndexById = new Map();
          for (const s of limitedRawSteps) {
            const converted = await normalizeSequenceStep(ctx, s, new Map(), baseName);
            if (converted && keptPairs.length < 20) {
              if (isRecord(s) && s.id != null) stepIndexById.set(String(s.id), keptPairs.length);
              keptPairs.push([s, converted]);
            }
          }
          // Re-resolve branch / email-open targets now that exact kept indices are known
          const normalizedSteps = (await mapInOrder(keptPairs, async ([orig, converted]) => {
            if (converted.kind === 'branch' || converted.kind === 'email-open') {
              return (await normalizeSequenceStep(ctx, orig, stepIndexById, baseName)) ?? converted;
            }
            return converted;
          }));

          const exitSegment = raw.exitSegment || raw.exit_segment
            ? resolveSegmentReference(ctx, raw.exitSegment || raw.exit_segment, '')
            : '';
          let goal = null;
          if (isRecord(raw.goal) && raw.goal.event) {
            goal = { event: eventName(String(raw.goal.event)), days: Math.min(365, Math.max(1, Number(raw.goal.days) || 30)) };
          } else if (raw.goal_event) {
            goal = { event: eventName(String(raw.goal_event)), days: Math.min(365, Math.max(1, Number(raw.goal_days) || 30)) };
          }

          let name = existingMapped ? existingMapped.name : baseName;
          if (!existingMapped) {
            let suffix = 2;
            while ((await findSequenceByName.get(ctx.workspaceId, name))) {
              const tag = ` (${suffix++})`;
              name = baseName.slice(0, 80 - tag.length) + tag;
            }
          }

          const payload = {
            name,
            trigger,
            steps: normalizedSteps,
            stopOnReply: Boolean(raw.stopOnReply ?? raw.stop_on_reply ?? false),
            exitSegment,
            goal,
            ...(existingMapped && { revision: existingMapped.revision }),
          };

          const saved = await sequences.save(ctx.workspace, ctx.actorId, existingMapped ? existingMapped.id : undefined, payload);
          await ctx.remember('sequence', extId, saved.sequence.id);
          if (existingMapped) ctx.summary.sequences.updated++;
          else ctx.summary.sequences.created++;
        });
      } catch (error) {
        ctx.summary.sequences.failed++;
        ctx.warn(`Sequence "${baseName}": ${error.message}`);
      }
    }
  }

  async function importOutbound(ctx, list) {
    if (!Array.isArray(list) || !list.length) return;
    for (const [index, raw] of list.entries()) {
      if (!isRecord(raw)) continue;
      const extId = raw.id != null ? String(raw.id) : `outbound-${index + 1}`;
      const name = (typeof raw.name === 'string' && raw.name.trim()
        ? raw.name.trim()
        : typeof raw.title === 'string' && raw.title.trim()
          ? raw.title.trim()
          : `Intercom message ${index + 1}`).slice(0, 80);
      const rawChannel = String(raw.channel ?? raw.message_type ?? 'email').toLowerCase();
      const channel = rawChannel === 'in-app' || rawChannel === 'in_app' || rawChannel === 'chat' || rawChannel === 'post' ? 'in-app' : 'email';
      const subject = channel === 'email'
        ? (htmlToPlainText(raw.subject || name, 160, true).text.replace(/[\r\n]+/g, ' ').trim().slice(0, 160) || name)
        : '';
      const body = htmlToPlainText(raw.body || raw.html || raw.text || '', 4000, true).text || `[Add message copy for ${name}]`;
      const segmentId = resolveSegmentReference(ctx, raw.segmentId || raw.segment || raw.audience, 'all-users');

      try {
        await ctx.records.attempt(async () => {
          const mappedId = Number((await ctx.findMapped('outbound', extId))) || 0;
          if (mappedId) {
            const existing = await findOutboundByName.get(ctx.workspaceId, name);
            if (existing && existing.queuedAt !== null) {
              ctx.summary.outbound.skipped++;
              return;
            }
            try {
              const current = await outbound.read(ctx.workspace, ctx.actorId, mappedId);
              if (!current.message.canEdit) {
                ctx.summary.outbound.skipped++;
                return;
              }
              await outbound.save(ctx.workspace, ctx.actorId, mappedId, {
                name: current.message.name,
                channel,
                segmentId,
                subject,
                body,
                revision: current.message.revision,
              });
              ctx.summary.outbound.updated++;
              return;
            } catch { /* fall through to create */ }
          }
          const saved = await outbound.save(ctx.workspace, ctx.actorId, undefined, {
            name,
            channel,
            segmentId,
            subject,
            body,
          });
          await ctx.remember('outbound', extId, saved.message.id);
          ctx.summary.outbound.created++;
        });
      } catch (error) {
        ctx.summary.outbound.failed++;
        ctx.warn(`Outbound "${name}": ${error.message}`);
      }
    }
  }

  async function importTicketTypes(ctx, list) {
    const existingTypes = await tickets.types(ctx.workspaceId);
    const byName = new Map(existingTypes.map(t => [cleanKey(t.name), t]));
    if (!Array.isArray(list)) return;

    for (const raw of list) {
      if (!isRecord(raw) || raw.archived) continue;
      const extId = raw.id != null ? String(raw.id) : null;
      const name = (typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : `Intercom ticket ${extId || ''}`).slice(0, 80);
      const rawCategory = String(raw.category ?? 'customer').toLowerCase();
      const category = rawCategory.includes('back') ? 'back_office' : rawCategory.includes('track') ? 'tracker' : 'customer';

      try {
        await ctx.records.attempt(async () => {
          const mappedId = extId ? Number((await ctx.findMapped('ticket_type', extId))) : 0;
          const existing = (mappedId && existingTypes.find(t => t.id === mappedId)) || byName.get(cleanKey(name)) || null;
          if (existing) {
            if (extId) {
              await ctx.remember('ticket_type', extId, existing.id);
              ctx.ticketTypeMap.set(extId, existing);
            }
            ctx.summary.ticketTypes.skipped++;
            return;
          }

          const rawAttrs = Array.isArray(raw.ticket_type_attributes?.ticket_type_attributes)
            ? raw.ticket_type_attributes.ticket_type_attributes
            : Array.isArray(raw.ticket_type_attributes) ? raw.ticket_type_attributes : [];
          const fields = [];
          const usedKeys = new Set();
          for (const attr of rawAttrs) {
            if (!isRecord(attr) || attr.archived || attr.default) continue;
            let key = fieldKeySlug(attr.name || attr.label || 'attr');
            if (usedKeys.has(key)) key = `${key.slice(0, 34)}_${usedKeys.size + 1}`;
            usedKeys.add(key);
            const dt = String(attr.data_type ?? 'string').toLowerCase();
            const kind = dt === 'integer' || dt === 'float' || dt === 'number' ? 'number'
              : dt === 'boolean' ? 'checkbox'
                : 'text';
            fields.push({
              key,
              label: (attr.name || attr.label || key).trim().slice(0, 80),
              kind,
              required: false,
              customer: category === 'customer' && Boolean(attr.visible_on_create),
            });
            if (fields.length >= 30) break;
          }

          const created = await tickets.saveType(ctx.workspaceId, { name, category, fields });
          byName.set(cleanKey(created.name), created);
          if (extId) {
            await ctx.remember('ticket_type', extId, created.id);
            ctx.ticketTypeMap.set(extId, created);
          }
          ctx.summary.ticketTypes.created++;
        });
      } catch (error) {
        ctx.summary.ticketTypes.failed++;
        ctx.warn(`Ticket type "${name}": ${error.message}`);
      }
    }
  }

  function mapTicketState(rawState, states) {
    const s = String(rawState ?? '').toLowerCase();
    if (s.includes('resolved') || s.includes('closed')) return states.find(st => st.group === 'closed') || states.at(-1);
    if (s.includes('waiting')) return states.find(st => st.group === 'waiting') || states[0];
    if (s.includes('progress')) return states.find(st => st.key === 'in_progress') || states[0];
    return states[0];
  }

  async function importTickets(ctx, ticketTypes, list) {
    await importTicketTypes(ctx, ticketTypes);
    if (!Array.isArray(list) || !list.length) return;

    let fallbackType = null;
    const ensureFallbackType = async () => {
      if (fallbackType) return fallbackType;
      const existing = (await tickets.types(ctx.workspaceId)).find(t => cleanKey(t.name) === 'intercom ticket');
      fallbackType = existing ?? (await tickets.saveType(ctx.workspaceId, { name: 'Intercom ticket', category: 'back_office', fields: [] }));
      if (!existing) ctx.summary.ticketTypes.created++;
      return fallbackType;
    };
    const allTypes = new Map((await tickets.types(ctx.workspaceId)).map(t => [t.id, t]));
    const needsFallback = (await someInOrder(list, async raw => {
      if (!isRecord(raw) || raw.id == null) return false;
      const typeExtId = raw.ticket_type?.id != null ? String(raw.ticket_type.id) : null;
      if (typeExtId && ctx.ticketTypeMap.has(typeExtId)) return false;
      const localTypeId = typeExtId ? Number((await ctx.findMapped('ticket_type', typeExtId))) : 0;
      return !(localTypeId && allTypes.has(localTypeId));
    }));
    if (needsFallback) {
      const fb = await ensureFallbackType();
      allTypes.set(fb.id, fb);
    }

    await transaction(async () => {
      for (const raw of list) {
        if (!isRecord(raw) || raw.id == null) { ctx.summary.tickets.skipped++; continue; }
        const extId = String(raw.id);
        try {
          await ctx.records.attempt(async () => {
            const mappedId = Number((await ctx.findMapped('ticket', extId))) || 0;
            if (mappedId && (await findTicketRow.get(ctx.workspaceId, mappedId))) {
              ctx.summary.tickets.skipped++;
              return;
            }

            const typeExtId = raw.ticket_type?.id != null ? String(raw.ticket_type.id) : null;
            let typeObj = typeExtId ? ctx.ticketTypeMap.get(typeExtId) : null;
            if (!typeObj && typeExtId) {
              const localTypeId = Number((await ctx.findMapped('ticket_type', typeExtId)));
              if (localTypeId) typeObj = allTypes.get(localTypeId) ?? null;
            }
            if (!typeObj) typeObj = fallbackType;

            // Resolve contact
            const contactRefs = Array.isArray(raw.contacts?.contacts) ? raw.contacts.contacts
              : Array.isArray(raw.contacts?.data) ? raw.contacts.data
                : Array.isArray(raw.contacts) ? raw.contacts : [];
            let contactId = null;
            if (contactRefs[0]?.id != null) {
              contactId = ctx.contactMap.get(String(contactRefs[0].id)) || Number((await ctx.findMapped('contact', contactRefs[0].id))) || null;
            }
            if (!contactId && contactRefs[0]?.email) {
              const found = await contacts.matchingEmail(ctx.workspaceId, contactRefs[0].email);
              if (found.length === 1) contactId = found[0];
            }

            // Resolve linked conversation if any
            let conversationId = null;
            const linked = Array.isArray(raw.linked_objects?.data) ? raw.linked_objects.data : [];
            const linkedConv = linked.find(obj => obj?.type === 'conversation' && obj?.id != null);
            if (linkedConv) {
              const localConvId = Number((await ctx.findMapped('conversation', linkedConv.id)));
              if (localConvId && (await findConversationById.get(ctx.workspaceId, localConvId))) conversationId = localConvId;
            }

            const attrs = isRecord(raw.ticket_attributes) ? raw.ticket_attributes : {};
            const rawTitle = attrs._default_title_ || raw.title || raw.name || `Intercom ticket #${raw.ticket_id || extId}`;
            const title = htmlToPlainText(String(rawTitle), 160).text.replace(/\s+/g, ' ').trim().slice(0, 160) || `Intercom ticket #${extId}`;

            const values = {};
            for (const field of typeObj.fields) {
              const matchKey = Object.keys(attrs).find(k => cleanKey(k) === cleanKey(field.label) || fieldKeySlug(k) === field.key);
              if (!matchKey) continue;
              const rawVal = attrs[matchKey];
              if (rawVal === null || rawVal === undefined || rawVal === '') continue;
              if (field.kind === 'text') values[field.key] = htmlToPlainText(String(rawVal), 4000).text;
              else if (field.kind === 'number' && Number.isFinite(Number(rawVal))) values[field.key] = Number(rawVal);
              else if (field.kind === 'checkbox') values[field.key] = Boolean(rawVal);
            }

            const state = mapTicketState(raw.ticket_state?.internal_label || raw.ticket_state?.category || raw.ticket_state, typeObj.states);
            const teamId = raw.team_assignee_id != null
              ? (ctx.teamMap.get(String(raw.team_assignee_id)) ?? (Number((await ctx.findMapped('team', raw.team_assignee_id))) || null))
              : null;
            const teamName = teamId ? (await inboxTeams.name(ctx.workspaceId, teamId)) ?? null : null;
            const assigneeId = raw.admin_assignee_id != null
              ? (ctx.adminMap.get(String(raw.admin_assignee_id))?.localUserId ?? null)
              : null;
            const assigneeName = assigneeId ? (await accounts.user(assigneeId))?.name ?? null : null;
            const createdAt = toIsoTimestamp(raw.created_at) || new Date().toISOString();
            const updatedAt = toIsoTimestamp(raw.updated_at) || createdAt;
            const visibility = typeObj.category === 'customer' && (conversationId || contactId) ? 'shared' : 'internal';

            const inserted = await insertTicketDirect.get(
              ctx.workspaceId, typeObj.id, conversationId, contactId, title, state.key,
              JSON.stringify(values), visibility, ctx.actorId, createdAt, updatedAt, teamId, assigneeId,
            );
            await insertTicketHistory.run(ctx.workspaceId, inserted.id, ctx.actorId, 'created', `Imported from Intercom ticket #${raw.ticket_id || extId}`, createdAt);
            await insertTicketSnapshot.run(ctx.workspaceId, inserted.id, state.key, state.label, state.group, teamId, teamName, assigneeId, assigneeName, createdAt);
            await updateTicketTimestamps.run(createdAt, updatedAt, ctx.workspaceId, inserted.id);
            await ctx.remember('ticket', extId, inserted.id);
            ctx.summary.tickets.created++;
          });
        } catch (error) {
          ctx.summary.tickets.failed++;
          ctx.warn(`Ticket #${extId}: ${error.message}`);
        }
      }
    });
  }

  async function persistJob(ctx, jobId, { state = 'running', phase, error = null, finishedAt = null }, saveCheckpoint) {
    const save = async () => {
      await saveCheckpoint?.();
      await updateJob.run(
        state, phase, JSON.stringify(ctx.summary), JSON.stringify(ctx.warnings),
        error, finishedAt, ctx.workspaceId, jobId,
      );
    };
    if (saveCheckpoint) await transaction(save);
    else await save();
    await onProgress(ctx.workspaceId, jobId, { state, phase });
  }

  async function reconcileConversations(ctx, client, jobId, reported, copyAttachments) {
    const phase = 'conversation-reconciliation';
    const seen = new Set();
    const missing = new Set();
    const comparison = ctx.summary.conversationReconciliation = {
      reported, scanned: 0, missing: 0, recovered: 0, unresolved: 0, incompleteRanges: 0, rangesProcessed: 0,
    };
    const end = Math.floor(Date.now() / 1000) + 1;
    const firstYear = Math.floor(Date.UTC(2012, 0, 1) / 1000);
    const month = 31 * 86400;
    const ranges = [[0, firstYear]];
    for (let from = firstYear; from < end; from += month)
      ranges.push([from, Math.min(from + month, end)]);
    const exists = async id => {
      const local = Number((await ctx.findMapped('conversation', id)));
      return local > 0 && Boolean((await findConversationById.get(ctx.workspaceId, local)));
    };

    async function scan(from, to) {
      let expected = null;
      let received = 0;
      try {
        for await (const { items, total } of client.searchConversationRange(from, to)) {
          expected ??= total;
          received += items.length;
          for (const row of items) {
            if (row?.id == null) continue;
            const id = String(row.id);
            if (seen.has(id)) continue;
            seen.add(id);
            if (!(await exists(id))) missing.add(id);
          }
        }
      } catch (error) {
        if (error.canceled || error.status === 401) throw error;
        comparison.incompleteRanges++;
        ctx.warn(`Conversation reconciliation could not scan a date range: ${error.message}`);
        return;
      }
      if (expected !== null && received !== expected) {
        if (to - from > 86400 && expected > received) {
          const middle = Math.floor((from + to) / 2);
          await scan(from, middle);
          await scan(middle, to);
        } else {
          comparison.incompleteRanges++;
        }
      }
    }

    await persistJob(ctx, jobId, { phase });
    await mapConcurrent(ranges, 16, async ([from, to]) => {
      await scan(from, to);
      comparison.scanned = seen.size;
      comparison.missing = missing.size;
      if (++comparison.rangesProcessed % 12 === 0) await persistJob(ctx, jobId, { phase });
    });
    const ids = [...missing];
    for (let start = 0; start < ids.length; start += 100) {
      const page = ids.slice(start, start + 100);
      const entries = (await mapConcurrent(page, CONVERSATION_DETAIL_CONCURRENCY, async id => {
        const result = await safeFetch(ctx, `conversation #${id}`, () => client.getConversation(id));
        return result && String(result.id) === id ? prepareConversation(result, true) : null;
      })).filter(Boolean);
      let batch = [];
      let batchBytes = 0;
      for (const entry of entries) {
        if (batch.length && batchBytes + entry.bytes > CONVERSATION_WRITE_BATCH_BYTES) {
          await transaction(async () => importConversations(ctx, batch, { prepared: true, copyAttachments }));
          batch = [];
          batchBytes = 0;
        }
        batch.push(entry);
        batchBytes += entry.bytes;
      }
      await persistJob(ctx, jobId, { phase }, async () => {
        await importConversations(ctx, batch, { prepared: true, copyAttachments });
        comparison.recovered += (await filterInOrder(page, exists)).length;
      });
      await yieldToServer();
    }
    comparison.unresolved = comparison.missing - comparison.recovered;
    comparison.verified = comparison.scanned - comparison.unresolved;
    await persistJob(ctx, jobId, { phase });
  }

  async function runHistoricalEventBundle(workspace, actorId, input) {
    const bundle = input.bundle;
    const repairing = bundle.type === mixpanelEventRepairType;
    const repairs = repairing ? validateMixpanelEventRepair(bundle) : [];
    const events = repairing ? [] : bundle.events ?? [];
    const people = repairing ? [] : bundle.contacts ?? [];
    if (!repairing && (!Array.isArray(events) || !Array.isArray(people) || (!events.length && !people.length))) {
      fail(400, 'Provide a historical bundle with contact events or contacts.');
    }
    if (events.length && (!Number.isSafeInteger(bundle.cutoff) || bundle.cutoff < 1 || events.some(raw =>
      !Number.isSafeInteger(raw?.created_at) || raw.created_at < 1 || raw.created_at >= bundle.cutoff))) {
      fail(400, 'Historical events need Unix timestamps in seconds earlier than the cutoff.');
    }
    if ((await runningJobForWorkspace.get(workspace.id))) fail(409, 'Wait for the active workspace import to finish.');
    const label = typeof input.sourceLabel === 'string' && input.sourceLabel.trim()
      ? input.sourceLabel.trim().slice(0, 120)
      : repairing ? 'Mixpanel timestamp repair' : 'Historical events';
    const ctx = await createContext(workspace, actorId, repairing ? 'repair:mixpanel-timestamps' : 'bundle:historical-events');
    const selected = { contacts: people.length > 0, contactEvents: repairing || events.length > 0 };
    const { id: jobId } = await insertJob.get(workspace.id, actorId, 'bundle', label, null,
      JSON.stringify(selected), JSON.stringify(ctx.summary), new Date().toISOString());

    try {
      if (repairing) {
        const totals = { retimed: 0, skipped: 0, duplicatesRemoved: 0, outsideWindowRemoved: 0 };
        await persistJob(ctx, jobId, { phase: 'event-timestamp-repair' });
        await repairMixpanelEvents(workspace.id, repairs, counts => {
          for (const key of Object.keys(totals)) totals[key] += counts[key];
          Object.assign(ctx.summary.events, totals, {
            updated: totals.retimed + totals.duplicatesRemoved + totals.outsideWindowRemoved,
          });
        });
      } else {
        if (people.length) await persistJob(ctx, jobId, { phase: 'contacts' });
        for (let index = 0; index < people.length; index += 100) {
          await transaction(async () => importContacts(ctx, people.slice(index, index + 100)));
          await yieldToServer();
        }
        if (events.length) await persistJob(ctx, jobId, { phase: 'historical-events' });
        for (let index = 0; index < events.length; index += 4_000) {
          await importContactEvents(ctx, events.slice(index, index + 4_000));
          await yieldToServer();
        }
      }
      await persistJob(ctx, jobId, { state: 'completed', phase: 'done', finishedAt: new Date().toISOString() });
      await audit?.(workspace.id, actorId, repairing ? 'Corrected Mixpanel event timestamps' : 'Imported historical contact data', label, 'Bundle import');
      return formatJob(await getJob.get(workspace.id, jobId));
    } catch (error) {
      if (repairing) ctx.summary.events.failed++;
      await persistJob(ctx, jobId, { state: 'failed', phase: 'failed', error: error.message, finishedAt: new Date().toISOString() });
      throw error;
    }
  }

  async function runBundleImport(workspace, actorId, input) {
    if ([mixpanelEventRepairType, historicalEventBundleType].includes(input?.bundle?.type)) {
      return runHistoricalEventBundle(workspace, actorId, input);
    }
    const selected = normalizeSelection(input?.selected);
    const options = isRecord(input?.options) ? input.options : {};
    let bundle;
    let macroUsage;
    if (typeof input?.csv === 'string') {
      const parsed = parseIntercomCsvToBundle(input.csv, input.csvKind || 'auto', input.usageCsv);
      bundle = normalizeIntercomBundle(parsed);
      macroUsage = parsed.macroUsage;
    } else {
      if (input?.usageCsv !== undefined) fail(400, 'Upload the macro usage CSV alongside a macro content CSV.');
      bundle = normalizeIntercomBundle(input?.bundle ?? input);
    }

    const totalItems = bundle.admins.length + bundle.teams.length + bundle.tags.length + bundle.data_attributes.length +
      bundle.companies.length + bundle.contacts.length + bundle.events.length + bundle.segments.length + bundle.conversations.length +
      bundle.help_centers.length + bundle.collections.length + bundle.sections.length +
      bundle.articles.length + bundle.internal_articles.length + bundle.macros.length +
      bundle.sequences.length + bundle.outbound.length + bundle.workflows.length +
      bundle.ticket_types.length + bundle.tickets.length;
    if (totalItems === 0) {
      fail(400, 'No Intercom records were found in this file. Check the JSON or CSV structure and try again.');
    }

    const sourceLabel = typeof input?.sourceLabel === 'string' && input.sourceLabel.trim()
      ? input.sourceLabel.trim().slice(0, 120)
      : bundle.source;
    const sourceKey = 'bundle:' + slugify(bundle.source || 'intercom', 'intercom');
    const ctx = await createContext(workspace, actorId, sourceKey, options);
    const startedAt = new Date().toISOString();
    const { id: jobId } = await insertJob.get(
      workspace.id, actorId, 'bundle', sourceLabel, null,
      JSON.stringify(selected), JSON.stringify(ctx.summary), startedAt,
    );

    try {
      registerAdmins(ctx, bundle.admins);
      if (selected.teammateAvatars && bundle.admins.length) await importBundleAdminAvatars(ctx, bundle.admins);
      if (selected.teams) await importTeams(ctx, bundle.teams);
      if (selected.tags) await importTags(ctx, bundle.tags);
      if (selected.attributes) await importDataAttributes(ctx, bundle.data_attributes);
      if (selected.companies) await importCompanies(ctx, bundle.companies);
      if (selected.contacts) await importContacts(ctx, bundle.contacts);
      if (selected.contactEvents && bundle.events.length) await importContactEvents(ctx, bundle.events);
      if (selected.segments) await importBundleSegments(ctx, bundle);
      if (selected.conversations) await importConversations(ctx, bundle.conversations);
      if (selected.knowledgeBase || selected.internalArticles) {
        await importKnowledgeBase(ctx, {
          helpCenters: selected.knowledgeBase ? bundle.help_centers : [],
          collections: selected.knowledgeBase ? bundle.collections : [],
          sections: selected.knowledgeBase ? bundle.sections : [],
          articles: selected.knowledgeBase ? bundle.articles : [],
          internalArticles: selected.internalArticles ? bundle.internal_articles : [],
        });
      }
      if (selected.branding) await importBranding(ctx, bundle.help_centers, bundleHelpCenterBranding(ctx, bundle.help_centers));
      if (selected.macros) await importMacros(ctx, bundle.macros, macroUsage);
      if (selected.sequences) await importSequences(ctx, bundle.sequences);
      if (selected.outbound) await importOutbound(ctx, bundle.outbound);
      if (selected.workflows) await importWorkflows(ctx, bundle.workflows);
      if (selected.tickets) await importTickets(ctx, bundle.ticket_types, bundle.tickets);

      await persistJob(ctx, jobId, { state: 'completed', phase: 'done', finishedAt: new Date().toISOString() });
      await audit?.(workspace.id, actorId, 'Imported data from Intercom', sourceLabel, 'Bundle import');
      return formatJob(await getJob.get(workspace.id, jobId));
    } catch (error) {
      await persistJob(ctx, jobId, { state: 'failed', phase: 'failed', error: error.message, finishedAt: new Date().toISOString() });
      throw error;
    }
  }

  async function probeApi({ token, region = 'us' }) {
    const client = createIntercomClient({ token, region, apiBaseOverride });
    try { return await client.probeWorkspace(); }
    finally { client.close(); }
  }

  async function safeFetch(ctx, label, fn) {
    try {
      return await fn();
    } catch (error) {
      if (error.canceled || error.status === 401) throw error;
      if (error.scopeDenied || error.status === 403) {
        ctx.warn(`Skipped ${label}: your Intercom access token does not include permission for this scope.`);
        return null;
      }
      if (error.notFound || error.status === 404) {
        ctx.warn(`Skipped ${label}: unavailable on this Intercom workspace.`);
        return null;
      }
      ctx.warn(`Skipped ${label}: ${error.message}`);
      return null;
    }
  }

  // Reads one conversation's full transcript for a catch-up window [updatedSince, upperBound). Returns
  // { conversation }, or { skipped: 'failed' } when it can't be imported safely, or { skipped: 'deferred' } when it
  // changed after the window (the next window covers it). Throws when Intercom's answer can't be trusted at all.
  async function readCatchupConversation(ctx, client, stub, updatedSince, upperBound, contactDetails) {
    const full = await client.getConversation(stub.id);
    if (!full || String(full.id) !== String(stub.id)) fail(502, 'Intercom returned the wrong conversation detail.');
    if (Number.isSafeInteger(stub.updated_at) &&
        (!Number.isSafeInteger(full.updated_at) || full.updated_at < stub.updated_at)) {
      ctx.summary.conversations.failed++;
      ctx.warn('Intercom returned a stale transcript for conversation #' + stub.id + '.');
      return { skipped: 'failed' };
    }
    if (full.updated_at >= upperBound) {
      ctx.summary.updateWindow.conversationsDeferred = (ctx.summary.updateWindow.conversationsDeferred || 0) + 1;
      return { skipped: 'deferred' };
    }
    const history = full.conversation_parts;
    const parts = history?.conversation_parts;
    if (Array.isArray(parts) && (Number.isSafeInteger(history.total_count)
      ? history.total_count > parts.length : parts.length >= 500)) {
      const oldest = Math.min(...parts.map(part => Date.parse(toIsoTimestamp(part.created_at) || '') / 1000));
      if (!Number.isFinite(oldest) || oldest >= updatedSince || !(await ctx.findMapped('conversation', stub.id))) {
        ctx.summary.conversations.failed++;
        ctx.summary.updateWindow.truncatedConversations = (ctx.summary.updateWindow.truncatedConversations || 0) + 1;
        ctx.warn('Intercom truncated the catch-up history for conversation #' + stub.id + '.');
        return { skipped: 'failed' };
      }
    }
    const primary = primaryConversationContact(full);
    if (primary?.id != null && !primary.external_id) {
      const id = String(primary.id);
      if (!contactDetails.has(id)) {
        contactDetails.set(id, client.getContact(id).catch(error => {
          if (error.notFound || error.status === 404) return null;
          throw error;
        }));
      }
      const detail = await contactDetails.get(id);
      if (!detail || String(detail.id) !== id) {
        ctx.summary.conversations.failed++;
        ctx.warn('Skipped conversation #' + stub.id + ' because Intercom could not verify its contact.');
        return { skipped: 'failed' };
      }
      full.contacts = { contacts: [{ ...primary, ...detail }] };
    }
    return { conversation: full };
  }

  const emailSwitchTarget = db.prepare(`SELECT c.id, c.channel, c.relay_channel AS relay, c.subject, p.email
    FROM conversations c JOIN contacts p ON p.workspace_id = c.workspace_id AND p.id = c.contact_id
    WHERE c.workspace_id = ? AND c.id = ?`);
  const switchToEmail = db.prepare(`UPDATE conversations SET channel = 'email'
    WHERE workspace_id = ? AND id = ? AND channel = 'chat' AND relay_channel IS NULL`);
  // A message written in PlentyChat rather than imported, by this importer (the reply sync records what it brings in
  // too) or from a historical case archive.
  const notImported = `NOT EXISTS (SELECT 1 FROM intercom_import_records r INDEXED BY intercom_import_records_local
    WHERE r.workspace_id = $workspace AND r.entity_type = 'message' AND r.local_id = CAST(m.id AS TEXT))
    AND NOT EXISTS (SELECT 1 FROM historical_messages h WHERE h.message_id = m.id)`;
  // The customer wrote in this conversation from the PlentyChat Messenger: it's in use as a chat.
  const writtenInMessenger = db.prepare(`SELECT 1 FROM messages m
    WHERE m.conversation_id = $conversation AND m.sender = 'customer' AND ${notImported} LIMIT 1`);
  // A teammate's reply sent in PlentyChat while the conversation was a chat, that the customer hasn't opened in the
  // Messenger and that no email delivered.
  const unseenChatReply = db.prepare(`SELECT 1 FROM messages m
    WHERE m.conversation_id = $conversation AND m.sender = 'agent' AND m.author_id IS NOT NULL
      AND m.id > COALESCE((SELECT r.seen_through FROM messenger_email_reads r
        WHERE r.workspace_id = $workspace AND r.conversation_id = $conversation), 0)
      AND ${notImported}
      AND NOT EXISTS (SELECT 1 FROM email_items e WHERE e.message_id = m.id AND (e.state IS NULL OR e.state IN ('sent', 'sending')))
    LIMIT 1`);

  // Checks a token for the reply sync: it must belong to the Intercom workspace this PlentyChat workspace imported.
  async function replySyncSource(workspaceId, { token, region = 'us' }) {
    const client = createIntercomClient({ token, region, apiBaseOverride, scrollBusyWaitMs });
    try {
      const connection = await client.testConnection();
      const sourceKey = 'api:' + slugify(connection.appId || 'intercom', 'intercom');
      if (!(await hasImportedConversations.get(workspaceId, sourceKey))) {
        fail(409, 'PlentyChat has no conversations imported with this Intercom workspace. Import your conversations from it first.');
      }
      return { sourceKey, sourceLabel: connection.appName || connection.appId || 'Intercom workspace' };
    } finally {
      client.close();
    }
  }

  // The importer used to bring every Intercom conversation in as a Messenger chat (and still does when the workspace
  // had no address to reply from), so a teammate's reply to one that started as an email showed only in the Messenger
  // and never reached the customer's inbox. This asks Intercom which
  // conversations started as an email and switches the imported ones to email conversations: replies then go to the
  // contact's address from `mailbox`, and the customer's answer threads back in. With dryRun it only counts.
  // A conversation the customer has written in from the PlentyChat Messenger stays a chat (`inMessenger`).
  // `unseen` lists switched conversations holding a teammate's chat reply that the customer hasn't seen.
  async function switchEmailConversations(workspace, { token, region = 'us', sourceKey, mailbox, dryRun = false, signal, onProgress }) {
    if (!mailbox) fail(409, 'Set up the email address your team replies from in Email setup first.');
    const client = createIntercomClient({ token, region, apiBaseOverride, signal, scrollBusyWaitMs });
    try {
      const connection = await client.testConnection();
      const key = 'api:' + slugify(connection.appId || 'intercom', 'intercom');
      if (key !== sourceKey) fail(409, 'This Intercom token belongs to a different Intercom workspace than the one you imported.');
      const result = { total: null, checked: 0, switched: 0, alreadyEmail: 0, notImported: 0, otherChannel: 0, noEmail: 0,
        inMessenger: 0, unseenReplies: 0, unseen: [] };
      for await (const { items, total } of client.searchEmailConversations()) {
        result.total ??= total;
        await transaction(async () => {
          for (const item of items) {
            if (item?.id == null) fail(502, 'Intercom returned an invalid conversation in its search.');
            const id = String(item.id);
            result.checked++;
            const local = Number((await findRecord.get(workspace.id, sourceKey, 'conversation', id))?.localId) ||
              (await findHistoricalConversation.get(workspace.id, id))?.id;
            const target = local ? (await emailSwitchTarget.get(workspace.id, local)) : null;
            if (!target) { result.notImported++; continue; }
            if (target.channel === 'email') { result.alreadyEmail++; continue; }
            if (target.channel !== 'chat' || target.relay) { result.otherChannel++; continue; }
            const address = emailAddress(target.email, mailbox);
            if (!address) { result.noEmail++; continue; }
            const keys = { conversation: target.id, workspace: workspace.id };
            if ((await writtenInMessenger.get(keys))) { result.inMessenger++; continue; }
            if ((await unseenChatReply.get(keys))) {
              result.unseenReplies++;
              if (result.unseen.length < 100) result.unseen.push({ id: target.id, subject: target.subject });
            }
            if (!dryRun) {
              await switchToEmail.run(workspace.id, target.id);
              await linkEmailThread.run(target.id, workspace.id, address, mailbox);
            }
            result.switched++;
          }
        });
        onProgress?.({ total: result.total, checked: result.checked, switched: result.switched });
        await yieldToServer();
      }
      // Intercom's search ran out before listing every email conversation it counted: running it again goes on.
      result.incomplete = result.total != null && result.checked < result.total;
      return result;
    } finally {
      client.close();
    }
  }

  // The reply sync: brings in what changed in Intercom conversations during [from, now), the way catch-up does,
  // except that a customer reply nobody has answered yet arrives live: onReply(thread, message, body, at) reopens the
  // conversation and alerts the team. `retry` lists Intercom conversation IDs that failed before and are read again
  // by ID. `seen` (Intercom ID -> updated_at) skips conversations already brought in at that version.
  // Returns where the next window should start and which conversations failed, without recording an import job.
  const rolledBack = new Error('The conversation was rolled back.');
  async function syncReplies(workspace, actorId, { token, region = 'us', sourceKey, from, retry = [], seen = new Map(), onReply, signal }) {
    if ((await runningJobForWorkspace.get(workspace.id))) return { skipped: 'An Intercom import is running.' };
    const before = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(from) || from <= 0 || from >= before) fail(400, 'The reply sync start time is invalid.');
    const client = createIntercomClient({ token, region, apiBaseOverride, signal, scrollBusyWaitMs });
    try {
      const connection = await client.testConnection();
      const key = 'api:' + slugify(connection.appId || 'intercom', 'intercom');
      if (key !== sourceKey) fail(409, 'This Intercom token belongs to a different Intercom workspace than the one you imported.');
      const ctx = await createContext(workspace, actorId, sourceKey, {}, from);
      ctx.live = { onReply };
      ctx.summary.updateWindow = { from, before };
      // Like catch-up, a token without one of these scopes skips it; conversations that need it fail on their own.
      const admins = await safeFetch(ctx, 'teammates/admins', () => client.listAdmins());
      ctx.adminCatalogAvailable = Array.isArray(admins);
      registerAdmins(ctx, admins);
      const tags = await safeFetch(ctx, 'tags', () => client.listTags());
      if (Array.isArray(tags)) {
        ctx.tagCatalog = new Map(tags.filter(tag => tag?.id != null && tag.name).map(tag => [String(tag.id), tag.name]));
      }
      await importDataAttributes(ctx, await safeFetch(ctx, 'conversation attributes', () => client.listDataAttributes('conversation')),
        { mapOnly: true });

      const stubs = new Map();
      for await (const { items } of completeUpdatedSearch(client.searchUpdatedConversations, from, before,
        item => ({ id: item?.id, updated_at: item?.updated_at }))) {
        for (const item of items) {
          if (item?.id == null) fail(502, 'Intercom returned an invalid conversation during the reply sync.');
          const id = String(item.id);
          if (!Number.isSafeInteger(item.updated_at) || seen.get(id) !== item.updated_at) stubs.set(id, { ...item, id });
        }
      }
      for (const id of retry) if (!stubs.has(String(id))) stubs.set(String(id), { id: String(id) });

      const attachmentCopy = chatAttachments ? createAttachmentCopy(ctx, client, null, (await lastQueuedAttachment.get(workspace.id, sourceKey)).id) : null;
      const contactDetails = new Map();
      const failed = [];
      const succeeded = [];
      const gone = [];
      await mapConcurrent([...stubs.values()], 8, async stub => {
        if (signal?.aborted) throw Object.assign(new Error('The reply sync was stopped.'), { canceled: true });
        let read;
        try {
          read = await readCatchupConversation(ctx, client, stub, from, before, contactDetails);
        } catch (error) {
          // A conversation deleted in Intercom has nothing left to bring in. Anything else stops the run.
          if (!error.notFound && error.status !== 404) throw error;
          gone.push(stub.id);
          return;
        }
        let failedNow = read.skipped === 'failed';
        if (read.conversation) {
          // importConversations counts a conversation's error as a failure and goes on, which would keep what it had
          // written: new messages not yet sorted into history and live replies. A failed conversation is rolled back
          // whole instead, so its retry brings it in from the start.
          const failures = ctx.summary.conversations.failed;
          const counts = [ctx.summary.messages.created, ctx.summary.conversations.created,
            ctx.summary.liveReplies, ctx.summary.liveConversations];
          try {
            await transaction(async () => {
              await importConversations(ctx, [prepareConversation(read.conversation, true, true)],
                { copyAttachments: Boolean(attachmentCopy), prepared: true });
              if (ctx.summary.conversations.failed > failures) throw rolledBack;
            });
          } catch (error) {
            if (error !== rolledBack) throw error;
            [ctx.summary.messages.created, ctx.summary.conversations.created,
              ctx.summary.liveReplies, ctx.summary.liveConversations] = counts;
          }
          failedNow = ctx.summary.conversations.failed > failures;
        }
        if (failedNow) {
          const mention = new RegExp('#' + stub.id.replace(/[^\w-]/g, '') + '(?![\\w-])');
          failed.push({ id: stub.id, reason: ctx.warnings.find(text => mention.test(text)) ||
            'Intercom conversation #' + stub.id + ' could not be brought in.' });
        } else if (read.conversation) {
          succeeded.push(stub.id);
          seen.set(stub.id, read.conversation.updated_at);
        }
        await yieldToServer();
      });
      await attachmentCopy?.finish();
      return {
        before,
        // Intercom's search can trail its updates, so the next window overlaps this one by an hour.
        nextStart: Math.max(from, before - 3_600),
        failed,
        succeeded,
        gone,
        replies: ctx.summary.liveReplies || 0,
        conversationsWithReplies: ctx.summary.liveConversations || 0,
        messages: ctx.summary.messages.created,
        conversationsCreated: ctx.summary.conversations.created,
        attachments: ctx.summary.attachments.created,
      };
    } finally {
      client.close();
    }
  }

  async function startApiImport(workspace, actorId, input) {
    if ((await runningJobForWorkspace.get(workspace.id))) {
      fail(409, 'An Intercom import is already running for this workspace.');
    }
    const token = input?.token;
    const region = input?.region || 'us';
    const selected = normalizeSelection(input?.selected);
    const options = isRecord(input?.options) ? input.options : {};
    const updatedSince = options.updatedSince;
    const upperBound = Math.floor(Date.now() / 1000);
    if (updatedSince != null && (!Number.isSafeInteger(updatedSince) || updatedSince <= 0 || updatedSince >= upperBound)) {
      fail(400, 'Enter a valid Intercom catch-up start time in the past.');
    }
    if (updatedSince && !selected.contacts && (selected.contactNotes || selected.contactEvents)) {
      fail(400, 'Select Contacts when catching up contact notes or events.');
    }
    if (updatedSince && selected.contacts && selected.contactEvents && updatedSince < upperBound - 90 * 86_400) {
      fail(400, 'Intercom only lists detailed events for the last 90 days. Use a historical export for older events.');
    }
    if (updatedSince) {
      const scoped = new Set(['contacts', 'contactNotes', 'contactEvents', 'conversations']);
      for (const key of Object.keys(selected)) if (!scoped.has(key)) selected[key] = false;
      if (!selected.contacts && !selected.conversations) {
        fail(400, 'Select contacts or conversations for the Intercom catch-up.');
      }
    }
    if (updatedSince && (options.resetCursors || options.reconcileConversations || options.maxConversations > 0)) {
      fail(400, 'Catch-up uses its own date range. Clear restart, verification and conversation limit options.');
    }
    // 0 or omitted = import ALL conversations (unlimited pagination with saved resume cursor)
    const maxConversations = Number.isSafeInteger(options.maxConversations) && options.maxConversations > 0
      ? Math.min(options.maxConversations, 100_000)
      : 0;

    const controller = new AbortController();
    const client = createIntercomClient({ token, region, apiBaseOverride, signal: controller.signal, scrollBusyWaitMs });
    // Validate token synchronously before creating job so bad credentials fail fast with 401!
    let connection;
    try {
      connection = await client.testConnection();
    } catch (error) {
      client.close();
      throw error;
    }

    const sourceKey = 'api:' + slugify(connection.appId || 'intercom', 'intercom');
    const sourceLabel = connection.appName || connection.appId || 'Intercom workspace';
    const ctx = await createContext(workspace, actorId, sourceKey, options, updatedSince);
    if (updatedSince) ctx.summary.updateWindow = {
      from: updatedSince, before: upperBound, nextStart: Math.max(updatedSince, upperBound - 3_600),
    };
    const copyAttachments = Boolean(selected.conversations && chatAttachments && ctx.options.downloadAttachments);
    const lookback = options.attachmentLookbackDays;
    const scopedImageRun = copyAttachments && Number.isSafeInteger(lookback) && lookback >= 0 && lookback <= 3650;
    if (scopedImageRun) {
      const cutoff = lookback ? new Date(Date.now() - lookback * 86_400_000).toISOString() : null;
      await saveAttachmentScope.run(workspace.id, sourceKey, cutoff);
    }
    const cutoff = copyAttachments ? (await getAttachmentScope.get(workspace.id, sourceKey))?.cutoff ?? null : null;
    const attachmentCopy = copyAttachments ? createAttachmentCopy(ctx, client, cutoff) : null;
    const previousApiJob = attachmentCopy && (await listJobs.all(workspace.id)).find(job => job.mode === 'api');
    if (ctx.options.resetCursors) await clearCursorRows.run(workspace.id, sourceKey);

    const startedAt = new Date().toISOString();
    const { id: jobId } = await insertJob.get(
      workspace.id, actorId, 'api', sourceLabel, region,
      JSON.stringify(selected), JSON.stringify(ctx.summary), startedAt,
    );

    const run = (async () => {
      try {
        await persistJob(ctx, jobId, { phase: 'admins' });
        const admins = await safeFetch(ctx, 'teammates/admins', () => client.listAdmins());
        ctx.adminCatalogAvailable = Array.isArray(admins);
        if (admins) {
          registerAdmins(ctx, admins);
          if (selected.teammateAvatars && admins.length) {
            await persistJob(ctx, jobId, { phase: 'teammate-avatars' });
            await importApiAdminAvatars(ctx, admins, client);
          }
        }

        if (selected.teams) {
          await persistJob(ctx, jobId, { phase: 'teams' });
          const teams = await safeFetch(ctx, 'teams', () => client.listTeams());
          if (teams) await importTeams(ctx, teams);
        }

        if (selected.tags || updatedSince) {
          await persistJob(ctx, jobId, { phase: 'tags' });
          const tags = await safeFetch(ctx, 'tags', () => client.listTags());
          if (tags && selected.tags) await importTags(ctx, tags);
          if (tags && updatedSince) ctx.tagCatalog = new Map(tags.filter(tag => tag?.id != null && tag.name)
            .map(tag => [String(tag.id), tag.name]));
        }

        if (selected.attributes) {
          await persistJob(ctx, jobId, { phase: 'attributes' });
          const contactAttrs = await safeFetch(ctx, 'contact attributes', () => client.listDataAttributes('contact'));
          if (contactAttrs) await importDataAttributes(ctx, contactAttrs);
          const convAttrs = await safeFetch(ctx, 'conversation attributes', () => client.listDataAttributes('conversation'));
          if (convAttrs) await importDataAttributes(ctx, convAttrs);
        } else if (updatedSince) {
          const definitions = await Promise.all([
            selected.contacts && (await safeFetch(ctx, 'contact attributes', () => client.listDataAttributes('contact'))),
            selected.conversations && (await safeFetch(ctx, 'conversation attributes', () => client.listDataAttributes('conversation'))),
          ]);
          for (const attributes of definitions) await importDataAttributes(ctx, attributes, { mapOnly: true });
        }

        if (selected.companies) {
          await persistJob(ctx, jobId, { phase: 'companies' });
          await importApiCompanies(ctx, client, jobId);
        }

        if (selected.contacts) {
          await persistJob(ctx, jobId, { phase: 'contacts' });
          const eventAccess = { denied: false };
          const savedCursor = await getCursorRow.get(workspace.id, sourceKey, 'contacts');
          const startCursor = savedCursor && !savedCursor.completed ? savedCursor.cursor : null;
          let processed = startCursor ? (savedCursor.processed || 0) : 0;
          try {
            const scanAllContacts = updatedSince && (selected.contactEvents || selected.contactNotes);
            const detailConcurrency = scanAllContacts ? CONTACT_CATCHUP_CONCURRENCY : CONVERSATION_DETAIL_CONCURRENCY;
            const pages = updatedSince && !scanAllContacts
              ? completeUpdatedSearch(client.searchUpdatedContacts, updatedSince, upperBound)
              : client.listContacts({ startCursor: updatedSince ? null : startCursor });
            if (updatedSince) processed = 0;
            let expected = null;
            let pendingCursor = null;
            const seen = updatedSince ? new Set() : null;
            for await (const { items, nextCursor, raw } of pages) {
              expected ??= Number.isSafeInteger(raw?.total_count) ? raw.total_count : null;
              pendingCursor = nextCursor;
              if (seen) {
                for (const item of items) {
                  const id = item?.id == null ? null : String(item.id);
                  if (id == null || seen.has(id)) fail(502, 'Intercom returned a repeated or invalid contact during catch-up.');
                  seen.add(id);
                }
              }
              if (updatedSince && selected.contactEvents && updatedSince < Math.floor(Date.now() / 1000) - 90 * 86_400) {
                fail(502, 'Intercom event retention moved past the requested catch-up start.');
              }
              // Notes and events can arrive without changing a contact's updated_at.
              const changed = scanAllContacts
                ? items.filter(contact => contact.updated_at >= updatedSince && contact.updated_at < upperBound)
                : items;
              const notesByContact = new Map();
              if (selected.contactNotes) {
                await mapConcurrent(scanAllContacts ? items : changed, detailConcurrency, async contact => {
                  if (!contact?.id || (updatedSince && contact.notes?.total_count === 0)) return;
                  const notes = updatedSince ? (await client.listContactNotes(contact.id, { strict: true }))
                    .filter(note => noteInWindow(note, ctx.summary.updateWindow))
                    : await safeFetch(ctx, `notes for contact ${contact.id}`, () => client.listContactNotes(contact.id));
                  if (notes?.length) notesByContact.set(String(contact.id), notes);
                });
              }
              if (controller.signal.aborted) throw Object.assign(new Error('Import canceled.'), { canceled: true });
              const importPage = async () => {
                await importContacts(ctx, changed, notesByContact);
                if (!scanAllContacts || !notesByContact.size) return;
                const changedIds = new Set(changed.map(contact => String(contact.id)));
                for (const contact of items) {
                  const extId = String(contact.id);
                  const notes = notesByContact.get(extId);
                  if (!notes?.length || changedIds.has(extId)) continue;
                  const localId = await catchupContactIdentity(ctx, contact);
                  if (localId) await importContactNotes(ctx, localId, extId, notes);
                  else ctx.summary.contactNotes.failed += notes.length;
                }
              };
              const withEvents = selected.contactEvents && !eventAccess.denied;
              if (withEvents) {
                // Events need the contacts saved first, so each one has a PlentyChat ID to attach them to.
                await transaction(importPage);
                await yieldToServer();
              }
              const readEvents = async sourceContacts => {
                const eventsByContact = new Map();
                let retainedEventRows = 0;
                const eventConcurrency = scanAllContacts ? EVENT_CATCHUP_READ_CONCURRENCY : detailConcurrency;
                await mapConcurrent(sourceContacts, eventConcurrency, async contact => {
                  if (contact?.id == null || eventAccess.denied) return;
                  let localId = ctx.contactMap.get(String(contact.id)) || Number(await ctx.findMapped('contact', contact.id));
                  if (!updatedSince && !localId) return;
                  const sourcePrincipal = contact.external_id;
                  if (updatedSince && localId) {
                    localId = (await survivingContact.get(ctx.workspaceId, localId, ctx.workspaceId))?.id;
                    if (!(await verifiedCatchupOwner(ctx.workspaceId, localId, sourcePrincipal, { allowGuest: !sourcePrincipal }))) localId = null;
                  }
                  const reconcileTotals = Boolean(updatedSince && localId && ((await hasUnlistedEvents.get(ctx.workspaceId, localId)) ||
                    (await pendingUnlistedEstimate.get(ctx.workspaceId, ctx.sourceKey, '[' + localId + ',%'))));
                  const verifyLegacy = reconcileTotals && !(await ctx.findMapped('verified_event_history', contact.id)) && !(await hasOtherImportedIdentity.get(
                    ctx.workspaceId, localId, ctx.workspaceId, ctx.workspaceId, ctx.sourceKey, String(contact.id)));
                  let historicalOwnerChanged = false;
                  const verifyHistorical = verifyLegacy ? async rows => {
                    if (!(await verifiedCatchupOwner(ctx.workspaceId, localId, sourcePrincipal, { allowGuest: !sourcePrincipal })) ||
                        (await hasOtherImportedIdentity.get(ctx.workspaceId, localId, ctx.workspaceId, ctx.workspaceId, ctx.sourceKey, String(contact.id)))) {
                      historicalOwnerChanged = true;
                      return;
                    }
                    await verifyEventRows(ctx, localId, rows, upperBound);
                  } : null;
                  const history = await fetchContactEvents(ctx, client, contact, eventAccess, { verifyHistorical, reconcileTotals });
                  const events = updatedSince ? history.events.filter(event => {
                    const timestamp = Date.parse(toIsoTimestamp(event.created_at) || '') / 1000;
                    return timestamp >= updatedSince && timestamp < upperBound;
                  }) : history.events;
                  if (historicalOwnerChanged) {
                    ctx.summary.events.unverifiedLegacyTotals = (ctx.summary.events.unverifiedLegacyTotals || 0) + 1;
                    ctx.warn('Retained legacy totals for Intercom contact #' + contact.id + ' because its PlentyChat ownership changed during verification.');
                  }
                  const totals = updatedSince
                    ? (reconcileTotals && !historicalOwnerChanged ? boundedEventTotals(ctx, history, events, upperBound) : [])
                    : history.totals;
                  if (!events.length && !totals.length) return;
                  if (updatedSince && !localId) {
                    localId = await catchupContactIdentity(ctx, contact);
                    if (!(await verifiedCatchupOwner(ctx.workspaceId, localId, sourcePrincipal, { allowGuest: !sourcePrincipal }))) {
                      ctx.summary.events.failed += events.length;
                      ctx.warn('Skipped events for Intercom contact #' + contact.id + ' because its PlentyChat owner could not be verified.');
                      return;
                    }
                  }
                  if (localId) {
                    const prior = eventsByContact.get(localId);
                    const historyToVerify = verifyLegacy && !historicalOwnerChanged ? events : [];
                    if (updatedSince) {
                      retainedEventRows += events.length;
                      if (retainedEventRows > EVENT_CATCHUP_MAX_PAGE_HISTORY) {
                        fail(502, 'Too many in-window Intercom event rows belong to the same group of contacts.');
                      }
                    }
                    const unsettledTotals = history.unsettledTotals ?? new Set();
                    eventsByContact.set(localId, prior
                      ? { events: [...prior.events, ...events], totals: [...prior.totals, ...totals], historyToVerify: [],
                          sourceIdentity: null, sourcePrincipal, unsettledTotals: new Set([...prior.unsettledTotals, ...unsettledTotals]) }
                      : { events, totals, historyToVerify, sourceIdentity: String(contact.id), sourcePrincipal, unsettledTotals });
                  }
                });
                if (controller.signal.aborted) throw Object.assign(new Error('Import canceled.'), { canceled: true });
                return eventsByContact;
              };
              processed += items.length;
              const writePage = (eventBatch, pageComplete) => persistJob(ctx, jobId, { phase: 'contacts' }, async () => {
                if (!withEvents) await importPage();
                for (const [localId, { events, totals, historyToVerify, sourceIdentity, sourcePrincipal, unsettledTotals }] of eventBatch) {
                  const workspaceId = ctx.workspaceId;
                  const id = updatedSince ? (await survivingContact.get(workspaceId, localId, workspaceId))?.id : localId;
                  if (updatedSince && !(await verifiedCatchupOwner(workspaceId, id, sourcePrincipal, { allowGuest: !sourcePrincipal }))) {
                    ctx.summary.events.failed += events.length;
                    ctx.warn('Skipped events for PlentyChat contact #' + localId + ' because its owner changed during catch-up.');
                    continue;
                  }
                  if (!updatedSince || (sourceIdentity && !(await hasOtherImportedIdentity.get(
                    workspaceId, id, workspaceId, workspaceId, ctx.sourceKey, sourceIdentity)))) {
                    if (historyToVerify.length) await verifyEventRows(ctx, id, historyToVerify, upperBound);
                    const unresolved = new Set();
                    if (updatedSince) {
                      for (const total of totals) {
                        let name;
                        try { name = eventName(total.name); } catch { continue; }
                        const last = Math.floor(Date.parse(toIsoTimestamp(total.last) || '') / 1000);
                        const priorEstimate = await findRecord.get(workspaceId, ctx.sourceKey, 'provisional_unlisted_events', JSON.stringify([id, name]));
                        if (((await readUnlistedEvents.get(workspaceId, id, name))?.occurrences > 0 || priorEstimate) &&
                            (await hasUnverifiedEvent.get(workspaceId, id, name, last, ctx.sourceKey))) {
                          unresolved.add(name);
                        }
                      }
                      if (unresolved.size) {
                        ctx.summary.events.unverifiedLegacyTotals = (ctx.summary.events.unverifiedLegacyTotals || 0) + unresolved.size;
                        ctx.warn('Some event history for PlentyChat contact #' + id + ' overlaps with unverified legacy counts.');
                      }
                    }
                    if (historyToVerify.length && !unresolved.size && !unsettledTotals.size) {
                      await ctx.remember('verified_event_history', sourceIdentity, id);
                    }
                    await importContactEvents(ctx, events, id);
                    await importEventTotals(ctx, id, totals, unresolved);
                  } else {
                    const safeEvents = (await filterInOrder(events, async event => {
                      let name;
                      try { name = eventName(event.event_name); } catch { return true; }
                      if (!((await readUnlistedEvents.get(workspaceId, id, name))?.occurrences > 0)) return true;
                      const latest = (await latestImportedEvent.get(workspaceId, id, name, ctx.sourceKey))?.at;
                      const timestamp = Date.parse(toIsoTimestamp(event.created_at) || '') / 1000;
                      return (latest != null && timestamp > latest) ||
                        Boolean((await matchingEventId.get(workspaceId, id, name, timestamp)));
                    }));
                    if (safeEvents.length !== events.length) {
                      ctx.summary.events.mergedTotalsNeedReview = (ctx.summary.events.mergedTotalsNeedReview || 0) +
                        events.length - safeEvents.length;
                      ctx.warn('PlentyChat contact #' + id + ' has merged Intercom identities with historical event totals to verify.');
                    }
                    await importContactEvents(ctx, safeEvents, id);
                  }
                }
                if (pageComplete) {
                  if (updatedSince) ctx.summary.updateWindow.contactsScanned = processed;
                  else await saveCursorRow.run(workspace.id, sourceKey, 'contacts', nextCursor, processed, nextCursor ? 0 : 1, new Date().toISOString());
                }
              });
              if (updatedSince && withEvents && items.length) {
                const contactsByOwner = new Map();
                for (const contact of items) {
                  const userId = typeof contact.external_id === 'string' ? contact.external_id.trim() : '';
                  const mapped = ctx.contactMap.get(String(contact.id)) || Number(await ctx.findMapped('contact', contact.id));
                  const owner = mapped && (await survivingContact.get(ctx.workspaceId, mapped, ctx.workspaceId))?.id;
                  // Preserve one reconciliation group for sources that can resolve to the same PlentyChat contact.
                  const key = userId ? 'user:' + userId : owner ? 'contact:' + owner : 'source:' + contact.id;
                  const group = contactsByOwner.get(key);
                  if (group) group.push(contact);
                  else contactsByOwner.set(key, [contact]);
                }
                const groups = [...contactsByOwner.values()];
                for (let start = 0; start < groups.length; start += EVENT_CATCHUP_READ_CONCURRENCY) {
                  const end = start + EVENT_CATCHUP_READ_CONCURRENCY;
                  const entries = await readEvents(groups.slice(start, end).flat());
                  await writePage(entries, end >= groups.length);
                  await yieldToServer();
                  if (controller.signal.aborted) throw Object.assign(new Error('Import canceled.'), { canceled: true });
                }
              } else {
                await writePage(withEvents ? await readEvents(items) : [], true);
                await yieldToServer();
              }
            }
            if (updatedSince && eventAccess.denied) fail(403, 'Intercom event access is required for the requested catch-up.');
            if (updatedSince && (pendingCursor || (expected !== null && seen.size !== expected))) {
              fail(502, 'Intercom returned an incomplete contact catch-up. Run the same window again.');
            }
          } catch (error) {
            if (updatedSince || error.canceled || error.status === 401) throw error;
            ctx.warn(`Contacts import paused cleanly (resume cursor saved): ${error.message}`);
          }
        }

        if (selected.segments) {
          await persistJob(ctx, jobId, { phase: 'segments' });
          const segmentList = await safeFetch(ctx, 'contact segments', () => client.listSegments());
          if (segmentList) await importApiSegments(ctx, client, jobId, segmentList);
        }

        const savedConversations = selected.conversations && (await getCursorRow.get(workspace.id, sourceKey, 'conversations'));
        const reconcileOnly = savedConversations?.completed && options.reconcileConversations === true;
        const resumeImages = !updatedSince && savedConversations?.completed && attachmentCopy &&
          (scopedImageRun || (previousApiJob?.phase === 'interrupted' && (await attachmentCopy.pending())));
        if (selected.conversations && !resumeImages && !reconcileOnly) {
          await persistJob(ctx, jobId, { phase: 'conversations' });
          const savedCursor = savedConversations;
          const startCursor = !updatedSince && savedCursor && !savedCursor.completed ? savedCursor.cursor : null;
          let processed = startCursor ? (savedCursor.processed || 0) : 0;
          let fetchedThisRun = 0;
          let pageStartCursor = startCursor;
          const seen = updatedSince ? new Set() : null;
          const contactDetails = new Map();
          const performance = ctx.summary.conversationPerformance = {
            pages: 0, initialSourceTotal: null, sourceTotal: null, detailMs: 0, writeMs: 0, detailCpuMs: 0, writeCpuMs: 0,
          };
          const importBatch = entries => importConversations(ctx, entries, { copyAttachments: Boolean(attachmentCopy), prepared: true });
          try {
            // Catch-up reads the full detail by ID. Keep only IDs while it verifies the search ranges.
            const pages = updatedSince
              ? completeUpdatedSearch(client.searchUpdatedConversations, updatedSince, upperBound, item => ({ id: item?.id, updated_at: item?.updated_at }))
              : client.listConversations({ startCursor });
            for await (const { items, nextCursor, raw } of maxConversations ? pages : readAhead(pages)) {
              if (seen) {
                for (const item of items) {
                  const id = item?.id == null ? null : String(item.id);
                  if (id == null || seen.has(id)) fail(502, 'Intercom returned a repeated or invalid conversation during catch-up.');
                  seen.add(id);
                }
              }
              const slice = maxConversations > 0
                ? items.slice(0, Math.max(0, maxConversations - fetchedThisRun))
                : items;
              let lastBatch = [];
              let batchBytes = 0;
              const detailStart = Date.now();
              const detailCpuStart = process.cpuUsage();
              let earlyWriteMs = 0;
              let earlyWriteCpu = 0;
              await mapConcurrent(slice, CONVERSATION_DETAIL_CONCURRENCY, async stub => {
                const full = stub?.id == null ? null
                  : updatedSince ? (await readCatchupConversation(ctx, client, stub, updatedSince, upperBound, contactDetails)).conversation
                    : await safeFetch(ctx, `conversation #${stub.id}`, () => client.getConversation(stub.id));
                // Catch-up stubs always have IDs: no detail means it was counted as failed or deferred.
                if (updatedSince && !full) return;
                const entry = prepareConversation(full || stub, Boolean(full), Boolean(updatedSince));
                if (lastBatch.length && batchBytes + entry.bytes > CONVERSATION_WRITE_BATCH_BYTES) {
                  const writeStart = Date.now();
                  const writeCpuStart = process.cpuUsage();
                  await transaction(async () => importBatch(lastBatch));
                  earlyWriteMs += Date.now() - writeStart;
                  const writeCpu = process.cpuUsage(writeCpuStart);
                  earlyWriteCpu += writeCpu.user + writeCpu.system;
                  lastBatch = [];
                  batchBytes = 0;
                }
                lastBatch.push(entry);
                batchBytes += entry.bytes;
              });
              const detailCpu = process.cpuUsage(detailCpuStart);
              performance.detailMs += Math.max(0, Date.now() - detailStart - earlyWriteMs);
              performance.detailCpuMs += Math.round(Math.max(0, detailCpu.user + detailCpu.system - earlyWriteCpu) / 1000);
              performance.writeMs += earlyWriteMs;
              performance.writeCpuMs += Math.round(earlyWriteCpu / 1000);
              fetchedThisRun += slice.length;
              const reachedLimit = maxConversations > 0 && fetchedThisRun >= maxConversations;
              const pageDone = slice.length === items.length;
              if (pageDone) processed += items.length;
              const cursorToSave = pageDone ? nextCursor : pageStartCursor;
              const finishedAll = pageDone && !nextCursor;
              if (reachedLimit && !finishedAll) {
                ctx.warn(`Paused after ${fetchedThisRun} conversations (cursor saved at ${processed} total). Re-run the import to continue from where it stopped.`);
              }
              performance.pages++;
              if (Number.isSafeInteger(raw?.total_count)) {
                performance.initialSourceTotal ??= raw.total_count;
                performance.sourceTotal = raw.total_count;
              }
              const writeStart = Date.now();
              const writeCpuStart = process.cpuUsage();
              await persistJob(ctx, jobId, { phase: 'conversations' }, async () => {
                await importBatch(lastBatch);
                if (updatedSince) ctx.summary.updateWindow.conversationsScanned = processed;
                else await saveCursorRow.run(workspace.id, sourceKey, 'conversations', cursorToSave, processed, finishedAll ? 1 : 0, new Date().toISOString());
              });
              performance.writeMs += Date.now() - writeStart;
              const writeCpu = process.cpuUsage(writeCpuStart);
              performance.writeCpuMs += Math.round((writeCpu.user + writeCpu.system) / 1000);
              await yieldToServer();
              if (reachedLimit && !finishedAll) {
                break;
              }
              pageStartCursor = nextCursor;
            }
            if (updatedSince) performance.initialSourceTotal = performance.sourceTotal = processed;
          } catch (error) {
            if (updatedSince || error.canceled || error.status === 401) throw error;
            ctx.warn(`Conversations import paused cleanly (resume cursor saved): ${error.message}`);
          }
        }
        if (!updatedSince && selected.conversations && (!resumeImages || reconcileOnly) && !maxConversations &&
          (await getCursorRow.get(workspace.id, sourceKey, 'conversations'))?.completed) {
          const expected = ctx.summary.conversationPerformance?.sourceTotal ??
            await safeFetch(ctx, 'Intercom conversation count', () => client.conversationCount());
          const destination = (await countImportedConversations.all(workspace.id)).find(row => row.sourceKey === sourceKey)?.destinationConversations ?? 0;
          if (reconcileOnly || (Number.isSafeInteger(expected) && destination !== expected)) {
            await reconcileConversations(ctx, client, jobId, expected, Boolean(attachmentCopy));
          }
        }

        let helpCenters = null;
        if (selected.knowledgeBase || selected.internalArticles) {
          await persistJob(ctx, jobId, { phase: 'knowledge' });
          if (selected.knowledgeBase) helpCenters = (await safeFetch(ctx, 'Help Centers', () => client.listHelpCenters())) ?? [];
          const collections = selected.knowledgeBase ? (await safeFetch(ctx, 'Help Center collections', () => client.listCollections())) ?? [] : [];
          const articles = selected.knowledgeBase ? (await safeFetch(ctx, 'Help Center articles', () => client.listArticles())) ?? [] : [];
          const internalArticles = selected.internalArticles ? (await safeFetch(ctx, 'internal articles', () => client.listInternalArticles())) ?? [] : [];
          await importKnowledgeBase(ctx, { helpCenters: helpCenters ?? [], collections, articles, internalArticles });
          await mirrorArticleImages(ctx, client);
          await persistJob(ctx, jobId, { phase: 'knowledge' });
        }

        if (selected.branding) {
          await persistJob(ctx, jobId, { phase: 'branding' });
          helpCenters ??= (await safeFetch(ctx, 'Help Centers', () => client.listHelpCenters())) ?? [];
          const pages = await fetchHelpCenterBranding(ctx, client, helpCenters);
          await persistJob(ctx, jobId, { phase: 'branding' }, () => importBranding(ctx, helpCenters, pages));
        }

        if (selected.macros) {
          await persistJob(ctx, jobId, { phase: 'macros' });
          const macros = await safeFetch(ctx, 'macros (saved replies)', () => client.listMacros());
          if (macros) await importMacros(ctx, macros);
        }

        if (selected.tickets) {
          await persistJob(ctx, jobId, { phase: 'tickets' });
          const ticketTypes = (await safeFetch(ctx, 'ticket types', () => client.listTicketTypes())) ?? [];
          const ticketList = (await safeFetch(ctx, 'tickets', () => client.listTickets())) ?? [];
          await importTickets(ctx, ticketTypes, ticketList);
        }

        if (attachmentCopy) {
          const imageProgress = () => persistJob(ctx, jobId, { phase: 'conversation-images' });
          if ((await attachmentCopy.pending())) await imageProgress();
          await attachmentCopy.finish(imageProgress);
          if (ctx.summary.attachmentFailures.size) {
            ctx.warn('Some conversation attachments exceed the 24 MB image import limit.');
          }
          if ((await attachmentCopy.pending())) ctx.warn('Some conversation images remain queued for retry because their downloads failed.');
        }
        if (ctx.summary.updateWindow?.truncatedConversations) {
          fail(502, 'Intercom truncated some conversations. Review the affected IDs in the import notes before marking this window complete.');
        }

        if (selected.sequences || selected.outbound) {
          await persistJob(ctx, jobId, { phase: 'content-export' });
          const exported = await safeFetch(ctx, 'Series & Outbound content export', () =>
            client.exportContentData({ lookbackDays: ctx.options.exportLookbackDays })
          );
          if (exported?.files?.length) {
            let foundSeries = 0;
            let foundOutbound = 0;
            for (const file of exported.files) {
              try {
                const parsed = normalizeIntercomBundle(parseIntercomCsvToBundle(file.text, 'series'));
                if (selected.sequences && parsed.sequences.length) {
                  await importSequences(ctx, parsed.sequences);
                  foundSeries += parsed.sequences.length;
                }
                if (selected.outbound && parsed.outbound.length) {
                  await importOutbound(ctx, parsed.outbound);
                  foundOutbound += parsed.outbound.length;
                }
              } catch { /* ignore non-series analytics CSV files in the export zip */ }
            }
            if (foundSeries || foundOutbound) {
              ctx.warn('Intercom’s Content Data Export creates draft Series & Outbound skeletons with titles and channels, but Intercom does not expose full email/message copy or delays via API. Review each draft or upload a full JSON bundle.');
            } else {
              ctx.warn('Intercom’s Content Data Export had no Series or Outbound rows in the selected lookback window. Use the File / Bundle tab to upload Sequences or Outbound JSON/CSV.');
            }
          } else if (exported?.status === 'no_data') {
            ctx.warn('No recent Series or Outbound activity found in Intercom’s Content Data Export. Use the File / Bundle tab to import Sequences or Outbound JSON/CSV.');
          } else if (exported) {
            ctx.warn(`Intercom Content Data Export ended with status "${exported.status}". You can also upload Sequences or Outbound via the File / Bundle tab.`);
          }
        }

        const window = ctx.summary.updateWindow;
        if (window && (window.conversationsDeferred || ctx.summary.openConversationConflicts?.length ||
            Object.values(ctx.summary).some(resource => resource?.failed > 0) || (await attachmentCopy?.pending()) ||
            ctx.summary.contacts.tagsPending || ctx.summary.contacts.unverifiedBaseline || ctx.summary.events.detailsPending || ctx.summary.events.totalsPending ||
            ctx.summary.events.unverifiedLegacyTotals || ctx.summary.events.mergedTotalsNeedReview)) {
          window.retryRequired = true;
          window.nextStart = window.from;
        }
        await persistJob(ctx, jobId, { state: 'completed', phase: 'done', finishedAt: new Date().toISOString() });
        await audit?.(workspace.id, actorId, 'Imported data from Intercom', sourceLabel, `API import (${region.toUpperCase()})`);
      } catch (error) {
        if (error.canceled || controller.signal.aborted) {
          await persistJob(ctx, jobId, { state: 'canceled', phase: 'canceled', error: 'Canceled by workspace owner.', finishedAt: new Date().toISOString() });
        } else {
          await persistJob(ctx, jobId, { state: 'failed', phase: 'failed', error: error.message, finishedAt: new Date().toISOString() });
        }
      } finally {
        controller.abort();
        await attachmentCopy?.wait();
        client.close();
        activeJobs.delete(jobId);
      }
    })();

    activeJobs.set(jobId, { workspaceId: workspace.id, controller, promise: run });
    return formatJob(await getJob.get(workspace.id, jobId));
  }

  async function cancelJob(workspaceId, jobId) {
    const active = activeJobs.get(jobId);
    if (active && active.workspaceId === workspaceId) {
      active.controller.abort();
      return formatJob(await getJob.get(workspaceId, jobId));
    }
    const job = formatJob(await getJob.get(workspaceId, jobId));
    if (!job) fail(404, 'Import job not found.');
    return job;
  }

  return {
    list: async workspaceId => (await listJobs.all(workspaceId)).map(formatJob),
    cursors: async workspaceId => (await listCursorRows.all(workspaceId)).map(row => ({ ...row, completed: Boolean(row.completed) })),
    conversationCounts: workspaceId => countImportedConversations.all(workspaceId),
    attachmentQueues: workspaceId => countAttachmentCopies.all(workspaceId, workspaceId, workspaceId),
    // The jobs and resume points the import page shows, and (unless `counts` is false) the counts over every
    // imported conversation and attachment. They're read through `reads` (read-pool.mjs) so the counts don't hold
    // up the server; counts that run out of time come back as null with `countsError`, the rest still answers.
    status: async (workspaceId, reads, options, { counts = true } = {}) => {
      const [jobs, cursors] = await reads.batch([
        ['all', listJobs, [workspaceId]],
        ['all', listCursorRows, [workspaceId]],
      ], options);
      const status = { jobs: jobs.map(formatJob), cursors: cursors.map(row => ({ ...row, completed: Boolean(row.completed) })) };
      if (!counts) return status;
      try {
        const [conversationCounts, attachmentQueues] = await reads.batch([
          ['all', countImportedConversations, [workspaceId]],
          ['all', countAttachmentCopies, [workspaceId, workspaceId, workspaceId]],
        ], options);
        return { ...status, conversationCounts, attachmentQueues };
      } catch (error) {
        if (error.status !== 503) throw error;
        return { ...status, conversationCounts: null, attachmentQueues: null, countsError: error.message };
      }
    },
    read: async (workspaceId, jobId) => {
      const job = formatJob(await getJob.get(workspaceId, jobId));
      if (!job) fail(404, 'Import job not found.');
      return job;
    },
    probeApi,
    startApiImport,
    replySyncSource,
    syncReplies,
    switchEmailConversations,
    runBundleImport,
    cancelJob,
    // Helper for tests to await an active API import job
    waitForJob: jobId => activeJobs.get(jobId)?.promise ?? Promise.resolve(),
  };
}
