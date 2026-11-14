import {
  classifyRconResult,
  parseRconStatusCache,
  RCON_COMMAND_DEADLINE_FIELD,
  RCON_COMMAND_SOURCE_FIELD,
  RCON_COMMAND_SOURCE_MAX_LENGTH,
  RCON_SQUAD_ACTION_COMMANDS,
  type RconActionOutcome,
  type RconQueueCommandName,
  type RconReplyCode,
  type RconReplyVerdict,
  rconCommandRequestSchema,
  rconCommandResultKey,
  rconCommandResultSchema,
  rconCommandStream,
  rconReplyOutcome,
  rconStatusKey,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import { v7 as uuidv7 } from 'uuid';

/**
 * What became of one command handed to worker-rcon.
 * - `attempted: false` — nothing was enqueued. `rcon_paused` means an operator paused the panel's
 *   RCON connection to the server (#194); `detail` is the ISO deadline. Commands are refused, never
 *   held, so none replays after the pause, and the direct fallbacks must not open a connection of
 *   their own either.
 * - `ok: true` — the game answered and the text is not a known rejection. `reply.verdict` is
 *   `accepted` and `outcome` is `confirmed` when the text is the captured success wording of the
 *   command (broadcast, the layer commands, end match, config reload); otherwise `unknown` and
 *   `unconfirmed` (kick, warn and ban have no captured success wording, so that is not proof the
 *   command took effect). The live squad actions are the
 *   exception: they keep a `rejected` reply (`outcome: 'rejected'`) here and read it through
 *   `classifySquadActionReply`, which adds the game's verified wording and the roster.
 * - `ok: false` — `timeout` and `worker_rejected` carry a `stage` (`not_sent`: provably never
 *   reached the game; `indeterminate`: it may have), `game_rejected` means the game answered with a
 *   known failure text (`code`, the text in `detail`).
 */
export type WorkerRconCommandOutcome =
  | {
      attempted: false;
      reason: 'worker_not_connected' | 'worker_unavailable' | 'rcon_paused';
      detail?: string;
    }
  | {
      attempted: true;
      ok: true;
      requestId: string;
      response: string;
      reply: RconReplyVerdict;
      outcome: RconActionOutcome;
      via: 'worker-rcon';
    }
  | {
      attempted: true;
      ok: false;
      requestId: string;
      reason: 'timeout' | 'worker_rejected';
      stage: 'not_sent' | 'indeterminate';
      detail?: string;
      via: 'worker-rcon';
    }
  | {
      attempted: true;
      ok: false;
      requestId: string;
      reason: 'game_rejected';
      code: RconReplyCode;
      detail: string;
      via: 'worker-rcon';
    };

const SQUAD_ACTION_COMMANDS: readonly RconQueueCommandName[] = RCON_SQUAD_ACTION_COMMANDS;

/** Growth of the result-poll delay per miss, and the cap relative to the first delay. */
const POLL_BACKOFF_FACTOR = 1.5;
const POLL_BACKOFF_CEILING = 2.5;

export interface SendRconCommandViaWorkerOptions {
  serverId: string;
  command: RconQueueCommandName;
  args?: string[];
  actorPlayerId?: string | null;
  requestId?: string;
  /**
   * Who sends the command (`api:<route>`), recorded in the RCON command journal (#185) through the
   * stream entry's `source` field; `api` when a caller names none.
   */
  source?: string;
  /**
   * The request to link the command to: its id is appended to `rconRequestIds`, which the audit
   * row of the request stores as `context.rcon_request_ids` (the join key to the command journal).
   */
  linkTo?: { rconRequestIds?: string[] };
  timeoutMs?: number;
  /** First delay between result polls (default 100 ms); later polls back off to 2.5x it. */
  pollIntervalMs?: number;
}

/**
 * Hands one whitelisted RCON command to worker-rcon over Redis and waits for
 * its result. Never throws on a Redis fault:
 * - before the command is enqueued (status check, XADD) a fault is
 *   `{ attempted: false, reason: 'worker_unavailable' }` — nothing was sent;
 * - after enqueue a failed result poll is `{ attempted: true, reason: 'timeout' }`
 *   with the fault in `detail`, because the worker may still run the command
 *   and the caller must not retry it through another path.
 */
export async function sendRconCommandViaWorker(
  redis: Redis,
  opts: SendRconCommandViaWorkerOptions,
): Promise<WorkerRconCommandOutcome> {
  let status: WorkerRconStatus;
  try {
    status = await readWorkerRconStatus(redis, opts.serverId);
  } catch (err) {
    return { attempted: false, reason: 'worker_unavailable', detail: (err as Error).message };
  }
  if (status.state === 'paused') {
    return {
      attempted: false,
      reason: 'rcon_paused',
      ...(status.until ? { detail: status.until } : {}),
    };
  }
  if (status.state !== 'connected') return { attempted: false, reason: 'worker_not_connected' };

  const enqueuedAt = Date.now();
  const timeoutMs = opts.timeoutMs ?? 4000;
  const request = rconCommandRequestSchema.parse({
    request_id: opts.requestId ?? uuidv7(),
    command: opts.command,
    args: opts.args ?? [],
    actor_player_id: opts.actorPlayerId ?? null,
    enqueued_at: new Date(enqueuedAt).toISOString(),
  });
  // The worker refuses to start the command once this wait is over, so a command
  // reported here as `timeout` cannot run later without an audit row or ledger
  // entry, nor run twice when the operator retries.
  const deadline = enqueuedAt + timeoutMs;
  try {
    if (opts.linkTo)
      opts.linkTo.rconRequestIds = [...(opts.linkTo.rconRequestIds ?? []), request.request_id];
    await redis.xadd(
      rconCommandStream(opts.serverId),
      'MAXLEN',
      '~',
      '500',
      '*',
      'request',
      JSON.stringify(request),
      RCON_COMMAND_DEADLINE_FIELD,
      new Date(deadline).toISOString(),
      RCON_COMMAND_SOURCE_FIELD,
      (opts.source ?? 'api').slice(0, RCON_COMMAND_SOURCE_MAX_LENGTH),
    );
  } catch (err) {
    return {
      attempted: false,
      reason: 'worker_unavailable',
      detail: (err as Error).message,
    };
  }

  const resultKey = rconCommandResultKey(request.request_id);
  // A result usually lands within a couple of round trips; the delay grows from the
  // first interval to POLL_BACKOFF_CEILING times it so a slow one is not ~40 GETs.
  let pollIntervalMs = opts.pollIntervalMs ?? 100;
  const maxPollIntervalMs = pollIntervalMs * POLL_BACKOFF_CEILING;
  let pollError: string | undefined;
  while (Date.now() <= deadline) {
    let raw: string | null;
    try {
      raw = await redis.get(resultKey);
    } catch (err) {
      pollError = (err as Error).message;
      raw = null;
    }
    if (raw) {
      await redis.del(resultKey).catch(() => undefined);
      let resultPayload: unknown;
      try {
        resultPayload = JSON.parse(raw);
      } catch (err) {
        return {
          attempted: true,
          ok: false,
          requestId: request.request_id,
          reason: 'worker_rejected',
          stage: 'indeterminate',
          detail: (err as Error).message,
          via: 'worker-rcon',
        };
      }
      const parsed = rconCommandResultSchema.safeParse(resultPayload);
      if (!parsed.success) {
        return {
          attempted: true,
          ok: false,
          requestId: request.request_id,
          reason: 'worker_rejected',
          stage: 'indeterminate',
          detail: parsed.error.message,
          via: 'worker-rcon',
        };
      }
      const outcome = classifyRconResult(parsed.data, opts.command);
      if (outcome.stage === 'replied') {
        const reply: RconReplyVerdict =
          outcome.verdict === 'rejected'
            ? { verdict: 'rejected', code: outcome.code }
            : { verdict: outcome.verdict };
        if (reply.verdict === 'rejected' && !SQUAD_ACTION_COMMANDS.includes(opts.command)) {
          return {
            attempted: true,
            ok: false,
            requestId: request.request_id,
            reason: 'game_rejected',
            code: reply.code,
            detail: outcome.reply,
            via: 'worker-rcon',
          };
        }
        return {
          attempted: true,
          ok: true,
          requestId: request.request_id,
          response: outcome.reply,
          reply,
          outcome: rconReplyOutcome(reply),
          via: 'worker-rcon',
        };
      }
      return {
        attempted: true,
        ok: false,
        requestId: request.request_id,
        reason: 'worker_rejected',
        stage: outcome.stage,
        detail: parsed.data.error,
        via: 'worker-rcon',
      };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(1, Math.min(pollIntervalMs, remaining))),
    );
    pollIntervalMs = Math.min(pollIntervalMs * POLL_BACKOFF_FACTOR, maxPollIntervalMs);
  }

  return {
    attempted: true,
    ok: false,
    requestId: request.request_id,
    reason: 'timeout',
    stage: 'indeterminate',
    ...(pollError === undefined ? {} : { detail: pollError }),
    via: 'worker-rcon',
  };
}

/** What `rcon:status:<id>` says about the worker's connection: its state and, while paused, the deadline. */
interface WorkerRconStatus {
  state: string | null;
  until?: string | undefined;
}

async function readWorkerRconStatus(redis: Redis, serverId: string): Promise<WorkerRconStatus> {
  const status = parseRconStatusCache(await redis.get(rconStatusKey(serverId)));
  if (!status) return { state: null };
  return {
    state: status.state ?? null,
    until: status.until,
  };
}
