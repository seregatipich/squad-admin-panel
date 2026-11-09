# worker-diag-flush — Testing

```bash
pnpm --filter @squad/workers exec vitest run --project 'diag-flush*'
```

Tests live in `apps/workers/test/diag-flush/`; tiers and local setup: [testing.md](../../../development/testing.md), [local-test-setup.md](../../../development/local-test-setup.md).

- Unit files need no infrastructure: `sql.unsafe` and `redis.xack`/`xdel` are `vi.fn()` fakes, and `main()` is gated behind `process.env.VITEST !== 'true'` so importing does not start it.
- `flush-batch.integration.test.ts` needs a migrated database in `DATABASE_URL` (`scripts/new-test-db.sh`) and is skipped without one. It pins the real Postgres behaviour: a row with no partition (`ts` in 2001) is rejected alone while the good rows are stored and all entries acked.
- `poison-entries.test.ts` covers `parseEntry` rejections, row isolation on SQLSTATE 22/23, a transient failure leaving the batch pending, and the `reclaimPendingEntries` cursor walk.
- `journald.test.ts` injects a fake child through `spawnFn`; `journalctl` itself is never spawned in tests.
- The main loop, group creation and SIGTERM path are not covered by an integration test here.
