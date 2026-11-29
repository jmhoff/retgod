// Random secrets and hashing. Secrets (session ids, login codes, invite tokens) are only
// ever stored as SHA-256 hashes, so a leaked KV or D1 row cannot be used to log in.

/** Uniformly random 6-digit code (rejection sampling avoids modulo bias). */
export function randomCode(): string {
  const buf = new Uint32Array(1);
  const limit = 4_294_967_296 - (4_294_967_296 % 1_000_000);
  do {
    crypto.getRandomValues(buf);
  } while ((buf[0] ?? limit) >= limit);
  return String((buf[0] ?? 0) % 1_000_000).padStart(6, '0');
}

/** 32 random bytes (256 bits), base64url without padding: 43 characters. */
export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Constant-time comparison of two equal-length hex strings. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
