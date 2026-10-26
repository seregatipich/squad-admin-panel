# worker-config-sync — Troubleshooting

## Status stuck at `unreachable`

Symptom: the drift banner shows "Admins.cfg недоступен на этом сервере". The banner is debounced by `UNREACHABLE_DEBOUNCE_MS = 30 s` and `bridge-client` already retries idempotent calls once, so treat it as a real outage.

Causes:

1. Wrong primary GID: `journalctl -u panel-host-bridge` shows `rejected untrusted peer ... uid:0, user:root`. The bridge `SO_PEERCRED` check looks only at the primary GID, so the compose service needs `user: "0:${PANEL_GID:-987}"` (not `group_add`) and must bind-mount the directory `/run/panel-host-bridge`, never the `.sock` file. Verify with `docker compose exec worker-config-sync id` (`gid=987`). Applies to every bridge-consuming worker; see [bridge troubleshooting](../../bridge/troubleshooting.md).
2. Bridge socket missing.
3. Path rejected by the bridge allowlist (expected `/var/lib/squad-panel/configs/<uuid>/ServerConfig/Admins.cfg`).
4. Configs directory never created (server install unfinished).

```bash
docker compose logs worker-config-sync --since 5m   # "admins.cfg read failed" / "atomic write failed"
ls -ld /var/lib/squad-panel/configs/<server_id>/ServerConfig/
sudo -u squad bash infrastructure/operations/verify-bridge.sh
```

Fix: `sudo systemctl restart panel-host-bridge` or finish the install, then press "Повторить синхронизацию".

## Drift banner "Admins.cfg на этом сервере изменён вне панели"

Someone edited the file by hand. Click "Force sync" (writes `admins_cfg.force_synced`). If the edit must stick, copy it into the UI (`/settings/groups` or the player card) first; accepting drift back into the DB is not implemented.

## Worker missing from `/api/v1/health/workers`

Crashed at boot (missing `DATABASE_URL` / `REDIS_URL`, or the bridge socket cannot be dialed): `docker compose logs worker-config-sync --since 2m`.

## Events never acked / PEL keeps growing

Symptom: `XLEN events:admins-cfg-sync:<id>` grows, backoff pinned at 300 s, `XPENDING` count never drops (often under a dead `consumer-<oldpid>-...`). Cause: every attempt fails with the same bridge / DB / Redis error while new mutations keep arriving.

```bash
redis-cli xinfo groups events:admins-cfg-sync:<server_id>
redis-cli xpending events:admins-cfg-sync:<server_id> config-sync
redis-cli xinfo consumers events:admins-cfg-sync:<server_id> config-sync
```

Fix the underlying error; reclaim moves up to 50 entries per cycle to the live consumer. A corrupted message is logged and atomically `XACK`ed + `XDEL`ed. Manual `redis-cli xack ... <id>` discards one entry; use sparingly, because the drift sweep only reports drift and never rewrites the file.

## Reclaim never logs `reclaimed pending admins-cfg-sync messages`

Either `ADMINS_CFG_RECLAIM_MIN_IDLE_MS` is not yet reached, the container is too young, or Redis is older than 6.2 (`Unknown command 'xautoclaim'`, look for `xautoclaim failed` warns). Upgrade Redis.

## Squad does not pick up new admins

Squad re-reads `Admins.cfg` about every 60 s. If still broken, the role probably has zero Squad permissions (panel-only). Inspect the segment:

```bash
sudo cat /var/lib/squad-panel/configs/<server_id>/ServerConfig/Admins.cfg | sed -n '/SQUAD-PANEL BEGIN/,/SQUAD-PANEL END/p'
```

## Useful log lines

`admins.cfg sync` (per-event result with `state`, `groups`, `admins`, `reason`), `admins.cfg drift detected — awaiting force-sync`, `roles with Squad permissions are left out of Admins.cfg (reserved or unsafe name)` (the `roles` field lists them; rename them in the panel, their holders have no in-game access until then), and `audit_log` rows with `action_type LIKE 'admins_cfg.%'`. Several worker instances are safe: they share the `config-sync` group, one consumer per entry.
