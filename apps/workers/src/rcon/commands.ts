import { setTimeout as sleep } from 'node:timers/promises';
import {
  classifyRconResult,
  RCON_COMMAND_DEADLINE_FIELD,
  RCON_COMMAND_EXPIRED_ERROR,
  RCON_COMMAND_GROUP,
  RCON_COMMAND_SOURCE_FIELD,
  RCON_LAYER_ID_PATTERN,
  RCON_STALE_ERROR,
  type RconCommandRequest,
  type RconCommandResult,
  type RconNotSentReason,
  type RconQueueCommandName,
  rconCommandDoneKey,
  rconCommandRequestSchema,
  rconCommandResultKey,
  rconCommandResultSchema,
  rconCommandStream,
  rconQueueCommandNameSchema,
} from '@squad/shared-types';
import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type { ExecMeta } from './client.js';
import type { JournalSink } from './journal.js';

const RESULT_TTL_SECONDS = 120;
const DEFAULT_BLOCK_MS = 500;
const DEFAULT_COUNT = 10;
const BROADCAST_MAX_CHARS = 300;
const TARGET_MAX_CHARS = 64;
const LAYER_NAME_MAX_CHARS = 128;
const DEFAULT_RECLAIM_MIN_IDLE_MS = 60_000;
const DEFAULT_RECLAIM_INTERVAL_MS = 30_000;
/**
 * How long a queued command may wait before the worker refuses to run it.
 * Background producers (scheduler, clan-guard, log-ingest, role-expirer, ...)
 * enqueue without a reply deadline and without checking `rcon:status`, so a
 * disconnect or a stopped game server lets a backlog of broadcasts, layer
 * changes, kicks and bans build up; without this, reconnecting replays all of
 * it in one batch, possibly hours late (#1293, #968).
 */
const DEFAULT_MAX_COMMAND_AGE_MS = 45_000;
/** How long the dedup marker (see `rconCommandDoneKey`) outlives a command. */
const DONE_MARKER_TTL_SECONDS = 24 * 3_600;
// Squad RCON ban-length syntax: a bare integer (days) or an integer with a
// unit suffix (seconds/minutes/hours/days/weeks/months/years); '0' = permanent.
const BAN_LENGTH_PATTERN = /^\d+[smhdwMy]?$/;

type StreamReadResult = Array<[string, Array<[string, string[]]>]> | null;

export interface RconCommandQueueOptions {
  redis: Redis;
  log: Logger;
  serverId: string;
  /** Runs the built command line; `meta` names the request, source and actor for the journal. */
  execute: (command: string, meta: ExecMeta) => Promise<string>;
  /**
   * The RCON command journal (#185). The queue reports what only it knows: a command it declines
   * before the wire (`stale`, `expired`, `duplicate`, `invalid_request`) as one `refused` event.
   * What happens on the wire is reported by the client behind `execute`.
   */
  journal?: JournalSink | undefined;
  blockMs?: number;
  count?: number;
  consumerName?: string;
  resultTtlSeconds?: number;
  reclaimMinIdleMs?: number;
  reclaimIntervalMs?: number;
  /** Age past which a queued command is dropped instead of executed. */
  maxCommandAgeMs?: number;
  /** Overridable clock (epoch ms) for tests; production uses the wall clock. */
  now?: () => number;
  /**
   * Called when a command is dropped or fails before it could reach the game (`stale`, `expired`,
   * the client not connected), so the drop rate is measurable. Never awaited; a throw is ignored.
   */
  onNotSent?: (info: {
    requestId: string;
    command: RconQueueCommandName | null;
    reason: RconNotSentReason;
  }) => void;
}

export function buildOperatorCommand(input: unknown): string {
  const parsed = rconCommandRequestSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`unsupported or invalid rcon operator command: ${parsed.error.message}`);
  }
  const request = parsed.data;
  switch (request.command) {
    case 'AdminBroadcast':
      return `AdminBroadcast ${validateBroadcastText(request.args)}`;
    case 'AdminChangeLayer':
      return `AdminChangeLayer ${validateLayerName(request.args)}`;
    case 'AdminEndMatch':
      ensureNoArgs(request);
      return 'AdminEndMatch';
    case 'AdminReloadServerConfig':
      ensureNoArgs(request);
      return 'AdminReloadServerConfig';
    case 'AdminSetNextLayer':
      return `AdminSetNextLayer ${validateLayerName(request.args)}`;
    case 'AdminWarn':
      return buildAdminWarnCommand(request.args);
    case 'AdminKick':
      return buildAdminKickCommand(request.args);
    case 'AdminBan':
      return buildAdminBanCommand(request.args);
    case 'AdminForceTeamChangeById':
      return `AdminForceTeamChangeById ${singleNumericArgument(request, 'player id')}`;
    case 'AdminRemovePlayerFromSquadById':
      return `AdminRemovePlayerFromSquadById ${singleNumericArgument(request, 'player id')}`;
    case 'AdminDisbandSquad':
      return buildAdminDisbandSquadCommand(request.args);
  }
}

export class RconCommandQueue {
  private readonly stream: string;
  private readonly blockMs: number;
  private readonly count: number;
  private readonly consumerName: string;
  private readonly resultTtlSeconds: number;
  private readonly reclaimMinIdleMs: number;
  private readonly reclaimIntervalMs: number;
  private readonly maxCommandAgeMs: number;
  private readonly now: () => number;
  private running = false;
  private loopPromise?: Promise<void> | undefined;
  private nextReclaimAt = 0;

  constructor(private readonly opts: RconCommandQueueOptions) {
    this.stream = rconCommandStream(opts.serverId);
    this.blockMs = opts.blockMs ?? DEFAULT_BLOCK_MS;
    this.count = opts.count ?? DEFAULT_COUNT;
    // Stable per server: the queue is rebuilt on every RCON reconnect, and a
    // random name per instance would leave one dead consumer in the group each time.
    this.consumerName = opts.consumerName ?? `worker-rcon-${opts.serverId}`;
    this.resultTtlSeconds = opts.resultTtlSeconds ?? RESULT_TTL_SECONDS;
    this.reclaimMinIdleMs = opts.reclaimMinIdleMs ?? DEFAULT_RECLAIM_MIN_IDLE_MS;
    this.reclaimIntervalMs = opts.reclaimIntervalMs ?? DEFAULT_RECLAIM_INTERVAL_MS;
    this.maxCommandAgeMs = opts.maxCommandAgeMs ?? DEFAULT_MAX_COMMAND_AGE_MS;
    this.now = opts.now ?? (() => Date.now());
  }

  async ensureGroup(): Promise<void> {
    try {
      await this.opts.redis.xgroup('CREATE', this.stream, RCON_COMMAND_GROUP, '0', 'MKSTREAM');
    } catch (err) {
      if ((err as Error).message?.includes('BUSYGROUP')) return;
      throw err;
    }
  }

  async start(): Promise<void> {
    if (this.running) return;
    await this.ensureGroup();
    this.running = true;
    this.loopPromise = this.loop();
  }

  async stop(): Promise<void> {
    this.running = false;
    await this.loopPromise?.catch(() => undefined);
    this.loopPromise = undefined;
  }

  async processOnce(): Promise<number> {
    const result = (await this.opts.redis.xreadgroup(
      'GROUP',
      RCON_COMMAND_GROUP,
      this.consumerName,
      'COUNT',
      String(this.count),
      'BLOCK',
      String(this.blockMs),
      'STREAMS',
      this.stream,
      '>',
    )) as StreamReadResult;
    if (!result) return 0;

    let processed = 0;
    for (const [streamName, entries] of result) {
      for (const [streamId, kv] of entries) {
        if (await this.processEntrySafely(streamName, streamId, kv)) processed++;
      }
    }
    return processed;
  }

  async reclaimPendingOnce(): Promise<number> {
    const result = (await this.opts.redis.xautoclaim(
      this.stream,
      RCON_COMMAND_GROUP,
      this.consumerName,
      this.reclaimMinIdleMs,
      '0-0',
      'COUNT',
      String(this.count),
    )) as [string, Array<[string, string[]]>, string[]];
    const entries = result?.[1] ?? [];
    let processed = 0;
    for (const [streamId, kv] of entries) {
      if (await this.processEntrySafely(this.stream, streamId, kv)) processed++;
    }
    return processed;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      try {
        const processed = await this.processOnce();
        if (Date.now() >= this.nextReclaimAt) {
          await this.reclaimPendingOnce();
          this.nextReclaimAt = Date.now() + this.reclaimIntervalMs;
        }
        if (processed === 0) await sleep(25);
      } catch (err) {
        const message = (err as Error).message;
        this.opts.log.warn(
          { err: message, serverId: this.opts.serverId },
          'rcon command queue read failed',
        );
        // The stream was deleted and its group went with it: without it every read rejects.
        if (message.includes('NOGROUP')) {
          await this.ensureGroup().catch((groupErr: Error) =>
            this.opts.log.warn(
              { err: groupErr.message, serverId: this.opts.serverId },
              'rcon command group re-create failed',
            ),
          );
        }
        await sleep(1000);
      }
    }
  }

  /**
   * Processes one entry; a failure is logged and leaves the entry pending, so it cannot keep the
   * other entries of the batch (already delivered to this consumer) from running.
   *
   * @returns whether the entry was processed
   */
  private async processEntrySafely(
    streamName: string,
    streamId: string,
    kv: string[],
  ): Promise<boolean> {
    try {
      await this.processEntry(streamName, streamId, kv);
      return true;
    } catch (err) {
      this.opts.log.error(
        { err: (err as Error).message, streamId, serverId: this.opts.serverId },
        'rcon command entry failed; left pending for the reclaim sweep',
      );
      return false;
    }
  }

  private async processEntry(streamName: string, streamId: string, kv: string[]): Promise<void> {
    const raw = getField(kv, 'request');
    if (!raw) {
      await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
      return;
    }

    let request: unknown;
    try {
      request = JSON.parse(raw);
    } catch (err) {
      this.opts.log.warn(
        { err: (err as Error).message, streamId, serverId: this.opts.serverId },
        'malformed rcon command request',
      );
      await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
      return;
    }

    const startedAt = this.now();
    const requestId = requestIdOf(request);
    const commandName = commandNameOf(request);
    // Two dedup checks covering different windows: the result key is deleted by
    // the API as soon as it reads it, so it only protects the seconds before a
    // caller stops polling; the long-TTL done marker also catches an
    // XAUTOCLAIM redelivery or a retry reusing the request id long afterwards.
    const source = getField(kv, RCON_COMMAND_SOURCE_FIELD) ?? 'legacy';
    const actorPlayerId = actorPlayerIdOf(request);
    const refuse = (reason: string, command: string | null = null): void =>
      this.journalRefusal({ reason, command, requestId, source, actorPlayerId, commandName });
    if (requestId && ((await this.resultExists(requestId)) || (await this.doneExists(requestId)))) {
      refuse('duplicate');
      await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
      return;
    }
    const ageMs = this.commandAgeMs(streamId, request);
    if (ageMs > this.maxCommandAgeMs) {
      this.opts.log.warn(
        { streamId, requestId, command: commandName, serverId: this.opts.serverId, ageMs },
        'dropping stale rcon command instead of executing it late',
      );
      if (requestId) {
        await this.writeResult({
          ok: false,
          server_id: this.opts.serverId,
          request_id: requestId,
          ...(commandName ? { command: commandName } : {}),
          error: RCON_STALE_ERROR,
          completed_at: new Date(this.now()).toISOString(),
          duration_ms: 0,
        });
        this.reportNotSent(requestId, commandName, 'stale');
      }
      refuse('stale');
      await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
      return;
    }
    // The producer stopped waiting at this deadline and already reported a
    // timeout; running the command now would act without its audit/ledger
    // record, or twice after a retry (#36).
    const deadlineMs = Date.parse(getField(kv, RCON_COMMAND_DEADLINE_FIELD) ?? '');
    if (!Number.isNaN(deadlineMs) && startedAt > deadlineMs) {
      this.opts.log.warn(
        { streamId, requestId, command: commandName, serverId: this.opts.serverId },
        'rcon command expired before execution',
      );
      if (requestId) {
        await this.writeResult({
          ok: false,
          server_id: this.opts.serverId,
          request_id: requestId,
          ...(commandName ? { command: commandName } : {}),
          error: RCON_COMMAND_EXPIRED_ERROR,
          completed_at: new Date(this.now()).toISOString(),
          duration_ms: 0,
        });
        this.reportNotSent(requestId, commandName, 'expired');
      }
      refuse('expired');
      await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
      return;
    }
    // Claim the request id before the command can reach the game server: the
    // done marker is the authoritative at-most-once guard (the API only ever
    // deletes the ephemeral result payload). A crash between execute and the
    // result write then cannot replay a ban/kick/map change on XAUTOCLAIM
    // redelivery; the producer has already timed out and reported that.
    if (requestId && !(await this.claimRequest(requestId))) {
      refuse('duplicate');
      await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
      return;
    }
    let result: RconCommandResult;
    let command: string | null = null;
    try {
      command = buildOperatorCommand(request);
      const response = await this.opts.execute(command, { requestId, source, actorPlayerId });
      result = {
        ok: true,
        server_id: this.opts.serverId,
        request_id: requestId ?? '',
        ...(commandName ? { command: commandName } : {}),
        response,
        completed_at: new Date(this.now()).toISOString(),
        duration_ms: this.now() - startedAt,
      };
    } catch (err) {
      if (command === null) refuse('invalid_request');
      result = {
        ok: false,
        server_id: this.opts.serverId,
        request_id: requestId ?? '',
        ...(commandName ? { command: commandName } : {}),
        error: (err as Error).message,
        completed_at: new Date(this.now()).toISOString(),
        duration_ms: this.now() - startedAt,
      };
    }

    if (requestId) {
      if (!result.ok) {
        const outcome = classifyRconResult(result);
        if (outcome.stage === 'not_sent' && outcome.reason === 'not_connected') {
          this.reportNotSent(requestId, commandName, outcome.reason);
        }
      }
      try {
        await this.writeResult(result);
      } catch (err) {
        // A command that already ran must not be reported as failed nor run again
        // on redelivery, so a lost success result is logged and acknowledged.
        // A lost failure result is not retried either: the claim above already holds the
        // done marker, so a redelivery is acknowledged silently and the producer times out.
        if (!result.ok) throw err;
        this.opts.log.error(
          { err: (err as Error).message, requestId, serverId: this.opts.serverId },
          'rcon command executed but its result could not be stored',
        );
      }
    }
    await this.opts.redis.xack(streamName, RCON_COMMAND_GROUP, streamId);
  }

  /**
   * Age of a queued command in milliseconds: from `enqueued_at` when the
   * producer set it, else from the stream entry id's own millisecond
   * timestamp (`<ms>-<seq>`), so an older producer is covered too.
   */
  private commandAgeMs(streamId: string, request: unknown): number {
    const enqueuedAt = isRecord(request) ? request.enqueued_at : undefined;
    const enqueuedAtMs = typeof enqueuedAt === 'string' ? Date.parse(enqueuedAt) : Number.NaN;
    if (Number.isFinite(enqueuedAtMs)) return this.now() - enqueuedAtMs;
    const idMs = Number(streamId.split('-')[0]);
    return Number.isFinite(idMs) ? this.now() - idMs : 0;
  }

  private journalRefusal(info: {
    reason: string;
    command: string | null;
    requestId: string | null;
    source: string;
    actorPlayerId: string | null;
    commandName: RconQueueCommandName | null;
  }): void {
    void this.opts
      .journal?.({
        phase: 'refused',
        command: info.command,
        verb: info.commandName,
        requestId: info.requestId,
        source: info.source,
        actorPlayerId: info.actorPlayerId,
        reason: info.reason,
      })
      .catch(() => undefined);
  }

  private reportNotSent(
    requestId: string,
    command: RconQueueCommandName | null,
    reason: RconNotSentReason,
  ): void {
    try {
      this.opts.onNotSent?.({ requestId, command, reason });
    } catch {
      // Telemetry must not derail command processing.
    }
  }

  private async writeResult(result: RconCommandResult): Promise<void> {
    const payload = JSON.stringify(rconCommandResultSchema.parse(result));
    await this.opts.redis.set(
      rconCommandResultKey(result.request_id),
      payload,
      'EX',
      this.resultTtlSeconds,
    );
    // Written with every result (success, failure, expiry, stale drop); the API
    // never deletes it.
    await this.opts.redis.set(
      rconCommandDoneKey(result.request_id),
      '1',
      'EX',
      DONE_MARKER_TTL_SECONDS,
    );
  }

  /**
   * Atomically sets the done marker. Returns false when another delivery already
   * holds it. A Redis failure propagates so the entry stays pending and nothing
   * is executed without the marker.
   */
  private async claimRequest(requestId: string): Promise<boolean> {
    const claimed = await this.opts.redis.set(
      rconCommandDoneKey(requestId),
      '1',
      'EX',
      DONE_MARKER_TTL_SECONDS,
      'NX',
    );
    return claimed === 'OK';
  }

  private async doneExists(requestId: string): Promise<boolean> {
    try {
      return (await this.opts.redis.get(rconCommandDoneKey(requestId))) !== null;
    } catch {
      return false;
    }
  }

  private async resultExists(requestId: string): Promise<boolean> {
    try {
      return (await this.opts.redis.get(rconCommandResultKey(requestId))) !== null;
    } catch {
      return false;
    }
  }
}

/**
 * Validates the single `<layer>` argument for `AdminChangeLayer` /
 * `AdminSetNextLayer`. The argument is a Squad layer id (`layers.name`,
 * e.g. "Kohat_RAAS_v2"), never a display name: ids have no whitespace, so the
 * charset (`RCON_LAYER_ID_PATTERN`) is letters, digits, `_` and `-`, and CR/LF/NUL are
 * blocked by `assertSafeSingleLineText` like for the other text-bearing commands.
 *
 * @throws If there is not exactly one argument or it is not a layer id.
 */
function validateLayerName(args: string[]): string {
  if (args.length !== 1) {
    throw new Error('AdminChangeLayer/AdminSetNextLayer expects exactly one layer argument');
  }
  const text = assertSafeSingleLineText(args[0], 'layer name', LAYER_NAME_MAX_CHARS);
  if (!RCON_LAYER_ID_PATTERN.test(text)) {
    throw new Error('unsafe layer name');
  }
  return text;
}

function validateBroadcastText(args: string[]): string {
  if (args.length !== 1) throw new Error('AdminBroadcast expects exactly one message argument');
  return assertSafeSingleLineText(args[0], 'AdminBroadcast message', BROADCAST_MAX_CHARS);
}

/**
 * Builds `AdminWarn <target> <message>`, reusing the same text-safety checks
 * as AdminBroadcast (no CR/LF/NUL, length cap) for the warning message. The
 * target must be a single token: the player's EOS id or SteamID64.
 */
function buildAdminWarnCommand(args: string[]): string {
  if (args.length !== 2) {
    throw new Error('AdminWarn expects exactly two arguments: target id and message');
  }
  const target = assertSafeTarget(args[0], 'AdminWarn target');
  const message = assertSafeSingleLineText(args[1], 'AdminWarn message', BROADCAST_MAX_CHARS);
  return `AdminWarn ${target} ${message}`;
}

/**
 * Builds `AdminKick <target> <reason>`, reusing the same text-safety checks as
 * AdminWarn (no CR/LF/NUL, length cap). The target is the player's EOS id,
 * SteamID64 (a single token) resolved by the caller; the reason is surfaced to
 * the kicked player. Automated kicks (banned-name / external-ban / clan-tag
 * enforcement) enqueue this command via the worker-rcon queue.
 */
function buildAdminKickCommand(args: string[]): string {
  if (args.length !== 2) {
    throw new Error('AdminKick expects exactly two arguments: target id and reason');
  }
  const target = assertSafeTarget(args[0], 'AdminKick target');
  const reason = assertSafeSingleLineText(args[1], 'AdminKick reason', BROADCAST_MAX_CHARS);
  return `AdminKick ${target} ${reason}`;
}

/**
 * Builds `AdminBan <target> <banLength> <reason>`. The target and reason use
 * the same text-safety checks as AdminKick/AdminWarn; `banLength` is Squad's
 * RCON ban-duration syntax — a bare number of days, or a number followed by a
 * unit (`s`/`m`/`h`/`d`/`w`/`M`/`y`) — with `0` meaning a permanent ban.
 * Report-card bans (REPORT-3, #113) default to `0` unless the moderator picks
 * a shorter duration.
 */
function buildAdminBanCommand(args: string[]): string {
  if (args.length !== 3) {
    throw new Error('AdminBan expects exactly three arguments: target id, ban length and reason');
  }
  const target = assertSafeTarget(args[0], 'AdminBan target');
  const banLength = assertValidBanLength(args[1]);
  const reason = assertSafeSingleLineText(args[2], 'AdminBan reason', BROADCAST_MAX_CHARS);
  return `AdminBan ${target} ${banLength} ${reason}`;
}

function assertValidBanLength(value: string | undefined): string {
  const text = value?.trim();
  if (!text) throw new Error('AdminBan length is required');
  if (!BAN_LENGTH_PATTERN.test(text)) {
    throw new Error(`invalid AdminBan length: ${text}`);
  }
  return text;
}

function assertSafeSingleLineText(
  value: string | undefined,
  label: string,
  maxChars: number,
): string {
  const text = value?.trim();
  if (!text) throw new Error(`${label} is required`);
  if (text.length > maxChars) throw new Error(`${label} exceeds ${maxChars} characters`);
  if (/[\r\n\0]/u.test(text)) throw new Error(`unsafe ${label}`);
  return text;
}

/**
 * Squad reads the first word after the command as the target and the rest as
 * the reason, so a target containing whitespace (an in-game name such as
 * `Bob Smith`) would silently address a different player. It is rejected
 * instead; callers should pass the EOS id or SteamID64.
 */
function assertSafeTarget(value: string | undefined, label: string): string {
  const text = assertSafeSingleLineText(value, label, TARGET_MAX_CHARS);
  if (/\s/u.test(text)) throw new Error(`${label} must not contain whitespace`);
  return text;
}

/** The in-game player id or squad index of a squad action: a plain decimal of at most four digits. */
function assertGameNumber(value: string | undefined, label: string): string {
  if (value === undefined || !/^\d{1,4}$/.test(value)) {
    throw new Error(`${label} must be a whole number`);
  }
  return value;
}

function singleNumericArgument(request: RconCommandRequest, label: string): string {
  if (request.args.length !== 1) {
    throw new Error(`${request.command} expects exactly one argument: ${label}`);
  }
  return assertGameNumber(request.args[0], `${request.command} ${label}`);
}

/** Builds `AdminDisbandSquad <team 1|2> <squad index>`; the game numbers squads per team. */
function buildAdminDisbandSquadCommand(args: string[]): string {
  if (args.length !== 2) {
    throw new Error('AdminDisbandSquad expects exactly two arguments: team and squad index');
  }
  const [team, squadIndex] = args;
  if (team !== '1' && team !== '2') throw new Error('AdminDisbandSquad team must be 1 or 2');
  return `AdminDisbandSquad ${team} ${assertGameNumber(squadIndex, 'AdminDisbandSquad squad index')}`;
}

function ensureNoArgs(request: RconCommandRequest): void {
  if (request.args.length > 0) throw new Error(`${request.command} does not accept arguments`);
}

function getField(kv: string[], name: string): string | null {
  const idx = kv.indexOf(name);
  if (idx < 0 || idx + 1 >= kv.length) return null;
  return kv[idx + 1] ?? null;
}

function requestIdOf(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const requestId = value.request_id;
  return typeof requestId === 'string' && requestId.length > 0 ? requestId : null;
}

function actorPlayerIdOf(value: unknown): string | null {
  if (!isRecord(value)) return null;
  return typeof value.actor_player_id === 'string' ? value.actor_player_id : null;
}

function commandNameOf(value: unknown): RconQueueCommandName | null {
  if (!isRecord(value)) return null;
  const parsed = rconQueueCommandNameSchema.safeParse(value.command);
  return parsed.success ? parsed.data : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
