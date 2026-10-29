import {
  BAN_LENGTH_UNIT_MILLISECONDS,
  MAX_TEMPORARY_BAN_DAYS,
  type PermissionKey,
} from '@squad/shared-config';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { parseBanLengthToExpiry } from './banlist-publish.js';
import type { EnforceActionType } from './moderation-enforce.js';
import { type RequestUser, requestUser } from './request-user.js';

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
 * @param banLength - The raw `ban_length` of the request; `'0'` is permanent, and so is a length
 *   past {@link MAX_TEMPORARY_BAN_DAYS} days.
 * @param banSubject - What the ban binds to; a `nick` or `ip` rule ban is always permanent.
 * @returns `mod:warn`, `mod:kick`, `mod:ban_temp` or `mod:ban_perm`.
 */
function requiredModerationPermission(
  actionType: EnforceActionType,
  banLength: string,
  banSubject: BanSubject,
): PermissionKey {
  if (actionType === 'warn') return 'mod:warn';
  if (actionType === 'kick') return 'mod:kick';
  // A nick/IP ban creates a `banned_name_rules`/`banned_ip_rules` row that never expires and
  // ignores `ban_length`, so it is permanent whatever length the request carries.
  if (banSubject === 'nick' || banSubject === 'ip') return 'mod:ban_perm';
  const now = new Date();
  const expiry = parseBanLengthToExpiry(banLength, now);
  if (expiry === null) return 'mod:ban_perm';
  // A ban past the limit is permanent in all but name (`99999y` would pass as temporary).
  const maxTemporaryMs = MAX_TEMPORARY_BAN_DAYS * BAN_LENGTH_UNIT_MILLISECONDS.d;
  if (expiry.getTime() - now.getTime() > maxTemporaryMs) return 'mod:ban_perm';
  return 'mod:ban_temp';
}

/** The 403 body of a refused moderation write: the missing `mod:*` key or Squad permission. */
type ModerationRefusal = { error: 'forbidden'; required: PermissionKey | 'ban' | 'kick' };

/**
 * Checks a warn/kick/ban write against the caller's live-Squad permission (`ban` for a ban, `kick`
 * for a warn or kick) and the `mod:*` key of {@link requiredModerationPermission}. `rbac.ts` derives
 * the keys from the same Squad permissions, but an API token keeps a key while losing the Squad
 * permission it is derived from, so both are checked.
 *
 * The two routes that name the Squad permission first (single-player, local ban) and the bulk
 * route that names the key first differ only in `order`: bulk's existing clients already receive
 * the `mod:*` key when a role has neither, and that answer stays.
 *
 * @param permissions - The caller's permissions (`requestUser(req).permissions`).
 * @param body - The parsed `action_type` and `ban_length` of the request, and its `ban_subject`
 *   (`account` when omitted).
 * @param order - Which missing permission is named when the caller lacks both.
 * @returns The 403 body, or `null` when the caller may proceed.
 */
export function moderationRefusal(
  permissions: RequestUser['permissions'],
  body: { action_type: EnforceActionType; ban_length: string; ban_subject?: BanSubject },
  order: 'squad-first' | 'key-first',
): ModerationRefusal | null {
  const requiredSquad = body.action_type === 'ban' ? 'ban' : 'kick';
  const requiredKey = requiredModerationPermission(
    body.action_type,
    body.ban_length,
    body.ban_subject ?? 'account',
  );
  const missingSquad = permissions.squadPermissions.has(requiredSquad) ? null : requiredSquad;
  const missingKey = permissions.permissions.has(requiredKey) ? null : requiredKey;
  const required =
    order === 'squad-first' ? (missingSquad ?? missingKey) : (missingKey ?? missingSquad);
  return required ? { error: 'forbidden', required } : null;
}

/**
 * Gate of a warn/kick/ban write on one player (`account` ban subject) whose action and length come
 * from the request body, naming the Squad permission before the `mod:*` key
 * (see {@link moderationRefusal}).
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
): ModerationRefusal | null {
  const refusal = moderationRefusal(requestUser(req).permissions, body, 'squad-first');
  if (refusal) reply.code(403);
  return refusal;
}
