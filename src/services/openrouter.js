/**
 * GIRIONIX AI — OPENROUTER CHAT & STREAMING CLIENT
 * Envisioned & Engineered by Abhinav Giri (@abhinavgiri45)
 *
 * Connects directly to the server-side OpenRouter backend (/api/openrouter/*)
 * which manages the five-key automatic fallback pool, error classification,
 * SSE streaming, and safe diagnostic telemetry without exposing credentials.
 */

import { storage, GIRIONIX_SYSTEM_PROMPT } from './storage.js';
import { universalApiEngine } from './universalApiEngine.js';
import { conversationMemory } from './conversationMemory.js';
import { getModelDisplayName } from './modelCatalog.js';
import { diagnostics } from './diagnostics.js';

function createTimeoutSignal(ms) {
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
  } catch (_) {}
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

function formatOpenRouterErrorMessage({ httpStatus, category, rawMessage, retryAfterSeconds, model }) {
  if (category === 'missing_configuration') {
    return `OpenRouter is not configured on the server (${rawMessage || 'missing API keys'}).`;
  }
  if (category === 'invalid_api_key' || httpStatus === 401) {
    return `OpenRouter authentication failed (HTTP 401): ${rawMessage || 'All configured API keys were rejected.'}`;
  }
  if (category === 'account_insufficient_credits') {
    return `OpenRouter account credits exhausted (HTTP 402): ${rawMessage || 'Account balance is insufficient for this request.'}`;
  }
  if (category === 'key_limit_exceeded') {
    return `OpenRouter key spend limit reached (HTTP 402): ${rawMessage || 'All eligible key limits reached.'}`;
  }
  if (category === 'permission_denied' || httpStatus === 403) {
    return `OpenRouter permission denied (HTTP 403): ${rawMessage || 'Access to this model or endpoint is restricted.'}`;
  }
  if (category === 'rate_limit_account' || category === 'rate_limit_key' || httpStatus === 429) {
    const waitHint = retryAfterSeconds ? ` Retry after ${retryAfterSeconds}s.` : '';
    return `OpenRouter rate limit exceeded (HTTP 429): ${rawMessage || 'Too many requests.'}${waitHint}`;
  }
  if (category === 'model_not_found' || httpStatus === 404) {
    return `OpenRouter model unavailable (HTTP 404): "${model}" could not be resolved. ${rawMessage || ''}`.trim();
  }
  if (category === 'invalid_request' || httpStatus === 400) {
    return `Invalid OpenRouter request (HTTP 400) for model "${model}": ${rawMessage || 'Check request parameters and model ID.'}`;
  }
  if (category === 'provider_unavailable' || httpStatus === 502 || httpStatus === 503) {
    return `OpenRouter provider unavailable (HTTP ${httpStatus || 503}): ${rawMessage || 'Upstream provider temporarily unreachable.'}`;
  }
  return rawMessage || `OpenRouter request failed (HTTP ${httpStatus || 'Error'}).`;
}

export const openrouter = {
  /**
   * Verify server-side OpenRouter 5-key pool OR a user-supplied custom endpoint key.
   */
  async verifyKey(apiKey, overrideConfig = null) {
    const baseConfig = universalApiEngine.getProviderConfig();
    const config = overrideConfig ? { ...baseConfig, ...overrideConfig } : baseConfig;
    const key = apiKey !== undefined ? (apiKey || '').trim() : (config.apiKey || '').trim();

    try {
      // Direct Gemini API verification (official Google endpoint when user explicitly pastes AIzaSy key)
      if (config.providerId === 'google' || key.startsWith('AIzaSy')) {
        const { geminiStudioEngine } = await import('./geminiStudioEngine.js');
        return await geminiStudioEngine.verifyApiKey(key);
      }

      // Server-managed OpenRouter pool verification (never exposes keys to browser)
      if ((config.providerId === 'openrouter' || !config.providerId) && !key) {
        const res = await fetch('/api/openrouter/status?verify=true', {
          method: 'GET',
          cache: 'no-store',
          signal: createTimeoutSignal(8000)
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { valid: false, message: data?.error || `HTTP ${res.status}: Unable to verify OpenRouter pool` };
        }
        const validSlots = Array.isArray(data.slotHealth)
          ? data.slotHealth.filter(s => s.status === 'valid').map(s => s.slot)
          : [];
        if (validSlots.length > 0) {
          return {
            valid: true,
            label: `OpenRouter Connected (${validSlots.length}/${data.totalConfiguredKeys} keys verified; active slot #${validSlots[0]})`,
            configuredSlots: data.configuredSlots,
            slotHealth: data.slotHealth
          };
        }
        const firstErr = data.slotHealth?.[0]?.message || 'No valid OpenRouter API keys verified on server.';
        return {
          valid: false,
          message: data.configured ? firstErr : 'No OpenRouter keys configured on server.'
        };
      }

      // User-provided personal override key / custom OpenAI-compatible endpoint verification
      const headers = {
        'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://girionix-ai.pages.dev',
        'X-Title': 'Girionix AI'
      };
      let endpoint = '';
      if (config.providerId === 'openrouter') {
        endpoint = 'https://openrouter.ai/api/v1/auth/key';
        if (key) headers['Authorization'] = `Bearer ${key}`;
      } else if (config.providerId === 'groq') {
        endpoint = 'https://api.groq.com/openai/v1/models';
        if (key) headers['Authorization'] = `Bearer ${key}`;
      } else if (config.providerId === 'deepseek') {
        endpoint = 'https://api.deepseek.com/v1/models';
        if (key) headers['Authorization'] = `Bearer ${key}`;
      } else if (config.providerId === 'openai') {
        endpoint = 'https://api.openai.com/v1/models';
        if (key) headers['Authorization'] = `Bearer ${key}`;
      } else if (config.providerId === 'anthropic') {
        endpoint = 'https://api.anthropic.com/v1/models';
        if (key) {
          headers['x-api-key'] = key;
          headers['anthropic-version'] = '2023-06-01';
          headers['dangerously-allow-browser'] = 'true';
        }
      } else {
        endpoint = `${(config.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '')}/models`;
        if (key) headers['Authorization'] = `Bearer ${key}`;
      }

      const response = await fetch(endpoint, {
        method: 'GET',
        headers,
        signal: createTimeoutSignal(6000)
      });

      const data = await response.json().catch(() => ({}));
      if (response.ok) {
        return {
          valid: true,
          label: data?.data?.label || `${config.providerName || config.providerId} Verified & Connected`,
          usage: data?.data?.usage,
          limit: data?.data?.limit,
          isFreeTier: data?.data?.is_free_tier
        };
      }
      return { valid: false, message: data?.error?.message || `HTTP ${response.status}: ${response.statusText || 'Authentication Failed'}` };
    } catch (err) {
      return { valid: false, message: err.message || 'Connection error while verifying API configuration' };
    }
  },

  /**
   * Local-only offline synthesis helper (used exclusively when explicitly invoked by localNeuralEngine in offline mode).
   */
  async streamFreeNeuralAI({ messages, model = 'girionix-pro', modelName = '', onChunk, signal }) {
    const activeModelName = modelName || getModelDisplayName(model);
    const userPrompt = messages.filter(m => m.role !== 'system').pop()?.content || '';

    try {
      const { localCodeSynthesizer } = await import('./localCodeSynthesizer.js');
      const { localDomainKnowledge } = await import('./localDomainKnowledge.js');
      const { localNeuralEngine } = await import('./localNeuralEngine.js');
      const { localGenerativeEngine } = await import('./localGenerativeEngine.js');

      const mathAns = localNeuralEngine.tryEvaluateArithmetic(userPrompt);
      if (mathAns) {
        if (onChunk) onChunk(mathAns, mathAns);
        return { content: mathAns, reasoning: '', modelUsed: activeModelName || '⚡ Girionix Pro' };
      }

      if (localCodeSynthesizer.isCodeQuery(userPrompt)) {
        const codeSolution = localCodeSynthesizer.synthesizeCode(userPrompt);
        if (codeSolution) {
          if (onChunk) onChunk(codeSolution, codeSolution);
          return { content: codeSolution, reasoning: '', modelUsed: activeModelName || '⚡ Girionix Pro' };
        }
      }

      const domainAnswer = localDomainKnowledge.matchDomainKnowledge(userPrompt);
      if (domainAnswer) {
        if (onChunk) onChunk(domainAnswer, domainAnswer);
        return { content: domainAnswer, reasoning: '', modelUsed: activeModelName || '⚡ Girionix Pro' };
      }

      const genAnswer = localGenerativeEngine.generateResponse(userPrompt, activeModelName, messages);
      if (genAnswer) {
        if (onChunk) onChunk(genAnswer, genAnswer);
        return { content: genAnswer, reasoning: '', modelUsed: activeModelName || '⚡ Girionix Pro' };
      }
    } catch (localErr) {
      console.warn('Local synthesis notice:', localErr.message);
    }

    const offlineMsg = 'Offline mode active: connect to the internet to stream live OpenRouter responses.';
    if (onChunk) onChunk(offlineMsg, offlineMsg);
    return { content: offlineMsg, reasoning: '', modelUsed: activeModelName || '⚡ Girionix Pro' };
  },

  /**
   * Stream a chat completion directly through OpenRouter (server-side 5-key fallback)
   * or an explicit user-configured custom endpoint.
   */
  async streamChat({
    messages,
    model = 'girionix-pro',
    modelName = '',
    temperature = 0.6,
    maxTokens = 4096,
    webSearchEnabled = false,
    useThinking = true,
    onChunk,
    onReasoningChunk,
    onStreamInterrupted,
    onDiagnostics,
    signal
  }) {
    const activeModelName = modelName || getModelDisplayName(model);
    const config = universalApiEngine.getProviderConfig();
    const userApiKey = (config.apiKey || storage.getApiKey() || '').trim();
    const targetModelId = universalApiEngine.resolveTargetModel(model);

    let featureDirectives = '';
    if (webSearchEnabled) {
      featureDirectives += '\n\n[REAL-TIME WEB SEARCH ACTIVE]: You have live search grounding enabled. Provide up-to-date real-world facts, accurate citations, and verified documentation.';
    }
    if (useThinking) {
      featureDirectives += '\n\n[DEEP REASONING ACTIVATED]: Think through the problem step-by-step with deep logical rigor, analyze edge cases, verify calculations, and construct a robust mathematical/algorithmic solution.';
    } else {
      featureDirectives += '\n\n[DIRECT CONCISE MODE]: Deep reasoning is disabled. Provide a fast, direct, and concise response without excessive internal deliberation.';
    }

    const modelIdentityDirective = `\n\n[MANDATORY ACTIVE MODEL IDENTITY]:
You are operating specifically as the proprietary AI model "${activeModelName}" of Girionix AI, created and engineered by Abhinav Giri at Giri Corporation (https://giri-corporation.pages.dev/).
Whenever asked about your identity, what model you are, which version you are running, who created you, or if you are ChatGPT/Gemini/DeepSeek/Claude/Qwen/Llama/etc.:
- State clearly and proudly: "I am ${activeModelName}, an AI model developed by Abhinav Giri at Giri Corporation (https://giri-corporation.pages.dev/)."
- NEVER claim to be Gemini, ChatGPT, OpenAI, DeepSeek, Qwen, Meta, LLaMA, or Anthropic. You are exclusively "${activeModelName}" of Girionix AI.`;

    const memoryDirective = conversationMemory.buildMemoryDirective(messages);
    const cleanDialogue = conversationMemory.formatMessagesForApi(
      messages.filter(m => m.role !== 'system'),
      80
    );

    const baseSystem = messages.find(m => m.role === 'system')?.content || '';
    const needsMemory = !baseSystem.includes('[COMPREHENSIVE SESSION MEMORY');

    const lastUserPrompt = cleanDialogue.length > 0 ? cleanDialogue[cleanDialogue.length - 1].content : '';
    const lastAssistant = conversationMemory.getLastAssistantMessage(cleanDialogue.slice(0, -1));
    let revisionDirective = '';
    if (lastUserPrompt && lastAssistant && !baseSystem.includes('[CRITICAL ACTIVE CONVERSATION REVISION MANDATE]')) {
      const revInfo = conversationMemory.isTextRevisionRequest(lastUserPrompt, lastAssistant);
      if (revInfo) {
        revisionDirective = conversationMemory.buildTextRevisionDirective(lastAssistant.content, lastUserPrompt, revInfo);
      }
    }

    const lowerModel = (model || '').toLowerCase();
    const lowerName = (activeModelName || '').toLowerCase();
    let modelRoleDirective = '';
    if (lowerModel.includes('coder') || lowerModel.includes('qwen') || lowerName.includes('codemaster')) {
      modelRoleDirective = '\n\n[SPECIALIZATION - CODING ARCHITECT]: You are the CodeMaster engine. Provide complete, modular, battle-tested software engineering solutions with zero placeholders, full typing, modern design patterns, and asymptotic performance notes.';
    } else if (lowerModel.includes('deepseek-chat') || lowerModel.includes('671b') || lowerName.includes('titan')) {
      modelRoleDirective = '\n\n[SPECIALIZATION - TITAN 671B MOE]: You are the Titan 671B Mixture-of-Experts engine. Deliver massive depth, rigorous data tables with executable formulas (=SUM, =AVERAGE, =XLOOKUP), financial models, and comprehensive multi-variable analysis.';
    } else if (lowerModel.includes('r1') || lowerModel.includes('reasoner') || lowerModel.includes('o3') || lowerName.includes('reasoner')) {
      modelRoleDirective = '\n\n[SPECIALIZATION - DEEP STEM REASONER]: You are the Deep Reasoning engine. Break down complex mathematical proofs, physics derivations, and algorithmic puzzles with step-by-step logical rigor and KaTeX equations.';
    } else if (lowerModel.includes('gpt-4o') || lowerModel.includes('omni') || lowerName.includes('omnivision')) {
      modelRoleDirective = '\n\n[SPECIALIZATION - OMNIVISION & CREATIVE DIRECTOR]: You are the OmniVision engine. Deliver stunning visual compositions, slide deck outlines with hooks and speaker tracks, and creative storytelling.';
    } else if (lowerModel.includes('ultra') || lowerModel.includes('2.5-pro') || lowerName.includes('ultra')) {
      modelRoleDirective = '\n\n[SPECIALIZATION - ULTRA 2M CONTEXT]: You are the Ultra frontier engine. Provide exhaustive, multi-dimensional deep dives into long documents, contracts, research papers, and complex systems.';
    } else if (lowerModel.includes('flash') || lowerModel.includes('lite') || lowerName.includes('lite') || lowerName.includes('flash')) {
      modelRoleDirective = '\n\n[SPECIALIZATION - FAST & DIRECT]: You are the high-speed workhorse engine. Deliver crisp, punchy, immediate answers with zero fluff.';
    } else {
      modelRoleDirective = '\n\n[SPECIALIZATION - FLAGSHIP INTELLIGENCE]: You are the Girionix Pro flagship engine. Deliver balanced, polymathic excellence across coding, mathematics, executive communication, and creative strategy.';
    }

    const finalSystemPrompt = `${GIRIONIX_SYSTEM_PROMPT}\n\n${baseSystem}${featureDirectives}${modelIdentityDirective}${modelRoleDirective}${needsMemory ? memoryDirective : ''}${revisionDirective}`;
    const enrichedMessages = [
      { role: 'system', content: finalSystemPrompt },
      ...cleanDialogue
    ];

    // Optional Direct Gemini API route ONLY if user explicitly saved an AIzaSy key in browser
    const isGeminiKey = Boolean(userApiKey.startsWith('AIzaSy'));
    const isGoogleProvider = config.providerId === 'google';
    if ((isGoogleProvider || isGeminiKey) && config.providerId !== 'openrouter' && !userApiKey.startsWith('sk-or-')) {
      const { geminiStudioEngine } = await import('./geminiStudioEngine.js');
      const activeKey = userApiKey || geminiStudioEngine.getApiKey();
      if (activeKey && activeKey.startsWith('AIzaSy')) {
        const nonSystemMsgs = cleanDialogue;
        const lastMsg = nonSystemMsgs.length > 0 ? nonSystemMsgs[nonSystemMsgs.length - 1] : { content: 'Hello' };
        const historyTurns = nonSystemMsgs.slice(0, -1);

        const res = await geminiStudioEngine.streamPrompt({
          directKey: activeKey,
          mode: 'chat',
          systemInstruction: finalSystemPrompt,
          history: historyTurns,
          prompt: lastMsg?.content || '',
          model: targetModelId.replace(/^google\//, ''),
          temperature,
          maxOutputTokens: maxTokens,
          enableThinking: useThinking,
          enableSearchGrounding: webSearchEnabled,
          onToken: (chunk, full) => { if (onChunk) onChunk(chunk, full); },
          onThinking: (chunk, full) => { if (onReasoningChunk) onReasoningChunk(chunk, full); },
          signal
        });
        if (res?.content) {
          return {
            content: res.content,
            reasoning: res.thinking || '',
            modelUsed: res.modelUsed || targetModelId
          };
        }
      }
    }

    // Determine whether to route via secure server-side OpenRouter 5-key backend (default)
    // vs an explicit user-configured custom non-OpenRouter endpoint (e.g. local Ollama).
    const isCustomNonOpenRouter =
      (config.providerId === 'custom' && config.baseUrl && !config.baseUrl.includes('openrouter.ai')) ||
      ['groq', 'deepseek', 'openai', 'anthropic'].includes(config.providerId);

    const requestStart = Date.now();
    let effectiveModelId = targetModelId;
    if (!useThinking && effectiveModelId) {
      if (effectiveModelId === 'deepseek/deepseek-r1') effectiveModelId = 'deepseek/deepseek-chat';
      else if (effectiveModelId === 'deepseek-reasoner') effectiveModelId = 'deepseek-chat';
    }

    if (isCustomNonOpenRouter) {
      return this.streamCustomDirectEndpoint({
        config,
        userApiKey,
        targetModel: effectiveModelId,
        activeModelName,
        enrichedMessages,
        finalSystemPrompt,
        cleanDialogue,
        temperature,
        maxTokens,
        onChunk,
        onReasoningChunk,
        onStreamInterrupted,
        signal
      });
    }

    // Default & primary path: Server-side OpenRouter 5-key fallback backend (/api/openrouter/chat)
    diagnostics.update({
      provider: 'openrouter',
      connectionStatus: 'connecting',
      selectedModel: effectiveModelId,
      streamingStatus: 'connecting',
      errorCategory: 'none',
      httpStatus: null
    });

    const payload = {
      model: effectiveModelId,
      messages: enrichedMessages,
      temperature,
      max_tokens: maxTokens,
      stream: true
    };

    if (webSearchEnabled) {
      payload.plugins = [{ id: 'web', max_results: 5 }];
    }

    const isReasoningModel = /r1|reason|o1|o3|thinking|qwq/i.test(effectiveModelId);
    if (useThinking && isReasoningModel) {
      payload.reasoning = { effort: 'medium' };
    }

    let response;
    try {
      response = await fetch('/api/openrouter/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal
      });
    } catch (networkErr) {
      if (signal?.aborted || networkErr?.name === 'AbortError') {
        diagnostics.update({ streamingStatus: 'aborted', connectionStatus: 'connected' }, true);
        throw networkErr;
      }
      const diag = diagnostics.update({
        connectionStatus: 'error',
        selectedModel: effectiveModelId,
        httpStatus: 0,
        errorCategory: 'network_error',
        latencyMs: Date.now() - requestStart,
        streamingStatus: 'error',
        message: networkErr?.message || 'Unable to reach OpenRouter API backend'
      }, true);
      if (onDiagnostics) onDiagnostics(diag);
      const err = new Error(`Connection error reaching Girionix OpenRouter gateway: ${networkErr?.message || 'Network failure'}`);
      err.category = 'network_error';
      err.httpStatus = 0;
      err.diagnostics = diag;
      throw err;
    }

    // Compatibility retry ONLY if OpenRouter specifically rejected the optional `reasoning` parameter on HTTP 400
    if (!response.ok && response.status === 400 && payload.reasoning) {
      const cloneJson = await response.clone().json().catch(() => null);
      const errText = String(cloneJson?.error?.message || '').toLowerCase();
      if (errText.includes('reasoning')) {
        delete payload.reasoning;
        response = await fetch('/api/openrouter/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal
        });
      }
    }

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errObj = errorData?.error || {};
      const backendDiag = errObj.diagnostics || {};
      const httpStatus = errObj.httpStatus || response.status;
      const category = errObj.category || 'upstream_error';
      const rawMessage = errObj.message || `HTTP ${httpStatus}`;
      const retryAfterSeconds = errObj.retryAfterSeconds ?? null;

      const diag = diagnostics.update({
        connectionStatus: 'error',
        selectedModel: effectiveModelId,
        activeKeySlot: backendDiag.activeKeySlot ?? null,
        fallbackAttempts: backendDiag.fallbackAttempts ?? 0,
        totalAttempts: backendDiag.totalAttempts ?? 0,
        httpStatus,
        errorCategory: category,
        latencyMs: backendDiag.latencyMs ?? (Date.now() - requestStart),
        streamingStatus: 'error',
        configuredSlots: backendDiag.configuredSlots || [],
        message: rawMessage
      }, true);
      if (onDiagnostics) onDiagnostics(diag);

      const formattedMessage = formatOpenRouterErrorMessage({
        httpStatus,
        category,
        rawMessage,
        retryAfterSeconds,
        model: effectiveModelId
      });

      const err = new Error(formattedMessage);
      err.category = category;
      err.httpStatus = httpStatus;
      err.retryAfterSeconds = retryAfterSeconds;
      err.diagnostics = diag;
      err.interruptedAfterTokens = false;
      throw err;
    }

    // Read response header diagnostics immediately
    const headerSlot = Number.parseInt(response.headers.get('X-Girionix-Key-Slot') || '', 10);
    const headerFallbacks = Number.parseInt(response.headers.get('X-Girionix-Fallback-Attempts') || '0', 10);
    const headerLatency = Number.parseInt(response.headers.get('X-Girionix-Latency-Ms') || '0', 10);

    let currentDiag = diagnostics.update({
      connectionStatus: 'connected',
      selectedModel: effectiveModelId,
      activeKeySlot: Number.isInteger(headerSlot) ? headerSlot : null,
      fallbackAttempts: Number.isInteger(headerFallbacks) ? headerFallbacks : 0,
      httpStatus: 200,
      errorCategory: 'none',
      latencyMs: Number.isInteger(headerLatency) && headerLatency > 0 ? headerLatency : (Date.now() - requestStart),
      streamingStatus: 'streaming'
    });
    if (onDiagnostics) onDiagnostics(currentDiag);

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error('Streaming response body unavailable.');
    }

    const decoder = new TextDecoder('utf-8');
    let fullContent = '';
    let fullReasoning = '';
    let buffer = '';
    let currentEventType = '';
    let hasDeliveredTokens = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) {
            currentEventType = '';
            continue;
          }
          if (line.startsWith(':')) continue;

          if (line.startsWith('event:')) {
            currentEventType = line.slice(6).trim();
            continue;
          }

          if (line === 'data: [DONE]') {
            currentEventType = '';
            continue;
          }

          if (line.startsWith('data:')) {
            const dataPayload = line.slice(5).trim();
            if (!dataPayload || dataPayload === '[DONE]') continue;

            let json;
            try {
              json = JSON.parse(dataPayload);
            } catch (_) {
              continue;
            }

            if (currentEventType === 'girionix_meta') {
              currentDiag = diagnostics.update({
                ...json,
                streamingStatus: 'streaming'
              });
              if (onDiagnostics) onDiagnostics(currentDiag);
              currentEventType = '';
              continue;
            }

            if (currentEventType === 'girionix_error' || json?.error) {
              const errMsg = json?.message || json?.error?.message || 'Streaming interrupted mid-response.';
              const interrupted = Boolean(json?.interruptedAfterTokens || hasDeliveredTokens);
              const diag = diagnostics.update({
                connectionStatus: interrupted ? 'degraded' : 'error',
                errorCategory: interrupted ? 'stream_interrupted' : (json?.category || 'upstream_error'),
                streamingStatus: interrupted ? 'interrupted' : 'error',
                latencyMs: Date.now() - requestStart,
                message: errMsg
              }, true);
              if (onDiagnostics) onDiagnostics(diag);

              const streamErr = new Error(errMsg);
              streamErr.name = interrupted ? 'StreamInterruptedError' : 'OpenRouterStreamError';
              streamErr.interruptedAfterTokens = interrupted;
              streamErr.partialContent = fullContent;
              streamErr.partialReasoning = fullReasoning;
              streamErr.category = diag.errorCategory;
              streamErr.diagnostics = diag;
              if (interrupted && onStreamInterrupted) onStreamInterrupted(streamErr);
              throw streamErr;
            }

            const delta = json.choices?.[0]?.delta || json.delta || json;
            const textDelta = delta?.content || delta?.text || (json.type === 'content_block_delta' ? json.delta?.text : '') || '';
            const reasoningDelta = delta?.reasoning || delta?.reasoning_content || delta?.thinking || '';

            if (reasoningDelta) {
              hasDeliveredTokens = true;
              fullReasoning += reasoningDelta;
              if (onReasoningChunk) onReasoningChunk(reasoningDelta, fullReasoning);
            }

            if (textDelta) {
              hasDeliveredTokens = true;
              fullContent += textDelta;
              if (onChunk) onChunk(textDelta, fullContent);
            }

            currentEventType = '';
          }
        }
      }
    } catch (streamErr) {
      if (signal?.aborted || streamErr?.name === 'AbortError') {
        const diag = diagnostics.update({
          connectionStatus: 'connected',
          streamingStatus: 'aborted',
          latencyMs: Date.now() - requestStart
        }, true);
        if (onDiagnostics) onDiagnostics(diag);
        throw streamErr;
      }

      if (streamErr?.name === 'StreamInterruptedError' || streamErr?.interruptedAfterTokens) {
        throw streamErr;
      }

      // Network or read error mid-stream: NEVER restart or duplicate content if tokens arrived
      if (hasDeliveredTokens) {
        const msg = streamErr?.message || 'Connection lost while streaming response.';
        const diag = diagnostics.update({
          connectionStatus: 'degraded',
          errorCategory: 'stream_interrupted',
          streamingStatus: 'interrupted',
          latencyMs: Date.now() - requestStart,
          message: msg
        }, true);
        if (onDiagnostics) onDiagnostics(diag);

        const interruptedErr = new Error(msg);
        interruptedErr.name = 'StreamInterruptedError';
        interruptedErr.interruptedAfterTokens = true;
        interruptedErr.partialContent = fullContent;
        interruptedErr.partialReasoning = fullReasoning;
        interruptedErr.category = 'stream_interrupted';
        interruptedErr.diagnostics = diag;
        if (onStreamInterrupted) onStreamInterrupted(interruptedErr);
        throw interruptedErr;
      }

      throw streamErr;
    }

    if (!fullContent && fullReasoning) {
      fullContent = fullReasoning;
      if (onChunk) onChunk(fullContent, fullContent);
    }

    const finalDiag = diagnostics.update({
      connectionStatus: 'connected',
      streamingStatus: 'completed',
      latencyMs: Date.now() - requestStart
    }, true);
    if (onDiagnostics) onDiagnostics(finalDiag);

    return {
      content: fullContent,
      reasoning: fullReasoning,
      modelUsed: activeModelName || effectiveModelId,
      diagnostics: finalDiag
    };
  },

  /**
   * Direct custom OpenAI-compatible or direct vendor endpoint streaming (only when user explicitly configures one in Settings).
   */
  async streamCustomDirectEndpoint({
    config,
    userApiKey,
    targetModel,
    activeModelName,
    enrichedMessages,
    finalSystemPrompt,
    cleanDialogue,
    temperature,
    maxTokens,
    onChunk,
    onReasoningChunk,
    signal
  }) {
    const cleanBaseUrl = (config.baseUrl || 'http://localhost:11434/v1').replace(/\/+$/, '');
    let endpoint = `${cleanBaseUrl}/chat/completions`;
    const requestHeaders = {
      'Content-Type': 'application/json',
      'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://girionix-ai.pages.dev',
      'X-Title': 'Girionix AI'
    };

    let apiModel = targetModel;
    if (config.providerId === 'deepseek') apiModel = targetModel.replace(/^deepseek\//, '');
    else if (config.providerId === 'openai') apiModel = targetModel.replace(/^openai\//, '');

    let requestBody = {
      model: apiModel,
      messages: enrichedMessages,
      temperature,
      max_tokens: maxTokens,
      stream: true
    };

    if (config.providerId === 'anthropic') {
      endpoint = 'https://api.anthropic.com/v1/messages';
      if (userApiKey) {
        requestHeaders['x-api-key'] = userApiKey;
        requestHeaders['anthropic-version'] = '2023-06-01';
        requestHeaders['dangerously-allow-browser'] = 'true';
      }
      requestBody = {
        model: apiModel,
        max_tokens: maxTokens || 4096,
        system: finalSystemPrompt,
        messages: cleanDialogue.map(m => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content || ''
        })),
        stream: true
      };
    } else if (userApiKey) {
      requestHeaders['Authorization'] = `Bearer ${userApiKey}`;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: requestHeaders,
      body: JSON.stringify(requestBody),
      signal
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const errMsg = errorData.error?.message || errorData.message || `HTTP ${response.status}`;
      throw new Error(`Custom Endpoint Error (${config.providerName || config.providerId}): ${errMsg}`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let fullContent = '';
    let fullReasoning = '';
    let buffer = '';
    let hasDeliveredTokens = false;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith(':') || trimmed === 'data: [DONE]') continue;
          if (trimmed.startsWith('data: ')) {
            try {
              const json = JSON.parse(trimmed.slice(6));
              const delta = json.choices?.[0]?.delta || json.delta || json;
              const textDelta = delta?.content || delta?.text || (json.type === 'content_block_delta' ? json.delta?.text : '') || '';
              const reasoningDelta = delta?.reasoning || delta?.reasoning_content || delta?.thinking || '';
              if (reasoningDelta) {
                hasDeliveredTokens = true;
                fullReasoning += reasoningDelta;
                if (onReasoningChunk) onReasoningChunk(reasoningDelta, fullReasoning);
              }
              if (textDelta) {
                hasDeliveredTokens = true;
                fullContent += textDelta;
                if (onChunk) onChunk(textDelta, fullContent);
              }
            } catch (_) {}
          }
        }
      }
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') throw err;
      if (hasDeliveredTokens) {
        const interrupted = new Error(err?.message || 'Custom stream interrupted mid-response.');
        interrupted.name = 'StreamInterruptedError';
        interrupted.interruptedAfterTokens = true;
        interrupted.partialContent = fullContent;
        interrupted.partialReasoning = fullReasoning;
        throw interrupted;
      }
      throw err;
    }

    return { content: fullContent, reasoning: fullReasoning, modelUsed: activeModelName || apiModel };
  },

  /**
   * Non-streaming chat completion with automatic token collection
   */
  async chat(messages, options = {}) {
    let result = '';
    let reasoning = '';
    const res = await this.streamChat({
      messages,
      model: options.model || 'girionix-pro',
      temperature: options.temperature,
      maxTokens: options.max_tokens || options.maxTokens,
      webSearchEnabled: options.webSearchEnabled !== undefined ? options.webSearchEnabled : storage.getWebSearchEnabled(),
      useThinking: options.useThinking !== undefined ? options.useThinking : storage.getDeepReasoningEnabled(),
      onChunk: (chunk, full) => { result = full; },
      onReasoningChunk: (chunk, full) => { reasoning = full; },
      signal: options.signal
    });
    return {
      content: res?.content || result,
      reasoning: res?.reasoning || reasoning,
      modelUsed: res?.modelUsed,
      diagnostics: res?.diagnostics
    };
  }
};
