// Recipes, versions, tags, import and the prompt field.
//   GET    /api/collections/:id/recipes?q=&tag=     list (search + tag filter)
//   GET    /api/collections/:id/tags                tags with counts
//   POST   /api/collections/:id/import  {text|url}  → proposal (not saved)
//   POST   /api/collections/:id/recipes {recipe, tags, source?}
//   GET    /api/search?q=                            all your collections, grouped by the client
//   GET    /api/recipes/:id                          newest version + photos, tags, rights
//   PUT    /api/recipes/:id    {recipe, base_version, kind, prompt?}   new version
//   PUT    /api/recipes/:id/tags {tags}
//   DELETE /api/recipes/:id                          creator only (owner once the creator is gone)
//   GET    /api/recipes/:id/source                   the raw import text
//   GET    /api/recipes/:id/versions[/:n]            history / one version
//   POST   /api/recipes/:id/restore {version, base_version}
//   POST   /api/recipes/:id/ask {message, base_version}             edit proposal or answer
import type { Recipe } from '../../shared/recipe.ts';
import { cleanEmailText, textFromHtml } from '../import/clean.ts';
import { fetchPage, normaliseRecipeUrl } from '../import/fetch.ts';
import { promptRecipe, structureRecipe } from '../import/structure.ts';
import { ApiError, json, readJson, type AuthedCtx } from '../lib/http.ts';
import { listCollections, requireRole } from '../services/collections.ts';
import { checkRateLimit } from '../services/rateLimit.ts';
import {
  canDelete,
  collectionTags,
  createRecipe,
  deleteRecipe,
  listRecipes,
  loadRecipe,
  parseTags,
  readVersion,
  recipeTags,
  requireValidRecipe,
  saveVersion,
  setTags,
  type VersionKind,
} from '../services/recipes.ts';

const MAX_SOURCE_CHARS = 100_000;
const asLocale = (language: string) => (language === 'en' ? 'en' : 'da');

async function collectionLanguage(db: D1Database, collectionId: string): Promise<'da' | 'en'> {
  const row = await db.prepare('SELECT language FROM collections WHERE id = ?').bind(collectionId).first<{ language: string }>();
  return asLocale(row?.language ?? 'da');
}

function intParam(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < 1) throw new ApiError(400, 'INVALID_REQUEST');
  return n;
}

async function aiAllowed(ctx: AuthedCtx, kind: string): Promise<void> {
  if (!(await checkRateLimit(ctx.env.SESSIONS, `ai_${kind}:${ctx.user.id}`, 40, 3600))) throw new ApiError(429, 'TOO_MANY_REQUESTS');
}

// ─── Lists and search ────────────────────────────────────────────────────────

export async function getCollectionRecipes(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'any');
  const q = ctx.url.searchParams.get('q')?.trim() || undefined;
  const tag = ctx.url.searchParams.get('tag')?.trim() || undefined;
  return json({ recipes: await listRecipes(ctx.env.DB, [collectionId], { q, tag }) });
}

export async function getCollectionTags(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'any');
  return json({ tags: await collectionTags(ctx.env.DB, collectionId) });
}

/** Search in every collection the user is in; the client groups by collection. */
export async function search(ctx: AuthedCtx): Promise<Response> {
  const q = ctx.url.searchParams.get('q')?.trim() ?? '';
  if (!q) return json({ recipes: [] });
  const ids = (await listCollections(ctx.env.DB, ctx.user.id)).map((c) => c.id);
  return json({ recipes: await listRecipes(ctx.env.DB, ids, { q }) });
}

// ─── Import and create ───────────────────────────────────────────────────────

export async function importRecipe(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  const { env } = ctx;
  await requireRole(env.DB, collectionId, ctx.user.id, 'any');
  const body = await readJson(ctx.request);
  await aiAllowed(ctx, 'import');

  let text: string;
  let source: { kind: 'text' | 'url'; url: string | null; text: string };
  if (typeof body.url === 'string' && body.url.trim()) {
    const url = normaliseRecipeUrl(body.url);
    text = textFromHtml(await fetchPage(env, url));
    source = { kind: 'url', url: url.toString(), text: text.slice(0, MAX_SOURCE_CHARS) };
  } else if (typeof body.text === 'string') {
    if (body.text.length > MAX_SOURCE_CHARS) throw new ApiError(413, 'IMPORT_TOO_LONG');
    text = cleanEmailText(body.text);
    source = { kind: 'text', url: null, text: body.text };
  } else {
    throw new ApiError(400, 'INVALID_REQUEST');
  }
  if (text.replace(/\s/g, '').length < 20) throw new ApiError(422, 'IMPORT_EMPTY');

  const existingTags = (await collectionTags(env.DB, collectionId)).map((t) => t.name);
  const structured = await structureRecipe(env, {
    text,
    locale: await collectionLanguage(env.DB, collectionId),
    existingTags,
    sourceUrl: source.url,
  });
  return json({ ...structured, source });
}

function parseSource(value: unknown): { kind: 'text' | 'url'; url: string | null; text: string } | null {
  if (value === undefined || value === null) return null;
  const s = value as Record<string, unknown>;
  if ((s.kind !== 'text' && s.kind !== 'url') || typeof s.text !== 'string' || s.text.length > MAX_SOURCE_CHARS) {
    throw new ApiError(400, 'INVALID_REQUEST');
  }
  const url = s.kind === 'url' && typeof s.url === 'string' ? normaliseRecipeUrl(s.url).toString() : null;
  return { kind: s.kind, url, text: s.text };
}

export async function postRecipe(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'any');
  const body = await readJson(ctx.request);
  const id = await createRecipe(ctx.env.DB, {
    collectionId,
    userId: ctx.user.id,
    recipe: requireValidRecipe(body.recipe),
    tags: parseTags(body.tags),
    source: parseSource(body.source),
  });
  return json({ id }, 201);
}

// ─── One recipe ──────────────────────────────────────────────────────────────

export async function getRecipe(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { env } = ctx;
  const { row, role } = await loadRecipe(env.DB, recipeId, ctx.user.id);
  const [recipe, tags, photos, share, people, source] = await Promise.all([
    readVersion(env.DB, row.id, row.current_version),
    recipeTags(env.DB, row.id),
    env.DB.prepare('SELECT id, width, height, created_by FROM recipe_photos WHERE recipe_id = ? ORDER BY position, created_at')
      .bind(row.id)
      .all<{ id: string; width: number; height: number; created_by: string | null }>(),
    env.DB.prepare('SELECT created_at FROM share_links WHERE recipe_id = ? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1')
      .bind(row.id)
      .first<{ created_at: string }>(),
    env.DB.prepare(
      `SELECT (SELECT name FROM users WHERE id = r.created_by) AS created_by_name,
              (SELECT name FROM users WHERE id = r.updated_by) AS updated_by_name
         FROM recipes r WHERE r.id = ?`,
    )
      .bind(row.id)
      .first<{ created_by_name: string | null; updated_by_name: string | null }>(),
    env.DB.prepare('SELECT kind, url FROM recipe_sources WHERE recipe_id = ?').bind(row.id).first<{ kind: string; url: string | null }>(),
  ]);
  // Photos the current user may delete: their own, or any if they own the collection.
  const photoList = photos.results.map((p) => ({ id: p.id, width: p.width, height: p.height, can_delete: role === 'owner' || p.created_by === ctx.user.id }));
  const primary = row.primary_photo_id && photoList.some((p) => p.id === row.primary_photo_id) ? row.primary_photo_id : (photoList[0]?.id ?? null);
  return json({
    id: row.id,
    collection_id: row.collection_id,
    version: row.current_version,
    recipe,
    tags,
    photos: [...photoList.filter((p) => p.id === primary), ...photoList.filter((p) => p.id !== primary)],
    primary_photo_id: primary,
    can_delete: await canDelete(env.DB, row, ctx.user.id, role),
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by_name: people?.created_by_name ?? null,
    updated_by_name: people?.updated_by_name ?? null,
    share: share ? { active: true, created_at: share.created_at } : { active: false, created_at: null },
    has_source: Boolean(source),
  });
}

export async function getSource(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const source = await ctx.env.DB.prepare('SELECT kind, url, raw_text, created_at FROM recipe_sources WHERE recipe_id = ?').bind(row.id).first();
  if (!source) throw new ApiError(404, 'NOT_FOUND');
  return json(source);
}

export async function putRecipe(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const body = await readJson(ctx.request);
  const kind = body.kind === 'prompt' ? 'prompt' : 'manual';
  const prompt = kind === 'prompt' && typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 2000) || null : null;
  const version = await saveVersion(ctx.env.DB, row, {
    userId: ctx.user.id,
    recipe: requireValidRecipe(body.recipe),
    kind,
    prompt,
    baseVersion: intParam(body.base_version),
  });
  return json({ version });
}

export async function putTags(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const body = await readJson(ctx.request);
  const tags = parseTags(body.tags);
  await setTags(ctx.env.DB, row, tags);
  return json({ tags: await recipeTags(ctx.env.DB, row.id) });
}

export async function deleteRecipeRoute(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row, role } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  if (!(await canDelete(ctx.env.DB, row, ctx.user.id, role))) throw new ApiError(403, 'FORBIDDEN');
  await deleteRecipe(ctx.env, row);
  return json({ ok: true });
}

// ─── Versions ────────────────────────────────────────────────────────────────

export async function getVersions(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const { results } = await ctx.env.DB.prepare(
    `SELECT v.version, v.kind, v.prompt, v.created_at, u.name AS created_by_name
       FROM recipe_versions v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.recipe_id = ? ORDER BY v.version DESC`,
  )
    .bind(row.id)
    .all();
  return json({ current_version: row.current_version, versions: results });
}

export async function getVersion(ctx: AuthedCtx, recipeId: string, version: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  return json({ version: Number(version), recipe: await readVersion(ctx.env.DB, row.id, intParam(version)) });
}

export async function restoreVersion(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const body = await readJson(ctx.request);
  const old = await readVersion(ctx.env.DB, row.id, intParam(body.version));
  const version = await saveVersion(ctx.env.DB, row, {
    userId: ctx.user.id,
    recipe: requireValidRecipe(old),
    kind: 'restore' satisfies VersionKind,
    prompt: null,
    baseVersion: intParam(body.base_version),
  });
  return json({ version });
}

// ─── The prompt field ────────────────────────────────────────────────────────

export async function askRecipe(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const body = await readJson(ctx.request);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > 2000) throw new ApiError(400, 'INVALID_PROMPT');
  const baseVersion = intParam(body.base_version);
  if (baseVersion !== row.current_version) throw new ApiError(409, 'VERSION_CONFLICT', { current_version: row.current_version });
  await aiAllowed(ctx, 'prompt');

  const recipe: Recipe = await readVersion(ctx.env.DB, row.id, row.current_version);
  const result = await promptRecipe(ctx.env, {
    recipe,
    version: row.current_version,
    message,
    locale: await collectionLanguage(ctx.env.DB, row.collection_id),
  });
  return json({ ...result, base_version: row.current_version });
}
