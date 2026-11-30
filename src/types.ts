/** Bindings and variables from wrangler.jsonc, plus secrets set with `wrangler secret put`. */
export interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  /** Private bucket — only ever read through this Worker (see README.md). */
  PHOTOS: R2Bucket;
  SESSIONS: KVNamespace;
  /** AI binding: Gemini through AI Gateway, billed by Cloudflare. Not bound in local dev. */
  AI?: Ai;
  /** Browser Rendering, for importing from sites that refuse a plain fetch. Not bound locally. */
  BROWSER?: Fetcher;
  /** Cloudflare Email Service (send_email binding). Not bound in local dev: codes are logged instead. */
  EMAIL?: SendEmail;
  /** Sender address for login codes, e.g. login@retgod.dk (the domain must be onboarded for sending). */
  EMAIL_FROM?: string;
  /**
   * Secret. The one address that may log in without an invitation; it gets the first
   * collection on its first login. Everyone else needs an invitation link.
   */
  OWNER_EMAIL?: string;
  APP_ENV: 'local' | 'preview' | 'prod';
}

export interface User {
  id: string;
  email: string;
  name: string | null;
  last_collection_id: string | null;
}

export type Role = 'owner' | 'member';
