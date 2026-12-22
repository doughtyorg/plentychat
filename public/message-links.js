import { webLink } from './article-content.js';

function smartLink(path) {
  const checklist = /^\/chat\?engagement=([\w-]{22})(?:&workspace=([a-z0-9-]+))?$/.exec(path);
  if (checklist) return { checklist: checklist[1] };
  const article = /^\/help\/[a-z0-9-]+\/([a-z0-9-]+)\/article\/(\d+)\?lang=([a-z0-9-]+)$/.exec(path);
  const id = article && Number(article[2]);
  if (article && Number.isSafeInteger(id) && id > 0) return { article: { id, center: article[1], locale: article[3] } };
  const tour = webLink(path) && /^#bc-guide=([\w-]{22})$/.exec(URL.parse(path)?.hash || '');
  if (tour) return { tour: tour[1] };
  return null;
}

// A label that names a site must name the link's own site, so "[paypal.com](https://other.example)"
// can't pass for something it isn't. Plain-word labels ("View the order") are fine.
function honestLabel(label, href) {
  const named = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i.exec(label)?.[0].toLowerCase();
  if (!named) return true;
  const host = URL.parse(href)?.hostname.toLowerCase() || '';
  return host === named || host.endsWith('.' + named);
}

// labelledWebLinks: also show [label](https://…) as a link named by its label. Only for text the
// workspace wrote (team and AI replies in the Messenger); elsewhere the address stays visible.
export function messageParts(text, { labelledWebLinks = false } = {}) {
  const fragments = [];
  let cursor = 0;
  for (const match of text.matchAll(/\[([^\[\]\r\n]{1,180})\]\([ \t]*(\/[^\s<>"')]+|https?:\/\/[^\s<>"'()]+)[ \t]*\)|\bhttps?:\/\/[^\s<>"']+/gi)) {
    const [, label, path] = match;
    const link = path && smartLink(path);
    let raw = path ? match[0] : match[0].replace(/[.,;!?)}\]]+$/, '');
    let href = path ? link && path : webLink(raw);
    let start = match.index;
    let name = label || raw;
    if (path && !link && /^https?:/i.test(path)) {
      const web = webLink(path);
      if (labelledWebLinks && web && honestLabel(label, web)) href = web;
      else if (web) {
        // Leave the brackets as text but still link the address inside them, as before.
        start = match.index + match[0].lastIndexOf(path);
        raw = path;
        name = path;
        href = web;
      }
    }
    if (!href) continue;
    if (cursor < start) fragments.push({ text: text.slice(cursor, start) });
    fragments.push({ text: name, href, ...link });
    cursor = start + raw.length;
  }
  if (cursor < text.length) fragments.push({ text: text.slice(cursor) });
  return fragments;
}
