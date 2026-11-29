// Login with a one-time code by email (the plan: code only, no Google, invite-only).
//
//   POST /api/auth/start   { email, invite? } → { attempt_id } (a code is emailed if the address may log in)
//   POST /api/auth/verify  { attempt_id, code } → session cookie; joins the invite's collection
//   POST /api/auth/logout
//
// Who may log in: existing users, OWNER_EMAIL, and anyone holding a valid invitation link.
// /start answers the same either way, so it cannot be used to find out who uses the app;
// for an address without access no mail is sent and no code will ever match.
//
// Attempts live in D1 (migration 002): every try is counted and a code is used up with
// one atomic statement each, so parallel requests cannot get extra guesses or two sessions.
import { localeFromHeader, t } from '../i18n.ts';
import { randomCode, sha256Hex, timingSafeEqualHex, TOKEN_PATTERN } from '../lib/crypto.ts';
import { ApiError, clientIp, json, nowIso, readJson, type AuthedCtx, type Ctx } from '../lib/http.ts';
import { sendLoginCode } from '../services/email.ts';
import { checkRateLimit, resetRateLimit } from '../services/rateLimit.ts';
import { createSession, clearedSessionCookie, destroySession } from '../services/sessions.ts';
import { createCollection, findValidInviteByHash, joinCollection, listCollections, type ValidInvite } from '../services/collections.ts';
import type { Env } from '../types.ts';

const CODE_TTL_SECONDS = 600;
const MAX_CODE_ATTEMPTS = 5;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ATTEMPT_PATTERN = /^[0-9a-f-]{36}$/;

function normaliseEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) throw new ApiError(400, 'INVALID_EMAIL');
  return email;
}

function isOwner(env: Env, email: string): boolean {
  return Boolean(env.OWNER_EMAIL) && env.OWNER_EMAIL!.trim().toLowerCase() === email;
}

/** May this address log in? Returns the invite to join, if one was used. */
async function checkAccess(env: Env, email: string, inviteHash: string | null): Promise<{ allowed: boolean; invite: ValidInvite | null }> {
  const invite = inviteHash ? await findValidInviteByHash(env.DB, inviteHash) : null;
  if (invite || isOwner(env, email)) return { allowed: true, invite };
  const user = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  return { allowed: Boolean(user), invite: null };
}

export async function startLogin(ctx: Ctx): Promise<Response> {
  const { env, request } = ctx;
  const body = await readJson(request);
  const email = normaliseEmail(body.email);
  const inviteHash = typeof body.invite === 'string' && TOKEN_PATTERN.test(body.invite) ? await sha256Hex(body.invite) : null;

  const ip = clientIp(request);
  if (!(await checkRateLimit(env.SESSIONS, `login_ip:${ip}`, 10, 600)) || !(await checkRateLimit(env.SESSIONS, `login_addr:${email}`, 10, 3600))) {
    throw new ApiError(429, 'TOO_MANY_REQUESTS');
  }

  const { allowed } = await checkAccess(env, email, inviteHash);
  const attemptId = crypto.randomUUID();
  const code = randomCode();
  // Without access the stored hash is of a code nobody receives, so verify just says "wrong code".
  const codeHash = await sha256Hex(`${attemptId}:${allowed ? code : randomCode() + crypto.randomUUID()}`);
  const expiresAt = new Date(Date.now() + CODE_TTL_SECONDS * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_attempts WHERE expires_at < ?').bind(nowIso()),
    env.DB.prepare('INSERT INTO login_attempts (id, email, code_hash, invite_hash, expires_at) VALUES (?, ?, ?, ?, ?)').bind(
      attemptId,
      email,
      codeHash,
      inviteHash,
      expiresAt,
    ),
  ]);

  if (allowed) {
    try {
      await sendLoginCode(env, email, code, localeFromHeader(request.headers.get('Accept-Language')), CODE_TTL_SECONDS / 60);
    } catch (error) {
      await env.DB.prepare('DELETE FROM login_attempts WHERE id = ?').bind(attemptId).run();
      throw error;
    }
  }
  return json({ attempt_id: attemptId, expires_in: CODE_TTL_SECONDS });
}

interface AttemptRow {
  email: string;
  code_hash: string;
  invite_hash: string | null;
  attempts: number;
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

  // Count this try first, atomically: once attempts reaches the limit no row comes back.
  const attempt = await env.DB.prepare(
    `UPDATE login_attempts SET attempts = attempts + 1
      WHERE id = ? AND attempts < ? AND expires_at > ?
      RETURNING email, code_hash, invite_hash, attempts`,
  )
    .bind(attemptId, MAX_CODE_ATTEMPTS, nowIso())
    .first<AttemptRow>();
  if (!attempt) throw new ApiError(400, 'LOGIN_CODE_EXPIRED');

  if (!timingSafeEqualHex(await sha256Hex(`${attemptId}:${code}`), attempt.code_hash)) {
    const left = MAX_CODE_ATTEMPTS - attempt.attempts;
    if (left <= 0) throw new ApiError(400, 'LOGIN_CODE_EXPIRED');
    throw new ApiError(400, 'INVALID_LOGIN_CODE', { attempts_left: left });
  }

  // Use the code up. Only one of several parallel requests gets the row back.
  const used = await env.DB.prepare('DELETE FROM login_attempts WHERE id = ? RETURNING id').bind(attemptId).first();
  if (!used) throw new ApiError(400, 'LOGIN_CODE_EXPIRED');

  // Access may have changed in the meantime (invite withdrawn or expired).
  const { allowed, invite } = await checkAccess(env, attempt.email, attempt.invite_hash);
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

  // Joining must never stand between a user and their account: if it fails (e.g. too many
  // collections), log in anyway and report why the join did not happen.
  let joinError: string | null = null;
  if (invite) {
    try {
      await joinCollection(env.DB, invite.collection_id, userId);
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      joinError = error.code;
    }
  } else if (isOwner(env, attempt.email) && (await listCollections(env.DB, userId)).length === 0) {
    await createCollection(env.DB, userId, t(ctx.locale, 'collections.defaultName'), ctx.locale);
  }

  ctx.responseHeaders.append('Set-Cookie', await createSession(env, userId));
  return json({
    ok: true,
    new_user: !existing,
    joined_collection_id: invite && !joinError ? invite.collection_id : null,
    join_error: joinError,
  });
}

export async function logout(ctx: AuthedCtx): Promise<Response> {
  await destroySession(ctx.env, ctx.sessionHash);
  ctx.responseHeaders.append('Set-Cookie', clearedSessionCookie(ctx.env));
  return json({ ok: true });
}
