// Recipes, versions, tags, import and the prompt field.
//   GET    /api/collections/:id/recipes?q=&tag=     list (search + tag filter)
//   GET    /api/collections/:id/tags                tags with counts
//   POST   /api/collections/:id/import  {text|url}  → proposal (not saved)
//   POST   /api/collections/:id/import-photo  multipart: images (1–4 photos of the recipe) → proposal
//   POST   /api/collections/:id/recipes {recipe, tags, source?}
//   GET    /api/search?q=                            all your collections, grouped by the client
//   GET    /api/recipes/:id                          newest version + photos, tags, rights
//   PUT    /api/recipes/:id    {recipe, base_version, kind, prompt?}   new version
//   PUT    /api/recipes/:id/tags {tags}
//   DELETE /api/recipes/:id                          creator only (owner once the creator is gone)
//   GET    /api/recipes/:id/source                   the raw import text (and photo count)
//   GET    /api/recipes/:id/source/images/:n         a photo the recipe was imported from
//   GET    /api/recipes/:id/versions[/:n]            history / one version
//   POST   /api/recipes/:id/restore {version, base_version}
//   POST   /api/recipes/:id/ask {message, base_version}             edit proposal or answer
//   GET    /api/recipes/:id/step-ingredients         cook mode: ingredients per step (AI, once per version)
import { countSteps, flatIngredients, normaliseStepLinks, type Recipe, type StepLinks } from '../../shared/recipe.ts';
import { cleanEmailText, textFromHtml } from '../import/clean.ts';
import { fetchPage, normaliseRecipeUrl } from '../import/fetch.ts';
import { linkStepIngredients } from '../import/steps.ts';
import { promptRecipe, structureRecipe, type ImportImage } from '../import/structure.ts';
import { ApiError, json, readJson, type AuthedCtx } from '../lib/http.ts';
import { listCollections, requireRole } from '../services/collections.ts';
import { checkRateLimit } from '../services/rateLimit.ts';
import { readImageFile, requireUploadHeaders, serveObject } from './photos.ts';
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
  sourceImageKey,
  setTags,
  type VersionKind,
} from '../services/recipes.ts';

const MAX_SOURCE_CHARS = 100_000;
const MAX_IMPORT_IMAGES = 4;
const MAX_IMPORT_IMAGE_BYTES = 4_000_000;
/** Photos of a recipe wait here between "Læs opskriften" and "Gem" (README: lifecycle rule on pending/). */
const PENDING_TTL_SECONDS = 86_400;

interface PendingUpload {
  userId: string;
  collectionId: string;
  types: string[];
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}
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

export async function importPhoto(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  const { env } = ctx;
  await requireRole(env.DB, collectionId, ctx.user.id, 'any');
  requireUploadHeaders(ctx.request);
  if (Number(ctx.request.headers.get('Content-Length') ?? 0) > MAX_IMPORT_IMAGES * MAX_IMPORT_IMAGE_BYTES + 100_000) {
    throw new ApiError(413, 'PHOTO_TOO_LARGE');
  }
  await aiAllowed(ctx, 'import');

  let form: FormData;
  try {
    form = await ctx.request.formData();
  } catch {
    throw new ApiError(400, 'INVALID_PHOTO');
  }
  const files = form.getAll('images');
  if (files.length < 1 || files.length > MAX_IMPORT_IMAGES) throw new ApiError(400, 'INVALID_PHOTO');
  const images: { bytes: Uint8Array; type: ImportImage['mimeType'] }[] = [];
  for (const file of files) images.push(await readImageFile(file, MAX_IMPORT_IMAGE_BYTES));

  const structured = await structureRecipe(env, {
    text: '',
    images: images.map((image) => ({ mimeType: image.type, data: toBase64(image.bytes) })),
    locale: await collectionLanguage(env.DB, collectionId),
    existingTags: (await collectionTags(env.DB, collectionId)).map((t) => t.name),
    sourceUrl: null,
  });

  // Keep the photos until the recipe is saved, so the original is never lost.
  const uploadId = crypto.randomUUID();
  for (const [i, image] of images.entries()) {
    await env.PHOTOS.put(`pending/${uploadId}/${i}`, image.bytes, { httpMetadata: { contentType: image.type } });
  }
  const pending: PendingUpload = { userId: ctx.user.id, collectionId, types: images.map((i) => i.type) };
  await env.SESSIONS.put(`upload:${uploadId}`, JSON.stringify(pending), { expirationTtl: PENDING_TTL_SECONDS });

  const { transcript, ...rest } = structured;
  return json({ ...rest, source: { kind: 'photo', url: null, text: transcript ?? '', upload_id: uploadId, image_count: images.length } });
}

type ParsedSource = { kind: 'text' | 'url' | 'photo'; url: string | null; text: string; uploadId: string | null };

function parseSource(value: unknown): ParsedSource | null {
  if (value === undefined || value === null) return null;
  const s = value as Record<string, unknown>;
  if ((s.kind !== 'text' && s.kind !== 'url' && s.kind !== 'photo') || typeof s.text !== 'string' || s.text.length > MAX_SOURCE_CHARS) {
    throw new ApiError(400, 'INVALID_REQUEST');
  }
  const url = s.kind === 'url' && typeof s.url === 'string' ? normaliseRecipeUrl(s.url).toString() : null;
  let uploadId: string | null = null;
  if (s.kind === 'photo') {
    if (typeof s.upload_id !== 'string' || !/^[0-9a-f-]{36}$/.test(s.upload_id)) throw new ApiError(400, 'INVALID_REQUEST');
    uploadId = s.upload_id;
  }
  return { kind: s.kind, url, text: s.text, uploadId };
}

/** Moves the photos of a photo import from pending/ to sources/<recipe id>/; returns how many. */
async function claimPendingImages(env: AuthedCtx['env'], uploadId: string, recipeId: string, pending: PendingUpload): Promise<number> {
  let moved = 0;
  for (const [i, type] of pending.types.entries()) {
    const object = await env.PHOTOS.get(`pending/${uploadId}/${i}`);
    if (!object) break;
    await env.PHOTOS.put(sourceImageKey(recipeId, i), await object.arrayBuffer(), { httpMetadata: { contentType: type } });
    await env.PHOTOS.delete(`pending/${uploadId}/${i}`);
    moved++;
  }
  await env.SESSIONS.delete(`upload:${uploadId}`);
  return moved;
}

export async function postRecipe(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  const { env } = ctx;
  await requireRole(env.DB, collectionId, ctx.user.id, 'any');
  const body = await readJson(ctx.request);
  const recipe = requireValidRecipe(body.recipe);
  const tags = parseTags(body.tags);
  const source = parseSource(body.source);

  // A photo import's photos belong to whoever read them, for this collection only.
  let pending: PendingUpload | null = null;
  if (source?.uploadId) {
    pending = await env.SESSIONS.get<PendingUpload>(`upload:${source.uploadId}`, 'json');
    if (!pending || pending.userId !== ctx.user.id || pending.collectionId !== collectionId) throw new ApiError(400, 'INVALID_REQUEST');
  }

  const id = await createRecipe(env.DB, { collectionId, userId: ctx.user.id, recipe, tags, source });
  if (source?.uploadId && pending) {
    const count = await claimPendingImages(env, source.uploadId, id, pending);
    await env.DB.prepare('UPDATE recipe_sources SET image_count = ? WHERE recipe_id = ?').bind(count, id).run();
  }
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
  const source = await ctx.env.DB.prepare('SELECT kind, url, raw_text, image_count, created_at FROM recipe_sources WHERE recipe_id = ?')
    .bind(row.id)
    .first();
  if (!source) throw new ApiError(404, 'NOT_FOUND');
  return json(source);
}

export async function getSourceImage(ctx: AuthedCtx, recipeId: string, index: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const n = Number(index);
  const source = await ctx.env.DB.prepare('SELECT image_count FROM recipe_sources WHERE recipe_id = ?').bind(row.id).first<{ image_count: number }>();
  if (!source || !Number.isInteger(n) || n < 0 || n >= source.image_count) throw new ApiError(404, 'NOT_FOUND');
  return serveObject(ctx.env, ctx.request, sourceImageKey(row.id, n));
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

// ─── Cook mode: ingredients per step ─────────────────────────────────────────

/**
 * Which ingredients each step of the newest version uses. Linked by the AI the first time it
 * is asked for and saved beside the version, so each version costs one AI call at most.
 * `steps: null` means "not linked": the app then guesses from the step text.
 */
export async function getStepIngredients(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { env } = ctx;
  const { row } = await loadRecipe(env.DB, recipeId, ctx.user.id);
  const version = row.current_version;
  const stored = await env.DB.prepare('SELECT step_ingredients FROM recipe_versions WHERE recipe_id = ? AND version = ?')
    .bind(row.id, version)
    .first<{ step_ingredients: string | null }>();
  const recipe = await readVersion(env.DB, row.id, version);
  const stepCount = countSteps(recipe);
  const ingredientCount = flatIngredients(recipe).length;
  const answer = (steps: StepLinks | null) => json({ version, steps });

  if (stored?.step_ingredients) {
    const links = normaliseStepLinks(JSON.parse(stored.step_ingredients) as unknown, stepCount, ingredientCount);
    if (links) return answer(links);
  }
  // Nothing to link: no need to ask anyone.
  if (stepCount === 0 || ingredientCount === 0) return answer(Array.from({ length: stepCount }, () => []));
  // Over the limit, the guess will do; the next visit tries again.
  if (!(await checkRateLimit(env.SESSIONS, `ai_steps:${ctx.user.id}`, 60, 3600))) return answer(null);

  const links = await linkStepIngredients(env, recipe, await collectionLanguage(env.DB, row.collection_id));
  if (links) {
    await env.DB.prepare('UPDATE recipe_versions SET step_ingredients = ? WHERE recipe_id = ? AND version = ?')
      .bind(JSON.stringify(links), row.id, version)
      .run();
  }
  return answer(links);
}
