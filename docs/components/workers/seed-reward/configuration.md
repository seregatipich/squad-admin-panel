# Configuration

| Variable | Required | Default | Purpose |
|---|---:|---|---|
| `DATABASE_URL` | yes | none | PostgreSQL connection string |
| `REDIS_URL` | yes | none | Session revocation, Admins.cfg sync, heartbeat, diagnostics |
| `SEED_REWARD_INTERVAL_MS` | no | `86400000` | Reconciliation interval |
| `LOG_LEVEL` | no | `info` | Pino log level |
