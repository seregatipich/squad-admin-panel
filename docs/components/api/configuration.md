# `api` — configuration

## Environment variables

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `DATABASE_URL` | yes | — | all | Postgres URL. | yes |
| `REDIS_URL` | yes | `redis://redis:6379` | all | Redis URL. | no |
| `BRIDGE_SOCKET` | yes | `/run/panel-host-bridge/bridge.sock` | all | Path to the bridge unix socket. | no |
| `APP_DOMAIN` | yes | `admin.localhost` | all | FQDN under which Caddy serves the panel; also the comment of generated log-source SSH keys. | no |
| `PANEL_PUBLIC_URL` | yes | — | all | Full public URL of the panel (e.g. `https://panel.example`). Used as the `openid.return_to` and `openid.realm` base for Steam OpenID callbacks, and as the trusted `Origin` of cookie-authenticated mutations and WebSocket handshakes (`plugins/csrf.ts`). | no |
| `APP_ENCRYPTION_KEY` | yes | — | all | 32-byte base64. AES-256-GCM key for `server_credentials.*_encrypted`. | yes |
| `SESSION_SECRET` | yes | — | all | Cookie-signing secret. | yes |
| `BALANCER_WEBHOOK_SECRET` | no | — | all | HMAC secret for the disabled-by-default team-balancer proposal endpoint. Shared with the SquadJS balancer exporter. Ingestion only — the panel never executes a team change. | yes |
| `EXTERNAL_HOST_PRIVATE_ALLOWLIST` | no | blank | all | Private LAN networks an external server's RCON host may be in: blank = all, `none` = none, else comma-separated addresses/CIDRs. Violations return `400 rcon_host_private_not_allowed`. A malformed value stops startup. | no |
| `STEAM_API_KEY` | no | — | all | Steam Web API key for persona/avatar enrichment. Without it, persona falls back to `Player <last 4 of steam_id64>`. Get from https://steamcommunity.com/dev/apikey | yes |
| `SESSION_TTL_SECONDS` | no | `21600` (6 h) | all | Sliding session lifetime in seconds. | no |
| `SESSION_ABSOLUTE_TTL_SECONDS` | no | `2592000` (30 d) | all | Absolute session lifetime in seconds from `sessions.created_at`; a session past it is rejected and deleted regardless of activity (ASVS 3.3.2). | no |
| `SESSION_TOUCH_THROTTLE_SECONDS` | no | `60` | all | Minimum interval between DB session-touch writes per session (Redis `SETNX session-touch:{id}`). | no |
| `LOG_LEVEL` | no | `info` | all | `pino` log level. | no |
| `NODE_ENV` | no | `development` | all | `production` disables pretty logs. Swagger UI is still registered at `/api/docs`. | no |

## Listening port

Inside the container the API binds `0.0.0.0:3000`. Caddy proxies `/api/*` and the WebSocket upgrade routes to that port over the internal compose network.

## Plugin tunables

These are not env-driven; change in code if needed.

- `@fastify/rate-limit` (`src/plugins/rate-limit.ts`): 1200 req/min per `(IP, playerId)` on every route, counted after authentication; plus a pre-auth limit of 3000 req/min per IP, checked before the auth hook, so anonymous or forged-credential traffic answers 429 before any session/token lookup. Steam callback is IP-keyed before a user context exists.
- Cookie session TTL: 6 h sliding (configurable via `SESSION_TTL_SECONDS`), capped at 30 days from login (`SESSION_ABSOLUTE_TTL_SECONDS`). Touch throttled to one DB write per 60 s (`SESSION_TOUCH_THROTTLE_SECONDS`).
- `status-reconciler` poll interval: 4 s (`RECONCILE_INTERVAL_MS` in [`status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts)). The first tick fires on `onReady`, then every 4 s. Rows in `stopped`/`ready` are due only every 30 s (`SETTLED_POLL_INTERVAL_MS`), the others every tick. Lower means faster UI feedback, more `docker inspect` load on the root bridge; one tick costs one `container_inspect_batch` call however many servers are due.
- `status-reconciler` per-tick budget: 12 s (`TICK_BUDGET_MS`). The tick's bridge work races against a timer of this length (cleared when the tick ends). When it fires, `last_tick_budget_exceeded` in the health endpoint flags it, and the next tick does not start until the unfinished work settles, so the same servers are never inspected twice at once. Per-server database writes and the per-server fallback inspects (used only against a bridge that predates `container_inspect_batch`) run at most `INSPECT_CONCURRENCY` (6) at a time.
- `status-reconciler` stale-install watchdog: 30 min (`STALE_INSTALL_AFTER_MS`). A row in `status='installing'` with `updated_at` older than this threshold is auto-flipped to `failed` on the next tick. Tune up if you have intentional long-running installs (e.g. depot_update on a slow link).
- `status-reconciler` stuck threshold: 90 s (`STUCK_AFTER_MS`). Rows in `starting`/`stopping`/`installing` older than this surface in `GET /api/v1/health/reconciler` `stuck_servers[]`.
- `status-reconciler` failure-log cadence: per-server consecutive `container_inspect` errors are silent on attempt 1 (debug), then `warn` on attempt 5, 30, and every 60th. The map is pruned on success and, every 30 s, when the row leaves a transient state. A failed batch counts one failure for every server it covered.
- `status-reconciler` watched statuses: `starting`, `stopping`, `running`, `stopped`, `ready`. `installing` (owned by install-progress) and `failed` (operator-cleared) are intentionally excluded from the docker→DB mapping. The watchdog handles `installing` separately.
- Blame cache TTL in Redis: 24 h.

## See also

- [`docs/operations/environment-variables.md`](../../operations/environment-variables.md) for the full project-wide table.
