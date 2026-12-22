export const helpThemes = { indigo: 'Indigo', slate: 'Slate', teal: 'Teal', rust: 'Rust' };
export const helpCustomColor = value =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) && value.length === 7 ? value.toUpperCase() : null;

/**
 * @param {ReturnType<typeof import('./public/article-content.js').helpCustomColor>} color
 */
export function helpColorForeground(color) {
  const [red, green, blue] = [1, 3, 5].map(offset => {
    const channel = parseInt(color.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance >= 0.179 ? '#000' : '#fff';
}

export const helpFonts = { system: 'System', serif: 'Georgia', humanist: 'Verdana' };
export const helpLocalePattern = /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2}$/;
const richPrefix = '\u001ebettercom-html\n';
export const isRichArticle = body => body.startsWith(richPrefix);
export const richArticleBody = html => richPrefix + html;
export const richArticleHTML = body => body.slice(richPrefix.length);
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function articleCardContent({ title, description }) {
  return `<span class="article-card-icon icon i-book" aria-hidden="true"></span>
    <span class="article-card-copy"><strong>${escapeHTML(title)}</strong>${description ? `<span>${escapeHTML(description)}</span>` : ''}</span>
    <span class="article-card-arrow icon i-right" aria-hidden="true"></span>`;
}

export const helpPath = (workspace, center, { article, collection, locale, query } = {}) => {
  const base = '/help/' + encodeURIComponent(workspace) + '/' + encodeURIComponent(center);
  const path = article ? base + '/article/' + article : collection ? base + '/collection/' + collection : base;
  const params = new URLSearchParams();
  if (locale) params.set('lang', locale);
  if (query) params.set('q', query);
  return params.size ? path + '?' + params : path;
};

export const helpLogoPath = (workspace, center) => helpPath(workspace, center) + '/logo';

export function webLink(raw) {
  if (/^\/help\/[a-z0-9/?#&=._%+-]+$/i.test(raw)) return raw;
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw)) return null;
  const url = URL.parse(raw);
  return url && !url.username && !url.password && ['https:', 'http:'].includes(url.protocol) ? url.href : null;
}

function inline(text) {
  const tokens = /(!?\[([^\]\n]*)\]\(([^()\s]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|~~([^~\n]+)~~)/g;
  let result = '';
  let end = 0;
  for (const token of text.matchAll(tokens)) {
    const [source, , label, target, code, strong, emphasis, strike] = token;
    result += escapeHTML(text.slice(end, token.index));
    end = token.index + source.length;
    if (target) {
      const url = webLink(target);
      if (!url) result += escapeHTML(source);
      else if (source.startsWith('!')) result += '<img src="' + escapeHTML(url) + '" alt="' + escapeHTML(label) + '" loading="lazy" referrerpolicy="no-referrer">';
      else result += '<a href="' + escapeHTML(url) + '" rel="noreferrer">' + escapeHTML(label) + '</a>';
    } else if (code) result += '<code>' + escapeHTML(code) + '</code>';
    else if (strong) result += '<strong>' + escapeHTML(strong) + '</strong>';
    else if (emphasis) result += '<em>' + escapeHTML(emphasis) + '</em>';
    else result += '<s>' + escapeHTML(strike) + '</s>';
  }
  return result + escapeHTML(text.slice(end));
}

const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(value => value.trim());
const listLine = /^\s*(?:([-+*])|(\d+)\.)\s+(.+)$/;
const headingLine = /^(#{1,5})\s+(.+)$/;
const sectionLine = /^:::(details|note|tip|warning)\s+(.+)$/;
const fence = /^```/;
const separator = /^\s*(?:-{3,}|\*{3,})\s*$/;
const tableSeparator = /^\s*\|? *:?-{3,}:? *(?:\| *:?-{3,}:? *)+\|?\s*$/;

function blocks(lines, depth = 0) {
  const result = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index++];
    if (!line.trim()) continue;
    const heading = headingLine.exec(line);
    const section = sectionLine.exec(line);
    const list = listLine.exec(line);
    if (heading) {
      const level = heading[1].length + 1;
      result.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
    } else if (fence.test(line)) {
      const body = [];
      while (index < lines.length && !fence.test(lines[index])) body.push(lines[index++]);
      if (index < lines.length) index++;
      result.push('<pre><code>' + escapeHTML(body.join('\n')) + '</code></pre>');
    } else if (section && depth < 3) {
      const nested = [];
      while (index < lines.length && lines[index].trim() !== ':::') nested.push(lines[index++]);
      if (index < lines.length) index++;
      const [kind, title] = section.slice(1);
      const body = blocks(nested, depth + 1);
      result.push(kind === 'details' ? '<details><summary>' + inline(title) + '</summary><div data-type="detailsContent">' + body + '</div></details>' :
        '<aside class="article-callout callout-' + kind + '"><strong>' + inline(title) + '</strong>' + body + '</aside>');
    } else if (list) {
      const ordered = Boolean(list[2]);
      const type = ordered ? 'ol' : 'ul';
      const entries = [list[3]];
      let entry;
      while ((entry = listLine.exec(lines[index] || '')) && Boolean(entry[2]) === ordered) {
        entries.push(entry[3]);
        index++;
      }
      result.push('<' + type + '>' + entries.map(value => '<li>' + inline(value) + '</li>').join('') + '</' + type + '>');
    } else if (line.includes('|') && tableSeparator.test(lines[index] || '')) {
      const headers = cells(line);
      index++;
      const body = [];
      while (index < lines.length && lines[index].trim().includes('|')) body.push(cells(lines[index++]));
      result.push('<div class="article-table"><table><thead><tr>' + headers.map(value => '<th scope="col">' + inline(value) + '</th>').join('') +
        '</tr></thead><tbody>' + body.map(row => '<tr>' + headers.map((_, column) => '<td>' + inline(row[column] || '') + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
    } else if (line.startsWith('> ')) {
      const row = [line.slice(2)];
      while ((lines[index] || '').startsWith('> ')) row.push(lines[index++].slice(2));
      result.push('<blockquote>' + row.map(inline).join('<br>') + '</blockquote>');
    } else if (separator.test(line)) result.push('<hr>');
    else {
      const text = [line];
      while (index < lines.length && lines[index].trim() && !headingLine.test(lines[index]) && !sectionLine.test(lines[index]) &&
          !listLine.test(lines[index]) && !fence.test(lines[index]) && !separator.test(lines[index]) &&
          !lines[index].startsWith('> ') && !tableSeparator.test(lines[index + 1] || '')) text.push(lines[index++]);
      result.push('<p>' + text.map(inline).join('<br>') + '</p>');
    }
  }
  return result.join('');
}

export function renderArticle(body) {
  if (isRichArticle(body)) return richArticleHTML(body);
  return blocks(body.replace(/\r\n?/g, '\n').split('\n'));
}
