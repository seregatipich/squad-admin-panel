# worker-presence-daily - Troubleshooting

## Presence, statistics or co-play look stale

```bash
redis-cli TTL worker:heartbeat:presence-daily
docker compose logs worker-presence-daily --since 2h | grep -E 'recompute|rollup|failed'
redis-cli XREVRANGE diag:queue + - COUNT 50
```

Look for the `*.run_ok` events (data can lag up to an hour).

1. Heartbeat absent: worker not running; check `DATABASE_URL`.
2. One step reports `*.run_failed`: read the event `message`; other steps keep running, so one table can be stale alone.
3. `player_sessions` empty or stale: it is written by `worker-rcon`.
4. Data older than yesterday missing: the tick only rewrites yesterday and today.

## Co-play full rebuild

Run as a one-shot container (see [configuration.md](./configuration.md)). It rewrites every bucket in one transaction and, unlike the hourly tick, runs without the 540 s statement cap, so it can be slow on a large `player_sessions`; success is `coplay.full_rebuild_ok`. Stop the container afterwards, it continues into the hourly loop.

## Tick longer than an hour

The next tick is skipped (`overlap: 'skip'`) until the running one returns. The co-play statement of a tick fails after 540 s (`statement_timeout`, SQLSTATE 57014) instead of running on; that cap applies to the tick only. If it repeats, find the slow step in the logs and check the size and the statistics of `player_sessions`.
