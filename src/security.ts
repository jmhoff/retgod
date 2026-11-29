import type { Env } from './types.ts';

/**
 * Only our own origin may load scripts, styles, fonts and images; nothing may frame
 * the app. Photos will be served by this Worker, so 'self' covers them; blob: and data:
 * are for previews of photos picked for upload.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Adds security headers to every response. Returns a new Response (asset responses are immutable). */
export function withSecurityHeaders(response: Response, env: Env): Response {
  // WebSocket upgrades (later: live updates) must be passed through untouched.
  if (response.status === 101) return response;
  const out = new Response(response.body, response);
  const headers = out.headers;
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=(), payment=()');
  // A private family app: nothing here belongs in search results.
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  if ((headers.get('Content-Type') ?? '').includes('text/html')) {
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  }
  if (env.APP_ENV !== 'local') {
    // No includeSubDomains yet: add it once every retgod.dk host is known to serve HTTPS
    // (it cannot be taken back for a year).
    headers.set('Strict-Transport-Security', 'max-age=31536000');
  }
  return out;
}
