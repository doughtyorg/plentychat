import { scrubTranscriptText } from './ai-distill.mjs';
import { tokenize } from './ai-retrieval.mjs';
import { mapInOrder } from './in-order.mjs';

export const READ_ONLY_EVAL_TOOLS = new Set([
  'search_help_center',
  'lookup_contact',
  'lookup_orders',
  'lookup_previous_conversations',
]);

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

function heuristicJudge({ aiReply, expectedAnswer, fallbackMessage, citationsCount }) {
  const reply = String(aiReply || '').trim();
  if (!reply) {
    return { groundedScore: 0, completenessScore: 0, passed: false, judgeReason: 'Empty AI reply.' };
  }
  const expectedTokens = [...new Set(tokenize(expectedAnswer))];
  const replyTokenSet = new Set(tokenize(reply));
  const hitCount = expectedTokens.filter(t => replyTokenSet.has(t)).length;
  const overlap = expectedTokens.length ? hitCount / expectedTokens.length : (reply.length > 20 ? 0.8 : 0.4);
  const isFallbackOnly = fallbackMessage && reply.toLowerCase().includes(fallbackMessage.toLowerCase().slice(0, 32)) && citationsCount === 0;
  const groundedScore = Math.round(Math.min(1, (citationsCount > 0 ? 0.55 : 0.35) + overlap * 0.45) * 100) / 100;
  const completenessScore = Math.round(Math.min(1, isFallbackOnly ? 0.25 : 0.3 + overlap * 0.7) * 100) / 100;
  const passed = !isFallbackOnly && ((groundedScore + completenessScore) / 2 >= 0.5 || citationsCount > 0 && overlap >= 0.2);
  const judgeReason = isFallbackOnly
    ? 'Reply fell back without answering expected key details.'
    : passed
      ? `Matched ${hitCount}/${expectedTokens.length || 1} key concepts with ${citationsCount} citation(s).`
      : `Low expected-answer overlap (${hitCount}/${expectedTokens.length || 1} key terms).`;
  return { groundedScore, completenessScore, passed, judgeReason };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ aiAgents: ReturnType<typeof import('./ai-agents.mjs').openAiAgents>, aiKnowledge: ReturnType<typeof import('./ai-knowledge.mjs').openAiKnowledge>, aiActions: ReturnType<typeof import('./ai-actions.mjs').openAiActions>, aiProcedures: ReturnType<typeof import('./ai-procedures.mjs').openAiProcedures>, aiDistill: ReturnType<typeof import('./ai-distill.mjs').openAiDistill>, aiContext: ReturnType<typeof import('./ai-context.mjs').createAiCustomerContext>, inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, conversationRedaction: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'] }} options2
 */
export function openAiEval(db, transaction, {
  aiAgents,
  aiKnowledge,
  aiActions,
  aiProcedures = null,
  aiDistill = null,
  aiContext = null,
  inboxTeams = null,
  conversationRedaction = null,
  aiConfig = null,
  audit = null,
}) {
  const validateCaseConvStmt = db.prepare('SELECT id FROM conversations WHERE workspace_id = ? AND id = ?');
  const validateCaseContactStmt = db.prepare('SELECT id FROM contacts WHERE workspace_id = ? AND id = ?');
  const resolvedCasesStmt = db.prepare(`
    SELECT c.id, c.contact_id AS contactId, c.subject
    FROM conversations c
    WHERE c.workspace_id = ? AND c.status = 'resolved'
    ORDER BY c.updated_at DESC, c.id DESC
    LIMIT ?
  `);
  const caseMessagesStmt = db.prepare(`
    SELECT sender, body
    FROM messages
    WHERE conversation_id = ? AND sender IN ('customer', 'agent')
    ORDER BY id ASC
    LIMIT 20
  `);

  const insertRunStmt = db.prepare(`
    INSERT INTO ai_eval_runs (
      workspace_id, agent_id, state, total_cases, avg_score, pass_rate,
      error_message, created_by, created_at, updated_at
    ) VALUES (?, ?, 'running', 0, 0, 0, NULL, ?, ?, ?)
  `);
  const updateRunStmt = db.prepare(`
    UPDATE ai_eval_runs
    SET state = ?, total_cases = ?, avg_score = ?, pass_rate = ?, error_message = ?, updated_at = ?
    WHERE id = ?
  `);
  const listRunsStmt = db.prepare(`
    SELECT id, workspace_id AS workspaceId, agent_id AS agentId, state,
      total_cases AS totalCases, avg_score AS avgScore, pass_rate AS passRate,
      error_message AS errorMessage, created_by AS createdBy,
      created_at AS createdAt, updated_at AS updatedAt
    FROM ai_eval_runs
    WHERE workspace_id = ? AND agent_id = ?
    ORDER BY id DESC LIMIT 20
  `);
  const getRunStmt = db.prepare(`
    SELECT id, workspace_id AS workspaceId, agent_id AS agentId, state,
      total_cases AS totalCases, avg_score AS avgScore, pass_rate AS passRate,
      error_message AS errorMessage, created_by AS createdBy,
      created_at AS createdAt, updated_at AS updatedAt
    FROM ai_eval_runs
    WHERE workspace_id = ? AND id = ?
  `);

  const insertCaseStmt = db.prepare(`
    INSERT INTO ai_eval_cases (
      run_id, workspace_id, conversation_id, question, expected_answer, ai_reply,
      citations_json, tool_calls_json, grounded_score, completeness_score,
      passed, judge_reason, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const listCasesStmt = db.prepare(`
    SELECT id, run_id AS runId, workspace_id AS workspaceId, conversation_id AS conversationId,
      question, expected_answer AS expectedAnswer, ai_reply AS aiReply,
      citations_json AS citationsJson, tool_calls_json AS toolCallsJson,
      grounded_score AS groundedScore, completeness_score AS completenessScore,
      passed, judge_reason AS judgeReason, created_at AS createdAt
    FROM ai_eval_cases
    WHERE workspace_id = ? AND run_id = ?
    ORDER BY id ASC
  `);

  const searchMissesStmt = db.prepare(`
    SELECT s.term, SUM(s.misses) AS misses, SUM(s.searches) AS searches, MAX(s.day) AS lastDay
    FROM kb_searches s
    JOIN kb_centers c ON c.id = s.center_id
    WHERE c.workspace_id = ? AND s.misses > 0
    GROUP BY s.term
    ORDER BY misses DESC, searches DESC
    LIMIT 15
  `);

  const poorRunsStmt = db.prepare(`
    SELECT r.id AS runId, r.conversation_id AS conversationId, r.feedback,
      r.escalated, r.escalation_reason AS escalationReason, r.created_at AS createdAt,
      m.body AS messageBody
    FROM ai_runs r
    LEFT JOIN messages m ON m.id = r.message_id
    WHERE r.workspace_id = ? AND r.agent_id = ? AND (r.escalated = 1 OR r.feedback = 'down')
    ORDER BY r.id DESC
    LIMIT 20
  `);
  const lastCustomerMsgStmt = db.prepare(`
    SELECT body FROM messages
    WHERE conversation_id = ? AND sender = 'customer'
    ORDER BY id DESC LIMIT 1
  `);

  const distillGapsStmt = db.prepare(`
    SELECT id, topic, question, answer, evidence_count AS evidenceCount,
      conflict_status AS conflictStatus, conflict_detail AS conflictDetail, status
    FROM ai_distill_candidates
    WHERE workspace_id = ? AND agent_id = ? AND (status = 'pending' OR conflict_status = 'potential_conflict')
    ORDER BY evidence_count DESC, id DESC
    LIMIT 15
  `);

  function serializeCase(row) {
    return {
      id: row.id,
      runId: row.runId,
      conversationId: row.conversationId,
      question: row.question,
      expectedAnswer: row.expectedAnswer,
      aiReply: row.aiReply,
      citations: parseJsonSafe(row.citationsJson, []),
      toolCalls: parseJsonSafe(row.toolCallsJson, []),
      groundedScore: row.groundedScore,
      completenessScore: row.completenessScore,
      passed: Boolean(row.passed),
      judgeReason: row.judgeReason,
      createdAt: row.createdAt,
    };
  }

  async function judgeCase(workspaceId, agent, { question, expectedAnswer, aiReply, citationsCount, signal }) {
    const apiKey = await aiAgents.resolveKey(workspaceId, agent.provider);
    if (aiConfig && apiKey && agent.provider !== 'mock') {
      try {
        let judgeText = '';
        for await (const evt of aiConfig.streamChat({
          provider: agent.provider,
          model: agent.model,
          apiKey,
          temperature: 0,
          maxTokens: 220,
          signal,
          systemPrompt: 'Grade the AI support reply strictly against expected answer. Return ONLY JSON: {"groundedScore":0.0..1.0,"completenessScore":0.0..1.0,"passed":true|false,"reason":"short reason"}.',
          messages: [{
            role: 'user',
            content: `Question: ${question}\nExpected reference answer: ${expectedAnswer}\nAI Reply: ${aiReply}`,
          }],
        })) {
          if (evt?.type === 'delta' && evt.text) judgeText += evt.text;
        }
        const parsed = extractJsonObject(judgeText);
        if (parsed && typeof parsed.passed === 'boolean') {
          return {
            groundedScore: Math.max(0, Math.min(1, Number(parsed.groundedScore) || 0)),
            completenessScore: Math.max(0, Math.min(1, Number(parsed.completenessScore) || 0)),
            passed: parsed.passed,
            judgeReason: String(parsed.reason || 'Evaluated by LLM judge.').slice(0, 240),
          };
        }
      } catch (err) {
        if (err?.name === 'AbortError' || signal?.aborted) throw err;
      }
    }
    return heuristicJudge({
      aiReply,
      expectedAnswer,
      fallbackMessage: agent.fallbackMessage,
      citationsCount,
    });
  }

  async function runShadowEval(workspace, actorId, { aiRuntime, maxCases = 10, cases = null, signal } = {}) {
    const id = wsId(workspace);
    if (!aiRuntime) fail(500, 'AI runtime unavailable for evaluation.');
    const agent = await aiAgents.getAgent(id);
    const now = new Date().toISOString();
    const runId = Number((await insertRunStmt.run(id, agent.id, actorId ?? null, now, now)).lastInsertRowid);

    try {
      let evalCases = [];
      if (Array.isArray(cases) && cases.length) {
        evalCases = (await mapInOrder(cases.slice(0, 20), async c => {
          const cid = Number(c.conversationId);
          const contact = Number(c.contactId);
          return {
            conversationId: Number.isSafeInteger(cid) && cid > 0 && (await validateCaseConvStmt.get(id, cid)) ? cid : null,
            contactId: Number.isSafeInteger(contact) && contact > 0 && (await validateCaseContactStmt.get(id, contact)) ? contact : null,
            question: String(c.question || '').trim().slice(0, 1000),
            expectedAnswer: String(c.expectedAnswer || '').trim().slice(0, 2000),
          };
        })).filter(c => c.question);
      } else {
        const convs = await resolvedCasesStmt.all(id, Math.max(1, Math.min(20, Number(maxCases) || 10)));
        for (const conv of convs) {
          const msgs = await caseMessagesStmt.all(conv.id);
          const customer = msgs.find(m => m.sender === 'customer');
          const agentMsgs = (await mapInOrder(msgs.filter(m => m.sender === 'agent'), m => scrubTranscriptText(id, m.body, conversationRedaction))).filter(Boolean);
          if (!customer || !agentMsgs.length) continue;
          const question = (await scrubTranscriptText(id, customer.body, conversationRedaction)).slice(0, 1000);
          if (!question) continue;
          evalCases.push({
            conversationId: conv.id,
            contactId: conv.contactId ?? null,
            question,
            expectedAnswer: agentMsgs.join('\n\n').slice(0, 2000),
          });
        }
      }

      if (!evalCases.length) {
        const doneAt = new Date().toISOString();
        await updateRunStmt.run('ready', 0, 0, 0, null, doneAt, runId);
        return await getEval(id, runId);
      }

      const voiceProfile = aiDistill ? (await aiDistill.getVoiceProfile(id)) : null;
      const availableTeams = inboxTeams ? (await inboxTeams.list(id)) : [];
      const results = [];

      for (const item of evalCases) {
        if (signal?.aborted) throw Object.assign(new Error('Request aborted.'), { name: 'AbortError' });
        const retrieved = await aiKnowledge.retrieve(id, item.question, { topK: 6, signal });
        const activeProcedures = aiProcedures ? (await aiProcedures.match(id, item.question, { agentId: agent.id })) : [];
        const customerContext = (agent.enableCustomerContext && aiContext && item.contactId)
          ? (await aiContext.buildContextBrief(id, {
            contactId: item.contactId,
            conversationId: item.conversationId,
            handoffTeamId: agent.handoffTeamId,
            fields: agent.customerContextFields,
          }))
          : '';

        const rawDefs = aiActions
          ? (await aiActions.getEnabledToolDefinitions(id, agent.id, {
            contactId: item.contactId,
            conversationId: item.conversationId,
          }))
          : [];
        const safeTools = rawDefs.filter(def => READ_ONLY_EVAL_TOOLS.has(def.name));
        const safeExecutor = async tc => {
          if (!READ_ONLY_EVAL_TOOLS.has(tc.name)) {
            return { blocked: true, message: `Write tool "${tc.name}" is blocked in shadow evaluation.` };
          }
          return aiActions.executeTool(id, {
            agentId: agent.id,
            conversationId: item.conversationId,
            contactId: item.contactId,
            name: tc.name,
            arguments: tc.arguments,
            signal,
          });
        };

        let aiReply = '';
        let meta = null;
        for await (const evt of aiRuntime.runTurn({
          workspace: id,
          agent,
          messages: [{ role: 'user', content: item.question }],
          source: 'playground',
          conversationId: item.conversationId,
          contactId: item.contactId,
          contextChunks: retrieved.chunks,
          citations: retrieved.citations,
          customerContext,
          voiceProfile,
          activeProcedures,
          availableTeams,
          tools: safeTools,
          executeTool: safeExecutor,
          persistRun: false,
          signal,
        })) {
          if (evt?.type === 'delta' && evt.text) aiReply += evt.text;
          else if (evt?.type === 'done' && typeof evt.text === 'string' && evt.text) aiReply = evt.text;
          else if (evt?.type === 'meta') meta = evt;
        }

        const graded = await judgeCase(id, agent, {
          question: item.question,
          expectedAnswer: item.expectedAnswer,
          aiReply: aiReply.trim(),
          citationsCount: (meta?.citations || []).length,
          signal,
        });

        results.push({
          ...item,
          aiReply: aiReply.trim(),
          citations: meta?.citations || [],
          toolCalls: meta?.toolCalls || [],
          ...graded,
        });
      }

      const avgScore = Math.round(
        (results.reduce((sum, r) => sum + (r.groundedScore + r.completenessScore) / 2, 0) / results.length) * 100
      ) / 100;
      const passRate = Math.round((results.filter(r => r.passed).length / results.length) * 100);
      const doneAt = new Date().toISOString();

      await transaction(async () => {
        for (const r of results) {
          await insertCaseStmt.run(
            runId,
            id,
            r.conversationId ?? null,
            r.question,
            r.expectedAnswer,
            r.aiReply,
            JSON.stringify(r.citations),
            JSON.stringify(r.toolCalls),
            r.groundedScore,
            r.completenessScore,
            r.passed ? 1 : 0,
            r.judgeReason,
            doneAt,
          );
        }
        await updateRunStmt.run('ready', results.length, avgScore, passRate, null, doneAt, runId);
        if (audit && actorId != null) {
          await audit(id, actorId, 'Ran AI Shadow Evaluation', `${results.length} cases`, `${passRate}% pass rate`);
        }
      });

      return await getEval(id, runId);
    } catch (error) {
      await updateRunStmt.run('failed', 0, 0, 0, (error.message || 'Shadow eval failed.').slice(0, 300), new Date().toISOString(), runId);
      throw error;
    }
  }

  async function listEvals(workspace) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    return { runs: await listRunsStmt.all(id, agent.id) };
  }

  async function getEval(workspace, runId) {
    const id = wsId(workspace);
    const run = await getRunStmt.get(id, runId);
    if (!run) fail(404, 'Evaluation run not found.');
    return {
      run,
      cases: (await listCasesStmt.all(id, runId)).map(serializeCase),
    };
  }

  async function mineKnowledgeGaps(workspace) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const missedSearches = await searchMissesStmt.all(id);
    const poorRuns = await poorRunsStmt.all(id, agent.id);
    const distillGaps = await distillGapsStmt.all(id, agent.id);

    const gaps = [];
    for (const s of missedSearches) {
      gaps.push({
        source: 'kb_search',
        topic: s.term,
        question: s.term,
        suggestedAnswer: '',
        detail: `${s.misses} missed Help Center search(es) out of ${s.searches} total`,
        severityScore: Number(s.misses) * 3,
      });
    }
    for (const r of poorRuns) {
      const custBody = r.conversationId ? (await lastCustomerMsgStmt.get(r.conversationId))?.body : '';
      const q = (await scrubTranscriptText(id, custBody || r.escalationReason || '', conversationRedaction)).slice(0, 240);
      if (!q) continue;
      gaps.push({
        source: r.feedback === 'down' ? 'downvote' : 'escalation',
        topic: r.feedback === 'down' ? 'Downvoted reply' : 'Escalated conversation',
        question: q,
        suggestedAnswer: (await scrubTranscriptText(id, r.messageBody || '', conversationRedaction)).slice(0, 400),
        detail: r.escalationReason || (r.feedback === 'down' ? 'Customer downvoted AI reply' : 'Escalated to teammate'),
        severityScore: r.feedback === 'down' ? 6 : 4,
        conversationId: r.conversationId ?? null,
      });
    }
    for (const c of distillGaps) {
      gaps.push({
        source: c.conflictStatus === 'potential_conflict' ? 'conflict' : 'distill_pending',
        topic: c.topic || c.question.slice(0, 80),
        question: c.question,
        suggestedAnswer: c.answer.slice(0, 400),
        detail: c.conflictDetail || `Unreviewed solution across ${c.evidenceCount} resolved chat(s)`,
        severityScore: (c.conflictStatus === 'potential_conflict' ? 8 : 2) + Number(c.evidenceCount || 1),
        candidateId: c.id,
      });
    }

    gaps.sort((a, b) => b.severityScore - a.severityScore);
    return {
      gaps: gaps.slice(0, 30),
      stats: {
        missedSearches: missedSearches.length,
        escalatedRuns: poorRuns.length,
        pendingCandidates: distillGaps.length,
      },
    };
  }

  return {
    runShadowEval,
    listEvals,
    getEval,
    mineKnowledgeGaps,
  };
}
