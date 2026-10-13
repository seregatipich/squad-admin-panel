# Testing

General tiers: [../../../development/testing.md](../../../development/testing.md); database helper: [local-test-setup.md](../../../development/local-test-setup.md).

```bash
eval "$(bash scripts/new-test-db.sh media-publisher)"
pnpm --filter @squad/workers build     # two suites start dist/media-publisher/index.js
pnpm --filter @squad/workers exec vitest run --project media-publisher
```

- Its project in `apps/workers/vitest.config.ts` uses the plain worker setup (40 s test timeout, setup file filling `DATABASE_URL` and the Redis URL from `.env`). There is no per-worker DB clone; the integration suite writes to the database named by `DATABASE_URL`.
- `tick.test.ts` (injected publishers), `telegram.test.ts` and `youtube.test.ts` (real publisher code against an injected `fetch`, including secret-leak assertions) need no services.
- `deps.integration.test.ts` needs Postgres (claim, lease/reclaim, concurrent claims, transitions, release swap). It uses `describeIfDb`: skipped with a warning locally without `DATABASE_URL`, a failure when `CI` is set.
- `env-validation.test.ts` and `contract.test.ts` need the built `dist` (the latter also Redis: heartbeat TTL <= 30 s, repeated SIGTERM exits 0).

Not covered: a real upload to YouTube or Telegram (needs third-party credentials; verified by hand against a test channel).
