# worker-log-ingest

## Purpose

Tails `docker logs -f squad-{uuid}` for every running, non-deleted Squad container (`status` `running`/`starting`, `deleted_at IS NULL`) via the host bridge, regex-parses `SquadGame.log` lines, and publishes structured `EventEnvelope` entries to per-server Redis Streams.

For an external server (`servers.runtime='external'`) with an enabled `server_log_sources` row it instead opens an SSH session to the game host with the stored key and runs `tail -n 200 -F -- '<log_path>'`, feeding the same parser — this is the panel's equivalent of a bot attached to the server's `screen` console. The session reconnects with exponential backoff (1 s → 60 s), pins the host key on first use (a later change is refused and reported), and publishes `log-source:status:<id>` to Redis (`state`, `lines`, `last_line_at`, `error`, TTL 600 s) for the settings page. Requires `APP_ENCRYPTION_KEY` in the worker environment; without it external sources are skipped with a warning. Chat is **not** in `SquadGame.log` — it only arrives over RCON, so the chat handlers are also fed from worker-rcon's chat feed.

## Responsibilities

- Reconcile the set of active log tails against live DB rows every 15 s. Only `runtime='container'` rows qualify — an external server (`runtime='external'`) has no `squad-<id>` container on this host and is never tailed.
- A tail whose stream ends on its own is redialed by the next reconcile, but one that died within 60 s of starting (a container that is stopped or missing while the panel still lists the server as running) is redialed with a per-server exponential backoff: 30 s, 60 s, ... capped at 2 min (the cap bounds how long a server that really starts waits for its tail). A tail that stayed up 60 s resets the backoff. Without it each reconcile tick opened a bridge socket and a `container_logs_follow` call per such server.
- Open a `container_logs_follow` stream per running server, each on its own `BridgeClient` connection; stopping a tail closes that connection, which is how the bridge stops the follow and kills its `docker logs -f`.
- Parse each stdout line with `LogIngestor` (category dispatch + regex matching).
- Publish events to `events:server:{serverId}` with client-side best-effort dedup.
- Evaluate the enabled `alert_rules` (`server_crashed`, `unusual_activity`, `admin_login_new_ip`, `custom`) against every parsed event and record each firing in `alert_events` (AUTO-3, [#19](https://github.com/seregatipich/squad-admin-panel/issues/19)) — see [api.md](api.md#alert-rules-alert_events).
- Evaluate `custom` alert rules on the events worker-rcon publishes (`rcon.disconnected`, ...) from a stream reader, and react to in-game chat received over RCON (`!stats`, `!rules`, `!report`, `chat_keyword` automations) from worker-rcon's `rcon:chat:{serverId}` feed — see [api.md](api.md#chat-reactions-from-rcon-rconchatserverid).
- Publish `worker:heartbeat:log-ingest` every 5 s while the tail reconcile pass and both stream consumers keep completing iterations (see [api.md](api.md#heartbeat-key-workerheartbeatlog-ingest)).
- Ask the host bridge to sweep expired rotated `SquadGame*.log` files once on startup and then hourly.

## What it does not do

- Does not mount or scan the saved tree directly; raw-log retention is delegated to a dedicated bridge RPC.
- Does not write to Postgres.
- Does not send RCON commands.
- Does not process stderr lines from the container.

## Code location

```
apps/workers/
  src/log-ingest/
    index.ts                  — entry point, reconcile loop, shutdown
    manager.ts                — TailManager (aborters map + tails.changed diag)
    tail.ts                   — tailContainerLogs (bridge → line buffer)
    retention.ts              — hourly bridge-backed raw log retention sweep
    publish.ts                — Redis XADD with dedup key
    parser/
      patterns.ts             — log line prefix parser + regex patterns
                                + Squad fatal detection (LogExit / Fatal / Assertion)
      ingest.ts               — LogIngestor class (per-server state machine)
  test/log-ingest/
    patterns.test.ts
    ingest.test.ts
    manager.test.ts
    retention.test.ts
    contract.test.ts
```

## Dependencies

- `@squad/bridge-client` — `containerLogsFollow` and `squadLogRetentionSweep` RPCs
- `@squad/db` — `servers`, `serverSettings` tables (status + beaconPort)
- `@squad/diag` — `createDiag` factory; emits to `diag:queue`
- `@squad/shared-config` — `startHeartbeat`, `redisSinkStream`
- `@squad/shared-types` — `EventEnvelope`, `STREAM_NAME`, `DEDUP_KEY`
- `ioredis` — Redis client

## Bridge socket requirement

The worker bind-mounts `/run/panel-host-bridge/bridge.sock` and must run with primary GID `panel` (`user: "0:${PANEL_GID:-987}"` in `compose.yml`).

## Components that depend on it

- API — reads `events:server:{id}` stream for the live event feed.
- `worker-rcon` — events from both workers land in the same per-server stream; consumers must handle interleaving.

## Related docs

- [api.md](./api.md)
- [data-model.md](./data-model.md)
- [flows.md](./flows.md)
- [configuration.md](./configuration.md)
- [testing.md](./testing.md)
- [troubleshooting.md](./troubleshooting.md)
