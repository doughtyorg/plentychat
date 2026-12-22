import { createHash, timingSafeEqual } from 'node:crypto';
import { helpColorPath } from './help-theme.mjs';
import { helpLocalePattern, helpPath, webLink } from './public/article-content.js';

export const hostnamePattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const keyPattern = /^[A-Za-z0-9_-]{43,128}$/;
const addressPattern = /^(?:(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)|(?:\[[A-Fa-f0-9:]+\]))(?::[1-9]\d{0,4})?$/;
const contentPath = /^\/(article|collection)\/([1-9]\d{0,14})$/;
const mediaPath = /^\/media\/([\w-]{43})$/;
const authorAvatarPath = /^\/author-avatar\/([1-9]\d{0,14})(?:-[gw][1-9]\d{0,14})?$/;
const hash = value => createHash('sha256').update(value).digest();
export const helpDomainAssets = new Set(['/shared.css', '/help.css', '/article.css', '/icons.png', '/plentychat-mark.png', '/favicon.ico']);

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Serves Help Centers on customers' own hostnames. Those requests must come through the operator's proxy, which
// proves itself with SUPPORT_HELP_PROXY_KEY: a reverse proxy on this machine (loopback backend), or the PlentyChat
// Cloudflare Worker (edge), whose container is reachable only through the Worker.
// `managed` looks up hostnames that workspace owners connected themselves.
export function configureHelpDomains(source, key, { appOrigin, aliasOrigins = [], localBackend, demo, isLoopback, edge = false, managed = null }) {
  const rows = JSON.parse(source || '[]');
  if (!Array.isArray(rows) || rows.length > 100)
    throw new Error('SUPPORT_HELP_DOMAINS must list up to 100 approved Help Center hostnames.');
  const hosts = new Map();
  const centers = new Map();
  // The installation's own hosts (its address, earlier addresses and API address) are never a mapped Help Center.
  const primary = appOrigin ? new Set([appOrigin, ...aliasOrigins].map(value => new URL(value).host.toLowerCase())) : null;
  const proxied = rows.length > 0 || Boolean(managed);
  if (proxied && ((!localBackend && !edge) || (!demo && !appOrigin?.startsWith('https:')) || !keyPattern.test(key || '')))
    throw new Error('Custom Help Center hostnames require a loopback backend (or the PlentyChat Cloudflare Worker), HTTPS SUPPORT_ORIGIN, and a private SUPPORT_HELP_PROXY_KEY.');
  for (const entry of rows) {
    const { hostname, workspace, center } = entry ?? {};
    if (typeof hostname !== 'string' || !hostnamePattern.test(hostname) || hostname === new URL(appOrigin || 'http://localhost').hostname ||
      typeof workspace !== 'string' || !slugPattern.test(workspace) || typeof center !== 'string' || !slugPattern.test(center))
      throw new Error('Configure each Help Center domain with a lowercase hostname, workspace slug, and center slug.');
    const target = workspace + '/' + center;
    if (hosts.has(hostname) || centers.has(target))
      throw new Error('Each custom hostname and Help Center may be mapped only once.');
    hosts.set(hostname, { hostname, workspace, center });
    centers.set(target, hostname);
  }
  const keyHash = proxied ? hash(key) : null;
  return {
    approved: (workspace, center) => centers.get(workspace + '/' + center) || '',
    configured: hostname => hosts.has(hostname),
    async route(req) {
      if (!proxied) return null;
      if (!req.url?.startsWith('/') || req.url.startsWith('//') || /[\\\s]/.test(req.url))
        fail(400, 'Use a path on this hostname.');
      const values = req.headersDistinct.host;
      const authority = values?.length === 1 ? values[0] : '';
      if (!addressPattern.test(authority) || !URL.parse('http://' + authority))
        fail(421, 'This hostname is not served here.');
      const name = authority.toLowerCase();
      let binding = hosts.get(name);
      if (!binding) {
        if (primary ? primary.has(name) : demo && isLoopback(URL.parse('http://' + authority).hostname)) return null;
        binding = await managed?.(name);
        if (!binding) fail(421, 'This hostname is not served here.');
      }
      const proxy = req.headersDistinct['x-bettercom-help-proxy'];
      if ((!edge && !isLoopback(req.socket.remoteAddress)) || proxy?.length !== 1 || !keyPattern.test(proxy[0]) ||
        !timingSafeEqual(keyHash, hash(proxy[0])))
        fail(421, 'This hostname is not available on this connection.');
      return binding;
    },
  };
}

export function helpDomainPage(path) {
  if (path === '/') return {};
  const match = contentPath.exec(path);
  return match ? { [match[1] === 'article' ? 'id' : 'collection']: Number(match[2]) } : null;
}

export function helpDomainRequest(input) {
  if (typeof input !== 'string' || /[\\#\s]/.test(input)) fail(404, 'Help Center page not found.');
  const separator = input.indexOf('?');
  const path = separator === -1 ? input : input.slice(0, separator);
  const params = new URLSearchParams(separator === -1 ? '' : input.slice(separator));
  const media = mediaPath.exec(path);
  const authorAvatar = authorAvatarPath.exec(path);
  const color = helpColorPath.exec(path)?.[1];
  if (helpDomainAssets.has(path) || path === '/logo' || media || authorAvatar || color) {
    if (separator !== -1) fail(404, 'Help Center page not found.');
    return color ? { path, color } : { path, media: media?.[1], ...(authorAvatar && { authorAvatar: Number(authorAvatar[1]) }) };
  }
  const section = helpDomainPage(path);
  if (!section || [...params.keys()].some(key => !['lang', 'q'].includes(key) || params.getAll(key).length !== 1) ||
    (params.has('lang') && !helpLocalePattern.test(params.get('lang'))) ||
    (params.has('q') && (section.id || params.get('q').length > 150 || /[\x00-\x1f\x7f]/.test(params.get('q')))))
    fail(404, 'Help Center page not found.');
  return { path, ...section, language: params.get('lang'), query: params.get('q') || '' };
}

// `visiblePage` and `visibleImage` may answer with a promise. The page is rendered synchronously, so an answer still
// pending counts as hidden: render once, `await links.settle()`, then render again with every answer known.
/**
 * @param {{ visiblePage: (...args: any[]) => any, visibleImage: (...args: any[]) => any, appOrigin?: string | null, aliasOrigins?: string[] }} options2
 */
export function helpDomainLinks(workspace, center, { visiblePage, visibleImage, appOrigin = null, aliasOrigins = [] }) {
  const ownOrigins = appOrigin ? new Set([appOrigin, ...aliasOrigins]) : new Set();
  const base = helpPath(workspace, center);
  const answers = new Map();
  const lookup = (key, ask) => {
    if (!answers.has(key)) answers.set(key, ask());
    const answer = answers.get(key);
    return answer instanceof Promise ? false : answer;
  };
  const pageVisible = page => lookup('page:' + JSON.stringify([page.id ?? null, page.collection ?? null, page.language ?? null]),
    () => visiblePage(page));
  const imageVisible = key => lookup('image:' + key, () => visibleImage(key));
  // Links to this Help Center become this hostname's own paths, but only for pages it serves. Links written as the
  // full PlentyChat address (as imported Intercom articles link each other), or its earlier one, count as links to this
  // Help Center.
  // Any other web address stays as written, as it does on the PlentyChat address.
  function href(value) {
    if (typeof value !== 'string') return null;
    if (/^#section-[1-9]\d{0,4}$/.test(value)) return value;
    if (value.startsWith('/')) return centerPath(value);
    const address = webLink(value);
    if (!address) return null;
    const url = new URL(address);
    if (ownOrigins.has(url.origin) && (url.pathname === base || url.pathname.startsWith(base + '/')))
      return centerPath(url.pathname + url.search + url.hash);
    return address;
  }
  function centerPath(value) {
    if (!value.startsWith(base)) return null;
    const match = /^(\/[^?#]*)?(?:\?lang=([a-z0-9-]+))?(#section-[1-9]\d{0,4})?$/.exec(value.slice(base.length));
    if (!match) return null;
    const [, raw = '/', locale, fragment = ''] = match;
    const page = helpDomainPage(raw);
    if (!page || (locale && !helpLocalePattern.test(locale))) return null;
    if ((page.id || page.collection) && !pageVisible({ ...page, language: locale })) return null;
    return raw + (locale ? '?lang=' + locale : '') + fragment;
  }
  function media(value) {
    const key = typeof value === 'string' && /^\/help\/media\/([\w-]{43})$/.exec(value)?.[1];
    return key && imageVisible(key) ? '/media/' + key : null;
  }
  return {
    href, media,
    // Waits for the answers the last render asked for. True when there were any (render again to use them).
    async settle() {
      let pending = false;
      for (const [key, answer] of answers) if (answer instanceof Promise) {
        pending = true;
        answers.set(key, await answer);
      }
      return pending;
    },
    page(params) {
      const path = helpPath(workspace, center, params).slice(base.length);
      return path.startsWith('/') ? path : '/' + path;
    },
  };
}
