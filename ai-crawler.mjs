import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { parseDocument, DomUtils } from 'htmlparser2';
import { extractHtmlPage, sha256 } from './ai-ingest.mjs';

const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) blocked.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blocked.addSubnet(address, bits, 'ipv6');
}
const ipv6Global = new BlockList();
ipv6Global.addSubnet('2000::', 3, 'ipv6');

const SKIP_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|mjs|map|woff2?|ttf|eot|pdf|zip|tar|gz|mp4|mp3|webm|wav|avi|mov)$/i;
const TRACKING_PARAMS = new Set(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'gclid', 'fbclid']);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function boundedInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(num)));
}

export function isPublicIp({ address, family }) {
  return family === 4
    ? !blocked.check(address, 'ipv4')
    : family === 6 && ipv6Global.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export function parseAllowedHosts(source) {
  const hosts = new Set(String(source || '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean));
  return hosts.size ? hosts : null;
}

export function validateCrawlUrl(rawUrl, { demo = false, allowedHosts = null } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 1000) {
    fail(400, 'Enter a valid website or sitemap URL.');
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    fail(400, 'Enter a valid website or sitemap URL.');
  }
  if (url.username || url.password) {
    fail(400, 'Website URLs cannot contain credentials.');
  }
  const bareHost = url.hostname.replace(/^\[|\]$/g, '');
  const loopbackDemo = demo && url.protocol === 'http:' && bareHost === '127.0.0.1' && Boolean(url.port);
  if (!loopbackDemo) {
    if (url.protocol !== 'https:' || url.port || url.hostname.startsWith('[') || isIP(bareHost) !== 0) {
      fail(400, 'Use a public HTTPS website URL.');
    }
    if (allowedHosts && !allowedHosts.has(bareHost.toLowerCase())) {
      fail(403, 'This hostname is not in the workspace crawl allowlist.');
    }
  }
  url.hash = '';
  return url;
}

function normalizeUrl(url) {
  const copy = new URL(url.href);
  copy.hash = '';
  for (const param of [...copy.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(param.toLowerCase())) copy.searchParams.delete(param);
  }
  if (copy.pathname.length > 1 && copy.pathname.endsWith('/')) {
    copy.pathname = copy.pathname.slice(0, -1);
  }
  return copy.href;
}

function requestOnce(url, { demo, maxBytes, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const bareHost = url.hostname.replace(/^\[|\]$/g, '');
    const loopbackDemo = demo && url.protocol === 'http:' && bareHost === '127.0.0.1' && Boolean(url.port);
    if (!loopbackDemo && (url.hostname.startsWith('[') || isIP(bareHost) !== 0)) {
      reject(Object.assign(new Error('Use a public HTTPS website URL.'), { status: 400 }));
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Crawl request timed out.')), timeoutMs);
    const onParentAbort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', onParentAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    };

    const requester = url.protocol === 'https:' ? https : http;
    const options = {
      method: 'GET',
      headers: {
        'User-Agent': 'PlentyChatAI/1.0 (+https://plentychat.co)',
        Accept: 'text/html,application/xhtml+xml,application/xml,text/xml,text/plain;q=0.9,*/*;q=0.1',
      },
      signal: controller.signal,
      agent: false,
      autoSelectFamily: false,
    };

    if (!loopbackDemo) {
      options.lookup = (hostname, requestOptions, callback) => {
        lookup(hostname, { all: true, verbatim: true }).then(addresses => {
          if (!addresses.length || addresses.some(item => !isPublicIp(item))) {
            callback(Object.assign(new Error('URL resolves to a restricted or non-public IP address.'), { status: 403 }));
            return;
          }
          const selected = addresses[0];
          if (requestOptions.all) callback(null, [selected]);
          else callback(null, selected.address, selected.family);
        }, callback);
      };
    }

    const req = requester.request(url, options, async res => {
      try {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          cleanup();
          resolve({ redirect: res.headers.location, status: res.statusCode });
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.destroy();
          cleanup();
          reject(Object.assign(new Error(`HTTP ${res.statusCode} fetching ${url.href}`), { status: 502 }));
          return;
        }
        const contentType = (res.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
        if (contentType && !/^(?:text\/|application\/(?:xhtml\+xml|xml|rss\+xml|atom\+xml))/.test(contentType)) {
          res.destroy();
          cleanup();
          reject(Object.assign(new Error(`Skipped unsupported content type (${contentType}).`), { status: 400 }));
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of res) {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            cleanup();
            reject(Object.assign(new Error('Page exceeded maximum size limit.'), { status: 400 }));
            return;
          }
          chunks.push(chunk);
        }
        cleanup();
        resolve({ status: res.statusCode, contentType, text: Buffer.concat(chunks).toString('utf8') });
      } catch (err) {
        cleanup();
        reject(err);
      }
    });

    req.once('error', err => {
      cleanup();
      reject(err);
    });
    req.end();
  });
}

export async function fetchSafeText(rawUrl, {
  demo = false,
  allowedHosts = null,
  allowedOrigin = null,
  maxBytes = 1_500_000,
  timeoutMs = 10_000,
  maxRedirects = 5,
  signal,
} = {}) {
  let currentUrl = validateCrawlUrl(rawUrl, { demo, allowedHosts });
  if (allowedOrigin && currentUrl.origin !== allowedOrigin) {
    fail(403, 'URL crossed outside the allowed website origin.');
  }
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const result = await requestOnce(currentUrl, { demo, maxBytes, timeoutMs, signal });
    if (!result.redirect) {
      return { finalUrl: normalizeUrl(currentUrl), contentType: result.contentType, text: result.text };
    }
    const nextHref = new URL(result.redirect, currentUrl).href;
    currentUrl = validateCrawlUrl(nextHref, { demo, allowedHosts });
    if (allowedOrigin && currentUrl.origin !== allowedOrigin) {
      fail(403, 'Redirect crossed outside the allowed website origin.');
    }
  }
  fail(502, 'Too many redirects while crawling URL.');
}

export function extractSameOriginLinks(html, baseUrl) {
  const base = new URL(baseUrl);
  const doc = parseDocument(String(html || ''));
  const links = new Set();
  for (const anchor of DomUtils.findAll(node => node.type === 'tag' && node.name === 'a' && node.attribs?.href, doc.children)) {
    const href = anchor.attribs.href.trim();
    if (!href || href.startsWith('#') || /^(?:mailto|tel|javascript|data):/i.test(href)) continue;
    let resolved;
    try {
      resolved = new URL(href, base);
    } catch {
      continue;
    }
    if (resolved.origin !== base.origin) continue;
    if (SKIP_EXTENSIONS.test(resolved.pathname)) continue;
    links.add(normalizeUrl(resolved));
  }
  return [...links];
}

export function parseSitemapXml(xml, baseUrl) {
  const doc = parseDocument(String(xml || ''), { xmlMode: true });
  const base = new URL(baseUrl);
  const urls = [];
  const childSitemaps = [];

  for (const el of DomUtils.findAll(node => node.type === 'tag' && node.name === 'sitemap', doc.children)) {
    const loc = DomUtils.findOne(n => n.type === 'tag' && n.name === 'loc', el.children, true);
    const href = loc ? DomUtils.textContent(loc).trim() : '';
    if (href) {
      try {
        const u = new URL(href, base);
        if (u.origin === base.origin) childSitemaps.push(u.href);
      } catch { /* ignore invalid sitemap URL */ }
    }
  }

  for (const el of DomUtils.findAll(node => node.type === 'tag' && node.name === 'url', doc.children)) {
    const loc = DomUtils.findOne(n => n.type === 'tag' && n.name === 'loc', el.children, true);
    const href = loc ? DomUtils.textContent(loc).trim() : '';
    if (href) {
      try {
        const u = new URL(href, base);
        if (u.origin === base.origin && !SKIP_EXTENSIONS.test(u.pathname)) {
          urls.push(normalizeUrl(u));
        }
      } catch { /* ignore invalid URL */ }
    }
  }

  return { urls: [...new Set(urls)], childSitemaps: [...new Set(childSitemaps)] };
}

function matchWildcardPrefix(text, rawPattern) {
  const pattern = String(rawPattern || '').trim().replace(/\*+/g, '*');
  if (!pattern) return false;
  let ti = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < text.length && pi < pattern.length) {
    if (pi < pattern.length && pattern[pi] === '*') {
      starIdx = pi++;
      matchIdx = ti;
    } else if (pi < pattern.length && pattern[pi] === text[ti]) {
      pi++;
      ti++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      ti = ++matchIdx;
    } else {
      break;
    }
  }

  while (pi < pattern.length && pattern[pi] === '*') pi++;
  // Original behavior anchored at start (`^pattern`), so matching the entire pattern is sufficient.
  return pi === pattern.length;
}

export function matchesPatterns(pathname, includePatterns = [], excludePatterns = []) {
  if (includePatterns.length && !includePatterns.some(p => matchWildcardPrefix(pathname, p))) return false;
  if (excludePatterns.length && excludePatterns.some(p => matchWildcardPrefix(pathname, p))) return false;
  return true;
}

export async function crawlSite({
  seedUrl,
  mode = 'website',
  maxPages = 25,
  maxDepth = 2,
  includePatterns = [],
  excludePatterns = [],
  demo = false,
  allowedHosts = null,
  signal,
}) {
  const safeMaxPages = boundedInt(maxPages, 25, 1, 100);
  const safeMaxDepth = boundedInt(maxDepth, 2, 0, 4);
  const validatedSeed = validateCrawlUrl(seedUrl, { demo, allowedHosts });
  const seedNormalized = normalizeUrl(validatedSeed);

  const pages = [];
  const errors = [];
  const visited = new Set();
  const seenFinalUrls = new Set();

  if (mode === 'sitemap') {
    const rootSitemap = await fetchSafeText(seedNormalized, { demo, allowedHosts, signal });
    const seedOrigin = new URL(rootSitemap.finalUrl).origin;
    const parsed = parseSitemapXml(rootSitemap.text, rootSitemap.finalUrl);
    const candidateUrls = new Set(parsed.urls);
    for (const childUrl of parsed.childSitemaps.slice(0, 5)) {
      if (candidateUrls.size >= safeMaxPages * 2) break;
      try {
        const child = await fetchSafeText(childUrl, { demo, allowedHosts, allowedOrigin: seedOrigin, signal });
        for (const u of parseSitemapXml(child.text, child.finalUrl).urls) candidateUrls.add(u);
      } catch (err) {
        errors.push({ url: childUrl, error: err.message });
      }
    }

    const filtered = [...candidateUrls].filter(href => {
      const path = new URL(href).pathname;
      return matchesPatterns(path, includePatterns, excludePatterns);
    });

    for (const href of filtered.slice(0, safeMaxPages)) {
      if (signal?.aborted) break;
      visited.add(href);
      try {
        const fetched = await fetchSafeText(href, { demo, allowedHosts, allowedOrigin: seedOrigin, signal });
        if (seenFinalUrls.has(fetched.finalUrl)) continue;
        seenFinalUrls.add(fetched.finalUrl);
        const extracted = extractHtmlPage(fetched.text, fetched.finalUrl);
        if (!extracted.text) continue;
        const title = extracted.title || new URL(fetched.finalUrl).pathname || fetched.finalUrl;
        pages.push({
          url: fetched.finalUrl,
          title,
          description: extracted.description,
          text: extracted.text,
          contentHash: sha256(title + '\n' + extracted.text),
        });
      } catch (err) {
        errors.push({ url: href, error: err.message });
      }
    }
    return { pages, errors, discoveredCount: filtered.length };
  }

  let seedOrigin = null;
  const queue = [{ url: seedNormalized, depth: 0 }];
  const queued = new Set([seedNormalized]);

  while (queue.length && pages.length < safeMaxPages) {
    if (signal?.aborted) break;
    const { url, depth } = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);

    try {
      const fetched = await fetchSafeText(url, {
        demo,
        allowedHosts,
        allowedOrigin: seedOrigin,
        signal,
      });
      if (!seedOrigin) seedOrigin = new URL(fetched.finalUrl).origin;
      visited.add(fetched.finalUrl);

      if (!seenFinalUrls.has(fetched.finalUrl)) {
        seenFinalUrls.add(fetched.finalUrl);
        const path = new URL(fetched.finalUrl).pathname;
        if (depth === 0 || matchesPatterns(path, includePatterns, excludePatterns)) {
          const extracted = extractHtmlPage(fetched.text, fetched.finalUrl);
          if (extracted.text) {
            const title = extracted.title || path || fetched.finalUrl;
            pages.push({
              url: fetched.finalUrl,
              title,
              description: extracted.description,
              text: extracted.text,
              contentHash: sha256(title + '\n' + extracted.text),
            });
          }
        }
      }

      if (depth < safeMaxDepth && pages.length < safeMaxPages) {
        for (const link of extractSameOriginLinks(fetched.text, fetched.finalUrl)) {
          if (visited.has(link) || queued.has(link)) continue;
          const linkPath = new URL(link).pathname;
          if (!matchesPatterns(linkPath, includePatterns, excludePatterns)) continue;
          queued.add(link);
          queue.push({ url: link, depth: depth + 1 });
        }
      }
    } catch (err) {
      errors.push({ url, error: err.message });
    }
  }

  return { pages, errors, discoveredCount: queued.size };
}
