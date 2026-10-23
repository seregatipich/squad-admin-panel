# worker-ban-sync - Flows

## Startup

`src/index.ts` hands a spec to `runWorker` from `@squad/worker-kit`, which:

1. Requires `DATABASE_URL` and `REDIS_URL` (missing: fatal, exit 1) and opens the Postgres pool with Drizzle and the Redis client (command timeout 15 s, above the manual-queue block); `setup` requires `APP_ENCRYPTION_KEY`.
2. In `setup`: a duplicate Redis connection (`manualRedis`) reserved for the blocking stream read, the sync dependencies (`createSyncSourceDeps` decodes the key; wrong length throws, exit 1).
3. Starts the heartbeat, emits `ban_sync.started`, runs the first tick (errors are logged as `ban-sync tick failed` and do not stop the worker).
4. If a signal arrived meanwhile, shuts down now; otherwise arms the interval and starts the manual-queue loop. The heartbeat stops when the tick has not completed for `3 × interval + 10 min` or the manual-queue loop completes no iteration for `3 × 5 s + 10 min` (a manual sync runs inside an iteration).

## Scheduled tick

`runBanSyncTick` walks enabled sources sequentially (a slow source must not consume another's timeout budget). For each: stop on shutdown; skip if not due; skip (`skippedBackoff`) while its in-memory backoff entry is in the future; run `syncSource` through `syncExclusively` (silently skipped if this process is already syncing that source). Success deletes the backoff entry; failure sets it to `now + min(60 min, 1 min * 2^(consecutive_failures + 1))` using the failure count before this attempt. The tick logs `ban-sync tick` `{ synced, failed, skippedBackoff }`; an interval firing during a running tick logs `previous ban-sync tick still running; this tick skipped` (warn). On shutdown the loop's `stop` closes `manualRedis` so the blocked read ends at once, the tick stops between sources and the runner waits for the source in progress.

## Syncing one source (`syncSource`)

Outcome-deciding stages in one `try`:

1. Decrypt `auth_header_encrypted` when present.
2. `fetchBanList(url, authHeader)`.
3. `parseBanList`; unknown format throws `unsupported ban source format: <format>`, and a body with rows of which none parsed throws `<format>: none of the <n> rows parsed into a ban; ...`.
4. Load existing `external_bans` for the source and compute `planMerge`.
5. Mass-revoke guard (`assertNoMassRevoke`): refuse when the list is empty while the source has active bans (`refusing to apply: the source returned no bans while <n> are active`), or when the plan would revoke at least `MASS_REVOKE_MIN_ROWS` (50) and more than `MASS_REVOKE_MAX_RATIO` (half) of the active bans (`refusing to apply: the sync would revoke <x> of <n> active bans`). A refusal is a failed sync (failure streak and alert apply). An operator who knows the source really shrank opts that source out with `parser_config.allow_mass_revoke = true` (only the boolean `true` counts), set in the panel (Settings, ban sources, "Разрешить массовое снятие банов", behind a confirmation) or via `PUT /api/v1/ban-sources/:id`; audited as `ban_source.update`. Turn it off once the list is stable, since it also lets a broken feed lift every ban.
6. `applyMergePlan` (one transaction).

`skipped` in the report = adapter skipped count + `plan.skippedDuplicateKeys`.

After success, best-effort steps run; a failure is logged at `warn` as `ban-sync side effect failed` `{ step, sourceId }` and never changes the outcome: write the source row as `ok` (the merge is committed, so a failed write must not grow the failure streak), then, only if the merge added, updated or revoked a ban, `INCR external-bans:version` (log-ingest rebuilds its cache) and persist/publish `bansync.completed`. `ban_sync.completed` is emitted either way.

After a failure in stages 1-6, `recordFailure` runs best-effort steps: write error status and increment `consecutive_failures`, persist/publish `bansync.failed`, emit `ban_sync.failed`, and raise the alert when the new count is exactly 3. `syncSource` never throws; it returns a `SyncReport` (`ok`, counts, `durationMs`, `bytes`, `error`).

## Fetching (`fetchBanList`)

- URL must pass `checkOutboundUrl`: `http:`/`https:` only, no credentials, and a public IP literal or fully qualified host name (single-label names such as `redis` and internal-only suffixes refused); otherwise `forbidden_destination`.
- Every address a host name resolves to is checked with `isPublicUnicastAddress` inside the connection's DNS hook (no gap between check and connect); one non-public address refuses the connection. IP literals are checked directly.
- Redirects (301, 302, 303, 307, 308) are followed by hand, max 5. Each target is re-checked and `Authorization` is sent only while the request stays on the source's origin. A redirect without `Location`, or a sixth, fails with `http_status`.
- Non-2xx final status: `http_status` (`unexpected HTTP status <code>`). `content-length` above the cap fails at once with `size_limit_exceeded`; the streamed body is also counted and cut off past the cap.
- One `AbortController` timeout covers the whole fetch including the body (`timeout`); other transport errors are `network`. The body is decoded as UTF-8; the result is `{ text, bytes, durationMs }`.

## Adapters

| Format | Reads |
|---|---|
| `squad_bans_cfg` | One ban per line: `[<prefix> ][Banned:]<id>:<unix expiry>[ // reason]`, where `<id>` is a 17-digit SteamID64 (stored in `steam_id64`) or a 32-hex EOS id (lower-cased, stored in `eos_id`); the optional `Banned:` makes the bare `<id>:<unix>` form of `RemoteBanListHosts.cfg` valid. The grammar is `parseBanLine` in `packages/shared-config/src/bans-cfg.ts`, shared with the unban surgery and the public ban list. Expiry `0` or past the year 9999 (`banLineExpiryDate`) = permanent (`expires_at` NULL). Admin name from the prefix (brackets/parentheses removed; `N/A` = none), reason from the `//` comment (the id and expiry are read only from the text before the `//`; an admin name that itself holds a `//` is read through the first `Banned:`, see [the API doc](../../api/api.md)). Blank lines and lines starting with `//` or `#` ignored; non-matching lines and ids that are neither 17 digits nor 32 hex count as skipped. `issued_at` NULL, `raw` `{ line }`. |
| `battlemetrics_json` | `list_path` default `data`. `steam_id64`, `eos_id`, `nickname` from `attributes.identifiers` entries of type `steamID`, `eosID`, `name`; reason `attributes.reason`, admin `attributes.note`, `issued_at` `attributes.timestamp`, `expires_at` `attributes.expires` (null = permanent; a value that is present but not a readable date from the years 1 to 9999 is a rejected record, see below). Each field overridable via `parser_config.fields` dot-paths. `raw` is the whole record. |
| `json_generic` | `parser_config = { list_path?, fields? }`. Default field names `steam_id64`, `eos_id`, `nickname`, `reason`, `admin_name`, `issued_at`, `expires_at`, each remappable by dot-path; `list_path` defaults to the root array. A missing, null, empty or whitespace-only `expires_at` = permanent; a value that is present but not a readable date from the years 1 to 9999 is a rejected record (see below). `raw` is the whole record. |
| `csv` | `parser_config.csv = { delimiter?, has_header?, columns }`. One-character delimiter (default `,`), `has_header` default true, columns by numeric index or header name. Quoted fields with `""` escapes supported; an unterminated quote skips the row. Fields trimmed, empty becomes null. An empty or whitespace-only `expires_at` cell = permanent; a digits-only one outside the years 1 to 9999 as unix seconds, or any other cell that does not parse as a date, is a rejected record (see below). `raw` is `{ fields }`. |

Common rules: a record with neither `steam_id64` nor `eos_id` is skipped; numeric timestamps are unix seconds, and so is a digits-only `expires_at` string of 9 or more digits in `json_generic` and `battlemetrics_json` (a shorter one such as `"2030"` or `"20301231"` is parsed as a date string like any other, which gives the year 2030 and, for `"20301231"`, a rejected record), other strings are parsed as dates (an ISO date-time without offset is read as UTC); for `expires_at` a string that does not parse is a rejected record, while for `issued_at` it reads as no date; an `issued_at` number outside the years 1 to 9999 (the range Postgres stores) reads as no date; a `list_path` (or root) that is not an array throws `<format>: parser_config.list_path "<path>" is not an array`; invalid JSON throws `<format>: invalid JSON (...)`; a malformed `parser_config` throws a descriptive error.

### Unusable `expires_at` (JSON and CSV)

`Bans.cfg` and the other formats differ on purpose. In `Bans.cfg` a far-future expiry is how the game writes "never", so it is stored as permanent. In `json_generic`, `battlemetrics_json` and `csv` a permanent ban is a *missing* expiry: a missing or `null` value, an empty string or a whitespace-only one (an empty or whitespace-only CSV cell). Anything else that is present must be a date from the years 1 to 9999, or it cannot be read as "no expiry": that would turn a temporary ban permanent. That covers a number that is not a unix-seconds date (a millisecond epoch such as `1893456000000`, a far-negative or non-finite value), a string that is not a date in a format the parser knows (`"never"`, `"2026-13-45"`, `"31.12.2026"`, `"20301231"`), a parsed date past the year 9999, and a boolean, object or array. Such a record is instead a **rejected record**:

- it is not imported and counts in `skipped` (and so in the `skipped` of `bansync.completed` and `ban_sync.completed`);
- the sync logs one `warn` line, `ban-sync records with an unusable expiry were skipped; their stored bans are kept as they are`, with `{ sourceId, rejected, samples }` (up to 5 samples, each `{ steamId64, eosId, rejection }` with the reason, e.g. `expires_at 1893456000000 is outside the years 1 to 9999 as unix seconds` or `expires_at "31.12.2026" is not a readable date`, quoting at most 40 characters of the value);
- every ban already stored that shares a `steam_id64` or an `eos_id` with a rejected record is **not revoked, not updated and not reinstated**, whatever its `issued_at`: the source still lists it, so its absence from the parsed bans says nothing about it being lifted. Either id is enough, so a record with only a Steam id protects a stored Steam+EOS row and a Steam+EOS record protects a stored Steam-only or EOS-only row (revoking is the unsafe direction when the two sides are not written alike). `issued_at` is left out of the match because a source that writes `expires_at` in milliseconds usually writes `issued_at` the same way, which reads as no date and would never equal the stored one. A ban never stored is not created until the source is fixed;
- if every row of the body is rejected (a whole export in milliseconds), the sync fails like any all-skipped body, naming the first rejection, and the failure streak and alert apply.

Known limit (#248): a string is read by the JavaScript `Date` parser, which is lenient. A day-first `"05.06.2030"` reads as 6 May, not 5 June, and `"31.12.2026"` above is rejected only because there is no month 31. Prefer ISO 8601 in a source until #248 makes the accepted formats explicit.

Before this rule, such a value gave a NULL `expires_at`, and the next sync stored a permanent ban. A digits-only string of 9 or more digits (`"1893456000000"`, surrounding spaces ignored) is read like the number it spells: in range it is unix seconds (9 digits is September 2001, 10 digits runs to the year 2286), out of range (a 13-digit millisecond epoch) it is a rejected record. A shorter digits-only string is not a plausible unix-seconds expiry and is read as a date string: `"2030"` is the year 2030 and `"20301231"` parses to no date, so it is a rejected record, not an already-expired 1970 date and not a permanent ban. A CSV cell is read differently, as it always was: every digits-only cell is unix seconds whatever its length. Surrounding spaces of a string are ignored. The value quoted in a rejection reason is capped at 40 characters. Only `expires_at` is checked this way: an unreadable `issued_at` still reads as no date on an accepted record.

## Merge (`planMerge`, `applyMergePlan`)

`planMerge` is a pure diff keyed like the unique index:

- Repeated keys inside the list are counted in `skippedDuplicateKeys`, not inserted twice.
- A key with no existing row is inserted.
- An existing row is updated only when `nickname`, `reason`, `admin_name`, `expires_at` or `raw` differ (`raw` compared with sorted keys at every depth, since Postgres reorders jsonb keys) or when it is currently revoked (clears `revoked_at`).
- Existing, not-yet-revoked rows absent from the list are revoked, except those that share a `steam_id64` or an `eos_id` with a rejected record of the same sync (see above). Nothing is deleted.

`applyMergePlan` runs in one transaction: inserts in batches of 1 000 with `ON CONFLICT DO NOTHING` (a manual sync overlapping a scheduled one cannot fail on a ban the other just inserted; `added` counts rows actually inserted), updates in batches of 500 via `UPDATE ... FROM (VALUES ...)`, revokes in batches of 1 000 ids. Batching keeps statements under the driver's bound-parameter limit (about 6 500 new rows would otherwise fail every sync).

## Manual sync queue

`runManualQueueLoop` runs until shutdown:

1. Create group `ban-sync` on `bansync:manual` (`0`, `MKSTREAM`, so earlier jobs still run); retry every second on failure; recreate after `NOGROUP`.
2. `XAUTOCLAIM` jobs pending 60 s or more and handle them like fresh ones; a failed `XACK` is logged and the entry left pending.
3. `XREADGROUP ... BLOCK 5000 ... >` on the dedicated connection; a read error (outside shutdown) is logged at `warn` and retried after 1 s.
4. Per entry: parse `job`, load the source by id, ack without syncing when the source's `last_sync_at` is not older than the job's `enqueued_at` (`manual ban-sync already satisfied`), otherwise `syncExclusively` (skipped with `manual ban-sync skipped: source already syncing` when the tick has it in flight), clear the backoff entry on success, log `manual ban-sync`, then `XACK` whatever the outcome (a failed manual sync is recorded on the source and the tick retries it).

A manual sync ignores due time and backoff and works for a disabled source. If the loop itself rejects (a bug), the worker logs `fatal` and exits 1 rather than heartbeat while jobs go unconsumed.

## Graceful shutdown (SIGTERM / SIGINT)

Set `stopped`, clear the tick interval, emit `ban_sync.stopped`, stop the heartbeat, disconnect `manualRedis` (ends the blocked read at once instead of waiting up to 5 s) and wait for the manual loop, wait for the tick in progress (it stops between sources) so a merge is not cut off, `sql.end({ timeout: 5 })`, `redis.quit()`, exit 0 (1 if cleanup threw). A signal during the first tick is remembered and cleanup runs after it.
