# Flows

## Startup and scheduling

1. `integerEnv` validates `MEDIA_PUBLISHER_INTERVAL_MS` / `MEDIA_PUBLISHER_BATCH_SIZE` at module load; a bad value exits 1.
2. `runWorker` connects Postgres and Redis, starts the heartbeat and the diag emitter.
3. `createMediaPublisherDeps` builds the Telegram and YouTube publishers (`null` unless credentials are complete).
4. Signal handlers are installed, `media_publisher.started` is emitted and one tick runs; a failing first tick is logged and does not stop the worker.
5. The tick repeats every interval. An interval firing while the previous tick runs is skipped with `media-publisher tick skipped: previous tick still in flight`, so uploads never overlap in one process.

## Tick

`runMediaPublisherTick` claims due publications (SQL in the [README](README.md#the-queue)) and handles them one after another:

1. A job reclaimed after an interrupted upload whose `attempts` already reached 8 is marked `failed` (`upload_interrupted`, `media_publish.failed`) with no upload.
2. A job whose destination has no publisher returns to `queued` with `destination_not_configured`, `next_attempt_at = now + 1 h`, `attempts` unchanged (`media_publish.skipped`).
3. Otherwise the publisher runs; a thrown error becomes a retryable `publisher_threw: <message>`.
4. The outcome is recorded:

| Outcome | Row update | Event |
|---|---|---|
| Success | `published`, ids/URL set, error, `next_attempt_at`, `upload_session_url` cleared; then the release check | `media_publish.published` |
| Quota (`quota: true`) | `queued`, `attempts` unchanged, `next_attempt_at = now + retryAfterMs` | `media_publish.retry` with `quota: true` |
| Retryable, budget left | `queued`, `attempts + 1`, `next_attempt_at = now + retryAfterMs` or `min(60 s * 2^(attempts - 1), 6 h)` | `media_publish.retry` |
| Permanent, or `attempts + 1` reaching 8 | `failed`, `attempts + 1`, `next_attempt_at` and `upload_session_url` cleared | `media_publish.failed` |

A bookkeeping call that throws for one job (e.g. the pool closing during a deploy) emits `media_publish.job_error` for that job only; the batch continues and the row stays `uploading` until its lease expires. A tick that throws before any job (e.g. the claim failing) emits no diag event; the runner logs `media-publisher tick failed`.

## Telegram publisher

1. `no_local_file` when `storage_path` is NULL; permanent `telegram_file_too_large` above 50 MiB.
2. Method: `sendVideo` for `video/*`, `sendDocument` for an image above 10 MiB, else `sendPhoto`.
3. Read the whole file, multipart (`chat_id`, `caption` = title or original filename, file), `POST` with a 10-minute deadline.
4. Classification: 429 retryable with `retry_after` converted to ms; 5xx retryable; other non-OK is permanent `telegram_rejected`; a file-read failure or a `fetch` error proving nothing was sent (DNS failure, connection refused, unreachable network, connect timeout) is retryable; any other transport failure including the deadline is permanent `telegram_delivery_unknown` (the post may already exist and Telegram has no idempotency key); success without `message_id` is permanent `telegram_missing_message_id` (a retry would post twice).
5. Success: external id is the message id; URL from `telegramMessageUrl` (`@name` -> `https://t.me/<name>/<id>`, `-100<n>` -> `https://t.me/c/<n>/<id>`, else NULL).

## YouTube publisher

1. `no_local_file` when `storage_path` is NULL; permanent `youtube_unsupported_kind` unless `video/*`.
2. Exchange the refresh token at `https://oauth2.googleapis.com/token`: 5xx, 408, 429 retryable; anything else permanent `youtube_auth_failed`.
3. With a persisted `upload_session_url`, send a status `PUT`: 404/410 discards the session; 308 resumes after the reported `Range` end; 200 with a video id completes without uploading; other failures are classified as in step 6, and quota or retryable ones keep the session.
4. Otherwise open a resumable session (title from `title` or `original_filename`, description, `privacyStatus: unlisted`); a missing `Location` header is retryable `youtube_no_upload_session`.
5. `PUT` the bytes (streamed from disk from the resume offset) with a 30-minute deadline; retryable failures from here carry the session URL so the next attempt resumes.
6. Non-OK Google responses: quota reasons (`quotaExceeded`, `rateLimitExceeded`, `userRateLimitExceeded`) defer to the next local midnight in `America/Los_Angeles`; 5xx, 408, 429 retryable; other 4xx permanent `<stage>_rejected_<status>`.
7. Success: external id is the video id; URL `https://www.youtube.com/watch?v=<id>`.

Every error string passes through `redactSecrets` (bot token, OAuth client id/secret, refresh and access tokens).

## Release of the local file

After a successful publish `releaseIfEnabled` does nothing unless the destination returned an `external_url`, the media still has a `storage_path`, and `release_local_file` is true. It refuses while another publication of the same media is not `published`. Inside `withMediaStoragePathLock` it checks that no other non-deleted `media_files` row shares the `storage_path` and runs the single swap `UPDATE`. After commit the file is removed best-effort; a failed removal does not fail the publication.

## Graceful shutdown

On SIGINT/SIGTERM: clear the interval, emit `media_publisher.stopped`, stop the heartbeat, close the Postgres pool (up to 5 s for running queries), quit Redis, exit 0. A running upload is not awaited; its row stays `uploading` and is reclaimed after the 6 h lease with one attempt counted and `upload_interrupted`.
