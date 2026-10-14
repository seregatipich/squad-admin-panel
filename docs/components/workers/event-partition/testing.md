# worker-event-partition - Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project event-partition
# DB-backed files (partition*.test.ts, default-backed-partition.test.ts) need an isolated migrated database:
eval "$(bash scripts/new-test-db.sh <slug>)"
pnpm --filter @squad/workers exec vitest run test/event-partition/partition.test.ts
```

Tests live in `apps/workers/test/event-partition/`. Shared setup: [testing.md](../../../development/testing.md), [local-test-setup.md](../../../development/local-test-setup.md).

- Unit (no DB): `utc-bounds.test.ts` (pinned clock 23:30 UTC at month end; every rotator sends explicit `...T00:00:00Z` bounds), `diag-partition.test.ts`, `diag-lifecycle.test.ts`, `index.test.ts`, `retention.test.ts` (recording/mocked `sql`).
- Integration (real migrated DB, skipped via `describe.skip` when `DATABASE_URL` is unset): `partition.test.ts` (events create/retention), `partition-horizon.test.ts` (DEFAULT partitions and the 3-month horizon, including a held `events_default` lock failing within 20 s and recovering once released), `default-backed-partition.test.ts` (chat/bonus/combat rotation, row move out of DEFAULT, nothing dropped), `player-session-partition.test.ts`, `journal-retention.test.ts`.
- `contract.test.ts` spawns `dist/event-partition/index.js` on Redis DB 14: heartbeat TTL <= 30 s, exit 0 on SIGTERM within 5 s.
- Importing `src/index.ts` does not start the worker: `runWorker` only starts it when the file is the entry script.

Coverage gaps: month/year rollover naming is covered by construction (`Date.UTC`), not by a boundary test; recovery from a real dropped Postgres connection is covered only with mocked `sql`.
