# `bridge` — RPC API

Length-prefixed JSON-RPC over `/run/panel-host-bridge/bridge.sock`. The method set is a closed allowlist kept in lockstep in [`packages/shared-config/src/bridge-methods.ts`](../../../packages/shared-config/src/bridge-methods.ts) (names, per-method timeout/retry policy), [`packages/bridge-client/src/client.ts`](../../../packages/bridge-client/src/client.ts) (typed wrappers, param/result types in `types.ts`) and [`apps/bridge/internal/handlers/handlers.go`](../../../apps/bridge/internal/handlers/handlers.go) (dispatch switch; handlers sit beside it in `fs.go`, `container.go`, `backup.go`, `diskusage.go`, `retention.go`, `firewall.go`). Argument allowlists: `apps/bridge/internal/validate/`.

## Wire format

Every frame (request, response, stream chunk) is a 4-byte big-endian uint32 length followed by a UTF-8 JSON payload (`apps/bridge/internal/rpc/`).

- `MaxFrame = 16 MiB` (`BRIDGE_MAX_FRAME_BYTES`) caps every encoded frame. An incoming frame above it drops the connection. A response that would exceed it (e.g. `file_read` of a ~10 MiB file expanded by JSON escaping) is replaced by `runtime_error` for the same `id`; use `file_read_stream` for large files. A stream frame that cannot be sent closes the connection.
- Each frame is one `write(2)`, so concurrent responses never interleave. Once a frame's first byte has arrived the rest must follow within 30 s or the bridge closes the connection (`frame_read_timeout` in the `bridge.client.disconnected` diag event); an idle connection is never timed out.

```json
{ "id": "req-uuid-v7", "method": "container_run", "params": { } }                       // request
{ "id": "req-uuid-v7", "stream": "stdout", "data": "…" }                                 // stream frame (streaming methods)
{ "id": "req-uuid-v7", "ok": true, "result": { "exit_code": 0 } }                        // final response
{ "id": "req-uuid-v7", "ok": false, "error": { "code": "forbidden", "message": "…" } }  // final error
```

`params` is omitted for methods that take none (`panel_disk_usage` still accepts `{}`). `stream` is `stdout`, `stderr` or `event`.

Streaming methods (`BRIDGE_STREAMING_METHODS`): `container_logs_follow`, `depot_update`, `docker_prune`, `backup_run`, `backup_restore`, `file_read_stream`. They interleave stream frames with the final response on the same connection.

**Cancel frame.** `{ "cancel": "<id>" }` (no `id`/`method`) cancels the in-flight request `<id>` on the same connection; no response is sent and an unknown id is ignored. `bridge-client` sends it when its timeout fires. The field is optional both ways, so releases interoperate: an older bridge decodes the frame as a request with an empty id and answers `invalid_args` "unknown method" for id `""`, which no client waits on.

### Error codes

| Code | Meaning |
|---|---|
| `forbidden` | Path, image, container name, mode, port or argument rejected by policy (chosen by `errors.Is(validate.ErrForbidden)`, never by error text), or a method outside the role of the socket the call arrived on ([roles](README.md#sockets-and-roles)). |
| `invalid_args` | JSON unmarshal failure, missing required field, unknown param key. |
| `not_found` | A read (`file_read`, `file_read_stream`) targeted a path that does not exist. |
| `runtime_error` | External command exited non-zero, OS error, or an over-limit/busy condition. |
| `timeout` | Operation exceeded its context deadline (the client also uses it for its own timeout, sending a cancel frame). |
| `internal` | Unexpected bridge bug (logged with full context). |
| `transport` | Client-only: socket closed mid-call or circuit breaker open. |

### Authentication

For every new connection the bridge reads `SO_PEERCRED` and checks the caller's **primary** GID against the `panel` group; others get an error frame and are closed. See [README](README.md#group-membership). Each request is then checked against the role of the socket the connection arrived on; a method outside it answers `forbidden` without running ([README](README.md#sockets-and-roles)).

### Concurrency and shutdown

Each request runs in its own goroutine, at most **256** at once per connection (`maxConcurrentRequests`, `cmd/panel-host-bridge/requests.go`; `container_logs_follow` is exempt). A request over the limit is rejected at once with `runtime_error` `bridge busy: 256 requests already running on this connection`.

On SIGTERM/SIGINT the bridge notifies systemd `STOPPING=1`, closes its listener and drains: buffered new requests get `runtime_error` `bridge is shutting down`; `container_logs_follow` handlers are cancelled at once; running requests keep their contexts for up to **20 s** (`shutdownDrainTimeout`), then are cancelled, and the process exits at most **5 s** later (`shutdownHardStopGrace`). Clients see the close and reconnect; systemd keeps the socket, so new connections queue until the restarted bridge accepts them.

## Path allowlists

`apps/bridge/internal/validate/docker.go` and `paths.go`. `{uuid}` is a canonical lowercase UUID v4/v7. The check is lexical; readers additionally resolve inside a trust root through `os.Root` (`configs/{uuid}`, `saved/{uuid}`, the depot root, `/var/lib/squad-panel` for the sentinel), so a symlink or `..` leaving it fails, and a non-regular target (FIFO, socket, device) is `forbidden`.

| Operation | Allowed paths |
|---|---|
| Read | `/var/lib/squad-panel/configs/{uuid}/ServerConfig/<allowed>.cfg`; `/var/lib/squad-panel/saved/{uuid}/**`; depot `/var/lib/docker/volumes/squad-depot/_data` (override `PANEL_DEPOT_HOST_PATH`); `/var/lib/squad-panel/.first-owner-claimed` (exact) |
| Write (`file_atomic_write`) | `…/configs/{uuid}/ServerConfig/<allowed>.cfg`; `.first-owner-claimed` (exact). The depot is read-only. |
| Delete (`directory_delete`) | Exactly `/var/lib/squad-panel/configs/{uuid}`, `/var/lib/squad-panel/saved/{uuid}` or `/run/squad-panel/rnsquadjs/{uuid}`; no children, trailing slash or traversal |

Allowed cfg names are `ALLOWED_CONFIG_FILES` in `shared-config` (19 files, `Admins.cfg` … `VoteConfig.cfg`). `container_run` image: `squad-server:latest` only (`depot_update` hardcodes `squad-panel/depot-init:latest`). Container names: `^squad-<uuid>$` (`SERVER_CONTAINER_REGEX`) and `^squad-depot-init-[0-9]{14}(-[a-f0-9]{8})?$`. The `.first-owner-claimed` sentinel: see [decisions](../../architecture/decisions.md#steam-only-login-identity-anchor-is-playerssteam_id64).

## Methods

### Liveness / host

- `ping()` -> `{ pong, version, hostname }`. Always succeeds.
- `host_info()` -> `{ hostname, os_name, os_version, kernel, arch, cpu_model, cpu_cores, ram_total_bytes, uptime_seconds, docker_version, ip_addresses[] }` (`apps/bridge/internal/metrics/host.go`).
- `host_metrics()` -> `{ cpu_percent, ram_used_bytes, ram_total_bytes, disk_used_bytes, disk_total_bytes, net_rx_bytes_per_sec, net_tx_bytes_per_sec, load_avg_1m/5m/15m, sampled_at }`. CPU% and net rates are deltas against the previous call's cached counters (the first call, or one within 200 ms, reports 0); `cpu_percent` is clamped 0-100. Net rates sum physical interfaces only (`lo`, `veth*`, `docker*`, `br-*` skipped); an interface that appeared, vanished or reset contributes 0.
- `host_agent_restart()` -> `{ status: 'restarting' }`. Schedules `systemctl restart panel-host-bridge.service` after a 250 ms flush delay so the response reaches the client; the socket stays activated, callers reconnect.

### Files

- `file_read({ path })` -> `{ content }`. Up to 16 MiB; outside the allowlist is `forbidden`.
- `file_read_stream({ path, chunk_size? })` -> stream frames, then `{ bytes_sent }`. Chunk default 1 MiB, capped at 8 MiB. Stops when the connection ends.
- `file_atomic_write({ path, content, mode? })` -> `{ status: 'written' }`. Writes a unique hidden temp file (`.<name>.*.tmp`), fsyncs, chmods, `rename(2)`s over the target, so concurrent writers never interleave (last rename wins). Missing parents are created `0755`; existing directories keep their mode. `mode` is a decimal integer: omitted/`0` = `0644`; only `0644` (420), `0640` (416), `0600` (384) are accepted, anything else is `forbidden`.
- `directory_delete({ path })` -> `{ removed }`. `os.RemoveAll` on an exact per-server root (table above), used by soft-delete after backing configs up into `config_versions` ([`server-delete.ts`](../../../apps/api/src/lib/server-delete.ts)). Idempotent: missing dir is `{ removed: false }`; other failures are `runtime_error`.
- `list_panel_dirs()` -> immediate child directory names of `configs`, `saved` and the sidecar root (`sidecars`). Takes no path. The api uses it to find orphan directories whose UUID is not in the DB.
- `squad_log_list({ path })` -> `{ files: [{ name, size, mtime, is_live }] }`. Lists `SquadGame*.log` in a `saved/{uuid}/Logs` directory; `is_live` marks the active `SquadGame.log`.

### Network

- `ufw_rule({ action, proto, port, comment?, from? })` -> `{ output, status }`. `action` is `add` | `remove`, `proto` `tcp` | `udp`, `port` 1024-65535, `comment` optional `^[a-z][a-z0-9-]{0,63}$` (panel tags `squad-<kind>-<8 hex>`); violations are `forbidden`. `from` is optional: absent means every source (`ufw allow <port>/<proto>`), present restricts the rule to one IP address or canonical CIDR block (`ufw allow from <from> to any port <port> proto <proto>`). An empty `from`, `any`, the unspecified address and a zero-length prefix (`0.0.0.0/0`, `::/0`) are `forbidden` (`validate.UFWSource`), so a restriction cannot silently turn back into "Anywhere". Adding a restricted rule (`add` with `from`) also removes the unrestricted rule for the same port and protocol, the form installs created before #262: the restricted rule goes in first, the unrestricted one is then deleted (ufw matches a delete on port, protocol and source, not on the comment, so the restricted rule is never matched; "non-existent rule" counts as done), and a failure of that second step is returned as an error because the port would still be open to everyone. The audit target of such a call reads `add <port>/<proto> from <from> + remove <port>/<proto>`. A restricted rule is removed with the same `from`. The panel uses `from` for each server's RCON TCP rule ([`PANEL_RCON_SOURCE_CIDR`](../../operations/environment-variables.md)). `remove` is idempotent: ufw's "Could not delete non-existent rule" (exit 0 or 1 by version) is reported as success.

### Containers

The bridge composes `docker run` from structured params, never raw flags.

- `container_run({ server_id, image, game_port, query_port, beacon_port, rcon_port, max_players?, tickrate?, multihome?, configs_host, saved_host, depot_volume, extra_args?, ulimit_nofile?, memory_mb?, memory_reservation_mb?, pids_limit? })` -> `{ container_id, status: 'started' }`. Equivalent to:

  ```
  docker run -d --network host --user 1001:1001 --read-only \
    --log-driver json-file --log-opt max-size=10m --log-opt max-file=5 \
    -v squad-depot:/squad:ro \
    -v /var/lib/squad-panel/configs/{uuid}/ServerConfig:/squad/SquadGame/ServerConfig:rw \
    -v /var/lib/squad-panel/saved/{uuid}:/squad/SquadGame/Saved:rw \
    squad-server:latest RANDOM=ALWAYS Port=… QueryPort=… … -log [extra_args…]
  ```

  `forbidden` on: image outside the allowlist; `server_id` not a UUID; `configs_host` other than exactly `/var/lib/squad-panel/configs/{server_id}/ServerConfig` or `saved_host` other than exactly `/var/lib/squad-panel/saved/{server_id}` after cleaning (the cleaned path is mounted); `depot_volume` other than `squad-depot`; a port outside `1024..65535`; `multihome` that is not a literal IP; an `extra_args` token that is not `-?Name[=value]` (no whitespace, quotes, `:` or `[`), names `ExecCmds`/`Exec`, or names a setting the bridge derives (`Port`, `QueryPort`, `BeaconPort`, `RCONPORT`, `RCONIP`, `MULTIHOME`, `FIXEDMAXPLAYERS`, `FIXEDMAXTICKRATE`).

  Resource limits `memory_mb` (256..1048576 MiB), `memory_reservation_mb` (at most `memory_mb`) and `pids_limit` (64..32768) are optional; omitted/`null`/`0` leaves the limit unset. They become `--memory <n>m --memory-swap <n>m` (swap equal, so a real ceiling), `--memory-reservation <n>m`, `--pids-limit <n>`. Violations answer `forbidden` before docker runs. An old bridge ignores the fields (container starts unlimited), so update the host bridge before relying on them. Bounds live in `validate/server.go` and `packages/shared-types/src/server-settings.ts`; a shared-types test fails when they differ.

  Logs are capped at 10 MiB x 5 files (Docker fixes log options at creation, so older containers stay unbounded until recreated).
- `container_run_rnsquadjs({ server_id, env })` runs the per-server RNSquadJS sidecar (`--user 1001:1001`, read-only, no capabilities, `--label panel.preserve=true`, `--pull never`, same log cap). See [sidecar config tree](#rnsquadjs-sidecar-config-tree).
- `container_start({ name })` -> `{ status: 'started' }`.
- `container_stop({ name, timeout_sec? })` -> `{ status: 'stopped' }`. SIGTERM, wait `timeout_sec` (default 60), then SIGKILL.
- `container_rm({ name })` -> `{ status: 'removed' }`. Always `docker rm -f`; a missing container succeeds silently.
- `container_inspect({ name })` -> `{ id, name, state, running, pid, started_at, finished_at, exit_code, image, restart_count, labels, oom_killed, error? }`. `id` is Docker's container Id: it survives restarts and changes only when the container is recreated (log-ingest keys its log cursor on it; empty for a gone container). A gone container is `state: "not_found"` (not an error). `oom_killed` is Docker `State.OOMKilled`; `error` is `State.Error`, omitted when empty.
- `container_inspect_batch({ names })` -> `{ containers[] }`. Up to 64 names, one docker fork, same allowlist as the single call; duplicates collapsed, first-seen order, each entry with its `id`, unknown = `state: "not_found"` with an empty `id`. A name outside the allowlist or a list over 64 is `forbidden` and nothing reaches docker. Used by the status-reconciler every tick.
- `container_stats({ name })` -> `{ name, found, cpu_percent, mem_used_bytes, mem_limit_bytes, mem_percent, pids, sampled_at }`. One `docker stats --no-stream` sample (about 2 s).
- `container_stats_batch({ names })` -> `{ stats[] }`. As the inspect batch, unknown = `found: false`. docker aborts at the first unknown name, so the bridge drops it and repeats for the rest. Used by the metrics-sampler every 30 s.
- `container_logs_follow({ name, tail?, since?, drop_stderr? })` -> stream frames, then `{ exit_code }`. `since` (an RFC 3339 UTC timestamp with `Z`, at most nanosecond precision, from 2020-01-01 to one minute ahead; anything else `forbidden`) becomes `--since` before `--tail`: Docker keeps the lines stamped at or after it, and replays history only when `tail > 0`. Chunks are merged per pipe (buffered up to 50 ms or 64 KiB per frame; stdout and stderr may reorder by up to 50 ms). `tail` is always passed to `docker logs` (default 0, clamped to 5000), so history is never replayed in full. `drop_stderr: true` discards stderr. At most 64 follows run per bridge process; beyond that `runtime_error` `too many concurrent log follows (limit 64)`. Long-lived: use a per-WebSocket client (`app.makeBridgeClient()`), never the shared `app.bridge`. Cancelled when the client closes or half-closes its connection, which kills `docker logs --follow`.
- `list_squad_containers()` -> `{ containers[], sidecars[] }`: names matching `squad-{uuid}` and `rnsquadjs-{uuid}`. Used to find orphans.

### Depot, prune, backup

- `depot_update({ validate? })` -> stream, `{ exit_code }`. Spawns a transient `squad-panel/depot-init` container (`squad-depot-init-<UTC timestamp>-<8 hex>`) running `steamcmd +app_update 403240 [validate] +quit` against the `squad-depot` volume; steamcmd args are composed inside the bridge. First run takes ~25 min. A second call while one runs fails at once with `runtime_error` `operation already in progress`.
- `docker_prune()` -> stream, `{ exit_code }`. `docker system prune -a -f --filter label!=panel.preserve=true --filter until=1h`. Networks, containers and locally built images created in the last hour, such as a running CI job's network, are spared; a freshly pulled old image is not, because `until` matches creation time. Every panel-built image (`infrastructure/docker/*.Dockerfile`) carries `LABEL panel.preserve=true`, so images of stopped sidecars and the previous release's images (used by `infrastructure/operations/rollback-stand.sh`) survive.
- `backup_snapshots()` -> `{ snapshots: [{ id, short_id, time, hostname, paths, tags }] }`: restic snapshots of the panel backup repository.
- `backup_run()` -> stream, `{ exit_code }`. One-off restic backup (dumps + snapshot + retention).
- `backup_restore({ snapshot_id })` -> stream, `{ exit_code }`. Restores Postgres + Redis from a snapshot id or `latest`; destructive, id validated before it reaches the shell. `backup_run` and `backup_restore` exclude each other (`runtime_error`); neither conflicts with `depot_update`.

### Disk usage and log retention

- `panel_disk_usage({ force? })` -> `PanelDiskUsageResult`. Combines `du -sb` walks of `<panel_root>/{configs,saved,audit-archive}` (`panel_root` defaults to `/var/lib/squad-panel`; run under `ionice -c3 nice -n 19` when present), `docker image ls` filtered to panel images (`squad-server`, `squad-panel/depot-init`, `squad-panel/api`, `squad-panel/web`, `squad-panel/worker`), sizes of the volumes `squad-depot`, `squad-panel_pg-data`, `squad-panel_redis-data`, and `statfs` of `panel_root`. No caller input feeds any path. Missing directories count as zero.

  Stale-while-revalidate: a cached report is always answered at once with `cache_age_seconds` advanced; once older than 5 minutes (`panelDiskCacheTTL`) a refresh starts in the background, retried at most every 30 s on failure. `force: true` is only a refresh hint (starts a background recompute unless the last began under 30 s ago; still answers from cache). Only a call with no cached report (the first after a restart) waits, for at most 25 s (below the client's 30 s timeout), then fails with `runtime_error` "still being computed for the first time; retry in a few seconds" while the walk fills the cache. One computation at a time; every probe has a 2-minute deadline. The API exposes `force` as `?refresh=1` on `GET /api/v1/host/disk-usage`.

  Result: `configs_bytes`; `saved_total_bytes` (sum of `saved_per_server`); `saved_per_server: [{ uuid, bytes }]`; `depot_volume_bytes` (already inside `docker_volumes`, not added to the total again); `docker_volumes: [{ name, bytes }]` and `docker_images: [{ repository, tag, bytes }]` (always non-null arrays); `audit_archive_bytes`; `total_panel_bytes` = configs + saved + audit archive + sum(volumes) + sum(images); `host_total_bytes` = `Blocks*Bsize` and `host_used_bytes` = `(Blocks-Bavail)*Bsize` of `panel_root` (or its parent); `computed_at` (RFC 3339 UTC, stable across cache hits); `cache_age_seconds`.
- `squad_log_retention_sweep({ archive_server_ids })` -> `{ retention_days: 10, cutoff, servers_scanned, log_dirs_scanned, files_scanned, deleted_count, deleted_bytes, archived_count, archived_bytes, error_count, errors[<=20: { server_id?, file?, error }] }`. The only param is the list of server UUIDs whose expiring logs must be archived first; unknown keys or non-UUID entries are `invalid_args`. The bridge owns all paths: it scans only `saved/{uuid}/Logs/` and stages archives under `$PANEL_BACKUP_DUMP_ROOT/log-archive/{uuid}/{name}` (`${DATA_DIR}/backup-dump`, snapshotted by the restic sidecar). Policy: delete only regular files named `SquadGame*.log` with `mtime + 10d < now`, never the exact `SquadGame.log`; skip non-UUID directories; archive-then-delete for listed servers, and a failed copy is recorded and the file is **not** deleted; per-file errors do not fail the RPC.

### RNSquadJS sidecar config tree

The api renders `/run/squad-panel/rnsquadjs/{uuid}/config.json` itself (tmp file + rename, [`rnsquadjs.ts`](../../../apps/api/src/lib/rnsquadjs.ts)) right before `container_run_rnsquadjs`; the bridge then owns every permission on the tree and asserts on each launch:

| Path | Owner | Mode | Why |
| --- | --- | --- | --- |
| `/run/squad-panel/rnsquadjs` | `root:panel` | `0770` | the api creates `{uuid}` in it, as uid 0 or as an unprivileged uid in the panel group |
| `{uuid}/` | `root:panel` | `0770` | the api replaces `config.json` here; root ownership keeps a uid-0 api without `CAP_DAC_OVERRIDE` able to write as owner |
| `{uuid}/config.json` | `root:1001` | `0640` | bound read-only at `/app/config.json`; the sidecar reads it via group bits and cannot change it |
| `{uuid}/sock/` | `1001` | `0770` | bound rw at `/run/panelBridge`, the only sidecar-writable level |

Each level is opened `O_PATH|O_NOFOLLOW` relative to its parent descriptor and changed through that descriptor (`fchownat(AT_EMPTY_PATH)`, chmod via `/proc/self/fd`), so a swapped-in symlink fails closed and the bridge never needs read access to a directory a non-root api created. The launch fails before `docker run` when `config.json` is missing, a symlink or not a regular file (docker would create a directory at the bind source), and with `forbidden` when it has more than one hard link. Whatever wrote `config.json` (uid-0 api, an older api that chowned it `1001:1001 0600`, or a panel-group api that cannot chown), the launch leaves the same state, which is what lets the api run without root: [Running the api without root](../../operations/deployment.md#running-the-api-without-root).

## Diagnostic events (journald)

The bridge never connects to Redis. It writes one JSON line per event to **stderr** (journald); `worker-diag-flush` follows `journalctl -u panel-host-bridge -o json -f` and `XADD`s lines with `DIAG_EVENT == '1'` into `diag:queue` (journald mounts and `DIAG_JOURNALD_*`: [diag-flush configuration](../workers/worker-diag-flush/configuration.md)). Payload keys are merged flat into the record. Helper: `handlers.DiagLog` (writer `handlers.DiagSink`, tests swap it).

```json
{ "DIAG_EVENT": "1", "ts": "…", "component": "bridge", "kind": "bridge.client.connected",
  "severity": "info", "message": "panel peer connected", "uid": 1000, "pid": 4242, "user": "squad" }
```

| Kind | Severity | When | Payload |
|---|---|---|---|
| `bridge.client.connected` | info | peer passed `auth.ResolvePeer` | `{ uid, pid, user }` |
| `bridge.client.disconnected` | info (EOF) / warn (untrusted peer) | end of `serveConn` | `{ reason: 'eof' \| 'shutdown' \| 'read_frame_error' \| 'frame_read_timeout' \| 'untrusted_peer', uid, pid, user, err? }` |
| `bridge.panic` | fatal | recovered panic in `Dispatcher.Handle` (client still gets an `internal` error frame) | `{ method, request_id, recovered }` |
| `bridge.signal.sigterm` | info | SIGTERM/SIGINT, before the drain | `{ signal, version }` |
| `bridge.host_agent_restart` | info | start of the `host_agent_restart` handler | `{ request_id }` |

These complement the API-side `bridge.client.*` / `bridge.rpc.error` emits from `apps/api/src/plugins/bridge.ts`; the Go side covers the API being offline or the bridge restarting alone.

## Adding a new method

Change in the same commit: append to `BRIDGE_METHODS` and add its `BRIDGE_METHOD_POLICY` entry, with its `roles`, in `bridge-methods.ts`; grant the same roles in `methodRoles` (`internal/handlers/roles.go`) and classify it in `methodClasses` (`audit.go`); add the typed wrapper in `bridge-client/src/client.ts`; implement the handler and `validate.*` check behind the `handlers.go` switch. Add a success and a forbidden case to [`apps/api/test/e2e/bridge-rpc.e2e.test.ts`](../../../apps/api/test/e2e/bridge-rpc.e2e.test.ts), and document the method above.
