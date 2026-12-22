import { escapeHTML, webLink } from './article-content.js';

const youtube = 'https://www.youtube-nocookie.com';
const vimeo = 'https://player.vimeo.com';
const loom = 'https://www.loom.com';
const wistia = 'https://fast.wistia.net';
const supademo = 'https://app.supademo.com';

export const articleEmbedOrigins = [youtube, vimeo, loom, wistia, supademo];
export const articleEmbedProviders = 'YouTube, Vimeo, Loom, Wistia, or Supademo';

function videoStart(value) {
  if (/^\d{1,6}$/.test(value)) return Number(value);
  const duration = /^(?:(\d{1,3})h)?(?:(\d{1,3})m)?(?:(\d{1,3})s)?$/.exec(value || '');
  return duration ? (Number(duration[1]) || 0) * 3600 + (Number(duration[2]) || 0) * 60 + (Number(duration[3]) || 0) : 0;
}

export function resolveArticleEmbed(raw) {
  const url = typeof raw === 'string' && URL.parse(raw);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const { hostname, pathname, searchParams } = url;
  const path = pathname.replace(/\/$/, '');
  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'www.youtube-nocookie.com', 'youtube-nocookie.com'].includes(hostname)) {
    const id = hostname === 'youtu.be' ? path.slice(1) : path === '/watch' ? searchParams.get('v') :
      /^\/(?:shorts|embed|live)\/([\w-]+)$/.exec(path)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    const start = videoStart(searchParams.get('start') || searchParams.get('t'));
    return { provider: 'YouTube', kind: 'video', player: youtube + '/embed/' + id + (start ? '?start=' + start : ''),
      page: 'https://www.youtube.com/watch?v=' + id + (start ? '&t=' + start + 's' : '') };
  }
  if (['vimeo.com', 'www.vimeo.com', 'player.vimeo.com'].includes(hostname)) {
    const match = hostname === 'player.vimeo.com' ? /^\/video\/(\d+)$/.exec(path) : /^\/(\d+)(?:\/([a-f0-9]+))?$/i.exec(path);
    if (!match) return null;
    const [, id, pathHash] = match;
    const hash = pathHash || searchParams.get('h');
    if (hash && !/^[a-f0-9]{1,40}$/i.test(hash)) return null;
    return { provider: 'Vimeo', kind: 'video', player: vimeo + '/video/' + id + (hash ? '?h=' + hash : ''),
      page: 'https://vimeo.com/' + id + (hash ? '/' + hash : '') };
  }
  if (['www.loom.com', 'loom.com'].includes(hostname)) {
    const id = /^\/(?:share|embed)\/([a-f0-9]{32})$/i.exec(path)?.[1];
    if (!id) return null;
    const start = videoStart(searchParams.get('t'));
    const query = start ? '?t=' + start + 's' : '';
    return { provider: 'Loom', kind: 'video', player: loom + '/embed/' + id + query, page: loom + '/share/' + id + query };
  }
  if (['fast.wistia.net', 'fast.wistia.com'].includes(hostname) || /^[a-z0-9-]+\.(?:wistia\.com|wi\.st)$/.test(hostname)) {
    const id = /^\/(?:embed\/(?:iframe|medias)|medias)\/([a-z0-9]{10})$/i.exec(path)?.[1];
    if (!id) return null;
    const player = wistia + '/embed/iframe/' + id;
    return { provider: 'Wistia', kind: 'video', player, page: path.startsWith('/medias/') ? url.origin + path : player };
  }
  if (hostname === 'app.supademo.com') {
    const id = /^\/(?:demo|embed)\/([\w-]{1,100})$/.exec(path)?.[1];
    if (!id) return null;
    return { provider: 'Supademo', kind: 'demo', player: supademo + '/embed/' + id, page: supademo + '/demo/' + id };
  }
  return null;
}

export function articleEmbedSpec(raw, label = '') {
  const media = resolveArticleEmbed(raw);
  if (!media) return null;
  const title = label.trim().slice(0, 160);
  return ['figure', { class: 'article-embed', 'data-article-embed': '', 'data-url': media.page, 'data-label': title },
    ['iframe', { src: media.player, title: title || media.provider + ' ' + media.kind,
      loading: 'lazy', sandbox: 'allow-scripts allow-same-origin',
      allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture', allowfullscreen: '',
      referrerpolicy: 'strict-origin-when-cross-origin' }],
    ['figcaption', {}, ...(title ? [['span', {}, title]] : []),
      ['a', { href: media.page, target: '_blank', rel: 'noopener noreferrer' }, 'Open on ' + media.provider]],
  ];
}

export function articleButtonSpec(raw, label = '') {
  const href = webLink(raw);
  const title = label.trim().slice(0, 160);
  return href && title ? ['a', { class: 'article-action', 'data-article-button': '', href }, title] : null;
}

/**
 * @param {ReturnType<typeof import('./public/article-embeds.js').articleEmbedSpec>} options0
 */
export function renderArticleElement([tag, attributes, ...children]) {
  const attrs = Object.entries(attributes).map(([key, value]) => ' ' + key + '="' + escapeHTML(value) + '"').join('');
  const content = children.map(child => Array.isArray(child) ? renderArticleElement(child) : escapeHTML(child)).join('');
  return '<' + tag + attrs + '>' + content + '</' + tag + '>';
}
