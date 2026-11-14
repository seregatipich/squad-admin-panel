# Troubleshooting (operations)

For component-specific issues, see [`components/bridge/troubleshooting.md`](../components/bridge/troubleshooting.md), [`components/api/troubleshooting.md`](../components/api/troubleshooting.md). This page is the operator-level entry point.

## `docker compose up -d` starts but the panel never loads

1. `docker compose ps` — every container should be `healthy` (takes up to 2 min).
2. If `api` is unhealthy: `docker compose logs api --since 2m`. See [`components/api/troubleshooting.md`](../components/api/troubleshooting.md).
3. If `caddy` is unhealthy: it's almost always TLS — confirm `TLS_ISSUER` is reachable (`acme` requires the public DNS for `APP_DOMAIN`).
4. `curl -k https://${APP_DOMAIN}/health` should return `{"status":"ok"}`.

## "bridge: disconnected" banner

See [`components/bridge/troubleshooting.md`](../components/bridge/troubleshooting.md).

## Squad server doesn't appear in the Steam community browser

Squad v10 does not respond to A2S queries. Visibility depends on the EOS session being reachable publicly. Things to check:

- Host has a public IPv4 (not behind CGNAT).
- `Server.cfg` has `ShouldAdvertise=true` (default).
- `IsLANMatch=false` (default).
- UFW allows game/query/beacon ports — `ufw status` on the host. For the RCON rule see [the panel cannot reach a server's RCON port](#the-panel-cannot-reach-a-servers-rcon-port-firewall).
- `License.cfg` is populated. The panel does not ship a Squad license key (free, per-operator, from Offworld Industries) — attach yours in **Настройки сервера → Лицензия** (Server settings → License) and the panel writes `License.cfg` for you; it takes effect after a server restart (the settings page shows a «рестарт» (restart) badge until then). Do not edit the file by hand or through the config editor — it is panel-managed there (shown masked, writes rejected). If the license is empty, the server log shows `Warning: [LogEOSSessions] Session will be created, but user lacks permission to advertise presence`.
- Give it 1–3 minutes after start; first registration with EOS takes a moment.

## The panel cannot reach a server's RCON port (firewall)

Server pages show RCON as down, a stop does not broadcast, or the install log ends with `did not answer: the host firewall drops the api's connections`. The api dials `host.docker.internal` (the docker host gateway), and the host's `ufw` (default deny) only passes it if the server's `squad-rcon-*` rule names the right source.

1. Find the source the host sees. The api container is on `app`, `data` and `egress`, but only `egress` is not `internal`, so it carries the default route: the source of every connection to the host gateway is the api's address on `egress`, not on `app`. The api logs the source it uses at startup (`RCON firewall source`) and warns when it cannot work it out. To check by hand, the subnet of `egress` is `docker network inspect <project>_egress --format '{{(index .IPAM.Config 0).Subnet}}'`.
2. Compare it with `ufw status`: the `squad-rcon-*` rule must show a source that contains that address. If `PANEL_RCON_SOURCE_CIDR` is set and does not, blank it (blank detects) or set it to the subnet of that address, restart the api, then change the server's RCON port to a new value (a port change opens the new port for the current source) or reinstall.
3. The subnet changes when Docker recreates the network and picks another block. Rules that name the old block then stop matching; repeat the steps above.

### One-time check on existing hosts (#262)

Installs made before the source restriction opened the RCON port to everyone (`Anywhere`). The bridge now removes that unrestricted rule in the same call that opens the restricted one (`ufw_rule add` with `from`), and delete and a port change remove both forms, but a server that is not installed again, deleted or given a new RCON port keeps its old rule. Once per panel host, run `ufw status numbered`. For every `squad-rcon-*` line whose source is `Anywhere`, first check that a `squad-rcon-*` rule with the same port and a restricted source exists; an old install has only the `Anywhere` line, and deleting it alone cuts the panel off from that server's RCON (`ufw` denies by default). If the restricted rule is missing, add it with the source from the api's startup line `RCON firewall source` (`ufw allow from <source> to any port <rcon port> proto tcp comment 'squad-rcon-<8 hex>'`, the tag copied from the old line), then delete the `Anywhere` line (`ufw delete <number>`) and check on the server page that RCON is still up. Afterwards `ufw status` must show no RCON rule from `Anywhere`. Only the host's owner can do this: the panel has no call that lists ufw rules, so it cannot find them itself.

### A restricted rule left behind after the source changed (#262)

Since #282 the panel records the source an install (or an RCON port change) opened a server's RCON rule for (`server_settings.rcon_firewall_source`), and delete and a port change remove the rule under that recorded source and once unrestricted, so editing `PANEL_RCON_SOURCE_CIDR` or a recreated `egress` subnet no longer leaves a rule behind. A server installed before #282 has no recorded source: for it, delete and a port change still remove the rule under the source computed at that moment (`PANEL_RCON_SOURCE_CIDR`, or the detected `egress` subnet when blank) and once unrestricted. A rule opened under another source is not found: the firewall matches a removal on port, protocol and source, and a removal of a rule that does not exist counts as done, so nothing is reported. Such a pre-#282 rule stays whenever the source changed between opening and removing it: Docker recreated `egress` with another subnet, `PANEL_RCON_SOURCE_CIDR` was edited, or it was blank and the route could not be detected (then only the unrestricted form is removed). The leftover is a `squad-rcon-*` rule for the old, private docker block on a port nobody listens on any more, not a path to a live server. To clean up, run `ufw status numbered` on the host and remove the line of every `squad-rcon-<id>` rule of a server that no longer exists. Only the host's owner can do this: the panel has no call that lists firewall rules. Installing a server again under a changed source overwrites the record, so the rule of the earlier install stays and is removed the same way.

## Audit log shows a gap or hash mismatch

`pnpm verify:audit-chain` exits non-zero with the first broken row id (`anchor mismatch` when an externally recorded head row is missing or changed, i.e. the tail was cut or the chain regenerated). Treat as an incident:

1. `SELECT * FROM audit_log WHERE id BETWEEN <broken-5> AND <broken+5>;`
2. Check the DB host for unauthorised access (pg_dump timestamps, `SELECT usename, state FROM pg_stat_activity`).
3. Restore `audit_log` from the latest backup (the restic sidecar keeps daily snapshots when `RESTIC_REPOSITORY` is set); a mismatch past the last-good commit means the chain really was tampered with.

The trigger prevents application-level tampering; only a superuser with raw DB access can modify these rows, and even then the chain breaks on verify.

## `worker-metrics-sampler` keeps logging `socket closed` / `write EPIPE`

The host bridge authorises peers via `getsockopt(SO_PEERCRED)` and checks the peer's **primary** GID against the `panel` group. Supplementary groups added inside the container via Compose `group_add` are not visible to the bridge across the host's user namespace. Confirm the worker's compose entry uses `user: "0:${PANEL_GID:-987}"` (root uid, primary gid `panel`):

```bash
docker compose config worker-metrics-sampler | grep -E "user:|group_add"
docker compose exec worker-metrics-sampler id        # gid= must equal PANEL_GID, not 0
sudo getent group panel | cut -d: -f3                 # the host gid
```

If `gid=0`, the bridge will refuse the connection. Apply `user: "0:${PANEL_GID:-987}"` to the service in `infrastructure/docker/compose.base.yml` (both deployments extend it), then `docker compose up -d worker-metrics-sampler`. The same requirement applies to any other worker that bind-mounts `/run/panel-host-bridge/bridge.sock` (`worker-log-ingest`, `api`).

## The `/logs` page is empty even though servers are running

Sources:

1. The pino multistream sink in api/workers writes lines into `panel:logs` only after `redisPlugin` has registered (api) or after the worker's pino is constructed inside `main()` after Redis (workers). If Redis itself is down the sink writes one stderr warning and silently drops every subsequent line. Check `docker compose logs api worker-rcon worker-log-ingest worker-metrics-sampler --since 2m` for an `[log-stream-sink]` warning.
2. `docker compose exec redis sh -c 'REDISCLI_AUTH=$(cat /run/secrets/redis_password) redis-cli XLEN panel:logs'` (the container's `redis-cli` needs the password from its Docker secret) should be ≥ a few thousand on a healthy panel within a minute of boot. If it's `0` the sink isn't reaching Redis.
3. `docker compose exec redis sh -c 'REDISCLI_AUTH=$(cat /run/secrets/redis_password) redis-cli XLEN host:metrics'` confirms `worker-metrics-sampler` is writing too — it's the same sink wiring.
4. The `/logs` page itself filters by `lvl=info` minimum by default; switch to `≥ debug` to see the bridge heartbeat lines that fire every 5 s.

## Config editor (`/servers/:id/configs`)

- **«Файлы этого сервера панели недоступны».** The server is external (`runtime=external`): the API answers 409 `external_server` for every config route, because the panel has no access to that host's disk. Edit the files on the game host. Nothing to retry.
- **«Нет доступа к конфигам».** The caller (or the API token) lacks `config:view`; the list, content, history, blame and drift routes all need it.
- **A file is marked «не читается» / «Панель не смогла прочитать файл».** The bridge read failed for a reason other than a missing file (502 `bridge_read_failed`): check the "bridge: disconnected" banner, `systemctl status panel-host-bridge`, and the file's mode and owner under `/var/lib/squad-panel/configs/<uuid>/ServerConfig/`. The api logs `config file read failed` with the bridge error. «нет файла» instead means the file is simply absent; saving it in the editor creates it.
- **«Сохранено, но сервер не подтвердил перечитывание конфигов».** The write landed (a new version is in История), but `AdminReloadServerConfig` failed over RCON (`reload.reason: rcon_failed`; the detail is in the message) or the panel has no RCON password for the server (`no_credentials`). Check the server's RCON state on its overview page; a restart applies the file either way.

## Squad log files location

`/var/lib/squad-panel/saved/<uuid>` is bind-mounted at `/squad/SquadGame/Saved`, so Squad's logs are on the host at `/var/lib/squad-panel/saved/<uuid>/Logs`; the rnsquadjs sidecar bind (`/squad/Logs:ro`), `GET /api/v1/servers/:id/logs/files*` and the `squad_log_retention_sweep` all read that directory. If the list is empty after an upgrade from an old release, check that `Logs/SquadGame.log` exists there, redeploy, and restart each server's sidecar (a sidecar started by the old release stays bound to the empty `saved/<uuid>/SquadGame/Saved/Logs`). Empty leftovers can be removed with `find /var/lib/squad-panel/saved/*/SquadGame -type d -empty -delete`.

## A worker stops sending heartbeats

`/api/v1/health/workers` shows `alive: false` for the worker. Steps:

```bash
docker compose logs worker-rcon --since 5m            # or whichever worker
docker compose exec redis sh -c 'REDISCLI_AUTH=$(cat /run/secrets/redis_password) redis-cli GET worker:heartbeat:rcon'   # should be a recent JSON blob
docker compose restart worker-rcon
```

A worker that is running but silent is usually stuck in a tick: look for `tick timed out after` log lines and `<worker>.tick_timeout` diag events. The runner stops reporting a healthy heartbeat when no pass completed within its stale window, even though the process is alive. On `docker compose stop`, workers drain their in-flight pass for up to 20 s (`stop_grace_period` is 30 s, 130 s for the scheduler).

## Steam login

### Steam login lands on «Мой VIP» (`/me`, the "My VIP" page) instead of the panel

The Steam ID has no role with `panel_access`. The login itself succeeded — the callback issues a session scoped `self_service`, which every panel route treats as anonymous. An admin needs to assign a panel role:

1. Owner opens `/players/<their_steam_id64>` in the panel.
2. Section "Доступ к панели" (Panel access) → "Назначить роль" (Assign role) dropdown → pick role → "Назначить" (Assign).
3. The user reloads `/`. The `self_service` downgrade stops applying as soon as the player holds `panel_access`, so they land on the dashboard without logging in again.

### `owner_role_missing` 500 on first login

The system roles weren't seeded by the DB migration. Verify `SELECT name FROM roles` returns at least `Owner`. If empty, the migration didn't run — run `pnpm db:migrate` against the live database, then retry login.

## Interrupted apt/dpkg run on a host

An `apt-get upgrade` that is killed while a package waits at a debconf prompt (a dropped SSH session, a reboot) leaves dpkg half-configured. On the stand host (tk104) this went unnoticed from 2026-10-27, so no package-list refresh or security update ran ([#311](https://github.com/seregatipich/squad-admin-panel/issues/311)).

**Symptoms**

- `sudo dpkg --audit` lists packages ("unpacked but not yet configured", "half configured", "triggered, trigger processing not done"); a healthy host prints nothing.
- `sudo apt-get check` fails with `E: dpkg was interrupted, ...`, and so does every `apt-get install`.
- `/usr/lib/apt/apt.systemd.daily` exits silently when `apt-get check` fails, before the update and `unattended-upgrade`, so the daily jobs finish in the second they start and `/var/log/unattended-upgrades/unattended-upgrades.log` gets no new entries. `unattended-upgrade`'s own `AutoFixInterruptedDpkg` is never reached, so waiting does not repair it.
- `/var/lib/dpkg/updates/` holds journal files, and `/var/log/apt/history.log` ends with a run that has no `End-Date`.

**Cause.** The upgrade ran from a session without a TTY and without `DEBIAN_FRONTEND=noninteractive`, stopped at the `keyboard-configuration` prompt and was killed by a reboot while it waited.

**Repair** (in a maintenance window with all runners idle: snapd, thermald, open-iscsi and apport restarts and AppArmor reloads can briefly disturb the stand or a CI job)

1. Check that nothing holds dpkg: `sudo fuser /var/lib/dpkg/lock-frontend /var/lib/dpkg/lock` and `pgrep -a 'apt|dpkg|unattended'` print nothing, and every runner is `busy=false` in the GitHub runners API. Keep a second SSH session open and idle.
2. Save the baseline into a dated directory (`D=/root/dpkg-fix-$(date +%F)`, files `*.before`): `dpkg --audit`, `ip -br a`, `ip r`, `resolvectl status`, `netplan get`, `docker ps` names and status, `systemctl --failed`, the runners API output and `/ready`.
3. Back up the state the repair changes:

   ```bash
   sudo tar -C / -czf $D/etc.tgz etc
   sudo cp -a /var/lib/dpkg $D/var-lib-dpkg
   sudo cp -a /var/cache/debconf $D/debconf
   ```

4. Finish the interrupted run non-interactively, detached from the SSH session, and follow `journalctl -fu dpkg-configure-fix` in the second session. Expect `Finished with result: success`:

   ```bash
   sudo systemd-run --unit=dpkg-configure-fix --wait --collect \
     -E DEBIAN_FRONTEND=noninteractive -E APT_LISTCHANGES_FRONTEND=none \
     dpkg --force-confdef --force-confold --configure -a
   ```

   `noninteractive` makes debconf use its stored answers so nothing can prompt, `--force-confold` keeps modified conffiles, `--force-confdef` takes the default everywhere else, and `systemd-run` keeps the run alive if SSH drops. It is the command `unattended-upgrade` would run. Do not reboot and do not run `netplan apply`.
5. Verify, saving the output into `$D/*.after` and comparing it with the baseline:
   - `dpkg --audit` prints nothing and `/var/lib/dpkg/updates/` is empty.
   - `apt-get check` exits 0 with no `E:` line.
   - `systemctl --failed` lists 0 units; the `actions-runner-stand-*` services are active and the GitHub runners API shows the runners `online`.
   - The panel containers match the baseline and are `healthy`, `/ready` inside `squad-admin-panel-api-1` returns postgres, redis and bridge `ok`, and `panel-host-bridge` is active.
   - The default route, DNS resolution and `netplan get` are unchanged from the baseline.
6. Run `sudo systemctl start apt-daily.service` and check that `/var/lib/apt/periodic/update-success-stamp` has a new mtime and `unattended-upgrades.log` a new dated entry. `sudo unattended-upgrade --dry-run -d` must run, and `apt-mark showhold` must still list the Docker packages that were held before.

**Stop and roll back**

- Stop on an unexplained postinst failure, a default route or DNS that differs from the baseline, or a container unhealthy or a runner offline for more than 5 minutes.
- Configuration cannot be undone; the copy of `/var/lib/dpkg` is forensic. If one package's postinst fails, retry that package only and do not reboot.
- If the network changed, restore `/etc/netplan` from `$D/etc.tgz`, then run `netplan generate && systemctl restart systemd-networkd` from the second session.
- The replaced packages are not cached on the host; a downgrade needs the packages from Launchpad.

**Rule for agents and operators.** On a host, run apt only with `DEBIAN_FRONTEND=noninteractive` and `-o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold`, from a runner that does not depend on a TTY or an SSH session (`systemd-run`); never run `apt-get upgrade` any other way. Never reboot while `fuser /var/lib/dpkg/lock-frontend` shows a holder. Leave the Docker package holds and `linux-firmware` as they are.

