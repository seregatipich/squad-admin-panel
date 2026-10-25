# worker-ban-sync - Troubleshooting

## A source never syncs

```bash
redis-cli GET worker:heartbeat:ban-sync
docker compose logs worker-ban-sync --since 10m | grep -E 'ban-sync|failed|skipped'
```

```sql
SELECT name, enabled, poll_interval_minutes, last_sync_at, last_sync_status,
       last_sync_error, consecutive_failures, imported_count
FROM external_ban_sources;
```

Causes: worker not running (no heartbeat); source disabled (the tick lists only enabled ones); not due yet (a failed sync also sets `last_sync_at`, so a failing source waits its poll interval, minimum 15 minutes); inside its in-memory backoff window (`skippedBackoff` in the `ban-sync tick` log; a restart clears it, a manual sync bypasses it); a sync of that source already running in this process (skipped silently).

## `last_sync_error` explained

| Message | Meaning |
|---|---|
| `source URL refused: <reason>` | Static outbound policy: `invalid_url`, `unsupported_scheme` (only `http`/`https`), `credentials_in_url`, `internal_host` (single-label/internal-suffix name, `localhost`), `forbidden_address` (non-public IP literal). |
| `<host> resolves to <ip>, which is not allowed` / `destination <ip> is not allowed` | Host resolves, or a redirect points, to a non-public address. Private-network sources cannot be fetched by design. |
| `unexpected HTTP status <code>` | Final response not 2xx. |
| `HTTP <code> without a Location` / `more than 5 redirects` | Redirect handling failed. |
| `content-length <n> exceeds <cap> byte cap` / `body exceeded <cap> byte cap mid-stream` | List larger than `BAN_SYNC_MAX_BYTES` (20 MiB). |
| `fetch timed out after <ms>ms` | Exceeded `BAN_SYNC_FETCH_TIMEOUT_MS` (30 s). |
| `unsupported ban source format: <format>` | `format` holds a value no adapter handles. |
| `<format>: invalid JSON (...)` | Body is not JSON. |
| `<format>: parser_config...` | Wrongly typed `parser_config` key. |
| `<format>: parser_config.list_path "<path>" is not an array` / `the JSON root is not an array` | Wrong `list_path`, or an error/maintenance payload. |
| `<format>: none of the <n> rows parsed into a ban; ...` | Renamed CSV header, wrong field mapping, or an HTML page instead of the list. |
| `refusing to apply: the source returned no bans while <n> are active` / `...would revoke <x> of <n> active bans` | Mass-revoke guard ([flows.md](flows.md#syncing-one-source-syncsource)). If the source really dropped its bans, enable "Разрешить массовое снятие банов" (`parser_config.allow_mass_revoke`), sync again, then turn it off; otherwise fix, disable or delete the source. |
| `unsupported encryption version: <v>` or GCM auth failure | `auth_header_encrypted` cannot be decrypted, usually because `APP_ENCRYPTION_KEY` differs from the encrypting key. |

An unparseable or empty-while-active list is an error and never revokes bans. A partly parseable list succeeds with a `skipped` count; check the `bansync.completed` payload when a source loses many bans. A JSON or CSV record whose `expires_at` is present but not in an accepted format ([flows.md](flows.md#accepted-expires_at-formats): ISO 8601, RFC 2822, or unix seconds from 100000000 as a JSON number or a CSV cell) or is outside the years 1 to 9999 (a millisecond epoch, `0` or `-1`, a numeric string in JSON such as `"1893456000"`, a day-first date such as `31.12.2026`, a word such as `never` or `Permanent 1`, `true`, an object) is skipped, never read as permanent, and the ban already stored for it is kept: look for the `ban-sync records with an unusable expiry were skipped` warn line, whose `samples` name the records and the reason, and fix the source (a numeric string becomes a JSON number) or its `parser_config` mapping ([flows.md](flows.md#unusable-expires_at-json-and-csv)).

## A manual sync does nothing

- The API answers `409 sync_already_queued` for a request on the same source within 60 s (`bansync:manual:pending:<sourceId>`).
- `redis-cli XINFO GROUPS bansync:manual` shows group `ban-sync`, consumers, `pending`, `last-delivered-id`.
- Log lines: `manual ban-sync skipped: source already syncing` (acked, no second sync), `manual sync requested for unknown source` / `malformed bansync:manual job; acked without a sync` (dropped and acked), `manual ban-sync already satisfied` (source synced after the job was queued). After `manual ban-sync job could not be acknowledged; left pending`, the entry is reclaimed once idle for 60 s.

## Failure alert did not arrive

Raised only on exactly the third consecutive failure and only when an enabled `custom` rule with `config.eventKind = 'bansync.failed'` exists; stored in `alert_events`, not broadcast. A fourth failure does not raise it again; a success resets the streak.

## `ban-sync side effect failed` warnings

Logged with `{ step, sourceId }` for `status_ok`, `cache_invalidation`, `publish_completed`, `diag_completed`, `status_error`, `publish_failed`, `diag_failed`, `failure_alert`; they never change the sync outcome. A failing `status_error` means the error could not be written to the source row (DB trouble) and `last_sync_error` is stale.

## Worker exits or restarts in a loop

`DATABASE_URL is required` / `REDIS_URL is required` / `APP_ENCRYPTION_KEY is required` (exit 1); `APP_ENCRYPTION_KEY must decode to 32 bytes, got <n>`; `<NAME> must be a positive integer, got "<value>"` for an invalid `BAN_SYNC_*` variable; `manual-queue loop crashed; exiting` (fatal bug, exits so the supervisor restarts it).

## `previous ban-sync tick still running; this tick skipped`

A pass took longer than `BAN_SYNC_INTERVAL_MS`: sources sync one at a time and each fetch can take up to the 30 s timeout. The skipped call is dropped.
