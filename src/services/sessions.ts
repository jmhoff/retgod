// Sessions in KV. The cookie holds a random token; KV holds only its SHA-256 hash.
// Sliding expiry: a session lives SESSION_TTL_SECONDS after it was last renewed, and is
// renewed at most once a day, so active users stay logged in with ~1 KV write per day.
import { randomToken, sha256Hex, TOKEN_PATTERN } from '../lib/crypto.ts';
import type { Env, User } from '../types.ts';

export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 90;
const RENEW_AFTER_MS = 24 * 60 * 60 * 1000;
/**
 * __Host-: only set by this exact host over HTTPS, never by a subdomain. Local dev runs on
 * plain http, where some browsers (Safari) drop Secure cookies, so it uses a plain name.
 */
const cookieName = (env: Env) => (env.APP_ENV === 'local' ? 'session' : '__Host-session');
const cookieFlags = (env: Env) => `Path=/; HttpOnly;${env.APP_ENV === 'local' ? '' : ' Secure;'} SameSite=Lax`;

interface SessionData {
  userId: string;
  createdAt: number;
  renewedAt: number;
}

const kvKey = (hash: string) => `session:${hash}`;

export function sessionCookie(env: Env, token: string): string {
  return `${cookieName(env)}=${token}; ${cookieFlags(env)}; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function clearedSessionCookie(env: Env): string {
  return `${cookieName(env)}=; ${cookieFlags(env)}; Max-Age=0`;
}

function readCookie(request: Request, env: Env): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === cookieName(env)) {
      const value = rest.join('=');
      return TOKEN_PATTERN.test(value) ? value : null;
    }
  }
  return null;
}

/** Creates a session and returns the Set-Cookie value. */
export async function createSession(env: Env, userId: string): Promise<string> {
  const token = randomToken();
  const now = Date.now();
  const data: SessionData = { userId, createdAt: now, renewedAt: now };
  await env.SESSIONS.put(kvKey(await sha256Hex(token)), JSON.stringify(data), { expirationTtl: SESSION_TTL_SECONDS });
  return sessionCookie(env, token);
}

export interface Authenticated {
  user: User;
  sessionHash: string;
  /** Set-Cookie value when the session was renewed. */
  renewedCookie: string | null;
}

export async function authenticate(request: Request, env: Env): Promise<Authenticated | null> {
  const token = readCookie(request, env);
  if (!token) return null;
  const sessionHash = await sha256Hex(token);
  const session = await env.SESSIONS.get<SessionData>(kvKey(sessionHash), 'json');
  if (!session) return null;

  const user = await env.DB.prepare('SELECT id, email, name, last_collection_id FROM users WHERE id = ?')
    .bind(session.userId)
    .first<User>();
  if (!user) {
    await env.SESSIONS.delete(kvKey(sessionHash));
    return null;
  }

  let renewedCookie: string | null = null;
  if (Date.now() - session.renewedAt >= RENEW_AFTER_MS) {
    session.renewedAt = Date.now();
    await env.SESSIONS.put(kvKey(sessionHash), JSON.stringify(session), { expirationTtl: SESSION_TTL_SECONDS });
    renewedCookie = sessionCookie(env, token);
  }
  return { user, sessionHash, renewedCookie };
}

export async function destroySession(env: Env, sessionHash: string): Promise<void> {
  await env.SESSIONS.delete(kvKey(sessionHash));
}
