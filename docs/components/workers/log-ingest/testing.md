# worker-log-ingest — Testing

General tiers and DB setup: [../../../development/testing.md](../../../development/testing.md).

```bash
pnpm --filter @squad/workers exec vitest run --project log-ingest
pnpm --filter @squad/workers exec vitest run test/log-ingest/<file>.test.ts
```

Tests live in `apps/workers/test/log-ingest/`; fixtures are hardcoded Squad v10.3.1 log lines, no external files.

- Pure unit (no services): parsers (`patterns`, `ingest`, `chat-parser`, `combat-parser`, `vehicle-parser`, `vote-parser`, `match-parser`, `report-parser`), `manager`, `retention`, `alerts-engine`, `combat-batcher`, `work-tracker`, `publish`.
- Real Postgres + Redis: `alerts-store`, `alerts-stream`, `rcon-chat`, `combat-batch.integration`, `player-identity-db`, `vip-expiry-warn`, `match-store`; set up the DB per [local-test-setup.md](../../../development/local-test-setup.md).
- `contract.test.ts` spawns `dist/log-ingest/index.js` against Redis DB 14: heartbeat key (TTL <= 30 s) within 30 s, exit 0 on SIGTERM within 5 s. Build first.
- Idempotency and replay guards worth knowing before changing handlers: `connect-enforcement` (moderation runs for a new `player.connected`, not a replay; a failed `events` insert counts as new), `alerts-retry` (failed alert write stays retryable, retry stores only missing alerts, a failing live-bus publish never re-inserts), `player-identity*` (a connect not newer than `last_seen_at` only back-fills identifiers), `publish` (dedup key set after `XADD`), `index-wiring.integration.test.ts` (the heartbeat stops when neither the reconcile pass nor a consumer progresses; the loop mechanics, group start positions and reclaim are tested in `packages/worker-kit/test/stream-consumer*.test.ts`).
