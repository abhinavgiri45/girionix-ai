import { fetchOpenRouterModels, sanitizeErrorText } from '../../../shared/openrouterEngine.js';

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'GET') {
    return new Response(
      JSON.stringify({ error: { message: 'Method not allowed. Use GET.' } }),
      { status: 405, headers: { 'Content-Type': 'application/json', 'Allow': 'GET' } }
    );
  }

  try {
    const result = await fetchOpenRouterModels({ env });
    return new Response(JSON.stringify(result.data), {
      status: result.status,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
      }
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: { message: sanitizeErrorText(err?.message || 'Failed to fetch OpenRouter models') } }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
