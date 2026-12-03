// Ret god — Cloudflare Worker entry point. Serves the app (static assets), the API and,
// later, the share pages. It is the only way in to D1, KV and the private photo bucket.
import type { Env } from './types.ts';
import { localeFromHeader, t } from './i18n.ts';
import { ApiError, type AuthedCtx, type Ctx } from './lib/http.ts';
import { withSecurityHeaders } from './security.ts';
import { handleHealth } from './routes/health.ts';
import { logout, startLogin, verifyLogin } from './routes/auth.ts';
import { getMe, updateMe } from './routes/me.ts';
import {
  acceptInvite,
  deleteCollectionRoute,
  deleteInvites,
  getMembers,
  lookupInvite,
  patchCollection,
  postCollection,
  postInvite,
} from './routes/collections.ts';
import {
  askRecipe,
  getStepIngredients,
  deleteRecipeRoute,
  getCollectionRecipes,
  getCollectionTags,
  getRecipe,
  getSource,
  getSourceImage,
  importPhoto,
  getVersion,
  getVersions,
  importRecipe,
  postRecipe,
  putRecipe,
  putTags,
  restoreVersion,
  search,
} from './routes/recipes.ts';
import { deletePhoto, getPhoto, postPhoto, putPrimaryPhoto } from './routes/photos.ts';
import { deleteShare, handleSharePage, handleSharePhoto, postShare } from './routes/share.ts';
import { authenticate } from './services/sessions.ts';

type PublicHandler = (ctx: Ctx, ...params: string[]) => Promise<Response>;
type AuthedHandler = (ctx: AuthedCtx, ...params: string[]) => Promise<Response>;
interface Route {
  method: string;
  pattern: RegExp;
  handler: PublicHandler | AuthedHandler;
  auth: boolean;
}

const ID = '([0-9a-f-]{36})';
const routes: Route[] = [
  { method: 'GET', pattern: /^\/api\/health$/, handler: (ctx: Ctx) => handleHealth(ctx.env), auth: false },
  { method: 'POST', pattern: /^\/api\/auth\/start$/, handler: startLogin, auth: false },
  { method: 'POST', pattern: /^\/api\/auth\/verify$/, handler: verifyLogin, auth: false },
  { method: 'POST', pattern: /^\/api\/auth\/logout$/, handler: logout, auth: true },
  { method: 'GET', pattern: /^\/api\/me$/, handler: getMe, auth: true },
  { method: 'PATCH', pattern: /^\/api\/me$/, handler: updateMe, auth: true },
  { method: 'POST', pattern: /^\/api\/collections$/, handler: postCollection, auth: true },
  { method: 'PATCH', pattern: new RegExp(`^/api/collections/${ID}$`), handler: patchCollection, auth: true },
  { method: 'DELETE', pattern: new RegExp(`^/api/collections/${ID}$`), handler: deleteCollectionRoute, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/collections/${ID}/recipes$`), handler: getCollectionRecipes, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/collections/${ID}/recipes$`), handler: postRecipe, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/collections/${ID}/tags$`), handler: getCollectionTags, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/collections/${ID}/import$`), handler: importRecipe, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/collections/${ID}/import-photo$`), handler: importPhoto, auth: true },
  { method: 'GET', pattern: /^\/api\/search$/, handler: search, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/recipes/${ID}$`), handler: getRecipe, auth: true },
  { method: 'PUT', pattern: new RegExp(`^/api/recipes/${ID}$`), handler: putRecipe, auth: true },
  { method: 'DELETE', pattern: new RegExp(`^/api/recipes/${ID}$`), handler: deleteRecipeRoute, auth: true },
  { method: 'PUT', pattern: new RegExp(`^/api/recipes/${ID}/tags$`), handler: putTags, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/recipes/${ID}/source$`), handler: getSource, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/recipes/${ID}/source/images/(\\d{1,2})$`), handler: getSourceImage, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/recipes/${ID}/versions$`), handler: getVersions, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/recipes/${ID}/versions/(\\d{1,6})$`), handler: getVersion, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/recipes/${ID}/restore$`), handler: restoreVersion, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/recipes/${ID}/ask$`), handler: askRecipe, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/recipes/${ID}/step-ingredients$`), handler: getStepIngredients, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/recipes/${ID}/photos$`), handler: postPhoto, auth: true },
  { method: 'PUT', pattern: new RegExp(`^/api/recipes/${ID}/primary-photo$`), handler: putPrimaryPhoto, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/recipes/${ID}/share$`), handler: postShare, auth: true },
  { method: 'DELETE', pattern: new RegExp(`^/api/recipes/${ID}/share$`), handler: deleteShare, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/photos/${ID}/(large|thumb)$`), handler: getPhoto, auth: true },
  { method: 'DELETE', pattern: new RegExp(`^/api/photos/${ID}$`), handler: deletePhoto, auth: true },
  { method: 'GET', pattern: new RegExp(`^/api/collections/${ID}/members$`), handler: getMembers, auth: true },
  { method: 'POST', pattern: new RegExp(`^/api/collections/${ID}/invites$`), handler: postInvite, auth: true },
  { method: 'DELETE', pattern: new RegExp(`^/api/collections/${ID}/invites$`), handler: deleteInvites, auth: true },
  { method: 'POST', pattern: /^\/api\/invites\/lookup$/, handler: lookupInvite, auth: false },
  { method: 'POST', pattern: /^\/api\/invites\/accept$/, handler: acceptInvite, auth: true },
];

function errorResponse(error: ApiError, ctx: Pick<Ctx, 'locale'>, headers: Headers = new Headers()): Response {
  headers.set('Cache-Control', 'no-store');
  if (error.code === 'METHOD_NOT_ALLOWED' && typeof error.extra.allow === 'string') headers.set('Allow', error.extra.allow);
  const extra = Object.fromEntries(Object.entries(error.extra).filter(([key]) => key !== 'allow'));
  return Response.json(
    { error: { code: error.code, message: t(ctx.locale, `api.errors.${error.code}`), ...extra } },
    { status: error.status, headers },
  );
}

async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  const locale = localeFromHeader(request.headers.get('Accept-Language'));
  const ctx: Ctx = { request, env, url, locale, responseHeaders: new Headers() };
  try {
    // CSRF: browsers always send Origin on cross-site writes; refuse any that is not ours.
    // (SameSite=Lax cookies already keep cross-site POSTs anonymous; this is the second lock.)
    const origin = request.headers.get('Origin');
    if (request.method !== 'GET' && request.method !== 'HEAD' && origin !== null && origin !== url.origin) {
      throw new ApiError(403, 'FORBIDDEN_ORIGIN');
    }

    const matching = routes.filter((r) => r.pattern.test(url.pathname));
    if (matching.length === 0) throw new ApiError(404, 'NOT_FOUND');
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const route = matching.find((r) => r.method === method);
    if (!route) {
      const allowed = matching.flatMap((r) => (r.method === 'GET' ? ['GET', 'HEAD'] : [r.method]));
      throw new ApiError(405, 'METHOD_NOT_ALLOWED', { allow: [...new Set(allowed)].join(', ') });
    }
    const params = url.pathname.match(route.pattern)?.slice(1) ?? [];

    let response: Response;
    if (route.auth) {
      const auth = await authenticate(request, env);
      if (!auth) throw new ApiError(401, 'UNAUTHORIZED');
      if (auth.renewedCookie) ctx.responseHeaders.append('Set-Cookie', auth.renewedCookie);
      response = await (route.handler as AuthedHandler)({ ...ctx, user: auth.user, sessionHash: auth.sessionHash }, ...params);
    } else {
      response = await (route.handler as PublicHandler)(ctx, ...params);
    }

    if ([...ctx.responseHeaders.keys()].length === 0) return response;
    const out = new Response(response.body, response);
    ctx.responseHeaders.forEach((value, key) => out.headers.append(key, value));
    return out;
  } catch (error) {
    if (error instanceof ApiError) return errorResponse(error, ctx, error.status === 401 ? new Headers() : ctx.responseHeaders);
    throw error;
  }
}

export async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // One canonical host, so cookies and share links have a single origin.
  if (url.hostname.startsWith('www.')) {
    url.hostname = url.hostname.slice('www.'.length);
    return Response.redirect(url.toString(), 301);
  }

  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    return handleApi(request, env, url);
  }

  // Public share pages: /d/<token> and their photos.
  const share = url.pathname.match(/^\/d\/([A-Za-z0-9_-]{1,64})(?:\/foto\/([0-9a-f-]{36})\/(large|thumb))?\/?$/);
  if (share && (request.method === 'GET' || request.method === 'HEAD')) {
    const [, token = '', photoId, size] = share;
    if (photoId && size) {
      try {
        return await handleSharePhoto(env, request, token, photoId, size as 'large' | 'thumb');
      } catch (error) {
        if (error instanceof ApiError) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
        throw error;
      }
    }
    return handleSharePage(env, url, token, localeFromHeader(request.headers.get('Accept-Language')));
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
 * A page the app itself renders (/join, later /opskrift/…): a GET for HTML whose last path
 * segment has no file extension. Missing scripts, fonts and locale files keep their 404
 * instead of getting the app shell.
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
      console.error('[fetch] unhandled error:', error instanceof Error ? `${error.name}: ${error.message}` : error);
      const locale = localeFromHeader(request.headers.get('Accept-Language'));
      response = errorResponse(new ApiError(500, 'INTERNAL'), { locale });
    }
    return withSecurityHeaders(response, env);
  },
} satisfies ExportedHandler<Env>;
