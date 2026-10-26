# worker-automation - Data model

## Postgres

Schema: `packages/db/src/schema/automation-rules.ts`.

- `automation_rules` (read): enabled rules; `condition`/`action` jsonb validated against `@squad/shared-types`; null `server_id` is a global rule.
- `automation_runs` (write, append-only): one row per matched evaluation; `dry_run` marks a test; `status` is `matched`/`no_match`/`executed`/`failed`/`skipped`. For an RCON action the worker waits for worker-rcon's result (up to 2.5 s per attempt, one re-send under `<request_id>#1` of a command dropped before the game): `executed` means the command was answered, may have run or was still in flight after the wait; `failed` (with `action_result.error = 'rcon command not delivered: <not_sent|rejected|enqueue_failed>'`) means it was dropped before the game, rejected by it or never queued. `action_result.retryable` says whether a later attempt can behave differently: `false` for a game rejection and an invalid request (they repeat identically), `true` for `enqueue_failed` and a command dropped as `stale`, `expired` or `not_connected`. `chat_keyword` rules (evaluated in `worker-log-ingest`) record the same two statuses but do not set `retryable`: a failed delivery there is a plain error, and the rule's own 60 s per-player cooldown, not a claim, limits how often it repeats.
  - While worker-rcon has no connection to a server, the common outcome is not `failed`: the command queue stops with the connection, so the command stays pending, the 2.5 s wait times out and the run is recorded as `executed`. worker-rcon drops the command once it is older than 45 s (diag `rcon.command_not_sent`, reason `stale`) and nothing updates the run, so the history can say `executed` for a command that never reached the game. `failed` with `retryable = true` is the rarer outcome: a command read just as the socket drops (`not_connected`), one already older than 45 s when it is read (`stale`), or a Redis enqueue error. The single consumer waits up to 2.5 s per RCON firing before the next match of the same envelope is handled.
- `audit_log` (write): one system-actor entry `automation_rule.fire` per real firing.
- `players` (read): resolves flags for `player_flag` conditions.

## Redis

| Key | Direction | Purpose |
|---|---|---|
| `events:global`, `events:server:<id>` | read | Event streams (`EventEnvelope`, `packages/shared-types/src/events.ts`); per-server streams found via `SCAN events:server:*` |
| `rcon:commands:<serverId>` | write | Operator commands for worker-rcon |
| `automation:tod:<ruleId>:<serverId>` | read/write | `time_of_day` cooldown per rule and server (`global` for a serverless `notify_admin` firing); after a `failed` run the value becomes `rejected:<fingerprint>` (kept for the full cooldown) when `action_result.retryable = false` and `retry:<fingerprint>` with a 60 s TTL otherwise (`RETRY_BACKOFF_SECONDS`); a failure marker whose fingerprint differs from the rule's current one counts as unclaimed (see below); released when `runMatch` itself throws; left as it is when writing the marker fails (the run is already recorded) |
| `automation:pc:<ruleId>:<serverId>` | read/write/delete | `player_count` edge latch (TTL 600 s, refreshed while the condition holds); deleted by the first poll that no longer matches; after a `failed` run it becomes `rejected:<fingerprint>` (still refreshed while the condition holds) when `action_result.retryable = false` and `retry:<fingerprint>` with a 60 s TTL otherwise, which matching polls do not extend; claimed and refreshed by one Lua script, so the check and the refresh are atomic |
| `dedup:automation-dispatch:v1:<event_id>` | read/write | Idempotency; written only after the rule hook finished; an existing key means ack without re-dispatch |
| `worker:heartbeat:automation` | write | Liveness heartbeat |

**Editing a failed rule re-arms it.** The failure markers carry a fingerprint of the rule: its condition, its action and `automation_rules.updated_at`, which every PATCH, enable and disable bumps. After an operator edits a rule whose last firing failed, the next matching event or poll finds a marker with an old fingerprint, treats the claim as free and fires, so fixing a rejected rule does not wait for the claim to expire (the worker sees the edit after the `RULES_CACHE_TTL_MS` snapshot, up to 15 s). The API never touches these keys. A claim left by a successful firing (`1`) is not affected by an edit, and a deleted and recreated rule has a new id and so new keys.
