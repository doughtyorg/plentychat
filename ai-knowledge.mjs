import { randomUUID } from 'node:crypto';
import { articleSearchText } from './article-html.mjs';
import { helpPath } from './public/article-content.js';
import { crawlSite, validateCrawlUrl } from './ai-crawler.mjs';
import { chunkDocument, estimateTokens, extractArticleText, extractFileText, MAX_FILE_BYTES, sha256 } from './ai-ingest.mjs';
import { createAiRetriever, encodeVector } from './ai-retrieval.mjs';
import { mapInOrder, everyInOrder } from './in-order.mjs';

export const MAX_WORKSPACE_CHARS = 10_000_000;
const EMBED_BATCH_SIZE = 32;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function wsId(workspace) {
  return workspace && typeof workspace === 'object' ? workspace.id : workspace;
}

// A Q&A question can be a whole customer message, as when Revise answer saves one.
const QA_QUESTION_MAX = 4000;

function trimField(value, max, label, required = true) {
  if (typeof value !== 'string') {
    if (required) fail(400, `Enter ${label}.`);
    return '';
  }
  const trimmed = value.trim();
  if (required && !trimmed) fail(400, `Enter ${label}.`);
  if (trimmed.length > max) fail(400, `${label[0].toUpperCase() + label.slice(1)} must be at most ${max} characters.`);
  return trimmed;
}

function parsePatterns(input, label) {
  if (input === undefined || input === null || input === '') return [];
  const items = Array.isArray(input) ? input : String(input).split(/[\n,]+/);
  const cleaned = items.map(s => String(s || '').trim()).filter(Boolean);
  if (cleaned.length > 20) fail(400, `Add up to 20 ${label} patterns.`);
  for (const item of cleaned) {
    if (item.length > 160) fail(400, `${label} patterns must be at most 160 characters.`);
  }
  return cleaned;
}

function optionalBoundedInt(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isSafeInteger(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ aiAgents: ReturnType<typeof import('./ai-agents.mjs').openAiAgents>, knowledgeTools: ReturnType<typeof import('./knowledge.mjs').openKnowledge>['tools'], audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'] }} options2
 */
export function openAiKnowledge(db, transaction, {
  aiAgents,
  aiConfig,
  knowledgeTools = null,
  audit,
  demo = false,
  allowedCrawlHosts = null,
  onSync = null,
}) {
  const retriever = createAiRetriever(db, { aiAgents, aiConfig });

  const getWorkspaceSlug = db.prepare('SELECT slug FROM workspaces WHERE id = ?');
  const totalCharsStmt = db.prepare('SELECT COALESCE(SUM(char_count), 0) AS total FROM ai_sources WHERE workspace_id = ?');
  const totalDocsStmt = db.prepare('SELECT COUNT(*) AS total FROM ai_source_documents WHERE workspace_id = ? AND agent_id = ?');
  const listSourcesStmt = db.prepare(`
    SELECT
      id, workspace_id AS workspaceId, agent_id AS agentId, kind, title, url,
      config_json AS configJson, status, char_count AS charCount, chunk_count AS chunkCount,
      content_hash AS contentHash, last_trained_at AS lastTrainedAt, error_message AS errorMessage,
      enabled, revision, created_at AS createdAt, updated_at AS updatedAt
    FROM ai_sources
    WHERE workspace_id = ? AND agent_id = ?
    ORDER BY CASE kind
      WHEN 'help_center' THEN 0
      WHEN 'saved_replies' THEN 1
      WHEN 'internal_articles' THEN 2
      WHEN 'conversations' THEN 3
      WHEN 'qa' THEN 4
      ELSE 5
    END, id DESC
  `);
  const getSourceStmt = db.prepare(`
    SELECT
      id, workspace_id AS workspaceId, agent_id AS agentId, kind, title, url,
      config_json AS configJson, status, char_count AS charCount, chunk_count AS chunkCount,
      content_hash AS contentHash, last_trained_at AS lastTrainedAt, error_message AS errorMessage,
      enabled, revision, created_at AS createdAt, updated_at AS updatedAt
    FROM ai_sources
    WHERE workspace_id = ? AND id = ?
  `);
  const findSourceByKindStmt = db.prepare(`
    SELECT id FROM ai_sources WHERE workspace_id = ? AND agent_id = ? AND kind = ? ORDER BY id LIMIT 1
  `);
  const updateAgentIncludeHelpCenterStmt = db.prepare(`
    UPDATE ai_agents SET include_help_center = ?, revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const updateAgentIncludeSavedRepliesStmt = db.prepare(`
    UPDATE ai_agents SET include_saved_replies = ?, revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const updateAgentIncludeInternalArticlesStmt = db.prepare(`
    UPDATE ai_agents SET include_internal_articles = ?, revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const insertSourceStmt = db.prepare(`
    INSERT INTO ai_sources (
      workspace_id, agent_id, kind, title, url, config_json, status, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateSourceStateStmt = db.prepare(`
    UPDATE ai_sources
    SET status = ?, error_message = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const refreshSourceTotalsStmt = db.prepare(`
    UPDATE ai_sources
    SET
      char_count = COALESCE((SELECT SUM(char_count) FROM ai_source_documents WHERE source_id = ?), 0),
      chunk_count = COALESCE((SELECT COUNT(*) FROM ai_chunks WHERE source_id = ?), 0),
      status = ?,
      last_trained_at = ?,
      error_message = ?,
      revision = revision + 1,
      updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const toggleSourceStmt = db.prepare(`
    UPDATE ai_sources SET enabled = ?, revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const setSourcePriorityStmt = db.prepare(`
    UPDATE ai_sources SET config_json = json_set(config_json, '$.priority', ?), revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const deleteSourceStmt = db.prepare('DELETE FROM ai_sources WHERE workspace_id = ? AND id = ?');

  const listDocsBySourceStmt = db.prepare(`
    SELECT
      id, source_id AS sourceId, external_key AS externalKey, title, url,
      article_id AS articleId, center_slug AS centerSlug, locale,
      question, answer, content_hash AS contentHash, char_count AS charCount,
      visibility, updated_at AS updatedAt
    FROM ai_source_documents
    WHERE source_id = ?
    ORDER BY id DESC
  `);
  const getDocStmt = db.prepare(`
    SELECT id, source_id AS sourceId, workspace_id AS workspaceId, agent_id AS agentId,
      external_key AS externalKey, title, question, answer, char_count AS charCount
    FROM ai_source_documents
    WHERE workspace_id = ? AND id = ?
  `);
  const insertDocStmt = db.prepare(`
    INSERT INTO ai_source_documents (
      source_id, workspace_id, agent_id, external_key, title, url, article_id, center_slug,
      locale, question, answer, content_text, content_hash, char_count, visibility, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateDocStmt = db.prepare(`
    UPDATE ai_source_documents
    SET title = ?, url = ?, article_id = ?, center_slug = ?, locale = ?,
      question = ?, answer = ?, content_text = ?, content_hash = ?, char_count = ?,
      visibility = ?, updated_at = ?, instant_reply = 0
    WHERE id = ?
  `);
  const deleteDocStmt = db.prepare('DELETE FROM ai_source_documents WHERE workspace_id = ? AND id = ?');

  const deleteChunksByDocStmt = db.prepare('DELETE FROM ai_chunks WHERE document_id = ?');
  const insertChunkStmt = db.prepare(`
    INSERT INTO ai_chunks (
      document_id, source_id, workspace_id, agent_id, chunk_index, heading,
      content, token_count, embedding_model, embedding, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const listAllChunksStmt = db.prepare(`
    SELECT c.id, d.title, c.heading, c.content, c.embedding_model AS embeddingModel
    FROM ai_chunks c
    JOIN ai_source_documents d ON d.id = c.document_id
    WHERE c.workspace_id = ? AND c.agent_id = ?
    ORDER BY c.id
  `);
  const updateChunkEmbeddingStmt = db.prepare(`
    UPDATE ai_chunks SET embedding_model = ?, embedding = ?, updated_at = ? WHERE id = ?
  `);
  const countMismatchedEmbeddingsStmt = db.prepare(`
    SELECT COUNT(*) AS total FROM ai_chunks
    WHERE workspace_id = ? AND agent_id = ? AND (embedding_model IS NULL OR embedding_model <> ?)
  `);

  const insertCrawlJobStmt = db.prepare(`
    INSERT INTO ai_crawl_jobs (
      workspace_id, source_id, state, discovered_urls_json, processed_count, page_limit, error_message, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateCrawlJobStmt = db.prepare(`
    UPDATE ai_crawl_jobs
    SET state = ?, discovered_urls_json = ?, processed_count = ?, error_message = ?, updated_at = ?
    WHERE id = ?
  `);
  const latestCrawlJobStmt = db.prepare(`
    SELECT id, state, processed_count AS processedCount, page_limit AS pageLimit, error_message AS errorMessage, updated_at AS updatedAt
    FROM ai_crawl_jobs WHERE source_id = ? ORDER BY id DESC LIMIT 1
  `);

  const listQaStmt = db.prepare(`
    SELECT d.id, d.source_id AS sourceId, d.title, d.question, d.answer, d.instant_reply AS instantReply, d.char_count AS charCount, d.updated_at AS updatedAt
    FROM ai_source_documents d
    JOIN ai_sources s ON s.id = d.source_id
    WHERE d.workspace_id = ? AND d.agent_id = ? AND s.kind = 'qa'
    ORDER BY d.id DESC
  `);

  const setInstantStmt = db.prepare(`UPDATE ai_source_documents SET instant_reply = ?, updated_at = ?
    WHERE workspace_id = ? AND agent_id = ? AND id = ? AND updated_at = ?
      AND visibility = 'public' AND source_id IN (SELECT id FROM ai_sources WHERE kind = 'qa')`);

  const publishedHelpArticles = `
    SELECT
      a.id AS articleId,
      t.locale,
      t.published_title AS title,
      t.published_description AS description,
      t.published_body AS body,
      t.published_at AS publishedAt,
      c.id AS centerId,
      c.slug AS centerSlug
    FROM kb_articles a
    JOIN kb_translations t ON t.article_id = a.id
    JOIN kb_placements p ON p.article_id = a.id AND p.workspace_id = a.workspace_id
    JOIN kb_centers c ON c.id = p.center_id AND c.enabled = 1
    LEFT JOIN kb_article_audiences aud ON aud.article_id = a.id AND aud.workspace_id = a.workspace_id
    WHERE a.workspace_id = ?
      AND a.kind = 'public'
      AND a.archived = 0
      AND t.published_at IS NOT NULL
      AND t.published_body IS NOT NULL
      AND (aud.audience IS NULL OR aud.audience = 'everyone')
      AND EXISTS (SELECT 1 FROM json_each(c.languages) l WHERE l.value = t.locale)
  `;
  const publishedHelpArticlesStmt = db.prepare(publishedHelpArticles + ' ORDER BY a.id, p.position, c.id, t.locale');
  const helpTopics = db.prepare(`SELECT DISTINCT title FROM (${publishedHelpArticles})
    WHERE (? IS NULL OR centerId = ?) AND length(trim(title)) BETWEEN 4 AND 160
    ORDER BY title LIMIT 25`);
  async function testTopics(agent) {
    if (!agent.includeHelpCenter) return [];
    const source = await findSourceByKindStmt.get(agent.workspaceId, agent.id, 'help_center');
    if (source && !(await getSourceStmt.get(agent.workspaceId, source.id)).enabled) return [];
    return (await helpTopics.all(agent.workspaceId, agent.helpCenterId, agent.helpCenterId)).map(row => row.title.trim());
  }
  // Titles of every public Help Center article the agent searches. It lets the agent tell what exists
  // (which platforms have a setup guide, for example) without retrieving each article.
  const catalogStmt = db.prepare(`
    SELECT d.title, d.url FROM ai_source_documents d
    JOIN ai_sources s ON s.id = d.source_id AND s.enabled = 1 AND s.kind = 'help_center'
    WHERE d.workspace_id = ? AND d.agent_id = ? AND d.visibility = 'public'
      AND d.url IS NOT NULL AND length(trim(d.title)) BETWEEN 4 AND 160
    ORDER BY lower(d.title), d.id LIMIT 400
  `);
  async function catalog(agent, { maxChars = 6000 } = {}) {
    if (!agent?.includeHelpCenter) return [];
    const seen = new Set();
    const list = [];
    let used = 0;
    for (const row of (await catalogStmt.all(agent.workspaceId, agent.id))) {
      const title = row.title.replace(/\s+/g, ' ').trim();
      const key = title.toLowerCase();
      if (seen.has(key)) continue;
      used += title.length + row.url.length + 8;
      if (used > maxChars) break;
      seen.add(key);
      list.push({ title, url: row.url });
    }
    return list;
  }
  const publicArticle = db.prepare(publishedHelpArticles + ' AND a.id = ? AND t.locale = ? AND c.slug = ?');
  const enabledChunk = db.prepare(`SELECT d.content_text AS contentText FROM ai_chunks ch
    JOIN ai_sources s ON s.id = ch.source_id AND s.enabled = 1
    JOIN ai_source_documents d ON d.id = ch.document_id AND d.visibility = 'public'
    WHERE ch.workspace_id = ? AND ch.agent_id = ? AND ch.id = ? AND ch.source_id = ?
      AND ch.document_id = ? AND ch.content = ? AND d.title = ? AND d.url IS ?`);


  async function articleContent(id, row) {
    const resolvedBody = knowledgeTools
      ? (await knowledgeTools.resolve(id, row.centerId, row.locale, row.body))
      : row.body;
    const bodyText = extractArticleText(resolvedBody) || articleSearchText(resolvedBody, true).replace(/\s+/g, ' ').trim();
    const parts = [row.description?.trim(), bodyText].filter(Boolean);
    return parts.join('\n\n');
  }

  async function testSourcesCurrent(agent, chunks) {
    return (await everyInOrder(chunks, async chunk => {
      if (chunk.visibility !== 'public') return true;
      const doc = await enabledChunk.get(agent.workspaceId, agent.id, chunk.id, chunk.sourceId, chunk.documentId,
        chunk.content, chunk.title, chunk.url);
      if (!doc || chunk.sourceKind !== 'help_center') return Boolean(doc);
      const row = agent.includeHelpCenter && (await publicArticle.get(agent.workspaceId, chunk.articleId, chunk.locale, chunk.centerSlug));
      return row && (!agent.helpCenterId || row.centerId === agent.helpCenterId) &&
        row.title === chunk.title && (await articleContent(agent.workspaceId, row)) === doc.contentText;
    }));
  }

  const hasPublishedHelpArticlesStmt = db.prepare(`
    SELECT 1
    FROM kb_articles a
    JOIN kb_translations t ON t.article_id = a.id
    JOIN kb_placements p ON p.article_id = a.id AND p.workspace_id = a.workspace_id
    JOIN kb_centers c ON c.id = p.center_id AND c.enabled = 1
    LEFT JOIN kb_article_audiences aud ON aud.article_id = a.id AND aud.workspace_id = a.workspace_id
    WHERE a.workspace_id = ?
      AND (? IS NULL OR c.id = ?)
      AND a.kind = 'public'
      AND a.archived = 0
      AND t.published_at IS NOT NULL
      AND t.published_body IS NOT NULL
      AND (aud.audience IS NULL OR aud.audience = 'everyone')
      AND EXISTS (SELECT 1 FROM json_each(c.languages) l WHERE l.value = t.locale)
    LIMIT 1
  `);

  const sharedSavedRepliesStmt = db.prepare(`
    SELECT id, title, body FROM saved_replies
    WHERE workspace_id = ? AND owner_id IS NULL
    ORDER BY id
  `);
  const hasSharedSavedRepliesStmt = db.prepare(`
    SELECT 1 FROM saved_replies WHERE workspace_id = ? AND owner_id IS NULL LIMIT 1
  `);
  const internalArticlesStmt = db.prepare(`
    SELECT
      a.id AS articleId,
      t.locale,
      COALESCE(NULLIF(t.published_title, ''), t.title) AS title,
      COALESCE(NULLIF(t.published_description, ''), t.description) AS description,
      COALESCE(NULLIF(t.published_body, ''), t.body) AS body
    FROM kb_articles a
    JOIN kb_translations t ON t.article_id = a.id
    WHERE a.workspace_id = ?
      AND a.kind = 'internal'
      AND a.archived = 0
      AND COALESCE(NULLIF(t.published_body, ''), t.body) IS NOT NULL
    ORDER BY a.id, CASE WHEN t.locale = a.primary_locale THEN 0 ELSE 1 END, t.locale
  `);
  const hasInternalArticlesStmt = db.prepare(`
    SELECT 1
    FROM kb_articles a
    JOIN kb_translations t ON t.article_id = a.id
    WHERE a.workspace_id = ?
      AND a.kind = 'internal'
      AND a.archived = 0
      AND COALESCE(NULLIF(t.published_body, ''), t.body) IS NOT NULL
    LIMIT 1
  `);

  const recoverSourcesStmt = db.prepare(`
    UPDATE ai_sources
    SET status = 'error', error_message = 'Interrupted during restart. Re-sync to retry.', updated_at = ?
    WHERE status = 'indexing'
  `);
  const recoverJobsStmt = db.prepare(`
    UPDATE ai_crawl_jobs
    SET state = 'failed', error_message = 'Interrupted during restart.', updated_at = ?
    WHERE state IN ('queued', 'running')
  `);

  async function serializeSource(row) {
    if (!row) return null;
    const job = (row.kind === 'website' || row.kind === 'sitemap') ? (await latestCrawlJobStmt.get(row.id)) || null : null;
    return {
      ...row,
      enabled: Boolean(row.enabled),
      config: JSON.parse(row.configJson),
      lastCrawlJob: job,
    };
  }

  async function safeResolveKey(workspaceId, provider) {
    if (provider === 'none') return { key: null, keyError: false };
    try {
      return { key: await aiAgents.embeddingKey(workspaceId, provider), keyError: false };
    } catch {
      return { key: null, keyError: true };
    }
  }

  async function ensureBudget(workspaceId, addedChars, subtractingChars = 0) {
    const current = (await totalCharsStmt.get(workspaceId))?.total || 0;
    const next = current - subtractingChars + addedChars;
    if (next > MAX_WORKSPACE_CHARS) {
      fail(400, `Knowledge base character limit (${MAX_WORKSPACE_CHARS.toLocaleString()}) exceeded.`);
    }
  }

  async function embedTextsBatch(workspaceId, agent, texts, signal, { requireKey = false } = {}) {
    if (!texts.length || agent.embeddingProvider === 'none' || !agent.embeddingModel) {
      return { model: null, vectors: texts.map(() => null) };
    }
    const { key: apiKey, keyError } = await safeResolveKey(workspaceId, agent.embeddingProvider);
    if (!apiKey) {
      if (requireKey) {
        fail(400, keyError
          ? 'This workspace’s saved AI key couldn’t be decrypted on this server, so sources can’t be retrained.'
          : 'Semantic search isn’t available for this workspace, so sources can’t be retrained. Keyword search still works.');
      }
      return { model: null, vectors: texts.map(() => null) };
    }
    try {
      const vectors = [];
      for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
        const slice = texts.slice(i, i + EMBED_BATCH_SIZE).map(t => String(t || '').slice(0, 8000));
        const batch = await aiConfig.embedTexts({
          provider: agent.embeddingProvider,
          model: agent.embeddingModel,
          apiKey,
          texts: slice,
          signal,
        });
        for (const vec of batch) vectors.push(encodeVector(vec));
      }
      return { model: agent.embeddingModel, vectors };
    } catch (error) {
      if (requireKey || error?.name === 'AbortError' || signal?.aborted) throw error;
      return { model: null, vectors: texts.map(() => null) };
    }
  }

  async function buildChunksForItems(workspaceId, agent, items, signal) {
    const built = items.map(item => {
      if (item.isQa) {
        const qaText = `Q: ${item.question}\nA: ${item.answer}`;
        return {
          ...item,
          chunks: [{ chunkIndex: 0, heading: item.question, content: qaText, tokenCount: estimateTokens(qaText) }],
        };
      }
      return {
        ...item,
        chunks: chunkDocument({ title: item.title, content: item.contentText }),
      };
    });

    const allTexts = [];
    for (const item of built) {
      for (const ch of item.chunks) allTexts.push(`${item.title}\n${ch.heading}\n${ch.content}`.trim());
    }
    const { model, vectors } = await embedTextsBatch(workspaceId, agent, allTexts, signal);
    let offset = 0;
    for (const item of built) {
      for (const ch of item.chunks) {
        ch.embeddingModel = model;
        ch.embedding = vectors[offset++] || null;
      }
    }
    return built;
  }

  async function listSources(workspace) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const sources = await mapInOrder(await listSourcesStmt.all(id, agent.id), serializeSource);
    const qaEntries = (await listQaStmt.all(id, agent.id)).map(row => ({ ...row, instantReply: Boolean(row.instantReply) }));
    const charCount = (await totalCharsStmt.get(id))?.total || 0;
    const documentCount = (await totalDocsStmt.get(id, agent.id))?.total || 0;
    const chunkCount = sources.reduce((sum, s) => sum + s.chunkCount, 0);
    const { key, keyError } = await safeResolveKey(id, agent.embeddingProvider);
    const embedConfigured = agent.embeddingProvider !== 'none' && Boolean(key);
    const needsReindex = agent.embeddingProvider !== 'none' && embedConfigured && agent.embeddingModel
      ? (await countMismatchedEmbeddingsStmt.get(id, agent.id, agent.embeddingModel)).total
      : 0;

    return {
      sources,
      qaEntries,
      totals: {
        sourceCount: sources.length,
        documentCount,
        chunkCount,
        charCount,
        maxChars: MAX_WORKSPACE_CHARS,
      },
      needsReindex,
      // Whether search understands meaning (embeddings) or matches words only. The model isn't named.
      embeddingStatus: {
        configured: embedConfigured,
        keyError,
      },
    };
  }

  async function createTextSource(workspace, actorId, input, { signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const title = trimField(input?.title, 180, 'a title');
    const contentText = trimField(input?.content, 200_000, 'text content');
    await ensureBudget(id, contentText.length);

    const prepared = await buildChunksForItems(id, agent, [{
      externalKey: `text:${randomUUID()}`,
      title,
      url: null,
      contentText,
      contentHash: sha256(title + '\n' + contentText),
      charCount: contentText.length,
      visibility: 'public',
    }], signal);

    const saved = transaction(async () => {
      await ensureBudget(id, contentText.length);
      const now = new Date().toISOString();
      const sourceId = Number((await insertSourceStmt.run(id, agent.id, 'text', title, null, '{}', 'ready', now, now)).lastInsertRowid);
      const item = prepared[0];
      const docId = Number((await insertDocStmt.run(
        sourceId, id, agent.id, item.externalKey, item.title, null, null, null, null,
        null, null, item.contentText, item.contentHash, item.charCount, 'public', now,
      )).lastInsertRowid);
      for (const ch of item.chunks) {
        await insertChunkStmt.run(docId, sourceId, id, agent.id, ch.chunkIndex, ch.heading, ch.content, ch.tokenCount, ch.embeddingModel, ch.embedding, now);
      }
      await refreshSourceTotalsStmt.run(sourceId, sourceId, 'ready', now, null, now, id, sourceId);
      if (audit && actorId != null) await audit(id, actorId, 'Added AI text source', title, `${item.charCount} chars`);
      return serializeSource(await getSourceStmt.get(id, sourceId));
    });
    retriever.invalidate(id, agent.id);
    return saved;
  }

  function validateInstant(question, answer) {
    if (/^(?:confirm\b|talk to a (?:teammate|human)\b)|\b(?:my|mine|me)\b/i.test(question)) {
      fail(400, 'Use a general question without a personal request, confirmation or handoff.');
    }
    if (answer.length > 4000 || /[{}]|(?:\bconfirm\s+[a-f0-9]{8}\b)|\S+@\S+|\b\d{6,}\b|\[redacted\]/i.test(question + ' ' + answer)) {
      fail(400, 'Use a short public reply without placeholders, personal details or confirmation codes.');
    }
  }

  async function setInstantReply(workspace, actorId, docId, input) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    if (typeof input.instantReply !== 'boolean' || typeof input.updatedAt !== 'string') {
      fail(400, 'Review the current answer before changing instant replies.');
    }
    await transaction(async () => {
      const current = await getDocStmt.get(id, docId);
      if (!current?.question || current.agentId !== agent.id) fail(404, 'Q&A entry not found.');
      if (input.instantReply) validateInstant(current.question, current.answer);
      const info = await setInstantStmt.run(input.instantReply ? 1 : 0, new Date().toISOString(), id, agent.id, docId, input.updatedAt);
      if (!info.changes) fail(409, 'Q&A changed. Reload and review the latest answer.');
      if (audit && actorId != null) await audit(id, actorId, input.instantReply ? 'Approved instant Q&A' : 'Disabled instant Q&A', current.question.slice(0, 80), '');
    });
    retriever.invalidate(id, agent.id);
    return { id: docId, instantReply: input.instantReply };
  }

  // externalKey is for callers on the server only (Revise answer links a Q&A to the reply it fixed).
  async function createQaSource(workspace, actorId, input, { signal, externalKey = null } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const question = trimField(input?.question, QA_QUESTION_MAX, 'a question');
    const answer = trimField(input?.answer, 20_000, 'an answer');
    const title = trimField(input?.title, 180, 'a Q&A title', false) || question.slice(0, 180);
    const contentText = `Q: ${question}\nA: ${answer}`;
    await ensureBudget(id, contentText.length);

    if (input.instantReply === true) validateInstant(question, answer);
    const prepared = await buildChunksForItems(id, agent, [{
      externalKey: externalKey || `qa:${randomUUID()}`,
      title,
      url: null,
      question,
      answer,
      contentText,
      contentHash: sha256(contentText),
      charCount: contentText.length,
      visibility: 'public',
      isQa: true,
    }], signal);

    const result = transaction(async () => {
      await ensureBudget(id, contentText.length);
      const now = new Date().toISOString();
      let sourceId = (await findSourceByKindStmt.get(id, agent.id, 'qa'))?.id;
      if (!sourceId) {
        sourceId = Number((await insertSourceStmt.run(id, agent.id, 'qa', 'Q&A Answers', null, '{}', 'ready', now, now)).lastInsertRowid);
      }
      const item = prepared[0];
      const docId = Number((await insertDocStmt.run(
        sourceId, id, agent.id, item.externalKey, item.title, null, null, null, null,
        item.question, item.answer, item.contentText, item.contentHash, item.charCount, 'public', now,
      )).lastInsertRowid);
      for (const ch of item.chunks) {
        await insertChunkStmt.run(docId, sourceId, id, agent.id, ch.chunkIndex, ch.heading, ch.content, ch.tokenCount, ch.embeddingModel, ch.embedding, now);
      }
      await refreshSourceTotalsStmt.run(sourceId, sourceId, 'ready', now, null, now, id, sourceId);
      if (input.instantReply === true) await setInstantStmt.run(1, now, id, agent.id, docId, now);
      if (audit && actorId != null) await audit(id, actorId, 'Added AI Q&A pair', question.slice(0, 80), `${item.charCount} chars`);
      return {
        source: await serializeSource(await getSourceStmt.get(id, sourceId)),
        entry: { id: docId, sourceId, title: item.title, question, answer, instantReply: input.instantReply === true, charCount: item.charCount, updatedAt: now },
      };
    });
    retriever.invalidate(id, agent.id);
    return result;
  }

  async function saveQaEntry(workspace, actorId, docId, input, { signal } = {}) {
    const id = wsId(workspace);
    const existing = await getDocStmt.get(id, docId);
    if (!existing || existing.question == null) fail(404, 'Q&A entry not found.');
    const question = trimField(input?.question, QA_QUESTION_MAX, 'a question');
    const answer = trimField(input?.answer, 20_000, 'an answer');
    // Keep a title someone chose; one copied from the old question follows the new question.
    const title = trimField(input?.title, 180, 'a Q&A title', false) ||
      (existing.title && existing.title !== existing.question.slice(0, 180) ? existing.title : question.slice(0, 180));
    const contentText = `Q: ${question}\nA: ${answer}`;
    await ensureBudget(id, contentText.length, existing.charCount);

    const agent = await aiAgents.getAgent(id);
    const prepared = await buildChunksForItems(id, agent, [{
      title,
      question,
      answer,
      contentText,
      contentHash: sha256(contentText),
      charCount: contentText.length,
      isQa: true,
    }], signal);

    const updated = transaction(async () => {
      const current = await getDocStmt.get(id, docId);
      if (!current || current.question == null) fail(404, 'Q&A entry not found.');
      await ensureBudget(id, contentText.length, current.charCount);
      const now = new Date().toISOString();
      const item = prepared[0];
      await updateDocStmt.run(
        item.title, null, null, null, null,
        item.question, item.answer, item.contentText, item.contentHash, item.charCount,
        'public', now, docId,
      );
      await deleteChunksByDocStmt.run(docId);
      for (const ch of item.chunks) {
        await insertChunkStmt.run(docId, current.sourceId, id, agent.id, ch.chunkIndex, ch.heading, ch.content, ch.tokenCount, ch.embeddingModel, ch.embedding, now);
      }
      await refreshSourceTotalsStmt.run(current.sourceId, current.sourceId, 'ready', now, null, now, id, current.sourceId);
      if (audit && actorId != null) await audit(id, actorId, 'Updated AI Q&A pair', question.slice(0, 80), `${item.charCount} chars`);
      return { id: docId, sourceId: current.sourceId, title: item.title, question, answer, charCount: item.charCount, updatedAt: now };
    });
    retriever.invalidate(id, agent.id);
    return updated;
  }

  async function deleteQaEntry(workspace, actorId, docId) {
    const id = wsId(workspace);
    const existing = await getDocStmt.get(id, docId);
    if (!existing || existing.question == null) fail(404, 'Q&A entry not found.');
    const result = transaction(async () => {
      const current = await getDocStmt.get(id, docId);
      if (!current || current.question == null) fail(404, 'Q&A entry not found.');
      const now = new Date().toISOString();
      await deleteDocStmt.run(id, docId);
      await refreshSourceTotalsStmt.run(current.sourceId, current.sourceId, 'ready', now, null, now, id, current.sourceId);
      if (audit && actorId != null) await audit(id, actorId, 'Deleted AI Q&A pair', current.title.slice(0, 80), '');
      return { deleted: true, source: await serializeSource(await getSourceStmt.get(id, current.sourceId)) };
    });
    retriever.invalidate(id, existing.agentId);
    return result;
  }

  async function createFileSource(workspace, actorId, input, { signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const filename = trimField(input?.filename, 180, 'a filename');
    const mimeType = typeof input?.mimeType === 'string' ? input.mimeType.trim() : '';
    const encoded = input?.contentBase64;
    if (typeof encoded !== 'string' || !encoded.trim()) fail(400, 'Upload a file.');
    const cleanBase64 = encoded.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    if (cleanBase64.length > Math.ceil(MAX_FILE_BYTES * 4 / 3) + 8) fail(400, 'Files must be at most 5 MB.');
    const buffer = Buffer.from(cleanBase64, 'base64');
    const extracted = extractFileText({ filename, mimeType, buffer });
    const title = trimField(input?.title || extracted.title || filename, 180, 'a file title');
    await ensureBudget(id, extracted.text.length);

    const prepared = await buildChunksForItems(id, agent, [{
      externalKey: `file:${randomUUID()}`,
      title,
      url: null,
      contentText: extracted.text,
      contentHash: sha256(title + '\n' + extracted.text),
      charCount: extracted.text.length,
      visibility: 'public',
    }], signal);

    const saved = transaction(async () => {
      await ensureBudget(id, extracted.text.length);
      const now = new Date().toISOString();
      const sourceId = Number((await insertSourceStmt.run(
        id, agent.id, 'file', title, null, JSON.stringify({ filename, mimeType }), 'ready', now, now,
      )).lastInsertRowid);
      const item = prepared[0];
      const docId = Number((await insertDocStmt.run(
        sourceId, id, agent.id, item.externalKey, item.title, null, null, null, null,
        null, null, item.contentText, item.contentHash, item.charCount, 'public', now,
      )).lastInsertRowid);
      for (const ch of item.chunks) {
        await insertChunkStmt.run(docId, sourceId, id, agent.id, ch.chunkIndex, ch.heading, ch.content, ch.tokenCount, ch.embeddingModel, ch.embedding, now);
      }
      await refreshSourceTotalsStmt.run(sourceId, sourceId, 'ready', now, null, now, id, sourceId);
      if (audit && actorId != null) await audit(id, actorId, 'Uploaded AI knowledge file', filename, `${item.charCount} chars`);
      return serializeSource(await getSourceStmt.get(id, sourceId));
    });
    retriever.invalidate(id, agent.id);
    return saved;
  }

  async function applyDocumentSync(workspaceId, agent, sourceId, rawDesiredItems, { signal } = {}) {
    const dedupedMap = new Map();
    for (const item of rawDesiredItems) dedupedMap.set(item.externalKey, item);
    const desiredItems = [...dedupedMap.values()];

    const initialDocs = await listDocsBySourceStmt.all(sourceId);
    const initialByKey = new Map(initialDocs.map(d => [d.externalKey, d]));
    const desiredKeys = new Set(desiredItems.map(item => item.externalKey));

    const toBuild = [];
    for (const item of desiredItems) {
      const prior = initialByKey.get(item.externalKey);
      if (!prior || prior.contentHash !== item.contentHash) {
        toBuild.push(item);
      }
    }

    const preRemovedChars = initialDocs
      .filter(d => !desiredKeys.has(d.externalKey))
      .reduce((sum, d) => sum + d.charCount, 0);
    const preReplacedChars = toBuild.reduce((sum, item) => sum + (initialByKey.get(item.externalKey)?.charCount || 0), 0);
    const preAddedChars = toBuild.reduce((sum, item) => sum + item.charCount, 0);
    await ensureBudget(workspaceId, preAddedChars, preRemovedChars + preReplacedChars);

    const prepared = toBuild.length
      ? await buildChunksForItems(workspaceId, agent, toBuild, signal)
      : [];
    const preparedByKey = new Map(prepared.map(item => [item.externalKey, item]));

    await transaction(async () => {
      if (!(await getSourceStmt.get(workspaceId, sourceId))) fail(404, 'Knowledge source was deleted.');
      const currentDocs = await listDocsBySourceStmt.all(sourceId);
      const currentByKey = new Map(currentDocs.map(d => [d.externalKey, d]));

      let removedChars = 0;
      let replacedChars = 0;
      let addedChars = 0;
      for (const prior of currentDocs) {
        if (!desiredKeys.has(prior.externalKey)) removedChars += prior.charCount;
      }
      for (const item of desiredItems) {
        const prior = currentByKey.get(item.externalKey);
        if (!prior || prior.contentHash !== item.contentHash) {
          replacedChars += prior?.charCount || 0;
          addedChars += item.charCount;
        }
      }
      await ensureBudget(workspaceId, addedChars, removedChars + replacedChars);

      const now = new Date().toISOString();
      for (const prior of currentDocs) {
        if (!desiredKeys.has(prior.externalKey)) {
          await deleteDocStmt.run(workspaceId, prior.id);
        }
      }
      for (const desired of desiredItems) {
        const prior = currentByKey.get(desired.externalKey);
        if (prior && prior.contentHash === desired.contentHash) continue;
        const item = preparedByKey.get(desired.externalKey);
        if (!item) continue;
        let docId;
        if (prior) {
          docId = prior.id;
          await updateDocStmt.run(
            item.title, item.url ?? null, item.articleId ?? null, item.centerSlug ?? null, item.locale ?? null,
            item.question ?? null, item.answer ?? null, item.contentText, item.contentHash, item.charCount,
            item.visibility || 'public', now, docId,
          );
          await deleteChunksByDocStmt.run(docId);
        } else {
          docId = Number((await insertDocStmt.run(
            sourceId, workspaceId, agent.id, item.externalKey, item.title, item.url ?? null,
            item.articleId ?? null, item.centerSlug ?? null, item.locale ?? null,
            item.question ?? null, item.answer ?? null, item.contentText, item.contentHash,
            item.charCount, item.visibility || 'public', now,
          )).lastInsertRowid);
        }
        for (const ch of item.chunks) {
          await insertChunkStmt.run(docId, sourceId, workspaceId, agent.id, ch.chunkIndex, ch.heading, ch.content, ch.tokenCount, ch.embeddingModel, ch.embedding, now);
        }
      }
      await refreshSourceTotalsStmt.run(sourceId, sourceId, 'ready', now, null, now, workspaceId, sourceId);
    });
    retriever.invalidate(workspaceId, agent.id);
  }

  async function syncWebSource(workspace, actorId, sourceId, { signal } = {}) {
    const id = wsId(workspace);
    const source = await getSourceStmt.get(id, sourceId);
    if (!source || !['website', 'sitemap'].includes(source.kind)) fail(404, 'Website source not found.');
    const config = JSON.parse(source.configJson);
    const agent = await aiAgents.getAgent(id);
    const now = new Date().toISOString();
    const jobId = Number((await insertCrawlJobStmt.run(
      id, sourceId, 'running', '[]', 0, config.maxPages || 25, null, now, now,
    )).lastInsertRowid);
    await updateSourceStateStmt.run('indexing', null, now, id, sourceId);

    try {
      const crawled = await crawlSite({
        seedUrl: source.url,
        mode: source.kind,
        maxPages: config.maxPages || 25,
        maxDepth: config.maxDepth ?? 2,
        includePatterns: config.includePatterns || [],
        excludePatterns: config.excludePatterns || [],
        demo,
        allowedHosts: allowedCrawlHosts,
        signal,
      });

      if (!crawled.pages.length) {
        const msg = crawled.errors[0]?.error || 'No readable pages found at that URL.';
        throw Object.assign(new Error(msg), { status: 400 });
      }

      const desiredItems = crawled.pages.map(page => ({
        externalKey: page.url,
        title: page.title,
        url: page.url,
        contentText: page.text,
        contentHash: page.contentHash,
        charCount: page.text.length,
        visibility: 'public',
      }));

      await applyDocumentSync(id, agent, sourceId, desiredItems, { signal });
      const finishedAt = new Date().toISOString();
      await updateCrawlJobStmt.run(
        'done',
        JSON.stringify(crawled.pages.map(p => p.url)),
        crawled.pages.length,
        crawled.errors.length ? `${crawled.errors.length} page(s) skipped.` : null,
        finishedAt,
        jobId,
      );
      if (audit && actorId != null) {
        await audit(id, actorId, 'Synced AI website source', source.title, `${crawled.pages.length} page(s)`);
      }
      return await serializeSource(await getSourceStmt.get(id, sourceId));
    } catch (error) {
      const failedAt = new Date().toISOString();
      const message = error.message || 'Website crawl failed.';
      if ((await getSourceStmt.get(id, sourceId))) {
        await updateCrawlJobStmt.run('failed', '[]', 0, message.slice(0, 300), failedAt, jobId);
        await updateSourceStateStmt.run('error', message.slice(0, 300), failedAt, id, sourceId);
      }
      throw error;
    }
  }

  async function createWebSource(workspace, actorId, input, { signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const mode = input?.mode === 'sitemap' ? 'sitemap' : 'website';
    const validated = validateCrawlUrl(input?.url, { demo, allowedHosts: allowedCrawlHosts });
    const title = trimField(input?.title || validated.hostname + (validated.pathname === '/' ? '' : validated.pathname), 180, 'a source name');
    const maxPages = optionalBoundedInt(input?.maxPages, 25, 1, 100);
    const maxDepth = optionalBoundedInt(input?.maxDepth, 2, 0, 4);
    const includePatterns = parsePatterns(input?.includePatterns, 'include');
    const excludePatterns = parsePatterns(input?.excludePatterns, 'exclude');

    const now = new Date().toISOString();
    const sourceId = Number((await insertSourceStmt.run(
      id, agent.id, mode, title, validated.href,
      JSON.stringify({ maxPages, maxDepth, includePatterns, excludePatterns }),
      'pending', now, now,
    )).lastInsertRowid);

    try {
      return await syncWebSource(id, actorId, sourceId, { signal });
    } catch (error) {
      await deleteSourceStmt.run(id, sourceId);
      throw error;
    }
  }

  const inFlightHelpSync = new Map();
  const inFlightSavedRepliesSync = new Map();
  const inFlightInternalSync = new Map();

  function cleanSavedReplyBody(body) {
    return String(body || '')
      .replace(/\{\{\s*(?:first_name|last_name|name|contact\.name|contact\.first_name)\s*\}\}/gi, '[customer]')
      .replace(/\{\{\s*(?:company|store|contact\.store)\s*\}\}/gi, '[store]')
      .replace(/\{\{[^}]+\}\}/g, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/ +([,.!?;:])/g, '$1')
      .trim();
  }

  async function serializeSync(inFlightMap, id, signal, runner) {
    while (inFlightMap.has(id)) {
      await inFlightMap.get(id).catch(() => {});
      if (signal?.aborted) throw Object.assign(new Error('Request aborted.'), { name: 'AbortError' });
    }
    const promise = runner();
    inFlightMap.set(id, promise);
    try {
      return await promise;
    } finally {
      if (inFlightMap.get(id) === promise) inFlightMap.delete(id);
    }
  }

  async function syncManagedSource({
    id,
    actorId,
    kind,
    title,
    enabled,
    enableStmt,
    buildItems,
    auditAction,
    failLabel,
    signal,
  }) {
    let agent = await aiAgents.getAgent(id);
    const existingSourceId = (await findSourceByKindStmt.get(id, agent.id, kind))?.id;
    if (!enabled(agent)) {
      if (actorId != null) {
        await enableStmt.run(1, new Date().toISOString(), id, agent.id);
        agent = await aiAgents.getAgent(id);
      } else {
        if (existingSourceId) {
          await deleteSourceStmt.run(id, existingSourceId);
          retriever.invalidate(id, agent.id);
        }
        return { synced: 0, source: null };
      }
    }

    const items = await buildItems(agent);
    const now = new Date().toISOString();
    const createdNew = !existingSourceId;
    const sourceId = existingSourceId ?? Number((await insertSourceStmt.run(
      id, agent.id, kind, title, null, '{}', 'indexing', now, now,
    )).lastInsertRowid);

    try {
      await applyDocumentSync(id, agent, sourceId, items, { signal });
    } catch (error) {
      if (createdNew) {
        await deleteSourceStmt.run(id, sourceId);
      } else if ((await getSourceStmt.get(id, sourceId))) {
        await updateSourceStateStmt.run('error', (error.message || `${failLabel} failed.`).slice(0, 300), new Date().toISOString(), id, sourceId);
      }
      throw error;
    }

    if (audit && actorId != null) {
      await audit(id, actorId, auditAction, title, `${items.length} item(s)`);
    }
    return { synced: items.length, source: await serializeSource(await getSourceStmt.get(id, sourceId)) };
  }

  async function runHelpCenterSyncOnce(id, actorId, { signal } = {}) {
    const slugRow = await getWorkspaceSlug.get(id);
    if (!slugRow) fail(404, 'Workspace not found.');
    const slug = slugRow.slug;

    return syncManagedSource({
      id,
      actorId,
      kind: 'help_center',
      title: 'Help Center Articles',
      enabled: agent => agent.includeHelpCenter,
      enableStmt: updateAgentIncludeHelpCenterStmt,
      auditAction: 'Synced Help Center to AI Agent',
      failLabel: 'Help Center sync',
      signal,
      async buildItems(agent) {
        const rows = await publishedHelpArticlesStmt.all(id);
        const deduped = new Map();
        for (const row of rows) {
          if (agent.helpCenterId && row.centerId !== agent.helpCenterId) continue;
          const key = `${row.articleId}:${row.locale}`;
          if (!deduped.has(key)) deduped.set(key, row);
        }

        const items = [];
        for (const row of deduped.values()) {
          const contentText = await articleContent(id, row);
          if (!contentText) continue;
          const title = row.title || `Article ${row.articleId}`;
          const path = helpPath(slug, row.centerSlug, { article: row.articleId, locale: row.locale });
          items.push({
            externalKey: `kb:${row.articleId}:${row.locale}`,
            title,
            url: path,
            articleId: row.articleId,
            centerSlug: row.centerSlug,
            locale: row.locale,
            contentText,
            contentHash: sha256(`${title}\n${path}\n${contentText}`),
            charCount: contentText.length,
            visibility: 'public',
          });
        }
        return items;
      },
    });
  }

  async function syncHelpCenter(workspace, actorId = null, { signal } = {}) {
    const id = wsId(workspace);
    return serializeSync(inFlightHelpSync, id, signal, () => runHelpCenterSyncOnce(id, actorId, { signal }));
  }

  async function syncSavedReplies(workspace, actorId = null, { signal } = {}) {
    const id = wsId(workspace);
    return serializeSync(inFlightSavedRepliesSync, id, signal, () => syncManagedSource({
      id,
      actorId,
      kind: 'saved_replies',
      title: 'Saved Replies (Macros)',
      enabled: agent => agent.includeSavedReplies,
      enableStmt: updateAgentIncludeSavedRepliesStmt,
      auditAction: 'Synced Saved Replies to AI Agent',
      failLabel: 'Saved Replies sync',
      signal,
      async buildItems() {
        const rows = await sharedSavedRepliesStmt.all(id);
        const items = [];
        for (const row of rows) {
          const cleaned = cleanSavedReplyBody(row.body);
          if (!cleaned) continue;
          const title = (row.title || `Saved Reply ${row.id}`).trim();
          const contentText = `${title}\n\n${cleaned}`;
          items.push({
            externalKey: `macro:${row.id}`,
            title,
            url: null,
            contentText,
            contentHash: sha256(contentText),
            charCount: contentText.length,
            visibility: 'public',
          });
        }
        return items;
      },
    }));
  }

  async function syncConversationKnowledge(workspace, actorId = null, entries = [], { signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const existingSourceId = (await findSourceByKindStmt.get(id, agent.id, 'conversations'))?.id;
    const list = Array.isArray(entries) ? entries.filter(item => item && item.question && item.answer) : [];
    if (!list.length) {
      if (existingSourceId) {
        await deleteSourceStmt.run(id, existingSourceId);
        retriever.invalidate(id, agent.id);
      }
      return { synced: 0, source: null, docMap: {} };
    }

    const items = list.map(entry => {
      const title = String(entry.topic || entry.question).trim().slice(0, 200);
      const question = String(entry.question).trim();
      const answer = String(entry.answer).trim();
      const contentText = `Question: ${question}\nAnswer: ${answer}`;
      return {
        externalKey: `distill:${entry.id}`,
        title,
        url: null,
        question,
        answer,
        contentText,
        contentHash: sha256(contentText),
        charCount: contentText.length,
        visibility: 'public',
      };
    });

    const now = new Date().toISOString();
    const createdNew = !existingSourceId;
    const sourceId = existingSourceId ?? Number((await insertSourceStmt.run(
      id, agent.id, 'conversations', 'Learned from Conversations', null, '{}', 'indexing', now, now,
    )).lastInsertRowid);

    try {
      await applyDocumentSync(id, agent, sourceId, items, { signal });
    } catch (error) {
      if (createdNew) {
        await deleteSourceStmt.run(id, sourceId);
      } else if ((await getSourceStmt.get(id, sourceId))) {
        await updateSourceStateStmt.run('error', (error.message || 'Conversation knowledge sync failed.').slice(0, 300), new Date().toISOString(), id, sourceId);
      }
      throw error;
    }

    const docRows = await db.prepare('SELECT id, external_key AS externalKey FROM ai_source_documents WHERE source_id = ?').all(sourceId);
    const docMap = Object.fromEntries(docRows.map(r => [r.externalKey, r.id]));
    if (audit && actorId != null) {
      await audit(id, actorId, 'Updated learned conversation knowledge', `${items.length} entry(s)`, '');
    }
    return { synced: items.length, source: await serializeSource(await getSourceStmt.get(id, sourceId)), docMap };
  }

  async function syncInternalArticles(workspace, actorId = null, { signal } = {}) {
    const id = wsId(workspace);
    return serializeSync(inFlightInternalSync, id, signal, () => syncManagedSource({
      id,
      actorId,
      kind: 'internal_articles',
      title: 'Internal Articles (Guidance Only)',
      enabled: agent => agent.includeInternalArticles,
      enableStmt: updateAgentIncludeInternalArticlesStmt,
      auditAction: 'Synced Internal Articles to AI Agent',
      failLabel: 'Internal Articles sync',
      signal,
      async buildItems() {
        const rows = await internalArticlesStmt.all(id);
        const deduped = new Map();
        for (const row of rows) {
          const key = `${row.articleId}:${row.locale}`;
          if (!deduped.has(key)) deduped.set(key, row);
        }
        const items = [];
        for (const row of deduped.values()) {
          const resolvedBody = knowledgeTools
            ? (await knowledgeTools.resolve(id, null, row.locale, row.body))
            : row.body;
          const bodyText = extractArticleText(resolvedBody) || articleSearchText(resolvedBody, true).replace(/\s+/g, ' ').trim();
          const parts = [row.description?.trim(), bodyText].filter(Boolean);
          const contentText = parts.join('\n\n');
          if (!contentText) continue;
          const title = row.title || `Internal Article ${row.articleId}`;
          items.push({
            externalKey: `internal_kb:${row.articleId}:${row.locale}`,
            title,
            url: null,
            articleId: row.articleId,
            locale: row.locale,
            contentText,
            contentHash: sha256(`internal\n${title}\n${contentText}`),
            charCount: contentText.length,
            visibility: 'internal',
          });
        }
        return items;
      },
    }));
  }

  async function syncConversationKnowledge(workspace, actorId = null, entries = [], { signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const existingSourceId = (await findSourceByKindStmt.get(id, agent.id, 'conversations'))?.id;
    const list = Array.isArray(entries) ? entries.filter(item => item && item.question && item.answer) : [];
    if (!list.length) {
      if (existingSourceId) {
        await deleteSourceStmt.run(id, existingSourceId);
        retriever.invalidate(id, agent.id);
      }
      return { synced: 0, source: null, docMap: {} };
    }

    const items = list.map(entry => {
      const title = String(entry.topic || entry.question).trim().slice(0, 200);
      const question = String(entry.question).trim();
      const answer = String(entry.answer).trim();
      const contentText = `Question: ${question}\nAnswer: ${answer}`;
      return {
        externalKey: `distill:${entry.id}`,
        title,
        url: null,
        question,
        answer,
        contentText,
        contentHash: sha256(contentText),
        charCount: contentText.length,
        visibility: 'public',
      };
    });

    const now = new Date().toISOString();
    const createdNew = !existingSourceId;
    const sourceId = existingSourceId ?? Number((await insertSourceStmt.run(
      id, agent.id, 'conversations', 'Learned from Conversations', null, '{}', 'indexing', now, now,
    )).lastInsertRowid);

    try {
      await applyDocumentSync(id, agent, sourceId, items, { signal });
    } catch (error) {
      if (createdNew) {
        await deleteSourceStmt.run(id, sourceId);
      } else if ((await getSourceStmt.get(id, sourceId))) {
        await updateSourceStateStmt.run('error', (error.message || 'Conversation knowledge sync failed.').slice(0, 300), new Date().toISOString(), id, sourceId);
      }
      throw error;
    }

    const docRows = await db.prepare('SELECT id, external_key AS externalKey FROM ai_source_documents WHERE source_id = ?').all(sourceId);
    const docMap = Object.fromEntries(docRows.map(r => [r.externalKey, r.id]));
    if (audit && actorId != null) {
      await audit(id, actorId, 'Updated learned conversation knowledge', `${items.length} entry(s)`, '');
    }
    return { synced: items.length, source: await serializeSource(await getSourceStmt.get(id, sourceId)), docMap };
  }

  async function toggleSource(workspace, actorId, sourceId, enabled) {
    const id = wsId(workspace);
    if (typeof enabled !== 'boolean') fail(400, 'Choose whether this source is enabled.');
    const existing = await getSourceStmt.get(id, sourceId);
    if (!existing) fail(404, 'Knowledge source not found.');
    const saved = transaction(async () => {
      await toggleSourceStmt.run(enabled ? 1 : 0, new Date().toISOString(), id, sourceId);
      if (audit && actorId != null) {
        await audit(id, actorId, enabled ? 'Enabled AI source' : 'Disabled AI source', existing.title, '');
      }
      return serializeSource(await getSourceStmt.get(id, sourceId));
    });
    retriever.invalidate(id, existing.agentId);
    return saved;
  }

  // 'low' ranks a source's passages below the Help Center and other sources, for material
  // such as past support answers that can be out of date.
  async function setSourcePriority(workspace, actorId, sourceId, priority) {
    const id = wsId(workspace);
    if (priority !== 'normal' && priority !== 'low') fail(400, 'Choose Normal or Below Help Center ranking.');
    const existing = await getSourceStmt.get(id, sourceId);
    if (!existing) fail(404, 'Knowledge source not found.');
    if (existing.kind === 'help_center') fail(400, 'Help Center articles always use normal ranking.');
    const saved = transaction(async () => {
      await setSourcePriorityStmt.run(priority, new Date().toISOString(), id, sourceId);
      if (audit && actorId != null) {
        await audit(id, actorId, priority === 'low' ? 'Ranked AI source below Help Center' : 'Restored normal AI source ranking', existing.title, '');
      }
      return serializeSource(await getSourceStmt.get(id, sourceId));
    });
    retriever.invalidate(id, existing.agentId);
    return saved;
  }

  async function deleteSource(workspace, actorId, sourceId) {
    const id = wsId(workspace);
    const existing = await getSourceStmt.get(id, sourceId);
    if (!existing) fail(404, 'Knowledge source not found.');
    await transaction(async () => {
      await deleteSourceStmt.run(id, sourceId);
      if (existing.kind === 'help_center') {
        await updateAgentIncludeHelpCenterStmt.run(0, new Date().toISOString(), id, existing.agentId);
      } else if (existing.kind === 'saved_replies') {
        await updateAgentIncludeSavedRepliesStmt.run(0, new Date().toISOString(), id, existing.agentId);
      } else if (existing.kind === 'internal_articles') {
        await updateAgentIncludeInternalArticlesStmt.run(0, new Date().toISOString(), id, existing.agentId);
      }
      if (audit && actorId != null) {
        await audit(id, actorId, 'Deleted AI knowledge source', existing.title, existing.kind);
      }
    });
    retriever.invalidate(id, existing.agentId);
    return { deleted: true, id: sourceId };
  }

  async function retrainAll(workspace, actorId, { signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    await syncHelpCenter(id, null, { signal });
    await syncSavedReplies(id, null, { signal });
    await syncInternalArticles(id, null, { signal });
    const chunks = await listAllChunksStmt.all(id, agent.id);
    if (!chunks.length) {
      return { reindexed: 0, ...await listSources(id) };
    }

    const texts = chunks.map(c => `${c.title}\n${c.heading}\n${c.content}`.trim());
    const { model, vectors } = await embedTextsBatch(id, agent, texts, signal, {
      requireKey: agent.embeddingProvider !== 'none',
    });
    const now = new Date().toISOString();
    await transaction(async () => {
      for (let i = 0; i < chunks.length; i++) {
        await updateChunkEmbeddingStmt.run(model, vectors[i] || null, now, chunks[i].id);
      }
    });
    retriever.invalidate(id, agent.id);
    if (audit && actorId != null) {
      await audit(id, actorId, 'Retrained AI knowledge embeddings', agent.name, `${chunks.length} chunk(s)`);
    }
    return { reindexed: chunks.length, ...await listSources(id) };
  }

  const syncTimers = new Map();
  const savedRepliesSyncTimers = new Map();
  const internalSyncTimers = new Map();

  function scheduleSync(timers, workspaceId, fn) {
    if (timers.has(workspaceId)) clearTimeout(timers.get(workspaceId));
    const timer = setTimeout(() => {
      timers.delete(workspaceId);
      void fn(workspaceId).then(() => {
        onSync?.(workspaceId);
      }).catch(() => { /* Background sync degrades silently; owner can trigger manual sync. */ });
    }, 150);
    timer.unref?.();
    timers.set(workspaceId, timer);
  }

  function scheduleHelpCenterSync(workspaceId) {
    scheduleSync(syncTimers, workspaceId, syncHelpCenter);
  }

  function scheduleSavedRepliesSync(workspaceId) {
    scheduleSync(savedRepliesSyncTimers, workspaceId, syncSavedReplies);
  }

  function scheduleInternalArticlesSync(workspaceId) {
    scheduleSync(internalSyncTimers, workspaceId, syncInternalArticles);
  }

  function clearWorkspace(workspaceId) {
    for (const timers of [syncTimers, savedRepliesSyncTimers, internalSyncTimers]) {
      const timer = timers.get(workspaceId);
      if (timer) {
        clearTimeout(timer);
        timers.delete(workspaceId);
      }
    }
    retriever.invalidate(workspaceId);
  }

  async function recover() {
    const now = new Date().toISOString();
    await recoverSourcesStmt.run(now);
    await recoverJobsStmt.run(now);
  }

  async function retrieve(workspace, query, opts = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const ignoreAbortOnly = err => {
      if (err?.name === 'AbortError' || opts?.signal?.aborted) throw err;
    };
    if (agent.includeHelpCenter && !(await findSourceByKindStmt.get(id, agent.id, 'help_center'))) {
      const centerFilter = agent.helpCenterId ?? null;
      if ((await hasPublishedHelpArticlesStmt.get(id, centerFilter, centerFilter))) {
        await syncHelpCenter(id, null, { signal: opts?.signal }).catch(ignoreAbortOnly);
      }
    }
    if (agent.includeSavedReplies && !(await findSourceByKindStmt.get(id, agent.id, 'saved_replies'))) {
      if ((await hasSharedSavedRepliesStmt.get(id))) {
        await syncSavedReplies(id, null, { signal: opts?.signal }).catch(ignoreAbortOnly);
      }
    }
    if (agent.includeInternalArticles && !(await findSourceByKindStmt.get(id, agent.id, 'internal_articles'))) {
      if ((await hasInternalArticlesStmt.get(id))) {
        await syncInternalArticles(id, null, { signal: opts?.signal }).catch(ignoreAbortOnly);
      }
    }
    return retriever.retrieve(workspace, query, {
      ...opts,
      allowInternal: opts?.allowInternal ?? Boolean(agent.includeInternalArticles),
    });
  }

  return {
    listSources,
    catalog,
    testTopics,
    testSourcesCurrent,
    createTextSource,
    createQaSource,
    instantAnswer: retriever.instantAnswer,
    // For process-events.mjs: what another process changed, and telling the others what this one changed.
    forgetRetrieval: retriever.forget,
    onRetrievalChange: retriever.onChange,
    setInstantReply,
    saveQaEntry,
    deleteQaEntry,
    createFileSource,
    createWebSource,
    syncWebSource,
    syncHelpCenter,
    syncSavedReplies,
    syncInternalArticles,
    syncConversationKnowledge,
    toggleSource,
    setSourcePriority,
    deleteSource,
    retrainAll,
    retrieve,
    scheduleHelpCenterSync,
    scheduleSavedRepliesSync,
    scheduleInternalArticlesSync,
    clearWorkspace,
    recover,
  };
}
