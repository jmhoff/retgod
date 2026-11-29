/**
 * Fixed-window rate limit in KV: at most `limit` hits per `windowSeconds` for `key`.
 * KV is eventually consistent, so the limit is approximate — good enough to stop
 * code guessing and mail flooding, which is all it is for.
 */
export async function checkRateLimit(kv: KVNamespace, key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const rlKey = `rl:${key}`;
  const now = Math.floor(Date.now() / 1000);
  const data = await kv.get<{ n: number; exp: number }>(rlKey, 'json');
  if (!data || data.exp <= now) {
    await kv.put(rlKey, JSON.stringify({ n: 1, exp: now + windowSeconds }), { expirationTtl: Math.max(60, windowSeconds) });
    return true;
  }
  if (data.n >= limit) return false;
  await kv.put(rlKey, JSON.stringify({ n: data.n + 1, exp: data.exp }), { expirationTtl: Math.max(60, data.exp - now) });
  return true;
}

export async function resetRateLimit(kv: KVNamespace, key: string): Promise<void> {
  await kv.delete(`rl:${key}`);
}
