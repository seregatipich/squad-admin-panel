# worker-automation — Testing

## Running tests

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers build
pnpm --filter @squad/workers exec vitest run --project automation
```

(`build` is required before `contract.test.ts`, which spawns `dist/automation/index.js`.)

## Test files

All tests live under `apps/workers/test/automation/`.

### `dispatch-loop.test.ts`

Unit tests of `runDispatchLoop` against an in-memory fake Redis: hook-then-dedup-then-XACK ordering, a failing hook leaving the entry pending, dedup-only acks, malformed entries, discovery and the reclaim sweep.

### `dispatch-loop.integration.test.ts` (real Redis, real wiring)

Runs `runDispatchLoop` against a real Redis instance (`redis://127.0.0.1:6379/14`), `XADD`s an `EventEnvelope` onto a per-test stream, and asserts on what the `onEnvelope` hook actually received:

| Test | What it verifies |
|---|---|
| Delivers the exact envelope to the hook | End-to-end wiring: `XADD` → consumer loop → hook |
| Does not replay history at the first discovery | A fresh consumer group starts at `$` (#60) |
| Delivers the first events of a stream that appears while the loop runs | New server streams get a group at `0` (#60) |
| Keeps reading after a known stream is deleted and re-created | `NOGROUP` forgets the created groups |

### `contract.test.ts`

Subprocess contract tests (Redis DB 14, spawns `dist/automation/index.js`).

| Test | What it verifies |
|---|---|
| Publishes heartbeat within 30s of start | `worker:heartbeat:automation` key has TTL ≤ 30s |
| Exits 0 on SIGTERM within 5s | Graceful shutdown path (dispatch loop stop flag + `redis.quit()`) |
