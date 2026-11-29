/** Bindings and variables from wrangler.jsonc, plus secrets set with `wrangler secret put`. */
export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  /** Private bucket — only ever read through this Worker (see README.md). */
  PHOTOS: R2Bucket;
  SESSIONS: KVNamespace;
  /** AI binding: Gemini through AI Gateway, billed by Cloudflare. Not bound in local dev. */
  AI?: Ai;
  APP_ENV: 'local' | 'preview' | 'prod';
}
