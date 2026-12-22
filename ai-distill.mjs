import { tokenize } from './ai-retrieval.mjs';
import { mapInOrder } from './in-order.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function wsId(workspace) {
  const id = workspace && typeof workspace === 'object' ? workspace.id : Number(workspace);
  if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Workspace not found.');
  return id;
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * @param {ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction>} conversationRedaction
 */
export async function scrubTranscriptText(workspaceId, text, conversationRedaction = null) {
  let cleaned = String(text || '');
  if (conversationRedaction) {
    cleaned = await conversationRedaction.text(workspaceId, cleaned);
  }
  cleaned = cleaned
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]')
    .replace(/\b(?:sk|rk|pk|whsec|xox[baprs]|pat|ghp|gho)_[A-Za-z0-9_-]{8,}\b/gi, '[SECRET]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [SECRET]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[REDACTED]')
    .replace(/(?<!\d)(?:\+?\d{1,3}[-.\s])?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}(?!\d)/g, '[PHONE]')
    .replace(/(?<!\d)\+\d{8,15}(?!\d)/g, '[PHONE]')
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, match => (match.replace(/\D/g, '').length >= 13 ? '[REDACTED]' : match));
  return cleaned.trim();
}

function normalizeStringList(values, maxItems = 15, maxLen = 240) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const clean = raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function extractNumericMarkers(text) {
  const matches = String(text || '').toLowerCase().match(/(?:\$|€|£)?\d+(?:[.,]\d+)?(?:\s*(?:%|days?|hours?|hrs?|weeks?|months?|years?|lbs?|oz|kg|items?|units?))?/g) || [];
  return new Set(matches.map(m => m.replace(/\s+/g, ' ').trim()).filter(Boolean));
}

function hasNegationContrast(textA, textB) {
  const negA = /\b(?:no|not|never|cannot|can't|won't|non-?refundable|ineligible)\b/i.test(textA);
  const negB = /\b(?:no|not|never|cannot|can't|won't|non-?refundable|ineligible)\b/i.test(textB);
  return negA !== negB;
}

function extractJsonObject(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const candidate = fenced ? fenced[1].trim() : raw;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function collectChatText(aiConfig, options) {
  let full = '';
  for await (const evt of aiConfig.streamChat(options)) {
    if (evt?.type === 'delta' && evt.text) full += evt.text;
    else if (evt?.type === 'done' && typeof evt.text === 'string' && !full) full = evt.text;
  }
  return full;
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.size || !tokensB.size) return 0;
  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared++;
  }
  return shared / (tokensA.size + tokensB.size - shared);
}

function heuristicDistill(episodes) {
  const clusters = [];
  for (const ep of episodes) {
    const qTokens = new Set(tokenize(`${ep.topic} ${ep.question}`));
    let bestCluster = null;
    let bestScore = 0;
    for (const cluster of clusters) {
      const sameSubject = ep.topic && cluster.topic && ep.topic.toLowerCase() === cluster.topic.toLowerCase();
      const sim = sameSubject ? 1 : jaccardSimilarity(qTokens, cluster.tokens);
      if ((sameSubject || sim >= 0.35) && sim > bestScore) {
        bestScore = sim;
        bestCluster = cluster;
      }
    }
    if (bestCluster) {
      bestCluster.items.push(ep);
      for (const t of qTokens) bestCluster.tokens.add(t);
    } else {
      clusters.push({
        topic: ep.topic,
        tokens: qTokens,
        items: [ep],
      });
    }
  }

  clusters.sort((a, b) => b.items.length - a.items.length || (b.items[0].rating || 0) - (a.items[0].rating || 0));

  const candidates = clusters.slice(0, 35).map(cluster => {
    const rep = [...cluster.items].sort((a, b) => (b.rating || 4) - (a.rating || 4) || b.answer.length - a.answer.length)[0];
    const evidenceCount = cluster.items.length;
    const isPlaybook = /(?:^|\n)\s*(?:\d+\.|[-*]\s)|\bstep\s+1\b/i.test(rep.answer) || rep.answer.length > 420;
    const avgRating = cluster.items.reduce((acc, item) => acc + (item.rating ?? 4), 0) / evidenceCount;
    const confidence = Math.min(0.96, Math.round((0.62 + (evidenceCount - 1) * 0.08 + Math.max(0, avgRating - 3) * 0.04) * 100) / 100);
    return {
      kind: isPlaybook ? 'playbook' : 'qa',
      topic: (rep.topic || rep.question.slice(0, 64)).trim().slice(0, 140),
      question: rep.question.slice(0, 500),
      answer: rep.answer.slice(0, 4000),
      evidenceCount,
      sourceConversationIds: cluster.items.map(i => i.conversationId),
      confidence,
    };
  });

  const agentTexts = episodes.flatMap(e => e.agentReplies);
  const greetings = [];
  const closings = [];
  let empathetic = 0;
  let concise = 0;
  let actionable = 0;
  for (const reply of agentTexts) {
    const clean = reply.trim();
    const lines = clean.split(/\n+/).map(l => l.trim()).filter(Boolean);
    if (lines[0] && lines[0].length <= 90 && /^(?:hi|hello|hey|thanks|thank you|good )/i.test(lines[0])) {
      greetings.push(lines[0]);
    }
    const last = lines[lines.length - 1];
    if (last && last.length <= 100 && /(?:let me know|happy to help|reach out|best,|cheers|anything else)/i.test(last)) {
      closings.push(last);
    }
    if (/\b(?:happy to|glad to|sorry|understand|appreciate|thanks for)\b/i.test(clean)) empathetic++;
    if (clean.length <= 280) concise++;
    if (/\b(?:here's|you can|we've|step|first|next|please)\b/i.test(clean)) actionable++;
  }

  const toneTraits = [];
  if (empathetic >= Math.max(1, Math.floor(agentTexts.length * 0.3))) toneTraits.push('warm and empathetic');
  if (concise >= Math.max(1, Math.floor(agentTexts.length * 0.4))) toneTraits.push('concise and scannable');
  if (actionable >= Math.max(1, Math.floor(agentTexts.length * 0.3))) toneTraits.push('action-oriented');
  if (!toneTraits.length) toneTraits.push('helpful, clear, and direct');

  return {
    candidates,
    voiceProfile: {
      toneSummary: `Support replies are ${toneTraits.join(', ')} based on ${episodes.length} resolved conversation(s).`,
      dos: [
        'Acknowledge the customer issue directly before listing steps.',
        'Give concrete timelines, requirements, or next steps.',
        'Confirm if anything else is needed before closing.',
      ],
      donts: [
        'Do not use robotic filler or copy-paste internal jargon.',
        'Do not overpromise unverified refunds or timelines.',
      ],
      escalationGuide: 'Escalate promptly with a brief summary when account-specific overrides, manual refunds, or unresolved technical bugs require a teammate.',
      samplePhrases: normalizeStringList([...greetings.slice(0, 3), ...closings.slice(0, 3)], 6, 140),
    },
  };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ aiAgents: ReturnType<typeof import('./ai-agents.mjs').openAiAgents>, aiKnowledge: ReturnType<typeof import('./ai-knowledge.mjs').openAiKnowledge>, conversationRedaction: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'] }} options2
 */
export function openAiDistill(db, transaction, {
  aiAgents,
  aiKnowledge,
  conversationRedaction = null,
  aiConfig = null,
  audit = null,
}) {
  const resolvedConversationsStmt = db.prepare(`
    SELECT c.id, c.subject, c.updated_at AS updatedAt, r.score AS rating
    FROM conversations c
    LEFT JOIN conversation_ratings r ON r.conversation_id = c.id
    WHERE c.workspace_id = ?
      AND c.status = 'resolved'
      AND (c.ai_state IS NULL OR c.ai_state != 'resolved_by_ai')
    ORDER BY COALESCE(r.score, 4) DESC, c.updated_at DESC, c.id DESC
    LIMIT ?
  `);

  const publicMessagesStmt = db.prepare(`
    SELECT sender, body, created_at AS createdAt
    FROM messages
    WHERE conversation_id = ? AND sender IN ('customer', 'agent')
    ORDER BY id ASC
    LIMIT 40
  `);

  const insertJobStmt = db.prepare(`
    INSERT INTO ai_distill_jobs (
      workspace_id, agent_id, state, conversations_scanned, episodes_extracted,
      candidates_created, conflicts_found, error_message, created_at, updated_at
    ) VALUES (?, ?, 'running', 0, 0, 0, 0, NULL, ?, ?)
  `);
  const updateJobDoneStmt = db.prepare(`
    UPDATE ai_distill_jobs
    SET state = ?, conversations_scanned = ?, episodes_extracted = ?, candidates_created = ?,
      conflicts_found = ?, error_message = ?, updated_at = ?
    WHERE id = ?
  `);
  const listJobsStmt = db.prepare(`
    SELECT id, workspace_id AS workspaceId, agent_id AS agentId, state,
      conversations_scanned AS conversationsScanned, episodes_extracted AS episodesExtracted,
      candidates_created AS candidatesCreated, conflicts_found AS conflictsFound,
      error_message AS errorMessage, created_at AS createdAt, updated_at AS updatedAt
    FROM ai_distill_jobs
    WHERE workspace_id = ? AND agent_id = ?
    ORDER BY id DESC LIMIT 20
  `);

  const insertCandidateStmt = db.prepare(`
    INSERT INTO ai_distill_candidates (
      job_id, workspace_id, agent_id, kind, topic, question, answer,
      evidence_count, source_conversation_ids_json, confidence,
      conflict_status, conflict_detail, status, promoted_doc_id,
      reviewed_by, reviewed_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?)
  `);
  const listCandidatesStmt = db.prepare(`
    SELECT id, job_id AS jobId, workspace_id AS workspaceId, agent_id AS agentId,
      kind, topic, question, answer, evidence_count AS evidenceCount,
      source_conversation_ids_json AS sourceConversationIdsJson, confidence,
      conflict_status AS conflictStatus, conflict_detail AS conflictDetail,
      status, promoted_doc_id AS promotedDocId, reviewed_by AS reviewedBy,
      reviewed_at AS reviewedAt, created_at AS createdAt
    FROM ai_distill_candidates
    WHERE workspace_id = ? AND agent_id = ?
    ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
      confidence DESC, id DESC
    LIMIT 100
  `);
  const getCandidateStmt = db.prepare(`
    SELECT id, job_id AS jobId, workspace_id AS workspaceId, agent_id AS agentId,
      kind, topic, question, answer, evidence_count AS evidenceCount,
      source_conversation_ids_json AS sourceConversationIdsJson, confidence,
      conflict_status AS conflictStatus, conflict_detail AS conflictDetail,
      status, promoted_doc_id AS promotedDocId, reviewed_by AS reviewedBy,
      reviewed_at AS reviewedAt, created_at AS createdAt
    FROM ai_distill_candidates
    WHERE workspace_id = ? AND id = ?
  `);
  const listApprovedStmt = db.prepare(`
    SELECT id, kind, topic, question, answer
    FROM ai_distill_candidates
    WHERE workspace_id = ? AND agent_id = ? AND status = 'approved'
    ORDER BY id ASC
  `);
  const updateCandidateReviewStmt = db.prepare(`
    UPDATE ai_distill_candidates
    SET topic = ?, question = ?, answer = ?, status = ?, conflict_status = ?, reviewed_by = ?, reviewed_at = ?
    WHERE workspace_id = ? AND id = ?
  `);
  const updateCandidateDocStmt = db.prepare(`
    UPDATE ai_distill_candidates SET promoted_doc_id = ? WHERE workspace_id = ? AND id = ?
  `);

  const getVoiceStmt = db.prepare(`
    SELECT workspace_id AS workspaceId, tone_summary AS toneSummary, dos_json AS dosJson,
      donts_json AS dontsJson, escalation_guide AS escalationGuide,
      sample_phrases_json AS samplePhrasesJson, source_job_id AS sourceJobId, updated_at AS updatedAt
    FROM ai_voice_profiles WHERE workspace_id = ?
  `);
  const upsertVoiceStmt = db.prepare(`
    INSERT INTO ai_voice_profiles (
      workspace_id, tone_summary, dos_json, donts_json, escalation_guide,
      sample_phrases_json, source_job_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id) DO UPDATE SET
      tone_summary = excluded.tone_summary,
      dos_json = excluded.dos_json,
      donts_json = excluded.donts_json,
      escalation_guide = excluded.escalation_guide,
      sample_phrases_json = excluded.sample_phrases_json,
      source_job_id = COALESCE(excluded.source_job_id, ai_voice_profiles.source_job_id),
      updated_at = excluded.updated_at
  `);

  function serializeCandidate(row) {
    if (!row) return null;
    return {
      id: row.id,
      jobId: row.jobId,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      kind: row.kind,
      topic: row.topic,
      question: row.question,
      answer: row.answer,
      evidenceCount: row.evidenceCount,
      sourceConversationIds: parseJsonSafe(row.sourceConversationIdsJson, []),
      confidence: row.confidence,
      conflictStatus: row.conflictStatus,
      conflictDetail: row.conflictDetail,
      status: row.status,
      promotedDocId: row.promotedDocId,
      reviewedBy: row.reviewedBy,
      reviewedAt: row.reviewedAt,
      createdAt: row.createdAt,
    };
  }

  function serializeVoice(row, workspaceId) {
    if (!row) {
      return {
        workspaceId,
        toneSummary: '',
        dos: [],
        donts: [],
        escalationGuide: '',
        samplePhrases: [],
        sourceJobId: null,
        updatedAt: null,
      };
    }
    return {
      workspaceId: row.workspaceId,
      toneSummary: row.toneSummary || '',
      dos: parseJsonSafe(row.dosJson, []),
      donts: parseJsonSafe(row.dontsJson, []),
      escalationGuide: row.escalationGuide || '',
      samplePhrases: parseJsonSafe(row.samplePhrasesJson, []),
      sourceJobId: row.sourceJobId,
      updatedAt: row.updatedAt,
    };
  }

  async function collectEpisodes(workspaceId, maxConversations = 200) {
    const limit = Math.max(1, Math.min(200, Number(maxConversations) || 200));
    const convRows = await resolvedConversationsStmt.all(workspaceId, limit);
    const episodes = [];
    for (const conv of convRows) {
      const msgs = await publicMessagesStmt.all(conv.id);
      const customerMsgs = [];
      const agentReplies = [];
      const transcriptLines = [];
      for (const msg of msgs) {
        const cleanBody = await scrubTranscriptText(workspaceId, msg.body, conversationRedaction);
        if (!cleanBody) continue;
        if (msg.sender === 'customer') {
          customerMsgs.push(cleanBody);
          transcriptLines.push(`Customer: ${cleanBody}`);
        } else if (msg.sender === 'agent') {
          agentReplies.push(cleanBody);
          transcriptLines.push(`Agent: ${cleanBody}`);
        }
      }
      if (!customerMsgs.length || !agentReplies.length) continue;
      episodes.push({
        conversationId: conv.id,
        rating: conv.rating,
        topic: await scrubTranscriptText(workspaceId, conv.subject || '', conversationRedaction),
        question: customerMsgs[0],
        answer: agentReplies.join('\n\n'),
        agentReplies,
        transcript: transcriptLines.join('\n'),
      });
    }
    return { scanned: convRows.length, episodes };
  }

  async function detectConflict(workspaceId, candidate) {
    try {
      const hit = await aiKnowledge.retrieve(workspaceId, `${candidate.topic} ${candidate.question}`.trim(), {
        topK: 3,
        allowInternal: false,
      });
      const candNums = extractNumericMarkers(candidate.answer);
      const candTokens = new Set(tokenize(`${candidate.topic} ${candidate.question} ${candidate.answer}`));
      for (const chunk of hit.chunks || []) {
        if (chunk.sourceKind === 'conversations') continue;
        const chunkTokens = new Set(tokenize(`${chunk.title} ${chunk.content}`));
        const overlap = jaccardSimilarity(candTokens, chunkTokens);
        if (overlap < 0.14) continue;
        const chunkNums = extractNumericMarkers(chunk.content);
        const numericDiff = candNums.size && chunkNums.size && [...candNums].some(n => !chunkNums.has(n));
        const polarityDiff = hasNegationContrast(candidate.answer, chunk.content);
        if (numericDiff || polarityDiff) {
          const reason = numericDiff
            ? 'Numeric policy/timeframe differs from'
            : 'Policy stance differs from';
          return {
            conflictStatus: 'potential_conflict',
            conflictDetail: `${reason} "${chunk.title}": ${String(chunk.content || '').slice(0, 180)}`,
          };
        }
      }
    } catch {
      // Retrieval failure must not block distillation.
    }
    return { conflictStatus: 'none', conflictDetail: null };
  }

  async function runLlmDistillation(workspaceId, agent, apiKey, episodes, signal) {
    const batchSize = 10;
    const allowedConvIds = new Set(episodes.map(e => e.conversationId));
    const mapped = [];
    const voiceObservations = [];

    for (let i = 0; i < episodes.length; i += batchSize) {
      if (signal?.aborted) throw Object.assign(new Error('Request aborted.'), { name: 'AbortError' });
      const batch = episodes.slice(i, i + batchSize);
      const payload = batch.map(ep => `[Conversation #${ep.conversationId}]\nTopic: ${ep.topic || 'Support inquiry'}\n${ep.transcript.slice(0, 1200)}`).join('\n\n---\n\n');
      const raw = await collectChatText(aiConfig, {
        provider: agent.provider,
        model: agent.model,
        apiKey,
        temperature: 0.1,
        maxTokens: 1200,
        signal,
        systemPrompt: 'You analyze customer support transcripts to distill reusable help knowledge. Return ONLY valid JSON with shape: {"episodes":[{"conversationId":1,"kind":"qa"|"playbook","topic":"...","question":"...","answer":"...","confidence":0.85}],"voice":{"tone":"...","dos":["..."],"donts":["..."],"phrases":["..."]}}.',
        messages: [{ role: 'user', content: `Extract reusable Q&A/playbooks (without PII) and tone notes:\n\n${payload}` }],
      });
      const parsed = extractJsonObject(raw);
      if (parsed && Array.isArray(parsed.episodes)) {
        for (const item of parsed.episodes) {
          if (!item || typeof item !== 'object') continue;
          const question = await scrubTranscriptText(workspaceId, item.question || '', conversationRedaction);
          const answer = await scrubTranscriptText(workspaceId, item.answer || '', conversationRedaction);
          if (!question || !answer) continue;
          const parsedCid = Number(item.conversationId);
          mapped.push({
            conversationId: allowedConvIds.has(parsedCid) ? parsedCid : batch[0].conversationId,
            kind: ['qa', 'playbook', 'gap'].includes(item.kind) ? item.kind : 'qa',
            topic: (await scrubTranscriptText(workspaceId, item.topic || question.slice(0, 64), conversationRedaction)).slice(0, 140),
            question: question.slice(0, 500),
            answer: answer.slice(0, 4000),
            confidence: Math.max(0.4, Math.min(0.98, Number(item.confidence) || 0.8)),
          });
        }
        if (parsed.voice && typeof parsed.voice === 'object') {
          voiceObservations.push(parsed.voice);
        }
      }
    }

    if (!mapped.length) return null;

    if (mapped.length > 1) {
      const reduceRaw = await collectChatText(aiConfig, {
        provider: agent.provider,
        model: agent.model,
        apiKey,
        temperature: 0.1,
        maxTokens: 1400,
        signal,
        systemPrompt: 'Consolidate duplicate support Q&As into clean canonical knowledge entries. Return ONLY JSON: {"candidates":[{"kind":"qa"|"playbook","topic":"...","question":"...","answer":"...","evidenceCount":2,"sourceConversationIds":[1,2],"confidence":0.9}],"voiceProfile":{"toneSummary":"...","dos":["..."],"donts":["..."],"escalationGuide":"...","samplePhrases":["..."]}}.',
        messages: [{
          role: 'user',
          content: JSON.stringify({ episodes: mapped.slice(0, 40), voiceNotes: voiceObservations }).slice(0, 14000),
        }],
      }).catch(() => '');
      const reduced = extractJsonObject(reduceRaw);
      if (reduced && Array.isArray(reduced.candidates) && reduced.candidates.length) {
        const cleaned = (await mapInOrder(reduced.candidates, async c => ({
          kind: ['qa', 'playbook', 'voice', 'gap'].includes(c.kind) ? c.kind : 'qa',
          topic: (await scrubTranscriptText(workspaceId, c.topic || c.question || '', conversationRedaction)).slice(0, 140),
          question: (await scrubTranscriptText(workspaceId, c.question || '', conversationRedaction)).slice(0, 500),
          answer: (await scrubTranscriptText(workspaceId, c.answer || '', conversationRedaction)).slice(0, 4000),
          evidenceCount: Math.max(1, Number(c.evidenceCount) || 1),
          sourceConversationIds: Array.isArray(c.sourceConversationIds)
            ? c.sourceConversationIds.map(Number).filter(n => allowedConvIds.has(n))
            : [],
          confidence: Math.max(0.4, Math.min(0.98, Number(c.confidence) || 0.82)),
        }))).filter(c => c.question && c.answer);
        if (cleaned.length) {
          return {
            candidates: cleaned,
            voiceProfile: reduced.voiceProfile && typeof reduced.voiceProfile === 'object' ? reduced.voiceProfile : null,
          };
        }
      }
    }

    return {
      candidates: mapped.map(m => ({
        kind: m.kind,
        topic: m.topic,
        question: m.question,
        answer: m.answer,
        evidenceCount: 1,
        sourceConversationIds: [m.conversationId],
        confidence: m.confidence,
      })),
      voiceProfile: voiceObservations[0]
        ? {
            toneSummary: String(voiceObservations[0].tone || ''),
            dos: normalizeStringList(voiceObservations[0].dos),
            donts: normalizeStringList(voiceObservations[0].donts),
            escalationGuide: '',
            samplePhrases: normalizeStringList(voiceObservations[0].phrases, 6, 140),
          }
        : null,
    };
  }

  async function runDistillation(workspace, actorId = null, { maxConversations = 200, signal } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const now = new Date().toISOString();
    const jobId = Number((await insertJobStmt.run(id, agent.id, now, now)).lastInsertRowid);

    try {
      const { scanned, episodes } = await collectEpisodes(id, maxConversations);
      if (!episodes.length) {
        const doneAt = new Date().toISOString();
        await updateJobDoneStmt.run('ready', scanned, 0, 0, 0, null, doneAt, jobId);
        return {
          job: (await listJobsStmt.all(id, agent.id))[0],
          ...await summary(id),
        };
      }

      let distilled = null;
      const apiKey = await aiAgents.resolveKey(id, agent.provider);
      if (aiConfig && apiKey && agent.provider !== 'mock') {
        try {
          distilled = await runLlmDistillation(id, agent, apiKey, episodes, signal);
        } catch (error) {
          if (error?.name === 'AbortError' || signal?.aborted) throw error;
          distilled = null;
        }
      }

      const fallback = heuristicDistill(episodes);
      const candidates = distilled?.candidates?.length ? distilled.candidates : fallback.candidates;
      const voice = distilled?.voiceProfile || fallback.voiceProfile;

      let conflictsFound = 0;
      const enriched = [];
      for (const cand of candidates) {
        if (signal?.aborted) throw Object.assign(new Error('Request aborted.'), { name: 'AbortError' });
        const conflict = await detectConflict(id, cand);
        if (conflict.conflictStatus === 'potential_conflict') conflictsFound++;
        enriched.push({ ...cand, ...conflict });
      }

      const doneAt = new Date().toISOString();
      await transaction(async () => {
        for (const item of enriched) {
          await insertCandidateStmt.run(
            jobId,
            id,
            agent.id,
            item.kind,
            item.topic,
            item.question,
            item.answer,
            item.evidenceCount,
            JSON.stringify(item.sourceConversationIds || []),
            item.confidence,
            item.conflictStatus,
            item.conflictDetail,
            doneAt,
          );
        }

        const existingVoice = await getVoiceStmt.get(id);
        if (!existingVoice || !existingVoice.toneSummary) {
          await upsertVoiceStmt.run(
            id,
            String(voice.toneSummary || '').slice(0, 1000),
            JSON.stringify(normalizeStringList(voice.dos)),
            JSON.stringify(normalizeStringList(voice.donts)),
            String(voice.escalationGuide || '').slice(0, 1500),
            JSON.stringify(normalizeStringList(voice.samplePhrases, 10, 180)),
            jobId,
            doneAt,
          );
        }

        await updateJobDoneStmt.run('ready', scanned, episodes.length, enriched.length, conflictsFound, null, doneAt, jobId);
        if (audit && actorId != null) {
          await audit(id, actorId, 'Distilled resolved conversations for AI Agent', `${enriched.length} candidate(s)`, `${episodes.length} episodes`);
        }
      });

      return {
        job: (await listJobsStmt.all(id, agent.id)).find(j => j.id === jobId) || null,
        ...await summary(id),
      };
    } catch (error) {
      await updateJobDoneStmt.run('failed', 0, 0, 0, 0, (error.message || 'Distillation failed.').slice(0, 300), new Date().toISOString(), jobId);
      throw error;
    }
  }

  async function syncApprovedKnowledge(id, actorId, { signal } = {}) {
    const agent = await aiAgents.getAgent(id);
    const approved = await listApprovedStmt.all(id, agent.id);
    const syncRes = await aiKnowledge.syncConversationKnowledge(id, actorId, approved, { signal });
    if (approved.length && syncRes?.docMap) {
      await transaction(async () => {
        for (const entry of approved) {
          const docId = syncRes.docMap[`distill:${entry.id}`] ?? null;
          await updateCandidateDocStmt.run(docId, id, entry.id);
        }
      });
    }
    return syncRes;
  }

  async function approveCandidate(workspace, actorId, candidateId, edits = {}, { signal } = {}) {
    const id = wsId(workspace);
    const existing = await getCandidateStmt.get(id, candidateId);
    if (!existing) fail(404, 'Distillation candidate not found.');

    const topic = typeof edits?.topic === 'string' && edits.topic.trim()
      ? edits.topic.trim().slice(0, 140)
      : existing.topic;
    const question = typeof edits?.question === 'string' && edits.question.trim()
      ? edits.question.trim().slice(0, 500)
      : existing.question;
    const answer = typeof edits?.answer === 'string' && edits.answer.trim()
      ? edits.answer.trim().slice(0, 4000)
      : existing.answer;
    if (!question || !answer) fail(400, 'Question and answer are required.');

    const nextConflictStatus = existing.conflictStatus === 'potential_conflict' ? 'resolved' : existing.conflictStatus;
    const now = new Date().toISOString();
    await transaction(async () => {
      await updateCandidateReviewStmt.run(
        topic,
        question,
        answer,
        'approved',
        nextConflictStatus,
        actorId ?? null,
        now,
        id,
        candidateId,
      );
    });

    await syncApprovedKnowledge(id, actorId, { signal });
    if (audit && actorId != null) {
      await audit(id, actorId, 'Approved distilled AI knowledge', topic || question.slice(0, 80), '');
    }
    return {
      candidate: serializeCandidate(await getCandidateStmt.get(id, candidateId)),
      sources: await aiKnowledge.listSources(id),
    };
  }

  async function rejectCandidate(workspace, actorId, candidateId, { signal } = {}) {
    const id = wsId(workspace);
    const existing = await getCandidateStmt.get(id, candidateId);
    if (!existing) fail(404, 'Distillation candidate not found.');
    const wasApproved = existing.status === 'approved';
    const now = new Date().toISOString();
    await transaction(async () => {
      await updateCandidateReviewStmt.run(
        existing.topic,
        existing.question,
        existing.answer,
        'rejected',
        existing.conflictStatus,
        actorId ?? null,
        now,
        id,
        candidateId,
      );
      await updateCandidateDocStmt.run(null, id, candidateId);
    });
    if (wasApproved) {
      await syncApprovedKnowledge(id, actorId, { signal });
    }
    if (audit && actorId != null) {
      await audit(id, actorId, 'Rejected distilled AI knowledge', existing.topic || existing.question.slice(0, 80), '');
    }
    return {
      candidate: serializeCandidate(await getCandidateStmt.get(id, candidateId)),
      ...(wasApproved ? { sources: await aiKnowledge.listSources(id) } : {}),
    };
  }

  async function getVoiceProfile(workspace) {
    const id = wsId(workspace);
    return serializeVoice(await getVoiceStmt.get(id), id);
  }

  async function saveVoiceProfile(workspace, actorId, input = {}) {
    const id = wsId(workspace);
    const toneSummary = typeof input?.toneSummary === 'string' ? input.toneSummary.trim() : '';
    if (toneSummary.length > 1000) fail(400, 'Tone summary must be at most 1,000 characters.');
    const escalationGuide = typeof input?.escalationGuide === 'string' ? input.escalationGuide.trim() : '';
    if (escalationGuide.length > 1500) fail(400, 'Escalation guide must be at most 1,500 characters.');
    const dos = normalizeStringList(input?.dos, 15, 240);
    const donts = normalizeStringList(input?.donts, 15, 240);
    const samplePhrases = normalizeStringList(input?.samplePhrases, 15, 240);
    const now = new Date().toISOString();

    await transaction(async () => {
      await upsertVoiceStmt.run(
        id,
        toneSummary,
        JSON.stringify(dos),
        JSON.stringify(donts),
        escalationGuide,
        JSON.stringify(samplePhrases),
        null,
        now,
      );
      if (audit && actorId != null) {
        await audit(id, actorId, 'Updated AI Brand Voice Profile', toneSummary.slice(0, 80) || 'Voice profile', '');
      }
    });
    return getVoiceProfile(id);
  }

  async function summary(workspace) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    return {
      jobs: await listJobsStmt.all(id, agent.id),
      candidates: (await listCandidatesStmt.all(id, agent.id)).map(serializeCandidate),
      voiceProfile: await getVoiceProfile(id),
    };
  }

  return {
    runDistillation,
    approveCandidate,
    rejectCandidate,
    getVoiceProfile,
    saveVoiceProfile,
    summary,
  };
}
