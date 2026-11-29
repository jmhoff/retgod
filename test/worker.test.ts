import { describe, expect, it } from 'vitest';
import worker from '../src/index.ts';
import { fakeAi, fakeEnv } from './helpers.ts';

const call = (url: string, env = fakeEnv(), init?: RequestInit) =>
  worker.fetch(new Request(url, init), env);

describe('worker', () => {
  it('serves the app shell with security headers', async () => {
    const res = await call('https://retgod.dk/');
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Robots-Tag')).toContain('noindex');
    expect(res.headers.get('Strict-Transport-Security')).toBe('max-age=31536000');
  });

  it('serves the app shell for app paths but keeps 404 for missing files', async () => {
    const assets = {
      fetch: async (req: Request) =>
        new URL(req.url).pathname === '/'
          ? new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } })
          : new Response('Not found', { status: 404 }),
    } as unknown as Fetcher;
    const env = fakeEnv({ ASSETS: assets });
    const page = await call('https://retgod.dk/opskrift/abc', env, { headers: { Accept: 'text/html,*/*' } });
    expect(page.status).toBe(200);
    expect(await call('https://retgod.dk/fonts/x.woff2', env, { headers: { Accept: 'text/html,*/*' } })).toHaveProperty('status', 404);
    expect(await call('https://retgod.dk/opskrift/abc', env, { headers: { Accept: 'application/json' } })).toHaveProperty('status', 404);
  });

  it('sends www to the bare domain', async () => {
    const res = await call('https://www.retgod.dk/opskrift?x=1');
    expect(res.status).toBe(301);
    expect(res.headers.get('Location')).toBe('https://retgod.dk/opskrift?x=1');
  });

  it('answers unknown API paths with a translated JSON 404', async () => {
    const res = await call('https://retgod.dk/api/nope', fakeEnv(), { headers: { 'Accept-Language': 'en' } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: 'NOT_FOUND', message: 'Not found.' } });
  });

  it('reports health without details', async () => {
    const healthy = await call('https://preview.retgod.dk/api/health', fakeEnv({ AI: fakeAi(), GEMINI_API_KEY: 'k' }));
    expect(healthy.status).toBe(200);
    expect(await healthy.json()).toEqual({ ok: true, env: 'preview', checks: { db: true, photos: true, sessions: true, ai: true } });

    const broken = fakeEnv({
      DB: { prepare: () => ({ first: async () => { throw new Error('D1 down'); } }) } as unknown as D1Database,
    });
    const res = await call('https://preview.retgod.dk/api/health', broken);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, checks: { db: false, ai: false } });
  });

  it('rejects writes to the health route', async () => {
    const res = await call('https://retgod.dk/api/health', fakeEnv(), { method: 'POST' });
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, HEAD');
  });

  it('turns an unexpected error into a 500 without details', async () => {
    const env = fakeEnv({ ASSETS: { fetch: async () => { throw new Error('secret detail'); } } as unknown as Fetcher });
    const res = await call('https://retgod.dk/', env);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret detail');
  });
});
