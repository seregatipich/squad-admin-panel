# worker-event-partition

## Purpose

Keeps time-partitioned Postgres tables supplied with partitions ahead of incoming writes and applies retention, as an hourly replacement for `pg_partman`'s `run_maintenance` (no pg_partman). Every rotation is idempotent (`CREATE TABLE IF NOT EXISTS` / `DROP TABLE IF EXISTS` / an existence check).

| Table | Partitions | Kept present | Retention |
|---|---|---|---|
| `events` | monthly, `events_YYYY_MM`, `events_default` | current month + 3 ahead (`MONTHS_AHEAD`) | 24 months (`EVENTS_RETENTION_MONTHS`) |
| `diagnostic_events` | daily, `diagnostic_events_YYYYMMDD`, no DEFAULT | `[-1, 0, +1, +2]` days from today | 1 day = 24 h (`DIAGNOSTIC_EVENTS_RETENTION_DAYS`; anything sorting before the cutoff day is dropped) |
| `rcon_command_journal` | daily, `rcon_command_journal_YYYYMMDD`, no DEFAULT | `[-1, 0, +1, +2]` days from today | 90 days (`RCON_COMMAND_JOURNAL_RETENTION_DAYS`); append-only table, so retention is a partition drop |
| `player_sessions` | monthly, `player_sessions_default` | current month + 3 ahead | opt-in, `PLAYER_SESSIONS_RETENTION_MONTHS` (default: none) |
| `chat_messages`, `combat_events` | monthly, each with `<name>_default` | current month + 3 ahead | opt-in, `CHAT_MESSAGES_RETENTION_MONTHS` / `COMBAT_EVENTS_RETENTION_MONTHS` (default: none) |

Dropped partitions are gone, not archived. DEFAULT partitions are never dropped; with an opt-in window set, expired rows parked in the table's DEFAULT partition are deleted in batches of 5 000 (`pruneMonthlyTable`, `src/monthly-retention.ts`). Every window is an environment variable read once at startup by `loadRetentionConfig` (`src/retention-config.ts`); the values and their defaults are in [configuration.md](./configuration.md) and [data-retention.md](../../../operations/data-retention.md).

It also prunes the unpartitioned journal tables (`pruneJournalTables`, `src/retention.ts`) in batches of 5 000 rows; windows are in [configuration.md](./configuration.md#journal-table-retention-windows).

## What it does not do

- No Redis stream I/O and no bridge. Redis is used only for the heartbeat.
- No retention for `player_sessions`, `chat_messages` or `combat_events` unless their opt-in window is set.

## Code location

```
apps/workers/src/event-partition/
  index.ts      - hourly loop, Postgres connection, heartbeat, partition rotation
  retention.ts  - journal-table retention (pruneJournalTables)
  retention-config.ts - RetentionConfig, DEFAULT_RETENTION, loadRetentionConfig (the env windows)
  monthly-retention.ts - dropExpiredMonthlyPartitions, pruneMonthlyTable (partition drop + DEFAULT-partition batches)
```

Depends on `@squad/worker-kit`, `postgres` (raw SQL, not Drizzle), `ioredis`.

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
