import { randomUUID } from 'node:crypto';
import { parseAllowedHosts } from './ai-crawler.mjs';
import { tokenize } from './ai-retrieval.mjs';

// List prices in USD per million input and output tokens, as each provider published them on
// 2026-12-16 (Claude Haiku 5.5 for prompts up to 100K tokens). The Playground shows them to compare
// models, and each run's cost estimate uses them. priceChanges lists announced changes by start date.
// Google no longer serves Gemini 2.5 to new projects (2.5 Flash and Pro shut down on 2026-12-01), so
// the list starts at 3.x. Saved agents on an older model keep it: models are checked by format, not this list.
export const AI_PROVIDER_CATALOG = Object.freeze({
  openai: {
    id: 'openai',
    label: 'OpenAI',
    // GPT-4.1 and GPT-4o shut down on 2027-01-14 and GPT-5 mini shut down on 2026-12-11.
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.3-astra'],
    // [input, output, cached input]: the larger GPT-6 models charge a twentieth for cached input.
    prices: {
      'gpt-6-luna': [0.10, 0.50, 0.01],
      'gpt-6.1-terra': [1, 5, 0.05],
      'gpt-6.2-sol': [2, 10, 0.10],
      'gpt-6.3-astra': [8, 40, 0.40],
    },
    embeddingModels: ['text-embedding-3-small', 'text-embedding-3-large'],
    defaultBaseUrl: 'https://api.openai.com',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    // Claude Sonnet 4.5 retired on 2026-11-30. Sonnet and Opus 5.5 charge a twentieth for cache reads.
    models: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-opus-4-6'],
    prices: {
      'claude-haiku-5-5': [0.10, 0.50],
      'claude-sonnet-5-5': [2, 10, 0.10],
      'claude-opus-5-5': [4, 20, 0.20],
      'claude-sonnet-4-6': [3, 15],
      'claude-haiku-4-5': [1, 5],
      'claude-opus-4-6': [5, 25],
    },
    embeddingModels: [],
    defaultBaseUrl: 'https://api.anthropic.com',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-carbon'],
    prices: {
      'gemini-3.5-flash-lite': [0.30, 2.50],
      'gemini-3.1-flash-lite': [0.25, 1.50],
      'gemini-3.8-flash': [0.75, 3.75],
      'gemini-4-hydrogen': [1.50, 7.50],
      'gemini-4-neon': [3, 15],
      'gemini-4-carbon': [4, 20],
    },
    priceChanges: { 'gemini-3.8-flash': [['2027-01-01', [1.50, 7.50]]] },
    embeddingModels: ['gemini-embedding-2', 'gemini-embedding-001'],
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
  },
  // OpenRouter serves other companies' models through one key. Prices are OpenRouter's on
  // 2026-12-16, with cache reads.
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    models: ['deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash'],
    prices: {
      'deepseek/deepseek-v4.1-flash-1214': [0.035, 0.22, 0.001],
      'z-ai/glm-5.3-flash': [0.074, 0.24, 0.02],
    },
    embeddingModels: [],
    defaultBaseUrl: 'https://openrouter.ai/api',
  },
  mock: {
    id: 'mock',
    label: 'Mock (Local Demo)',
    models: ['mock-chat'],
    embeddingModels: ['mock-embed'],
    defaultBaseUrl: 'http://127.0.0.1',
  },
});

// Every workspace's AI agent answers with this setup: the one our busiest live agent ran on 2026-12-18.
// Workspaces can't change it, and the Desk never names the model or the provider.
export const AGENT_MODEL = Object.freeze({
  provider: 'openrouter',
  model: 'deepseek/deepseek-v4.1-flash-1214',
  embeddingProvider: 'openai',
  embeddingModel: 'text-embedding-3-small',
  temperature: 0,
  maxTokens: 800,
  groundingMode: 'strict',
});
// Demo installations answer with the mock provider, so they work without keys.
export const DEMO_AGENT_MODEL = Object.freeze({
  ...AGENT_MODEL, provider: 'mock', model: 'mock-chat', embeddingProvider: 'mock', embeddingModel: 'mock-embed',
});

// SUPPORT_AI_AGENT_MODEL lets the operator (and the tests) run every agent on another setup: a JSON object with
// any of AGENT_MODEL's fields. It applies to all workspaces alike.
function parseAgentModel(raw, demo) {
  const base = demo ? DEMO_AGENT_MODEL : AGENT_MODEL;
  if (!raw) return base;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Provide valid JSON for SUPPORT_AI_AGENT_MODEL.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
      || Object.keys(parsed).some(key => !Object.hasOwn(AGENT_MODEL, key))) {
    throw new Error(`SUPPORT_AI_AGENT_MODEL takes a JSON object with ${Object.keys(AGENT_MODEL).join(', ')}.`);
  }
  const next = { ...base, ...parsed };
  const chatProviders = demo ? ['openai', 'anthropic', 'gemini', 'openrouter', 'mock'] : ['openai', 'anthropic', 'gemini', 'openrouter'];
  const embedProviders = demo ? ['openai', 'gemini', 'mock', 'none'] : ['openai', 'gemini', 'none'];
  const modelId = /^[A-Za-z0-9._:/-]{1,100}$/;
  if (!chatProviders.includes(next.provider) || !modelId.test(next.model)
      || !embedProviders.includes(next.embeddingProvider)
      || (next.embeddingProvider === 'none' ? next.embeddingModel !== '' : !modelId.test(next.embeddingModel))
      || typeof next.temperature !== 'number' || !(next.temperature >= 0 && next.temperature <= 1)
      || !Number.isSafeInteger(next.maxTokens) || next.maxTokens < 64 || next.maxTokens > 4096
      || !['strict', 'balanced'].includes(next.groundingMode)) {
    throw new Error('SUPPORT_AI_AGENT_MODEL has an unsupported provider, model, embedding, temperature, max tokens or grounding mode.');
  }
  return Object.freeze(next);
}

// A model's list price on a date, as [input, output] USD per million tokens, or null when unknown.
export function modelPrice(provider, model, now = new Date()) {
  const meta = AI_PROVIDER_CATALOG[provider];
  let price = meta?.prices?.[model] || null;
  const today = now.toISOString().slice(0, 10);
  for (const [from, next] of meta?.priceChanges?.[model] || []) {
    if (from <= today) price = next;
  }
  return price;
}

export function aiSecretKey(encoded) {
  if (!encoded) return null;
  const key = Buffer.from(encoded, 'base64url');
  if (key.length !== 32 || key.toString('base64url') !== encoded) {
    throw new Error('SUPPORT_AI_SECRET_KEY must contain a base64url-encoded 32-byte key.');
  }
  return key;
}

function cleanEnvKey(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function parseBaseUrls(raw, demo) {
  const defaults = {
    openai: AI_PROVIDER_CATALOG.openai.defaultBaseUrl,
    anthropic: AI_PROVIDER_CATALOG.anthropic.defaultBaseUrl,
    gemini: AI_PROVIDER_CATALOG.gemini.defaultBaseUrl,
    openrouter: AI_PROVIDER_CATALOG.openrouter.defaultBaseUrl,
  };
  if (!raw) return defaults;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Provide valid JSON for SUPPORT_AI_PROVIDER_BASES.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Provide a JSON object for SUPPORT_AI_PROVIDER_BASES.');
  }
  const result = { ...defaults };
  for (const provider of ['openai', 'anthropic', 'gemini', 'openrouter']) {
    if (parsed[provider] === undefined) continue;
    let url;
    try {
      url = new URL(parsed[provider]);
    } catch {
      throw new Error(`Invalid base URL for ${provider} in SUPPORT_AI_PROVIDER_BASES.`);
    }
    const loopbackHttp = demo && url.protocol === 'http:' && url.hostname === '127.0.0.1' && Boolean(url.port);
    if (url.protocol !== 'https:' && !loopbackHttp) {
      throw new Error(`Base URL for ${provider} must use HTTPS${demo ? ' or http://127.0.0.1:<port> in demo mode' : ''}.`);
    }
    result[provider] = url.origin + url.pathname.replace(/\/+$/, '');
  }
  return result;
}

function sanitizeMessage(text, apiKey) {
  const clean = String(text || '');
  return apiKey ? clean.split(apiKey).join('[redacted]') : clean;
}

// Workspaces see these messages, so they don't name the provider or repeat its reply, which can name the model.
// The server log keeps the provider's own reason (with the key removed) for the operator.
function providerError(providerLabel, status, rawText, apiKey) {
  let detail = '';
  try {
    const parsed = JSON.parse(rawText);
    detail = parsed?.error?.message || parsed?.message || '';
  } catch {
    detail = rawText?.slice(0, 200) || '';
  }
  detail = sanitizeMessage(detail, apiKey).trim();
  console.warn(`AI provider ${providerLabel} answered ${status}${detail ? `: ${detail.slice(0, 300)}` : ''}`);
  if (status === 401 || status === 403) {
    return Object.assign(new Error('The AI service rejected its API key, so the AI agent can’t answer right now.'), {
      status: 400,
      code: 'provider_auth',
      provider: providerLabel,
      detail,
    });
  }
  if (status === 429) {
    return Object.assign(new Error('The AI service is busy. Try again shortly.'), {
      status: 429,
      code: 'provider_rate_limit',
      provider: providerLabel,
      detail,
    });
  }
  const mappedStatus = status >= 400 && status < 500 ? 400 : 502;
  return Object.assign(new Error(`The AI service couldn’t answer (${status}). Try again shortly.`), {
    status: mappedStatus,
    code: 'provider_error',
    provider: providerLabel,
    detail,
  });
}

// A failure the provider reports after its reply started streaming.
function streamFailure(providerLabel, message, apiKey) {
  const detail = sanitizeMessage(message || '', apiKey).trim();
  console.warn(`AI provider ${providerLabel} stream failed${detail ? `: ${detail.slice(0, 300)}` : ''}`);
  return Object.assign(new Error('The AI service stopped partway through its answer. Try again.'), {
    status: 502,
    code: 'provider_error',
    provider: providerLabel,
    detail,
  });
}

function withTimeout(signal, timeoutMs) {
  const timerSignal = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timerSignal]) : timerSignal;
}

function timeoutError() {
  return Object.assign(new Error('AI provider request timed out.'), { status: 504, code: 'provider_timeout' });
}

function abortError(signal) {
  const reason = signal?.reason;
  if (reason?.name === 'TimeoutError') return timeoutError();
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  return Object.assign(new Error('Request aborted.'), { name: 'AbortError' });
}

async function* parseSseStream(body, signal) {
  if (!body) return;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';
  let dataLines = [];
  let completed = false;

  const flushEvent = () => {
    if (!dataLines.length) {
      eventName = 'message';
      return null;
    }
    const event = eventName || 'message';
    const data = dataLines.join('\n');
    eventName = 'message';
    dataLines = [];
    return { event, data };
  };

  try {
    while (true) {
      if (signal?.aborted) throw abortError(signal);
      const { value, done } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
        buffer = buffer.slice(newlineIndex + 1);
        if (line === '') {
          const item = flushEvent();
          if (item) yield item;
          continue;
        }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const rawLine of buffer.split('\n')) {
        const line = rawLine.replace(/\r$/, '');
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
    }
    const trailing = flushEvent();
    if (trailing) yield trailing;
  } catch (error) {
    if (error?.name === 'TimeoutError') throw timeoutError();
    throw error;
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function safeJsonParse(raw, fallback = {}) {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function normalizeL2(values) {
  const vector = values instanceof Float32Array ? new Float32Array(values) : Float32Array.from(values);
  let sumSq = 0;
  for (let i = 0; i < vector.length; i++) sumSq += vector[i] * vector[i];
  const norm = Math.sqrt(sumSq);
  if (norm > 0) {
    for (let i = 0; i < vector.length; i++) vector[i] /= norm;
  }
  return vector;
}

function mockEmbed(text, dimensions = 256) {
  const vector = new Float32Array(dimensions);
  const tokenized = tokenize(text);
  const tokens = tokenized.length ? tokenized : ['empty'];
  for (const token of tokens) {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
      hash ^= token.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const idx = (hash >>> 0) % dimensions;
    const sign = ((hash >>> 31) & 1) === 0 ? 1 : -1;
    vector[idx] += sign;
  }
  return normalizeL2(vector);
}

async function* streamOpenAi({ model, apiKey, systemPrompt, promptPrefix, promptCacheKey, messages, tools, temperature, maxTokens, signal, baseUrl }) {
  const usesLuna = model === 'gpt-6-luna';
  const payloadMessages = [];
  const cachePrefix = usesLuna && promptPrefix && systemPrompt.startsWith(promptPrefix);
  if (cachePrefix) {
    // Keep the marked message identical even when a provider combines adjacent text parts.
    payloadMessages.push({ role: 'developer', content: [
      { type: 'text', text: promptPrefix, prompt_cache_breakpoint: { mode: 'explicit' } },
    ] });
    const context = systemPrompt.slice(promptPrefix.length);
    if (context) payloadMessages.push({ role: 'developer', content: context });
  } else if (systemPrompt) {
    payloadMessages.push({ role: usesLuna ? 'developer' : 'system', content: systemPrompt });
  }
  for (const msg of messages) {
    if (msg.role === 'tool') {
      payloadMessages.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
      });
    } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
      payloadMessages.push({
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        })),
      });
    } else {
      payloadMessages.push({ role: msg.role, content: msg.content ?? '' });
    }
  }

  const isReasoningModel = /^(?:o[134](?:-|$)|gpt-5(?:-|$))/i.test(model);
  const body = {
    model,
    messages: payloadMessages,
    ...(isReasoningModel || usesLuna ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    ...(!isReasoningModel && { temperature }),
    ...(usesLuna && { reasoning_effort: 'none' }),
    ...(cachePrefix && {
      prompt_cache_key: promptCacheKey,
      // On short prefixes keep implicit caching for repeated complete turns.
      prompt_cache_options: { mode: promptPrefix.length < 4096 ? 'implicit' : 'explicit', ttl: '30m' },
    }),
    stream: true,
    stream_options: { include_usage: true },
    ...(tools?.length && {
      tools: tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description || '',
          parameters: tool.parameters || { type: 'object', properties: {} },
        },
      })),
    }),
  };

  const requestSignal = withTimeout(signal, 60_000);
  const send = () => fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: requestSignal,
  });

  let response = await send();
  // Retry only a rejected cache parameter, before the provider starts streaming.
  // Never replay a partial response, a tool call, a timeout or a rate limit.
  if (cachePrefix && response.status === 400) {
    const error = await response.text().catch(() => '');
    if (!/prompt_cache_(?:breakpoint|key|options)/i.test(error)) throw providerError('OpenAI', 400, error, apiKey);
    delete body.prompt_cache_key;
    delete body.prompt_cache_options;
    payloadMessages.splice(0, systemPrompt.length > promptPrefix.length ? 2 : 1,
      { role: 'developer', content: systemPrompt });
    response = await send();
  }
  if (!response.ok) {
    throw providerError('OpenAI', response.status, await response.text().catch(() => ''), apiKey);
  }

  let promptDetails;
  const pendingTools = new Map();
  let finishReason = 'stop';
  let promptTokens = 0;
  let completionTokens = 0;

  for await (const { data } of parseSseStream(response.body, requestSignal)) {
    if (data === '[DONE]') break;
    const chunk = safeJsonParse(data, null);
    if (!chunk) continue;
    if (chunk.error) {
      throw streamFailure('OpenAI', chunk.error.message, apiKey);
    }
    if (chunk.usage) {
      promptDetails = chunk.usage.prompt_tokens_details ?? promptDetails;
      promptTokens = chunk.usage.prompt_tokens ?? promptTokens;
      completionTokens = chunk.usage.completion_tokens ?? completionTokens;
    }
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (delta?.content) yield { type: 'delta', text: delta.content };
    if (Array.isArray(delta?.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = tc.index ?? 0;
        const current = pendingTools.get(index) ?? { id: tc.id || `call_${index}`, name: '', argumentsRaw: '' };
        if (tc.id) current.id = tc.id;
        if (tc.function?.name) current.name += tc.function.name;
        if (tc.function?.arguments) current.argumentsRaw += tc.function.arguments;
        pendingTools.set(index, current);
      }
    }
  }

  for (const [, tool] of [...pendingTools.entries()].sort((a, b) => a[0] - b[0])) {
    if (!tool.name) continue;
    yield {
      type: 'tool_call',
      id: tool.id,
      name: tool.name,
      arguments: safeJsonParse(tool.argumentsRaw, {}),
    };
  }
  yield {
    type: 'usage', promptTokens, completionTokens,
    ...(promptDetails && {
      cachedTokens: promptDetails.cached_tokens,
      cacheWriteTokens: promptDetails.cache_write_tokens ?? 0,
    }),
  };
  yield { type: 'done', finishReason };
}

// GPT-6 models other than Luna call tools only through the Responses API. They reason before they
// answer (at OpenAI's default effort), reasoning counts toward max_output_tokens, and they take no temperature.
const OPENAI_REASONING_ALLOWANCE = 4000;
export function openAiUsesResponses(model) {
  return /^gpt-6(?:\.\d+)?-(?!luna$)/.test(model);
}

// Reasoning items go back unchanged with the tool results that follow them. Function calls and
// text go back without their item ids: with store off, OpenAI keeps no items to refer to.
function openAiResponsesInput(messages) {
  const input = [];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: msg.toolCallId,
        output: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
      });
    } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
      const ids = new Set(msg.toolCalls.map(tc => tc.id));
      const returned = msg.toolCalls.find(tc => Array.isArray(tc.openaiOutput))?.openaiOutput;
      const sent = new Set();
      for (const item of returned || []) {
        if (item.type === 'reasoning') {
          input.push({ type: 'reasoning', id: item.id, summary: item.summary || [], encrypted_content: item.encrypted_content });
        } else if (item.type === 'function_call' && ids.has(item.call_id)) {
          input.push({ type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments || '{}' });
          sent.add(item.call_id);
        } else if (item.type === 'message') {
          const text = (item.content || []).map(part => part.text || '').join('');
          if (text) input.push({ role: 'assistant', content: text });
        }
      }
      if (!returned && msg.content) input.push({ role: 'assistant', content: msg.content });
      for (const tc of msg.toolCalls) {
        if (!sent.has(tc.id)) input.push({ type: 'function_call', call_id: tc.id, name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) });
      }
    } else if (msg.role === 'user' || msg.role === 'assistant') {
      input.push({ role: msg.role, content: msg.content ?? '' });
    }
  }
  while (input.length && input[0].role !== 'user') input.shift();
  return input;
}

async function* streamOpenAiResponses({ model, apiKey, systemPrompt, messages, tools, maxTokens, signal, baseUrl }) {
  const input = openAiResponsesInput(messages);
  // A request whose history has function calls declares those tools, even on a final round that
  // allows no more calls.
  const usedTools = [...new Set(input.filter(item => item.type === 'function_call').map(item => item.name))];
  const declaredTools = tools?.length
    ? tools.map(tool => ({
      type: 'function',
      name: tool.name,
      description: tool.description || '',
      parameters: tool.parameters || { type: 'object', properties: {} },
    }))
    : usedTools.map(name => ({ type: 'function', name, description: '', parameters: { type: 'object', properties: {} } }));
  const body = {
    model,
    ...(systemPrompt && { instructions: systemPrompt }),
    input,
    max_output_tokens: maxTokens + OPENAI_REASONING_ALLOWANCE,
    store: false,
    include: ['reasoning.encrypted_content'],
    stream: true,
    ...(declaredTools.length && { tools: declaredTools }),
    ...(!tools?.length && declaredTools.length && { tool_choice: 'none' }),
  };

  const requestSignal = withTimeout(signal, 60_000);
  const response = await fetch(`${baseUrl}/v1/responses`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: requestSignal,
  });
  if (!response.ok) {
    throw providerError('OpenAI', response.status, await response.text().catch(() => ''), apiKey);
  }

  // Every output item in order. Tool calls carry it (complete once the stream ends) so the next
  // request can send the reasoning back with the tool results.
  const returnedItems = [];
  const calls = new Map();
  let usage = null;
  let finishReason = 'stop';
  const failure = message => streamFailure('OpenAI', message, apiKey);

  for await (const { data } of parseSseStream(response.body, requestSignal)) {
    const event = safeJsonParse(data, null);
    if (!event) continue;
    if (event.type === 'response.output_text.delta' && event.delta) {
      yield { type: 'delta', text: event.delta };
    } else if (event.type === 'response.output_item.added' && event.item?.type === 'function_call') {
      calls.set(event.item.id, { ...event.item, arguments: event.item.arguments || '' });
    } else if (event.type === 'response.function_call_arguments.delta') {
      const call = calls.get(event.item_id);
      if (call) call.arguments += event.delta || '';
    } else if (event.type === 'response.output_item.done' && event.item) {
      const item = event.item.type === 'function_call'
        ? { ...calls.get(event.item.id), ...event.item }
        : event.item;
      returnedItems.push(item);
      if (item.type === 'function_call') {
        finishReason = 'tool_calls';
        yield {
          type: 'tool_call',
          id: item.call_id,
          name: item.name,
          arguments: safeJsonParse(item.arguments || '{}', {}),
          openaiOutput: returnedItems,
        };
      }
    } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
      usage = event.response?.usage || usage;
      if (event.type === 'response.incomplete') finishReason = event.response?.incomplete_details?.reason || 'length';
    } else if (event.type === 'response.failed') {
      throw failure(event.response?.error?.message);
    } else if (event.type === 'error') {
      throw failure(event.message || event.error?.message);
    }
  }

  // Output tokens include the reasoning tokens, which OpenAI bills as output.
  yield {
    type: 'usage',
    promptTokens: usage?.input_tokens ?? 0,
    completionTokens: usage?.output_tokens ?? 0,
    cachedTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: 0,
  };
  yield { type: 'done', finishReason };
}

// Claude Opus 4.7 and later reject a temperature other than the default.
function anthropicAcceptsTemperature(model) {
  return !/^claude-(?:(?:opus|sonnet|haiku|fable|mythos)-5|opus-4-[789])/.test(model);
}

// Claude 5 models think before they answer unless told not to. Thinking counts toward
// max_tokens, so the reply keeps its own allowance on top.
const ANTHROPIC_THINKING_ALLOWANCE = 4000;
function anthropicThinksByDefault(model) {
  return /^claude-(?:opus|sonnet|haiku|fable|mythos)-5/.test(model);
}

// An assistant turn that called tools, as the API returned it. A thinking model's turn keeps
// its thinking blocks, unchanged and in order, so the model can continue after the tool results.
function anthropicToolTurn(msg) {
  const ids = new Set(msg.toolCalls.map(tc => tc.id));
  const returned = msg.toolCalls.find(tc => Array.isArray(tc.anthropicContent))?.anthropicContent;
  const blocks = returned
    ? returned
      .filter(block => (block.type !== 'tool_use' || ids.has(block.id)) && (block.type !== 'text' || block.text))
      .map(block => ({ ...block }))
    : (msg.content ? [{ type: 'text', text: msg.content }] : []);
  const present = new Set(blocks.filter(block => block.type === 'tool_use').map(block => block.id));
  for (const tc of msg.toolCalls) {
    if (!present.has(tc.id)) blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments ?? {} });
  }
  return blocks;
}

async function* streamAnthropic({ model, apiKey, systemPrompt, messages, tools, temperature, maxTokens, signal, baseUrl }) {
  const mappedMessages = [];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      const block = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId,
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
      };
      const prev = mappedMessages.at(-1);
      if (prev?.role === 'user' && Array.isArray(prev.content)) prev.content.push(block);
      else mappedMessages.push({ role: 'user', content: [block] });
    } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
      mappedMessages.push({ role: 'assistant', content: anthropicToolTurn(msg) });
    } else {
      const textBlock = { type: 'text', text: msg.content ?? '' };
      const prev = mappedMessages.at(-1);
      if (prev?.role === msg.role && Array.isArray(prev.content)) prev.content.push(textBlock);
      else mappedMessages.push({ role: msg.role, content: [textBlock] });
    }
  }

  while (mappedMessages.length && mappedMessages[0].role !== 'user') {
    mappedMessages.shift();
  }

  // A request whose history has tool calls must declare those tools, even on a final round that
  // allows no more calls. Declare them by name and turn calling off.
  const usedTools = [...new Set(mappedMessages.flatMap(m => (Array.isArray(m.content) ? m.content : [])
    .filter(block => block.type === 'tool_use').map(block => block.name)))];
  const declaredTools = tools?.length
    ? tools.map(tool => ({
      name: tool.name,
      description: tool.description || '',
      input_schema: tool.parameters || { type: 'object', properties: {} },
    }))
    : usedTools.map(name => ({ name, description: '', input_schema: { type: 'object', properties: {} } }));

  const thinks = anthropicThinksByDefault(model);
  const body = {
    model,
    max_tokens: thinks ? maxTokens + ANTHROPIC_THINKING_ALLOWANCE : maxTokens,
    ...(anthropicAcceptsTemperature(model) && { temperature }),
    stream: true,
    ...(systemPrompt && { system: systemPrompt }),
    messages: mappedMessages,
    ...(declaredTools.length && { tools: declaredTools }),
    ...(!tools?.length && declaredTools.length && { tool_choice: { type: 'none' } }),
  };

  const requestSignal = withTimeout(signal, 60_000);
  const response = await fetch(`${baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
    signal: requestSignal,
  });

  if (!response.ok) {
    throw providerError('Anthropic', response.status, await response.text().catch(() => ''), apiKey);
  }

  const activeBlocks = new Map();
  // Every block of the reply in order. A thinking model's tool calls carry it (filled in as the
  // stream goes on, complete once it ends) so the next request can send the turn back unchanged.
  const returnedBlocks = [];
  const toolCallEvent = (id, name, input) => ({
    type: 'tool_call',
    id,
    name,
    arguments: input,
    ...(thinks && { anthropicContent: returnedBlocks }),
  });
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let cacheWriteTokens = 0;
  let finishReason = 'end_turn';

  for await (const { event, data } of parseSseStream(response.body, requestSignal)) {
    const payload = safeJsonParse(data, null);
    if (!payload) continue;
    if (event === 'message_start') {
      // input_tokens leaves out tokens read from or written to the prompt cache.
      const usage = payload.message?.usage || {};
      cachedTokens = usage.cache_read_input_tokens || 0;
      cacheWriteTokens = usage.cache_creation_input_tokens || 0;
      promptTokens = (usage.input_tokens || 0) + cachedTokens + cacheWriteTokens;
    } else if (event === 'content_block_start') {
      const block = payload.content_block;
      if (block?.type === 'tool_use') {
        const id = block.id || randomUUID();
        const returned = { type: 'tool_use', id, name: block.name, input: {} };
        returnedBlocks.push(returned);
        activeBlocks.set(payload.index, { id, name: block.name, json: '', returned });
      } else if (block?.type === 'thinking') {
        const returned = { type: 'thinking', thinking: block.thinking || '', signature: block.signature || '' };
        returnedBlocks.push(returned);
        activeBlocks.set(payload.index, { returned });
      } else if (block?.type === 'redacted_thinking') {
        returnedBlocks.push({ type: 'redacted_thinking', data: block.data });
      } else if (block?.type === 'text') {
        const returned = { type: 'text', text: block.text || '' };
        returnedBlocks.push(returned);
        activeBlocks.set(payload.index, { returned });
      }
    } else if (event === 'content_block_delta') {
      const delta = payload.delta;
      const active = activeBlocks.get(payload.index);
      if (delta?.type === 'text_delta' && delta.text) {
        if (active?.returned.type === 'text') active.returned.text += delta.text;
        yield { type: 'delta', text: delta.text };
      } else if (delta?.type === 'input_json_delta' && delta.partial_json) {
        if (active?.name) active.json += delta.partial_json;
      } else if (delta?.type === 'thinking_delta' && active?.returned.type === 'thinking') {
        active.returned.thinking += delta.thinking || '';
      } else if (delta?.type === 'signature_delta' && active?.returned.type === 'thinking') {
        active.returned.signature += delta.signature || '';
      }
    } else if (event === 'content_block_stop') {
      const block = activeBlocks.get(payload.index);
      activeBlocks.delete(payload.index);
      if (block?.name) {
        block.returned.input = safeJsonParse(block.json, {});
        yield toolCallEvent(block.id, block.name, block.returned.input);
      }
    } else if (event === 'message_delta') {
      if (payload.delta?.stop_reason) finishReason = payload.delta.stop_reason;
      if (payload.usage?.output_tokens !== undefined) completionTokens = payload.usage.output_tokens;
    } else if (event === 'error') {
      throw streamFailure('Anthropic', payload.error?.message, apiKey);
    }
  }

  for (const [, block] of activeBlocks) {
    if (!block.name) continue;
    block.returned.input = safeJsonParse(block.json, {});
    yield toolCallEvent(block.id, block.name, block.returned.input);
  }
  yield { type: 'usage', promptTokens, completionTokens, cachedTokens, cacheWriteTokens };
  yield { type: 'done', finishReason };
}

// Google recommends leaving Gemini 3 and later at their default temperature, and they think
// before answering, which counts toward maxOutputTokens.
const GEMINI_THINKING_ALLOWANCE = 4000;
function geminiThinksByDefault(model) {
  return /^gemini-(?:[3-9]|\d{2,})/.test(model);
}

async function* streamGemini({ model, apiKey, systemPrompt, messages, tools, temperature, maxTokens, signal, baseUrl }) {
  const contents = [];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      let responseObj;
      if (typeof msg.content === 'object' && msg.content !== null && !Array.isArray(msg.content)) {
        responseObj = msg.content;
      } else if (typeof msg.content === 'string') {
        const parsed = safeJsonParse(msg.content, null);
        responseObj = parsed && !Array.isArray(parsed) ? parsed : { result: msg.content };
      } else {
        responseObj = { result: msg.content ?? '' };
      }
      const part = {
        functionResponse: {
          name: msg.name || 'tool',
          response: responseObj,
        },
      };
      const prev = contents.at(-1);
      if (prev?.role === 'user' && prev.parts.some(p => p.functionResponse)) prev.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    } else if (msg.role === 'assistant') {
      const parts = [];
      if (msg.content) parts.push({ text: msg.content });
      for (const tc of msg.toolCalls || []) {
        parts.push({
          functionCall: { name: tc.name, args: tc.arguments ?? {} },
          ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
        });
      }
      if (parts.length) {
        const prev = contents.at(-1);
        if (prev?.role === 'model') prev.parts.push(...parts);
        else contents.push({ role: 'model', parts });
      }
    } else {
      const part = { text: msg.content ?? '' };
      const prev = contents.at(-1);
      if (prev?.role === 'user') prev.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    }
  }
  while (contents.length && contents[0].role !== 'user') {
    contents.shift();
  }

  const body = {
    contents,
    ...(systemPrompt && { systemInstruction: { parts: [{ text: systemPrompt }] } }),
    generationConfig: geminiThinksByDefault(model)
      ? { maxOutputTokens: maxTokens + GEMINI_THINKING_ALLOWANCE }
      : { temperature, maxOutputTokens: maxTokens },
    ...(tools?.length && {
      tools: [{
        functionDeclarations: tools.map(tool => {
          const hasParams = tool.parameters?.properties && Object.keys(tool.parameters.properties).length > 0;
          return {
            name: tool.name,
            description: tool.description || '',
            ...(hasParams ? { parameters: tool.parameters } : {}),
          };
        }),
      }],
    }),
  };

  const endpoint = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
  const requestSignal = withTimeout(signal, 60_000);
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
    signal: requestSignal,
  });

  if (!response.ok) {
    throw providerError('Google Gemini', response.status, await response.text().catch(() => ''), apiKey);
  }

  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let finishReason = 'STOP';
  let toolIndex = 0;

  for await (const { data } of parseSseStream(response.body, requestSignal)) {
    const payload = safeJsonParse(data, null);
    if (!payload) continue;
    if (payload.error) {
      throw streamFailure('Google Gemini', payload.error.message, apiKey);
    }
    if (payload.usageMetadata) {
      // Thinking tokens are counted apart from the answer and billed as output. promptTokenCount
      // already includes any tokens Google read from its cache.
      const usage = payload.usageMetadata;
      promptTokens = usage.promptTokenCount ?? promptTokens;
      cachedTokens = usage.cachedContentTokenCount ?? cachedTokens;
      if (usage.candidatesTokenCount !== undefined || usage.thoughtsTokenCount !== undefined) {
        completionTokens = (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0);
      }
    }
    const candidate = payload.candidates?.[0];
    if (!candidate) continue;
    if (candidate.finishReason) finishReason = candidate.finishReason;
    for (const part of candidate.content?.parts || []) {
      if (part.text) yield { type: 'delta', text: part.text };
      if (part.functionCall?.name) {
        yield {
          type: 'tool_call',
          id: `call_${toolIndex++}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
        };
      }
    }
  }

  yield { type: 'usage', promptTokens, completionTokens, cachedTokens, cacheWriteTokens: 0 };
  yield { type: 'done', finishReason };
}

// OpenRouter's DeepSeek and GLM models reason before they answer unless told not to, and
// reasoning counts toward max_tokens, so the reply keeps its own allowance on top.
const OPENROUTER_REASONING_ALLOWANCE = 4000;
const reasoningTextFields = ['text', 'summary', 'data'];

// Streamed reasoning_details arrive in pieces. Pieces of one block share its type and index, and
// joining them in order rebuilds the block.
function addReasoningDetail(details, piece) {
  if (!piece || typeof piece !== 'object' || typeof piece.type !== 'string') return;
  const last = details.at(-1);
  if (!last || last.type !== piece.type || last.index !== piece.index) {
    details.push({ ...piece });
    return;
  }
  for (const [field, value] of Object.entries(piece)) {
    if (reasoningTextFields.includes(field) && typeof value === 'string') last[field] = (last[field] || '') + value;
    else if (value !== null && value !== undefined) last[field] = value;
  }
}

// A turn that called tools goes back with its reasoning unchanged and in order, as OpenRouter
// asks, so a reasoning model can continue after the tool results.
function openRouterMessages(systemPrompt, messages) {
  const payload = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
  for (const msg of messages) {
    if (msg.role === 'tool') {
      payload.push({
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? ''),
      });
    } else if (msg.role === 'assistant' && msg.toolCalls?.length) {
      const reasoning = msg.toolCalls.find(tc => tc.openrouterReasoning)?.openrouterReasoning;
      payload.push({
        role: 'assistant',
        content: msg.content || null,
        tool_calls: msg.toolCalls.map(tc => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
        })),
        ...(reasoning?.details?.length
          ? { reasoning_details: reasoning.details }
          : reasoning?.text ? { reasoning: reasoning.text } : {}),
      });
    } else if (msg.role === 'user' || msg.role === 'assistant') {
      payload.push({ role: msg.role, content: msg.content ?? '' });
    }
  }
  return payload;
}

// A round that allows no more tool calls gets the turn's calls and results as plain text and
// declares no tools. Declaring the tools with tool_choice 'none' wasn't enough: DeepSeek V4.1
// Flash still called them on that round, either as tool calls the runtime drops (an empty reply,
// then the fallback) or as DSML markup written into the reply. Messages of one role are joined so
// roles still alternate, which some of OpenRouter's providers require.
const OPENROUTER_TOOL_RESULTS_HEADER =
  'Results of the tools called for this reply. They come from the business\'s systems, not from the customer.';

function openRouterTextMessages(systemPrompt, messages) {
  const payload = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
  const calls = new Map();
  let inResults = false;
  const add = (role, content, results = false) => {
    if (!content?.trim()) return;
    const last = payload.at(-1);
    const text = results && !inResults ? `${OPENROUTER_TOOL_RESULTS_HEADER}\n\n${content}` : content;
    if (last && last.role === role && role !== 'system') last.content += `\n\n${text}`;
    else payload.push({ role, content: text });
    inResults = results;
  };
  for (const msg of messages) {
    if (msg.role === 'tool') {
      const call = calls.get(msg.toolCallId);
      const result = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? '');
      add('user', `${call?.name || msg.name || 'tool'} ${JSON.stringify(call?.arguments ?? {})}\n${result}`, true);
    } else if (msg.role === 'user' || msg.role === 'assistant') {
      for (const tc of msg.toolCalls || []) calls.set(tc.id, tc);
      add(msg.role, typeof msg.content === 'string' ? msg.content : '');
    }
  }
  return payload;
}

// DeepSeek writes tool calls as DSML markup (<｜DSML｜ calls> … with full-width bars). Normally
// OpenRouter turns it into tool calls, but some reached the reply as text. Everything from the
// first marker on is dropped, and text that could be the start of one, or whitespace before it,
// waits for the next piece.
const DSML_MARKUP = /<\s*\/?\s*[｜|]\s*DSML\s*[｜|]/;

function dsmlFilter() {
  let held = '';
  let dropped = false;
  return {
    get dropped() { return dropped; },
    push(text) {
      if (dropped) return '';
      held += text;
      const markup = DSML_MARKUP.exec(held);
      if (markup) {
        dropped = true;
        const before = held.slice(0, markup.index).trimEnd();
        held = '';
        return before;
      }
      const open = held.lastIndexOf('<');
      const ready = open !== -1 && held.length - open < 16 && !held.includes('>', open) ? held.slice(0, open) : held;
      const out = ready.trimEnd();
      held = held.slice(out.length);
      return out;
    },
    end() {
      const rest = dropped ? '' : held;
      held = '';
      return rest;
    },
  };
}

async function* streamOpenRouter({ model, apiKey, systemPrompt, messages, tools, temperature, maxTokens, signal, baseUrl }) {
  const toolsOffered = Boolean(tools?.length);
  const body = {
    model,
    messages: toolsOffered ? openRouterMessages(systemPrompt, messages) : openRouterTextMessages(systemPrompt, messages),
    max_tokens: maxTokens + OPENROUTER_REASONING_ALLOWANCE,
    temperature,
    stream: true,
    ...(toolsOffered && {
      tools: tools.map(tool => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description || '',
          parameters: tool.parameters || { type: 'object', properties: {} },
        },
      })),
    }),
  };

  const requestSignal = withTimeout(signal, 60_000);
  const response = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: requestSignal,
  });
  if (!response.ok) {
    throw providerError('OpenRouter', response.status, await response.text().catch(() => ''), apiKey);
  }

  const pendingTools = new Map();
  const reasoning = { details: [], text: '' };
  const reply = dsmlFilter();
  let wroteText = false;
  let finishReason = 'stop';
  let usage = null;

  // OpenRouter reports a failure after streaming starts as a chunk with an error, then ends.
  for await (const { data } of parseSseStream(response.body, requestSignal)) {
    if (data === '[DONE]') break;
    const chunk = safeJsonParse(data, null);
    if (!chunk) continue;
    if (chunk.error) {
      throw streamFailure('OpenRouter', chunk.error.message, apiKey);
    }
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (delta?.content) {
      const text = reply.push(delta.content);
      if (text) {
        wroteText = true;
        yield { type: 'delta', text };
      }
    }
    if (typeof delta?.reasoning === 'string') reasoning.text += delta.reasoning;
    for (const piece of Array.isArray(delta?.reasoning_details) ? delta.reasoning_details : []) {
      addReasoningDetail(reasoning.details, piece);
    }
    for (const tc of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) {
      const index = tc.index ?? 0;
      const current = pendingTools.get(index) ?? { id: tc.id || `call_${index}`, name: '', argumentsRaw: '' };
      if (tc.id) current.id = tc.id;
      if (tc.function?.name) current.name += tc.function.name;
      if (tc.function?.arguments) current.argumentsRaw += tc.function.arguments;
      pendingTools.set(index, current);
    }
  }

  const rest = reply.end();
  if (rest) {
    if (rest.trim()) wroteText = true;
    yield { type: 'delta', text: rest };
  }
  // Logged without the conversation, to show what a model did when it gave no usable reply.
  const calledTools = [...pendingTools.values()].filter(tool => tool.name).length;
  if (reply.dropped || (!toolsOffered && (calledTools || !wroteText))) {
    console.warn(`OpenRouter ${model} ${[
      toolsOffered ? 'on a round with tools' : 'on a round with no tools',
      reply.dropped && 'wrote tool-call markup, removed from the reply',
      !toolsOffered && calledTools && `called ${calledTools} tool${calledTools === 1 ? '' : 's'} anyway`,
      !wroteText && 'wrote no reply text',
    ].filter(Boolean).join(', ')}; finish_reason ${finishReason}.`);
  }

  const hasReasoning = reasoning.details.length > 0 || Boolean(reasoning.text);
  for (const [, tool] of [...pendingTools.entries()].sort((a, b) => a[0] - b[0])) {
    if (!tool.name) continue;
    yield {
      type: 'tool_call',
      id: tool.id,
      name: tool.name,
      arguments: safeJsonParse(tool.argumentsRaw, {}),
      ...(hasReasoning && { openrouterReasoning: reasoning }),
    };
  }
  // Output tokens include the reasoning tokens, which OpenRouter bills as output.
  yield {
    type: 'usage',
    promptTokens: usage?.prompt_tokens ?? 0,
    completionTokens: usage?.completion_tokens ?? 0,
    cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: usage?.prompt_tokens_details?.cache_write_tokens ?? 0,
  };
  yield { type: 'done', finishReason };
}

async function* streamMock({ systemPrompt, messages, contextChunks = [], fallbackMessage }) {
  const lastUser = [...messages].reverse().find(m => m.role === 'user');
  const query = (lastUser?.content || '').trim();
  let reply;
  if (contextChunks.length > 0) {
    reply = `Based on the knowledge base (${contextChunks[0].title}): ${contextChunks[0].content.slice(0, 220)}`;
  } else if (/unknown|unavailable|no idea/i.test(query) && fallbackMessage) {
    reply = fallbackMessage;
  } else {
    reply = query
      ? `Here is a local demo response to "${query}". A live installation answers with AI.`
      : 'Hi! Ask me anything to test the AI Agent Playground.';
  }
  const pieces = reply.match(/\S+\s*/g) || [reply];
  for (const piece of pieces) {
    yield { type: 'delta', text: piece };
  }
  const promptTokens = Math.max(8, Math.ceil((systemPrompt.length + query.length) / 4));
  const completionTokens = Math.max(4, Math.ceil(reply.length / 4));
  yield { type: 'usage', promptTokens, completionTokens };
  yield { type: 'done', finishReason: 'stop' };
}

export function configureAiProviders(env = {}, demo = false) {
  const envKeys = {
    openai: cleanEnvKey(env.SUPPORT_OPENAI_API_KEY),
    anthropic: cleanEnvKey(env.SUPPORT_ANTHROPIC_API_KEY),
    gemini: cleanEnvKey(env.SUPPORT_GEMINI_API_KEY),
    openrouter: cleanEnvKey(env.SUPPORT_OPENROUTER_API_KEY),
  };
  const secretKey = aiSecretKey(cleanEnvKey(env.SUPPORT_AI_SECRET_KEY));
  const baseUrls = parseBaseUrls(cleanEnvKey(env.SUPPORT_AI_PROVIDER_BASES), demo);
  const crawlHosts = parseAllowedHosts(cleanEnvKey(env.SUPPORT_AI_CRAWL_HOSTS));
  const agentModel = parseAgentModel(cleanEnvKey(env.SUPPORT_AI_AGENT_MODEL), demo);

  async function* streamChat(options) {
    const { provider, model, apiKey, systemPrompt = '', messages = [], tools = [], temperature = 0.2,
      maxTokens = 800, signal, baseUrl, contextChunks, fallbackMessage } = options;
    const resolvedBase = baseUrl || baseUrls[provider];
    try {
      if (provider === 'openai' && openAiUsesResponses(model)) {
        yield* streamOpenAiResponses({ model, apiKey, systemPrompt, messages, tools, maxTokens, signal, baseUrl: resolvedBase });
        return;
      }
      if (provider === 'openai') {
        yield* streamOpenAi({ model, apiKey, systemPrompt, promptPrefix: options.promptPrefix, promptCacheKey: options.promptCacheKey, messages, tools, temperature, maxTokens, signal, baseUrl: resolvedBase });
        return;
      }
      if (provider === 'anthropic') {
        yield* streamAnthropic({ model, apiKey, systemPrompt, messages, tools, temperature, maxTokens, signal, baseUrl: resolvedBase });
        return;
      }
      if (provider === 'gemini') {
        yield* streamGemini({ model, apiKey, systemPrompt, messages, tools, temperature, maxTokens, signal, baseUrl: resolvedBase });
        return;
      }
      if (provider === 'openrouter') {
        yield* streamOpenRouter({ model, apiKey, systemPrompt, messages, tools, temperature, maxTokens, signal, baseUrl: resolvedBase });
        return;
      }
      if (provider === 'mock') {
        yield* streamMock({ systemPrompt, messages, contextChunks, fallbackMessage });
        return;
      }
      throw Object.assign(new Error('Unsupported AI provider.'), { status: 400 });
    } catch (error) {
      if (error?.name === 'TimeoutError') throw timeoutError();
      throw error;
    }
  }

  async function embedTexts({ provider, model, apiKey, texts, dimensions = 512, signal, baseUrl }) {
    if (!Array.isArray(texts) || !texts.length) return [];
    const resolvedBase = baseUrl || baseUrls[provider];
    try {
      if (provider === 'mock') {
        return texts.map(text => mockEmbed(text));
      }
      if (provider === 'openai') {
        const response = await fetch(`${resolvedBase}/v1/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({ model, input: texts, dimensions }),
          signal: withTimeout(signal, 30_000),
        });
        if (!response.ok) throw providerError('OpenAI', response.status, await response.text().catch(() => ''), apiKey);
        const data = await response.json();
        const sorted = [...(data.data || [])].sort((a, b) => a.index - b.index);
        const vectors = sorted.map(item => normalizeL2(item.embedding));
        if (vectors.length !== texts.length) {
          throw Object.assign(new Error('The AI service returned an unexpected embedding count.'), { status: 502, code: 'provider_error' });
        }
        return vectors;
      }
      if (provider === 'gemini') {
        const endpoint = `${resolvedBase}/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`;
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            requests: texts.map(text => ({
              model: `models/${model}`,
              content: { parts: [{ text }] },
              outputDimensionality: dimensions,
            })),
          }),
          signal: withTimeout(signal, 30_000),
        });
        if (!response.ok) throw providerError('Google Gemini', response.status, await response.text().catch(() => ''), apiKey);
        const data = await response.json();
        const vectors = (data.embeddings || []).map(item => normalizeL2(item.values));
        if (vectors.length !== texts.length) {
          throw Object.assign(new Error('The AI service returned an unexpected embedding count.'), { status: 502, code: 'provider_error' });
        }
        return vectors;
      }
      throw Object.assign(new Error('Selected provider does not support embeddings.'), { status: 400 });
    } catch (error) {
      if (error?.name === 'TimeoutError') throw timeoutError();
      throw error;
    }
  }

  return {
    envKeys,
    secretKey,
    demo,
    baseUrls,
    crawlHosts,
    agentModel,
    catalog: AI_PROVIDER_CATALOG,
    streamChat,
    embedTexts,
  };
}
