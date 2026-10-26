# `live-bus` — configuration

No live-bus-specific environment variables; it shares the API process environment.

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `REDIS_URL` | yes | — | all | ioredis URL; the plugin uses `app.redis.duplicate()` for the subscriber connection. | yes (if password) |

## Compiled-in constants

| Constant | Value | File |
|---|---|---|
| `LIVE_BUS_CHANNEL` | `'live-bus'` | `plugins/live-bus.ts` |
| `RCON_STATUS_CHANNEL` | `'rcon:status:changed'` (also used by worker-rcon) | `plugins/live-bus.ts` |
| `setMaxListeners` | `1024` (one listener per open socket) | `plugins/live-bus.ts` |
| `PING_INTERVAL_MS` / `PONG_TIMEOUT_MS` | `10_000` / `30_000` | `routes/live.ts` |

## Operations

- No sticky sessions needed: the Redis fan-out lets any client use any replica.
- [`infrastructure/caddy/Caddyfile`](../../../infrastructure/caddy/Caddyfile) already passes WebSocket upgrades.
- Test mode: if `app.redis` lacks `duplicate()`/`publish()`/`subscribe()` the plugin logs a warning and serves in-process subscribers only (the vitest suite relies on this).
