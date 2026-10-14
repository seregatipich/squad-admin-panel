# Configuration

| Variable | Required | Default | Purpose |
|---|---:|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string. |
| `REDIS_URL` | yes | none | Session revocation, live bus, heartbeat, diagnostics. |
| `ROLE_EXPIRER_INTERVAL_MS` | no | `60000` | Expiry tick interval. |
| `ROLE_EXPIRY_REMINDER_INTERVAL_MS` | no | `86400000` | Expiry-reminder tick interval (daily). |
| `VIP_RENEWAL_INTERVAL_MS` | no | `3600000` | Subscription renewal tick interval (hourly). |
| `LOG_LEVEL` | no | `info` | Pino log level. |

The interval variables use `positiveIntEnv` from `@squad/worker-kit`: unset or blank uses the default; any other non-positive-integer value (`1h`, `0`) throws at startup.
