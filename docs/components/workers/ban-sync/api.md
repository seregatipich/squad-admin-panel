# worker-ban-sync - API surface

No HTTP surface. The worker reads and writes Postgres, consumes one Redis stream, and writes Redis keys and streams.

## Redis stream consumed: `bansync:manual`

Appended by the API's `POST /api/v1/ban-sources/:id/sync` (`XADD bansync:manual MAXLEN ~ 1000 * job <json>`); constant `BAN_SYNC_MANUAL_STREAM` in `packages/shared-types/src/external-bans.ts`.

| Aspect | Value |
|---|---|
| Consumer group | `ban-sync` (`XGROUP CREATE ... 0 MKSTREAM`; `BUSYGROUP` ignored), consumer `ban-sync-<pid>` |
| Read | `XREADGROUP ... BLOCK 5000 STREAMS bansync:manual >` on a dedicated duplicate connection |
| Reclaim | `XAUTOCLAIM bansync:manual ban-sync <consumer> 60000 0-0 COUNT 20` before each read |
| Acknowledgement | `XACK` after every handled job, whatever the outcome |

Entry field `job`: `{ "source_id": "<uuid>", "actor_player_id": "<uuid|null>", "request_id": "<id>", "enqueued_at": "<ISO 8601>" }`; only `source_id` is used. A job without `job`, with invalid JSON or without `source_id` is logged at `warn` (`malformed bansync:manual job; acked without a sync`) and acked; so is a job for a vanished source. The API holds `bansync:manual:pending:<sourceId>` (`SET NX EX 60`) to reject duplicate requests; the worker does not touch it.

## Redis writes

| Key / stream | Operation | Purpose |
|---|---|---|
| `worker:heartbeat:ban-sync` | `SET ... EX 30` every 5 s | Liveness, status `running` |
| `external-bans:version` | `INCR` after a sync that changed a ban | Invalidates the external-ban cache in `worker-log-ingest` |
| `dedup:worker-ban-sync:v1:<event_id>` | `SET '1' EX 86400 NX` | Producer-side dedup for `events:global` |
| `events:global` | `XADD MAXLEN ~ 10000 * envelope <json>` | `bansync.completed` / `bansync.failed` |
| `diag:queue` | via `@squad/diag` | Diagnostic events |

## Domain events (`events` table and `events:global`)

`buildBansyncEnvelope` makes an `EventEnvelope` with `version: 1`, `server_id: null`, `actor: { kind: 'system', id: 'ban-sync' }`, `correlation_id: null`, UUID v7 `event_id`.

| Type | Payload |
|---|---|
| `bansync.completed` (only when the sync added, updated or revoked a ban) | `{ source_id, added, updated, revoked, skipped, duration_ms, bytes }`; `duration_ms`/`bytes` describe the download; `skipped` = adapter-skipped records (rejected expiries included, see [flows.md](flows.md#out-of-range-expires_at-json-and-csv)) plus duplicate keys in the list |
| `bansync.failed` | `{ source_id, error, consecutive_failures, duration_ms }` (time until the failure) |

`persistAndPublish` inserts into `events` (`ON CONFLICT (event_id, occurred_at) DO NOTHING`), then appends to `events:global` once per event id (`publishEnvelopeOnce` from `@squad/worker-kit`; the dedup key is written only after the XADD, so a failed XADD is retried). The events are never published to the `live-bus` channel because they name sources and fetch errors and would reach every WebSocket viewer.

## Diagnostic events (`diag:queue`)

All with `component: 'worker-ban-sync'`.

| Kind | Severity | Trigger | Payload |
|---|---|---|---|
| `ban_sync.started` | info | after wiring, before the first tick | `{ pid }` |
| `ban_sync.stopped` | info | SIGTERM/SIGINT handler | `{ sig }` |
| `ban_sync.completed` | info | a source synced | `{ sourceId, added, updated, revoked, skipped }` |
| `ban_sync.failed` | error | a source sync failed | `{ sourceId, error, consecutiveFailures }` |

## Alert rows

On exactly the third consecutive failure of a source (`ALERT_CONSECUTIVE_FAILURE_THRESHOLD`), `raiseBanSyncFailureAlert` inserts one `alert_events` row per enabled `alert_rules` row with `type = 'custom'` and `config.eventKind = 'bansync.failed'` (severity from `config.severity`, default `warning`; payload `{ source_id, source_name, error, consecutive_failures }`; not broadcast on the live bus). Without such a rule nothing is raised.

## Code surface

Exports per module (`src/`): `tick.ts` (`runBanSyncTick`, `isDue`, `backoffDelayMs`, `syncExclusively`, `createTickDeps`), `sync-source.ts` (`syncSource`, `createSyncSourceDeps`), `fetch-source.ts` (`fetchBanList`, `FetchSourceError`, `DEFAULT_FETCH_TIMEOUT_MS`, `DEFAULT_MAX_BYTES`, `MAX_REDIRECTS` = 5), `adapters/index.ts` (`parseBanList(format, text, parserConfig)`), `merge.ts` (`planMerge`, `applyMergePlan`, `MERGE_BATCH_SIZE` = 1000), `manual-queue.ts` (`runManualQueueLoop`), `events.ts` (`buildBansyncEnvelope`, `persistAndPublish`, `EVENT_PERSIST_GROUP` = `worker-ban-sync:v1`), `alerts.ts`. Importing `src/index.ts` from a test does not start the worker.

The API validates a source's `parser_config` with the shape the adapters read ([flows.md](./flows.md#adapters)); the boolean `allow_mass_revoke` (default false) is read by the sync, not an adapter.
