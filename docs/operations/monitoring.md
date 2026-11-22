# Monitoring

Observability is deliberately minimal: two capped Redis Streams (logs, metrics), worker heartbeat keys, and the audit log. No Prometheus, Grafana or external push; the API keeps an in-process `@prometheus-io/client` registry at `GET /metrics` (route-template labels only, needs `host:metrics`, not routed by Caddy). Rationale: [decisions.md](../architecture/decisions.md#observability-two-capped-redis-streams-and-a-pino-sink). Operator alerting is built into the panel: alert rules (`/api/v1/alert-rules`) are evaluated by `worker-log-ingest` against log-derived events, stored in `alert_events`, pushed to the UI as `alert.triggered` and delivered by e-mail and web push (`apps/workers/src/log-ingest/alerts/`). `worker-discord` relays server events to webhooks and is not an alert channel.

## Panel logs

Stream `panel:logs` (`MAXLEN ~ 100000`): every API, worker and bridge log line through a pino multistream sink (`packages/shared-config/src/log-stream-sink.ts`); source codes `B` bridge, `R` rcon, `L` log-ingest, `W` worker, `D` depot, `I` install, `A` api.

- UI: `/logs` (filter by source, level, server, text; live polling).
- `GET /api/v1/logs`: params `src`, `lvl`, `srv`, `q`, `before`, `after`, `limit` (max 2000); returns `{ entries, cursor }`, tail with `after=<cursor>`; needs `host:view`.
- `GET /api/v1/logs/export`: gzip bundle (recent entries plus the latest audit slice) for support requests. It takes the same `src`, `lvl`, `srv`, `q` filters (narrowing the panel-log sections; `srv` also limits per-server sections; host metrics and the audit slice are always included) and writes a `logs.export` audit row carrying the filter. It needs `host:view`, `host:metrics`, `audit:view` and `server:download_logs` together (an API token needs all four) because the bundle carries the audit slice and game-server stdout tails with player IPs.
- Raw: `docker compose exec redis sh -c 'REDISCLI_AUTH=$(cat /run/secrets/redis_password) redis-cli XLEN panel:logs'` / `XREVRANGE panel:logs + - COUNT 20` (Redis authenticates from its password file, so `redis-cli` inside the container needs `REDISCLI_AUTH` set as shown).

## Host metrics

Stream `host:metrics` (`MAXLEN ~ 5760`, 24 h at 4 samples/min): `worker-metrics-sampler` calls `host_metrics` through the bridge every 15 s and appends a packed vector (CPU, RAM, disk, network rates, load average) under field `v`. UI: dashboard cards, each opening `MetricHistoryModal` (24 h chart). API (`host:metrics`): `GET /api/v1/host/metrics` (live) and `GET /api/v1/host/metrics/history?seconds=86400` (`ts[]` plus `v[][]`). Raw: `redis-cli XLEN host:metrics`.

## Redis memory

Redis runs with `maxmemory 768mb` and `noeviction`, so once full every `XADD` (logs, metrics, diag events) fails. `worker-metrics-sampler` reads `INFO memory` about once a minute (`apps/workers/src/metrics-sampler/redis-memory.ts`) and emits a `redis.memory.high` diag event (`warn`, payload `used_bytes`, `max_bytes`, `ratio`) when usage reaches 80%; it repeats at most hourly and re-arms below the threshold. Find it with `SELECT ts, message FROM diagnostic_events WHERE kind = 'redis.memory.high' ORDER BY ts DESC`. `diag:queue` is transient (`worker-diag-flush` `XDEL`s after the committed insert; the producers' `MAXLEN ~ 100000` only bounds it if the flusher stalls). `panel:logs` keeps its cap on purpose: `GET /api/v1/logs` pages through the whole stream and the export reads all of it.

## Worker liveness

Workers publish `worker:heartbeat:{name}` (TTL 30 s) on every iteration. A worker whose loop is wedged stops beating: workers on `runWorker` stop when no pass completed within `intervalMs x 3 + 10 min`, and `scheduler`, `ban-sync`, `automation`, `diag-flush`, `config-sync` and `metrics-sampler` do the same through `createProgressGate` (`packages/shared-config/src/heartbeat.ts`). `log-ingest`, `rcon` and `discord` gate on their own loops with the same window (`tickStaleAfterMs`): `log-ingest` needs its tail reconcile (15 s) and both stream consumers, `discord` its notify and role-sync consumers, `rcon` its reconcile pass plus at least one server whose RCON refresh keeps completing. An iteration counts when it ends, so a consumer blocked on an empty stream is healthy; one stuck in a handler, database or Redis call is not. A down or redialling game server never silences the `rcon` beat (one stuck server among healthy ones shows as `stalled=N` in the heartbeat `status`), and a quiet log tail is not a stall. A timed-out pass also emits a `<worker>.tick_timeout` diag event.

`GET /api/v1/health/workers` (`host:view`) returns `{items: HeartbeatPayload[], total}` sorted by name, read with one `MGET` over every `MONITORED_WORKERS` entry (`packages/shared-config/src/heartbeat.ts`) and `rnsquadjs:<server id>` for each `servers` row; other names do not appear, and `apps/api/test/health-routes.test.ts` fails when a worker directory is added without listing its name. The default compose stack runs 19 `worker-<name>` services (one per `apps/workers/` directory; backups run in the restic `backup` profile): [workers](../components/workers/README.md).

```bash
curl -sk https://${APP_DOMAIN}/api/v1/health/workers | jq .
docker compose logs worker-rcon --since 5m
docker compose restart worker-rcon      # an entry with age_ms above 60000 is likely stuck
```

## Bridge health

```bash
sg panel -c 'bash infrastructure/operations/verify-bridge.sh'                           # as a panel-group member
curl -sk https://${APP_DOMAIN}/api/v1/host/bridge-status | jq .       # {"connected":true,"version","hostname","round_trip_ms"}
sudo systemctl status panel-host-bridge.service --no-pager
sudo journalctl -u panel-host-bridge -n 100
```

A failed ping answers `{"connected":false,"error":"bridge_unreachable"}`; the cause is in the API log as `bridge-status ping failed`.

`/ready` is public and reports each check only as `ok` or `fail` (the reason is logged as `readiness check failed` with the check name; `docker compose exec api wget -qO- http://localhost:3000/ready | jq .checks.bridge`):

| `status` | HTTP | Meaning |
|---|---|---|
| `ok` | 200 | Postgres, Redis and the bridge answer |
| `degraded` | 200 | Only the bridge fails: logins, reads and the dashboard keep working, only host operations (install/start/stop, backups, config writes) fail, so the instance stays in rotation |
| `unavailable` | 503 | Postgres or Redis fails |

Probes give up after 1 s and the verdict is cached 2 s with concurrent callers sharing one round, so polling cannot load the dependencies.

| Consumer | Endpoint | Why |
|---|---|---|
| Docker healthcheck of `api` | `/health` (liveness) | A restart cannot repair a down Postgres or Redis and would create a restart storm; the check only gates `depends_on: service_healthy`. |
| Caddy upstream check (`infrastructure/caddy/Caddyfile*`) | `/ready` every 5 s, 3 s timeout, 3 failures to drop, 1 success to restore | Traffic stops reaching an api that cannot reach its database; goes to the upstream directly, so the client-facing 404 does not apply. |
| `infrastructure/operations/deploy-stand.sh` | `/ready` through `compose exec api wget`, once the recreated api is healthy | The deploy fails (and keeps the recorded release) when Postgres or Redis is unreachable; a bridge outage does not fail it. |

The dashboard reads the same checks from authenticated `GET /api/v1/health/dependencies` (`host:view`) because the proxy hides `/ready`.

## Audit log

`audit_log` is the append-only, hash-chained record of state-mutating API calls (`row_hash = sha256(prev_hash || canonical_json(row))`), shown at `/audit`. Read-only routes set `config.audit: false`; do not use it for diagnostic noise. Verify the chain and anchor its head: [migrations.md](./migrations.md#audit-chain-integrity).

## Live events feed: NOTIFY load

A Postgres trigger on `events` calls `pg_notify('events_appended', ...)` once per insert statement (migration 0132); `apps/api/src/plugins/events-feed.ts` LISTENs and coalesces over 250 ms into `server.events.appended` frames. Each committing transaction that notifies takes Postgres's single notification-queue lock, which only matters with a very large number of separate commits. On the stand it was about 1,200 rows a day, busiest second 5 rows, queue usage 0, so the trigger stays. Check any time:

```bash
docker compose exec postgres psql -U admin -d admin -c "select pg_notification_queue_usage()"
docker compose exec postgres psql -U admin -d admin -c "select max(c) from (select date_trunc('second', occurred_at) s, count(*) c from events where occurred_at > now() - interval '24 hours' group by 1) t"
```

Revisit when usage stays above 0.1 or the busiest second regularly exceeds 100 rows. Replacing it takes two releases: first add a second delivery channel (a Redis publish from the `events` writers, or an API-side poll) while the trigger stays, because the previous release's API receives live events only through `LISTEN events_appended`; drop the trigger in the release after.

## Diagnostic checklist

| Symptom | First steps |
|---|---|
| Dashboard shows "Bridge unhealthy" | `sudo systemctl status panel-host-bridge`; if the socket is inactive, `sudo systemctl start panel-host-bridge.socket`. |
| Worker heartbeat missing | `docker compose logs worker-{name} --since 5m` for a startup error; check `DATABASE_URL` and `REDIS_URL` in the compose env. |
| Metrics cards blank or stale | `docker compose logs worker-metrics-sampler --since 5m`; check `PANEL_GID` in `.env` matches `getent group panel`. |
| `/logs` page empty | `XLEN panel:logs`; if zero, the pino sink may not be wired: `docker compose logs api --since 2m` for boot errors. |
| RCON status `not_polled` | Expected for a stopped server; polling starts at `servers.status = 'running'`. |
| RCON status `error` | `docker compose logs worker-rcon --since 5m` for `ECONNREFUSED`; check the Squad container and RCON port. |
| `/ready` returns 503 | Which check is `fail`? The api log line `readiness check failed` carries the reason; restart the service or the bridge. |

More: [troubleshooting.md](./troubleshooting.md).
