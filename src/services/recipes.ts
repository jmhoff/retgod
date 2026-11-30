// Recipes, versions, tags, the search index and deletion (D1 + photo files in R2).
import { searchFields, validateRecipe, type Recipe } from '../../shared/recipe.ts';
import { ApiError, nowIso } from '../lib/http.ts';
import type { Env, Role } from '../types.ts';
import { getRole } from './collections.ts';

export type VersionKind = 'import' | 'manual' | 'prompt' | 'restore';
export const MAX_TAGS_PER_RECIPE = 12;

export interface RecipeRow {
  id: string;
  collection_id: string;
  title: string;
  current_version: number;
  primary_photo_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** Validates or throws INVALID_RECIPE with the problems (the editor shows them). */
export function requireValidRecipe(input: unknown): Recipe {
  const result = validateRecipe(input);
  if (!result.ok) throw new ApiError(400, 'INVALID_RECIPE', { problems: result.errors.slice(0, 20) });
  return result.recipe;
}

/** A tag name: 1–40 characters, single spaces. */
export function parseTags(input: unknown): string[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new ApiError(400, 'INVALID_TAG');
  const seen = new Map<string, string>();
  for (const value of input) {
    const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    if (!name || name.length > 40) throw new ApiError(400, 'INVALID_TAG');
    if (!seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  if (seen.size > MAX_TAGS_PER_RECIPE) throw new ApiError(400, 'INVALID_TAG');
  return [...seen.values()];
}

/** The recipe and the caller's role in its collection; 404 for non-members. */
export async function loadRecipe(db: D1Database, recipeId: string, userId: string): Promise<{ row: RecipeRow; role: Role }> {
  const row = await db.prepare('SELECT * FROM recipes WHERE id = ?').bind(recipeId).first<RecipeRow>();
  const role = row ? await getRole(db, row.collection_id, userId) : null;
  if (!row || !role) throw new ApiError(404, 'NOT_FOUND');
  return { row, role };
}

/** The creator may delete; the owner too once the creator is gone from the collection. */
export async function canDelete(db: D1Database, row: RecipeRow, userId: string, role: Role): Promise<boolean> {
  if (row.created_by === userId) return true;
  if (role !== 'owner') return false;
  if (!row.created_by) return true;
  return !(await getRole(db, row.collection_id, row.created_by));
}

export async function readVersion(db: D1Database, recipeId: string, version: number): Promise<Recipe> {
  const row = await db
    .prepare('SELECT data FROM recipe_versions WHERE recipe_id = ? AND version = ?')
    .bind(recipeId, version)
    .first<{ data: string }>();
  if (!row) throw new ApiError(404, 'NOT_FOUND');
  // Normalised on read, so versions saved in an older shape (tips as an object) read as today's.
  const data: unknown = JSON.parse(row.data);
  const checked = validateRecipe(data);
  return checked.ok ? checked.recipe : (data as Recipe);
}

export async function recipeTags(db: D1Database, recipeId: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT t.name FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.recipe_id = ? ORDER BY t.name COLLATE NOCASE')
    .bind(recipeId)
    .all<{ name: string }>();
  return results.map((r) => r.name);
}

/**
 * Statements that replace the search index entry for a recipe. With `onlyIfVersionId`, they
 * only take effect if that version row exists (i.e. this save won against a parallel one).
 */
function indexStatements(db: D1Database, recipeId: string, recipe: Recipe, onlyIfVersionId?: string): D1PreparedStatement[] {
  const f = searchFields(recipe);
  const guard = onlyIfVersionId ? ' AND EXISTS (SELECT 1 FROM recipe_versions WHERE id = ?)' : '';
  const guardArgs = onlyIfVersionId ? [onlyIfVersionId] : [];
  return [
    db.prepare(`DELETE FROM recipes_fts WHERE rowid = (SELECT rowid FROM recipes WHERE id = ?)${guard}`).bind(recipeId, ...guardArgs),
    // Tags are read in the same transaction, so a parallel tag change cannot be overwritten.
    db
      .prepare(
        `INSERT INTO recipes_fts (rowid, title, ingredients, steps, notes, tags)
         SELECT rowid, ?, ?, ?, ?, ${TAGS_OF_RECIPE} FROM recipes WHERE id = ?${guard}`,
      )
      .bind(recipe.title, f.ingredients, f.steps, f.notes, recipeId, recipeId, ...guardArgs),
  ];
}

const TAGS_OF_RECIPE =
  "(SELECT COALESCE(group_concat(t.name, ' '), '') FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.recipe_id = ?)";

/** Statements that set a recipe's tags (creating missing tags in the collection) and drop unused tags. */
async function tagStatements(db: D1Database, collectionId: string, recipeId: string, tags: string[]): Promise<D1PreparedStatement[]> {
  const statements: D1PreparedStatement[] = [db.prepare('DELETE FROM recipe_tags WHERE recipe_id = ?').bind(recipeId)];
  for (const name of tags) {
    statements.push(
      db.prepare('INSERT OR IGNORE INTO tags (id, collection_id, name) VALUES (?, ?, ?)').bind(crypto.randomUUID(), collectionId, name),
      db
        .prepare('INSERT OR IGNORE INTO recipe_tags (recipe_id, tag_id) SELECT ?, id FROM tags WHERE collection_id = ? AND name = ?')
        .bind(recipeId, collectionId, name),
    );
  }
  statements.push(
    db.prepare('DELETE FROM tags WHERE collection_id = ? AND id NOT IN (SELECT tag_id FROM recipe_tags)').bind(collectionId),
  );
  return statements;
}

export async function createRecipe(
  db: D1Database,
  args: {
    collectionId: string;
    userId: string;
    recipe: Recipe;
    tags: string[];
    source: { kind: 'text' | 'url' | 'photo'; url: string | null; text: string } | null;
  },
): Promise<string> {
  const id = crypto.randomUUID();
  const now = nowIso();
  await db.batch([
    db
      .prepare('INSERT INTO recipes (id, collection_id, title, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, args.collectionId, args.recipe.title, args.userId, args.userId, now, now),
    db
      .prepare('INSERT INTO recipe_versions (id, recipe_id, version, data, kind, created_by, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), id, JSON.stringify(args.recipe), args.source ? 'import' : 'manual', args.userId, now),
    ...(args.source
      ? [
          db
            .prepare('INSERT INTO recipe_sources (recipe_id, kind, url, raw_text) VALUES (?, ?, ?, ?)')
            .bind(id, args.source.kind, args.source.url, args.source.text),
        ]
      : []),
    ...(await tagStatements(db, args.collectionId, id, args.tags)),
    ...indexStatements(db, id, args.recipe),
  ]);
  return id;
}

/**
 * Saves a new version. `baseVersion` is the version the user saw: if someone saved in the
 * meantime the save is refused (VERSION_CONFLICT) rather than silently overwriting them.
 */
export async function saveVersion(
  db: D1Database,
  row: RecipeRow,
  args: { userId: string; recipe: Recipe; kind: VersionKind; prompt: string | null; baseVersion: number },
): Promise<number> {
  if (args.baseVersion !== row.current_version) throw new ApiError(409, 'VERSION_CONFLICT', { current_version: row.current_version });
  const next = row.current_version + 1;
  const now = nowIso();
  const versionId = crypto.randomUUID();
  const [update] = await db.batch([
    db
      .prepare('UPDATE recipes SET current_version = ?, title = ?, updated_by = ?, updated_at = ? WHERE id = ? AND current_version = ?')
      .bind(next, args.recipe.title, args.userId, now, row.id, row.current_version),
    // Only inserted if the update above won (a parallel save makes the WHERE fail).
    db
      .prepare(
        `INSERT INTO recipe_versions (id, recipe_id, version, data, kind, prompt, created_by, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT current_version FROM recipes WHERE id = ?) = ?
           AND NOT EXISTS (SELECT 1 FROM recipe_versions WHERE recipe_id = ? AND version = ?)`,
      )
      .bind(versionId, row.id, next, JSON.stringify(args.recipe), args.kind, args.prompt, args.userId, now, row.id, next, row.id, next),
    ...indexStatements(db, row.id, args.recipe, versionId),
  ]);
  if (!update?.meta.changes) throw new ApiError(409, 'VERSION_CONFLICT');
  return next;
}

/** Only the tags column of the index changes, so a parallel save of the text is never undone. */
export async function setTags(db: D1Database, row: RecipeRow, tags: string[]): Promise<void> {
  await db.batch([
    ...(await tagStatements(db, row.collection_id, row.id, tags)),
    db.prepare(`UPDATE recipes_fts SET tags = ${TAGS_OF_RECIPE} WHERE rowid = (SELECT rowid FROM recipes WHERE id = ?)`).bind(row.id, row.id),
  ]);
}

async function deleteKeys(env: Env, keys: string[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 1000) await env.PHOTOS.delete(keys.slice(i, i + 1000));
}

async function deletePhotoFiles(env: Env, photoIds: string[]): Promise<void> {
  await deleteKeys(env, photoIds.flatMap((id) => [`photos/${id}/large`, `photos/${id}/thumb`]));
}

export const sourceImageKey = (recipeId: string, index: number) => `sources/${recipeId}/${index}`;

/** The photos a recipe was imported from (sources/<recipe id>/<n>). */
async function deleteSourceImages(env: Env, rows: { recipe_id: string; image_count: number }[]): Promise<void> {
  await deleteKeys(env, rows.flatMap((r) => Array.from({ length: r.image_count }, (_, i) => sourceImageKey(r.recipe_id, i))));
}

/** Deletes a recipe: its photo files, its search entry and (by cascade) versions, tags, links. */
export async function deleteRecipe(env: Env, row: RecipeRow): Promise<void> {
  const { results } = await env.DB.prepare('SELECT id FROM recipe_photos WHERE recipe_id = ?').bind(row.id).all<{ id: string }>();
  await deletePhotoFiles(env, results.map((r) => r.id));
  const sources = await env.DB.prepare('SELECT recipe_id, image_count FROM recipe_sources WHERE recipe_id = ?')
    .bind(row.id)
    .all<{ recipe_id: string; image_count: number }>();
  await deleteSourceImages(env, sources.results);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM recipes_fts WHERE rowid = (SELECT rowid FROM recipes WHERE id = ?)').bind(row.id),
    env.DB.prepare('DELETE FROM recipes WHERE id = ?').bind(row.id),
    env.DB.prepare('DELETE FROM tags WHERE collection_id = ? AND id NOT IN (SELECT tag_id FROM recipe_tags)').bind(row.collection_id),
  ]);
}

/** Deletes a collection with everything in it, photo files included. */
export async function deleteCollection(env: Env, collectionId: string): Promise<void> {
  const { results } = await env.DB.prepare(
    'SELECT p.id FROM recipe_photos p JOIN recipes r ON r.id = p.recipe_id WHERE r.collection_id = ?',
  )
    .bind(collectionId)
    .all<{ id: string }>();
  await deletePhotoFiles(env, results.map((r) => r.id));
  const sources = await env.DB.prepare(
    'SELECT s.recipe_id, s.image_count FROM recipe_sources s JOIN recipes r ON r.id = s.recipe_id WHERE r.collection_id = ? AND s.image_count > 0',
  )
    .bind(collectionId)
    .all<{ recipe_id: string; image_count: number }>();
  await deleteSourceImages(env, sources.results);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM recipes_fts WHERE rowid IN (SELECT rowid FROM recipes WHERE collection_id = ?)').bind(collectionId),
    env.DB.prepare('DELETE FROM collections WHERE id = ?').bind(collectionId),
  ]);
}

export interface ListItem {
  id: string;
  collection_id: string;
  title: string;
  primary_photo_id: string | null;
  updated_at: string;
  tags: string[];
  yield: Recipe['yield'];
  source_label: string | null;
}

/** FTS5 query from free text: each word as a prefix, all words required. */
export function ftsQuery(q: string): string | null {
  const words = (q.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 8);
  return words.length ? words.map((w) => `"${w}"*`).join(' ') : null;
}

/** Recipes in the given collections, optionally filtered by a search text and/or one tag. */
export async function listRecipes(db: D1Database, collectionIds: string[], opts: { q?: string; tag?: string }): Promise<ListItem[]> {
  if (collectionIds.length === 0) return [];
  const params: unknown[] = [];
  const where: string[] = [`r.collection_id IN (${collectionIds.map(() => '?').join(',')})`];
  params.push(...collectionIds);
  const fts = opts.q ? ftsQuery(opts.q) : null;
  if (opts.q && !fts) return [];
  if (fts) {
    where.push('r.rowid IN (SELECT rowid FROM recipes_fts WHERE recipes_fts MATCH ?)');
    params.push(fts);
  }
  if (opts.tag) {
    where.push('EXISTS (SELECT 1 FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.recipe_id = r.id AND t.name = ?)');
    params.push(opts.tag);
  }
  const { results } = await db
    .prepare(
      `SELECT r.id, r.collection_id, r.title, r.primary_photo_id, r.updated_at, v.data,
              (SELECT group_concat(t.name, char(31)) FROM recipe_tags rt JOIN tags t ON t.id = rt.tag_id WHERE rt.recipe_id = r.id) AS tag_list
         FROM recipes r
         JOIN recipe_versions v ON v.recipe_id = r.id AND v.version = r.current_version
        WHERE ${where.join(' AND ')}
        ORDER BY r.updated_at DESC
        LIMIT 500`,
    )
    .bind(...params)
    .all<{ id: string; collection_id: string; title: string; primary_photo_id: string | null; updated_at: string; data: string; tag_list: string | null }>();
  return results.map((r) => {
    const data = JSON.parse(r.data) as Recipe;
    return {
      id: r.id,
      collection_id: r.collection_id,
      title: r.title,
      primary_photo_id: r.primary_photo_id,
      updated_at: r.updated_at,
      tags: r.tag_list ? r.tag_list.split('\u001f').sort((a, b) => a.localeCompare(b)) : [],
      yield: data.yield,
      source_label: data.source.label,
    };
  });
}

export async function collectionTags(db: D1Database, collectionId: string): Promise<{ name: string; count: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT t.name, COUNT(rt.recipe_id) AS count FROM tags t JOIN recipe_tags rt ON rt.tag_id = t.id
        WHERE t.collection_id = ? GROUP BY t.id ORDER BY count DESC, t.name COLLATE NOCASE`,
    )
    .bind(collectionId)
    .all<{ name: string; count: number }>();
  return results;
}
