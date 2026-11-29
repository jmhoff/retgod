// The logged-in user and their collections.
//   GET   /api/me  → { user, collections, current_collection_id }
//   PATCH /api/me  { name?, current_collection_id? }
import { ApiError, json, parseName, readJson, type AuthedCtx } from '../lib/http.ts';
import { getRole, listCollections } from '../services/collections.ts';
import type { User } from '../types.ts';

export async function getMe(ctx: AuthedCtx): Promise<Response> {
  const { user, env } = ctx;
  const collections = await listCollections(env.DB, user.id);
  const current = collections.find((c) => c.id === user.last_collection_id) ?? collections[0] ?? null;
  return json({
    user: { id: user.id, email: user.email, name: user.name },
    collections,
    current_collection_id: current?.id ?? null,
  });
}

export async function updateMe(ctx: AuthedCtx): Promise<Response> {
  const { user, env } = ctx;
  const body = await readJson(ctx.request);
  const statements: D1PreparedStatement[] = [];

  if ('name' in body) {
    statements.push(env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(parseName(body.name), user.id));
  }
  if ('current_collection_id' in body) {
    const id = body.current_collection_id;
    if (typeof id !== 'string' || !(await getRole(env.DB, id, user.id))) throw new ApiError(404, 'NOT_FOUND');
    statements.push(env.DB.prepare('UPDATE users SET last_collection_id = ? WHERE id = ?').bind(id, user.id));
  }
  if (statements.length === 0) throw new ApiError(400, 'INVALID_REQUEST');
  await env.DB.batch(statements);
  // Answer with the saved state, not the user as it was when the request came in.
  const updated = await env.DB.prepare('SELECT id, email, name, last_collection_id FROM users WHERE id = ?').bind(user.id).first<User>();
  if (!updated) throw new ApiError(401, 'UNAUTHORIZED');
  return getMe({ ...ctx, user: updated });
}
