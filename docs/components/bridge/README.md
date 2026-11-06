# `bridge` — host daemon

The only privileged component: a Go binary listening on `/run/panel-host-bridge/bridge.sock` and one socket per worker role (systemd socket-activated, `0660 root:panel`; see [Sockets and roles](#sockets-and-roles)) and the sole holder of the Docker socket. Containers reach it through the bind-mounted socket via [`bridge-client`](../bridge-client/README.md); the API decorates Fastify with `app.bridge` (singleton) and `app.makeBridgeClient()` (dedicated connection per WebSocket).

Does: compose `docker run` from structured params (never raw flags), read/write files under hard-allowlisted roots, manage `ufw` rules, run `depot_update`, restic backup/restore, disk usage and log retention, expose host metrics. Does not: run `apt`/`systemctl`/`steamcmd` itself (host apt installs happen once via [`infrastructure/operations/install-host-bridge.sh`](../../../infrastructure/operations/install-host-bridge.sh); see [decisions](../../architecture/decisions.md#one-docker-container-per-squad-server)), mediate per-user auth (`panel` group membership is a coarse capability; authorisation lives in the API), or parse Squad logs / talk RCON (worker concerns).

The RPC reference (wire format, error codes, every method, allowlists, diag events) is in [api.md](api.md).

## Code

- Entrypoint [`apps/bridge/cmd/panel-host-bridge/main.go`](../../../apps/bridge/cmd/panel-host-bridge/main.go); handlers and dispatch in `apps/bridge/internal/handlers/`; validators in `apps/bridge/internal/validate/`; fake runner for tests `internal/runner/runnertest`.
- systemd unit [`panel-host-bridge.service`](../../../apps/bridge/deploy/panel-host-bridge.service), the api socket unit and the worker socket template [`panel-host-bridge@.socket`](../../../apps/bridge/deploy/panel-host-bridge@.socket); build `apps/bridge/Makefile` (CGO disabled, stripped).
- Dependencies: `github.com/coreos/go-systemd/v22` (socket activation), `golang.org/x/sys` (`SO_PEERCRED`); on the host Docker Engine (called via `os/exec`) and `ufw`.
- Callers: `api` (everything privileged), `worker-log-ingest`, `worker-config-sync`, `worker-metrics-sampler`, `worker-scheduler`, each limited to its role ([Sockets and roles](#sockets-and-roles)). Method names are shared with [`shared-config`](../shared-config/README.md).

## Configuration

Allowlists are compiled in; the few env vars the daemon reads (`PANEL_BRIDGE_SOCK` dev fallback without socket activation, `PANEL_DEPOT_HOST_PATH`, `PANEL_BACKUP_DUMP_ROOT`, `PANEL_COMPOSE_*`) are set in the unit/drop-in; see [environment-variables.md](../../operations/environment-variables.md). `PANEL_COMPOSE_DIR` is `/usr/local/lib/panel-host-bridge/deploy`, the root-owned mirror of the compose files, env files and `restore.sh` that `infrastructure/operations/sync-bridge-inputs.sh` refreshes on every install and stand deploy ([deployment.md](../../operations/deployment.md#backuprestore-from-the-panel-ui-infra-8-p1)), never the deploy user's checkout. Clients take the socket path from env:

| Name | Default | Description |
|---|---|---|
| `BRIDGE_SOCKET` | `/run/panel-host-bridge/bridge.sock` | Socket path for api / workers (compose bind-mounts a directory, never the single file: the whole `/run/panel-host-bridge` for the api, `/run/panel-host-bridge/<role>` for a worker). |

### systemd unit

[`panel-host-bridge.service`](../../../apps/bridge/deploy/panel-host-bridge.service): `Type=notify`; `ProtectHome=yes` in the unit (the installer drop-in sets `ProtectHome=no` when `DATA_DIR` is under `/home`, as on the stand; harmless docker-CLI warnings about `/root/.docker/config.json` are expected); `ReadWritePaths=` only `/var/lib/squad-panel`, `/run`, `/var/log/panel-host-bridge`. `CapabilityBoundingSet=CAP_NET_ADMIN CAP_CHOWN CAP_FOWNER`: `CAP_NET_ADMIN` for `ufw`; `CAP_CHOWN`+`CAP_FOWNER` so `container_run_rnsquadjs` can hand the sidecar tree to uid 1001 / `root:panel` and re-assert modes on inodes it does not own ([tree](api.md#rnsquadjs-sidecar-config-tree)). The installer drop-in adds `CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE` (drop-ins only add). At startup the bridge logs an error naming any missing required capability from its `CapBnd`, so an older unit shows up in `journalctl -u panel-host-bridge` instead of as `chown sidecar dir "sock": operation not permitted`. **After changing the unit, re-run `infrastructure/operations/install-host-bridge.sh`** (reinstalls unit, reloads systemd, restarts when binary/unit/drop-in changed; the sandbox applies only at process start). Socket units [`panel-host-bridge.socket`](../../../apps/bridge/deploy/panel-host-bridge.socket) and [`panel-host-bridge@.socket`](../../../apps/bridge/deploy/panel-host-bridge@.socket): `SocketMode=0660`, `SocketGroup=panel`; the service lists all five sockets in `Sockets=` and `After=`. Target `systemd-analyze security` score is below 3.0 (offline score 2.7 OK).

### Sockets and roles

The bridge serves five sockets, one per consumer role, and answers on each only the methods of its role. The role is the socket's systemd `FileDescriptorName`, read with `activation.ListenersWithNames()` (`pickListeners` in `main.go`): never something the caller sends, and never the peer uid (every worker runs as uid 1000). A known method outside the role answers `forbidden` (`method <m> is not available on the <role> socket`) before any handler runs (`handlers.Authorize`, `internal/handlers/roles.go`) and leaves an [`rpc_denied`](#request-audit-log) record; an unknown method keeps its `invalid_args`. `SO_PEERCRED` and the `panel` group check still run first on every connection. The bridge refuses to start (logs `listen` and exits 1) when systemd hands it a socket whose name is not a role, so a misnamed unit cannot serve a guessed method set. Without socket activation (development) it listens on `PANEL_BRIDGE_SOCK` as the `api` role.

| Role | Socket unit | Path | Methods |
|---|---|---|---|
| `api` | `panel-host-bridge.socket` (`FileDescriptorName=api`) | `/run/panel-host-bridge/bridge.sock` | every method except `container_start`, `container_stats_batch`, `squad_log_retention_sweep` |
| `log-ingest` | `panel-host-bridge@log-ingest.socket` | `/run/panel-host-bridge/log-ingest/bridge.sock` | `ping`, `container_inspect`, `container_logs_follow`, `squad_log_retention_sweep` |
| `config-sync` | `panel-host-bridge@config-sync.socket` | `/run/panel-host-bridge/config-sync/bridge.sock` | `ping`, `file_read`, `file_atomic_write` |
| `metrics-sampler` | `panel-host-bridge@metrics-sampler.socket` | `/run/panel-host-bridge/metrics-sampler/bridge.sock` | `ping`, `container_stats_batch`, `host_metrics` |
| `scheduler` | `panel-host-bridge@scheduler.socket` | `/run/panel-host-bridge/scheduler/bridge.sock` | `ping`, `container_inspect`, `container_stop`, `container_start` |

Each worker socket sits alone in its own `root:panel 0750` directory (tmpfiles snippet), and `compose.base.yml` bind-mounts just that directory into the worker at `/run/panel-host-bridge`, so `BRIDGE_SOCKET=/run/panel-host-bridge/bridge.sock` is the worker's own role socket and it sees no other. Only the `api` mounts the whole directory (`scripts/infra.test.ts` pins every mount). Install the bridge of this revision (`install-host-bridge.sh`) before deploying these compose files: a worker whose role directory does not exist yet cannot start, and a worker still on the shared mount of an older compose file reaches only the `api` role, which lacks `container_start`, `container_stats_batch` and `squad_log_retention_sweep`. The grant table is `methodRoles` in Go and the `roles` of `BRIDGE_METHOD_POLICY` in [`bridge-methods.ts`](../../../packages/shared-config/src/bridge-methods.ts); `packages/shared-config/test/bridge-roles-parity.test.ts` fails when they differ, and `cmd/panel-host-bridge/roles_test.go::TestDeploy_OneSocketPerRole` fails when the units, the tmpfiles snippet or the install and uninstall scripts name other roles. `install-host-bridge.sh` installs the template and runs `systemctl enable panel-host-bridge@<role>.socket` for every worker role. systemd refuses to start a socket while its service runs ("Socket service ... already active, refusing"), and a running bridge only holds the sockets that listened when it started, so when any role socket is not listening yet the installer stops a running `panel-host-bridge.service`, starts every role socket and starts the service again (a few seconds without the bridge; clients reconnect). Otherwise it keeps its usual `try-restart` when the binary, a unit, the drop-in or the tmpfiles snippet changed. `uninstall.sh` stops, disables and removes the role sockets and the template.

The binary and the units go together: this bridge refuses to start under the old `panel-host-bridge.socket`, whose descriptor is named after the unit instead of `api`, so install with `install-host-bridge.sh` of the same revision, never the binary alone. Each worker socket names `Service=panel-host-bridge.service`, so systemd hands its descriptor to the bridge whether or not the service lists it in `Sockets=`, and a bridge from before the roles serves only the first descriptor it gets, which may be a worker socket instead of `bridge.sock`. Roll back in this order:

```bash
sudo systemctl disable --now panel-host-bridge@{log-ingest,config-sync,metrics-sampler,scheduler}.socket
sudo rm /etc/systemd/system/panel-host-bridge@.socket
sudo systemctl daemon-reload
systemctl list-sockets | grep panel-host-bridge   # only bridge.sock; otherwise repeat the first line
# then, in a checkout of the old revision:
sudo infrastructure/operations/install-host-bridge.sh
```

A bridge restart between the first line and `daemon-reload` starts the role sockets again (`Sockets=` pulls them in), which is what the check catches.

### Filesystem layout

Created by `infrastructure/operations/install-host-bridge.sh`:

```
/var/lib/squad-panel/
├── configs/{uuid}/   # ServerConfig, RW host and container
└── saved/{uuid}/     # RW host and container
/var/lib/docker/volumes/squad-depot/_data/SquadGame/...   # populated by depot_update; RO in containers
/run/squad-panel/rnsquadjs/{uuid}/   # root:panel 0770; config.json root:1001 0640; sock/ 1001 0770
```

`/run` is a tmpfs: the RNSquadJS root is recreated at boot by the `d /run/squad-panel/rnsquadjs 0770 root panel -` line of [`panel-host-bridge.tmpfiles.conf`](../../../apps/bridge/deploy/panel-host-bridge.tmpfiles.conf) (installed to `/etc/tmpfiles.d/panel-host-bridge.conf` and applied with `systemd-tmpfiles --create`). Per-server levels are the bridge's job.

### Group membership

`SO_PEERCRED` inspects the peer's **primary** GID; supplementary groups (`usermod -aG`, compose `group_add`) are not visible across the Docker user-namespace boundary. Host shell: `sudo usermod -aG panel $USER; newgrp panel` or `sg panel -c '...'`. Containers (`api`, `worker-rcon`, `worker-log-ingest`, `worker-metrics-sampler`) must set the primary GID in compose:

```yaml
user: "1000:${PANEL_GID:-987}"   # the api (API_UID) and every worker use uid 1000
```

`PANEL_GID` is resolved by the installer and written to `.env`. With only `group_add: [panel]` the socket is mounted but every call fails with `ECONNREFUSED`/`EPIPE` and the bridge logs `rejected untrusted peer ... uid:0` ([operator entry](../../operations/troubleshooting.md#worker-metrics-sampler-keeps-logging-socket-closed--write-epipe)).

### Local rebuild

```bash
cd apps/bridge && make build            # CGO_ENABLED=0 -> bin/panel-host-bridge
sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge   # not cp: "Text file busy"
sudo systemctl restart panel-host-bridge.service
```

## Request audit log

Every RPC that changes host state writes two INFO records with `"msg":"rpc"` to the journal (`apps/bridge/internal/handlers/audit.go`, called from `serveConn`, where the SO_PEERCRED identity and the socket's role are known): `"phase":"start"` before the handler runs, so a crash or kill mid-call still leaves a trace, and `"phase":"done"` with the `outcome` and `duration_ms`. Read-only methods and unknown methods are not logged. Example (`directory_delete`, formatted):

```json
{"time":"2026-10-20T12:00:01Z","level":"INFO","msg":"rpc","phase":"done","outcome":"ok","duration_ms":4,"request_id":"c0ffee","method":"directory_delete","class":"destructive","role":"api","peer_uid":1000,"peer_pid":4242,"peer_user":"operator","target":"/var/lib/squad-panel/configs/019dbaa5-1234-7abc-8def-0123456789ab"}
```

| Field | Meaning |
|---|---|
| `phase` | `start` or `done` (`done` only carries `outcome` and `duration_ms`) |
| `outcome` | `ok`, or the RPC error code: `forbidden`, `invalid_args`, `not_found`, `runtime_error`, `timeout`, `internal`. A `done` record that never appears means the daemon died mid-call |
| `class` | `destructive` or `mutating` |
| `role` | The role of the socket the call arrived on ([Sockets and roles](#sockets-and-roles)) |
| `peer_uid`, `peer_pid`, `peer_user` | The caller, from `SO_PEERCRED`. Map the pid to a container with `cat /proc/<pid>/cgroup` while it is alive |
| `request_id` | Ties the two records (and the client's own log) together |
| `target` | What the call acts on; never content (see below) |

Classification (the list is enforced by `audit_test.go`, which fails when a method in `BRIDGE_METHODS` or in the dispatcher is not classified):

| Class | Methods | `target` |
|---|---|---|
| destructive | `directory_delete` | path |
| destructive | `container_stop`, `container_rm` | container name |
| destructive | `docker_prune` | empty |
| destructive | `backup_restore` | `snapshot_id=<id>` |
| destructive | `squad_log_retention_sweep` | `archive_server_ids=<count>` |
| mutating | `file_atomic_write` | path (never the content) |
| mutating | `ufw_rule` | `<action> <port>/<proto>`, plus ` from <source>` when restricted (never the comment) |
| mutating | `container_run` | `server_id=<id> image=<image>` |
| mutating | `container_run_rnsquadjs` | `server_id=<id>` (never `env`) |
| mutating | `container_start` | container name |
| mutating | `depot_update`, `backup_run`, `host_agent_restart` | empty |
| read-only, not logged | `ping`, `host_info`, `host_metrics`, `file_read`, `file_read_stream`, `list_panel_dirs`, `list_squad_containers`, `container_inspect`, `container_inspect_batch`, `container_stats`, `container_stats_batch`, `container_logs_follow`, `backup_snapshots`, `panel_disk_usage`, `squad_log_list` | |

A target has control characters replaced by `?` and is cut at 200 characters. A request is logged even when the bridge then rejects it (`"outcome":"forbidden"`), which shows attempts outside the allowlists. A new RPC method must be added to `methodClasses` in `audit.go` (see the [allowlist invariant](../../development/conventions.md#bridge-method-allowlist-invariant)).

A call refused because its method is outside the socket's role never reaches the handler and is not written as `rpc`; instead it leaves one WARN record with `"msg":"rpc_denied"` and `request_id`, `method`, `role`, `peer_uid`, `peer_pid`, `peer_user`, for every method, read-only ones included, so a container probing for methods outside its role shows up:

```json
{"time":"2026-10-29T12:00:01Z","level":"WARN","msg":"rpc_denied","request_id":"c0ffee","method":"backup_restore","role":"metrics-sampler","peer_uid":1000,"peer_pid":4242,"peer_user":"panel"}
```

Read it:

```bash
sudo journalctl -u panel-host-bridge -o cat | jq -c 'select(.msg=="rpc")'
sudo journalctl -u panel-host-bridge -o cat --since "2026-10-19 00:00" | jq -c 'select(.msg=="rpc" and .class=="destructive")'
sudo journalctl -u panel-host-bridge -o cat | jq -c 'select(.msg=="rpc_denied")'
```

## Flows

- **Install:** `container_inspect` (depot present) -> `depot_update` (streams steamcmd output, final `exit_code`) -> `ufw_rule add` x3 (game/query/beacon) plus x1 for RCON (restricted with `from`: `PANEL_RCON_SOURCE_CIDR`, or the subnet the api connects from when blank; the bridge also removes the unrestricted rule for that port) -> `container_run`; the status-reconciler then polls `container_inspect_batch` every 4 s.
- **Config edit:** the API validates the body and hashes it, calls `file_atomic_write` (temp file, fsync, rename), then inserts `config_versions` and an audit row. The API then sends `AdminReloadServerConfig` for `Admins.cfg` and `RemoteAdminListHosts.cfg` only, so Squad re-reads those live; `Bans.cfg`, `RemoteBanListHosts.cfg`, `ServerMessages.cfg` and the rotation and voting files apply at the next match start (no reload); the other files need a restart.
- **Log streaming:** a WebSocket opens a dedicated `makeBridgeClient()` and `container_logs_follow`; closing the socket closes that connection, which kills `docker logs -f`. A shared client would starve sibling calls behind a long follow.
- **Stop / delete:** RCON broadcast + `AdminEndMatch`, `container_stop` (SIGTERM, SIGKILL after `timeout_sec`), the reconciler marks `stopped`; delete runs `container_rm`, `ufw_rule remove` x4 (the RCON rule once more without `from`, for rules older installs opened to everyone), then removes the DB row. Bind-mounted dirs under `configs/` and `saved/` are retained unless `directory_delete` is called by soft-delete.
- **Decode error / connection loss:** the client drops the socket and reconnects on the next call; it must not set `closed = true` ([bridge-client](../bridge-client/README.md#connection-lifecycle)).

## Testing

Go unit tests: `cd apps/bridge && go vet ./... && go test -race -count=1 ./...` (Linux only; also `gofmt -l -s .` must print nothing and CI runs `govulncheck ./...`). They cover validators, wire framing, the request audit log (`handlers/audit_test.go`, `serveconn_test.go`), the role check and role sockets (`handlers/roles_test.go`, `cmd/panel-host-bridge/roles_test.go`, which also starts the test binary with real socket-activation descriptors), peer-cred rejection, error mapping, cancel frames / shutdown drain / request limit (`cmd/panel-host-bridge/resilience_test.go`), `directory_delete` and `panel_disk_usage` with stubbed `du`/`statfs`/`docker`. Filesystem-touching tests never use the real `/var/lib/squad-panel`: they point the unexported `panelDirRoots` at `t.TempDir()` via `useTempPanelDirRoots`, and `TestPanelDirRoots_ProductionDefaultsAreTheAllowlistedRoots` pins the production roots.

API-side tests inline a fake bridge per file (`apps/api/test/install-ws.test.ts`, `server-logs.test.ts`, `bridge-heartbeat.test.ts`). The live-socket e2e [`bridge-rpc.e2e.test.ts`](../../../apps/api/test/e2e/bridge-rpc.e2e.test.ts) (`pnpm --filter @squad/api test:e2e`, needs a live bridge, Docker and `PANEL_TEST_URL`/`PANEL_TEST_COOKIE`) covers success and forbidden paths per method. Operator smoke after install: `sg panel -c 'bash infrastructure/operations/verify-bridge.sh'`. Not automated: a real `depot_update` (needs Steam egress and ~25 min; CI stubs the image) and `host_agent_restart` (would kill the test connection). See [testing.md](../../development/testing.md).
