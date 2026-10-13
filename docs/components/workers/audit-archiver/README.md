# worker-audit-archiver

## Purpose

Planned: cold-archive `audit_log` rows older than 90 days (JSONL export to a restic repository on the host) to keep the verified SHA-256 hash chain outside the hot table, deleting archived rows through the `SECURITY DEFINER` view `audit_log_archive_view`, which bypasses the append-only trigger.

## Current status - stub

None of the above exists yet. `apps/workers/audit-archiver/src/index.ts` runs through `runWorker` with optional Redis and only publishes a heartbeat whose status is `"архивация не реализована (P1)"` ("archiving not implemented (P1)"), so a live heartbeat is not mistaken for a working retention pipeline. It emits no diagnostics, reads no streams, uses no bridge, and touches no `audit_log` row.

Dependencies: `@squad/worker-kit` (`createWorkerLog`, `runWorker`).

## Related docs

- [api.md](./api.md), [data-model.md](./data-model.md), [flows.md](./flows.md)
- [configuration.md](./configuration.md), [testing.md](./testing.md), [troubleshooting.md](./troubleshooting.md)
