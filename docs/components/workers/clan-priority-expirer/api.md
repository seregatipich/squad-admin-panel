# worker-clan-priority-expirer - API surface

No HTTP surface and no Redis stream consumption; the worker is driven by its timer and the `clans` table.

## Exported functions

All in [`src/tick.ts`](../../../../apps/workers/src/clan-priority-expirer/tick.ts): `runClanPriorityExpiryTick(deps)` (one pass, returns `{ expiredClans, enqueued }`, emits `run_ok`, or `run_failed` and rethrows), `createClanPriorityExpiryDeps(db)`, `findExpiredUnprocessedClans(db, now)` (marks empty expired clans processed, returns those with a `has_priority` member, oldest deadline first), `expireClans(db, candidates, now, event)` (the transaction in [flows.md](./flows.md); `expired` holds only clans the update actually changed), `buildClanPriorityExpiryAuditEntry(clan, now)`, `writeClanPriorityExpiryAuditEntry(db, entry)`. Importing `src/index.ts` from a test does not start the worker.

## Postgres outbox: `admins_cfg_sync_outbox`

One row per active panel-hosted server (`deleted_at IS NULL AND runtime = 'container'`) per expiry pass; `correlation_id` is not set. `payload`:

```json
{
  "reason": "clan.priority.expire",
  "actor_player_id": null,
  "enqueued_at": "<tick time, ISO 8601>",
  "request_id": "clan-priority-expirer:<tick time, ISO 8601>"
}
```

`worker-config-sync` relays pending rows onto `events:admins-cfg-sync:<serverId>` and applies them; this worker never writes that stream.

## Audit entry (`audit_log`)

`actor_kind = 'system'`, `actor_system_label = 'clan-priority-expirer'`, `action_type = 'clan.priority.expire'`, `target_type = 'clan'` / `target_id` = clan UUID, `status_code = 200`, `before_snapshot = { priority_expires_at, priority_expiry_processed: false }`, `after_snapshot = { priority_expiry_processed: true }`, `context = { clan_name, expired_at }`.

## Heartbeat and diagnostics

`worker:heartbeat:clan-priority-expirer`: every 5 s, TTL 30 s, status `running`. Diagnostic events on `diag:queue` (`component: 'worker-clan-priority-expirer'`):

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `clan_priority_expirer.started` | `info` | After startup wiring, before the first pass | `{ pid }` |
| `clan_priority_expirer.stopped` | `info` | SIGTERM/SIGINT handler | `{ sig }` |
| `clan_priority_expirer.run_ok` | `info` | End of a pass that expired at least one clan (idle pass emits nothing) | `{ expiredClans, enqueued }` |
| `clan_priority_expirer.run_failed` | `error` | Any error inside a pass, before rethrow | `{ err }` |

## Related HTTP route (API)

`PATCH /api/v1/clans/:id/expire` sets or clears `clans.priority_expires_at`; when the new deadline is `null` or in the future it also sets `priority_expiry_processed = false`. It audits `clan.expire.update` and enqueues its own Admins.cfg sync (`reason: clan.expire.update`).
