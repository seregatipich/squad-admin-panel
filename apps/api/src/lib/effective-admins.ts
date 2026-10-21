import {
  type DatabaseClient,
  loadRemoteListPullState,
  players,
  type RemoteListPullState,
  roles,
  servers,
  snapshotRolesAndAdmins,
} from '@squad/db';
import {
  buildManagedSegmentBody,
  CLAN_PRIORITY_GROUP_NAME,
  CLAN_PRIORITY_PERMISSION,
  isAdminsCfgSafeRoleName,
} from '@squad/shared-config/admins-config';
import { eq, inArray, isNotNull, or } from 'drizzle-orm';

/**
 * How the admin entries reach one server's game:
 *
 * - `remote_list`: the server's `admins_via_remote_list` switch is on and it was seen pulling the
 *   panel's admin list, so config-sync leaves `Admins.cfg` alone and the game takes the entries
 *   from the URL.
 * - `file`: a container server where config-sync writes the managed segment into `Admins.cfg`
 *   (the default). The server may also pull the list; both carry the same entries.
 * - `none`: an external server that does not pull the list. The panel cannot reach its files, so
 *   nothing delivers these entries.
 */
export type AdminDelivery = 'remote_list' | 'file' | 'none';

/** Why the panel's list leaves a role or an admin out; `null` when it is listed. */
export type AdminSkipReason =
  | 'no_permissions'
  | 'unsafe_role_name'
  | 'role_not_listed'
  | 'no_eos_id';

export interface EffectiveAdminGroup {
  name: string;
  permissions: string[];
  inList: boolean;
  skipReason: Extract<AdminSkipReason, 'no_permissions' | 'unsafe_role_name'> | null;
}

export interface EffectiveAdmin {
  /** `null` for a player who holds a role but has no EOS id (the list is EOS-keyed). */
  eosId: string | null;
  steamId64: string | null;
  playerId: string | null;
  name: string | null;
  /** The group the entry is written under. */
  role: string;
  permissions: string[];
  comment: string | null;
  /** `role` for a panel role assignment, `clan_priority` for a clan member with queue priority. */
  source: 'role' | 'clan_priority';
  inList: boolean;
  skipReason: AdminSkipReason | null;
}

export interface EffectiveAdmins {
  runtime: 'container' | 'external';
  delivery: AdminDelivery;
  adminsViaRemoteList: boolean;
  pull: RemoteListPullState;
  /** `Group=` lines of the published list. */
  groupsCount: number;
  /** `Admin=` lines of the published list: what `Loaded N Unique Admins` is compared with. */
  adminsCount: number;
  groups: EffectiveAdminGroup[];
  admins: EffectiveAdmin[];
}

/**
 * Computes the admins one server is meant to enforce from the panel's own data, with no table of
 * its own and without reading a game file: the same roles, admins and clan-priority members that
 * config-sync writes and the remote list serves (`snapshotRolesAndAdmins`,
 * `buildManagedSegmentBody`), plus the fetch times of the admin-list tokens bound to the server.
 *
 * What it cannot show: entries a hand edit or another tool put into `Admins.cfg` outside the
 * panel's block, and the admins of a remote list the panel does not serve. Counts come from the
 * generator, so `adminsCount` is exactly the number of `Admin=` lines served; Squad's own
 * `Loaded N Unique Admins` line may count fewer if one id appears in two groups.
 *
 * @param db - The database client.
 * @param serverId - The server; it must exist.
 * @param now - Reference time for the pull window.
 * @returns The delivery path, the pull state and every group and admin with its listing state.
 */
export async function loadEffectiveAdmins(
  db: DatabaseClient,
  serverId: string,
  now: Date,
): Promise<EffectiveAdmins> {
  const [snapshot, [server], pull] = await Promise.all([
    snapshotRolesAndAdmins(db),
    db
      .select({ runtime: servers.runtime, enabled: servers.adminsViaRemoteList })
      .from(servers)
      .where(eq(servers.id, serverId)),
    loadRemoteListPullState(db, serverId, 'admins', now),
  ]);
  if (!server) throw new Error(`loadEffectiveAdmins: server ${serverId} not found`);

  const clanEosIds = snapshot.clanPriority.map((entry) => entry.eosId);
  const holderRows = await db
    .select({
      playerId: players.id,
      steamId64: players.steamId64,
      eosId: players.eosId,
      name: players.canonicalName,
      comment: players.roleComment,
      roleName: roles.name,
    })
    .from(players)
    .leftJoin(roles, eq(roles.id, players.roleId))
    .where(
      clanEosIds.length > 0
        ? or(isNotNull(players.roleId), inArray(players.eosId, clanEosIds))
        : isNotNull(players.roleId),
    );
  const holderByEos = new Map(
    holderRows.flatMap((holder) => (holder.eosId ? [[holder.eosId, holder] as const] : [])),
  );
  const toIdentity = (holder: (typeof holderRows)[number] | undefined) => ({
    playerId: holder?.playerId ?? null,
    steamId64: holder?.steamId64 == null ? null : String(holder.steamId64),
    name: holder?.name ?? null,
  });

  const generated = buildManagedSegmentBody(snapshot);
  const permissionsByRole = new Map(
    snapshot.roles.map((role) => [role.name, [...role.squadPermissions].sort()]),
  );
  const groups: EffectiveAdminGroup[] = snapshot.roles.map((role) => {
    const skipReason =
      role.squadPermissions.length === 0
        ? 'no_permissions'
        : isAdminsCfgSafeRoleName(role.name)
          ? null
          : 'unsafe_role_name';
    return {
      name: role.name,
      permissions: permissionsByRole.get(role.name) ?? [],
      inList: skipReason === null,
      skipReason,
    };
  });
  const listedRoles = new Set(groups.filter((group) => group.inList).map((group) => group.name));

  const admins: EffectiveAdmin[] = snapshot.admins.map((admin) => ({
    eosId: admin.eosId,
    ...toIdentity(holderByEos.get(admin.eosId)),
    role: admin.roleName,
    permissions: permissionsByRole.get(admin.roleName) ?? [],
    comment: admin.comment ?? null,
    source: 'role',
    inList: listedRoles.has(admin.roleName),
    skipReason: listedRoles.has(admin.roleName) ? null : 'role_not_listed',
  }));
  for (const entry of snapshot.clanPriority) {
    admins.push({
      eosId: entry.eosId,
      ...toIdentity(holderByEos.get(entry.eosId)),
      role: CLAN_PRIORITY_GROUP_NAME,
      permissions: listedRoles.has(CLAN_PRIORITY_GROUP_NAME)
        ? (permissionsByRole.get(CLAN_PRIORITY_GROUP_NAME) ?? [])
        : [CLAN_PRIORITY_PERMISSION],
      comment: `clan:${entry.clanName}`,
      source: 'clan_priority',
      inList: true,
      skipReason: null,
    });
  }
  for (const holder of holderRows) {
    if (holder.eosId !== null || holder.roleName === null) continue;
    admins.push({
      eosId: null,
      ...toIdentity(holder),
      role: holder.roleName,
      permissions: permissionsByRole.get(holder.roleName) ?? [],
      comment: holder.comment,
      source: 'role',
      inList: false,
      skipReason: 'no_eos_id',
    });
  }

  const delivery: AdminDelivery =
    server.enabled && pull.pulling
      ? 'remote_list'
      : server.runtime === 'container'
        ? 'file'
        : 'none';
  return {
    runtime: server.runtime === 'container' ? 'container' : 'external',
    delivery,
    adminsViaRemoteList: server.enabled,
    pull,
    groupsCount: generated.groupsCount,
    adminsCount: generated.adminsCount,
    groups,
    admins,
  };
}
