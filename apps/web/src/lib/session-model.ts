/**
 * Maps garnison-backend's session (`GET /me` + `GET /me/permissions`) onto the
 * panel's long-standing {@link Me} shape, so the ~130 screens that read
 * `me.permissions` (old catalogue keys such as `server:view`) and the role
 * flags keep working while they migrate. The table lives in
 * /workspace/garnison-a-prep/permission-mapping.md; keep both in sync.
 *
 * Pure and client-safe: `dal.ts` uses it on the server, `me-context.tsx` in the
 * browser.
 */

import {
  type AssignmentView,
  activeRoles,
  type CallerKind,
  type CurrentSessionView,
  isPermission,
  knownGrants,
  type MeView,
  type MyPermissionsView,
  type Permission,
  type PermissionGrant,
  type Uuid,
} from '@squad/api-client';
import type { PermissionKey } from '@squad/shared-config/permissions';
import { nameOrIdentity } from './data/players';
import { isArrayOf, isRecord } from './json-guards';

/** The signed-in operator as the panel's screens see it. */
export interface Me {
  /** `players.id` as a string (the backend sends an `i64`). */
  player_id: string;
  steam_id64: string | null;
  canonical_name: string;
  /** Always `null` on garnison-backend: `/me` has no avatar, the shell shows initials. */
  avatar_url: string | null;
  /**
   * Old catalogue keys derived from the new grants (see {@link LEGACY_PERMISSIONS}),
   * followed by the new permission codes themselves, so a screen may check either.
   * Includes the `reauth_required` ones, so their controls stay visible.
   */
  permissions: string[];
  /** Synthetic game permissions (see {@link LEGACY_SQUAD_PERMISSIONS}). */
  squad_permissions: string[];
  can_manage_ban_sources?: boolean;
  can_manage_clans?: boolean;
  can_manage_media?: boolean;
  /** Combat routes gate on this role flag, not on a catalogue key. */
  combat_view?: boolean;
  // ---- garnison-backend additions (optional so existing fixtures stay valid) ----
  /** How the caller authenticated. */
  kind?: CallerKind;
  /** Usable grants with their servers (`servers: null` = global). */
  grants?: readonly PermissionGrant[];
  /** Dangerous permissions held but usable only after a new Steam login. */
  reauth_required?: readonly Permission[];
  /** The cookie session (login time, dangerous window). */
  session?: CurrentSessionView | null;
  /** Role assignments in force (`active` only; expired and revoked ones are dropped). */
  roles?: readonly AssignmentView[];
}

/**
 * Old catalogue key → the new permission that covers it. A key is granted when
 * the operator holds the new permission on at least one server (or globally);
 * per-server decisions use {@link canOnServer}.
 */
export const LEGACY_PERMISSIONS: Readonly<Partial<Record<PermissionKey, Permission>>> = {
  'server:view': 'servers:read',
  'server:install': 'servers:manage',
  'server:start': 'servers:control',
  'server:stop': 'servers:control',
  'server:force_stop': 'servers:control',
  'server:restart': 'servers:control',
  'server:delete': 'servers:manage',
  'server:edit_settings': 'servers:config',
  'server:update': 'servers:manage',
  'server:download_logs': 'servers:read',
  'server:message': 'moderation:command',
  'server:change_map': 'moderation:map',
  'server:seeding_settings': 'servers:config',
  'server:rcon_pause': 'servers:control',
  'server:squad_actions': 'moderation:command',
  'config:view': 'servers:read',
  'config:edit': 'servers:config',
  'config:rollback': 'servers:config',
  'player:view': 'players:read',
  'player:view_ips': 'players:view_ip',
  'player:manage_alt_detection': 'alts:manage',
  'player:set_flags': 'marks:write',
  'mod:kick': 'moderation:command',
  'mod:warn': 'moderation:command',
  'mod:ban_temp': 'bans:write',
  'mod:ban_perm': 'bans:write',
  'mod:unban': 'bans:write',
  'ban_source:view': 'bans:read',
  'banlist:read': 'bans:read',
  'admin_group:view': 'roles:read',
  'admin_group:edit': 'roles:manage',
  'whitelist:view': 'whitelist:manage',
  'whitelist:edit': 'whitelist:manage',
  'host:view': 'ops:read',
  'host:metrics': 'ops:read',
  'audit:view': 'ops:read',
  'events:view': 'history:read',
  'combat:view': 'history:read',
  'user:view': 'roles:read',
  'user:manage_roles': 'roles:assign',
  'role:view': 'roles:read',
  'role:create': 'roles:manage',
  'role:edit': 'roles:manage',
  'role:delete': 'roles:manage',
  'api_token:create': 'api_token:create',
  'api_token:revoke': 'api_token:create',
  'integration:manage': 'integrations:manage',
  'trigger:view': 'automation:manage',
  'trigger:edit': 'automation:manage',
};

/**
 * Old game permission (Admins.cfg) the panel gated a control on → the new
 * panel permission. The backend runs the RCON command itself, so only the
 * panel permission matters; these keep the old double checks passing.
 */
export const LEGACY_SQUAD_PERMISSIONS: Readonly<Record<string, Permission>> = {
  chat: 'moderation:command',
  forceteamchange: 'moderation:command',
  changemap: 'moderation:map',
  ban: 'bans:write',
  manageserver: 'servers:control',
};

/** Old role flag → new permission. */
export const LEGACY_FLAGS = {
  can_manage_ban_sources: 'bans:rules_manage',
  can_manage_clans: 'clans:manage',
  can_manage_media: 'media:write',
  combat_view: 'history:read',
} as const satisfies Record<string, Permission>;

const isString = (value: unknown): value is string => typeof value === 'string';

/**
 * Checks a body in the panel's own {@link Me} shape (the old Fastify `/me`
 * answer, and fixtures written for it).
 *
 * @throws {TypeError} A field the panel relies on is missing or has the wrong type.
 */
export function parseMe(body: unknown): Me {
  if (!isRecord(body)) throw new TypeError('body must be an object');
  if (typeof body.player_id !== 'string') throw new TypeError('player_id must be a string');
  if (!isArrayOf(body.permissions, isString)) {
    throw new TypeError('permissions must be an array of strings');
  }
  return body as unknown as Me;
}

function displayName(me: MeView): string {
  if (me.player) {
    return nameOrIdentity(me.player.name, me.player.steam_id, me.player.eos_id, `#${me.player.id}`);
  }
  if (me.service_account) return me.service_account.name;
  return '—';
}

function playerId(me: MeView): string {
  if (me.player) return String(me.player.id);
  if (me.service_account) return `service:${me.service_account.id}`;
  return '';
}

/** Builds {@link Me} from the two backend answers. */
export function toMe(me: MeView, view: MyPermissionsView): Me {
  const grants = knownGrants(view);
  const reauth = view.reauth_required.filter(isPermission);
  // A dangerous permission waiting for a fresh login still shows its controls: using one
  // answers `403 reauth_required`, and the shell offers the new Steam login.
  const held = new Set<Permission>([...grants.map((grant) => grant.permission), ...reauth]);
  const legacy = Object.entries(LEGACY_PERMISSIONS)
    .filter(([, permission]) => permission !== undefined && held.has(permission))
    .map(([key]) => key);
  const squad = Object.entries(LEGACY_SQUAD_PERMISSIONS)
    .filter(([, permission]) => held.has(permission))
    .map(([key]) => key);
  return {
    player_id: playerId(me),
    steam_id64: me.player?.steam_id ?? null,
    canonical_name: displayName(me),
    avatar_url: null,
    permissions: [...legacy, ...held],
    squad_permissions: squad,
    can_manage_ban_sources: held.has(LEGACY_FLAGS.can_manage_ban_sources),
    can_manage_clans: held.has(LEGACY_FLAGS.can_manage_clans),
    can_manage_media: held.has(LEGACY_FLAGS.can_manage_media),
    combat_view: held.has(LEGACY_FLAGS.combat_view),
    kind: me.kind,
    grants,
    reauth_required: reauth,
    session: me.session,
    roles: activeRoles(view),
  };
}

/**
 * Whether `me` holds `permission` on `serverId` (a global grant covers every
 * server). Without `serverId` any grant counts.
 */
export function canOnServer(
  me: Pick<Me, 'grants'> | null,
  permission: Permission,
  serverId?: Uuid,
): boolean {
  return (me?.grants ?? []).some(
    (grant) =>
      grant.permission === permission &&
      (serverId === undefined || grant.servers === null || grant.servers.includes(serverId)),
  );
}
