# worker-clan-priority-expirer - Data model

Schema lives in `packages/db/src/schema/`.

## Postgres

- Read `clans` (deadline, processed flag, `deleted_at`), `clan_members.has_priority` (a clan is "non-empty" when at least one member has it) and `servers` (`deleted_at`, `runtime`, to pick sync targets).
- Written: `clans.priority_expiry_processed = true` (no other column; `updated_at` is not bumped); one `audit_log` row per expired clan (`row_hash` inserted empty, the append trigger computes the chain; fields in [api.md](./api.md)); one `admins_cfg_sync_outbox` row per active panel-hosted server.
- `clan_members.has_priority` is never written.

### Selection predicate

Expired = `deleted_at IS NULL AND priority_expires_at <= now AND priority_expiry_processed = false`, with `now` the tick time (`deps.now`, default `new Date()`). A `NULL` deadline never matches.

### Reset path

`PATCH /api/v1/clans/:id/expire` sets `priority_expiry_processed = false` when it clears the deadline or moves it into the future. The flag lives in Postgres, so it survives restarts.

## Redis keys written

| Key | Retention | Description |
|---|---|---|
| `worker:heartbeat:clan-priority-expirer` | TTL 30 s | Liveness |
| `diag:queue` (stream) | managed by `@squad/diag` | Diagnostic events |

`events:admins-cfg-sync:<serverId>` is written by `worker-config-sync` from the outbox, not by this worker.
