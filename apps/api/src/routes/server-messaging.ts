import { chatMessages, players } from '@squad/db/schema';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { auditMapLikeAction } from '../lib/map-guards.js';
import { sendRconCommandViaWorker } from '../lib/rcon-worker-command.js';
import { parseStoredRoster } from '../lib/roster.js';

const MESSAGE_MIN = 2;
const MESSAGE_MAX = 300;

const serverIdParams = z.object({ serverId: z.string().uuid() });
// Bounds mirror the worker's SQUAD_INDEX_PATTERN (^\d{1,3}$) so a malformed
// index fails validation here as 400 instead of exploding in the worker as
// a 502. Squad only ever has teams 1 and 2.
const squadParams = z.object({
  serverId: z.string().uuid(),
  squadId: z.coerce.number().int().min(0).max(999),
});
// team_id disambiguates squads: Squad numbers squads per-team (both teams have
// a "Squad 1"), so squad_id alone does not identify a unique in-game squad.
const squadQuery = z.object({ team_id: z.coerce.number().int().min(1).max(2) });

/**
 * Members without EOS/Steam id can't be addressed by RCON — the worker's
 * assertSafeTarget rejects bare names with spaces, and counting them as
 * failed recipients hid what actually happened. Skipped members surface as
 * their own counter instead.
 */
function addressable<T extends { eos_id: string | null; steam_id64: string | null; name: string }>(
  members: T[],
): { eligible: Array<{ member: T; target: string }>; skipped: number } {
  const eligible: Array<{ member: T; target: string }> = [];
  let skipped = 0;
  for (const member of members) {
    const target = member.eos_id || member.steam_id64;
    if (target) eligible.push({ member, target });
    else skipped += 1;
  }
  return { eligible, skipped };
}

/** RCON sends run in slices so a 40-member squad can't flood the worker queue. */
const SQUAD_FANOUT_CONCURRENCY = 8;
const messageBody = z.object({ message: z.string().trim().min(MESSAGE_MIN).max(MESSAGE_MAX) });
const playerMessageParams = z.object({
  serverId: z.string().uuid(),
  playerId: z.string().uuid(),
});
const playerMessageBody = z.object({
  message: z.string().trim().min(MESSAGE_MIN).max(MESSAGE_MAX),
  log_to_card: z.boolean().default(false),
});

interface RecipientOutcome {
  target: string;
  name: string;
  ok: boolean;
  reason?: string;
}

function hasChatPermission(req: FastifyRequest): boolean {
  return req.user?.permissions.squadPermissions.has('chat') ?? false;
}

/** Squad Admin.cfg permission behind ForceTeamChange / RenameSquad. */
function hasForceTeamChangePermission(req: FastifyRequest): boolean {
  return req.user?.permissions.squadPermissions.has('forceteamchange') ?? false;
}

/** Squad Admin.cfg permission behind DisbandSquad (same key as in-game kick). */
function hasKickPermission(req: FastifyRequest): boolean {
  return req.user?.permissions.squadPermissions.has('kick') ?? false;
}

const serverMessagingRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  const auditMessagingAction = (
    req: FastifyRequest,
    reply: FastifyReply,
    input: { actionType: string; serverId: string; after: unknown },
  ): Promise<void> => auditMapLikeAction(app.db, req, reply, input);

  /**
   * Sends a server-wide message via RCON `AdminBroadcast`, routed through the
   * worker-rcon command queue. On success, records the broadcast in
   * `chat_messages` (scope: broadcast, source: panel) and writes an audit
   * log entry. Requires the 'chat' squad permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/broadcast',
    {
      schema: { params: serverIdParams, body: messageBody },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasChatPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'chat' };
      }

      const { serverId } = req.params;
      const message = req.body.message;

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        serverId,
        command: 'AdminBroadcast',
        args: [message],
        actorPlayerId: req.user.playerId,
      });

      if (!viaWorker.attempted || !viaWorker.ok) {
        reply.code(502);
        return {
          error: 'broadcast_failed',
          reason: viaWorker.reason,
          detail: viaWorker.detail,
        };
      }

      const sentAt = new Date();
      await app.db.insert(chatMessages).values({
        playerId: req.user.playerId,
        serverId,
        scope: 'broadcast',
        source: 'panel',
        message,
        sentAt,
      });

      await auditMessagingAction(req, reply, {
        actionType: 'server.broadcast',
        serverId,
        after: { message },
      });

      return { ok: true, request_id: viaWorker.requestId, response: viaWorker.response };
    },
  );

  /**
   * Sends an in-game warning (RCON `AdminWarn`) to every player currently in
   * the given squad, as read from the live roster cached in Redis. The squad
   * is identified by (`team_id`, `squadId`) since Squad numbers squads
   * per-team. The member set is read fresh on every call — nothing is
   * cached across requests — so repeated calls always reflect the current
   * roster. Requires the 'chat' squad permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/squads/:squadId/message',
    {
      schema: { params: squadParams, querystring: squadQuery, body: messageBody },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasChatPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'chat' };
      }

      const { serverId, squadId } = req.params;
      const { team_id } = req.query;
      const message = req.body.message;

      const stored = parseStoredRoster(await app.redis.get(`rcon:roster:${serverId}`));
      const members = (stored?.players ?? []).filter(
        (entry) => entry.squad_id === squadId && entry.team_id === team_id,
      );

      // #303: the worker-rcon queue serializes these regardless, so sending
      // sequentially only added each recipient's up-to-4s Redis poll to the
      // total request time (a 9-member squad could hold the HTTP request for
      // ~36s). Sending concurrently keeps the same queue ordering but lets
      // the polls overlap.
      const actorPlayerId = req.user.playerId;
      const { eligible, skipped } = addressable(members);
      const recipients: RecipientOutcome[] = [];
      for (let i = 0; i < eligible.length; i += SQUAD_FANOUT_CONCURRENCY) {
        const slice = await Promise.all(
          eligible.slice(i, i + SQUAD_FANOUT_CONCURRENCY).map(async ({ member, target }) => {
            const viaWorker = await sendRconCommandViaWorker(app.redis, {
              serverId,
              command: 'AdminWarn',
              args: [target, message],
              actorPlayerId,
            });
            return {
              target,
              name: member.name,
              ok: viaWorker.attempted && viaWorker.ok,
              reason: viaWorker.attempted
                ? viaWorker.ok
                  ? undefined
                  : viaWorker.reason
                : viaWorker.reason,
            };
          }),
        );
        recipients.push(...slice);
      }

      // #303: this used to always answer 200 {ok:true} even when every
      // recipient failed (e.g. worker_not_connected), unlike /broadcast and
      // /players/:id/message, which answer 502 on a full failure. An empty
      // squad is not a delivery failure, so it stays ok:true. The status is
      // set before the audit write so audit_log records what was actually
      // sent to the client (see #316: statusCode must reflect reply.code()).
      const delivered = recipients.some((r) => r.ok);
      const fullyFailed = recipients.length > 0 && !delivered;
      if (fullyFailed) reply.code(502);

      await auditMessagingAction(req, reply, {
        actionType: 'server.squad_message',
        serverId,
        after: { squad_id: squadId, team_id, message, recipients, skipped },
      });

      if (fullyFailed) {
        return { error: 'squad_message_failed', squad_id: squadId, team_id, recipients, skipped };
      }
      return { ok: true, squad_id: squadId, team_id, recipients, skipped };
    },
  );

  /**
   * Sends an addressed in-game message (RCON `AdminWarn`) to a single panel
   * player, routed through the worker-rcon command queue. The addressee is
   * resolved from the `players` row: EOS id first, SteamID64 as fallback — a
   * row carrying neither cannot be addressed in game. With `log_to_card` the
   * message is also stored in `chat_messages` keyed on the ADDRESSEE
   * (scope: direct, source: panel), which is what makes it show up in the
   * target's card chat history; the author is recorded in the audit entry.
   * Requires the 'chat' squad permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/players/:playerId/message',
    {
      schema: { params: playerMessageParams, body: playerMessageBody },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasChatPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'chat' };
      }

      const { serverId, playerId } = req.params;
      const message = req.body.message;
      const logToCard = req.body.log_to_card;

      const [row] = await app.db
        .select({ id: players.id, eosId: players.eosId, steamId64: players.steamId64 })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (!row) {
        reply.code(404);
        return { error: 'player_not_found' };
      }

      const target = row.eosId ?? row.steamId64?.toString() ?? null;
      if (!target) {
        reply.code(404);
        return { error: 'player_not_addressable' };
      }

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        serverId,
        command: 'AdminWarn',
        args: [target, message],
        actorPlayerId: req.user.playerId,
      });

      if (!viaWorker.attempted || !viaWorker.ok) {
        reply.code(502);
        return {
          error: 'message_failed',
          reason: viaWorker.reason,
          detail: viaWorker.detail,
        };
      }

      if (logToCard) {
        await app.db.insert(chatMessages).values({
          playerId: row.id,
          serverId,
          scope: 'direct',
          source: 'panel',
          message,
          sentAt: new Date(),
        });
      }

      await auditMessagingAction(req, reply, {
        actionType: 'server.player_message',
        serverId,
        after: { player_id: playerId, target, message, log_to_card: logToCard },
      });

      return { ok: true, request_id: viaWorker.requestId, response: viaWorker.response };
    },
  );

  /**
   * Moves the panel player to the other team via RCON `AdminForceTeamChange`.
   * The target is resolved from the `players` row (EOS id first, SteamID64
   * fallback) exactly like the direct message route. Requires the
   * 'forceteamchange' squad permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/players/:playerId/team-change',
    {
      schema: { params: playerMessageParams },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasForceTeamChangePermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'forceteamchange' };
      }

      const { serverId, playerId } = req.params;

      const [row] = await app.db
        .select({ id: players.id, eosId: players.eosId, steamId64: players.steamId64 })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (!row) {
        reply.code(404);
        return { error: 'player_not_found' };
      }

      const target = row.eosId ?? row.steamId64?.toString() ?? null;
      if (!target) {
        reply.code(404);
        return { error: 'player_not_addressable' };
      }

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        serverId,
        command: 'AdminForceTeamChange',
        args: [target],
        actorPlayerId: req.user.playerId,
      });

      if (!viaWorker.attempted || !viaWorker.ok) {
        reply.code(502);
        return {
          error: 'team_change_failed',
          reason: viaWorker.reason,
          detail: viaWorker.detail,
        };
      }

      await auditMessagingAction(req, reply, {
        actionType: 'server.player_team_change',
        serverId,
        after: { player_id: playerId, target },
      });

      return { ok: true, request_id: viaWorker.requestId, response: viaWorker.response };
    },
  );

  /**
   * Dissolves a squad via RCON `AdminDisbandSquad <teamId> <squadIndex>`:
   * members stay on their team without a squad. Requires the 'kick' squad
   * permission — same key the game itself uses for this command.
   */
  fast.post(
    '/api/v1/servers/:serverId/squads/:squadId/disband',
    {
      schema: { params: squadParams, querystring: squadQuery },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasKickPermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'kick' };
      }

      const { serverId, squadId } = req.params;
      const { team_id } = req.query;

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        serverId,
        command: 'AdminDisbandSquad',
        args: [String(team_id), String(squadId)],
        actorPlayerId: req.user.playerId,
      });

      if (!viaWorker.attempted || !viaWorker.ok) {
        reply.code(502);
        return {
          error: 'squad_disband_failed',
          reason: viaWorker.reason,
          detail: viaWorker.detail,
        };
      }

      await auditMessagingAction(req, reply, {
        actionType: 'server.squad_disband',
        serverId,
        after: { squad_id: squadId, team_id },
      });

      return { ok: true, request_id: viaWorker.requestId, response: viaWorker.response };
    },
  );

  /**
   * Resets a custom squad name to the default "Squad N" via RCON
   * `AdminRenameSquad <teamId> <squadIndex>` — the game exposes only this
   * reset, not a rename to an arbitrary value. Requires 'forceteamchange'.
   */
  fast.post(
    '/api/v1/servers/:serverId/squads/:squadId/rename',
    {
      schema: { params: squadParams, querystring: squadQuery },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasForceTeamChangePermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'forceteamchange' };
      }

      const { serverId, squadId } = req.params;
      const { team_id } = req.query;

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        serverId,
        command: 'AdminRenameSquad',
        args: [String(team_id), String(squadId)],
        actorPlayerId: req.user.playerId,
      });

      if (!viaWorker.attempted || !viaWorker.ok) {
        reply.code(502);
        return { error: 'squad_rename_failed', reason: viaWorker.reason, detail: viaWorker.detail };
      }

      await auditMessagingAction(req, reply, {
        actionType: 'server.squad_rename',
        serverId,
        after: { squad_id: squadId, team_id },
      });

      return { ok: true, request_id: viaWorker.requestId, response: viaWorker.response };
    },
  );

  /**
   * Moves every member of a squad to the other team by issuing
   * `AdminForceTeamChange` per member, read fresh from the live roster cached
   * in Redis (same pattern as the squad message route). Squad keeps its
   * composition together only if the whole group lands in time — the game may
   * refuse a switch when the other team is full or balanced. Requires the
   * 'forceteamchange' squad permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/squads/:squadId/force-team',
    {
      schema: { params: squadParams, querystring: squadQuery },
      config: { audit: 'manual' },
    },
    async (req, reply) => {
      if (!req.user) {
        reply.code(401);
        return { error: 'unauthenticated' };
      }
      if (!hasForceTeamChangePermission(req)) {
        reply.code(403);
        return { error: 'forbidden', required_squad_permission: 'forceteamchange' };
      }

      const { serverId, squadId } = req.params;
      const { team_id } = req.query;

      const stored = parseStoredRoster(await app.redis.get(`rcon:roster:${serverId}`));
      const members = (stored?.players ?? []).filter(
        (entry) => entry.squad_id === squadId && entry.team_id === team_id,
      );
      if (members.length === 0) {
        reply.code(404);
        return { error: 'squad_empty_or_gone' };
      }

      const actorPlayerId = req.user.playerId;
      const { eligible, skipped } = addressable(members);
      const recipients: RecipientOutcome[] = [];
      for (let i = 0; i < eligible.length; i += SQUAD_FANOUT_CONCURRENCY) {
        const slice = await Promise.all(
          eligible.slice(i, i + SQUAD_FANOUT_CONCURRENCY).map(async ({ member, target }) => {
            const viaWorker = await sendRconCommandViaWorker(app.redis, {
              serverId,
              command: 'AdminForceTeamChange',
              args: [target],
              actorPlayerId,
            });
            return {
              target,
              name: member.name,
              ok: viaWorker.attempted && viaWorker.ok,
              reason: viaWorker.attempted
                ? viaWorker.ok
                  ? undefined
                  : viaWorker.reason
                : viaWorker.reason,
            };
          }),
        );
        recipients.push(...slice);
      }

      const moved = recipients.filter((r) => r.ok).length;
      // fullyFailed means every *attempted* member failed — a squad whose
      // members were all skipped sent zero commands, which is also a failure.
      const fullyFailed = !recipients.some((r) => r.ok);
      if (fullyFailed) reply.code(502);

      await auditMessagingAction(req, reply, {
        actionType: 'server.squad_force_team',
        serverId,
        after: { squad_id: squadId, team_id, moved, skipped, recipients },
      });

      if (fullyFailed) {
        return {
          error: 'squad_force_team_failed',
          squad_id: squadId,
          team_id,
          recipients,
          skipped,
        };
      }
      return {
        ok: true,
        squad_id: squadId,
        team_id,
        moved,
        total: recipients.length,
        skipped,
      };
    },
  );
};

export default serverMessagingRoutes;
