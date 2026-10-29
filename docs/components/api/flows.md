# `api` — flows

Diagnostic event kinds emitted along these flows are catalogued in [api.md](api.md#diagnostic-event-kinds).

## Install WebSocket

```
client → POST /api/v1/servers (name, ports)         → 201 {id, status:'pending'}
client → POST /api/v1/servers/:id/install, WS …/install/ws
   ├─ depot volume check (bridge.container_inspect squad-depot)
   ├─ if missing/empty: bridge.depot_update (≈25 min, streamed)
   ├─ seedConfigs(): read 19 .cfg from the depot, write into
   │    /var/lib/squad-panel/configs/{uuid}/ServerConfig/, patch Rcon.cfg (password)
   │    and Server.cfg (display name), under the per-file config lock: keep unrecorded
   │    on-disk bytes as a `system` version (a re-install of a `failed` server), append the
   │    baseline config_versions row × 19, then write the file (Rcon.cfg with mode 0640, the
   │    rest with the bridge default)
   ├─ ufw_rule add × 3 (game/query/beacon udp) + RCON tcp `from` PANEL_RCON_SOURCE_CIDR or the detected api subnet (skipped when neither exists), then a TCP reachability probe of the RCON port reported in the install log
   ├─ bridge.container_run with a structured spec
   └─ servers.status → 'running', WS resolves {ok:true}
```

The pipeline runs detached from the request; the WS uses `app.makeBridgeClient()` (a per-socket bridge connection) so a long `depot_update` does not starve callers of the shared `app.bridge`. The `running` flip happens at the end of the pipeline; the reconciler later keeps it in sync with Docker.

## Server soft-delete + backup

Orchestrator [`lib/server-delete.ts`](../../../apps/api/src/lib/server-delete.ts) (`softDeleteServer`); route `DELETE /api/v1/servers/:id` in [`routes/servers/registry.ts`](../../../apps/api/src/routes/servers/registry.ts). 404 if `deleted_at` is already set. The run holds a transaction-scoped advisory lock (`server-delete:<id>`): a concurrent delete, or one that finds `deleted_at` set after the route check, fails with `ServerDeleteConflictError` (409 `delete_in_progress`) before touching anything.

1. **Backup (throws on total failure).** `bridge.fileRead` every `ALLOWED_CONFIG_FILES` entry under `${PANEL_CONFIGS_ROOT}/${id}/ServerConfig/`. A file the bridge reports `not_found` is skipped; any other failure aborts the whole delete. Zero files found (never installed, or a retry of a run that died after its backup) skips the insert and keeps the newest earlier `deletion-backup-marker` row as `backup_marker_id`, so the archive still points at the only copy. Otherwise one transaction inserts a `config_versions` row per file (`message = 'deletion-backup-marker <iso>'`, author = actor or `system`); `backup_marker_id` is the first row id.
2. **Container (best-effort).** `container_stop` (30 s, `not_found` ignored) then `container_rm` (`not_found` counts as success).
3. **Disk (best-effort).** `directory_delete` on `${PANEL_CONFIGS_ROOT}/${id}` and `${PANEL_SAVED_ROOT}/${id}` (exact root, no children).
4. **Firewall (best-effort, per port).** `ufw_rule remove` for game/query/beacon (udp) and rcon (tcp) from `server_settings`; the rcon rule is removed under `PANEL_RCON_SOURCE_CIDR` (the detected api subnet when blank) and once unrestricted, so rules older installs opened to everyone go too. `ufw_rules_removed` counts ports, not calls.
5. **Soft-delete UPDATE.** `deleted_at = now()`, `status = 'stopped'` (a deleted row never keeps a live status), `deleted_by_steam_id64`, `deletion_backup_marker_id`, `WHERE id = ? AND deleted_at IS NULL`.
6. **Admins.cfg sync-queue cleanup** (best-effort; needs `ctx.redis`, runs after 5 so the outbox relay's `deleted_at IS NULL` guard is live): mark pending `admins_cfg_sync_outbox` rows relayed, `XGROUP DESTROY events:admins-cfg-sync:<id> config-sync` (ignoring NOGROUP), `UNLINK` the stream (fallback `DEL`), `DEL admins-cfg:status:<id>`. Without `ctx.redis` the phase is skipped.

Route layer: the audit plugin writes `server.delete` with the `DeleteResult` as context, then `liveBus.publish({type:'server.deleted', …})` (in-process subscribers at once, Redis `PUBLISH live-bus` for other API instances).

Failures: phase 1 throws (500, nothing removed). Phases 2-4 and 6 push into `result.errors[]` and the delete completes; phase 5 always runs, so the row is soft-deleted even if the container or files survive (the operator reads `audit_log.context.errors` and cleans up by hand, see [troubleshooting](troubleshooting.md)).

## Server restore (archive → new server)

Three steps driven by the UI wizard ([`routes/server-archive.ts`](../../../apps/api/src/routes/server-archive.ts), [`lib/server-restore.ts`](../../../apps/api/src/lib/server-restore.ts)); route contracts are in [api.md](api.md#server-archive-soft-deleted-servers).

1. `POST /servers/archive/:archiveId/restore`: 404 if the archive row is not soft-deleted; 409 `slug_in_use` if an active row owns the slug; INSERT a new `servers` row (`uuidv7`, `status='pending'`, `runtime='container'`, `tags` and `timezone` copied) plus settings and credentials; `server.restored` live event.
2. `POST /servers/:newId/install`: the normal pipeline (19 default cfgs, baseline `config_versions`).
3. `POST /servers/:newId/restore-configs`: take the archive's `deletion-backup-marker%` rows (first per filename in ascending order), skip `Rcon.cfg` and `License.cfg`, `fileAtomicWrite` the rest, append a `config_versions` row per file (`appendConfigVersion`: linked to the file's tip, none when the tip already holds the bytes). Each file is written under the per-file config lock, only while the target server is live (else `not_found` in `errors`), after `snapshotUnrecordedDisk` has kept any unrecorded on-disk bytes (a `Bans.cfg` the game appended to) as a `system` version (#200). If that on-disk read fails for any reason other than "file not found", the file is not written and is reported in `errors` (`config_disk_unreadable`). Then `POST …/start`.

`Rcon.cfg` is skipped on purpose: copying the old password would defeat the rotation done at install.

## Config edit (`PUT /api/v1/servers/:id/configs/:name`)

Single source of truth: [`lib/server-configs/write.ts`](../../../apps/api/src/lib/server-configs/write.ts) (`writeVersion`). Each edit pairs a host-filesystem write with a `config_versions` row, never one without the other.

**`License.cfg` is panel-managed.** `PUT` and `POST …/restore/:vid` return `400 {error:'panel_managed_file'}`, and `GET` re-renders a masked copy (`LicenseKey=********`) from `server_credentials`. The file is written only by the server-settings license flow ([`lib/license-cfg.ts`](../../../apps/api/src/lib/license-cfg.ts) `syncLicenseCfg`, from `PATCH /api/v1/servers/:id`): it bypasses `writeVersion` but takes the same per-file config lock (credentials read, disk write and history insert are one critical section), writes the plaintext id+key with `fileAtomicWrite`, inserts a **masked** `config_versions` row and never fires a reload; the license applies on next container start (`server.license.restart_required` on `GET /servers/:id`).

```
PUT …/configs/:name  body={content, message?, base_sha256?}
  name ∈ ALLOWED_CONFIG_FILES (19, @squad/shared-config), name != 'License.cfg'
  content ≤ 1 048 576 characters (schema counts characters; the route bodyLimit of
    4.5 MiB = 4 bytes/char + 512 KiB envelope sits above it, so a Cyrillic file at the
    cap gets the schema's 400, not Fastify's 413)

writeVersion():
  0 lost-update guard (only with base_sha256; a Bans.cfg PUT without it is guarded
    against "file absent", so it is refused with 409 stale_base whenever the file exists),
    inside the per-file advisory lock (Admins.cfg: the server-wide fence):
    sha256(disk) != base → 409 stale_base {current_sha256}, nothing written. The guard's
    read treats only "not found" as an absent file; any other read failure →
    ConfigDiskUnreadableError → 503, nothing written. POST …/drift/accept uses the same guard.
  0b snapshotUnrecordedDisk: read the file on disk. "not found" → nothing to keep. Any other
    read failure (timeout, socket, I/O) → ConfigDiskUnreadableError → 503, nothing written
    (unban: bans_cfg_unavailable). Bytes no version holds are appended as a `system` version.
  1 read previous tip (latest config_versions row for server+filename)
  2 sha-match short-circuit: same sha → {ok:true, unchanged:true}; no disk write,
    no DB row, no RCON
  3 bridge.fileAtomicWrite: unique hidden temp file (.<name>.*.tmp) → fsync → rename(2)
  4 INSERT config_versions (parent_version_id = prev, author, author_ip, message)
  5 best-effort live reload (below)
  → {ok, unchanged:false, version_id, sha256, previous_sha256, created_at, behavior, reload}

audit: config.write with before/after sha256 (content never recorded; Rcon.cfg holds the password)
```

**Atomicity.** The cfg directory is bind-mounted RW into the container (`-v ${PANEL_CONFIGS_ROOT}/${id}/ServerConfig:/squad/SquadGame/ServerConfig:rw`, [`runner/docker.go`](../../../apps/bridge/internal/runner/docker.go)), so host and container share the inode: the container sees the new file the instant `rename(2)` returns (no copy, no restart), and never a half-written one.

**Step 5, reload.** Only `hot_reload` files send RCON `AdminReloadServerConfig`; the others return `reload:{applied:false, reason:'not_hot_reload'}`. For hot-reload files: status not `running`/`starting` → `not_running`; use worker-rcon when `rcon:status:{id}.state == 'connected'` (success → `{applied:true, via:'worker-rcon'}`; accepted but failed/timed out → `rcon_failed`); no decryptable credentials → `no_credentials`; otherwise direct `rconSendOnce` (`via:'rcon'`, or `rcon_failed`; a socket that closes before the reply is read in full rejects instead of resolving, so it is `rcon_failed`).

**Behavior classes** (`configFileClass` in `@squad/shared-config`):

| Class | Files | After step 3 |
|---|---|---|
| `hot_reload` | `Admins.cfg`, `RemoteAdminListHosts.cfg` | RCON `AdminReloadServerConfig`, so Squad re-reads live. |
| `rotation` | `LayerRotation.cfg`, `LevelRotation.cfg`, `Excluded{Layers,Levels,Factions}.cfg`, `LayerVoting{,LowPlayers,Night}.cfg`, `VoteConfig.cfg`, `Bans.cfg`, `RemoteBanListHosts.cfg`, `ServerMessages.cfg` | Applies from the next match; no RCON; no restart offered; UI shows a "next match" hint. The game reads the two ban files and `ServerMessages.cfg` only at server start and at each match start ([remote-lists.md](../../operations/remote-lists.md), #264). |
| `requires_restart` | `CustomOptions.cfg`, `License.cfg`, `MOTD.cfg`, `Rcon.cfg`, `Server.cfg` | Squad cached the old values at boot; no RCON; the editor offers "Рестарт сервера" (needs `server:restart`). |

**Failure modes.**

- Step 3 fails (path forbidden, disk full, bridge down): bridge error returned (typically 500); no DB row, no audit row.
- Step 4 fails after step 3 (DB unreachable): disk has the new content but no `config_versions` row; there is **no rollback**. The next save first records the unrecorded disk bytes as a `system` snapshot version, then builds a normal lineage on top of it, so nothing is lost and the state self-heals.
- Step 5 fails or is skipped: reported in `reload`; the audit row is still written. The UI suggests a manual restart for `requires_restart` files.

## Status reconciler

[`plugins/status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts) ticks once on `onReady` and then every `RECONCILE_INTERVAL_MS` (4 s). It logs the number of transient rows it inherited (`reconciler: ready — running initial recovery tick`). Tunables are in [configuration](configuration.md#plugin-tunables).

```
tick():
  rows = SELECT id, status FROM servers WHERE status IN TRANSIENT_STATES AND deleted_at IS NULL
         (one container_inspect_batch for all due rows; settled stopped/ready only every 30 s)
  race against TICK_BUDGET_MS (12 s); on overrun: warn, flag last_tick_budget_exceeded,
    the next tick waits for the unfinished work
  per row: inspect ok → clear failure counter; inspect error → count, never touch the DB
    mapState(state, running) unknown → warn 'unknown docker state', DB untouched (shows as stuck)
    mapped != row.status → UPDATE servers (status, container_id, updated_at),
                           liveBus.publish({type:'server.status', source:'reconciler'})
  failStaleInstalls()
```

`mapState(dockerState, running)` is the single docker→DB mapping:

| Inspect | DB status |
|---|---|
| `running=true` (any state string) or `state='running'` | `running` |
| `created` / `restarting` | `starting` |
| `paused` / `removing` | `stopping` |
| `exited` / `dead` / `not_found` | `stopped` |
| anything else | unknown: DB untouched |

- **Watched statuses** (`TRANSIENT_STATES`): `starting`, `stopping`, `running`, `stopped`, `ready`. Steady states are watched so an externally restarted or crashed container is reflected. `installing` (owned by install-progress) and `failed` (operator-cleared) are excluded from the mapping; the watchdog handles `installing`.
- **Stuck candidates** (`STUCK_CANDIDATE_STATES`): `starting`, `stopping`, `installing` older than `STUCK_AFTER_MS` (90 s) appear in `GET /api/v1/health/reconciler` `stuck_servers[]`; `running`/`stopped` never do.
- **Stale-install watchdog:** an `installing` row with `updated_at` older than `STALE_INSTALL_AFTER_MS` (30 min, above the ~25 min first `depot_update`) is flipped to `failed`, with a live event and `stale_installs_failed++`. It guards against the api dying between `installing` and `running`.
- **Eager writes on user actions:** `stop` writes `stopping`, `start`/`restart` write `starting` **before** the bridge call and publish `server.status`, so the UI updates at once and a crash mid-call leaves a state the reconciler resolves (to `stopped`/`running` by Docker's answer).
- **Escape hatches:** `POST /servers/:id/reconcile` (one immediate inspect) and `GET /health/reconciler` (`healthy` is false if no tick within 12 s, consecutive tick errors, or stuck rows).
- **Exit observation:** on `running → stopped` the reconciler reads (without consuming) the fence `stop:requested:{id}` and emits `container.exited` + `server.stop.reconciler_confirmed` or `container.unexpected_exit`, after the DB update and live event, so consumers see the status change before the explanation.

## Worker heartbeat aggregation

Each worker does `SET worker:heartbeat:<name> "<json>" EX 30` ([`heartbeat.ts`](../../../packages/shared-config/src/heartbeat.ts)). `/api/v1/health/workers` reads the keys and returns `{ workers: [{ name, alive, age_ms, details }] }` (`age_ms: null` when dead).

## Heartbeat-watch (worker outage detector)

[`plugins/heartbeat-watch.ts`](../../../apps/api/src/plugins/heartbeat-watch.ts) runs a 30 s ticker over `MONITORED_WORKERS` (`@squad/shared-config`; one per `worker-*` service in `infrastructure/docker/compose.yml`, kept in sync by `test/heartbeat-watch-plugin.test.ts`). Per worker it reads `PTTL worker:heartbeat:<name>`:

- Key absent (`ttl < 0`): record `lostSince`; if the worker is not yet in `reported` and absent for more than 30 s, emit `worker.heartbeat_lost` once and add it to `reported`.
- Key present: if in `reported`, emit `worker.heartbeat_recovered` and remove it; drop `lostSince`.

An `inFlight` guard prevents overlapping ticks; exceptions are caught and logged at `warn` (`heartbeat-watch tick failed`). `app.heartbeatWatchTick` is exposed for tests. An outage is reported 30–60 s after the worker stalls, with no false positives on normal restarts (<5 s).

## Bridge heartbeat

[`plugins/bridge-heartbeat.ts`](../../../apps/api/src/plugins/bridge-heartbeat.ts) pings the bridge every 5 s after `onReady`, skipping a tick while one is in flight. Logs are on transitions only: alive→down warns once, down→alive logs `recovered after <Xs>`, steady states log at debug (no warn flapping). `onClose` stops it for good (a late `onReady` after `onClose` schedules nothing). `app.bridgeHeartbeat.tickOnce` lets tests step it.

## Per-RPC bridge logging

`packages/bridge-client` wraps its dispatcher so every RPC emits `rpc <method> start`, `… <ms>ms ok`, `… <ms>ms err: <message>` through `onLog`; the api wires it to `app.log` (`src:'bridge'`) at `debug` for start/ok and `warn` for errors, so failures reach `panel:logs` while successes (the 5 s ping alone made ~35k lines a day) appear only at `LOG_LEVEL=debug`.

GETs the web client polls (`QUIET_POLLING_ROUTES` in `src/lib/logger.ts`: dashboard status cards, server list/page, roster, metrics, map, config drift, online status, mark summary) get a `warn` route log level through an `onRoute` hook, so Fastify's `incoming request`/`request completed` lines are not written. `logQuietRouteFailure` (an `onResponse` hook) writes one `request failed` warn line for a 4xx/5xx; `request errored` and handler warnings are still written, and a 5xx still emits `http.5xx`.

## Live log WebSocket

`server-logs.ts` uses `app.makeBridgeClient()`, not the shared `app.bridge` (long log-follows were starving sibling calls): `client.containerLogsFollow({ name, tail: backfillLines }, …)` forwards each chunk as a frame, and the WS close calls `client.close()`, which tears down the bridge subprocess on the host (critical).

## First-owner claim

[`lib/first-owner.ts`](../../../apps/api/src/lib/first-owner.ts) `claimFirstOwner(db, bridge, playerId, steamId64, setupAuthorized)` runs in the Steam callback. DB anchor: `panel_meta.first_owner_claimed` (singleton row id=1).

0. Before the login, `/setup` posts the one-time `PANEL_SETUP_TOKEN` to `POST /api/v1/setup/claim-token` (public, 5 per minute per IP, constant-time comparison; 503 `setup_token_not_configured` when the variable is blank, 410 once an Owner is claimed). On success the API stores a random claim in Redis (`setup-claim:<value>`, 10 minutes) and sets it as the `__Host-setup-claim` cookie. The callback spends the claim (`GETDEL`, on every login that carries one) and passes `setupAuthorized`.
1. Transaction under `pg_advisory_xact_lock(hashtext('panel_first_owner'))` (serialises concurrent callbacks): flag already true → `already_claimed`; no system `Owner` role → `no_owner_role`; an Owner already exists → set the flag, `already_claimed`; no spent setup claim → `setup_token_required` (the callback redirects to `/setup?error=setup_token_required`, no session, no role); otherwise set `players.role_id` to Owner and the flag → `claimed`.
2. On `claimed`, `fileAtomicWrite` the sentinel `{steam_id64, claimed_at}`; failure is non-fatal because the DB flag is the source of truth and the sentinel is only a fast path.

## Session lifecycle

[`lib/sessions.ts`](../../../apps/api/src/lib/sessions.ts): opaque tokens keyed by SHA-256.

- `createSession`: token `s_{uuidv7}_{24 random bytes base64url}`; `id = sha256(token)` is stored in `sessions` and Redis `session:{id}` (`EX 600`); the token only lives client-side. `steamId64` is a string in Redis JSON, `BigInt(...)` on read.
- `resolveSession`: Redis hit (expired → `revokeSession`, null) else DB row with `expires_at > now`, warming the cache.
- `touchSession` (sliding TTL, throttled): skipped when `now - lastActivityAt < throttleSeconds` (no Redis round trip), else `SET session-touch:{id} 1 EX throttleSeconds NX`; on success the caller-supplied `updateDb` writes the new deadline (`now + ttlSeconds`). The auth hook passes the session's `lastActivityAt`, and `updateDb` writes through to `session:{id}` via `refreshSessionCache` (`SET … XX`: rewrites a live entry, never recreates one a revocation just deleted).
- `revokeSession` / `revokeAllForPlayer`: delete DB rows and Redis `session:{id}`. `resolveSession` re-reads the row after a cache-miss `SET` and drops the entry when a revocation deleted the row in between.

## Audit log

[`plugins/audit.ts`](../../../apps/api/src/plugins/audit.ts) runs every authed mutation: it builds the canonical JSON of the row and INSERTs into `audit_log`; the DB trigger takes `pg_advisory_xact_lock(audit_log_lock)`, reads the previous `row_hash` and writes `row_hash = sha256(prev_hash || canonical_json)` plus `prev_hash`. `BEFORE UPDATE OR DELETE` triggers raise `audit_log is append-only`. An anonymous 401/403 writes no row. `context.url` drops the query string; `url` and `userAgent` are capped at 512 chars. `pnpm verify:audit-chain` recomputes the chain in `id` order and exits non-zero on the first mismatch.

## Diagnostic emission

[`lib/diag.ts`](../../../apps/api/src/lib/diag.ts) `registerDiag(app)` (registered right after `redisPlugin` so `app.redis` is live) decorates `app.diag` (`createDiag` from `@squad/diag`) and an `onRequest` hook sets `req.diag`, which adds `requestId = req.id` to each emit unless the caller set one. Each emit is one `XADD` to `diag:queue`; `worker-diag-flush` batches them into `diagnostic_events` ([`@squad/diag`](../diag/README.md)). Tests can replace `app.diag.emit` with a capture function: the hook reads it at emit time.

## Connector listeners

- **Redis** ([`plugins/redis.ts`](../../../apps/api/src/plugins/redis.ts)): client options `maxRetriesPerRequest: 3` and `commandTimeout: 5000` (`REDIS_COMMAND_TIMEOUT_MS`, covers the offline queue, so an HTTP handler touching Redis during an outage fails after 5 s instead of hanging; `routes/depot.ts` duplicates the client with `commandTimeout: undefined` for its `XREAD BLOCK 5000`). A `redisDown` flag arms on the first `error` and is consumed by the next `ready`, so clean startup is silent and further errors/reconnects emit nothing during an outage (each emit is itself an `XADD` queued behind the dead connection).
- **Postgres** ([`plugins/db-health.ts`](../../../apps/api/src/plugins/db-health.ts)): postgres-js has no connection-state events, so a 30 s `setInterval` runs `SELECT 1` (`pgHealthTick(app)`, per-app state in a `WeakMap`). It is registered after `database` and `diag`, the timer is `unref()`-ed and cleared in `onClose`. A 5-minute outage yields ~10 `pg.ping.fail` and one `pg.ping.ok`.
