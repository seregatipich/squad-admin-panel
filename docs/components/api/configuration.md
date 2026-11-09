# `api` — configuration

Project-wide table: [environment-variables.md](../../operations/environment-variables.md). Inside the container the API binds `0.0.0.0:3000`; Caddy proxies `/api/*` and the WebSocket routes to it.

| Name | Required | Default | Description |
|---|---:|---|---|
| `DATABASE_URL` | yes | — | Postgres URL (sensitive). |
| `REDIS_URL` | yes | `redis://redis:6379` | Redis URL. |
| `BRIDGE_SOCKET` | no | `/run/panel-host-bridge/bridge.sock` with `NODE_ENV=production`, otherwise `/dev/null/panel-host-bridge-disabled.sock` | Bridge unix socket. Unset or blank outside production resolves to a path that never connects, and the api logs `host bridge disabled` at startup (#209); compose sets it explicitly. |
| `APP_DOMAIN` | yes | `admin.localhost` | FQDN Caddy serves the panel on; also the comment of generated log-source SSH keys. |
| `PANEL_PUBLIC_URL` | yes | — | Full public URL. Base of the Steam OpenID `return_to`/`realm` and the trusted `Origin` for cookie-authenticated mutations and WebSocket handshakes (`plugins/csrf.ts`); an `Origin` naming the host the request was sent to (`request.host`, see `TRUST_PROXY`) is accepted too. |
| `APP_ENCRYPTION_KEY` | yes | — | 32-byte base64 AES-256-GCM key for `server_credentials.*_encrypted` (sensitive). |
| `SESSION_SECRET` | yes | — | Cookie-signing secret (sensitive). |
| `EXTERNAL_HOST_PRIVATE_ALLOWLIST` | no | blank | Private LAN networks an external server's RCON host may be in: blank = all, `none` = none, else comma-separated addresses/CIDRs. Violations return `400 rcon_host_private_not_allowed`; a malformed value stops startup. |
| `PANEL_RCON_SOURCE_CIDR` | no | blank | The one source (IP address or canonical CIDR) each server's RCON TCP `ufw` rule is restricted to. Blank detects the subnet the api connects to the RCON host from (the `egress` network, [`lib/rcon-reachability.ts`](../../../apps/api/src/lib/rcon-reachability.ts)); a configured block that misses that address is logged at startup and reported in the install log. `0.0.0.0/0`, `::/0` and the unspecified address stop startup. See [environment-variables.md](../../operations/environment-variables.md). |
| `STEAM_API_KEY` | no | — | Steam Web API key for persona/avatar enrichment; without it the persona is `Player <last 4 of steam_id64>` (sensitive). |
| `SESSION_TTL_SECONDS` | no | `21600` (6 h) | Sliding session lifetime. |
| `SESSION_ABSOLUTE_TTL_SECONDS` | no | `2592000` (30 d) | Absolute lifetime from `sessions.created_at`; a session past it is rejected and deleted regardless of activity. |
| `SESSION_TOUCH_THROTTLE_SECONDS` | no | `60` | Minimum interval between DB session-touch writes (Redis `SETNX session-touch:{id}`). |
| `LOG_LEVEL` | no | `info` | `pino` level. |
| `NODE_ENV` | no | `development` | `production` disables pretty logs; Swagger UI stays at `/api/docs`. |

## Plugin tunables

Not env-driven; change in code.

- `@fastify/rate-limit` (`src/plugins/rate-limit.ts`): 1200 req/min per `(IP, playerId)` on every route, counted after authentication, plus a pre-auth 3000 req/min per IP checked before the auth hook (anonymous or forged-credential floods get 429 before any session lookup). The Steam callback is IP-keyed.
- `status-reconciler` ([`status-reconciler.ts`](../../../apps/api/src/plugins/status-reconciler.ts)): poll `RECONCILE_INTERVAL_MS` 4 s (first tick on `onReady`); `stopped`/`ready` rows only every `SETTLED_POLL_INTERVAL_MS` 30 s; one tick costs one `container_inspect_batch` however many servers are due. `TICK_BUDGET_MS` 12 s (overrun sets `last_tick_budget_exceeded`; the next tick waits so servers are never inspected twice at once; per-server DB writes and the fallback per-server inspects used against a bridge without `container_inspect_batch` run `INSPECT_CONCURRENCY` 6 at a time). `STALE_INSTALL_AFTER_MS` 30 min flips `installing` to `failed`; raise it for intentionally long installs. `STUCK_AFTER_MS` 90 s feeds `stuck_servers[]`. Per-server consecutive inspect errors log at debug on attempt 1, then warn on 5, 30 and every 60th; the map is pruned on success and every 30 s once a row leaves a transient state; a failed batch counts one failure per covered server.
- Blame cache in Redis: 24 h. Bounded counts (`GET /events/count` filtered, `/chat/messages/count`, combat log header) run under a 1.5 s `statement_timeout` (`lib/bounded-count.ts`); past it the count is `null` and the web shows it as unknown.
- Read-path caches (`readThroughJsonCache`, [`lib/redis-json-cache.ts`](../../../apps/api/src/lib/redis-json-cache.ts); a Redis failure only costs speed): `leaderboard:*` 60 s (cleared by the aggregator); `analytics-dashboard:v1:<server>:<from>:<to>:<limit>` 60 s (omitted `to` floored to the minute); `statistics:v1:<fromDay>:<toDay>:<servers>` 60 s; `teamkills:summary:v1:<server>:<sort>:<order>:<limit>` 45 s; `public-clan:v1:<clanId>` 60 s (visibility checked on every request); `public-banlist:v1:<scope>` 15 s (the `enabled` switch is read on every request); `public-stats:v2:*` 1 h windows.
