import { loadBanListFetchStaleness } from '@squad/db';
import { servers } from '@squad/db/schema';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { adoptUnmanagedBan } from '../lib/adopt-ban.js';
import { EFFECTIVE_BANS_OBSERVATION_DAYS, loadEffectiveBans } from '../lib/effective-bans.js';
import { requestUser } from '../lib/request-user.js';

const serverParams = z.object({ id: z.uuid() });
const adoptReason = z.string().trim().min(1).max(300);
/**
 * Exactly one of the two handles of an `unmanaged` entry of the effective-bans view: the
 * `observation_event_id` of a ban the game logged, or the `file_line` of a `Bans.cfg` line only the
 * file shows.
 */
const adoptBody = z.union([
  z.strictObject({ observation_event_id: z.uuid(), reason: adoptReason }),
  z.strictObject({
    file_line: z.strictObject({
      id: z.string().regex(/^(?:\d{17}|[0-9a-f]{32})$/),
      expiry_unix: z.number().int().nonnegative(),
    }),
    reason: adoptReason,
  }),
]);

/**
 * Bans one server enforces, for issue #196 phases 3 and 4: a read-only view of the panel's own
 * ledger bans plus the bans the game's log shows that the panel did not write (see
 * `loadEffectiveBans` for the sources and what the view cannot know), and the one write on it,
 * adopting an unmanaged ban into the ledger. The view also carries `stale_fetch`, the warning that
 * the server's game missed the list fetch of its latest match start (issue #196, S6) while bans
 * live only in the list: they may not be enforced in the current match. `stale_fetch.assessable`
 * is `false` (with `unassessable_reason`) when the panel cannot tell whether a fetch is due, so
 * `stale: false` is then no evidence of a healthy server. For a panel-hosted server
 * each `Bans.cfg` ban also carries `line_in_file`, `gone_at` and `expired_in_file`, taken from the
 * file observation `config-sync` stores as `bans_cfg.changed` events; they are `null` (unknown)
 * for an external server, before the first observation and for a ban held by the remote list. A
 * `Bans.cfg` line of a panel-hosted server that no ledger row explains is an `unmanaged` entry with
 * `file_line` set (`gone_at` once the line is removed). The response lists at most
 * `UNMANAGED_FILE_BANS_LIMIT` of them, newest first read first; `unmanaged_file_total` is how many
 * there are and `unmanaged_file_truncated` says some are not listed.
 */
const serverEffectiveBansRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  fast.get(
    '/api/v1/servers/:id/bans/effective',
    {
      schema: { params: serverParams },
      config: { permissions: ['player:view'], audit: false },
    },
    async (req, reply) => {
      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, req.params.id), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) return reply.code(404).send({ error: 'server_not_found' });

      const now = new Date();
      const [
        {
          entries,
          logObservation,
          fileObservation,
          fileObservedSince,
          unmanagedFileTotal,
          unmanagedFileTruncated,
        },
        staleness,
      ] = await Promise.all([
        loadEffectiveBans(app.db, server.id, now),
        loadBanListFetchStaleness(app.db, server.id, now),
      ]);
      return {
        server_id: server.id,
        generated_at: now.toISOString(),
        observation_days: EFFECTIVE_BANS_OBSERVATION_DAYS,
        log_observation: logObservation,
        file_observation: fileObservation,
        file_observed_since: fileObservedSince?.toISOString() ?? null,
        unmanaged_file_total: unmanagedFileTotal,
        unmanaged_file_truncated: unmanagedFileTruncated,
        stale_fetch: staleness && {
          stale: staleness.stale,
          overdue: staleness.overdue,
          assessable: staleness.assessable,
          unassessable_reason: staleness.unassessableReason,
          last_fetched_at: staleness.lastFetchedAt.toISOString(),
          age_seconds: Math.floor(staleness.ageMs / 1000),
          latest_match_started_at: staleness.latestMatchStartedAt?.toISOString() ?? null,
          list_only_bans: staleness.listOnlyBans,
        },
        bans: entries.map((entry) => ({
          state: entry.state,
          provenance: entry.provenance,
          enforced_via: entry.enforcedVia,
          moderation_action_id: entry.moderationActionId,
          observation_event_id: entry.observationEventId,
          file_line: entry.fileLine && {
            id: entry.fileLine.id,
            expiry_unix: entry.fileLine.expiryUnix,
          },
          observed_admin_label: entry.observedAdminLabel,
          player_id: entry.playerId,
          name: entry.name,
          steam_id64: entry.steamId64,
          eos_id: entry.eosId,
          reason: entry.reason,
          issued_at: entry.issuedAt.toISOString(),
          expires_at: entry.expiresAt?.toISOString() ?? null,
          observed_at: entry.observedAt?.toISOString() ?? null,
          last_join_refused_at: entry.lastJoinRefusedAt?.toISOString() ?? null,
          line_in_file: entry.lineInFile,
          gone_at: entry.goneAt?.toISOString() ?? null,
          expired_in_file: entry.expiredInFile,
        })),
      };
    },
  );

  /**
   * Adopts an unmanaged ban, a logged one (`observation_event_id`) or a `Bans.cfg` line
   * (`file_line`), into the ledger (`adoptUnmanagedBan`): no RCON command, no game file, one
   * `moderation_actions` row. Permanent-ban permission is required because the row may be
   * permanent and, once in the ledger, is published in the remote ban list.
   */
  fast.post(
    '/api/v1/servers/:id/bans/adopt',
    {
      schema: { params: serverParams, body: adoptBody },
      config: {
        permissions: ['mod:ban_perm'],
        squadPermissions: ['ban'],
        audit: { action: 'moderation.adopt_ban', resource: 'player' },
      },
    },
    async (req, reply) => {
      const [server] = await app.db
        .select({ id: servers.id })
        .from(servers)
        .where(and(eq(servers.id, req.params.id), isNull(servers.deletedAt)))
        .limit(1);
      if (!server) return reply.code(404).send({ error: 'server_not_found' });

      const { body } = req;
      const result = await adoptUnmanagedBan(app.db, {
        serverId: server.id,
        target:
          'observation_event_id' in body
            ? { kind: 'observation', observationEventId: body.observation_event_id }
            : { kind: 'file_line', id: body.file_line.id, expiryUnix: body.file_line.expiry_unix },
        actorPlayerId: requestUser(req).playerId,
        reason: req.body.reason,
        now: new Date(),
      });
      if (!result.ok) {
        return reply
          .code(result.error === 'unmanaged_ban_not_found' ? 404 : 409)
          .send({ error: result.error });
      }

      req.auditSnapshots = {
        targetId: result.playerId,
        after: {
          moderation_action_id: result.moderationActionId,
          ...('observation_event_id' in body
            ? { observation_event_id: body.observation_event_id }
            : { file_line: body.file_line }),
          server_id: server.id,
          reason: req.body.reason,
        },
      };
      return reply.code(201).send({
        moderation_action_id: result.moderationActionId,
        player_id: result.playerId,
      });
    },
  );
};

export default serverEffectiveBansRoutes;
