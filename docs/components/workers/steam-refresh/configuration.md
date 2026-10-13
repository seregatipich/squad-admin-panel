# Configuration

| Variable | Required | Default | Purpose |
|---|---:|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string. |
| `REDIS_URL` | yes | none | Steam response caches, heartbeat, diagnostics. |
| `STEAM_API_KEY` | no | none | Operator Steam Web API key. Empty disables requests without making the worker unhealthy. Read at startup and again on every heartbeat to choose the status text. |
| `STEAM_REFRESH_INTERVAL_MS` | no | `3600000` | Delay between sweeps. Parsed by `intervalMsFromEnv`: unset, blank, non-numeric, non-positive or above 2147483647 silently uses the default. |
| `LOG_LEVEL` | no | `info` | Pino log level. |

Hard-coded in `src/tick.ts`: stale threshold 7 days, batch 100 players, 10 batches per tick, tick budget 5 min, owned-games concurrency 4. Steam request timeout 10 s (`STEAM_REQUEST_TIMEOUT_MS`); cache TTLs are in [api.md](./api.md).
