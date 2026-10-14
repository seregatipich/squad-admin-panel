# Configuration

| Variable | Required | Default | Purpose |
|---|---:|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string. Missing is fatal (exit 1). |
| `REDIS_URL` | yes | none | Redis for the heartbeat and diagnostics. Missing is fatal. |
| `MEDIA_STORAGE_DIR` | no | `./media` | Base directory of stored media. Must be the directory the API writes to; both compose files set `/var/lib/squad-panel/media` on the shared `media_data` volume (the WORKDIRs differ, so the relative default would split them). |
| `MEDIA_PUBLISHER_INTERVAL_MS` | no | `60000` | Tick interval. Integer 1000-3600000. |
| `MEDIA_PUBLISHER_BATCH_SIZE` | no | `3` | Publications claimed per tick. Integer 1-50. |
| `YOUTUBE_CLIENT_ID` | no | unset | OAuth client id. |
| `YOUTUBE_CLIENT_SECRET` | no | unset | OAuth client secret. Sensitive. |
| `YOUTUBE_REFRESH_TOKEN` | no | unset | OAuth refresh token (`youtube.upload` scope). Sensitive. |
| `TELEGRAM_BOT_TOKEN` | no | unset | Bot token from BotFather. Sensitive. |
| `TELEGRAM_CHAT_ID` | no | unset | `@channelusername` or numeric chat id. |
| `LOG_LEVEL` | no | `info` | Pino log level. |

YouTube is enabled only when all three `YOUTUBE_*` values are non-empty, Telegram only when both `TELEGRAM_*` values are. Compose passes empty strings for unset values, which count as absent. The `started` event reports `youtube_configured` / `telegram_configured` booleans; credentials never reach a log or diag event. Annotated originals: [`.env.example`](../../../../.env.example).

## Validation

`MEDIA_PUBLISHER_INTERVAL_MS` and `MEDIA_PUBLISHER_BATCH_SIZE` are parsed by `integerEnv` (`@squad/worker-kit`, read in [`src/index.ts`](../../../../apps/workers/src/media-publisher/index.ts)) at module load. Unset or empty uses the default; anything else outside the range logs `<NAME> must be an integer between <min> and <max>, got "<value>"` at `fatal` and exits 1.

## Optional timeout overrides

[`src/publishers/youtube.ts`](../../../../apps/workers/src/media-publisher/publishers/youtube.ts) reads two more variables with `Number(...)`; neither compose file nor `.env.example` sets them.

| Variable | Default | Purpose |
|---|---|---|
| `YOUTUBE_METADATA_TIMEOUT_MS` | `30000` | Deadline for token, session-status and session-initiation requests. Positive integer; anything else stops the worker at startup. |
| `YOUTUBE_UPLOAD_TIMEOUT_MS` | `1800000` | Deadline for the byte upload. Positive integer; anything else stops the worker at startup. |

## Hard-coded constants

| Constant | Value | Source |
|---|---|---|
| Retry backoff base / ceiling | 60 000 ms doubling / 6 h | `MEDIA_PUBLISH_BACKOFF_BASE_MS`, `MEDIA_PUBLISH_BACKOFF_MAX_MS` in `src/tick.ts` |
| Retry budget | 8 attempts | `MEDIA_PUBLISH_MAX_ATTEMPTS` |
| Upload lease | 6 h | `MEDIA_PUBLISH_LEASE_MS` |
| Unconfigured-destination delay | 1 h | `MEDIA_PUBLISH_UNCONFIGURED_DELAY_MS` |
| Telegram upload / photo ceiling | 50 MiB / 10 MiB (larger images go as documents) | `TELEGRAM_MAX_UPLOAD_BYTES`, `TELEGRAM_MAX_PHOTO_BYTES` |
| Telegram request deadline | 10 min | `TELEGRAM_REQUEST_TIMEOUT_MS` |
| YouTube quota reset zone | `America/Los_Angeles` | `YOUTUBE_QUOTA_RESET_TIMEZONE` |
| YouTube title | 100 code points, `<` `>` removed; privacy `unlisted` | `truncateCodePoints`, `stripAngleBrackets` |
| Heartbeat interval / TTL | 5 s / 30 s | `startHeartbeat` |

## Compose requirements

[`docker/compose.yml`](../../../../docker/compose.yml) and [`docker/compose.stand.yml`](../../../../docker/compose.stand.yml) run the service as `user: "1000:${PANEL_GID}"` with `media_data` at `/var/lib/squad-panel/media`. Releasing a local file deletes a file the API (uid 1000, group `panel`, or uid 0 in an older release) wrote, which needs group write on its directory: the API creates `<yyyy>/<mm>` directories `0775` and the `media-permissions` one-shot (which the service waits for) puts the tree in the `panel` group on every `up` (see [deployment.md](../../../operations/deployment.md#container-hardening)). The service uses the shared hardened profile (all capabilities dropped, read-only root filesystem, 512 MiB, 1 CPU).

`release_local_file` is not an environment variable: it lives in `media_publish_settings` and is changed via `PATCH /api/v1/integrations/media-publishing`.
