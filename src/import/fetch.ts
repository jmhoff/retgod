// Import step 1 — fetch a page. Plain fetch first; on 403/429 or a bot wall, Cloudflare
// Browser Rendering (BROWSER binding); if that fails too, the app asks the user to paste the text.
import { ApiError } from '../lib/http.ts';
import type { Env } from '../types.ts';

const MAX_HTML_BYTES = 3_000_000;

/** Query parameters sites use to scale a recipe; the base recipe is what we keep (plan). */
const PORTION_PARAMS = /^(personer|portioner|antal|servings?|persons?|people|serves|yield|scale|portions?|amount|multiplier|pers)$/i;

export function normaliseRecipeUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new ApiError(400, 'INVALID_URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new ApiError(400, 'INVALID_URL');
  if (url.username || url.password) throw new ApiError(400, 'INVALID_URL');
  // Only real sites: no IP addresses, no localhost.
  if (/^(localhost|[\d.]+|\[.*\])$/i.test(url.hostname) || !url.hostname.includes('.')) throw new ApiError(400, 'INVALID_URL');
  for (const key of [...url.searchParams.keys()]) if (PORTION_PARAMS.test(key)) url.searchParams.delete(key);
  url.hash = '';
  return url;
}

function looksBlocked(status: number, html: string): boolean {
  if (status === 403 || status === 429 || status === 503) return true;
  return /cf-chl|captcha|are you a robot|access denied|enable javascript and cookies/i.test(html.slice(0, 20_000));
}

async function readLimited(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_HTML_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size > MAX_HTML_BYTES ? MAX_HTML_BYTES : size);
  let offset = 0;
  for (const c of chunks) {
    all.set(c.subarray(0, Math.min(c.byteLength, all.byteLength - offset)), offset);
    offset += c.byteLength;
    if (offset >= all.byteLength) break;
  }
  return new TextDecoder().decode(all);
}

async function plainFetch(url: URL): Promise<{ status: number; html: string }> {
  const res = await fetch(url.toString(), {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; RetGod/1.0; +https://retgod.dk)',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'da,en;q=0.8',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  const type = res.headers.get('Content-Type') ?? '';
  if (res.ok && !/html|xml/i.test(type)) throw new ApiError(422, 'URL_NOT_A_PAGE');
  return { status: res.status, html: await readLimited(res) };
}

async function renderedFetch(env: Env, url: URL): Promise<string> {
  if (!env.BROWSER) throw new ApiError(422, 'URL_BLOCKED');
  const { default: puppeteer } = await import('@cloudflare/puppeteer');
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.goto(url.toString(), { waitUntil: 'networkidle2', timeout: 20_000 });
    return (await page.content()).slice(0, MAX_HTML_BYTES);
  } finally {
    await browser.close();
  }
}

export async function fetchPage(env: Env, url: URL): Promise<string> {
  let first: { status: number; html: string } | null = null;
  try {
    first = await plainFetch(url);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    // Network error or timeout: try the browser.
  }
  if (first && first.status >= 200 && first.status < 300 && !looksBlocked(first.status, first.html)) return first.html;
  if (first && first.status === 404) throw new ApiError(422, 'URL_NOT_FOUND');
  try {
    const html = await renderedFetch(env, url);
    if (looksBlocked(200, html)) throw new ApiError(422, 'URL_BLOCKED');
    return html;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error('[import] browser rendering failed:', error instanceof Error ? error.name : 'unknown');
    throw new ApiError(422, 'URL_BLOCKED');
  }
}
