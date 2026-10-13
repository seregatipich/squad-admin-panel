# worker-audit-archiver - Data model

The stub reads and writes nothing except the heartbeat key `worker:heartbeat:audit-archiver` (TTL 30 s).

## Planned

- Postgres `audit_log` (schema: `packages/db/src/schema/`): rows with `created_at < NOW() - INTERVAL '90 days'` are exported, then deleted via `audit_log_archive_view`. The table is append-only (BEFORE UPDATE/DELETE trigger); `row_hash = sha256(prev_hash || canonical_json(row))`.
- Redis `audit-archiver:last-run` (no TTL): timestamp and stats of the last archive run.
