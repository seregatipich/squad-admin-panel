# worker-clan-guard - Testing

```bash
pnpm --filter @squad/worker-clan-guard build              # contract.test.ts spawns the built worker
pnpm --filter @squad/worker-clan-guard exec vitest run
pnpm --filter @squad/worker-clan-guard exec vitest run test/tick.test.ts   # unit file, no DB/Redis needed
```

Files in `apps/workers/clan-guard/test/`: `tick.test.ts` (mocked deps), `tick.integration.test.ts` and `bare-tag.integration.test.ts` (Postgres), `contract.test.ts` (Redis + built worker, shared `workerContract`: heartbeat TTL <= 30 s, exit 0 after two SIGTERMs). `vitest.config.ts` also includes `apps/workers/_test-shared/database-isolation.regression.test.ts`.

Isolation (see [testing.md](../../../development/testing.md), [local-test-setup.md](../../../development/local-test-setup.md)):

- `test/global-setup.ts` migrates one template database per run (`setupPackageTemplateDatabase(project, 'clan_guard')`) on the server named by `TEST_DATABASE_URL` or `DATABASE_URL`; each Vitest slot gets its own clone. No `new-test-db.sh` call is needed, but Postgres must be reachable.
- `_test-shared/redis-per-worker.ts` gives each slot its own Redis logical database (1-7); `VITEST_MAX_FORKS` (default 4) bounds slots.
- The integration tests create their own server, clan, players and sessions and assert only the rows they own (the tick processes every online player in the clone). Redis `xadd` is stubbed, so no RCON entries are produced.

Coverage gaps: the real `sendRconCommand` payload is not asserted, the kill-switch is covered at unit level only, and interval/startup behavior in `src/index.ts` only by the contract test.
