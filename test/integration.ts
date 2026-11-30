// Runs the Worker against real (in-memory) D1 and KV from wrangler's getPlatformProxy, with
// every migration applied, and a fake EMAIL binding that records the login codes.
import { readdirSync, readFileSync } from 'node:fs';
import { getPlatformProxy } from 'wrangler';
import worker from '../src/index.ts';
import type { Env } from '../src/types.ts';

export const OWNER = 'ejer@retgod.test';

export interface TestApp {
  env: Env;
  sent: { to: string; subject: string; text: string }[];
  dispose: () => Promise<void>;
}

function migrationStatements(): string[] {
  return readdirSync('migrations')
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .flatMap((file) =>
      readFileSync(`migrations/${file}`, 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('--'))
        .join('\n')
        .split(';')
        .map((statement) => statement.trim())
        .filter(Boolean),
    );
}

export async function startApp(): Promise<TestApp> {
  const proxy = await getPlatformProxy<Env>({ persist: false });
  const db = proxy.env.DB;
  await db.batch(migrationStatements().map((sql) => db.prepare(sql)));
  const sent: TestApp['sent'] = [];
  const env: Env = {
    ...proxy.env,
    // 'preview' so cookies are the production ones (__Host-, Secure); EMAIL is the fake below.
    APP_ENV: 'preview',
    OWNER_EMAIL: OWNER,
    EMAIL_FROM: 'login@retgod.test',
    EMAIL: {
      send: async (message: { to: string; subject: string; text: string }) => {
        sent.push(message);
        return { messageId: 'test' };
      },
    } as unknown as SendEmail,
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } }) } as unknown as Fetcher,
  };
  return { env, sent, dispose: () => proxy.dispose() };
}

let ipCounter = 0;

/** A client with its own cookie jar and IP (so rate limits do not leak between tests). */
export function client(app: TestApp) {
  let cookie = '';
  const ip = `203.0.113.${++ipCounter}`;
  async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await worker.fetch(
      new Request(`https://retgod.dk${path}`, {
        method,
        headers: {
          'CF-Connecting-IP': ip,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body !== undefined && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
          ...(body instanceof FormData ? { 'X-Requested-With': 'retgod' } : {}),
          ...headers,
        },
        body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
      }),
      app.env,
    );
    const setCookie = res.headers.get('Set-Cookie');
    if (setCookie) {
      const [pair = ''] = setCookie.split(';');
      cookie = pair.endsWith('=') ? '' : pair;
    }
    const data = (await res.json().catch(() => null)) as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
    return { status: res.status, data, headers: res.headers };
  }
  return {
    call,
    get loggedIn() {
      return cookie !== '';
    },
    /** Full login: start → read the code from the fake mailbox → verify. */
    async login(email: string, invite?: string) {
      const start = await call('POST', '/api/auth/start', { email, invite });
      if (start.status !== 200) return start;
      const mail = app.sent.filter((m) => m.to === email).at(-1);
      const code = mail?.subject.match(/\d{6}/)?.[0];
      return call('POST', '/api/auth/verify', { attempt_id: start.data?.attempt_id, code });
    },
  };
}
