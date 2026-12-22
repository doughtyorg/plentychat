import { createHash } from 'node:crypto';

// Score multiplier for sources marked "Rank below Help Center". Help Center chunks get 1.15,
// so a low-priority passage needs about twice the relevance to outrank an article.
export const LOW_PRIORITY_WEIGHT = 0.6;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'your', 'have', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'can', 'not', 'but', 'what', 'when', 'where', 'which',
  'who', 'how', 'why', 'all', 'any', 'our', 'out', 'you', 'they', 'them', 'their', 'there',
  'then', 'than', 'into', 'about', 'more', 'some', 'such', 'only', 'also', 'been', 'being',
  'to', 'it', 'is', 'in', 'on', 'of', 'at', 'do', 'does', 'did', 'be', 'by', 'or', 'as', 'an',
  'if', 'so', 'my', 'me', 'we', 'us', 'he', 'she', 'his', 'her', 'its', 'am', 'has', 'had',
  'very', 'just', 'too', 'get', 'got', 'take', 'takes', 'please', 'thanks', 'thank', 'hello',
  'hey', 'hi',
]);

export function encodeVector(vector) {
  if (!vector) return null;
  const f32 = vector instanceof Float32Array ? vector : Float32Array.from(vector);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

export function decodeVector(blob) {
  if (!blob || blob.byteLength < 4 || blob.byteLength % 4 !== 0) return null;
  const slice = blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength);
  return new Float32Array(slice);
}

function collapseDouble(s) {
  if (s.length > 3 && /([bdgmnprt])\1$/.test(s)) return s.slice(0, -1);
  if (s.length > 5 && /ll$/.test(s)) return s.slice(0, -1);
  return s;
}

export function stemToken(token) {
  const w = String(token || '').toLowerCase();
  if (!/^[a-z]+$/.test(w)) return w;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 6 && w.endsWith('ation')) return collapseDouble(w.slice(0, -5));
  if (w.length > 6 && w.endsWith('ment')) return w.slice(0, -4);
  if (w.length > 5 && w.endsWith('ing')) return collapseDouble(w.slice(0, -3));
  if (w.length > 4 && w.endsWith('ed')) return collapseDouble(w.slice(0, -2));
  if (w.length > 4 && /(?:shes|ches|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) return w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ly')) return w.slice(0, -2);
  return w;
}

export function tokenize(text) {
  const raw = String(text || '').toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [];
  const out = [];
  for (const token of raw) {
    if (STOPWORDS.has(token)) continue;
    const stemmed = stemToken(token);
    if (stemmed.length >= 2 && !STOPWORDS.has(stemmed)) out.push(stemmed);
  }
  return out;
}

/**
 * @param {Awaited<ReturnType<typeof import('./ai-messages.mjs').sanitizeMessages>>} messages
 */
export function buildRetrievalQuery(messages) {
  const userMessages = Array.isArray(messages)
    ? messages.filter(m => m && m.role === 'user' && typeof m.content === 'string' && m.content.trim()).map(m => m.content.trim())
    : [];
  if (!userMessages.length) return '';
  const last = userMessages.at(-1);
  const prev = userMessages.length >= 2 ? userMessages.at(-2) : '';
  if (
    prev && (
      tokenize(last).length <= 5 ||
      /\b(it|that|this|they|them|those|these|there)\b/i.test(last) ||
      /^(?:what|how)\s+about\b|^and\b/i.test(last)
    )
  ) {
    return `${prev.slice(0, 600)}\n${last.slice(0, 600)}`;
  }
  return last;
}

export function decomposeQuery(query) {
  const clean = String(query || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const clauses = clean
    .split(/(?:[?;!\n]+|\band\s+also\b|\bplus\b|,\s*(?:and\s+)?|\band\b)/i)
    .map(part => part.trim())
    .filter(part => part.length >= 6 && tokenize(part).length >= 2);
  const out = [clean];
  for (const clause of clauses) {
    if (clause.toLowerCase() === clean.toLowerCase()) continue;
    if (out.some(existing => existing.toLowerCase() === clause.toLowerCase())) continue;
    out.push(clause);
    if (out.length >= 3) break;
  }
  return out;
}

function buildTermFreqs(tokens) {
  const map = new Map();
  for (const token of tokens) {
    map.set(token, (map.get(token) || 0) + 1);
  }
  return map;
}

function dotProduct(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function createAiRetriever(db, { aiAgents, aiConfig, maxAgeMs = db.dialect === 'postgres' ? 60_000 : Infinity }) {
  const loadChunksStmt = db.prepare(`
    SELECT
      c.id,
      c.document_id AS documentId,
      c.source_id AS sourceId,
      c.heading,
      c.content,
      c.embedding_model AS embeddingModel,
      c.embedding,
      d.title,
      d.url,
      d.article_id AS articleId,
      d.center_slug AS centerSlug,
      d.locale,
      d.question,
      CASE WHEN s.kind = 'qa' AND d.instant_reply = 1 AND d.visibility = 'public'
        AND s.status = 'ready' THEN d.answer END AS instantAnswer,
      d.visibility,
      s.kind AS sourceKind,
      json_extract(s.config_json, '$.priority') AS sourcePriority
    FROM ai_chunks c
    JOIN ai_source_documents d ON d.id = c.document_id
    JOIN ai_sources s ON s.id = c.source_id
    WHERE c.workspace_id = ? AND c.agent_id = ? AND s.enabled = 1
    ORDER BY c.id
  `);

  // Each agent's index is kept until its knowledge changes. With several processes (Postgres), the one that changed it
  // tells the others (onChange, process-events.mjs), and an index is also built again after maxAgeMs, in case another
  // process rebuilt it from data a transaction had not committed yet.
  const cache = new Map();
  // Counts knowledge changes (everywhere, per workspace and per agent), so a retrieval can tell that its agent's
  // index went stale while it waited.
  let changes = 0;
  const generations = new Map();
  const bump = key => generations.set(key, (generations.get(key) ?? 0) + 1);
  const stamp = (workspaceId, agentId) =>
    `${changes}/${generations.get(String(workspaceId)) ?? 0}/${generations.get(cacheKey(workspaceId, agentId)) ?? 0}`;
  let changed = null;
  let ftsStmt = undefined;

  // The chunks a large knowledge base ranks: those whose words match the question's. SQLite searches its FTS5 table
  // ai_chunks_fts; Postgres, the GIN index ai_chunks_search (postgres-schema.mjs) over the same heading and content.
  const ftsQuery = db.dialect === 'postgres' ? `
          SELECT c.id AS chunkId
          FROM ai_chunks c
          JOIN ai_sources s ON s.id = c.source_id
          WHERE to_tsvector('simple', COALESCE(c.heading, '') || ' ' || COALESCE(c.content, '')) @@ to_tsquery('simple', ?1)
            AND c.workspace_id = ?2
            AND c.agent_id = ?3
            AND s.enabled = 1
          ORDER BY ts_rank_cd(to_tsvector('simple', COALESCE(c.heading, '') || ' ' || COALESCE(c.content, '')), to_tsquery('simple', ?1)) DESC, c.id
          LIMIT 120
        ` : `
          SELECT f.rowid AS chunkId
          FROM ai_chunks_fts f
          JOIN ai_chunks c ON c.id = f.rowid
          JOIN ai_sources s ON s.id = c.source_id
          WHERE ai_chunks_fts MATCH ?1
            AND c.workspace_id = ?2
            AND c.agent_id = ?3
            AND s.enabled = 1
          ORDER BY bm25(ai_chunks_fts)
          LIMIT 120
        `;
  // Any of the question's words, each as a phrase of its letters and digits: "e-mail" is e then mail.
  const ftsExpression = tokens => {
    const words = tokens.slice(0, 12).map(token => token.replace(/["*^():-]/g, '').trim()).filter(Boolean);
    if (db.dialect !== 'postgres') return words.map(word => `"${word}"`).join(' OR ');
    return words.map(word => word.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' <-> ')).filter(Boolean).join(' | ');
  };

  async function queryFtsCandidates(workspaceId, agentId, tokens) {
    if (!tokens.length) return null;
    if (ftsStmt === undefined) {
      try {
        ftsStmt = db.prepare(ftsQuery);
      } catch {
        ftsStmt = null;
      }
    }
    if (!ftsStmt) return null;
    const expr = ftsExpression(tokens);
    if (!expr) return null;
    try {
      const rows = await ftsStmt.all(expr, workspaceId, agentId);
      return rows.length ? new Set(rows.map(r => r.chunkId)) : null;
    } catch (error) {
      // Ranking still works without it, over every chunk; say so, since it is slower and ranks differently.
      console.warn('The AI agent full-text search failed: ' + error.message);
      return null;
    }
  }

  function cacheKey(workspaceId, agentId) {
    return `${workspaceId}:${agentId}`;
  }

  // Forgets an agent's index (or every index of a workspace, or with no workspace every index) in this process.
  function forget(workspaceId = null, agentId = null) {
    if (workspaceId === null || workspaceId === undefined) {
      changes++;
      cache.clear();
      return;
    }
    if (agentId !== null && agentId !== undefined) {
      bump(cacheKey(workspaceId, agentId));
      cache.delete(cacheKey(workspaceId, agentId));
      return;
    }
    bump(String(workspaceId));
    const prefix = `${workspaceId}:`;
    for (const key of cache.keys()) {
      if (key.startsWith(prefix)) cache.delete(key);
    }
  }

  // After a change to an agent's knowledge: forgets it here and tells the other processes.
  function invalidate(workspaceId, agentId = null) {
    forget(workspaceId, agentId);
    changed?.(workspaceId, agentId ?? null);
  }

  async function getIndex(workspaceId, agentId) {
    const key = cacheKey(workspaceId, agentId);
    const existing = cache.get(key);
    if (existing && Date.now() - existing.builtAt <= maxAgeMs) return existing;
    const generation = stamp(workspaceId, agentId);
    const builtAt = Date.now();

    const rows = await loadChunksStmt.all(workspaceId, agentId);
    const answers = new Map();
    const df = new Map();
    const postings = new Map();
    let totalLen = 0;
    const chunks = rows.map((row, idx) => {
      if (row.sourceKind === 'qa' && row.question) {
        const question = row.question.trim().toLowerCase();
        // Conflicting copies, including unapproved duplicates, always go through retrieval.
        answers.set(question, answers.has(question) || !row.instantAnswer ? null
          : { id: row.id, documentId: row.documentId, title: row.title, answer: row.instantAnswer });
      }
      const bodyTokens = tokenize(row.content);
      const headerTokens = tokenize(`${row.title} ${row.heading} ${row.question || ''}`);
      const termFreqs = buildTermFreqs(bodyTokens);
      for (const t of headerTokens) {
        termFreqs.set(t, (termFreqs.get(t) || 0) + 2);
      }
      for (const term of termFreqs.keys()) {
        df.set(term, (df.get(term) || 0) + 1);
        let list = postings.get(term);
        if (!list) {
          list = [];
          postings.set(term, list);
        }
        list.push(idx);
      }
      const docLen = Math.max(1, bodyTokens.length + headerTokens.length * 2);
      totalLen += docLen;
      return {
        id: row.id,
        idx,
        documentId: row.documentId,
        sourceId: row.sourceId,
        sourceKind: row.sourceKind,
        lowPriority: row.sourcePriority === 'low',
        title: row.title,
        url: row.url,
        articleId: row.articleId,
        centerSlug: row.centerSlug,
        locale: row.locale,
        question: row.question,
        questionTokens: row.question ? new Set(tokenize(row.question)) : null,
        headerTokenSet: new Set(headerTokens),
        heading: row.heading,
        content: row.content,
        visibility: row.visibility,
        embeddingModel: row.embeddingModel,
        vector: decodeVector(row.embedding),
        termFreqs,
        docLen,
      };
    });

    const avgDocLen = chunks.length ? totalLen / chunks.length : 1;
    // Both caches share the index lifetime. Invalidating a source drops them together.
    const index = { chunks, df, postings, avgDocLen, answers, searches: new Map(), generation, builtAt };
    // Knowledge that changed while this one loaded makes it stale already: use it for this question only.
    if (stamp(workspaceId, agentId) === generation) cache.set(key, index);
    return index;
  }

  async function instantAnswer(workspaceId, agentId, question) {
    if (!question || question.length > 500) return null;
    const answer = (await getIndex(workspaceId, agentId)).answers.get(question.trim().toLowerCase());
    return answer ? { ...answer } : null;
  }

  async function retrieve(workspace, query, { agentId = null, topK = 6, allowInternal = undefined, ftsThreshold = 2000, signal } = {}) {
    const workspaceId = workspace && typeof workspace === 'object' ? workspace.id : workspace;
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) return { chunks: [], citations: [] };

    const agent = await aiAgents.getAgent(workspaceId);
    const targetAgentId = agentId || agent.id;
    const includeInternal = allowInternal === undefined ? Boolean(agent.includeInternalArticles) : Boolean(allowInternal);
    const index = await getIndex(workspaceId, targetAgentId);
    if (signal?.aborted) signal.throwIfAborted();
    const limit = Math.max(1, Math.min(12, topK));
    const key = createHash('sha256').update(JSON.stringify([
      cleanQuery, agent.revision, agent.embeddingProvider, agent.embeddingModel, includeInternal, limit, ftsThreshold,
    ])).digest('hex');
    // Retain ranked references only, never the raw query, query vectors or customer profiles.
    const { searches } = index;
    const cached = searches.get(key);
    if (cached) {
      searches.delete(key);
      if (cached.expires > Date.now()) {
        searches.set(key, cached);
        return formatResults(cached.top, true);
      }
    }
    const pool = includeInternal ? index.chunks : index.chunks.filter(chunk => chunk.visibility === 'public');
    if (!pool.length) return { chunks: [], citations: [] };

    const subQueries = decomposeQuery(cleanQuery);
    const queryTokens = tokenize(subQueries.join(' '));
    const uniqueQueryTokens = [...new Set(queryTokens)];
    const subQueryTokenSets = subQueries.map(sq => new Set(tokenize(sq))).filter(set => set.size > 0);
    const N = index.chunks.length;
    const k1 = 1.5;
    const b = 0.75;

    const ftsIds = pool.length > ftsThreshold ? await queryFtsCandidates(workspaceId, targetAgentId, uniqueQueryTokens) : null;
    const bm25Scores = new Float64Array(pool.length);
    if (uniqueQueryTokens.length) {
      const poolIndexByChunkIdx = includeInternal ? null : new Map(pool.map((c, pIdx) => [c.idx, pIdx]));
      const matchingPoolIndices = new Set();
      for (const term of uniqueQueryTokens) {
        const list = index.postings.get(term);
        if (!list) continue;
        for (const globalIdx of list) {
          const pIdx = poolIndexByChunkIdx ? poolIndexByChunkIdx.get(globalIdx) : globalIdx;
          if (pIdx !== undefined) matchingPoolIndices.add(pIdx);
        }
      }
      for (const i of matchingPoolIndices) {
        const chunk = pool[i];
        if (ftsIds && !ftsIds.has(chunk.id)) continue;
        let score = 0;
        for (const term of uniqueQueryTokens) {
          const tf = chunk.termFreqs.get(term);
          if (!tf) continue;
          const docFreq = index.df.get(term) || 0;
          const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
          const denom = tf + k1 * (1 - b + b * (chunk.docLen / index.avgDocLen));
          score += idf * ((tf * (k1 + 1)) / denom);
        }
        bm25Scores[i] = score;
      }
    }

    let queryVector = null;
    const expectedEmbedModel = agent.embeddingProvider !== 'none' ? agent.embeddingModel : null;
    const hasVectors = expectedEmbedModel && pool.some(c => c.vector && c.embeddingModel === expectedEmbedModel);
    if (hasVectors) {
      try {
        const embedKey = await aiAgents.embeddingKey(workspaceId, agent.embeddingProvider);
        if (embedKey) {
          const vectors = await aiConfig.embedTexts({
            provider: agent.embeddingProvider,
            model: expectedEmbedModel,
            apiKey: embedKey,
            texts: [cleanQuery],
            signal,
          });
          queryVector = vectors[0] || null;
        }
      } catch {
        // Degrade cleanly to lexical BM25 if key decryption or embedding endpoint fails.
        queryVector = null;
      }
    }

    if (signal?.aborted) signal.throwIfAborted();
    // A source may have changed while the embedding request was in flight.
    if (stamp(workspaceId, targetAgentId) !== index.generation) {
      return { chunks: [], citations: [] };
    }
    const vecScores = new Float64Array(pool.length);
    if (queryVector) {
      for (let i = 0; i < pool.length; i++) {
        const chunk = pool[i];
        if (!chunk.vector || chunk.embeddingModel !== expectedEmbedModel) continue;
        vecScores[i] = dotProduct(queryVector, chunk.vector);
      }
    }

    const bm25Order = [];
    const vecOrder = [];
    for (let i = 0; i < pool.length; i++) {
      if (bm25Scores[i] > 0) bm25Order.push(i);
      if (vecScores[i] > 0.15) vecOrder.push(i);
    }
    bm25Order.sort((a, bIdx) => bm25Scores[bIdx] - bm25Scores[a]);
    vecOrder.sort((a, bIdx) => vecScores[bIdx] - vecScores[a]);

    const bm25Rank = new Map(bm25Order.map((idx, rank) => [idx, rank + 1]));
    const vecRank = new Map(vecOrder.map((idx, rank) => [idx, rank + 1]));

    const candidates = new Set([...bm25Order.slice(0, 40), ...vecOrder.slice(0, 40)]);
    const scored = [];
    for (const idx of candidates) {
      const chunk = pool[idx];
      let score = 0;
      const rB = bm25Rank.get(idx);
      const rV = vecRank.get(idx);
      if (rB !== undefined) score += 1 / (60 + rB);
      if (rV !== undefined) score += (vecScores[idx] >= 0.30 ? 1.25 : 1.0) / (60 + rV);
      if (uniqueQueryTokens.length && chunk.headerTokenSet?.size) {
        const headerOverlap = uniqueQueryTokens.filter(t => chunk.headerTokenSet.has(t)).length;
        if (headerOverlap > 0) {
          score *= 1 + 0.2 * (headerOverlap / uniqueQueryTokens.length);
        }
      }
      if (chunk.sourceKind === 'qa') {
        let qaBoost = 1.35;
        if (chunk.questionTokens?.size && uniqueQueryTokens.length) {
          const overlap = uniqueQueryTokens.filter(t => chunk.questionTokens.has(t)).length;
          if (overlap / Math.max(1, chunk.questionTokens.size) >= 0.5) qaBoost = 1.55;
        }
        score *= qaBoost;
      } else if (chunk.sourceKind === 'help_center') {
        score *= 1.15;
      } else if (chunk.sourceKind === 'saved_replies') {
        score *= 1.12;
      } else if (chunk.sourceKind === 'internal_articles') {
        score *= 1.10;
      } else if (chunk.sourceKind === 'conversations') {
        score *= 1.08;
      }
      // A source the workspace ranks below its Help Center, such as a file of past support answers.
      if (chunk.lowPriority) score *= LOW_PRIORITY_WEIGHT;
      // Cosine similarity of the closest embedding: the 0–1 confidence score Activity shows.
      const similarity = queryVector && chunk.vector && chunk.embeddingModel === expectedEmbedModel ? vecScores[idx] : null;
      scored.push({ chunk, score, similarity });
    }

    // Stage-2 Reranking: bigram/phrase fit, sub-query coverage, and per-document diversity cap
    scored.sort((a, bItem) => bItem.score - a.score);
    const queryBigrams = [];
    for (let i = 0; i < queryTokens.length - 1; i++) {
      queryBigrams.push(`${queryTokens[i]} ${queryTokens[i + 1]}`);
    }
    const rerankPool = scored.slice(0, 24).map(({ chunk, score, similarity }) => {
      let adjusted = score;
      if (queryBigrams.length) {
        const normChunk = tokenize(`${chunk.title} ${chunk.heading} ${chunk.content}`).join(' ');
        let bigramHits = 0;
        for (const bg of queryBigrams) {
          if (normChunk.includes(bg)) bigramHits++;
        }
        if (bigramHits > 0) {
          adjusted *= 1 + Math.min(0.20, 0.10 * bigramHits);
        }
      }
      if (subQueryTokenSets.length > 1) {
        let coveredSubs = 0;
        for (const sqSet of subQueryTokenSets) {
          let hits = 0;
          for (const tok of sqSet) {
            if (chunk.termFreqs.has(tok)) hits++;
          }
          if (hits >= Math.min(2, sqSet.size)) coveredSubs++;
        }
        if (coveredSubs > 1) adjusted *= 1.08;
      }
      return { chunk, score: adjusted, similarity };
    });
    rerankPool.sort((a, bItem) => bItem.score - a.score);

    const docCounts = new Map();
    const top = [];
    const deferred = [];
    for (const item of rerankPool) {
      const seenDocCount = docCounts.get(item.chunk.documentId) || 0;
      if (seenDocCount < 2) {
        docCounts.set(item.chunk.documentId, seenDocCount + 1);
        top.push(item);
        if (top.length >= limit) break;
      } else {
        deferred.push(item);
      }
    }
    for (const item of deferred) {
      if (top.length >= limit) break;
      top.push(item);
    }
    // Lower-priority passages always come after the rest, so the model reads them last.
    top.sort((a, bItem) => Number(a.chunk.lowPriority) - Number(bItem.chunk.lowPriority));

    // Don't let a temporary embedding failure displace a healthy vector search.
    if (!hasVectors || queryVector) {
      searches.set(key, { top, expires: Date.now() + 10 * 60_000 });
      if (searches.size > 256) searches.delete(searches.keys().next().value);
    }
    return formatResults(top, false);
  }

  function formatResults(top, searchHit) {
    const chunks = top.map(({ chunk, score, similarity }) => ({
      id: chunk.id,
      sourceId: chunk.sourceId,
      sourceKind: chunk.sourceKind,
      lowPriority: chunk.lowPriority,
      documentId: chunk.documentId,
      title: chunk.title,
      url: chunk.url,
      articleId: chunk.articleId,
      centerSlug: chunk.centerSlug,
      locale: chunk.locale,
      heading: chunk.heading,
      content: chunk.content,
      visibility: chunk.visibility,
      score: Math.round(score * 10000) / 10000,
      similarity: Number.isFinite(similarity) ? Math.round(Math.max(0, Math.min(1, similarity)) * 1000) / 1000 : null,
    }));

    const seenCitations = new Set();
    const citations = [];
    for (const chunk of chunks) {
      if (chunk.visibility === 'internal') continue;
      const key = chunk.articleId ? `article:${chunk.articleId}:${chunk.locale || ''}`
        : chunk.url ? `url:${chunk.url}`
        : `doc:${chunk.documentId}`;
      if (seenCitations.has(key)) continue;
      seenCitations.add(key);
      citations.push({
        title: chunk.title,
        url: chunk.url,
        articleId: chunk.articleId,
        centerSlug: chunk.centerSlug,
        locale: chunk.locale,
        sourceKind: chunk.sourceKind,
      });
    }

    return { chunks, citations, searchHit };
  }

  return { retrieve, invalidate, forget, onChange: fn => { changed = fn; }, instantAnswer };
}
