# Testing

```bash
pnpm --filter @squad/steam-api test
pnpm --filter @squad/worker-steam-refresh typecheck
pnpm --filter @squad/worker-steam-refresh build
pnpm --filter @squad/worker-steam-refresh test
```

- `tick.test.ts` uses injected dependencies: no Postgres or Redis.
- `deps.integration.test.ts` needs `DATABASE_URL` (selection order, limit, `saveSnapshot`, `markAttempted`).
- `contract.test.ts` spawns `dist/index.js` (build first) and needs Redis (`TEST_REDIS_URL` or `REDIS_URL`, database `TEST_REDIS_DB`, default 14). It runs with an empty `STEAM_API_KEY`, so it never queries Postgres or Steam.
- `@squad/steam-api` tests use an injected `fetch` and an in-memory Redis double.

See [local-test-setup.md](../../../development/local-test-setup.md).
