# worker-presence-daily - Testing

```bash
pnpm --filter @squad/workers build
pnpm --filter @squad/workers exec vitest run --project 'presence-daily*'
```

- `test/presence-daily/tick.test.ts` needs no Postgres or Redis (`@squad/db`, `ioredis`, `postgres`, `@squad/diag` are mocked).
- `test/presence-daily/contract.test.ts` spawns `dist/presence-daily/index.js` (build first); needs Redis (DB 14, `TEST_REDIS_DB`) and a `DATABASE_URL`.
- Gaps: the SQL of the recompute functions is not exercised here (it is tested in `packages/db`); the `COPLAY_FULL_REBUILD` branch and the 1 h interval are not asserted. `index.test.ts` asserts `overlap: 'skip'` and `firstRunFailure: 'log'`.

See [local-test-setup.md](../../../development/local-test-setup.md) and [testing.md](../../../development/testing.md).
