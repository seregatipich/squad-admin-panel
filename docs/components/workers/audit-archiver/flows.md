# worker-audit-archiver - Flows

## Current (stub)

1. Start pino logger; connect to Redis if `REDIS_URL` is set.
2. Publish the heartbeat and idle.
3. On `SIGTERM`/`SIGINT`: stop heartbeat, `redis.quit()`, exit 0.

## Planned

On startup and then hourly, `ensureArchive()`:

1. Select up to 10000 `audit_log` rows older than 90 days, ordered by `id`.
2. Verify the hash chain (logic of `pnpm verify:audit-chain`); rows failing verification must not be deleted.
3. Write JSONL to the archive path, update the archive marker.
4. `DELETE FROM audit_log_archive_view WHERE id IN (...)`.
