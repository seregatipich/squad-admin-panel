# worker-clan-priority-expirer - Flows

## Startup

`runWorker` (`@squad/worker-kit`): read `DATABASE_URL`/`REDIS_URL` (missing is fatal, exit 1), open Postgres and Redis, start the heartbeat and diag emitter, build the tick via `setup()`, install SIGINT/SIGTERM handlers, emit `clan_priority_expirer.started`, run one tick immediately (a failure of this first tick is fatal, exit 1; `restart: unless-stopped` retries), then arm a `setInterval` of `CLAN_PRIORITY_EXPIRER_INTERVAL_MS`. A SIGTERM received before the interval is armed runs shutdown after the first tick.

## Expiry tick

Each tick logs `clan-priority-expirer tick` at `info` with `{ expiredClans, enqueued }`.

1. **Mark empty clans:** one `UPDATE clans SET priority_expiry_processed = true` for expired, unprocessed, non-deleted clans with no `clan_members` row with `has_priority`. Nothing is audited or synced: nothing to remove from Admins.cfg.
2. **Find candidates:** `SELECT id, name, priority_expires_at` for expired clans that do have a `has_priority` member, ordered by deadline ascending. None: return `{ expiredClans: 0, enqueued: 0 }` with no diag event.
3. Build the sync event: `reason: 'clan.priority.expire'`, `actor_player_id: null`, `enqueued_at`, `request_id: clan-priority-expirer:<now ISO>`.
4. **Expire in one transaction** (`expireClans`):
   1. `UPDATE clans SET priority_expiry_processed = true WHERE id IN (candidates) AND priority_expiry_processed = false AND priority_expires_at <= now AND deleted_at IS NULL RETURNING id`. The conditions are re-checked so a clan extended through `PATCH /expire` after step 2 is left untouched.
   2. No row updated: stop with `{ expired: [], enqueued: 0 }`.
   3. Insert one `clan.priority.expire` audit row per updated clan.
   4. `enqueueAdminsCfgSyncForAllServers`: one outbox row per active panel-hosted server; one event per pass regardless of how many clans expired.
5. Emit `clan_priority_expirer.run_ok` with counts of only the clans the update changed.

The flag, audit rows and outbox rows commit together: a failure part-way (e.g. the audit insert) rolls everything back and the clans stay unprocessed for the next tick.

## Failure handling

- Any error in a tick emits `clan_priority_expirer.run_failed` and is rethrown; after the first tick the kit logs `clan-priority-expirer tick failed` at `error` and keeps the interval.
- If the interval fires while a tick is running, the call is skipped and `previous clan-priority-expirer tick still running; skipping` is logged at `warn`.

## Graceful shutdown

Clear the interval, emit `clan_priority_expirer.stopped`, stop the heartbeat, `sql.end({ timeout: 5 })`, `redis.quit()`, exit 0 (1 if cleanup threw). A tick still running is not awaited; only the `sql.end` timeout covers in-flight queries.
