# worker-config-sync — Flows

## Event-driven sync

Mutation (API / worker) -> PostgreSQL outbox row (same transaction) -> post-commit relay `XADD` to `events:admins-cfg-sync:<server_id>` -> `XREADGROUP` in the worker -> `syncServerAdminsCfg` -> bridge read/write, RCON reload for live servers, status + audit.

1. The API or a mutation worker records the domain change and one `admins_cfg_sync_outbox` row per active-server snapshot in the same transaction. Force-sync inserts one single-server row; server installation commits its final `running` transition and the row atomically.
2. A relay that never overlaps itself sees rows only after commit, does bounded `XADD` calls with a stable `_outbox_id`, then records `relayed_at`/`stream_id`. Failure leaves the row pending. The relay does not use `MAXLEN`; cleanup happens only after durable apply/`XACK`.
3. New consumer groups are created with `0`, so entries published before the group existed stay visible.
4. `syncServerAdminsCfg(ctx, serverId, opts)`:
   - publish `state: 'syncing'` to `admins-cfg:status:<server_id>`;
   - snapshot the DB and `buildManagedSegment` (deterministic body + sha256);
   - `bridge.fileRead`, then `findManagedSegment` extracts the existing slice;
   - equal hashes and `forceWrite=false`: skip the write (RCON confirmation for a live server is still mandatory); otherwise `bridge.fileAtomicWrite` with the spliced body;
   - status becomes `in_sync` (hash, counts, timestamp); an `admins_cfg.synced` / `admins_cfg.force_synced` audit row is queued.
5. `servers.status` is read twice after the file operation. A stably non-live server ends as `file_ready_for_restart`. For `running|starting`, `AdminReloadServerConfig` is sent with `request_id=admins-cfg-sync:<outbox_id>` and only an exact `ok=true` result is accepted. `stopped -> running` enables the RCON branch; `running -> stopped` ends as a ready file.
6. Success is saved to PostgreSQL first (`applied_at`, allowlisted `reload_outcome`), then a Lua script does `XACK` + exact `XDEL`. A replay of an applied entry skips file/RCON and only cleans up. An error stores a safe code and leaves the entry in the PEL without `XDEL`.

Steps 4-6 up to the outbox update run in one per-server lease transaction (`withAdminsCfgSyncLease`, advisory lock `admins-cfg-sync:<server_id>`). Queued audit rows are appended last, each in its own `SAVEPOINT`, and commit atomically with the outbox state. This keeps the panel-wide audit chain lock (held by the `audit_log` trigger until `COMMIT`, see [data-model.md](../../db/data-model.md#audit_log)) for milliseconds instead of the up-to-2x4 s reload wait. Consequences:

- Crash or error before `COMMIT`: the outbox update and the audit row roll back together. The file is already written, so the retry finds it in sync and appends no `admins_cfg.synced` row; that one write is unaudited.
- Retry after a committed failure (`rejected`, `timeout`, ...): the first attempt already committed its row with the failure code; the retry adds no duplicate. A retry that rewrites the file (DB changed meanwhile) audits that new write: one row per actual write.
- Failed audit insert (constraint violation, `lock_timeout`): rolled back to its savepoint, logged as `audit append failed (non-fatal)`; the delivery result still commits.

## Bans.cfg observation (every `BANS_CFG_OBSERVE_INTERVAL_MS`)

Read-only; issue #196. For each active (`container`, not deleted) server `observeBansCfg` reads `/var/lib/squad-panel/configs/<server_id>/ServerConfig/Bans.cfg` through `file_read`, reduces it to its distinct ban lines (`{ id, expiry_unix }`, grammar `parseBanLine`) and compares them with the previous read, which is the fold of the server's stored `bans_cfg.changed` events (`loadBansCfgObservation`), not state in Redis or memory:

- No event yet: stores a `baseline` event with every line (also for an empty file).
- Lines added or removed: stores one event with the `added` / `removed` lines and `lines_total`, stamped with the time of this read. When the read shows a line gone it is repeated after one second (`removalConfirmDelayMs`) and only the second read is recorded, so a half-written file is not stored as every ban removed and re-added; a second read that is missing or fails ends the tick with that outcome.
- Checkpoint: when no `bans_cfg.checkpoint` exists for the server or the newest is 24 h old (`BANS_CFG_CHECKPOINT_INTERVAL_MS`), the tick (changed, baseline or unchanged) also stores the whole observation as one `bans_cfg.checkpoint` event (`gone` shrunk by `compactGoneLines`: the latest vanish per line, nothing older than `BANS_CFG_GONE_HORIZON_DAYS` (90) unless a ledger ban of the server still in force, created before it, can read it; the ledger is read once per checkpoint) and deletes the server's older checkpoints. `loadBansCfgObservation` starts from the newest checkpoint and folds only the changes after it.
- Same lines: stores nothing, however the text changed.
- File missing (`not_found`): nothing is stored, so a file that is briefly absent does not read as every ban lifted. Bridge failure: nothing is stored, `Bans.cfg observation read failed` is logged at `warn`, the next tick retries.

The event is written to `events` only (actor `system` / `config-sync`, `version` 1), not published to Redis. The API reads these events to list a line that no ledger row explains as an `unmanaged` ban within one interval of its appearance and to set `gone_at` when it is removed ([Bans.cfg lines nobody explains](../../../operations/remote-lists.md#banscfg-lines-nobody-explains)); the worker needs nothing extra for that. The sweep takes no admins lock and no backoff; one failing server is logged (`Bans.cfg observation failed`) and the sweep goes on.

## Drift detection (every `ADMINS_CFG_DRIFT_INTERVAL_MS`)

For each active server the sweep runs `syncServerAdminsCfg(... { reason: 'drift_check', forceWrite: false })`:

- Segment matches the DB hash: no-op, status stays `in_sync`.
- Differs (manual edit): the worker does NOT overwrite. It publishes `state: 'drift'` with both hashes and logs `admins.cfg drift detected — awaiting force-sync`; the operator decides via the UI banner.
- Exception: the segment was emptied by the remote-list cleanup (newest `admins_cfg.synced` / `force_synced` audit row has `context.cleanup = 'remote_list'`), the server no longer pulls and the DB-generated segment is non-empty. The sweep writes the segment (audit `context.restored = 'remote_list_lapsed'`) and requests the reload, because the game would otherwise have neither the list nor local entries until a role event or a forced sync.
- Bridge error: status `unreachable`, per-server backoff 5 s -> 10 s -> ... capped at 5 min. The backoff also applies inside a batch: once an entry has failed, the server's remaining entries of that read or reclaim batch are left pending instead of being tried at once. `unreachable_since` is carried across retries (every attempt's `syncing` status forwards it) and cleared only by a completed check (`in_sync`/`drift`).

Panel-initiated mutations (role/player changes, `force_sync`) skip the passive branch once their outbox row is consumed.

`<AdminsCfgDriftBanner>` polls `/api/v1/admins-cfg/drift?server_id=...` every 30 s. For `drift` / `unreachable` it offers "Force sync", which POSTs `/api/v1/admins-cfg/sync?server_id=...`; that inserts a single-server `force_sync` outbox row and the worker overwrites unconditionally (`forceWrite=true`).

Drift of the 16 other config files is not handled here: the API computes it on demand from `config_versions` (`GET .../configs/drift`, accept/revert endpoints under `/servers/:id/configs`).

## Error / retry

| Failure | Outcome |
|---|---|
| `fileRead` `not_found` | Treated as empty file; segment prepended on write (first sync after install). |
| `fileRead` / `fileAtomicWrite` error | Status `unreachable`, no `XACK`, per-server backoff (5 s -> 5 min), `admins_cfg.sync_failed` audit with `phase`. Retried by reclaim or the drift sweep. |
| Audit append throws | Rolled back to its savepoint, logged at error level, delivery commits. |
| Server soft-deleted | Dropped from the active set on the next refresh (30 s). |
| `XREADGROUP` `NOGROUP` / "no such key" (stream+group destroyed on soft-delete, or Redis lost the group of an active server) | The multiplexed read rejects for the whole batch. The worker logs `xreadgroup NOGROUP — refreshing server list`, calls `refreshServerList()` (dropping vanished ids and their `backoffByServer` entries), re-creates the `config-sync` group of every active server (`BUSYGROUP` ignored), then pauses 1 s so it never becomes a hot loop. |
| Crash / SIGTERM | Timers stop; shutdown waits up to 20 s for the drift/reclaim sweeps and the relay before closing the bridge and Redis (logs `shutdown closed connections under sweeps still running` if they outlast it). Heartbeat expires within 30 s. In-flight entries stay in the PEL and are taken over by `XAUTOCLAIM` after `ADMINS_CFG_RECLAIM_MIN_IDLE_MS`. |

## Pending-message reclaim

Two layers: an `unreachable` message is deliberately not `XACK`ed (stays in the consumer's PEL), and the `XAUTOCLAIM` pass (see [api.md](./api.md)) replays anything idle past the threshold, whether owned by a dead consumer or the same one. So a persistently unreachable server keeps retrying every reclaim cycle, and a crashed consumer orphans nothing. An unapplied backlog is never trimmed and can grow while the server is unavailable; monitor a long PEL.

## Per-server lifecycle

- Install: the next 30 s `refreshServerList` tick adds the server and creates the group with `MKSTREAM`; the API enqueues an initial sync so the file exists before Squad first boots.
- Soft-delete: `softDeleteServer` synchronously runs `XGROUP DESTROY` on `config-sync`, `UNLINK`s `events:admins-cfg-sync:<id>`, `DEL`s `admins-cfg:status:<id>` and terminally completes every unapplied outbox row (`applied_at`, `reload_outcome=server_removed`, existing `relayed_at`/`stream_id` kept). The worker sees `NOGROUP` and refreshes at once. The relay ([`relayAdminsCfgSyncOutbox`](../../../../packages/db/src/admins-cfg-outbox.ts)) also joins `servers` and for a pending row of a soft-deleted server records the same `server_removed` result and stamps `relayed_at` without `XADD`, so a racing mutation cannot resurrect the stream.
- Restore: the server returns to the active list, the group is re-created, the next reconcile rewrites the segment.

## Heartbeat

`startHeartbeat` (`@squad/shared-config`) writes `worker:heartbeat:config-sync`, TTL 30 s; `/api/v1/health/workers` reads it.
