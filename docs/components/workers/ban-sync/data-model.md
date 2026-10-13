# worker-ban-sync - Data model

Schemas: `packages/db/src/schema/`.

## `external_ban_sources`

Read: all columns for enabled sources (tick) or by id (manual job). Written by `syncSource`:

| Outcome | Columns set |
|---|---|
| Success | `last_sync_at`, `last_sync_status = 'ok'`, `last_sync_error = NULL`, `imported_count = added + updated` of this sync (not the total), `consecutive_failures = 0` |
| Failure | `last_sync_at`, `last_sync_status = 'error'`, `last_sync_error`, `consecutive_failures + 1` |

A failure also sets `last_sync_at`, so a failed source waits for its poll interval in addition to the in-memory backoff. Constraints: `format` in (`squad_bans_cfg`, `battlemetrics_json`, `json_generic`, `csv`), `poll_interval_minutes >= 15`, `last_sync_status` NULL/`ok`/`error`.

## `external_bans`

Read: the source's rows. Written by `applyMergePlan`, one transaction per sync:

- Insert: `id` (UUID v7), identity fields, `nickname`, `reason`, `admin_name`, `issued_at`, `expires_at`, `raw` (`{}` when missing).
- Update changed rows: `nickname`, `reason`, `admin_name`, `expires_at`, `raw`, `revoked_at = NULL`. `issued_at` is part of the identity and never updated.
- Revoke: `revoked_at` on rows missing from the list. The worker never deletes (only `ON DELETE CASCADE` when the API deletes the source).

Identity: unique index `external_bans_dedup_key` on `(source_id, coalesce(steam_id64, ''), coalesce(eos_id, ''), coalesce(issued_at, 'epoch'))`; the in-memory merge key uses the same coalesce rules. A row needs a `steam_id64` or `eos_id` (`external_bans_identity_chk`).

## `events`, `alert_rules` / `alert_events`

One `events` row per `bansync.completed` / `bansync.failed` (`server_id = NULL`, `actor_kind = 'system'`, `actor_id = 'ban-sync'`, `version = 1`), idempotent on `(event_id, occurred_at)`; payloads in [api.md](./api.md). Enabled `custom` `alert_rules` are read on the third consecutive failure; `alert_events` receives `id` (UUID v7), `rule_id`, `severity`, `payload`.

## Redis keys

| Key | Retention | Description |
|---|---|---|
| `worker:heartbeat:ban-sync` | TTL 30 s | Liveness |
| `bansync:manual` (stream, consumed) | capped by the API, `MAXLEN ~ 1000` | Manual jobs; group `ban-sync` |
| `external-bans:version` | none | Counter incremented after a sync that changed a ban |
| `dedup:worker-ban-sync:v1:<event_id>` | 24 h | Producer-side dedup for `events:global` |
| `events:global` (stream) | `MAXLEN ~ 10000` | Domain events |
| `diag:queue` (stream) | managed by `@squad/diag` | Diagnostic events |

## In-memory state

- `backoff`: `Map<sourceId, { nextAttemptAt }>`, lost on restart (the tick then relies on `last_sync_at` and `poll_interval_minutes` only).
- `inFlight`: source ids being synced now, shared by the tick and the manual consumer so one source is never synced twice at once.

## Encryption format

`auth_header_encrypted` (`bytea`) is a UTF-8 JSON blob `{ v: 1, kv, iv, tag, ct }` (base64 `iv`, `tag`, `ct`), AES-256-GCM with a 16-byte tag. The worker only decrypts; the API is the only writer. `v` other than 1 fails the sync with `unsupported encryption version: <v>`.
