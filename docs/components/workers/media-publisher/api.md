# API

The worker has no HTTP API and opens no port. Work reaches it through the `media_publications` table, which the API fills.

## HTTP routes that feed the worker

Served by [`apps/api/src/routes/media-publications.ts`](../../../../apps/api/src/routes/media-publications.ts).

| Route | Effect on the worker |
|---|---|
| `POST /api/v1/media/:id/publications` | Inserts one `queued` row per destination (`attempts = 0`, `next_attempt_at = now`). A `failed` row is re-queued in place (attempts, error, external ids reset); any other existing row answers 409 `already_queued`. 400 `not_a_stored_file` without `storage_path`, 400 `destination_unsupported_for_kind` for an image sent to YouTube. |
| `GET /api/v1/media/:id/publications` | Lists the rows. |
| `DELETE /api/v1/media/:id/publications/:destination` | Deletes a row that is not `uploading` (409 `publication_in_progress` otherwise). |
| `GET` / `PATCH /api/v1/integrations/media-publishing` | Reports `youtube_configured`, `telegram_configured`, `release_local_file`; PATCH writes `media_publish_settings.release_local_file`. |

## Code surface

`runMediaPublisherTick(deps)` in [`src/tick.ts`](../../../../apps/workers/src/media-publisher/tick.ts) returns `{ claimed, published, retried, failed, skipped, released }`; `computeBackoffMs(attempts) = min(60 s * 2^(attempts - 1), 6 h)`; `MEDIA_PUBLISH_*` constants hold the backoff, retry budget, lease and delays. `createMediaPublisherDeps(db, options)` in [`src/deps.ts`](../../../../apps/workers/src/media-publisher/deps.ts) builds the publishers and DB operations. `createTelegramPublisher`, `telegramMessageUrl`, `createYouTubePublisher`, `msUntilQuotaReset`, `isQuotaError` live in `src/publishers/`; `redactSecrets(message, secrets)` replaces each secret of 8+ characters with `[redacted]`.

A publisher is `(job) => Promise<PublishOutcome>`: `{ ok: true, externalId, externalUrl }` (`externalUrl` may be `null`) or `{ ok: false, retryable, error, quota?, retryAfterMs?, uploadSessionUrl? }`.

## Outbound HTTP

| Destination | Request | Used for |
|---|---|---|
| Telegram | `POST https://api.telegram.org/bot<token>/sendVideo\|sendPhoto\|sendDocument` (multipart, 10 min deadline) | Upload and post |
| Google OAuth | `POST https://oauth2.googleapis.com/token` | Refresh token to access token |
| YouTube | `POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet%2Cstatus` | Open a resumable session |
| YouTube | `PUT <session URL>` with `Content-Range: bytes */<size>` | Query a persisted session |
| YouTube | `PUT <session URL>` with the bytes | Upload the file or remainder |

## Redis

No stream or queue. `worker:heartbeat:media-publisher` (every 5 s, TTL 30 s, status `running`) and `diag:queue`.

## Diagnostic events

All with `component: 'worker-media-publisher'`.

| Kind | Severity | Emitted when | Payload |
|---|---|---|---|
| `media_publisher.started` | info | Startup | `{ pid, youtube_configured, telegram_configured }` |
| `media_publisher.stopped` | info | SIGINT/SIGTERM | `{ sig }` |
| `media_publish.published` | info | Publication succeeded | `{ publication_id, media_id, destination, external_id }` |
| `media_publish.retry` | warn | Retry or quota deferral scheduled | `{ publication_id, destination, error, attempts, next_attempt_at }`; the quota variant has `quota: true` and no `attempts` |
| `media_publish.failed` | error | Publication reached `failed` | `{ publication_id, destination, error, attempts }` |
| `media_publish.skipped` | info | Destination not configured; deferred | `{ publication_id, destination }` |
| `media_publish.job_error` | error | A bookkeeping call threw for one job | `{ publication_id, destination }` |

There is no per-tick event; the tick result is logged at `info` only when something was claimed.
