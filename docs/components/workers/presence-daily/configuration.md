# worker-presence-daily - Configuration

| Name | Required | Default | Description | Sensitive |
|---|---:|---|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string; missing is fatal (`DATABASE_URL is required`, exit 1). | yes |
| `REDIS_URL` | no in code, set in compose | none | Without it the worker has no heartbeat and a no-op diagnostic emitter. | yes |
| `COPLAY_FULL_REBUILD` | no | unset | Exactly `1` runs the full co-play rebuild once before the first tick; any other value does nothing. | no |
| `LOG_LEVEL` | no | `info` | Pino log level. | no |

Compose forwards only `DATABASE_URL` and `REDIS_URL`. Run the rebuild in a one-shot container, never on the long-running service (it would repeat on every start):

```bash
docker compose run --rm -e COPLAY_FULL_REBUILD=1 worker-presence-daily
```

Hard-coded: tick interval 1 h (`TICK_INTERVAL_MS`), tick overlap `'allow'`, window yesterday..today UTC, Postgres pool 1, heartbeat 5 s / TTL 30 s. Accrual coefficients come from the `economy_settings` row (`k_online`, `k_boost`, `k_seed`, `seed_threshold`, `economy_enabled`), not from env. No `user:` override and no bridge socket; `depends_on` `postgres` healthy and `migrator` completed.
