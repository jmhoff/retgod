// Recipe photos in the private R2 bucket. Every response goes through an access check.
//   POST   /api/recipes/:id/photos   multipart: large, thumb, width, height (resized in the browser)
//   PUT    /api/recipes/:id/primary-photo {photo_id}
//   DELETE /api/photos/:id           the uploader, or the collection's owner
//   GET    /api/photos/:id/:size     large | thumb, members only
import { ApiError, json, readJson, type AuthedCtx } from '../lib/http.ts';
import { getRole } from '../services/collections.ts';
import { loadRecipe } from '../services/recipes.ts';
import type { Env } from '../types.ts';

export const MAX_PHOTOS_PER_RECIPE = 30;

/**
 * Multipart uploads are the only non-JSON writes. A cross-site HTML form can send multipart but
 * cannot set X-Requested-With, so this keeps the JSON-only protection (on top of the Origin check).
 */
export function requireUploadHeaders(request: Request): void {
  if (!(request.headers.get('Content-Type') ?? '').startsWith('multipart/form-data')) throw new ApiError(415, 'INVALID_PHOTO');
  if (request.headers.get('X-Requested-With') !== 'retgod') throw new ApiError(403, 'FORBIDDEN_ORIGIN');
}
const LIMITS = { large: 4_000_000, thumb: 600_000 };
export type PhotoSize = 'large' | 'thumb';

/** The real type from the first bytes; the browser's claim is not trusted. */
export function sniffImageType(bytes: Uint8Array): 'image/webp' | 'image/jpeg' | null {
  if (bytes.length > 12 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length > 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function readImage(form: FormData, field: PhotoSize): Promise<{ bytes: Uint8Array; type: 'image/webp' | 'image/jpeg' }> {
  return readImageFile(form.get(field), LIMITS[field]);
}

/** A JPEG or WebP file from a form, checked by its first bytes. */
export async function readImageFile(file: File | string | null, maxBytes: number): Promise<{ bytes: Uint8Array; type: 'image/webp' | 'image/jpeg' }> {
  if (!file || typeof file === 'string') throw new ApiError(400, 'INVALID_PHOTO');
  if (file.size > maxBytes) throw new ApiError(413, 'PHOTO_TOO_LARGE');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(bytes);
  if (!type) throw new ApiError(415, 'INVALID_PHOTO');
  return { bytes, type };
}

export async function postPhoto(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { env } = ctx;
  const { row } = await loadRecipe(env.DB, recipeId, ctx.user.id);
  if (Number(ctx.request.headers.get('Content-Length') ?? 0) > LIMITS.large + LIMITS.thumb + 100_000) throw new ApiError(413, 'PHOTO_TOO_LARGE');
  requireUploadHeaders(ctx.request);

  const count = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), 0) AS last FROM recipe_photos WHERE recipe_id = ?')
    .bind(row.id)
    .first<{ n: number; last: number }>();
  if ((count?.n ?? 0) >= MAX_PHOTOS_PER_RECIPE) throw new ApiError(409, 'TOO_MANY_PHOTOS');

  let form: FormData;
  try {
    form = await ctx.request.formData();
  } catch {
    throw new ApiError(400, 'INVALID_PHOTO');
  }
  const large = await readImage(form, 'large');
  const thumb = await readImage(form, 'thumb');
  const width = Number(form.get('width'));
  const height = Number(form.get('height'));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) {
    throw new ApiError(400, 'INVALID_PHOTO');
  }

  const id = crypto.randomUUID();
  await env.PHOTOS.put(`photos/${id}/large`, large.bytes, { httpMetadata: { contentType: large.type } });
  await env.PHOTOS.put(`photos/${id}/thumb`, thumb.bytes, { httpMetadata: { contentType: thumb.type } });
  await env.DB.batch([
    env.DB.prepare('INSERT INTO recipe_photos (id, recipe_id, position, content_type, width, height, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
      id,
      row.id,
      (count?.last ?? 0) + 1,
      large.type,
      width,
      height,
      ctx.user.id,
    ),
    // The first photo becomes the primary one.
    env.DB.prepare('UPDATE recipes SET primary_photo_id = ? WHERE id = ? AND primary_photo_id IS NULL').bind(id, row.id),
  ]);
  return json({ id }, 201);
}

export async function putPrimaryPhoto(ctx: AuthedCtx, recipeId: string): Promise<Response> {
  const { row } = await loadRecipe(ctx.env.DB, recipeId, ctx.user.id);
  const body = await readJson(ctx.request);
  if (typeof body.photo_id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.photo_id)) throw new ApiError(400, 'INVALID_REQUEST');
  const photo = await ctx.env.DB.prepare('SELECT id FROM recipe_photos WHERE id = ? AND recipe_id = ?').bind(body.photo_id, row.id).first();
  if (!photo) throw new ApiError(404, 'NOT_FOUND');
  await ctx.env.DB.prepare('UPDATE recipes SET primary_photo_id = ? WHERE id = ?').bind(body.photo_id, row.id).run();
  return json({ ok: true });
}

interface PhotoRow {
  id: string;
  recipe_id: string;
  collection_id: string;
  created_by: string | null;
}

async function photoForMember(db: D1Database, photoId: string, userId: string): Promise<{ photo: PhotoRow; role: 'owner' | 'member' }> {
  const photo = await db
    .prepare('SELECT p.id, p.recipe_id, p.created_by, r.collection_id FROM recipe_photos p JOIN recipes r ON r.id = p.recipe_id WHERE p.id = ?')
    .bind(photoId)
    .first<PhotoRow>();
  const role = photo ? await getRole(db, photo.collection_id, userId) : null;
  if (!photo || !role) throw new ApiError(404, 'NOT_FOUND');
  return { photo, role };
}

export async function deletePhoto(ctx: AuthedCtx, photoId: string): Promise<Response> {
  const { env } = ctx;
  const { photo, role } = await photoForMember(env.DB, photoId, ctx.user.id);
  if (role !== 'owner' && photo.created_by !== ctx.user.id) throw new ApiError(403, 'FORBIDDEN');
  await env.PHOTOS.delete([`photos/${photo.id}/large`, `photos/${photo.id}/thumb`]);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM recipe_photos WHERE id = ?').bind(photo.id),
    // If it was the primary photo, the next one takes over.
    env.DB.prepare(
      `UPDATE recipes SET primary_photo_id = (SELECT id FROM recipe_photos WHERE recipe_id = ? ORDER BY position, created_at LIMIT 1)
        WHERE id = ? AND primary_photo_id = ?`,
    ).bind(photo.recipe_id, photo.recipe_id, photo.id),
  ]);
  return json({ ok: true });
}

/**
 * Sends a photo from R2. `private`: browsers may keep it (ids never change content),
 * shared caches and the CDN may not.
 */
export async function servePhoto(env: Env, request: Request, photoId: string, size: PhotoSize): Promise<Response> {
  return serveObject(env, request, `photos/${photoId}/${size}`);
}

/** Any object from the private bucket, after the caller has checked access. */
export async function serveObject(env: Env, request: Request, key: string): Promise<Response> {
  const object = await env.PHOTOS.get(key);
  if (!object) throw new ApiError(404, 'NOT_FOUND');
  const etag = object.httpEtag;
  const headers = new Headers({
    'Content-Type': object.httpMetadata?.contentType ?? 'application/octet-stream',
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: etag,
  });
  if (request.headers.get('If-None-Match') === etag) {
    await object.body.cancel();
    return new Response(null, { status: 304, headers });
  }
  return new Response(object.body, { headers });
}

export async function getPhoto(ctx: AuthedCtx, photoId: string, size: string): Promise<Response> {
  await photoForMember(ctx.env.DB, photoId, ctx.user.id);
  return servePhoto(ctx.env, ctx.request, photoId, size as PhotoSize);
}
