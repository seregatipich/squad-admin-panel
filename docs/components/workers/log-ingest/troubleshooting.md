# worker-log-ingest — Troubleshooting

## No events in `events:server:{id}`

1. `redis-cli GET worker:heartbeat:log-ingest`; the `status` field `tails=N` with N=0 means no tail attached.
2. `SELECT id, status FROM servers WHERE id = '<uuid>'` must be `running` or `starting`; a new server attaches on the next 15 s reconcile.
3. A missing heartbeat while the container is up means a stuck loop, not a dead process: the beat stops after about 10 minutes without progress from the reconcile pass or a stream consumer. `docker compose logs worker-log-ingest` shows the last activity (`stream poll iteration failed`, `reconcile failed`, DB timeout).
4. Bridge connectivity: `docker compose logs worker-log-ingest --since 5m | grep tail`.

## `tail dropped → restart` repeating

The Squad container stopped or was removed (the follow ends when it exits), the bridge socket is unavailable (`sg panel -c 'bash infrastructure/operations/verify-bridge.sh'`), or the bridge restarted (a single restart log followed by resumed tails is normal).

## A log line produces no event

Check the prefix format `[YYYY.MM.DD-HH.MM.SS:mmm][tick]Category: [Verbosity: ]message`, then `isBenignNoise`, then the pattern in `LogIngestor.handleMessage`. For a new Squad log format add a pattern to `parser/patterns.ts` and a test to `test/log-ingest/patterns.test.ts`.

## `player.connected` missing

Either the `LogSquad: PostLogin` line is missing, or it has no `steam:` id (an Epic-only player), or `Join succeeded` arrived more than 2500 ms after it, typically under heavy load. Compare timestamps and chain ids (the `[n]` after the time): `docker compose logs worker-log-ingest --since 5m | grep -E 'PostLogin|Join succeeded'`. If the window is consistently too tight, raise the join-correlation window in the `LogIngestor` construction in `src/index.ts`. `player.disconnected` has `steam_id64: null` by design: the game's disconnect line names only the EOS id.

## Useful commands

```bash
redis-cli XREVRANGE events:server:<uuid> + - COUNT 20
redis-cli KEYS "dedup:log-ingest:v1:*"
docker compose logs worker-log-ingest -f --since 2m
```
