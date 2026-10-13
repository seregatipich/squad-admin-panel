# worker-discord — Testing

```bash
REDIS_URL=redis://127.0.0.1:6379/14 pnpm --filter @squad/workers exec vitest run --project discord
```

Tests live in `apps/workers/test/discord/`; tiers and local setup: [testing.md](../../../development/testing.md), [local-test-setup.md](../../../development/local-test-setup.md). The package joins `pnpm test:cov` and CI.

- `contract.test.ts` is the subprocess contract (Redis DB 14, spawns `dist/discord/index.js`, so build first): heartbeat within 30 s, exit 0 on SIGTERM.
- `index-wiring.test.ts` boots `index.ts` with the loops mocked: notify and role sync each get their own Redis connection, a loop that rejects or returns before shutdown exits with code 1, and the heartbeat gate (also in `consume.test.ts`, `role-sync-consume.test.ts`) stops the beat when either loop is silent and keeps beating in degraded idle mode.
- `role-sync.test.ts` uses a fake drizzle client that honours `where(eq(col, value))`; ignoring the filter would hand the code another player's row and hide "wrong player" bugs.
- `consume*.test.ts`, `sender.test.ts`, `discord-rest.test.ts`, `status-channel*.test.ts` inject `fetchImpl` and fake Redis/DB; `*.integration.test.ts` use real Redis streams.
- Not covered: live Discord REST calls (needs a real bot token and guild); the real `fetch` wiring in `index.ts` is only exercised by `index-wiring.test.ts` and `contract.test.ts`.
