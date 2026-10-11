# Bridge — Data Model

The panel-host-bridge uses a custom binary framing protocol over a Unix domain socket. All data shapes are JSON.

---

## Wire framing

Source: `apps/bridge/internal/rpc/frame.go`.

Every message — request, response, and streaming frame — is prefixed with a 4-byte big-endian unsigned integer that specifies the payload length in bytes, followed immediately by the JSON payload.

```
| 4 bytes (uint32 BE) | N bytes (JSON) |
```

Maximum frame size: **16 MiB** (`MaxFrame = 16 << 20`). Frames larger than this are rejected with `ErrFrameTooLarge`.

---

## Request envelope

Source: `apps/bridge/internal/rpc/types.go`.

```json
{
  "id":     "req-1234",
  "method": "ping",
  "params": { ... }
}
```

| Field | Type | Description |
|---|---|---|
| `id` | string | Caller-assigned request identifier; echoed back in the response. |
| `method` | string | One of the whitelisted RPC methods (`BRIDGE_METHODS`). |
| `params` | object (optional) | Method-specific parameters. Omitted for methods that take no params (e.g., `host_info`). |
| `cancel` | string (optional) | Makes the frame a **cancel frame** (`{ "cancel": "<id>" }`, no `id`/`method`): cancel the in-flight request `<id>` on the same connection. Sent by the client when its own timeout for that request fires. The bridge cancels that request's context and sends no response; an unknown id is ignored. |

The `cancel` field is optional in both directions, so clients and bridges of different releases interoperate: an older client never sends it, and an older bridge decodes a cancel frame as a request with an empty id and method and answers `invalid_args` "unknown method" for id `""`, which no client is waiting on.

---

## Response envelope

```json
{
  "id":     "req-1234",
  "ok":     true,
  "result": { ... },
  "error":  null
}
```

| Field | Type | Description |
|---|---|---|
| `id` | string | Echoes the request id. |
| `ok` | bool | `true` on success, `false` on any error. |
| `result` | object \| null | Method-specific result object. Present only when `ok: true`. |
| `error` | ErrorObject \| null | Present only when `ok: false`. |

### `ErrorObject`

```json
{
  "code":    "forbidden",
  "message": "path \"/etc/passwd\" outside allowed roots"
}
```

| `code` | Meaning |
|---|---|
| `forbidden` | Path, image, container name, mode, port or argument rejected by policy (the error wraps `validate.ErrForbidden`; the code is chosen by `errors.Is`, never by matching error text). |
| `invalid_args` | JSON unmarshal failure or missing required field. |
| `not_found` | A file read targeted a path that does not exist. |
| `runtime_error` | OS-level or Docker CLI failure. |
| `timeout` | Operation exceeded its context deadline. |
| `internal` | Unexpected internal error. |

---

## Streaming frame

Produced by `container_logs_follow` and `depot_update` before the final response arrives. Frames are written to the same socket and interleaved with the regular length-prefix framing.

```json
{
  "id":     "req-1234",
  "stream": "stdout",
  "data":   "LogSquad: [2026.04.25-08.01.00:000][001]..."
}
```

| Field | Type | Description |
|---|---|---|
| `id` | string | Matches the originating request id. |
| `stream` | string | `"stdout"` or `"stderr"`. |
| `data` | JSON-encoded string | Log line chunk. The value is a JSON string (double-quoted, escape-encoded). |

After all streaming frames the final response frame is written (same framing, `ok: true/false`, `result.exit_code`).

---

## Per-method param and result shapes

### `ping`

**Params:** none.

**Result:**
```json
{ "pong": true, "version": "1.2.3", "hostname": "panel-host" }
```

---

### `host_info`

**Params:** none.

**Result** (source: `apps/bridge/internal/metrics/host.go`, `HostInfo` struct):
```json
{
  "hostname":       "panel-host",
  "os_name":        "Ubuntu",
  "os_version":     "22.04",
  "kernel":         "5.15.0-101-generic",
  "arch":           "amd64",
  "cpu_model":      "Intel Core i9-13900K",
  "cpu_cores":      24,
  "ram_total_bytes": 34359738368,
  "uptime_seconds": 86400,
  "docker_version": "25.0.3",
  "ip_addresses":   ["192.168.1.100", "10.0.0.1"]
}
```

---

### `host_metrics`

**Params:** none.

**Result** (source: `HostMetrics` struct):
```json
{
  "cpu_percent":         12.5,
  "ram_used_bytes":      4294967296,
  "ram_total_bytes":     34359738368,
  "disk_used_bytes":     107374182400,
  "disk_total_bytes":    536870912000,
  "net_rx_bytes_per_sec": 1048576,
  "net_tx_bytes_per_sec": 524288,
  "load_avg_1m":         1.25,
  "load_avg_5m":         1.10,
  "load_avg_15m":        0.95,
  "sampled_at":          "2026-04-25T08:00:00Z"
}
```

`cpu_percent` is a two-interval CPU utilisation sample (0–100 float). `disk_*` values are measured at the root filesystem or the configured `DiskRoot`.

---

### `file_read`

**Params:**
```json
{ "path": "/var/lib/squad-panel/configs/{uuid}/ServerConfig/Server.cfg" }
```

**Result:**
```json
{ "content": "[OnlineSubsystem]\nServerName=My Squad Server\n..." }
```

**Readable path allowlist:**
- `/var/lib/squad-panel/configs/{uuid}/ServerConfig/{file}.cfg` — all 19 allowed cfg files.
- `/var/lib/squad-panel/saved/{uuid}/` — Squad logs and workshop cache (any depth).
- Depot host path (default `/var/lib/docker/volumes/squad-depot/_data`, overridable via `PANEL_DEPOT_HOST_PATH`).
- `/var/lib/squad-panel/.first-owner-claimed` sentinel.

**Confinement:** the allowlist check is lexical, so every reader (`file_read`, `file_read_stream`, `squad_log_list`) also resolves the path inside a trust root through `os.Root`: `configs/{uuid}` and `saved/{uuid}` per server (their contents are bind-mounted read-write into the game container), the depot root, and `/var/lib/squad-panel` for the sentinel. A symlink or `..` that leaves the trust root fails the request, and a target that is not a regular file (FIFO, socket, device) is refused with `forbidden`. `squad_log_retention_sweep` resolves each server's `Logs` directory the same way inside `saved/{uuid}`.

---

### `file_atomic_write`

**Params:**
```json
{
  "path":    "/var/lib/squad-panel/configs/{uuid}/ServerConfig/Admins.cfg",
  "content": "[AdminList]\n...",
  "mode":    420
}
```

`mode` is an octal file permission as a decimal integer. Optional: omitted or `0` means `0644` (420); otherwise only `0644` (420), `0640` (416) and `0600` (384) are accepted and anything else is `forbidden`.

**Result:**
```json
{ "status": "written" }
```

**Writable path allowlist:**
- `/var/lib/squad-panel/configs/{uuid}/ServerConfig/{file}.cfg` — only the 19 allowed cfg files.
- `/var/lib/squad-panel/.first-owner-claimed` sentinel.

The depot path is **read-only** and not in the writable allowlist.

Writes a unique hidden temp file next to the target (`.<name>.*.tmp`), fsyncs it, applies `mode`, and `rename(2)`s it into place, so concurrent writers of one path never interleave. Missing parent directories are created at `0755`; existing ones keep their mode.

---

### `directory_delete`

**Params:**
```json
{ "path": "/var/lib/squad-panel/configs/019dbac8-ceb0-77ab-859b-bfa9a282ee2c" }
```

**Result:**
```json
{ "removed": true }
```

`removed` is `true` when `os.RemoveAll` actually unlinked something, `false` when the path did not exist (idempotent). Any other `RemoveAll` error surfaces as `runtime_error`.

**Path allowlist** (exact match, no children, no trailing slash, validated UUID):

- `/var/lib/squad-panel/configs/{uuid}` — per-server config root.
- `/var/lib/squad-panel/saved/{uuid}` — per-server saved-state root.

Anything else (depot root, sentinel, `ServerConfig/<file>`, traversal, non-UUID component) returns `forbidden`.

Used exclusively by the soft-delete orchestrator after backing up `.cfg` files to `config_versions`. See [`apps/api/src/lib/server-delete.ts`](../../../apps/api/src/lib/server-delete.ts).

---

### `ufw_rule`

**Params:**
```json
{
  "action":  "allow",
  "port":    7787,
  "proto":   "udp",
  "comment": "squad-game-0190abcd"
}
```

`action`: `"add"` or `"remove"`. `proto`: `"tcp"` or `"udp"`. `port`: 1024–65535. `comment` (optional): `^[a-z][a-z0-9-]{0,63}$`.

**Result:**
```json
{ "output": "Rule added", "status": "done" }
```

`remove` is idempotent: ufw's `Could not delete non-existent rule` (printed with exit 0 or 1 depending on the ufw version) is reported as success, so a retry after a lost reply does not turn a completed delete into a failure.

---

### `container_run`

**Params:**
```json
{
  "server_id":    "0190abcd-...",
  "image":        "squad-server:latest",
  "game_port":    7787,
  "query_port":   27165,
  "beacon_port":  15000,
  "rcon_port":    21114,
  "max_players":  100,
  "tickrate":     50,
  "multihome":    "0.0.0.0",
  "configs_host": "/var/lib/squad-panel/configs/{uuid}/ServerConfig",
  "saved_host":   "/var/lib/squad-panel/saved/{uuid}",
  "depot_volume": "squad-depot",
  "ulimit_nofile": 65536,
  "memory_mb": 8192,
  "memory_reservation_mb": 6144,
  "pids_limit": 2048
}
```

`server_id` must be a valid UUID v4/v7 (lowercase hex). `image` must be one of the two allowlisted images (see below). `configs_host` must be exactly `/var/lib/squad-panel/configs/{server_id}/ServerConfig` and `saved_host` exactly `/var/lib/squad-panel/saved/{server_id}` after cleaning (`validate.ServerConfigsMount` / `validate.ServerSavedMount`); the cleaned paths are what get mounted. `depot_volume` must equal `"squad-depot"`. Ports must be in `1024..65535`, `multihome` a literal IP address, and each `extra_args` token must pass `validate.ServerExtraArg`.

`memory_mb`, `memory_reservation_mb` and `pids_limit` are optional resource limits of the container (#157). Omitted, `null` or `0` leave the limit unset, which is how a request from a release that predates them behaves, so an old API works against a new bridge; a new API against an old bridge starts the container unlimited, because the old bridge ignores the fields, so update the host bridge before relying on the limits. A set value is bounded by `validate.ServerMemoryMB` (256..1048576 MiB) and `validate.ServerPidsLimit` (64..32768), and a reservation above `memory_mb` is refused; a violation answers `forbidden` before docker is invoked. The runner formats the validated integers into `--memory <n>m --memory-swap <n>m` (swap equal to the limit, so the limit is a real ceiling), `--memory-reservation <n>m` and `--pids-limit <n>`, ahead of the image name. The bounds exist in Go (`validate/server.go`) and TypeScript (`packages/shared-types/src/server-settings.ts`); a shared-types test fails when they differ.

**Result:**
```json
{ "container_id": "a1b2c3d4e5f6", "status": "started" }
```

---

### `container_start`

**Params:**
```json
{ "name": "squad-0190abcd-..." }
```

**Result:**
```json
{ "status": "started" }
```

---

### `container_stop`

**Params:**
```json
{ "name": "squad-0190abcd-...", "timeout_sec": 60 }
```

`timeout_sec` defaults to 60 when 0 or omitted. Docker sends SIGTERM first, then SIGKILL after the timeout.

**Result:**
```json
{ "status": "stopped" }
```

---

### `container_rm`

**Params:**
```json
{ "name": "squad-0190abcd-..." }
```

Runs `docker rm -f`. If the container does not exist the call succeeds silently.

**Result:**
```json
{ "status": "removed" }
```

---

### `container_inspect`

**Params:**
```json
{ "name": "squad-0190abcd-..." }
```

**Result:** JSON object matching Docker inspect output, including at minimum:

```json
{
  "state":         "running",
  "running":       true,
  "started_at":    "2026-04-25T06:00:00Z",
  "finished_at":   null,
  "image":         "squad-server:latest",
  "pid":           12345,
  "restart_count": 0,
  "exit_code":     137,
  "oom_killed":    true,
  "error":         "signal: killed"
}
```

`oom_killed` is Docker's `State.OOMKilled` (always present). `error` is Docker's `State.Error`, omitted when empty.

---

### `container_inspect_batch`

**Params:** `{ "names": ["squad-0190abcd-...", "squad-0190abce-..."] }` (at most 64 names, each in the container-name allowlist).

**Result:** `{ "containers": [ <container_inspect result>, ... ] }`: one entry per distinct name, in first-seen order; a container docker does not know is `{ "name": ..., "state": "not_found", "running": false, ... }`.

---

### `container_stats_batch`

**Params:** `{ "names": [...] }` as for `container_inspect_batch`.

**Result:** `{ "stats": [ <container_stats result>, ... ] }`: one entry per distinct name, in first-seen order; an unknown container is `{ "name": ..., "found": false }`.

---

### `container_stats`

**Params:**
```json
{ "name": "squad-0190abcd-..." }
```

**Result:** CPU and memory stats from `docker stats --no-stream`.

```json
{
  "cpu_percent":     12.5,
  "mem_used_bytes":  2147483648,
  "mem_limit_bytes": 8589934592
}
```

---

### `container_logs_follow`

**Params:**
```json
{ "name": "squad-0190abcd-...", "tail": 50, "drop_stderr": true }
```

`drop_stderr` (optional, default `false`): skip the container's stderr instead of streaming it.

`tail`: number of historical lines to emit before live tailing. Default 0 (no history). `--tail` is always passed to `docker logs`, so 0 or a negative value never replays the whole log; values above 5000 are clamped to 5000.

**Streaming frames:** `stream: "stdout"` or `"stderr"`, each carrying the text of one or more log lines: chunks of a pipe are merged until 64 KiB are buffered or 50 ms have passed since the first buffered byte.

**Final result:**
```json
{ "exit_code": 0 }
```

`exit_code` reflects the Docker CLI exit code; it is 0 when the container exits cleanly or the context is cancelled.

**Cancellation:** every request runs with its own context, a child of a per-connection context that is cancelled when the client closes or half-closes (`socket.end()`) its connection, or when a frame can no longer be written. The API stops a follow by ending its dedicated connection, which kills the `docker logs --follow` process; `file_read_stream` stops the same way. A single request is cancelled by a cancel frame for its id (see [Request envelope](#request-envelope)), which the client sends when its timeout fires. A shutdown drain cancels follows at once (see [api.md](api.md#shutdown)).

---

### `depot_update`

**Params:** none.

Spawns a transient `squad-panel/depot-init:latest` container (named `squad-depot-init-<UTC timestamp>-<8 hex>`) that runs `steamcmd +app_update 403240 validate` against the `squad-depot` named volume. Only one update runs at a time: a call made while another is in flight fails at once with `runtime_error` (`operation already in progress: depot_update cannot start while depot_update is running`).

**Streaming frames:** stdout/stderr from the steamcmd session.

**Final result:**
```json
{ "exit_code": 0 }
```

---

### `host_agent_restart`

**Params:** none.

Schedules `systemctl restart panel-host-bridge.service` to run after a 250 ms flush delay, allowing the response frame to reach the client before systemd kills the process.

**Result:**
```json
{ "status": "restarting" }
```

---

### `panel_disk_usage`

**Params:** none (request must still be a JSON object: `{}`).

**Result** (source: `panelDiskUsageResult` in `apps/bridge/internal/handlers/diskusage.go`):

```json
{
  "configs_bytes":       12345,
  "saved_total_bytes":   67890,
  "saved_per_server":    [
    { "uuid": "019dbaa5-1234-7abc-8def-0123456789ab", "bytes": 67890 }
  ],
  "depot_volume_bytes":  53687091200,
  "docker_volumes":      [
    { "name": "squad-depot",          "bytes": 53687091200 },
    { "name": "squad-panel_pg-data",  "bytes": 524288000 },
    { "name": "squad-panel_redis-data","bytes": 16777216 }
  ],
  "docker_images": [
    { "repository": "squad-server",            "tag": "latest", "bytes": 4294967296 },
    { "repository": "squad-panel/depot-init",  "tag": "latest", "bytes": 314572800 }
  ],
  "audit_archive_bytes": 0,
  "total_panel_bytes":   58880131941,
  "host_total_bytes":    1099511627776,
  "host_used_bytes":     549755813888,
  "computed_at":         "2026-04-28T15:50:00Z",
  "cache_age_seconds":   0
}
```

| Field | Type | Source |
|---|---|---|
| `configs_bytes` | int64 | `du -sb /var/lib/squad-panel/configs`, 0 when missing. |
| `saved_total_bytes` | int64 | `du -sb /var/lib/squad-panel/saved`, 0 when missing. |
| `saved_per_server` | array | `du -sb` per immediate subdirectory of `saved/`. Empty array when `saved/` is missing. |
| `depot_volume_bytes` | int64 | Bytes attributed to the `squad-depot` Docker volume. Already counted inside `docker_volumes`; surfaced separately for the operator UI. |
| `docker_volumes` | array | Panel-owned Docker volumes (`docker volume inspect` + `du`), limited to `squad-depot`, `squad-panel_pg-data`, `squad-panel_redis-data`. Always non-null. |
| `docker_images` | array | Docker images from `docker image ls` filtered to repos `squad-server`, `squad-panel/depot-init`, `squad-panel/api`, `squad-panel/web`, `squad-panel/worker`. Always non-null. |
| `audit_archive_bytes` | int64 | `du -sb /var/lib/squad-panel/audit-archive`, 0 when missing. |
| `total_panel_bytes` | int64 | `configs_bytes + saved_total_bytes + audit_archive_bytes + sum(docker_volumes.bytes) + sum(docker_images.bytes)`. The depot volume is already in `docker_volumes`, so it is **not** added a second time. |
| `host_total_bytes` | int64 | `int64(statfs.Blocks) * int64(statfs.Bsize)` of `/var/lib/squad-panel` (or its parent if missing). |
| `host_used_bytes` | int64 | `int64(statfs.Blocks - statfs.Bavail) * int64(statfs.Bsize)`. |
| `computed_at` | string | RFC 3339 UTC timestamp; stable across cache hits. |
| `cache_age_seconds` | int | `0` on a fresh compute, otherwise `floor(time.Since(stored).Seconds())`. |

The full result is cached in-process (`panelDiskCacheTTL`, 5 minutes) and served stale-while-revalidate: a cached report is always answered at once with `cache_age_seconds` advanced, and once it is older than the TTL (or `force` asks, at most every 30 s) `du`, `statfs` and `docker image ls` run in the background. See [`panel_disk_usage`](./api.md#panel_disk_usageforce--paneldiskusageresult).

---

## Path allowlists

Source: `apps/bridge/internal/validate/docker.go` and `apps/bridge/internal/validate/paths.go`.

### Readable paths

Any path that matches one of:
1. `/var/lib/squad-panel/configs/{uuid}/ServerConfig/{file}.cfg` where `{uuid}` matches `^[a-f0-9]{8}-...$` and `{file}` is in the cfg file allowlist.
2. `/var/lib/squad-panel/saved/{uuid}/` (any depth).
3. The depot host path: `/var/lib/docker/volumes/squad-depot/_data` by default, overridable by `PANEL_DEPOT_HOST_PATH` env var.
4. `/var/lib/squad-panel/.first-owner-claimed` (exact path).

### Writable paths

Only:
1. `/var/lib/squad-panel/configs/{uuid}/ServerConfig/{file}.cfg` — same cfg file allowlist as above.
2. `/var/lib/squad-panel/.first-owner-claimed` (exact path).

### Deletable directories (`directory_delete` only)

Exact-match-only roots; no children, no trailing slash, UUID-validated:
1. `/var/lib/squad-panel/configs/{uuid}` (validator: `PanelServerRoot`).
2. `/var/lib/squad-panel/saved/{uuid}` (validator: `PanelServerRoot`).

### Allowed cfg files (19 total)

`Admins.cfg`, `Bans.cfg`, `CustomOptions.cfg`, `ExcludedFactions.cfg`, `ExcludedLevels.cfg`, `ExcludedLayers.cfg`, `LayerRotation.cfg`, `LayerVoting.cfg`, `LayerVotingLowPlayers.cfg`, `LayerVotingNight.cfg`, `LevelRotation.cfg`, `License.cfg`, `MOTD.cfg`, `Rcon.cfg`, `RemoteAdminListHosts.cfg`, `RemoteBanListHosts.cfg`, `Server.cfg`, `ServerMessages.cfg`, `VoteConfig.cfg`.

---

## Image allowlist

Source: `apps/bridge/internal/validate/docker.go`.

| Constant | Value |
|---|---|
| `ServerImage` | `squad-server:latest` |
| `DepotInitImage` | `squad-panel/depot-init:latest` |

Any `container_run` request with an image not in this set is rejected with `forbidden`.

---

## Container name patterns

Source: `apps/bridge/internal/validate/docker.go`.

| Pattern | Used for |
|---|---|
| `^squad-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$` | Running Squad server containers |
| `^squad-depot-init-[0-9]{14}(-[a-f0-9]{8})?$` | Transient depot-init containers (timestamp plus random suffix) |

---

## Constants

| Constant | Value |
|---|---|
| `PanelDataRoot` | `/var/lib/squad-panel` |
| `PanelConfigsRoot` | `/var/lib/squad-panel/configs` |
| `PanelSavedRoot` | `/var/lib/squad-panel/saved` |
| `DepotVolumeName` | `squad-depot` |
| `MaxFrame` | 16 MiB |
