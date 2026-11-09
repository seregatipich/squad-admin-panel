# worker-automation - Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers build   # contract.test.ts spawns dist/automation/index.js
pnpm --filter @squad/workers exec vitest run --project 'automation*'
```

Tests live in `apps/workers/test/automation/`. Shared setup and tiers: [testing.md](../../../development/testing.md).

- `index.test.ts` loads the entry with the runner mocked: the dispatch loop gets the runner's stop flag and progress mark, envelopes reach the rule engine, the enabled-rules snapshot is reused for 15 s.
- `dispatch-loop.integration.test.ts` uses real Redis (DB 14): the exact envelope reaches the hook, and an `event_id` carried twice reaches it once. The loop mechanics (history not replayed at first discovery, groups at `0` for later streams, `NOGROUP` recovery, reclaim, dead letters, dedup ordering) are tested where they live, in `packages/worker-kit/test/stream-consumer*.test.ts`.
- `engine.test.ts`, `actions.test.ts`, `runtime.test.ts` cover rule evaluation, action execution and the cooldown/latch runtime.
- `contract.test.ts` spawns `dist/automation/index.js`: heartbeat TTL <= 30 s, exit 0 on SIGTERM within 5 s.
