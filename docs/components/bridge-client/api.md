# `bridge-client` — API reference

Source: [`packages/bridge-client/src/`](../../../packages/bridge-client/src/)

## `BridgeClient`

Constructed with optional `BridgeClientOptions`. All RPC methods auto-connect on first call.

```ts
import { BridgeClient } from '@squad/bridge-client';

const client = new BridgeClient({ socketPath: '/run/panel-host-bridge/bridge.sock' });
```

### Constructor options

| Option | Type | Default | Description |
|---|---|---|---|
| `socketPath` | `string` | `BRIDGE_SOCKET_DEFAULT` (`/run/panel-host-bridge/bridge.sock`) | Unix socket path |
| `defaultTimeoutMs` | `number` | `15_000` | Timeout for unary calls. Streaming calls set their own. |
| `onLog` | `(msg, meta?, level?) => void` | no-op | Receives structured log lines; wire into pino or console. The per-RPC lines carry `level`: `'debug'` for `rpc <method> start` / `… ok`, `'warn'` for a failed attempt; connection and framing lines carry none (the caller picks, the API and workers use `info`) |
| `breaker` | `false \| { failureThreshold?: number; cooldownMs?: number }` | `{ failureThreshold: 3, cooldownMs: 3000 }` | Circuit breaker against an unreachable bridge (see below); `false` disables it |

---

### `connect(): Promise<void>`

Opens the Unix socket. Idempotent — safe to call multiple times; a pending connection is shared. Called automatically by any RPC method if the socket is not yet open.

---

### `close(): Promise<void>`

Gracefully closes the socket. Rejects all in-flight calls with `BridgeError('transport', 'client closed')`. Sets `closed = true`, preventing any future calls from reconnecting.

Do **not** call on the shared `app.bridge` instance from inside a per-request handler — use `app.makeBridgeClient()` for connections that should be closed per WebSocket.

---

### Transport-level retry

Idempotent unary methods perform exactly **one** transparent retry when the first attempt rejects with `BridgeError('transport', …)` (socket closed by peer, frame-decode error, write error). The client drops the broken socket, re-connects, and re-issues the request once. If the retry also fails, the error propagates.

| Auto-retries | Pass-through |
|---|---|
| `ping`, `hostInfo`, `hostMetrics` | `containerRun`, `containerStart`, `containerStop`, `containerRm` |
| `fileRead`, `fileAtomicWrite` | `hostAgentRestart`, `squadLogRetentionSweep` |
| `directoryDelete`, `listPanelDirs`, `listSquadContainers`, `ufwRule` | |
| `containerInspect`, `containerStats` | streaming methods (`containerLogsFollow`, `depotUpdate`, `dockerPrune`) |

Streaming methods are never retried — partial output would already have been delivered to the caller. State-changing container/host RPC's are not retried because we cannot safely tell whether the bridge processed the request before the socket dropped (e.g. `container_run` would risk creating a duplicate). Callers that need retry semantics for those should layer it themselves with appropriate idempotency guards.

The retry is skipped when the first attempt's failure opened the circuit breaker; the caller then gets that failure, not a fast-fail.

### Circuit breaker

Each client counts consecutive transport failures: a failed connect (the raw socket error, `syscall: 'connect'`) or a `BridgeError('transport', …)` such as `socket closed`. Failures caused by `close()` do not count. After `failureThreshold` of them (default 3) the circuit **opens** for `cooldownMs` (default 3000) plus up to 50 % random jitter. While it is open every call rejects at once with `BridgeError('transport', 'bridge circuit open after N consecutive transport failures; failing fast')`, without dialing the socket, so a stopped bridge costs no connect attempts and no retries.

Once the window has passed, the circuit is **half-open**: the next call goes out as the single probe and concurrent calls keep failing fast. If the probe reaches the bridge — any response, an error response or a timeout included — the circuit **closes** and the count resets; if it fails with a transport error the circuit opens again. Any call that reaches the bridge also resets the count while the circuit is closed. Transitions (`bridge circuit open` with `{ failures, openMs }`, `bridge circuit closed`) and fast-fails (`rpc <method> circuit open; failing fast`) are logged at `debug`.

With the API's 5 s heartbeat `ping` the probe is usually the heartbeat itself, so a down bridge is dialed about once per heartbeat instead of by every caller, and recovery is noticed on the first heartbeat after the window. The breaker is per client instance: a dedicated client from `makeBridgeClient()` starts closed.

### Timeouts and cancellation

When a call's timeout fires, the client rejects it with `BridgeError('timeout', 'bridge call <method> timed out after <N>ms…')` and sends a cancel frame `{ "cancel": "<request id>" }` on the connection the request went out on. The bridge cancels that request's context (killing e.g. the `docker` CLI it runs) and sends no response; a late response that still arrives is ignored. A bridge that predates cancel frames answers one with an `invalid_args` error for id `""`, which matches no call and is dropped. `containerLogsFollow` has no timeout and so is never cancelled this way.

Cancellation is best effort: the operation may already have taken effect. For the side-effecting methods (`container_run`, `container_run_rnsquadjs`, `container_start`, `container_stop`, `container_rm`, `depot_update`, `docker_prune`, `backup_run`, `backup_restore`, `squad_log_retention_sweep`, `host_agent_restart`) the message continues with `; outcome unknown: the bridge was asked to cancel it but it may already have taken effect` and the error carries `detail: { outcomeUnknown: true }`. Callers should re-read the state (e.g. `containerInspect`) before acting on such a timeout. The other methods only read or are safe to repeat.

### Unary methods

Each returns a `Promise` that resolves with the typed result or rejects with a `BridgeError`.

#### `ping(): Promise<PingResult>`

```ts
const { pong, version, hostname } = await client.ping();
```

| Field | Type |
|---|---|
| `pong` | `true` |
| `version` | `string` — bridge binary version |
| `hostname` | `string` |

---

#### `hostInfo(): Promise<HostInfo>`

Returns static host metadata.

| Field | Type |
|---|---|
| `hostname` | `string` |
| `os_name` | `string` |
| `os_version` | `string` |
| `kernel` | `string` |
| `arch` | `string` |
| `cpu_model` | `string` |
| `cpu_cores` | `number` |
| `ram_total_bytes` | `number` |
| `uptime_seconds` | `number` |
| `docker_version` | `string` |
| `ip_addresses` | `string[]` |

---

#### `hostMetrics(): Promise<HostMetrics>`

Returns a live metrics snapshot. `sampled_at` is ISO-8601 UTC.

| Field | Type |
|---|---|
| `cpu_percent` | `number` |
| `ram_used_bytes` | `number` |
| `ram_total_bytes` | `number` |
| `disk_used_bytes` | `number` |
| `disk_total_bytes` | `number` |
| `net_rx_bytes_per_sec` | `number` |
| `net_tx_bytes_per_sec` | `number` |
| `load_avg_1m/5m/15m` | `number` |
| `sampled_at` | `string` |

---

#### `fileRead(p: FileReadParams): Promise<{ content: string }>`

Reads an allowlisted config file. `path` must resolve inside `/var/lib/squad-panel/configs/{uuid}/ServerConfig/` or the saved path.

```ts
const { content } = await client.fileRead({ path: '/var/lib/squad-panel/configs/<uuid>/ServerConfig/Server.cfg' });
```

Throws `BridgeError('forbidden')` if the path is outside the allowlist.

---

#### `fileAtomicWrite(p: FileWriteParams): Promise<{ status: string }>`

Writes via a unique temp file plus rename (atomic on Linux ext4/XFS; concurrent writers of one path never interleave). Creates missing intermediate directories at `0755` without changing existing ones. Use this for all config and sentinel writes.

| Param | Type | Required |
|---|---|---|
| `path` | `string` | yes |
| `content` | `string` | yes |
| `mode` | `number` | no — omitted means `0644`; otherwise only `0o644`, `0o640`, `0o600`, anything else rejects with `BridgeError('forbidden')` |

---

#### `ufwRule(p: UfwRuleParams): Promise<{ output: string; status: string }>`

Adds or removes a UFW firewall rule.

| Param | Type | Values |
|---|---|---|
| `action` | `'add' \| 'remove'` | |
| `port` | `number` | 1024–65535 |
| `proto` | `'tcp' \| 'udp'` | |
| `comment` | `string` | optional; must match `^[a-z][a-z0-9-]{0,63}$` or the bridge rejects with `forbidden` |

---

#### `containerRun(p: ContainerRunParams): Promise<ContainerRunResult>`

Spawns a new Squad server container. Timeout: 60 s.

| Param | Type | Notes |
|---|---|---|
| `server_id` | `string` | UUID — sets the container name to `squad-{server_id}` |
| `image` | `string` | Must be `squad-server:latest` or `squad-panel/depot-init:latest` |
| `game_port` | `number` | |
| `query_port` | `number` | |
| `beacon_port` | `number` | |
| `rcon_port` | `number` | |
| `max_players` | `number` | optional, default 100 |
| `tickrate` | `number` | optional, default 50 |
| `multihome` | `string \| null` | optional bind address; the bridge rejects anything but an IP literal (#53) |
| `configs_host` | `string` | host path for ServerConfig bind-mount |
| `saved_host` | `string` | host path for Saved bind-mount |
| `depot_volume` | `string` | named volume for the SteamCMD depot |
| `ulimit_nofile` | `number` | optional open-file ulimit |
| `memory_mb` | `number \| null` | optional hard memory limit in MiB (`--memory`, swap capped to the same value), 256–1 048 576; omitted/`null` = unlimited (#157) |
| `memory_reservation_mb` | `number \| null` | optional soft memory limit in MiB (`--memory-reservation`), at most `memory_mb`, same range; omitted/`null` = none (#157) |
| `pids_limit` | `number \| null` | optional cap on the container's processes and threads (`--pids-limit`), 64–32 768; omitted/`null` = unlimited (#157) |

Returns `{ container_id: string; status: 'started' }`.

---

#### `containerStart(p: ContainerControlParams): Promise<{ status: string }>`

Starts a stopped container. Timeout: 30 s.

```ts
await client.containerStart({ name: 'squad-01903f7d-...', timeout_sec: 10 });
```

---

#### `containerStop(p: ContainerControlParams): Promise<{ status: string }>`

Gracefully stops a running container. Timeout: 120 s.

---

#### `containerRm(p: ContainerControlParams): Promise<{ status: string }>`

Removes a container, running or not — the bridge always runs `docker rm -f`. `ContainerControlParams` is `{ name, timeout_sec? }`, mirroring the Go `containerParams` struct; there is no `force` flag. Timeout: 30 s.

---

#### `containerInspect(p: ContainerControlParams): Promise<ContainerInspectResult>`

Returns Docker inspect data. Timeout: 10 s.

```ts
const { running, state, pid, exit_code } = await client.containerInspect({ name: 'squad-01903f7d-...' });
```

---

#### `containerStats(p: ContainerControlParams): Promise<ContainerStatsResult>`

Returns a live CPU/memory snapshot for a running container. Timeout: 10 s.

```ts
const { cpu_percent, mem_used_bytes, mem_limit_bytes } = await client.containerStats({ name: 'squad-01903f7d-...' });
```

---

#### `containerInspectBatch(p: ContainerBatchParams): Promise<ContainerInspectBatchResult>`

Inspects up to 64 containers with one docker fork: `{ names }` in, `{ containers }` out, one entry per distinct name in first-seen order, `state: 'not_found'` for a container docker does not know. Timeout: 15 s, retried once on a transport failure.

---

#### `containerStatsBatch(p: ContainerBatchParams): Promise<ContainerStatsBatchResult>`

Samples up to 64 containers with one `docker stats` fork (about two seconds in total instead of two seconds each): `{ names }` in, `{ stats }` out, `found: false` for an unknown container. Timeout: 30 s, retried once on a transport failure.

---

#### `panelDiskUsage(opts?: { force?: boolean }): Promise<PanelDiskUsage>`

Returns a structured breakdown of the panel's disk footprint on the host. The Go-side computation lives in `apps/bridge/internal/handlers/diskusage.go` (`panelDiskUsage`) and combines `du -sb` walks of the panel data root, a panel-owned filter on `docker image ls`, and `syscall.Statfs` for whole-host capacity; results are cached inside the bridge and served stale-while-revalidate (a report older than 5 minutes is still answered at once while a refresh runs in the background). E2E coverage against the live socket is in `apps/api/test/e2e/bridge-rpc.e2e.test.ts` (shape assertions plus a caching idempotence case). Timeout: 30 s.

Pass `{ force: true }` to ask the bridge to refresh: it starts a background `du`/`docker image ls`/`statfs` recompute (rate-limited bridge-side to one per 30 s, concurrent requests share one) and answers from the cache without waiting, so the new report shows up on the next call. Only the very first call after a bridge restart waits for the computation (at most 25 s, then it fails with `runtime_error` while the walk continues). The API surfaces this as `?refresh=1` on `GET /api/v1/host/disk-usage`. With no argument or `{}`, the client sends `params: {}` and the bridge returns a cached result if one is fresh enough.

| Field | Type | Description |
|---|---|---|
| `configs_bytes` | `number` | Bytes used by `/var/lib/squad-panel/configs/` |
| `saved_total_bytes` | `number` | Bytes used by the per-server directories under `/var/lib/squad-panel/saved/` (sum of `saved_per_server`) |
| `saved_per_server` | `{ uuid: string; bytes: number }[]` | Per-server breakdown of `saved/` (one entry per uuid sub-directory) |
| `depot_volume_bytes` | `number` | Size of the `squad-depot` named volume |
| `docker_volumes` | `{ name: string; bytes: number }[]` | Other panel-owned Docker volumes |
| `docker_images` | `{ repository: string; tag: string; bytes: number }[]` | Squad-related Docker images |
| `audit_archive_bytes` | `number` | Bytes used by the audit-archive directory |
| `total_panel_bytes` | `number` | Sum of all panel-owned categories |
| `host_total_bytes` | `number` | Total bytes on the filesystem hosting `/var/lib/squad-panel` |
| `host_used_bytes` | `number` | Used bytes on that filesystem |
| `computed_at` | `string` | ISO-8601 timestamp at which the bridge gathered the figures |
| `cache_age_seconds` | `number` | Age of the cached result in seconds (0 = fresh) |

```ts
const usage = await client.panelDiskUsage();
const panelShareOfHost = usage.total_panel_bytes / usage.host_total_bytes;

const fresh = await client.panelDiskUsage({ force: true });
console.log(fresh.cache_age_seconds); // 0
```

---

#### `squadLogRetentionSweep(): Promise<SquadLogRetentionSweepResult>`

Asks the bridge to sweep expired rotated Squad logs under the host saved tree. No params are accepted or sent; the bridge owns the root, glob, and retention duration. Timeout: 60 s. This method is not auto-retried, so a lost response does not turn into misleading deletion counters.

Deletion policy is enforced by the bridge:

- scans only `/var/lib/squad-panel/saved/{uuid}/Logs/`;
- deletes regular `SquadGame*.log` files only when `mtime + 10d < now`;
- never deletes exact `SquadGame.log`;
- continues after per-file errors and returns a bounded error summary.

| Field | Type | Description |
|---|---|---|
| `retention_days` | `number` | Fixed at `10`. |
| `cutoff` | `string` | ISO-8601 UTC cutoff used by the sweep. |
| `servers_scanned` | `number` | Valid UUID saved directories inspected. |
| `log_dirs_scanned` | `number` | Existing log directories read successfully. |
| `files_scanned` | `number` | Regular files seen in scanned log dirs. |
| `deleted_count` | `number` | Removed file count. |
| `deleted_bytes` | `number` | Removed byte count. |
| `error_count` | `number` | Total per-file/per-server errors. |
| `errors` | `{ server_id?: string; file?: string; error: string }[]` | First 20 error summaries. |

```ts
const result = await client.squadLogRetentionSweep();
console.log(result.deleted_count, result.deleted_bytes);
```

---

#### `hostAgentRestart(): Promise<HostAgentRestartResult>`

Asks the bridge to restart itself via systemd. Returns `{ status: 'restarting' }` before the socket closes. Timeout: 5 s.

---

### Streaming methods

Streaming calls accept an `onStream` callback that receives `BridgeStreamFrame` objects. The returned `Promise` resolves when the process exits.

#### `containerLogsFollow(p: ContainerLogsParams, onStream): Promise<{ exit_code: number }>`

Tails Docker logs for a running container in real-time. Timeout: `Infinity` — call `client.close()` to abort. The client never sends a cancel frame for a follow (that happens only on a timeout), so the bridge stops the follow (and its `docker logs -f`) only when the connection carrying it closes, or when the bridge shuts down; always run it on a dedicated client and close that client to stop it.

```ts
const done = client.containerLogsFollow(
  { name: 'squad-01903f7d-...', tail: 200 },
  (frame) => {
    // frame.stream: 'stdout' | 'stderr' | 'event'
    ws.send(JSON.stringify(frame.data));
  },
);
```

Use `app.makeBridgeClient()` — not the shared `app.bridge` — for this call. A long-running stream on the shared client starves sibling unary calls.

#### `depotUpdate(onStream): Promise<{ exit_code: number }>`

Spawns a transient `squad-panel/depot-init` container running `steamcmd +app_update 403240 validate`. Streams stdout/stderr. Timeout: 1 hour.

```ts
const done = client.depotUpdate((frame) => {
  installSocket.send(frame.data);
});
```

---

## Events

`BridgeClient` extends `EventEmitter`. Subscribers attach via the standard `on(event, handler)` / `off(event, handler)` API. All events are fire-and-forget — listener exceptions are caught and routed to `onLog`; the RPC dispatcher and reconnection logic do not depend on listener return values.

```ts
import { BridgeClient } from '@squad/bridge-client';

const client = new BridgeClient({ socketPath: '/run/panel-host-bridge.sock' });
client.on('connected', (info) => console.log('bridge up', info));
client.on('disconnected', (reason) => console.warn('bridge down', reason));
client.on('rpc-error', ({ method, code, message }) => console.warn(method, code, message));
client.on('rtt', (ms) => { if (ms > 50) console.warn('slow RPC', ms); });
```

| Event | Args | When fired |
|---|---|---|
| `connected` | `{ rttMs: number; version: string; hostname: string }` | After the **first successful `ping()` response on a freshly-opened socket** — not on raw socket connect. The `version` and `hostname` fields are read from the ping result; `rttMs` is `Date.now() - request_started_at`. Fires at most once per socket lifetime; reconnect re-arms it. |
| `disconnected` | `reason: 'socket-error' \| 'socket-closed' \| 'frame-decode-error' \| 'client-closed'` | Fired only if a `connected` event was previously emitted for the current socket — disconnects on a never-handshaked socket are silent. `client-closed` fires from `close()`; the other reasons fire from socket-level events / framing failures. |
| `rpc-error` | `{ method: string; code: BridgeErrorCode; message: string }` | After every response with `ok: false`. The corresponding `call()` promise rejects with `BridgeError(code, message)` immediately afterwards. Use this for per-method error counters / structured logging. |
| `rtt` | `rttMs: number, method: string` | After every successful (ok=true) response. `rttMs` is the wall-clock delay between dispatch and response handling — for long-running methods that is the operation's duration, so filter on `method` (e.g. `ping`) for transport latency. Streaming methods (`containerLogsFollow`, `depotUpdate`) only emit this when the final exit-code response arrives — per-frame RTT is not tracked. |

The api wires these into `app.diag.emit` from [`apps/api/src/plugins/bridge.ts`](../../../apps/api/src/plugins/bridge.ts) so they show up as `bridge.client.connected` / `bridge.client.disconnected` / `bridge.rpc.error` / `bridge.rtt.outlier` (only for a `ping` with `rttMs > 50`, throttled to one per 60 s) entries in the `diag:queue` Redis Stream. See [`docs/components/api/api.md`](../api/api.md#bridge-listener-event-kinds) for the API-side mapping.

---

## `BridgeError`

Thrown by every RPC method on failure. Defined in `src/errors.ts`.

Every frame the bridge sends is validated with zod before it is routed: a response needs `id: string`, `ok: boolean` and, when present, `error: { code, message, detail? }`; a stream frame needs `id`, `stream: 'stdout' | 'stderr' | 'event'` and `data`. A malformed response that carries a pending call's `id` rejects that call at once with `BridgeError('internal', 'malformed bridge response to <method>: …')` instead of letting it time out; other malformed frames (no usable id, an unknown stream kind) are logged as `malformed bridge frame` and dropped. `result` stays `unknown` at the envelope level and is typed per method.

```ts
import { BridgeError } from '@squad/bridge-client';

try {
  await client.fileRead({ path: '/etc/passwd' });
} catch (err) {
  if (err instanceof BridgeError) {
    console.error(err.code, err.message, err.detail);
  }
}
```

| `code` | Meaning |
|---|---|
| `forbidden` | Path or image outside the allowlist |
| `invalid_args` | Missing or malformed params |
| `not_found` | File read on a path that does not exist |
| `runtime_error` | Docker CLI or OS command failed |
| `timeout` | Client-side deadline exceeded; the bridge was sent a cancel frame. `detail.outcomeUnknown` is `true` for side-effecting methods |
| `internal` | Unexpected Go-side error, an error code this client does not know, or a malformed response envelope |
| `transport` | Socket-level error (socket closed, write failed) or a fast-fail while the circuit breaker is open. A failed connect surfaces as the raw socket error |

---

## `encodeFrame` / `decodeFrames`

Low-level framing utilities exported from `@squad/bridge-client` for tests. Production code uses these internally.

```ts
import { encodeFrame, decodeFrames, FrameTooLargeError } from '@squad/bridge-client';

const buf = encodeFrame({ id: 'x', method: 'ping' });
const { frames, remainder } = decodeFrames(buf);
```

Throws `FrameTooLargeError` if a payload exceeds `BRIDGE_MAX_FRAME_BYTES` (16 MiB).

The client itself reassembles incoming frames with `FrameAccumulator`: socket chunks are queued without copying and joined once per complete frame (its size is known from the header), so receiving a frame costs copying it about twice instead of once per chunk, and the leftover partial frame is copied out rather than pinning the joined buffer.
