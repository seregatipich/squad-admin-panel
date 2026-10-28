import type { PermissionKey } from '@squad/shared-config';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { parseBanLengthToExpiry } from './banlist-publish.js';
import type { EnforceActionType } from './moderation-enforce.js';
import { requestUser } from './request-user.js';

/**
 * What a `ban` binds to. `account`/`eos`/`steam` go through
 * `AdminBan`; `nick` and `ip` cannot be written to `Bans.cfg` at all, so they
 * are enforced as a `banned_name_rules`/`banned_ip_rules` row plus an
 * immediate AdminKick — the "до смены ника" / "до смены IP" bans. Ignored for
 * warn/kick.
 */
export const BAN_SUBJECTS = ['account', 'eos', 'steam', 'nick', 'ip'] as const;
export type BanSubject = (typeof BAN_SUBJECTS)[number];

/**
 * The catalog key a moderation action requires. These four keys are themselves
 * gated on the role's live-Squad `kick`/`ban` permission by
 * `derivePanelPermissions` (`lib/rbac.ts`), so checking them enforces exactly
 * that model — one permission model, read at the catalog level so the 403 can
 * name the specific key the caller is missing.
 *
 * A ban's key depends on its duration, which lives in the request body;
 * `config.permissions` is evaluated in an `onRequest` hook before the body is
 * parsed (`plugins/auth.ts`), so every route checks it in the handler.
 *
 * @param actionType - The requested action.
 * @param banLength - The raw `ban_length` of the request; `'0'` is permanent.
 * @param banSubject - What the ban binds to; a `nick` or `ip` rule ban is always permanent.
 * @returns `mod:warn`, `mod:kick`, `mod:ban_temp` or `mod:ban_perm`.
 */
export function requiredModerationPermission(
  actionType: EnforceActionType,
  banLength: string,
  banSubject: BanSubject,
): PermissionKey {
  if (actionType === 'warn') return 'mod:warn';
  if (actionType === 'kick') return 'mod:kick';
  // A nick/IP ban creates a `banned_name_rules`/`banned_ip_rules` row that never expires and
  // ignores `ban_length`, so it is permanent whatever length the request carries.
  if (banSubject === 'nick' || banSubject === 'ip') return 'mod:ban_perm';
  if (parseBanLengthToExpiry(banLength, new Date()) === null) return 'mod:ban_perm';
  return 'mod:ban_temp';
}

/**
 * Gate of a warn/kick/ban write on one player (`account` ban subject) whose action and length come
 * from the request body. The role must hold the live-Squad `ban` permission
 * for a ban and `kick` for a warn or kick, and the `mod:*` key of
 * {@link requiredModerationPermission}. `rbac.ts` gates the keys on the same
 * Squad permissions, but an API token can carry a key without the matching
 * Squad permission, so the route checks both again.
 *
 * @param req - The request of an authenticated route.
 * @param reply - The reply; its status is set to 403 on refusal.
 * @param body - The parsed `action_type` and `ban_length` of the request.
 * @returns The 403 body (status already set), or `null` when the caller may proceed.
 */
export function requireModerationPermission(
  req: FastifyRequest,
  reply: FastifyReply,
  body: { action_type: EnforceActionType; ban_length: string },
): { error: 'forbidden'; required: PermissionKey | 'ban' | 'kick' } | null {
  const { permissions } = requestUser(req);
  const requiredSquad = body.action_type === 'ban' ? 'ban' : 'kick';
  if (!permissions.squadPermissions.has(requiredSquad)) {
    reply.code(403);
    return { error: 'forbidden', required: requiredSquad };
  }
  const required = requiredModerationPermission(body.action_type, body.ban_length, 'account');
  if (!permissions.permissions.has(required)) {
    reply.code(403);
    return { error: 'forbidden', required };
  }
  return null;
}
