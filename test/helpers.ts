import type { Env } from '../src/types.ts';

/** An Env with in-memory stand-ins; override any binding per test. */
export function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }) } as unknown as Fetcher,
    DB: { prepare: () => ({ first: async () => ({ 1: 1 }) }) } as unknown as D1Database,
    PHOTOS: { head: async () => null } as unknown as R2Bucket,
    SESSIONS: { get: async () => null } as unknown as KVNamespace,
    APP_ENV: 'preview',
    AI_GATEWAY_ID: 'retgod-preview',
    ...overrides,
  };
}

export function fakeAi(url = 'https://gateway.ai.cloudflare.com/v1/acct/retgod-preview/google-ai-studio'): Ai {
  return { gateway: () => ({ getUrl: async () => url }) } as unknown as Ai;
}
