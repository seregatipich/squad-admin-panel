import {
  clanMembers,
  clans,
  geoipSettings,
  playerIpHistory,
  playerNameHistory,
  players,
  roles,
} from '@squad/db/schema';
import { isAdminsCfgSingleLineText, normalizePlayerName } from '@squad/shared-config';
import { and, asc, count, desc, eq, isNull, type SQL, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { publishAdminsCfgSyncForAllServers } from '../lib/admins-cfg-sync.js';
import { publishDiscordRoleSync } from '../lib/discord-role-sync.js';
import { playerSearchMatch } from '../lib/player-search.js';
import { invalidatePermissionCache } from '../lib/rbac.js';
import { auditRequestInTransaction } from '../lib/request-audit.js';
import { requestUser } from '../lib/request-user.js';
import { checkRoleAssignment } from '../lib/role-hierarchy.js';
import { revokeAllForPlayer } from '../lib/sessions.js';
import { containsPattern } from '../lib/sql-like.js';

const playerIdParams = z.object({ playerId: z.guid() });
const roleAssignBody = z.object({
  role_id: z.guid().nullable(),
  expires_at: z.iso.datetime({ offset: true }).nullable().optional(),
  // Written into Admins.cfg after `//`, so it must stay on one line.
  comment: z
    .string()
    .trim()
    .max(512)
    .refine(isAdminsCfgSingleLineText, { message: 'comment_not_single_line' })
    .nullable()
    .optional(),
});
const PLAYER_SORTS = ['nickname', 'last_seen', 'created', 'total_time'] as const;
const PLAYER_LIST_LIMIT_DEFAULT = 200;
const PLAYER_LIST_LIMIT_MAX = 500;
const listQuery = z.object({
  q: z.string().min(1).max(64).optional(),
  sort: z.enum(PLAYER_SORTS).default('last_seen'),
  dir: z.enum(['asc', 'desc']).default('desc'),
  filter: z.enum(['new']).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(PLAYER_LIST_LIMIT_MAX)
    .default(PLAYER_LIST_LIMIT_DEFAULT),
  offset: z.coerce.number().int().min(0).default(0),
});
const searchQuery = z.object({ q: z.string().trim().min(3).max(64) });

type PlayerSearchRow = {
  id: string;
  steam_id64: string | null;
  canonical_name: string;
  eos_id: string | null;
  last_seen_at: string | null;
  clan_id: string | null;
  clan_name: string | null;
};

interface CountryRow {
  countryCode: string | null;
  countryName: string | null;
  lastSeenAt: Date;
}

function dedupeCountries(rows: CountryRow[]): Array<{
  country_code: string;
  country_name: string | null;
  last_seen_at: Date;
}> {
  const seen = new Map<
    string,
    { country_code: string; country_name: string | null; last_seen_at: Date }
  >();
  for (const row of rows) {
    if (!row.countryCode) continue;
    if (seen.has(row.countryCode)) continue;
    seen.set(row.countryCode, {
      country_code: row.countryCode,
      country_name: row.countryName,
      last_seen_at: row.lastSeenAt,
    });
  }
  return [...seen.values()];
}

/** Maps a `?sort=` key from {@link PLAYER_SORTS} to the column it orders by. */
function playerSortColumn(sort: (typeof PLAYER_SORTS)[number]) {
  if (sort === 'nickname') return players.canonicalNameNormalized;
  if (sort === 'created') return players.firstSeenAt;
  if (sort === 'total_time') return players.totalTimePlayedSeconds;
  return players.lastSeenAt;
}

/**
 * For every IP in the player's history: how many other players were seen on it, and the one of
 * them seen there most recently (the profile's "N more account(s)" badge links to that player).
 * One grouped query over `player_ip_history_ip_idx`.
 *
 * @param playerId The player whose IPs are looked up; their own rows are excluded.
 * @returns Map keyed by the IP text as the route serialises it (`String(inet)`).
 */
async function loadOtherAccountsByIp(
  app: Parameters<FastifyPluginAsync>[0],
  playerId: string,
): Promise<Map<string, { count: number; latestPlayerId: string }>> {
  const rows = await app.db.execute<{ ip: string; count: number; latest_player_id: string }>(sql`
    SELECT host(other.ip) AS ip,
           COUNT(DISTINCT other.player_id)::int AS count,
           (ARRAY_AGG(other.player_id ORDER BY other.last_seen_at DESC))[1]::text AS latest_player_id
    FROM ${playerIpHistory} other
    WHERE other.ip IN (SELECT own.ip FROM ${playerIpHistory} own WHERE own.player_id = ${playerId}::uuid)
      AND other.player_id <> ${playerId}::uuid
    GROUP BY other.ip
  `);
  return new Map(
    rows.map((row) => [row.ip, { count: Number(row.count), latestPlayerId: row.latest_player_id }]),
  );
}

const playerRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  /**
   * Lists players, filtered by `q` (name, historical name, exact SteamID64 or
   * EOS id) and `filter=new`, ordered by `sort`/`dir` and paged with
   * `limit` (1–500, default 200) and `offset`. `total` is the number of
   * players matching the filters across all pages, not the page size.
   */
  fast.get(
    '/api/v1/players',
    {
      schema: { querystring: listQuery },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req) => {
      const q = req.query.q?.trim();
      const clauses: SQL[] = [];
      if (q) {
        const namePattern = containsPattern(normalizePlayerName(q));
        clauses.push(playerSearchMatch(players.id, q, namePattern, q.toLowerCase()));
      }
      if (req.query.filter === 'new') {
        clauses.push(sql`first_seen_at >= now() - interval '7 days'`);
      }
      const whereClause = clauses.length > 0 ? and(...clauses) : undefined;
      const sortedColumn = playerSortColumn(req.query.sort);
      const [rows, [counted]] = await Promise.all([
        app.db
          .select()
          .from(players)
          .where(whereClause)
          .orderBy(
            req.query.dir === 'asc' ? asc(sortedColumn) : desc(sortedColumn),
            asc(players.id),
          )
          .limit(req.query.limit)
          .offset(req.query.offset),
        app.db.select({ total: count() }).from(players).where(whereClause),
      ]);
      return {
        items: rows.map((r) => ({
          id: r.id,
          steam_id64: r.steamId64 ? r.steamId64.toString() : null,
          canonical_name: r.canonicalName,
          eos_id: r.eosId,
          first_seen_at: r.firstSeenAt,
          last_seen_at: r.lastSeenAt,
          total_time_played_seconds: Number(r.totalTimePlayedSeconds),
        })),
        total: counted?.total ?? 0,
      };
    },
  );

  fast.get(
    '/api/v1/players/search',
    {
      schema: { querystring: searchQuery },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req) => {
      const q = req.query.q.trim();
      const exactMatch = q.toLowerCase();
      const namePattern = containsPattern(normalizePlayerName(q));
      const rows = await app.db.execute<PlayerSearchRow>(sql`
        SELECT p.id, p.steam_id64::text AS steam_id64, p.canonical_name, p.eos_id,
               p.last_seen_at::text AS last_seen_at,
               cm.clan_id, c.name AS clan_name
        FROM players p
        LEFT JOIN clan_members cm ON cm.player_id = p.id
        LEFT JOIN clans c ON c.id = cm.clan_id AND c.deleted_at IS NULL
        WHERE ${playerSearchMatch(sql`p.id`, q, namePattern, exactMatch)}
        ORDER BY p.last_seen_at DESC
        LIMIT 25
      `);
      return {
        items: rows.map((row) => ({
          id: row.id,
          steam_id64: row.steam_id64,
          canonical_name: row.canonical_name,
          eos_id: row.eos_id,
          last_seen_at: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
          clan_id: row.clan_id,
          clan_name: row.clan_name,
        })),
        total: rows.length,
      };
    },
  );

  fast.get(
    '/api/v1/players/:playerId',
    {
      config: { permissions: ['player:view'], audit: false },
      schema: { params: playerIdParams },
    },
    async (req, reply) => {
      const id = req.params.playerId;
      const row = await app.db.query.players.findFirst({
        where: eq(players.id, id),
      });
      if (!row) return reply.code(404).send({ error: 'not_found' });
      const names = await app.db
        .select()
        .from(playerNameHistory)
        .where(eq(playerNameHistory.playerId, id))
        .orderBy(desc(playerNameHistory.lastSeenAt));

      // IP history requires the dedicated player:view_ips
      // permission (gated by the role's can_view_ips flag), not just
      // panel_access — panel_access alone no longer implies IP visibility.
      const ipsVisible = requestUser(req).permissions.permissions.has('player:view_ips');

      const ipRows = await app.db
        .select()
        .from(playerIpHistory)
        .where(eq(playerIpHistory.playerId, id))
        .orderBy(desc(playerIpHistory.lastSeenAt));

      const sharedByIp = ipsVisible
        ? await loadOtherAccountsByIp(app, id)
        : new Map<string, { count: number; latestPlayerId: string }>();

      const [geoSettings] = await app.db
        .select({ enabled: geoipSettings.enabled })
        .from(geoipSettings)
        .limit(1);
      const geoConfigured = geoSettings?.enabled ?? false;

      const locations = dedupeCountries(ipRows);

      const [clanMembership] = await app.db
        .select({
          clanId: clans.id,
          clanName: clans.name,
          clanTags: clans.tags,
          memberRole: clanMembers.memberRole,
        })
        .from(clanMembers)
        .innerJoin(clans, and(eq(clans.id, clanMembers.clanId), isNull(clans.deletedAt)))
        .where(eq(clanMembers.playerId, id))
        .limit(1);

      return {
        player: {
          id: row.id,
          steam_id64: row.steamId64 ? row.steamId64.toString() : null,
          canonical_name: row.canonicalName,
          eos_id: row.eosId,
          first_seen_at: row.firstSeenAt,
          last_seen_at: row.lastSeenAt,
          total_time_played_seconds: Number(row.totalTimePlayedSeconds),
          // Stored Steam Web API snapshot. It is filled by the
          // manual refresh route or the periodic steam-refresh worker.
          avatar_url: row.avatarUrl,
          persona_name: row.personaName,
          profile_visibility: row.profileVisibility,
          steam_account_created_at: row.steamAccountCreatedAt,
          vac_banned: row.vacBanned,
          vac_ban_count: row.vacBanCount,
          game_ban_count: row.gameBanCount,
          days_since_last_ban: row.daysSinceLastBan,
          owns_squad: row.ownsSquad,
          steam_playtime_minutes: row.steamPlaytimeMinutes,
          steam_checked_at: row.steamCheckedAt,
        },
        clan: clanMembership
          ? {
              id: clanMembership.clanId,
              name: clanMembership.clanName,
              tags: clanMembership.clanTags,
              member_role: clanMembership.memberRole,
            }
          : null,
        names: names.map((n) => ({
          name: n.name,
          name_normalized: n.nameNormalized,
          first_seen_at: n.firstSeenAt,
          last_seen_at: n.lastSeenAt,
          observation_count: n.observationCount,
        })),
        ips: ipsVisible
          ? ipRows.map((ip) => ({
              ip: String(ip.ip),
              country_code: ip.countryCode,
              country_name: ip.countryName,
              region: ip.region,
              city: ip.city,
              timezone_offset: ip.timezoneOffset,
              latitude: ip.latitude,
              longitude: ip.longitude,
              first_seen_at: ip.firstSeenAt,
              last_seen_at: ip.lastSeenAt,
              observation_count: ip.observationCount,
              other_accounts: sharedByIp.get(String(ip.ip))?.count ?? 0,
              other_player_id: sharedByIp.get(String(ip.ip))?.latestPlayerId ?? null,
            }))
          : [],
        locations,
        ips_visible: ipsVisible,
        geo_configured: geoConfigured,
      };
    },
  );

  fast.get(
    '/api/v1/players/:playerId/role',
    {
      config: { permissions: ['user:view'], audit: false },
      schema: { params: playerIdParams },
    },
    async (req) => {
      const id = req.params.playerId;
      type RoleRow = {
        role_id: string | null;
        role_name: string | null;
        role_color: string | null;
        role_is_system: boolean | null;
        role_expires_at: string | null;
        role_comment: string | null;
        assigned_at: string | null;
        assigned_by_name: string | null;
      };
      // The latest successful «assign role» audit row tells when and by whom the current role was
      // given; a role given another way (whitelist, purchase, worker) has none and reads `null`.
      const rows = await app.db.execute<RoleRow>(sql`
        SELECT r.id AS role_id, r.name AS role_name, r.color AS role_color,
               r.is_system_role AS role_is_system,
               p.role_expires_at::text AS role_expires_at,
               p.role_comment AS role_comment,
               grant_row.created_at::text AS assigned_at,
               grant_row.actor_name AS assigned_by_name
        FROM players p
        LEFT JOIN roles r ON r.id = p.role_id
        LEFT JOIN LATERAL (
          SELECT a.created_at, actor.canonical_name AS actor_name
          FROM audit_log a
          LEFT JOIN players actor ON actor.id = a.actor_player_id
          WHERE a.action_type = 'player.role.assign'
            AND a.target_id = ${id}::text
            AND (a.status_code IS NULL OR a.status_code < 400)
          ORDER BY a.id DESC
          LIMIT 1
        ) grant_row ON true
        WHERE p.id = ${id}
      `);
      const r = rows[0];
      if (!r?.role_id) return { role: null };
      return {
        role: {
          id: r.role_id,
          name: r.role_name,
          color: r.role_color,
          is_system_role: r.role_is_system,
          role_expires_at: r.role_expires_at ? new Date(r.role_expires_at).toISOString() : null,
          role_comment: r.role_comment,
          assigned_at: r.assigned_at ? new Date(r.assigned_at).toISOString() : null,
          assigned_by_name: r.assigned_by_name,
        },
      };
    },
  );

  fast.put(
    '/api/v1/players/:playerId/role',
    {
      schema: { params: playerIdParams, body: roleAssignBody },
      config: {
        permissions: ['user:manage_roles'],
        audit: { action: 'player.role.assign', resource: 'player' },
      },
    },
    async (req, reply) => {
      const playerId = req.params.playerId;
      const newRoleId = req.body.role_id;
      const roleExpiresAt = req.body.expires_at ? new Date(req.body.expires_at) : null;
      const comment = req.body.comment?.trim() ?? null;
      const roleComment = comment === '' ? null : comment;

      if (roleExpiresAt && roleExpiresAt <= new Date()) {
        return reply.code(400).send({ error: 'role_expiry_must_be_future' });
      }

      let newRolePanelAccess = false;
      if (newRoleId !== null) {
        const exists = await app.db
          .select({
            id: roles.id,
            isSystemRole: roles.isSystemRole,
            name: roles.name,
            panelAccess: roles.panelAccess,
          })
          .from(roles)
          .where(eq(roles.id, newRoleId))
          .limit(1);
        const [target] = exists;
        if (!target) return reply.code(404).send({ error: 'role_not_found' });
        if (target.isSystemRole && target.name === 'Owner') {
          return reply.code(403).send({ error: 'owner_assignment_forbidden' });
        }
        newRolePanelAccess = target.panelAccess;
      }

      const ownerRow = await app.db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
        .limit(1);
      const ownerId = ownerRow[0]?.id ?? null;

      const current = await app.db
        .select({ roleId: players.roleId })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (!current[0]) return reply.code(404).send({ error: 'player_not_found' });
      const hierarchyRefusal = await checkRoleAssignment(app.db, req.user, {
        playerIds: [playerId],
        newRoleId,
      });
      if (hierarchyRefusal) return reply.code(403).send(hierarchyRefusal);
      const wasOwner = current[0].roleId === ownerId && ownerId !== null;
      const willBeOwner = newRoleId === ownerId && ownerId !== null;

      if (wasOwner && !willBeOwner) {
        const ownerCount = await app.db
          .select({ c: sql<number>`count(*)::int` })
          .from(players)
          .where(eq(players.roleId, ownerId));
        if ((ownerCount[0]?.c ?? 0) <= 1) {
          return reply.code(409).send({ error: 'cannot_remove_last_owner' });
        }
      }

      await app.db.transaction(async (tx) => {
        await tx
          .update(players)
          .set({
            roleId: newRoleId,
            roleExpiresAt: newRoleId === null ? null : roleExpiresAt,
            roleComment: newRoleId === null ? null : roleComment,
          })
          .where(eq(players.id, playerId));
        await publishAdminsCfgSyncForAllServers(tx, {
          reason: newRoleId === null ? 'player.role.unassign' : 'player.role.assign',
          actor_player_id: requestUser(req).playerId,
          enqueued_at: new Date().toISOString(),
          request_id: req.id,
        });
        await auditRequestInTransaction(tx, req, reply);
      });
      invalidatePermissionCache(playerId);
      // After the commit: worker-discord re-derives Discord roles; the hourly reconcile backstops a miss.
      await publishDiscordRoleSync(
        app.redis,
        playerId,
        newRoleId === null ? 'player.role.unassign' : 'player.role.assign',
        app.log,
      );

      if (!newRolePanelAccess) {
        await revokeAllForPlayer(app.db, app.redis, playerId, app.liveBus);
      }
      return { ok: true };
    },
  );

  fast.delete(
    '/api/v1/players/:playerId/role',
    {
      schema: { params: playerIdParams },
      config: {
        permissions: ['user:manage_roles'],
        audit: { action: 'player.role.unassign', resource: 'player' },
      },
    },
    async (req, reply) => {
      const playerId = req.params.playerId;
      const ownerRow = await app.db
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.name, 'Owner'), eq(roles.isSystemRole, true)))
        .limit(1);
      const ownerId = ownerRow[0]?.id ?? null;
      const current = await app.db
        .select({ roleId: players.roleId })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (current.length === 0) return reply.code(404).send({ error: 'player_not_found' });
      const hierarchyRefusal = await checkRoleAssignment(app.db, req.user, {
        playerIds: [playerId],
        newRoleId: null,
      });
      if (hierarchyRefusal) return reply.code(403).send(hierarchyRefusal);
      const wasOwner = current[0]?.roleId === ownerId && ownerId !== null;
      if (wasOwner) {
        const ownerCount = await app.db
          .select({ c: sql<number>`count(*)::int` })
          .from(players)
          .where(eq(players.roleId, ownerId));
        if ((ownerCount[0]?.c ?? 0) <= 1) {
          return reply.code(409).send({ error: 'cannot_remove_last_owner' });
        }
      }
      await app.db.transaction(async (tx) => {
        await tx
          .update(players)
          .set({ roleId: null, roleExpiresAt: null, roleComment: null })
          .where(eq(players.id, playerId));
        await publishAdminsCfgSyncForAllServers(tx, {
          reason: 'player.role.unassign',
          actor_player_id: requestUser(req).playerId,
          enqueued_at: new Date().toISOString(),
          request_id: req.id,
        });
      });
      invalidatePermissionCache(playerId);
      await publishDiscordRoleSync(app.redis, playerId, 'player.role.unassign', app.log);
      await revokeAllForPlayer(app.db, app.redis, playerId, app.liveBus);
      return { ok: true };
    },
  );
};

export default playerRoutes;
