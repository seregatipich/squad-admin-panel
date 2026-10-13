# Testing

The Vitest config provisions a migrated template database once per run and gives every worker slot its own clone and Redis database, so the suite needs Postgres and Redis. Build first (the contract test starts `dist/index.js`):

```bash
eval "$(bash scripts/new-test-db.sh role-expirer)"
pnpm --filter @squad/worker-role-expirer build
pnpm --filter @squad/worker-role-expirer exec vitest run
```

- `tick.test.ts`, `reminders.test.ts` and `renewal.test.ts` use injected dependencies and need no services.
- `*.integration.test.ts` need Postgres (Redis is mocked there). Suites declared with `describeIfDb` skip with a warning when `DATABASE_URL` is unset locally and fail the run when `CI` is set.
- `contract.test.ts` needs built `dist` and Redis (heartbeat TTL at most 30 s; repeated SIGTERM exits 0).
- API-side coverage: `pnpm --filter @squad/api exec vitest run test/integration/vip-expiry-reminders.test.ts test/integration/player-role-assign.test.ts`.

See [local-test-setup.md](../../../development/local-test-setup.md) and [testing.md](../../../development/testing.md).
