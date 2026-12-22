// Help Center links in AI Agent prompts and replies.
//
// Articles are saved with a bare /help/… path. Shown that path, models filled in a domain from the
// conversation (app.example.com/help/…), which doesn't exist. So the model sees full addresses,
// and every reply gets its Help Center links pointed back at the real Help Center.

// The Messenger opens exactly this path in its own article panel (public/message-links.js).
const MESSENGER_ARTICLE = /^\/help\/[a-z0-9-]+\/[a-z0-9-]+\/article\/\d+\?lang=[a-z0-9-]+$/;
const LINK = /(\]\()?(https?:\/\/[^\s<>"'()[\]]+|\/help\/[^\s<>"'()[\]]+)/gi;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;

function helpOrigin(origin) {
  const parsed = origin ? URL.parse(origin) : null;
  return parsed && ['http:', 'https:'].includes(parsed.protocol) ? parsed.origin : null;
}

// A /help/… path as the full address the model should copy. Anything else is unchanged.
export function fullHelpUrl(url, origin) {
  const base = helpOrigin(origin);
  return base && typeof url === 'string' && url.startsWith('/help/') ? base + url : url;
}

// The same for each [label](/help/…) link inside saved article text.
export function fullHelpLinks(text, origin) {
  const base = helpOrigin(origin);
  return base && typeof text === 'string' ? text.replace(/\]\(\/help\//g, '](' + base + '/help/') : text;
}

// Points links to this workspace's Help Center at the real Help Center, whatever domain the model
// gave them. In the Messenger an article link becomes the path it opens in its article panel.
// Text is changed only inside links, and a link never spans whitespace, so this also works on
// pieces of a reply split at whitespace.
export function fixHelpLinks(text, { workspaceSlug, origin = null, messenger = false } = {}) {
  const slug = String(workspaceSlug || '').toLowerCase();
  if (!slug || typeof text !== 'string' || !text.includes('/help/')) return text;
  const base = helpOrigin(origin);
  const prefix = '/help/' + slug + '/';
  return text.replace(LINK, (match, markdownTarget, raw) => {
    let link = raw;
    let trailing = '';
    if (!markdownTarget) {
      // A path in plain text isn't a link; a bare address can end a sentence.
      if (raw.startsWith('/')) return match;
      trailing = TRAILING_PUNCTUATION.exec(raw)?.[0] || '';
      link = raw.slice(0, raw.length - trailing.length);
    }
    const parsed = URL.parse(link, 'http://relative.invalid');
    if (!parsed || !parsed.pathname.toLowerCase().startsWith(prefix)) return match;
    const path = parsed.pathname + parsed.search + parsed.hash;
    let fixed;
    if (markdownTarget && messenger && MESSENGER_ARTICLE.test(path)) fixed = path;
    else if (base) fixed = base + path;
    else return match;
    return (markdownTarget || '') + fixed + trailing;
  });
}

// fixHelpLinks over a streamed reply: holds back only the last word, which may be a link still
// arriving, and fixes the rest.
export function helpLinkStream(options) {
  let pending = '';
  return {
    push(text) {
      pending += text;
      const cut = Math.max(pending.lastIndexOf(' '), pending.lastIndexOf('\n'), pending.lastIndexOf('\t'));
      if (cut < 0) return '';
      const ready = pending.slice(0, cut + 1);
      pending = pending.slice(cut + 1);
      return fixHelpLinks(ready, options);
    },
    flush() {
      const rest = pending;
      pending = '';
      return fixHelpLinks(rest, options);
    },
  };
}
