# worker-rcon — Testing

```bash
pnpm --filter @squad/workers exec vitest run --project 'rcon*'
```

Tests live in `apps/workers/test/rcon/`. General test tiers and local setup: [testing.md](../../../development/testing.md), [local-test-setup.md](../../../development/local-test-setup.md).

- `*.integration.test.ts` files need real Postgres and Redis (persist, kit time, sessions, status publisher, roster format change, squad history, chat broadcast); the rest are unit tests.
- `supervisor*.test.ts` and `supervisor-diag.test.ts` drive the connect loop against an in-process `net.createServer()` fixture that speaks the Squad two-packet AUTH dance.
- `index-credentials.test.ts` loads the entry with the runner and the supervisor mocked: the reconcile pass decrypts the credential blobs the API wrote (a blob that cannot be decrypted is skipped and logged without the secret), refresh hints reach the supervisor, the heartbeat follows `isPolling`, cleanup stops the supervisor.
- `contract.test.ts` is the shared heartbeat/SIGTERM subprocess contract (Redis DB 14, spawns `dist/rcon/index.js`, so build first).
- Parser tests use hardcoded Squad v10 output samples; the new (`Party ID` / `Vehicle` / `Tickets`) and old layouts are both pinned.
- `rcon.disconnected` and `rcon.reconnect_attempt` diag emits are not asserted under fake timers because the backoff sleep makes timing brittle; `supervisor-backoff.test.ts` counts them with real timers (it pins `rcon.displaced`, that the episode ends while a connection is still up, and that a failed dial breaks the run of young connections), and `supervisor-session-resume.integration.test.ts` pins `rcon.sessions_resumed`, including its `origin` and `disconnectReason`, against real Postgres and an in-process fake game.
- The command queue is at-least-once around the real RCON side effect; only the crash window after the result write is covered (result-key guard).
