import { chatMessages, players } from '@squad/db/schema';
import type { RconActionOutcome } from '@squad/shared-types';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { hasNoUnresolvedTokens, UNRESOLVED_TOKEN_ERROR } from '../lib/message-tokens.js';
import { sendRconCommandViaWorker } from '../lib/rcon-worker-command.js';
import { requestUser } from '../lib/request-user.js';
import { parseStoredRoster } from '../lib/roster.js';
import { isSnapshotFresh } from '../lib/squad-actions.js';

const MESSAGE_MIN = 2;
const MESSAGE_MAX = 300;

const serverIdParams = z.object({ serverId: z.guid() });
const squadParams = z.object({
  serverId: z.guid(),
  squadId: z.coerce.number().int(),
});
// team_id disambiguates squads: Squad numbers squads per-team (both teams have
// a "Squad 1"), so squad_id alone does not identify a unique in-game squad.
const squadQuery = z.object({ team_id: z.coerce.number().int() });
// A `{player}` / `{server}` token the client forgot to fill in would reach the
// players as written, so the text is refused instead (see lib/message-tokens.ts).
const messageText = z
  .string()
  .trim()
  .min(MESSAGE_MIN)
  .max(MESSAGE_MAX)
  .refine(hasNoUnresolvedTokens(), UNRESOLVED_TOKEN_ERROR);
const messageBody = z.object({ message: messageText });
const playerMessageParams = z.object({
  serverId: z.guid(),
  playerId: z.guid(),
});
const playerMessageBody = z.object({
  message: messageText,
  log_to_card: z.boolean().default(false),
});

interface RecipientOutcome {
  target: string;
  name: string;
  ok: boolean;
  reason?: string;
  /** What the game's reply supports; absent when the command got no reply. */
  outcome?: RconActionOutcome;
}

const serverMessagingRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();
  /**
   * Sends a server-wide message via RCON `AdminBroadcast`, routed through the
   * worker-rcon command queue. On success, records the broadcast in
   * `chat_messages` (scope: broadcast, source: panel) and writes an audit
   * log entry. Requires the 'chat' squad permission and the `server:message` panel permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/broadcast',
    {
      schema: { params: serverIdParams, body: messageBody },
      config: {
        permissions: ['server:message'],
        squadPermissions: ['chat'],
        audit: { action: 'server.broadcast', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { serverId } = req.params;
      const message = req.body.message;

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.broadcast',
        linkTo: req,
        serverId,
        command: 'AdminBroadcast',
        args: [message],
        actorPlayerId: requestUser(req).playerId,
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
        playerId: requestUser(req).playerId,
        serverId,
        scope: 'broadcast',
        source: 'panel',
        message,
        sentAt,
      });

      req.auditSnapshots = {
        after: { message, reply_verdict: viaWorker.reply.verdict, outcome: viaWorker.outcome },
      };

      return {
        ok: true,
        request_id: viaWorker.requestId,
        response: viaWorker.response,
        outcome: viaWorker.outcome,
      };
    },
  );

  /**
   * Sends an in-game warning (RCON `AdminWarn`) to every player currently in
   * the given squad, as read from the live roster cached in Redis. The squad
   * is identified by (`team_id`, `squadId`) since Squad numbers squads
   * per-team. The member set is read fresh on every call — nothing is
   * cached across requests — so repeated calls always reflect the current
   * roster. A missing roster snapshot, or one older than
   * `SQUAD_ACTION_SNAPSHOT_MAX_AGE_MS`, answers 409 `roster_stale` with no RCON
   * call (like the squad actions), because warning from a stale roster reaches
   * players who left and misses those who joined.
   * Requires the 'chat' squad permission and the `server:message` panel permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/squads/:squadId/message',
    {
      schema: { params: squadParams, querystring: squadQuery, body: messageBody },
      config: {
        permissions: ['server:message'],
        squadPermissions: ['chat'],
        audit: { action: 'server.squad_message', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { serverId, squadId } = req.params;
      const { team_id } = req.query;
      const message = req.body.message;

      const stored = parseStoredRoster(await app.redis.get(`rcon:roster:${serverId}`));
      if (!stored || !isSnapshotFresh(stored.polled_at)) {
        return reply.code(409).send({ error: 'roster_stale' });
      }
      const members = stored.players.filter(
        (entry) => entry.squad_id === squadId && entry.team_id === team_id,
      );

      // The worker-rcon queue serializes these regardless; sending concurrently lets each
      // recipient's up-to-4s Redis poll overlap instead of adding up.
      const actorPlayerId = requestUser(req).playerId;
      const recipients: RecipientOutcome[] = await Promise.all(
        members.map(async (member) => {
          const target = member.eos_id || member.steam_id64 || member.name;
          const viaWorker = await sendRconCommandViaWorker(app.redis, {
            source: 'api:server.squad-message',
            linkTo: req,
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
            ...(viaWorker.attempted && viaWorker.ok ? { outcome: viaWorker.outcome } : {}),
            ...(viaWorker.attempted && !viaWorker.ok && viaWorker.reason === 'game_rejected'
              ? { outcome: 'rejected' as const }
              : {}),
          };
        }),
      );

      // A full failure answers 502 like /broadcast and /players/:id/message; an
      // empty squad is not a delivery failure. The status is set before the audit
      // write so audit_log records what the client received.
      const delivered = recipients.some((r) => r.ok);
      const fullyFailed = recipients.length > 0 && !delivered;
      if (fullyFailed) reply.code(502);

      req.auditSnapshots = { after: { squad_id: squadId, team_id, message, recipients } };

      if (fullyFailed) {
        return { error: 'squad_message_failed', squad_id: squadId, team_id, recipients };
      }
      return { ok: true, squad_id: squadId, team_id, recipients };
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
   * Requires the 'chat' squad permission and the `server:message` panel permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/players/:playerId/message',
    {
      schema: { params: playerMessageParams, body: playerMessageBody },
      config: {
        permissions: ['server:message'],
        squadPermissions: ['chat'],
        audit: { action: 'server.player_message', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { serverId, playerId } = req.params;
      const message = req.body.message;
      const logToCard = req.body.log_to_card;

      const [row] = await app.db
        .select({ id: players.id, eosId: players.eosId, steamId64: players.steamId64 })
        .from(players)
        .where(eq(players.id, playerId))
        .limit(1);
      if (!row) return reply.code(404).send({ error: 'player_not_found' });

      const target = row.eosId ?? row.steamId64?.toString() ?? null;
      if (!target) return reply.code(404).send({ error: 'player_not_addressable' });

      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.player-message',
        linkTo: req,
        serverId,
        command: 'AdminWarn',
        args: [target, message],
        actorPlayerId: requestUser(req).playerId,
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

      req.auditSnapshots = {
        after: {
          player_id: playerId,
          target,
          message,
          log_to_card: logToCard,
          reply_verdict: viaWorker.reply.verdict,
          outcome: viaWorker.outcome,
        },
      };

      return {
        ok: true,
        request_id: viaWorker.requestId,
        response: viaWorker.response,
        outcome: viaWorker.outcome,
      };
    },
  );
};

export default serverMessagingRoutes;
