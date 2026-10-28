# Data flow

## Inputs

| Source | Path |
|---|---|
| Operator browser | `https://${APP_DOMAIN}/` → Caddy → `web` (Next.js) for HTML, `web → api` for HTTP/WebSocket |
| Squad game server | `docker logs -f squad-{uuid}` (parsed by `worker-log-ingest`) and TCP `127.0.0.1:{rcon_port}` (polled by `worker-rcon`) |
| External Squad server (`runtime='external'`) | TCP `{rcon_host}:{rcon_port}` and UDP A2S `{rcon_host}:{query_port}` (both `worker-rcon`); `SquadGame.log` over SSH `tail -F` when a `server_log_sources` row is enabled (`worker-log-ingest`) |
| Steam CDN | Read-only `depot_update` via `bridge` into the `squad-depot` named volume |

## Storage

| Store | Used by | What lives there |
|---|---|---|
| PostgreSQL | api, workers, db migrations | Everything durable; schema in [`packages/db/src/schema/`](../../packages/db/src/schema/), overview in [`components/db`](../components/db/README.md). |
| Redis | api, all workers | event streams `events:server:{id}` and `events:global`; connector-logs stream `panel:logs` (`MAXLEN ~ 100k`); host metrics history `host:metrics` (`XADD` capped); depot progress stream `depot:progress` (≤5k entries); status keys `rcon:status:{id}`, `worker:heartbeat:{name}` (TTL 30 s); blame cache `config-blame:v3:{tip_version_id}` (TTL 24 h); install in-flight `depot:updating`; rate-limit counters |
| Host filesystem | bridge, server containers | `/var/lib/squad-panel/configs/{uuid}/ServerConfig/*.cfg` (RW host, RW container), `/var/lib/squad-panel/saved/{uuid}/**` (RW), `/var/lib/docker/volumes/squad-depot/**` (RO) |

## Event pipeline

Every event uses the same envelope (see [`components/shared-types`](../components/shared-types/README.md)).

```
producer                                    consumers
┌─────────────────────┐                     ┌──────────────────────┐
│ worker-log-ingest   │                     │ worker-discord       │
│ worker-rcon         │ ──Redis Stream──▶   │ worker-automation    │
│ RNSquadJS sidecar   │  events:server:{id} │ (own consumer group  │
│                     │                     │  per service)        │
└─────────────────────┘                     └──────────────────────┘
                       ─Redis Stream──▶     events:global
```

`worker-log-ingest` also persists each envelope to the partitioned `events` table. Its primary key `(event_id, occurred_at)` makes a replayed log line a no-op,. Consumer-group naming: `<service>:v<schema-version>` (for example `log-ingest:v1`). Bumping the version starts a fresh group that replays from the tail.

### Idempotency

- Producer side: `worker-log-ingest` checks `dedup:log-ingest:v1:{event_id}` before `XADD` (stream capped with `MAXLEN ~ 10000`) and sets it with `EX 86400` only after the `XADD` succeeded, so a re-read line is not published again and a failed `XADD` leaves nothing that would suppress its replay (consumers dedupe the rare double publish).
- Consumer side: each consumer claims `dedup:{group}:{event_id}` (24 h TTL) and `XACK`s only after the side effect committed (`worker-discord`, `worker-automation`).

### Reclaim and retries

Every 30 s `worker-discord` and `worker-automation` run `XAUTOCLAIM` (entries idle for 30 s, batches of 50) and `worker-config-sync` does the same for its Admins.cfg streams (60 s idle, `ADMINS_CFG_RECLAIM_*`). `worker-discord` additionally acknowledges an entry after `MAX_DELIVERY_ATTEMPTS = 10` failed webhook deliveries and logs an error.

The sweep of `worker-log-ingest`, `worker-automation`, `worker-discord` (notify and role-sync) and the ban-sync manual queue is one shared implementation, `reclaimPendingEntries` in `packages/worker-kit/src/stream-reclaim.ts`, called by the one shared consumer loop `runStreamConsumer` in `packages/worker-kit/src/stream-consumer.ts`. It follows the `XAUTOCLAIM` cursor to the end (at most 20 pages of 50 per sweep), so entries behind a block of poison entries are still retried, and it reads each entry's delivery count with `XPENDING`. An entry whose handler throws on its 10th delivery (or that is already past 10 when claimed, i.e. it crashed the process) is copied to the `events:dlq` stream (`XADD ... MAXLEN ~ 10000`) with `stream`, `group`, `entry_id`, `deliveries`, `reason` (the error message), `dead_lettered_at` and `fields` (the original field list as JSON), then `XACK`ed and logged at `warn`. Entry ids are unique only within their stream, so a reader of `events:dlq` identifies a record by `stream` and `entry_id` together. A sweep in which at least two entries were attempted and all of them failed is taken for an outage of the handler's dependency (Postgres, the bridge), not for poison entries: nothing is dead-lettered, and each failed entry's delivery count is put back with `XCLAIM ... JUSTID RETRYCOUNT`, so a Postgres outage of any length does not push the pending events to the dead-letter stream. Such an entry is dead-lettered anyway once its id timestamp is more than an hour old (`OUTAGE_GRACE_MS`). Nothing consumes `events:dlq`: inspect it by hand with `XLEN events:dlq` and `XRANGE events:dlq - +`; to replay a record, `XADD` the JSON array in its `fields` back onto its `stream` (the original group has already acknowledged it) and delete the record with `XDEL`. `worker-config-sync` and `worker-diag-flush` keep their own sweeps.

## Install flow (end to end)

```
UI install wizard                  api                       bridge
─────────────────                  ───                       ──────
POST /servers (name, ports) ────▶  INSERT servers (pending)
                                   201 ───────────────────▶  (no bridge call yet)

POST /servers/:id/install
(WebSocket upgrade) ────────────▶  ws plugin attaches a
                                   per-socket bridge client
                                   ──────────────────────▶   container_inspect squad-depot
                                                       ◀──   {exists: false}
                                   ──────────────────────▶   depot_update {steamcmd args validated}
                                                       ◀──   stream {stdout chunks…}
                                                       ◀──   {ok, exit_code: 0}
                                   seedConfigs():
                                     read 19 cfg from
                                     /var/lib/docker/volumes/squad-depot/_data/...
                                     write to /var/lib/squad-panel/configs/{uuid}/ServerConfig/
                                     per file, under the config lock: snapshot unrecorded disk bytes
                                     (re-install of a failed server), INSERT config_versions × 19 (baseline),
                                     then write (Rcon.cfg mode 0640, the rest 0644)
                                   ──────────────────────▶   ufw_rule add … (×3 udp, + RCON tcp from the api's source subnet)
                                   ──────────────────────▶   container_run {image, name, mounts, env, host_network}
                                                       ◀──   {ok, container_id}
status-reconciler (immediate on onReady, then every 4 s) ──▶  container_inspect_batch
                                                       ◀──   {state: running}
                                   UPDATE servers SET status='running'
                                   liveBus.publish({type:'server.status', source:'reconciler'})
                                                                            (worker-rcon picks it up
                                                                             on next reconcile)
```

### Stop flow ordering (eager status update)

`POST /api/v1/servers/:id/stop` writes the row to `status='stopping'` BEFORE the slow RCON sequence + `container_stop`:

```
POST /servers/:id/stop ──▶  UPDATE servers SET status='stopping'
                            liveBus.publish({type:'server.status', source:'stop'})
                            (UI updates immediately)
                            ─bridge.rcon broadcast──▶ AdminBroadcast …
                            sleep 15 s
                            ─bridge.rcon end-match──▶ AdminEndMatch
                            ─bridge.containerStop({timeout_sec: 60})
status-reconciler (≤4 s later) ──▶ container_inspect
                                                  ◀── {state: 'exited'}
                                   UPDATE servers SET status='stopped'
```

If the API process crashes between the eager UPDATE and `container_stop`, the row sits in `stopping`; the next reconciler tick reads docker state and resolves it. This is why the plugin's `mapState` treats `not_found`, `exited`, and `dead` as `stopped` — Docker may have already cleaned up.

## Connecting an external server

A server hosted elsewhere attaches over RCON alone (`servers.runtime='external'`):

1. `POST /api/v1/servers/external` (permission `server:install`) inserts `servers` (`status='running'`), `server_settings` and `server_credentials` (`rcon_host`, encrypted password). No bridge call.
2. `worker-rcon` picks the row up on its next 15 s reconcile and polls it like any other server (players, squads, map, A2S, chat, RCON admin actions).
3. Everything that needs the host is off: the status reconciler skips it, config sync never pushes `Admins.cfg`, and container/metrics routes and every writing config route answer 409 `external_server`.
4. Log-derived data needs an SSH log source (`PUT /api/v1/servers/:id/log-source`, table `server_log_sources`) that `worker-log-ingest` tails. Chat does not come from the log: Squad pushes it to authenticated RCON clients, and `worker-rcon` stores it with `chat_messages.source = 'rcon'`.
5. Config files are read-only copies the game host pushes: a systemd timer on the host (`infrastructure/operations/squad-config-push/squad-config-push.sh`) sends masked copies to `PUT /api/v1/public/config-snapshots` with a per-server token every two minutes, changed files become `config_versions` rows, and the config read routes answer from them ([Config snapshots](../operations/config-snapshot-push.md)). The panel never connects to the host for this.

## Server deletion and restore

`DELETE /api/v1/servers/:id` runs `softDeleteServer` (`apps/api/src/lib/server-delete.ts`):

0. Claim: `UPDATE servers SET deleting_at=now() WHERE id=$1 AND deleted_at IS NULL AND (deleting_at IS NULL OR deleting_at < now() - interval '10 minutes')`; no row means a second delete or an archived server and returns 409. No transaction stays open during the teardown; a failed teardown clears the claim, and a claim older than 10 minutes (a crashed run) can be taken over. A run whose claim was taken over ends with 409 and writes nothing (steps 3 onward check the claim).
1. Backup (all or nothing): read every allowed `.cfg` through `file_read` and insert `config_versions` rows with message `deletion-backup-marker <iso>`. Only a bridge `not_found` is tolerated; any other failure returns 500 and the server stays alive.
2. Best-effort, each result recorded in `result.errors[]` and `audit_log.context.errors`: `container_stop` (30 s) and `container_rm`, `directory_delete` of `configs/{id}` and `saved/{id}`, `ufw_rule` remove for game/query/beacon/rcon (the RCON rule under the api's source subnet and once unrestricted).
3. `UPDATE servers SET deleted_at=now(), deleting_at=NULL, status='stopped', deleted_by_steam_id64, deletion_backup_marker_id WHERE id=$1 AND deleted_at IS NULL AND deleting_at = <claim>`; no row matches when the claim was taken over, and the run ends with 409 without touching the outbox.
4. The route writes the `server.delete` audit row and publishes `server.deleted` on the live bus.

Restore is three calls glued by the UI wizard: `POST /servers/archive/:archiveId/restore` (new row, 409 `slug_in_use`, publishes `server.restored`), the normal `POST /servers/:newId/install`, then `POST /servers/:newId/restore-configs` (overlay the backup rows except `License.cfg` and `Rcon.cfg` through `file_atomic_write`, each as a new `config_versions` row `restored from server <id> backup <iso>`), and finally `POST /servers/:newId/start`. Start and restart always recreate the container from the current `server_settings` (`container_rm` then `container_run`), so settings changes apply.

## Live bus

Producers (status reconciler on edge transitions every 4 s, bridge heartbeat on up/down edges every 5 s, server delete/restore, `worker-rcon` via the Redis channel `rcon:status:changed`) call `app.liveBus.publish`, which emits in-process and does `PUBLISH live-bus`; every API replica subscribes and re-emits to its sockets on `GET /api/v1/ws/live`. The originating replica can see an event twice; UI updates are last-writer-wins. Socket details (ping every 10 s, close codes) and fan-out: [live-bus flows](../components/live-bus/flows.md).

## Connector logs and host metrics

- `panel:logs`: pino multistream (`log-stream-sink`) does `XADD panel:logs MAXLEN ~ 100000` with fields `s` (source: `B` bridge, `R` rcon, `L` log-ingest, `W` worker, `D` depot, `I` install, `A` api), `l` (`D|I|W|E`), `m`, optional `i` (server uuid) and `c` (ctx JSON). Served by `GET /api/v1/logs` and the gzipped bundle `GET /api/v1/logs/export`. Codec: [`log-stream.ts`](../../packages/shared-config/src/log-stream.ts).
- `host:metrics`: `worker-metrics-sampler` polls `bridge.host_metrics` every 15 s and `XADD host:metrics MAXLEN ~ 5760 *` (24 h) a packed tuple `[cpu_x100, ram_used, disk_used, rx_bps, tx_bps, la1_x100, la5_x100, la15_x100]`; served by `GET /api/v1/host/metrics/history?seconds=86400`. Helpers: [`metrics-pack.ts`](../../packages/shared-config/src/metrics-pack.ts).

## Depot progress

`POST /api/v1/depot/update` runs `bridge.depot_update` on a dedicated bridge connection and `XADD`s each stdout/stderr frame to `depot:progress`; `WS /api/v1/depot/progress/ws` replays the last 500 and tails. The lock `depot:updating` ([`depot-lock.ts`](../../apps/api/src/lib/depot-lock.ts)) holds a per-run token, is renewed every minute and is released by compare-and-delete. A renewal that finds the key gone or held by another run aborts the lock's `lost` signal, and the update route closes its dedicated bridge client, which stops the running SteamCMD call. Of the `server_ids` in a fleet update only `running`/`starting` servers are stopped and restarted; the rest return as `servers_skipped`.

## RCON polling

`worker-rcon` reconciles servers every 15 s, dials each, authenticates (Squad's two-packet AUTH, `protocol.ts`), sets `rcon:status:{id}` (TTL 300 s) and polls roster, info and A2S on the intervals described in [worker-rcon](../components/workers/rcon/README.md). When a server stops, the supervisor drops it, the key expires, and the API reports `{state: 'not_polled'}`.

## Error cases

| Failure | Surfaced as |
|---|---|
| Bridge subprocess crash | `app.bridge` reconnects on the next call. `bridge-client` deliberately does not set `closed=true` on decode errors, which would wedge every later caller. |
| `container_run` exits non-zero | `ok:false, code:'runtime_error'` on the install WebSocket; the install fails and emits `server.install.failed`. |
| Worker stops heartbeating | `worker:heartbeat:{name}` expires (30 s); `/api/v1/health/workers` reports it stale. |
| Audit chain break | `pnpm verify:audit-chain` exits non-zero with the first broken row id; treat as an incident. |
| Status reconciler cannot reach Docker | Consecutive `container_inspect` failures per server are counted in `bridge_failures_by_server` (`GET /api/v1/health/reconciler`); the row keeps its last status. `POST /api/v1/servers/:id/reconcile` forces one server. |
| Reconciler sees an unmapped docker state | Logged `unknown docker state` at warn, row untouched; it shows in `stuck_servers[]` after `STUCK_AFTER_MS` (90 s). Add the state to `mapState`. |
