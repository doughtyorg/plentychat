import { parseDocument, DomUtils } from 'htmlparser2';
import { escapeHTML, isRichArticle, renderArticle, richArticleBody, richArticleHTML, webLink } from './public/article-content.js';
import { articleButtonSpec, articleEmbedSpec, renderArticleElement } from './public/article-embeds.js';

const simpleTags = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 's', 'u', 'mark', 'pre', 'code',
  'ul', 'li', 'blockquote', 'thead', 'tbody', 'tfoot', 'tr', 'details', 'summary',
]);
const voidTags = new Set(['br', 'hr']);
const blockedTags = new Set(['iframe', 'object', 'embed', 'template', 'noscript', 'svg', 'math']);
const calloutKinds = ['note', 'tip', 'warning'];

function numericAttribute(attributes, key) {
  const value = attributes[key];
  return /^[1-9][0-9]{0,3}$/.test(value || '') ? ` ${key}="${value}"` : '';
}

function clean(node) {
  if (node.type === 'text') return escapeHTML(node.data);
  if (node.type !== 'tag' || blockedTags.has(node.name)) return '';
  const { name, attribs: attributes } = node;
  if (name === 'figure' && Object.hasOwn(attributes, 'data-article-embed')) {
    const embed = articleEmbedSpec(attributes['data-url'], attributes['data-label']);
    return embed ? renderArticleElement(embed) : '';
  }
  const content = node.children.map(clean).join('');
  if (voidTags.has(name)) return '<' + name + '>';
  if (simpleTags.has(name)) return '<' + name + '>' + content + '</' + name + '>';
  if (name === 'ol') return '<ol' + numericAttribute(attributes, 'start') + '>' + content + '</ol>';
  if (name === 'table') return '<div class="article-table"><table>' + content + '</table></div>';
  if (name === 'th' || name === 'td') {
    const span = numericAttribute(attributes, 'colspan') + numericAttribute(attributes, 'rowspan');
    return '<' + name + span + '>' + content + '</' + name + '>';
  }
  if (name === 'aside') {
    const kind = attributes['data-kind'];
    if (calloutKinds.includes(kind))
      return `<aside class="article-callout callout-${kind}" data-kind="${kind}">${content}</aside>`;
  }
  if (name === 'div' && attributes['data-type'] === 'detailsContent')
    return '<div data-type="detailsContent">' + content + '</div>';
  if (name === 'a') {
    if (Object.hasOwn(attributes, 'data-article-button')) {
      const button = articleButtonSpec(attributes.href, DomUtils.textContent(node));
      if (button) return renderArticleElement(button);
    }
    const url = webLink(attributes.href);
    return url ? '<a href="' + escapeHTML(url) + '" rel="noreferrer">' + content + '</a>' : content;
  }
  if (name === 'img') {
    const url = webLink(attributes.src);
    return url ? '<img src="' + escapeHTML(url) + '" alt="' + escapeHTML(attributes.alt) + '" loading="lazy" referrerpolicy="no-referrer">' : '';
  }
  return content;
}

export function sanitizeArticleBody(body) {
  if (!isRichArticle(body)) return body;
  const html = parseDocument(richArticleHTML(body)).children.map(clean).join('');
  return DomUtils.textContent(parseDocument(html)).trim() || html.includes('<img ') ? richArticleBody(html) : '';
}

export function articleSearchText(body, renderMarkdown = false) {
  if (!renderMarkdown && !isRichArticle(body)) return body;
  return parseDocument(renderArticle(body)).children.map(DomUtils.getText).join(' ');
}

export function renderLinkedArticle(body, restrictions) {
  const document = parseDocument(renderArticle(body));
  if (restrictions) {
    const links = DomUtils.findAll(node => ['a', 'img', 'figure', 'iframe'].includes(node.name), document.children);
    for (const node of links) {
      if (node.name === 'a') {
        const href = restrictions.href(node.attribs.href);
        if (href) node.attribs.href = href;
        else delete node.attribs.href;
      } else if (node.name === 'img') {
        const src = restrictions.media(node.attribs.src);
        if (src) node.attribs.src = src;
        else DomUtils.removeElement(node);
      } else DomUtils.removeElement(node);
    }
  }
  const headings = DomUtils.findAll(node => /^h[1-6]$/.test(node.name), document.children);
  headings.forEach((heading, index) => {
    const id = 'section-' + (index + 1);
    heading.attribs.id = id;
    const label = restrictions ? 'Link to this section' : 'Copy link to this section';
    const link = parseDocument(`<a class="help-section-link" href="#${id}" aria-label="${label}"
      title="${label}"><span aria-hidden="true">#</span></a>`).children[0];
    DomUtils.appendChild(heading, link);
  });
  return DomUtils.getInnerHTML(document, { encodeEntities: 'utf8' });
}
