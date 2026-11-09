# worker-scheduler - Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project 'scheduler*'
```

- The tick unit tests (`test/scheduler/scheduled-task-tick.test.ts`, `season-finalize-tick.test.ts`, `stale-list-fetch-tick.test.ts`) use no external services.
- `deps.integration.test.ts` needs `DATABASE_URL`; it covers the loaders (soft-deleted servers, the removed `broadcast` type), the `restartServer` occurrence claim and a full `runScheduledTaskTick` where the cursor write fails after a restart.
- `deps-persistence.integration.test.ts` needs `DATABASE_URL` and `REDIS_URL`; it runs the tick through the production deps: a seeded `broadcast` row never runs and never enqueues `AdminBroadcast` (#253), a restart writes cursor, run, audit and server status once, transient and permanent failures, the depot window.
- `stale-list-fetch.integration.test.ts` needs `DATABASE_URL`; it runs the tick through the production deps against Postgres (the latest match start against the last fetch, list-held bans, a stopped external server, rule matching, one alert per stale episode).
- `apps/api/test/integration/scheduled-tasks.test.ts` covers the API route, permission gates and audit rows.

See [testing.md](../../../development/testing.md).
