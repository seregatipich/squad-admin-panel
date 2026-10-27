import { servers } from '@squad/db/schema';
import {
  parseRconPause,
  RCON_PAUSE_CHANNEL,
  RCON_PAUSE_DEFAULT_MINUTES,
  RCON_PAUSE_MAX_MINUTES,
  type RconPause,
  rconPauseKey,
} from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { idParam } from '../lib/id-param.js';
import { requestUser } from '../lib/request-user.js';

const pauseBody = z.object({
  minutes: z.number().int().min(1).max(RCON_PAUSE_MAX_MINUTES).default(RCON_PAUSE_DEFAULT_MINUTES),
  reason: z.string().trim().min(1).max(200).optional(),
});

/** The pause as the panel and the audit row show it. */
function describePause(pause: RconPause) {
  return {
    until: new Date(pause.until).toISOString(),
    set_at: new Date(pause.set_at).toISOString(),
    by_player_id: pause.by_player_id,
    by_name: pause.by_name,
    reason: pause.reason,
  };
}

/**
 * Operator pause of worker-rcon for one server (#194): the worker holds no RCON connection to the
 * server until the deadline or until the pause is lifted, so another client (a maintenance tool, a
 * manual console) can use a host that allows a single RCON connection without being displaced in
 * turn. The pause is the Redis key `rcon:pause:<server id>`, whose TTL is the deadline; the worker
 * reads it, drops its connection and publishes the state `paused` in `rcon:status:<server id>`,
 * which the server payloads already carry. Gated on the `manageserver` squad permission and the
 * `server:rcon_pause` panel key; both routes are audited.
 */
const serverRconPauseRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function requireServer(id: string): Promise<boolean> {
    const server = await app.db.query.servers.findFirst({
      where: and(eq(servers.id, id), isNull(servers.deletedAt)),
      columns: { id: true },
    });
    return Boolean(server);
  }

  /** Tells the worker to apply the change now; the 15 s reconcile pass is the fallback. */
  async function announce(serverId: string, log: { warn: (obj: object, msg: string) => void }) {
    try {
      await app.redis.publish(RCON_PAUSE_CHANNEL, serverId);
    } catch (err) {
      log.warn({ err: (err as Error).message, serverId }, 'rcon pause notification failed');
    }
  }

  /**
   * PUT /api/v1/servers/:id/rcon-pause
   * Pauses the panel's RCON connection for `minutes` (1 to 240, default 30), counted from now. A
   * second call replaces the deadline; the cap applies to "now plus minutes", not cumulatively.
   * Answers 200 with the stored pause.
   */
  fast.put(
    '/api/v1/servers/:id/rcon-pause',
    {
      schema: { params: idParam, body: pauseBody },
      config: {
        permissions: ['server:rcon_pause'],
        squadPermissions: ['manageserver'],
        audit: { action: 'server.rcon_pause', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { id } = req.params;
      if (!(await requireServer(id))) return reply.code(404).send({ error: 'not_found' });

      const now = Date.now();
      const user = requestUser(req);
      const pause: RconPause = {
        until: now + req.body.minutes * 60_000,
        set_at: now,
        by_player_id: user.playerId,
        by_name: user.canonicalName,
        reason: req.body.reason ?? null,
      };
      const before = parseRconPause(await app.redis.get(rconPauseKey(id)), now);
      await app.redis.set(rconPauseKey(id), JSON.stringify(pause), 'EX', req.body.minutes * 60);
      await announce(id, req.log);

      req.auditSnapshots = {
        before: before ? describePause(before) : null,
        after: describePause(pause),
      };
      return describePause(pause);
    },
  );

  /**
   * DELETE /api/v1/servers/:id/rcon-pause
   * Lifts the pause; the worker dials again at once. Idempotent: lifting a pause that is not in
   * force answers 200 with `lifted: false`.
   */
  fast.delete(
    '/api/v1/servers/:id/rcon-pause',
    {
      schema: { params: idParam },
      config: {
        permissions: ['server:rcon_pause'],
        squadPermissions: ['manageserver'],
        audit: { action: 'server.rcon_resume', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { id } = req.params;
      if (!(await requireServer(id))) return reply.code(404).send({ error: 'not_found' });

      const before = parseRconPause(await app.redis.get(rconPauseKey(id)), Date.now());
      await app.redis.del(rconPauseKey(id));
      await announce(id, req.log);

      req.auditSnapshots = { before: before ? describePause(before) : null, after: null };
      return { lifted: before !== null };
    },
  );
};

export default serverRconPauseRoutes;
