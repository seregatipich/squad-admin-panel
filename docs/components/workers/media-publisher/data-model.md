# Data Model

The worker owns no tables. It uses `media_publications` (the queue), `media_files` and `media_publish_settings` from [`packages/db/src/schema/`](../../../../packages/db/src/schema/).

## `media_publications`

Columns are in the schema file. Non-obvious: `upload_session_url` is an open YouTube resumable session, cleared on `published` and `failed`; `next_attempt_at` is the due time, the lease expiry while `uploading`, and NULL once terminal; `requested_by_player_id` is set by the API only. Constraints: unique `media_publications_media_destination_key` on `(media_id, destination)`, `media_id` FK `ON DELETE CASCADE`, CHECKs on `destination` (`youtube`/`telegram`), `status` (`queued`/`uploading`/`published`/`failed`) and non-negative `attempts`; index `media_publications_due_idx` on `(status, next_attempt_at)`.

### Writes by the worker

| Operation | Columns set |
|---|---|
| Claim | `status = 'uploading'`, `next_attempt_at = now + 6 h`; `attempts + 1` and `error = 'upload_interrupted'` only when the row was already `uploading` |
| `markPublished` | `status = 'published'`, `external_id`, `external_url`, `error`, `next_attempt_at` and `upload_session_url` cleared |
| `markRetry` | `status = 'queued'`, `attempts`, `error`, `next_attempt_at`; `upload_session_url` only when the outcome carries one (value stores, `null` clears) |
| `markFailed` | `status = 'failed'`, `attempts`, `error`, `next_attempt_at` and `upload_session_url` cleared |
| `deferUnconfigured` | `status = 'queued'`, `error = 'destination_not_configured'`, `next_attempt_at`; `attempts` unchanged |

Every transition sets `updated_at`. The claim query is shown in the [README](README.md#the-queue); from `media_files` it returns `storage_path`, `mime_type`, `size_bytes`, `title`, `description`, `original_filename`.

## `media_files`

Written only by the release of a local file: one `UPDATE` sets `storage_path = NULL` and `external_url = <destination URL>` for the row whose `storage_path` still matches (`media_files_exactly_one_location_check` requires exactly one of the two, hence one statement). The release also reads other non-deleted rows with the same `storage_path` to detect deduplicated sharing.

## `media_publish_settings`

Singleton row (`id = 1`); the worker reads `release_local_file` (default `false`) per successful publication, the API writes it.

## Locks, files, Redis

`releaseIfEnabled` runs its share check and swap inside `pg_advisory_xact_lock(hashtext(<storage_path>))` via `withMediaStoragePathLock` (`packages/db/src/media-storage-lock.ts`), the same lock the API's upload dedup and soft delete take. Files are read from `MEDIA_STORAGE_DIR` by relative `storage_path` and removed after a successful release. Redis holds only the heartbeat and `diag:queue` ([api.md](api.md)); nothing durable.
