# worker-clan-priority-expirer

## Purpose

Detects clans whose reserved-slot priority window (`clans.priority_expires_at`) has passed and records that exactly once: marks the clan processed, writes one audit row per clan, and enqueues one Admins.cfg sync per active server so `worker-config-sync` rewrites the managed segment without the expired clan's members. Runs at startup and then every `CLAN_PRIORITY_EXPIRER_INTERVAL_MS` (default 60 s).

## Responsibilities

- Silently mark expired clans with no `has_priority` member as processed (no audit row, no sync).
- For expired, unprocessed clans with a `has_priority` member, in **one transaction**: set `priority_expiry_processed = true`, insert one `clan.priority.expire` `audit_log` row per clan, and insert one `admins_cfg_sync_outbox` row per active panel-hosted server.
- Publish `worker:heartbeat:clan-priority-expirer` and emit `clan_priority_expirer.*` diagnostics.

## What it does not do

- Does not modify `clan_members.has_priority`: extending the deadline brings priorities back without re-toggling. Expiry takes effect because the Admins.cfg builder skips members of clans whose `priority_expires_at` has passed (`packages/db/src/admins-cfg-sync.ts`).
- Does not write `Admins.cfg` or talk to the bridge or RCON; it only enqueues outbox rows that `worker-config-sync` relays to `events:admins-cfg-sync:<serverId>`.
- Skips soft-deleted clans and does not enqueue for external (`runtime = 'external'`) or soft-deleted servers. No HTTP API, no port.

## Code location

```
apps/workers/
  src/clan-priority-expirer/index.ts  - runWorker() wiring: env, tick interval, overlap guard
  src/clan-priority-expirer/tick.ts   - runClanPriorityExpiryTick(), find/expire queries, audit entry builder
  test/clan-priority-expirer/         - see testing.md
```

Depends on `@squad/worker-kit`, `@squad/db` (`enqueueAdminsCfgSyncForAllServers`), `@squad/diag`. Redis is used only for the heartbeat and diagnostics. API `PATCH /api/v1/clans/:id/expire` resets `priority_expiry_processed` when a deadline is cleared or moved into the future.

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
- [config-sync worker](../config-sync/README.md)
