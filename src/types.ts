/** Bindings and variables from wrangler.jsonc, plus secrets set with `wrangler secret put`. */
export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  /** Private bucket — only ever read through this Worker (see README.md). */
  PHOTOS: R2Bucket;
  SESSIONS: KVNamespace;
  /** Workers AI binding, used only to reach AI Gateway. Not bound in local dev. */
  AI?: Ai;
  APP_ENV: 'local' | 'preview' | 'prod';
  AI_GATEWAY_ID: string;
  /** Secret. Google AI Studio key for Gemini, sent through AI Gateway. */
  GEMINI_API_KEY?: string;
}
