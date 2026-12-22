import { checkBindings, openActionTurns, parseResultBindings } from './ai-action-turns.mjs';
import { createHmac, createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { isPublicIp, validateCrawlUrl } from './ai-crawler.mjs';
import { fullHelpLinks, fullHelpUrl } from './ai-help-links.mjs';
import { mapInOrder, filterInOrder } from './in-order.mjs';

const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const HEADER_NAME_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const AUTH_TYPES = new Set(['none', 'bearer', 'api_key_header', 'basic']);
const PARAM_TYPES = new Set(['string', 'number', 'integer', 'boolean']);
const RESTRICTED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'keep-alive', 'upgrade']);
const RESERVED_PATHS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ACTIONS_PER_AGENT = 30;
const MAX_WHEN_TO_USE = 4000;
const MAX_RESPONSE_BYTES = 128 * 1024;
const MAX_OUTPUT_CHARS = 4000;
const MAX_REDIRECTS = 2;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const BUILTIN_DEFAULTS = [
  {
    name: 'escalate_to_human',
    label: 'Escalate to human teammate',
    builtinKey: 'escalate_to_human',
    description: 'Hand off the conversation to a human support teammate when the customer asks for a person or the request requires manual help.',
    enabled: 1,
    inputSchema: {
      type: 'object',
      properties: {
        reason: { type: 'string', description: 'Short reason for escalating to a human' },
        summary: { type: 'string', description: 'Concise summary of the customer issue and what has been checked' },
        urgency: { type: 'string', description: 'Urgency level: low, normal, or urgent' },
        team: { type: 'string', description: 'Optional inbox team name when a procedure or issue calls for a specific team' },
      },
      required: ['reason', 'summary'],
    },
  },
  {
    name: 'lookup_contact',
    label: 'Look up active customer profile',
    builtinKey: 'lookup_contact',
    description: 'Read the active visitor contact profile, tags, company, and recent tickets.',
    enabled: 1,
    inputSchema: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'update_contact',
    label: 'Update active customer contact',
    builtinKey: 'update_contact',
    description: 'Update name, email, phone, or store name on the active visitor contact.',
    enabled: 0,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Updated full name' },
        email: { type: 'string', description: 'Updated email address' },
        phone: { type: 'string', description: 'Updated phone number' },
        store: { type: 'string', description: 'Updated store or company name' },
      },
      required: [],
    },
  },
  {
    name: 'create_ticket',
    label: 'Create customer ticket',
    builtinKey: 'create_ticket',
    description: 'Create a customer support ticket linked to the current conversation.',
    enabled: 0,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short summary title for the ticket' },
        description: { type: 'string', description: 'Detailed description of the issue' },
        typeName: { type: 'string', description: 'Optional customer ticket type name if a specific ticket form applies' },
        fieldsJson: { type: 'string', description: 'Optional JSON object string with custom field key/value pairs' },
      },
      required: ['title', 'description'],
    },
  },
  {
    name: 'search_help_center',
    label: 'Search Help Center knowledge',
    builtinKey: 'search_help_center',
    description: 'Search trained Help Center articles and knowledge sources using concise keywords. Only use if <knowledge_context> does not already answer the question; retry with broader keywords if results are empty.',
    enabled: 1,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to look up in knowledge sources' },
      },
      required: ['query'],
    },
  },
  {
    name: 'lookup_orders',
    label: 'Look up active customer orders',
    builtinKey: 'lookup_orders',
    description: 'Read recent orders, fulfillment status, items, and replacements for the active visitor contact.',
    enabled: 1,
    inputSchema: {
      type: 'object',
      properties: {
        orderNumber: { type: 'string', description: 'Optional specific order number to look up' },
      },
      required: [],
    },
  },
  {
    name: 'lookup_previous_conversations',
    label: 'Look up active customer past conversations',
    builtinKey: 'lookup_previous_conversations',
    description: 'Read summaries and recent public messages from the active visitor contact\'s prior support conversations.',
    enabled: 1,
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Number of past conversations to return (1 to 5)' },
      },
      required: [],
    },
  },
  {
    name: 'tag_conversation',
    label: 'Tag active conversation',
    builtinKey: 'tag_conversation',
    description: 'Apply an existing workspace conversation tag to categorize this support thread.',
    enabled: 1,
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Exact or matching name of an existing workspace tag' },
      },
      required: ['tag'],
    },
  },
  {
    name: 'request_order_replacement',
    label: 'Request zero-cost order replacement',
    builtinKey: 'request_order_replacement',
    description: 'Issue a zero-cost replacement for a local order ONLY after explicitly confirming items and reason with the customer.',
    enabled: 0,
    inputSchema: {
      type: 'object',
      properties: {
        orderNumber: { type: 'string', description: 'Order number (e.g. ORD-1001)' },
        reason: { type: 'string', description: 'Replacement reason: damaged, incorrect, missing, or other' },
        itemNames: { type: 'string', description: 'Optional comma-separated item names to replace; defaults to all eligible items' },
        customerConfirmed: { type: 'boolean', description: 'Must be true only after customer explicitly confirmed the replacement' },
      },
      required: ['orderNumber', 'reason', 'customerConfirmed'],
    },
  },
];

function fail(status, message, code = undefined) {
  throw Object.assign(new Error(message), { status, ...(code && { code }) });
}

function wsId(workspace) {
  const id = workspace && typeof workspace === 'object' ? workspace.id : workspace;
  if (!Number.isSafeInteger(id) || id < 1) fail(404, 'Workspace not found.');
  return id;
}

function redactSecret(text, secrets) {
  let out = String(text || '');
  const list = Array.isArray(secrets) ? secrets : [secrets];
  for (const item of list) {
    if (item && typeof item === 'string' && item.length >= 2) {
      out = out.split(item).join('[REDACTED]');
    }
  }
  return out;
}

function secretHint(secret) {
  const trimmed = String(secret || '').trim();
  if (!trimmed) return null;
  if (trimmed.length >= 10) return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
  return `••••${trimmed.slice(-2)}`;
}

function actionAad(workspaceId, actionId) {
  return Buffer.from(`bettercom-ai-action-secret-v1:${workspaceId}:${actionId}`, 'utf8');
}

function encryptSecret(secretKey, workspaceId, actionId, plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', secretKey, iv);
  cipher.setAAD(actionAad(workspaceId, actionId));
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${encrypted.toString('base64url')}.${tag.toString('base64url')}`;
}

function decryptSecret(secretKey, workspaceId, actionId, wrapped) {
  if (!wrapped) return null;
  if (!secretKey) return null;
  const parts = String(wrapped).split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  const [, ivB64, dataB64, tagB64] = parts;
  try {
    const decipher = createDecipheriv('aes-256-gcm', secretKey, Buffer.from(ivB64, 'base64url'));
    decipher.setAAD(actionAad(workspaceId, actionId));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    fail(503, 'Stored action secret could not be decrypted with the current SUPPORT_AI_SECRET_KEY.');
  }
}

function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function validateUrlTemplate(rawUrl, { demo = false } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim() || rawUrl.length > 1000) {
    fail(400, 'Enter a valid HTTP action URL template.');
  }
  const trimmed = rawUrl.trim();
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    fail(400, 'Action URL template contains invalid control characters.');
  }
  const validHttps = /^https:\/\/[^/\\\s?#]/.test(trimmed);
  const validDemoLoopback = demo && /^http:\/\/127\.0\.0\.1:\d+(?:[/?#]|$)/.test(trimmed);
  if (!validHttps && !validDemoLoopback) {
    fail(400, demo ? 'Action URL must start with https:// or http://127.0.0.1:<port>/ in demo mode.' : 'Action URL must start with https:// followed by a hostname.');
  }
  const urlA = validateCrawlUrl(trimmed.replace(/\{\{[a-zA-Z0-9_-]+\}\}/g, 'sentinel-a'), { demo });
  const urlB = validateCrawlUrl(trimmed.replace(/\{\{[a-zA-Z0-9_-]+\}\}/g, 'sentinel-b'), { demo });
  if (urlA.origin !== urlB.origin || urlA.hostname.includes('sentinel-') || urlB.hostname.includes('sentinel-')) {
    fail(400, 'Action URL hostname cannot contain template parameters.');
  }
  return trimmed;
}

function validateHeadersObject(rawHeaders) {
  const parsed = typeof rawHeaders === 'string' ? safeJsonParse(rawHeaders, null) : rawHeaders;
  if (parsed == null) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, 'Headers must be a JSON object.');
  const clean = Object.create(null);
  const entries = Object.entries(parsed);
  if (entries.length > 20) fail(400, 'Provide at most 20 custom headers.');
  for (const [k, v] of entries) {
    if (RESERVED_PATHS.has(k) || !HEADER_NAME_PATTERN.test(k)) fail(400, `Invalid header name "${k}".`);
    if (RESTRICTED_HEADERS.has(k.toLowerCase())) fail(400, `Header "${k}" cannot be set manually.`);
    if (typeof v !== 'string' || v.length > 1000 || /[\r\n\0]/.test(v)) fail(400, `Invalid value for header "${k}".`);
    clean[k] = v;
  }
  return clean;
}

function validateQueryObject(rawQuery) {
  const parsed = typeof rawQuery === 'string' ? safeJsonParse(rawQuery, null) : rawQuery;
  if (parsed == null) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) fail(400, 'Query parameters must be a JSON object.');
  const clean = Object.create(null);
  const entries = Object.entries(parsed);
  if (entries.length > 20) fail(400, 'Provide at most 20 query parameters.');
  for (const [k, v] of entries) {
    if (RESERVED_PATHS.has(k) || !k || k.length > 80) fail(400, 'Invalid query parameter key.');
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      fail(400, `Query parameter "${k}" must be a string, number, or boolean.`);
    }
    clean[k] = String(v);
  }
  return clean;
}

function validateBodyTemplate(rawBody) {
  if (rawBody === undefined || rawBody === null || rawBody === '') return {};
  const parsed = typeof rawBody === 'string' ? safeJsonParse(rawBody, undefined) : rawBody;
  if (parsed === undefined || typeof parsed !== 'object') {
    fail(400, 'Body template must be valid JSON.');
  }
  const serialized = JSON.stringify(parsed);
  if (serialized.length > 16_000) fail(400, 'Body template must be at most 16,000 characters.');
  return parsed;
}

function validateInputSchema(rawSchema) {
  if (rawSchema === undefined || rawSchema === null || rawSchema === '') {
    return { type: 'object', properties: {}, required: [] };
  }
  const parsed = typeof rawSchema === 'string' ? safeJsonParse(rawSchema, null) : rawSchema;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(400, 'Input schema must be a JSON Schema object.');
  }
  const propsRaw = parsed.properties && typeof parsed.properties === 'object' && !Array.isArray(parsed.properties)
    ? parsed.properties : {};
  const entries = Object.entries(propsRaw);
  if (entries.length > 15) fail(400, 'Input schema can define at most 15 parameters.');
  const properties = {};
  for (const [key, def] of entries) {
    if (RESERVED_PATHS.has(key) || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(key)) {
      fail(400, `Invalid parameter name "${key}".`);
    }
    if (!def || typeof def !== 'object' || Array.isArray(def)) fail(400, `Parameter "${key}" must be an object.`);
    const type = PARAM_TYPES.has(def.type) ? def.type : 'string';
    const description = typeof def.description === 'string' ? def.description.trim().slice(0, 300) : '';
    if (def.enum !== undefined && (type !== 'string' || !Array.isArray(def.enum) || !def.enum.length || def.enum.length > 60 ||
        def.enum.some(v => typeof v !== 'string' || !v.trim() || v.length > 150))) fail(400, 'Use a list of choices for text parameters.');
    properties[key] = { type, ...(description && { description }), ...(def.enum && { enum: [...new Set(def.enum)] }) };
  }
  const required = Array.isArray(parsed.required)
    ? parsed.required.filter(k => typeof k === 'string' && Object.hasOwn(properties, k))
    : [];
  return { type: 'object', properties, required };
}

function validateToolArguments(schema, rawArgs) {
  const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
  if (JSON.stringify(args).length > 32_000) fail(400, 'Action arguments are too large.');
  const properties = schema?.properties || {};
  const required = Array.isArray(schema?.required) ? schema.required : [];
  for (const reqKey of required) {
    if (!Object.hasOwn(args, reqKey) || args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
      fail(400, `Missing required parameter "${reqKey}".`);
    }
  }
  const clean = Object.create(null);
  for (const [key, def] of Object.entries(properties)) {
    if (!Object.hasOwn(args, key) || args[key] === undefined) continue;
    const val = args[key];
    if (def.enum && !def.enum.includes(val)) fail(400, 'Choose a listed value for ' + key + '.');
    if (def.type === 'string') {
      if (typeof val !== 'string') fail(400, `Parameter "${key}" must be a string.`);
      if (required.includes(key) && !val.trim()) fail(400, 'Enter a value for ' + key + '.');
      if (val.length > 2000) fail(400, `Parameter "${key}" exceeds 2,000 characters.`);
      clean[key] = val;
    } else if (def.type === 'number') {
      const n = Number(val);
      if (!Number.isFinite(n)) fail(400, `Parameter "${key}" must be a number.`);
      clean[key] = n;
    } else if (def.type === 'integer') {
      const n = Number(val);
      if (!Number.isSafeInteger(n)) fail(400, `Parameter "${key}" must be an integer.`);
      clean[key] = n;
    } else if (def.type === 'boolean') {
      if (typeof val !== 'boolean') fail(400, `Parameter "${key}" must be true or false.`);
      clean[key] = val;
    }
  }
  return clean;
}

function substituteUrlString(template, args) {
  return String(template).replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, key) => {
    const value = Object.hasOwn(args, key) ? args[key] : '';
    const str = value == null ? '' : String(value);
    if (str === '.' || str === '..') {
      fail(400, 'Invalid path parameter value.');
    }
    return encodeURIComponent(str);
  });
}

function substituteTextString(template, args) {
  return String(template).replace(/\{\{([a-zA-Z0-9_-]+)\}\}/g, (_, key) => {
    const value = Object.hasOwn(args, key) ? args[key] : '';
    return value == null ? '' : String(value);
  });
}

function substituteJsonTree(node, args) {
  if (typeof node === 'string') {
    const exact = /^\{\{([a-zA-Z0-9_-]+)\}\}$/.exec(node.trim());
    if (exact) {
      const key = exact[1];
      return Object.hasOwn(args, key) ? args[key] : undefined;
    }
    return substituteTextString(node, args);
  }
  if (Array.isArray(node)) {
    return node.map(item => substituteJsonTree(item, args)).map(v => (v === undefined ? null : v));
  }
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (RESERVED_PATHS.has(k)) continue;
      const rendered = substituteJsonTree(v, args);
      if (rendered !== undefined) out[k] = rendered;
    }
    return out;
  }
  return node;
}

export function extractResponsePath(data, rawPath) {
  const path = String(rawPath || '').trim();
  if (!path) return data;
  const segments = path.split('.').map(s => s.trim()).filter(Boolean);
  if (segments.length > 20) return null;
  let current = data;
  for (const seg of segments) {
    if (RESERVED_PATHS.has(seg) || current == null || typeof current !== 'object') return null;
    if (Array.isArray(current)) {
      const idx = /^\d+$/.test(seg) ? Number(seg) : -1;
      if (idx < 0 || idx >= current.length) return null;
      current = current[idx];
    } else if (Object.hasOwn(current, seg)) {
      current = current[seg];
    } else {
      return null;
    }
  }
  return current;
}

/**
 * @param {ReturnType<typeof import('./ai-crawler.mjs').validateCrawlUrl>} url
 */
function requestWithSsrf(url, { method, headers, body, timeoutMs, demo, signal, redirectCount = 0, sensitiveHeaders = [] }) {
  return new Promise((resolve, reject) => {
    const bareHost = url.hostname.replace(/^\[|\]$/g, '');
    const loopbackDemo = demo && url.protocol === 'http:' && bareHost === '127.0.0.1' && Boolean(url.port);
    if (!loopbackDemo && (url.hostname.startsWith('[') || isIP(bareHost) !== 0)) {
      reject(Object.assign(new Error('Use a public HTTPS action URL.'), { status: 400 }));
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(Object.assign(new Error('Action HTTP request timed out.'), { status: 504 })), timeoutMs);
    const onAbort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    const requester = url.protocol === 'https:' ? https : http;
    const options = {
      method,
      headers,
      signal: controller.signal,
      agent: false,
      autoSelectFamily: false,
    };

    if (!loopbackDemo) {
      options.lookup = (hostname, requestOptions, callback) => {
        lookup(hostname, { all: true, verbatim: true }).then(addresses => {
          if (!addresses.length || addresses.some(item => !isPublicIp(item))) {
            callback(Object.assign(new Error('Action URL resolves to a restricted or non-public IP address.'), { status: 403 }));
            return;
          }
          const selected = addresses[0];
          if (requestOptions.all) callback(null, [selected]);
          else callback(null, selected.address, selected.family);
        }, callback);
      };
    }

    const req = requester.request(url, options, async res => {
      try {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          cleanup();
          if (method !== 'GET' || redirectCount >= MAX_REDIRECTS) {
            reject(Object.assign(new Error('Action HTTP redirects are not permitted.'), { status: 400 }));
            return;
          }
          const nextUrl = new URL(res.headers.location, url);
          validateCrawlUrl(nextUrl.href, { demo });
          if (nextUrl.origin !== url.origin) {
            reject(Object.assign(new Error('Cross-origin redirects are blocked for security.'), { status: 403 }));
            return;
          }
          const stripSet = new Set(['authorization', ...sensitiveHeaders.map(h => h.toLowerCase())]);
          const nextHeaders = {};
          for (const [k, v] of Object.entries(headers)) {
            if (!stripSet.has(k.toLowerCase())) nextHeaders[k] = v;
          }
          resolve(await requestWithSsrf(nextUrl, {
            method,
            headers: nextHeaders,
            body: null,
            timeoutMs,
            demo,
            signal,
            redirectCount: redirectCount + 1,
            sensitiveHeaders,
          }));
          return;
        }

        const chunks = [];
        let total = 0;
        for await (const chunk of res) {
          total += chunk.length;
          if (total > MAX_RESPONSE_BYTES) {
            res.destroy();
            cleanup();
            reject(Object.assign(new Error('Action response exceeded 128 KB limit.'), { status: 502 }));
            return;
          }
          chunks.push(chunk);
        }
        cleanup();
        resolve({
          status: res.statusCode || 0,
          contentType: String(res.headers['content-type'] || ''),
          body: Buffer.concat(chunks).toString('utf8'),
        });
      } catch (error) {
        cleanup();
        reject(error);
      }
    });

    req.on('error', error => {
      cleanup();
      reject(error);
    });
    if (body != null) req.write(body);
    req.end();
  });
}

function serializeAction(row) {
  if (!row) return null;
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    name: row.name,
    label: row.label,
    kind: row.kind,
    builtinKey: row.builtinKey || null,
    description: row.description,
    whenToUse: row.whenToUse || '',
    enabled: Boolean(row.enabled),
    httpMethod: row.httpMethod,
    urlTemplate: row.urlTemplate,
    headers: safeJsonParse(row.headersJson, {}),
    authType: row.authType,
    authHeaderName: row.authHeaderName || '',
    hasAuthSecret: Boolean(row.wrappedAuthSecret),
    identityMode: row.identityMode,
    hasSigningSecret: Boolean(row.wrappedSigningSecret),
    requireConfirmation: Boolean(row.requireConfirmation),
    confirmationText: row.confirmationText,
    procedureId: row.procedureId,
    resultBindings: JSON.parse(row.resultBindings),
    authHint: row.authHint || null,
    queryParams: safeJsonParse(row.queryParamsJson, {}),
    bodyTemplate: safeJsonParse(row.bodyTemplateJson, {}),
    inputSchema: safeJsonParse(row.inputSchemaJson, { type: 'object', properties: {}, required: [] }),
    responsePath: row.responsePath || '',
    timeoutMs: row.timeoutMs,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * @param {import('./db.mjs').Database} db
 * @param {import('./db.mjs').Database['transaction']} transaction
 * @param {{ aiAgents: ReturnType<typeof import('./ai-agents.mjs').openAiAgents>, aiKnowledge: ReturnType<typeof import('./ai-knowledge.mjs').openAiKnowledge>, contacts: ReturnType<typeof import('./contacts.mjs').openContacts>, tickets: ReturnType<typeof import('./tickets.mjs').openTickets>, localOrders: ReturnType<typeof import('./local-orders.mjs').openLocalOrders>, dataConnectors: ReturnType<typeof import('./data-connectors.mjs').openDataConnectors>, accounts: ReturnType<typeof import('./accounts.mjs').openAccounts>, inboxTeams: ReturnType<typeof import('./inbox-teams.mjs').openInboxTeams>, conversationTags: ReturnType<typeof import('./conversation-tags.mjs').openConversationTags>, conversationRedaction: ReturnType<typeof import('./conversation-redaction.mjs').openConversationRedaction>, audit: ReturnType<typeof import('./workspace-security.mjs').openWorkspaceSecurity>['audit'] }} options2
 */
export function openAiActions(db, transaction, {
  aiAgents,
  aiKnowledge,
  contacts,
  tickets,
  localOrders = null,
  dataConnectors = null,
  accounts = null,
  inboxTeams = null,
  conversationTags = null,
  conversationRedaction = null,
  aiConfig,
  audit,
  demo = false,
}) {
  const actionCols = `id, workspace_id AS workspaceId, agent_id AS agentId, name, label, kind, builtin_key AS builtinKey,
    description, enabled, http_method AS httpMethod, url_template AS urlTemplate, headers_json AS headersJson,
    auth_type AS authType, wrapped_auth_secret AS wrappedAuthSecret, auth_header_name AS authHeaderName,
    auth_hint AS authHint, query_params_json AS queryParamsJson, body_template_json AS bodyTemplateJson,
    input_schema_json AS inputSchemaJson, response_path AS responsePath, timeout_ms AS timeoutMs,
    identity_mode AS identityMode, wrapped_signing_secret AS wrappedSigningSecret, procedure_id AS procedureId,
    require_confirmation AS requireConfirmation, confirmation_text AS confirmationText, result_bindings AS resultBindings,
    when_to_use AS whenToUse, created_at AS createdAt, updated_at AS updatedAt`;

  const listStmt = db.prepare(`SELECT ${actionCols} FROM ai_actions WHERE workspace_id = ? AND agent_id = ? ORDER BY kind ASC, id ASC`);
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM ai_actions WHERE workspace_id = ? AND agent_id = ?');
  const getByIdStmt = db.prepare(`SELECT ${actionCols} FROM ai_actions WHERE workspace_id = ? AND id = ?`);
  const getByNameStmt = db.prepare(`SELECT ${actionCols} FROM ai_actions WHERE workspace_id = ? AND agent_id = ? AND name = ?`);
  const insertBuiltinStmt = db.prepare(`INSERT OR IGNORE INTO ai_actions
    (workspace_id, agent_id, name, label, kind, builtin_key, description, enabled, input_schema_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'builtin', ?, ?, ?, ?, ?, ?)`);
  const updateBuiltinSchemaStmt = db.prepare(`UPDATE ai_actions
    SET input_schema_json = ?, updated_at = ?
    WHERE workspace_id = ? AND agent_id = ? AND kind = 'builtin' AND builtin_key = ? AND input_schema_json <> ?`);
  const insertStmt = db.prepare(`INSERT INTO ai_actions
    (workspace_id, agent_id, name, label, kind, builtin_key, description, enabled, http_method, url_template,
     headers_json, auth_type, wrapped_auth_secret, auth_header_name, auth_hint, query_params_json, body_template_json,
     input_schema_json, response_path, timeout_ms, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'http', NULL, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const setSecretStmt = db.prepare('UPDATE ai_actions SET wrapped_auth_secret = ?, auth_hint = ?, updated_at = ? WHERE workspace_id = ? AND id = ?');
  const updateStmt = db.prepare(`UPDATE ai_actions SET
    name = ?, label = ?, description = ?, enabled = ?, http_method = ?, url_template = ?,
    headers_json = ?, auth_type = ?, wrapped_auth_secret = ?, auth_header_name = ?, auth_hint = ?,
    query_params_json = ?, body_template_json = ?, input_schema_json = ?, response_path = ?, timeout_ms = ?, updated_at = ?
    WHERE workspace_id = ? AND id = ?`);
  const updateBuiltinStmt = db.prepare('UPDATE ai_actions SET enabled = ?, description = ?, updated_at = ? WHERE workspace_id = ? AND id = ?');
  const deleteStmt = db.prepare("DELETE FROM ai_actions WHERE workspace_id = ? AND id = ? AND kind = 'http'");
  const insertLogStmt = db.prepare(`INSERT INTO ai_action_logs
    (workspace_id, agent_id, action_id, run_id, conversation_id, tool_name, arguments_json, status, http_status, response_preview, error_message, latency_ms, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const listLogsStmt = db.prepare(`SELECT id, action_id AS actionId, run_id AS runId, conversation_id AS conversationId,
    tool_name AS toolName, arguments_json AS argumentsJson, status, http_status AS httpStatus,
    response_preview AS responsePreview, error_message AS errorMessage, latency_ms AS latencyMs, created_at AS createdAt
    FROM ai_action_logs WHERE workspace_id = ? AND agent_id = ? ORDER BY id DESC LIMIT 40`);
  const contactTicketsStmt = db.prepare(`SELECT t.id, t.title, t.state, t.created_at AS createdAt
    FROM tickets t
    JOIN ticket_types tt ON tt.id = t.type_id AND tt.workspace_id = t.workspace_id
    WHERE t.workspace_id = ? AND t.contact_id = ? AND t.visibility = 'shared' AND tt.category = 'customer'
    ORDER BY t.id DESC LIMIT 5`);
  const prevConversationsStmt = db.prepare(`SELECT id, subject, status, updated_at AS updatedAt
    FROM conversations
    WHERE workspace_id = ? AND contact_id = ? AND (? IS NULL OR id <> ?)
      AND (? = 0 OR (channel = 'chat' AND relay_channel IS NULL))
    ORDER BY updated_at DESC, id DESC LIMIT ?`);
  const prevConvMessagesStmt = db.prepare(`SELECT sender, body, created_at AS createdAt
    FROM messages
    WHERE conversation_id = ? AND sender IN ('customer', 'agent') AND TRIM(body) <> ''
    ORDER BY id DESC LIMIT 4`);
  const workspaceOwnerStmt = db.prepare(`SELECT user_id AS id FROM active_memberships
    WHERE workspace_id = ? AND role = 'owner' ORDER BY user_id LIMIT 1`);

  const turns = openActionTurns(db);
  const setPolicy = db.prepare('UPDATE ai_actions SET identity_mode=?, wrapped_signing_secret=?, require_confirmation=?, confirmation_text=?, procedure_id=?, result_bindings=? WHERE workspace_id=? AND id=?');
  const procedureExists = db.prepare('SELECT 1 FROM ai_procedures WHERE workspace_id=? AND agent_id=? AND id=?');
  const setWhenToUse = db.prepare('UPDATE ai_actions SET when_to_use=? WHERE workspace_id=? AND id=?');

  // Built-in actions keep their fixed description; owners add Chatbase-style "When to use" rules here.
  // A custom action's own description is its "When to use" text.
  async function saveWhenToUse(id, actionId, input, existing) {
    if (input?.whenToUse === undefined) return;
    if (input.whenToUse !== null && typeof input.whenToUse !== 'string') fail(400, 'Enter valid When to use instructions.');
    const text = String(input.whenToUse || '').replace(/\r\n?/g, '\n').trim();
    if (text.length > MAX_WHEN_TO_USE) fail(400, `When to use must be at most ${MAX_WHEN_TO_USE.toLocaleString('en-US')} characters.`);
    if (text !== existing.whenToUse) await setWhenToUse.run(text, id, actionId);
  }

  async function savePolicy(id, agentId, actionId, input, fields, existing = null) { return transaction(async () => {
    const procedureId = input.procedureId === undefined ? existing?.procedureId ?? null : input.procedureId;
    if (procedureId !== null && (!Number.isSafeInteger(procedureId) || !(await procedureExists.get(id, agentId, procedureId)))) {
      fail(400, 'Choose a procedure in this workspace.');
    }
    const mode = fields ? input.identityMode ?? existing?.identityMode ?? 'none' : 'none';
    if (!['none', 'verified', 'signed'].includes(mode)) fail(400, 'Choose a valid customer identity mode.');
    let wrapped = existing?.wrappedSigningSecret ?? null;
    if (mode !== 'signed' || input.clearSigningSecret === true) wrapped = null;
    if (input.signingSecret != null && typeof input.signingSecret !== 'string') fail(400, 'Enter a valid signing secret.');
    if (mode === 'signed' && input.signingSecret?.trim()) {
      if (!aiConfig.secretKey) fail(503, 'Configure encrypted action credentials first.');
      if (input.signingSecret.length > 2000) fail(400, 'Signing secret is too long.');
      wrapped = encryptSecret(aiConfig.secretKey, id, 'sign:' + actionId, input.signingSecret.trim());
    }
    const confirm = fields ? Boolean(input.requireConfirmation ?? existing?.requireConfirmation ?? false) : false;
    const text = String(input.confirmationText ?? existing?.confirmationText ?? '').trim();
    if (text.length > 500) fail(400, 'Confirmation instructions must be at most 500 characters.');
    let bindings = [];
    if (fields) {
      const template = JSON.stringify([fields.urlTemplate, fields.queryParams, fields.headers, fields.bodyTemplate]);
      const props = fields.inputSchema.properties;
      if (mode !== 'none' && (Object.hasOwn(props, 'user_id') || Object.hasOwn(props, 'user_hash'))) {
        fail(400, 'Remove user_id and user_hash from AI inputs. Messenger supplies them.');
      }
      if (mode !== 'signed' && template.includes('{{user_hash}}')) fail(400, 'Choose signed identity for {{user_hash}}.');
      if (mode === 'none' && template.includes('{{user_id}}') && !Object.hasOwn(props, 'user_id')) fail(400, 'Choose verified identity for {{user_id}}.');
      if (mode === 'signed' && !template.includes('{{user_hash}}')) fail(400, 'Place {{user_hash}} in the request template.');
      if (fields.enabled) {
        const available = new Set(Object.keys(props));
        if (mode !== 'none') available.add('user_id');
        if (mode === 'signed') available.add('user_hash');
        for (const [, key] of template.matchAll(/\{\{([a-zA-Z0-9_-]+)\}\}/g)) {
          if (!available.has(key)) fail(400, 'Define the input ' + key + ' before enabling this action.');
        }
      }
      if (fields.enabled && mode === 'signed' && !wrapped) fail(400, 'Add a signing secret before enabling this action.');
      if (fields.enabled && fields.authType !== 'none' && !(await getByIdStmt.get(id, actionId)).wrappedAuthSecret) {
        fail(400, 'Add the authentication secret before enabling this action.');
      }
      if (existing?.urlTemplate && new URL(existing.urlTemplate).origin !== new URL(fields.urlTemplate).origin &&
          ((wrapped && !input.signingSecret?.trim()) || (fields.authType !== 'none' && existing.wrappedAuthSecret && !input.authSecret?.trim()))) {
        fail(400, 'Re-enter credentials when changing the destination host.');
      }
      bindings = await parseResultBindings(input.resultBindings ?? JSON.parse(existing?.resultBindings ?? '[]'),
        fields.inputSchema, async name => name !== fields.name && (await getByNameStmt.get(id, agentId, name)));
    }
    await setPolicy.run(mode, wrapped, Number(confirm), confirm ? text : '', procedureId, JSON.stringify(bindings), id, actionId);
  }); }

  const seededAgents = new Set();

  async function ensureBuiltinActions(workspaceId, agentId) { return transaction(async () => {
    const key = `${workspaceId}:${agentId}`;
    if (seededAgents.has(key)) return;
    const now = new Date().toISOString();
    for (const def of BUILTIN_DEFAULTS) {
      const schemaJson = JSON.stringify(def.inputSchema);
      await insertBuiltinStmt.run(
        workspaceId,
        agentId,
        def.name,
        def.label,
        def.builtinKey,
        def.description,
        def.enabled,
        schemaJson,
        now,
        now,
      );
      await updateBuiltinSchemaStmt.run(schemaJson, now, workspaceId, agentId, def.builtinKey, schemaJson);
    }
    seededAgents.add(key);
  }); }

  async function listActions(workspace, { limit = 40 } = {}) { return transaction(async () => {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    await ensureBuiltinActions(id, agent.id);
    const actions = (await listStmt.all(id, agent.id)).map(serializeAction);
    const logs = (await listLogsStmt.all(id, agent.id)).slice(0, limit).map(row => ({
      ...row,
      arguments: safeJsonParse(row.argumentsJson, {}),
    }));
    return { actions, logs, byokEnabled: Boolean(aiConfig.secretKey) };
  }); }

  function validateHttpFields(input, existing = null) {
    const name = String(input?.name ?? existing?.name ?? '').trim();
    if (!TOOL_NAME_PATTERN.test(name)) {
      fail(400, 'Action name must start with a letter and use 1–64 letters, numbers, underscores, or hyphens.');
    }
    const label = String(input?.label ?? existing?.label ?? name).trim().slice(0, 80) || name;
    const description = String(input?.description ?? existing?.description ?? '').trim();
    if (!description || description.length > 4000) {
      fail(400, 'Action description must be 1 to 4,000 characters.');
    }
    const enabled = input?.enabled === undefined ? Boolean(existing?.enabled ?? true) : Boolean(input.enabled);
    const httpMethod = String(input?.httpMethod ?? existing?.httpMethod ?? 'GET').toUpperCase();
    if (!HTTP_METHODS.has(httpMethod)) fail(400, 'Choose GET, POST, PUT, PATCH, or DELETE.');
    const urlTemplate = validateUrlTemplate(input?.urlTemplate ?? existing?.urlTemplate ?? '', { demo: Boolean(aiConfig.demo ?? demo) });
    const headers = input?.headers !== undefined ? validateHeadersObject(input.headers) : (existing ? safeJsonParse(existing.headersJson, {}) : {});
    const queryParams = input?.queryParams !== undefined ? validateQueryObject(input.queryParams) : (existing ? safeJsonParse(existing.queryParamsJson, {}) : {});
    const bodyTemplate = input?.bodyTemplate !== undefined ? validateBodyTemplate(input.bodyTemplate) : (existing ? safeJsonParse(existing.bodyTemplateJson, {}) : {});
    const inputSchema = input?.inputSchema !== undefined ? validateInputSchema(input.inputSchema) : (existing ? safeJsonParse(existing.inputSchemaJson, { type: 'object', properties: {}, required: [] }) : { type: 'object', properties: {}, required: [] });

    const authType = String(input?.authType ?? existing?.authType ?? 'none');
    if (!AUTH_TYPES.has(authType)) fail(400, 'Choose a supported authentication mode.');
    const authHeaderName = String(input?.authHeaderName ?? existing?.authHeaderName ?? '').trim();
    if (authType === 'api_key_header') {
      const headerToUse = authHeaderName || 'X-API-Key';
      if (!HEADER_NAME_PATTERN.test(headerToUse) || RESTRICTED_HEADERS.has(headerToUse.toLowerCase())) {
        fail(400, 'Enter a valid API key header name.');
      }
    }

    const responsePath = String(input?.responsePath ?? existing?.responsePath ?? '').trim().slice(0, 200);
    if (responsePath.split('.').some(seg => RESERVED_PATHS.has(seg.trim()))) {
      fail(400, 'Response path contains a reserved property name.');
    }
    const rawTimeout = input?.timeoutMs === undefined ? (existing?.timeoutMs ?? 10000) : Number(input.timeoutMs);
    if (!Number.isFinite(rawTimeout)) fail(400, 'Timeout must be between 1,000 and 20,000 ms.');
    const timeoutMs = Math.max(1000, Math.min(20_000, Math.trunc(rawTimeout)));

    return {
      name,
      label,
      description,
      enabled,
      httpMethod,
      urlTemplate,
      headers,
      authType,
      authHeaderName: authType === 'api_key_header' ? (authHeaderName || 'X-API-Key') : '',
      queryParams,
      bodyTemplate,
      inputSchema,
      responsePath,
      timeoutMs,
    };
  }

  // A custom action's description is its "When to use" text, so accept either name.
  function withWhenToUse(input) {
    return input?.whenToUse !== undefined && input.description === undefined ? { ...input, description: input.whenToUse } : input;
  }

  async function createAction(workspace, actorId, input) {
    input = withWhenToUse(input);
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    await ensureBuiltinActions(id, agent.id);
    if ((await countStmt.get(id, agent.id)).n >= MAX_ACTIONS_PER_AGENT) {
      fail(400, `Limit of ${MAX_ACTIONS_PER_AGENT} actions per AI agent reached.`);
    }
    const fields = validateHttpFields(input);
    const newSecret = typeof input?.authSecret === 'string' && input.authSecret.trim() ? input.authSecret.trim() : null;
    if (newSecret) {
      if (/[\r\n\0]/.test(newSecret) || newSecret.length > 2000) fail(400, 'Invalid action authentication secret.');
      if (!aiConfig.secretKey) fail(503, 'Set SUPPORT_AI_SECRET_KEY on the server to store encrypted action secrets.');
    }

    const now = new Date().toISOString();
    try {
      return await transaction(async () => {
        const result = await insertStmt.run(
          id, agent.id, fields.name, fields.label, fields.description, Number(fields.enabled),
          fields.httpMethod, fields.urlTemplate, JSON.stringify(fields.headers),
          fields.authType, fields.authHeaderName, null,
          JSON.stringify(fields.queryParams), JSON.stringify(fields.bodyTemplate),
          JSON.stringify(fields.inputSchema), fields.responsePath, fields.timeoutMs, now, now,
        );
        const actionId = Number(result.lastInsertRowid);
        if (newSecret && fields.authType !== 'none') {
          const wrapped = encryptSecret(aiConfig.secretKey, id, actionId, newSecret);
          await setSecretStmt.run(wrapped, secretHint(newSecret), now, id, actionId);
        }
        await savePolicy(id, agent.id, actionId, input, fields);
        if (audit && actorId != null) {
          await audit(id, actorId, 'Created AI action', fields.name, `${fields.httpMethod} action`);
        }
        return serializeAction(await getByIdStmt.get(id, actionId));
      });
    } catch (error) {
      if (/UNIQUE constraint failed/i.test(error.message)) fail(409, `An action named "${fields.name}" already exists.`);
      throw error;
    }
  }

  async function checkLookupReferences(id, source, next = null) {
    if (source.httpMethod !== 'GET') return;
    for (const row of (await listStmt.all(id, source.agentId))) {
      for (const rule of JSON.parse(row.resultBindings)) {
        if (rule.action !== source.name) continue;
        if (next?.httpMethod !== 'GET' || next.name !== source.name ||
            Object.keys(rule.when).some(k => !Object.hasOwn(next.inputSchema.properties, k))) {
          fail(409, 'Remove the required lookup from ' + row.name + ' before changing or deleting ' + source.name + '.');
        }
      }
    }
  }

  async function updateAction(workspace, actorId, actionId, input) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    await ensureBuiltinActions(id, agent.id);
    const existing = await getByIdStmt.get(id, actionId);
    if (!existing) fail(404, 'AI action not found.');
    const now = new Date().toISOString();

    if (existing.kind === 'builtin') {
      const enabled = input?.enabled === undefined ? existing.enabled : Number(Boolean(input.enabled));
      const description = input?.description !== undefined
        ? String(input.description || '').trim().slice(0, 500) || existing.description
        : existing.description;
      await transaction(async () => {
        await updateBuiltinStmt.run(enabled, description, now, id, actionId);
        await savePolicy(id, agent.id, actionId, input, null, existing);
        await saveWhenToUse(id, actionId, input, existing);
        if (audit && actorId != null) {
          const changedRules = input?.whenToUse !== undefined && String(input.whenToUse || '').trim() !== existing.whenToUse;
          await audit(id, actorId, changedRules ? 'Updated built-in AI action rules' : enabled ? 'Enabled built-in AI action' : 'Disabled built-in AI action', existing.name, '');
        }
      });
      return serializeAction(await getByIdStmt.get(id, actionId));
    }

    input = withWhenToUse(input);
    const fields = validateHttpFields(input, existing);
    await checkLookupReferences(id, existing, fields);
    let wrappedSecret = existing.wrappedAuthSecret;
    let hint = existing.authHint;

    if (fields.authType === 'none' || input?.clearAuthSecret === true) {
      wrappedSecret = null;
      hint = null;
    } else if (typeof input?.authSecret === 'string' && input.authSecret.trim()) {
      const newSecret = input.authSecret.trim();
      if (/[\r\n\0]/.test(newSecret) || newSecret.length > 2000) fail(400, 'Invalid action authentication secret.');
      if (!aiConfig.secretKey) fail(503, 'Set SUPPORT_AI_SECRET_KEY on the server to store encrypted action secrets.');
      wrappedSecret = encryptSecret(aiConfig.secretKey, id, actionId, newSecret);
      hint = secretHint(newSecret);
    }

    try {
      return await transaction(async () => {
        await updateStmt.run(
          fields.name, fields.label, fields.description, Number(fields.enabled),
          fields.httpMethod, fields.urlTemplate, JSON.stringify(fields.headers),
          fields.authType, wrappedSecret, fields.authHeaderName, hint,
          JSON.stringify(fields.queryParams), JSON.stringify(fields.bodyTemplate),
          JSON.stringify(fields.inputSchema), fields.responsePath, fields.timeoutMs, now, id, actionId,
        );
        await savePolicy(id, agent.id, actionId, input, fields, existing);
        if (audit && actorId != null) {
          await audit(id, actorId, 'Updated AI action', fields.name, `${fields.httpMethod} action`);
        }
        return serializeAction(await getByIdStmt.get(id, actionId));
      });
    } catch (error) {
      if (/UNIQUE constraint failed/i.test(error.message)) fail(409, `An action named "${fields.name}" already exists.`);
      throw error;
    }
  }

  async function deleteAction(workspace, actorId, actionId) {
    const id = wsId(workspace);
    const existing = await getByIdStmt.get(id, actionId);
    if (!existing) fail(404, 'AI action not found.');
    if (existing.kind === 'builtin') fail(400, 'Built-in actions cannot be deleted; disable them instead.');
    await transaction(async () => {
      await checkLookupReferences(id, existing);
      await deleteStmt.run(id, actionId);
      if (audit && actorId != null) {
        await audit(id, actorId, 'Deleted AI action', existing.name, '');
      }
    });
    return { deleted: true, id: actionId };
  }

  async function getEnabledToolDefinitions(workspace, agentId = null, { contactId = undefined, conversationId = undefined, turn = null } = {}) { return transaction(async () => {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    const effectiveAgentId = agentId ?? agent.id;
    await ensureBuiltinActions(id, effectiveAgentId);
    const defs = (await filterInOrder((await listStmt.all(id, effectiveAgentId)), async row => {
        if (!row.enabled || (row.procedureId && !(await turn?.matches(row)))) return false;
        if (row.identityMode !== 'none' && !(await turn?.userId())) {
          // Tell the agent the action exists so it can ask the customer to sign in instead of guessing.
          if (turn) (turn.unverified ||= new Set()).add(row.label || row.name);
          return false;
        }
        if (row.requireConfirmation && !(await turn?.live()) && !turn?.preview) return false;
        if (row.requireConfirmation || row.identityMode !== 'none') turn.privateTools.add(row.name);
        if (row.requireConfirmation) turn.canPropose = true;
        const key = row.builtinKey || row.name;
        if (!agent.handoffEnabled && key === 'escalate_to_human') return false;
        // A workspace with no orders in PlentyChat (most SaaS workspaces) would only ever get an empty list.
        if (key === 'lookup_orders' && !(await localOrders?.hasOrders(id))) return false;
        if (contactId === null && (key === 'lookup_contact' || key === 'update_contact' || key === 'lookup_orders' || key === 'lookup_previous_conversations' || key === 'request_order_replacement')) {
          return false;
        }
        if (conversationId === null && (key === 'create_ticket' || key === 'tag_conversation' || key === 'request_order_replacement')) return false;
        return true;
      }))
      .map(row => ({
        name: row.name,
        description: [row.description,
          row.whenToUse && 'When to use (workspace rules for this action; follow them): ' + row.whenToUse,
          row.requireConfirmation && 'Call this to prepare a review. Only the customer can confirm. Never report success before the action result.',
          ...JSON.parse(row.resultBindings).map(b => 'Allowed source for ' + b.input + ': ' + b.action + ' result ' + b.path +
            ' in this turn' + (Object.keys(b.when).length ? ' with inputs matching ' + JSON.stringify(b.when) : '') + '.'),
          row.builtinKey === 'create_ticket' && row.procedureId && 'Only create a ticket for a new issue. Reuse the existing case for a follow-up.',
        ].filter(Boolean).join(' '),
        parameters: safeJsonParse(row.inputSchemaJson, { type: 'object', properties: {}, required: [] }),
      }));

    // A connector looks up whatever value the visitor gives, so it's only for customers who are signed in.
    if (agent.enableDataConnectors && dataConnectors && accounts && !turn?.guest) {
      const ws = await accounts.workspaceById(id);
      if (ws) {
        const list = (await dataConnectors.list(ws))?.connectors || [];
        for (const conn of list) {
          if (conn.authorizedAt == null) continue;
          const fieldsDesc = (conn.mapping || []).map(m => m.field).join(', ');
          defs.push({
            name: `connector_${conn.id}`,
            description: `Query authorized Workspace Data Connector "${conn.name}" by ${conn.inputKey}.${fieldsDesc ? ` Returns: ${fieldsDesc}.` : ''}`,
            parameters: {
              type: 'object',
              properties: {
                [conn.inputKey]: { type: 'string', description: `Lookup value for ${conn.inputKey}` },
              },
              required: [conn.inputKey],
            },
          });
        }
      }
    }

    return defs;
  }); }

  async function recordActionLog(workspaceId, agentId, { actionId, runId = null, conversationId = null, toolName, args, status, httpStatus = null, responsePreview = null, errorMessage = null, latencyMs }) {
    try {
      await insertLogStmt.run(
        workspaceId,
        agentId,
        actionId ?? null,
        runId ?? null,
        conversationId ?? null,
        toolName,
        JSON.stringify(args || {}).slice(0, 2000),
        status,
        httpStatus,
        responsePreview != null ? String(responsePreview).slice(0, 1500) : null,
        errorMessage != null ? String(errorMessage).slice(0, 500) : null,
        latencyMs ?? 0,
        new Date().toISOString(),
      );
    } catch { /* non-fatal log failure */ }
  }

  async function executeBuiltin(workspaceId, action, args, context = {}, signal) {
    const key = action.builtinKey || action.name;
    if (key === 'escalate_to_human') {
      const agent = await aiAgents.getAgent(workspaceId);
      if (!agent?.handoffEnabled) {
        return { escalated: false, message: 'Human handoff is disabled for this AI assistant.' };
      }
      const urgency = ['low', 'normal', 'urgent'].includes(args.urgency) ? args.urgency : 'normal';
      let handoffTeamId = null;
      let handoffTeamName = null;
      if (typeof args.team === 'string' && args.team.trim() && inboxTeams) {
        const needle = args.team.trim().toLowerCase();
        const teams = await inboxTeams.list(workspaceId);
        const match = teams.find(t => String(t.name || '').trim().toLowerCase() === needle)
          || teams.find(t => String(t.name || '').trim().toLowerCase().includes(needle));
        if (match) {
          handoffTeamId = match.id;
          handoffTeamName = match.name;
        }
      }
      return {
        escalated: true,
        reason: String(args.reason || 'Customer requested human support').slice(0, 300),
        summary: String(args.summary || '').slice(0, 1000),
        urgency,
        ...(handoffTeamId ? { handoffTeamId, handoffTeamName } : {}),
      };
    }
    if (key === 'lookup_contact') {
      if (!context.contactId) {
        return { available: false, message: 'No active visitor contact in this session.' };
      }
      const profile = await contacts.profile(workspaceId, context.contactId);
      if (!profile) return { available: false, message: 'Contact record not found.' };
      // Someone who isn't signed in gets back only the name and address they typed: the rest may be another person's.
      if (context.guest) return { available: true, signedIn: false, contact: { name: profile.name, email: profile.email || null } };
      return {
        available: true,
        contact: {
          id: profile.id,
          name: profile.name,
          email: profile.email || null,
          phone: profile.phone || null,
          store: profile.store || null,
          companies: profile.metadata?.companies || [],
        },
        recentTickets: await contactTicketsStmt.all(workspaceId, context.contactId),
      };
    }
    if (key === 'update_contact') {
      if (!context.contactId) {
        return { updated: false, message: 'No active visitor contact in this session.' };
      }
      const profile = await contacts.profile(workspaceId, context.contactId);
      if (!profile) return { updated: false, message: 'Contact record not found.' };
      const fields = {};
      if (typeof args.name === 'string' && args.name.trim()) fields.name = args.name.trim().slice(0, 80);
      if (typeof args.phone === 'string' && args.phone.trim()) fields.phone = args.phone.trim().slice(0, 40);
      if (typeof args.store === 'string' && args.store.trim()) fields.store = args.store.trim().slice(0, 120);

      let requestedEmail = null;
      if (typeof args.email === 'string' && args.email.trim()) {
        const email = args.email.trim().toLowerCase().slice(0, 254);
        if (!EMAIL_PATTERN.test(email)) return { updated: false, message: 'Invalid email address format.' };
        requestedEmail = email;
      }

      let emailBlocked = false;
      let emailPromoted = false;
      if (requestedEmail) {
        if (profile.externalId || (profile.email && profile.email.trim())) {
          emailBlocked = true;
        } else {
          emailPromoted = await contacts.promoteVisitor(workspaceId, context.contactId, {
            name: fields.name || '',
            email: requestedEmail,
          });
          if (!emailPromoted) emailBlocked = true;
        }
      }

      if (Object.keys(fields).length > 0) {
        const saved = await contacts.saveProfile(workspaceId, context.contactId, fields, {}, {});
        if (!saved) return { updated: false, message: 'Contact could not be updated.' };
      } else if (!emailPromoted) {
        if (emailBlocked) {
          return { updated: false, message: 'Email address is already set and cannot be overwritten by the AI assistant.' };
        }
        return { updated: false, message: 'No contact fields provided.' };
      }

      const latest = await contacts.profile(workspaceId, context.contactId);
      if (!latest) return { updated: false, message: 'Contact record not found.' };
      return {
        updated: true,
        contact: { id: latest.id, name: latest.name, email: latest.email, ...(!context.guest && { phone: latest.phone, store: latest.store }) },
        ...(emailBlocked ? { note: 'Existing email address was preserved.' } : {}),
      };
    }
    if (key === 'create_ticket') {
      if (!context.conversationId) {
        return { created: false, message: 'No active conversation in this session to attach a ticket.' };
      }
      if (action.procedureId) {
        const previous = await (await tickets.customerThread(workspaceId, context.conversationId)).at(-1);
        if (previous) return { created: false, reused: true, ticketId: previous.id, state: previous.state };
      }
      const customerTypes = (await tickets.types(workspaceId)).filter(t => t.category === 'customer');
      if (!customerTypes.length) {
        return { created: false, message: 'No customer ticket type is configured in this workspace.' };
      }
      const wantedType = typeof args.typeName === 'string' && args.typeName.trim()
        ? args.typeName.trim().toLowerCase()
        : '';
      const customerType = (wantedType
        && (customerTypes.find(t => t.name.toLowerCase() === wantedType)
          || customerTypes.find(t => t.name.toLowerCase().includes(wantedType))))
        || customerTypes[0];
      const title = String(args.title || 'Customer support request').trim().slice(0, 160);
      const description = String(args.description || '').trim().slice(0, 4000);
      const values = {};
      if (typeof args.fieldsJson === 'string' && args.fieldsJson.trim()) {
        const parsedFields = safeJsonParse(args.fieldsJson.trim(), null);
        if (parsedFields && typeof parsedFields === 'object' && !Array.isArray(parsedFields)) {
          for (const field of customerType.fields || []) {
            if (Object.hasOwn(parsedFields, field.key) && parsedFields[field.key] !== undefined && parsedFields[field.key] !== null) {
              values[field.key] = parsedFields[field.key];
            }
          }
        }
      }
      const descField = customerType.fields.find(f => f.kind === 'text' && !f.condition);
      if (descField && description && values[descField.key] === undefined) values[descField.key] = description;
      const ownerId = context.actorId ?? (await workspaceOwnerStmt.get(workspaceId))?.id ?? 1;
      try {
        const created = await tickets.create(workspaceId, ownerId, {
          typeId: customerType.id,
          conversationId: context.conversationId,
          title,
          values,
        });
        if (description && !descField) {
          await tickets.addNote(workspaceId, ownerId, created.ticket.id, { body: description });
        }
        return { created: true, ticketId: created.ticket.id, typeName: customerType.name, title: created.ticket.title, state: created.ticket.state };
      } catch (error) {
        return { created: false, message: error.message || 'Could not create ticket.' };
      }
    }
    if (key === 'search_help_center') {
      const retrieved = await aiKnowledge.retrieve(workspaceId, args.query, { topK: 5, signal });
      if (typeof context.onRetrieved === 'function') {
        context.onRetrieved(retrieved);
      }
      return {
        results: retrieved.chunks.map(c => ({
          title: c.title,
          url: fullHelpUrl(c.url, context.helpOrigin),
          snippet: fullHelpLinks(c.content.slice(0, 1400), context.helpOrigin),
          // Older reference material the workspace ranks below its Help Center.
          ...(c.lowPriority ? { lowerPriority: true } : {}),
        })),
      };
    }
    if (key === 'lookup_orders') {
      if (!context.contactId) {
        return { available: false, message: 'No active visitor contact in this session.' };
      }
      if (context.guest) {
        return { available: false, message: 'Orders can be looked up only for a customer who is signed in.' };
      }
      if (!localOrders) {
        return { available: false, orders: [] };
      }
      const card = await localOrders.card(workspaceId, context.contactId, false);
      let orders = card?.orders || [];
      const wanted = typeof args.orderNumber === 'string' ? args.orderNumber.trim().toLowerCase() : '';
      if (wanted) {
        orders = orders.filter(o => String(o.number || '').toLowerCase() === wanted || String(o.number || '').toLowerCase().includes(wanted));
      }
      return {
        available: true,
        orders: orders.slice(0, 10).map(o => ({
          number: o.number,
          shop: o.shop,
          currency: o.currency,
          payment: o.payment,
          fulfillment: o.fulfillment,
          totalCents: o.totalCents,
          createdAt: o.createdAt,
          items: (o.items || []).map(it => ({ name: it.name, quantity: it.quantity, remaining: it.remaining })),
          replacements: (o.replacements || []).map(r => ({ number: r.number, reason: r.reasonLabel || r.reason, createdAt: r.createdAt })),
        })),
      };
    }
    if (key === 'lookup_previous_conversations') {
      if (!context.contactId) {
        return { available: false, message: 'No active visitor contact in this session.' };
      }
      const limit = Number.isSafeInteger(args.limit) ? Math.max(1, Math.min(5, args.limit)) : 3;
      const convId = context.conversationId ?? null;
      const rows = await prevConversationsStmt.all(workspaceId, context.contactId, convId, convId, context.guest ? 1 : 0, limit);
      return {
        available: true,
        conversations: (await mapInOrder(rows, async c => {
          const msgs = (await mapInOrder((await prevConvMessagesStmt.all(c.id)).reverse(), async m => {
            const raw = String(m.body || '').trim();
            const text = conversationRedaction ? (await conversationRedaction.text(workspaceId, raw)) : raw;
            return {
              sender: m.sender,
              body: text.slice(0, 400),
              createdAt: m.createdAt,
            };
          }));
          return {
            id: c.id,
            subject: conversationRedaction ? (await conversationRedaction.text(workspaceId, c.subject || '')) : (c.subject || ''),
            status: c.status,
            updatedAt: c.updatedAt,
            messages: msgs,
          };
        })),
      };
    }
    if (key === 'tag_conversation') {
      if (!context.conversationId) {
        return { tagged: false, message: 'No active conversation in this session to tag.' };
      }
      if (!conversationTags) {
        return { tagged: false, message: 'Conversation tagging is unavailable.' };
      }
      const wanted = String(args.tag || '').trim().toLowerCase();
      if (!wanted) return { tagged: false, message: 'Provide a workspace tag name.' };
      const catalog = ((await conversationTags.catalog(workspaceId)) || []).filter(t => !t.archived);
      const matched = catalog.find(t => String(t.name || '').trim().toLowerCase() === wanted)
        || catalog.find(t => String(t.name || '').trim().toLowerCase().includes(wanted));
      if (!matched) {
        return {
          tagged: false,
          message: `No existing active tag matches "${args.tag}". Available tags: ${catalog.slice(0, 15).map(t => t.name).join(', ') || 'none'}.`,
        };
      }
      await transaction(async () => conversationTags.apply(workspaceId, context.conversationId, matched.id, true));
      return { tagged: true, tagId: matched.id, tag: matched.name };
    }
    if (key === 'request_order_replacement') {
      if (!context.contactId || !context.conversationId) {
        return { replaced: false, message: 'Active visitor contact and conversation are required to create a replacement.' };
      }
      if (context.guest) {
        return { replaced: false, message: 'A replacement can be requested only by a customer who is signed in.' };
      }
      if (args.customerConfirmed !== true) {
        return { replaced: false, message: 'Customer confirmation is required before issuing a replacement order.' };
      }
      if (!localOrders) {
        return { replaced: false, message: 'Local orders integration is unavailable.' };
      }
      const card = await localOrders.card(workspaceId, context.contactId, true);
      if (!card?.replacementsEnabled) {
        return { replaced: false, message: 'Order replacement requests are disabled for this workspace.' };
      }
      const wantedNumber = String(args.orderNumber || '').trim().toLowerCase();
      const order = await (card.orders || []).find(o => String(o.number || '').toLowerCase() === wantedNumber);
      if (!order) {
        return { replaced: false, message: `Order "${args.orderNumber}" was not found for this customer.` };
      }
      const reason = String(args.reason || '').trim().toLowerCase();
      if (!['damaged', 'incorrect', 'missing', 'other'].includes(reason)) {
        return { replaced: false, message: 'Reason must be one of: damaged, incorrect, missing, other.' };
      }
      const allItems = order.items || [];
      const eligibleItems = allItems.filter(it => it.remaining > 0);
      const basePool = eligibleItems.length ? eligibleItems : allItems;
      let selected = basePool;
      if (typeof args.itemNames === 'string' && args.itemNames.trim()) {
        const needles = args.itemNames.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        selected = basePool.filter(it => needles.some(n => String(it.name || '').toLowerCase().includes(n)));
      }
      if (!selected.length) {
        return { replaced: false, message: 'No eligible items matched the requested replacement item names.' };
      }
      const ownerId = context.actorId ?? (await workspaceOwnerStmt.get(workspaceId))?.id ?? 1;
      const itemsPayload = selected.map(it => ({ id: it.id, quantity: it.remaining > 0 ? it.remaining : it.quantity }));
      const requestId = 'airep_' + createHash('sha256')
        .update(`${workspaceId}:${context.conversationId}:${order.id}:${reason}:${JSON.stringify(itemsPayload)}`)
        .digest('hex')
        .slice(0, 24);
      try {
        const created = await localOrders.replace(
          workspaceId,
          context.contactId,
          ownerId,
          context.conversationId,
          order.id,
          { reason, requestId, items: itemsPayload },
          new Date().toISOString(),
        );
        return {
          replaced: true,
          replacementNumber: created.number,
          originalOrder: order.number,
          reason,
          items: selected.map(it => ({ name: it.name, quantity: it.remaining })),
          repeated: Boolean(created.repeated),
        };
      } catch (error) {
        return { replaced: false, message: error.message || 'Could not issue replacement order.' };
      }
    }
    fail(400, `Unsupported built-in action "${key}".`);
  }

  async function executeHttp(workspaceId, action, args, { signal, userId, preview = false } = {}) {
    let secret = null;
    if (action.wrappedAuthSecret && !preview) {
      secret = decryptSecret(aiConfig.secretKey, workspaceId, action.id, action.wrappedAuthSecret);
      if (!secret && action.authType !== 'none') {
        fail(500, 'Action authentication secret could not be decrypted.');
      }
    }
    const secretsToRedact = secret ? [secret] : [];
    if (action.identityMode !== 'none') {
      if (!preview && !userId) fail(403, 'This action requires a verified Messenger customer.');
      args = { ...args, user_id: preview ? 'SAMPLE_USER' : userId };
      if (action.identityMode === 'signed') {
        const signingKey = !preview && decryptSecret(aiConfig.secretKey, workspaceId, 'sign:' + action.id, action.wrappedSigningSecret);
        if (!preview && !signingKey) fail(503, 'Configure the signing secret first.');
        args.user_hash = preview ? 'SIGNED_BY_SERVER' : createHmac('sha256', signingKey).update(userId).digest('hex');
        secretsToRedact.push(args.user_hash);
      }
    }
    if (!preview && action.authType !== 'none' && !secret) fail(503, 'Configure authentication before executing this action.');
    const basicToken = secret && action.authType === 'basic'
      ? Buffer.from(secret, 'utf8').toString('base64')
      : null;
    if (basicToken) secretsToRedact.push(basicToken);

    try {
      const demoMode = Boolean(aiConfig.demo ?? demo);
      const templateOrigin = validateCrawlUrl(
        String(action.urlTemplate).replace(/\{\{[a-zA-Z0-9_-]+\}\}/g, 'sentinel'),
        { demo: demoMode },
      ).origin;
      const renderedBase = substituteUrlString(action.urlTemplate, args);
      const targetUrl = validateCrawlUrl(renderedBase, { demo: demoMode });
      if (targetUrl.origin !== templateOrigin) {
        fail(400, 'Action URL origin cannot be modified by parameters.');
      }
      const queryObj = safeJsonParse(action.queryParamsJson, {});
      for (const [k, v] of Object.entries(queryObj)) {
        const exact = /^\{\{([a-zA-Z0-9_-]+)\}\}$/.exec(v);
        if (exact && !Object.hasOwn(args, exact[1])) continue;
        targetUrl.searchParams.set(k, substituteTextString(v, args));
      }

      const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.1', 'User-Agent': 'BettercomAI-Action/1.0' };
      const customHeaders = safeJsonParse(action.headersJson, {});
      const headerKeys = new Map(Object.keys(headers).map(k => [k.toLowerCase(), k]));
      for (const [k, v] of Object.entries(customHeaders)) {
        const renderedHeaderVal = substituteTextString(v, args);
        if (/[\x00-\x08\x0a-\x1f\x7f]/.test(renderedHeaderVal) || renderedHeaderVal.length > 2000) {
          fail(400, `Invalid rendered value for header "${k}".`);
        }
        const prevKey = headerKeys.get(k.toLowerCase());
        if (prevKey && prevKey !== k) delete headers[prevKey];
        headerKeys.set(k.toLowerCase(), k);
        headers[k] = renderedHeaderVal;
      }
      const sensitiveHeaders = [];
      const setAuthHeader = (name, val) => {
        const prevKey = headerKeys.get(name.toLowerCase());
        if (prevKey && prevKey !== name) delete headers[prevKey];
        headerKeys.set(name.toLowerCase(), name);
        headers[name] = val;
        sensitiveHeaders.push(name);
      };
      if (secret && action.authType === 'bearer') {
        setAuthHeader('Authorization', `Bearer ${secret}`);
      } else if (secret && action.authType === 'api_key_header') {
        setAuthHeader(action.authHeaderName || 'X-API-Key', secret);
      } else if (basicToken) {
        setAuthHeader('Authorization', `Basic ${basicToken}`);
      }

      let body = null;
      if (!['GET'].includes(action.httpMethod)) {
        const bodyTmpl = safeJsonParse(action.bodyTemplateJson, {});
        if (bodyTmpl && typeof bodyTmpl === 'object' && Object.keys(bodyTmpl).length > 0) {
          const renderedBody = substituteJsonTree(bodyTmpl, args);
          body = JSON.stringify(renderedBody);
          if (!Object.keys(headers).some(k => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/json';
          }
        }
      }

      if (preview) {
        return { preview: true, method: action.httpMethod, url: targetUrl.href,
          headerNames: [...Object.keys(headers), ...(action.authType === 'none' ? [] : [action.authHeaderName || 'Authorization'])],
          body: body ? JSON.parse(body) : null, requiresConfirmation: Boolean(action.requireConfirmation) };
      }
      if (signal?.aborted) throw signal.reason;
      const response = await requestWithSsrf(targetUrl, {
        method: action.httpMethod,
        headers,
        body,
        timeoutMs: action.timeoutMs || 10_000,
        demo: demoMode,
        signal,
        sensitiveHeaders,
      });

      const cleanBody = redactSecret(response.body, secretsToRedact);
      if (response.status < 200 || response.status >= 300) {
        return {
          ok: false,
          httpStatus: response.status,
          details: safeJsonParse(cleanBody.slice(0, 4000), null),
          error: `HTTP ${response.status}: ${cleanBody.slice(0, 400)}`,
        };
      }

      let extracted = cleanBody;
      const trimmed = cleanBody.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        const parsed = safeJsonParse(trimmed, undefined);
        if (parsed !== undefined) {
          extracted = action.responsePath ? extractResponsePath(parsed, action.responsePath) : parsed;
        }
      }
      return { ok: true, httpStatus: response.status, data: extracted };
    } catch (error) {
      throw Object.assign(new Error(redactSecret(error.message || 'HTTP action failed.', secretsToRedact)), {
        status: error.status || 502,
      });
    }
  }

  async function executeDataConnector(id, agentId, { connId, toolName, runId, conversationId, rawArgs }) {
    const agent = await aiAgents.getAgent(id);
    if (!agent.enableDataConnectors || !dataConnectors || !accounts) {
      fail(404, `Action "${toolName}" is not enabled.`);
    }
    const ws = await accounts.workspaceById(id);
    const conn = ws && ((await dataConnectors.list(ws))?.connectors || []).find(c => c.id === connId);
    if (!conn || conn.authorizedAt == null) {
      fail(404, `Action "${toolName}" is not enabled.`);
    }
    const startedAt = Date.now();
    const argsObj = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const val = argsObj[conn.inputKey];
    let cleanArgs = {};
    try {
      if (typeof val !== 'string' || !val.trim() || val.length > 300) {
        fail(400, `Parameter "${conn.inputKey}" must be a non-empty string up to 300 characters.`);
      }
      cleanArgs = { [conn.inputKey]: val.trim() };
      const { fields } = await dataConnectors.test(ws, conn.id, { value: cleanArgs[conn.inputKey], revision: conn.revision });
      const output = {
        connector: conn.name,
        data: Object.fromEntries((fields || []).map(f => [f.field, f.value])),
      };
      const serialized = JSON.stringify(output).slice(0, MAX_OUTPUT_CHARS);
      await recordActionLog(id, agentId, {
        actionId: null,
        runId,
        conversationId,
        toolName,
        args: cleanArgs,
        status: 'ok',
        responsePreview: serialized,
        latencyMs: Date.now() - startedAt,
      });
      return output;
    } catch (error) {
      const blocked = error.status === 400 || error.status === 403;
      await recordActionLog(id, agentId, {
        actionId: null,
        runId,
        conversationId,
        toolName,
        args: cleanArgs,
        status: blocked ? 'blocked' : 'error',
        errorMessage: error.message,
        latencyMs: Date.now() - startedAt,
      });
      throw error;
    }
  }

  async function executeTool(workspace, { agentId = null, runId = null, conversationId = null, contactId = null, onRetrieved = null, helpOrigin = null, name, arguments: rawArgs, signal, turn = null, allowDisabled = false }) {
    const id = wsId(workspace);
    const agent = agentId ? { id: agentId } : (await aiAgents.getAgent(id));
    await ensureBuiltinActions(id, agent.id);
    if (turn && (turn.workspaceId !== id || turn.contactId !== contactId || turn.conversationId !== conversationId)) {
      fail(403, 'Action context does not match this conversation.');
    }
    const cleanName = String(name || '').trim();
    const action = await getByNameStmt.get(id, agent.id, cleanName);
    if (turn?.approval && (action?.kind !== 'http' || !action.requireConfirmation || action.name !== turn.approval.name)) {
      fail(403, 'Action settings changed. Request a new review.');
    }
    if (!action) {
      const connectorMatch = /^connector_(\d+)$/.exec(cleanName);
      if (connectorMatch) {
        if (turn?.guest) fail(403, 'Data connectors are available only for customers who are signed in.');
        return executeDataConnector(id, agent.id, {
          connId: Number(connectorMatch[1]),
          toolName: cleanName,
          runId,
          conversationId,
          rawArgs,
        });
      }
      fail(404, `Action "${name}" is not enabled.`);
    }
    if (!allowDisabled && !action.enabled) {
      fail(404, `Action "${name}" is not enabled.`);
    }

    if (action.procedureId && !(await turn?.matches(action))) fail(403, 'This action requires its matching procedure.');
    const privateAction = action.identityMode !== 'none' || action.requireConfirmation;
    if (privateAction) turn?.privateTools.add(cleanName);
    const userId = action.identityMode !== 'none' ? await turn?.userId() : null;
    if (action.identityMode !== 'none' && !userId) fail(403, 'This action requires a verified Messenger customer.');
    // A Playground preview reads real data but never writes. Reviews still show what the customer would confirm.
    if (turn?.preview && (action.kind === 'builtin'
      ? (action.builtinKey || action.name) === 'update_contact'
      : action.httpMethod !== 'GET' && !action.requireConfirmation)) {
      return { previewOnly: true, message: 'Playground preview: this change was not made. In Messenger it would run for this customer.' };
    }
    const startedAt = Date.now();
    const schema = safeJsonParse(action.inputSchemaJson, { type: 'object', properties: {}, required: [] });
    let cleanArgs = {};
    try {
      cleanArgs = validateToolArguments(schema, rawArgs);
      let output;
      let httpStatus = null;
      if (action.kind === 'builtin') {
        output = await executeBuiltin(id, action, cleanArgs, { conversationId, contactId, onRetrieved, helpOrigin, guest: Boolean(turn?.guest) }, signal);
      } else {
        if (turn?.approval) {
          // A confirmation always replays the exact stored inputs, never fresh model arguments.
          if (!action.requireConfirmation) fail(400, 'Action settings changed. Request a new review.');
          await turn.consume(action, cleanArgs);
        } else {
          checkBindings(JSON.parse(action.resultBindings), cleanArgs, turn?.results, extractResponsePath);
          if (action.requireConfirmation) {
            if (!turn?.propose) fail(403, 'Only a customer in Messenger can approve this action.');
            await turn.propose(action, cleanArgs);
            return { pendingConfirmation: true };
          }
        }
        const res = await executeHttp(id, action, cleanArgs, { signal, userId });
        httpStatus = res.httpStatus ?? null;
        if (!res.ok) {
          const latencyMs = Date.now() - startedAt;
          await recordActionLog(id, agent.id, {
            actionId: action.id,
            runId,
            conversationId,
            toolName: action.name,
            args: privateAction ? {} : cleanArgs,
            status: 'error',
            httpStatus,
            errorMessage: privateAction ? 'HTTP ' + httpStatus : res.error,
            latencyMs,
          });
          return { error: res.error, httpStatus, latencyMs, ...(res.details && { details: res.details }) };
        }
        output = res.data;
        if (action.httpMethod === 'GET') turn?.results.push({ name: cleanName, args: cleanArgs, output });
      }

      let serialized = typeof output === 'string' ? output : JSON.stringify(output ?? {});
      if (serialized.length > MAX_OUTPUT_CHARS) {
        serialized = serialized.slice(0, MAX_OUTPUT_CHARS) + '…';
      }
      const latencyMs = Date.now() - startedAt;
      await recordActionLog(id, agent.id, {
        actionId: action.id,
        runId,
        conversationId,
        toolName: action.name,
        args: privateAction ? {} : cleanArgs,
        status: 'ok',
        httpStatus,
        responsePreview: privateAction ? null : serialized,
        latencyMs,
      });
      return typeof output === 'object' && output !== null ? output : { result: output };
    } catch (error) {
      const latencyMs = Date.now() - startedAt;
      const blocked = error.status === 400 || error.status === 403;
      await recordActionLog(id, agent.id, {
        actionId: action.id,
        runId,
        conversationId,
        toolName: action.name,
        args: privateAction ? {} : cleanArgs,
        status: blocked ? 'blocked' : 'error',
        errorMessage: privateAction ? 'Action failed' : error.message,
        latencyMs,
      });
      throw error;
    }
  }

  async function testAction(workspace, actionId, testArgs = {}, { signal, preview = false } = {}) {
    const id = wsId(workspace);
    const agent = await aiAgents.getAgent(id);
    await ensureBuiltinActions(id, agent.id);
    const action = await getByIdStmt.get(id, actionId);
    if (!action) fail(404, 'AI action not found.');
    const startedAt = Date.now();
    try {
      if (action.kind === 'http' && (preview || action.requireConfirmation || action.identityMode !== 'none' || action.procedureId || JSON.parse(action.resultBindings).length)) {
        const args = validateToolArguments(JSON.parse(action.inputSchemaJson), testArgs);
        const output = await executeHttp(id, action, args, { signal, preview: true });
        return { ok: true, preview: true, action: serializeAction(action), latencyMs: Date.now() - startedAt, output };
      }
      const output = await executeTool(id, {
        agentId: agent.id,
        name: action.name,
        arguments: testArgs,
        signal,
        allowDisabled: true,
      });
      return {
        ok: !output?.error,
        action: serializeAction(action),
        latencyMs: Date.now() - startedAt,
        output,
      };
    } catch (error) {
      return {
        ok: false,
        action: serializeAction(action),
        latencyMs: Date.now() - startedAt,
        error: error.message || 'Action test failed.',
      };
    }
  }

  return {
    beginTurn: turns.begin,
    listActions,
    createAction,
    updateAction,
    deleteAction,
    getEnabledToolDefinitions,
    executeTool,
    testAction,
  };
}
