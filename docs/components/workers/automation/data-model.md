# worker-automation - Data model

## Postgres

Schema: `packages/db/src/schema/automation-rules.ts`.

- `automation_rules` (read): enabled rules; `condition`/`action` jsonb validated against `@squad/shared-types`; null `server_id` is a global rule.
- `automation_runs` (write, append-only): one row per matched evaluation; `dry_run` marks a test; `status` is `matched`/`no_match`/`executed`/`failed`/`skipped`.
- `audit_log` (write): one system-actor entry `automation_rule.fire` per real firing.
- `players` (read): resolves flags for `player_flag` conditions.

## Redis

| Key | Direction | Purpose |
|---|---|---|
| `events:global`, `events:server:<id>` | read | Event streams (`EventEnvelope`, `packages/shared-types/src/events.ts`); per-server streams found via `SCAN events:server:*` |
| `rcon:commands:<serverId>` | write | Operator commands for worker-rcon |
| `automation:tod:<ruleId>:<serverId>` | read/write | `time_of_day` cooldown per rule and server (`global` for a serverless `notify_admin` firing); released when the firing fails |
| `automation:pc:<ruleId>:<serverId>` | read/write/delete | `player_count` edge latch (TTL 600 s, refreshed while the condition holds); deleted by the first poll that no longer matches |
| `dedup:automation-dispatch:v1:<event_id>` | read/write | Idempotency; written only after the rule hook finished; an existing key means ack without re-dispatch |
| `worker:heartbeat:automation` | write | Liveness heartbeat |
