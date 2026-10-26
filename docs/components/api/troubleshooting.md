# `api` — troubleshooting

Logs and metrics: `docker compose logs api --since 5m`, `curl -sk https://${APP_DOMAIN}/metrics | grep '^http_'` (needs `host:metrics`). Audit chain gaps: [operations/troubleshooting.md](../../operations/troubleshooting.md#audit-log-shows-a-gap-or-hash-mismatch).

## Container unhealthy after `docker compose up -d`

`docker compose logs api --since 2m`. Usual causes: `APP_ENCRYPTION_KEY` missing or under 32 bytes after base64 decode; `PANEL_PUBLIC_URL` unset (Steam `return_to` host-binding fails); `DATABASE_URL`/`REDIS_URL` unreachable (`docker compose ps postgres redis`); `BRIDGE_SOCKET` not bind-mounted or the `panel` group missing in the container (see [bridge troubleshooting](../bridge/troubleshooting.md)).

## `orphan sweep refused`, nothing deleted

The periodic sweep ([`cleanup-orphans.ts`](../../../apps/api/src/lib/cleanup-orphans.ts)) removes server dirs and containers whose UUID has no `servers` row, but only when the database plausibly describes this host. It refuses, logs `orphan sweep refused` at `warn` with the counts and UUIDs and emits `host.orphan_sweep.refused` when the database knows no servers, when more than 3 server UUIDs look orphaned, or when more than half of the inventoried ones do (#209). First check that the api is on the right database (`DATABASE_URL`, a restore from an old snapshot). If the leftovers are real, compare the listed UUIDs with `SELECT id FROM servers` and remove them by hand (`docker rm -f squad-<id> rnsquadjs-<id>`, `sudo rm -rf /var/lib/squad-panel/{configs,saved}/<id>`), then record it in the runbook: that path writes no audit row.

## `host bridge disabled` at startup

`BRIDGE_SOCKET` is unset or blank and `NODE_ENV` is not `production`, so the api uses a socket path that never connects and every bridge call fails (#209). Expected for a hand-started api; compose sets the socket explicitly. Set `BRIDGE_SOCKET` only when this api's database is the host's panel database.

## 429 on the Steam callback

`@fastify/rate-limit` keys on IP. Behind Caddy with a correct `X-Forwarded-For` it is intentional; otherwise check `TRUST_PROXY` ([environment-variables.md](../../operations/environment-variables.md); `trustProxy` in [`server.ts`](../../../apps/api/src/server.ts)): a peer outside it has its `X-Forwarded-For` ignored.

## `DELETE /servers/:id` returns 500 `delete_failed: … could not back up <files>`

Phase 1 of [`server-delete.ts`](../../../apps/api/src/lib/server-delete.ts) failed to read at least one config for a reason other than `not_found` (bridge timeout/transport error, permissions, a file over the 10 MB `fsx.MaxReadBytes` cap). The delete aborts before removing anything, because deleting the configs dir would destroy the only copy. When every file is `not_found` the server is treated as never installed and deleted without a backup.

```bash
ls -la /var/lib/squad-panel/configs/<server-id>/ServerConfig/
docker compose logs api --since 2m | grep server-delete
sg panel -c 'bash infrastructure/operations/verify-bridge.sh'
```

Do not add a `force=true` flag. If the server is truly abandoned and the directory is empty, drop it by hand: `DELETE FROM servers WHERE id='<id>';`, `docker rm -f squad-<id>`, `sudo rm -rf /var/lib/squad-panel/{configs,saved}/<id>`. This path writes no audit row; record it in the runbook.

## DELETE returned `ok:true` but the container or `configs/<id>` remains

Phases 2-4 are best-effort; `errors[]` in the response and in `audit_log.context` names the failed phase, and phase 5 still set `deleted_at`. A `directory_delete` failure is typically `runtime_error` from the bridge's exact-root path validator (`validate.PanelServerRoot`) after a manual `chmod`.

```bash
docker rm -f squad-<id>
sudo rm -rf /var/lib/squad-panel/{configs,saved}/<id>
psql -c "SELECT context FROM audit_log WHERE action_type='server.delete' AND target_id='<id>' ORDER BY id DESC LIMIT 1"
```

## Restore fails with 409 `slug_in_use`

The partial unique index `servers_slug_active_key` (`servers(slug) WHERE deleted_at IS NULL`) blocks two active rows with one slug. Pick another slug (`<old>-restored-1`) or soft-delete the conflicting active server.

## `restore-configs` reports every file in `files_missing[]`

It reads `config_versions WHERE message LIKE 'deletion-backup-marker%' AND server_id = from_archive_id`. A server deleted before backup markers were written has no such rows; there is no fallback, so re-edit the configs at `/servers/:newId/configs`.

## Server stuck in "Остановка" / "Запускается" / "Установка"

A row sits in `stopping`, `starting` or `installing` for over ~90 s.

```bash
curl -sk https://${APP_DOMAIN}/api/v1/health/reconciler | jq
```

- `last_tick_at` older than ~12 s: the loop is wedged; `docker compose logs api --since 2m | grep reconciler:` for `tick failed`.
- `consecutive_tick_errors > 0`: the SELECT itself fails (DB outage or schema mismatch).
- `bridge_failures_by_server[<id>] >= 5`: the bridge cannot inspect that container; `sg panel -c 'bash infrastructure/operations/verify-bridge.sh'` and `sudo systemctl status panel-host-bridge`.
- `stuck_servers[]` non-empty: the reconciler is alive but could not resolve the row, usually an unmapped docker state (`mapState` in [`status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts)); `docker compose logs api --since 5m | grep 'unknown docker state'` shows it. Add the state to `mapState` and ship a patch; the reconciler never guesses.

Force one server: `curl -skX POST https://${APP_DOMAIN}/api/v1/servers/<id>/reconcile -H "Cookie: __Host-sid=<session>" | jq` (`inspected_state`, `inspected_running`, `new_status`). 502 `bridge_unavailable` means fix the bridge first; the row moves on by itself after the next good tick. A row whose container no longer exists (`not_found`) flips to `stopped`.

## Server stuck in `installing` for over 30 min

The api process or install WebSocket died mid-`depot_update`/`container_run`. The watchdog flips it to `failed` after `STALE_INSTALL_AFTER_MS` (30 min): `docker compose logs api --since 10m | grep "stale install flipped"`, `…/health/reconciler | jq '.stale_installs_failed'`. To skip the wait: `UPDATE servers SET status='failed', updated_at=now() WHERE id='<id>' AND status='installing';`, then `POST /api/v1/servers/:id/install` again. The configs dir may hold partial state; if `seedConfigs` has not run, soft-delete and re-create is cleanest.

## `container_inspect` returns `runtime_error` instead of `not_found`

`"docker inspect exit 1: error: no such object: …"` means an old bridge build matched only the capitalised `No such object`. Rebuild and redeploy: `make -C apps/bridge build`, `sudo install -m 0755 apps/bridge/bin/panel-host-bridge /usr/local/bin/`, `sudo systemctl restart panel-host-bridge`.
