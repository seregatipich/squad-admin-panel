# `bridge-client` — API reference

Source: [`packages/bridge-client/src/`](../../../packages/bridge-client/src/). Wire format, error codes and the semantics of every RPC are documented once in [bridge api.md](../bridge/api.md); this page covers only what the TypeScript client adds.

## `BridgeClient`

```ts
import { BridgeClient } from '@squad/bridge-client';
const client = new BridgeClient({ socketPath: '/run/panel-host-bridge/bridge.sock' });
```

All RPC methods auto-connect on first call. `connect()` is idempotent (a pending connection is shared). `close()` rejects in-flight calls with `BridgeError('transport', 'client closed')` and sets `closed = true`, so the client cannot reconnect afterwards; never call it on the shared `app.bridge`, use `app.makeBridgeClient()` for per-WebSocket connections.

| Option | Default | Description |
|---|---|---|
| `socketPath` | `BRIDGE_SOCKET_DEFAULT` (`/run/panel-host-bridge/bridge.sock`) | Unix socket path. The package reads no env vars; each caller passes `BRIDGE_SOCKET` or `PANEL_BRIDGE_SOCKET` ([environment-variables.md](../../operations/environment-variables.md)). |
| `defaultTimeoutMs` | `15_000` | Timeout for calls without their own. |
| `onLog` | no-op | `(msg, meta?, level?) => void`. Per-RPC lines carry `level` `'debug'` (`rpc <method> start` / `… ok`) or `'warn'` (failed attempt); connection/framing lines carry none. |
| `breaker` | `{ failureThreshold: 3, cooldownMs: 3000 }` | Circuit breaker; `false` disables it. |

## Methods

One typed wrapper per bridge method, in camelCase (`containerRun`, `fileAtomicWrite`, `panelDiskUsage`, …): [`client.ts`](../../../packages/bridge-client/src/client.ts). Param and result types are in [`types.ts`](../../../packages/bridge-client/src/types.ts); params and results mirror the bridge's [method reference](../bridge/api.md#methods). Streaming wrappers (`containerLogsFollow`, `depotUpdate`, `dockerPrune`, `backupRun`, `backupRestore`, `fileReadStream`) take an `onStream(frame)` callback (`BridgeStreamFrame`: `{ id, stream: 'stdout' | 'stderr' | 'event', data }`) and resolve with the final result (`{ exit_code }`) when the final response arrives. `containerRm` always forces; there is no `force` option.

Per-method timeout, retry and "outcome unknown" policy lives in one table, `BRIDGE_METHOD_POLICY` in [`bridge-methods.ts`](../../../packages/shared-config/src/bridge-methods.ts) (`method-policy.test.ts` pins it). A method without `timeoutMs` uses `defaultTimeoutMs`. Notable: `containerLogsFollow` has no timeout (`Infinity`); `depotUpdate` 1 h; `containerStop` 120 s; `containerRun` 60 s.

### Backpressure

A consumer that cannot keep up calls `client.pause()` (stops reading the socket; unread bytes fill the kernel buffer and block the bridge's writes) and `client.resume()` once drained. The log download route does this.

## Transport-level retry

Methods whose policy has `retry: true` (the read-only and idempotent ones: `ping`, `hostInfo`, `hostMetrics`, `fileRead`, `fileAtomicWrite`, `directoryDelete`, `listPanelDirs`, `listSquadContainers`, `ufwRule`, the inspect/stats calls, `backupSnapshots`, `squadLogList`) are retried exactly **once** when the first attempt rejects with `BridgeError('transport', …)`: the client drops the socket, reconnects and re-issues the request. Streaming and state-changing methods (`containerRun`/`Start`/`Stop`/`Rm`, `hostAgentRestart`, `squadLogRetentionSweep`, `panelDiskUsage`) are never retried, because it cannot be known whether the bridge processed them before the socket dropped. The retry is skipped when the first failure opened the circuit breaker.

## Circuit breaker

Each client counts consecutive transport failures (a failed connect, the raw socket error, or `BridgeError('transport', …)`; failures caused by `close()` do not count). After `failureThreshold` (3) the circuit **opens** for `cooldownMs` (3000) plus up to 50 % jitter; every call then rejects at once with `BridgeError('transport', 'bridge circuit open after N consecutive transport failures; failing fast')` without dialing. After the window the circuit is **half-open**: the next call is the single probe and concurrent calls keep failing fast. If the probe reaches the bridge (any response, error or timeout) the circuit closes and the count resets; a transport failure reopens it. Transitions and fast-fails are logged at `debug`. With the API's 5 s heartbeat `ping` the probe is usually the heartbeat itself. The breaker is per client instance: a client from `makeBridgeClient()` starts closed.

## Timeouts and cancellation

When a call's timeout fires, the client rejects with `BridgeError('timeout', 'bridge call <method> timed out after <N>ms…')` and sends a cancel frame `{ "cancel": "<id>" }` on the request's connection; a late response is ignored. Cancellation is best effort. For side-effecting methods (`outcomeUnknown` in the policy: container run/start/stop/rm, `container_run_rnsquadjs`, `depot_update`, `docker_prune`, `backup_run`, `backup_restore`, `squad_log_retention_sweep`, `host_agent_restart`) the message continues `; outcome unknown: the bridge was asked to cancel it but it may already have taken effect` and the error carries `detail: { outcomeUnknown: true }`; re-read state (e.g. `containerInspect`) before acting. `containerLogsFollow` is never cancelled this way: the bridge stops a follow only when its connection closes, so always run it on a dedicated client and close that client.

## Events

`BridgeClient` extends `EventEmitter`; listener exceptions are caught and routed to `onLog`.

| Event | Args | When |
|---|---|---|
| `connected` | `{ rttMs, version, hostname }` | After the first successful `ping()` response on a freshly opened socket (not on raw connect); at most once per socket, reconnect re-arms it. |
| `disconnected` | `'socket-error' \| 'socket-closed' \| 'frame-decode-error' \| 'client-closed'` | Only if `connected` fired for the current socket. |
| `rpc-error` | `{ method, code, message }` | After every `ok: false` response, just before the call rejects. |
| `rtt` | `rttMs, method` | After every successful response; for long methods it is the operation's duration, so filter on `method` (e.g. `ping`). Streaming methods emit it only on the final response. |

The api maps these onto diag events (`bridge.client.connected`, `bridge.client.disconnected`, `bridge.rpc.error`, `bridge.rtt.outlier` for a `ping` over 50 ms, throttled to one per 60 s) in [`apps/api/src/plugins/bridge.ts`](../../../apps/api/src/plugins/bridge.ts); see [api component](../api/api.md#bridge-listener-event-kinds).

## `BridgeError`

`src/errors.ts`; `code` is one of the bridge [error codes](../bridge/api.md#error-codes), with `detail?`. `timeout` and `transport` are client-generated; an error code the client does not know becomes `internal`. A failed connect surfaces as the raw socket error (`EACCES`, `ENOENT`).

Every incoming frame is validated with zod: a response needs `id: string`, `ok: boolean` and optionally `error: { code, message, detail? }`; a stream frame needs `id`, `stream`, `data`. A malformed response carrying a pending call's `id` rejects that call at once with `BridgeError('internal', 'malformed bridge response to <method>: …')`; other malformed frames (no usable id, unknown stream kind) are logged as `malformed bridge frame` and dropped.

## Framing helpers

`encodeFrame` / `decodeFrames` / `FrameTooLargeError` (exported for tests; `FrameTooLargeError` is thrown past `BRIDGE_MAX_FRAME_BYTES` = 16 MiB on encode and decode, and the value must match the Go side). Incoming data is reassembled by `FrameAccumulator`: chunks are queued without copying and joined once per complete frame.
