# worker-automation - Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers build   # contract.test.ts spawns dist/automation/index.js
pnpm --filter @squad/workers exec vitest run --project automation
```

Tests live in `apps/workers/test/automation/`. Shared setup and tiers: [testing.md](../../../development/testing.md).

- `dispatch-loop.test.ts` runs the loop against an in-memory fake Redis: hook, dedup, `XACK` ordering; failing hook leaves the entry pending; malformed entries; discovery; reclaim.
- `dispatch-loop.integration.test.ts` uses real Redis (DB 14): a fresh group does not replay history at first discovery, a stream that appears while running gets a group at `0`, and the loop keeps reading after a stream is deleted and re-created (`NOGROUP`).
- `engine.test.ts`, `actions.test.ts`, `runtime.test.ts` cover rule evaluation, action execution and the cooldown/latch runtime.
- `contract.test.ts` spawns `dist/automation/index.js`: heartbeat TTL <= 30 s, exit 0 on SIGTERM within 5 s.
