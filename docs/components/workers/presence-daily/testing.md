# worker-presence-daily - Testing

```bash
pnpm --filter @squad/worker-presence-daily build
pnpm --filter @squad/worker-presence-daily exec vitest run
```

- `test/tick.test.ts` needs no Postgres or Redis (`@squad/db`, `ioredis`, `postgres`, `@squad/diag` are mocked).
- `test/contract.test.ts` spawns `dist/index.js` (build first); needs Redis (DB 14, `TEST_REDIS_DB`) and a `DATABASE_URL`.
- Gaps: the SQL of the recompute/accrual functions is not exercised here (it is tested in `packages/db`); the `COPLAY_FULL_REBUILD` branch, the 1 h interval and `overlap: 'allow'` are not asserted.

See [local-test-setup.md](../../../development/local-test-setup.md) and [testing.md](../../../development/testing.md).
