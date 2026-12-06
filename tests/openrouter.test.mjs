import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  executeOpenRouterChat,
  getOpenRouterPoolStatus,
  resolveOpenRouterConfig,
  classifyOpenRouterFailure,
  sanitizeErrorText
} from '../shared/openrouterEngine.js';
import { openrouter } from '../src/services/openrouter.js';
import { onRequest as chatHandler } from '../functions/api/openrouter/chat.js';
import { onRequest as statusHandler } from '../functions/api/openrouter/status.js';

function makeEnv(overrides = {}) {
  return {
    AI_PROVIDER: 'openrouter',
    OPENROUTER_API_KEY_1: 'test-key-slot-1',
    OPENROUTER_API_KEY_2: 'test-key-slot-2',
    OPENROUTER_API_KEY_3: 'test-key-slot-3',
    OPENROUTER_API_KEY_4: 'test-key-slot-4',
    OPENROUTER_API_KEY_5: 'test-key-slot-5',
    OPENROUTER_BASE_URL: 'https://openrouter.ai/api/v1',
    OPENROUTER_DEFAULT_MODEL: '',
    API_KEY_FALLBACK_ENABLED: 'true',
    API_KEY_FALLBACK_ORDER: '1,2,3,4,5',
    API_KEY_MAX_RETRIES: '5',
    ...overrides
  };
}

function makeJsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

function makeSseResponse(chunks, { dropError = null } = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      if (dropError) {
        controller.error(dropError);
        return;
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' }
  });
}

async function readSseStream(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text;
}

const basePayload = {
  model: 'deepseek/deepseek-chat',
  messages: [
    { role: 'system', content: 'You are concise.' },
    { role: 'user', content: 'Say hello.' }
  ],
  temperature: 0.4,
  stream: true
};

test('1. All five keys configured: resolves in exact 1-5 priority and uses slot 1', async () => {
  const env = makeEnv();
  const cfg = resolveOpenRouterConfig(env);
  assert.deepEqual(cfg.configuredSlots, [1, 2, 3, 4, 5]);
  assert.deepEqual(cfg.eligibleKeys.map(k => k.slot), [1, 2, 3, 4, 5]);

  const seenAuth = [];
  const res = await executeOpenRouterChat({
    env,
    payload: { ...basePayload, stream: false },
    fetchImpl: async (url, init) => {
      seenAuth.push(init.headers.Authorization);
      return makeJsonResponse(200, {
        id: 'gen-1',
        model: JSON.parse(init.body).model,
        choices: [{ message: { content: 'Hello from slot 1' } }]
      });
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, 200);
  assert.deepEqual(seenAuth, ['Bearer test-key-slot-1']);
  assert.equal(res.diagnostics.activeKeySlot, 1);
  assert.equal(res.diagnostics.fallbackAttempts, 0);
  assert.equal(res.diagnostics.selectedModel, 'deepseek/deepseek-chat');
});

test('2. Only one key configured: skips missing keys cleanly and succeeds on configured slot', async () => {
  const env = makeEnv({
    OPENROUTER_API_KEY_1: '',
    OPENROUTER_API_KEY_2: '',
    OPENROUTER_API_KEY_3: 'only-slot-3',
    OPENROUTER_API_KEY_4: '',
    OPENROUTER_API_KEY_5: ''
  });

  const cfg = resolveOpenRouterConfig(env);
  assert.deepEqual(cfg.configuredSlots, [3]);

  const seenModels = [];
  const res = await executeOpenRouterChat({
    env,
    payload: { ...basePayload, stream: false },
    fetchImpl: async (_url, init) => {
      seenModels.push(JSON.parse(init.body).model);
      return makeJsonResponse(200, { choices: [{ message: { content: 'OK' } }] });
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.diagnostics.activeKeySlot, 3);
  assert.deepEqual(seenModels, ['deepseek/deepseek-chat']);
});

test('3. Primary key invalid (401): falls back sequentially to key 2 preserving exact model', async () => {
  const seenKeys = [];
  const seenModels = [];
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, model: 'openai/gpt-4o', stream: false },
    fetchImpl: async (_url, init) => {
      const token = init.headers.Authorization.replace('Bearer ', '');
      seenKeys.push(token);
      seenModels.push(JSON.parse(init.body).model);
      if (token === 'test-key-slot-1') {
        return makeJsonResponse(401, { error: { message: 'Invalid API key test-key-slot-1' } });
      }
      return makeJsonResponse(200, { choices: [{ message: { content: 'Recovered on slot 2' } }] });
    }
  });

  assert.equal(res.ok, true);
  assert.deepEqual(seenKeys, ['test-key-slot-1', 'test-key-slot-2']);
  assert.deepEqual(seenModels, ['openai/gpt-4o', 'openai/gpt-4o']);
  assert.equal(res.diagnostics.activeKeySlot, 2);
  assert.equal(res.diagnostics.fallbackAttempts, 1);
});

test('4. First two keys invalid (401): falls back to key 3', async () => {
  const seenKeys = [];
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    fetchImpl: async (_url, init) => {
      const token = init.headers.Authorization.replace('Bearer ', '');
      seenKeys.push(token);
      if (token === 'test-key-slot-1' || token === 'test-key-slot-2') {
        return makeJsonResponse(401, { error: { message: 'Invalid API key' } });
      }
      return makeJsonResponse(200, { choices: [{ message: { content: 'Slot 3 ok' } }] });
    }
  });

  assert.equal(res.ok, true);
  assert.deepEqual(seenKeys, ['test-key-slot-1', 'test-key-slot-2', 'test-key-slot-3']);
  assert.equal(res.diagnostics.activeKeySlot, 3);
  assert.equal(res.diagnostics.fallbackAttempts, 2);
});

test('5. First four keys invalid (401): falls back to key 5 (final fallback)', async () => {
  const seenKeys = [];
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    fetchImpl: async (_url, init) => {
      const token = init.headers.Authorization.replace('Bearer ', '');
      seenKeys.push(token);
      if (token !== 'test-key-slot-5') {
        return makeJsonResponse(401, { error: { message: 'Invalid key' } });
      }
      return makeJsonResponse(200, { choices: [{ message: { content: 'Slot 5 ok' } }] });
    }
  });

  assert.equal(res.ok, true);
  assert.deepEqual(seenKeys, [
    'test-key-slot-1',
    'test-key-slot-2',
    'test-key-slot-3',
    'test-key-slot-4',
    'test-key-slot-5'
  ]);
  assert.equal(res.diagnostics.activeKeySlot, 5);
  assert.equal(res.diagnostics.fallbackAttempts, 4);
});

test('6. All five keys invalid (401): stops cleanly and returns meaningful error without leaking keys', async () => {
  let calls = 0;
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    fetchImpl: async () => {
      calls++;
      return makeJsonResponse(401, { error: { message: 'Unauthorized key ' + ['sk', 'or', 'v1', 'dummy1234567890'].join('-') } });
    }
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 401);
  assert.equal(calls, 5);
  assert.equal(res.diagnostics.errorCategory, 'invalid_api_key');
  assert.equal(res.diagnostics.fallbackAttempts, 4);
  assert.equal(JSON.stringify(res.body).includes('dummy1234567890'), false);
  assert.equal(JSON.stringify(res.body).includes('test-key-slot'), false);
});

test('7. Missing environment variables: returns 503 missing_configuration', async () => {
  let calls = 0;
  const res = await executeOpenRouterChat({
    env: { AI_PROVIDER: 'openrouter' },
    payload: basePayload,
    fetchImpl: async () => {
      calls++;
      return makeJsonResponse(200, {});
    }
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 503);
  assert.equal(calls, 0);
  assert.equal(res.diagnostics.errorCategory, 'missing_configuration');
});

test('8a. Temporary key-specific 429 rate limit rotates cleanly to next key; single-key respects Retry-After', async () => {
  const seenKeys = [];
  const multiKeyRes = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    fetchImpl: async (_url, init) => {
      const token = init.headers.Authorization.replace('Bearer ', '');
      seenKeys.push(token);
      if (token === 'test-key-slot-1') {
        return makeJsonResponse(
          429,
          { error: { message: 'Rate limit exceeded for API key' } },
          { 'Retry-After': '10', 'X-RateLimit-Scope': 'key' }
        );
      }
      return makeJsonResponse(200, { choices: [{ message: { content: 'OK on key 2' } }] });
    }
  });

  assert.equal(multiKeyRes.ok, true);
  assert.deepEqual(seenKeys, ['test-key-slot-1', 'test-key-slot-2']);

  // Single key with Retry-After=0.05s waits and retries once
  const slept = [];
  let singleCalls = 0;
  const singleKeyRes = await executeOpenRouterChat({
    env: makeEnv({
      OPENROUTER_API_KEY_2: '',
      OPENROUTER_API_KEY_3: '',
      OPENROUTER_API_KEY_4: '',
      OPENROUTER_API_KEY_5: ''
    }),
    payload: { ...basePayload, stream: false },
    sleepImpl: async (ms) => slept.push(ms),
    maxRateLimitWaitMs: 2500,
    fetchImpl: async () => {
      singleCalls++;
      if (singleCalls === 1) {
        return makeJsonResponse(429, { error: { message: 'Rate limit exceeded' } }, { 'Retry-After': '1' });
      }
      return makeJsonResponse(200, { choices: [{ message: { content: 'OK after Retry-After' } }] });
    }
  });

  assert.equal(singleKeyRes.ok, true);
  assert.equal(singleCalls, 2);
  assert.deepEqual(slept, [1000]);
});

test('8b. Account-wide 429 rate limit respects Retry-After and does NOT rotate to other keys', async () => {
  const seenKeys = [];
  const slept = [];
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    sleepImpl: async (ms) => slept.push(ms),
    fetchImpl: async (_url, init) => {
      seenKeys.push(init.headers.Authorization);
      return makeJsonResponse(
        429,
        { error: { message: 'Account-wide rate limit exceeded' } },
        { 'Retry-After': '1', 'X-RateLimit-Scope': 'account' }
      );
    }
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, 429);
  assert.equal(res.diagnostics.errorCategory, 'rate_limit_account');
  assert.deepEqual(slept, [1000]);
  assert.deepEqual(seenKeys, ['Bearer test-key-slot-1', 'Bearer test-key-slot-1']);
});

test('9. 402 Payment error: account-level insufficient credits stops rotation; key-specific limit rotates', async () => {
  let accountCalls = 0;
  const accountRes = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    fetchImpl: async () => {
      accountCalls++;
      return makeJsonResponse(402, {
        error: { message: 'Insufficient credits. This account never purchased credits.' }
      });
    }
  });

  assert.equal(accountRes.ok, false);
  assert.equal(accountRes.status, 402);
  assert.equal(accountCalls, 1);
  assert.equal(accountRes.diagnostics.errorCategory, 'account_insufficient_credits');

  const keyLimitSeen = [];
  const keyLimitRes = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: false },
    fetchImpl: async (_url, init) => {
      keyLimitSeen.push(init.headers.Authorization);
      if (init.headers.Authorization.includes('slot-1')) {
        return makeJsonResponse(402, { error: { message: 'Key spend limit exceeded for API key' } });
      }
      return makeJsonResponse(200, { choices: [{ message: { content: 'Slot 2 ok' } }] });
    }
  });

  assert.equal(keyLimitRes.ok, true);
  assert.deepEqual(keyLimitSeen, ['Bearer test-key-slot-1', 'Bearer test-key-slot-2']);
});

test('10. 400 / 404 Invalid model ID and 403 Permission denied: stop fallback immediately', async () => {
  for (const status of [400, 404, 403]) {
    let calls = 0;
    const res = await executeOpenRouterChat({
      env: makeEnv(),
      payload: { ...basePayload, model: 'nonexistent/bad-model', stream: false },
      fetchImpl: async () => {
        calls++;
        return makeJsonResponse(status, { error: { message: `Simulated ${status}` } });
      }
    });
    assert.equal(res.ok, false);
    assert.equal(res.status, status);
    assert.equal(calls, 1, `Expected 1 call for HTTP ${status}`);
  }
});

test('11. 502 / 503 Provider unavailable + Network error bounded retry: rotates before streaming begins', async () => {
  const attempts = [];
  const slept = [];
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: { ...basePayload, stream: true },
    sleepImpl: async (ms) => slept.push(ms),
    networkRetryDelayMs: 50,
    fetchImpl: async (_url, init) => {
      const token = init.headers.Authorization.replace('Bearer ', '');
      attempts.push(token);
      if (token === 'test-key-slot-1') {
        throw new TypeError('TCP connection reset');
      }
      if (token === 'test-key-slot-2') {
        return makeJsonResponse(503, { error: { message: 'Upstream provider down' } });
      }
      return makeSseResponse([
        'data: {"choices":[{"delta":{"content":"Streamed "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
        'data: [DONE]\n\n'
      ]);
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.isStream, true);
  // Slot 1 gets 1 bounded network retry before switching -> 2 calls on slot 1, 1 on slot 2, 1 on slot 3
  assert.deepEqual(attempts, ['test-key-slot-1', 'test-key-slot-1', 'test-key-slot-2', 'test-key-slot-3']);
  assert.deepEqual(slept, [50]);
  assert.equal(res.diagnostics.activeKeySlot, 3);
  assert.equal(res.diagnostics.fallbackAttempts, 2);
  const sseText = await readSseStream(res.stream);
  assert.match(sseText, /Streamed /);
  assert.match(sseText, /girionix_meta/);
});

test('12 & 13. Successful AI generation & streaming through Pages Function chat handler', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('openrouter.ai')) {
      const body = JSON.parse(init.body);
      assert.equal(body.model, 'google/gemini-2.5-flash');
      assert.equal(body.messages.length, 2);
      return makeSseResponse([
        'data: {"choices":[{"delta":{"reasoning":"Step 1. "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Token A "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Token B"}}]}\n\n',
        'data: [DONE]\n\n'
      ]);
    }
    throw new Error('Unexpected fetch URL: ' + url);
  };

  try {
    const req = new Request('https://girionix-ai.pages.dev/api/openrouter/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [
          { role: 'system', content: 'System prompt' },
          { role: 'user', content: 'Hello' }
        ],
        stream: true
      })
    });
    const response = await chatHandler({ request: req, env: makeEnv() });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('X-Girionix-Key-Slot'), '1');
    const sse = await response.text();
    assert.match(sse, /Token A /);
    assert.match(sse, /Token B/);
    assert.match(sse, /"activeKeySlot":1/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('14. Mid-stream interruption: preserves partial tokens, NEVER restarts or rotates keys', async () => {
  let upstreamCalls = 0;
  const res = await executeOpenRouterChat({
    env: makeEnv(),
    payload: basePayload,
    fetchImpl: async () => {
      upstreamCalls++;
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Partial token 1 "}}]}\n\n'));
          setTimeout(() => {
            controller.error(new Error('Simulated mid-stream socket reset'));
          }, 15);
        }
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
  });

  assert.equal(res.ok, true);
  assert.equal(upstreamCalls, 1);
  const sseText = await readSseStream(res.stream);
  assert.match(sseText, /Partial token 1/);
  assert.match(sseText, /event: girionix_error/);
  assert.match(sseText, /"interruptedAfterTokens":true/);
  assert.equal(upstreamCalls, 1);

  // Also verify frontend openrouter.streamChat handles girionix_error cleanly without restarting
  const origFetch = globalThis.fetch;
  let frontendCalls = 0;
  globalThis.fetch = async () => {
    frontendCalls++;
    return makeSseResponse([
      'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'event: girionix_error\ndata: {"category":"stream_interrupted","message":"Dropped mid-stream","interruptedAfterTokens":true}\n\n'
    ]);
  };
  try {
    let accumulated = '';
    await assert.rejects(
      () => openrouter.streamChat({
        messages: [{ role: 'user', content: 'Hi' }],
        model: 'deepseek/deepseek-chat',
        onChunk: (_c, full) => { accumulated = full; }
      }),
      (err) => err.interruptedAfterTokens === true && err.partialContent === 'Hello '
    );
    assert.equal(accumulated, 'Hello ');
    assert.equal(frontendCalls, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('15. Stop-generation (AbortController): aborts upstream cleanly without retry or error leak', async () => {
  const abortCtrl = new AbortController();
  const origFetch = globalThis.fetch;
  let frontendCalls = 0;
  globalThis.fetch = async (_url, init) => {
    frontendCalls++;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"First "}}]}\n\n'));
        init.signal?.addEventListener('abort', () => {
          controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        });
      }
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  try {
    let acc = '';
    await assert.rejects(
      () => openrouter.streamChat({
        messages: [{ role: 'user', content: 'Write essay' }],
        model: 'deepseek/deepseek-chat',
        signal: abortCtrl.signal,
        onChunk: (_c, full) => {
          acc = full;
          abortCtrl.abort();
        }
      }),
      (err) => err.name === 'AbortError'
    );
    assert.equal(acc, 'First ');
    assert.equal(frontendCalls, 1);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('Status endpoint & sanitization never leak keys', async () => {
  const req = new Request('https://girionix-ai.pages.dev/api/openrouter/status', { method: 'GET' });
  const env = makeEnv();
  const response = await statusHandler({ request: req, env });
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.deepEqual(json.configuredSlots, [1, 2, 3, 4, 5]);
  assert.equal(json.totalConfiguredKeys, 5);
  assert.equal(JSON.stringify(json).includes('test-key-slot'), false);

  const sanitized = sanitizeErrorText('Failed with Bearer ' + ['sk', 'or', 'v1', 'abc1234567890xyz'].join('-'));
  assert.equal(sanitized.includes('abc1234567890xyz'), false);

  // Also test classification helper directly
  assert.equal(classifyOpenRouterFailure({ status: 403, errorBody: {} }).shouldRotateKey, false);
  assert.equal(classifyOpenRouterFailure({ status: 400, errorBody: {} }).shouldRotateKey, false);
  assert.equal(classifyOpenRouterFailure({ status: 404, errorBody: {} }).shouldRotateKey, false);
});

test('17. Frontend dist bundle security: zero private OpenRouter keys or FreeLLMAPI localhost references', () => {
  const distAssetsDir = path.resolve('dist/assets');
  assert.equal(fs.existsSync(distAssetsDir), true, 'Expected dist/assets to exist after build');
  const files = fs.readdirSync(distAssetsDir).filter(f => f.endsWith('.js'));
  assert.ok(files.length > 0, 'Expected built JS assets in dist/assets');
  for (const file of files) {
    const content = fs.readFileSync(path.join(distAssetsDir, file), 'utf8');
    assert.equal(/sk-or-v1-[A-Za-z0-9]{12,}/.test(content), false, `Found OpenRouter key in ${file}`);
    assert.equal(/OPENROUTER_API_KEY_/.test(content), false, `Found OPENROUTER_API_KEY_ var name in ${file}`);
    assert.equal(/FreeLLMAPI-Setup\.exe|FreeLLMAPI Gateway Notice|localhost:31415/.test(content), false, `Found FreeLLMAPI notice in ${file}`);
  }
});
