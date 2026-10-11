import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { BRIDGE_SOCKET_DEFAULT } from '@squad/shared-config';
import { v7 as uuidv7 } from 'uuid';
import { z } from 'zod';
import { BridgeError } from './errors.js';
import { encodeFrame, FrameAccumulator } from './frame.js';
import type {
  BackupRestoreParams,
  BackupRestoreResult,
  BackupRunResult,
  BackupSnapshotsResult,
  BridgeCancelFrame,
  BridgeErrorCode,
  BridgeRequest,
  BridgeResponse,
  BridgeStreamFrame,
  ContainerControlParams,
  ContainerInspectResult,
  ContainerLogsParams,
  ContainerRunParams,
  ContainerRunResult,
  ContainerRunRnsquadjsParams,
  ContainerRunRnsquadjsResult,
  ContainerStatsResult,
  DirectoryDeleteParams,
  DirectoryDeleteResult,
  FileReadParams,
  FileReadStreamParams,
  FileReadStreamResult,
  FileWriteParams,
  HostAgentRestartResult,
  HostInfo,
  HostMetrics,
  PanelDiskUsage,
  PingResult,
  SquadLogListParams,
  SquadLogListResult,
  SquadLogRetentionSweepParams,
  SquadLogRetentionSweepResult,
  UfwRuleParams,
} from './types.js';

/** Severity the client suggests for a per-RPC log line; see {@link BridgeClientOptions.onLog}. */
export type BridgeLogLevel = 'debug' | 'warn';

export interface BridgeClientOptions {
  socketPath?: string;
  defaultTimeoutMs?: number;
  /**
   * Receives the client's log lines. The per-RPC lines carry a `level`:
   * `debug` for `rpc <method> start` and `rpc <method> <ms>ms ok` (the API's
   * 5 s heartbeat ping alone makes ~35k of them a day), `warn` for a failed
   * attempt. Connection and framing lines carry none; the caller picks.
   */
  onLog?: (msg: string, meta?: Record<string, unknown>, level?: BridgeLogLevel) => void;
  /**
   * Circuit breaker against an unreachable bridge; `false` disables it. After
   * `failureThreshold` (default 3) consecutive transport failures — a failed
   * connect or a socket that closed under a call — the circuit opens for
   * `cooldownMs` (default 3000) plus up to 50% random jitter, and every call
   * fails fast with a `transport` {@link BridgeError} without dialing. Then a
   * single call is let through as a probe: if it reaches the bridge (any
   * response, an error response or a timeout included) the circuit closes,
   * otherwise it opens again. Transitions and fast-fails are logged at debug.
   */
  breaker?: false | { failureThreshold?: number; cooldownMs?: number };
}

/**
 * Methods whose side effects make a timeout ambiguous: the call may still
 * have taken effect on the host. Their timeout errors say "outcome unknown"
 * and carry `detail: { outcomeUnknown: true }`. The other methods only read,
 * or are written to be safe to repeat (they are the ones retried on a
 * transport failure).
 */
const OUTCOME_UNKNOWN_ON_TIMEOUT: ReadonlySet<BridgeRequest['method']> = new Set([
  'container_run',
  'container_run_rnsquadjs',
  'container_start',
  'container_stop',
  'container_rm',
  'depot_update',
  'docker_prune',
  'backup_run',
  'backup_restore',
  'squad_log_retention_sweep',
  'host_agent_restart',
]);

const BREAKER_DEFAULT_THRESHOLD = 3;
const BREAKER_DEFAULT_COOLDOWN_MS = 3_000;

/**
 * True for the failures that mean the bridge could not be reached: a
 * `transport` BridgeError, or the raw socket error of a failed connect.
 */
function isTransportFailure(err: unknown): boolean {
  if (err instanceof BridgeError) return err.code === 'transport';
  return err instanceof Error && (err as NodeJS.ErrnoException).syscall === 'connect';
}

const BRIDGE_ERROR_CODES = [
  'forbidden',
  'invalid_args',
  'runtime_error',
  'timeout',
  'internal',
  'transport',
] as const satisfies readonly BridgeErrorCode[];

/**
 * Shapes of the frames the bridge sends (Go `rpc.StreamFrame` / `rpc.Response`
 * in `apps/bridge/internal/rpc/types.go`). Only the envelope is validated;
 * `result` and stream `data` stay `unknown` and are typed per method by the
 * wrappers. An error code this client does not know yet degrades to
 * `internal` so the bridge's message still reaches the caller.
 */
const streamFrameSchema = z.object({
  id: z.string(),
  stream: z.enum(['stdout', 'stderr', 'event']),
  data: z.unknown().optional(),
});

const responseSchema = z.object({
  id: z.string(),
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z
    .object({
      code: z.enum(BRIDGE_ERROR_CODES).catch('internal'),
      message: z.string(),
      detail: z.unknown().optional(),
    })
    .optional(),
});

/** Stream frames are told apart from responses by their `stream` key, as in the Go server. */
function isStreamFrameCandidate(raw: unknown): boolean {
  return raw !== null && typeof raw === 'object' && 'stream' in raw;
}

/** Renders validation issues as `path: message` pairs for logs and errors. */
function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
    .join('; ');
}

interface PendingCall {
  method: BridgeRequest['method'];
  startedAt: number;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  onStream?: ((frame: BridgeStreamFrame) => void) | undefined;
  timer?: NodeJS.Timeout;
  /** Connection the request went out on; only its close may fail the call. */
  sock: Socket;
}

export interface BridgeClientConnectedInfo {
  rttMs: number;
  version: string;
  hostname: string;
}

export interface BridgeClientRpcErrorInfo {
  method: string;
  code: string;
  message: string;
}

export type BridgeClientDisconnectReason =
  | 'socket-error'
  | 'socket-closed'
  | 'frame-decode-error'
  | 'client-closed';

export interface BridgeClientEvents {
  connected: [info: BridgeClientConnectedInfo];
  disconnected: [reason: BridgeClientDisconnectReason];
  'rpc-error': [info: BridgeClientRpcErrorInfo];
  /**
   * Wall-clock time from dispatch to the response of a successful call, and
   * the method it belongs to. For long-running methods this is the operation's
   * duration, not transport latency — filter on `method` for a network RTT.
   */
  rtt: [rttMs: number, method: BridgeRequest['method']];
}

type EventArgs<Events, E extends keyof Events> = Events[E] extends unknown[] ? Events[E] : never;

interface TypedEmitter<Events> {
  on<E extends keyof Events>(event: E, listener: (...args: EventArgs<Events, E>) => void): this;
  off<E extends keyof Events>(event: E, listener: (...args: EventArgs<Events, E>) => void): this;
  once<E extends keyof Events>(event: E, listener: (...args: EventArgs<Events, E>) => void): this;
  emit<E extends keyof Events>(event: E, ...args: EventArgs<Events, E>): boolean;
  removeListener<E extends keyof Events>(
    event: E,
    listener: (...args: EventArgs<Events, E>) => void,
  ): this;
  removeAllListeners<E extends keyof Events>(event?: E): this;
}

export class BridgeClient extends (EventEmitter as new () => TypedEmitter<BridgeClientEvents>) {
  private readonly socketPath: string;
  private readonly defaultTimeoutMs: number;
  private readonly onLog: NonNullable<BridgeClientOptions['onLog']>;
  private socket?: Socket | undefined;
  private readonly frames = new FrameAccumulator();
  private readonly pending = new Map<string, PendingCall>();
  private closed = false;
  private connecting?: Promise<void> | undefined;
  private hasEmittedConnectedForCurrentSocket = false;
  /** Consecutive transport failures; 0 again after any call reaches the bridge. */
  private breakerFailures = 0;
  /** Epoch ms until which the circuit is open; 0 while it is closed. */
  private breakerOpenUntil = 0;
  /** True while the one half-open probe call is in flight. */
  private breakerProbing = false;
  private readonly breakerThreshold: number;
  private readonly breakerCooldownMs: number;

  constructor(opts: BridgeClientOptions = {}) {
    super();
    this.socketPath = opts.socketPath ?? BRIDGE_SOCKET_DEFAULT;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 15_000;
    this.onLog = opts.onLog ?? (() => undefined);
    const breaker = opts.breaker ?? {};
    this.breakerThreshold =
      breaker === false
        ? Number.POSITIVE_INFINITY
        : (breaker.failureThreshold ?? BREAKER_DEFAULT_THRESHOLD);
    this.breakerCooldownMs =
      breaker === false ? 0 : (breaker.cooldownMs ?? BREAKER_DEFAULT_COOLDOWN_MS);
  }

  async connect(): Promise<void> {
    if (this.socket) return;
    if (this.connecting) return this.connecting;
    this.connecting = new Promise<void>((resolve, reject) => {
      const sock = createConnection({ path: this.socketPath });
      const onError = (err: Error) => {
        sock.removeListener('connect', onConnect);
        this.connecting = undefined;
        this.onLog('bridge connect failed', { err: err.message, path: this.socketPath });
        reject(err);
      };
      const onConnect = () => {
        sock.removeListener('error', onError);
        this.socket = sock;
        this.attachHandlers(sock);
        this.connecting = undefined;
        this.onLog('bridge connected', { path: this.socketPath });
        resolve();
      };
      sock.once('error', onError);
      sock.once('connect', onConnect);
    });
    return this.connecting;
  }

  async close(): Promise<void> {
    const wasConnected = this.hasEmittedConnectedForCurrentSocket;
    this.closed = true;
    this.socket?.end();
    this.socket = undefined;
    this.hasEmittedConnectedForCurrentSocket = false;
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new BridgeError('transport', 'client closed'));
    }
    this.pending.clear();
    if (wasConnected) {
      this.safeEmit('disconnected', 'client-closed');
    }
  }

  /**
   * Stops reading from the bridge socket — backpressure for a streaming call
   * whose consumer cannot keep up. The unread bytes fill the kernel socket
   * buffer, which blocks the bridge's writes and so its producer. Frames
   * already received are still delivered. A no-op when not connected.
   */
  pause(): void {
    this.socket?.pause();
  }

  /** Resumes reading from the bridge socket after {@link pause}. */
  resume(): void {
    this.socket?.resume();
  }

  private safeEmit<E extends keyof BridgeClientEvents>(
    event: E,
    ...args: EventArgs<BridgeClientEvents, E>
  ): void {
    try {
      this.emit(event, ...args);
    } catch (err) {
      this.onLog('bridge event listener threw', {
        event,
        err: (err as Error).message,
      });
    }
  }

  ping = () => this.call<PingResult>('ping', undefined, { retryOnTransport: true });

  hostInfo = () => this.call<HostInfo>('host_info', undefined, { retryOnTransport: true });
  hostMetrics = () => this.call<HostMetrics>('host_metrics', undefined, { retryOnTransport: true });

  fileRead = (p: FileReadParams) =>
    this.call<{ content: string }>('file_read', p, { retryOnTransport: true });

  // Streams a file back as ordered stdout frames, each a base64-encoded chunk.
  // Used for downloading large Squad logs without buffering the whole file.
  fileReadStream = (p: FileReadStreamParams, onStream: (frame: BridgeStreamFrame) => void) =>
    this.call<FileReadStreamResult>('file_read_stream', p, {
      onStream,
      timeoutMs: 600_000,
    });
  fileAtomicWrite = (p: FileWriteParams) =>
    this.call<{ status: string }>('file_atomic_write', p, { retryOnTransport: true });

  directoryDelete = (p: DirectoryDeleteParams) =>
    this.call<DirectoryDeleteResult>('directory_delete', p, {
      timeoutMs: 60_000,
      retryOnTransport: true,
    });

  listPanelDirs = () =>
    this.call<{
      configs: string[];
      saved: string[];
      /** RNSquadJS sidecar config dirs; absent on bridges that predate #66. */
      sidecars?: string[];
    }>('list_panel_dirs', undefined, {
      retryOnTransport: true,
    });

  squadLogList = (p: SquadLogListParams) =>
    this.call<SquadLogListResult>('squad_log_list', p, { retryOnTransport: true });

  listSquadContainers = () =>
    this.call<{
      containers: string[];
      /** `rnsquadjs-{uuid}` sidecar containers; absent on bridges that predate #66. */
      sidecars?: string[];
    }>('list_squad_containers', undefined, {
      retryOnTransport: true,
    });

  ufwRule = (p: UfwRuleParams) =>
    this.call<{ output: string; status: string }>('ufw_rule', p, { retryOnTransport: true });

  containerRun = (p: ContainerRunParams) =>
    this.call<ContainerRunResult>('container_run', p, { timeoutMs: 60_000 });

  containerRunRnsquadjs = (p: ContainerRunRnsquadjsParams) =>
    this.call<ContainerRunRnsquadjsResult>('container_run_rnsquadjs', p, { timeoutMs: 60_000 });

  containerStart = (p: ContainerControlParams) =>
    this.call<{ status: string }>('container_start', p, { timeoutMs: 30_000 });

  containerStop = (p: ContainerControlParams) =>
    this.call<{ status: string }>('container_stop', p, { timeoutMs: 120_000 });

  containerRm = (p: ContainerControlParams) =>
    this.call<{ status: string }>('container_rm', p, { timeoutMs: 30_000 });

  containerInspect = (p: ContainerControlParams) =>
    this.call<ContainerInspectResult>('container_inspect', p, {
      timeoutMs: 10_000,
      retryOnTransport: true,
    });

  containerStats = (p: ContainerControlParams) =>
    this.call<ContainerStatsResult>('container_stats', p, {
      timeoutMs: 10_000,
      retryOnTransport: true,
    });

  /**
   * Follows a container's logs until the container stops. There is no timeout
   * and so no cancel frame (one is sent only on a timeout): the bridge stops
   * the follow only when the connection carrying it closes or the bridge
   * shuts down. Run it on a dedicated client and `close()`
   * that client to stop it; on a shared client an abandoned follow keeps its
   * pending entry and its host-side `docker logs -f` forever.
   */
  containerLogsFollow = (p: ContainerLogsParams, onStream: (frame: BridgeStreamFrame) => void) =>
    this.call<{ exit_code: number }>('container_logs_follow', p, {
      onStream,
      timeoutMs: Number.POSITIVE_INFINITY,
    });

  depotUpdate = (onStream: (frame: BridgeStreamFrame) => void) =>
    this.call<{ exit_code: number }>('depot_update', undefined, {
      onStream,
      timeoutMs: 3_600_000,
    });

  dockerPrune = (onStream?: (frame: BridgeStreamFrame) => void) =>
    this.call<{ exit_code: number; reclaimed_bytes: number; reclaimed_human: string }>(
      'docker_prune',
      undefined,
      { onStream, timeoutMs: 600_000 },
    );

  backupSnapshots = () =>
    this.call<BackupSnapshotsResult>('backup_snapshots', undefined, {
      timeoutMs: 60_000,
      retryOnTransport: true,
    });

  backupRun = (onStream?: (frame: BridgeStreamFrame) => void) =>
    this.call<BackupRunResult>('backup_run', undefined, {
      onStream,
      timeoutMs: 3_600_000,
    });

  backupRestore = (p: BackupRestoreParams, onStream?: (frame: BridgeStreamFrame) => void) =>
    this.call<BackupRestoreResult>('backup_restore', p, {
      onStream,
      timeoutMs: 3_600_000,
    });

  panelDiskUsage = (opts: { force?: boolean } = {}) =>
    this.call<PanelDiskUsage>('panel_disk_usage', opts.force ? { force: true } : {}, {
      timeoutMs: 30_000,
    });

  squadLogRetentionSweep = (p: SquadLogRetentionSweepParams = { archive_server_ids: [] }) =>
    this.call<SquadLogRetentionSweepResult>('squad_log_retention_sweep', p, {
      timeoutMs: 60_000,
    });

  hostAgentRestart = () =>
    this.call<HostAgentRestartResult>('host_agent_restart', undefined, { timeoutMs: 5_000 });

  private async call<Result, Params = unknown>(
    method: BridgeRequest['method'],
    params?: Params,
    opts: {
      onStream?: ((frame: BridgeStreamFrame) => void) | undefined;
      timeoutMs?: number;
      retryOnTransport?: boolean;
    } = {},
  ): Promise<Result> {
    const t0 = Date.now();
    this.onLog(`rpc ${method} start`, { src: 'bridge', method }, 'debug');
    const maxAttempts = opts.retryOnTransport && !opts.onStream ? 2 : 1;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const admission = this.admitThroughBreaker();
      if (admission === 'reject') {
        this.onLog(
          `rpc ${method} circuit open; failing fast`,
          { src: 'bridge', method, failures: this.breakerFailures },
          'debug',
        );
        throw new BridgeError(
          'transport',
          `bridge circuit open after ${this.breakerFailures} consecutive transport failures; failing fast`,
        );
      }
      try {
        const result = await this.callImpl<Result, Params>(method, params, opts);
        this.recordBreakerOutcome(admission, undefined);
        this.onLog(
          `rpc ${method} ${Date.now() - t0}ms ok`,
          { src: 'bridge', method, ms: Date.now() - t0, attempt },
          'debug',
        );
        return result;
      } catch (err) {
        lastErr = err;
        this.recordBreakerOutcome(admission, err);
        const message = err instanceof Error ? err.message : String(err);
        const isTransport = err instanceof BridgeError && err.code === 'transport';
        // No retry into a circuit this failure just opened: the caller sees
        // the failure itself rather than a fast-fail.
        const willRetry =
          isTransport && attempt < maxAttempts && !this.closed && this.breakerOpenUntil === 0;
        this.onLog(
          willRetry
            ? `rpc ${method} ${Date.now() - t0}ms transport err (will retry): ${message}`
            : `rpc ${method} ${Date.now() - t0}ms err: ${message}`,
          {
            src: 'bridge',
            method,
            ms: Date.now() - t0,
            err: message,
            attempt,
            ...(willRetry ? { retrying: true } : {}),
          },
          'warn',
        );
        if (!willRetry) break;
        if (this.socket) {
          this.socket.destroy();
          this.socket = undefined;
        }
      }
    }
    throw lastErr;
  }

  /**
   * Decides whether a call attempt may go out: always while the circuit is
   * closed; never while it is open; once it has cooled down, exactly one
   * attempt at a time as the half-open probe.
   */
  private admitThroughBreaker(): 'pass' | 'probe' | 'reject' {
    if (this.breakerOpenUntil === 0) return 'pass';
    if (Date.now() < this.breakerOpenUntil || this.breakerProbing) return 'reject';
    this.breakerProbing = true;
    return 'probe';
  }

  /**
   * Feeds one attempt's outcome to the breaker. Anything but a transport
   * failure proves the bridge reachable and closes the circuit. A transport
   * failure counts toward the threshold (failures caused by closing the
   * client do not) and reopens the circuit outright when it was the probe.
   */
  private recordBreakerOutcome(admission: 'pass' | 'probe', err: unknown): void {
    if (admission === 'probe') this.breakerProbing = false;
    if (!isTransportFailure(err)) {
      if (this.breakerOpenUntil !== 0) {
        this.onLog('bridge circuit closed', { src: 'bridge' }, 'debug');
      }
      this.breakerFailures = 0;
      this.breakerOpenUntil = 0;
      return;
    }
    if (this.closed) return;
    this.breakerFailures++;
    if (admission === 'probe' || this.breakerFailures >= this.breakerThreshold) {
      const openMs = Math.round(this.breakerCooldownMs * (1 + Math.random() * 0.5));
      this.breakerOpenUntil = Date.now() + openMs;
      this.onLog(
        'bridge circuit open',
        { src: 'bridge', failures: this.breakerFailures, openMs },
        'debug',
      );
    }
  }

  /**
   * Best-effort `{"cancel":"<id>"}` frame asking the bridge to cancel the
   * request `id` it is still running on `sock`. No response is expected; a
   * bridge that predates cancel frames answers with an error for id "", which
   * no pending call matches. A failed write is ignored: the socket's own error
   * and close handlers deal with a broken connection.
   */
  private sendCancel(sock: Socket, id: string): void {
    const frame: BridgeCancelFrame = { cancel: id };
    sock.write(encodeFrame(frame), () => undefined);
  }

  private async callImpl<Result, Params = unknown>(
    method: BridgeRequest['method'],
    params?: Params,
    opts: { onStream?: ((frame: BridgeStreamFrame) => void) | undefined; timeoutMs?: number } = {},
  ): Promise<Result> {
    if (this.closed) throw new BridgeError('transport', 'client is closed');
    if (!this.socket) await this.connect();

    const id = uuidv7();
    const req: BridgeRequest = { id, method, params };

    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    return await new Promise<Result>((resolve, reject) => {
      const sock = this.socket as Socket;
      const pending: PendingCall = {
        sock,
        method,
        startedAt: Date.now(),
        resolve: (v) => resolve(v as Result),
        reject,
        onStream: opts.onStream,
      };
      if (Number.isFinite(timeoutMs)) {
        pending.timer = setTimeout(() => {
          this.pending.delete(id);
          this.sendCancel(sock, id);
          const message = `bridge call ${method} timed out after ${timeoutMs}ms`;
          reject(
            OUTCOME_UNKNOWN_ON_TIMEOUT.has(method)
              ? new BridgeError(
                  'timeout',
                  `${message}; outcome unknown: the bridge was asked to cancel it but it may already have taken effect`,
                  { outcomeUnknown: true },
                )
              : new BridgeError('timeout', message),
          );
        }, timeoutMs);
      }
      this.pending.set(id, pending);
      sock.write(encodeFrame(req), (err) => {
        if (err) {
          this.pending.delete(id);
          if (pending.timer) clearTimeout(pending.timer);
          reject(new BridgeError('transport', err.message));
        }
      });
    });
  }

  private attachHandlers(sock: Socket) {
    // A fresh connection never inherits the partial frame of a previous one.
    this.frames.reset();
    sock.on('data', (chunk: Buffer) => {
      if (this.socket !== sock) return;
      let frames: Buffer[];
      try {
        frames = this.frames.push(chunk);
      } catch (err) {
        // A framing error means the stream is out-of-sync. Drop the
        // socket so the next call reconnects; do NOT mark the client
        // permanently closed (that would wedge every subsequent call).
        this.onLog('bridge frame decode error; dropping socket', {
          err: (err as Error).message,
        });
        this.frames.reset();
        for (const [, pending] of this.pending) {
          if (pending.timer) clearTimeout(pending.timer);
          pending.reject(new BridgeError('transport', (err as Error).message));
        }
        this.pending.clear();
        sock.destroy();
        this.socket = undefined;
        const wasConnected = this.hasEmittedConnectedForCurrentSocket;
        this.hasEmittedConnectedForCurrentSocket = false;
        if (wasConnected) {
          this.safeEmit('disconnected', 'frame-decode-error');
        }
        return;
      }
      for (const f of frames) {
        this.handleFrame(f);
      }
    });
    sock.on('close', () => {
      this.onLog('bridge socket closed');
      for (const [id, pending] of this.pending) {
        if (pending.sock !== sock) continue;
        if (pending.timer) clearTimeout(pending.timer);
        pending.reject(new BridgeError('transport', 'socket closed'));
        this.pending.delete(id);
      }
      const wasConnected = this.hasEmittedConnectedForCurrentSocket;
      this.hasEmittedConnectedForCurrentSocket = false;
      if (this.socket === sock) {
        this.socket = undefined;
        this.frames.reset();
      }
      if (wasConnected && !this.closed) {
        this.safeEmit('disconnected', 'socket-closed');
      }
    });
    sock.on('error', (err) => {
      this.onLog('bridge socket error', { err: err.message });
      const wasConnected = this.hasEmittedConnectedForCurrentSocket;
      this.hasEmittedConnectedForCurrentSocket = false;
      if (wasConnected && !this.closed) {
        this.safeEmit('disconnected', 'socket-error');
      }
    });
  }

  private handleFrame(payload: Buffer) {
    let raw: unknown;
    try {
      raw = JSON.parse(payload.toString('utf-8'));
    } catch {
      this.onLog('bridge frame invalid JSON');
      return;
    }
    if (isStreamFrameCandidate(raw)) {
      // A malformed stream frame (e.g. a stream kind this client does not know
      // yet) is only logged: dropping one progress line must not abort the call.
      const parsed = streamFrameSchema.safeParse(raw);
      if (!parsed.success) {
        this.onLog('malformed bridge frame', { err: describeIssues(parsed.error) });
        return;
      }
      const frame: BridgeStreamFrame = { ...parsed.data, data: parsed.data.data };
      this.deliverStreamFrame(frame);
      return;
    }
    const parsed = responseSchema.safeParse(raw);
    if (!parsed.success) {
      this.rejectMalformed(raw, describeIssues(parsed.error));
      return;
    }
    const obj: BridgeResponse = parsed.data;
    const p = this.pending.get(obj.id);
    if (!p) return;
    this.pending.delete(obj.id);
    if (p.timer) clearTimeout(p.timer);
    const rttMs = Date.now() - p.startedAt;
    if (obj.ok) {
      if (
        !this.hasEmittedConnectedForCurrentSocket &&
        p.method === 'ping' &&
        obj.result &&
        typeof obj.result === 'object'
      ) {
        const pingResult = obj.result as Partial<PingResult>;
        if (pingResult.pong === true && typeof pingResult.version === 'string') {
          this.hasEmittedConnectedForCurrentSocket = true;
          this.safeEmit('connected', {
            rttMs,
            version: pingResult.version,
            hostname: typeof pingResult.hostname === 'string' ? pingResult.hostname : '',
          });
        }
      }
      this.safeEmit('rtt', rttMs, p.method);
      p.resolve(obj.result);
    } else {
      const err = obj.error ?? { code: 'internal', message: 'no error object' };
      this.safeEmit('rpc-error', {
        method: p.method,
        code: err.code,
        message: err.message,
      });
      p.reject(new BridgeError(err.code, err.message, err.detail));
    }
  }

  /**
   * Hands a stream frame to its call's callback. A throwing callback must not
   * escape the socket 'data' handler (it would crash the process), so the call
   * fails with `internal` instead.
   */
  private deliverStreamFrame(frame: BridgeStreamFrame) {
    const pending = this.pending.get(frame.id);
    if (!pending?.onStream) return;
    try {
      pending.onStream(frame);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.onLog('bridge onStream callback threw', { method: pending.method, err: message });
      this.pending.delete(frame.id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(new BridgeError('internal', `stream callback failed: ${message}`));
    }
  }

  /**
   * Handles a frame that is valid JSON but not a response envelope. When it
   * still carries the id of a pending call, that call fails fast with
   * `internal` instead of waiting for its timeout; otherwise it is only logged.
   */
  private rejectMalformed(raw: unknown, reason: string) {
    this.onLog('malformed bridge frame', { err: reason });
    if (raw === null || typeof raw !== 'object') return;
    const id = 'id' in raw && typeof raw.id === 'string' ? raw.id : undefined;
    if (id === undefined) return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    p.reject(new BridgeError('internal', `malformed bridge response to ${p.method}: ${reason}`));
  }
}
