// Ret godt — Cloudflare Worker entry point. Serves the app (static assets), the API and,
// later, the share pages. It is the only way in to D1, KV and the private photo bucket.
import type { Env } from './types.ts';
import { localeFromHeader, t } from './i18n.ts';
import { withSecurityHeaders } from './security.ts';
import { handleHealth } from './routes/health.ts';

function apiError(status: number, code: string, message: string, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

async function handleApi(request: Request, env: Env, path: string): Promise<Response> {
  const locale = localeFromHeader(request.headers.get('Accept-Language'));
  if (path === '/api/health') {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return apiError(405, 'METHOD_NOT_ALLOWED', t(locale, 'api.methodNotAllowed'), { Allow: 'GET, HEAD' });
    }
    return handleHealth(env);
  }
  return apiError(404, 'NOT_FOUND', t(locale, 'api.notFound'));
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // One canonical host, so cookies and share links have a single origin.
  if (url.hostname.startsWith('www.')) {
    url.hostname = url.hostname.slice('www.'.length);
    return Response.redirect(url.toString(), 301);
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return handleApi(request, env, url.pathname);
  }
  // Everything else is the app shell and its static files (run_worker_first: true sends
  // every request here first, so the Worker decides what is public).
  const asset = await env.ASSETS.fetch(request);
  if (asset.status === 404 && isAppNavigation(request, url)) {
    return env.ASSETS.fetch(new Request(new URL('/', url), request));
  }
  return asset;
}

/**
 * A page the app itself renders (/opskrift/…): a GET for HTML whose last path segment has no
 * file extension. Missing scripts, fonts and locale files keep their 404 instead of getting
 * the app shell (Cloudflare's single-page-application mode would answer those with HTML too).
 */
function isAppNavigation(request: Request, url: URL): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  const lastSegment = url.pathname.split('/').pop() ?? '';
  if (lastSegment.includes('.')) return false;
  return (request.headers.get('Accept') ?? '').includes('text/html');
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let response: Response;
    try {
      response = await route(request, env);
    } catch (error) {
      console.error('[fetch] unhandled error:', error);
      const locale = localeFromHeader(request.headers.get('Accept-Language'));
      response = apiError(500, 'INTERNAL', t(locale, 'api.internal'));
    }
    return withSecurityHeaders(response, env);
  },
} satisfies ExportedHandler<Env>;
