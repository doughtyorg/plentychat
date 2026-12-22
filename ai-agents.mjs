import { cacheSummary } from './ai-cache.mjs';
import { createDecipheriv } from 'node:crypto';
import { proMessage } from './workspace-plans.mjs';
import { someInOrder, filterInOrder } from './in-order.mjs';

// Keys a workspace saved before the model was fixed for everyone. Its agent still uses one when the server has none.
const savedKeyProviders = new Set(['openai', 'anthropic', 'gemini', 'openrouter']);
// The setup every agent shares (aiConfig.agentModel). The Desk never receives these fields.
const modelFields = ['provider', 'model', 'embeddingProvider', 'embeddingModel', 'temperature', 'maxTokens', 'groundingMode'];
const agentStatuses = new Set(['draft', 'live', 'paused']);
const leadCaptureModes = new Set(['none', 'on_handoff', 'before_chat']);
const handoffModes = new Set(['ask', 'auto']);
const defaultSlug = 'default';
const instructionLimits = Object.freeze({ generalInstructions: 100_000, guardrails: 25_000 });
const promptPresets = Object.freeze({
  support: [
    'You are a customer support specialist. Identify what the customer is trying to do and give a clear next step.',
    'Ask a focused question if a missing detail would change the answer.',
  ].join(' '),
  orders: [
    'You help customers with orders, shipping, billing, and account requests.',
    'Distinguish what the customer requested from what has been confirmed. Explain any remaining steps.',
  ].join(' '),
  advisor: [
    'You are a product advisor. Ask about the customer’s needs before recommending a feature or plan.',
    'Explain why it fits and link to a relevant guide when one is available.',
  ].join(' '),
});

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function wsId(workspace) {
  return workspace && typeof workspace === 'object' ? workspace.id : workspace;
}

function trimString(value, max, label, required = false) {
  if (typeof value !== 'string') {
    if (required) fail(400, `Enter ${label}.`);
    return '';
  }
  const trimmed = value.trim();
  if (required && !trimmed) fail(400, `Enter ${label}.`);
  if (trimmed.length > max) fail(400, `${label[0].toUpperCase() + label.slice(1)} must be at most ${max} characters.`);
  return trimmed;
}

export function normalizeInstructions(input, existing) {
  const result = {};
  for (const [field, limit] of Object.entries(instructionLimits)) {
    const value = input[field] === undefined ? existing[field] ?? '' : input[field];
    const label = field === 'generalInstructions' ? 'General instructions' : 'Guardrails';
    if (typeof value !== 'string' || value.length > limit) {
      fail(400, `${label} must be text of at most ${limit.toLocaleString('en-US')} characters.`);
    }
    if (value.includes('\0')) fail(400, `Remove null characters from ${label.toLowerCase()}.`);
    result[field] = value.trim();
  }
  return result;
}

function serializeAgent(row, agentModel) {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    slug: row.slug,
    name: row.name,
    status: row.status,
    provider: row.provider,
    model: row.model,
    embeddingProvider: row.embeddingProvider,
    embeddingModel: row.embeddingModel,
    systemPrompt: row.systemPrompt,
    generalInstructions: row.generalInstructions,
    guardrails: row.guardrails,
    welcomeMessage: row.welcomeMessage,
    starterQuestions: JSON.parse(row.starterQuestionsJson),
    fallbackMessage: row.fallbackMessage,
    handoffEnabled: Boolean(row.handoffEnabled),
    handoffMode: row.handoffMode,
    handoffTeamId: row.handoffTeamId,
    leadCaptureMode: row.leadCaptureMode,
    rateLimitMax: row.rateLimitMax,
    rateLimitWindowSeconds: row.rateLimitWindowSeconds,
    includeHelpCenter: Boolean(row.includeHelpCenter),
    includeSavedReplies: Boolean(row.includeSavedReplies),
    includeInternalArticles: Boolean(row.includeInternalArticles),
    enableCustomerContext: Boolean(row.enableCustomerContext),
    enableDataConnectors: Boolean(row.enableDataConnectors),
    customerContextFields: JSON.parse(row.customerContextFieldsJson || '[]'),
    helpCenterId: row.helpCenterId,
    revision: row.revision,
    updatedAt: row.updatedAt,
    ...Object.fromEntries(modelFields.map(field => [field, agentModel[field]])),
  };
}

// The agent as the Desk sees it: without the model setup.
export function publicAgent(agent) {
  if (!agent) return null;
  const visible = { ...agent };
  for (const field of modelFields) delete visible[field];
  return visible;
}

// Errors recorded before the model was fixed for everyone can name the provider or model.
const namesTheModel = /\b(openai|anthropic|gemini|openrouter|deepseek|gpt-|claude|luna)/i;

// A run as the Desk sees it: without the provider and model that answered.
export function publicRun(run) {
  if (!run) return null;
  const { provider, model, ...visible } = run;
  if (visible.errorMessage && namesTheModel.test(visible.errorMessage)) {
    visible.errorMessage = 'The AI service couldn’t answer.';
  }
  return visible;
}

function serializeRun(row) {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    conversationId: row.conversationId,
    messageId: row.messageId,
    source: row.source,
    provider: row.provider,
    model: row.model,
    cache: row.cacheJson ? JSON.parse(row.cacheJson) : null,
    promptTokens: row.promptTokens,
    completionTokens: row.completionTokens,
    latencyMs: row.latencyMs,
    retrievedChunks: JSON.parse(row.retrievedChunksJson),
    toolCalls: JSON.parse(row.toolCallsJson),
    citations: JSON.parse(row.citationsJson),
    confidence: row.confidence,
    feedback: row.feedback,
    escalated: Boolean(row.escalated),
    escalationReason: row.escalationReason,
    temperament: row.temperament ?? null,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt,
  };
}

// plans.isPro decides whether the agent may answer in the Messenger and use PlentyChat's own (server) AI keys.
/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'], plans: ReturnType<typeof import('./workspace-plans.mjs').openWorkspacePlans> }} options2
 */
export function openAiAgents(db, transaction, { inboxTeams, audit, aiConfig, plans }) {
  const { agentModel } = aiConfig;
  const columns = `id, workspace_id AS workspaceId, slug, name, status,
    system_prompt AS systemPrompt, general_instructions AS generalInstructions, guardrails,
    welcome_message AS welcomeMessage,
    starter_questions_json AS starterQuestionsJson, fallback_message AS fallbackMessage,
    handoff_enabled AS handoffEnabled, handoff_mode AS handoffMode, handoff_team_id AS handoffTeamId,
    lead_capture_mode AS leadCaptureMode, rate_limit_max AS rateLimitMax,
    rate_limit_window_seconds AS rateLimitWindowSeconds,
    include_help_center AS includeHelpCenter,
    include_saved_replies AS includeSavedReplies,
    include_internal_articles AS includeInternalArticles,
    enable_customer_context AS enableCustomerContext,
    enable_data_connectors AS enableDataConnectors,
    customer_context_fields AS customerContextFieldsJson,
    help_center_id AS helpCenterId,
    revision, updated_at AS updatedAt`;

  const findBySlug = db.prepare(`SELECT ${columns} FROM ai_agents WHERE workspace_id = ? AND slug = ?`);
  const insertDefault = db.prepare(`INSERT INTO ai_agents (
    workspace_id, slug, name, status, provider, model, embedding_provider, embedding_model, system_prompt, updated_at
  ) VALUES (?, ?, 'AI Assistant', 'draft', ?, ?, ?, ?, ?, ?)
  ON CONFLICT(workspace_id, slug) DO NOTHING`);
  const updateAgent = db.prepare(`UPDATE ai_agents SET
    name = ?, status = ?, provider = ?, model = ?, embedding_provider = ?, embedding_model = ?,
    system_prompt = ?, general_instructions = ?, guardrails = ?, temperature = ?, max_tokens = ?, grounding_mode = ?,
    welcome_message = ?, starter_questions_json = ?, fallback_message = ?,
    handoff_enabled = ?, handoff_mode = ?, handoff_team_id = ?, lead_capture_mode = ?,
    rate_limit_max = ?, rate_limit_window_seconds = ?,
    include_help_center = ?, include_saved_replies = ?, include_internal_articles = ?,
    enable_customer_context = ?, enable_data_connectors = ?, customer_context_fields = ?, help_center_id = ?,
    revision = revision + 1, updated_at = ?
    WHERE workspace_id = ? AND id = ? AND revision = ?`);

  const getKeyRow = db.prepare('SELECT wrapped_key AS wrappedKey FROM ai_provider_keys WHERE workspace_id = ? AND provider = ?');
  const listSavedKeyProviders = db.prepare('SELECT provider FROM ai_provider_keys WHERE workspace_id = ?');
  const removeSavedKeys = db.prepare('DELETE FROM ai_provider_keys WHERE workspace_id = ?');

  const listHelpCenters = db.prepare('SELECT id, name, slug, enabled FROM kb_centers WHERE workspace_id = ? ORDER BY id');
  const hasHelpCenter = db.prepare('SELECT 1 FROM kb_centers WHERE workspace_id = ? AND id = ?');
  const listContactFields = db.prepare('SELECT id, label, type FROM contact_attributes WHERE workspace_id = ? AND archived = 0 ORDER BY label, id');
  const hasContactField = db.prepare('SELECT 1 FROM contact_attributes WHERE workspace_id = ? AND id = ? AND archived = 0');

  const insertRun = db.prepare(`INSERT INTO ai_runs (
    workspace_id, agent_id, conversation_id, message_id, source, provider, model,
    prompt_tokens, completion_tokens, latency_ms, retrieved_chunks_json, tool_calls_json,
    citations_json, confidence, escalated, escalation_reason, error_message, created_at, cache_json, temperament
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const listRunsStmt = db.prepare(`SELECT
    id, workspace_id AS workspaceId, agent_id AS agentId, conversation_id AS conversationId,
    message_id AS messageId, source, provider, model, prompt_tokens AS promptTokens,
    completion_tokens AS completionTokens, latency_ms AS latencyMs, cache_json AS cacheJson,
    retrieved_chunks_json AS retrievedChunksJson, tool_calls_json AS toolCallsJson,
    citations_json AS citationsJson, confidence, feedback, escalated,
    escalation_reason AS escalationReason, error_message AS errorMessage, created_at AS createdAt, temperament
    FROM ai_runs WHERE workspace_id = ? AND agent_id = ? ORDER BY id DESC LIMIT ?`);
  const getRunStmt = db.prepare(`SELECT
    id, workspace_id AS workspaceId, agent_id AS agentId, conversation_id AS conversationId,
    message_id AS messageId, source, provider, model, prompt_tokens AS promptTokens,
    completion_tokens AS completionTokens, latency_ms AS latencyMs, cache_json AS cacheJson,
    retrieved_chunks_json AS retrievedChunksJson, tool_calls_json AS toolCallsJson,
    citations_json AS citationsJson, confidence, feedback, escalated,
    escalation_reason AS escalationReason, error_message AS errorMessage, created_at AS createdAt, temperament
    FROM ai_runs WHERE id = ?`);

  function aad(workspaceId, provider) {
    return Buffer.from(`bettercom-ai-key-v1:${workspaceId}:${provider}`);
  }

  function unwrapKey(wrapped, workspaceId, provider) {
    if (!aiConfig.secretKey) {
      fail(503, 'Workspace AI key encryption key is not configured on this server.');
    }
    const parts = String(wrapped || '').split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      fail(500, 'Stored provider key format is invalid.');
    }
    try {
      const iv = Buffer.from(parts[1], 'base64url');
      const tag = Buffer.from(parts[2], 'base64url');
      const ciphertext = Buffer.from(parts[3], 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', aiConfig.secretKey, iv);
      decipher.setAAD(aad(workspaceId, provider));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
      fail(503, 'Stored provider API key could not be decrypted with the current SUPPORT_AI_SECRET_KEY.');
    }
  }

  // The row's provider and model columns are written with the shared setup but never read: getAgent applies
  // aiConfig.agentModel, so every agent answers the same way.
  // Every Messenger page load reads the agent, so an agent that exists is read without a transaction (on Postgres a
  // transaction holds the database's write lock); only a missing one is made, in a transaction.
  async function getAgent(workspace, slug = defaultSlug) {
    const row = await findBySlug.get(wsId(workspace), slug);
    return row ? serializeAgent(row, agentModel) : createAgent(workspace, slug);
  }

  async function createAgent(workspace, slug) { return transaction(async () => {
    const id = wsId(workspace);
    let row = await findBySlug.get(id, slug);
    if (!row) {
      await insertDefault.run(
        id,
        slug,
        agentModel.provider,
        agentModel.model,
        agentModel.embeddingProvider,
        agentModel.embeddingModel,
        promptPresets.support,
        new Date().toISOString(),
      );
      row = await findBySlug.get(id, slug);
    }
    return serializeAgent(row, agentModel);
  }); }

  // Whether the agent can answer here at all: the server, or a key the workspace saved earlier, covers the shared model.
  async function aiAvailable(workspace) {
    try {
      return Boolean(await resolveKey(workspace, agentModel.provider));
    } catch {
      return false;
    }
  }

  // Keys saved before the model was fixed: how many, and whether the agent answers with one now because the server
  // has no key of its own for a provider the shared model uses.
  async function savedKeysStatus(workspace) {
    const id = wsId(workspace);
    const providers = (await listSavedKeyProviders.all(id)).map(row => row.provider);
    // Answers use the server's key whenever it has one; search uses it only on Pro (see embeddingKey).
    const pro = await plans.isPro(id);
    const usedFor = provider => (provider === agentModel.provider && !aiConfig.envKeys[provider])
      || (provider === agentModel.embeddingProvider && !(pro && aiConfig.envKeys[provider]));
    return { count: providers.length, inUse: providers.some(usedFor) };
  }

  async function summary(workspace) {
    const id = wsId(workspace);
    const agent = await getAgent(id);
    return {
      agent: publicAgent(agent),
      promptPresets,
      instructionLimits,
      aiAvailable: await aiAvailable(id),
      // Sample replies: the demo's mock model. A demo server can still be pointed at a real one.
      demo: agentModel.provider === 'mock',
      savedKeys: await savedKeysStatus(id),
      // Desk tabs opened before the model settings were removed still read this list.
      providers: [],
      teams: (await inboxTeams.list(id)).map(({ id: teamId, name }) => ({ id: teamId, name })),
      helpCenters: (await listHelpCenters.all(id)).map(c => ({ ...c, enabled: Boolean(c.enabled) })),
      contactFields: await listContactFields.all(id),
      recentRuns: (await listRuns(id, agent.id, 25)).map(publicRun),
      pro: await plans.isPro(id),
    };
  }

  async function saveAgent(workspace, actorId, input, slug = defaultSlug) {
    const id = wsId(workspace);
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Provide AI Agent settings.');
    const existing = await getAgent(id, slug);
    if (!Number.isSafeInteger(input.revision) || input.revision !== existing.revision) {
      fail(412, 'AI Agent settings changed in another session. Reload and try again.');
    }

    const name = trimString(input.name, 80, 'an agent name', true);
    const status = typeof input.status === 'string' && agentStatuses.has(input.status)
      ? input.status : fail(400, 'Choose Draft, Live, or Paused.');

    // Free workspaces can build and test the agent in the Playground; only Pro puts it live. A workspace that left Pro
    // while live can still save its other settings: the agent stays off the Messenger until it is back on Pro.
    // The model setup isn't a setting: provider, model, temperature and the like in the input are ignored.
    const pro = await plans.isPro(id);
    if (status === 'live' && !pro && existing.status !== 'live') fail(402, proMessage);
    if (status === 'live' && pro && !(await aiAvailable(id))) {
      fail(400, 'The AI agent can’t go live yet: AI isn’t set up on this server.');
    }

    const systemPrompt = trimString(input.systemPrompt ?? '', 8000, 'system prompt');
    const { generalInstructions, guardrails } = normalizeInstructions(input, existing);
    const welcomeMessage = trimString(input.welcomeMessage, 500, 'a welcome message', true);
    const fallbackMessage = trimString(input.fallbackMessage, 500, 'a fallback message', true);

    if (!Array.isArray(input.starterQuestions) || input.starterQuestions.length > 5) {
      fail(400, 'Add up to 5 starter questions.');
    }
    const starterQuestions = input.starterQuestions.map(q => trimString(q, 120, 'a starter question', true));

    if (typeof input.handoffEnabled !== 'boolean') fail(400, 'Choose whether human handoff is enabled.');
    if (input.handoffMode !== undefined && !handoffModes.has(input.handoffMode)) {
      fail(400, 'Choose whether the agent asks before handing off.');
    }
    const handoffMode = input.handoffMode ?? existing.handoffMode;
    let handoffTeamId = input.handoffTeamId ?? null;
    if (handoffTeamId !== null) {
      if (!Number.isSafeInteger(handoffTeamId) || !(await inboxTeams.name(id, handoffTeamId))) {
        fail(400, 'Choose a valid team inbox in this workspace.');
      }
    }
    const leadCaptureMode = typeof input.leadCaptureMode === 'string' && leadCaptureModes.has(input.leadCaptureMode)
      ? input.leadCaptureMode : fail(400, 'Choose a lead capture timing option.');

    const rateLimitMax = Number(input.rateLimitMax);
    if (!Number.isSafeInteger(rateLimitMax) || rateLimitMax < 1 || rateLimitMax > 200) {
      fail(400, 'Rate limit must allow 1 to 200 messages per window.');
    }
    const rateLimitWindowSeconds = Number(input.rateLimitWindowSeconds);
    if (!Number.isSafeInteger(rateLimitWindowSeconds) || rateLimitWindowSeconds < 10 || rateLimitWindowSeconds > 3600) {
      fail(400, 'Rate limit window must be 10 to 3,600 seconds.');
    }

    if (typeof input.includeHelpCenter !== 'boolean') fail(400, 'Choose whether to include Help Center articles.');
    if (input.includeSavedReplies !== undefined && typeof input.includeSavedReplies !== 'boolean') {
      fail(400, 'Choose whether to include Saved Replies.');
    }
    if (input.includeInternalArticles !== undefined && typeof input.includeInternalArticles !== 'boolean') {
      fail(400, 'Choose whether to include internal articles as guidance.');
    }
    if (input.enableCustomerContext !== undefined && typeof input.enableCustomerContext !== 'boolean') {
      fail(400, 'Choose whether to inject live customer context.');
    }
    if (input.enableDataConnectors !== undefined && typeof input.enableDataConnectors !== 'boolean') {
      fail(400, 'Choose whether to enable workspace data connectors.');
    }
    const includeSavedReplies = input.includeSavedReplies === undefined ? existing.includeSavedReplies : input.includeSavedReplies;
    const includeInternalArticles = input.includeInternalArticles === undefined ? existing.includeInternalArticles : input.includeInternalArticles;
    const enableCustomerContext = input.enableCustomerContext === undefined ? existing.enableCustomerContext : input.enableCustomerContext;
    const enableDataConnectors = input.enableDataConnectors === undefined ? existing.enableDataConnectors : input.enableDataConnectors;
    let customerContextFields = existing.customerContextFields;
    if (input.customerContextFields !== undefined) {
      const fields = input.customerContextFields;
      const saved = new Set(existing.customerContextFields);
      // A saved field archived since is dropped, so echoing the saved settings back still saves.
      if (!Array.isArray(fields) || fields.length > 20 || new Set(fields).size !== fields.length
          || (await someInOrder(fields, async field => !Number.isSafeInteger(field) || (!saved.has(field) && !(await hasContactField.get(id, field)))))) {
        fail(400, 'Choose up to 20 contact fields from this workspace for the agent to see.');
      }
      customerContextFields = (await filterInOrder(fields, field => hasContactField.get(id, field)));
    }
    let helpCenterId = input.helpCenterId ?? null;
    if (helpCenterId !== null) {
      if (!Number.isSafeInteger(helpCenterId) || !(await hasHelpCenter.get(id, helpCenterId))) {
        fail(400, 'Choose a Help Center in this workspace.');
      }
    }

    const now = new Date().toISOString();
    return transaction(async () => {
      const result = await updateAgent.run(
        name, status, agentModel.provider, agentModel.model, agentModel.embeddingProvider, agentModel.embeddingModel,
        systemPrompt, generalInstructions, guardrails, agentModel.temperature, agentModel.maxTokens, agentModel.groundingMode,
        welcomeMessage, JSON.stringify(starterQuestions), fallbackMessage,
        input.handoffEnabled ? 1 : 0, handoffMode, handoffTeamId, leadCaptureMode,
        rateLimitMax, rateLimitWindowSeconds,
        input.includeHelpCenter ? 1 : 0,
        includeSavedReplies ? 1 : 0,
        includeInternalArticles ? 1 : 0,
        enableCustomerContext ? 1 : 0,
        enableDataConnectors ? 1 : 0,
        JSON.stringify(customerContextFields),
        helpCenterId,
        now, id, existing.id, existing.revision,
      );
      if (result.changes !== 1) fail(412, 'AI Agent settings changed in another session. Reload and try again.');
      if (audit && actorId != null) {
        await audit(id, actorId, 'Updated AI Agent settings', name, status);
      }
      return getAgent(id, slug);
    });
  }

  // PlentyChat's own key serves every workspace: on Free it answers in the Playground and other Desk tests, and only
  // Pro puts the agent in front of customers (isLive and liveConfig check the plan). A key the workspace saved before
  // the model was fixed is the fallback while the server has none.
  async function resolveKey(workspace, provider) {
    const id = wsId(workspace);
    if (provider === 'mock') return 'mock';
    if (!savedKeyProviders.has(provider)) return null;
    if (aiConfig.envKeys[provider]) return aiConfig.envKeys[provider];
    const saved = await getKeyRow.get(id, provider);
    return saved ? unwrapKey(saved.wrappedKey, id, provider) : null;
  }

  // Keys a workspace saved before PlentyChat ran the AI for everyone. The owner can remove them; the agent then
  // answers only on PlentyChat's keys.
  async function removeSavedKeysFor(workspace, actorId) {
    const id = wsId(workspace);
    return transaction(async () => {
      const { changes } = await removeSavedKeys.run(id);
      if (changes && audit && actorId != null) await audit(id, actorId, 'Removed saved AI keys', `${changes} key${changes === 1 ? '' : 's'}`, '');
      return changes;
    });
  }

  // The key for semantic search (embeddings). Embedding a knowledge base costs on every source change, including
  // background Help Center syncs, so PlentyChat's key covers it only on Pro: a Free workspace searches by keywords
  // unless it saved a key of its own earlier.
  async function embeddingKey(workspace, provider) {
    const id = wsId(workspace);
    if (provider === 'mock') return 'mock';
    if (!savedKeyProviders.has(provider)) return null;
    if ((await plans.isPro(id)) && aiConfig.envKeys[provider]) return aiConfig.envKeys[provider];
    const saved = await getKeyRow.get(id, provider);
    return saved ? unwrapKey(saved.wrappedKey, id, provider) : null;
  }

  async function recordRun(workspace, agentId, data) {
    const id = wsId(workspace);
    const createdAt = data.createdAt || new Date().toISOString();
    const info = await insertRun.run(
      id,
      agentId,
      data.conversationId ?? null,
      data.messageId ?? null,
      data.source || 'playground',
      data.provider,
      data.model,
      data.promptTokens ?? 0,
      data.completionTokens ?? 0,
      data.latencyMs ?? 0,
      JSON.stringify(data.retrievedChunks ?? []),
      JSON.stringify(data.toolCalls ?? []),
      JSON.stringify(data.citations ?? []),
      data.confidence ?? null,
      data.escalated ? 1 : 0,
      data.escalationReason ?? null,
      data.errorMessage ?? null,
      createdAt,
      data.cache ? JSON.stringify(data.cache) : null,
      Number.isInteger(data.temperament) && data.temperament >= -5 && data.temperament <= 5 ? data.temperament : null,
    );
    return serializeRun(await getRunStmt.get(info.lastInsertRowid));
  }

  async function listRuns(workspace, agentId, limit = 25) {
    const id = wsId(workspace);
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
    return (await listRunsStmt.all(id, agentId, safeLimit)).map(serializeRun);
  }

  return {
    getAgent,
    async isLive(workspace) {
      const agent = await getAgent(workspace);
      if (agent.status !== 'live' || !(await plans.isPro(wsId(workspace)))) return null;
      try {
        return (await resolveKey(workspace, agent.provider)) ? agent : null;
      } catch {
        return null;
      }
    },
    async liveConfig(workspace) {
      const agent = await getAgent(workspace);
      if (agent.status !== 'live' || !(await plans.isPro(wsId(workspace)))) return null;
      try {
        if (!(await resolveKey(workspace, agent.provider))) return null;
      } catch {
        return null;
      }
      return {
        enabled: true,
        id: agent.id,
        name: agent.name,
        welcomeMessage: agent.welcomeMessage,
        starterQuestions: agent.starterQuestions,
        handoffEnabled: agent.handoffEnabled,
        leadCaptureMode: agent.leadCaptureMode,
      };
    },
    summary,
    saveAgent,
    resolveKey,
    embeddingKey,
    aiAvailable,
    removeSavedKeys: removeSavedKeysFor,
    recordRun,
    listRuns,
    async runsForConversation(workspace, conversationId) {
      const id = wsId(workspace);
      const rows = await db.prepare(`SELECT
        r.id AS runId, r.message_id AS messageId, COALESCE(a.name, 'AI Assistant') AS agentName,
        r.latency_ms AS latencyMs, r.citations_json AS citationsJson,
        r.tool_calls_json AS toolCallsJson, r.feedback, r.escalated, r.escalation_reason AS escalationReason,
        TRIM(m.body) = TRIM(a.fallback_message) AS usedFallback, r.temperament
        FROM ai_runs r LEFT JOIN ai_agents a ON a.id = r.agent_id LEFT JOIN messages m ON m.id = r.message_id
        WHERE r.workspace_id = ? AND r.conversation_id = ? AND r.message_id IS NOT NULL
        ORDER BY r.id ASC`).all(id, conversationId);
      const map = new Map();
      for (const row of rows) {
        map.set(row.messageId, {
          runId: row.runId,
          agentName: row.agentName,
          latencyMs: row.latencyMs,
          citations: JSON.parse(row.citationsJson),
          toolCalls: JSON.parse(row.toolCallsJson),
          feedback: row.feedback,
          escalated: Boolean(row.escalated),
          escalationReason: row.escalationReason,
          usedFallback: Boolean(row.usedFallback),
          temperament: row.temperament,
        });
      }
      return map;
    },
    async setRunFeedback(workspace, runId, conversationId, feedback) {
      const id = wsId(workspace);
      if (feedback !== null && feedback !== 'up' && feedback !== 'down') {
        fail(400, 'Feedback must be up, down, or null.');
      }
      const result = await db.prepare(`UPDATE ai_runs SET feedback = ?
        WHERE id = ? AND workspace_id = ? AND conversation_id = ? AND message_id IS NOT NULL AND source = 'widget'`)
        .run(feedback, runId, id, conversationId);
      if (result.changes === 0) return null;
      return serializeRun(await getRunStmt.get(runId));
    },
    async analytics(workspace, days = 30) {
      const id = wsId(workspace);
      const safeDays = Math.max(1, Math.min(365, Math.trunc(Number(days) || 30)));
      const since = new Date(Date.now() - safeDays * 86_400_000).toISOString();

      const convRows = await db.prepare(`SELECT ai_state AS aiState, status, COUNT(*) AS n
        FROM conversations WHERE workspace_id = ? AND ai_state IS NOT NULL AND updated_at >= ?
        GROUP BY ai_state, status`).all(id, since);
      const conversations = {
        total: 0,
        active: 0,
        resolvedByAi: 0,
        handedOff: 0,
        paused: 0,
        deflected: 0,
        deflectionRate: 0,
        resolutionRate: 0,
      };
      for (const row of convRows) {
        conversations.total += row.n;
        if (row.aiState === 'resolved_by_ai' || (row.aiState === 'active' && row.status === 'resolved')) {
          conversations.resolvedByAi += row.n;
        } else if (row.aiState === 'active') {
          conversations.active += row.n;
        } else if (row.aiState === 'handed_off') {
          conversations.handedOff += row.n;
        } else if (row.aiState === 'paused') {
          conversations.paused += row.n;
        }
      }
      conversations.deflected = Math.max(0, conversations.total - conversations.handedOff - conversations.paused);
      if (conversations.total > 0) {
        conversations.deflectionRate = Math.round((conversations.deflected / conversations.total) * 100);
        conversations.resolutionRate = Math.round((conversations.resolvedByAi / conversations.total) * 100);
      }

      const runStats = await db.prepare(`SELECT
        source,
        COUNT(*) AS total,
        COALESCE(AVG(latency_ms), 0) AS avgLatencyMs,
        COALESCE(SUM(prompt_tokens), 0) AS promptTokens,
        COALESCE(SUM(completion_tokens), 0) AS completionTokens,
        SUM(CASE WHEN feedback = 'up' THEN 1 ELSE 0 END) AS thumbsUp,
        SUM(CASE WHEN feedback = 'down' THEN 1 ELSE 0 END) AS thumbsDown,
        SUM(CASE WHEN escalated = 1 THEN 1 ELSE 0 END) AS escalated,
        SUM(CASE WHEN error_message IS NOT NULL THEN 1 ELSE 0 END) AS errors
        FROM ai_runs WHERE workspace_id = ? AND created_at >= ?
        GROUP BY source`).all(id, since);
      const bySource = { widget: null, playground: null };
      const runs = {
        cache: await cacheSummary(db, id, since),
        total: 0,
        widgetTotal: 0,
        playgroundTotal: 0,
        avgLatencyMs: 0,
        promptTokens: 0,
        completionTokens: 0,
        thumbsUp: 0,
        thumbsDown: 0,
        csatRate: null,
        escalated: 0,
        errors: 0,
      };
      let weightedLatency = 0;
      for (const row of runStats) {
        if (row.source === 'widget' || row.source === 'playground') bySource[row.source] = row;
        if (row.source === 'widget') runs.widgetTotal += row.total;
        if (row.source === 'playground') runs.playgroundTotal += row.total;
        runs.total += row.total;
        weightedLatency += row.avgLatencyMs * row.total;
        runs.promptTokens += row.promptTokens;
        runs.completionTokens += row.completionTokens;
        runs.thumbsUp += row.thumbsUp;
        runs.thumbsDown += row.thumbsDown;
        runs.escalated += row.escalated;
        runs.errors += row.errors;
      }
      runs.avgLatencyMs = runs.total > 0 ? Math.round(weightedLatency / runs.total) : 0;
      const rated = runs.thumbsUp + runs.thumbsDown;
      runs.csatRate = rated > 0 ? Math.round((runs.thumbsUp / rated) * 100) : null;

      const citationRows = await db.prepare(`SELECT citations_json AS citationsJson FROM ai_runs
        WHERE workspace_id = ? AND created_at >= ? AND source = 'widget'
        ORDER BY id DESC LIMIT 500`).all(id, since);
      const citationCounts = new Map();
      for (const row of citationRows) {
        let items = [];
        try { items = JSON.parse(row.citationsJson); } catch { items = []; }
        for (const item of items) {
          if (!item || !item.title) continue;
          const key = `${item.title}\0${item.url || ''}`;
          const existing = citationCounts.get(key) || { title: item.title, url: item.url || null, count: 0 };
          existing.count += 1;
          citationCounts.set(key, existing);
        }
      }
      const topCitations = [...citationCounts.values()].sort((a, b) => b.count - a.count).slice(0, 10);

      const topActions = await db.prepare(`SELECT tool_name AS name, COUNT(*) AS count,
        SUM(CASE WHEN status <> 'ok' THEN 1 ELSE 0 END) AS errorCount,
        CAST(COALESCE(ROUND(AVG(latency_ms)), 0) AS INTEGER) AS avgLatencyMs
        FROM ai_action_logs WHERE workspace_id = ? AND created_at >= ?
        GROUP BY tool_name ORDER BY count DESC LIMIT 10`).all(id, since);

      const reviewRows = await db.prepare(`SELECT
        r.id AS runId, r.conversation_id AS conversationId, r.message_id AS messageId,
        c.subject, m.body AS aiAnswer, r.feedback, r.escalated,
        r.escalation_reason AS escalationReason, r.created_at AS createdAt,
        (SELECT pm.body FROM messages pm WHERE pm.conversation_id = r.conversation_id
          AND pm.sender = 'customer' AND (r.message_id IS NULL OR pm.id < r.message_id)
          ORDER BY pm.id DESC LIMIT 1) AS customerQuestion
        FROM ai_runs r
        JOIN conversations c ON c.id = r.conversation_id AND c.workspace_id = r.workspace_id
        LEFT JOIN messages m ON m.id = r.message_id
        WHERE r.workspace_id = ? AND r.created_at >= ? AND (r.feedback = 'down' OR r.escalated = 1)
        ORDER BY r.id DESC LIMIT 20`).all(id, since);

      return {
        days: safeDays,
        since,
        conversations,
        runs,
        bySource,
        topCitations,
        topActions,
        needsReview: reviewRows.map(row => ({
          ...row,
          escalated: Boolean(row.escalated),
        })),
      };
    },
  };
}
