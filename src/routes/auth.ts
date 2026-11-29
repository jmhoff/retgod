// Login with a one-time code by email (the plan: code only, no Google, invite-only).
//
//   POST /api/auth/start   { email, invite? } → emails a 6-digit code, returns { attempt_id }
//   POST /api/auth/verify  { attempt_id, code } → session cookie; joins the invite's collection
//   POST /api/auth/logout
//
// Who may log in: existing users, OWNER_EMAIL, and anyone holding a valid invitation link.
// Codes live in KV as SHA-256 hashes bound to the attempt id, for 10 minutes, 5 tries.
import { localeFromHeader, t } from '../i18n.ts';
import { randomCode, sha256Hex, timingSafeEqualHex } from '../lib/crypto.ts';
import { ApiError, clientIp, json, nowIso, readJson, type AuthedCtx, type Ctx } from '../lib/http.ts';
import { sendLoginCode } from '../services/email.ts';
import { checkRateLimit, resetRateLimit } from '../services/rateLimit.ts';
import { createSession, clearedSessionCookie, destroySession } from '../services/sessions.ts';
import { createCollection, findValidInvite, joinCollection, listCollections, type ValidInvite } from '../services/collections.ts';
import type { Env } from '../types.ts';

const CODE_TTL_SECONDS = 600;
const MAX_CODE_ATTEMPTS = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ATTEMPT_PATTERN = /^[0-9a-f-]{36}$/;

interface LoginAttempt {
  email: string;
  codeHash: string;
  attempts: number;
  /** Raw invite token, kept server-side for the 10 minutes so verify can join with it. */
  invite: string | null;
}

const attemptKey = (id: string) => `login:${id}`;

function normaliseEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) throw new ApiError(400, 'INVALID_EMAIL');
  return email;
}

function isOwner(env: Env, email: string): boolean {
  return Boolean(env.OWNER_EMAIL) && env.OWNER_EMAIL!.trim().toLowerCase() === email;
}

/** May this address log in? Returns the invite to join, if one was used. */
async function checkAccess(env: Env, email: string, inviteToken: string | null): Promise<{ allowed: boolean; invite: ValidInvite | null }> {
  const invite = inviteToken ? await findValidInvite(env.DB, inviteToken) : null;
  if (invite || isOwner(env, email)) return { allowed: true, invite };
  const user = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  return { allowed: Boolean(user), invite: null };
}

export async function startLogin(ctx: Ctx): Promise<Response> {
  const { env, request } = ctx;
  const body = await readJson(request);
  const email = normaliseEmail(body.email);
  const inviteToken = typeof body.invite === 'string' ? body.invite : null;

  const ip = clientIp(request);
  if (!(await checkRateLimit(env.SESSIONS, `login_ip:${ip}`, 10, 600)) || !(await checkRateLimit(env.SESSIONS, `login_addr:${email}`, 10, 3600))) {
    throw new ApiError(429, 'TOO_MANY_REQUESTS');
  }

  const { allowed } = await checkAccess(env, email, inviteToken);
  if (!allowed) throw new ApiError(403, 'NOT_INVITED');

  const attemptId = crypto.randomUUID();
  const code = randomCode();
  const attempt: LoginAttempt = { email, codeHash: await sha256Hex(`${attemptId}:${code}`), attempts: 0, invite: inviteToken };
  await env.SESSIONS.put(attemptKey(attemptId), JSON.stringify(attempt), { expirationTtl: CODE_TTL_SECONDS });

  try {
    await sendLoginCode(env, email, code, localeFromHeader(request.headers.get('Accept-Language')), CODE_TTL_SECONDS / 60);
  } catch (error) {
    await env.SESSIONS.delete(attemptKey(attemptId));
    throw error;
  }
  return json({ attempt_id: attemptId, expires_in: CODE_TTL_SECONDS });
}

export async function verifyLogin(ctx: Ctx): Promise<Response> {
  const { env, request } = ctx;
  const body = await readJson(request);
  const attemptId = typeof body.attempt_id === 'string' ? body.attempt_id : '';
  const code = typeof body.code === 'string' ? body.code.replace(/\s/g, '') : '';
  if (!ATTEMPT_PATTERN.test(attemptId) || !/^\d{6}$/.test(code)) throw new ApiError(400, 'INVALID_LOGIN_CODE');

  if (!(await checkRateLimit(env.SESSIONS, `verify_ip:${clientIp(request)}`, 30, 600))) {
    throw new ApiError(429, 'TOO_MANY_REQUESTS');
  }

  const attempt = await env.SESSIONS.get<LoginAttempt>(attemptKey(attemptId), 'json');
  if (!attempt) throw new ApiError(400, 'LOGIN_CODE_EXPIRED');

  if (!timingSafeEqualHex(await sha256Hex(`${attemptId}:${code}`), attempt.codeHash)) {
    attempt.attempts += 1;
    if (attempt.attempts >= MAX_CODE_ATTEMPTS) {
      await env.SESSIONS.delete(attemptKey(attemptId));
      throw new ApiError(400, 'LOGIN_CODE_EXPIRED');
    }
    await env.SESSIONS.put(attemptKey(attemptId), JSON.stringify(attempt), { expirationTtl: CODE_TTL_SECONDS });
    throw new ApiError(400, 'INVALID_LOGIN_CODE', { attempts_left: MAX_CODE_ATTEMPTS - attempt.attempts });
  }
  await env.SESSIONS.delete(attemptKey(attemptId));

  // Access may have changed in the meantime (invite revoked or expired).
  const { allowed, invite } = await checkAccess(env, attempt.email, attempt.invite);
  if (!allowed) throw new ApiError(403, 'NOT_INVITED');

  // The send limit protects other people's inboxes; proving the mailbox is yours resets it.
  await resetRateLimit(env.SESSIONS, `login_addr:${attempt.email}`);

  const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(attempt.email).first<{ id: string }>();
  const userId = existing?.id ?? crypto.randomUUID();
  if (existing) {
    await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(nowIso(), userId).run();
  } else {
    await env.DB.prepare('INSERT INTO users (id, email, last_login_at) VALUES (?, ?, ?)').bind(userId, attempt.email, nowIso()).run();
  }

  if (invite) {
    await joinCollection(env.DB, invite.collection_id, userId);
  } else if (isOwner(env, attempt.email) && (await listCollections(env.DB, userId)).length === 0) {
    await createCollection(env.DB, userId, t(ctx.locale, 'collections.defaultName'), ctx.locale);
  }

  ctx.responseHeaders.append('Set-Cookie', await createSession(env, userId));
  return json({ ok: true, new_user: !existing, joined_collection_id: invite?.collection_id ?? null });
}

export async function logout(ctx: AuthedCtx): Promise<Response> {
  await destroySession(ctx.env, ctx.sessionHash);
  ctx.responseHeaders.append('Set-Cookie', clearedSessionCookie());
  return json({ ok: true });
}
