# `bridge` — configuration

## Environment variables

The bridge itself reads no env vars at runtime — its allowlists are compiled in. Operational tunables live in the systemd unit.

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `BRIDGE_SOCKET` | yes (clients) | `/run/panel-host-bridge/bridge.sock` | api / workers / docker compose | Path to the unix socket the bridge listens on. The compose file bind-mounts this into containers. | no |

## systemd unit

[`apps/bridge/deploy/panel-host-bridge.service`](../../../apps/bridge/deploy/panel-host-bridge.service). Hardening flags relevant to operators:

- `Type=notify` — bridge signals readiness to systemd.
- `ProtectHome=yes` — the bridge cannot read `/root/`. Harmless docker-CLI warnings about `/root/.docker/config.json` are expected.
- `CapabilityBoundingSet=CAP_NET_ADMIN CAP_CHOWN CAP_FOWNER` — `CAP_NET_ADMIN` for `ufw`; `CAP_CHOWN` + `CAP_FOWNER` so `container_run_rnsquadjs` can hand the sidecar's `sock/` directory to uid 1001, the config directories to `root:panel` and `config.json` to `root:1001`, and re-assert modes on inodes it does not own (the bridge has no `CAP_DAC_*` on an install outside `/home`, so it never opens those directories for reading — see [`container_run_rnsquadjs`](api.md#rnsquadjs-sidecar-config-tree)). The installer's drop-in adds `CAP_DAC_READ_SEARCH CAP_DAC_OVERRIDE`; drop-ins only add to the set. **After changing the unit, re-run `scripts/install-host-bridge.sh`** (it reinstalls the unit, reloads systemd and restarts the service whenever the binary, a unit or the drop-in changed — systemd applies the sandbox only at process start). At startup the bridge reads its own `CapBnd` and logs an error naming any missing required capability (`CAP_CHOWN`, `CAP_FOWNER`, `CAP_NET_ADMIN`), so a host left on an older unit is visible in `journalctl -u panel-host-bridge` instead of surfacing later as `chown sidecar dir "sock": operation not permitted`.
- `ReadWritePaths=` — limited to `/var/lib/squad-panel`, `/run`, and `/var/log/panel-host-bridge`.
- Socket activation via [`apps/bridge/deploy/panel-host-bridge.socket`](../../../apps/bridge/deploy/panel-host-bridge.socket): `SocketMode=0660`, `SocketGroup=panel`, owned by root.

`systemd-analyze security panel-host-bridge.service` target is **< 3.0**. Offline score of the unit file (`systemd-analyze security --offline=true`, 2026-09-28): **2.7 OK** (2.5 before `CAP_CHOWN`/`CAP_FOWNER` were added).

## Filesystem layout

The bridge expects these paths on the host (created by [`scripts/install-host-bridge.sh`](../../../scripts/install-host-bridge.sh)):

```
/var/lib/squad-panel/
├── configs/         # one subdir per server uuid; RW host, RW container
└── saved/           # one subdir per server uuid; RW host, RW container

/var/lib/docker/volumes/squad-depot/
└── _data/SquadGame/...   # populated by depot_update; RO mount in containers

/run/squad-panel/rnsquadjs/         # root:panel 0770 — tmpfiles.d, re-asserted on every sidecar launch
└── {uuid}/                         # root:panel 0770 — the api writes config.json here
    ├── config.json                 # root:1001 0640 — read-only bind into the sidecar
    └── sock/                       # 1001 0770 — the only sidecar-writable level
```

`/run` is a tmpfs, so the RNSquadJS tree is recreated at boot by the `d /run/squad-panel/rnsquadjs 0770 root panel -` line of [`panel-host-bridge.tmpfiles.conf`](../../../apps/bridge/deploy/panel-host-bridge.tmpfiles.conf); the installer copies it to `/etc/tmpfiles.d/panel-host-bridge.conf` and applies it with `systemd-tmpfiles --create`, which also fixes the owner and mode of a directory that already exists. Ownership and modes of the per-server levels are the bridge's job, see [`container_run_rnsquadjs`](api.md#rnsquadjs-sidecar-config-tree).

## Group membership

The `panel` group is the gate. The bridge's `SO_PEERCRED` check inspects the peer's **primary** GID — supplementary groups (those added via `usermod -aG` on the host or `group_add` in compose) **are not visible** across the user-namespace boundary that Docker establishes.

On the host (CLI access from a shell):

```bash
sudo usermod -aG panel $USER     # supplementary group; works for host CLI
newgrp panel                     # apply in current shell
sg panel -c '...'                # or run a one-off command with panel as the primary GID
```

For containers that need to call the bridge (`api`, `worker-rcon`, `worker-log-ingest`, `worker-metrics-sampler`), set the **primary GID** explicitly in compose:

```yaml
services:
  worker-metrics-sampler:
    user: "0:${PANEL_GID:-987}"   # uid 0, primary gid = panel
```

`PANEL_GID` is the host-side `panel` GID resolved by [`scripts/install-host-bridge.sh`](../../../scripts/install-host-bridge.sh) and exposed in `.env` after install. Using only `group_add: [panel]` will bind-mount the socket into the container but every connection attempt fails with `ECONNREFUSED` / `EPIPE` — the symptom and fix are documented in [`operations/troubleshooting.md`](../../operations/troubleshooting.md#worker-metrics-sampler-keeps-logging-socket-closed--write-epipe).

## Local rebuild

```bash
cd apps/bridge
make build           # CGO_ENABLED=0, stripped → bin/panel-host-bridge
sudo install -m 0755 bin/panel-host-bridge /usr/local/bin/panel-host-bridge
sudo systemctl restart panel-host-bridge.service
```

`cp` over `/usr/local/bin/panel-host-bridge` while the bridge is running fails with "Text file busy" — use `install -m 0755` (atomic replace) instead.
