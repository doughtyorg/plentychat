// AI Agent Activity: every conversation the AI agent answered, like Chatbase's Activity > Conversations.
// Teammates review replies here (confidence, feedback, actions) and revise weak ones into Q&A.
import { TEMPERAMENT_NEGATIVE, TEMPERAMENT_POSITIVE, temperamentLabel } from './ai-temperament.mjs';
import { mapInOrder } from './in-order.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
const PAGE_SIZE = 40;
const EXPORT_LIMIT = 200;
const STATES = new Set(['active', 'resolved_by_ai', 'handed_off', 'paused']);
const CHANNEL_PATTERN = /^[a-z0-9_-]{1,40}$/;
const TOOL_PATTERN = /^[A-Za-z0-9_.-]{1,80}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

// The Q&A a revised reply created is found by this key, so revising it again updates the same entry.
export const revisionKey = runId => `qa:run:${runId}`;

function wsId(workspace) {
  return workspace && typeof workspace === 'object' ? workspace.id : workspace;
}

function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

// A date bound is a UTC day (YYYY-MM-DD) or an exact instant. The Desk sends instants for the
// teammate's local midnights, so "today" means their day rather than UTC's.
function bound(value, label, { end = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && INSTANT.test(value) && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  if (typeof value !== 'string' || !DAY.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    fail(400, `Enter ${label} as YYYY-MM-DD.`);
  }
  const start = Date.parse(`${value}T00:00:00Z`);
  return new Date(end ? start + 86_400_000 : start).toISOString();
}

function likePattern(text) {
  return `%${text.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
}

// Filters arrive as query-string values; anything unknown is refused rather than ignored.
export function parseActivityFilters(params) {
  const get = name => {
    const value = params.get(name);
    return value === null ? '' : value.trim();
  };
  const filters = {};
  filters.from = bound(get('from'), 'a start date');
  filters.to = bound(get('to'), 'an end date', { end: true });
  if (filters.from && filters.to && filters.from >= filters.to) fail(400, 'Choose an end date on or after the start date.');
  const q = get('q');
  if (q.length > 200) fail(400, 'Search for at most 200 characters.');
  filters.q = q || null;
  const conversationId = get('conversation');
  if (conversationId) {
    const n = Number(conversationId.replace(/^#/, ''));
    if (!Number.isSafeInteger(n) || n < 1) fail(400, 'Enter a conversation ID number.');
    filters.conversationId = n;
  }
  const channel = get('channel');
  if (channel) {
    if (!CHANNEL_PATTERN.test(channel)) fail(400, 'Choose a channel.');
    filters.channel = channel;
  }
  const state = get('state');
  if (state) {
    if (!STATES.has(state)) fail(400, 'Choose a conversation state.');
    filters.state = state;
  }
  const feedback = get('feedback');
  if (feedback) {
    if (feedback !== 'up' && feedback !== 'down') fail(400, 'Choose thumbs up or thumbs down.');
    filters.feedback = feedback;
  }
  const confidence = get('confidence');
  if (confidence) {
    const n = Number(confidence);
    if (!Number.isFinite(n) || n <= 0 || n >= 1) fail(400, 'Choose a confidence score between 0 and 1.');
    filters.confidence = n;
  }
  const temperament = get('temperament');
  if (temperament) {
    if (temperament !== 'negative' && temperament !== 'positive') fail(400, 'Choose a positive or negative temperament.');
    filters.temperament = temperament;
  }
  const action = get('action');
  if (action) {
    if (!TOOL_PATTERN.test(action)) fail(400, 'Choose an action.');
    filters.action = action;
  }
  const actionResult = get('actionResult');
  if (actionResult) {
    if (actionResult !== 'ok' && actionResult !== 'error') fail(400, 'Choose an action result.');
    filters.actionResult = actionResult;
  }
  const email = get('email');
  if (email) {
    if (email.length > 200) fail(400, 'Enter at most 200 characters for the email.');
    filters.email = email.toLowerCase();
  }
  const offset = Number(get('offset') || 0);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000) fail(400, 'Enter a valid page offset.');
  filters.offset = offset;
  return filters;
}

// The conversation's temperament is its latest scored reply's: how the customer feels now.
const LATEST_TEMPERAMENT = '(SELECT tr.temperament FROM ai_runs tr WHERE tr.id = r.temperamentRunId)';

// Neutral is left out, so it is never listed.
function temperamentOf(score) {
  const label = temperamentLabel(score);
  return label ? { label, score } : null;
}

/**
 * @param {import('./db.mjs').Database} db
 */
export function openAiActivity(db) {
  function filterSql(workspaceId, filters) {
    const where = [];
    const params = [];
    if (filters.from) { where.push('r.lastAt >= ?'); params.push(filters.from); }
    if (filters.to) { where.push('r.firstAt < ?'); params.push(filters.to); }
    if (filters.conversationId) { where.push('c.id = ?'); params.push(filters.conversationId); }
    if (filters.channel) { where.push('COALESCE(c.relay_channel, c.channel) = ?'); params.push(filters.channel); }
    if (filters.state === 'resolved_by_ai') {
      where.push("(c.ai_state = 'resolved_by_ai' OR (c.ai_state = 'active' AND c.status = 'resolved'))");
    } else if (filters.state === 'active') {
      where.push("c.ai_state = 'active' AND c.status <> 'resolved'");
    } else if (filters.state) {
      where.push('c.ai_state = ?');
      params.push(filters.state);
    }
    if (filters.feedback === 'down') where.push('r.thumbsDown > 0');
    if (filters.feedback === 'up') where.push('r.thumbsUp > 0');
    if (filters.confidence) { where.push('r.minConfidence <= ?'); params.push(filters.confidence); }
    if (filters.temperament === 'negative') { where.push(`${LATEST_TEMPERAMENT} <= ?`); params.push(TEMPERAMENT_NEGATIVE); }
    if (filters.temperament === 'positive') { where.push(`${LATEST_TEMPERAMENT} >= ?`); params.push(TEMPERAMENT_POSITIVE); }
    if (filters.email) { where.push("LOWER(COALESCE(p.email, '')) LIKE ? ESCAPE '\\'"); params.push(likePattern(filters.email)); }
    if (filters.q) {
      where.push(`EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.sender IN ('customer', 'agent')
        AND m.body LIKE ? ESCAPE '\\')`);
      params.push(likePattern(filters.q));
    }
    if (filters.action || filters.actionResult) {
      const checks = [];
      if (filters.action) { checks.push("json_extract(t.value, '$.name') = ?"); params.push(workspaceId, filters.action); }
      else params.push(workspaceId);
      if (filters.actionResult === 'ok') checks.push("json_extract(t.value, '$.ok') = 1");
      if (filters.actionResult === 'error') {
        checks.push("json_extract(t.value, '$.ok') = 0 AND json_extract(t.value, '$.pendingConfirmation') IS NULL");
      }
      where.push(`EXISTS (SELECT 1 FROM ai_runs tr, json_each(tr.tool_calls_json) t
        WHERE tr.workspace_id = ? AND tr.conversation_id = c.id AND ${checks.join(' AND ')})`);
    }
    return { where: where.length ? `AND ${where.join(' AND ')}` : '', params };
  }

  // One row per conversation with at least one AI reply.
  const listSql = (where) => `WITH r AS (
      SELECT conversation_id AS cid, COUNT(*) AS replies,
        SUM(CASE WHEN feedback = 'down' THEN 1 ELSE 0 END) AS thumbsDown,
        SUM(CASE WHEN feedback = 'up' THEN 1 ELSE 0 END) AS thumbsUp,
        MAX(escalated) AS escalated, MIN(confidence) AS minConfidence,
        MAX(CASE WHEN temperament IS NOT NULL THEN id END) AS temperamentRunId,
        MIN(created_at) AS firstAt, MAX(created_at) AS lastAt
      FROM ai_runs WHERE workspace_id = ? AND conversation_id IS NOT NULL AND message_id IS NOT NULL
      GROUP BY conversation_id
    )
    SELECT c.id, c.subject, c.status, c.ai_state AS aiState, COALESCE(c.relay_channel, c.channel) AS channel,
      c.updated_at AS updatedAt, c.contact_id AS contactId, p.name AS contactName, p.email AS contactEmail,
      r.replies, r.thumbsDown, r.thumbsUp, r.escalated, r.minConfidence, r.firstAt, r.lastAt,
      ${LATEST_TEMPERAMENT} AS temperament,
      (SELECT m.body FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'customer' AND m.body <> ''
        ORDER BY m.id LIMIT 1) AS firstQuestion,
      (SELECT m.body FROM messages m WHERE m.conversation_id = c.id AND m.sender = 'agent' AND m.body <> ''
        ORDER BY m.id LIMIT 1) AS firstReply
    FROM r JOIN conversations c ON c.id = r.cid AND c.workspace_id = ?
    LEFT JOIN contacts p ON p.id = c.contact_id
    WHERE 1 = 1 ${where}
    ORDER BY c.updated_at DESC, c.id DESC
    LIMIT ? OFFSET ?`;

  const facetActions = db.prepare(`SELECT DISTINCT json_extract(t.value, '$.name') AS name
    FROM ai_runs r, json_each(r.tool_calls_json) t
    WHERE r.workspace_id = ? AND r.conversation_id IS NOT NULL AND r.created_at >= ? AND r.tool_calls_json <> '[]'
    ORDER BY name LIMIT 60`);
  const facetChannels = db.prepare(`SELECT DISTINCT COALESCE(c.relay_channel, c.channel) AS channel
    FROM conversations c WHERE c.workspace_id = ? AND c.ai_agent_id IS NOT NULL ORDER BY channel LIMIT 20`);

  const conversationStmt = db.prepare(`SELECT c.id, c.subject, c.status, c.ai_state AS aiState,
      c.ai_handoff_reason AS aiHandoffReason, COALESCE(c.relay_channel, c.channel) AS channel,
      c.updated_at AS updatedAt, c.contact_id AS contactId, p.name AS contactName, p.email AS contactEmail,
      u.name AS assigneeName, t.name AS teamName,
      (SELECT MIN(m.created_at) FROM messages m WHERE m.conversation_id = c.id) AS createdAt
    FROM conversations c
    LEFT JOIN contacts p ON p.id = c.contact_id
    LEFT JOIN users u ON u.id = c.assignee_id
    LEFT JOIN inbox_teams t ON t.id = c.team_id
    WHERE c.workspace_id = ? AND c.id = ?`);
  const messagesStmt = db.prepare(`SELECT m.id, m.sender, m.body, m.created_at AS createdAt, u.name AS authorName
    FROM messages m LEFT JOIN users u ON u.id = m.author_id
    WHERE m.conversation_id = ? AND m.sender IN ('customer', 'agent') AND m.body <> ''
    ORDER BY m.id`);
  const runsStmt = db.prepare(`SELECT id, message_id AS messageId, latency_ms AS latencyMs,
      confidence, feedback, escalated, escalation_reason AS escalationReason, error_message AS errorMessage,
      tool_calls_json AS toolCallsJson, citations_json AS citationsJson, retrieved_chunks_json AS retrievedJson,
      cache_json AS cacheJson, created_at AS createdAt, temperament
    FROM ai_runs WHERE workspace_id = ? AND conversation_id = ? ORDER BY id`);
  const runStmt = db.prepare(`SELECT r.id, r.conversation_id AS conversationId, r.message_id AS messageId, m.body AS answer,
      (SELECT pm.body FROM messages pm WHERE pm.conversation_id = r.conversation_id AND pm.sender = 'customer'
        AND pm.body <> '' AND pm.id < r.message_id ORDER BY pm.id DESC LIMIT 1) AS question
    FROM ai_runs r LEFT JOIN messages m ON m.id = r.message_id
    WHERE r.workspace_id = ? AND r.id = ? AND r.message_id IS NOT NULL`);
  const qaColumns = `d.id, d.external_key AS externalKey, d.title, d.question, d.answer,
    d.instant_reply AS instantReply, d.updated_at AS updatedAt`;
  const qaByIdStmt = db.prepare(`SELECT ${qaColumns} FROM ai_source_documents d
    JOIN ai_sources s ON s.id = d.source_id AND s.kind = 'qa'
    WHERE d.workspace_id = ? AND d.id = ?`);
  const qaByKeyStmt = db.prepare(`SELECT ${qaColumns} FROM ai_source_documents d
    JOIN ai_sources s ON s.id = d.source_id AND s.kind = 'qa'
    WHERE d.workspace_id = ? AND d.external_key = ?`);

  // Like Chatbase: the topic when someone named one, otherwise the AI's first reply, over the customer's question.
  function rowTitle(row) {
    const subject = (row.subject || '').trim();
    const opening = (row.firstQuestion || '').split('\n', 1)[0].trim();
    const generic = !subject || subject === 'AI support chat' || opening.startsWith(subject.replace(/…$/, ''));
    return (generic ? row.firstReply || subject || row.firstQuestion : subject) || `Conversation #${row.id}`;
  }

  function serializeRow(row) {
    return {
      id: row.id,
      title: rowTitle(row),
      preview: row.firstQuestion || row.firstReply || '',
      channel: row.channel,
      status: row.status,
      aiState: row.aiState === 'active' && row.status === 'resolved' ? 'resolved_by_ai' : row.aiState,
      contact: row.contactId ? { id: row.contactId, name: row.contactName || '', email: row.contactEmail || '' } : null,
      replies: row.replies,
      thumbsDown: row.thumbsDown,
      thumbsUp: row.thumbsUp,
      escalated: Boolean(row.escalated),
      minConfidence: row.minConfidence,
      temperament: temperamentOf(row.temperament),
      lastActivityAt: row.updatedAt,
      firstAiAt: row.firstAt,
    };
  }

  async function list(workspace, filters = {}, { limit = PAGE_SIZE } = {}) {
    const id = wsId(workspace);
    const { where, params } = filterSql(id, filters);
    const offset = filters.offset || 0;
    const rows = await db.prepare(listSql(where)).all(id, id, ...params, limit + 1, offset);
    const result = {
      conversations: rows.slice(0, limit).map(serializeRow),
      hasMore: rows.length > limit,
      nextOffset: offset + Math.min(rows.length, limit),
    };
    if (!offset) {
      const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
      result.facets = {
        actions: (await facetActions.all(id, since)).map(row => row.name).filter(name => typeof name === 'string' && name),
        channels: (await facetChannels.all(id)).map(row => row.channel).filter(Boolean),
      };
    }
    return result;
  }

  function serializeQa(row) {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      question: row.question,
      answer: row.answer,
      instantReply: Boolean(row.instantReply),
      updatedAt: row.updatedAt,
    };
  }

  async function revisionFor(workspaceId, runId) {
    return serializeQa(await qaByKeyStmt.get(workspaceId, revisionKey(runId)));
  }

  // The Q&A a reply came from: an approved instant reply, or a Q&A that ranked first in the search.
  function matchedQaId(retrieved, cache) {
    const top = retrieved[0];
    if (!top || top.sourceKind !== 'qa' || !Number.isSafeInteger(top.documentId)) return null;
    return cache?.instantReply || top.similarity === null || top.similarity >= 0.5 ? top.documentId : null;
  }

  async function conversation(workspace, conversationId) {
    const id = wsId(workspace);
    const record = await conversationStmt.get(id, conversationId);
    if (!record) return null;
    const runs = await runsStmt.all(id, conversationId);
    if (!runs.length) return null;
    const byMessage = new Map();
    for (const run of runs) if (run.messageId) byMessage.set(run.messageId, run);
    const qaCache = new Map();
    const qa = async docId => {
      if (!qaCache.has(docId)) qaCache.set(docId, serializeQa(await qaByIdStmt.get(id, docId)));
      return qaCache.get(docId);
    };
    const messages = (await mapInOrder((await messagesStmt.all(conversationId)), async message => {
      const run = message.sender === 'agent' ? byMessage.get(message.id) : null;
      const base = {
        id: message.id,
        role: message.sender === 'customer' ? 'user' : run ? 'ai' : 'teammate',
        body: message.body,
        createdAt: message.createdAt,
        ...(message.sender === 'agent' && !run && { authorName: message.authorName || 'Teammate' }),
      };
      if (!run) return base;
      const retrieved = parseJson(run.retrievedJson, []);
      const cache = parseJson(run.cacheJson, null);
      const matchedId = matchedQaId(retrieved, cache);
      const revision = await revisionFor(id, run.id);
      const matched = matchedId && matchedId !== revision?.id ? (await qa(matchedId)) : null;
      return {
        ...base,
        run: {
          id: run.id,
          confidence: run.confidence,
          feedback: run.feedback,
          escalated: Boolean(run.escalated),
          escalationReason: run.escalationReason,
          instantReply: Boolean(cache?.instantReply),
          latencyMs: run.latencyMs,
          createdAt: run.createdAt,
          toolCalls: parseJson(run.toolCallsJson, []).map(call => ({
            name: call.name,
            arguments: call.arguments ?? {},
            ok: Boolean(call.ok),
            pendingConfirmation: Boolean(call.pendingConfirmation),
            latencyMs: call.latencyMs ?? null,
            outputPreview: call.outputPreview ?? '',
          })),
          citations: parseJson(run.citationsJson, []).map(citation => ({ title: citation.title || '', url: citation.url || null })),
          sources: retrieved.slice(0, 6).map(chunk => ({
            title: chunk.title || '', url: chunk.url || null, kind: chunk.sourceKind || null, similarity: chunk.similarity ?? null,
          })),
          ...(matched && { matchedQa: matched }),
          ...(revision && { revision }),
        },
      };
    }));
    // A score rates the customer's message just before the reply it was taken for.
    let lastUser = null;
    let latestScore = null;
    for (const message of messages) {
      if (message.role === 'user') lastUser = message;
      const score = message.run && byMessage.get(message.id)?.temperament;
      if (!Number.isInteger(score)) continue;
      latestScore = score;
      const temperament = temperamentOf(score);
      if (lastUser && temperament) lastUser.temperament = temperament;
    }
    return {
      id: record.id,
      title: rowTitle({ ...record, firstQuestion: (await messages.find(m => m.role === 'user'))?.body, firstReply: (await messages.find(m => m.role !== 'user'))?.body }),
      temperament: temperamentOf(latestScore),
      channel: record.channel,
      status: record.status,
      aiState: record.aiState === 'active' && record.status === 'resolved' ? 'resolved_by_ai' : record.aiState,
      handoffReason: record.aiHandoffReason,
      contact: record.contactId ? { id: record.contactId, name: record.contactName || '', email: record.contactEmail || '' } : null,
      assigneeName: record.assigneeName,
      teamName: record.teamName,
      createdAt: record.createdAt,
      lastActivityAt: record.updatedAt,
      messageCount: messages.length,
      aiReplies: runs.filter(run => run.messageId).length,
      messages,
    };
  }

  // Up to EXPORT_LIMIT filtered conversations with their transcripts, newest first.
  async function exportConversations(workspace, filters = {}) {
    const id = wsId(workspace);
    const { conversations } = await list(id, { ...filters, offset: 0 }, { limit: EXPORT_LIMIT });
    return {
      exportedAt: new Date().toISOString(),
      conversations: (await mapInOrder(conversations, async row => {
        const detail = await conversation(id, row.id);
        return {
          id: row.id,
          title: row.title,
          channel: row.channel,
          aiState: row.aiState,
          contact: row.contact,
          ...(row.temperament && { temperament: row.temperament.label }),
          createdAt: detail?.createdAt ?? null,
          lastActivityAt: row.lastActivityAt,
          messages: (detail?.messages || []).map(message => ({
            role: message.role,
            body: message.body,
            createdAt: message.createdAt,
            ...(message.authorName && { authorName: message.authorName }),
            ...(message.temperament && { temperament: message.temperament.label }),
            ...(message.run && {
              confidence: message.run.confidence,
              feedback: message.run.feedback,
              actions: message.run.toolCalls.map(call => call.name),
            }),
          })),
        };
      })),
    };
  }

  // The customer message and AI reply a revision starts from.
  async function runForRevision(workspace, runId) {
    const id = wsId(workspace);
    const row = await runStmt.get(id, runId);
    if (!row) return null;
    return { id: row.id, conversationId: row.conversationId, question: row.question || '', answer: row.answer || '', revision: await revisionFor(id, row.id) };
  }

  async function qaEntry(workspace, docId) {
    return serializeQa(await qaByIdStmt.get(wsId(workspace), docId));
  }

  return { list, conversation, exportConversations, runForRevision, qaEntry };
}
