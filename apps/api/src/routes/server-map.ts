import { layers, matches } from '@squad/db/schema';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type Redis from 'ioredis';
import { z } from 'zod';
import { sendRconCommandViaWorker } from '../lib/rcon-worker-command.js';
import { requestUser } from '../lib/request-user.js';

const serverIdParams = z.object({ serverId: z.guid() });
const mapActionBody = z.object({
  /** Squad layer id (`layers.name`), e.g. `Kohat_RAAS_v2`. */
  layer: z.string().trim().min(1).max(200),
  confirm_deprecated: z.boolean().optional(),
});

// The worker-rcon status blob is untrusted input read back out of
// Redis — validate its shape instead of an unchecked `as RconStatus`, so a
// malformed value can't reach `eq(layers.name, …)` or patchNextLayer as a
// non-string.
const rconStatusSchema = z
  .object({
    state: z.string().optional(),
    current_map: z.string().optional(),
    next_level: z.string().optional(),
    next_layer: z.string().optional(),
    game_mode: z.string().optional(),
  })
  .partial();
type RconStatus = z.infer<typeof rconStatusSchema>;

interface MapSide {
  layer: string;
  map: string | null;
  gamemode: string | null;
  version: string | null;
  deprecated: boolean;
}

async function readRconStatus(redis: Redis, serverId: string): Promise<RconStatus> {
  const raw = await redis.get(`rcon:status:${serverId}`);
  if (!raw) return {};
  try {
    const parsed = rconStatusSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

/**
 * current/next-map widget backing the server detail page.
 *
 * `GET /map` is read-only (panelAccess gate) and joins the live RCON status
 * cached in redis (`rcon:status:<serverId>`, refreshed every ~30s by
 * worker-rcon's `ShowNextMap`/`ShowServerInfo` poll — see
 * apps/workers/src/rcon/supervisor.ts) against the layer catalog for
 * map/gamemode/deprecated metadata.
 *
 * The three POST actions require the `changemap` squad permission and the `server:change_map` panel key, enqueue
 * an RCON operator command via the worker-rcon command queue, write an audit
 * entry with the layer in the payload, and publish `server.map.changed` on
 * the live-bus for an instant widget refresh (the ≤30s RCON poll is the
 * fallback path).
 */
const serverMapRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function resolveLayerSide(
    layerName: string | undefined,
    gameModeFallback: string | undefined,
  ): Promise<MapSide | null> {
    if (!layerName) return null;
    const row = await app.db.query.layers.findFirst({ where: eq(layers.name, layerName) });
    return {
      layer: layerName,
      map: row?.map ?? null,
      gamemode: row?.gamemode ?? gameModeFallback ?? null,
      version: row?.version ?? null,
      deprecated: row?.deprecated ?? false,
    };
  }
  fast.get(
    '/api/v1/servers/:serverId/map',
    { schema: { params: serverIdParams }, config: { permissions: ['server:view'], audit: false } },
    async (req) => {
      const { serverId } = req.params;

      const status = await readRconStatus(app.redis, serverId);
      const [current, next] = await Promise.all([
        resolveLayerSide(status.current_map, status.game_mode),
        resolveLayerSide(status.next_layer, undefined),
      ]);

      const openMatch = await app.db.query.matches.findFirst({
        where: and(eq(matches.serverId, serverId), isNull(matches.endedAt)),
        orderBy: desc(matches.startedAt),
      });

      return {
        current,
        next,
        match_started_at: openMatch?.startedAt.toISOString() ?? null,
      };
    },
  );

  fast.post(
    '/api/v1/servers/:serverId/map/next',
    {
      schema: { params: serverIdParams, body: mapActionBody },
      config: {
        permissions: ['server:change_map'],
        squadPermissions: ['changemap'],
        audit: { action: 'server.map.set_next', resource: 'server' },
      },
    },
    async (req, reply) => {
      const user = requestUser(req);

      const { serverId } = req.params;
      const { layer, confirm_deprecated } = req.body;

      const layerRow = await app.db.query.layers.findFirst({ where: eq(layers.name, layer) });
      if (!layerRow) return reply.code(404).send({ error: 'unknown_layer' });
      if (layerRow.deprecated && !confirm_deprecated) {
        return reply.code(409).send({ error: 'deprecated_layer_confirmation_required' });
      }

      const outcome = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.map.next',
        linkTo: req,
        serverId,
        command: 'AdminSetNextLayer',
        args: [layer],
        actorPlayerId: user.playerId,
      });

      if (!outcome.attempted) {
        return reply.code(502).send({ error: 'rcon_unavailable', reason: outcome.reason });
      }
      if (!outcome.ok) {
        return reply
          .code(502)
          .send({ error: 'rcon_failed', reason: outcome.reason, detail: outcome.detail });
      }

      await patchNextLayer(app.redis, serverId, layer);

      req.auditSnapshots = {
        after: { layer, reply_verdict: outcome.reply.verdict, outcome: outcome.outcome },
      };

      app.liveBus.publish({
        type: 'server.map.changed',
        ts: new Date().toISOString(),
        data: { server_id: serverId, action: 'server.map.set_next', layer },
      });

      return { ok: true, layer, outcome: outcome.outcome };
    },
  );

  fast.post(
    '/api/v1/servers/:serverId/map/change',
    {
      schema: { params: serverIdParams, body: mapActionBody },
      config: {
        permissions: ['server:change_map'],
        squadPermissions: ['changemap'],
        audit: { action: 'server.map.change', resource: 'server' },
      },
    },
    async (req, reply) => {
      const user = requestUser(req);

      const { serverId } = req.params;
      const { layer, confirm_deprecated } = req.body;

      const layerRow = await app.db.query.layers.findFirst({ where: eq(layers.name, layer) });
      if (!layerRow) return reply.code(404).send({ error: 'unknown_layer' });
      if (layerRow.deprecated && !confirm_deprecated) {
        return reply.code(409).send({ error: 'deprecated_layer_confirmation_required' });
      }

      const outcome = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.map.change',
        linkTo: req,
        serverId,
        command: 'AdminChangeLayer',
        args: [layer],
        actorPlayerId: user.playerId,
      });

      if (!outcome.attempted) {
        return reply.code(502).send({ error: 'rcon_unavailable', reason: outcome.reason });
      }
      if (!outcome.ok) {
        return reply
          .code(502)
          .send({ error: 'rcon_failed', reason: outcome.reason, detail: outcome.detail });
      }

      req.auditSnapshots = {
        after: { layer, reply_verdict: outcome.reply.verdict, outcome: outcome.outcome },
      };

      app.liveBus.publish({
        type: 'server.map.changed',
        ts: new Date().toISOString(),
        data: { server_id: serverId, action: 'server.map.change', layer },
      });

      return { ok: true, layer, outcome: outcome.outcome };
    },
  );

  fast.post(
    '/api/v1/servers/:serverId/map/end-match',
    {
      schema: { params: serverIdParams },
      config: {
        permissions: ['server:change_map'],
        squadPermissions: ['changemap'],
        audit: { action: 'server.map.end_match', resource: 'server' },
      },
    },
    async (req, reply) => {
      const user = requestUser(req);
      const { serverId } = req.params;

      const status = await readRconStatus(app.redis, serverId);

      const outcome = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.map.end-match',
        linkTo: req,
        serverId,
        command: 'AdminEndMatch',
        args: [],
        actorPlayerId: user.playerId,
      });

      if (!outcome.attempted) {
        return reply.code(502).send({ error: 'rcon_unavailable', reason: outcome.reason });
      }
      if (!outcome.ok) {
        return reply
          .code(502)
          .send({ error: 'rcon_failed', reason: outcome.reason, detail: outcome.detail });
      }

      req.auditSnapshots = {
        after: {
          layer: status.current_map ?? null,
          reply_verdict: outcome.reply.verdict,
          outcome: outcome.outcome,
        },
      };

      app.liveBus.publish({
        type: 'server.map.changed',
        ts: new Date().toISOString(),
        data: { server_id: serverId, action: 'server.map.end_match', layer: null },
      });

      return { ok: true, outcome: outcome.outcome };
    },
  );
};

// A plain GET, patch-in-JS, SET raced worker-rcon's own status writes
// (a status written between our GET and SET was clobbered by our stale
// snapshot) and always reset the TTL to 300s — extending a dead worker's
// stale 'connected' status instead of letting it expire. The Lua script
// executes as one atomic step on the Redis server, closing the race, and
// `KEEPTTL` leaves the poll-driven expiry alone.
const PATCH_NEXT_LAYER_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, status = pcall(cjson.decode, raw)
if not ok or type(status) ~= 'table' then return 0 end
status.next_layer = ARGV[1]
redis.call('SET', KEYS[1], cjson.encode(status), 'KEEPTTL')
return 1
`;

async function patchNextLayer(redis: Redis, serverId: string, layer: string): Promise<void> {
  const key = `rcon:status:${serverId}`;
  try {
    await redis.eval(PATCH_NEXT_LAYER_SCRIPT, 1, key, layer);
  } catch {
    // best-effort optimistic patch only; the poll loop is the source of truth
  }
}

export default serverMapRoutes;
