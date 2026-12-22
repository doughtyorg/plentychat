import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList } from 'node:net';
import { gunzipSync, inflateRawSync } from 'node:zlib';

export const INTERCOM_REGIONS = Object.freeze({
  us: 'https://api.intercom.io',
  eu: 'https://api.eu.intercom.io',
  au: 'https://api.au.intercom.io',
});

const OFFICIAL_HOSTS = new Set(['api.intercom.io', 'api.eu.intercom.io', 'api.au.intercom.io']);
const INTERCOM_VERSION = '2.11';
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_EXPORT_BYTES = 25 * 1024 * 1024;
const MAX_EXTRACTED_CSV_BYTES = 30 * 1024 * 1024;
const MAX_HELP_PAGE_BYTES = 4 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_EVENT_PAGES = 40;
// Intercom lets an app hold one scroll at a time and drops a scroll that goes unused for a minute.
const SCROLL_BUSY_WAIT_MS = 65_000;
const SCROLL_RESTARTS = 3;

const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]])
  blocked.addSubnet(address, bits, 'ipv6');
const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::', 3, 'ipv6');

function publicAddress({ address, family }) {
  return family === 4 ? !blocked.check(address, 'ipv4')
    : family === 6 && ipv6Global.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

function fail(status, message, extra = {}) {
  throw Object.assign(new Error(message), { status, ...extra });
}

async function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Import canceled.'), { status: 499, canceled: true }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    function onAbort() {
      clearTimeout(timer);
      reject(Object.assign(new Error('Import canceled.'), { status: 499, canceled: true }));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function isAllowedIntercomAssetUrl(rawUrl, loopbackOrigin = null) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) return null;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return null; }
  if (parsed.username || parsed.password) return null;
  if (loopbackOrigin && parsed.origin === loopbackOrigin && parsed.protocol === 'http:') return parsed;
  if (parsed.protocol !== 'https:' || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'downloads.intercomcdn.com' ||
    host.endsWith('.intercomcdn.com') ||
    host.endsWith('.intercomcdn.eu') ||
    host.endsWith('.intercomcdn.au') ||
    host === 'static.intercomassets.com' ||
    host.endsWith('.intercomassets.com') ||
    host.endsWith('.intercom-attachments-1.com') ||
    host.endsWith('.intercom-attachments-2.com') ||
    host.endsWith('.intercom-attachments-3.com') ||
    host.endsWith('.intercom-attachments-4.com') ||
    host.endsWith('.intercom-attachments-5.com') ||
    host.endsWith('.intercom-attachments-6.com') ||
    host.endsWith('.intercom-attachments-7.com') ||
    host.endsWith('.intercom-attachments-8.com') ||
    host.endsWith('.intercom-attachments-9.com') ||
    /^intercom-attachments-[a-z0-9-]+\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(host) ||
    /^intercom-avatars(?:-[a-z0-9-]+)?\.s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(host) ||
    OFFICIAL_HOSTS.has(host)
  ) {
    return parsed;
  }
  return null;
}

export function isAllowedIntercomAvatarUrl(rawUrl, loopbackOrigin = null) {
  const asset = isAllowedIntercomAssetUrl(rawUrl, loopbackOrigin);
  if (asset) return asset;
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) return null;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return null; }
  if (parsed.username || parsed.password || parsed.protocol !== 'https:' || parsed.port) return null;
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'gravatar.com' ||
    host === 'www.gravatar.com' ||
    host === 'secure.gravatar.com' ||
    host === 'lh3.googleusercontent.com'
  ) {
    return parsed;
  }
  return null;
}

// A Help Center's public page can live on its own custom domain, so any public HTTPS host is allowed here.
// The DNS lookup in sendHttpRequest still refuses hosts that resolve to private or reserved addresses.
// A client pointed at a loopback test server only reads pages from that server.
export function publicHelpCenterPageUrl(rawUrl, loopbackOrigin = null) {
  if (typeof rawUrl !== 'string' || rawUrl.length > 2048) return null;
  const parsed = URL.parse(rawUrl);
  if (!parsed || parsed.username || parsed.password) return null;
  if (loopbackOrigin) return parsed.origin === loopbackOrigin && parsed.protocol === 'http:' ? parsed : null;
  if (parsed.protocol !== 'https:' || parsed.port) return null;
  return parsed;
}

export function extractExportCsvFiles(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return [];
  // GZIP magic bytes: 0x1f 0x8b
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
    const out = gunzipSync(buffer, { maxOutputLength: MAX_EXTRACTED_CSV_BYTES });
    return [{ filename: 'intercom-content-export.csv', text: out.toString('utf8') }];
  }
  // ZIP magic bytes: PK\x03\x04
  if (buffer.length >= 22 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    // Locate End of Central Directory (EOCD) record signature 0x06054b50
    let eocdOffset = -1;
    const minOffset = Math.max(0, buffer.length - 65_557);
    for (let pos = buffer.length - 22; pos >= minOffset; pos--) {
      if (buffer.readUInt32LE(pos) === 0x06054b50) { eocdOffset = pos; break; }
    }
    if (eocdOffset < 0) return [];
    const entryCount = buffer.readUInt16LE(eocdOffset + 10);
    let cdOffset = buffer.readUInt32LE(eocdOffset + 16);
    const files = [];
    let totalExtracted = 0;

    for (let i = 0; i < entryCount && cdOffset + 46 <= buffer.length; i++) {
      if (buffer.readUInt32LE(cdOffset) !== 0x02014b50) break;
      const method = buffer.readUInt16LE(cdOffset + 10);
      const compressedSize = buffer.readUInt32LE(cdOffset + 20);
      const uncompressedSize = buffer.readUInt32LE(cdOffset + 24);
      const nameLen = buffer.readUInt16LE(cdOffset + 28);
      const extraLen = buffer.readUInt16LE(cdOffset + 30);
      const commentLen = buffer.readUInt16LE(cdOffset + 32);
      const localHeaderOffset = buffer.readUInt32LE(cdOffset + 42);
      const filename = buffer.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8');
      cdOffset += 46 + nameLen + extraLen + commentLen;

      if (!/\.csv$/i.test(filename) || filename.endsWith('/')) continue;
      if (uncompressedSize > MAX_EXTRACTED_CSV_BYTES || totalExtracted + uncompressedSize > MAX_EXTRACTED_CSV_BYTES) continue;
      if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) continue;

      const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > buffer.length) continue;

      const slice = buffer.subarray(dataStart, dataEnd);
      let content;
      if (method === 0) content = slice;
      else if (method === 8) content = inflateRawSync(slice, { maxOutputLength: MAX_EXTRACTED_CSV_BYTES - totalExtracted });
      else continue;

      totalExtracted += content.length;
      if (totalExtracted > MAX_EXTRACTED_CSV_BYTES) break;
      files.push({ filename, text: content.toString('utf8') });
    }
    return files;
  }
  // Plain CSV text
  return [{ filename: 'intercom-content-export.csv', text: buffer.toString('utf8') }];
}

export function resolveIntercomBaseUrl(region = 'us', apiBaseOverride = null) {
  if (apiBaseOverride) {
    let parsed;
    try { parsed = new URL(apiBaseOverride); } catch { fail(400, 'Invalid Intercom API base override.'); }
    const loopback = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') && Boolean(parsed.port);
    const official = parsed.protocol === 'https:' && !parsed.port && OFFICIAL_HOSTS.has(parsed.hostname.toLowerCase());
    if (!loopback && !official) fail(400, 'Intercom API override must target an official Intercom host or loopback test server.');
    return parsed.origin + parsed.pathname.replace(/\/$/, '');
  }
  const key = typeof region === 'string' ? region.trim().toLowerCase() : 'us';
  if (!Object.hasOwn(INTERCOM_REGIONS, key)) fail(400, 'Choose the US, EU, or AU Intercom region.');
  return INTERCOM_REGIONS[key];
}

function validateToken(token) {
  const clean = typeof token === 'string' ? token.trim() : '';
  if (!clean || clean.length > 512 || /[\r\n\s]/.test(clean)) {
    fail(400, 'Enter a valid Intercom access token.');
  }
  return clean;
}

export function createIntercomClient({ token, region = 'us', apiBaseOverride = null, signal = null, maxPages = Infinity,
  scrollBusyWaitMs = SCROLL_BUSY_WAIT_MS } = {}) {
  const bearer = validateToken(token);
  const baseUrl = resolveIntercomBaseUrl(region, apiBaseOverride);
  const parsedBase = new URL(baseUrl);
  const isHttps = parsedBase.protocol === 'https:';
  const loopbackOrigin = !isHttps ? parsedBase.origin : null;
  const Agent = isHttps ? https.Agent : http.Agent;
  const apiAgent = new Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 16 });
  const assetOptions = { keepAlive: true, maxSockets: 24, maxTotalSockets: 36, maxFreeSockets: 8 };
  const assetAgents = { 'http:': new http.Agent(assetOptions), 'https:': new https.Agent(assetOptions) };
  let rateLimitUntil = 0;

  function checkAborted() {
    if (signal?.aborted) fail(499, 'Import canceled.', { canceled: true });
  }

  function sendHttpRequest(target, { method = 'GET', headers = {}, body = undefined, maxBytes = MAX_RESPONSE_BYTES, restrictOfficialOnly = true, agent = false } = {}) {
    checkAborted();
    const useHttps = target.protocol === 'https:';
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const combinedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const requester = useHttps ? https : http;
    const options = { method, headers, signal: combinedSignal, agent, autoSelectFamily: false };
    if (useHttps) {
      options.lookup = (hostname, requestOptions, callback) => {
        if (restrictOfficialOnly && !OFFICIAL_HOSTS.has(hostname.toLowerCase())) {
          callback(new Error('Destination host is not an official Intercom API host.'));
          return;
        }
        lookup(hostname, { all: true, verbatim: true }).then(addresses => {
          if (!addresses.length || addresses.some(item => !publicAddress(item))) {
            callback(new Error('Destination host did not resolve exclusively to public addresses.'));
            return;
          }
          const selected = addresses[0];
          if (requestOptions.all) callback(null, [selected]);
          else callback(null, selected.address, selected.family);
        }, callback);
      };
    }

    return new Promise((resolve, reject) => {
      const req = requester.request(target, options, res => {
        const chunks = [];
        let size = 0;
        res.on('data', chunk => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            reject(Object.assign(new Error(`Response exceeded ${Math.round(maxBytes / 1024 / 1024)} MB limit.`), {
              status: 502, responseTooLarge: true,
            }));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, buffer: Buffer.concat(chunks) });
        });
        res.on('error', reject);
      });
      req.once('error', error => {
        if (signal?.aborted) reject(Object.assign(new Error('Import canceled.'), { status: 499, canceled: true }));
        else reject(Object.assign(new Error('Could not connect to Intercom: ' + error.message), { status: 502 }));
      });
      req.end(body);
    });
  }

  async function rawRequest(path, { method = 'GET', body = undefined, accept = 'application/json', maxBytes = MAX_RESPONSE_BYTES } = {}) {
    const target = new URL(baseUrl + (path.startsWith('/') ? path : '/' + path));
    if (target.origin !== parsedBase.origin) fail(400, 'Unexpected Intercom API destination.');
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers = {
      Authorization: 'Bearer ' + bearer,
      Accept: accept,
      'Intercom-Version': INTERCOM_VERSION,
      'User-Agent': 'PlentyChat-Intercom-Importer/1.0',
      ...(payload !== undefined && {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      }),
    };
    const res = await sendHttpRequest(target, { method, headers, body: payload, maxBytes, restrictOfficialOnly: isHttps, agent: apiAgent });
    let json = null;
    if (accept === 'application/json' && res.buffer.length) {
      try { json = JSON.parse(res.buffer.toString('utf8')); } catch { json = null; }
    }
    return { status: res.status, headers: res.headers, json, buffer: res.buffer };
  }

  let tokenCheckedAt = 0;
  async function tokenStillWorks() {
    if (Date.now() - tokenCheckedAt < 60_000) return true;
    try {
      await request('/me');
    } catch (error) {
      if (error.status === 401) return false;
      throw error;
    }
    tokenCheckedAt = Date.now();
    return true;
  }

  async function request(path, options = {}) {
    let attempt = 0;
    while (true) {
      while (rateLimitUntil > Date.now()) await sleep(rateLimitUntil - Date.now(), signal);
      attempt++;
      const res = await rawRequest(path, options);
      if (res.status >= 200 && res.status < 300) {
        const remaining = Number(res.headers['x-ratelimit-remaining']);
        if (Number.isFinite(remaining) && remaining <= 32 && remaining >= 0) {
          const resetAt = Number(res.headers['x-ratelimit-reset']) * 1000;
          const waitMs = Number.isFinite(resetAt) ? Math.min(Math.max(resetAt - Date.now(), 250), 5_000) : 500;
          rateLimitUntil = Math.max(rateLimitUntil, Date.now() + waitMs);
        }
        return options.rawBuffer ? res : (res.json ?? {});
      }
      if (res.status === 429 && attempt <= 4) {
        const retryAfter = Number(res.headers['retry-after']);
        const resetAt = Number(res.headers['x-ratelimit-reset']) * 1000;
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 15_000)
          : Number.isFinite(resetAt)
            ? Math.min(Math.max(resetAt - Date.now(), 1_000), 15_000)
            : Math.min(1_000 * attempt, 10_000);
        rateLimitUntil = Math.max(rateLimitUntil, Date.now() + waitMs);
        continue;
      }
      if ([500, 502, 503, 504].includes(res.status) && attempt <= 3) {
        await sleep(500 * attempt, signal);
        continue;
      }
      const apiMessage = res.json?.errors?.[0]?.message || res.json?.message || '';
      const apiCode = res.json?.errors?.[0]?.code || null;
      if (res.status === 401) {
        // Intercom also answers 401 when the token is fine but its app lacks a permission (Read events, for one).
        // If /me still accepts the token, only this resource is off limits, so it's skipped like a 403.
        if (path !== '/me' && await tokenStillWorks()) {
          fail(403, 'Your Intercom token does not include permission for this resource.', { scopeDenied: true, code: apiCode });
        }
        fail(401, 'Intercom rejected this access token. Check the token and selected region, then try again.');
      }
      if (res.status === 403) {
        fail(403, apiMessage || 'Your Intercom token does not include permission for this resource.', { scopeDenied: true });
      }
      if (res.status === 404) {
        fail(404, apiMessage || 'This Intercom resource is unavailable for this workspace.', { notFound: true });
      }
      if (res.status === 429) {
        fail(429, 'Intercom rate limit exceeded. Wait a moment and run the import again to resume from the saved cursor.');
      }
      fail(502, apiMessage ? `Intercom API error (${res.status}): ${apiMessage}` : `Intercom API returned HTTP ${res.status}.`,
        { code: apiCode, httpStatus: res.status });
    }
  }

  function nextPageParams(pages, currentPage) {
    if (!pages || typeof pages !== 'object') return null;
    if (pages.next && typeof pages.next === 'object' && pages.next.starting_after) {
      return { starting_after: String(pages.next.starting_after) };
    }
    if (typeof pages.next === 'string' && pages.next) {
      try {
        const parsed = new URL(pages.next, baseUrl);
        if (parsed.searchParams.get('starting_after')) return { starting_after: parsed.searchParams.get('starting_after') };
        if (parsed.searchParams.get('page')) return { page: parsed.searchParams.get('page') };
      } catch {
        return null;
      }
    }
    if (Number.isSafeInteger(pages.page) && Number.isSafeInteger(pages.total_pages) && pages.page < pages.total_pages) {
      return { page: String(pages.page + 1) };
    }
    if (pages.next && Number.isSafeInteger(pages.next) && pages.next > currentPage) {
      return { page: String(pages.next) };
    }
    return null;
  }

  async function* paginate(path, { itemKey = 'data', perPage = 50, extraParams = {}, limit = maxPages, startCursor = null } = {}) {
    const seen = new Set();
    let cursorParams = {};
    if (startCursor) {
      try {
        const parsed = JSON.parse(startCursor);
        if (parsed && typeof parsed === 'object') cursorParams = parsed;
      } catch {
        cursorParams = { starting_after: String(startCursor) };
      }
    }
    let params = { ...extraParams, ...(perPage ? { per_page: String(perPage) } : {}), ...cursorParams };
    let pageCount = 0;
    while (pageCount < limit) {
      checkAborted();
      const query = new URLSearchParams(params).toString();
      const urlPath = query ? `${path}?${query}` : path;
      const response = await request(urlPath);
      const items = Array.isArray(response?.[itemKey])
        ? response[itemKey]
        : Array.isArray(response?.data)
          ? response.data
          : [];
      pageCount++;
      const next = nextPageParams(response?.pages, pageCount);
      const nextCursor = next ? JSON.stringify(next.page ? { ...next, per_page: params.per_page } : next) : null;
      yield { items, nextCursor, total: response?.total_count ?? response?.pages?.total_pages ?? null, raw: response };
      if (!next || seen.has(nextCursor)) break;
      seen.add(nextCursor);
      params = { ...extraParams, ...(params.per_page ? { per_page: params.per_page } : {}), ...next };
    }
  }

  async function* searchDateRange(path, itemKey, field, from, to) {
    const query = { operator: 'AND', value: [
      { field, operator: '>', value: from - 1 },
      { field, operator: '<', value: to },
    ] };
    const seen = new Set();
    let cursor;
    do {
      const data = await request(path, {
        method: 'POST',
        body: { query, pagination: { per_page: 150, ...(cursor && { starting_after: cursor }) } },
      });
      if (field === 'updated_at' && !Array.isArray(data?.[itemKey])) {
        fail(502, 'Intercom returned an invalid catch-up search page.');
      }
      const next = nextPageParams(data?.pages, seen.size + 1)?.starting_after;
      const repeated = next && seen.has(next);
      if (repeated && field === 'updated_at') {
        fail(502, 'Intercom returned a repeated search cursor.', { incompleteSearch: true });
      }
      yield {
        items: Array.isArray(data?.[itemKey]) ? data[itemKey] : [],
        total: Number.isSafeInteger(data?.total_count) ? data.total_count : null,
        nextCursor: next || null,
        raw: data,
      };
      if (repeated) return; // Historical reconciliation can split an incomplete creation range.
      cursor = next;
      if (cursor) seen.add(cursor);
    } while (cursor);
  }

  // Conversations that started as an email: one a customer sent to the support address, or one a teammate or an
  // outbound message sent. 150 at a time; `total` is Intercom's count of them.
  async function* searchEmailConversations() {
    const seen = new Set();
    let cursor = null;
    do {
      checkAborted();
      const data = await request('/conversations/search', {
        method: 'POST',
        body: { query: { field: 'source.type', operator: '=', value: 'email' },
          pagination: { per_page: 150, ...(cursor && { starting_after: cursor }) } },
      });
      if (!Array.isArray(data?.conversations)) fail(502, 'Intercom returned an invalid conversation search page.');
      const next = nextPageParams(data.pages, seen.size + 1)?.starting_after ?? null;
      if (next && seen.has(next)) fail(502, 'Intercom returned a repeated search cursor.');
      yield { items: data.conversations, total: Number.isSafeInteger(data.total_count) ? data.total_count : null };
      cursor = next;
      if (cursor) seen.add(cursor);
    } while (cursor);
  }

  // Intercom's API does not expose segment rules, only names and members. Members come from
  // the contact search, which pages 150 at a time; `complete` is false if the pages ran out.
  async function* listSegmentContacts(segmentId) {
    const query = { field: 'segment_id', operator: '=', value: String(segmentId) };
    const seen = new Set();
    let cursor = null;
    let page = 0;
    while (page < maxPages) {
      checkAborted();
      const data = await request('/contacts/search', {
        method: 'POST',
        body: { query, pagination: { per_page: 150, ...(cursor && { starting_after: cursor }) } },
      });
      page++;
      cursor = nextPageParams(data?.pages, page)?.starting_after ?? null;
      const items = Array.isArray(data?.data) ? data.data : [];
      const last = !cursor || seen.has(cursor);
      yield { items, complete: last };
      if (last) return;
      seen.add(cursor);
    }
  }

  function intercomEventTime(value) {
    return typeof value === 'number'
      ? (value < 100_000_000_000 ? value * 1000 : value)
      : Date.parse(value || '');
  }

  // Intercom lists a contact's events from the last 90 days only, newest first; `pages.next`
  // carries a `before` timestamp for the next page. The summary covers every event ever sent.
  async function listContactEvents(intercomUserId, {
    type = 'user', summary = false, since = null, compactBefore = null, maxEvents = Infinity, onHistoricalEvents = null,
    beforeExclusive = null,
  } = {}) {
    const params = new URLSearchParams({ type, intercom_user_id: String(intercomUserId) });
    if (summary) {
      params.set('summary', 'true');
      const res = await request('/events?' + params);
      return Array.isArray(res?.events) ? res.events : [];
    }
    const all = [];
    const later = new Map();
    const seen = new Set();
    const complete = () => later.size ? [...later.values(), ...all] : all;
    const pageLimit = since ? maxPages : Math.min(maxPages, MAX_EVENT_PAGES);
    for (let page = 0; page < pageLimit; page++) {
      checkAborted();
      const res = await request('/events?' + params);
      const items = Array.isArray(res?.events) ? res.events : Array.isArray(res?.data) ? res.data : [];
      const historical = [];
      for (const item of items) {
        const timestamp = intercomEventTime(item?.created_at);
        // A page can contain the end of the requested window and many unrelated older rows.
        if (maxEvents !== Infinity && since && timestamp < since * 1000) continue;
        if (onHistoricalEvents && compactBefore !== null && timestamp < compactBefore * 1000) {
          historical.push({ event_name: item.event_name, created_at: item.created_at });
          continue;
        }
        if (beforeExclusive !== null && timestamp >= beforeExclusive * 1000) {
          const key = JSON.stringify([item.event_name, timestamp]);
          later.set(key, { event_name: item.event_name, created_at: item.created_at });
          continue;
        }
        if (all.length >= maxEvents) fail(502, 'Intercom returned too many in-window event rows for one contact in this catch-up.');
        all.push(item);
      }
      if (historical.length) await onHistoricalEvents(historical);
      const next = typeof res?.pages?.next === 'string' ? URL.parse(res.pages.next, baseUrl) : null;
      const before = next?.searchParams.get('before');
      // The endpoint returns newest first. Stop when the window is completely read.
      const oldestMs = intercomEventTime(items.at(-1)?.created_at);
      if (since && Number.isFinite(oldestMs) && oldestMs < since * 1000) return complete();
      if (since && res?.pages?.next && (!items.length || !before || seen.has(before))) {
        fail(502, 'Intercom returned an incomplete event history.');
      }
      if (!items.length || !before || seen.has(before)) return complete();
      seen.add(before);
      params.set('before', before);
    }
    if (since) fail(502, 'Intercom event pagination exceeded the catch-up limit.');
    return complete();
  }

  async function collectAll(path, { strict = false, ...options } = {}) {
    const all = [];
    let next = null;
    let expected = null;
    for await (const { items, nextCursor, raw } of paginate(path, options)) {
      all.push(...items);
      next = nextCursor;
      expected ??= Number.isSafeInteger(raw?.total_count) ? raw.total_count : null;
    }
    if (strict && (next || (expected !== null && all.length !== expected))) {
      fail(502, 'Intercom returned an incomplete list.');
    }
    return all;
  }

  async function testConnection() {
    const me = await request('/me');
    return {
      appId: me?.app?.id_code || me?.id || 'intercom',
      appName: me?.app?.name || me?.name || 'Intercom workspace',
      region: me?.app?.region || region,
      adminName: me?.name || '',
      adminEmail: me?.email || '',
    };
  }

  async function probeResource(fn) {
    try {
      const count = await fn();
      return { available: true, count };
    } catch (error) {
      if (error.scopeDenied || error.status === 403) return { available: false, count: null, reason: 'Token missing permission' };
      if (error.notFound || error.status === 404) return { available: false, count: 0, reason: 'Not enabled in workspace' };
      return { available: false, count: null, reason: error.message };
    }
  }

  function countFrom(res, key = 'data') {
    if (Number.isSafeInteger(res?.total_count)) return res.total_count;
    if (Array.isArray(res?.[key])) return res[key].length;
    if (Array.isArray(res?.data)) return res.data.length;
    return 0;
  }

  async function probeWorkspace() {
    const workspace = await testConnection();
    const checks = {
      admins: () => request('/admins').then(r => countFrom(r, 'admins')),
      teams: () => request('/teams').then(r => countFrom(r, 'teams')),
      tags: () => request('/tags').then(r => countFrom(r, 'data')),
      attributes: () => request('/data_attributes?model=contact').then(r => countFrom(r, 'data')),
      companies: () => request('/companies?per_page=1').then(r => countFrom(r, 'data')),
      contacts: () => request('/contacts?per_page=1').then(r => countFrom(r, 'data')),
      segments: () => request('/segments').then(r => countFrom(r, 'segments')),
      conversations: () => request('/conversations?per_page=1').then(r => countFrom(r, 'conversations')),
      helpCenters: () => request('/help_center/help_centers?per_page=1').then(r => countFrom(r, 'data')),
      collections: () => request('/help_center/collections?per_page=1').then(r => countFrom(r, 'data')),
      articles: () => request('/articles?per_page=1').then(r => countFrom(r, 'data')),
      internalArticles: () => request('/internal_articles?per_page=1').then(r => countFrom(r, 'data')),
      macros: () => request('/macros?per_page=1').then(r => countFrom(r, 'data')),
      ticketTypes: () => request('/ticket_types').then(r => countFrom(r, 'data')),
      tickets: () => request('/tickets/search', {
        method: 'POST',
        body: { query: { field: 'created_at', operator: '>', value: 0 }, pagination: { per_page: 1 } },
      }).then(r => countFrom(r, 'tickets')),
    };
    const entries = await Promise.all(
      Object.entries(checks).map(async ([key, fn]) => [key, await probeResource(fn)])
    );
    return {
      workspace,
      resources: Object.fromEntries(entries),
      apiLimitations: [
        'Intercom’s API can auto-export Series & Outbound campaign skeletons via /export/content/data (titles & channels), but does not expose full Series copy, delays, or Workflows. Use the File / Bundle tab to import full Sequences or Workflows JSON.',
      ],
    };
  }

  // Intercom pages companies by number only up to 10,000, so this reads them with its scroll API, a page at a time.
  // A scroll keeps one scroll_param and ends with an empty page. It can't continue after a failure, so it starts again
  // (`restarts` counts how often); an app may hold one scroll at a time, so a scroll still open elsewhere is waited out.
  async function* scrollCompanies() {
    let restarts = 0;
    while (true) {
      let scrollParam = null;
      let previous = '';
      let pages = 0;
      try {
        while (pages < maxPages) {
          checkAborted();
          const res = await request(scrollParam ? `/companies/scroll?scroll_param=${encodeURIComponent(scrollParam)}` : '/companies/scroll');
          const items = Array.isArray(res?.data) ? res.data : Array.isArray(res?.companies) ? res.companies : [];
          const ids = items.map(item => item?.id).join(',');
          if (!items.length) return;
          if (ids === previous) fail(502, 'Intercom returned the same companies twice in a row.');
          previous = ids;
          pages++;
          yield { items, restarts };
          if (!res.scroll_param) return;
          scrollParam = String(res.scroll_param);
        }
        return;
      } catch (error) {
        if (error.canceled || error.status === 401 || error.scopeDenied || restarts >= SCROLL_RESTARTS) throw error;
        restarts++;
        const busy = error.code === 'scroll_exists' || /scroll already exists/i.test(error.message);
        await sleep(busy ? scrollBusyWaitMs : Math.min(1_000 * restarts, scrollBusyWaitMs), signal);
      }
    }
  }

  async function listTickets() {
    const all = [];
    const seen = new Set();
    let startingAfter = null;
    let page = 0;
    while (page < maxPages) {
      checkAborted();
      const body = {
        query: { field: 'created_at', operator: '>', value: 0 },
        pagination: { per_page: 50, ...(startingAfter && { starting_after: startingAfter }) },
      };
      const res = await request('/tickets/search', { method: 'POST', body });
      const items = Array.isArray(res?.tickets) ? res.tickets : Array.isArray(res?.data) ? res.data : [];
      all.push(...items);
      page++;
      const nextCursor = res?.pages?.next?.starting_after;
      if (!nextCursor || seen.has(nextCursor)) break;
      seen.add(nextCursor);
      startingAfter = String(nextCursor);
    }
    return all;
  }

  async function exportContentData({ lookbackDays = 365, pollIntervalMs = 2_000, maxPolls = 45 } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    const createdAtAfter = nowSec - Math.min(Math.max(1, lookbackDays), 1825) * 86_400;
    const job = await request('/export/content/data', {
      method: 'POST',
      body: { created_at_after: createdAtAfter, created_at_before: nowSec },
    });
    const jobId = job?.job_identifier || job?.job_identfier;
    if (!jobId) return { status: 'no_data', files: [] };

    let status = String(job.status || 'pending').toLowerCase();
    for (let attempt = 0; attempt < maxPolls && !['complete', 'completed', 'no_data', 'failed', 'canceled'].includes(status); attempt++) {
      await sleep(pollIntervalMs, signal);
      const poll = await request(`/export/content/data/${encodeURIComponent(jobId)}`);
      status = String(poll?.status || 'pending').toLowerCase();
    }
    if (status === 'no_data') return { status: 'no_data', files: [] };
    if (!['complete', 'completed'].includes(status)) {
      return { status, files: [] };
    }
    const download = await request(`/download/content/data/${encodeURIComponent(jobId)}`, {
      accept: 'application/octet-stream',
      maxBytes: MAX_EXPORT_BYTES,
      rawBuffer: true,
    });
    return { status: 'complete', files: extractExportCsvFiles(download.buffer) };
  }

  async function downloadIntercomAsset(rawUrl, maxBytes = 3 * 1024 * 1024, { retryable = false } = {}) {
    let target = isAllowedIntercomAssetUrl(rawUrl, loopbackOrigin);
    if (!target) return null;
    for (let hop = 0; hop < 2; hop++) {
      const headers = {
        'User-Agent': 'PlentyChat-Intercom-Importer/1.0',
        ...(target.origin === parsedBase.origin && { Authorization: 'Bearer ' + bearer }),
      };
      const res = await sendHttpRequest(target, { method: 'GET', headers, maxBytes, restrictOfficialOnly: false, agent: assetAgents[target.protocol] });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
        const nextUrl = URL.parse(res.headers.location, target)?.href;
        target = nextUrl ? isAllowedIntercomAssetUrl(nextUrl, loopbackOrigin) : null;
        if (!target) return null;
        continue;
      }
      if (retryable && (res.status === 408 || res.status === 429 || res.status >= 500)) {
        fail(502, 'Intercom image download is temporarily unavailable.');
      }
      if (retryable && [401, 403, 404].includes(res.status)) {
        fail(502, 'Intercom image link may have expired.', { refreshAttachment: true });
      }
      if (res.status < 200 || res.status >= 300 || !res.buffer.length) return null;
      return {
        buffer: res.buffer,
        contentType: String(res.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase(),
      };
    }
    return null;
  }

  async function downloadIntercomAvatar(rawUrl, maxBytes = 2 * 1024 * 1024) {
    let target = isAllowedIntercomAvatarUrl(rawUrl, loopbackOrigin);
    if (!target) return null;
    for (let hop = 0; hop < 3; hop++) {
      const headers = {
        'User-Agent': 'PlentyChat-Intercom-Importer/1.0',
        Accept: 'image/png,image/jpeg,image/webp,image/gif,image/*;q=0.8',
        ...(target.origin === parsedBase.origin && { Authorization: 'Bearer ' + bearer }),
      };
      const res = await sendHttpRequest(target, { method: 'GET', headers, maxBytes, restrictOfficialOnly: false, agent: assetAgents[target.protocol] });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
        const nextUrl = URL.parse(res.headers.location, target)?.href;
        target = nextUrl ? isAllowedIntercomAvatarUrl(nextUrl, loopbackOrigin) : null;
        if (!target) return null;
        continue;
      }
      if (res.status < 200 || res.status >= 300 || !res.buffer.length) return null;
      return {
        buffer: res.buffer,
        contentType: String(res.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase(),
      };
    }
    return null;
  }

  // Intercom's REST API has no styling fields, but each public Help Center page embeds its theme.
  async function fetchHelpCenterPage(rawUrl) {
    let target = publicHelpCenterPageUrl(rawUrl, loopbackOrigin);
    for (let hop = 0; target && hop < 4; hop++) {
      const res = await sendHttpRequest(target, {
        method: 'GET',
        headers: { 'User-Agent': 'PlentyChat-Intercom-Importer/1.0', Accept: 'text/html' },
        maxBytes: MAX_HELP_PAGE_BYTES,
        restrictOfficialOnly: false,
        agent: assetAgents[target.protocol],
      });
      if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
        const nextUrl = URL.parse(res.headers.location, target)?.href;
        target = nextUrl ? publicHelpCenterPageUrl(nextUrl, loopbackOrigin) : null;
        continue;
      }
      const type = String(res.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
      if (res.status < 200 || res.status >= 300 || type !== 'text/html') return null;
      return res.buffer.toString('utf8');
    }
    return null;
  }

  return {
    baseUrl,
    close() {
      apiAgent.destroy();
      for (const agent of Object.values(assetAgents)) agent.destroy();
    },
    request,
    paginate,
    testConnection,
    probeWorkspace,
    listAdmins: async () => {
      const res = await request('/admins');
      return Array.isArray(res?.admins) ? res.admins : Array.isArray(res?.data) ? res.data : [];
    },
    getAdmin: id => request(`/admins/${encodeURIComponent(id)}`),
    listTeams: async () => {
      const res = await request('/teams');
      return Array.isArray(res?.teams) ? res.teams : Array.isArray(res?.data) ? res.data : [];
    },
    listTags: async () => {
      const res = await request('/tags');
      return Array.isArray(res?.data) ? res.data : Array.isArray(res?.tags) ? res.tags : [];
    },
    listDataAttributes: async model => {
      const res = await request('/data_attributes?model=' + encodeURIComponent(model));
      return Array.isArray(res?.data) ? res.data : [];
    },
    scrollCompanies,
    listContacts: ({ startCursor = null } = {}) => paginate('/contacts', { itemKey: 'data', perPage: 150, startCursor }),
    getContact: id => request(`/contacts/${encodeURIComponent(id)}`),
    listContactNotes: (contactId, options) => collectAll(`/contacts/${encodeURIComponent(contactId)}/notes`, { itemKey: 'data', ...options }),
    listContactEvents,
    listSegments: async () => {
      const res = await request('/segments');
      return Array.isArray(res?.segments) ? res.segments : Array.isArray(res?.data) ? res.data : [];
    },
    listSegmentContacts,
    listConversations: ({ startCursor = null } = {}) => {
      let pageSize = 150;
      if (startCursor) {
        try {
          const parsed = JSON.parse(startCursor);
          if (parsed?.page && !parsed.per_page) pageSize = 50;
        } catch { /* Older cursors only store the starting-after marker. */ }
      }
      return paginate('/conversations', { itemKey: 'conversations', perPage: pageSize, startCursor });
    },
    conversationCount: () => request('/conversations?per_page=1').then(row => row?.total_count ?? null),
    searchConversationRange: (from, to) => searchDateRange('/conversations/search', 'conversations', 'created_at', from, to),
    searchUpdatedConversations: (from, to) => searchDateRange('/conversations/search', 'conversations', 'updated_at', from, to),
    searchEmailConversations,
    searchUpdatedContacts: (from, to) => searchDateRange('/contacts/search', 'data', 'updated_at', from, to),
    getConversation: id => request(`/conversations/${encodeURIComponent(id)}?display_as=plaintext`),
    listHelpCenters: () => collectAll('/help_center/help_centers', { itemKey: 'data', perPage: 50 }),
    listCollections: () => collectAll('/help_center/collections', { itemKey: 'data', perPage: 50 }),
    listArticles: () => collectAll('/articles', { itemKey: 'data', perPage: 50 }),
    listInternalArticles: () => collectAll('/internal_articles', { itemKey: 'data', perPage: 50 }),
    listMacros: () => collectAll('/macros', { itemKey: 'data', perPage: 50 }),
    listTicketTypes: async () => {
      const res = await request('/ticket_types');
      return Array.isArray(res?.data) ? res.data : Array.isArray(res?.ticket_types) ? res.ticket_types : [];
    },
    listTickets,
    exportContentData,
    downloadIntercomAsset,
    downloadIntercomAvatar,
    fetchHelpCenterPage,
  };
}
