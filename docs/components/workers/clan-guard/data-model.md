# worker-clan-guard - Data model

Schema lives in `packages/db/src/schema/`.

## Postgres reads

- `clan_guard_settings` (`id = 1`): kill-switch and grace period, read every tick.
- `clans`: protected = `is_tag_protected = true AND deleted_at IS NULL`; `tags` is a text array.
- `clan_members`: a member is never an impostor of their own clan.
- `player_sessions`: online = `disconnected_at IS NULL AND mode = 'online'`.
- `players`: the matched name is `canonical_name` as stored (not normalized); `eos_id` is the RCON target.
- `roles.panel_access`: left-joined through `players.role_id`; no role counts as `false`.
- `moderation_actions`: detects an existing warn or kick in the current session.

## Postgres writes

- `moderation_actions`: insert on the first warn and on the first kick of a session (`context.phase` `warn` / `kick`); fields in [api.md](./api.md).
- `audit_log`: insert alongside each ledger row; `row_hash` is an empty buffer and the append trigger computes the chain.

Ledger and audit rows are separate inserts, not one transaction, and not in the same unit as the RCON enqueue.

### Session scoping

A warn or kick counts for the current session when its `moderation_actions` row has the same `player_id` and `server_id`, `action_type = 'clan_tag_protection'`, `context->>'phase'` equal to the phase, `reverted_at IS NULL` and `created_at >= player_sessions.connected_at`. A rejoin gets a new `connected_at`, so the cycle restarts with a fresh warn.

## Redis keys written

| Key | Retention | Description |
|---|---|---|
| `rcon:commands:<serverId>` (stream) | `MAXLEN ~ 500` | `AdminWarn` / `AdminKick` requests, field `request` |
| `worker:heartbeat:clan-guard` | TTL 30 s | Liveness |
| `diag:queue` (stream) | managed by `@squad/diag` | Diagnostic events |

The worker never reads Redis streams.
