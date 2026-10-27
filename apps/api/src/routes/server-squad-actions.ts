import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { sendRconCommandViaWorker } from '../lib/rcon-worker-command.js';
import { requestUser } from '../lib/request-user.js';
import {
  parseStoredRoster,
  parseStoredSquads,
  type StoredRosterEntry,
  type StoredSquadEntry,
} from '../lib/roster.js';
import {
  acquireTeamChangeLock,
  classifySquadActionReply,
  isSnapshotFresh,
  releaseTeamChangeLock,
  type SquadActionExpectation,
  type SquadReplyCode,
  settleSquadAction,
} from '../lib/squad-actions.js';

// Squad numbers squads per team and the game accepts teams 1 and 2 only. The squad index has no
// documented ceiling (the largest seen on a live server is 12), so it is bounded by the worker's
// four-digit argument check and by the live snapshot, not by a constant of ours.
const teamId = z.coerce.number().int().min(1).max(2);
const squadIndex = z.coerce.number().int().min(1).max(9999);
const eosId = z.string().min(1).max(64);

const playerParams = z.object({ serverId: z.guid(), eosId });
const squadParams = z.object({ serverId: z.guid(), teamId, squadId: squadIndex });
const teamChangeBody = z.object({ from_team_id: teamId });
const removeFromSquadBody = z.object({ from_team_id: teamId, from_squad_id: squadIndex });
const disbandBody = z.object({
  expected_name: z.string().max(200),
  expected_creator_eos_id: z.string().min(1).max(64).nullable(),
});

type SquadRejection = {
  status: 409 | 502;
  error: 'game_rejected';
  code: SquadReplyCode;
};

/** Where an answer of the game that is no success belongs: a changed game state or a panel defect. */
function rejectionFor(code: SquadReplyCode): SquadRejection {
  const stateChanged = code === 'squad_not_found' || code === 'player_not_found';
  return { status: stateChanged ? 409 : 502, error: 'game_rejected', code };
}

function playerSnapshot(entry: StoredRosterEntry) {
  return {
    eos_id: entry.eos_id,
    name: entry.name,
    rcon_id: entry.rcon_id,
    team_id: entry.team_id,
    squad_id: entry.squad_id,
  };
}

function squadSnapshot(squad: StoredSquadEntry, members: StoredRosterEntry[]) {
  return {
    team_id: squad.team_id,
    squad_id: squad.squad_id,
    name: squad.name,
    size: squad.size,
    locked: squad.locked,
    creator_name: squad.creator_name,
    creator_eos_id: squad.creator_eos_id,
    members: members.map((member) => ({ eos_id: member.eos_id, name: member.name })),
  };
}

const serverSquadActionRoutes: FastifyPluginAsync = async (app) => {
  const fast = app.withTypeProvider<ZodTypeProvider>();

  async function loadFreshRoster(serverId: string) {
    const roster = parseStoredRoster(await app.redis.get(`rcon:roster:${serverId}`));
    return roster && isSnapshotFresh(roster.polled_at) ? roster : null;
  }

  async function loadFreshSquads(serverId: string) {
    const squads = parseStoredSquads(await app.redis.get(`rcon:squads:${serverId}`));
    return squads && isSnapshotFresh(squads.polled_at) ? squads : null;
  }

  /** Answers a worker failure (`attempted: false`, timeout, refusal) like the other RCON routes: 502. */
  function workerFailure(
    reply: FastifyReply,
    error: string,
    outcome: { reason: string; detail?: string | undefined },
  ) {
    reply.code(502);
    return { error, reason: outcome.reason, detail: outcome.detail };
  }

  /**
   * Answers an action the worker delivered a reply for. A known rejection is 409 / 502. Anything
   * else is a 200 whose `outcome` says whether the game (its success wording) or the roster
   * confirmed the effect, or `unconfirmed` when neither did; the audit `after` snapshot keeps the
   * raw reply, the outcome, what confirmed it and the time the command took.
   */
  async function conclude(
    req: FastifyRequest,
    reply: FastifyReply,
    sent: {
      serverId: string;
      expectation: SquadActionExpectation;
      before: unknown;
      afterFields?: Record<string, unknown>;
      sentAtMs: number;
      requestId: string;
      response: string;
    },
  ) {
    const { serverId, expectation, before, afterFields, sentAtMs, requestId, response } = sent;
    const elapsedMs = Date.now() - sentAtMs;
    const verdict = classifySquadActionReply(expectation, response);
    if (verdict.kind === 'rejected') {
      req.auditSnapshots = {
        before,
        after: {
          ...afterFields,
          response,
          accepted: false,
          outcome: 'rejected',
          elapsed_ms: elapsedMs,
        },
      };
      const { status, ...body } = rejectionFor(verdict.code);
      return reply.code(status).send(body);
    }
    const { outcome, confirmedBy } = await settleSquadAction(
      app.redis,
      serverId,
      expectation,
      verdict,
      sentAtMs,
    );
    req.auditSnapshots = {
      before,
      after: {
        ...afterFields,
        response,
        accepted: true,
        outcome,
        confirmed_by: confirmedBy,
        elapsed_ms: elapsedMs,
      },
    };
    return { ok: true, outcome, request_id: requestId, response };
  }

  /**
   * Moves a player to the other team (RCON `AdminForceTeamChangeById`). The game command flips
   * the player and takes no target team, so the request names the team the operator saw the
   * player in (`from_team_id`) and is refused with 409 when the live roster says otherwise; a
   * short Redis lock keeps a double click or a second operator from flipping the player back
   * before the roster refreshes. Requires the 'forceteamchange' squad permission and the `server:squad_actions` panel permission.
   * Answers 200 with `outcome` (see {@link conclude}); an API token never holds `forceteamchange`.
   */
  fast.post(
    '/api/v1/servers/:serverId/players/:eosId/team-change',
    {
      schema: { params: playerParams, body: teamChangeBody },
      config: {
        permissions: ['server:squad_actions'],
        squadPermissions: ['forceteamchange'],
        audit: { action: 'server.player_team_change', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { serverId, eosId: playerEosId } = req.params;
      const { from_team_id } = req.body;

      const roster = await loadFreshRoster(serverId);
      if (!roster) return reply.code(409).send({ error: 'roster_stale' });
      const player = roster.players.find((entry) => entry.eos_id === playerEosId);
      if (!player) return reply.code(404).send({ error: 'player_not_in_roster' });
      if (player.team_id !== from_team_id) {
        return reply.code(409).send({ error: 'team_changed', current_team_id: player.team_id });
      }

      if (!(await acquireTeamChangeLock(app.redis, serverId, playerEosId))) {
        return reply.code(409).send({ error: 'team_change_in_progress' });
      }
      const sentAtMs = Date.now();
      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.team-change',
        linkTo: req,
        serverId,
        command: 'AdminForceTeamChangeById',
        args: [String(player.rcon_id)],
        actorPlayerId: requestUser(req).playerId,
      });
      if (!viaWorker.attempted) {
        // Nothing reached the worker, so the flip cannot have happened: allow an immediate retry.
        await releaseTeamChangeLock(app.redis, serverId, playerEosId);
        return workerFailure(reply, 'team_change_failed', viaWorker);
      }
      // After the enqueue a timeout may still run the command later; the lock stays until it expires.
      if (!viaWorker.ok) return workerFailure(reply, 'team_change_failed', viaWorker);

      return conclude(req, reply, {
        serverId,
        expectation: {
          action: 'team_change',
          rconId: player.rcon_id,
          eosId: playerEosId,
          fromTeamId: from_team_id,
        },
        before: playerSnapshot(player),
        afterFields: { from_team_id },
        sentAtMs,
        requestId: viaWorker.requestId,
        response: viaWorker.response,
      });
    },
  );

  /**
   * Takes a player out of their squad without kicking them (RCON
   * `AdminRemovePlayerFromSquadById`). `from_team_id` and `from_squad_id` are what the operator
   * saw; a roster that disagrees answers 409. Requires the 'forceteamchange' squad permission and the `server:squad_actions` panel permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/players/:eosId/remove-from-squad',
    {
      schema: { params: playerParams, body: removeFromSquadBody },
      config: {
        permissions: ['server:squad_actions'],
        squadPermissions: ['forceteamchange'],
        audit: { action: 'server.player_squad_remove', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { serverId, eosId: playerEosId } = req.params;
      const { from_team_id, from_squad_id } = req.body;

      const roster = await loadFreshRoster(serverId);
      if (!roster) return reply.code(409).send({ error: 'roster_stale' });
      const player = roster.players.find((entry) => entry.eos_id === playerEosId);
      if (!player) return reply.code(404).send({ error: 'player_not_in_roster' });
      if (player.team_id !== from_team_id || player.squad_id !== from_squad_id) {
        return reply.code(409).send({
          error: 'squad_changed',
          current_team_id: player.team_id,
          current_squad_id: player.squad_id,
        });
      }

      const sentAtMs = Date.now();
      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.remove-from-squad',
        linkTo: req,
        serverId,
        command: 'AdminRemovePlayerFromSquadById',
        args: [String(player.rcon_id)],
        actorPlayerId: requestUser(req).playerId,
      });
      if (!viaWorker.attempted || !viaWorker.ok) {
        return workerFailure(reply, 'remove_from_squad_failed', viaWorker);
      }

      return conclude(req, reply, {
        serverId,
        expectation: {
          action: 'remove_from_squad',
          eosId: playerEosId,
          teamId: from_team_id,
          squadId: from_squad_id,
        },
        before: playerSnapshot(player),
        sentAtMs,
        requestId: viaWorker.requestId,
        response: viaWorker.response,
      });
    },
  );

  /**
   * Disbands a squad (RCON `AdminDisbandSquad`). Squad numbers are reused after a squad ends, so
   * the request carries the name and creator the operator saw and the squad is disbanded only if
   * the live `ListSquads` snapshot still shows the same ones; otherwise 409 `squad_changed`. The
   * audit entry keeps the squad's name, creator and members, since the number alone says nothing
   * later. Requires the 'forceteamchange' squad permission and the `server:squad_actions` panel permission.
   */
  fast.post(
    '/api/v1/servers/:serverId/squads/:teamId/:squadId/disband',
    {
      schema: { params: squadParams, body: disbandBody },
      config: {
        permissions: ['server:squad_actions'],
        squadPermissions: ['forceteamchange'],
        audit: { action: 'server.squad_disband', resource: 'server' },
      },
    },
    async (req, reply) => {
      const { serverId, teamId: team, squadId } = req.params;
      const { expected_name, expected_creator_eos_id } = req.body;

      const [squads, roster] = await Promise.all([
        loadFreshSquads(serverId),
        loadFreshRoster(serverId),
      ]);
      if (!squads) return reply.code(409).send({ error: 'squads_stale' });
      const squad = squads.squads.find(
        (entry) => entry.team_id === team && entry.squad_id === squadId,
      );
      if (!squad) return reply.code(404).send({ error: 'squad_not_found' });
      if (squad.name !== expected_name || squad.creator_eos_id !== expected_creator_eos_id) {
        return reply.code(409).send({
          error: 'squad_changed',
          current_name: squad.name,
          current_creator_eos_id: squad.creator_eos_id,
        });
      }

      const members = (roster?.players ?? []).filter(
        (entry) => entry.team_id === team && entry.squad_id === squadId,
      );
      const sentAtMs = Date.now();
      const viaWorker = await sendRconCommandViaWorker(app.redis, {
        source: 'api:server.disband-squad',
        linkTo: req,
        serverId,
        command: 'AdminDisbandSquad',
        args: [String(team), String(squadId)],
        actorPlayerId: requestUser(req).playerId,
      });
      if (!viaWorker.attempted || !viaWorker.ok) {
        return workerFailure(reply, 'squad_disband_failed', viaWorker);
      }

      return conclude(req, reply, {
        serverId,
        expectation: {
          action: 'disband',
          teamId: team,
          squadId,
          name: expected_name,
          creatorEosId: expected_creator_eos_id,
        },
        before: squadSnapshot(squad, members),
        sentAtMs,
        requestId: viaWorker.requestId,
        response: viaWorker.response,
      });
    },
  );
};

export default serverSquadActionRoutes;
