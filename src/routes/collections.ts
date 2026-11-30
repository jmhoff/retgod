// Collections and invitations.
//   POST   /api/collections                     { name }  → create (you become owner)
//   PATCH  /api/collections/:id                 { name }  → rename (owner)
//   GET    /api/collections/:id/members                  → members + active invite count
//   POST   /api/collections/:id/invites                  → new invitation link (any member)
//   DELETE /api/collections/:id/invites                  → withdraw all links (owner)
//   DELETE /api/collections/:id                         → delete it with everything in it (owner)
//   POST   /api/invites/lookup  { token }                → public: which collection a link is for
//   POST   /api/invites/accept  { token }                → join it (logged in)
import { ApiError, clientIp, json, parseName, readJson, type AuthedCtx, type Ctx } from '../lib/http.ts';
import {
  countActiveInvites,
  createCollection,
  createInvite,
  findValidInvite,
  joinCollection,
  requireRole,
  revokeInvites,
} from '../services/collections.ts';
import { checkRateLimit } from '../services/rateLimit.ts';
import { deleteCollection } from '../services/recipes.ts';

export async function postCollection(ctx: AuthedCtx): Promise<Response> {
  const body = await readJson(ctx.request);
  const id = await createCollection(ctx.env.DB, ctx.user.id, parseName(body.name), ctx.locale);
  return json({ id }, 201);
}

export async function patchCollection(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'owner');
  const body = await readJson(ctx.request);
  await ctx.env.DB.prepare('UPDATE collections SET name = ? WHERE id = ?').bind(parseName(body.name), collectionId).run();
  return json({ ok: true });
}

export async function getMembers(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  const role = await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'any');
  const { results } = await ctx.env.DB.prepare(
    // Other members' email addresses are not shared: a link can be forwarded beyond the family.
    `SELECT u.id, u.name, CASE WHEN u.id = ? THEN u.email END AS email, m.role, m.joined_at
       FROM collection_members m JOIN users u ON u.id = m.user_id
      WHERE m.collection_id = ?
      ORDER BY m.role = 'owner' DESC, COALESCE(u.name, u.email) COLLATE NOCASE`,
  )
    .bind(ctx.user.id, collectionId)
    .all();
  return json({ members: results, your_role: role, active_invites: await countActiveInvites(ctx.env.DB, collectionId) });
}

export async function postInvite(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'any');
  const { token, expiresAt } = await createInvite(ctx.env.DB, collectionId, ctx.user.id);
  return json({ url: `${ctx.url.origin}/join?token=${token}`, expires_at: expiresAt }, 201);
}

export async function deleteInvites(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'owner');
  return json({ revoked: await revokeInvites(ctx.env.DB, collectionId) });
}

export async function lookupInvite(ctx: Ctx): Promise<Response> {
  if (!(await checkRateLimit(ctx.env.SESSIONS, `invite_ip:${clientIp(ctx.request)}`, 30, 600))) {
    throw new ApiError(429, 'TOO_MANY_REQUESTS');
  }
  const body = await readJson(ctx.request);
  const invite = await findValidInvite(ctx.env.DB, body.token);
  if (!invite) throw new ApiError(404, 'INVITE_INVALID');
  return json({ collection_name: invite.collection_name, invited_by: invite.invited_by });
}

export async function acceptInvite(ctx: AuthedCtx): Promise<Response> {
  const body = await readJson(ctx.request);
  const invite = await findValidInvite(ctx.env.DB, body.token);
  if (!invite) throw new ApiError(404, 'INVITE_INVALID');
  await joinCollection(ctx.env.DB, invite.collection_id, ctx.user.id);
  return json({ collection_id: invite.collection_id, collection_name: invite.collection_name });
}

export async function deleteCollectionRoute(ctx: AuthedCtx, collectionId: string): Promise<Response> {
  await requireRole(ctx.env.DB, collectionId, ctx.user.id, 'owner');
  await deleteCollection(ctx.env, collectionId);
  return json({ ok: true });
}
