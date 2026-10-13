# worker-scheduler — Testing

## Running tests

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project scheduler
```

## Test files

All tests live under `apps/workers/test/scheduler/`.

### Scheduler tick tests

The unit tests cover ROT-4 scheduling without external services:

- `rotation-schedule-tick.test.ts` covers due-entry execution, command
  selection, depot skips, and audit behavior.
- `rotation-profile-tick.test.ts` covers weekday/default selection, the
  configurable apply hour, once-per-day behavior, and managed-segment
  preservation.

## Integration coverage

Database-backed suites of this worker (`DATABASE_URL`):

- `deps.integration.test.ts` covers `restartServer`'s occurrence claim (restart
  once per request id, claim released on failure) and a full
  `runScheduledTaskTick` where the cursor write fails after a restart and the
  next tick does not restart the server again.

`apps/api/test/integration/rotation-calendar.test.ts` exercises the API route,
database tables, permission gate, depot-update warning, and audit rows.
