# `bridge` — troubleshooting

## "bridge: disconnected" / "Admins.cfg недоступен" / `rejected untrusted peer` in journal

1. `systemctl status panel-host-bridge.socket` must be `active (listening)`.
2. `ls -l /run/panel-host-bridge/` must show `bridge.sock` as `srw-rw---- root panel` in a `drwxr-x--- root panel` directory (maintained by `/etc/tmpfiles.d/panel-host-bridge.conf`).
3. Containers must see the live inode:
   ```bash
   stat -c "host:%i" /run/panel-host-bridge/bridge.sock
   docker compose exec api stat -c "api:%i" /run/panel-host-bridge/bridge.sock
   ```
   Different numbers mean a stale single-file mount (`/run/panel-host-bridge.sock:...`). `infrastructure/docker/compose.yml` must mount the **directory** `/run/panel-host-bridge`; then `docker compose up -d --force-recreate` the service (guarded by `scripts/infra.test.ts`).
4. Inside the container `id` must show `gid=987(panel)` as the **primary** GID ([why](README.md#group-membership)). The service needs `user: "<uid>:${PANEL_GID:-987}"`, not `group_add`; otherwise the bridge logs `rejected untrusted peer ... uid:0, user:root`, the bridge-client retry is rejected too, and the worker publishes `state: 'unreachable'`.
5. `sudo systemctl restart panel-host-bridge.socket panel-host-bridge.service`.

Logs: `sudo journalctl -u panel-host-bridge.service -n 100`, `docker compose logs api --since 2m`.

## Bridge does not start: `systemd passed socket "...", which names no bridge role`

The service was handed a socket whose `FileDescriptorName` is not a role: usually an old `panel-host-bridge.socket` without `FileDescriptorName=api`, or a `Sockets=` entry for a role the binary does not know. Re-run `sudo infrastructure/operations/install-host-bridge.sh` from the same revision as the binary, so units and binary match ([sockets and roles](README.md#sockets-and-roles)). If the error persists after the units match, `sudo systemctl restart panel-host-bridge.socket panel-host-bridge.service` re-reads the socket's name. To go back to a bridge from before the roles, follow the rollback order in [sockets and roles](README.md#sockets-and-roles): the worker sockets must be disabled first, or the old bridge may serve a worker socket instead of `bridge.sock`.

A bridge that starts but logs `systemd passed no socket for some bridge roles` (with `missing_roles`) serves the other roles; start the missing sockets with `sudo infrastructure/operations/install-host-bridge.sh`, which stops the bridge, starts every role socket and starts the bridge again.

## `forbidden` with `method ... is not available on the <role> socket`

The caller connected to a role socket that is not granted that method; the bridge also logged `"msg":"rpc_denied"` with the role and the peer pid (`sudo journalctl -u panel-host-bridge -o cat | jq -c 'select(.msg=="rpc_denied")'`). Either the container mounts the wrong role directory or the method needs granting to that role in both `methodRoles` (`apps/bridge/internal/handlers/roles.go`) and `BRIDGE_METHOD_POLICY` ([table](README.md#sockets-and-roles)).

## All `forbidden` for legitimate calls

A path/image-allowlist mismatch. `sudo journalctl -u panel-host-bridge.service -n 50 | grep forbidden` shows peer PID/UID, method and the rejected argument; compare with `apps/bridge/internal/validate/` and the [allowlists](api.md#path-allowlists).

## "Text file busy" when redeploying

`cp` over the running binary fails; use `sudo install -m 0755 apps/bridge/bin/panel-host-bridge /usr/local/bin/panel-host-bridge` and restart the service.

## `container_run` succeeds but `container_inspect` reports the container missing

Either the entrypoint failed in the first second (typically a missing host bind-mount directory breaking `chown -R 1001:1001 /squad/SquadGame/{Saved,ServerConfig}`; check `container_logs_follow`), or a previous container of the same name sits in `exited` state: `container_rm` it before retrying.

## `depot_update` shows no progress for minutes

The first run takes ~25 min with output every 30-60 s. Check `docker exec $(docker ps -q --filter ancestor=squad-panel/depot-init) du -sh /squad`; if it grows, wait. If not, kill the depot-init container (the call returns `runtime_error`) and retry.

## RCON `not_polled` for 5+ minutes while the server is `running`

Past the 30 s `worker-rcon` reconcile suspect the worker: `redis-cli GET worker:heartbeat:rcon`; if missing, `docker compose restart worker-rcon`.

## RNSquadJS sidecar cannot read `/app/config.json`, or the api cannot write it

`container_run_rnsquadjs` re-owns the tree on every launch ([layout](api.md#rnsquadjs-sidecar-config-tree)); relaunch the sidecar, then:

```bash
sudo ls -ln /run/squad-panel/rnsquadjs /run/squad-panel/rnsquadjs/<uuid>
# expect: root 0:<panel gid> drwxrwx---, <uuid> 0:<panel gid> drwxrwx---, config.json 0:1001 -rw-r-----, sock 1001 drwxrwx---
```

- Root is `root:root 0755` after reboot: old tmpfiles.d snippet; re-run `sudo ./infrastructure/operations/install-host-bridge.sh`.
- `chown sidecar dir ...` / `chmod sidecar root ...: operation not permitted`: the unit lacks `CAP_CHOWN`/`CAP_FOWNER` ([unit](README.md#systemd-unit)).
- `forbidden: config.json for <uuid> has 2 links`: something hard-linked it; delete `config.json` and relaunch.

## Who deleted this directory (or stopped this container)?

Every destructive and state-changing RPC is in the bridge journal with the caller ([format](README.md#request-audit-log)). Search by the server UUID:

```bash
sudo journalctl -u panel-host-bridge -o cat --since "2026-10-19 00:00" \
  | jq -c 'select(.msg=="rpc" and (.target // "" | contains("<server-uuid>")))'
```

Read the `done` record for `outcome` (`ok` means it ran) and `peer_uid`/`peer_user`/`peer_pid`. A `start` without a `done` means the daemon was killed mid-call. The stack's own services run as uid 1000 (the api as `API_UID`, 1000 or 0) with primary GID `panel`, and the operator's login user may also be uid 1000, so the uid alone does not identify the caller. `cat /proc/<peer_pid>/cgroup` while the process is alive: a `docker-<id>.scope` path is a container, `session-*.scope` is a shell on the host (the #209 case); `cat /proc/<peer_pid>/cmdline | tr '\0' ' '` shows the command. After the process is gone, `peer_pid` and the time window are the evidence. Records exist only for requests after this logging was installed; older history shows only `peer connected` / `disconnected`.

## `pnpm verify:audit-chain` reports a hash break

An incident, not a bridge fault; follow [operations/troubleshooting](../../operations/troubleshooting.md#audit-log-shows-a-gap-or-hash-mismatch).

## Useful commands

```bash
sg panel -c 'bash infrastructure/operations/verify-bridge.sh'    # smoke
sudo systemctl status panel-host-bridge
sudo systemd-analyze security panel-host-bridge
journalctl -u panel-host-bridge -f
```
