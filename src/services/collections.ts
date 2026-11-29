// Collections, membership and invitation links (D1).
import { randomToken, sha256Hex, TOKEN_PATTERN } from '../lib/crypto.ts';
import { ApiError, nowIso } from '../lib/http.ts';
import type { Role } from '../types.ts';

export const INVITE_TTL_DAYS = 14;
export const MAX_COLLECTIONS_PER_USER = 20;
export const MAX_ACTIVE_INVITES = 20;

export interface CollectionSummary {
  id: string;
  name: string;
  language: string;
  role: Role;
  member_count: number;
}

export async function listCollections(db: D1Database, userId: string): Promise<CollectionSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT c.id, c.name, c.language, m.role,
              (SELECT COUNT(*) FROM collection_members x WHERE x.collection_id = c.id) AS member_count
         FROM collection_members m
         JOIN collections c ON c.id = m.collection_id
        WHERE m.user_id = ?
        ORDER BY c.name COLLATE NOCASE, c.created_at`,
    )
    .bind(userId)
    .all<CollectionSummary>();
  return results;
}

export async function getRole(db: D1Database, collectionId: string, userId: string): Promise<Role | null> {
  const row = await db
    .prepare('SELECT role FROM collection_members WHERE collection_id = ? AND user_id = ?')
    .bind(collectionId, userId)
    .first<{ role: Role }>();
  return row?.role ?? null;
}

/** Throws 404 (not 403) for non-members, so collection ids cannot be probed. */
export async function requireRole(db: D1Database, collectionId: string, userId: string, needed: Role | 'any'): Promise<Role> {
  const role = await getRole(db, collectionId, userId);
  if (!role) throw new ApiError(404, 'NOT_FOUND');
  if (needed === 'owner' && role !== 'owner') throw new ApiError(403, 'FORBIDDEN');
  return role;
}

export async function createCollection(db: D1Database, userId: string, name: string, language: string): Promise<string> {
  const count = await db
    .prepare('SELECT COUNT(*) AS n FROM collection_members WHERE user_id = ?')
    .bind(userId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_COLLECTIONS_PER_USER) throw new ApiError(409, 'TOO_MANY_COLLECTIONS');

  const id = crypto.randomUUID();
  await db.batch([
    db.prepare('INSERT INTO collections (id, name, language, created_by) VALUES (?, ?, ?, ?)').bind(id, name, language, userId),
    db.prepare("INSERT INTO collection_members (collection_id, user_id, role) VALUES (?, ?, 'owner')").bind(id, userId),
    db.prepare('UPDATE users SET last_collection_id = ? WHERE id = ?').bind(id, userId),
  ]);
  return id;
}

/** Adds the user as a member (no-op if already in) and makes it their current collection. */
export async function joinCollection(db: D1Database, collectionId: string, userId: string): Promise<void> {
  const count = await db
    .prepare('SELECT COUNT(*) AS n FROM collection_members WHERE user_id = ? AND collection_id != ?')
    .bind(userId, collectionId)
    .first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_COLLECTIONS_PER_USER) throw new ApiError(409, 'TOO_MANY_COLLECTIONS');
  await db.batch([
    db
      .prepare("INSERT OR IGNORE INTO collection_members (collection_id, user_id, role) VALUES (?, ?, 'member')")
      .bind(collectionId, userId),
    db.prepare('UPDATE users SET last_collection_id = ? WHERE id = ?').bind(collectionId, userId),
  ]);
}

export interface ValidInvite {
  id: string;
  collection_id: string;
  collection_name: string;
  invited_by: string | null;
}

/** The invite for a token, if it exists, has not expired and has not been revoked. */
export async function findValidInvite(db: D1Database, token: unknown): Promise<ValidInvite | null> {
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
  return findValidInviteByHash(db, await sha256Hex(token));
}

export async function findValidInviteByHash(db: D1Database, tokenHash: string): Promise<ValidInvite | null> {
  return db
    .prepare(
      `SELECT i.id, i.collection_id, c.name AS collection_name, u.name AS invited_by
         FROM collection_invites i
         JOIN collections c ON c.id = i.collection_id
         LEFT JOIN users u ON u.id = i.created_by
        WHERE i.token_hash = ? AND i.revoked_at IS NULL AND i.expires_at > ?`,
    )
    .bind(tokenHash, nowIso())
    .first<ValidInvite>();
}

export async function createInvite(db: D1Database, collectionId: string, userId: string): Promise<{ token: string; expiresAt: string }> {
  const active = await db
    .prepare('SELECT COUNT(*) AS n FROM collection_invites WHERE collection_id = ? AND revoked_at IS NULL AND expires_at > ?')
    .bind(collectionId, nowIso())
    .first<{ n: number }>();
  if ((active?.n ?? 0) >= MAX_ACTIVE_INVITES) throw new ApiError(409, 'TOO_MANY_INVITES');

  const token = randomToken();
  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 86_400_000).toISOString();
  await db
    .prepare('INSERT INTO collection_invites (id, collection_id, token_hash, created_by, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), collectionId, await sha256Hex(token), userId, expiresAt)
    .run();
  return { token, expiresAt };
}

export async function revokeInvites(db: D1Database, collectionId: string): Promise<number> {
  const now = nowIso();
  const result = await db
    .prepare('UPDATE collection_invites SET revoked_at = ? WHERE collection_id = ? AND revoked_at IS NULL AND expires_at > ?')
    .bind(now, collectionId, now)
    .run();
  return result.meta.changes ?? 0;
}

export async function countActiveInvites(db: D1Database, collectionId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM collection_invites WHERE collection_id = ? AND revoked_at IS NULL AND expires_at > ?')
    .bind(collectionId, nowIso())
    .first<{ n: number }>();
  return row?.n ?? 0;
}
