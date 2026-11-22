# worker-log-ingest

Tails `docker logs -f squad-{uuid}` for every running, non-deleted Squad container (`status` `running`/`starting`, `deleted_at IS NULL`, `runtime='container'`) via the host bridge, regex-parses `SquadGame.log` lines and publishes `EventEnvelope` entries to per-server Redis Streams.

An external server (`runtime='external'`) with an enabled `server_log_sources` row is tailed over SSH instead (`tail -n 200 -F -- '<log_path>'`, same parser). The session reconnects with backoff 1 s -> 60 s, pins the host key on first use (a later change is refused and reported) and publishes `log-source:status:<id>` (`state`, `lines`, `last_line_at`, `error`, TTL 600 s; rewritten on every state change, at most every 30 s while lines arrive and by a 30 s timer while the tail lives, so a quiet connected source never expires). The first 2 failed attempts in a row report `connecting` with `error: null` (a blip); from the 3rd consecutive failure the state is `error` and `error` carries the reason until the next successful attach; the diagnostic event is then `warn`. The reason is always one of the fixed texts of `LOG_SOURCE_ERROR_REASONS` (`packages/shared-config/src/log-source.ts`: key rejected, host key changed or refused, host unreachable or refusing, name not resolved, timeout, `tail` exited, connection closed, or the generic one), never the raw ssh2 or socket message, which names the host and port; the raw message and the host are only in the worker log (`ssh tail dropped`). `last_line_at` is the time the worker received a line, not the line's own timestamp, and every reconnect replays `tail -n 200`, so it proves the SSH pipe delivers bytes, not that the game is producing fresh data. The api turns the key into the `log_source` summary of the server list and detail ([api](../../api/api.md)). It needs `APP_ENCRYPTION_KEY`; without it external sources are skipped with a warning. Chat is not in `SquadGame.log`; it arrives over RCON (see Responsibilities).

## Responsibilities

- Reconcile the active tails against DB rows every 15 s. A tail whose stream ends is redialed by the next reconcile; one that died within 60 s of starting (container stopped or missing while the panel lists it as running) gets a per-server backoff of 30 s, 60 s, ... capped at 2 min; a tail that stayed up 60 s resets it.
- One `container_logs_follow` per server, each on its own `BridgeClient` connection; closing the connection makes the bridge kill its `docker logs -f`. A redial or a worker restart resumes from the cursor in `container_log_cursors` (`since` = cursor − 10 min, `tail: 5000`): the lines up to the cursor rebuild the parser's context with every side effect muted, the later ones are processed as usual; the first dial reads `tail: 100`.
- Parse stdout lines with `LogIngestor`, publish to `events:server:{serverId}` with best-effort dedup, persist combat/vehicle/match data (see [data-model.md](./data-model.md)).
- Evaluate enabled `alert_rules` against every parsed event and worker-rcon stream event ([api.md](./api.md#alert-rules-alert_events)); run `chat_keyword` automations on RCON chat from `rcon:chat:{serverId}` ([api.md](./api.md#chat-reactions-from-rcon-rconchatserverid)).
- Record the bans the game logs (`ban.observed` from the `AdminBan` line, `ban.join_refused` from a banned join attempt) and link a panel-issued ban to its `moderation_actions` row ([flows.md](./flows.md#ban-observations-196)).
- Publish `worker:heartbeat:log-ingest` every 5 s while the reconcile pass and both stream consumers keep iterating ([api.md](./api.md#heartbeat-key-workerheartbeatlog-ingest)).
- Ask the bridge to sweep expired rotated `SquadGame*.log` files at startup and hourly.

## What it does not do

Mount or scan the saved tree directly (retention is a bridge RPC), send RCON commands, or process container stderr.

## Code location

`apps/workers/src/log-ingest/`: `index.ts` (`runWorker` spec: the reconcile tick, the two stream-consumer loops, cleanup), `manager.ts` (`TailManager`), `tail.ts` (bridge to line buffer), `container-cursor.ts` (container tail resume cursor), `ssh-tail.ts` (SSH `tail -F` session and reconnect gap check), `ssh-source.ts` (SSH tail wiring: status, diag, host-key pin), `retention.ts`, `publish.ts` (XADD + dedup key), `parser/` (prefix parser, patterns, `LogIngestor`, `ban.ts`), plus feature directories (`alerts`, `ban-observation`, `combat`, `match`, `match-roster`, `chat`, `automation`, `geoip`, ...). Tests in `test/log-ingest/`.

## Dependencies

`@squad/bridge-client` (`containerLogsFollow`, `squadLogRetentionSweep`), `@squad/db`, `@squad/diag`, `@squad/shared-config`, `@squad/shared-types` (`EventEnvelope`, `STREAM_NAME`, `DEDUP_KEY`), `ioredis`. The worker needs the bridge socket and primary GID `panel` (`user: "0:${PANEL_GID:-987}"`).

Consumers: the API reads `events:server:{id}` for the live feed; worker-rcon writes to the same stream, so consumers must handle interleaving.

## Related docs

[api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
