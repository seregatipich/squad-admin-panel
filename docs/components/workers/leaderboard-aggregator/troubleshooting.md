# worker-leaderboard-aggregator - Troubleshooting

```bash
redis-cli TTL worker:heartbeat:leaderboard-aggregator
docker compose logs worker-leaderboard-aggregator --since 30m | grep -E 'leaderboard|failed|skipping'
redis-cli XREVRANGE diag:queue + - COUNT 50     # look for run_ok / run_failed
```

## Leaderboards do not update

1. Heartbeat absent: the worker is not running; check the service and `DATABASE_URL`.
2. `run_failed` repeats: read the `message` or the `leaderboard recompute failed` log line. While it fails, the accrual rebuild and cache invalidation are skipped too.
3. Interval too long: an invalid `LEADERBOARD_AGGREGATOR_INTERVAL_MS` silently falls back to 900000 ms.
4. Online, boost and seeding numbers stale while combat is fresh: they come from `player_daily_presence`, rebuilt hourly by `worker-presence-daily`.

## Database is right but the page shows old data

The API caches responses under `leaderboard:*` for 60 s and the worker clears them only when Redis is configured. If `run_ok` keeps reporting `invalidated: 0` while keys exist, the worker's `REDIS_URL` points at a different Redis than the API.

## `previous leaderboard tick still running, skipping this interval`

A tick outlasted the interval (usually a large `alltime` rebuild or `match_players` table). Skipping is deliberate; raise `LEADERBOARD_AGGREGATOR_INTERVAL_MS` if it repeats every interval.

## Bonus leaderboard (30 d) empty or stale

`bonus_accruals_failed` means the rebuild threw; the previous rows stay (delete and insert share a transaction). Without that event, an empty table means no `earn_online`/`earn_boost`/`earn_seed` rows in `bonus_transactions` in the last 30 days; `worker-presence-daily` writes those.

## Current season shows no data

`season_window_failed` means the lookup threw. Otherwise confirm the season has `status = 'active'` and `finalized = false`; closed, finalized and `upcoming` seasons are skipped.

## Historical combat data missing

Set `LEADERBOARD_BACKFILL_MONTHS` to the months needed and restart; look for `backfill_ok`. Only `month` periods are backfilled. Reset it to 0 afterwards or every restart repeats it.
