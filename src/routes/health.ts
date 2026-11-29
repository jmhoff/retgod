import type { Env } from '../types.ts';
import { isGeminiConfigured } from '../services/gemini.ts';

export interface HealthReport {
  ok: boolean;
  env: Env['APP_ENV'];
  /** Each check is only true/false — never ids, names or error texts (the route is public). */
  checks: { db: boolean; photos: boolean; sessions: boolean; ai: boolean };
}

async function passes(check: () => Promise<unknown>): Promise<boolean> {
  try {
    await check();
    return true;
  } catch (error) {
    console.error('[health] check failed:', error);
    return false;
  }
}

/**
 * GET /api/health — is every binding reachable? Used after a deploy and by uptime checks.
 * "ai" only checks the configuration; a real Gemini call would cost money on every probe.
 */
export async function handleHealth(env: Env): Promise<Response> {
  const [db, photos, sessions] = await Promise.all([
    passes(() => env.DB.prepare('SELECT 1').first()),
    passes(() => env.PHOTOS.head('health-check')),
    passes(() => env.SESSIONS.get('health-check')),
  ]);
  // AI is not bound in local dev; that alone does not make local unhealthy.
  const ai = isGeminiConfigured(env);
  const report: HealthReport = {
    ok: db && photos && sessions && (ai || env.APP_ENV === 'local'),
    env: env.APP_ENV,
    checks: { db, photos, sessions, ai },
  };
  return Response.json(report, { status: report.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
