# worker-scheduler - Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project scheduler
```

- The tick unit tests (`test/scheduler/rotation-schedule-tick.test.ts`, `rotation-profile-tick.test.ts`) use no external services.
- `deps.integration.test.ts` needs `DATABASE_URL`; it covers the `restartServer` occurrence claim and a full `runScheduledTaskTick` where the cursor write fails after a restart.
- `apps/api/test/integration/rotation-calendar.test.ts` covers the API route, tables, permission gate, depot warning and audit rows.

See [testing.md](../../../development/testing.md).
