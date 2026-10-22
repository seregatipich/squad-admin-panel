# worker-ban-sync - Testing

General tiers: [../../../development/testing.md](../../../development/testing.md); DB helper: [local-test-setup.md](../../../development/local-test-setup.md).

```bash
eval "$(bash scripts/new-test-db.sh ban-sync)"
pnpm --filter @squad/workers build        # contract + shutdown tests spawn dist/ban-sync/index.js
pnpm --filter @squad/workers exec vitest run --project ban-sync
pnpm --filter @squad/workers exec vitest run test/ban-sync/merge.test.ts   # one file
```

- Tests live in `apps/workers/test/ban-sync/`. `index.test.ts` loads the entry with the runner mocked and asserts the plan (tick overlap policy, manual-queue connection and heartbeat gate, `stop` closing the connection). Pure unit tests (adapters, `squad-bans-cfg`, `merge`, `tick`, `sync-source`, `manual-queue`, `fetch-source`) use in-memory fakes and need no services; `fetch-source.test.ts` runs against loopback HTTP servers with an injected `isAddressAllowed`, plus policy cases that must be refused (loopback, `http://redis:6379/`, `169.254.169.254`, `[::1]`, `file://`, private DNS results, redirects into internal addresses).
- There is no per-slot database clone: every file uses `DATABASE_URL` directly (`test/_shared/load-env.ts` fills it from `.env`, hence `new-test-db.sh`). Its project in `apps/workers/vitest.config.ts` runs forked workers (`VITEST_MAX_FORKS`, default 4) and loads `test/_shared/redis-per-worker.ts`, giving each slot its own Redis logical database (1-7) because the contract and shutdown tests start the worker, which shares one heartbeat key and one `bansync:manual` stream.
- Postgres-backed: `events.test.ts`, `events-publish.test.ts` (a failing XADD plus failing key release loses nothing; the retry publishes) and the three `*.integration.test.ts` files (`merge`, `merge-apply`, `merge-batching`: unchanged re-sync is a no-op, a mid-transaction failure leaves no partial state, overlapping syncs do not fail, 7 000 rows exceed one statement's bind limit). The integration files use `describeIfDb`: skipped with a warning without `DATABASE_URL`, a failure when `CI` is set.
- `sync-persistence.integration.test.ts` also pins the expiry rules against Postgres: a `Bans.cfg` line expiring past the year 9999 is stored as permanent, and a JSON record whose `expires_at` turns into a millisecond epoch keeps its stored temporary ban (not revoked, `expires_at` unchanged) while the sync stays `ok`, also when `issued_at` turns into milliseconds too (the rejected record is matched to the stored ban by `steam_id64` and `eos_id`, not by `issued_at`).
- `publisher-roundtrip.integration.test.ts` (real Postgres and Redis, #198): the panel's own `squad_cfg` feed consumed end to end. Ban rows of a Steam-only, an EOS-only and a both-ids player go through `buildBanlistEntries` and `formatSquadBansCfg` (apps/api), `syncSource` as a `squad_bans_cfg` source, and `handleExternalBanConnect` (log-ingest) for `player.connected`: one line and one `external_bans` row per player, `kicked: 1` and one `external_ban_kick` ledger row for the both-ids player, and an upper-case EOS id still matches.
- Spawned worker: `contract.test.ts` (heartbeat TTL <= 30 s, exit 0 after two SIGTERMs, `APP_ENCRYPTION_KEY` = 32 bytes of `0x07`) and `shutdown.regression.test.ts` (SIGTERM interrupts the blocking manual read; exit 0 in under 2 s instead of the 5 s block).
- Tests create uniquely named sources and clean them up; spawned-worker tests delete the heartbeat key and `bansync:manual`.

Gaps: `index.ts` wiring (timer, overlap skip, manual loop startup) is covered only by the contract/shutdown tests; `raiseBanSyncFailureAlert` and the DB listing in `createTickDeps` are asserted through stubs; real decryption is only exercised through a stubbed `decryptAuthHeader`.
