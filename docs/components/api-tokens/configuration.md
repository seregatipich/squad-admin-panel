# `api-tokens` — configuration

No token-specific environment variables; the component reuses the API's.

| Name | Required | Default | Environment | Description | Sensitive |
|---|---:|---|---|---|---|
| `DATABASE_URL` | yes | — | api | Reads/writes `player_api_tokens`. | yes |
| `REDIS_URL` | yes | — | api | `api-token-touch:{id}` SETNX throttle and the rate limiter. | no |
| `SESSION_TTL_SECONDS` | yes | 21600 | api | Reused; tokens have no TTL. | no |

Constants: `API_TOKEN_PREFIX`, `API_TOKEN_TOUCH_THROTTLE_SECONDS = 60` (`lib/api-tokens.ts`); `NAME_MIN`/`NAME_MAX = 1/100`, `MAX_ACTIVE_TOKENS_PER_USER = 25` (`routes/me-tokens.ts`).

The global rate limit (1200/min per `ip + steam_id64`) applies to Bearer requests as to cookie sessions.
