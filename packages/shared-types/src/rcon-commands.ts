import { z } from 'zod';

export const RCON_COMMAND_STREAM_PREFIX = 'rcon:commands:';
export const RCON_COMMAND_GROUP = 'worker-rcon:commands:v1';
export const RCON_COMMAND_RESULT_PREFIX = 'rcon:command-result:';
/**
 * Dedup marker kept apart from the result key: the API deletes `rcon:command-result:<id>` as soon
 * as it reads it, so that key alone cannot tell a later `XAUTOCLAIM` redelivery (or a retry reusing
 * the same `request_id`) that the command already ran. Written once alongside every result with a
 * long TTL the API never touches.
 */
export const RCON_COMMAND_DONE_PREFIX = 'rcon:command-done:';
/**
 * Optional stream-entry field (next to `request`) holding an ISO-8601 instant after which
 * worker-rcon must not execute the command: it acknowledges the entry and stores an `expired`
 * result instead. A producer that stops waiting sets it to the end of its wait, so a command
 * reported as timed out cannot run later unaudited. It lives outside the strict `request` JSON
 * so older workers still parse the request.
 */
export const RCON_COMMAND_DEADLINE_FIELD = 'deadline_at';
/**
 * Optional stream-entry field (next to `request`) naming who sent the command, for the RCON command
 * journal (#185): `api:<route>` or `worker:<component>`. It lives outside the strict `request` JSON
 * for the same reason as {@link RCON_COMMAND_DEADLINE_FIELD}: a worker of the previous release
 * ignores a field it does not read, but rejects an unknown key inside the request. An entry without
 * it is journalled as `legacy`.
 */
export const RCON_COMMAND_SOURCE_FIELD = 'source';
/** Longest source the journal keeps; a longer one is cut. */
export const RCON_COMMAND_SOURCE_MAX_LENGTH = 100;
/**
 * Redis stream the RCON command journal rows travel on, from `worker-rcon`'s client to the flusher
 * that inserts them into `rcon_command_journal`. Capped at {@link RCON_JOURNAL_STREAM_MAXLEN}.
 */
export const RCON_JOURNAL_STREAM = 'rcon:journal';
/** Approximate cap (`MAXLEN ~`) on {@link RCON_JOURNAL_STREAM}: the backlog a database outage may build. */
export const RCON_JOURNAL_STREAM_MAXLEN = 100_000;
export const RCON_COMMAND_EXPIRED_ERROR = 'expired';

export const RCON_OPERATOR_COMMANDS = [
  'AdminBan',
  'AdminBroadcast',
  'AdminChangeLayer',
  'AdminEndMatch',
  'AdminKick',
  'AdminReloadServerConfig',
  'AdminSetNextLayer',
  'AdminWarn',
] as const;

export const rconOperatorCommandNameSchema = z.enum(RCON_OPERATOR_COMMANDS);
export type RconOperatorCommandName = z.infer<typeof rconOperatorCommandNameSchema>;

/**
 * Live-roster commands that only a panel operator's own click may send. They are queued like the
 * operator commands but are not in {@link RCON_OPERATOR_COMMANDS}, so automation rules, scheduled
 * tasks and chat commands (which are typed over that list) can never plan them.
 *
 * Syntax as `ShowCommandInfo` reports it on game v10.6.2; the success replies of all three were
 * observed on Training, by RCON and through the panel (docs/operations/remote-lists.md) and are
 * read by `classifySquadActionReply` (apps/api/src/lib/squad-actions.ts):
 * - `AdminForceTeamChangeById <PlayerId>` "changes a player's team" and takes no target team, so the
 *   panel treats it as a flip. One call moves the player to the other team (verified); that a
 *   repeat moves the player back is not verified.
 * - `AdminDisbandSquad <TeamNumber 1|2> <SquadIndex>`.
 * - `AdminRemovePlayerFromSquadById <PlayerId>`.
 */
export const RCON_SQUAD_ACTION_COMMANDS = [
  'AdminDisbandSquad',
  'AdminForceTeamChangeById',
  'AdminRemovePlayerFromSquadById',
] as const;

/** Every command worker-rcon's queue accepts: the operator commands plus the squad actions. */
export const RCON_QUEUE_COMMANDS = [
  ...RCON_OPERATOR_COMMANDS,
  ...RCON_SQUAD_ACTION_COMMANDS,
] as const;
export const rconQueueCommandNameSchema = z.enum(RCON_QUEUE_COMMANDS);
export type RconQueueCommandName = z.infer<typeof rconQueueCommandNameSchema>;

/**
 * Exact argument count worker-rcon's `buildOperatorCommand`
 * (apps/workers/src/rcon/commands.ts) demands for each operator command; any
 * other count is rejected there. Producers that persist a command for later
 * dispatch (automation rules) validate against this at save time so a rule can
 * never enqueue a command the worker is bound to refuse.
 */
export const RCON_OPERATOR_COMMAND_ARG_COUNTS: Readonly<Record<RconOperatorCommandName, number>> = {
  AdminBan: 3,
  AdminBroadcast: 1,
  AdminChangeLayer: 1,
  AdminEndMatch: 0,
  AdminKick: 2,
  AdminReloadServerConfig: 0,
  AdminSetNextLayer: 1,
  AdminWarn: 2,
};

/**
 * Shape of the Squad layer id that `AdminChangeLayer` / `AdminSetNextLayer` take (`Kohat_RAAS_v2`,
 * `JensensRange_ADF-PLAAGF`): one token of letters, digits, `_` and `-`, never a display name with
 * spaces. Shared by worker-rcon's `buildOperatorCommand` and the automation-rule validation, so a
 * stored rule cannot fail only when it runs.
 */
export const RCON_LAYER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const RCON_ARG_MAX_LENGTH = 1024;
export const RCON_ARGS_MAX_COUNT = 8;

export const rconCommandRequestSchema = z.strictObject({
  request_id: z.string().min(1).max(128),
  command: rconQueueCommandNameSchema,
  args: z.array(z.string().max(RCON_ARG_MAX_LENGTH)).max(RCON_ARGS_MAX_COUNT).default([]),
  actor_player_id: z.string().min(1).max(64).nullable().optional(),
  enqueued_at: z.iso.datetime().optional(),
});
export type RconCommandRequest = z.infer<typeof rconCommandRequestSchema>;

export const rconCommandResultSchema = z.strictObject({
  ok: z.boolean(),
  server_id: z.string().min(1),
  request_id: z.string().min(1).max(128),
  command: rconQueueCommandNameSchema.optional(),
  response: z.string().optional(),
  error: z.string().optional(),
  completed_at: z.iso.datetime(),
  duration_ms: z.number().int().nonnegative(),
});
export type RconCommandResult = z.infer<typeof rconCommandResultSchema>;

export function rconCommandStream(serverId: string): string {
  return `${RCON_COMMAND_STREAM_PREFIX}${serverId}`;
}

export function rconCommandResultKey(requestId: string): string {
  return `${RCON_COMMAND_RESULT_PREFIX}${requestId}`;
}

export function rconCommandDoneKey(requestId: string): string {
  return `${RCON_COMMAND_DONE_PREFIX}${requestId}`;
}

/**
 * Approximate cap (`MAXLEN ~`) on a per-server command stream: worker-rcon
 * drains it continuously, so a backlog this deep means the worker is gone and
 * older commands are no longer worth running.
 */
export const RCON_COMMAND_STREAM_MAXLEN = 500;

/** The one Redis method {@link enqueueRconCommand} needs; satisfied by an ioredis client. */
export interface RconCommandStreamWriter {
  xadd(key: string, ...args: string[]): Promise<unknown>;
}

/** An operator command to queue for worker-rcon. */
export interface EnqueuedRconCommand {
  command: RconOperatorCommandName;
  args: readonly string[];
  /** Panel player the command is attributed to; `null`/omitted for automated callers. */
  actorPlayerId?: string | null;
  /** Who sends it (`worker:<component>`), written to {@link RCON_COMMAND_SOURCE_FIELD} for the journal. */
  source?: string;
}

/**
 * Queues an operator command on `serverId`'s worker-rcon command stream,
 * fire-and-forget: it neither waits for nor reads the result.
 *
 * The request is validated against {@link rconCommandRequestSchema} before it
 * is written, so arguments built from chat text, rule configuration or player
 * names that exceed {@link RCON_ARG_MAX_LENGTH} / {@link RCON_ARGS_MAX_COUNT}
 * throw here instead of becoming a stream entry worker-rcon would refuse.
 *
 * @param redis - Anything with the ioredis `xadd` signature.
 * @param serverId - Target server id (selects the stream).
 * @param input - Command, arguments and optional attributed player.
 * @param requestId - Idempotency key worker-rcon executes at most once; a random UUID when omitted.
 * @throws ZodError when the request violates the schema; whatever `xadd` throws.
 */
export async function enqueueRconCommand(
  redis: RconCommandStreamWriter,
  serverId: string,
  input: EnqueuedRconCommand,
  requestId: string = globalThis.crypto.randomUUID(),
): Promise<void> {
  const request = rconCommandRequestSchema.parse({
    request_id: requestId,
    command: input.command,
    args: input.args,
    actor_player_id: input.actorPlayerId ?? null,
    enqueued_at: new Date().toISOString(),
  });
  await redis.xadd(
    rconCommandStream(serverId),
    'MAXLEN',
    '~',
    String(RCON_COMMAND_STREAM_MAXLEN),
    '*',
    'request',
    JSON.stringify(request),
    ...(input.source
      ? [RCON_COMMAND_SOURCE_FIELD, input.source.slice(0, RCON_COMMAND_SOURCE_MAX_LENGTH)]
      : []),
  );
}
