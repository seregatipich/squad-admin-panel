import type { DatabaseClient } from '@squad/db';
import { events, moderationActions } from '@squad/db/schema';
import {
  type EventEnvelope,
  type EventType,
  moderationActionPayload,
  STREAM_NAME,
} from '@squad/shared-types';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { v7 as uuidv7 } from 'uuid';
import { parseBanLengthToExpiry } from './banlist-publish.js';
import { sendRconCommandViaWorker, type WorkerRconCommandOutcome } from './rcon-worker-command.js';
import { requestUser } from './request-user.js';

/**
 * Shared RCON -> ledger -> EVT-1 enforcement pipeline for the panel's
 * moderation surfaces (MOD-2, #59). Extracted from the ban/kick/warn
 * enforcement inlined in `external-bans.ts`'s local-ban route so the
 * player-card action route (this task), the live-players action route
 * (#61), and the report action route (#62) share one implementation.
 *
 * This module's exported surface is a frozen contract: #61 and #62 import it
 * directly, so signatures here must not change once this task merges.
 */

export type EnforceActionType = 'warn' | 'kick' | 'ban';

/**
 * Gate of a warn/kick/ban write whose action type comes from the request body:
 * the role must hold the live-Squad `ban` permission for a ban and `kick` for a
 * warn or kick. `rbac.ts` gates the `mod:*` catalogue keys on the same
 * permissions, but an API token can carry a key without the matching Squad
 * permission, so the route checks it again.
 *
 * @returns The 403 body (status already set), or `null` when the caller may proceed.
 */
export function requireSquadPermissionFor(
  req: FastifyRequest,
  reply: FastifyReply,
  actionType: EnforceActionType,
): { error: 'forbidden'; required: 'ban' | 'kick' } | null {
  const required = actionType === 'ban' ? 'ban' : 'kick';
  if (requestUser(req).permissions.squadPermissions.has(required)) return null;
  reply.code(403);
  return { error: 'forbidden', required };
}
type ModerationActionSource = 'player_card' | 'live_players' | 'report' | 'external_ban';

/** The subset of a player's identity RCON commands and EVT-1 payloads need. */
export interface PlayerIdentity {
  eosId: string | null;
  steamId64: string | null;
  name: string;
}

export interface EnforceModerationActionInput {
  serverId: string;
  playerId: string;
  identity: PlayerIdentity;
  actionType: EnforceActionType;
  reason: string;
  banLength: string;
  /**
   * Which identifier `AdminBan` receives: `auto` keeps the historic
   * eos-first fallback, `eos`/`steam` force one side of the identity
   * (BANIP-1's subject picker). Ignored for warn/kick. A requested target
   * that the player lacks makes enforcement fail as `rcon_failed` before any
   * RCON send rather than silently widening to the other identifier.
   */
  banTarget?: 'auto' | 'eos' | 'steam';
  actorPlayerId: string;
  actorName: string;
  reportId?: string | null;
  source?: ModerationActionSource;
  /** Extra `context` jsonb keys the caller wants recorded (e.g. `external_ban_id`). */
  extraContext?: Record<string, unknown>;
  /**
   * The EVT-1 envelope's `correlation_id` — the record that caused the action
   * (e.g. the external ban a local ban enforces). Defaults to `reportId`.
   */
  correlationId?: string | null;
}

export type EnforceModerationActionResult =
  | { ok: false; outcome: WorkerRconCommandOutcome }
  | {
      ok: true;
      actionId: string;
      requestId: string;
      envelope: EventEnvelope;
      context: Record<string, unknown>;
    };

const RCON_COMMAND_BY_ACTION: Record<EnforceActionType, 'AdminWarn' | 'AdminKick' | 'AdminBan'> = {
  warn: 'AdminWarn',
  kick: 'AdminKick',
  ban: 'AdminBan',
};

const MODERATION_EVENT_TYPE: Record<'ban' | 'kick' | 'warn' | 'unban', EventType> = {
  ban: 'moderation.ban',
  kick: 'moderation.kick',
  warn: 'moderation.warn',
  unban: 'moderation.unban',
};

/**
 * Enforces a warn/kick/ban through worker-rcon and, only once the command is
 * confirmed applied, records the `moderation_actions` ledger row and its
 * `events` row in one transaction, then publishes the EVT-1 envelope consumed
 * by discord-notify. A failed or timed-out RCON command never leaves a ledger
 * row behind — the caller gets `{ ok: false, outcome }` and nothing is
 * persisted. Once the command is applied, a failed stream publish is logged
 * rather than thrown: failing the request would invite the operator to retry
 * and apply the action a second time.
 *
 * @param app - The Fastify instance (`app.db`, `app.redis`).
 * @param input - The action to enforce. `input.identity` must resolve a
 *   target (`eosId` or `steamId64`) — this is a caller precondition, not a
 *   recoverable outcome, and violating it throws.
 * @returns `{ ok: false, outcome }` when the RCON command was not
 *   attempted or was rejected/timed out; `{ ok: true, actionId, requestId,
 *   envelope, context }` once enforcement is confirmed and persisted.
 */
export async function enforceModerationAction(
  app: FastifyInstance,
  input: EnforceModerationActionInput,
): Promise<EnforceModerationActionResult> {
  const banTarget = input.banTarget ?? 'auto';
  const target =
    input.actionType === 'ban' && banTarget === 'eos'
      ? input.identity.eosId
      : input.actionType === 'ban' && banTarget === 'steam'
        ? input.identity.steamId64
        : (input.identity.eosId ?? input.identity.steamId64);
  if (!target) {
    // Caller precondition, not a recoverable outcome: the bulk route checks
    // the requested identifier per target before calling, and the single-
    // action route refuses `target_identity_missing` players up front.
    throw new Error(
      `enforceModerationAction: identity lacks the requested ban target (${banTarget})`,
    );
  }

  const command = RCON_COMMAND_BY_ACTION[input.actionType];
  const args =
    input.actionType === 'ban' ? [target, input.banLength, input.reason] : [target, input.reason];

  const outcome = await sendRconCommandViaWorker(app.redis, {
    serverId: input.serverId,
    command,
    args,
    actorPlayerId: input.actorPlayerId,
  });
  if (!outcome.attempted || !outcome.ok) {
    return { ok: false, outcome };
  }

  const expiresAt = parseBanLengthToExpiry(input.banLength, new Date());
  const context: Record<string, unknown> = {
    ban_length: input.banLength,
    expires_at: expiresAt?.toISOString() ?? null,
    rcon_request_id: outcome.requestId,
    target,
    ban_target: input.actionType === 'ban' ? banTarget : undefined,
    source: input.source ?? 'player_card',
    ...input.extraContext,
  };

  const { actionId, envelope } = await app.db.transaction(async (tx) => {
    const [action] = await tx
      .insert(moderationActions)
      .values({
        playerId: input.playerId,
        serverId: input.serverId,
        actionType: input.actionType,
        authorPlayerId: input.actorPlayerId,
        reason: input.reason,
        context,
        reportId: input.reportId ?? null,
      })
      .returning({ id: moderationActions.id });
    if (!action) throw new Error('moderation action insert returned no row');

    const built = buildModerationEnvelope({
      actionId: action.id,
      actionType: input.actionType,
      actorPlayerId: input.actorPlayerId,
      actorName: input.actorName,
      playerId: input.playerId,
      player: input.identity,
      serverId: input.serverId,
      reportId: input.reportId ?? null,
      correlationId: input.correlationId,
      reason: input.reason,
      duration: input.actionType === 'ban' ? input.banLength : null,
    });
    await insertModerationEvent(tx, built);
    return { actionId: action.id, envelope: built };
  });
  await streamModerationEvent(app, input.serverId, envelope);

  return { ok: true, actionId, requestId: outcome.requestId, envelope, context };
}

/**
 * Marks every currently-active `ban`-type ledger row for `playerId`+
 * `serverId` as reverted. Squad appends a fresh `Banned:` line on each
 * `AdminBan` rather than replacing one, so a player can accumulate more than
 * one active ban row; an unban must clear all of them, not just the row the
 * operator clicked through, to match the row set actually removed from
 * `Bans.cfg` by {@link removeBanLines}.
 *
 * Rows that are already reverted are left untouched, so a repeated or
 * concurrent unban never overwrites who reverted a ban and when; the
 * `reverted_at IS NULL` predicate is re-checked under the row lock, so of two
 * concurrent calls only one claims a given row.
 *
 * @returns The ids of the rows this call marked reverted.
 */
export async function markBansReverted(
  app: FastifyInstance,
  params: { playerId: string; serverId: string; actorPlayerId: string },
): Promise<string[]> {
  const rows = await app.db
    .update(moderationActions)
    .set({ revertedAt: new Date(), revertedBy: params.actorPlayerId })
    .where(
      and(
        eq(moderationActions.playerId, params.playerId),
        eq(moderationActions.serverId, params.serverId),
        eq(moderationActions.actionType, 'ban'),
        isNull(moderationActions.revertedAt),
      ),
    )
    .returning({ id: moderationActions.id });
  return rows.map((row) => row.id);
}

/** Inputs of one EVT-1 `moderation.<action_type>` envelope. */
export interface ModerationEventParams {
  actionId: string;
  actionType: 'ban' | 'kick' | 'warn' | 'unban';
  actorPlayerId: string;
  actorName: string;
  playerId: string;
  player: PlayerIdentity;
  serverId: string;
  reportId: string | null;
  /** Envelope `correlation_id`; defaults to `reportId`. */
  correlationId?: string | null;
  reason: string;
  duration: string | null;
}

function buildModerationEnvelope(params: ModerationEventParams): EventEnvelope {
  const payload = moderationActionPayload.parse({
    moderation_action_id: params.actionId,
    action_type: params.actionType,
    player_id: params.playerId,
    steam_id64: params.player.steamId64,
    eos_id: params.player.eosId,
    name: params.player.name,
    reason: params.reason,
    duration: params.duration,
    actor_name: params.actorName,
    report_id: params.reportId,
  });
  return {
    event_id: uuidv7(),
    version: 1,
    type: MODERATION_EVENT_TYPE[params.actionType],
    server_id: params.serverId,
    ts: new Date().toISOString(),
    actor: { kind: 'user', id: params.actorPlayerId },
    correlation_id: params.correlationId ?? params.reportId,
    payload,
  };
}

/** Writes the envelope's `events` ledger row; `db` may be a transaction. */
async function insertModerationEvent(
  db: Pick<DatabaseClient, 'insert'>,
  envelope: EventEnvelope,
): Promise<void> {
  await db.insert(events).values({
    eventId: envelope.event_id,
    serverId: envelope.server_id,
    occurredAt: new Date(envelope.ts),
    kind: envelope.type,
    version: envelope.version,
    actorKind: envelope.actor?.kind ?? null,
    actorId: envelope.actor?.id ?? null,
    correlationId: envelope.correlation_id,
    payload: envelope.payload,
  });
}

/**
 * XADDs the envelope onto the per-server stream consumed by discord-notify.
 * Best-effort: it runs after the ledger rows are committed, so a Redis fault
 * is logged and swallowed — the `events` row stays the durable record.
 */
async function streamModerationEvent(
  app: FastifyInstance,
  serverId: string,
  envelope: EventEnvelope,
): Promise<void> {
  try {
    await app.redis.xadd(
      STREAM_NAME.eventsServer(serverId),
      'MAXLEN',
      '~',
      '10000',
      '*',
      'envelope',
      JSON.stringify(envelope),
    );
  } catch (err) {
    app.log.warn(
      { err: (err as Error).message, event_id: envelope.event_id, type: envelope.type },
      'moderation event stream publish failed; the events ledger row is committed',
    );
  }
}

/**
 * Persists a `moderation.<action_type>` row in the `events` ledger and
 * publishes its EVT-1 envelope onto the per-server Redis stream consumed by
 * discord-notify (DISCORD-2). The stream publish is best-effort (see
 * {@link streamModerationEvent}); only the ledger insert can throw.
 */
export async function publishModerationEvent(
  app: FastifyInstance,
  params: ModerationEventParams,
): Promise<EventEnvelope> {
  const envelope = buildModerationEnvelope(params);
  await insertModerationEvent(app.db, envelope);
  await streamModerationEvent(app, params.serverId, envelope);
  return envelope;
}
