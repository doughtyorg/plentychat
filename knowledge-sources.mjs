import { sanitizeArticleBody } from './article-html.mjs';
import { helpLocalePattern, richArticleBody } from './public/article-content.js';

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const keyPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/;
const dateNow = () => new Date().toISOString();
const sourceLimit = 150;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function name(value, maximum, field, required = true) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.trim().length > maximum || (required && !value.trim()))
    fail(400, 'Enter ' + field + ' of up to ' + maximum + ' characters.');
  return value.trim();
}

function sourceKey(value) {
  const key = Number.isSafeInteger(value) ? String(value) : value;
  if (typeof key !== 'string' || !keyPattern.test(key)) fail(400, 'Every source item needs a valid ID.');
  return key;
}

function entries(batch, label, map) {
  if (!Array.isArray(batch) || batch.length > sourceLimit)
    fail(400, 'Provide up to ' + sourceLimit + ' ' + label + ' in each file.');
  const result = new Map();
  for (const entry of batch) {
    if (!record(entry)) fail(400, 'Include a valid record for each item in ' + label + '.');
    const key = sourceKey(entry.id);
    if (result.has(key)) fail(400, 'Each ID in ' + label + ' must be unique.');
    result.set(key, map(entry));
  }
  return result;
}

function copy(entry, locale, field, html) {
  const title = name(entry.title, 180, 'an article title');
  const description = name(entry.description, 500, 'an article summary', false);
  const raw = name(entry[field], html ? 23_000 : 24_000, 'article content');
  const body = html ? sanitizeArticleBody(richArticleBody(raw)) : raw;
  if (!body || body.length > 24_000) fail(400, 'An article is empty after formatting or too long.');
  if (typeof locale !== 'string' || !helpLocalePattern.test(locale)) fail(400, 'Choose a valid article language code.');
  return { title, description, body, locale };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ writeGroup: (...args: any[]) => Promise<any>, writeArticle: (...args: any[]) => Promise<any>, article: (...args: any[]) => Promise<any>, getCenter: (...args: any[]) => Promise<any> }} options2
 */
export function openKnowledgeSources(db, transaction, { writeGroup, writeArticle, article, getCenter }) {
  const list = db.prepare(`SELECT s.id, s.name, s.folder_id AS folderId, s.revision, s.updated_at AS updatedAt,
    s.source_type AS format, s.snapshot_key AS snapshotKey,
    (SELECT count(*) FROM kb_file_source_articles x JOIN kb_articles a ON a.id=x.article_id
      WHERE x.source_id=s.id AND a.archived=0) AS articleCount
    FROM kb_file_sources s WHERE s.workspace_id=? ORDER BY s.name`);
  const insert = db.prepare(`INSERT INTO kb_file_sources(workspace_id,folder_id,name,updated_at,source_type,snapshot_key)
    VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,name) DO NOTHING RETURNING id`);
  const update = db.prepare('UPDATE kb_file_sources SET revision=revision+1,updated_at=? WHERE workspace_id=? AND id=?');
  const addLink = db.prepare('INSERT INTO kb_file_source_articles(source_id,source_key,article_id) VALUES(?,?,?)');
  const links = db.prepare('SELECT source_key AS key,article_id AS id FROM kb_file_source_articles WHERE source_id=?');
  const folderSource = db.prepare('SELECT id FROM kb_file_sources WHERE workspace_id=? AND folder_id=?');
  const articleSource = db.prepare(`SELECT s.id,s.name FROM kb_file_source_articles x JOIN kb_file_sources s ON s.id=x.source_id
    WHERE s.workspace_id=? AND x.article_id=?`);

  function zendeskPages(exported, languages = ['en']) {
    const { categories, sections, articles } = exported;
    const categoryMap = entries(categories, 'Zendesk categories', entry => ({
      name: name(entry.name, 100, 'a category name'), description: name(entry.description, 360, 'a category description', false),
    }));
    const sectionMap = entries(sections, 'Zendesk sections', entry => {
      const category = sourceKey(entry.category_id);
      if (!categoryMap.has(category)) fail(400, 'Every section must reference an included Zendesk category.');
      return { category, name: name(entry.name, 100, 'a section name'), description: name(entry.description, 360, 'a section description', false) };
    });
    const pages = new Map([...entries(articles, 'Zendesk articles', entry => {
      if (entry.draft || entry.user_segment_id != null || entry.user_segment_ids?.length) return null;
      const section = sourceKey(entry.section_id);
      if (!sectionMap.has(section)) fail(400, 'Every article must reference an included Zendesk section.');
      const locale = String(entry.locale ?? languages[0]).toLowerCase();
      const language = languages.includes(locale) ? locale : locale.split('-')[0];
      return { section, ...copy(entry, languages.includes(language) ? language : locale, 'body', true) };
    })].filter(([, page]) => page));
    return { categoryMap, sectionMap, pages, skipped: articles.length - pages.size };
  }

  async function importZendesk(workspace, user, centerId, exported) {
    const center = Number.isSafeInteger(centerId) ? (await getCenter(workspace, centerId)) : null;
    if (!center) fail(404, 'Choose a Help Center in this workspace.');
    const { categoryMap, sectionMap, pages, skipped } = zendeskPages(exported, center.languages);
    const drafts = [...pages.values()];
    if (!drafts.length) fail(400, 'Choose a Zendesk export with public articles.');
    const usedSections = new Set(drafts.map(entry => entry.section));
    const usedCategories = new Set([...usedSections].map(key => sectionMap.get(key).category));
    return transaction(async () => {
      const rootIds = new Map();
      const sectionIds = new Map();
      for (const key of usedCategories) rootIds.set(key, (await writeGroup(workspace, undefined, { ...categoryMap.get(key), centerId })).id);
      for (const key of usedSections) {
        const { category, ...section } = sectionMap.get(key);
        sectionIds.set(key, (await writeGroup(workspace, undefined, { ...section, centerId, parentId: rootIds.get(category) })).id);
      }
      for (const { section, ...entry } of drafts) await writeArticle(workspace, user, undefined,
        { ...entry, kind: 'public', placements: [{ centerId, collectionId: sectionIds.get(section) }] });
      return { added: drafts.length, skipped, collections: usedSections.size + usedCategories.size };
    });
  }

  async function read(workspace, id) {
    const row = (await list.all(workspace)).find(source => source.id === id);
    if (!row) fail(404, 'Knowledge source not found.');
    return row;
  }

  async function save(workspace, user, sourceId, input, snapshotKey = null) {
    if (!record(input) || !record(input.exported)) fail(400, 'Choose a valid JSON source export.');
    if (sourceId === undefined && input.mode === 'zendesk') return importZendesk(workspace, user, input.centerId, input.exported);
    const mode = sourceId === undefined ? input.mode : 'managed';
    if (!['once', 'managed', 'zendesk-managed'].includes(mode)) fail(400, 'Choose a source import type.');
    const previous = sourceId === undefined ? null : (await read(workspace, sourceId));
    const format = previous?.format ?? (mode === 'zendesk-managed' ? 'zendesk' : 'wiki');
    const pages = format === 'zendesk' ? zendeskPages(input.exported).pages : entries(input.exported.pages, 'wiki pages', entry => {
      if (Object.hasOwn(entry, 'markdown') === Object.hasOwn(entry, 'html'))
        fail(400, 'Each wiki page must contain either Markdown or HTML.');
      const html = Object.hasOwn(entry, 'html');
      return copy(entry, entry.locale ?? 'en', html ? 'html' : 'markdown', html);
    });
    if (!pages.size && sourceId === undefined) fail(400, 'Choose an export with at least one page.');
    return transaction(async () => {
      if (previous) {
        if ((await read(workspace, sourceId)).revision !== input.revision) fail(412, 'This source changed. Reopen it and try again.');
        if (previous.snapshotKey !== snapshotKey) fail(400, 'Refresh this source using its configured snapshot.');
      }
      const label = previous?.name ?? name(input.name, 100, 'a source name');
      const folderId = previous?.folderId ?? (await writeGroup(workspace, undefined, { name: label })).id;
      const now = dateNow();
      let id = sourceId;
      if (!previous && mode !== 'once') {
        id = (await insert.get(workspace, folderId, label, now, format, snapshotKey))?.id;
        if (!id) fail(409, 'A managed source already uses that name.');
      }
      const existing = id === undefined ? new Map() : new Map((await links.all(id)).map(row => [row.key, row.id]));
      let added = 0;
      let updated = 0;
      let archived = 0;
      for (const [key, page] of pages) {
        const articleId = existing.get(key);
        if (articleId === undefined) {
          const kind = format === 'zendesk' ? 'public' : 'internal';
          const created = await writeArticle(workspace, user, undefined, { ...page, kind, folderId }, id);
          if (id !== undefined) await addLink.run(id, key, created.id);
          added++;
          continue;
        }
        let current = await article(workspace, articleId);
        if (current.primaryLocale !== page.locale) fail(400, 'Keep the same language when refreshing a page ID.');
        const restored = Boolean(current.archived);
        if (restored) current = await writeArticle(workspace, user, articleId, { action: 'restore', revision: current.revision }, id);
        const last = current.translations.find(entry => entry.locale === page.locale);
        const changed = last.title !== page.title || last.description !== page.description || last.body !== page.body;
        if (changed) await writeArticle(workspace, user, articleId, { ...page, revision: current.revision }, id);
        if (changed || restored) updated++;
      }
      for (const [key, articleId] of existing) {
        if (!pages.has(key)) {
          const current = await article(workspace, articleId);
          if (!current.archived) {
            await writeArticle(workspace, user, articleId, { action: 'archive', revision: current.revision }, id);
            archived++;
          }
        }
      }
      if (previous) await update.run(now, workspace, id);
      return { added, updated, archived, folderId, source: id === undefined ? null : (await read(workspace, id)) };
    });
  }

  return { save, read, list: workspace => list.all(workspace), folderOwner: async (workspace, id) => (await folderSource.get(workspace, id))?.id,
    articleOwner: (workspace, id) => articleSource.get(workspace, id) };
}
