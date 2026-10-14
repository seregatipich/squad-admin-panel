# `bridge` — host daemon

The only privileged component: a Go binary listening on `/run/panel-host-bridge/bridge.sock` (systemd socket-activated, `0660 root:panel`) and the sole holder of the Docker socket. Containers reach it through the bind-mounted socket via [`bridge-client`](../bridge-client/README.md); the API decorates Fastify with `app.bridge` (singleton) and `app.makeBridgeClient()` (dedicated connection per WebSocket).

Does: compose `docker run` from structured params (never raw flags), read/write files under hard-allowlisted roots, manage `ufw` rules, run `depot_update`, restic backup/restore, disk usage and log retention, expose host metrics. Does not: run `apt`/`systemctl`/`steamcmd` itself (host apt installs happen once via [`scripts/install-host-bridge.sh`](../../../scripts/install-host-bridge.sh); see [decisions](../../architecture/decisions.md#one-docker-container-per-squad-server)), mediate per-user auth (`panel` group membership is a coarse capability; authorisation lives in the API), or parse Squad logs / talk RCON (worker concerns).

The RPC reference (wire format, error codes, every method, allowlists, diag events) is in [api.md](api.md).

## Code

- Entrypoint [`apps/bridge/cmd/panel-host-bridge/main.go`](../../../apps/bridge/cmd/panel-host-bridge/main.go); handlers and dispatch in `apps/bridge/internal/handlers/`; validators in `apps/bridge/internal/validate/`; fake runner for tests `internal/runner/runnertest`.
- systemd unit [`panel-host-bridge.service`](../../../apps/bridge/deploy/panel-host-bridge.service) and socket unit; build `apps/bridge/Makefile` (CGO disabled, stripped).
- Dependencies: `github.com/coreos/go-systemd/v22` (socket activation), `golang.org/x/sys` (`SO_PEERCRED`); on the host Docker Engine (called via `os/exec`) and `ufw`.
- Callers: `api` (everything privileged), `worker-rcon` (`container_inspect`), `worker-log-ingest` (`container_logs_follow`), `worker-metrics-sampler`. Method names are shared with [`shared-config`](../shared-config/README.md).

## Configuration

Allowlists are compiled in; the few env vars the daemon reads (`PANEL_BRIDGE_SOCK` dev fallback without socket activation, `PANEL_DEPOT_HOST_PATH`, `PANEL_BACKUP_DUMP_ROOT`, `PANEL_COMPOSE_*`) are set in the unit/drop-in; see [environment-variables.md](../../operations/environment-variables.md). Clients take the socket path from env:

| Name | Default | Description |
|---|---|---|
| `BRIDGE_SOCKET` | `/run/panel-host-bridge/bridge.sock` | Socket path for api / workers (compose bind-mounts the directory `/run/panel-host-bridge`, never the single file). |

### systemd unit

[`panel-host-bridge.service`](../../../apps/bridge/deploy/panel-host-bridge.service): `Type=notify`; `ProtectHome=yes` (harmless docker-CLI warnings about `/root/.docker/config.json` are expected); `ReadWritePaths=` only `/var/lib/squad-panel`, `/run`, `/var/log/panel-host-bridge`. `CapabilityBoundingSet=CAP_NET_ADMIN CAP_CHOWN CAP_FOWNER`: `CAP_NET_ADMIN` for `ufw`; `CAP_CHOWN`+`CAP_FOWNER` so `container_run_rnsquadjs` can hand the sidecar tree to uid 1001 / `root:panel` and re-assert modes on inodes it does not own ([tree](api.md#rnsquadjs-sidecar-config-tree)). The installer drop-in adds `CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE` (drop-ins only add). At startup the bridge logs an error naming any missing required capability from its `CapBnd`, so an older unit shows up in `journalctl -u panel-host-bridge` instead of as `chown sidecar dir "sock": operation not permitted`. **After changing the unit, re-run `scripts/install-host-bridge.sh`** (reinstalls unit, reloads systemd, restarts when binary/unit/drop-in changed; the sandbox applies only at process start). Socket unit [`panel-host-bridge.socket`](../../../apps/bridge/deploy/panel-host-bridge.socket): `SocketMode=0660`, `SocketGroup=panel`. Target `systemd-analyze security` score is below 3.0 (offline score 2.7 OK).

### Filesystem layout

Created by `scripts/install-host-bridge.sh`:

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

## Flows

- **Install:** `container_inspect` (depot present) -> `depot_update` (streams steamcmd output, final `exit_code`) -> `ufw_rule add` x4 -> `container_run`; the status-reconciler then polls `container_inspect_batch` every 4 s.
- **Config edit:** the API validates the body and hashes it, calls `file_atomic_write` (temp file, fsync, rename), then inserts `config_versions` and an audit row. Squad re-reads `Admins.cfg`, `Bans.cfg`, `RemoteAdminListHosts.cfg`, `RemoteBanListHosts.cfg` live; other files need a restart.
- **Log streaming:** a WebSocket opens a dedicated `makeBridgeClient()` and `container_logs_follow`; closing the socket closes that connection, which kills `docker logs -f`. A shared client would starve sibling calls behind a long follow.
- **Stop / delete:** RCON broadcast + `AdminEndMatch`, `container_stop` (SIGTERM, SIGKILL after `timeout_sec`), the reconciler marks `stopped`; delete runs `container_rm`, `ufw_rule remove` x4, then removes the DB row. Bind-mounted dirs under `configs/` and `saved/` are retained unless `directory_delete` is called by soft-delete.
- **Decode error / connection loss:** the client drops the socket and reconnects on the next call; it must not set `closed = true` ([bridge-client](../bridge-client/README.md#connection-lifecycle)).

## Testing

Go unit tests: `cd apps/bridge && go vet ./... && go test -race -count=1 ./...` (Linux only; also `gofmt -l -s .` must print nothing and CI runs `govulncheck ./...`). They cover validators, wire framing, peer-cred rejection, error mapping, cancel frames / shutdown drain / request limit (`cmd/panel-host-bridge/resilience_test.go`), `directory_delete` and `panel_disk_usage` with stubbed `du`/`statfs`/`docker`. Filesystem-touching tests never use the real `/var/lib/squad-panel`: they point the unexported `panelDirRoots` at `t.TempDir()` via `useTempPanelDirRoots`, and `TestPanelDirRoots_ProductionDefaultsAreTheAllowlistedRoots` pins the production roots.

API-side tests inline a fake bridge per file (`apps/api/test/install-ws.test.ts`, `server-logs.test.ts`, `bridge-heartbeat.test.ts`). The live-socket e2e [`bridge-rpc.e2e.test.ts`](../../../apps/api/test/e2e/bridge-rpc.e2e.test.ts) (`pnpm --filter @squad/api test:e2e`, needs a live bridge, Docker and `PANEL_TEST_URL`/`PANEL_TEST_COOKIE`) covers success and forbidden paths per method. Operator smoke after install: `sg panel -c 'bash scripts/verify-bridge.sh'`. Not automated: a real `depot_update` (needs Steam egress and ~25 min; CI stubs the image) and `host_agent_restart` (would kill the test connection). See [testing.md](../../development/testing.md).
