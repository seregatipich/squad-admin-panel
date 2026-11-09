# worker-config-sync — Testing

General tiers and DB setup: [../../../development/testing.md](../../../development/testing.md).

```bash
pnpm --filter @squad/workers exec vitest run test/config-sync/segment.test.ts   # pure unit

# contract + integration tests need Redis, Postgres and a dist/ build
pnpm --filter @squad/workers build
REDIS_URL=redis://127.0.0.1:6379/14 DATABASE_URL=postgres://admin:$PASS@127.0.0.1:5432/admin \
  pnpm --filter @squad/workers exec vitest run --project 'config-sync*'
```

Tests live in `apps/workers/test/config-sync/`.

- `contract.test.ts` spawns `dist/config-sync/index.js` against real Redis (DB 14) and Postgres: heartbeat key within 30 s (TTL <= 30 s), exit 0 on SIGTERM within 5 s.
- `delivery.integration.test.ts` uses real PostgreSQL + Redis: durable DB then atomic `XACK`/exact `XDEL` order, failed/unacked entries are never deleted, crash/reclaim before and after `applied_at` does not repeat the file/RCON effect, a rejected reload and its retry leave exactly one `admins_cfg.synced` row, and the audit chain lock is not held during the reload wait.
- `bans-cfg-observer.integration.test.ts` uses real PostgreSQL and a read-only bridge stand-in: baseline of a full and of an empty file, no event while the lines are unchanged, the gone time of a removed line (and its clearing when the line returns), continuing from stored events after a restart, an edited expiry, a missing file and a bridge failure recording nothing.
- `index.test.ts` loads the entry with the runner mocked and drives the plan: the order of the startup passes (the `Bans.cfg` observation sweep runs after the relay, the drift sweep is kept for later), that the observation visits every live server and survives one failing server, passive drift logs "awaiting force-sync" without writing; `NOGROUP` triggers an immediate server-list refresh and group re-creation without a hot loop; the relay logs what it published; sweeps stop once the loop was told to stop; cleanup closes the bridge and both extra Redis connections. That the relay never overlaps itself and that shutdown waits for sweeps in flight is the runner's contract (`packages/worker-kit`).
- Segment edge cases guarded by `segment.test.ts`: zero-permission roles emit no `Group=`/`Admin=`, `role_id = NULL` players are absent, an empty file yields a segment ending in `\r\n`, identical inputs give an identical hash.
- API side: `apps/api/test/integration/admins-cfg-outbox.test.ts` (outbox visibility, stable `_outbox_id`, no trim, deleted-server drain) and `apps/api/test/server-delete.test.ts` (soft-delete Redis cleanup, `server_removed`).
- Live e2e (run-deferred, needs a real panel, config-sync, worker-rcon and Squad): `apps/api/test/e2e/admins-cfg-reload-live.e2e.test.ts` force-syncs a live server and requires `reload_outcome=confirmed` with `applied_at`.

Not covered end-to-end: a real `Admins.cfg` write through the bridge with managed-segment content assertions, and an `XAUTOCLAIM` run over a PEL entry owned by a stale consumer name.
