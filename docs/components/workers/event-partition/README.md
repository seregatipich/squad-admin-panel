# worker-event-partition

## Purpose

Keeps time-partitioned Postgres tables supplied with partitions ahead of incoming writes and applies retention, as an hourly replacement for `pg_partman`'s `run_maintenance` (no pg_partman). Every rotation is idempotent (`CREATE TABLE IF NOT EXISTS` / `DROP TABLE IF EXISTS` / an existence check).

| Table | Partitions | Kept present | Retention |
|---|---|---|---|
| `events` | monthly, `events_YYYY_MM`, `events_default` | current month + 3 ahead (`MONTHS_AHEAD`) | 24 months |
| `diagnostic_events` | daily, `diagnostic_events_YYYYMMDD`, no DEFAULT | `[-1, 0, +1, +2]` days from today | 24 h (anything sorting before yesterday is dropped) |
| `player_sessions` | monthly, `player_sessions_default` | current month + 3 ahead | none |
| `chat_messages`, `bonus_transactions`, `combat_events` | monthly, each with `<name>_default` | current month + 3 ahead | none |

Dropped partitions are gone, not archived. `events_default` and the other DEFAULT partitions are never dropped.

It also prunes the unpartitioned journal tables (`pruneJournalTables`, `src/retention.ts`) in batches of 5 000 rows; windows are in [configuration.md](./configuration.md#journal-table-retention-windows).

## What it does not do

- No Redis stream I/O and no bridge. Redis is used only for the heartbeat.
- No retention for `player_sessions`, `chat_messages`, `bonus_transactions` or `combat_events`.

## Code location

```
apps/workers/src/event-partition/
  index.ts      - hourly loop, Postgres connection, heartbeat, partition rotation
  retention.ts  - journal-table retention (pruneJournalTables, JOURNAL_RETENTION)
```

Depends on `@squad/worker-kit`, `postgres` (raw SQL, not Drizzle), `ioredis`.

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
