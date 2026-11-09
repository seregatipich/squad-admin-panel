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

## External server: no combat or match data

Kill, combat, match and connect data of a server the panel does not host (`runtime='external'`) exists only when it has an enabled `server_log_sources` row, because that is the only way this worker reads its `SquadGame.log`. RCON and A2S data (players, squads, seeding, moderation) keep flowing without it, so exactly the log-fed pages are empty or frozen. The server list and the server page show a badge, and the affected pages show a notice, with one of these states (`log_source.state` on `GET /api/v1/servers[/:id]`, `null` for panel-hosted servers):

| State | Meaning | What to check |
|---|---|---|
| `not_configured` | No `server_log_sources` row. | Settings -> Источник логов (SSH): host, port, user, absolute `SquadGame.log` path; append the shown public key to `authorized_keys` ([setup](../../../operations/setup.md)). Only where the host's owner agrees. |
| `disabled` | The row exists with `enabled = false`. | Enable it in the same section. |
| `no_report` | Enabled, but the worker wrote no `log-source:status:<id>`. | Saved less than ~15 s ago (the reconcile tick); the worker is down (`docker compose ps worker-log-ingest`, `redis-cli GET worker:heartbeat:log-ingest`); `APP_ENCRYPTION_KEY` is unset (one warning, every SSH source skipped) or was changed, so the key cannot be decrypted (`log source key decrypt failed` in the worker log; re-enter the source to generate a new key); the server has no `server_settings` row (the reconcile query joins it); or the key expired. |
| `connecting` | A session is being opened, or up to 2 consecutive failures happened (no reason is shown for these). | Wait; it turns `error` from the 3rd consecutive failure. The reason of the earlier failures is in the worker log (`ssh tail dropped`). |
| `error` | 3 or more consecutive failures, or `connecting` with a reason (written by a worker older than #175). The reason is one of a fixed set, never the host or the raw message: «ключ не принят сервером», «ключ хоста изменился или отклонён», «хост недоступен или отказал в соединении», «имя хоста не определяется», «истекло время ожидания соединения», «tail на хосте завершился», «соединение закрыто», «не удалось подключиться». The raw message with host and port is in the worker log, `reason` and `detail` of `ssh tail dropped`. | Authentication failure (the key is no longer in `authorized_keys`, as in #98), a changed host key (refused, not repaired), a wrong `log_path` or no read permission (`tail` exits; its stderr is only in the worker log: `docker compose logs worker-log-ingest \| grep 'ssh tail'`), the host is unreachable. |
| `stale` | Connected, players are online, and no line arrived for 5 minutes (`LOG_SOURCE_STALE_AFTER_MS`). | The game process may be hung or its log not written; compare `SELECT max(occurred_at) FROM combat_events WHERE server_id = '<id>'`. A quiet feed on an empty server is not stale. |
| `connected` | Lines are arriving. | `last_line_at` is receipt time and each reconnect replays 200 lines; the proof of fresh data is `max(occurred_at)` of `combat_events` advancing. |

`redis-cli TTL log-source:status:<server-uuid>` shows the remaining life of the status key (600 s, refreshed every 30 s by a live tail). Chat is never part of this: it comes over RCON.

## Useful commands

```bash
redis-cli XREVRANGE events:server:<uuid> + - COUNT 20
redis-cli KEYS "dedup:log-ingest:v1:*"
docker compose logs worker-log-ingest -f --since 2m
```
