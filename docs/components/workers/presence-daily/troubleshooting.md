# worker-presence-daily - Troubleshooting

## Presence, statistics or co-play look stale

```bash
redis-cli TTL worker:heartbeat:presence-daily
docker compose logs worker-presence-daily --since 2h | grep -E 'recompute|rollup|accrual|failed'
redis-cli XREVRANGE diag:queue + - COUNT 50
```

Look for the `*.run_ok` events (data can lag up to an hour).

1. Heartbeat absent: worker not running; check `DATABASE_URL`.
2. One step reports `*.run_failed`: read the event `message`; other steps keep running, so one table can be stale alone.
3. `player_sessions` empty or stale: it is written by `worker-rcon`.
4. Data older than yesterday missing: the tick only rewrites yesterday and today.

## `economy_accrual.run_failed` for one day

Other days still accrue; `run_ok` is withheld until a tick where every day succeeds, and the next tick retries. A persistent failure points at that day's data.

## Bonuses not accruing

`economy_accrual.run_ok` with `economyEnabled: false` means `economy_settings.economy_enabled` is off (seed seconds are still attributed). If enabled with 0 counts, check that `player_daily_presence` has rows for the day.

## Seed seconds changed for an old day

Expected: when a server emits its first seeding event, attribution switches from the `seed_threshold` sweep to seeding windows and both window days change.

## Co-play full rebuild

Run as a one-shot container (see [configuration.md](./configuration.md)). It rewrites every bucket in one transaction, so it can be slow on a large `player_sessions`; success is `coplay.full_rebuild_ok`. Stop the container afterwards, it continues into the hourly loop.

## Tick longer than an hour

A second tick starts concurrently; queries serialise on the single connection. If it repeats, find the slow step in the logs and check the size of `player_sessions`.
