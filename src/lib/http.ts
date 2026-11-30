// Shared request/response helpers for the API.
import type { Locale } from '../i18n.ts';
import type { Env, User } from '../types.ts';

/** Every API error code. The frontend translates them (errors.<CODE>); the server sends a fallback text. */
export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'METHOD_NOT_ALLOWED'
  | 'FORBIDDEN_ORIGIN'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'INVALID_EMAIL'
  | 'NOT_INVITED'
  | 'INVALID_LOGIN_CODE'
  | 'LOGIN_CODE_EXPIRED'
  | 'EMAIL_UNAVAILABLE'
  | 'TOO_MANY_REQUESTS'
  | 'INVALID_NAME'
  | 'INVITE_INVALID'
  | 'TOO_MANY_COLLECTIONS'
  | 'TOO_MANY_INVITES'
  | 'INVALID_RECIPE'
  | 'INVALID_TAG'
  | 'VERSION_CONFLICT'
  | 'INVALID_URL'
  | 'URL_NOT_A_PAGE'
  | 'URL_NOT_FOUND'
  | 'URL_BLOCKED'
  | 'IMPORT_EMPTY'
  | 'IMPORT_TOO_LONG'
  | 'AI_UNAVAILABLE'
  | 'AI_FAILED'
  | 'INVALID_PROMPT'
  | 'INVALID_PHOTO'
  | 'PHOTO_TOO_LARGE'
  | 'TOO_MANY_PHOTOS'
  | 'INTERNAL';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

export interface Ctx {
  request: Request;
  env: Env;
  url: URL;
  locale: Locale;
  /** Headers to add to the response (e.g. a renewed session cookie). */
  responseHeaders: Headers;
}

export interface AuthedCtx extends Ctx {
  user: User;
  sessionHash: string;
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Parses a JSON body. JSON only: a cross-site HTML form cannot send it. */
export async function readJson(request: Request): Promise<Record<string, unknown>> {
  if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
    throw new ApiError(415, 'INVALID_REQUEST');
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new ApiError(400, 'INVALID_REQUEST');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'INVALID_REQUEST');
  return body as Record<string, unknown>;
}

/** A trimmed display name (person or collection): 1–60 characters, no control characters. */
export function parseName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > 60 || /[\u0000-\u001f\u007f]/.test(name)) throw new ApiError(400, 'INVALID_NAME');
  return name;
}

export function clientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP') ?? 'unknown';
}

export const nowIso = (): string => new Date().toISOString();
