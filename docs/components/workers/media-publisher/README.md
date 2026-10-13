# `media-publisher`

Publishes stored media files to community channels, YouTube and Telegram. A showcase side-channel, not part of the moderation core: primary storage stays ours ([`media-storage.ts`](../../../../apps/api/src/lib/media-storage.ts)), publication is opt-in, and the worker is inert on a deployment without credentials.

- Source: [`apps/workers/src/media-publisher/`](../../../../apps/workers/src/media-publisher/)
- Heartbeat key: `worker:heartbeat:media-publisher` (`GET /api/v1/health/workers`); diag component `worker-media-publisher`
- Configuration: [configuration.md](configuration.md); tests: [testing.md](testing.md)

## The queue

There is no Redis stream: the `media_publications` table is the queue, and a row carries its own `attempts` and `next_attempt_at`. Each tick (`MEDIA_PUBLISHER_INTERVAL_MS`, default 60 s) claims up to `MEDIA_PUBLISHER_BATCH_SIZE` rows in one statement:

```sql
WITH due AS (
  SELECT p.id FROM media_publications p
  JOIN media_files m ON m.id = p.media_id
  WHERE p.status IN ('queued', 'uploading') AND p.next_attempt_at <= $now AND m.deleted_at IS NULL
  ORDER BY p.next_attempt_at ASC NULLS LAST, p.updated_at ASC LIMIT $n
  FOR UPDATE OF p SKIP LOCKED
)
UPDATE media_publications p SET status = 'uploading', next_attempt_at = now() + lease ... RETURNING ...
```

A claim is a lease (`MEDIA_PUBLISH_LEASE_MS`, 6 h): while `uploading`, `next_attempt_at` is the lease expiry. A row still `uploading` past it belongs to a dead worker (OOM, SIGKILL, deploy); the next claim takes it back with `attempts + 1` and `error = 'upload_interrupted'`, and once the retry budget is exhausted the row goes to `failed` without another upload. The lease is far above any real upload because reclaiming a live upload would publish the media twice. `SKIP LOCKED` plus the status and `next_attempt_at` re-check on the `UPDATE` keep a second replica or an overlapping tick from taking the same row.

## Failure outcomes

| Outcome | `status` | `attempts` | `next_attempt_at` |
|---|---|---|---|
| Transient error (5xx, socket, 429) | `queued` | `+1` | exponential: 60 s doubling, capped at 6 h |
| YouTube daily quota | `queued` | unchanged | next local midnight, `America/Los_Angeles` |
| Destination not configured | `queued` | unchanged | `now + 1 h` |
| Permanent rejection, or `attempts` reaching 8 | `failed` | `+1` | `NULL` |

Quota and an unconfigured destination must not spend the retry budget: a long outage would otherwise tip good clips into `failed`, and adding credentials later should drain the backlog.

## Destinations

Each publisher is built by a factory that returns `null` without credentials; such a destination is deferred, never failed.

- **Telegram**: `sendVideo`, `sendPhoto` or (image above 10 MiB) `sendDocument` over raw `fetch`. Bots cannot upload above 50 MiB, so a larger file is the permanent `telegram_file_too_large` (use YouTube). A public message URL exists only for an `@username` channel or a `-100...` supergroup; otherwise the publication succeeds with `external_id` set and `external_url` NULL, because a fabricated link could later justify deleting the local file.
- **YouTube**: Data API v3 over raw `fetch` (no `googleapis`): OAuth refresh, resumable session, byte upload. The session URL is persisted in `media_publications.upload_session_url`, so a retry resumes from the reported offset (or reports an already finalized video). Video files only (`youtube_unsupported_kind`). Videos are uploaded `unlisted`, since they are moderation evidence.

Every error string passes through [`src/redact.ts`](../../../../apps/workers/src/media-publisher/redact.ts): the Telegram request URL contains the bot token and `fetch` embeds the URL in thrown errors, so an unscrubbed failure would write the token into `media_publications.error`, logs and diag events.

## Releasing the local file

When `media_publish_settings.release_local_file` is on (off by default), a successful publish swaps `media_files.storage_path` for the destination's `external_url` and deletes the file. All three guards must hold: the destination produced a real `external_url`; every other publication of that media has finished; no second `media_files` row shares the `storage_path` (uploads are sha256-deduplicated). The share check and swap run in one transaction under `pg_advisory_xact_lock(hashtext(storage_path))` (`withMediaStoragePathLock` in `@squad/db`, also taken by the API's upload dedup and `DELETE /api/v1/media/:id`). The swap is a single `UPDATE` because `media_files_exactly_one_location_check` forbids holding both or neither location.
