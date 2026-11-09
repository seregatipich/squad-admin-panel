import {
  type EnqueuedRconCommand,
  enqueueRconCommand,
  RCON_COMMAND_EXPIRED_ERROR,
  type RconCommandResult,
  type RconCommandStreamWriter,
  type RconQueueCommandName,
  rconCommandResultKey,
  rconCommandResultSchema,
} from './rcon-commands.js';

/**
 * How the panel reads what became of an RCON command. worker-rcon's `ok` only says the socket
 * delivered a reply; this module separates the three things producers need to tell apart:
 * the command never reached the game (`not_sent`), it may have (`indeterminate`), or the game
 * answered (`replied`, with a verdict on the text). See issues #182 and #192.
 */

/** Stable code of a reply the game is known to answer a failed command with. */
export type RconReplyCode =
  | 'squad_not_found'
  | 'player_not_found'
  | 'bad_arguments'
  | 'layer_not_found'
  | 'unsupported_command';

/**
 * Verdict on the text the game answered with. `accepted` exists only for the commands whose
 * success wording was captured on Training (see {@link ACCEPTED_REPLIES}); `unknown` is never
 * evidence that the command took effect.
 */
export type RconReplyVerdict =
  | { verdict: 'accepted' }
  | { verdict: 'rejected'; code: RconReplyCode }
  | { verdict: 'unknown' };

/**
 * Failure texts captured on Training (`packages/shared-types/test/fixtures/rcon-operator-replies.json`
 * and `apps/api/test/fixtures/squad-action-replies.json`). Every pattern is anchored to the start
 * of a line, with the game's optional `ERROR:` / `Error:` prefix, so a reply that merely echoes
 * operator text (a broadcast, a player name such as "Could not find player") in the middle of a
 * line cannot flip the verdict.
 */
const REJECTED_REPLIES: ReadonlyArray<readonly [RegExp, RconReplyCode]> = [
  [/^\s*(?:error:\s*)?Indexed Squad not found/im, 'squad_not_found'],
  [
    /^\s*(?:error:\s*)?(?:Unable to find player|Player Id is incorrect|Could not find player)/im,
    'player_not_found',
  ],
  [/^\s*(?:error:\s*)?(?:Unable to parse argument|Missing argument)/im, 'bad_arguments'],
  [
    /^\s*(?:error:\s*)?Unable to (?:set next|change) layer\s*:\s*layer Not Found/im,
    'layer_not_found',
  ],
  [/^\s*(?:error:\s*)?\S+ is not a valid admin command/im, 'unsupported_command'],
];

/**
 * Success wording of the commands whose reply was captured on Training (game v10.6.3, fixture
 * `rcon-operator-replies.json`). Anchored like the rejections; a rejection always wins. Kick, warn
 * and ban are absent on purpose: no success reply of them was captured yet (it needs a connected
 * player), so they stay `unknown`. The patterns do not bind the reply to the arguments sent.
 */
const ACCEPTED_REPLIES: Readonly<Partial<Record<RconQueueCommandName, RegExp>>> = {
  AdminBroadcast: /^\s*Message broadcasted <.*>\s*$/m,
  AdminChangeLayer: /^\s*Change layer to \S+/m,
  AdminEndMatch: /^\s*Match ended\s*$/m,
  AdminReloadServerConfig: /^\s*Reloading server config\.\.\.\s*$/m,
  AdminSetNextLayer: /^\s*Set next layer to \S+/m,
};

const PLAYER_ABSENT_REPLY = /^\s*(?:error:\s*)?Unable to find player/im;

/**
 * Whether the game answered that no player with the given name or id is on the server
 * (`Unable to find player ...`). Narrower than the `player_not_found` code, which also covers
 * `Player Id is incorrect` (a malformed id, an argument defect of the caller) and
 * `Could not find player`: only this wording says the id was well formed and the player is simply
 * not connected.
 *
 * @param reply - The game's reply text, e.g. the `detail` of a `game_rejected` outcome.
 */
export function isPlayerAbsentReply(reply: string): boolean {
  return PLAYER_ABSENT_REPLY.test(reply);
}

/**
 * Reads the text the game answered an RCON command with.
 *
 * @param reply - The `response` worker-rcon stored for the command.
 * @param command - The command that was sent. Without it only rejections are recognised.
 * @returns `rejected` with a stable code for a known failure text, `accepted` when the reply is
 *   the captured success wording of `command`, otherwise `unknown`.
 */
export function classifyRconReply(reply: string, command?: RconQueueCommandName): RconReplyVerdict {
  for (const [pattern, code] of REJECTED_REPLIES) {
    if (pattern.test(reply)) return { verdict: 'rejected', code };
  }
  if (command !== undefined && ACCEPTED_REPLIES[command]?.test(reply)) {
    return { verdict: 'accepted' };
  }
  return { verdict: 'unknown' };
}

/**
 * What the panel claims about a command the game answered.
 * - `confirmed`: the game said it did it in its own, verified wording, or an independent signal
 *   (the roster, the game log) shows the effect. The three squad actions and the commands in
 *   {@link ACCEPTED_REPLIES} earn it.
 * - `unconfirmed`: the game answered without a known rejection and without wording the panel has
 *   verified. The command may have run, so a caller must not repeat a command that is not
 *   idempotent on this evidence alone.
 * - `rejected`: the game refused (a known failure text).
 */
export type RconActionOutcome = 'confirmed' | 'unconfirmed' | 'rejected';

/**
 * Outcome of a reply read on its own. Kick, ban and warn have no captured success wording (it
 * needs a connected player), so a reply of theirs that is no known rejection is `unconfirmed`,
 * never `confirmed` and never a failure. The squad actions add their own verified wording and the
 * roster on top of this (`apps/api/src/lib/squad-actions.ts`); a ban is confirmed later, by the
 * game's `ADMIN COMMAND: ... Banned player` log line tied to its ledger row.
 *
 * @param reply - From {@link classifyRconReply}, called with the command that was sent.
 */
export function rconReplyOutcome(reply: RconReplyVerdict): RconActionOutcome {
  switch (reply.verdict) {
    case 'accepted':
      return 'confirmed';
    case 'rejected':
      return 'rejected';
    case 'unknown':
      return 'unconfirmed';
  }
}

/** Why a command provably never reached the game. */
export type RconNotSentReason = 'stale' | 'expired' | 'not_connected' | 'invalid_request';

/** Why the panel cannot tell whether the game saw the command. */
export type RconIndeterminateReason =
  | 'exec_timeout'
  | 'socket_closed'
  | 'client_closed'
  | 'result_timeout'
  | 'result_unreadable';

/** What became of one command, derived from worker-rcon's stored result. */
export type RconOutcome =
  | { stage: 'not_sent'; reason: RconNotSentReason }
  | { stage: 'indeterminate'; reason: RconIndeterminateReason }
  | ({ stage: 'replied'; reply: string } & RconReplyVerdict);

/** Error text worker-rcon stores for a command dropped for its age. */
export const RCON_STALE_ERROR = 'stale';

/**
 * Error strings `RconClient` raises once a command is on the wire, or may be: the game can have
 * run the command. Anything else the worker stores as an `error` was thrown before the write
 * (argument validation, a missing or closed client, `stale`, `expired`).
 */
const INDETERMINATE_ERRORS: ReadonlyArray<readonly [string, RconIndeterminateReason]> = [
  ['rcon exec timeout', 'exec_timeout'],
  ['rcon socket closed', 'socket_closed'],
  ['rcon closed', 'client_closed'],
];

/**
 * Maps worker-rcon's stored result to an {@link RconOutcome}.
 *
 * An error text the client is known to raise after the write is `indeterminate`; the worker's own
 * drop reasons and a missing or closed client are `not_sent`; any other error came from argument
 * validation before the command could be built, which is `not_sent` as well.
 *
 * @param result - The parsed `rcon:command-result:<id>` payload.
 * @param command - The command that was sent, to recognise its captured success wording.
 */
export function classifyRconResult(
  result: Pick<RconCommandResult, 'ok' | 'response' | 'error'>,
  command?: RconQueueCommandName,
): RconOutcome {
  if (result.ok) {
    return {
      stage: 'replied',
      reply: result.response ?? '',
      ...classifyRconReply(result.response ?? '', command),
    };
  }
  const error = result.error ?? '';
  if (error === RCON_STALE_ERROR) return { stage: 'not_sent', reason: 'stale' };
  if (error === RCON_COMMAND_EXPIRED_ERROR) return { stage: 'not_sent', reason: 'expired' };
  if (error === 'rcon not connected' || error === 'rcon client closed') {
    return { stage: 'not_sent', reason: 'not_connected' };
  }
  for (const [prefix, reason] of INDETERMINATE_ERRORS) {
    if (error.startsWith(prefix)) return { stage: 'indeterminate', reason };
  }
  return { stage: 'not_sent', reason: 'invalid_request' };
}

/**
 * Whether repeating a command that already reached the game is harmless.
 * - `safe_repeat`: a second run only repeats a visible effect (another warn, kick or broadcast).
 * - `never_repeat`: a second run changes state again (a ban line is appended each time, a layer
 *   change restarts the match, a team change flips the player back).
 *
 * Producers retry only a `not_sent` command; this table decides whether an `indeterminate` one may
 * be retried as well. A `Record` over every queue command, so a new command is a compile error here.
 */
export const RCON_COMMAND_REPEAT_POLICY: Readonly<
  Record<RconQueueCommandName, 'safe_repeat' | 'never_repeat'>
> = {
  AdminBan: 'never_repeat',
  AdminBroadcast: 'safe_repeat',
  AdminChangeLayer: 'never_repeat',
  AdminDisbandSquad: 'never_repeat',
  AdminEndMatch: 'never_repeat',
  AdminForceTeamChangeById: 'never_repeat',
  AdminKick: 'safe_repeat',
  AdminReloadServerConfig: 'safe_repeat',
  AdminRemovePlayerFromSquadById: 'never_repeat',
  AdminSetNextLayer: 'safe_repeat',
  AdminWarn: 'safe_repeat',
};

/**
 * Request id of the `attempt`-th retry of `requestId`. A retry is a new command with its own
 * done marker, so the original id stays claimed and the at-most-once guarantee per id holds.
 */
export function rconRetryRequestId(requestId: string, attempt: number): string {
  return `${requestId}#${attempt}`;
}

/** The one Redis method {@link awaitRconCommandResult} needs; satisfied by an ioredis client. */
export interface RconResultReader {
  get(key: string): Promise<string | null>;
}

/** Result of waiting for a stored command result. */
export type AwaitedRconResult =
  | { status: 'result'; result: RconCommandResult }
  | { status: 'timeout' }
  | { status: 'unreadable' };

export interface AwaitRconCommandResultOptions {
  /** How long to wait for the result to appear. */
  timeoutMs: number;
  /** Delay between polls (default 100 ms). */
  pollIntervalMs?: number;
}

/**
 * Polls `rcon:command-result:<requestId>` until worker-rcon has stored a result or `timeoutMs`
 * passes. Does not delete the key (it expires on its own), so it is safe next to the API reader.
 * A Redis fault during a poll counts as "not there yet".
 *
 * @returns the parsed result, `timeout` when none appeared, or `unreadable` for a malformed payload.
 */
export async function awaitRconCommandResult(
  redis: RconResultReader,
  requestId: string,
  opts: AwaitRconCommandResultOptions,
): Promise<AwaitedRconResult> {
  const key = rconCommandResultKey(requestId);
  const pollIntervalMs = opts.pollIntervalMs ?? 100;
  const deadline = Date.now() + opts.timeoutMs;
  while (true) {
    const raw = await redis.get(key).catch(() => null);
    if (raw) {
      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        return { status: 'unreadable' };
      }
      const parsed = rconCommandResultSchema.safeParse(payload);
      return parsed.success ? { status: 'result', result: parsed.data } : { status: 'unreadable' };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) return { status: 'timeout' };
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(1, Math.min(pollIntervalMs, remaining))),
    );
  }
}

/** How a fire-and-forget producer ended up with one command; see {@link dispatchRconCommand}. */
export type RconDispatchOutcome =
  | { status: 'enqueue_failed'; error: string }
  /** Queued, but no readable result appeared in time; the command may still run. */
  | { status: 'pending'; requestId: string; attempts: number }
  | { status: 'done'; requestId: string; attempts: number; outcome: RconOutcome };

export interface DispatchRconCommandOptions {
  /** Request id of the first attempt (random when omitted); a retry uses {@link rconRetryRequestId}. */
  requestId?: string;
  /** How long to wait for each attempt's result (default 3 s). */
  waitMs?: number;
  /** Delay between result polls (default 100 ms). */
  pollIntervalMs?: number;
  /** Retry budget for an attempt that provably never reached the game (default 1). */
  maxRetries?: number;
}

/**
 * Queues an operator command for worker-rcon, waits for the result and retries when the command
 * provably never reached the game.
 *
 * Only a `not_sent` outcome of a `safe_repeat` command ({@link RCON_COMMAND_REPEAT_POLICY}) is
 * retried, under a derived request id so the original id's done marker stays in force and no
 * command can run twice. A command whose result is `indeterminate`, `replied` or missing is never
 * re-sent. Never throws: a Redis fault while queueing is `enqueue_failed`.
 *
 * @param redis - Anything with the ioredis `xadd` and `get` signatures.
 * @param serverId - Target server id.
 * @param input - Command, arguments and optional attributed player.
 */
export async function dispatchRconCommand(
  redis: RconCommandStreamWriter & RconResultReader,
  serverId: string,
  input: EnqueuedRconCommand,
  opts: DispatchRconCommandOptions = {},
): Promise<RconDispatchOutcome> {
  const firstRequestId = opts.requestId ?? globalThis.crypto.randomUUID();
  const maxRetries = opts.maxRetries ?? 1;
  const retryable = RCON_COMMAND_REPEAT_POLICY[input.command] === 'safe_repeat';
  for (let attempt = 0; ; attempt++) {
    const requestId = attempt === 0 ? firstRequestId : rconRetryRequestId(firstRequestId, attempt);
    try {
      await enqueueRconCommand(redis, serverId, input, requestId);
    } catch (err) {
      return { status: 'enqueue_failed', error: (err as Error).message };
    }
    const awaited = await awaitRconCommandResult(redis, requestId, {
      timeoutMs: opts.waitMs ?? 3_000,
      ...(opts.pollIntervalMs === undefined ? {} : { pollIntervalMs: opts.pollIntervalMs }),
    }).catch((): AwaitedRconResult => ({ status: 'timeout' }));
    if (awaited.status !== 'result') {
      return { status: 'pending', requestId, attempts: attempt + 1 };
    }
    const outcome = classifyRconResult(awaited.result, input.command);
    const neverReachedGame = outcome.stage === 'not_sent' && outcome.reason !== 'invalid_request';
    if (neverReachedGame && retryable && attempt < maxRetries) continue;
    return { status: 'done', requestId, attempts: attempt + 1, outcome };
  }
}

/** One word for what {@link dispatchRconCommand} ended with, for ledger rows and logs. */
export type RconDispatchLabel =
  | 'enqueue_failed'
  | 'pending'
  | 'not_sent'
  | 'indeterminate'
  | 'rejected'
  | 'replied';

/**
 * Summarises a dispatch: `rejected` is a known game rejection, `replied` any other answer
 * (the game's success wording is unobserved, so it is not called accepted), `pending` a command
 * still in flight when the wait ended.
 */
export function summarizeRconDispatch(dispatch: RconDispatchOutcome): RconDispatchLabel {
  if (dispatch.status !== 'done') return dispatch.status;
  const { outcome } = dispatch;
  if (outcome.stage !== 'replied') return outcome.stage;
  return outcome.verdict === 'rejected' ? 'rejected' : 'replied';
}

/**
 * Whether a dispatch ended with a command the game did not take: dropped before it (`not_sent`),
 * refused by it (`rejected`) or never queued (`enqueue_failed`). `pending` and `indeterminate`
 * are not undelivered: the command may still run or may have run. A producer that records
 * "done" for a command (a run row, a reply marker) records failure instead when this is true.
 *
 * @param label - From {@link summarizeRconDispatch}.
 */
export function isRconDispatchUndelivered(label: RconDispatchLabel): boolean {
  return label === 'not_sent' || label === 'rejected' || label === 'enqueue_failed';
}

/**
 * Whether sending a command again later can succeed after `dispatch` ended undelivered: a Redis
 * fault while queueing, or a command worker-rcon dropped before the game (`stale`, `expired`,
 * `not_connected`). A game rejection (`Unable to parse argument`, a missing player) and an
 * `invalid_request` repeat identically, so repeating them only produces the same failure.
 *
 * @param dispatch - The dispatch to judge; only meaningful when its label is undelivered.
 */
export function isRconDispatchRetryable(dispatch: RconDispatchOutcome): boolean {
  if (dispatch.status === 'enqueue_failed') return true;
  if (dispatch.status !== 'done') return false;
  const { outcome } = dispatch;
  return outcome.stage === 'not_sent' && outcome.reason !== 'invalid_request';
}

/**
 * Thrown by {@link assertRconDispatchDelivered} for a command the game did not take. `retryable`
 * tells a producer whether a later attempt can behave differently ({@link isRconDispatchRetryable}).
 */
export class RconNotDeliveredError extends Error {
  readonly label: RconDispatchLabel;
  readonly retryable: boolean;

  constructor(label: RconDispatchLabel, retryable: boolean) {
    super(`rcon command not delivered: ${label}`);
    this.name = 'RconNotDeliveredError';
    this.label = label;
    this.retryable = retryable;
  }
}

/**
 * Throws {@link RconNotDeliveredError} when `dispatch` ended with a command the game did not take
 * ({@link isRconDispatchUndelivered}); returns for an answered, `indeterminate` or `pending`
 * command, none of which is a failure.
 *
 * @param dispatch - From {@link dispatchRconCommand}.
 */
export function assertRconDispatchDelivered(dispatch: RconDispatchOutcome): void {
  const label = summarizeRconDispatch(dispatch);
  if (isRconDispatchUndelivered(label)) {
    throw new RconNotDeliveredError(label, isRconDispatchRetryable(dispatch));
  }
}
