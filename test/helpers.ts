import type { Env } from '../src/types.ts';

/** An Env with in-memory stand-ins; override any binding per test. */
export function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }) } as unknown as Fetcher,
    DB: { prepare: () => ({ first: async () => ({ 1: 1 }) }) } as unknown as D1Database,
    PHOTOS: { head: async () => null } as unknown as R2Bucket,
    SESSIONS: { get: async () => null } as unknown as KVNamespace,
    APP_ENV: 'preview',
    ...overrides,
  };
}

export interface AiCall {
  model: string;
  input: Record<string, unknown>;
  options?: { tags?: string[] };
}

/** An AI binding whose run() records the call and answers with `answer` (or throws it). */
export function fakeAi(answer: unknown | (() => Promise<unknown>) = {}, calls: AiCall[] = []): Ai {
  return {
    run: async (model: string, input: Record<string, unknown>, options?: { tags?: string[] }) => {
      calls.push({ model, input, options });
      return typeof answer === 'function' ? (answer as () => Promise<unknown>)() : answer;
    },
  } as unknown as Ai;
}
