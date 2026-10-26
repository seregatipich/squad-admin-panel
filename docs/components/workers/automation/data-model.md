# worker-automation - Data model

## Postgres

Schema: `packages/db/src/schema/automation-rules.ts`.

- `automation_rules` (read): enabled rules; `condition`/`action` jsonb validated against `@squad/shared-types`; null `server_id` is a global rule.
- `automation_runs` (write, append-only): one row per matched evaluation; `dry_run` marks a test; `status` is `matched`/`no_match`/`executed`/`failed`/`skipped`. For an RCON action the worker waits for worker-rcon's result (up to 2.5 s per attempt, one re-send under `<request_id>#1` of a command dropped before the game): `executed` means the command was answered, may have run or was still in flight after the wait; `failed` (with `action_result.error = 'rcon command not delivered: <not_sent|rejected|enqueue_failed>'`) means it was dropped before the game, rejected by it or never queued. `action_result.retryable` says whether a later attempt can behave differently: `false` for a game rejection and an invalid request (they repeat identically), `true` for `enqueue_failed` and a command dropped as `stale`, `expired` or `not_connected`. The same rule applies to the `chat_keyword` rules evaluated in `worker-log-ingest`.
- `audit_log` (write): one system-actor entry `automation_rule.fire` per real firing.
- `players` (read): resolves flags for `player_flag` conditions.

## Redis

| Key | Direction | Purpose |
|---|---|---|
| `events:global`, `events:server:<id>` | read | Event streams (`EventEnvelope`, `packages/shared-types/src/events.ts`); per-server streams found via `SCAN events:server:*` |
| `rcon:commands:<serverId>` | write | Operator commands for worker-rcon |
| `automation:tod:<ruleId>:<serverId>` | read/write | `time_of_day` cooldown per rule and server (`global` for a serverless `notify_admin` firing); after a `failed` run the claim is kept when `action_result.retryable = false` and cut to 60 s otherwise (`RETRY_BACKOFF_SECONDS`); released when `runMatch` itself throws |
| `automation:pc:<ruleId>:<serverId>` | read/write/delete | `player_count` edge latch (TTL 600 s, refreshed while the condition holds); deleted by the first poll that no longer matches; after a `failed` run it is kept when `action_result.retryable = false` and replaced by a `retry` marker with a 60 s TTL otherwise, which matching polls do not extend |
| `dedup:automation-dispatch:v1:<event_id>` | read/write | Idempotency; written only after the rule hook finished; an existing key means ack without re-dispatch |
| `worker:heartbeat:automation` | write | Liveness heartbeat |
