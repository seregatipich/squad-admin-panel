# worker-config-sync

Builds the managed `Admins.cfg` segment from the DB and writes it through the bridge. For every outbox entry it stores a durable per-server result: a live server needs an exact `AdminReloadServerConfig` confirmation, a non-live one only a ready file. Messages without `_outbox_id` keep the legacy best-effort behavior.

## What it does NOT do

- Touch external servers (`servers.runtime='external'`): they are excluded from the active list and from the outbox fan-out (`enqueueAdminsCfgSyncForAllServers`); a push would only end in `unreachable`.
- Parse `Admins.cfg` back into the DB. Manual edits inside the markers are flagged as drift; the operator force-syncs (overwrite) or copies them into the UI.
- Write `Bans.cfg`. It reads it, read-only, every `BANS_CFG_OBSERVE_INTERVAL_MS` (default 60 s) on panel-hosted servers and stores what changed as `bans_cfg.changed` events (no table) plus a daily `bans_cfg.checkpoint` snapshot that keeps the fold short; the effective-bans view turns them into `line_in_file`, `gone_at` and `expired_in_file`. A missing file or a bridge failure records nothing. See [flows](./flows.md#banscfg-observation-every-bans_cfg_observe_interval_ms) and [Remote lists](../../../operations/remote-lists.md#banscfg-observation-gone_at-and-expired_in_file).
- Touch any other `.cfg` file (the editor at `/servers/:id/configs` owns those) or push to Git (history lives in `config_versions`).
- Serve the admin list for servers to pull (`RemoteAdminListHosts.cfg`). The panel does that separately, see [Remote lists](../../../operations/remote-lists.md); this worker only writes the managed segment for servers that still use the local file (a server with the RNSquadJS sidecar needs it).
- Write the segment of a server that pulls the list, when the operator opted in: `servers.admins_via_remote_list` (default off) **and** a token of kind `admins` bound to the server fetched within 10 minutes (`shouldSkipAdminsCfgWrite` in `@squad/db`). Squad merges the local `Admins.cfg` with the remote list, so such a sync first **empties a non-empty managed segment once** (the one cleanup write, result `wrote`, audit `admins_cfg.synced` with `context.cleanup = 'remote_list'`, lines outside the markers untouched) and from then on finds it empty, writes nothing and returns `skipped`. Either way the status key reads `unknown` (so no stale drift banner stays) and the delivery still requests the `AdminReloadServerConfig` that makes the game re-fetch the list. An unreadable file is `unreachable` and retried like any sync. `POST /api/v1/admins-cfg/sync` is refused with `409 admins_via_remote_list` while the server is skipped. When the server stops fetching, the next sync writes the segment again: an active sync (role event, forced sync) as any other, and the passive drift sweep too, but only to undo the cleanup (the newest `admins_cfg.synced` row has `context.cleanup = 'remote_list'`, the file's segment is empty and the DB-generated one is not; audit `context.restored = 'remote_list_lapsed'`), so a lapse of the pull evidence brings the file back within one sweep interval. A fetch counts as the server's only when it comes from the server's own address (see [Remote lists](../../../operations/remote-lists.md#binding-a-token-to-a-server)).

## Code location

`apps/workers/src/config-sync/`: `index.ts` (stream consumer, drift sweep, `Bans.cfg` observation sweep, reclaim, outbox relay), `syncer.ts` (per-server reconcile), `bans-cfg-observer.ts` (read-only `Bans.cfg` observation), `delivery.ts` (outbox state, server-state checks, ACK/XDEL order), `rcon-reload.ts` (reload confirmation), `segment.ts` (pure generator/parser/splicer), `db-snapshot.ts` (roles + players + permissions), `audit.ts` (chained-hash `audit_log` append). Tests: `test/config-sync/`.

## Dependencies and consumers

- `@squad/bridge-client` (`file_read`, `file_atomic_write`), `@squad/db` (also `loadBansCfgObservation`, `insertEventEnvelope`), `ioredis` (streams, status keys, RCON enqueue), `@squad/shared-config` (heartbeat), `@squad/shared-types` (`AdminReloadServerConfig` schemas).
- `apps/api` enqueues sync events on role / player-role mutations (`apps/api/src/lib/admins-cfg-sync.ts`); `/api/v1/admins-cfg/drift` reads the status keys this worker writes; `/settings/groups` relies on it. `worker-role-expirer` and `worker-clan-priority-expirer` enqueue when an assignment or a clan priority expires. `worker-log-ingest` (`player.connected`) and `worker-rcon` (the `ListPlayers` poll) enqueue (`enqueueAdminsCfgSyncForLinkedPlayer`, reason `player.eos_linked`) in the transaction that first sets a player's `eos_id`, when the player holds a role with at least one Squad permission (a reserve-only role counts) or a live clan priority: the list is keyed by EOS id, so a Steam-login player who was granted a role earlier only enters `Admins.cfg` now. A passive drift sweep never writes.

## Usage

```bash
redis-cli get admins-cfg:status:<server_id>       # current sync state
curl -X POST -b "__Host-sid=$COOKIE" \
     "https://squad-panel.lan/api/v1/admins-cfg/sync?server_id=<uuid>"   # force-sync (audit-logged)
```

## Related docs

[api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
