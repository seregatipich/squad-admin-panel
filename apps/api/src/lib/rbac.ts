import type { DatabaseClient } from '@squad/db';
import { players, rolePermissions, roleSquadPermissions, roles } from '@squad/db/schema';
import {
  isPermissionKey,
  isSquadPermissionKey,
  PERMISSION_KEYS,
  type PermissionKey,
  SQUAD_PERMISSION_KEYS,
  type SquadPermissionKey,
} from '@squad/shared-config';
import { eq, sql } from 'drizzle-orm';
import { intersectScopes } from './api-tokens.js';

/**
 * The role capability flags a {@link PermissionContext} carries, in the order
 * `grantsBeyond` reports them. Adding a flag starts here. `can_manage_infrastructure`
 * is not in it: it only gates catalogue keys and never reaches `req.user`.
 */
const ROLE_FLAGS = [
  'panelAccess',
  'canViewIps',
  'canAssignRoles',
  'canEditRoles',
  'canManageBanSources',
  'canManageIntegrations',
  'canManageClans',
  'canManageMedia',
  'canHandleReports',
  'combatView',
] as const;
type RoleFlag = (typeof ROLE_FLAGS)[number];

/** Flags that only count while the role also has `panel_access` (Owner excepted). */
const PANEL_GATED_FLAGS: ReadonlySet<RoleFlag> = new Set<RoleFlag>([
  'canManageBanSources',
  'canManageMedia',
  'combatView',
]);

export type PermissionContext = Record<RoleFlag | 'isOwner', boolean> & {
  permissions: Set<PermissionKey>;
  squadPermissions: Set<SquadPermissionKey>;
  roleId: string | null;
  roleName: string | null;
};

/** `canManageClans` → `can_manage_clans`: the spelling of role flags in SQL and in the API. */
export function toSnakeCase(flag: string): string {
  return flag.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

/** Builds a flag record from `value`; the one place the key list is trusted to cover the type. */
function mapFlags<K extends string>(keys: readonly K[], value: (key: K) => boolean) {
  return Object.fromEntries(keys.map((key) => [key, value(key)])) as Record<K, boolean>;
}

/** Boolean capabilities of a {@link PermissionContext} that a route can require via `config.roleFlags`. */
export type RoleFlagName = {
  [K in keyof PermissionContext]: PermissionContext[K] extends boolean ? K : never;
}[keyof PermissionContext];

/**
 * The `players` columns the auth hook copies onto `req.user`, cached together
 * with the player's permission context so a steady-state request needs no
 * Postgres query to authenticate.
 */
interface AuthPlayer {
  id: string;
  steamId64: bigint | null;
  canonicalName: string;
}

/** A player's identity and live permission context, as one cache entry holds them. */
export interface AuthContext {
  player: AuthPlayer;
  permissions: PermissionContext;
}

interface CacheEntry {
  /** `null` when no `players` row has this id; the empty context is cached alongside. */
  player: AuthPlayer | null;
  permissions: PermissionContext;
  expiresAt: number;
}

/**
 * Process-local auth cache keyed by player id: identity ({@link AuthPlayer}) plus
 * permission context. Entries live {@link TTL_MS}, so changes made outside this
 * process are picked up within that window; routes that change a role here
 * invalidate at once. Session and API-token revocation never wait on it.
 *
 * Bounded: expired entries are swept on store and, past
 * {@link PERMISSION_CACHE_MAX_ENTRIES}, the oldest is evicted. Every store
 * re-inserts its key, so insertion order is expiry order and both sweeps stop at
 * the first live entry.
 */
const cache = new Map<string, CacheEntry>();

/** Loads in progress, by player id; see {@link loadCacheEntry}. */
const inflight = new Map<string, Promise<CacheEntry>>();
const TTL_MS = 30_000;

/** Upper bound on cached permission contexts. */
export const PERMISSION_CACHE_MAX_ENTRIES = 5_000;

function storeCacheEntry(
  playerId: string,
  player: AuthPlayer | null,
  permissions: PermissionContext,
): CacheEntry {
  const now = Date.now();
  cache.delete(playerId);
  for (const [key, entry] of cache) {
    if (entry.expiresAt > now && cache.size < PERMISSION_CACHE_MAX_ENTRIES) break;
    cache.delete(key);
  }
  const entry: CacheEntry = { player, permissions, expiresAt: now + TTL_MS };
  cache.set(playerId, entry);
  return entry;
}

/** Number of cached permission contexts; exposed for tests and diagnostics. */
export function permissionCacheSize(): number {
  return cache.size;
}

const gatedKeys = (...keys: PermissionKey[]): ReadonlySet<PermissionKey> => new Set(keys);

const PANEL_PERMS_GATED_BY_ASSIGN = gatedKeys('user:manage_roles');
const PANEL_PERMS_GATED_BY_EDIT = gatedKeys('role:create', 'role:edit', 'role:delete');
/**
 * Automation rules run RCON actions as the system actor on every server, so
 * `trigger:edit` goes only to role editors, an explicit `role_permissions` row,
 * or an API token that delegates it.
 */
const PANEL_PERMS_GATED_BY_TRIGGER_EDIT = gatedKeys('trigger:edit');
/**
 * `message_template:manage` is held implicitly only while the role may edit roles;
 * any other role needs an explicit `role_permissions` grant.
 */
const PANEL_PERMS_GATED_BY_EDIT_OR_GRANT = gatedKeys('message_template:manage');
const PANEL_PERMS_GATED_BY_INTEGRATIONS = gatedKeys('integration:manage');
const PANEL_PERMS_GATED_BY_VIEW_IPS = gatedKeys('player:view_ips');
/**
 * Raw combat data is read on the `combatView` flag itself (`config.roleFlags`);
 * the key exists so an API token can be delegated that flag (#256).
 */
const PANEL_PERMS_GATED_BY_COMBAT_VIEW = gatedKeys('combat:view');
// Tuning alt detection (weights, thresholds, ignored IP ranges) can switch a
// panel-wide security check off, so IP-history read access alone must not
// grant it: it takes both `can_view_ips` and `can_edit_roles`. Kept out of the
// two sets above so token narrowing of those flags is unchanged.
const PANEL_PERMS_GATED_BY_VIEW_IPS_AND_EDIT = gatedKeys('player:manage_alt_detection');
const PANEL_PERMS_GATED_BY_SQUAD_KICK = gatedKeys('mod:kick', 'mod:warn');
const PANEL_PERMS_GATED_BY_SQUAD_BAN = gatedKeys('mod:ban_temp', 'mod:ban_perm', 'mod:unban');
const PANEL_PERMS_GATED_BY_SQUAD_CHAT = gatedKeys('server:message');
const PANEL_PERMS_GATED_BY_SQUAD_CHANGEMAP = gatedKeys('server:change_map');
const PANEL_PERMS_GATED_BY_SQUAD_MANAGESERVER = gatedKeys(
  'server:seeding_settings',
  'server:rcon_pause',
);
const PANEL_PERMS_GATED_BY_SQUAD_FORCETEAMCHANGE = gatedKeys('server:squad_actions');
/**
 * Keys that change the host or the servers' files rather than moderate players.
 * `panel_access` alone does not grant them; the role also needs
 * `can_manage_infrastructure`.
 */
export const PANEL_PERMS_GATED_BY_INFRASTRUCTURE = gatedKeys(
  'host:manage',
  'server:install',
  'server:delete',
  'server:force_stop',
  'server:update',
  'config:edit',
  'config:rollback',
  'admin_group:edit',
  'api_token:create',
  'backup:restore',
);

/** Each gated key set with the condition on a role's flags that lets it hold the keys. */
const FLAG_GATES: ReadonlyArray<
  readonly [ReadonlySet<PermissionKey>, (flags: RoleFlagGates) => boolean]
> = [
  [PANEL_PERMS_GATED_BY_ASSIGN, (flags) => flags.canAssignRoles],
  [PANEL_PERMS_GATED_BY_EDIT, (flags) => flags.canEditRoles],
  [PANEL_PERMS_GATED_BY_TRIGGER_EDIT, (flags) => flags.canEditRoles],
  [PANEL_PERMS_GATED_BY_EDIT_OR_GRANT, (flags) => flags.canEditRoles],
  [PANEL_PERMS_GATED_BY_INTEGRATIONS, (flags) => flags.canManageIntegrations],
  [PANEL_PERMS_GATED_BY_VIEW_IPS, (flags) => flags.canViewIps],
  [PANEL_PERMS_GATED_BY_COMBAT_VIEW, (flags) => flags.combatView],
  [PANEL_PERMS_GATED_BY_VIEW_IPS_AND_EDIT, (flags) => flags.canViewIps && flags.canEditRoles],
  [PANEL_PERMS_GATED_BY_SQUAD_KICK, (flags) => flags.squadPermissions.has('kick')],
  [PANEL_PERMS_GATED_BY_SQUAD_BAN, (flags) => flags.squadPermissions.has('ban')],
  [PANEL_PERMS_GATED_BY_SQUAD_CHAT, (flags) => flags.squadPermissions.has('chat')],
  [PANEL_PERMS_GATED_BY_SQUAD_CHANGEMAP, (flags) => flags.squadPermissions.has('changemap')],
  [PANEL_PERMS_GATED_BY_SQUAD_MANAGESERVER, (flags) => flags.squadPermissions.has('manageserver')],
  [
    PANEL_PERMS_GATED_BY_SQUAD_FORCETEAMCHANGE,
    (flags) => flags.squadPermissions.has('forceteamchange'),
  ],
  [PANEL_PERMS_GATED_BY_INFRASTRUCTURE, (flags) => flags.canManageInfrastructure],
];

/**
 * Every key that needs a role flag on top of `panel_access`. Each `dangerous`
 * catalogue key must be in here; `rbac-infrastructure-gate.test.ts` fails when
 * a new dangerous key is added without a gate.
 */
export const PANEL_PERMS_WITH_FLAG_GATE: ReadonlySet<PermissionKey> = new Set(
  FLAG_GATES.flatMap(([keys]) => [...keys]),
);

const ALL_PANEL_PERMS: ReadonlySet<PermissionKey> = new Set<PermissionKey>(PERMISSION_KEYS);

/**
 * Flag-gated keys a role may also hold through an explicit `role_permissions`
 * row, without the flag that derives them.
 */
const EXPLICITLY_GRANTABLE_GATED_KEYS: ReadonlySet<PermissionKey> = new Set<PermissionKey>([
  ...PANEL_PERMS_GATED_BY_TRIGGER_EDIT,
  ...PANEL_PERMS_GATED_BY_EDIT_OR_GRANT,
]);

/** The role flags {@link keyPassesFlagGates} checks a key against. */
type RoleFlagGates = Pick<
  PermissionContext,
  'canAssignRoles' | 'canEditRoles' | 'canManageIntegrations' | 'canViewIps' | 'combatView'
> & {
  canManageInfrastructure: boolean;
  squadPermissions: ReadonlySet<string>;
};

/**
 * Whether a role's flags allow it to hold `key` at all, whatever the source
 * of the key (derived from `panel_access` or an explicit `role_permissions`
 * row).
 *
 * The live-Squad gate: `mod:kick`/`mod:warn`/`mod:ban_temp`/`mod:ban_perm`/
 * `mod:unban` additionally require the role's live-Squad `kick`/`ban` permission
 * (`role_squad_permissions`), mirroring `localBanGuard` in `external-bans.ts`, and
 * `server:message`, `server:change_map`, `server:seeding_settings`, `server:rcon_pause` and `server:squad_actions`
 * require the live-Squad `chat`, `changemap`, `manageserver` and `forceteamchange` permission
 * their routes also check.
 */
function keyPassesFlagGates(key: PermissionKey, flags: RoleFlagGates): boolean {
  return FLAG_GATES.every(([keys, passes]) => !keys.has(key) || passes(flags));
}

/**
 * Derives the panel permission keys a role grants: every catalogue key for
 * Owner, nothing without `panel_access`, otherwise every key that passes
 * {@link keyPassesFlagGates}.
 */
function derivePanelPermissions(
  panelAccess: boolean,
  isOwner: boolean,
  flags: RoleFlagGates,
): Set<PermissionKey> {
  if (isOwner) return new Set(ALL_PANEL_PERMS);
  if (!panelAccess) return new Set();
  const out = new Set<PermissionKey>();
  for (const key of ALL_PANEL_PERMS) {
    if (keyPassesFlagGates(key, flags)) out.add(key);
  }
  return out;
}

/** The `roles` boolean columns the auth query reads: the context flags plus `can_manage_infrastructure`. */
const ROLE_FLAG_COLUMNS = [...ROLE_FLAGS, 'canManageInfrastructure'].map(toSnakeCase);

/** One row of the auth query; the role columns are null for a player without a live role. */
interface AuthContextRow extends Record<string, unknown> {
  player_id: string;
  /** `bigint` read as text: the raw query bypasses drizzle's column mapping. */
  steam_id64: string | null;
  canonical_name: string;
  role_id: string | null;
  role_name: string | null;
  is_system_role: boolean | null;
  /** `roles.explicit_permissions`. */
  explicit_mode: boolean | null;
  squad_permissions: string[] | null;
  /** The role's `role_permissions` keys; unset by queries that predate the subselect. */
  explicit_permissions?: string[] | null;
}

/**
 * Loads a player's permission context, from the auth cache when warm.
 *
 * @param db - Database client.
 * @param playerId - The player to evaluate.
 * @returns The context; empty when the player does not exist or holds no live role.
 */
export async function loadUserPermissions(
  db: DatabaseClient,
  playerId: string,
): Promise<PermissionContext> {
  return (await loadCacheEntry(db, playerId)).permissions;
}

/**
 * Loads what the auth hook needs to build `req.user`: the player's identity
 * and permission context, from the same cache entry as
 * {@link loadUserPermissions}. A warm entry costs no query.
 *
 * @param db - Database client.
 * @param playerId - The player behind an authenticated session or API token.
 * @returns The context, or `null` when no `players` row has this id.
 */
export async function loadAuthContext(
  db: DatabaseClient,
  playerId: string,
): Promise<AuthContext | null> {
  const entry = await loadCacheEntry(db, playerId);
  return entry.player ? { player: entry.player, permissions: entry.permissions } : null;
}

/**
 * Returns the cached entry, or loads it. Concurrent misses for one player share
 * a single query.
 */
async function loadCacheEntry(db: DatabaseClient, playerId: string): Promise<CacheEntry> {
  const hit = cache.get(playerId);
  if (hit && hit.expiresAt > Date.now()) return hit;
  if (hit) cache.delete(playerId);

  const pending = inflight.get(playerId);
  if (pending) return pending;

  const load: Promise<CacheEntry> = queryAuthContext(db, playerId).then(
    (fresh) => {
      // An invalidation during the query removed this load from the map: the
      // waiters still get the result, but it must not be cached.
      if (inflight.get(playerId) !== load) return { ...fresh, expiresAt: 0 };
      inflight.delete(playerId);
      return storeCacheEntry(playerId, fresh.player, fresh.permissions);
    },
    (error: unknown) => {
      if (inflight.get(playerId) === load) inflight.delete(playerId);
      throw error;
    },
  );
  inflight.set(playerId, load);
  return load;
}

/** Reads a player's identity and permission context from Postgres in one query. */
async function queryAuthContext(
  db: DatabaseClient,
  playerId: string,
): Promise<{ player: AuthPlayer | null; permissions: PermissionContext }> {
  const rows = await db.execute<AuthContextRow>(sql`
    SELECT
      p.id               AS player_id,
      p.steam_id64::text AS steam_id64,
      p.canonical_name,
      r.id   AS role_id,
      r.name AS role_name,
      r.is_system_role,
      r.explicit_permissions AS explicit_mode,
      ${sql.join(
        ROLE_FLAG_COLUMNS.map((column) => sql`r.${sql.identifier(column)}`),
        sql`, `,
      )},
      COALESCE(
        (SELECT array_agg(rsp.squad_permission_key ORDER BY rsp.squad_permission_key)
         FROM role_squad_permissions rsp WHERE rsp.role_id = r.id),
        ARRAY[]::text[]
      ) AS squad_permissions,
      COALESCE(
        (SELECT array_agg(rp.permission_key ORDER BY rp.permission_key)
         FROM role_permissions rp WHERE rp.role_id = r.id),
        ARRAY[]::text[]
      ) AS explicit_permissions
    FROM players p
    LEFT JOIN roles r
      ON r.id = p.role_id
     AND (p.role_expires_at IS NULL OR p.role_expires_at > now())
    WHERE p.id = ${playerId}
    LIMIT 1
  `);
  const row = rows[0];
  const player: AuthPlayer | null = row
    ? {
        id: row.player_id,
        steamId64: row.steam_id64 === null ? null : BigInt(row.steam_id64),
        canonicalName: row.canonical_name,
      }
    : null;

  if (!row || !row.role_id) {
    const empty: PermissionContext = {
      permissions: new Set(),
      squadPermissions: new Set(),
      roleId: null,
      roleName: null,
      isOwner: false,
      ...mapFlags(ROLE_FLAGS, () => false),
    };
    return { player, permissions: empty };
  }

  const value = buildRolePermissionContext(
    row.role_id,
    {
      name: row.role_name ?? '',
      isSystemRole: row.is_system_role ?? false,
      explicitPermissions: row.explicit_mode ?? false,
      squadPermissions: row.squad_permissions ?? [],
      ...mapFlags(ROLE_GRANT_FLAGS, (flag) => row[toSnakeCase(flag)] === true),
    },
    row.explicit_permissions ?? [],
  );
  return { player, permissions: value };
}

const ROLE_GRANT_FLAGS = [...ROLE_FLAGS, 'canManageInfrastructure'] as const;
type RoleGrantFlag = (typeof ROLE_GRANT_FLAGS)[number];

/**
 * The grant-bearing columns of a `roles` row plus its live-Squad permissions
 * (`role_squad_permissions`). A drizzle `select()` of `roles` satisfies every
 * field but `squadPermissions`.
 */
export type RoleGrantDefinition = Record<RoleGrantFlag, boolean> & {
  name: string;
  isSystemRole: boolean;
  /** `roles.explicit_permissions`: the role holds only its `role_permissions` rows. */
  explicitPermissions: boolean;
  squadPermissions: readonly string[];
};

/**
 * Derives the permission context every holder of a role receives — the same
 * derivation {@link loadUserPermissions} applies to a player's live role, so
 * callers can evaluate a role that is only proposed (e.g. the result of an
 * edit that has not been written yet).
 *
 * @param roleId - The role's id, copied into the context.
 * A role in explicit mode (`role.explicitPermissions`) holds only `explicitKeys` that pass the
 * flag gates instead of every ungated catalogue key; Owner ignores the mode.
 *
 * @param role - The role's flags, explicit-permissions mode and live-Squad permissions.
 * @param explicitKeys - The role's `role_permissions` keys; unknown keys are ignored.
 * @returns A fresh context; nothing is cached.
 */
export function buildRolePermissionContext(
  roleId: string,
  role: RoleGrantDefinition,
  explicitKeys: readonly string[],
): PermissionContext {
  const isOwner = role.name === 'Owner' && role.isSystemRole;
  const panelAccess = isOwner || role.panelAccess;
  const flags = mapFlags(
    ROLE_FLAGS,
    (flag) => isOwner || (role[flag] && (panelAccess || !PANEL_GATED_FLAGS.has(flag))),
  );
  const squadPermissions = new Set<SquadPermissionKey>(
    isOwner ? SQUAD_PERMISSION_KEYS : role.squadPermissions.filter(isSquadPermissionKey),
  );

  const gates: RoleFlagGates = {
    ...flags,
    canManageInfrastructure: isOwner || role.canManageInfrastructure,
    squadPermissions,
  };

  // An explicit-permissions role starts from nothing: the rows below are its whole key set.
  const permissions =
    role.explicitPermissions && !isOwner
      ? new Set<PermissionKey>()
      : derivePanelPermissions(panelAccess, isOwner, gates);
  // Explicit rows pass the same flag gates as the derived set. Only `trigger:edit`
  // and `message_template:manage` may be granted explicitly without the role editing flag.
  for (const key of explicitKeys) {
    if (!isPermissionKey(key)) continue;
    if (EXPLICITLY_GRANTABLE_GATED_KEYS.has(key) || keyPassesFlagGates(key, gates)) {
      permissions.add(key);
    }
  }

  return { permissions, squadPermissions, roleId, roleName: role.name, isOwner, ...flags };
}

/**
 * Loads the permission context a role grants its holders, uncached.
 *
 * @param db - Database client.
 * @param roleId - The role to evaluate.
 * @returns The context, or `null` when the role does not exist.
 */
export async function loadRolePermissions(
  db: DatabaseClient,
  roleId: string,
): Promise<PermissionContext | null> {
  const [role] = await db.select().from(roles).where(eq(roles.id, roleId)).limit(1);
  if (!role) return null;
  const squad = await db
    .select({ key: roleSquadPermissions.squadPermissionKey })
    .from(roleSquadPermissions)
    .where(eq(roleSquadPermissions.roleId, roleId));
  const explicit = await db
    .select({ key: rolePermissions.permissionKey })
    .from(rolePermissions)
    .where(eq(rolePermissions.roleId, roleId));
  return buildRolePermissionContext(
    roleId,
    { ...role, squadPermissions: squad.map((entry) => entry.key) },
    explicit.map((entry) => entry.key),
  );
}

const HIERARCHY_FLAGS: ReadonlyArray<readonly [RoleFlag | 'isOwner', string]> = [
  ['isOwner', 'owner'],
  ...ROLE_FLAGS.map((flag) => [flag, toSnakeCase(flag)] as const),
];

/**
 * Lists every grant `target` carries that `actor` lacks — the role-hierarchy
 * check behind role assignment and editing: a non-Owner may only hand out, edit
 * or take away a role that fits entirely inside their own permissions.
 *
 * @param actor - The acting user's context (token-narrowed when applicable).
 * @param target - The role's context, e.g. from {@link loadRolePermissions}.
 * @returns Stable identifiers of the missing grants (`can_view_ips`,
 *   `permission:role:edit`, `squad:ban`, …); empty when `target` ⊆ `actor`.
 */
export function grantsBeyond(actor: PermissionContext, target: PermissionContext): string[] {
  const missing: string[] = [];
  for (const [field, label] of HIERARCHY_FLAGS) {
    if (target[field] && !actor[field]) missing.push(label);
  }
  for (const key of target.permissions) {
    if (!actor.permissions.has(key)) missing.push(`permission:${key}`);
  }
  for (const key of target.squadPermissions) {
    if (!actor.squadPermissions.has(key)) missing.push(`squad:${key}`);
  }
  return missing;
}

/**
 * Narrows a token owner's live role context to what an API token delegates:
 * `role ∩ token.scopes` (`intersectScopes`). Route guards authorise on the context
 * fields rather than `config.permissions`, so every capability is re-derived
 * from the narrowed set instead of copied from the role:
 *
 * - a role flag mapped onto catalogue keys survives only when the token holds
 *   every one of those keys;
 * - live-Squad `kick` needs `mod:kick`+`mod:warn`, `ban` needs
 *   `mod:ban_temp`+`mod:ban_perm`+`mod:unban`; other Squad permissions are never
 *   carried;
 * - flags with no catalogue key (`isOwner`, `canManageClans`, …) are never
 *   delegated;
 * - `panelAccess` survives only while at least one effective scope remains, so a
 *   `scopes: []` introspection token reaches `/me` but no guarded route.
 *
 * A flag is only ever narrowed, never raised: each result is ANDed with the
 * role's own value.
 *
 * @param role - The owner's context from {@link loadUserPermissions}.
 * @param scopes - The token's stored `player_api_tokens.scopes`.
 * @returns A new context; `role` is not mutated (it is the shared cache entry).
 */
export function narrowToTokenScopes(
  role: PermissionContext,
  scopes: readonly string[],
): PermissionContext {
  const permissions = intersectScopes(scopes, role.permissions);
  const delegates = (keys: ReadonlySet<PermissionKey>): boolean => {
    for (const key of keys) if (!permissions.has(key)) return false;
    return true;
  };
  const squadPermissions = new Set<SquadPermissionKey>();
  if (role.squadPermissions.has('kick') && delegates(PANEL_PERMS_GATED_BY_SQUAD_KICK)) {
    squadPermissions.add('kick');
  }
  if (role.squadPermissions.has('ban') && delegates(PANEL_PERMS_GATED_BY_SQUAD_BAN)) {
    squadPermissions.add('ban');
  }
  const delegatedBy: Partial<Record<RoleFlag, ReadonlySet<PermissionKey>>> = {
    canViewIps: PANEL_PERMS_GATED_BY_VIEW_IPS,
    combatView: PANEL_PERMS_GATED_BY_COMBAT_VIEW,
    canAssignRoles: PANEL_PERMS_GATED_BY_ASSIGN,
    canEditRoles: PANEL_PERMS_GATED_BY_EDIT,
    canManageIntegrations: PANEL_PERMS_GATED_BY_INTEGRATIONS,
  };
  const flags = mapFlags(ROLE_FLAGS, (flag) => {
    if (flag === 'panelAccess') return role.panelAccess && permissions.size > 0;
    const keys = delegatedBy[flag];
    return keys !== undefined && role[flag] && delegates(keys);
  });
  return {
    permissions,
    squadPermissions,
    roleId: role.roleId,
    roleName: role.roleName,
    isOwner: false,
    ...flags,
  };
}

export function invalidatePermissionCache(playerId: string): void {
  cache.delete(playerId);
  inflight.delete(playerId);
}

export async function invalidatePermissionCacheForRole(
  db: DatabaseClient,
  roleId: string,
): Promise<void> {
  const rows = await db.select({ id: players.id }).from(players).where(eq(players.roleId, roleId));
  for (const r of rows) {
    cache.delete(r.id);
    inflight.delete(r.id);
  }
}

export function invalidateAllPermissionCaches(): void {
  cache.clear();
  inflight.clear();
}
