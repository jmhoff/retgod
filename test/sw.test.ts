import { describe, expect, it } from 'vitest';
import { strategyFor } from '../sw/routes.ts';

const ORIGIN = 'https://retgod.dk';
const of = (path: string, mode = 'cors', method = 'GET') => strategyFor(method, mode, new URL(path, ORIGIN), ORIGIN);

describe('service worker routes', () => {
  it('falls back to the app shell for app pages', () => {
    expect(of('/', 'navigate')).toBe('shell');
    expect(of('/opskrift/0b7f1f8e-0000-4000-8000-000000000000', 'navigate')).toBe('shell');
  });

  it('caches only the shell files', () => {
    expect(of('/app.js')).toBe('static');
    expect(of('/fonts/hanken-grotesk.woff2')).toBe('static');
    expect(of('/app.js?x=1')).toBe('none');
    expect(of('/manifest.webmanifest')).toBe('none');
  });

  it('never touches private data, share pages, writes or other origins', () => {
    expect(of('/api/me')).toBe('none');
    expect(of('/api/photos/0b7f1f8e-0000-4000-8000-000000000000/large')).toBe('none');
    expect(of('/api/recipes/x', 'navigate')).toBe('none');
    expect(of('/d/abc', 'navigate')).toBe('none');
    expect(of('/sw.js')).toBe('none');
    expect(of('/', 'navigate', 'POST')).toBe('none');
    expect(strategyFor('GET', 'navigate', new URL('https://example.com/'), ORIGIN)).toBe('none');
  });
});
