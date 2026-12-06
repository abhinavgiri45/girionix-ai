import { getOpenRouterPoolStatus, sanitizeErrorText } from '../../../shared/openrouterEngine.js';

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== 'GET') {
    return new Response(
      JSON.stringify({ error: { message: 'Method not allowed. Use GET.' } }),
      { status: 405, headers: { 'Content-Type': 'application/json', 'Allow': 'GET' } }
    );
  }

  try {
    const url = new URL(request.url);
    const verify = url.searchParams.get('verify') === 'true';
    const status = await getOpenRouterPoolStatus({ env, verify });
    return new Response(JSON.stringify(status), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store'
      }
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: sanitizeErrorText(err?.message || 'Status inspection failed') }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
}
