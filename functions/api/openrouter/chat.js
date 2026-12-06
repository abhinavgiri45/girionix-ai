import { executeOpenRouterChat, sanitizeErrorText } from '../../../shared/openrouterEngine.js';

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed =
    origin === 'https://girionix-ai.pages.dev' ||
    /^https:\/\/[a-z0-9-]+\.girionix-ai\.pages\.dev$/i.test(origin) ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
    origin === 'capacitor://localhost' ||
    origin === 'ionic://localhost';

  if (!allowed) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin'
  };
}

export async function onRequest(context) {
  const { request, env } = context;
  const corsHeaders = getCorsHeaders(request);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (request.method !== 'POST') {
    return new Response(
      JSON.stringify({ error: { message: 'Method not allowed. Use POST.', category: 'method_not_allowed', httpStatus: 405 } }),
      {
        status: 405,
        headers: { 'Content-Type': 'application/json', 'Allow': 'POST, OPTIONS', ...corsHeaders }
      }
    );
  }

  let payload;
  try {
    payload = await request.json();
  } catch (_) {
    return new Response(
      JSON.stringify({ error: { message: 'Invalid JSON request body.', category: 'invalid_request', httpStatus: 400 } }),
      {
        status: 400,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      }
    );
  }

  const referer = request.headers.get('Origin') || request.headers.get('Referer') || 'https://girionix-ai.pages.dev';

  try {
    const result = await executeOpenRouterChat({
      env,
      payload,
      signal: request.signal,
      referer
    });

    if (!result.ok) {
      return new Response(JSON.stringify(result.body), {
        status: result.status,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...corsHeaders,
          ...(result.headers || {})
        }
      });
    }

    if (result.isStream) {
      return new Response(result.stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'Connection': 'keep-alive',
          ...corsHeaders,
          ...(result.headers || {})
        }
      });
    }

    return new Response(JSON.stringify(result.body), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...corsHeaders,
        ...(result.headers || {})
      }
    });
  } catch (err) {
    if (err?.name === 'AbortError' || request.signal?.aborted) {
      return new Response(null, { status: 499, headers: corsHeaders });
    }
    return new Response(
      JSON.stringify({
        error: {
          message: sanitizeErrorText(err?.message || 'Internal OpenRouter proxy error'),
          category: 'internal_error',
          httpStatus: 500
        }
      }),
      {
        status: 500,
        headers: { 'Content-Type': 'application/json', ...corsHeaders }
      }
    );
  }
}
