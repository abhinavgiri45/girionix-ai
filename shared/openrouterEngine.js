/**
 * GIRIONIX AI — SERVER-SIDE OPENROUTER ENGINE & FIVE-KEY FALLBACK MANAGER
 *
 * Works identically in:
 * - Cloudflare Pages Functions (reading context.env secrets)
 * - Local Vite Dev Server middleware (reading .env on Node.js server side)
 * - Node.js test runner (reading injected/mocked env and fetch)
 *
 * Security guarantees:
 * - Never exposes raw API keys in responses, headers, errors, or logs.
 * - Fallback is strictly request-scoped (never permanently disables keys).
 * - Never silently changes the selected model across fallback attempts.
 */

export const DEFAULT_OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const DEFAULT_FALLBACK_ORDER = [1, 2, 3, 4, 5];
export const DEFAULT_MAX_RETRIES = 5;

const RETRYABLE_PROVIDER_STATUSES = new Set([500, 502, 503, 504, 520, 521, 522, 524, 529]);

/**
 * Redact any accidental API key or Bearer token substrings from text before logging or returning.
 */
export function sanitizeErrorText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/sk-or-v1-[A-Za-z0-9_-]{8,}/g, '[REDACTED_OPENROUTER_KEY]')
    .replace(/sk-or-[A-Za-z0-9_-]{8,}/g, '[REDACTED_OPENROUTER_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

/**
 * Parse comma-separated slot order (1..5) safely.
 */
export function parseFallbackOrder(rawOrder) {
  if (!rawOrder || typeof rawOrder !== 'string') {
    return [...DEFAULT_FALLBACK_ORDER];
  }
  const seen = new Set();
  const order = [];
  for (const part of rawOrder.split(',')) {
    const slot = Number.parseInt(part.trim(), 10);
    if (Number.isInteger(slot) && slot >= 1 && slot <= 5 && !seen.has(slot)) {
      seen.add(slot);
      order.push(slot);
    }
  }
  return order.length > 0 ? order : [...DEFAULT_FALLBACK_ORDER];
}

/**
 * Read server-side OpenRouter configuration and eligible key slots (1-5).
 * Skips missing/empty keys cleanly without inventing credentials.
 */
export function resolveOpenRouterConfig(env = {}) {
  const provider = String(env.AI_PROVIDER || 'openrouter').trim().toLowerCase() || 'openrouter';
  const baseUrl = String(env.OPENROUTER_BASE_URL || DEFAULT_OPENROUTER_BASE_URL)
    .trim()
    .replace(/\/+$/, '') || DEFAULT_OPENROUTER_BASE_URL;
  const defaultModel = String(env.OPENROUTER_DEFAULT_MODEL || '').trim();
  const fallbackEnabled = String(env.API_KEY_FALLBACK_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
  const fallbackOrder = parseFallbackOrder(env.API_KEY_FALLBACK_ORDER);
  const parsedMaxRetries = Number.parseInt(String(env.API_KEY_MAX_RETRIES || DEFAULT_MAX_RETRIES), 10);
  const maxRetries = Number.isInteger(parsedMaxRetries) && parsedMaxRetries > 0
    ? Math.min(parsedMaxRetries, 10)
    : DEFAULT_MAX_RETRIES;

  const slotMap = new Map();
  const configuredSlots = [];
  for (let slot = 1; slot <= 5; slot++) {
    const rawKey = env[`OPENROUTER_API_KEY_${slot}`];
    const cleanKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (cleanKey) {
      slotMap.set(slot, cleanKey);
      configuredSlots.push(slot);
    }
  }

  const orderedConfiguredKeys = [];
  for (const slot of fallbackOrder) {
    const key = slotMap.get(slot);
    if (key) {
      orderedConfiguredKeys.push({ slot, key });
    }
  }

  const eligibleKeys = fallbackEnabled
    ? orderedConfiguredKeys.slice(0, maxRetries)
    : orderedConfiguredKeys.slice(0, 1);

  return {
    provider,
    baseUrl,
    defaultModel,
    fallbackEnabled,
    fallbackOrder,
    maxRetries,
    configuredSlots,
    eligibleKeys
  };
}

/**
 * Parse Retry-After header (delta seconds or HTTP date) into milliseconds.
 */
export function parseRetryAfterMs(headers, nowMs = Date.now()) {
  if (!headers) return 0;
  const getHeader = (name) => (typeof headers.get === 'function' ? headers.get(name) : headers[name] || headers[name.toLowerCase()]);

  const retryAfter = getHeader('retry-after') || getHeader('Retry-After');
  if (retryAfter !== null && retryAfter !== undefined && String(retryAfter).trim() !== '') {
    const str = String(retryAfter).trim();
    const secs = Number(str);
    if (Number.isFinite(secs) && secs >= 0) {
      return Math.round(secs * 1000);
    }
    const parsedDate = Date.parse(str);
    if (!Number.isNaN(parsedDate)) {
      return Math.max(0, parsedDate - nowMs);
    }
  }

  const rateLimitReset = getHeader('x-ratelimit-reset') || getHeader('X-RateLimit-Reset');
  if (rateLimitReset !== null && rateLimitReset !== undefined && String(rateLimitReset).trim() !== '') {
    const num = Number(String(rateLimitReset).trim());
    if (Number.isFinite(num) && num > 0) {
      const targetMs = num > 1e12 ? num : num * 1000;
      return Math.max(0, Math.round(targetMs - nowMs));
    }
  }

  return 0;
}

/**
 * Extract human-readable error message from an OpenRouter JSON/text body.
 */
export function extractErrorMessage(errorBody, fallbackText = '') {
  if (errorBody && typeof errorBody === 'object') {
    const nested = errorBody.error && typeof errorBody.error === 'object' ? errorBody.error : null;
    const raw = nested?.message || errorBody.message || errorBody.detail || fallbackText;
    if (raw) return sanitizeErrorText(String(raw));
  }
  if (typeof errorBody === 'string' && errorBody.trim()) {
    return sanitizeErrorText(errorBody.trim());
  }
  return sanitizeErrorText(fallbackText || 'Upstream request failed');
}

/**
 * Classify OpenRouter HTTP errors, SSE errors, and network failures.
 * Enforces exact Milestone 4 behavior.
 */
export function classifyOpenRouterFailure({
  status = 0,
  errorBody = null,
  headers = null,
  networkError = null,
  nowMs = Date.now()
}) {
  if (networkError) {
    const msg = sanitizeErrorText(networkError.message || 'Network error while connecting to OpenRouter');
    return {
      httpStatus: 503,
      category: 'network_error',
      recoverable: true,
      shouldRotateKey: true,
      shouldRetrySameKey: true,
      retryAfterMs: 0,
      retryAfterSeconds: null,
      message: msg
    };
  }

  const rawMessage = extractErrorMessage(errorBody, `HTTP ${status}`);
  const meta = errorBody?.error?.metadata || errorBody?.metadata || {};
  const errorCode = String(errorBody?.error?.code || errorBody?.code || '').toLowerCase();
  const getHeader = (name) => (headers && typeof headers.get === 'function' ? headers.get(name) : headers?.[name] || headers?.[name?.toLowerCase()]);
  const scopeHeader = String(getHeader('x-ratelimit-scope') || meta?.scope || '').toLowerCase();

  // 401 — Invalid API key -> try next configured key
  if (status === 401) {
    return {
      httpStatus: 401,
      category: 'invalid_api_key',
      recoverable: true,
      shouldRotateKey: true,
      shouldRetrySameKey: false,
      retryAfterMs: 0,
      retryAfterSeconds: null,
      message: rawMessage || 'Invalid or unauthorized OpenRouter API key.'
    };
  }

  // 402 — Payment / Credit error -> distinguish key-specific limit vs account-wide credits
  if (status === 402) {
    const isKeySpecificLimit =
      String(meta?.limit_type || '').toLowerCase() === 'key' ||
      errorCode === 'key_limit_exceeded' ||
      /\b(key|api[ _-]?key|token)\s*(spend|credit|dollar|usage|budget)?\s*(limit|quota|cap)\b|per[- ]key|spend\s*limit\s*exceeded|key\s*limit\s*(reached|exceeded)/i.test(rawMessage);

    if (isKeySpecificLimit) {
      return {
        httpStatus: 402,
        category: 'key_limit_exceeded',
        recoverable: true,
        shouldRotateKey: true,
        shouldRetrySameKey: false,
        retryAfterMs: 0,
        retryAfterSeconds: null,
        message: rawMessage || 'API key spend limit reached.'
      };
    }

    return {
      httpStatus: 402,
      category: 'account_insufficient_credits',
      recoverable: false,
      shouldRotateKey: false,
      shouldRetrySameKey: false,
      retryAfterMs: 0,
      retryAfterSeconds: null,
      message: rawMessage || 'Insufficient OpenRouter account credits.'
    };
  }

  // 403 — Permission denied -> never bypass restrictions by switching keys
  if (status === 403) {
    return {
      httpStatus: 403,
      category: 'permission_denied',
      recoverable: false,
      shouldRotateKey: false,
      shouldRetrySameKey: false,
      retryAfterMs: 0,
      retryAfterSeconds: null,
      message: rawMessage || 'Permission denied by OpenRouter.'
    };
  }

  // 429 — Rate limit -> respect Retry-After and distinguish key-specific vs account-wide
  if (status === 429) {
    const retryAfterMs = parseRetryAfterMs(headers, nowMs);
    const retryAfterSeconds = retryAfterMs > 0 ? Math.ceil(retryAfterMs / 1000) : null;

    const isAccountWide =
      scopeHeader === 'account' ||
      scopeHeader === 'organization' ||
      scopeHeader === 'user' ||
      /\baccount[- ]wide\b|\baccount\b.*\brate\s*limit|\borganization\b.*\brate\s*limit|\buser\b.*\brate\s*limit/i.test(rawMessage);

    if (isAccountWide) {
      return {
        httpStatus: 429,
        category: 'rate_limit_account',
        recoverable: false,
        shouldRotateKey: false,
        shouldRetrySameKey: true,
        retryAfterMs,
        retryAfterSeconds,
        message: rawMessage || 'Account-wide OpenRouter rate limit exceeded.'
      };
    }

    return {
      httpStatus: 429,
      category: 'rate_limit_key',
      recoverable: true,
      shouldRotateKey: true,
      shouldRetrySameKey: true,
      retryAfterMs,
      retryAfterSeconds,
      message: rawMessage || 'OpenRouter API key rate limit exceeded.'
    };
  }

  // 400 / 404 / 422 — Invalid request or model -> stop fallback and report configuration issue
  if (status === 400 || status === 404 || status === 422) {
    const isModelError = status === 404 || /model|not a valid model|unknown model|no endpoints found/i.test(rawMessage);
    return {
      httpStatus: status,
      category: isModelError ? 'model_not_found' : 'invalid_request',
      recoverable: false,
      shouldRotateKey: false,
      shouldRetrySameKey: false,
      retryAfterMs: 0,
      retryAfterSeconds: null,
      message: rawMessage || `Invalid OpenRouter request or model (HTTP ${status}).`
    };
  }

  // 502 / 503 / 504 / 529 / 5xx — Provider unavailable -> try next eligible key before streaming starts
  if (RETRYABLE_PROVIDER_STATUSES.has(status) || status >= 500) {
    return {
      httpStatus: status || 503,
      category: 'provider_unavailable',
      recoverable: true,
      shouldRotateKey: true,
      shouldRetrySameKey: false,
      retryAfterMs: 0,
      retryAfterSeconds: null,
      message: rawMessage || `OpenRouter upstream provider unavailable (HTTP ${status}).`
    };
  }

  return {
    httpStatus: status || 500,
    category: 'upstream_error',
    recoverable: false,
    shouldRotateKey: false,
    shouldRetrySameKey: false,
    retryAfterMs: 0,
    retryAfterSeconds: null,
    message: rawMessage || `Unexpected OpenRouter error (HTTP ${status}).`
  };
}

function createAbortError(message = 'Request aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function defaultSleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function buildDiagnostics({
  connectionStatus,
  selectedModel,
  activeKeySlot,
  fallbackAttempts,
  totalAttempts,
  httpStatus,
  errorCategory,
  latencyMs,
  streamingStatus,
  configuredSlots,
  attempts
}) {
  return {
    provider: 'openrouter',
    connectionStatus,
    selectedModel: selectedModel || '',
    activeKeySlot: activeKeySlot ?? null,
    fallbackAttempts,
    totalAttempts,
    httpStatus,
    errorCategory: errorCategory || 'none',
    latencyMs,
    streamingStatus,
    configuredSlots,
    attempts
  };
}

function formatErrorPayload({ classification, diagnostics, model }) {
  return {
    error: {
      message: classification.message,
      category: classification.category,
      httpStatus: classification.httpStatus,
      model,
      retryAfterSeconds: classification.retryAfterSeconds ?? null,
      diagnostics
    }
  };
}

/**
 * Check if an SSE JSON payload carries actual deliverable token content or reasoning.
 */
function extractSseChunkSignal(json) {
  if (!json || typeof json !== 'object') return { hasToken: false, isDoneMarker: false, sseError: null };
  if (json.error) {
    const code = Number(json.error?.code) || 502;
    return { hasToken: false, isDoneMarker: false, sseError: { status: code, body: json } };
  }
  const choice = json.choices?.[0];
  const delta = choice?.delta || json.delta || {};
  const msg = choice?.message || {};
  const text = delta.content ?? msg.content ?? delta.text ?? '';
  const reasoning = delta.reasoning ?? delta.reasoning_content ?? delta.thinking ?? msg.reasoning ?? '';
  const hasToken = (typeof text === 'string' && text.length > 0) ||
    (typeof reasoning === 'string' && reasoning.length > 0);
  const hasFinish = Boolean(choice?.finish_reason);
  return { hasToken, hasFinish, sseError: null };
}

/**
 * Consume upstream SSE stream only until the first token arrives (or an error/empty EOF occurs).
 * This allows safe automatic key fallback BEFORE delivering any response content to the browser,
 * while guaranteeing zero fallback/duplication once streaming begins.
 */
async function probeStreamBeforeFirstToken(response) {
  if (!response.body) {
    return {
      ok: false,
      classification: classifyOpenRouterFailure({
        status: 502,
        errorBody: { error: { message: 'OpenRouter returned an empty response stream.' } }
      })
    };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let carry = '';
  const preBufferedChunks = [];
  let sawFinish = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        if (carry.trim()) {
          const remaining = carry;
          carry = '';
          const check = inspectLines([remaining]);
          if (check.sseError) {
            return { ok: false, classification: check.sseError };
          }
          if (check.hasToken || check.hasFinish) {
            preBufferedChunks.push(remaining);
            return {
              ok: true,
              reader,
              decoder,
              carry: '',
              preBufferedChunks,
              upstreamDone: true
            };
          }
        }
        if (sawFinish && preBufferedChunks.length > 0) {
          return {
            ok: true,
            reader,
            decoder,
            carry: '',
            preBufferedChunks,
            upstreamDone: true
          };
        }
        return {
          ok: false,
          classification: classifyOpenRouterFailure({
            status: 502,
            errorBody: { error: { message: 'OpenRouter stream closed before delivering response content.' } }
          })
        };
      }

      const decoded = decoder.decode(value, { stream: true });
      preBufferedChunks.push(decoded);
      carry += decoded;

      const parts = carry.split('\n');
      carry = parts.pop() || '';
      const check = inspectLines(parts);

      if (check.sseError) {
        try { await reader.cancel(); } catch (_) {}
        return { ok: false, classification: check.sseError };
      }

      if (check.hasFinish) sawFinish = true;

      if (check.hasToken) {
        return {
          ok: true,
          reader,
          decoder,
          carry,
          preBufferedChunks,
          upstreamDone: false
        };
      }
    }
  } catch (err) {
    try { await reader.cancel(); } catch (_) {}
    if (err?.name === 'AbortError') throw err;
    return {
      ok: false,
      classification: classifyOpenRouterFailure({ networkError: err })
    };
  }
}

function inspectLines(lines) {
  let hasToken = false;
  let hasFinish = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith(':') || trimmed === 'data: [DONE]') continue;
    if (trimmed.startsWith('data: ')) {
      try {
        const json = JSON.parse(trimmed.slice(6));
        const sig = extractSseChunkSignal(json);
        if (sig.sseError) {
          return {
            hasToken: false,
            hasFinish: false,
            sseError: classifyOpenRouterFailure({
              status: sig.sseError.status,
              errorBody: sig.sseError.body
            })
          };
        }
        if (sig.hasToken) hasToken = true;
        if (sig.hasFinish) hasFinish = true;
      } catch (_) {
        // Ignore partial or non-JSON comment lines
      }
    }
  }
  return { hasToken, hasFinish, sseError: null };
}

/**
 * Build downstream SSE ReadableStream after first token is confirmed.
 * Enforces CRITICAL RULE: never restart or switch keys after tokens are delivered;
 * if an error happens mid-stream, emit a structured girionix_error SSE event and stop.
 */
function createPassthroughSseStream({
  probe,
  diagnostics,
  upstreamAbortController,
  requestSignal,
  selectedModel,
  activeKeySlot
}) {
  const encoder = new TextEncoder();
  let abortedByClient = false;

  const onClientAbort = () => {
    abortedByClient = true;
    try { upstreamAbortController.abort(); } catch (_) {}
    try { probe.reader.cancel(); } catch (_) {}
  };

  if (requestSignal) {
    if (requestSignal.aborted) {
      onClientAbort();
    } else {
      requestSignal.addEventListener('abort', onClientAbort, { once: true });
    }
  }

  return new ReadableStream({
    async start(controller) {
      let sawDoneOrFinish = false;
      let carry = probe.carry || '';

      const inspectForwardedText = (chunkText) => {
        carry += chunkText;
        const lines = carry.split('\n');
        carry = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === 'data: [DONE]') {
            sawDoneOrFinish = true;
          } else if (trimmed.startsWith('data: ')) {
            try {
              const parsed = JSON.parse(trimmed.slice(6));
              if (parsed?.error) {
                return sanitizeErrorText(parsed.error.message || 'Mid-stream upstream error');
              }
              if (parsed?.choices?.[0]?.finish_reason) {
                sawDoneOrFinish = true;
              }
            } catch (_) {}
          }
        }
        return null;
      };

      try {
        // Emit safe server diagnostics event first (contains zero API key strings)
        const metaEvent = `event: girionix_meta\ndata: ${JSON.stringify(diagnostics)}\n\n`;
        controller.enqueue(encoder.encode(metaEvent));

        for (const textChunk of probe.preBufferedChunks) {
          const midErr = inspectForwardedText(textChunk);
          controller.enqueue(encoder.encode(textChunk));
          if (midErr) {
            const errEvt = `\nevent: girionix_error\ndata: ${JSON.stringify({
              category: 'stream_interrupted',
              message: midErr,
              interruptedAfterTokens: true,
              activeKeySlot,
              model: selectedModel
            })}\n\n`;
            controller.enqueue(encoder.encode(errEvt));
            controller.close();
            return;
          }
        }

        if (probe.upstreamDone) {
          controller.close();
          return;
        }

        while (true) {
          if (abortedByClient || requestSignal?.aborted) {
            controller.close();
            return;
          }

          const { done, value } = await probe.reader.read();
          if (done) {
            const tail = probe.decoder.decode();
            if (tail) {
              inspectForwardedText(tail);
              controller.enqueue(encoder.encode(tail));
            }
            if (!sawDoneOrFinish && carry.trim()) {
              inspectForwardedText('\n');
            }
            if (!sawDoneOrFinish && !abortedByClient) {
              const errEvt = `\nevent: girionix_error\ndata: ${JSON.stringify({
                category: 'stream_interrupted',
                message: 'Response stream ended unexpectedly before completion.',
                interruptedAfterTokens: true,
                activeKeySlot,
                model: selectedModel
              })}\n\n`;
              controller.enqueue(encoder.encode(errEvt));
            }
            controller.close();
            return;
          }

          const chunkText = probe.decoder.decode(value, { stream: true });
          const midErr = inspectForwardedText(chunkText);
          controller.enqueue(encoder.encode(chunkText));
          if (midErr) {
            const errEvt = `\nevent: girionix_error\ndata: ${JSON.stringify({
              category: 'stream_interrupted',
              message: midErr,
              interruptedAfterTokens: true,
              activeKeySlot,
              model: selectedModel
            })}\n\n`;
            controller.enqueue(encoder.encode(errEvt));
            try { await probe.reader.cancel(); } catch (_) {}
            controller.close();
            return;
          }
        }
      } catch (err) {
        if (abortedByClient || requestSignal?.aborted || err?.name === 'AbortError') {
          try { controller.close(); } catch (_) {}
          return;
        }
        const safeMsg = sanitizeErrorText(err?.message || 'Streaming connection interrupted mid-response.');
        const errEvt = `\nevent: girionix_error\ndata: ${JSON.stringify({
          category: 'stream_interrupted',
          message: safeMsg,
          interruptedAfterTokens: true,
          activeKeySlot,
          model: selectedModel
        })}\n\n`;
        try {
          controller.enqueue(encoder.encode(errEvt));
          controller.close();
        } catch (_) {}
      } finally {
        if (requestSignal) {
          requestSignal.removeEventListener('abort', onClientAbort);
        }
      }
    },
    cancel() {
      abortedByClient = true;
      try { upstreamAbortController.abort(); } catch (_) {}
      try { probe.reader.cancel(); } catch (_) {}
    }
  });
}

/**
 * Execute an OpenRouter /chat/completions request with 5-key sequential fallback,
 * intelligent error classification, and safe streaming diagnostics.
 */
export async function executeOpenRouterChat({
  env = {},
  payload = {},
  signal = undefined,
  referer = 'https://girionix-ai.pages.dev',
  fetchImpl = globalThis.fetch,
  sleepImpl = defaultSleep,
  maxRateLimitWaitMs = 2500,
  networkRetryDelayMs = 200
}) {
  const startTime = Date.now();
  const config = resolveOpenRouterConfig(env);

  if (config.provider && config.provider !== 'openrouter') {
    const classification = {
      httpStatus: 400,
      category: 'invalid_configuration',
      message: `Unsupported AI_PROVIDER "${config.provider}". Expected "openrouter".`,
      retryAfterSeconds: null
    };
    const diagnostics = buildDiagnostics({
      connectionStatus: 'error',
      selectedModel: payload?.model || config.defaultModel,
      activeKeySlot: null,
      fallbackAttempts: 0,
      totalAttempts: 0,
      httpStatus: 400,
      errorCategory: classification.category,
      latencyMs: Date.now() - startTime,
      streamingStatus: 'failed',
      configuredSlots: config.configuredSlots,
      attempts: []
    });
    return { ok: false, status: 400, body: formatErrorPayload({ classification, diagnostics, model: payload?.model || '' }), diagnostics };
  }

  const selectedModel = String(payload?.model || config.defaultModel || '').trim();
  if (!selectedModel) {
    const classification = {
      httpStatus: 400,
      category: 'invalid_request',
      message: 'No OpenRouter model identifier was provided and OPENROUTER_DEFAULT_MODEL is empty.',
      retryAfterSeconds: null
    };
    const diagnostics = buildDiagnostics({
      connectionStatus: 'error',
      selectedModel: '',
      activeKeySlot: null,
      fallbackAttempts: 0,
      totalAttempts: 0,
      httpStatus: 400,
      errorCategory: classification.category,
      latencyMs: Date.now() - startTime,
      streamingStatus: 'failed',
      configuredSlots: config.configuredSlots,
      attempts: []
    });
    return { ok: false, status: 400, body: formatErrorPayload({ classification, diagnostics, model: '' }), diagnostics };
  }

  if (!Array.isArray(payload?.messages) || payload.messages.length === 0) {
    const classification = {
      httpStatus: 400,
      category: 'invalid_request',
      message: 'Request payload must include a non-empty messages array.',
      retryAfterSeconds: null
    };
    const diagnostics = buildDiagnostics({
      connectionStatus: 'error',
      selectedModel,
      activeKeySlot: null,
      fallbackAttempts: 0,
      totalAttempts: 0,
      httpStatus: 400,
      errorCategory: classification.category,
      latencyMs: Date.now() - startTime,
      streamingStatus: 'failed',
      configuredSlots: config.configuredSlots,
      attempts: []
    });
    return { ok: false, status: 400, body: formatErrorPayload({ classification, diagnostics, model: selectedModel }), diagnostics };
  }

  if (config.eligibleKeys.length === 0) {
    const classification = {
      httpStatus: 503,
      category: 'missing_configuration',
      message: 'No OpenRouter API keys configured. Set OPENROUTER_API_KEY_1..5 on the server.',
      retryAfterSeconds: null
    };
    const diagnostics = buildDiagnostics({
      connectionStatus: 'error',
      selectedModel,
      activeKeySlot: null,
      fallbackAttempts: 0,
      totalAttempts: 0,
      httpStatus: 503,
      errorCategory: classification.category,
      latencyMs: Date.now() - startTime,
      streamingStatus: 'failed',
      configuredSlots: [],
      attempts: []
    });
    return { ok: false, status: 503, body: formatErrorPayload({ classification, diagnostics, model: selectedModel }), diagnostics };
  }

  const wantsStream = payload.stream !== false;
  const openRouterBody = {
    model: selectedModel,
    messages: payload.messages,
    stream: wantsStream
  };

  if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)) {
    openRouterBody.temperature = payload.temperature;
  }
  if (typeof payload.max_tokens === 'number' && Number.isFinite(payload.max_tokens) && payload.max_tokens > 0) {
    openRouterBody.max_tokens = payload.max_tokens;
  }
  if (typeof payload.top_p === 'number' && Number.isFinite(payload.top_p)) {
    openRouterBody.top_p = payload.top_p;
  }
  if (Array.isArray(payload.plugins) && payload.plugins.length > 0) {
    openRouterBody.plugins = payload.plugins;
  }
  if (payload.reasoning && typeof payload.reasoning === 'object') {
    openRouterBody.reasoning = payload.reasoning;
  }
  if (payload.response_format && typeof payload.response_format === 'object') {
    openRouterBody.response_format = payload.response_format;
  }
  if (payload.stop !== undefined) {
    openRouterBody.stop = payload.stop;
  }

  const endpoint = `${config.baseUrl}/chat/completions`;
  const attempts = [];
  let lastClassification = null;
  let lastAttemptSlot = null;

  for (let keyIdx = 0; keyIdx < config.eligibleKeys.length; keyIdx++) {
    if (signal?.aborted) {
      throw createAbortError();
    }

    const { slot, key } = config.eligibleKeys[keyIdx];
    const isLastEligibleKey = keyIdx === config.eligibleKeys.length - 1;
    let networkRetriesLeft = 1;
    let rateLimitRetriesLeft = 1;

    while (true) {
      if (signal?.aborted) {
        throw createAbortError();
      }

      const attemptStart = Date.now();
      const upstreamAbort = new AbortController();
      const onOuterAbort = () => upstreamAbort.abort();
      if (signal) {
        signal.addEventListener('abort', onOuterAbort, { once: true });
      }

      let response;
      let networkError = null;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${key}`,
            'Content-Type': 'application/json',
            'HTTP-Referer': referer || 'https://girionix-ai.pages.dev',
            'X-Title': 'Girionix AI'
          },
          body: JSON.stringify(openRouterBody),
          signal: upstreamAbort.signal
        });
      } catch (err) {
        if (signal) signal.removeEventListener('abort', onOuterAbort);
        if (signal?.aborted || err?.name === 'AbortError') {
          throw createAbortError();
        }
        networkError = err;
      }

      if (networkError) {
        const classification = classifyOpenRouterFailure({ networkError });
        lastClassification = classification;
        lastAttemptSlot = slot;
        attempts.push({
          slot,
          attemptNumber: attempts.length + 1,
          httpStatus: 0,
          category: classification.category,
          latencyMs: Date.now() - attemptStart,
          message: classification.message
        });

        if (networkRetriesLeft > 0) {
          networkRetriesLeft--;
          await sleepImpl(networkRetryDelayMs, signal);
          continue;
        }
        break; // Move to next eligible key
      }

      if (!response.ok) {
        if (signal) signal.removeEventListener('abort', onOuterAbort);
        const contentType = String(response.headers?.get?.('content-type') || '');
        let errorBody = null;
        if (contentType.includes('application/json')) {
          errorBody = await response.json().catch(() => null);
        } else {
          const textBody = await response.text().catch(() => '');
          try {
            errorBody = JSON.parse(textBody);
          } catch (_) {
            errorBody = textBody;
          }
        }

        const classification = classifyOpenRouterFailure({
          status: response.status,
          errorBody,
          headers: response.headers
        });
        lastClassification = classification;
        lastAttemptSlot = slot;

        attempts.push({
          slot,
          attemptNumber: attempts.length + 1,
          httpStatus: classification.httpStatus,
          category: classification.category,
          latencyMs: Date.now() - attemptStart,
          retryAfterSeconds: classification.retryAfterSeconds,
          message: classification.message
        });

        // Rate limit Retry-After handling:
        // If account-wide OR no remaining fallback key exists, wait up to maxRateLimitWaitMs if Retry-After is small and retry once.
        if (classification.httpStatus === 429) {
          const canRotateToAnotherKey = classification.shouldRotateKey && !isLastEligibleKey;
          if (!canRotateToAnotherKey && rateLimitRetriesLeft > 0 && classification.retryAfterMs > 0 && classification.retryAfterMs <= maxRateLimitWaitMs) {
            rateLimitRetriesLeft--;
            await sleepImpl(classification.retryAfterMs, signal);
            continue;
          }
          if (!classification.shouldRotateKey) {
            // Account-wide rate limit: stop key rotation
            const diagnostics = buildDiagnostics({
              connectionStatus: 'error',
              selectedModel,
              activeKeySlot: slot,
              fallbackAttempts: keyIdx,
              totalAttempts: attempts.length,
              httpStatus: 429,
              errorCategory: classification.category,
              latencyMs: Date.now() - startTime,
              streamingStatus: 'failed',
              configuredSlots: config.configuredSlots,
              attempts
            });
            return {
              ok: false,
              status: 429,
              headers: classification.retryAfterSeconds ? { 'Retry-After': String(classification.retryAfterSeconds) } : {},
              body: formatErrorPayload({ classification, diagnostics, model: selectedModel }),
              diagnostics
            };
          }
          break; // Key-specific 429: move to next eligible key without hammering this key during its cooldown
        }

        // Non-recoverable error (400, 404, 403, account-level 402): stop fallback immediately
        if (!classification.shouldRotateKey) {
          const diagnostics = buildDiagnostics({
            connectionStatus: 'error',
            selectedModel,
            activeKeySlot: slot,
            fallbackAttempts: keyIdx,
            totalAttempts: attempts.length,
            httpStatus: classification.httpStatus,
            errorCategory: classification.category,
            latencyMs: Date.now() - startTime,
            streamingStatus: 'failed',
            configuredSlots: config.configuredSlots,
            attempts
          });
          return {
            ok: false,
            status: classification.httpStatus,
            headers: {},
            body: formatErrorPayload({ classification, diagnostics, model: selectedModel }),
            diagnostics
          };
        }

        // Recoverable (401, key-limit 402, 502/503): rotate to next key
        break;
      }

      // HTTP 200 OK — verify content / probe first token before committing stream to browser
      const respContentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
      if (!wantsStream || respContentType.includes('application/json')) {
        if (signal) signal.removeEventListener('abort', onOuterAbort);
        const json = await response.json().catch(() => null);
        if (json?.error) {
          const code = Number(json.error?.code) || 502;
          const classification = classifyOpenRouterFailure({ status: code, errorBody: json, headers: response.headers });
          lastClassification = classification;
          lastAttemptSlot = slot;
          attempts.push({
            slot,
            attemptNumber: attempts.length + 1,
            httpStatus: classification.httpStatus,
            category: classification.category,
            latencyMs: Date.now() - attemptStart,
            message: classification.message
          });
          if (!classification.shouldRotateKey) {
            const diagnostics = buildDiagnostics({
              connectionStatus: 'error',
              selectedModel,
              activeKeySlot: slot,
              fallbackAttempts: keyIdx,
              totalAttempts: attempts.length,
              httpStatus: classification.httpStatus,
              errorCategory: classification.category,
              latencyMs: Date.now() - startTime,
              streamingStatus: 'failed',
              configuredSlots: config.configuredSlots,
              attempts
            });
            return {
              ok: false,
              status: classification.httpStatus,
              headers: {},
              body: formatErrorPayload({ classification, diagnostics, model: selectedModel }),
              diagnostics
            };
          }
          break; // Rotate to next key
        }

        const totalLatency = Date.now() - startTime;
        const diagnostics = buildDiagnostics({
          connectionStatus: 'connected',
          selectedModel,
          activeKeySlot: slot,
          fallbackAttempts: keyIdx,
          totalAttempts: attempts.length + 1,
          httpStatus: 200,
          errorCategory: 'none',
          latencyMs: totalLatency,
          streamingStatus: wantsStream ? 'completed' : 'non_streaming',
          configuredSlots: config.configuredSlots,
          attempts: [
            ...attempts,
            { slot, attemptNumber: attempts.length + 1, httpStatus: 200, category: 'success', latencyMs: Date.now() - attemptStart }
          ]
        });

        if (wantsStream) {
          // Wrap JSON response into clean SSE stream
          const msg = json?.choices?.[0]?.message || {};
          const encoder = new TextEncoder();
          const syntheticStream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`event: girionix_meta\ndata: ${JSON.stringify(diagnostics)}\n\n`));
              const sseData = {
                id: json?.id || 'girionix-json',
                model: json?.model || selectedModel,
                choices: [{ index: 0, delta: { content: msg.content || '', reasoning: msg.reasoning || '' }, finish_reason: 'stop' }]
              };
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(sseData)}\n\n`));
              controller.enqueue(encoder.encode('data: [DONE]\n\n'));
              controller.close();
            }
          });
          return {
            ok: true,
            status: 200,
            isStream: true,
            stream: syntheticStream,
            headers: buildSuccessHeaders(diagnostics),
            diagnostics
          };
        }

        return {
          ok: true,
          status: 200,
          isStream: false,
          body: { ...json, girionixDiagnostics: diagnostics },
          headers: buildSuccessHeaders(diagnostics),
          diagnostics
        };
      }

      // Streaming SSE path: probe until first real token or pre-content error
      let probe;
      try {
        probe = await probeStreamBeforeFirstToken(response);
      } finally {
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }

      if (!probe.ok) {
        const classification = probe.classification;
        lastClassification = classification;
        lastAttemptSlot = slot;
        attempts.push({
          slot,
          attemptNumber: attempts.length + 1,
          httpStatus: classification.httpStatus,
          category: classification.category,
          latencyMs: Date.now() - attemptStart,
          message: classification.message
        });

        if (!classification.shouldRotateKey) {
          const diagnostics = buildDiagnostics({
            connectionStatus: 'error',
            selectedModel,
            activeKeySlot: slot,
            fallbackAttempts: keyIdx,
            totalAttempts: attempts.length,
            httpStatus: classification.httpStatus,
            errorCategory: classification.category,
            latencyMs: Date.now() - startTime,
            streamingStatus: 'failed',
            configuredSlots: config.configuredSlots,
            attempts
          });
          return {
            ok: false,
            status: classification.httpStatus,
            headers: {},
            body: formatErrorPayload({ classification, diagnostics, model: selectedModel }),
            diagnostics
          };
        }
        break; // Rotate to next eligible key BEFORE delivering anything to client
      }

      // First token confirmed! Commit stream to browser without any future key fallback.
      const totalLatency = Date.now() - startTime;
      const diagnostics = buildDiagnostics({
        connectionStatus: 'connected',
        selectedModel,
        activeKeySlot: slot,
        fallbackAttempts: keyIdx,
        totalAttempts: attempts.length + 1,
        httpStatus: 200,
        errorCategory: 'none',
        latencyMs: totalLatency,
        streamingStatus: 'streaming',
        configuredSlots: config.configuredSlots,
        attempts: [
          ...attempts,
          { slot, attemptNumber: attempts.length + 1, httpStatus: 200, category: 'success', latencyMs: Date.now() - attemptStart }
        ]
      });

      const stream = createPassthroughSseStream({
        probe,
        diagnostics,
        upstreamAbortController: upstreamAbort,
        requestSignal: signal,
        selectedModel,
        activeKeySlot: slot
      });

      return {
        ok: true,
        status: 200,
        isStream: true,
        stream,
        headers: buildSuccessHeaders(diagnostics),
        diagnostics
      };
    }
  }

  // All eligible keys exhausted
  const finalClassification = lastClassification || {
    httpStatus: 503,
    category: 'all_keys_failed',
    message: 'All configured OpenRouter API keys failed.',
    retryAfterSeconds: null
  };
  const diagnostics = buildDiagnostics({
    connectionStatus: 'error',
    selectedModel,
    activeKeySlot: lastAttemptSlot,
    fallbackAttempts: Math.max(0, config.eligibleKeys.length - 1),
    totalAttempts: attempts.length,
    httpStatus: finalClassification.httpStatus,
    errorCategory: finalClassification.category,
    latencyMs: Date.now() - startTime,
    streamingStatus: 'failed',
    configuredSlots: config.configuredSlots,
    attempts
  });

  const extraHeaders = finalClassification.retryAfterSeconds
    ? { 'Retry-After': String(finalClassification.retryAfterSeconds) }
    : {};

  return {
    ok: false,
    status: finalClassification.httpStatus,
    headers: extraHeaders,
    body: {
      error: {
        message: `All eligible OpenRouter API keys failed (${attempts.length} attempt${attempts.length === 1 ? '' : 's'}). Last error: ${finalClassification.message}`,
        category: finalClassification.category,
        httpStatus: finalClassification.httpStatus,
        model: selectedModel,
        retryAfterSeconds: finalClassification.retryAfterSeconds ?? null,
        diagnostics
      }
    },
    diagnostics
  };
}

function buildSuccessHeaders(diagnostics) {
  return {
    'X-Girionix-Provider': 'openrouter',
    'X-Girionix-Model': diagnostics.selectedModel,
    'X-Girionix-Key-Slot': String(diagnostics.activeKeySlot ?? ''),
    'X-Girionix-Fallback-Attempts': String(diagnostics.fallbackAttempts ?? 0),
    'X-Girionix-Total-Attempts': String(diagnostics.totalAttempts ?? 1),
    'X-Girionix-Latency-Ms': String(diagnostics.latencyMs ?? 0),
    'X-Girionix-Status': diagnostics.connectionStatus
  };
}

/**
 * Inspect configured OpenRouter key pool status safely without returning any secret values.
 * When verify=true, queries /auth/key for each configured slot server-side.
 */
export async function getOpenRouterPoolStatus({
  env = {},
  verify = false,
  fetchImpl = globalThis.fetch
} = {}) {
  const config = resolveOpenRouterConfig(env);
  const baseStatus = {
    provider: config.provider,
    configured: config.eligibleKeys.length > 0,
    configuredSlots: config.configuredSlots,
    totalConfiguredKeys: config.configuredSlots.length,
    fallbackEnabled: config.fallbackEnabled,
    fallbackOrder: config.fallbackOrder,
    maxRetries: config.maxRetries,
    baseUrl: config.baseUrl,
    defaultModel: config.defaultModel || null
  };

  if (!verify) {
    return baseStatus;
  }

  const slotHealth = [];
  for (const { slot, key } of config.eligibleKeys) {
    const t0 = Date.now();
    try {
      const res = await fetchImpl(`${config.baseUrl}/auth/key`, {
        method: 'GET',
        headers: {
          'Authorization': `Bearer ${key}`,
          'HTTP-Referer': 'https://girionix-ai.pages.dev',
          'X-Title': 'Girionix AI'
        }
      });
      const data = await res.json().catch(() => ({}));
      const latencyMs = Date.now() - t0;
      if (res.ok) {
        slotHealth.push({
          slot,
          status: 'valid',
          httpStatus: res.status,
          latencyMs,
          isFreeTier: Boolean(data?.data?.is_free_tier),
          limitRemaining: data?.data?.limit_remaining ?? null
        });
      } else {
        const cls = classifyOpenRouterFailure({ status: res.status, errorBody: data, headers: res.headers });
        slotHealth.push({
          slot,
          status: 'error',
          httpStatus: res.status,
          category: cls.category,
          latencyMs,
          message: cls.message
        });
      }
    } catch (err) {
      slotHealth.push({
        slot,
        status: 'network_error',
        httpStatus: 0,
        category: 'network_error',
        latencyMs: Date.now() - t0,
        message: sanitizeErrorText(err?.message || 'Network check failed')
      });
    }
  }

  return {
    ...baseStatus,
    slotHealth
  };
}

/**
 * Fetch available OpenRouter models server-side using the first configured eligible key (or unauthenticated fallback).
 */
export async function fetchOpenRouterModels({
  env = {},
  fetchImpl = globalThis.fetch
} = {}) {
  const config = resolveOpenRouterConfig(env);
  const url = `${config.baseUrl}/models`;
  const headers = {
    'HTTP-Referer': 'https://girionix-ai.pages.dev',
    'X-Title': 'Girionix AI'
  };

  if (config.eligibleKeys.length > 0) {
    for (const { key } of config.eligibleKeys) {
      try {
        const res = await fetchImpl(url, {
          method: 'GET',
          headers: { ...headers, 'Authorization': `Bearer ${key}` }
        });
        if (res.ok) {
          const data = await res.json();
          return { ok: true, status: 200, data };
        }
        if (res.status !== 401) {
          const errData = await res.json().catch(() => ({}));
          return { ok: false, status: res.status, data: errData };
        }
      } catch (_) {}
    }
  }

  const res = await fetchImpl(url, { method: 'GET', headers });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}
