import { publicHelpTheme } from './help-theme.mjs';
import { renderLinkedArticle } from './article-html.mjs';
import { escapeHTML as esc, helpLogoPath, helpPath } from './public/article-content.js';
import { helpAuthorAvatarUrl } from './user-avatars.mjs';

const supportedLabels = new Intl.DisplayNames(['en'], { type: 'language', fallback: 'code' });
const languageName = language => {
  try { return supportedLabels.of(language); }
  catch { return language; }
};
const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const articleItem = (article, path) => `<li><a href="${esc(path({ article: article.id }))}">
  <strong>${esc(article.title)}</strong>${article.description ? '<span>' + esc(article.description) + '</span>' : ''}<i aria-hidden="true">›</i></a></li>`;

function groupName(group, locale) {
  return group.translations?.[locale]?.name || group.name;
}

function groupDescription(group, locale) {
  return group.translations?.[locale]?.description || group.description || '';
}

const articleCount = count => count + (count === 1 ? ' article' : ' articles');
const initials = name => String(name).trim().split(/\s+/).slice(0, 2).map(part => [...part][0] || '').join('').toUpperCase();

function articleCounts(groups, articles) {
  const parents = new Map(groups.map(group => [group.id, group.parentId]));
  const counts = new Map();
  for (const row of articles) {
    const seen = new Set();
    for (let id = row.collectionId; id && !seen.has(id); id = parents.get(id)) {
      seen.add(id);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return counts;
}

function collectionTrail(groups, collection) {
  const trail = [];
  const seen = new Set();
  for (let id = collection?.parentId; id && !seen.has(id); id = groups.find(group => group.id === id)?.parentId) {
    seen.add(id);
    const parent = groups.find(group => group.id === id);
    if (parent) trail.unshift(parent);
  }
  return trail;
}

const emptyState = (title, text, action = '') => `<div class="help-empty-state"><span class="help-empty-icon" aria-hidden="true"></span>
  <h2>${title}</h2><p class="help-empty">${text}</p>${action}</div>`;

/**
 * @param {{ domainLinks: ReturnType<typeof import('./help-domains.mjs').helpDomainLinks> }} data
 */
export function helpPage(workspace, data) {
  const { center, article, locale, groups = [], articles = [], related = [], group, collection, query, portalAvailable,
    analyticsPreference, domainLinks } = data;
  const theme = publicHelpTheme(center.theme);
  const publicPath = domainLinks?.page ?? (params => helpPath(workspace.slug, center.slug, params));
  const path = params => publicPath({ locale, ...params });
  const home = path({});
  const logoSource = esc(domainLinks ? '/logo' : helpLogoPath(workspace.slug, center.slug));
  const logo = center.hasLogo ? '<img class="help-logo" src="' + logoSource + '" alt="">' :
    '<span class="brand-mark" aria-hidden="true"></span>';
  const footerLogo = center.hasLogo ? '<img class="help-footer-logo" src="' + logoSource + '" alt="">' :
    '<span class="brand-mark" aria-hidden="true"></span>';
  const allowedFooter = domainLinks ? center.footerLinks.flatMap(link => {
    const href = domainLinks.href(link.href);
    return href ? [{ ...link, href }] : [];
  }) : center.footerLinks;
  const footerLinks = allowedFooter.length ? '<nav class="help-footer-links" aria-label="Footer links">' + allowedFooter
    .map(link => '<a href="' + esc(link.href) + '" rel="noreferrer">' + esc(link.label) + '</a>').join('') + '</nav>' : '';
  const chat = '/chat?workspace=' + encodeURIComponent(workspace.slug);
  const activeCollection = groups.find(group => group.id === collection);
  const visibleGroups = new Set(articles.map(row => row.collectionId));
  for (const id of visibleGroups) {
    const parent = groups.find(group => group.id === id)?.parentId;
    if (parent) visibleGroups.add(parent);
  }
  const inFolder = collection || null;
  const direct = articles.filter(row => row.collectionId === inFolder);
  const children = groups.filter(row => row.parentId === inFolder && visibleGroups.has(row.id));
  const label = article?.title ?? activeCollection?.name ?? center.name;
  const counts = query || article ? new Map() : articleCounts(groups, articles);
  const chevron = '<span class="help-crumb-separator" aria-hidden="true">›</span>';
  let content;
  if (article) {
    const author = center.showAuthor && article.byline;
    const authorAvatar = author && article.bylineId && article.bylineAvatarVersion
      ? helpAuthorAvatarUrl(workspace.slug, center.slug, article.bylineId, article.bylineAvatarVersion, Boolean(domainLinks))
      : null;
    content = `<nav class="breadcrumbs help-column" aria-label="Breadcrumb"><a href="${esc(home)}">All collections</a>
      ${group ? ' ' + chevron + ' <a href="' + esc(path({ collection: group.id })) + '">' + esc(groupName(group, locale)) + '</a>' : ''}</nav>
      <article class="help-article article-prose">
        <h1>${esc(article.title)}</h1>
        ${article.description ? '<p class="article-summary">' + esc(article.description) + '</p>' : ''}
        <div class="help-article-meta">${author ? '<span class="help-author-avatar' + (authorAvatar ? ' has-avatar-img' : '') + '" aria-hidden="true">' + (authorAvatar ? '<img class="avatar-img" src="' + esc(authorAvatar) + '" alt="">' : esc(initials(article.byline))) + '</span>' : ''}
          <div>${author ? '<p class="article-byline">Written by ' + esc(article.byline) + '</p>' : ''}
          <p class="article-updated">Updated ${date.format(new Date(article.publishedAt))}</p></div></div>
        <div class="help-article-body">${renderLinkedArticle(article.body, domainLinks)}</div>
      </article>
      ${domainLinks ? '' : `<p id="help-section-status" role="status"></p>
      <section id="article-feedback" class="help-feedback" data-vote-path="${esc(helpPath(workspace.slug, center.slug, { article: article.id }) + '/feedback')}" data-locale="${esc(locale)}">
        <h2>Was this article helpful?</h2><div>
        <button class="button" type="button" data-vote="negative" aria-pressed="false">No</button>
        <button class="button" type="button" data-vote="neutral" aria-pressed="false">Somewhat</button>
        <button class="button" type="button" data-vote="positive" aria-pressed="false">Yes</button></div>
        <p id="help-feedback-result" role="status"></p>
      </section>`}
      ${related.length ? `<section class="help-related" aria-labelledby="related-articles-title">
        <h2 id="related-articles-title">Related articles</h2>
        <ul class="help-article-list">${related.map(row => articleItem(row, path)).join('')}</ul>
      </section>` : ''}`;
  } else if (query) {
    content = `<nav class="breadcrumbs" aria-label="Breadcrumb"><a href="${esc(home)}">All collections</a> ${chevron} <span aria-current="page">Search results</span></nav>
      <section class="help-results"><h1>Search results for “${esc(query)}”</h1>${articles.length ?
      '<p class="help-results-count">' + articles.length + (articles.length === 1 ? ' result' : ' results') + '</p>' +
      '<ul class="help-article-list">' + articles.map(row => articleItem(row, path)).join('') + '</ul>' :
      emptyState('No articles found', 'No articles matched your search. Try different keywords or browse all collections.',
        '<a class="help-empty-action" href="' + esc(home) + '">Browse all collections</a>')}</section>`;
  } else {
    const trail = activeCollection ? collectionTrail(groups, activeCollection) : [];
    const activeDescription = activeCollection ? groupDescription(activeCollection, locale) : '';
    content = `${activeCollection ? `<nav class="breadcrumbs" aria-label="Breadcrumb"><a href="${esc(home)}">All collections</a>${trail.map(parent =>
      ' ' + chevron + ' <a href="' + esc(path({ collection: parent.id })) + '">' + esc(groupName(parent, locale)) + '</a>').join('')}
      ${chevron} <span aria-current="page">${esc(groupName(activeCollection, locale))}</span></nav>
      <header class="help-collection-header"><span class="help-collection-icon" aria-hidden="true"></span><div>
      <h1>${esc(groupName(activeCollection, locale))}</h1>${activeDescription ? '<p class="collection-description">' + esc(activeDescription) + '</p>' : ''}
      <p class="help-collection-count">${articleCount(counts.get(activeCollection.id) || 0)}</p></div></header>` : ''}
      ${children.length ? `<div class="help-collections">${children.map(child => `<a href="${esc(path({ collection: child.id }))}" class="help-collection">
        <span class="help-collection-icon" aria-hidden="true"></span><div><strong>${esc(groupName(child, locale))}</strong>
        ${groupDescription(child, locale) ? '<span class="help-collection-description">' + esc(groupDescription(child, locale)) + '</span>' : ''}
        <span class="help-collection-count">${articleCount(counts.get(child.id) || 0)}</span></div></a>`).join('')}</div>` : ''}
      ${direct.length ? '<ul class="help-article-list">' + direct.map(row => articleItem(row, path)).join('') + '</ul>' : ''}
      ${!children.length && !direct.length ? emptyState('No articles yet', 'There are no articles here yet. Check back soon.',
        center.chatLink && !domainLinks ? '<a class="help-empty-action" href="' + esc(chat) + '">Contact support</a>' : '') : ''}`;
  }
  const languageLinks = center.languages.length > 1 ? `<nav class="help-languages" aria-label="Language">${center.languages.map(language =>
    `<a href="${esc(path({ article: article?.id, collection, query, locale: language }))}" lang="${esc(language)}" ${language === locale ? 'aria-current="true"' : ''}>${esc(languageName(language))}</a>`).join('')}</nav>` : '';
  const consent = center.analyticsConsent && !domainLinks ? `<section id="help-consent" class="help-wrap help-consent" aria-labelledby="help-consent-title"
      data-path="${esc(helpPath(workspace.slug, center.slug) + '/analytics')}" data-preference="${esc(analyticsPreference || '')}" ${analyticsPreference ? 'hidden' : ''}>
      <div><h2 id="help-consent-title">Help Center analytics</h2>
      <p>${esc(center.analyticsMessage || 'Allow optional analytics to help us understand how often people use this Help Center.')}</p></div>
      <div class="help-consent-actions"><button class="button" type="button" data-analytics-choice="decline">Decline analytics</button>
      <button class="button primary" type="button" data-analytics-choice="accept">Allow analytics</button></div>
      <p id="help-consent-error" role="alert" hidden>Could not save your preference. Try again.</p>
    </section>` : '';
  return `<!doctype html>
<html lang="${esc(locale)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(label === center.name ? label : label + ' · ' + center.name)}</title>
  ${!center.indexable || article?.collectionId === null || query ? '<meta name="robots" content="noindex">' : ''}
  ${article?.description || center.description ? '<meta name="description" content="' + esc(article?.description || center.description) + '">' : ''}
  <link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/help.css">${theme.stylesheet}
  ${(article || consent) && !domainLinks ? '<script src="/help.js" type="module"></script>' : ''}</head>
<body class="help-site ${theme.className} help-font-${esc(center.font)}">
  <header class="help-banner ${article || activeCollection || query ? 'compact-banner' : ''}">
    <div class="help-wrap">
      <div class="help-brand-row"><a class="help-brand" href="${esc(home)}">${logo}<span class="help-brand-name">${esc(center.name)}</span></a>
        ${domainLinks ? '' : `<nav class="help-portal-links" aria-label="Support links">${portalAvailable ? `<a href="${esc(helpPath(workspace.slug, center.slug) + '/portal')}">Customer portal</a>` : ''}
        ${center.chatLink ? '<a class="help-contact-link" href="' + esc(chat) + '">Contact support</a>' : ''}</nav>`}</div>
      ${!article && !activeCollection && !query ? '<h1>' + esc(center.heading) + '</h1>' +
        (center.description ? '<p>' + esc(center.description) + '</p>' : '') : ''}
      <form class="help-search" role="search" method="get" action="${esc(publicPath())}">
        <input type="hidden" name="lang" value="${esc(locale)}">
        <label><span class="icon i-search" aria-hidden="true"></span><input type="search" name="q" maxlength="150" placeholder="Search for help" aria-label="Search for help" value="${esc(query)}"></label>
        <button type="submit">Search</button>
      </form>
    </div>
  </header>
  ${consent}
  <main class="help-wrap help-main${article ? ' help-main-article' : activeCollection ? ' help-main-collection' : query ? ' help-main-search' : ' help-main-home'}">${content}</main>
  <footer class="help-footer"><div class="help-wrap help-footer-inner"><a class="help-footer-brand" href="${esc(home)}">${footerLogo}<span>${esc(center.name)}</span></a>${footerLinks}${languageLinks}
    ${consent ? '<button id="help-privacy-settings" class="button" type="button" aria-controls="help-consent" aria-expanded="' +
      String(!analyticsPreference) + '">Privacy settings</button>' : ''}</div></footer>
</body></html>`;
}

export function helpNotFound() {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>Page unavailable</title><link rel="stylesheet" href="/shared.css"><link rel="stylesheet" href="/help.css"></head>' +
    '<body class="help-site help-unavailable"><main class="help-wrap help-main"><div class="help-empty-state"><span class="help-empty-icon" aria-hidden="true"></span>' +
    '<h1>Page unavailable</h1><p class="help-empty">This Help Center page is unavailable.</p></div></main></body></html>';
}
