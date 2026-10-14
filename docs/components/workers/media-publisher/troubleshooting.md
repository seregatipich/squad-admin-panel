# Troubleshooting

## Publications stay `queued`

Check `worker:heartbeat:media-publisher` (or `GET /api/v1/health/workers`), then the `media_publisher.started` event: `youtube_configured` / `telegram_configured` show which destinations have credentials. An unconfigured destination returns the row to `queued` with `error = 'destination_not_configured'` and `next_attempt_at` one hour ahead without spending attempts; set credentials and restart, the backlog then drains. Also check the media is not soft-deleted (`media_files.deleted_at` rows are never claimed).

## Worker exits at startup

`MEDIA_PUBLISHER_INTERVAL_MS` / `MEDIA_PUBLISHER_BATCH_SIZE` outside 1000-3600000 / 1-50 or not an integer (`<NAME> must be an integer between <min> and <max>`), or missing `DATABASE_URL` / `REDIS_URL`.

## A row sits in `uploading`

The claim is a 6 h lease in `next_attempt_at`. A worker killed mid-upload leaves the row `uploading`; it is reclaimed after the lease with one attempt counted and `error = 'upload_interrupted'`, or goes to `failed` if it already used 8 attempts. The API refuses to delete it (409 `publication_in_progress`).

## Publication is `failed`

Read `media_publications.error`:

| Error | Meaning |
|---|---|
| `telegram_file_too_large` | File above 50 MiB; publish to YouTube. |
| `no_local_file` | Media has no `storage_path` (released or external link). |
| `youtube_unsupported_kind` | YouTube accepts only `video/*`. |
| `youtube_auth_failed` | Google rejected the refresh token or client credentials; replace them. |
| `telegram_rejected: ...` | Telegram refused, e.g. the bot is not an admin of the chat. |
| `telegram_delivery_unknown: ...` | Request may have reached Telegram without a response (timeout, reset mid-upload). Not resent, to avoid a double post. Check the chat; if the post is missing, delete the row and publish again. |
| `telegram_missing_message_id` | Accepted but no message id; check the chat before re-queueing. |
| `youtube_initiate_rejected_<status>`, `youtube_upload_rejected_<status>` | Google rejected permanently. |
| `upload_interrupted` | The upload kept dying with the worker. |

A row also fails on its eighth ordinary retryable failure. `DELETE /api/v1/media/:id/publications/:destination` and queue again once fixed; `(media_id, destination)` is unique, so a failed row blocks a new publication until deleted.

## Other symptoms

- YouTube keeps deferring: `error = 'quota_exceeded'` with unchanged `attempts` is the daily quota; the row waits for the next local midnight in `America/Los_Angeles` and spends no budget.
- Telegram message has no link: `external_url` is NULL when `TELEGRAM_CHAT_ID` is neither `@username` nor `-100...`; the publication succeeded, but the local file is never released for it.
- Local file not released: needs `release_local_file` on, a destination `external_url`, all sibling publications `published`, and no other non-deleted `media_files` row sharing the `storage_path`; otherwise the file stays and the publication is still `published`.
- Uploads fail with a missing file: worker and API must see the same directory; `MEDIA_STORAGE_DIR` is pinned to `/var/lib/squad-panel/media` on `media_data`, while the relative default `./media` differs per container.
- `[redacted]` in errors is expected: secrets are scrubbed from every stored or logged error.
- `media-publisher tick skipped: previous tick still in flight`: an upload outlasted the interval (normal for large files); raise `MEDIA_PUBLISHER_INTERVAL_MS` to quiet it.
