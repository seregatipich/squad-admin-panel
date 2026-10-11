# `bridge` — RPC API

The bridge speaks length-prefixed JSON-RPC over `/run/panel-host-bridge/bridge.sock`. Method names are pinned by [`packages/shared-config/src/bridge-methods.ts`](../../../packages/shared-config/src/bridge-methods.ts) — keep that file, [`packages/bridge-client/src/client.ts`](../../../packages/bridge-client/src/client.ts), and [`apps/bridge/internal/handlers/handlers.go`](../../../apps/bridge/internal/handlers/handlers.go) in sync in the same commit.

## Wire format

Every frame (request, response, stream chunk) is:

```
4-byte big-endian uint32 length  |  UTF-8 JSON payload
```

`MaxFrame = 16 MiB` (`BRIDGE_MAX_FRAME_BYTES`) caps every **encoded** frame. An incoming frame above it drops the connection. A response whose encoding would exceed it (e.g. a `file_read` of a ~10 MiB file whose bytes expand under JSON escaping) is replaced by a `runtime_error` response for the same `id`; use `file_read_stream` for large files. A stream frame that cannot be sent closes the connection. Each frame is written with a single `write(2)`, so concurrent responses on one connection never interleave. Once a frame's first byte has arrived the rest must follow within 30 s, otherwise the bridge closes the connection (`frame_read_timeout` in the `bridge.client.disconnected` diag event); an idle connection is never timed out.

```json
// request
{ "id": "req-uuid-v7", "method": "container_run", "params": { /* see below */ } }

// stream frame(s) — for streaming methods only
{ "id": "req-uuid-v7", "stream": "stdout", "data": "Update state (0x61) downloading, progress: 50.0%" }

// final response
{ "id": "req-uuid-v7", "ok": true, "result": { "exit_code": 0 } }
// or
{ "id": "req-uuid-v7", "ok": false, "code": "forbidden", "message": "image not in allowlist" }
```

Streaming methods (`BRIDGE_STREAMING_METHODS`): `container_logs_follow`, `depot_update`, `docker_prune`, `backup_run`, `backup_restore`, `file_read_stream`. `docker_prune` runs `docker system prune -a -f --filter label!=panel.preserve=true`; every panel-built image (`docker/*.Dockerfile`) carries `LABEL panel.preserve=true`, so unused panel images — the stopped rnsquadjs/restic sidecars' images and the previous release's images that `scripts/rollback-stand.sh` restarts — survive it. They interleave `stream:'stdout'` / `stream:'stderr'` chunks with the final response on the same connection.

A client can also send a cancel frame, `{ "cancel": "<id>" }`, to cancel its in-flight request `<id>` on the same connection; it gets no response. The `bridge-client` sends one when its timeout for that request fires. Older bridges answer it with an inert `invalid_args` error for id `""` — see [data-model.md](data-model.md#request-envelope).

## Concurrency and shutdown

Each request on a connection runs in its own goroutine. At most **256** requests may run at once on one connection (`maxConcurrentRequests` in `cmd/panel-host-bridge/requests.go`); `container_logs_follow` does not count against the limit. A request over the limit is rejected at once with `runtime_error` `bridge busy: 256 requests already running on this connection` rather than queued, so the read loop — and the cancel frames it reads — never blocks.

### Shutdown

On SIGTERM/SIGINT the bridge notifies systemd `STOPPING=1`, closes its listener and starts a **drain**:

1. Every connection stops reading new requests (requests that were already buffered get `runtime_error` `bridge is shutting down`), and `container_logs_follow` handlers are cancelled at once — they never end on their own.
2. Requests already running keep their contexts for up to **20 s** (`shutdownDrainTimeout`) and their responses are still written; a connection closes as soon as its last request finishes.
3. After the 20 s the remaining handler contexts are cancelled (killing their child processes), and the process exits at most **5 s** later (`shutdownHardStopGrace`) even if a handler ignores cancellation.

The whole stop therefore takes at most ~25 s, well inside the unit's `TimeoutStopSec` (systemd default 90 s). Clients see the connection close and reconnect; systemd keeps the socket, so new connections queue until the restarted bridge accepts them.

## Authentication

For every new connection the bridge reads `SO_PEERCRED` and looks up the caller's primary group. Non-`panel` callers get an error frame and the connection is closed.

## Error codes

| Code | Meaning |
|---|---|
| `forbidden` | Argument violated the allowlist (path, image, container name, etc.). |
| `invalid_args` | Parameter validation failed (missing required field, wrong shape). |
| `not_found` | The file or directory a read targeted does not exist (`file_read`, `file_read_stream`, `file_read_tail`). |
| `runtime_error` | External command exited non-zero, timed out, or OS error. |
| `timeout` | Client-only: timeout before the reply arrived; the client sends a cancel frame for the request. |
| `internal` | Unexpected bridge bug — logged with full context. |
| `transport` | Client-only: socket closed mid-call, or the client's circuit breaker is open. |

## Methods

All 29 RPC methods from `BRIDGE_METHODS`. The dispatch switch is in `handlers/handlers.go`; the handlers live in one file per domain next to it (`fs.go`, `container.go`, `backup.go`, `diskusage.go`, `retention.go`, `firewall.go`). Request shapes match the Go handlers; the TS client mirrors them in [`packages/bridge-client/src/client.ts`](../../../packages/bridge-client/src/client.ts).

### Liveness / host

#### `ping()` → `{ pong, version, hostname }`

Liveness probe. Always succeeds.

#### `host_info()` → `HostInfo`

Static host snapshot.

```ts
{
  hostname: string;
  os_name: string;
  os_version: string;
  kernel: string;
  arch: string;
  cpu_model: string;
  cpu_cores: number;
  ram_total_bytes: number;
}
```

#### `host_metrics()` → `HostMetrics`

Live sample. CPU% and net rates are deltas against the previous `host_metrics` call's cached counters (the first call, or one within 200 ms of the previous, reports 0). Net rates sum only physical interfaces — `lo`, `veth*`, `docker*` and `br-*` are skipped so container traffic is not counted several times — and an interface that appeared, disappeared or reset its counters contributes 0 instead of wrapping around. `cpu_percent` is clamped to 0–100.

### Files

All file methods are restricted to:

- `/var/lib/squad-panel/configs/{uuid}/ServerConfig/<allowed-cfg-name>` (RW)
- `/var/lib/squad-panel/saved/{uuid}/**` (RW)
- `/var/lib/docker/volumes/squad-depot/**` (RO)
- `/var/lib/squad-panel/.first-owner-claimed` (read + atomic_write, exact-match only — sentinel for the first-owner claim trick; see [`docs/architecture/decisions.md`](../../architecture/decisions.md#2026-04-25--steam-only-login--steam_id64-pk--dual-anchor-first-owner-trick))

Allowed cfg filenames are pinned by `ALLOWED_CONFIG_FILES` in `shared-config` (19 files: `Admins.cfg`, `Bans.cfg`, …, `VoteConfig.cfg`).

#### `file_read({ path })` → `{ content }`

Up to 16 MiB. Anything outside the allowlist returns `forbidden`.

#### `file_atomic_write({ path, content, mode? })` → `{ status: 'written' }`

Writes a unique hidden sibling temp file (`os.CreateTemp`, `.<name>.*.tmp`), fsyncs, chmods it to `mode`, then `rename(2)`s it over the target, so concurrent writers of one path never interleave (the last rename wins). Missing parent directories are created at `0755`; directories that already exist keep their mode (the installer's `0750` on `configs/` and `saved/` is never widened).

`mode` is optional: omitted or `0` means `0644`; only `0644`, `0640` and `0600` are accepted, anything else (world-writable, setuid/setgid/sticky bits, bits above the permission mask) is rejected with `forbidden`.

#### `directory_delete({ path })` → `{ removed: boolean }`

`os.RemoveAll(path)` against the **exact** per-server data root. Used by the soft-delete orchestrator after backing up configs into `config_versions`.

Path allowlist (validated by `validate.PanelServerRoot` against the fixed roots in [`apps/bridge/internal/validate/docker.go`](../../../apps/bridge/internal/validate/docker.go)): the path must be **exactly** one of:

- `/var/lib/squad-panel/configs/{uuid}` — the per-server config root.
- `/var/lib/squad-panel/saved/{uuid}` — the per-server saved-state root.

Where `{uuid}` matches the canonical UUID v4/v7 regex. No trailing slash, no traversal, no children of the root, no other prefix. Anything else (including a `ServerConfig` subpath, the depot root, or `/etc/passwd`) returns `forbidden`.

**Idempotent**: a missing directory returns `{ removed: false }` (not an error). A real removal returns `{ removed: true }`. Any non-`ENOENT` failure surfaces as `runtime_error`.

```json
// success
{ "id": "req-1", "ok": true, "result": { "removed": true } }
// idempotent miss
{ "id": "req-2", "ok": true, "result": { "removed": false } }
// allowlist miss (sub-path, traversal, bad uuid, unknown root, file path)
{ "id": "req-3", "ok": false, "code": "forbidden", "message": "..." }
```

### Network

#### `ufw_rule({ action, proto, port, comment? })` → `{ output, status }`

Adds/removes a panel-managed firewall rule. Only ports ≥ 1024 are accepted; `proto` is `tcp` | `udp`. `comment` is optional; when present it must match `^[a-z][a-z0-9-]{0,63}$` (the panel's own `squad-<kind>-<8 hex>` tags), otherwise `forbidden`.

### Containers

The bridge composes `docker run` from structured params. Allowed images: `squad-server:latest` and `squad-panel/depot-init:latest`. Container names must match `SERVER_CONTAINER_REGEX` (`squad-<uuid>`).

#### `container_run({ image, name, env, mounts, host_network, user, read_only, ports? })` → `{ container_id }`

The bridge composes (for a Squad server):

```
docker run -d --network host --user 1001:1001 --read-only \
  --log-driver json-file --log-opt max-size=10m --log-opt max-file=5 \
  -v squad-depot:/squad:ro \
  -v /var/lib/squad-panel/configs/{uuid}/ServerConfig:/squad/SquadGame/ServerConfig:rw \
  -v /var/lib/squad-panel/saved/{uuid}:/squad/SquadGame/Saved:rw \
  squad-server:latest RANDOM=ALWAYS Port=… QueryPort=… … -log [extra_args…]
```

Both `container_run` and `container_run_rnsquadjs` cap container logs at 10 MiB x 5 files, like the compose services' `x-logging`. Docker fixes log options at creation, so containers created before this change keep unbounded logs until they are recreated (reinstall or remove + start the server). The sidecar also gets `--label panel.preserve=true` so `docker_prune` spares it and its `--pull never` image.

#### RNSquadJS sidecar config tree

`container_run_rnsquadjs({ server_id, env })` runs the per-server RNSquadJS sidecar (`--user 1001:1001`, read-only, no capabilities). The api renders `/run/squad-panel/rnsquadjs/{uuid}/config.json` itself (tmp file + rename, [`apps/api/src/lib/rnsquadjs.ts`](../../../apps/api/src/lib/rnsquadjs.ts)) right before it calls this method, and the bridge then owns every permission on that tree. On each launch it asserts:

| Path | Owner | Mode | Why |
| --- | --- | --- | --- |
| `/run/squad-panel/rnsquadjs` | `root:panel` | `0770` | the api creates `{uuid}` in it, as uid 0 or as an unprivileged uid in the panel group |
| `{uuid}/` | `root:panel` | `0770` | the api replaces `config.json` here; root ownership keeps a uid-0 api without `CAP_DAC_OVERRIDE` able to write as the owner |
| `{uuid}/config.json` | `root:1001` | `0640` | bound read-only at `/app/config.json`; the sidecar reads it through the group bits and cannot change it |
| `{uuid}/sock/` | `1001` | `0770` | bound rw at `/run/panelBridge`, the only sidecar-writable level |

Every level is opened `O_PATH|O_NOFOLLOW` relative to its parent descriptor and changed through that descriptor (`fchownat(AT_EMPTY_PATH)`, and `chmod` through its `/proc/self/fd` link), so a symlink swapped in by a writer of the tree fails closed and the bridge never needs read access to a directory a non-root api created. The launch fails before `docker run` when `config.json` is missing, a symlink or anything else than a regular file (docker would otherwise create a directory at the bind source), and with `forbidden` when it has more than one hard link (a hard link would aim the chown at another file).

Whatever wrote `config.json` — a uid-0 api, an older api that chowned it to `1001:1001 0600`, or an api in the panel group that cannot chown at all — the launch leaves the same state, which is what lets the api move off uid 0 without a flag day: see [Running the api without root](../../operations/deployment.md#running-the-api-without-root).

`forbidden` on:

- image outside allowlist
- name not matching `SERVER_CONTAINER_REGEX`
- `configs_host` other than exactly `/var/lib/squad-panel/configs/{server_id}/ServerConfig`, or `saved_host` other than exactly `/var/lib/squad-panel/saved/{server_id}` (the cleaned path is what gets mounted)
- any port outside `1024..65535`
- `multihome` that is not a literal IPv4/IPv6 address
- an `extra_args` token that is not `-?Name[=value]` (no whitespace, quotes, `:` or `[`), or that names `ExecCmds`/`Exec` or a setting the bridge derives itself (`Port`, `QueryPort`, `BeaconPort`, `RCONPORT`, `RCONIP`, `MULTIHOME`, `FIXEDMAXPLAYERS`, `FIXEDMAXTICKRATE`)

#### `container_start({ name })` → `{ status: 'started' }`

#### `container_stop({ name, timeout? })` → `{ status: 'stopped' }`

Sends SIGTERM, waits up to `timeout` seconds, then SIGKILL.

#### `container_rm({ name, force? })` → `{ status: 'removed' }`

#### `container_inspect({ name })` → `ContainerInspectResult`

Wraps `docker inspect <name>`. Returns `state: "not_found"` when the container is gone (not an error). Includes `oom_killed` (Docker `State.OOMKilled`) and, when non-empty, `error` (Docker `State.Error`), which the API's crash diagnostics read.

#### `container_inspect_batch({ names })` → `{ containers: ContainerInspectResult[] }`

`docker inspect` for up to 64 containers with **one** docker fork instead of one per container (about 29 MB RSS and 0.1-0.25 s each on the reference host). `names` are checked against the same container-name allowlist as `container_inspect`; duplicates are collapsed. The result has one entry per distinct name in first-seen order; a container docker does not know is reported with `state: "not_found"`, exactly like the single call. A name outside the allowlist or a list over 64 is `forbidden` and nothing reaches docker. The status-reconciler uses it for every tick.

#### `container_stats({ name })` → `ContainerStatsResult`

One-shot `docker stats --no-stream` sample of one container (about 2 s on the reference host).

#### `container_stats_batch({ names })` → `{ stats: ContainerStatsResult[] }`

`docker stats --no-stream` for up to 64 containers with **one** fork. `docker stats` takes about two seconds per call however many containers it covers, so sampling N servers one by one cost N times that. Same allowlist, ordering and deduplication as `container_inspect_batch`; an unknown container is reported with `found: false`. docker aborts the whole call at the first unknown name, so the bridge drops that name and repeats the call for the rest. The metrics-sampler uses it every 30 s.

#### `container_logs_follow({ name, tail?, drop_stderr? })` → streams stdout/stderr, returns `{ exit_code }`

Output is delivered as stream frames merged per pipe: text is buffered for up to 50 ms or 64 KiB and sent as one frame, so a burst of 8 KiB pipe reads is one frame, not dozens. The text a client reassembles is unchanged; stdout and stderr frames may be reordered against each other by up to 50 ms. `drop_stderr: true` skips the container's stderr entirely (the bridge discards the pipe), for callers that only read `stdout` frames. Backfill is `tail` lines (0 = none, clamped to 5000); the bridge never follows without `--tail`, so the whole log history is never replayed. Long-lived — clients should use a per-WebSocket bridge connection (`app.makeBridgeClient()`), not the shared `app.bridge`.

At most 64 follows run at once per bridge process; past that the call fails with `runtime_error` `too many concurrent log follows (limit 64)` instead of spawning another root `docker logs --follow` (#1298).

### Depot

#### `depot_update({ validate? })` → streams stdout/stderr, returns `{ exit_code }`

Spawns a transient `squad-panel/depot-init` container that runs `steamcmd +app_update 403240 [validate] +quit` against the shared `squad-depot` volume. `steamcmd` arg composition happens **inside the bridge** — callers don't pass tokens. Initial run takes ~25 minutes.

### Operational visibility

#### `panel_disk_usage({ force? })` → `PanelDiskUsageResult`

Reports panel-owned on-disk footprint by combining `du -sb` walks of `/var/lib/squad-panel/{configs,saved,audit-archive}`, `docker image ls --format '{{json .}}'` filtered to panel-owned images (plus `docker volume inspect` and a `du` for the panel-owned volumes), and `statfs(/var/lib/squad-panel)` for whole-host capacity. The walks run as `ionice -c3 nice -n 19 du -sb` (each prefix only when the binary exists) so they do not compete with the game servers.

The method is stale-while-revalidate. A cached report is always answered at once, however old, with `cache_age_seconds` advanced. Once it is older than 5 minutes a refresh starts in the background and a later call sees it; a failing refresh keeps the stale report on offer and is retried at most every 30 s. Only a call that finds no report at all (the first after a bridge restart) waits for the computation, for at most 25 s, which stays below the client's 30 s timeout: past that it fails with `runtime_error` "still being computed for the first time; retry in a few seconds" while the walk carries on and fills the cache. At most one computation runs at a time. Every `du`/`docker` probe runs under a 2-minute deadline, and a `docker volume inspect` failure other than "no such volume" fails the computation instead of being reported as a missing volume.

Optional params:

| Field | Type | Default | Description |
|---|---|---|---|
| `force` | bool | `false` | A hint to refresh: starts a background recompute (`du` + `docker image ls` + `statfs`) unless the last one began less than 30 s ago, and **still answers from the cache** without waiting (only a call with no cached report waits). The recomputed report replaces the cache for the next call. The API exposes this as `?refresh=1` on `GET /api/v1/host/disk-usage`. |

The wire input has no caller-controlled paths, so there is no path allowlist. The method's allowlist is internal:

- Filesystem walks: `<panel_root>/configs`, `<panel_root>/saved` (plus per-server subdirs by listing immediate children), `<panel_root>/audit-archive`. Missing directories are reported as zero, never as an error. `panel_root` defaults to `/var/lib/squad-panel`.
- Docker volumes counted: `squad-depot`, `squad-panel_pg-data`, `squad-panel_redis-data`. All other volumes are dropped.
- Docker images counted (any tag): `squad-server`, `squad-panel/depot-init`, `squad-panel/api`, `squad-panel/web`, `squad-panel/worker`. All other images are dropped.

Response shape:

| Field | Type | Description |
|---|---|---|
| `configs_bytes` | int64 | `du -sb /var/lib/squad-panel/configs` |
| `saved_total_bytes` | int64 | Sum of `saved_per_server` (the saved tree is walked once, per server; loose files directly under `saved/` are not counted) |
| `saved_per_server` | array of `{ uuid, bytes }` | Per-server `du` of each immediate subdir of `saved/`. Empty array when `saved/` is missing or has no children. |
| `depot_volume_bytes` | int64 | Bytes attributed to the `squad-depot` Docker named volume. Already included in `docker_volumes`; surfaced separately for convenience. **Not added to `total_panel_bytes` to avoid double-counting.** |
| `docker_volumes` | array of `{ name, bytes }` | Panel-owned Docker volume sizes. Always a non-null JSON array. |
| `docker_images` | array of `{ repository, tag, bytes }` | Panel-owned Docker image sizes. Always a non-null JSON array. |
| `audit_archive_bytes` | int64 | `du -sb /var/lib/squad-panel/audit-archive`, 0 when missing. |
| `total_panel_bytes` | int64 | `configs_bytes + saved_total_bytes + audit_archive_bytes + sum(docker_volumes.bytes) + sum(docker_images.bytes)`. Depot volume is **not** added separately. |
| `host_total_bytes` | int64 | `statfs.Blocks * statfs.Bsize` for `panel_root` (or its parent if `panel_root` is missing). |
| `host_used_bytes` | int64 | `(statfs.Blocks - statfs.Bavail) * statfs.Bsize` for the same target. |
| `computed_at` | string | RFC 3339 UTC timestamp of the underlying compute. Stable across cache hits within the 5-minute TTL. |
| `cache_age_seconds` | int | `0` on a fresh compute; `floor(seconds since computed_at)` on a cache hit. |

Errors: returns `runtime_error` with a descriptive message when `du`, `statfs`, or `docker image ls` fail and no cached report exists. There is no `forbidden` path because no caller input feeds into a path or shell argument.

#### `squad_log_retention_sweep({ archive_server_ids })` → `SquadLogRetentionSweepResult`

Deletes expired rotated Squad log files from the host saved tree. The only accepted param is `archive_server_ids: string[]` (LOG-3, #51) — the set of server UUIDs whose expiring logs must be archived before deletion. Callers still cannot pass a path, glob, or retention duration, and the bridge owns every filesystem path: it scans only `/var/lib/squad-panel/saved/{uuid}/Logs/` and stages archives only under `$PANEL_BACKUP_DUMP_ROOT` (`${DATA_DIR}/backup-dump`). Unknown keys (e.g. a caller-supplied `path`) are rejected as `invalid_args`.

Deletion policy:

- delete only regular files whose basename matches `SquadGame*.log`;
- never delete exact `SquadGame.log`, even if its `mtime` is older than 10 days;
- delete only when `mtime + 10d < now`;
- skip non-UUID saved subdirectories and missing log directories;
- for a server in `archive_server_ids`, copy the expiring file into `$PANEL_BACKUP_DUMP_ROOT/log-archive/{uuid}/{name}` **before** deleting it (the restic `backup` sidecar snapshots this path via `RESTIC_BACKUP_SOURCES=/data`). A copy failure is recorded as an error and the file is **not** deleted — never removed unarchived;
- continue on per-file/per-server errors and return a bounded error summary.

Response shape:

| Field | Type | Description |
|---|---|---|
| `retention_days` | int | Fixed at `10`. Not configurable in this slice. |
| `cutoff` | string | RFC 3339 UTC cutoff timestamp (`now - 10d`). |
| `servers_scanned` | int | Count of valid UUID saved directories inspected. |
| `log_dirs_scanned` | int | Count of existing `saved/{uuid}/Logs` directories read successfully. |
| `files_scanned` | int | Count of regular files found in scanned log dirs. |
| `deleted_count` | int | Count of files removed. |
| `deleted_bytes` | int64 | Sum of removed file sizes before deletion. |
| `archived_count` | int | Count of files copied into the backup staging tree before deletion. |
| `archived_bytes` | int64 | Sum of archived file sizes. |
| `error_count` | int | Total errors encountered while continuing the sweep. |
| `errors` | array | First 20 error summaries: `{ server_id?, file?, error }`. |

Errors: `invalid_args` if an unknown param key is supplied or an `archive_server_ids` entry is not a valid server UUID. OS-level per-file failures (including archive-copy failures) are captured in the response instead of failing the whole RPC.

### Self

#### `host_agent_restart()` → `{ status: 'restarting' }`

Asks systemd to restart `panel-host-bridge.service`. Used by the panel's "rotate bridge" admin action; the socket stays activated so callers reconnect transparently.

## Diagnostic events (journald)

The bridge does NOT connect to Redis directly — pulling Redis credentials into the privileged daemon would widen the attack surface. Instead the bridge writes structured JSON lines to **stderr**, which systemd captures into the journal. `worker-diag-flush` runs `journalctl -u panel-host-bridge -o json -f` as a subprocess, parses each line, and `XADD`s entries with `DIAG_EVENT == '1'` into `diag:queue` under the same shape as native producers.

Every emit is a single line of JSON on `os.Stderr`:

```json
{
  "DIAG_EVENT": "1",
  "ts": "2026-04-29T10:00:00Z",
  "component": "bridge",
  "kind": "bridge.client.connected",
  "severity": "info",
  "message": "panel peer connected",
  "uid": 1000,
  "pid": 4242,
  "user": "squad"
}
```

The `DIAG_EVENT` field is the marker the forwarder filters on — any other stderr line (slog logs, journald metadata) is ignored. Payload keys are merged flat into the top-level record; the forwarder splits them back out into the `payload` JSON field on the Redis Stream.

Helper: [`handlers.DiagLog(component, kind, severity, message, payload)`](../../../apps/bridge/internal/handlers/handlers.go) in `apps/bridge/internal/handlers/handlers.go`. Its writer is `handlers.DiagSink` (defaults to `os.Stderr`; tests swap it for a buffer).

### Emitted kinds

| Kind | Severity | When | Payload |
|---|---|---|---|
| `bridge.client.connected` | `info` | After `auth.ResolvePeer` succeeds in `cmd/panel-host-bridge/main.go::serveConn`. | `{ uid, pid, user }` |
| `bridge.client.disconnected` | `info` (peer EOF) / `warn` (untrusted-peer reject) | `defer` inside `serveConn`. | `{ reason: 'eof' \| 'shutdown' \| 'read_frame_error' \| 'untrusted_peer', uid, pid, user, err? }` |
| `bridge.panic` | `fatal` | Inside the `defer recover()` block of `Dispatcher.Handle`. The handler still returns `rpc.NewErrorResponse(req.ID, internal, ...)` so the client sees a normal error frame. | `{ method, request_id, recovered }` |
| `bridge.signal.sigterm` | `info` | First line of the SIGTERM/SIGINT handler in `main.go`, before the listener is closed and the [shutdown drain](#shutdown) starts. | `{ signal, version }` |
| `bridge.host_agent_restart` | `info` | First line of the `host_agent_restart` handler, before the delayed `systemctl restart` goroutine is scheduled. | `{ request_id }` |

These are complementary to the API-side `bridge.client.connected` / `bridge.client.disconnected` / `bridge.rpc.error` emits produced by `apps/api/src/plugins/bridge.ts` from the TS bridge-client perspective. The Go-side emits cover the case where the API is offline or the bridge restarts independently.

### Forwarder requirements

`worker-diag-flush` runs the forwarder; see [`docs/components/workers/worker-diag-flush/configuration.md`](../workers/worker-diag-flush/configuration.md) for the journald bind-mounts and the `DIAG_JOURNALD_*` knobs.

## Adding a new method

If you add a method, three sources must change in the same commit:

1. Append to `BRIDGE_METHODS` in [`packages/shared-config/src/bridge-methods.ts`](../../../packages/shared-config/src/bridge-methods.ts).
2. Add the typed wrapper in [`packages/bridge-client/src/client.ts`](../../../packages/bridge-client/src/client.ts).
3. Implement the handler + validator in [`apps/bridge/internal/handlers/handlers.go`](../../../apps/bridge/internal/handlers/handlers.go) and the matching `validate.*` package.

Add a case to [`apps/api/test/e2e/bridge-rpc.e2e.test.ts`](../../../apps/api/test/e2e/bridge-rpc.e2e.test.ts) covering both the success and the forbidden paths.
