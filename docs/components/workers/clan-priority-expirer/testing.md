# worker-clan-priority-expirer - Testing

```bash
eval "$(bash scripts/new-test-db.sh clan-priority-expirer)"
pnpm --filter @squad/workers build     # contract.test.ts spawns dist/clan-priority-expirer/index.js
pnpm --filter @squad/workers exec vitest run --project 'clan-priority-expirer*'
pnpm --filter @squad/workers exec vitest run test/clan-priority-expirer/tick.test.ts   # no infrastructure
```

Files in `apps/workers/test/clan-priority-expirer/`: `tick.test.ts` (mocked deps), `tick.integration.test.ts` and `tick-atomicity.integration.test.ts` (Postgres), `contract.test.ts` (Redis + built worker, shared `workerContract`). See [testing.md](../../../development/testing.md) and [local-test-setup.md](../../../development/local-test-setup.md).

- The integration files use `DATABASE_URL` (skipped with a warning when unset, hard error when `CI` is set). `test/_shared/load-env.ts` fills it from the repo `.env`, which points at the shared `admin` database, so provision an isolated database first.
- Its project in `apps/workers/vitest.config.ts` sets `fileParallelism: false`: a tick enqueues a sync for every active server, which would race another file deleting its own server.
- `tick-atomicity.integration.test.ts` proves that an audit-insert failure (a `BEFORE INSERT` trigger on `audit_log`) leaves the clan unprocessed, and that an extension landing between select and update is not overwritten; it creates and drops the `test_fail_clan_expiry_audit` trigger function.
- The contract test uses Redis DB `TEST_REDIS_DB` (default `14`); this package does not use `redis-per-worker.ts`.

Coverage gaps: `findExpiredUnprocessedClans` (including silent marking of clans without a `has_priority` member) has no direct assertion; startup, interval and overlap-skip in `src/index.ts` are covered only by the contract test.
