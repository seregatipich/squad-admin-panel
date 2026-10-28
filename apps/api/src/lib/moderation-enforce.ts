import { type BanEnforcement, type DatabaseClient, resolveBanEnforcement } from '@squad/db';
import { events, moderationActions } from '@squad/db/schema';
import type { PermissionKey } from '@squad/shared-config';
import {
  type EventEnvelope,
  type EventType,
  isPlayerAbsentReply,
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
 * moderation surfaces (player card, live players).
 */

export type EnforceActionType = 'warn' | 'kick' | 'ban';

/**
 * What a `ban` binds to. `account`/`eos`/`steam` go through
 * `AdminBan`; `nick` and `ip` cannot be written to `Bans.cfg` at all, so they
 * are enforced as a `banned_name_rules`/`banned_ip_rules` row plus an
 * immediate AdminKick — the "до смены ника" / "до смены IP" bans. Ignored for
 * warn/kick.
 */
export const BAN_SUBJECTS = ['account', 'eos', 'steam', 'nick', 'ip'] as const;
export type BanSubject = (typeof BAN_SUBJECTS)[number];

/**
 * The catalog key a moderation action requires. These four keys are themselves
 * gated on the role's live-Squad `kick`/`ban` permission by
 * `derivePanelPermissions` (`lib/rbac.ts`), so checking them enforces exactly
 * that model — one permission model, read at the catalog level so the 403 can
 * name the specific key the caller is missing.
 *
 * A ban's key depends on its duration, which lives in the request body;
 * `config.permissions` is evaluated in an `onRequest` hook before the body is
 * parsed (`plugins/auth.ts`), so every route checks it in the handler.
 *
 * @param actionType - The requested action.
 * @param banLength - The raw `ban_length` of the request; `'0'` is permanent.
 * @param banSubject - What the ban binds to; `account` for a single player.
 * @returns `mod:warn`, `mod:kick`, `mod:ban_temp` or `mod:ban_perm`.
 */
export function requiredModerationPermission(
  actionType: EnforceActionType,
  banLength: string,
  banSubject: BanSubject,
): PermissionKey {
  if (actionType === 'warn') return 'mod:warn';
  if (actionType === 'kick') return 'mod:kick';
  // Rule bans (nick/ip) only ever kick — the weakest enforcement — so the
  // temp-ban key gates them even though the rule itself has no expiry.
  if (banSubject === 'nick' || banSubject === 'ip') return 'mod:ban_temp';
  if (parseBanLengthToExpiry(banLength, new Date()) === null) return 'mod:ban_perm';
  return 'mod:ban_temp';
}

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
type ModerationActionSource = 'player_card' | 'live_players' | 'external_ban';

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
   * Which identifier `AdminBan` receives: `auto` keeps the eos-first fallback,
   * `eos`/`steam` force one side. Ignored for warn/kick. A requested target the
   * player lacks fails as `rcon_failed` before any RCON send.
   */
  banTarget?: 'auto' | 'eos' | 'steam';
  /**
   * How a ban reaches the game on this server (`resolveBanEnforcement`). A caller that enforces
   * many bans on one server resolves it once and passes it in; omitted, it is resolved here.
   * Ignored for warn/kick.
   */
  banEnforcement?: BanEnforcement;
  actorPlayerId: string;
  actorName: string;
  source?: ModerationActionSource;
  /** Extra `context` jsonb keys the caller wants recorded (e.g. `external_ban_id`). */
  extraContext?: Record<string, unknown>;
  /** The EVT-1 envelope's `correlation_id`; is `null` when omitted. */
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

/** Longest slice of the game's reply kept in a ledger row's context. */
const RCON_REPLY_CONTEXT_MAX_CHARS = 200;

/**
 * Enforces a warn/kick/ban through worker-rcon and, once the game has answered
 * without a known rejection, records the `moderation_actions` ledger row and its
 * `events` row in one transaction, then publishes the EVT-1 envelope consumed
 * by discord-notify. A failed, timed-out or game-rejected RCON command (for
 * example "player not found") never leaves a ledger row behind — the caller
 * gets `{ ok: false, outcome }` and nothing is persisted. The game's success
 * wording was never observed, so an unrecognised reply is recorded as
 * `reply_verdict: 'unknown'` and `reply_outcome: 'unconfirmed'` (with the capped reply text) in
 * the ledger context instead of being claimed as confirmed. The ledger write is retried on a
 * database fault (the game cannot take the action back); if every attempt fails it logs the
 * unrecorded action and throws. A ban is confirmed later, when
 * `worker-log-ingest` reads the game's `Banned player` line and ties it to the row. Once the command is applied, a failed stream publish is logged
 * rather than thrown: failing the request would invite the operator to retry
 * and apply the action a second time.
 *
 * A ban on a server that pulls the panel's ban list (`bans_via_remote_list` on, and a token bound
 * to the server fetched recently) sends `AdminKick` instead of `AdminBan`: the game bans the
 * player at its next list fetch, `worker-log-ingest` kicks a reconnecting player until then, and
 * the ledger row records `context.enforced_via = 'remote_list'`. A player who is not on the server
 * makes that kick answer `Unable to find player ...`; the ban still succeeds (the list enforces it
 * at match start and at join). That row has no `reply_verdict` and no `reply_outcome` (the
 * command that was sent had nothing to do, so neither word describes the ban); the kick's own
 * answer is recorded as `kick_reply_verdict = 'rejected'`, `kick_reply_code = 'player_not_found'`
 * and the capped `rcon_reply`. Every other ban records `enforced_via = 'bans_cfg'`.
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
    // Caller precondition: callers refuse targets without an identity up front.
    throw new Error(
      `enforceModerationAction: identity lacks the requested ban target (${banTarget})`,
    );
  }

  // A ban normally goes out as `AdminBan`, which the game writes to Bans.cfg. On a server that
  // pulls the panel's ban list (opt-in, see `resolveBanEnforcement`) the ban is the ledger row
  // plus the published list, and the game is only told to kick the player now: no file line the
  // panel would have to remove again.
  const enforcedVia =
    input.actionType === 'ban'
      ? (input.banEnforcement ?? (await resolveBanEnforcement(app.db, input.serverId, new Date())))
      : null;
  const command =
    enforcedVia === 'remote_list' ? 'AdminKick' : RCON_COMMAND_BY_ACTION[input.actionType];
  const args =
    input.actionType === 'ban' && enforcedVia !== 'remote_list'
      ? [target, input.banLength, input.reason]
      : [target, input.reason];

  const outcome = await sendRconCommandViaWorker(app.redis, {
    source: 'api:moderation',
    serverId: input.serverId,
    command,
    args,
    actorPlayerId: input.actorPlayerId,
  });
  if (!outcome.attempted) return { ok: false, outcome };
  // The list enforces a ban at match start and at join, so the kick has nothing to do for a
  // player who is not on the server: the game answers `Unable to find player ...` and the ban
  // stands as a ledger row plus a list entry. `Player Id is incorrect` carries the same code but
  // means the id itself is malformed: nothing would be enforced, so that one still fails.
  const kickFoundNoPlayer =
    enforcedVia === 'remote_list' &&
    !outcome.ok &&
    outcome.reason === 'game_rejected' &&
    outcome.code === 'player_not_found' &&
    isPlayerAbsentReply(outcome.detail);
  if (!outcome.ok && !kickFoundNoPlayer) return { ok: false, outcome };
  const replyContext = outcome.ok
    ? {
        reply_verdict: outcome.reply.verdict,
        reply_outcome: outcome.outcome,
        ...(outcome.response
          ? { rcon_reply: outcome.response.slice(0, RCON_REPLY_CONTEXT_MAX_CHARS) }
          : {}),
      }
    : {
        kick_reply_verdict: 'rejected',
        kick_reply_code: 'player_not_found',
        ...('detail' in outcome
          ? { rcon_reply: outcome.detail.slice(0, RCON_REPLY_CONTEXT_MAX_CHARS) }
          : {}),
      };

  const expiresAt = parseBanLengthToExpiry(input.banLength, new Date());
  const context: Record<string, unknown> = {
    ban_length: input.banLength,
    expires_at: expiresAt?.toISOString() ?? null,
    rcon_request_id: outcome.requestId,
    ...replyContext,
    target,
    ban_target: input.actionType === 'ban' ? banTarget : undefined,
    enforced_via: enforcedVia ?? undefined,
    source: input.source ?? 'player_card',
    ...input.extraContext,
  };

  const recordLedger = () =>
    app.db.transaction(async (tx) => {
      const [action] = await tx
        .insert(moderationActions)
        .values({
          playerId: input.playerId,
          serverId: input.serverId,
          actionType: input.actionType,
          authorPlayerId: input.actorPlayerId,
          reason: input.reason,
          context,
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
        correlationId: input.correlationId,
        reason: input.reason,
        duration: input.actionType === 'ban' ? input.banLength : null,
      });
      await insertModerationEvent(tx, built);
      return { actionId: action.id, envelope: built };
    });
  const { actionId, envelope } = await recordLedgerAfterRcon(
    app,
    input,
    outcome.requestId,
    recordLedger,
  );
  await streamModerationEvent(app, input.serverId, envelope);

  return { ok: true, actionId, requestId: outcome.requestId, envelope, context };
}

/** Attempts at writing the ledger rows of an action the game has already applied. */
const LEDGER_WRITE_ATTEMPTS = 3;
const LEDGER_WRITE_RETRY_DELAY_MS = 200;

/**
 * Runs the ledger write that follows an applied RCON command. The game cannot be told to undo the
 * action, so a transient database fault is retried instead of surfacing as a failed request that
 * leaves a ban in the game with no `moderation_actions` row. When every attempt fails, the action
 * that now exists only in the game is logged with the identifiers needed to record it by hand,
 * and the last error is rethrown.
 */
async function recordLedgerAfterRcon<T>(
  app: FastifyInstance,
  input: EnforceModerationActionInput,
  rconRequestId: string,
  write: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await write();
    } catch (err) {
      if (attempt < LEDGER_WRITE_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, LEDGER_WRITE_RETRY_DELAY_MS * attempt));
        continue;
      }
      app.log.error(
        {
          err: (err as Error).message,
          server_id: input.serverId,
          player_id: input.playerId,
          action_type: input.actionType,
          rcon_request_id: rconRequestId,
        },
        'moderation action applied in game but its ledger row could not be written',
      );
      throw err;
    }
  }
}

/**
 * Marks every currently-active `ban`-type ledger row for `playerId`+`serverId`
 * as reverted. Squad appends a fresh `Banned:` line on each `AdminBan`, so a
 * player can accumulate several active ban rows; an unban must clear all of
 * them to match the lines {@link removeBanLines} removes from `Bans.cfg`.
 *
 * Already-reverted rows are untouched, and `reverted_at IS NULL` is re-checked
 * under the row lock, so concurrent unbans never overwrite who reverted a ban.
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
  /** Envelope `correlation_id`; `null` when omitted. */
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
  });
  return {
    event_id: uuidv7(),
    version: 1,
    type: MODERATION_EVENT_TYPE[params.actionType],
    server_id: params.serverId,
    ts: new Date().toISOString(),
    actor: { kind: 'user', id: params.actorPlayerId },
    correlation_id: params.correlationId ?? null,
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
 * is logged and swallowed.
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
 * Persists a `moderation.<action_type>` row in the `events` ledger and publishes
 * its EVT-1 envelope to the per-server Redis stream. The publish is best-effort
 * (see {@link streamModerationEvent}); only the ledger insert can throw.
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
