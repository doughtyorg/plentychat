import { randomBytes } from 'node:crypto';
import { articleSearchText, sanitizeArticleBody } from './article-html.mjs';
import { openKnowledgeTools } from './knowledge-tools.mjs';
import { openKnowledgeSources } from './knowledge-sources.mjs';
import { workspaceAvatarUrl } from './user-avatars.mjs';
import { tokenHash, tokenPattern } from './accounts.mjs';
import { helpCustomColor, helpFonts, helpLocalePattern, helpPath, helpThemes, webLink } from './public/article-content.js';
import { mapInOrder, someInOrder, findInOrder } from './in-order.mjs';

const dateNow = () => new Date().toISOString();
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const sameNumber = (id, key) => Number.isSafeInteger(id) && id > 0 && id === key;
const csvLocales = value => Array.isArray(value) && value.length && value.length <= 12 &&
  value.every(item => typeof item === 'string' && helpLocalePattern.test(item));
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reactions = new Set(['positive', 'neutral', 'negative']);
const commonWords = new Set(['about', 'after', 'before', 'could', 'from', 'have', 'help', 'into', 'please',
  'should', 'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'when', 'where', 'which', 'will', 'with', 'would', 'your']);

function rankPublicArticles(articles, words) {
  return articles.flatMap(article => {
    const title = article.title.toLowerCase();
    const description = article.description.toLowerCase();
    let body;
    let relevance = 0;
    for (const word of words) {
      if (title.includes(word)) relevance += 3;
      else if (description.includes(word)) relevance += 2;
      else {
        body ??= articleSearchText(article.body).toLowerCase();
        if (!body.includes(word)) return [];
        relevance++;
      }
    }
    return [{ article, relevance }];
  }).sort((a, b) => b.relevance - a.relevance).map(({ article }) => article);
}

/**
 * @param {(...args: any[]) => Promise<any>} article
 */
function articleKeywords(article) {
  const weights = new Map();
  for (const [content, weight] of [[article.title, 3], [article.description, 2], [articleSearchText(article.body), 1]]) {
    for (const word of content.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) || []) {
      if (!commonWords.has(word) && !weights.has(word)) weights.set(word, weight);
    }
  }
  return weights;
}

function relatedPublicArticles(current, articles) {
  const currentWords = articleKeywords(current);
  return articles.flatMap(article => {
    if (current.id === article.id) return [];
    let score = 0;
    for (const [word, weight] of articleKeywords(article)) score += weight * (currentWords.get(word) || 0);
    if (!score) return [];
    return [{ id: article.id, title: article.title, description: article.description,
      score, sameCollection: article.collectionId === current.collectionId }];
  }).sort((a, b) => b.score - a.score || Number(b.sameCollection) - Number(a.sameCollection)).slice(0, 5);
}

function preferredHelpLocale(languages, requested, browserLanguages) {
  if (requested) return languages.includes(requested) ? requested : languages[0];
  const preferences = (browserLanguages || '').toLowerCase().split(',').flatMap(part => {
    const [range, weight] = part.trim().split(/\s*;\s*/);
    if (!helpLocalePattern.test(range) || (weight && !/^q=(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(weight))) return [];
    const quality = weight ? Number(weight.slice(2)) : 1;
    return quality ? [{ range, quality }] : [];
  }).sort((a, b) => b.quality - a.quality);

  for (const { range } of preferences) {
    const subtags = range.split('-');
    while (subtags.length) {
      const code = subtags.join('-');
      const matching = languages.includes(code) ? code : languages.find(locale => locale.startsWith(code + '-'));
      if (matching) return matching;
      subtags.pop();
    }
  }
  return languages[0];
}

function publishedCollection(collection, groups, articles) {
  const parents = new Map(groups.map(group => [group.id, group.parentId]));
  const used = new Set(articles.map(article => article.collectionId));
  for (const id of used) {
    const parent = parents.get(id);
    if (parent) used.add(parent);
  }
  return used.has(collection);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function text(value, max, label, required = false) {
  const clean = value === undefined && !required ? '' : typeof value === 'string' ? value.trim() : null;
  if (clean === null || clean.length > max || (required && !clean)) fail(400, 'Enter ' + label + ' of up to ' + max + ' characters.');
  return clean;
}

function imageBytes({ type, encoded }) {
  if (typeof encoded !== 'string' || encoded.length > 2_666_668 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    fail(400, 'Choose a PNG, JPEG, GIF, or WebP image up to 2 MB.');
  const content = Buffer.from(encoded, 'base64');
  let expected;
  if (content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) expected = 'image/png';
  if (content[0] === 255 && content[1] === 216 && content[2] === 255) expected = 'image/jpeg';
  if (/^GIF8[79]a$/.test(content.toString('ascii', 0, 6))) expected = 'image/gif';
  if (content.toString('ascii', 0, 4) === 'RIFF' && content.toString('ascii', 8, 12) === 'WEBP') expected = 'image/webp';
  if (!expected || type !== expected || content.length > 2_000_000)
    fail(400, 'Choose a PNG, JPEG, GIF, or WebP image up to 2 MB.');
  return content;
}

function localeOf(value) {
  if (typeof value !== 'string' || !helpLocalePattern.test(value)) fail(400, 'Use a language code such as en or es.');
  return value;
}

function assertRevision(previous, requested) {
  if (previous.revision !== requested) fail(412, 'This item changed. Open it again to load the latest version.');
}

/**
 * @param {ReturnType<typeof import('./contacts.mjs').openContacts>['tags']} tags
 * @param {ReturnType<typeof import('./contact-search.mjs').openContactSearch>} contactSearch
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openKnowledge(db, transaction, tags, contactSearch) {
  const tools = openKnowledgeTools(db, transaction);
  const audienceFor = db.prepare('SELECT audience FROM kb_article_audiences WHERE workspace_id=? AND article_id=?');
  const setAudience = db.prepare(`INSERT INTO kb_article_audiences(workspace_id,article_id,audience) VALUES(?,?,?)
    ON CONFLICT(article_id) DO UPDATE SET audience=excluded.audience`);
  const openAudience = db.prepare('DELETE FROM kb_article_audiences WHERE workspace_id=? AND article_id=?');
  const audience = async (workspace, id) => (await audienceFor.get(workspace, id))?.audience ?? 'everyone';
  const audienceOptions = async workspace => (await contactSearch.catalog({ id: workspace }, undefined)).segments;

  const audiences = db.prepare('SELECT article_id AS id, audience FROM kb_article_audiences WHERE workspace_id=?');
  // Whether the viewer is in a segment audience; a segment that can no longer be evaluated (422) admits no one.
  async function inSegment(workspace, rule, viewer) {
    try { return await contactSearch.matchesSegmentContact(workspace, rule, viewer.contactId, Date.now()); }
    catch (error) { if (error.status === 422) return false; throw error; }
  }
  async function visibleTo(workspace, id, viewer) {
    const rule = await audience(workspace, id);
    if (rule === 'everyone') return true;
    if (!viewer?.contactId) return false;
    if (rule === 'signed-in') return true;
    return inSegment(workspace, rule, viewer);
  }
  // The ids among `ids` the viewer may read, as visibleTo decides, with one query for every article's audience and
  // one check per segment instead of a query per article: a Help Center page or search checks every article it lists.
  async function visibleIds(workspace, ids, viewer) {
    const rules = new Map((await audiences.all(workspace)).map(row => [Number(row.id), row.audience]));
    const segments = new Map();
    const visible = new Set();
    for (const id of ids) {
      const rule = rules.get(Number(id)) ?? 'everyone';
      if (rule !== 'everyone' && !viewer?.contactId) continue;
      if (rule !== 'everyone' && rule !== 'signed-in') {
        if (!segments.has(rule)) segments.set(rule, await inSegment(workspace, rule, viewer));
        if (!segments.get(rule)) continue;
      }
      visible.add(Number(id));
    }
    return visible;
  }
  // The entries (each with an article `id`) the viewer may read, in their order.
  async function visibleAmong(workspace, entries, viewer) {
    if (!entries.length) return entries;
    const visible = await visibleIds(workspace, entries.map(entry => entry.id), viewer);
    return entries.filter(entry => visible.has(Number(entry.id)));
  }
  const centerColumns = `c.id, c.slug, c.name, c.heading, c.description, c.theme, c.languages, c.enabled,
    c.chat_link AS chatLink, c.indexable, c.related_articles AS relatedArticles, c.show_author AS showAuthor, c.revision, w.slug AS workspaceSlug,
    c.font, c.footer_links AS footerLinks, c.logo_content IS NOT NULL AS hasLogo,
    c.analytics_consent AS analyticsConsent, c.analytics_message AS analyticsMessage`;
  const fromCenters = ' FROM kb_centers c JOIN workspaces w ON w.id = c.workspace_id';
  const centers = db.prepare('SELECT ' + centerColumns + fromCenters + ' WHERE c.workspace_id = ? ORDER BY c.id');
  const centerById = db.prepare('SELECT ' + centerColumns + fromCenters + ' WHERE c.workspace_id = ? AND c.id = ?');
  const centerBySlug = db.prepare('SELECT ' + centerColumns + fromCenters + ' WHERE w.slug = ? AND c.slug = ? AND c.enabled = 1');
  const addCenter = db.prepare(`INSERT INTO kb_centers
    (workspace_id, slug, name, heading, description, theme, languages, enabled, chat_link, indexable, related_articles, show_author, font, footer_links,
      analytics_consent, analytics_message)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const updateCenter = db.prepare(`UPDATE kb_centers SET name = ?, heading = ?, description = ?, theme = ?, languages = ?,
    enabled = ?, chat_link = ?, indexable = ?, related_articles = ?, show_author = ?, font = ?, footer_links = ?,
    analytics_consent = ?, analytics_message = ?,
    revision = revision + 1 WHERE workspace_id = ? AND id = ?`);
  const trackHelpView = db.prepare(`INSERT INTO kb_center_analytics(center_id,day,views) VALUES(?,?,1)
    ON CONFLICT(center_id,day) DO UPDATE SET views=views+1`);
  const consentedViews = db.prepare('SELECT coalesce(sum(views), 0) AS total FROM kb_center_analytics WHERE center_id=? AND day>=?');
  const updateLogo = db.prepare('UPDATE kb_centers SET logo_type = ?, logo_content = ? WHERE workspace_id = ? AND id = ?');
  const readLogo = db.prepare(`SELECT logo_type AS type, logo_content AS content, logo_key AS contentKey, logo_size AS contentSize,
    logo_sha256 AS contentSha256, enabled
    FROM kb_centers WHERE workspace_id = ? AND slug = ?`);
  const groupColumns = 'id, center_id AS centerId, parent_id AS parentId, name, description, position, translations';
  const groups = db.prepare('SELECT ' + groupColumns + ' FROM kb_groups WHERE workspace_id = ? ORDER BY position, name COLLATE NOCASE, id');
  const groupFor = db.prepare('SELECT ' + groupColumns + ' FROM kb_groups WHERE workspace_id = ? AND id = ?');
  const insertGroup = db.prepare(`INSERT INTO kb_groups (workspace_id, center_id, parent_id, name, description, position, translations)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`);
  const updateGroup = db.prepare(`UPDATE kb_groups SET parent_id = ?, name = ?, description = ?, position = ?, translations = ?
    WHERE workspace_id = ? AND id = ?`);
  const deleteGroup = db.prepare('DELETE FROM kb_groups WHERE workspace_id = ? AND id = ?');
  const groupInUse = db.prepare(`SELECT EXISTS(SELECT 1 FROM kb_groups WHERE parent_id = ?) OR
    EXISTS(SELECT 1 FROM kb_articles WHERE folder_id = ?) OR EXISTS(SELECT 1 FROM kb_placements WHERE collection_id = ?) AS used`);
  const articleColumns = 'a.id, a.kind, a.folder_id AS folderId, a.primary_locale AS primaryLocale, a.archived, a.revision, a.created_at AS createdAt, a.updated_at AS updatedAt, a.byline_id AS bylineId';
  const fromArticles = ' FROM kb_articles a';
  const articleTagRows = `FROM kb_article_tags x JOIN contact_tags k ON k.workspace_id = x.workspace_id AND k.id = x.tag_id`;
  const articleTags = db.prepare(`SELECT k.id, k.name, k.archived ${articleTagRows} WHERE x.article_id = ? ORDER BY k.name COLLATE NOCASE, k.id`);
  const unlinkTags = db.prepare('DELETE FROM kb_article_tags WHERE workspace_id = ? AND article_id = ?');
  const linkTag = db.prepare('INSERT INTO kb_article_tags(workspace_id, article_id, tag_id) VALUES (?, ?, ?)');
  const teammates = db.prepare(`SELECT u.id, u.name, COALESCE('w' || wa.revision, 'g' || ua.revision) AS avatarVersion
    FROM active_memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = m.workspace_id AND wa.user_id = u.id
    LEFT JOIN user_avatars ua ON ua.user_id = u.id
    WHERE m.workspace_id = ? AND m.seat = 'full' ORDER BY u.name COLLATE NOCASE, u.id`);
  const teammate = db.prepare("SELECT 1 FROM active_memberships WHERE workspace_id = ? AND user_id = ? AND seat = 'full'");
  const teammateRole = db.prepare("SELECT role FROM active_memberships WHERE workspace_id = ? AND user_id = ? AND seat = 'full'");
  const readAccess = db.prepare('SELECT access FROM kb_member_access WHERE workspace_id = ? AND user_id = ?');
  const listAccess = db.prepare(`SELECT u.id, u.name, COALESCE(a.access, 'publish') AS access
    FROM active_memberships m JOIN users u ON u.id = m.user_id
    LEFT JOIN kb_member_access a ON a.workspace_id = m.workspace_id AND a.user_id = m.user_id
    WHERE m.workspace_id = ? AND m.seat = 'full' AND m.role <> 'owner' ORDER BY u.name COLLATE NOCASE, u.id`);
  const storeAccess = db.prepare(`INSERT INTO kb_member_access(workspace_id, user_id, access) VALUES (?, ?, ?)
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET access = excluded.access`);
  const setByline = db.prepare('UPDATE kb_articles SET byline_id = ? WHERE workspace_id = ? AND id = ?');
  const articleFor = db.prepare('SELECT ' + articleColumns + ', u.name AS author, e.name AS editor, b.name AS bylineName' + fromArticles +
    ' JOIN users u ON u.id = a.author_id JOIN users e ON e.id = a.editor_id LEFT JOIN users b ON b.id = a.byline_id WHERE a.workspace_id = ? AND a.id = ?');
  const listArticles = db.prepare(`SELECT ${articleColumns}, t.title, t.description, a.author_id AS authorId, u.name AS author,
    COALESCE('w' || wa.revision, 'g' || ua.revision) AS authorAvatarVersion,
    (SELECT json_group_array(locale) FROM kb_translations x WHERE x.article_id = a.id) AS locales,
    (SELECT json_group_array(k.id) ${articleTagRows} WHERE x.article_id = a.id) AS tagIds,
    (SELECT json_group_array(center_id) FROM kb_placements p WHERE p.article_id = a.id) AS centerIds,
    (SELECT json_group_array(json_object('centerId', p.center_id, 'collectionId', p.collection_id, 'position', p.position))
      FROM kb_placements p WHERE p.article_id = a.id) AS placements,
    (SELECT COUNT(*) FROM kb_translations x WHERE x.article_id = a.id AND x.published_at IS NOT NULL) AS publishedCount,
    (SELECT MIN(due_at) FROM kb_publication_jobs j WHERE j.article_id = a.id AND j.error IS NULL) AS scheduledAt,
    EXISTS(SELECT 1 FROM kb_translations x WHERE x.article_id = a.id AND x.published_at IS NOT NULL AND
      (x.published_title <> x.title OR x.published_description <> x.description OR x.published_body <> x.body OR
       x.published_byline_id IS NOT a.byline_id)) AS dirty,
    (SELECT COALESCE(SUM(views), 0) FROM kb_views v WHERE v.article_id = a.id) AS views
    ${fromArticles} JOIN users u ON u.id = a.author_id
    LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = a.workspace_id AND wa.user_id = COALESCE(a.byline_id, a.author_id)
    LEFT JOIN user_avatars ua ON ua.user_id = COALESCE(a.byline_id, a.author_id)
    LEFT JOIN kb_translations t ON t.article_id = a.id AND t.locale = a.primary_locale
    WHERE a.workspace_id = ? ORDER BY a.updated_at DESC, a.id DESC`);
  const searchText = db.prepare(`SELECT t.article_id AS id, t.title, t.description, t.body
    FROM kb_translations t JOIN kb_articles a ON a.id = t.article_id WHERE a.workspace_id = ?
      AND (? IS NULL OR t.locale = ?)
      AND (? IS NULL OR a.author_id = ?)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM kb_placements p WHERE p.article_id = a.id AND p.center_id = ?))
      AND (? IS NULL OR EXISTS (SELECT 1 FROM kb_article_tags x WHERE x.article_id = a.id AND x.tag_id = ?))`);
  const articleTexts = db.prepare(`SELECT locale, title, description, body, published_at AS publishedAt,
    published_title AS publishedTitle, published_description AS publishedDescription, published_body AS publishedBody
    FROM kb_translations WHERE article_id = ? ORDER BY locale`);
  const articleLinks = db.prepare(`SELECT center_id AS centerId, collection_id AS collectionId, position FROM kb_placements WHERE article_id = ? ORDER BY center_id`);
  const collectionArticles = db.prepare(`SELECT p.article_id AS id, p.position, a.folder_id AS folderId, a.archived
    FROM kb_placements p JOIN kb_articles a ON a.id = p.article_id
    LEFT JOIN kb_translations t ON t.article_id = p.article_id AND t.locale = a.primary_locale
    WHERE p.workspace_id = ? AND p.center_id = ? AND p.collection_id = ?
    ORDER BY p.position, t.title COLLATE NOCASE, p.article_id`);
  const updatePlacement = db.prepare(`UPDATE kb_placements SET collection_id = ?, position = ?
    WHERE workspace_id = ? AND article_id = ? AND center_id = ?`);
  const addArticle = db.prepare(`INSERT INTO kb_articles (workspace_id, author_id, editor_id, folder_id, kind, primary_locale, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, revision`);
  const bumpArticle = db.prepare(`UPDATE kb_articles SET folder_id = ?, editor_id = ?, updated_at = ?, archived = ?, revision = revision + 1
    WHERE workspace_id = ? AND id = ? RETURNING id, revision`);
  const saveDraft = db.prepare(`INSERT INTO kb_translations (article_id, locale, title, description, body) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(article_id, locale) DO UPDATE SET title = excluded.title, description = excluded.description, body = excluded.body`);
  const publish = db.prepare(`UPDATE kb_translations SET published_title = title, published_description = description, published_body = body,
    published_byline_id = ?, published_at = ? WHERE article_id = ? AND locale = ?`);
  const unpublish = db.prepare(`UPDATE kb_translations SET published_at = NULL, published_title = NULL, published_description = NULL,
    published_body = NULL, published_byline_id = NULL WHERE article_id = ? AND locale = ?`);
  const publishSnapshot = db.prepare(`UPDATE kb_translations SET published_title = ?, published_description = ?, published_body = ?,
    published_byline_id = ?, published_at = ? WHERE article_id = ? AND locale = ?`);
  const listPublications = db.prepare(`SELECT locale, due_at AS dueAt, error, json_extract(snapshot, '$.placements') AS placements
    FROM kb_publication_jobs WHERE article_id = ? ORDER BY due_at`);
  const queuePublication = db.prepare(`INSERT INTO kb_publication_jobs(workspace_id, article_id, locale, editor_id, due_at, snapshot)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(article_id, locale) DO UPDATE SET editor_id = excluded.editor_id,
      due_at = excluded.due_at, snapshot = excluded.snapshot, error = NULL`);
  const cancelPublication = db.prepare('DELETE FROM kb_publication_jobs WHERE article_id = ? AND locale = ?');
  const cancelArticlePublications = db.prepare('DELETE FROM kb_publication_jobs WHERE article_id = ?');
  const duePublications = db.prepare(`SELECT workspace_id AS workspace, article_id AS id, locale, editor_id AS editor, snapshot
    FROM kb_publication_jobs WHERE error IS NULL AND due_at <= ? ORDER BY due_at, article_id, locale LIMIT 50`);
  const failPublication = db.prepare('UPDATE kb_publication_jobs SET error = ? WHERE article_id = ? AND locale = ?');
  const deleteLinks = db.prepare('DELETE FROM kb_placements WHERE workspace_id = ? AND article_id = ?');
  const addLink = db.prepare(`INSERT INTO kb_placements (workspace_id, article_id, center_id, collection_id, position)
    VALUES (?, ?, ?, ?, ?)`);
  const addRevision = db.prepare(`INSERT INTO kb_article_revisions (article_id, revision, locale, editor_id, action, title, description, body, saved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const history = db.prepare(`SELECT r.revision, r.locale, r.title, r.saved_at AS savedAt, r.action, u.name AS editor
    FROM kb_article_revisions r JOIN users u ON u.id = r.editor_id WHERE r.article_id = ? ORDER BY r.revision DESC LIMIT 50`);
  const revisionFor = db.prepare('SELECT title, description, body, locale FROM kb_article_revisions WHERE article_id = ? AND revision = ?');

  const publicColumns = `a.id, p.collection_id AS collectionId, p.position, t.locale, t.published_title AS title,
    t.published_description AS description, t.published_body AS body, t.published_at AS publishedAt,
    COALESCE(t.published_byline_id, a.author_id) AS bylineId,
    (SELECT u.name FROM users u WHERE u.id = COALESCE(t.published_byline_id, a.author_id)) AS byline,
    (SELECT COALESCE('w' || wa.revision, 'g' || ua.revision) FROM users u
      LEFT JOIN workspace_user_avatars wa ON wa.workspace_id = a.workspace_id AND wa.user_id = u.id
      LEFT JOIN user_avatars ua ON ua.user_id = u.id
      WHERE u.id = COALESCE(t.published_byline_id, a.author_id)) AS bylineAvatarVersion`;
  const publicFrom = ` FROM kb_placements p JOIN kb_articles a ON a.id = p.article_id
    JOIN kb_translations t ON t.article_id = a.id
    WHERE p.center_id = ? AND a.kind = 'public' AND a.archived = 0 AND t.published_at IS NOT NULL AND t.locale = ?`;
  const publicArticle = db.prepare('SELECT ' + publicColumns + publicFrom + ' AND a.id = ?');
  const visibleArticles = db.prepare('SELECT ' + publicColumns + publicFrom + ' AND p.collection_id IS NOT NULL ORDER BY p.position, t.published_title COLLATE NOCASE, a.id');
  const redirectTargets = db.prepare(`SELECT t.article_id AS id, t.published_title AS title
    FROM kb_placements p JOIN kb_articles a ON a.id = p.article_id JOIN kb_translations t ON t.article_id = a.id
    WHERE p.center_id = ? AND a.kind = 'public' AND a.archived = 0 AND t.published_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM json_each(?) WHERE value = t.locale)
    ORDER BY t.locale <> a.primary_locale, t.published_title COLLATE NOCASE, t.article_id`);
  const redirects = db.prepare('SELECT id, source_path AS source, article_id AS articleId FROM kb_redirects WHERE center_id = ? ORDER BY source_path');
  const redirectAt = db.prepare('SELECT id, article_id AS articleId FROM kb_redirects WHERE center_id = ? AND source_path = ?');
  const collectionRedirectAt = db.prepare('SELECT id, collection_id AS collectionId FROM kb_collection_redirects WHERE center_id = ? AND source_path = ?');
  const addRedirect = db.prepare(`INSERT INTO kb_redirects(workspace_id, center_id, source_path, article_id)
    VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id`);
  const updateRedirect = db.prepare('UPDATE kb_redirects SET source_path = ?, article_id = ? WHERE center_id = ? AND id = ? RETURNING id');
  const deleteRedirect = db.prepare('DELETE FROM kb_redirects WHERE center_id = ? AND id = ?');
  const shareable = db.prepare(`SELECT a.id, a.primary_locale AS primaryLocale, c.slug, c.id AS centerId, c.languages,
    t.locale, t.published_title AS title, t.published_description AS description, t.published_body AS body
    FROM kb_articles a JOIN kb_placements p ON p.article_id = a.id
    JOIN kb_centers c ON c.id = p.center_id AND c.enabled = 1 JOIN kb_translations t ON t.article_id = a.id
    WHERE a.workspace_id = ? AND a.kind = 'public' AND a.archived = 0 AND t.published_at IS NOT NULL
    ORDER BY t.published_title COLLATE NOCASE, a.id, c.id, t.locale`);
  const articleImages = db.prepare('SELECT COUNT(*) AS count FROM kb_images WHERE article_id = ?');
  const insertImage = db.prepare('INSERT INTO kb_images(id, article_id, type, content) VALUES (?, ?, ?, ?)');
  const imageProjection = `i.type, a.workspace_id AS workspaceId, a.id AS articleId,
    a.kind = 'public' AND a.archived = 0 AND EXISTS (
      SELECT 1 FROM kb_translations t JOIN kb_placements p ON t.article_id = p.article_id JOIN kb_centers c ON c.id = p.center_id
      WHERE t.article_id = a.id AND t.published_at IS NOT NULL AND c.enabled = 1
      AND ($center IS NULL OR c.id = $center)
      AND EXISTS(SELECT 1 FROM json_each(c.languages) l WHERE l.value = t.locale)
      AND (instr(t.published_body, '/help/media/' || i.id || ')') > 0 OR
        instr(t.published_body, 'src="/help/media/' || i.id || '"') > 0)
    ) AS public FROM kb_images i JOIN kb_articles a ON a.id = i.article_id WHERE i.id = $token`;
  // A moved image comes back with its file store key instead of its bytes (file-store.mjs).
  const imageRecord = db.prepare('SELECT i.content, i.content_key AS contentKey, i.content_size AS contentSize, ' + imageProjection);
  const imageMetadata = db.prepare('SELECT ' + imageProjection);
  const trackView = db.prepare(`INSERT INTO kb_views(article_id, center_id, locale, day, views) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(article_id, center_id, locale, day) DO UPDATE SET views = views + 1`);
  const trackVote = db.prepare(`INSERT INTO kb_votes(article_id, center_id, locale, voter, reaction, voted_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(article_id, center_id, locale, voter) DO UPDATE SET reaction = excluded.reaction, voted_at = excluded.voted_at`);
  const trackSearch = db.prepare(`INSERT INTO kb_searches(center_id, locale, day, term, searches, misses) VALUES (?, ?, ?, ?, 1, ?)
    ON CONFLICT(center_id, locale, day, term) DO UPDATE SET searches = searches + 1, misses = misses + excluded.misses`);
  const views = db.prepare(`SELECT COALESCE(SUM(v.views), 0) AS views FROM kb_views v JOIN kb_articles a ON a.id = v.article_id
    WHERE a.workspace_id = ? AND (? IS NULL OR a.id = ?) AND v.day >= ?`);
  const votes = db.prepare(`SELECT COUNT(*) AS votes, COUNT(*) FILTER (WHERE v.reaction = 'positive') AS helpful,
    COUNT(*) FILTER (WHERE v.reaction = 'neutral') AS neutral, COUNT(*) FILTER (WHERE v.reaction = 'negative') AS negative
    FROM kb_votes v JOIN kb_articles a ON a.id = v.article_id
    WHERE a.workspace_id = ? AND (? IS NULL OR a.id = ?) AND v.voted_at >= ?`);
  const searches = db.prepare(`SELECT s.term, SUM(s.searches) AS searches, SUM(s.misses) AS misses
    FROM kb_searches s JOIN kb_centers c ON c.id = s.center_id WHERE c.workspace_id = ? AND s.day >= ?
    GROUP BY s.term ORDER BY misses DESC, searches DESC, term LIMIT 30`);

  const unpackCenter = row => row && ({
    ...row, enabled: Boolean(row.enabled), chatLink: Boolean(row.chatLink),
    indexable: Boolean(row.indexable), relatedArticles: Boolean(row.relatedArticles), showAuthor: Boolean(row.showAuthor),
    languages: JSON.parse(row.languages), footerLinks: JSON.parse(row.footerLinks), hasLogo: Boolean(row.hasLogo),
    analyticsConsent: Boolean(row.analyticsConsent),
  });
  const unpackGroup = row => ({ ...row, translations: JSON.parse(row.translations) });
  const sources = openKnowledgeSources(db, transaction, { writeGroup, writeArticle, article,
    getCenter: async (workspace, id) => {
      const row = await centerById.get(workspace, id);
      return row && unpackCenter(row);
    },
  });

  async function catalog(workspace) {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    return { centers: (await mapInOrder((await centers.all(workspace)), async row => ({ ...unpackCenter(row), analyticsViews: (await consentedViews.get(row.id, since)).total }))),
      groups: (await groups.all(workspace)).map(unpackGroup),
      audiences: (await audienceOptions(workspace)).map(({ id, name }) => ({ id, name })),
      tags: await tags.list(workspace),
      teammates: (await teammates.all(workspace)).map(({ avatarVersion, ...member }) => {
        const avatarUrl = workspaceAvatarUrl(workspace, member.id, avatarVersion);
        return avatarUrl ? { ...member, avatarUrl } : member;
      }),
      articles: (await listArticles.all(workspace)).map(({ authorAvatarVersion, ...row }) => {
        const authorAvatarUrl = workspaceAvatarUrl(workspace, row.bylineId || row.authorId, authorAvatarVersion);
        return {
          ...row, ...(authorAvatarUrl && { authorAvatarUrl }),
          centerIds: JSON.parse(row.centerIds), placements: JSON.parse(row.placements),
          locales: JSON.parse(row.locales), tagIds: JSON.parse(row.tagIds),
        };
      }) };
  }

  async function access(workspace, user) {
    if (workspace.role === 'owner') return 'publish';
    return (await readAccess.get(workspace.id, user))?.access || 'publish';
  }

  async function saveAccess(workspace, payload) {
    if (!object(payload) || !Number.isSafeInteger(payload.userId) || payload.userId < 1 ||
        !['view', 'edit', 'publish'].includes(payload.access))
      fail(400, 'Choose a teammate and Knowledge access level.');
    return transaction(async () => {
      if ((await teammateRole.get(workspace, payload.userId))?.role !== 'member') fail(404, 'Choose a workspace member.');
      await storeAccess.run(workspace, payload.userId, payload.access);
      return { members: await listAccess.all(workspace) };
    });
  }

  async function search(workspace, query, { language = null, authorId = null, centerId = null, tagId = null } = {}) {
    if (language) localeOf(language);
    if ([authorId, centerId, tagId].some(id => id !== null && (!Number.isSafeInteger(id) || id < 1))) fail(400, 'Choose valid article filters.');
    const quoted = [];
    const words = [];
    const normalize = value => value.trim().toLowerCase().replace(/\s+/g, ' ');
    for (const [, phrase, word] of text(query, 150, 'a search term').matchAll(/"([^"]+)"|([^\s"]+)/g)) {
      if (phrase?.trim()) quoted.push(normalize(phrase));
      if (word) words.push(normalize(word));
    }
    const matches = (await searchText.all(workspace, language, language, authorId, authorId, centerId, centerId, tagId, tagId)).filter(({ title, description, body }) => {
      if (!quoted.length && !words.length) return true;
      const fields = [title, description, articleSearchText(body, quoted.length > 0)].map(normalize);
      const contains = term => fields.some(field => field.includes(term));
      return quoted.every(contains) && (!words.length || words.some(contains));
    });
    return { ids: [...new Set(matches.map(row => row.id))] };
  }

  async function saveCenter(workspace, id, payload) {
    return transaction(async () => {
      const previous = id === undefined ? null : (await centerById.get(workspace, id));
      if (id !== undefined && !previous) fail(404, 'Help Center not found.');
      if (previous) assertRevision(previous, payload.revision);
      const name = text(payload.name, 100, 'a Help Center name', true);
      const heading = text(payload.heading, 110, 'a heading', true);
      const description = text(payload.description, 400, 'a description');
      const requestedTheme = payload.theme ?? previous?.theme ?? 'indigo';
      const theme = typeof requestedTheme === 'string' && Object.hasOwn(helpThemes, requestedTheme)
        ? requestedTheme : helpCustomColor(requestedTheme);
      if (!theme || !csvLocales(payload.languages) ||
          typeof payload.enabled !== 'boolean' || typeof payload.chatLink !== 'boolean' ||
          (payload.indexable !== undefined && typeof payload.indexable !== 'boolean') ||
          (payload.analyticsConsent !== undefined && typeof payload.analyticsConsent !== 'boolean') ||
          (payload.relatedArticles !== undefined && typeof payload.relatedArticles !== 'boolean') ||
          (payload.showAuthor !== undefined && typeof payload.showAuthor !== 'boolean'))
        fail(400, 'Check the Help Center settings.');
      const indexable = payload.indexable ?? (previous ? Boolean(previous.indexable) : true);
      const relatedArticles = payload.relatedArticles ?? Boolean(previous?.relatedArticles);
      const showAuthor = payload.showAuthor ?? Boolean(previous?.showAuthor);
      const analyticsConsent = payload.analyticsConsent ?? Boolean(previous?.analyticsConsent);
      const analyticsMessage = text(payload.analyticsMessage ?? previous?.analyticsMessage, 280, 'a consent message');
      const font = payload.font ?? previous?.font ?? 'system';
      if (!Object.hasOwn(helpFonts, font)) fail(400, 'Choose a supported Help Center font.');
      const links = payload.footerLinks ?? JSON.parse(previous?.footerLinks ?? '[]');
      if (!Array.isArray(links) || links.length > 8) fail(400, 'Choose up to eight footer links.');
      const footerLinks = links.map(link => {
        if (!object(link)) fail(400, 'Choose a label and address for each footer link.');
        const href = webLink(text(link.href, 1200, 'a footer link address', true));
        if (!href) fail(400, 'Use a Help Center link or an http or https address.');
        return { label: text(link.label, 80, 'a footer link label', true), href };
      });
      if (payload.logo !== undefined && payload.logo !== null && !object(payload.logo)) fail(400, 'Choose a valid logo image.');
      const logo = payload.logo ? imageBytes(payload.logo) : null;
      const args = [name, heading, description, theme, JSON.stringify([...new Set(payload.languages)]),
        Number(payload.enabled), Number(payload.chatLink), Number(indexable), Number(relatedArticles), Number(showAuthor), font, JSON.stringify(footerLinks),
        Number(analyticsConsent), analyticsMessage];
      if (previous) await updateCenter.run(...args, workspace, id);
      else {
        const slug = text(payload.slug, 50, 'a Help Center address', true);
        if (!slugPattern.test(slug)) fail(400, 'Use lowercase letters, numbers, and hyphens for the address.');
        const row = await addCenter.get(workspace, slug, ...args);
        if (!row) fail(409, 'A Help Center already uses this address.');
        id = row.id;
      }
      if (payload.logo !== undefined) await updateLogo.run(payload.logo?.type ?? null, logo, workspace, id);
      return unpackCenter(await centerById.get(workspace, id));
    });
  }

  async function saveGroup(workspace, id, payload) {
    return transaction(async () => writeGroup(workspace, id, payload));
  }

  async function writeGroup(workspace, id, payload) { return transaction(async () => {
    const previous = id === undefined ? null : (await groupFor.get(workspace, id));
    if (id !== undefined && !previous) fail(404, 'This folder or collection is unavailable.');
    const center = previous ? previous.centerId : payload.centerId ?? null;
    if (center !== null && !(await centerById.get(workspace, typeof center === 'number' ? center : -1))) fail(400, 'Choose a Help Center in this workspace.');
    const parent = payload.parentId ?? null;
    if ((previous && (await sources.folderOwner(workspace, id))) || (parent !== null && (await sources.folderOwner(workspace, parent))))
      fail(409, 'Manage this folder from its Knowledge source.');
    const position = payload.position ?? 0;
    if (!Number.isSafeInteger(position) || position < 0 || position > 10000) fail(400, 'Enter an order from 0 to 10,000.');
    const name = text(payload.name, 100, 'a name', true);
    const description = text(payload.description, 360, 'a description');
    const rawTranslations = payload.translations ?? {};
    if (!object(rawTranslations) || Object.keys(rawTranslations).length > 12) fail(400, 'Enter valid translations.');
    const translations = Object.fromEntries(Object.entries(rawTranslations).map(([locale, entry]) => {
      if (!object(entry)) fail(400, 'Enter a translated name and description.');
      return [localeOf(locale), { name: text(entry.name, 100, 'a translated name', true),
        description: text(entry.description, 360, 'a translated description') }];
    }));
    const all = await groups.all(workspace);
    const maxDepth = center === null ? 10 : 3;
    function depth(key) {
      let current = key;
      let total = 0;
      while (current !== null) {
        const node = all.find(row => sameNumber(current, row.id));
        if (!node || node.centerId !== center || node.id === id || total >= maxDepth)
          fail(400, 'Choose a parent within the same tree and keep nesting within ' + maxDepth + ' levels.');
        current = node.parentId;
        total++;
      }
      return total;
    }
    function descendants(key) {
      const children = all.filter(row => row.parentId === key);
      return children.length ? 1 + Math.max(...children.map(child => descendants(child.id))) : 0;
    }
    if (depth(parent) + 1 + (previous ? descendants(id) : 0) > maxDepth)
      fail(400, 'Move the parent or its subfolders to keep the tree within ' + maxDepth + ' levels.');
    const values = [parent, name, description, position, JSON.stringify(translations)];
    if (previous) await updateGroup.run(...values, workspace, id);
    else id = (await insertGroup.get(workspace, center, ...values)).id;
    return unpackGroup(await groupFor.get(workspace, id));
  }); }

  async function removeGroup(workspace, id) {
    return transaction(async () => {
      if (!(await groupFor.get(workspace, id))) fail(404, 'This folder or collection is unavailable.');
      if ((await sources.folderOwner(workspace, id))) fail(409, 'Manage this folder from its Knowledge source.');
      if ((await groupInUse.get(id, id, id)).used) fail(409, 'Move the articles and subgroups before deleting this item.');
      await deleteGroup.run(workspace, id);
      return { deleted: id };
    });
  }

  async function article(workspace, id) {
    const entry = await articleFor.get(workspace, id);
    if (!entry) fail(404, 'Article not found.');
    const placements = await articleLinks.all(id);
    const centerId = placements[0]?.centerId ?? null;
    const translations = (await mapInOrder((await articleTexts.all(id)), async row => ({
      ...row, resolvedBody: await tools.resolve(workspace, centerId, row.locale, row.body),
      resolvedPublishedBody: await tools.resolve(workspace, centerId, row.locale, row.publishedBody),
    })));
    const source = await sources.articleOwner(workspace, id);
    return { ...entry, ...(source && { managedSource: source.name }), audience: await audience(workspace, id), tags: await articleTags.all(id), translations, placements,
      history: await history.all(id), publications: (await listPublications.all(id)).map(job => ({ ...job, placements: JSON.parse(job.placements) })) };
  }

  async function moveToFolder(workspace, user, payload) {
    const { folderId = null, articles } = object(payload) ? payload : {};
    if (folderId !== null && (!Number.isSafeInteger(folderId) || (await groupFor.get(workspace, folderId))?.centerId !== null))
      fail(400, 'Choose a knowledge folder in this workspace.');
    if (!Array.isArray(articles) || articles.length < 1 || articles.length > 500 ||
        new Set(articles.map(record => record?.id)).size !== articles.length ||
        articles.some(record => !Number.isSafeInteger(record?.id) || record.id < 1))
      fail(400, 'Choose up to 500 different articles.');
    return transaction(async () => {
      if (folderId !== null && (await sources.folderOwner(workspace, folderId))) fail(409, 'This folder belongs to a managed Knowledge source.');
      const now = dateNow();
      let moved = 0;
      for (const { id, revision } of articles) {
        const record = await articleFor.get(workspace, id);
        if (!record) fail(404, 'An article is no longer available.');
        if ((await sources.articleOwner(workspace, id))) fail(409, 'Refresh this article from its Knowledge source.');
        assertRevision(record, revision);
        if (record.folderId === folderId) continue;
        await bumpArticle.get(folderId, user, now, record.archived, workspace, id);
        moved++;
      }
      return { moved };
    });
  }

  async function moveCollectionArticle(workspace, user, payload) {
    const { id, centerId, collectionId, beforeId = null, revision } = object(payload) ? payload : {};
    if ([id, centerId, collectionId, beforeId ?? id].some(value => !Number.isSafeInteger(value) || value < 1) || beforeId === id)
      fail(400, 'Choose a valid article and Help Center collection.');
    return transaction(async () => {
      if ((await groupFor.get(workspace, collectionId))?.centerId !== centerId) fail(400, 'Choose a collection in the same Help Center.');
      const record = await articleFor.get(workspace, id);
      if (!record) fail(404, 'Article not found.');
      assertRevision(record, revision);
      const current = (await articleLinks.all(id)).find(placement => placement.centerId === centerId);
      if (!current?.collectionId) fail(404, 'This article is no longer in this Help Center collection.');
      const siblings = (await collectionArticles.all(workspace, centerId, collectionId)).filter(sibling => sibling.id !== id);
      const beforeIndex = beforeId === null ? siblings.length : siblings.findIndex(sibling => sibling.id === beforeId);
      if (beforeIndex < 0) fail(409, 'The destination changed. Choose the new article order.');
      if (siblings.length > 10000) fail(400, 'This collection cannot hold more articles.');
      siblings.splice(beforeIndex, 0, { ...record, position: current.collectionId === collectionId ? current.position : null });
      const now = dateNow();
      for (const [position, sibling] of siblings.entries()) {
        if (sibling.position === position) continue;
        await updatePlacement.run(collectionId, position, workspace, sibling.id, centerId);
        await bumpArticle.get(sibling.folderId, user, now, sibling.archived, workspace, sibling.id);
      }
      return { moved: id };
    });
  }

  async function validatePlacements(workspace, kind, input = []) {
    if (!Array.isArray(input) || input.length > 20 || (kind === 'internal' && input.length)) fail(400, 'Choose placements for this public article.');
    const seen = new Set();
    return (await mapInOrder(input, async row => {
      if (!object(row)) fail(400, 'Choose a Help Center and optional collection.');
      const { centerId, collectionId = null, position = 0 } = row;
      const collection = collectionId !== null && Number.isSafeInteger(collectionId) && (await groupFor.get(workspace, collectionId));
      if (!Number.isSafeInteger(centerId) || !(await centerById.get(workspace, centerId)) || seen.has(centerId) ||
          (collectionId !== null && collection?.centerId !== centerId) || !Number.isSafeInteger(position) || position < 0 || position > 10000)
        fail(400, 'Choose one placement per Help Center and an order from 0 to 10,000.');
      seen.add(centerId);
      return { centerId, collectionId, position };
    }));
  }

  async function assertPublishable(workspace, placements, locale) {
    if (!(await someInOrder(placements, async item => unpackCenter(await centerById.get(workspace, item.centerId)).languages.includes(locale))))
      fail(400, 'Add the article to a Help Center that supports this language.');
  }

  async function writePlacements(workspace, id, placements) { return transaction(async () => {
    await deleteLinks.run(workspace, id);
    for (const entry of placements) await addLink.run(workspace, id, entry.centerId, entry.collectionId, entry.position);
  }); }

  async function saveArticle(workspace, user, id, payload) {
    return transaction(async () => writeArticle(workspace, user, id, payload));
  }

  async function writeArticle(workspace, user, id, payload, sourceId) { return transaction(async () => {
    const existing = id === undefined ? null : (await article(workspace, id));
    if (existing?.managedSource && (await sources.articleOwner(workspace, id))?.id !== sourceId)
      fail(409, 'Refresh this article from its Knowledge source.');
    if (existing) assertRevision(existing, payload.revision);
    const { action = 'save' } = payload;
    const writing = ['save', 'publish', 'schedule'].includes(action);
    const releasing = action === 'publish' || action === 'schedule';
    if ((!writing && !['unpublish', 'archive', 'restore', 'restore_revision', 'cancel_schedule'].includes(action)) ||
        (!existing && !writing)) fail(400, 'Choose an available article action.');
    const kind = existing?.kind ?? payload.kind;
    if (!['internal', 'public'].includes(kind)) fail(400, 'Choose a public or internal article.');
    if (Object.hasOwn(payload, 'audience') && (kind !== 'public' ||
        (!['everyone', 'signed-in'].includes(payload.audience) && !(await audienceOptions(workspace)).some(segment => segment.id === payload.audience))))
      fail(400, 'Choose a Help Center audience from this workspace.');
    if (action === 'schedule' && (kind !== 'public' || !Number.isSafeInteger(payload.dueAt) ||
        payload.dueAt <= Date.now() || !Number.isFinite(new Date(payload.dueAt).getTime())))
      fail(400, 'Choose a future publication time for this public article.');
    const bylineId = Object.hasOwn(payload, 'bylineId') ? payload.bylineId : existing?.bylineId ?? null;
    if (bylineId !== null && kind !== 'public') fail(400, 'Public bylines are available on public articles.');
    if (Object.hasOwn(payload, 'bylineId') && bylineId !== null &&
        (!Number.isSafeInteger(bylineId) || bylineId < 1 || (bylineId !== existing?.bylineId && !(await teammate.get(workspace, bylineId)))))
      fail(400, 'Choose a teammate from this workspace.');
    if (payload.tags !== undefined && (!Array.isArray(payload.tags) || payload.tags.length > 40))
      fail(400, 'Choose up to 40 tags.');
    const folder = Object.hasOwn(payload, 'folderId') ? payload.folderId : existing?.folderId ?? null;
    if (folder !== null && (!Number.isSafeInteger(folder) || (await groupFor.get(workspace, folder))?.centerId !== null))
      fail(400, 'Choose a knowledge folder in this workspace.');
    if (folder !== null && (await sources.folderOwner(workspace, folder)) !== sourceId)
      fail(409, 'This folder belongs to a managed Knowledge source.');
    const placements = await validatePlacements(workspace, kind, payload.placements ?? (await existing?.placements));
    const savedRevision = action === 'restore_revision' && Number.isSafeInteger(payload.sourceRevision)
      ? (await revisionFor.get(id, payload.sourceRevision)) : null;
    if (action === 'restore_revision' && !savedRevision) fail(404, 'Article version not found.');
    const locale = localeOf(savedRevision?.locale ?? payload.locale ?? existing?.primaryLocale ?? 'en');
    const oldText = existing?.translations.find(item => item.locale === locale);
    const archived = action === 'archive' || (action !== 'restore' && Boolean(existing?.archived));
    if (archived && releasing) fail(409, 'Restore the article before publishing.');
    if (releasing && kind === 'public') await assertPublishable(workspace, placements, locale);
    if (action === 'cancel_schedule' && !existing.publications.some(job => job.locale === locale))
      fail(404, 'Scheduled publication not found.');
    const content = writing ? payload : savedRevision || oldText || existing?.translations[0];
    const title = text(content?.title, 180, 'an article title', true);
    const description = text(content?.description, 500, 'an article summary');
    const body = text(sanitizeArticleBody(text(content?.body, 24000, 'article content')), 24000, 'article content', releasing);
    if (!oldText && action === 'unpublish') fail(404, 'This translation is unavailable.');
    const now = dateNow();
    const saved = existing ? (await bumpArticle.get(folder, user, now, Number(archived), workspace, id)) :
      (await addArticle.get(workspace, user, user, folder, kind, locale, now, now));
    id = saved.id;
    if (writing && Object.hasOwn(payload, 'audience')) {
      if (payload.audience === 'everyone') await openAudience.run(workspace, id);
      else await setAudience.run(workspace, id, payload.audience);
    }
    if (writing) {
      if (Object.hasOwn(payload, 'bylineId')) await setByline.run(bylineId, workspace, id);
      if (payload.tags !== undefined) {
        const names = payload.tags.map(name => text(name, 300, 'a tag name', true));
        const canonical = await tags.normalize(workspace, names, (await existing?.tags).map(tag => tag.name));
        await unlinkTags.run(workspace, id);
        for (const name of canonical) await linkTag.run(workspace, id, (await tags.byName(workspace, name)).id);
      }
    }
    if (writing || action === 'restore_revision') {
      const translations = existing?.translations || [];
      if (!translations.some(entry => entry.locale === locale) && translations.length >= 12)
        fail(400, 'Use up to 12 translations per article.');
      await saveDraft.run(id, locale, title, description, body);
    }
    if (action === 'publish') await publish.run(bylineId, now, id, locale);
    if (action === 'unpublish') await unpublish.run(id, locale);
    if (action === 'schedule') await queuePublication.run(workspace, id, locale, user, payload.dueAt,
      JSON.stringify({ title, description, body, bylineId, placements }));
    if (['publish', 'unpublish', 'cancel_schedule'].includes(action)) await cancelPublication.run(id, locale);
    if (action === 'archive') await cancelArticlePublications.run(id);
    if (kind === 'public' && (action === 'save' || action === 'publish')) await writePlacements(workspace, id, placements);
    await addRevision.run(id, saved.revision, locale, user, action, title, description, body, now);
    return article(workspace, id);
  }); }

  async function publishDue(now) {
    if (!(await duePublications.get(now))) return new Set();
    return transaction(async () => {
      const changed = new Set();
      const at = new Date(now).toISOString();
      for (const job of (await duePublications.all(now))) {
        const { workspace, id, locale, editor } = job;
        const { title, description, body, bylineId, placements } = JSON.parse(job.snapshot);
        const record = await articleFor.get(workspace, id);
        try {
          if (!record || record.archived) fail(400, 'Restore the article and schedule it again.');
          await validatePlacements(workspace, record.kind, placements);
          await assertPublishable(workspace, placements, locale);
        } catch (err) {
          if (err.status !== 400) throw err;
          await failPublication.run(err.message, id, locale);
          changed.add(workspace);
          continue;
        }
        const { revision } = await bumpArticle.get(record.folderId, editor, at, record.archived, workspace, id);
        await publishSnapshot.run(title, description, body, bylineId, at, id, locale);
        await writePlacements(workspace, id, placements);
        await addRevision.run(id, revision, locale, editor, 'publish', title, description, body, at);
        await cancelPublication.run(id, locale);
        changed.add(workspace);
      }
      return changed;
    });
  }

  async function share(workspace, query = '', publicOnly = false) {
    const words = text(query, 150, 'a search term').toLowerCase().split(/\s+/).filter(Boolean);
    const included = new Map();
    const rows = await shareable.all(workspace.id);
    const allowed = publicOnly ? await visibleIds(workspace.id, rows.map(row => row.id), null) : null;
    for (const row of rows) {
      if (!JSON.parse(row.languages).includes(row.locale)) continue;
      if (allowed && !allowed.has(Number(row.id))) continue;
      const searchable = (row.title + ' ' + row.description + ' ' + articleSearchText(await tools.resolve(workspace.id, row.centerId, row.locale, row.body))).toLowerCase();
      if (!words.every(word => searchable.includes(word))) continue;
      const key = row.id + ':' + row.locale;
      if (!included.has(key)) included.set(key, articleCard(workspace, row.slug, row));
    }
    return [...included.values()].slice(0, 60);
  }

  function articleCard(workspace, center, { id, locale, title, description }) {
    return { id, center, locale, title, description, path: helpPath(workspace.slug, center, { article: id, locale }) };
  }

  async function redirectSettings(workspace, centerId) {
    const center = await centerById.get(workspace.id, centerId);
    if (!center) fail(404, 'Help Center not found.');
    const targets = new Map();
    for (const target of (await redirectTargets.all(centerId, center.languages))) if (!targets.has(target.id)) targets.set(target.id, target);
    return { redirects: await redirects.all(centerId), targets: [...targets.values()] };
  }

  // origin is the installation's address; a source URL may also use one of its earlier addresses.
  async function saveRedirect(workspace, centerId, id, input, origin, earlierOrigins = []) {
    if (!object(input) || !Number.isSafeInteger(input.articleId) || input.articleId < 1)
      fail(400, 'Choose a published destination article.');
    return transaction(async () => {
      const center = await centerById.get(workspace.id, centerId);
      if (!center) fail(404, 'Help Center not found.');
      const root = helpPath(workspace.slug, center.slug);
      const source = URL.parse(text(input.source, 1500, 'a source URL', true), origin);
      const sourcePath = source?.pathname.replace(/\/$/, '');
      if (!source || (source.origin !== origin && !earlierOrigins.includes(source.origin)) || source.username || source.password || source.search || source.hash ||
          !sourcePath.startsWith(root + '/') || sourcePath.endsWith('/feedback'))
        fail(400, 'Enter an old article URL on this Help Center, without a query or fragment.');
      const published = (await someInOrder(JSON.parse(center.languages), lang => publicArticle.get(centerId, lang, input.articleId)));
      if (!published) fail(400, 'Choose a published destination article in this Help Center.');
      const canonical = /^\/(article|collection)\/(\d+)$/.exec(sourcePath.slice(root.length));
      if (canonical) {
        const sourceId = Number(canonical[2]);
        if (Number.isSafeInteger(sourceId) && (canonical[1] === 'article'
          ? (await someInOrder(JSON.parse(center.languages), lang => publicArticle.get(centerId, lang, sourceId)))
          : (await groupFor.get(workspace.id, sourceId))?.centerId === centerId))
          fail(400, 'The old URL is already in use by a published page.');
      }
      if (id === undefined) {
        if (!(await addRedirect.get(workspace.id, centerId, sourcePath, input.articleId))) fail(409, 'This old URL already redirects.');
      } else {
        const conflict = await redirectAt.get(centerId, sourcePath);
        if (conflict && conflict.id !== id) fail(409, 'This old URL already redirects.');
        if (!(await updateRedirect.get(sourcePath, input.articleId, centerId, id))) fail(404, 'Redirect not found.');
      }
      return redirectSettings(workspace, centerId);
    });
  }

  async function removeRedirect(workspace, centerId, id) { return transaction(async () => {
    if (!(await centerById.get(workspace.id, centerId)) || !(await deleteRedirect.run(centerId, id)).changes) fail(404, 'Redirect not found.');
    return redirectSettings(workspace, centerId);
  }); }

  async function legacyArticleRedirect(workspace, slug, source, language) {
    const center = unpackCenter(await centerBySlug.get(workspace.slug, slug));
    if (!center) return null;
    const cleaned = source.replace(/\/$/, '');
    const root = helpPath(workspace.slug, center.slug);
    const relative = cleaned.startsWith(root + '/') ? cleaned.slice(root.length) : '';
    const pathLocale = /^\/([a-z]{2,3}(?:-[a-z0-9]{2,8}){0,2})\//i.exec(relative)?.[1]?.toLowerCase() ?? null;
    const preferred = (language && center.languages.includes(language) ? language : null)
      ?? (pathLocale && center.languages.includes(pathLocale) ? pathLocale : null);
    const locales = preferred ? [preferred, ...center.languages.filter(locale => locale !== preferred)] : center.languages;
    const record = await redirectAt.get(center.id, cleaned);
    if (record) {
      const locale = (await findInOrder(locales, locale => publicArticle.get(center.id, locale, record.articleId)));
      if (!locale) return null;
      return helpPath(workspace.slug, center.slug, { article: record.articleId, locale });
    }
    const collection = await collectionRedirectAt.get(center.id, cleaned);
    if (collection && (await groupFor.get(workspace.id, collection.collectionId))?.centerId === center.id) {
      return helpPath(workspace.slug, center.slug, { collection: collection.collectionId, locale: locales[0] });
    }
    return null;
  }

  // Read in a snapshot, as publicContent is; the view is counted after it, unless record is false (see publicContent).
  async function sharedArticle(workspace, reference, options = {}) {
    const { record = true } = options;
    const { card, view } = await db.snapshot(() => readSharedArticle(workspace, reference, options));
    if (record && view) await trackView.run(...view);
    return card;
  }

  async function readSharedArticle(workspace, reference, { read = false, listed = false, viewer = null }) {
    const { id, center: slug, locale } = reference ?? {};
    if (!Number.isSafeInteger(id) || id < 1 || typeof slug !== 'string' || typeof locale !== 'string')
      fail(400, 'Choose a published Help Center article.');
    const center = unpackCenter(await centerBySlug.get(workspace.slug, slug));
    const entry = center?.languages.includes(locale) && (await publicArticle.get(center.id, locale, id));
    if (!entry || (listed && entry.collectionId === null) || (read && !(await visibleTo(workspace.id, entry.id, viewer))))
      fail(404, 'This article is no longer available.');
    const card = articleCard(workspace, center.slug, entry);
    if (!read) return { card };
    return { view: [id, center.id, locale, dateNow().slice(0, 10)],
      card: { ...card, body: await tools.resolve(workspace.id, center.id, locale, entry.body) } };
  }

  async function hub(workspace, slug, language, browserLanguages) {
    const center = unpackCenter(await centerBySlug.get(workspace.slug, slug));
    if (!center) fail(404, 'Help Center not found.');
    const locale = preferredHelpLocale(center.languages, language, browserLanguages);
    return { center, locale };
  }

  // Public pages read in a snapshot, which on Postgres doesn't wait for or hold the database's write lock (a search
  // reads every visible article). The view and search counts are written after it, each a single short write.
  // count: false is a lookup, not a page (no related articles, nothing counted). record: false serves the page in full
  // but leaves it out of the Help Center's views and searches: PlentyChat's own tooling, such as a deploy's load test.
  async function publicContent(workspace, slug, options = {}) {
    const { count = true, record = true } = options;
    const { result, view, search } = await db.snapshot(() => readPublicContent(workspace, slug, options));
    if (count && record && view) await trackView.run(...view);
    if (count && record && search) await trackSearch.run(...search);
    return result;
  }

  async function readPublicContent(workspace, slug, { language, browserLanguages, id, collection, query = '', count = true, viewer = null,
    publishedCollectionsOnly = false }) {
    const { center, locale } = await hub(workspace, slug, language, browserLanguages);
    const workspaceId = workspace.id;
    const resolve = async entry => ({ ...entry, body: await tools.resolve(workspaceId, center.id, entry.locale, entry.body) });
    const visibleEntries = async language => visibleAmong(workspaceId, await visibleArticles.all(center.id, language), viewer);
    if (id !== undefined) {
      const entry = (await publicArticle.get(center.id, locale, id)) || (await publicArticle.get(center.id, center.languages[0], id));
      if (!entry || !(await visibleTo(workspaceId, entry.id, viewer))) fail(404, 'Article not found.');
      const content = await resolve(entry);
      const related = count && center.relatedArticles ? relatedPublicArticles(content, (await mapInOrder((await visibleEntries(entry.locale)), resolve))) : [];
      return { view: [id, center.id, entry.locale, dateNow().slice(0, 10)], result: { center, locale: entry.locale, article: content, related,
        group: entry.collectionId ? unpackGroup(await groupFor.get(workspaceId, entry.collectionId)) : null } };
    }
    const publicGroups = (await groups.all(workspaceId)).filter(row => row.centerId === center.id).map(unpackGroup);
    if (collection && !publicGroups.some(group => group.id === collection)) fail(404, 'Collection not found.');
    const cleaned = text(query, 150, 'a search term');
    const words = new Set(cleaned.toLowerCase().split(/\s+/).filter(Boolean));
    const visible = await visibleEntries(locale);
    if (publishedCollectionsOnly && collection && !publishedCollection(collection, publicGroups, visible))
      fail(404, 'Collection not found.');
    const eligible = words.size ? rankPublicArticles((await mapInOrder(visible, resolve)), words) : visible;
    const search = cleaned && !/[@\d]{3,}|@/.test(cleaned)
      ? [center.id, locale, dateNow().slice(0, 10), cleaned.toLowerCase(), Number(!eligible.length)] : null;
    return { search, result: { center, locale, groups: publicGroups, articles: eligible.map(({ body, ...item }) => item), collection, query: cleaned } };
  }

  async function helpSpace(workspace, slug, { language, browserLanguages, collection, query, viewer, record }) {
    if (!slug) {
      const choices = (await centers.all(workspace.id)).filter(center => center.enabled);
      slug = (choices.find(center => center.slug === 'support') || choices[0])?.slug;
      if (!slug) return { center: null, breadcrumbs: [], collections: [], articles: [] };
    }
    const data = await publicContent(workspace, slug, { language, browserLanguages, collection, query, viewer, record });
    const { center, locale, groups, articles } = data;
    const groupMap = new Map(groups.map(group => [group.id, group]));
    const label = group => ({
      id: group.id,
      name: group.translations?.[locale]?.name || group.name,
      description: group.translations?.[locale]?.description || group.description,
    });
    const visible = new Set();
    for (const article of articles) {
      for (let id = article.collectionId; id && !visible.has(id); id = groupMap.get(id)?.parentId) visible.add(id);
    }
    const breadcrumbs = [];
    if (collection) {
      if (!visible.has(collection)) fail(404, 'Collection not found.');
      for (let id = collection; id; id = groupMap.get(id)?.parentId) breadcrumbs.unshift(label(groupMap.get(id)));
    }
    const collections = data.query ? [] : groups.filter(group => group.parentId === (collection ?? null) && visible.has(group.id)).map(label);
    const accessibleArticles = data.query ? articles : articles.filter(article => article.collectionId === collection);
    return { center: { name: center.name, slug, locale }, breadcrumbs, collections,
      articles: accessibleArticles.map(article => articleCard(workspace, slug, article)) };
  }

  async function vote(workspace, slug, id, payload, viewer) { return transaction(async () => {
    if (!object(payload) || typeof payload.voter !== 'string' || !tokenPattern.test(payload.voter))
      fail(400, 'Choose a valid feedback option.');
    const reaction = payload.reaction === undefined && typeof payload.positive === 'boolean'
      ? (payload.positive ? 'positive' : 'negative') : payload.reaction;
    if (!reactions.has(reaction)) fail(400, 'Choose a valid feedback option.');
    const { center, article } = await publicContent(workspace, slug, { language: payload.locale, id, count: false, viewer });
    if (payload.locale !== article.locale) fail(400, 'Choose a valid feedback option.');
    await trackVote.run(id, center.id, article.locale, tokenHash(payload.voter), reaction, dateNow());
    return { accepted: true };
  }); }

  async function addImage(workspace, id, input) {
    const content = imageBytes(input);
    return transaction(async () => {
      if (!(await articleFor.get(workspace, id))) fail(404, 'Article not found.');
      if ((await articleImages.get(id)).count >= 30) fail(422, 'This article already has 30 uploaded images.');
      const token = randomBytes(32).toString('base64url');
      await insertImage.run(token, id, input.type, content);
      return { url: '/help/media/' + token };
    });
  }

  async function image(token) {
    return tokenPattern.test(token) ? imageRecord.get({ center: null, token }) : null;
  }

  async function mappedImage(workspace, center, token, includeContent = false) {
    const scope = (await hub(workspace, center)).center;
    if (!tokenPattern.test(token)) return null;
    const result = await (includeContent ? imageRecord : imageMetadata).get({ center: scope.id, token });
    return result?.public && result.workspaceId === workspace.id && (await visibleTo(workspace.id, result.articleId, null)) ? result : null;
  }

  async function mappedPageVisible(workspace, slug, { id, collection, language }) {
    const { center, locale } = await hub(workspace, slug, language);
    if (id) return (await visibleTo(workspace.id, id, null)) &&
      Boolean((await publicArticle.get(center.id, locale, id)) || (await publicArticle.get(center.id, center.languages[0], id)));
    return collection && (await groupFor.get(workspace.id, collection))?.centerId === center.id &&
      publishedCollection(collection, await groups.all(workspace.id), await visibleAmong(workspace.id, await visibleArticles.all(center.id, locale), null));
  }

  async function logo(workspace, slug, privateAccess) {
    const record = await readLogo.get(workspace, slug);
    return record?.content && (record.enabled || privateAccess) ? record : null;
  }

  async function helpAnalytics(workspace, slug, choice, agreed) {
    const { center } = await hub(workspace, slug);
    if (!center.analyticsConsent) fail(404, 'Analytics is disabled for this Help Center.');
    if (choice === 'view') {
      if (!agreed) fail(403, 'Analytics consent is required.');
      await trackHelpView.run(center.id, dateNow().slice(0, 10));
    } else if (!['accept', 'decline'].includes(choice)) fail(400, 'Choose a valid analytics preference.');
  }

  async function stats(workspace, id = null) {
    if (id !== null && !(await articleFor.get(workspace, id))) fail(404, 'Article not found.');
    const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    return { ...await views.get(workspace, id, id, since), ...await votes.get(workspace, id, id, since),
      searches: id === null ? (await mapInOrder((await searches.all(workspace, since)), async row => ({ ...row, conversations: await tools.evidenceForTerm(workspace, row.term, since) }))) : [],
      conversations: id === null ? [] : (await tools.evidenceForArticle(workspace, id, since)) };
  }

  return { catalog, search, saveCenter, saveGroup, removeGroup, article, saveArticle, moveToFolder, moveCollectionArticle,
    redirectSettings, saveRedirect, removeRedirect, legacyArticleRedirect, publishDue, access, saveAccess,
    listAccess: async workspace => ({ members: await listAccess.all(workspace) }),
    share, sharedArticle, publicContent, helpSpace, vote, stats, addImage, image, logo, tools, sources, visibleTo, visibleAmong, helpAnalytics,
    mappedImage, mappedPageVisible };
}
