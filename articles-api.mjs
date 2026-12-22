import { randomBytes } from 'node:crypto';
import { tokenHash } from './accounts.mjs';
import { isRichArticle, richArticleBody, richArticleHTML } from './public/article-content.js';
import { mapInOrder } from './in-order.mjs';

const pattern = /^art_[\w-]{43}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function exportBody(body) {
  return isRichArticle(body) ? { format: 'html', body: richArticleHTML(body) } : { format: 'markdown', body };
}

function exportArticle({ id, revision, primaryLocale, archived, createdAt, updatedAt, placements, translations }) {
  return {
    id, revision, primaryLocale, archived: Boolean(archived), createdAt, updatedAt, placements,
    translations: translations.map(({ locale, title, description, body, publishedAt, publishedTitle, publishedDescription, publishedBody }) => ({
      locale, title, description, ...exportBody(body),
      published: publishedAt ? { title: publishedTitle, description: publishedDescription, ...exportBody(publishedBody), at: publishedAt } : null,
    })),
  };
}

/**
 * @param {ReturnType<typeof import('./knowledge.mjs').openKnowledge>} knowledge
 * @param {ReturnType<typeof import('./accounts.mjs').openAccounts>} accounts
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 */
export function openArticlesApi(db, transaction, knowledge, accounts) {
  const keyStatus = db.prepare(`SELECT last_four AS lastFour,created_at AS createdAt,scope
    FROM articles_api_keys WHERE workspace_id=?`);
  const match = db.prepare(`SELECT k.workspace_id AS workspaceId,k.created_by AS actor,k.scope
    FROM articles_api_keys k JOIN active_memberships m ON m.workspace_id=k.workspace_id AND m.user_id=k.created_by AND m.role='owner'
    WHERE k.token_hash=?`);
  const store = db.prepare(`INSERT INTO articles_api_keys(workspace_id,created_by,token_hash,last_four,created_at,scope)
    VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET created_by=excluded.created_by,token_hash=excluded.token_hash,
    last_four=excluded.last_four,created_at=excluded.created_at,scope=excluded.scope`);
  const revoke = db.prepare('DELETE FROM articles_api_keys WHERE workspace_id=?');
  const publicArticle = db.prepare("SELECT 1 FROM kb_articles WHERE workspace_id=? AND id=? AND kind='public'");
  const page = db.prepare("SELECT id FROM kb_articles WHERE workspace_id=? AND kind='public' AND id>? ORDER BY id LIMIT ?");
  const centers = db.prepare('SELECT id, slug, name, languages, enabled FROM kb_centers WHERE workspace_id=? ORDER BY id');
  const groups = db.prepare('SELECT id, center_id AS centerId, name, parent_id AS parentId FROM kb_groups WHERE workspace_id=? AND center_id IS NOT NULL ORDER BY id');

  async function changeKey(workspace, actor, input) {
    if (!['read', 'write'].includes(input?.scope) || typeof input.rotate !== 'boolean') fail(400, 'Choose read or read-and-write access.');
    return transaction(async () => {
      if ((await accounts.workspaceFor(workspace, actor))?.role !== 'owner') fail(403, 'Only workspace owners can manage Articles API keys.');
      const current = await keyStatus.get(workspace);
      if (current && !input.rotate) fail(409, 'This workspace already has an Articles API key.');
      if (!current && input.rotate) fail(409, 'Create an Articles API key first.');
      const key = 'art_' + randomBytes(32).toString('base64url');
      await store.run(workspace, actor, tokenHash(key), key.slice(-4), new Date().toISOString(), input.scope);
      return { key, ...await keyStatus.get(workspace) };
    });
  }

  async function article(workspace, id) {
    if (!(await publicArticle.get(workspace, id))) fail(404, 'Public article not found.');
    return exportArticle(await knowledge.article(workspace, id));
  }

  async function list(workspace, after, limit) {
    const rows = await page.all(workspace, after, limit + 1);
    return {
      articles: (await mapInOrder(rows.slice(0, limit), ({ id }) => article(workspace, id))),
      next: rows.length > limit ? rows[limit - 1].id : null,
    };
  }

  async function save(auth, id, input) {
    if (auth.scope !== 'write') fail(403, 'This Articles API key has read-only access.');
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Send an article object.');
    const previous = id === undefined ? null : (await article(auth.workspaceId, id));
    const { action = 'save', locale = previous?.primaryLocale ?? 'en', placements, revision } = input;
    if (!['save', 'publish'].includes(action)) fail(400, 'Choose save or publish.');
    const current = previous?.translations.find(entry => entry.locale === locale);
    const { title = current?.title, description = current?.description, body = current?.body, format = current?.format ?? 'markdown' } = input;
    if (!['html', 'markdown'].includes(format) || (body !== undefined && typeof body !== 'string'))
      fail(400, 'Send an article body in HTML or Markdown.');
    if (format === 'markdown' && isRichArticle(body ?? '')) fail(400, 'Specify HTML for rich article bodies.');
    return exportArticle(await knowledge.saveArticle(auth.workspaceId, auth.actor, id,
      { kind: 'public', action, title, description, body: format === 'html' ? richArticleBody(body ?? '') : body, locale, placements, revision }));
  }

  async function placements(workspace) {
    const slug = (await accounts.workspaceById(workspace)).slug;
    return {
      centers: (await centers.all(workspace)).map(center => ({ ...center, enabled: Boolean(center.enabled),
        languages: JSON.parse(center.languages), publicPath: `/help/${slug}/${center.slug}`,
      })),
      collections: await groups.all(workspace),
    };
  }

  return {
    keyStatus: async workspace => (await keyStatus.get(workspace)) ?? null,
    changeKey, revoke: workspace => revoke.run(workspace),
    authenticate: async token => pattern.test(token) && (await match.get(tokenHash(token))),
    list, article, save, placements,
  };
}
