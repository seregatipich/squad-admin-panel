# worker-scheduler — Testing

## Running tests

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/worker-scheduler test
```

## Test files

All tests live under `apps/workers/scheduler/test/`.

### Scheduler tick tests

The unit tests cover SEED-3 and ROT-4 scheduling without external services:

- `seed-schedule-tick.test.ts` covers recurring/one-off seed execution,
  seeding liveness, depot windows, and command selection.
- `rotation-schedule-tick.test.ts` covers due-entry execution, command
  selection, depot skips, and audit behavior.
- `rotation-profile-tick.test.ts` covers weekday/default selection, the
  configurable apply hour, once-per-day behavior, and managed-segment
  preservation.

## Integration coverage

Database-backed suites in this package (`DATABASE_URL`):

- `notify-scheduled-seeders.integration.test.ts` covers the scheduled seed
  call's per-entry-and-occurrence claim: every occurrence of an hourly entry
  notifies, repeated ticks inside one window notify once, and the API's manual
  per-server cooldown is neither consumed nor consulted.
- `deps.integration.test.ts` covers `restartServer`'s occurrence claim (restart
  once per request id, claim released on failure) and a full
  `runScheduledTaskTick` where the cursor write fails after a restart and the
  next tick does not restart the server again.

`apps/api/test/integration/rotation-calendar.test.ts` exercises the API route,
database tables, permission gate, seed-overlap warning, and audit rows.
