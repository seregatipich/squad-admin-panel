import type { FastifyReply, FastifyRequest } from 'fastify';
import { requestUser } from './request-user.js';

/**
 * Authorises a read of one player's combat numbers (kills, deaths, K/D,
 * teamkills, weapons, vehicles).
 *
 * A caller always sees their own player's numbers: `combat_view` hides other
 * players' combat stats, not one's own, and the «Аккаунт» page relies on it.
 * Everyone else needs the role's `combatView` flag, which an API token carries
 * only when delegated `combat:view` (see `narrowToTokenScopes`). Routes using
 * this guard still declare `config.permissions` so the global hook applies the
 * token's scopes first.
 *
 * Shared by `/dossier` so the same data cannot be read through a less guarded route.
 *
 * @param req - The request of an authenticated route.
 * @param reply - The reply; its status code is set on denial.
 * @param subjectPlayerId - The player whose combat numbers are requested.
 * @returns The 403 body to return (status already set), or null when allowed.
 */
export function combatGuard(
  req: FastifyRequest,
  reply: FastifyReply,
  subjectPlayerId: string,
): { error: string } | null {
  const user = requestUser(req);
  if (user.playerId === subjectPlayerId || user.permissions.combatView) return null;
  reply.code(403);
  return { error: 'forbidden' };
}
