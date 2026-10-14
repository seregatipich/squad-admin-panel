# worker-ban-sync

Keeps the panel's copy of third-party ban lists current. For every enabled `external_ban_sources` row it downloads the list over HTTP(S), parses it with the adapter for the source's format and merges the result into `external_bans` without ever deleting a row. It polls on a timer and serves "sync now" requests the API appends to a Redis stream.

## Responsibilities

- Sync pass at startup and every `BAN_SYNC_INTERVAL_MS` (60 000 ms): each enabled source that is due (never synced, or `last_sync_at + poll_interval_minutes` passed), one at a time.
- Consume manual jobs from stream `bansync:manual` (group `ban-sync`); a manual sync ignores due time and backoff.
- Fetch with a hard timeout and byte cap, an address policy refusing private destinations, manual redirects and an auth header that never leaves the source's origin.
- Parse `squad_bans_cfg`, `battlemetrics_json`, `json_generic`, `csv`.
- Merge in one transaction: insert new bans, update changed ones (clearing `revoked_at` on reappearance), revoke bans missing from the list. A list that is empty while the source has active bans, or that would revoke more than half of them (and at least 50), is refused as a failed sync unless the source sets `parser_config.allow_mass_revoke = true`.
- Record the outcome on the source row, persist and publish `bansync.completed` / `bansync.failed`, bump `external-bans:version` after a sync that changed a ban.
- Raise an `alert_events` row on exactly the third consecutive failure when an enabled `custom` alert rule with `config.eventKind = 'bansync.failed'` exists.
- Publish `worker:heartbeat:ban-sync` every 5 s and `ban_sync.*` diag events.

## What it does not do

- Delete `external_bans` rows (absent bans are revoked) or act on bans: kicks and alerts on a player match belong to `worker-log-ingest`, which reads the data and `external-bans:version`.
- Create or edit sources: the API (`/api/v1/ban-sources`) does, and is the only writer of `auth_header_encrypted`.
- Use `@squad/worker-kit` `runWorker`: it keeps its own `main()` because it runs a scheduled tick and a blocking stream consumer side by side.
- Expose HTTP or open a port.

## Code location

`apps/workers/src/ban-sync/`: `index.ts` (`main()`: env, Postgres/Redis, heartbeat, shutdown, tick timer, manual loop), `tick.ts` (`runBanSyncTick`, `isDue`, backoff, `syncExclusively`), `sync-source.ts` (decrypt, fetch, parse, merge, record outcome), `fetch-source.ts` (timeout, byte cap, SSRF policy, redirects), `adapters/`, `merge.ts` (`planMerge`, `applyMergePlan`), `manual-queue.ts`, `events.ts`, `alerts.ts`. Tests in `test/ban-sync/`.

## Dependencies and consumers

`@squad/db`, `@squad/shared-config` (`startHeartbeat`, `createGracefulShutdownController`, `checkOutboundUrl`, `isPublicUnicastAddress`), `@squad/shared-types` (`BAN_SYNC_MANUAL_STREAM`, `EXTERNAL_BAN_CACHE_VERSION_KEY`, `EventEnvelope`, dedup constants), `@squad/worker-kit` (`positiveIntEnv`), `@squad/diag`, `undici`, `ioredis`.

The API `POST /api/v1/ban-sources/:id/sync` appends manual jobs and its `/api/v1/ban-sources` / `/api/v1/external-bans` routes read the tables; `worker-log-ingest` reads `external-bans:version` to rebuild its cache; `events:global` consumers receive the `bansync.*` envelopes.

## Related docs

[api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md), [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
