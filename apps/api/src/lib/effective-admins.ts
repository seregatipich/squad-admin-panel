import type { BridgeClient } from '@squad/bridge-client';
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
  type AdminsCfgAdminLine,
  type AdminsCfgGroupLine,
  buildManagedSegmentBody,
  CLAN_PRIORITY_GROUP_NAME,
  CLAN_PRIORITY_PERMISSION,
  isAdminsCfgSafeRoleName,
  parseAdminsCfgOutsideSegment,
} from '@squad/shared-config/admins-config';
import { eq, inArray, isNotNull, or } from 'drizzle-orm';
import { isFileNotFoundError } from './bridge-file-errors.js';
import { configPath } from './server-configs/common.js';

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

/**
 * What reading the server's `Admins.cfg` came to: `read`, `missing` (the file does not exist yet)
 * or `unreadable` (the bridge failed, so nothing is known about the lines outside the segment).
 */
export type AdminsFileState = 'read' | 'missing' | 'unreadable';

/** A `Group=` line outside the managed segment of `Admins.cfg`. */
export type UnmanagedAdminGroup = AdminsCfgGroupLine;

/** An `Admin=` line outside the managed segment of `Admins.cfg`, resolved to a panel player if known. */
export interface UnmanagedAdmin {
  /** The id as the line has it: SteamID64, or an EOS id in lower case. */
  id: string;
  idKind: AdminsCfgAdminLine['idKind'];
  steamId64: string | null;
  eosId: string | null;
  /** `null` when the panel has no player row for the id. */
  playerId: string | null;
  name: string | null;
  group: string;
  /** From the group's `Group=` line outside the segment, else the panel role of that name; empty when neither exists. */
  permissions: string[];
  comment: string | null;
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
  /** `none` for an external server: its `Admins.cfg` is out of the panel's reach. */
  fileObservation: 'container' | 'none';
  /** `null` when {@link fileObservation} is `none`. */
  fileState: AdminsFileState | null;
  /** At most {@link UNMANAGED_ENTRIES_LIMIT} `Group=` lines outside the segment, in file order. */
  unmanagedGroups: UnmanagedAdminGroup[];
  /** At most {@link UNMANAGED_ENTRIES_LIMIT} `Admin=` lines outside the segment, in file order. */
  unmanagedAdmins: UnmanagedAdmin[];
  /** Every `Group=` line outside the segment, including those cut from {@link unmanagedGroups}. */
  unmanagedGroupsTotal: number;
  /** Every `Admin=` line outside the segment, including those cut from {@link unmanagedAdmins}. */
  unmanagedAdminsTotal: number;
  /** Whether either list was cut at {@link UNMANAGED_ENTRIES_LIMIT}. */
  unmanagedTruncated: boolean;
}

/** Most unmanaged groups, and most unmanaged admins, one response lists; the rest are only counted. */
export const UNMANAGED_ENTRIES_LIMIT = 500;

/**
 * How long a request waits for the bridge to read `Admins.cfg` before the file counts as
 * `unreadable`. The bridge caps a read at its own size limit and its call timeout is 15 s; a
 * page that polls this view must not wait that long on a stuck host.
 */
export const ADMINS_FILE_READ_TIMEOUT_MS = 3_000;

/**
 * Reads the `Admins.cfg` of a panel-hosted server and keeps the entries outside the managed
 * segment. A read slower than {@link ADMINS_FILE_READ_TIMEOUT_MS} or one the bridge refuses (the
 * file is over its size cap) is `unreadable`; the bridge call itself is left to finish on its own.
 */
async function readUnmanagedEntries(
  bridge: Pick<BridgeClient, 'fileRead'>,
  serverId: string,
): Promise<{ state: AdminsFileState; groups: AdminsCfgGroupLine[]; admins: AdminsCfgAdminLine[] }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('Admins.cfg read timed out')),
        ADMINS_FILE_READ_TIMEOUT_MS,
      );
    });
    const { content } = await Promise.race([
      bridge.fileRead({ path: configPath(serverId, 'Admins.cfg') }),
      timeout,
    ]);
    return { state: 'read', ...parseAdminsCfgOutsideSegment(content ?? '') };
  } catch (err) {
    return {
      state: isFileNotFoundError(err) ? 'missing' : 'unreadable',
      groups: [],
      admins: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Computes the admins one server is meant to enforce from the panel's own data, with no table of
 * its own and without reading a game file: the same roles, admins and clan-priority members that
 * config-sync writes and the remote list serves (`snapshotRolesAndAdmins`,
 * `buildManagedSegmentBody`), plus the fetch times of the admin-list tokens bound to the server.
 *
 * For a panel-hosted server it also reads `Admins.cfg` through the bridge (read-only: only
 * `fileRead` is used) and reports every `Group=` / `Admin=` entry outside the managed segment, which
 * a hand edit or another tool put there, as unmanaged, with the panel player the id belongs to when
 * there is one. An external server's file is not reachable, so it reports none. The file is read
 * on every request (no cache) and a read slower than {@link ADMINS_FILE_READ_TIMEOUT_MS} makes the
 * file `unreadable`. At most {@link UNMANAGED_ENTRIES_LIMIT} groups and as many admins are listed,
 * in file order, with the full counts beside them, so the response and the player lookup stay
 * bounded whatever the file holds.
 *
 * What it cannot show: the admins of a remote list the panel does not serve, and the entries of an
 * external server's file. Counts come from the generator, so `adminsCount` is exactly the number of
 * `Admin=` lines served; Squad's own `Loaded N Unique Admins` line may count fewer if one id appears
 * in two groups or in the file as well.
 *
 * @param db - The database client.
 * @param serverId - The server; it must exist.
 * @param now - Reference time for the pull window.
 * @param bridge - Bridge client; only `fileRead` is used.
 * @returns The delivery path, the pull state, every group and admin with its listing state, and
 *   the unmanaged entries of the file.
 */
export async function loadEffectiveAdmins(
  db: DatabaseClient,
  serverId: string,
  now: Date,
  bridge: Pick<BridgeClient, 'fileRead'>,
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

  const hosted = server.runtime === 'container';
  const outside = hosted ? await readUnmanagedEntries(bridge, serverId) : null;
  const listedOutsideAdmins = outside?.admins.slice(0, UNMANAGED_ENTRIES_LIMIT) ?? [];
  const unmanagedAdmins = await resolveUnmanagedAdmins(
    db,
    { groups: outside?.groups ?? [], admins: listedOutsideAdmins },
    permissionsByRole,
  );
  const unmanagedGroupsTotal = outside?.groups.length ?? 0;
  const unmanagedAdminsTotal = outside?.admins.length ?? 0;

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
    fileObservation: hosted ? 'container' : 'none',
    fileState: outside?.state ?? null,
    unmanagedGroups: outside?.groups.slice(0, UNMANAGED_ENTRIES_LIMIT) ?? [],
    unmanagedAdmins,
    unmanagedGroupsTotal,
    unmanagedAdminsTotal,
    unmanagedTruncated:
      unmanagedGroupsTotal > UNMANAGED_ENTRIES_LIMIT ||
      unmanagedAdminsTotal > UNMANAGED_ENTRIES_LIMIT,
  };
}

/**
 * Matches the `Admin=` lines outside the segment to panel players and to the permissions of their
 * group. The caller bounds `outside.admins` ({@link UNMANAGED_ENTRIES_LIMIT}), which keeps the id
 * lists far below the bind-parameter limit of one statement.
 */
async function resolveUnmanagedAdmins(
  db: DatabaseClient,
  outside: { groups: AdminsCfgGroupLine[]; admins: AdminsCfgAdminLine[] },
  panelPermissionsByRole: ReadonlyMap<string, string[]>,
): Promise<UnmanagedAdmin[]> {
  if (outside.admins.length === 0) return [];
  const steamIds = outside.admins
    .filter((admin) => admin.idKind === 'steam')
    .map((admin) => BigInt(admin.id));
  const eosIds = outside.admins.filter((admin) => admin.idKind === 'eos').map((admin) => admin.id);
  const rows = await db
    .select({
      id: players.id,
      name: players.canonicalName,
      steamId64: players.steamId64,
      eosId: players.eosId,
    })
    .from(players)
    .where(
      or(
        steamIds.length > 0 ? inArray(players.steamId64, steamIds) : undefined,
        eosIds.length > 0 ? inArray(players.eosId, eosIds) : undefined,
      ),
    );
  const playerById = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (row.steamId64 !== null) playerById.set(String(row.steamId64), row);
    if (row.eosId !== null) playerById.set(row.eosId, row);
  }
  const outsidePermissions = new Map(
    outside.groups.map((group) => [group.name, group.permissions]),
  );

  return outside.admins.map((admin) => {
    const player = playerById.get(admin.id);
    return {
      id: admin.id,
      idKind: admin.idKind,
      steamId64:
        player?.steamId64 != null
          ? String(player.steamId64)
          : admin.idKind === 'steam'
            ? admin.id
            : null,
      eosId: player?.eosId ?? (admin.idKind === 'eos' ? admin.id : null),
      playerId: player?.id ?? null,
      name: player?.name ?? null,
      group: admin.group,
      permissions:
        outsidePermissions.get(admin.group) ?? panelPermissionsByRole.get(admin.group) ?? [],
      comment: admin.comment,
    };
  });
}
