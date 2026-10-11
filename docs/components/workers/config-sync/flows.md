# worker-config-sync — Flows

## Main flow — event-driven sync

```
┌────────────────┐ INSERT in tx ┌──────────────────┐ post-commit XADD ┌─────────────────────┐
│ API / worker   │──────────────▶│ PostgreSQL       │─────────────────▶│ events:admins-cfg-  │
│ mutation       │               │ outbox           │ stable id        │ sync:<server_id>    │
└────────────────┘               └──────────────────┘                  └──────────┬──────────┘
                                                                                │ XREADGROUP
                                                                                ▼
                                                                      ┌──────────────────┐
                                                                      │ worker-config-   │
                                                                      │ sync             │
                                                                      └────────┬─────────┘
                                                                               │
                                                ┌──────────────────────────────┘
                                                ▼
        ┌──────────┐  fileRead    ┌──────────────┐  buildManagedSegment   ┌────────┐
        │ bridge   │◀─────────────│ syncer.ts    │───────────────────────▶│ sha256 │
        │ Go daemon│   path=…/    │              │       cmp DB hash      │ compare│
        │          │   Admins.cfg │              │       vs file hash     └───┬────┘
        └────┬─────┘              └──────┬───────┘                            │
             │                           │ noop if equal                      │
             │  fileAtomicWrite          │                                    │
             ▼                           ▼                                    ▼
        ┌──────────┐               ┌──────────────────┐               ┌──────────────┐
        │ host fs  │               │ admins-cfg:      │               │ audit_log    │
        │ Admins.  │               │ status:<srv_id>  │               │ admins_cfg.  │
        │ cfg      │               │ (Redis)          │               │ synced row   │
        └──────────┘               └──────────────────┘               └──────────────┘
```

For each new outbox message, the worker confirms not only the file but also
its application, taking the server's fresh state into account. The old direct
best-effort RCON mode is kept only for messages without `_outbox_id`.

Step-by-step:

1. The API or a mutation worker records the domain change and one `admins_cfg_sync_outbox` row per active-server snapshot in the same PostgreSQL transaction. Force-sync inserts one single-server row; server installation commits its final `running` transition and row atomically.
2. A single-flight relay sees rows only after commit, performs bounded `XADD` calls with stable `_outbox_id`, then records `relayed_at`/`stream_id`. Failure leaves the row pending. The relay does not use `MAXLEN`; cleanup is allowed only after durable apply/`XACK`.
3. The worker creates new consumer groups with `0`, so an entry published before the group was created stays visible. `XREADGROUP` returns `_outbox_id` together with the original payload.
4. `syncServerAdminsCfg(ctx, serverId, opts)` compares the fresh DB snapshot with the file. For a new outbox it does not run the old best-effort RCON:
   - Publish `state: 'syncing'` to `admins-cfg:status:<server_id>`.
   - Snapshot DB: `roles` (with `role_squad_permissions`) + `players WHERE role_id IS NOT NULL` mapped to role names.
   - `buildManagedSegment(snapshot)` produces the deterministic byte body + sha256.
   - `bridge.fileRead({ path })` reads the current file; `findManagedSegment` extracts the existing managed slice.
   - If the hashes match and `forceWrite=false`, the file write is skipped, but RCON confirmation for a live server is still mandatory.
   - Otherwise `bridge.fileAtomicWrite({ path, content })` with the spliced body.
   - Update status to `in_sync` with the fresh hash, group/admin counts, and a timestamp.
   - Queue an `admins_cfg.synced` (or `admins_cfg.force_synced`) audit row; it is written in step 6.
5. After the file operation, the worker reads `servers.status` twice. A server that is stably not live gets `file_ready_for_restart`. For `running|starting`, `AdminReloadServerConfig` is sent with `request_id=admins-cfg-sync:<outbox_id>` and only an exact, valid `ok=true` result is accepted. A `stopped -> running` transition enables the RCON branch, and `running -> stopped` ends as a ready file.
6. A successful outcome is first saved to PostgreSQL (`applied_at` and an allowlisted `reload_outcome`). Then a Lua script atomically performs `XACK` and an exact `XDEL`. A replay that is already applied skips the file/RCON and performs only cleanup. An error saves a safe code and leaves the entry in the PEL without `XDEL`.

All of steps 4–6 up to the outbox update run in one per-server lease transaction (`withAdminsCfgSyncLease`, an advisory lock on `admins-cfg-sync:<server_id>`). The queued audit rows are appended as its last statements, after the RCON confirmation and the outbox update, each in its own `SAVEPOINT`, and commit atomically with the outbox state. This keeps the panel-wide audit chain lock (taken by the `audit_log` trigger and held until `COMMIT`, see [data-model.md](../../db/data-model.md#audit_log)) for milliseconds instead of the up-to-2×4 s reload wait. Consequences:

- **Crash or error before `COMMIT`** (including during the reload wait): the outbox update and the audit row roll back together. The file is already written, so the retry finds it in sync, writes nothing and appends no `admins_cfg.synced` row: that one write is unaudited. This gap predates the lease reordering.
- **Retry after a committed failure** (`rejected`, `timeout`, ...): the first attempt committed its `admins_cfg.synced` row with the failure code; the retry finds the file in sync and adds no second row. A retry that does rewrite the file (the DB changed in between) audits that new write — one row per actual write, never a duplicate.
- **Failed audit insert** (constraint violation, `lock_timeout`): rolled back to its savepoint and logged as `audit append failed (non-fatal)`; the delivery result still commits.

## Drift detection flow (every 5 min)

A separate `setInterval` ticks every `ADMINS_CFG_DRIFT_INTERVAL_MS` (default 5 min). For each active server it runs `syncServerAdminsCfg(... { reason: 'drift_check', forceWrite: false })`. The passive `drift_check` reason changes behaviour vs. the event-driven path:

- If the file's managed segment matches the DB hash → no-op, status stays `in_sync`.
- **If they differ (someone edited the segment by hand) → the worker DOES NOT auto-overwrite. It publishes `state: 'drift'` with both hashes and a warn log `admins.cfg drift detected — awaiting force-sync`. The operator decides via the UI banner.** This matches spec §2.7.6: panel surfaces the divergence and asks the operator to "Force sync" or accept the change manually (P0 acceptance is "copy values into the UI").
- If the bridge errors → status flips to `unreachable` and the server enters per-server backoff (5s → 10s → ... capped at 5 min). `unreachable_since` keeps the start of the outage across retries — the `syncing` status every attempt publishes first carries it forward (#871) — and is cleared only by a completed check (`in_sync`/`drift`).

Active mutations (role.create/update/delete, player.role.assign/unassign, role.member.add/remove, force_sync) skip this passive branch after their committed outbox row is consumed — those are panel-initiated changes, not drift.

The UI's `<AdminsCfgDriftBanner>` polls `/api/v1/admins-cfg/drift?server_id=...` every 30 s. When state ∈ {`drift`, `unreachable`}, the banner offers a "Force sync" button that POSTs to `/api/v1/admins-cfg/sync?server_id=...`. That endpoint inserts a durable single-server `force_sync` outbox row; after relay the worker picks it up and overwrites unconditionally (`opts.forceWrite=true`).

## Config drift detection flow (generic)

CFG-2 (#64) adds a second, independent sweep (`src/config-drift.ts`, `setInterval` every `CONFIG_DRIFT_INTERVAL_MS`, default 5 min) covering the **16 non-managed config files** — the 19-file allowlist minus `Admins.cfg` (managed segment above), `LayerRotation.cfg` (ROT-2 managed segment) and `License.cfg` (panel-managed, #45). For each active server it:

1. Reads each file's `config_versions` tip sha256 from Postgres (one `DISTINCT ON (filename)` query per server).
2. Reads the file via `bridge.fileRead` and hashes the on-disk bytes.
3. Publishes per-file state to `config-drift:status:<server_id>` (TTL 24h): `in_sync` | `drift` (shas differ — e.g. hand-edited over SSH) | `missing` (file absent) | `unreachable` (bridge read failed) | `unknown` (file never versioned).

Like the Admins.cfg sweep, it **detects, never auto-corrects** — the worker only publishes status. Resolution is operator-driven on the config editor page (`/servers/:id/configs`): the drift banner offers «Принять» (Accept; `POST .../configs/:name/drift/accept` — records the disk bytes as a new version), «Откатить» (Revert; `POST .../configs/:name/drift/revert` — repairs the disk byte-for-byte back to the DB tip, no duplicate history row) and a unified diff (`GET .../configs/:name/drift/diff`). The API's `GET .../configs/drift` reads live via the bridge, so the UI works even before the first sweep.

## Error / retry flow

| Failure mode | Outcome | Recovery |
|---|---|---|
| `bridge.fileRead` returns `not_found` | Treated as empty file; managed segment is prepended on next write. | First-sync-after-install path. |
| `bridge.fileRead` returns generic error | Status = `unreachable`, message **NOT** acked, per-server backoff (5s → 5min). `admins_cfg.sync_failed` audit row appended with `phase=file_read`. | Bridge comes back, next periodic reclaim (or drift sweep) retries. |
| `bridge.fileAtomicWrite` fails | Same as above — status `unreachable`, no `XACK`, audit `phase=file_atomic_write`. | Auto-retry via reclaim. |
| Audit append throws | The insert runs in its own `SAVEPOINT` at the end of the lease transaction, so only it is rolled back; it is logged at error level (`audit append failed (non-fatal)`) and the delivery result still commits. | Operator investigates the logged error; sync proceeds. |
| Server deleted (`servers.deleted_at` set) | Worker drops it from the active set on next refresh (every 30 s); no further reads. | n/a |
| `XREADGROUP` returns `NOGROUP` / "no such key" (a per-server stream+group was destroyed by the API on soft-delete, SYNC-5, or Redis lost the group of a still-active server) | The multiplexed read rejects for the WHOLE batch, so the worker cannot tell which stream vanished. It logs `xreadgroup NOGROUP — refreshing server list`, calls `refreshServerList()` (dropping a vanished id and pruning its `backoffByServer` entry), re-creates the `config-sync` group of every server still active (idempotent, `BUSYGROUP` ignored), then pauses 1 s before the next read so a group that cannot be re-created never turns into a hot loop (#873). | Self-heals on the next read, about 1 s later. |
| Worker crash / SIGTERM | On SIGTERM the timers stop, sweeps stop between servers, and shutdown waits up to 20 s for the drift, config-drift and reclaim sweeps and the outbox relay in progress before it closes the bridge and Redis (logging `shutdown closed connections under sweeps still running` if they outlast it). Heartbeat key expires within 30 s. In-flight messages stay in the crashed consumer's PEL. The next worker process — even with a fresh `consumer-${pid}-${rand}` name — picks them up via the periodic `XAUTOCLAIM` pass once they exceed `RECLAIM_MIN_IDLE_MS` (default 60 s). | systemd restart. |

## Pending-message reclaim (XAUTOCLAIM)

Spec §2.7.7 mandates that "on temporary server unavailability … the worker retries with exponential backoff". Two layers cooperate:

1. **In-flight retry inside the consumer**: when a message returns `state: 'unreachable'`, the worker logs the failure, records audit, and explicitly DOES NOT call `XACK`. The message stays in the current consumer's PEL.
2. **Cross-consumer reclaim**: every `ADMINS_CFG_RECLAIM_INTERVAL_MS` (default 30 s), and once at boot, the worker runs `XAUTOCLAIM <stream> config-sync <self> MIN-IDLE-TIME=60000 0-0 COUNT 50` against every active server's stream. Any pending message older than 60 s — whether owned by a defunct consumer (process restart) or by the same consumer (still-unreachable) — is reclaimed by the calling consumer and replayed.

Together they guarantee:
- A persistently-unreachable server's messages keep retrying every reclaim cycle until the bridge recovers.
- A consumer that crashed mid-handle does not orphan messages; the next process picks them up at boot.
- An unapplied backlog is not trimmed and may grow while the server is unavailable. After a durable success the consumer atomically does `XACK` + an exact `XDEL`; a failed/unacked entry is never deleted. Operator monitoring of a long PEL remains necessary.

## Per-server lifecycle

- **Server install** — when a new server's row appears in DB, the next 30-s `refreshServerList` tick adds it to the active set and creates the consumer group with `MKSTREAM`. The API enqueues an initial sync event so the file is populated before Squad first boots.
- **Server soft-delete** — the API's `softDeleteServer` now tears the per-server sync queue down synchronously (SYNC-5, #38): it `XGROUP DESTROY`s the `config-sync` group, `UNLINK`s the `events:admins-cfg-sync:<id>` stream, `DEL`s the `admins-cfg:status:<id>` key, and terminally completes every unapplied outbox row with `applied_at` and `reload_outcome=server_removed`, preserving any existing `relayed_at`/`stream_id`. The worker reacts two ways: (1) the destroyed stream makes the next multiplexed `XREADGROUP` reject `NOGROUP`, which triggers an immediate `refreshServerList()` (see the retry table) so the id is dropped without waiting for the 30-s tick; (2) even without that, the id falls out of `activeServerIds` on the next refresh. The **outbox relay** ([`relayAdminsCfgSyncOutbox`](../../../../packages/db/src/admins-cfg-outbox.ts)) additionally joins `servers` and, for a pending row whose server is already soft-deleted, records the same terminal `server_removed` result and stamps `relayed_at` **without** an `XADD` — so a mutation that raced the delete cannot resurrect the torn-down stream.
- **Server restore** — re-appears on the active list, the consumer group is (re-)created with `MKSTREAM`, the next reconcile rewrites the managed segment from current DB.

## Background flow — heartbeat

`startHeartbeat` from `@squad/shared-config` writes `worker:heartbeat:config-sync` to Redis with TTL 30 s; the panel `/api/v1/health/workers` endpoint reads this to surface liveness.
