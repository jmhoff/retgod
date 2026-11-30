// Share links for one recipe: a read-only page anyone with the link can open (no login).
//   POST   /api/recipes/:id/share   → { url } (withdraws any earlier link; only a hash is stored)
//   DELETE /api/recipes/:id/share   → withdraw
//   GET    /d/<token>                     the page (newest version, noindex)
//   GET    /d/<token>/foto/<id>/<size>    its photos — stop working the moment the link is withdrawn
import type { Recipe } from '../../shared/recipe.ts';
import { esc, renderRecipeBody, type RenderLabels } from '../../shared/render.ts';
import { t, type Locale } from '../i18n.ts';
import { randomToken, sha256Hex, TOKEN_PATTERN } from '../lib/crypto.ts';
import { json, nowIso, type AuthedCtx } from '../lib/http.ts';
import { loadRecipe, readVersion } from '../services/recipes.ts';
import type { Env } from '../types.ts';
import { servePhoto, type PhotoSize } from './photos.ts';

export async function postShare(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const token = randomToken();
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('UPDATE share_links SET revoked_at = ? WHERE recipe_id = ? AND revoked_at IS NULL').bind(nowIso(), row.id),
    ctx.env.DB.prepare('INSERT INTO share_links (id, recipe_id, token_hash, created_by) VALUES (?, ?, ?, ?)').bind(
      crypto.randomUUID(),
      row.id,
      await sha256Hex(token),
      ctx.user.id,
    ),
  ]);
  return json({ url: `${ctx.url.origin}/d/${token}` }, 201);
}

export async function deleteShare(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  await ctx.env.DB.prepare('UPDATE share_links SET revoked_at = ? WHERE recipe_id = ? AND revoked_at IS NULL').bind(nowIso(), row.id).run();
  return json({ ok: true });
}

export function renderLabels(locale: Locale): RenderLabels {
  const l = (key: string) => t(locale, `share.labels.${key}`);
  const d = (one: string, many: string) => (n: number) => t(locale, `share.durations.${n === 1 ? one : many}`, { n: String(n).replace('.', locale === 'da' ? ',' : '.') });
  return {
    ingredients: l('ingredients'),
    steps: l('steps'),
    notes: l('notes'),
    note: l('note'),
    tips: l('tips'),
    makeAhead: l('makeAhead'),
    storage: l('storage'),
    serving: l('serving'),
    gaps: l('gaps'),
    equipment: l('equipment'),
    approx: l('approx'),
    doneWhen: l('doneWhen'),
    source: l('source'),
    words: { minute: d('minute', 'minute'), hour: d('hour', 'hours'), day: d('day', 'days') },
  };
}

interface Shared {
  recipe_id: string;
  current_version: number;
  primary_photo_id: string | null;
  language: string;
}

async function findShared(env: Env, token: string): Promise<Shared | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  return env.DB.prepare(
    `SELECT r.id AS recipe_id, r.current_version, r.primary_photo_id, c.language
       FROM share_links s JOIN recipes r ON r.id = s.recipe_id JOIN collections c ON c.id = r.collection_id
      WHERE s.token_hash = ? AND s.revoked_at IS NULL`,
  )
    .bind(await sha256Hex(token))
    .first<Shared>();
}

function page(locale: Locale, args: { title: string; head?: string; body: string; status?: number }): Response {
  const html = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#FAF7F1">
<title>${esc(args.title)}</title>
<link rel="stylesheet" href="/app.css">
${args.head ?? ''}
</head>
<body class="share-page">
${args.body}
</body>
</html>`;
  return new Response(html, {
    status: args.status ?? 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // The page changes with every new version and must vanish when the link is withdrawn.
      'Cache-Control': 'private, no-cache',
      'Referrer-Policy': 'no-referrer',
    },
  });
}

function gone(locale: Locale): Response {
  return page(locale, {
    title: t(locale, 'share.goneTitle'),
    status: 404,
    body: `<main class="screen screen-narrow"><h1 class="title">${esc(t(locale, 'share.goneTitle'))}</h1><p class="muted">${esc(
      t(locale, 'share.goneText'),
    )}</p></main>`,
  });
}

export async function handleSharePage(env: Env, url: URL, token: string, locale: Locale): Promise<Response> {
  const shared = await findShared(env, token);
  if (!shared) return gone(locale);
  const lang: Locale = shared.language === 'en' ? 'en' : 'da';
  const recipe: Recipe = await readVersion(env.DB, shared.recipe_id, shared.current_version);
  const { results: photos } = await env.DB.prepare('SELECT id FROM recipe_photos WHERE recipe_id = ? ORDER BY position, created_at')
    .bind(shared.recipe_id)
    .all<{ id: string }>();
  const primary = photos.find((p) => p.id === shared.primary_photo_id) ?? photos[0];
  const ordered = primary ? [primary, ...photos.filter((p) => p.id !== primary.id)] : [];
  const base = `${url.origin}/d/${token}`;
  const alt = t(lang, 'share.photoAlt', { title: recipe.title });

  const hero = ordered.length
    ? `<div class="hero"><div class="hero-track">${ordered
        .map((p) => `<img class="hero-photo" src="${esc(`${base}/foto/${p.id}/large`)}" alt="${esc(alt)}" loading="lazy">`)
        .join('')}</div></div>`
    : '';
  const description = recipe.description ?? recipe.notes[0] ?? '';
  const head = [
    `<meta property="og:type" content="article">`,
    `<meta property="og:title" content="${esc(recipe.title)}">`,
    description ? `<meta property="og:description" content="${esc(description.slice(0, 200))}">` : '',
    // Messenger and SMS apps fetch this without logging in; it carries the link's own token,
    // which is fine: anyone with the link can see the recipe anyway (plan).
    primary ? `<meta property="og:image" content="${esc(`${base}/foto/${primary.id}/large`)}">` : '',
  ].join('\n');

  return page(lang, {
    title: recipe.title,
    head,
    body: `${hero}
<main class="screen recipe-page">
  <h1 class="recipe-title">${esc(recipe.title)}</h1>
  <div class="recipe-body">${renderRecipeBody(recipe, renderLabels(lang))}</div>
  <p class="share-footer muted">${esc(t(lang, 'share.sharedFrom'))}</p>
</main>`,
  });
}

export async function handleSharePhoto(env: Env, request: Request, token: string, photoId: string, size: PhotoSize): Promise<Response> {
  const shared = await findShared(env, token);
  const photo = shared
    ? await env.DB.prepare('SELECT 1 FROM recipe_photos WHERE id = ? AND recipe_id = ?').bind(photoId, shared.recipe_id).first()
    : null;
  if (!photo) return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  const response = await servePhoto(env, request, photoId, size);
  // Not cached for a year like members' photos: they must stop working when the link is withdrawn.
  const out = new Response(response.body, response);
  out.headers.set('Cache-Control', 'private, max-age=300');
  return out;
}
