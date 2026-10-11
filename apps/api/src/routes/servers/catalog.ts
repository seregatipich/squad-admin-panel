import { matches, serverCredentials, serverSettings, servers } from '@squad/db/schema';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type Redis from 'ioredis';
import { z } from 'zod';
import { eventVisibility, redactEventPayload } from '../../lib/ip-visibility.js';
import { isExternalRuntime } from '../../lib/server-runtime.js';
import { containerName, serverIdParams } from '../../lib/servers/common.js';
import {
  normalizeA2sStatus,
  parseSeedingSummary,
  readSeedingSummary,
  safeJsonParse,
  seedingStateKey,
} from '../../lib/servers/status-cache.js';

const HOST_INFO_TTL_MS = 60_000;

/**
 * Oldest sampler entry the detail route still serves as the container's live
 * numbers. The metrics sampler writes one every ~30 s; a longer gap means it
 * is not running for this server and the numbers are fetched from the bridge.
 */
const SAMPLED_STATS_MAX_AGE_MS = 45_000;

interface ContainerStatsView {
  found: true;
  cpu_percent: number;
  mem_used_bytes: number;
  mem_limit_bytes: number;
  mem_percent: number;
  pids: number;
}

/**
 * Newest `container:metrics:<id>` sample of the metrics sampler, when it is
 * fresh and belongs to the container's current run: a `docker stats` fork
 * costs the root bridge about two seconds, and the detail page polls every
 * 3 s. Returns `null` when there is no usable sample (missing, older than
 * {@link SAMPLED_STATS_MAX_AGE_MS}, from before the container's last start,
 * or written by a sampler that did not record the memory limit yet).
 */
async function readSampledStats(
  redis: Pick<Redis, 'xrevrange'>,
  serverId: string,
  startedAt: string,
): Promise<ContainerStatsView | null> {
  const entries = await redis.xrevrange(`container:metrics:${serverId}`, '+', '-', 'COUNT', 1);
  const fields = entries[0]?.[1];
  const raw = fields?.[fields.indexOf('v') + 1];
  if (!raw) return null;
  let sample: {
    cpu_percent?: unknown;
    mem_bytes?: unknown;
    mem_limit_bytes?: unknown;
    mem_percent?: unknown;
    pids?: unknown;
    timestamp?: unknown;
  } | null;
  try {
    sample = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!sample || typeof sample.timestamp !== 'string') return null;
  const sampledAt = Date.parse(sample.timestamp);
  if (Number.isNaN(sampledAt) || Date.now() - sampledAt > SAMPLED_STATS_MAX_AGE_MS) return null;
  if (startedAt && sampledAt < Date.parse(startedAt)) return null;
  const { cpu_percent, mem_bytes, mem_limit_bytes, mem_percent, pids } = sample;
  if (
    typeof cpu_percent !== 'number' ||
    typeof mem_bytes !== 'number' ||
    typeof mem_limit_bytes !== 'number' ||
    typeof mem_percent !== 'number' ||
    typeof pids !== 'number'
  ) {
    return null;
  }
  return {
    found: true,
    cpu_percent,
    mem_used_bytes: mem_bytes,
    mem_limit_bytes,
    mem_percent,
    pids,
  };
}

/** Server list, detail and event feed reads. */
const serverCatalogRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  let hostInfoCache: { value: { address: string; hostname: string }; at: number } | null = null;
  async function getHostAddress(): Promise<{ address: string; hostname: string } | null> {
    if (hostInfoCache && Date.now() - hostInfoCache.at < HOST_INFO_TTL_MS) {
      return hostInfoCache.value;
    }
    try {
      const info = await app.bridge.hostInfo();
      const value = { address: info.hostname, hostname: info.hostname };
      hostInfoCache = { value, at: Date.now() };
      return value;
    } catch (err) {
      app.log.warn({ err: (err as Error).message }, 'hostInfo failed');
      return null;
    }
  }

  fast.get(
    '/api/v1/servers',
    {
      config: { permissions: ['server:view'], audit: false },
    },
    async () => {
      const rows = await app.db
        .select({
          id: servers.id,
          display_name: servers.displayName,
          slug: servers.slug,
          description: servers.description,
          status: servers.status,
          runtime: servers.runtime,
          tags: servers.tags,
          created_at: servers.createdAt,
          updated_at: servers.updatedAt,
        })
        .from(servers)
        .where(isNull(servers.deletedAt))
        .orderBy(servers.displayName);
      // One grouped query instead of N lookups: newest open match per server
      // names the factions the dashboard cards show side by side.
      const openMatches = await app.db
        .select({
          serverId: matches.serverId,
          team1: matches.team1Faction,
          team2: matches.team2Faction,
          startedAt: matches.startedAt,
        })
        .from(matches)
        .where(
          and(
            inArray(
              matches.serverId,
              rows.map((r) => r.id),
            ),
            isNull(matches.endedAt),
          ),
        )
        .orderBy(desc(matches.startedAt));
      const factionsByServer = new Map<string, { team1: string | null; team2: string | null }>();
      for (const m of openMatches) {
        if (!factionsByServer.has(m.serverId)) {
          factionsByServer.set(m.serverId, { team1: m.team1, team2: m.team2 });
        }
      }

      // One MGET for the three status keys of every server (#339 issued 3·N
      // GETs); MGET rejects an empty key list, hence the guard.
      const statusKeys = rows.flatMap((r) => [
        `rcon:status:${r.id}`,
        `a2s:status:${r.id}`,
        seedingStateKey(r.id),
      ]);
      const statusValues = statusKeys.length > 0 ? await app.redis.mget(statusKeys) : [];
      const items = rows.map((r, index) => {
        const raw = statusValues[index * 3] ?? null;
        const a2sRaw = statusValues[index * 3 + 1] ?? null;
        const seeding = parseSeedingSummary(statusValues[index * 3 + 2] ?? null);
        let rconState: string | null = null;
        let playerCount: number | null = null;
        let lastPollAt: string | null = null;
        if (raw) {
          try {
            const s = JSON.parse(raw) as {
              state?: string;
              player_count?: number;
              last_poll_at?: string;
            };
            rconState = s.state ?? null;
            playerCount = typeof s.player_count === 'number' ? s.player_count : null;
            lastPollAt = s.last_poll_at ?? null;
          } catch {
            // ignore
          }
        }
        const match = factionsByServer.get(r.id);
        const team_factions = [
          match?.team1 ? { team_id: 1, faction: match.team1 } : null,
          match?.team2 ? { team_id: 2, faction: match.team2 } : null,
        ].filter((f): f is { team_id: number; faction: string } => f !== null);
        return {
          ...r,
          rcon_state: rconState,
          player_count: playerCount,
          last_poll_at: lastPollAt,
          a2s_status: a2sRaw
            ? normalizeA2sStatus(
                safeJsonParse(a2sRaw, app.log, { serverId: r.id, key: 'a2s:status' }),
              )
            : null,
          team_factions,
          crash_loop: r.status === 'failed',
          seeding,
        };
      });
      return { items, total: items.length };
    },
  );

  fast.get(
    '/api/v1/servers/:id',
    {
      config: { permissions: ['server:view'], audit: false },
      schema: { params: serverIdParams },
    },
    async (req, reply) => {
      const row = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNull(servers.deletedAt)),
      });
      if (!row) {
        reply.code(404);
        return { error: 'not_found' };
      }
      // #339: these four reads (two DB, two Redis) are independent of each
      // other — fetching them sequentially only adds latency.
      const [settingsRow, credsRow, rconRaw, a2sRaw] = await Promise.all([
        app.db.query.serverSettings.findFirst({
          where: eq(serverSettings.serverId, req.params.id),
        }),
        app.db.query.serverCredentials.findFirst({
          where: eq(serverCredentials.serverId, req.params.id),
        }),
        app.redis.get(`rcon:status:${row.id}`),
        app.redis.get(`a2s:status:${row.id}`),
      ]);
      let rcon_status: {
        state: string;
        ts?: string;
        player_count?: number;
        last_poll_at?: string;
        backoffMs?: number;
        tickrate_rt?: number;
        current_map?: string;
      } = { state: 'not_polled' };
      if (rconRaw) {
        try {
          rcon_status = JSON.parse(rconRaw);
        } catch {
          rcon_status = { state: 'not_polled' };
        }
      }
      const a2s_status: unknown = a2sRaw
        ? normalizeA2sStatus(
            safeJsonParse(a2sRaw, app.log, { serverId: row.id, key: 'a2s:status' }),
          )
        : null;

      const external = isExternalRuntime(row.runtime);
      const name = containerName(row.id);
      // An external server has no container on this host: skip both bridge
      // round-trips and report its RCON host as the address instead.
      const [inspect, host] = external
        ? [
            null,
            credsRow?.rconHost ? { address: credsRow.rconHost, hostname: credsRow.rconHost } : null,
          ]
        : await Promise.all([
            app.bridge.containerInspect({ name }).catch((err) => {
              app.log.warn({ err: (err as Error).message, name }, 'containerInspect failed');
              return null;
            }),
            getHostAddress(),
          ]);

      const isAlive = !!inspect && inspect.state !== 'not_found' && inspect.running;
      // The sampler's latest sample answers most polls; only a missing or
      // stale one costs a `docker stats` fork.
      const stats = isAlive
        ? ((await readSampledStats(app.redis, row.id, inspect.started_at).catch(() => null)) ??
          (await app.bridge.containerStats({ name }).catch((err) => {
            app.log.warn({ err: (err as Error).message, name }, 'containerStats failed');
            return null;
          })))
        : null;

      const container =
        inspect && inspect.state !== 'not_found'
          ? {
              state: inspect.state,
              running: inspect.running,
              started_at: inspect.started_at || null,
              finished_at: inspect.finished_at || null,
              image: inspect.image || null,
              pid: inspect.pid || null,
              restart_count: inspect.restart_count,
              exit_code: inspect.exit_code,
              cpu_percent: stats?.found ? stats.cpu_percent : null,
              mem_used_bytes: stats?.found ? stats.mem_used_bytes : null,
              mem_limit_bytes: stats?.found ? stats.mem_limit_bytes : null,
              mem_percent: stats?.found ? stats.mem_percent : null,
              pids: stats?.found ? stats.pids : null,
            }
          : null;

      const [crashRaw, seeding] = await Promise.all([
        app.redis.zrevrange(`crashes:${row.id}`, 0, 9),
        readSeedingSummary(app.redis, row.id),
      ]);
      const crash_history = crashRaw
        .map((c: string) => safeJsonParse(c, app.log, { serverId: row.id, key: 'crashes' }))
        .filter((entry): entry is unknown => entry !== null);
      const crash_loop = row.status === 'failed';

      // SRV-6 (#45): license *state* only — the key itself never leaves the
      // API. License.cfg is requires_restart, so the license is live only if
      // the container (re)started after license_updated_at.
      const licenseUpdatedAt = credsRow?.licenseUpdatedAt ?? null;
      const license = {
        configured: credsRow?.licenseKeyEncrypted != null,
        license_id: credsRow?.licenseId ?? null,
        updated_at: licenseUpdatedAt ? licenseUpdatedAt.toISOString() : null,
        restart_required:
          licenseUpdatedAt != null &&
          (!container?.running ||
            !container.started_at ||
            new Date(container.started_at).getTime() < licenseUpdatedAt.getTime()),
      };

      return {
        server: {
          id: row.id,
          display_name: row.displayName,
          slug: row.slug,
          description: row.description,
          status: row.status,
          runtime: row.runtime,
          container_id: row.containerId,
          tags: row.tags,
          timezone: row.timezone,
          created_at: row.createdAt,
          updated_at: row.updatedAt,
          license,
        },
        settings: settingsRow
          ? {
              server_id: settingsRow.serverId,
              install_path: settingsRow.installPath,
              game_port: settingsRow.gamePort,
              query_port: settingsRow.queryPort,
              beacon_port: settingsRow.beaconPort,
              rcon_port: settingsRow.rconPort,
              max_players: settingsRow.maxPlayers,
              tickrate: settingsRow.tickrate,
              multihome: settingsRow.multihome,
              extra_args: settingsRow.extraArgs,
              seed_live_at: settingsRow.seedLiveAt,
              seed_hysteresis: settingsRow.seedHysteresis,
              chat_commands_enabled: settingsRow.chatCommandsEnabled,
              rules_text: settingsRow.rulesText,
              archive_logs_to_backup: settingsRow.archiveLogsToBackup,
              memory_high_mb: settingsRow.memoryHighMb,
              memory_max_mb: settingsRow.memoryMaxMb,
              pids_limit: settingsRow.pidsLimit,
            }
          : null,
        rcon_status,
        a2s_status,
        container,
        host,
        connection: external
          ? { rcon_host: credsRow?.rconHost ?? null, rcon_port: credsRow?.rconPort ?? null }
          : null,
        crash_history,
        crash_loop,
        seeding,
      };
    },
  );

  fast.get(
    '/api/v1/servers/:id/events',
    {
      config: { permissions: ['server:view'], audit: false },
      schema: {
        params: serverIdParams,
        querystring: z.object({
          limit: z.coerce.number().int().min(1).max(500).default(100),
        }),
      },
    },
    async (req, reply) => {
      const row = await app.db.query.servers.findFirst({
        where: and(eq(servers.id, req.params.id), isNull(servers.deletedAt)),
        columns: { id: true },
      });
      if (!row) {
        reply.code(404);
        return { error: 'not_found' };
      }
      const visibility = eventVisibility(req);
      const stream = `events:server:${req.params.id}`;
      const raw = (await app.redis.xrevrange(stream, '+', '-', 'COUNT', req.query.limit)) as Array<
        [string, string[]]
      >;
      const items: Array<{
        stream_id: string;
        event_id: string;
        type: string;
        ts: string;
        payload: unknown;
      }> = [];
      for (const [streamId, kv] of raw) {
        const envIdx = kv.indexOf('envelope');
        if (envIdx < 0 || envIdx + 1 >= kv.length) continue;
        const rawEnv = kv[envIdx + 1];
        if (!rawEnv) continue;
        try {
          const env = JSON.parse(rawEnv) as {
            event_id: string;
            type: string;
            ts: string;
            payload: unknown;
          };
          items.push({
            stream_id: streamId,
            event_id: env.event_id,
            type: env.type,
            ts: env.ts,
            payload: redactEventPayload(env.type, env.payload, visibility),
          });
        } catch {
          // ignore bad envelopes
        }
      }
      return { items, total: items.length };
    },
  );
};

export default serverCatalogRoutes;
