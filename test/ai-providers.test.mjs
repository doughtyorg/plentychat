import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { modelPrice, AI_PROVIDER_CATALOG, configureAiProviders, aiSecretKey, normalizeL2 } from '../ai-providers.mjs';
import { measureCache } from '../ai-cache.mjs';

async function startStubServer(t, handler) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : null;
    await handler(req, res, body);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function collectStream(iterable) {
  const events = [];
  for await (const event of iterable) events.push(event);
  return events;
}

test('aiSecretKey validates 32-byte base64url keys', () => {
  assert.equal(aiSecretKey(null), null);
  const valid = randomBytes(32).toString('base64url');
  assert.equal(aiSecretKey(valid).length, 32);
  assert.throws(() => aiSecretKey('too-short'), /32-byte/);
  assert.throws(() => aiSecretKey(valid + '='), /32-byte/);
});

test('OpenAI adapter streams deltas, assembles chunked tool calls, normalizes embeddings, and masks errors', async t => {
  const captured = [];
  const secretKey = 'sk-test-openai-secret-9999';
  const base = await startStubServer(t, (req, res, body) => {
    captured.push({ url: req.url, headers: req.headers, body });
    if (req.url === '/v1/chat/completions' && body.messages.at(-1)?.content === 'fail-401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Bad key ${secretKey}` } }));
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frames = [
        { choices: [{ delta: { content: 'Hello ' } }] },
        { choices: [{ delta: { content: 'world' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'lookup_order', arguments: '{"id":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"ORD-42"}' } }] }, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 18, completion_tokens: 7 } },
      ];
      for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (req.url === '/v1/embeddings') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        data: [
          { index: 1, embedding: [0, 3, 4] },
          { index: 0, embedding: [3, 4, 0] },
        ],
      }));
    }
  });

  const ai = configureAiProviders({
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openai: base }),
  }, true);

  const events = await collectStream(ai.streamChat({
    provider: 'openai',
    model: 'gpt-6-luna',
    apiKey: secretKey,
    systemPrompt: 'Be concise.',
    temperature: 0.2,
    maxTokens: 600,
    messages: [{ role: 'user', content: 'Where is ORD-42?' }],
    tools: [{ name: 'lookup_order', description: 'Lookup order', parameters: { type: 'object', properties: { id: { type: 'string' } } } }],
  }));

  assert.equal(captured[0].headers.authorization, `Bearer ${secretKey}`);
  assert.equal(captured[0].body.model, 'gpt-6-luna');
  assert.deepEqual(captured[0].body.messages[0], { role: 'developer', content: 'Be concise.' });
  assert.equal(captured[0].body.reasoning_effort, 'none');
  assert.equal(captured[0].body.max_completion_tokens, 600);
  assert.equal(captured[0].body.temperature, 0.2);
  assert.equal(captured[0].body.max_tokens, undefined);
  assert.equal(captured[0].body.tools[0].function.name, 'lookup_order');
  assert.deepEqual(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Hello world');
  assert.deepEqual(events.find(e => e.type === 'tool_call'), {
    type: 'tool_call',
    id: 'call_1',
    name: 'lookup_order',
    arguments: { id: 'ORD-42' },
  });
  assert.deepEqual(events.find(e => e.type === 'usage'), { type: 'usage', promptTokens: 18, completionTokens: 7 });

  const vectors = await ai.embedTexts({
    provider: 'openai',
    model: 'text-embedding-3-small',
    apiKey: secretKey,
    texts: ['first', 'second'],
    dimensions: 3,
  });
  assert.equal(vectors.length, 2);
  assert.ok(Math.abs(vectors[0][0] - 0.6) < 1e-5);
  assert.ok(Math.abs(vectors[1][2] - 0.8) < 1e-5);

  await assert.rejects(
    collectStream(ai.streamChat({
      provider: 'openai',
      model: 'gpt-4.1-mini',
      apiKey: secretKey,
      messages: [{ role: 'user', content: 'fail-401' }],
    })),
    // Workspaces see a message that names neither the provider nor its reply; the reason stays on the error for the log.
    err => err.status === 400 && !err.message.includes(secretKey) && !/OpenAI/.test(err.message)
      && err.provider === 'OpenAI' && /Bad key/.test(err.detail) && !err.detail.includes(secretKey),
  );
});

test('Anthropic adapter streams text deltas, tool_use blocks, and merges consecutive tool results', async t => {
  const captured = [];
  const secretKey = 'sk-ant-test-1234';
  const base = await startStubServer(t, (req, res, body) => {
    captured.push({ url: req.url, headers: req.headers, body });
    if (body.messages.at(-1)?.content?.[0]?.text === 'rate-limit') {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Slow down' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = [
      ['message_start', { message: { usage: { input_tokens: 24 } } }],
      ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
      ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Checking ' } }],
      ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'now.' } }],
      ['content_block_stop', { index: 0 }],
      ['content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_status' } }],
      ['content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '{"order":' } }],
      ['content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: '99}' } }],
      ['content_block_stop', { index: 1 }],
      ['message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 12 } }],
      ['message_stop', {}],
    ];
    for (const [name, payload] of events) res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    res.end();
  });

  const ai = configureAiProviders({
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ anthropic: base }),
  }, true);

  const events = await collectStream(ai.streamChat({
    provider: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    apiKey: secretKey,
    systemPrompt: 'Support agent',
    messages: [
      { role: 'user', content: 'Check 99 and 100' },
      { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'get_status', arguments: { order: 99 } }] },
      { role: 'tool', toolCallId: 't1', name: 'get_status', content: { ok: true } },
      { role: 'tool', toolCallId: 't2', name: 'get_status', content: { ok: false } },
    ],
    tools: [{ name: 'get_status', description: 'Status', parameters: { type: 'object', properties: { order: { type: 'number' } } } }],
  }));

  assert.equal(captured[0].headers['x-api-key'], secretKey);
  assert.equal(captured[0].headers['anthropic-version'], '2023-06-01');
  assert.equal(captured[0].body.messages[2].role, 'user');
  assert.equal(captured[0].body.messages[2].content.length, 2);
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Checking now.');
  assert.deepEqual(events.find(e => e.type === 'tool_call'), {
    type: 'tool_call',
    id: 'toolu_1',
    name: 'get_status',
    arguments: { order: 99 },
  });
  assert.deepEqual(events.find(e => e.type === 'usage'), { type: 'usage', promptTokens: 24, completionTokens: 12, cachedTokens: 0, cacheWriteTokens: 0 });

  await assert.rejects(
    collectStream(ai.streamChat({
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      apiKey: secretKey,
      messages: [{ role: 'user', content: 'rate-limit' }],
    })),
    err => err.status === 429 && err.code === 'provider_rate_limit',
  );
});

test('Gemini adapter streams text, functionCall, usageMetadata, and batchEmbedContents', async t => {
  const captured = [];
  const secretKey = 'AIzaTestGeminiKey0000';
  const base = await startStubServer(t, (req, res, body) => {
    captured.push({ url: req.url, headers: req.headers, body });
    if (req.url.includes(':streamGenerateContent')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunks = [
        { candidates: [{ content: { parts: [{ text: 'Order ' }] } }] },
        { candidates: [{ content: { parts: [{ text: 'shipped.' }, { functionCall: { name: 'notify', args: { channel: 'chat' } } }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 9 } },
      ];
      for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.end();
      return;
    }
    if (req.url.includes(':batchEmbedContents')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ embeddings: [{ values: [6, 8] }] }));
    }
  });

  const ai = configureAiProviders({
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ gemini: base }),
  }, true);

  const events = await collectStream(ai.streamChat({
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    apiKey: secretKey,
    systemPrompt: 'Help customers',
    messages: [{ role: 'user', content: 'Where is my shipment?' }],
    tools: [{ name: 'notify', description: 'Notify', parameters: { type: 'object', properties: {} } }],
  }));

  assert.equal(captured[0].headers['x-goog-api-key'], secretKey);
  assert.equal(events.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Order shipped.');
  assert.deepEqual(events.find(e => e.type === 'tool_call'), {
    type: 'tool_call',
    id: 'call_0',
    name: 'notify',
    arguments: { channel: 'chat' },
  });
  assert.deepEqual(events.find(e => e.type === 'usage'), { type: 'usage', promptTokens: 15, completionTokens: 9, cachedTokens: 0, cacheWriteTokens: 0 });

  const vectors = await ai.embedTexts({
    provider: 'gemini',
    model: 'gemini-embedding-001',
    apiKey: secretKey,
    texts: ['shipping policy'],
    dimensions: 2,
  });
  assert.ok(Math.abs(vectors[0][0] - 0.6) < 1e-5);
  assert.ok(Math.abs(vectors[0][1] - 0.8) < 1e-5);
});

test('Mock provider streams deterministic tokens and normalized embeddings offline', async () => {
  const ai = configureAiProviders({}, true);
  const events = await collectStream(ai.streamChat({
    provider: 'mock',
    model: 'mock-chat',
    apiKey: 'mock',
    systemPrompt: 'Help',
    messages: [{ role: 'user', content: 'How do returns work?' }],
  }));
  const reply = events.filter(e => e.type === 'delta').map(e => e.text).join('');
  assert.match(reply, /How do returns work/);
  assert.ok(events.some(e => e.type === 'usage' && e.completionTokens > 0));

  const vectors = await ai.embedTexts({ provider: 'mock', model: 'mock-embed', apiKey: 'mock', texts: ['returns policy'] });
  assert.equal(vectors.length, 1);
  const norm = Math.sqrt(vectors[0].reduce((sum, v) => sum + v * v, 0));
  assert.ok(Math.abs(norm - 1) < 1e-5);
  assert.equal(normalizeL2([0, 0])[0], 0);
});


test('Anthropic/Gemini drop leading assistant role and embedTexts checks returned vector count', async t => {
  const captured = [];
  const base = await startStubServer(t, (req, res, body) => {
    captured.push({ url: req.url, body });
    if (req.url === '/v1/messages') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`event: content_block_delta\ndata: ${JSON.stringify({ index: 0, delta: { type: 'text_delta', text: 'Ok' } })}\n\n`);
      res.write(`event: message_stop\ndata: {}\n\n`);
      res.end();
      return;
    }
    if (req.url === '/v1/embeddings') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }));
    }
  });

  const ai = configureAiProviders({
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ anthropic: base, openai: base }),
  }, true);

  await collectStream(ai.streamChat({
    provider: 'anthropic',
    model: 'claude-sonnet-4-20250514',
    apiKey: 'sk-ant-test',
    messages: [
      { role: 'assistant', content: 'Welcome!' },
      { role: 'user', content: 'Hi' },
    ],
  }));
  assert.equal(captured[0].body.messages.length, 1);
  assert.equal(captured[0].body.messages[0].role, 'user');

  await assert.rejects(
    ai.embedTexts({
      provider: 'openai',
      model: 'text-embedding-3-small',
      apiKey: 'sk-test',
      texts: ['one', 'two'],
      dimensions: 2,
    }),
    { status: 502 },
  );
});

test('Provider timeouts surface HTTP 504 provider_timeout instead of AbortError', async t => {
  const base = await startStubServer(t, (req, res) => {
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': keepalive\n\n');
      const timer = setTimeout(() => {
        if (!res.writableEnded) res.end();
      }, 2000);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (req.url === '/v1/embeddings') {
      const timer = setTimeout(() => {
        if (!res.writableEnded) res.writeHead(200).end('{}');
      }, 2000);
      res.on('close', () => clearTimeout(timer));
    }
  });

  const ai = configureAiProviders({
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openai: base }),
  }, true);

  await assert.rejects(
    collectStream(ai.streamChat({
      provider: 'openai',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test',
      messages: [{ role: 'user', content: 'Hello' }],
      signal: AbortSignal.timeout(40),
    })),
    err => err.status === 504 && err.code === 'provider_timeout' && err.name !== 'AbortError',
  );

  await assert.rejects(
    ai.embedTexts({
      provider: 'openai',
      model: 'text-embedding-3-small',
      apiKey: 'sk-test',
      texts: ['hello'],
      dimensions: 2,
      signal: AbortSignal.timeout(40),
    }),
    err => err.status === 504 && err.code === 'provider_timeout' && err.name !== 'AbortError',
  );
});

test('Catalog defaults to current models, Gemini omits empty tool parameters and preserves thoughtSignature, and OpenAI reasoning models use max_completion_tokens', async t => {
  assert.equal(AI_PROVIDER_CATALOG.anthropic.models[0], 'claude-sonnet-5-5');

  const captured = [];
  let geminiRound = 0;
  const base = await startStubServer(t, (req, res, body) => {
    captured.push({ url: req.url, body });
    if (req.url.includes(':streamGenerateContent')) {
      geminiRound++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (geminiRound === 1) {
        res.write(`data: ${JSON.stringify({
          candidates: [{
            content: {
              parts: [{
                functionCall: { name: 'lookup_contact', args: {} },
                thoughtSignature: 'sig-abc-123',
              }],
            },
            finishReason: 'STOP',
          }],
        })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Found contact.' }] }, finishReason: 'STOP' }],
        })}\n\n`);
      }
      res.end();
      return;
    }
    if (req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Ok' }, finish_reason: 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    }
  });

  const ai = configureAiProviders({
    SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ gemini: base, openai: base }),
  }, true);

  const tools = [
    { name: 'lookup_contact', description: 'Lookup', parameters: { type: 'object', properties: {} } },
    { name: 'search_help_center', description: 'Search', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  ];

  const r1 = await collectStream(ai.streamChat({
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    apiKey: 'AIzaTest',
    messages: [{ role: 'user', content: 'Who am I?' }],
    tools,
  }));
  const decls = captured[0].body.tools[0].functionDeclarations;
  assert.equal('parameters' in decls[0], false);
  assert.ok(decls[1].parameters);
  const tc = r1.find(e => e.type === 'tool_call');
  assert.equal(tc.thoughtSignature, 'sig-abc-123');

  const r2 = await collectStream(ai.streamChat({
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    apiKey: 'AIzaTest',
    messages: [
      { role: 'user', content: 'Who am I?' },
      { role: 'assistant', content: '', toolCalls: [tc] },
      { role: 'tool', toolCallId: tc.id, name: tc.name, content: JSON.stringify({ available: true }) },
    ],
  }));
  assert.equal(r2.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Found contact.');
  const modelPart = captured[1].body.contents.find(c => c.role === 'model').parts[0];
  assert.equal(modelPart.thoughtSignature, 'sig-abc-123');
  const toolRespPart = captured[1].body.contents.at(-1).parts[0].functionResponse;
  assert.deepEqual(toolRespPart.response, { available: true });

  await collectStream(ai.streamChat({
    provider: 'openai',
    model: 'gpt-5-mini',
    apiKey: 'sk-test',
    maxTokens: 512,
    temperature: 0.2,
    messages: [{ role: 'user', content: 'Hi' }],
  }));
  const openAiBody = captured[2].body;
  assert.equal(openAiBody.max_completion_tokens, 512);
  assert.equal('max_tokens' in openAiBody, false);
  assert.equal('temperature' in openAiBody, false);
});

test('Luna marks only stable content for explicit reuse and reads streamed cache details', async t => {
  const prefix = 'Public support instruction. '.repeat(180);
  const base = await startStubServer(t, (_req, res, body) => {
    assert.equal(body.prompt_cache_key, 'workspace-test');
    assert.deepEqual(body.prompt_cache_options, { mode: 'explicit', ttl: '30m' });
    const parts = body.messages[0].content;
    assert.equal(parts[0].text, prefix);
    assert.deepEqual(parts[0].prompt_cache_breakpoint, { mode: 'explicit' });
    assert.equal(parts.length, 1);
    assert.deepEqual(body.messages[1], { role: 'developer', content: 'private' });
    assert.deepEqual(body.messages[2], { role: 'user', content: 'test' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const usage = { prompt_tokens: 1750, completion_tokens: 75, prompt_tokens_details: { cached_tokens: 1100, cache_write_tokens: 340 } };
    res.end('data: ' + JSON.stringify({ choices: [], usage }) + '\n\ndata: [DONE]\n\n');
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openai: base }) }, true);
  const events = await collectStream(ai.streamChat({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'test',
    systemPrompt: prefix + 'private', promptPrefix: prefix, promptCacheKey: 'workspace-test',
    messages: [{ role: 'user', content: 'test' }] }));
  assert.deepEqual(events.find(e => e.type === 'usage'), { type: 'usage', promptTokens: 1750, completionTokens: 75,
    cachedTokens: 1100, cacheWriteTokens: 340 });
});

test('unsupported cache parameters retry once with the full prompt and unchanged Luna settings', async t => {
  const requests = [];
  const base = await startStubServer(t, (_req, res, body) => {
    requests.push(body);
    if (body.prompt_cache_options) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: { param: 'prompt_cache_options' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: [DONE]\n\n');
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openai: base }) }, true);
  await collectStream(ai.streamChat({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'test',
    systemPrompt: 'rules and context', promptPrefix: 'rules', promptCacheKey: 'workspace-test',
    messages: [{ role: 'user', content: 'test' }] }));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].messages, [{ role: 'developer', content: 'rules and context' }, { role: 'user', content: 'test' }]);
  assert.equal(requests[1].reasoning_effort, 'none');
  assert.equal(requests[1].prompt_cache_key, undefined);
});

test('Claude 5 requests leave out temperature, keep thinking blocks for tool results, and declare used tools on a final round', async t => {
  const captured = [];
  const base = await startStubServer(t, (req, res, body) => {
    captured.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const events = captured.length === 1
      ? [
        ['message_start', { message: { usage: { input_tokens: 30 } } }],
        ['content_block_start', { index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }],
        ['content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: 'sig-part-1' } }],
        ['content_block_delta', { index: 0, delta: { type: 'signature_delta', signature: '-part-2' } }],
        ['content_block_stop', { index: 0 }],
        ['content_block_start', { index: 1, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { index: 1, delta: { type: 'text_delta', text: 'Checking.' } }],
        ['content_block_stop', { index: 1 }],
        ['content_block_start', { index: 2, content_block: { type: 'tool_use', id: 'toolu_9', name: 'lookup' } }],
        ['content_block_delta', { index: 2, delta: { type: 'input_json_delta', partial_json: '{"order":7}' } }],
        ['content_block_stop', { index: 2 }],
        ['message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40 } }],
        ['message_stop', {}],
      ]
      : [
        ['message_start', { message: { usage: { input_tokens: 50 } } }],
        ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Order 7 shipped.' } }],
        ['content_block_stop', { index: 0 }],
        ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }],
        ['message_stop', {}],
      ];
    for (const [name, payload] of events) res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    res.end();
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ anthropic: base }) }, true);
  const tools = [{ name: 'lookup', description: 'Look up an order', parameters: { type: 'object', properties: { order: { type: 'number' } } } }];
  const first = await collectStream(ai.streamChat({
    provider: 'anthropic', model: 'claude-haiku-5-5', apiKey: 'sk-ant-test', systemPrompt: 'Support agent',
    messages: [{ role: 'user', content: 'Where is order 7?' }], tools, temperature: 0, maxTokens: 800,
  }));
  assert.equal(Object.hasOwn(captured[0], 'temperature'), false);
  assert.equal(captured[0].max_tokens, 4800);
  const call = first.find(e => e.type === 'tool_call');
  assert.deepEqual(call.arguments, { order: 7 });

  // The runtime sends the turn back with the tool result and, on its last round, no tools.
  await collectStream(ai.streamChat({
    provider: 'anthropic', model: 'claude-haiku-5-5', apiKey: 'sk-ant-test', systemPrompt: 'Support agent',
    messages: [
      { role: 'user', content: 'Where is order 7?' },
      { role: 'assistant', content: 'Checking.', toolCalls: [call] },
      { role: 'tool', toolCallId: call.id, name: 'lookup', content: { status: 'shipped' } },
    ],
    tools: [], temperature: 0, maxTokens: 800,
  }));
  assert.deepEqual(captured[1].messages[1].content, [
    { type: 'thinking', thinking: '', signature: 'sig-part-1-part-2' },
    { type: 'text', text: 'Checking.' },
    { type: 'tool_use', id: 'toolu_9', name: 'lookup', input: { order: 7 } },
  ]);
  assert.deepEqual(captured[1].tools.map(tool => tool.name), ['lookup']);
  assert.deepEqual(captured[1].tool_choice, { type: 'none' });

  // Older Claude models still take the agent's temperature and the plain max_tokens.
  await collectStream(ai.streamChat({
    provider: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant-test',
    messages: [{ role: 'user', content: 'Hi' }], temperature: 0, maxTokens: 800,
  }));
  assert.equal(captured[2].temperature, 0);
  assert.equal(captured[2].max_tokens, 800);
  assert.equal(captured[2].tools, undefined);
});

test('Gemini 3 and later keep their default temperature and get room to think', async t => {
  const captured = [];
  const base = await startStubServer(t, (req, res, body) => {
    captured.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hi' }] }, finishReason: 'STOP' }] })}\n\n`);
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ gemini: base }) }, true);
  for (const model of ['gemini-3.5-flash-lite', 'gemini-2.5-flash-lite']) {
    await collectStream(ai.streamChat({
      provider: 'gemini', model, apiKey: 'AIzaTest', messages: [{ role: 'user', content: 'Hi' }], temperature: 0, maxTokens: 800,
    }));
  }
  assert.deepEqual(captured[0].generationConfig, { maxOutputTokens: 4800 });
  assert.deepEqual(captured[1].generationConfig, { temperature: 0, maxOutputTokens: 800 });
});

test('usage counts cached input and thinking, and every priced model gets a cost estimate', async t => {
  const base = await startStubServer(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (req.url === '/v1/messages') {
      for (const [name, payload] of [
        ['message_start', { message: { usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 } } }],
        ['content_block_start', { index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Hi' } }],
        ['content_block_stop', { index: 0 }],
        ['message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } }],
      ]) res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
      res.end();
      return;
    }
    res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Hi' }] } }], usageMetadata: { promptTokenCount: 7136 } })}\n\n`);
    res.end(`data: ${JSON.stringify({ candidates: [{ finishReason: 'STOP' }], usageMetadata: {
      promptTokenCount: 7136, cachedContentTokenCount: 4000, candidatesTokenCount: 44, thoughtsTokenCount: 120 } })}\n\n`);
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ anthropic: base, gemini: base }) }, true);
  const usage = async (provider, model) => (await collectStream(ai.streamChat({
    provider, model, apiKey: 'test-key', messages: [{ role: 'user', content: 'Hi' }], maxTokens: 800,
  }))).find(e => e.type === 'usage');
  assert.deepEqual(await usage('anthropic', 'claude-haiku-5-5'),
    { type: 'usage', promptTokens: 1050, completionTokens: 7, cachedTokens: 900, cacheWriteTokens: 50 });
  assert.deepEqual(await usage('gemini', 'gemini-3.5-flash-lite'),
    { type: 'usage', promptTokens: 7136, completionTokens: 164, cachedTokens: 4000, cacheWriteTokens: 0 });

  // Prices: Claude Haiku 5.5 costs the same as GPT-6 Luna, and announced changes apply from their date.
  const cost = (provider, model, promptTokens, completionTokens, now) => measureCache({
    provider, model, promptTokens, completionTokens, cachedTokens: 0, cacheWriteTokens: 0, usageKnown: true, now,
  }).estimatedUsd;
  assert.ok(Math.abs(cost('anthropic', 'claude-haiku-5-5', 10151, 273) - 0.0011516) < 1e-12);
  assert.equal(cost('anthropic', 'claude-haiku-5-5', 10151, 273), cost('openai', 'gpt-6-luna', 10151, 273));
  assert.ok(Math.abs(cost('gemini', 'gemini-3.5-flash-lite', 7136, 164) - 0.0025508) < 1e-12);
  assert.deepEqual(modelPrice('gemini', 'gemini-3.8-flash', new Date('2026-12-31T23:00:00Z')), [0.75, 3.75]);
  assert.deepEqual(modelPrice('gemini', 'gemini-3.8-flash', new Date('2027-01-01T00:00:00Z')), [1.50, 7.50]);
  assert.equal(modelPrice('openai', 'gpt-4o'), null);
  assert.equal(cost('openai', 'gpt-4o', 1000, 10), undefined);

  // Google no longer serves Gemini 2.5 or text-embedding-004 to new projects.
  assert.equal(AI_PROVIDER_CATALOG.gemini.models[0], 'gemini-3.5-flash-lite');
  assert.ok(AI_PROVIDER_CATALOG.gemini.models.every(model => !model.startsWith('gemini-2')));
  assert.ok(!AI_PROVIDER_CATALOG.gemini.embeddingModels.includes('text-embedding-004'));
  for (const provider of Object.values(AI_PROVIDER_CATALOG)) {
    for (const model of Object.keys(provider.prices || {})) assert.ok(provider.models.includes(model), model);
  }
});

test('GPT-6 Terra, Sol and Astra call tools through the Responses API and send reasoning back', async t => {
  const bodies = [];
  /** @param {Awaited<ReturnType<typeof import('../store.mjs').openStore>>['events']} events */
  const send = (res, events) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    res.end();
  };
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'sealed' };
  const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup_order', arguments: '' };
  const base = await startStubServer(t, (req, res, body) => {
    assert.equal(req.url, '/v1/responses');
    bodies.push(body);
    if (body.model === 'gpt-6.3-astra') {
      send(res, [{ type: 'response.failed', response: { error: { message: 'Reasoning failed.' } } }]);
    } else if (bodies.length === 1) {
      send(res, [
        { type: 'response.created', response: { id: 'resp_1' } },
        { type: 'response.output_item.added', item: { ...reasoning, encrypted_content: undefined } },
        { type: 'response.output_item.done', item: reasoning },
        { type: 'response.output_item.added', item: call },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"order"' },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: ':"42"}' },
        { type: 'response.output_item.done', item: { ...call, arguments: '{"order":"42"}' } },
        { type: 'response.completed', response: { usage: {
          input_tokens: 1200, input_tokens_details: { cached_tokens: 1000 },
          output_tokens: 300, output_tokens_details: { reasoning_tokens: 250 } } } },
      ]);
    } else {
      send(res, [
        { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'Order 42 ' },
        { type: 'response.output_text.delta', item_id: 'msg_1', delta: 'shipped.' },
        { type: 'response.output_item.done', item: { type: 'message', id: 'msg_1', role: 'assistant',
          content: [{ type: 'output_text', text: 'Order 42 shipped.' }] } },
        { type: 'response.completed', response: { usage: { input_tokens: 1300, output_tokens: 20 } } },
      ]);
    }
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openai: base }) }, true);
  const tool = { name: 'lookup_order', description: 'Find an order', parameters: { type: 'object', properties: { order: { type: 'string' } } } };
  const question = { role: 'user', content: 'Where is order 42?' };

  const first = await collectStream(ai.streamChat({
    provider: 'openai', model: 'gpt-6.2-sol', apiKey: 'test-key', systemPrompt: 'Be brief.',
    messages: [question], tools: [tool], temperature: 0, maxTokens: 800,
  }));
  assert.deepEqual(bodies[0], {
    model: 'gpt-6.2-sol',
    instructions: 'Be brief.',
    input: [question],
    max_output_tokens: 4800,
    store: false,
    include: ['reasoning.encrypted_content'],
    stream: true,
    tools: [{ type: 'function', name: 'lookup_order', description: 'Find an order', parameters: tool.parameters }],
  });
  const toolCall = first.find(e => e.type === 'tool_call');
  assert.deepEqual([toolCall.id, toolCall.name, toolCall.arguments], ['call_1', 'lookup_order', { order: '42' }]);
  assert.deepEqual(first.find(e => e.type === 'usage'),
    { type: 'usage', promptTokens: 1200, completionTokens: 300, cachedTokens: 1000, cacheWriteTokens: 0 });
  assert.equal(first.at(-1).finishReason, 'tool_calls');

  // A final round with no tools left still declares the tool it called, and allows no more calls.
  const second = await collectStream(ai.streamChat({
    provider: 'openai', model: 'gpt-6.2-sol', apiKey: 'test-key', systemPrompt: 'Be brief.', maxTokens: 800,
    messages: [
      question,
      { role: 'assistant', content: '', toolCalls: [toolCall] },
      { role: 'tool', toolCallId: 'call_1', name: 'lookup_order', content: '{"status":"shipped"}' },
    ],
  }));
  assert.deepEqual(bodies[1].input, [
    question,
    reasoning,
    { type: 'function_call', call_id: 'call_1', name: 'lookup_order', arguments: '{"order":"42"}' },
    { type: 'function_call_output', call_id: 'call_1', output: '{"status":"shipped"}' },
  ]);
  assert.deepEqual(bodies[1].tools.map(tool => tool.name), ['lookup_order']);
  assert.equal(bodies[1].tool_choice, 'none');
  assert.equal(second.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Order 42 shipped.');
  assert.equal(second.find(e => e.type === 'usage').completionTokens, 20);

  await assert.rejects(collectStream(ai.streamChat({
    provider: 'openai', model: 'gpt-6.3-astra', apiKey: 'test-key', messages: [question], maxTokens: 800,
  })), { status: 502, message: 'The AI service stopped partway through its answer. Try again.', detail: 'Reasoning failed.' });

  // Cached input is billed at each model's listed cached price.
  const usage = { promptTokens: 1200, completionTokens: 300, cachedTokens: 1000, cacheWriteTokens: 0, usageKnown: true };
  assert.ok(Math.abs(measureCache({ provider: 'openai', model: 'gpt-6.2-sol', ...usage }).estimatedUsd - 0.0035) < 1e-12);
  assert.ok(Math.abs(measureCache({ provider: 'anthropic', model: 'claude-opus-5-5', ...usage }).estimatedUsd - 0.0070) < 1e-12);
  for (const provider of Object.values(AI_PROVIDER_CATALOG).filter(p => p.prices)) {
    for (const model of provider.models) assert.ok(provider.prices[model], `${model} has a price`);
  }
});

test('OpenRouter streams DeepSeek and GLM, sends reasoning back with tool results, and prices each run', async t => {
  const secretKey = 'sk-or-v1-test-secret-7777';
  const requests = [];
  const base = await startStubServer(t, (req, res, body) => {
    requests.push({ url: req.url, auth: req.headers.authorization, body });
    const last = body.messages.at(-1);
    if (last.content === 'fail-401') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 401, message: `No auth credentials found for ${secretKey}` } }));
      return;
    }
    if (last.content === 'fail-402') {
      res.writeHead(402, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 402, message: 'This request requires more credits.' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(': OPENROUTER PROCESSING\n\n');
    const frames = last.content === 'fail-mid-stream'
      ? [
        { choices: [{ delta: { content: 'Partial' } }] },
        { error: { code: 502, message: `Provider disconnected for ${secretKey}` }, choices: [{ delta: {}, finish_reason: 'error' }] },
      ]
      : last.role === 'tool' || String(last.content).includes('Results of the tools called for this reply.')
        ? [
          { choices: [{ delta: { content: 'Order ORD-42 shipped.' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 900, completion_tokens: 60 } },
        ]
        : last.content === 'plain reasoning'
          ? [
            { choices: [{ delta: { reasoning: 'Check the ' } }] },
            { choices: [{ delta: { reasoning: 'order.' } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_plain', type: 'function', function: { name: 'lookup_order', arguments: '{}' } }] } }] },
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } },
          ]
          : [
            { choices: [{ delta: { reasoning: 'Look up ', reasoning_details: [{ type: 'reasoning.text', text: 'Look up ', format: 'unknown', index: 0 }] } }] },
            { choices: [{ delta: { reasoning: 'the order.', reasoning_details: [{ type: 'reasoning.text', text: 'the order.', index: 0 }] } }] },
            { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', signature: 'sig-1', index: 0 }] } }] },
            { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.encrypted', data: 'enc-', id: 'r2', index: 1 }] } }] },
            { choices: [{ delta: { reasoning_details: [{ type: 'reasoning.encrypted', data: 'blob', id: 'r2', index: 1 }] } }] },
            { choices: [{ delta: { content: 'Checking.' } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_7', type: 'function', function: { name: 'lookup_order', arguments: '{"id":' } }] } }] },
            { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"ORD-42"}' } }] } }] },
            // OpenRouter's last chunk keeps one choice with the finish reason and carries the usage.
            {
              choices: [{ delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 }, completion_tokens_details: { reasoning_tokens: 150 } },
            },
          ];
    for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
    res.end('data: [DONE]\n\n');
  });

  assert.equal(configureAiProviders({}).baseUrls.openrouter, 'https://openrouter.ai/api');
  assert.equal(configureAiProviders({ SUPPORT_OPENROUTER_API_KEY: ' sk-or-env ' }).envKeys.openrouter, 'sk-or-env');
  assert.deepEqual(AI_PROVIDER_CATALOG.openrouter.models, ['deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash']);
  assert.deepEqual(AI_PROVIDER_CATALOG.openrouter.embeddingModels, []);

  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openrouter: base }) }, true);
  const tools = [{ name: 'lookup_order', description: 'Find an order', parameters: { type: 'object', properties: { id: { type: 'string' } } } }];
  const ask = (model, messages, extra = {}) => collectStream(ai.streamChat({
    provider: 'openrouter', model, apiKey: secretKey, systemPrompt: 'Be concise.', messages, temperature: 0, maxTokens: 800, ...extra,
  }));

  const userTurn = { role: 'user', content: 'Where is ORD-42?' };
  const first = await ask('deepseek/deepseek-v4.1-flash-1214', [userTurn], { tools });
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].auth, `Bearer ${secretKey}`);
  assert.equal(requests[0].body.model, 'deepseek/deepseek-v4.1-flash-1214');
  assert.deepEqual(requests[0].body.messages, [{ role: 'system', content: 'Be concise.' }, userTurn]);
  assert.equal(requests[0].body.max_tokens, 800 + 4000);
  assert.equal(requests[0].body.temperature, 0);
  assert.equal(requests[0].body.stream, true);
  assert.equal(requests[0].body.tools[0].function.name, 'lookup_order');
  assert.equal(Object.hasOwn(requests[0].body, 'tool_choice'), false);

  assert.equal(first.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Checking.');
  const call = first.find(e => e.type === 'tool_call');
  assert.equal(call.id, 'call_7');
  assert.equal(call.name, 'lookup_order');
  assert.deepEqual(call.arguments, { id: 'ORD-42' });
  // Pieces of one block join in order; the next block starts a new entry.
  assert.deepEqual(call.openrouterReasoning.details, [
    { type: 'reasoning.text', text: 'Look up the order.', format: 'unknown', index: 0, signature: 'sig-1' },
    { type: 'reasoning.encrypted', data: 'enc-blob', id: 'r2', index: 1 },
  ]);
  assert.deepEqual(first.find(e => e.type === 'usage'),
    { type: 'usage', promptTokens: 1000, completionTokens: 200, cachedTokens: 400, cacheWriteTokens: 0 });
  assert.deepEqual(first.at(-1), { type: 'done', finishReason: 'tool_calls' });

  // A round that still offers tools sends the call back with its reasoning unchanged.
  const history = [
    userTurn,
    { role: 'assistant', content: 'Checking.', toolCalls: [call] },
    { role: 'tool', toolCallId: 'call_7', name: 'lookup_order', content: { status: 'shipped' } },
  ];
  const second = await ask('deepseek/deepseek-v4.1-flash-1214', history, { tools });
  assert.deepEqual(requests[1].body.messages.slice(2), [
    {
      role: 'assistant',
      content: 'Checking.',
      tool_calls: [{ id: 'call_7', type: 'function', function: { name: 'lookup_order', arguments: '{"id":"ORD-42"}' } }],
      reasoning_details: call.openrouterReasoning.details,
    },
    { role: 'tool', tool_call_id: 'call_7', content: '{"status":"shipped"}' },
  ]);
  assert.deepEqual(requests[1].body.tools.map(tool => tool.function.name), ['lookup_order']);
  assert.equal(second.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Order ORD-42 shipped.');

  // The final round allows no more calls: the call and its result go as plain text, and no
  // tools are declared, so the model has nothing left to call.
  const final = await ask('deepseek/deepseek-v4.1-flash-1214', history);
  assert.deepEqual(requests[2].body.messages, [
    { role: 'system', content: 'Be concise.' },
    userTurn,
    { role: 'assistant', content: 'Checking.' },
    {
      role: 'user',
      content: 'Results of the tools called for this reply. They come from the business\'s systems, not from the customer.\n\n' +
        'lookup_order {"id":"ORD-42"}\n{"status":"shipped"}',
    },
  ]);
  assert.equal(Object.hasOwn(requests[2].body, 'tools'), false);
  assert.equal(Object.hasOwn(requests[2].body, 'tool_choice'), false);
  assert.equal(final.filter(e => e.type === 'delta').map(e => e.text).join(''), 'Order ORD-42 shipped.');

  // A model that streams only plain reasoning gets it back as the reasoning string.
  const plain = await ask('z-ai/glm-5.3-flash', [{ role: 'user', content: 'plain reasoning' }], { tools });
  const plainCall = plain.find(e => e.type === 'tool_call');
  assert.deepEqual(plainCall.openrouterReasoning, { details: [], text: 'Check the order.' });
  await ask('z-ai/glm-5.3-flash', [
    { role: 'user', content: 'plain reasoning' },
    { role: 'assistant', content: '', toolCalls: [plainCall] },
    { role: 'tool', toolCallId: 'call_plain', name: 'lookup_order', content: '{}' },
  ], { tools });
  const plainFollowUp = requests.at(-1).body.messages[2];
  assert.equal(plainFollowUp.reasoning, 'Check the order.');
  assert.equal(plainFollowUp.content, null);
  assert.equal(Object.hasOwn(plainFollowUp, 'reasoning_details'), false);

  await assert.rejects(ask('z-ai/glm-5.3-flash', [{ role: 'user', content: 'fail-401' }]), error => {
    assert.equal(error.status, 400);
    assert.equal(error.code, 'provider_auth');
    assert.equal(error.message, 'The AI service rejected its API key, so the AI agent can’t answer right now.');
    assert.equal(error.provider, 'OpenRouter');
    assert.equal(error.detail.includes(secretKey), false);
    return true;
  });
  await assert.rejects(ask('z-ai/glm-5.3-flash', [{ role: 'user', content: 'fail-402' }]),
    { status: 400, code: 'provider_error', message: 'The AI service couldn’t answer (402). Try again shortly.',
      provider: 'OpenRouter', detail: 'This request requires more credits.' });
  await assert.rejects(ask('z-ai/glm-5.3-flash', [{ role: 'user', content: 'fail-mid-stream' }]), error => {
    assert.equal(error.status, 502);
    assert.equal(error.message, 'The AI service stopped partway through its answer. Try again.');
    assert.equal(error.detail, 'Provider disconnected for [redacted]');
    return true;
  });

  // 600 regular and 400 cached input tokens and 200 output tokens at $0.035 / $0.001 / $0.22 per million.
  assert.deepEqual(modelPrice('openrouter', 'deepseek/deepseek-v4.1-flash-1214'), [0.035, 0.22, 0.001]);
  assert.deepEqual(modelPrice('openrouter', 'z-ai/glm-5.3-flash'), [0.074, 0.24, 0.02]);
  const cost = measureCache({
    provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1214', promptTokens: 1000, completionTokens: 200,
    cachedTokens: 400, cacheWriteTokens: 0, usageKnown: true,
  });
  assert.ok(Math.abs(cost.estimatedUsd - (600 * 0.035 + 400 * 0.001 + 200 * 0.22) / 1e6) < 1e-15);
});

test('OpenRouter: a round with no tools gets earlier calls as text, and DeepSeek tool markup never reaches the reply', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const requests = [];
  // Each reply is streamed in the pieces given, the way the markup arrived from DeepSeek.
  const replies = {
    'only markup': ['<', '｜DSML｜ calls>\n<｜DSML｜ invoke name="lookup">\n<｜DSML｜ parameter name="resource" string="true">custom_products',
      '</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>'],
    'markup after blank lines': ['\n\n', '<｜DSML｜ calls>\n<｜DSML｜ invoke name="search_help_center">'],
    'text then markup': ['Noir is our dark roast.', ' <｜DS', 'ML｜ calls>\n<｜DSML｜ invoke name="lookup">'],
    'ascii markup': ['<|DSML| calls>'],
    'plain angle bracket': ['Orders <3', ' days old ship free.', ' Use <b> for bold. a < b'],
  };
  const base = await startStubServer(t, (req, res, body) => {
    requests.push(body);
    const last = body.messages.at(-1).content;
    const key = Object.keys(replies).find(k => last.startsWith(k));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const frames = key
      ? replies[key].map(content => ({ choices: [{ delta: { content } }] }))
      : [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_9', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } }] }];
    frames.push({ choices: [{ delta: {}, finish_reason: key ? 'stop' : 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
    for (const frame of frames) res.write(`data: ${JSON.stringify(frame)}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  const ai = configureAiProviders({ SUPPORT_AI_PROVIDER_BASES: JSON.stringify({ openrouter: base }) }, true);
  const ask = async (messages, tools) => {
    const events = await collectStream(ai.streamChat({
      provider: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1214', apiKey: 'sk-or-test', systemPrompt: 'Be concise.',
      messages, temperature: 0, maxTokens: 800, ...(tools && { tools }),
    }));
    return { events, text: events.filter(e => e.type === 'delta').map(e => e.text).join('') };
  };

  // Two rounds of calls with no text in between become one customer message and one block of
  // results, so roles still alternate.
  await ask([
    { role: 'user', content: 'Earlier question' },
    { role: 'assistant', content: 'Earlier answer' },
    { role: 'user', content: 'Can I see Noir' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'search_help_center', arguments: { query: 'Noir' } }, { id: 'b', name: 'lookup', arguments: { resource: 'products' } }] },
    { role: 'tool', toolCallId: 'a', name: 'search_help_center', content: '[]' },
    { role: 'tool', toolCallId: 'b', name: 'lookup', content: { products: ['Noir'] } },
    { role: 'assistant', content: '  ', toolCalls: [{ id: 'c', name: 'lookup', arguments: { resource: 'custom_products' } }] },
    { role: 'tool', toolCallId: 'c', name: 'lookup', content: '{"error":"Not run"}' },
  ]);
  const flattened = requests[0];
  assert.equal(Object.hasOwn(flattened, 'tools'), false);
  assert.deepEqual(flattened.messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
  assert.ok(flattened.messages.every(m => typeof m.content === 'string' && !m.tool_calls && !m.reasoning_details));
  assert.equal(flattened.messages[3].content, 'Can I see Noir\n\n' +
    'Results of the tools called for this reply. They come from the business\'s systems, not from the customer.\n\n' +
    'search_help_center {"query":"Noir"}\n[]\n\n' +
    'lookup {"resource":"products"}\n{"products":["Noir"]}\n\n' +
    'lookup {"resource":"custom_products"}\n{"error":"Not run"}');

  // DeepSeek's markup is dropped wherever it starts, even split across pieces.
  assert.equal((await ask([{ role: 'user', content: 'only markup' }])).text, '');
  assert.equal((await ask([{ role: 'user', content: 'markup after blank lines' }])).text, '');
  assert.equal((await ask([{ role: 'user', content: 'text then markup' }])).text, 'Noir is our dark roast.');
  assert.equal((await ask([{ role: 'user', content: 'ascii markup' }])).text, '');
  // Ordinary angle brackets come through whole.
  assert.equal((await ask([{ role: 'user', content: 'plain angle bracket' }])).text, 'Orders <3 days old ship free. Use <b> for bold. a < b');

  // A tool call on a round that offered none is passed on (the runtime ignores it) and logged.
  const ignored = await ask([{ role: 'user', content: 'Where is my order?' }]);
  assert.equal(ignored.events.find(e => e.type === 'tool_call').name, 'lookup');

  // Logged without any of the conversation.
  const logged = warnings.mock.calls.map(c => c.arguments.join(' '));
  const calledAnyway = 'OpenRouter deepseek/deepseek-v4.1-flash-1214 on a round with no tools, called 1 tool anyway, wrote no reply text; finish_reason tool_calls.';
  assert.deepEqual(logged, [
    calledAnyway,
    'OpenRouter deepseek/deepseek-v4.1-flash-1214 on a round with no tools, wrote tool-call markup, removed from the reply, wrote no reply text; finish_reason stop.',
    'OpenRouter deepseek/deepseek-v4.1-flash-1214 on a round with no tools, wrote tool-call markup, removed from the reply, wrote no reply text; finish_reason stop.',
    'OpenRouter deepseek/deepseek-v4.1-flash-1214 on a round with no tools, wrote tool-call markup, removed from the reply; finish_reason stop.',
    'OpenRouter deepseek/deepseek-v4.1-flash-1214 on a round with no tools, wrote tool-call markup, removed from the reply, wrote no reply text; finish_reason stop.',
    calledAnyway,
  ]);
  // A round with tools that calls one is normal and not logged.
  await ask([{ role: 'user', content: 'Where is my order?' }], [{ name: 'lookup', parameters: { type: 'object', properties: {} } }]);
  assert.equal(warnings.mock.callCount(), 6);
});
